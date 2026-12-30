import {
  Injectable,
  BadRequestException,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AccessService } from '../../common/access/access.service';
import { getStudentCurrentSubjects } from '../../common/helpers/student-subjects.helper';
import { LocalDiskStorageProvider, StorageProvider } from './storage.interface';
import { validateUploadedFile } from './file-validation';

const VALID_PURPOSES = new Set(['material', 'assignments', 'submission', 'document', 'certificate', 'resume', 'internship', 'leave', 'project']);

@Injectable()
export class FilesService {
  // UPLOAD_DIR: a persistent, backed-up volume in production (defaults to ./uploads).
  private readonly storage: StorageProvider = new LocalDiskStorageProvider(process.env.UPLOAD_DIR || undefined);

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
  ) {}

  async uploadFile(
    tenantId: string,
    user: any,
    file: { originalname?: string; buffer?: Buffer; size?: number },
    rawPurpose?: string,
  ) {
    const purpose = String(rawPurpose || 'material').trim().toLowerCase();
    if (!VALID_PURPOSES.has(purpose)) {
      throw new BadRequestException('Invalid file purpose. Allowed: material, submission, document.');
    }

    const role = String(user?.baseRole || user?.role || '').toUpperCase().replace(/-/g, '_');
    if (role === 'STUDENT' && !['submission', 'resume', 'internship', 'leave', 'project'].includes(purpose)) {
      throw new ForbiddenException('Students may only upload submission, resume, internship, or leave files.');
    }
    if (role === 'PARENT') {
      throw new ForbiddenException('Parents cannot upload files.');
    }

    const { ext, mimeType, safeOriginalName } = validateUploadedFile(file);
    const { storageKey } = await this.storage.save(tenantId, ext, file.buffer!);

    try {
      const created = await this.prisma.storedFile.create({
        data: {
          tenantId,
          uploadedByUserId: user?.id || user?.userId || user?.sub,
          purpose,
          originalName: safeOriginalName,
          mimeType,
          sizeBytes: file.buffer!.length,
          storageKey,
        },
        select: {
          id: true,
          purpose: true,
          originalName: true,
          mimeType: true,
          sizeBytes: true,
          createdAt: true,
        },
      });
      return created;
    } catch (err) {
      await this.storage.delete(storageKey);
      throw err;
    }
  }

  async saveGeneratedPdf(
    tenantId: string,
    uploadedByUserId: string | null | undefined,
    filename: string,
    buffer: Buffer,
    purpose = 'certificate',
  ) {
    const safeName = String(filename || 'certificate.pdf').replace(/[^a-zA-Z0-9._-]/g, '_');
    const { storageKey } = await this.storage.save(tenantId, '.pdf', buffer);
    try {
      return await this.prisma.storedFile.create({
        data: {
          tenantId,
          uploadedByUserId: uploadedByUserId || null,
          purpose,
          originalName: safeName.endsWith('.pdf') ? safeName : `${safeName}.pdf`,
          mimeType: 'application/pdf',
          sizeBytes: buffer.length,
          storageKey,
        },
        select: {
          id: true,
          purpose: true,
          originalName: true,
          mimeType: true,
          sizeBytes: true,
          createdAt: true,
        },
      });
    } catch (err) {
      await this.storage.delete(storageKey);
      throw err;
    }
  }

  private async isHodForDepartment(tenantId: string, user: any, departmentId?: string | null): Promise<boolean> {
    if (!departmentId) return false;
    const userId = user?.id || user?.userId || user?.sub;
    const staff = await this.prisma.staffProfile.findFirst({
      where: { tenantId, userId },
      select: { id: true },
    });
    if (!staff) return false;
    const dept = await this.prisma.department.findFirst({
      where: { id: departmentId, tenantId, headStaffId: staff.id },
      select: { id: true },
    });
    return Boolean(dept);
  }

  async getDownloadStream(tenantId: string, fileId: string, user: any) {
    const file = await this.prisma.storedFile.findFirst({
      where: { id: fileId, tenantId },
    });
    if (!file) {
      throw new NotFoundException('File not found.');
    }

    await this.assertCanDownload(tenantId, file, user);

    if (!this.storage.exists(file.storageKey)) {
      throw new NotFoundException('Stored file content is missing on disk.');
    }

    return {
      file,
      stream: this.storage.createReadStream(file.storageKey),
    };
  }

  private async getParentWardStudentIds(tenantId: string, user: any): Promise<string[]> {
    const userId = user?.id || user?.userId || user?.sub;
    const orClauses: any[] = [];
    if (userId) orClauses.push({ userId });
    if (user?.email) orClauses.push({ email: { equals: String(user.email), mode: 'insensitive' } });
    if (user?.phone) orClauses.push({ phone: String(user.phone) });
    if (orClauses.length === 0) return [];
    const wards = await this.prisma.parentProfile.findMany({
      where: { tenantId, OR: orClauses },
      select: { studentId: true },
    });
    return Array.from(new Set(wards.map((w) => w.studentId).filter(Boolean)));
  }

  private async assertCanDownload(tenantId: string, file: any, user: any) {
    const role = String(user?.baseRole || user?.role || '').toUpperCase().replace(/-/g, '_');
    const userId = user?.id || user?.userId || user?.sub;

    if (role === 'SUPER_ADMIN' || role === 'CAMPUS_ADMIN' || user?.isOrgAdmin) {
      return;
    }

    if (file.purpose === 'material') {
      if (role === 'FACULTY' || role === 'STAFF') {
        return;
      }
      if (role === 'STUDENT') {
        const studentId = user?.studentId;
        if (!studentId) throw new ForbiddenException('Student profile required.');

        const { student, subjects } = await getStudentCurrentSubjects(this.prisma, tenantId, studentId);
        if (!student) throw new ForbiddenException('Student profile not found.');

        const allowedSubjectIds = new Set(subjects.map((s) => s.id));
        const materials = await this.prisma.studyMaterial.findMany({
          where: { tenantId, fileId: file.id },
          select: { subjectId: true, cohortId: true, sectionId: true },
        });

        const hasAccess = materials.some(
          (m) =>
            allowedSubjectIds.has(m.subjectId) &&
            (!m.cohortId || m.cohortId === student.cohortId) &&
            (!m.sectionId || m.sectionId === student.sectionId),
        );
        if (!hasAccess) {
          throw new ForbiddenException('You do not have access to this study material.');
        }
        return;
      }
      if (role === 'PARENT') {
        const wardIds = await this.getParentWardStudentIds(tenantId, user);
        const materials = await this.prisma.studyMaterial.findMany({
          where: { tenantId, fileId: file.id },
          select: { subjectId: true, cohortId: true, sectionId: true },
        });
        for (const studentId of wardIds) {
          const { student, subjects } = await getStudentCurrentSubjects(this.prisma, tenantId, studentId);
          if (!student) continue;
          const allowedSubjectIds = new Set(subjects.map((s) => s.id));
          const hasAccess = materials.some(
            (m) =>
              allowedSubjectIds.has(m.subjectId) &&
              (!m.cohortId || m.cohortId === student.cohortId) &&
              (!m.sectionId || m.sectionId === student.sectionId),
          );
          if (hasAccess) return;
        }
        throw new ForbiddenException('You do not have access to this study material.');
      }
      throw new ForbiddenException('Access denied to study material.');
    }

    if (file.purpose === 'submission') {
      const submission = await this.prisma.assignmentSubmission.findFirst({
        where: { tenantId, fileId: file.id },
        include: {
          assessment: {
            include: {
              subject: { select: { id: true, departmentId: true } },
            },
          },
        },
      });
      if (!submission) {
        if (file.uploadedByUserId === userId) return;
        throw new ForbiddenException('Submission record not found.');
      }

      if (role === 'STUDENT') {
        if (submission.studentId !== user?.studentId) {
          throw new ForbiddenException('You can only download your own submission.');
        }
        return;
      }

      if (role === 'FACULTY') {
        const staff = await this.prisma.staffProfile.findFirst({
          where: { tenantId, userId },
          select: { id: true },
        });
        if (!staff) throw new ForbiddenException('Staff profile not linked.');

        if (submission.assessment.createdByStaffId === staff.id) {
          return;
        }

        const alloc = await this.prisma.facultySubjectAllocation.findFirst({
          where: {
            tenantId,
            staffId: staff.id,
            subjectId: submission.assessment.subjectId,
            ...(submission.assessment.sectionId
              ? { sectionId: submission.assessment.sectionId }
              : {}),
          },
          select: { id: true },
        });
        if (alloc) return;

        const isHod = await this.isHodForDepartment(tenantId, user, submission.assessment.subject?.departmentId);
        if (isHod) return;

        throw new ForbiddenException('Only the section faculty, HOD, or administrator can view this submission.');
      }

      throw new ForbiddenException('Access denied to student submission.');
    }

    if (file.purpose === 'resume' || file.purpose === 'internship' || file.purpose === 'leave') {
      if (role === 'STUDENT') {
        if (file.uploadedByUserId === userId) return;
        throw new ForbiddenException(`You can only download your own ${file.purpose} file.`);
      }
      if (role === 'STAFF' || role === 'FACULTY') {
        return;
      }
      throw new ForbiddenException(`Access denied to ${file.purpose} file.`);
    }

    // Teaching methods Phase 3: project documents. Members of the project, staff and the uploader.
    if (file.purpose === 'project') {
      if (file.uploadedByUserId === userId || role === 'STAFF' || role === 'FACULTY') return;
      if (role === 'STUDENT' && user?.studentId) {
        const doc = await this.prisma.projectDocument.findFirst({
          where: { tenantId, fileId: file.id, project: { members: { some: { studentId: user.studentId } } } },
          select: { id: true },
        });
        if (doc) return;
      }
      throw new ForbiddenException('Only members of this project and staff can open this file.');
    }

    if (file.purpose === 'certificate') {
      if (role === 'STUDENT') {
        const studentId = user?.studentId;
        if (!studentId) throw new ForbiddenException('Student profile required.');
        const cert = await this.prisma.studentCertificateRequest.findFirst({
          where: { tenantId, fileId: file.id, studentId },
          select: { id: true },
        });
        if (!cert) {
          throw new ForbiddenException('You can only download your own certificate.');
        }
        return;
      }
      if (role === 'STAFF' || role === 'FACULTY') {
        return;
      }
      throw new ForbiddenException('Access denied to certificate.');
    }

    // document or other purpose
    if (file.uploadedByUserId === userId || role === 'STAFF' || role === 'FACULTY') {
      return;
    }
    if (role === 'STUDENT' && user?.studentId) {
      const cert = await this.prisma.studentCertificateRequest.findFirst({
        where: { tenantId, fileId: file.id, studentId: user.studentId },
        select: { id: true },
      });
      if (cert) return;

      const { student, subjects } = await getStudentCurrentSubjects(this.prisma, tenantId, user.studentId);
      if (student && subjects.length > 0) {
        const sectionOrCohortFilter: any[] = [];
        if (student.sectionId) sectionOrCohortFilter.push({ sectionId: student.sectionId });
        if (student.cohortId) sectionOrCohortFilter.push({ sectionId: null, cohortId: student.cohortId });
        if (sectionOrCohortFilter.length > 0) {
          const assignmentMatch = await this.prisma.continuousAssessment.findFirst({
            where: {
              tenantId,
              kind: 'ASSIGNMENT',
              status: 'ACTIVE',
              attachmentFileId: file.id,
              subjectId: { in: subjects.map((s) => s.id) },
              OR: sectionOrCohortFilter,
            },
            select: { id: true },
          });
          if (assignmentMatch) return;
        }
      }
    }
    if (role === 'PARENT') {
      const wardIds = await this.getParentWardStudentIds(tenantId, user);
      for (const studentId of wardIds) {
        const { student, subjects } = await getStudentCurrentSubjects(this.prisma, tenantId, studentId);
        if (!student || subjects.length === 0) continue;
        const subjectIds = subjects.map((s) => s.id);
        const sectionOrCohortFilter: any[] = [];
        if (student.sectionId) sectionOrCohortFilter.push({ sectionId: student.sectionId });
        if (student.cohortId) sectionOrCohortFilter.push({ sectionId: null, cohortId: student.cohortId });
        if (sectionOrCohortFilter.length === 0) continue;
        const [asgnMatch, matMatch] = await Promise.all([
          this.prisma.continuousAssessment.findFirst({
            where: {
              tenantId,
              kind: 'ASSIGNMENT',
              status: 'ACTIVE',
              attachmentFileId: file.id,
              subjectId: { in: subjectIds },
              OR: sectionOrCohortFilter,
            },
            select: { id: true },
          }),
          this.prisma.studyMaterial.findFirst({
            where: {
              tenantId,
              status: { equals: 'active', mode: 'insensitive' },
              fileId: file.id,
              subjectId: { in: subjectIds },
              OR: sectionOrCohortFilter,
            },
            select: { id: true },
          }),
        ]);
        if (asgnMatch || matMatch) return;
      }
    }
    throw new ForbiddenException('Access denied to this file.');
  }
}
