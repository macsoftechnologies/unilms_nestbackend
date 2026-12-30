import {
  Injectable,
  BadRequestException,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { FilesService } from '../files/files.service';
import { computeStudentCgpaAndBacklogs } from '../../common/helpers/student-academics.helper';
import { generateResumePdfBuffer } from '../../common/helpers/simple-pdf.helper';
import { isLmsFeatureOn } from '../../common/constants/lms-features';

const MAX_JSON_BYTES = 64 * 1024;
const MAX_ARRAY_ITEMS = 50;

@Injectable()
export class CareerService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly filesService: FilesService,
  ) {}

  private validateArraySection(val: any, fieldName: string) {
    if (val === undefined || val === null) return undefined;
    if (!Array.isArray(val)) {
      throw new BadRequestException(`${fieldName} must be an array.`);
    }
    if (val.length > MAX_ARRAY_ITEMS) {
      throw new BadRequestException(`${fieldName} exceeds maximum ${MAX_ARRAY_ITEMS} entries.`);
    }
    return val;
  }

  async getMyProfile(tenantId: string, studentId: string) {
    const [student, profile, acad] = await Promise.all([
      this.prisma.studentProfile.findFirst({
        where: { id: studentId, tenantId },
        include: {
          program: { select: { id: true, name: true, code: true } },
          cohort: { select: { id: true, name: true } },
          section: { select: { id: true, name: true } },
        },
      }),
      this.prisma.studentCareerProfile.findFirst({
        where: { tenantId, studentId },
        include: {
          resumeFile: { select: { id: true, originalName: true, sizeBytes: true, createdAt: true } },
        },
      }),
      computeStudentCgpaAndBacklogs(this.prisma, tenantId, studentId),
    ]);

    if (!student) throw new NotFoundException('Student profile not found.');

    const computedEducation = {
      program: student.program?.name || 'Not set',
      batch: student.cohort?.name || 'Not set',
      section: student.section?.name || 'Not set',
      rollNumber: student.rollNumber,
      cgpa: acad.cgpa,
      activeBacklogs: acad.activeBacklogs,
    };

    return {
      ...(profile || {
        studentId,
        skillsJson: [],
        projectsJson: [],
        experienceJson: [],
        certificationsJson: [],
        portfolioJson: {},
        isPortfolioPublic: false,
        portfolioSlug: null,
        resumeFileId: null,
      }),
      computedEducation,
    };
  }

  async upsertMyProfile(tenantId: string, studentId: string, dto: any) {
    const rawStr = JSON.stringify(dto || {});
    if (Buffer.byteLength(rawStr, 'utf8') > MAX_JSON_BYTES) {
      throw new BadRequestException('Career profile payload exceeds 64 KB limit.');
    }

    const skillsJson = this.validateArraySection(dto.skillsJson ?? dto.skills, 'skills');
    const projectsJson = this.validateArraySection(dto.projectsJson ?? dto.projects, 'projects');
    const experienceJson = this.validateArraySection(dto.experienceJson ?? dto.experience, 'experience');
    const certificationsJson = this.validateArraySection(dto.certificationsJson ?? dto.certifications, 'certifications');
    const portfolioJson = dto.portfolioJson !== undefined ? dto.portfolioJson : dto.portfolio;
    if (portfolioJson !== undefined && portfolioJson !== null && (typeof portfolioJson !== 'object' || Array.isArray(portfolioJson))) {
      throw new BadRequestException('portfolioJson must be an object.');
    }

    return this.prisma.studentCareerProfile.upsert({
      where: { studentId },
      update: {
        ...(skillsJson !== undefined ? { skillsJson } : {}),
        ...(projectsJson !== undefined ? { projectsJson } : {}),
        ...(experienceJson !== undefined ? { experienceJson } : {}),
        ...(certificationsJson !== undefined ? { certificationsJson } : {}),
        ...(portfolioJson !== undefined ? { portfolioJson } : {}),
      },
      create: {
        tenantId,
        studentId,
        skillsJson: skillsJson ?? [],
        projectsJson: projectsJson ?? [],
        experienceJson: experienceJson ?? [],
        certificationsJson: certificationsJson ?? [],
        portfolioJson: portfolioJson ?? {},
        isPortfolioPublic: false,
      },
    });
  }

  async generateResumePdf(tenantId: string, studentId: string, userId?: string) {
    const [student, profile, acad] = await Promise.all([
      this.prisma.studentProfile.findFirst({
        where: { id: studentId, tenantId },
        include: {
          program: { select: { name: true } },
          cohort: { select: { name: true } },
        },
      }),
      this.prisma.studentCareerProfile.findFirst({ where: { tenantId, studentId } }),
      computeStudentCgpaAndBacklogs(this.prisma, tenantId, studentId),
    ]);
    if (!student) throw new NotFoundException('Student profile not found.');

    const skills = Array.isArray(profile?.skillsJson) ? (profile!.skillsJson as any[]).map((s) => String(s?.name || s)) : [];
    const projects = Array.isArray(profile?.projectsJson) ? (profile!.projectsJson as any[]) : [];
    const experience = Array.isArray(profile?.experienceJson) ? (profile!.experienceJson as any[]) : [];
    const certifications = Array.isArray(profile?.certificationsJson) ? (profile!.certificationsJson as any[]) : [];

    const studentName = `${student.firstName} ${student.lastName || ''}`.trim();
    const pdfBuf = generateResumePdfBuffer({
      studentName,
      rollNumber: student.rollNumber,
      email: student.email,
      programName: student.program?.name || 'Not set',
      batchName: student.cohort?.name || null,
      cgpa: acad.cgpa,
      skills,
      projects,
      experience,
      certifications,
    });

    const saved = await this.filesService.saveGeneratedPdf(
      tenantId,
      userId,
      `Resume-${student.rollNumber}.pdf`,
      pdfBuf,
      'resume',
    );

    await this.prisma.studentCareerProfile.upsert({
      where: { studentId },
      update: { resumeFileId: saved.id },
      create: {
        tenantId,
        studentId,
        resumeFileId: saved.id,
        skillsJson: [],
        projectsJson: [],
        experienceJson: [],
        certificationsJson: [],
        portfolioJson: {},
      },
    });

    return { file: saved, downloadUrl: `/files/${saved.id}` };
  }

  async togglePortfolioSharing(tenantId: string, studentId: string, isPublic: boolean) {
    // Keep the same link every time sharing is turned back on, so links already sent to recruiters keep working.
    // Turning sharing off only hides the page (the public endpoint checks isPortfolioPublic).
    const existing = await this.prisma.studentCareerProfile.findFirst({
      where: { tenantId, studentId },
      select: { portfolioSlug: true },
    });
    const slug = existing?.portfolioSlug || crypto.randomBytes(12).toString('hex');

    const updated = await this.prisma.studentCareerProfile.upsert({
      where: { studentId },
      update: {
        isPortfolioPublic: Boolean(isPublic),
        portfolioSlug: slug,
      },
      create: {
        tenantId,
        studentId,
        isPortfolioPublic: Boolean(isPublic),
        portfolioSlug: slug,
        skillsJson: [],
        projectsJson: [],
        experienceJson: [],
        certificationsJson: [],
        portfolioJson: {},
      },
    });

    return {
      isPortfolioPublic: updated.isPortfolioPublic,
      portfolioSlug: updated.isPortfolioPublic ? updated.portfolioSlug : null,
    };
  }

  async getStudentProfileForTpo(tenantId: string, studentId: string) {
    return this.getMyProfile(tenantId, studentId);
  }

  async getPublicPortfolio(slug: string) {
    const profile = await this.prisma.studentCareerProfile.findFirst({
      where: { portfolioSlug: slug },
      include: {
        student: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            rollNumber: true,
            program: { select: { name: true } },
            cohort: { select: { name: true } },
            // Explicitly omit email and phone for privacy!
          },
        },
        tenant: { select: { name: true, status: true, lmsEnabled: true, lmsFeatures: true } },
      },
    });

    if (!profile || !profile.isPortfolioPublic) {
      throw new ForbiddenException('This portfolio is private or unavailable.');
    }
    if (!profile.tenant || profile.tenant.status !== 'ACTIVE') {
      throw new ForbiddenException('This institution is currently unavailable.');
    }
    if (!isLmsFeatureOn(profile.tenant, 'portfolio')) {
      throw new NotFoundException('This portfolio is not available.');
    }

    const acad = await computeStudentCgpaAndBacklogs(this.prisma, profile.tenantId, profile.studentId);

    return {
      studentName: `${profile.student.firstName} ${profile.student.lastName || ''}`.trim(),
      rollNumber: profile.student.rollNumber,
      program: profile.student.program?.name || 'Not set',
      batch: profile.student.cohort?.name || 'Not set',
      institution: profile.tenant?.name || 'Campus',
      cgpa: acad.cgpa,
      skills: profile.skillsJson || [],
      projects: profile.projectsJson || [],
      experience: profile.experienceJson || [],
      certifications: profile.certificationsJson || [],
      portfolio: profile.portfolioJson || {},
    };
  }
}
