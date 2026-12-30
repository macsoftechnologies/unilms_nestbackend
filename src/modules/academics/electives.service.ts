import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../../common/audit/audit.service';

@Injectable()
export class ElectivesService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly auditService?: AuditService,
  ) {}

  // ==========================================
  // SPECIALIZATION TRACKS (MBA / Honours)
  // ==========================================
  async getTracks(tenantId: string, query: any = {}) {
    const where: any = { tenantId };
    if (query.programId) where.programId = query.programId;
    if (query.regulationId) where.regulationId = query.regulationId;
    return this.prisma.specializationTrack.findMany({
      where,
      include: {
        program: { select: { id: true, name: true, code: true } },
        regulation: { select: { id: true, name: true, code: true } },
        electiveGroups: { select: { id: true, name: true, code: true, semester: true } },
        _count: { select: { studentTracks: true } },
      },
      orderBy: [{ chooseInSemester: 'asc' }, { name: 'asc' }],
    });
  }

  async upsertTrack(tenantId: string, dto: any) {
    if (!dto.programId || !dto.regulationId || !dto.name?.trim() || !dto.code?.trim()) {
      throw new BadRequestException('programId, regulationId, name, and code are required.');
    }
    const data = {
      tenantId,
      programId: dto.programId,
      regulationId: dto.regulationId,
      name: String(dto.name).trim(),
      code: String(dto.code).trim().toUpperCase(),
      minCredits: Number(dto.minCredits ?? 0),
      chooseInSemester: Number(dto.chooseInSemester || 3),
      maxStudents: dto.maxStudents !== undefined && dto.maxStudents !== null && dto.maxStudents !== ''
        ? Number(dto.maxStudents)
        : null,
      status: String(dto.status || 'ACTIVE').toUpperCase(),
    };
    if (dto.id) {
      const existing = await this.prisma.specializationTrack.findFirst({ where: { id: dto.id, tenantId } });
      if (!existing) throw new NotFoundException('Specialization track not found.');
      return this.prisma.specializationTrack.update({ where: { id: dto.id }, data });
    }
    return this.prisma.specializationTrack.create({ data });
  }

  async deleteTrack(tenantId: string, id: string) {
    const existing = await this.prisma.specializationTrack.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Specialization track not found.');
    return this.prisma.specializationTrack.delete({ where: { id } });
  }

  async getStudentTracks(tenantId: string, query: any = {}) {
    const where: any = { tenantId };
    if (query.trackId) where.trackId = query.trackId;
    if (query.studentId) where.studentId = query.studentId;
    if (query.status && query.status !== 'ALL') where.status = String(query.status).toUpperCase();
    return this.prisma.studentTrack.findMany({
      where,
      include: {
        student: {
          select: { id: true, rollNumber: true, firstName: true, lastName: true, currentSemester: true, programId: true },
        },
        track: { select: { id: true, name: true, code: true, chooseInSemester: true, minCredits: true } },
      },
      orderBy: { chosenAt: 'desc' },
    });
  }

  async chooseTrack(tenantId: string, studentId: string, trackId: string, user?: any) {
    return this.prisma.$transaction(async (tx) => {
      const [student, track] = await Promise.all([
        tx.studentProfile.findFirst({ where: { id: studentId, tenantId } }),
        tx.specializationTrack.findFirst({ where: { id: trackId, tenantId } }),
      ]);
      if (!student) throw new NotFoundException('Student not found.');
      if (!track) throw new NotFoundException('Specialization track not found.');

      // Lock the track row so its seat count cannot be overshot by simultaneous requests.
      await tx.$queryRaw`SELECT "id" FROM "specialization_tracks" WHERE "id" = ${trackId}::uuid FOR UPDATE`;
      if (student.programId && track.programId !== student.programId) {
        throw new BadRequestException('This specialization track belongs to a different program.');
      }

      const existingApproved = await tx.studentTrack.findFirst({
        where: { tenantId, studentId, status: 'APPROVED' },
      });
      if (existingApproved && existingApproved.trackId !== trackId) {
        throw new BadRequestException('You already have an approved specialization track for this program.');
      }
      if (existingApproved && existingApproved.trackId === trackId) {
        return existingApproved;
      }

      if (track.maxStudents !== null && track.maxStudents !== undefined) {
        const count = await tx.studentTrack.count({
          where: { tenantId, trackId, status: 'APPROVED' },
        });
        if (count >= track.maxStudents) {
          throw new BadRequestException('Seats full for this specialization track.');
        }
      }

      const created = await tx.studentTrack.create({
        data: {
          tenantId,
          studentId,
          trackId,
          status: 'APPROVED',
          approvedBy: user?.id || user?.userId || user?.sub || null,
        },
      });
      await this.auditService?.log({
        tenantId,
        module: 'Academics',
        subModule: 'Specialization Tracks',
        action: 'CREATE',
        recordId: created.id,
        recordLabel: `${student.rollNumber || studentId} -> ${track.code}`,
        performedBy: user?.email || user?.name || 'System',
      });
      return created;
    });
  }

  async decideStudentTrack(tenantId: string, id: string, decision: string, reason?: string, user?: any) {
    const row = await this.prisma.studentTrack.findFirst({ where: { id, tenantId } });
    if (!row) throw new NotFoundException('Student track choice not found.');
    const next = String(decision || '').toUpperCase();
    if (!['APPROVED', 'REJECTED'].includes(next)) {
      throw new BadRequestException('Decision must be APPROVED or REJECTED.');
    }
    if (next === 'REJECTED' && !String(reason || '').trim()) {
      throw new BadRequestException('Reason is required when rejecting a specialization track.');
    }
    return this.prisma.studentTrack.update({
      where: { id },
      data: {
        status: next,
        approvedBy: user?.id || user?.userId || user?.sub || null,
        reason: reason ? String(reason).trim() : null,
      },
    });
  }

  // ==========================================
  // ELECTIVE GROUPS & SUBJECT ASSIGNMENT
  // ==========================================
  async getGroups(tenantId: string, query: any = {}) {
    const where: any = { tenantId };
    if (query.programId) where.programId = query.programId;
    if (query.regulationId) where.regulationId = query.regulationId;
    if (query.semester) where.semester = Number(query.semester);
    return this.prisma.electiveGroup.findMany({
      where,
      include: {
        program: { select: { id: true, name: true, code: true } },
        regulation: { select: { id: true, name: true, code: true } },
        track: { select: { id: true, name: true, code: true } },
        subjects: {
          select: {
            id: true,
            code: true,
            name: true,
            credits: true,
            category: true,
            maxSeats: true,
            offeredToProgramIds: true,
          },
          orderBy: { code: 'asc' },
        },
      },
      orderBy: [{ semester: 'asc' }, { code: 'asc' }],
    });
  }

  async upsertGroup(tenantId: string, dto: any) {
    if (!dto.programId || !dto.regulationId || !dto.name?.trim() || !dto.code?.trim() || !dto.semester) {
      throw new BadRequestException('programId, regulationId, semester, name, and code are required.');
    }
    const minChoose = Math.max(0, Number(dto.minChoose ?? 1));
    const maxChoose = Math.max(1, Number(dto.maxChoose ?? 1));
    if (minChoose > maxChoose) {
      throw new BadRequestException('minChoose cannot exceed maxChoose.');
    }
    const data = {
      tenantId,
      programId: dto.programId,
      regulationId: dto.regulationId,
      semester: Number(dto.semester),
      name: String(dto.name).trim(),
      code: String(dto.code).trim().toUpperCase(),
      category: String(dto.category || 'PROFESSIONAL_ELECTIVE').toUpperCase(),
      minChoose,
      maxChoose,
      creditsRequired: dto.creditsRequired !== undefined && dto.creditsRequired !== null && dto.creditsRequired !== ''
        ? Number(dto.creditsRequired)
        : null,
      trackId: dto.trackId || null,
    };
    if (dto.id) {
      const existing = await this.prisma.electiveGroup.findFirst({ where: { id: dto.id, tenantId } });
      if (!existing) throw new NotFoundException('Elective group not found.');
      return this.prisma.electiveGroup.update({ where: { id: dto.id }, data });
    }
    return this.prisma.electiveGroup.create({ data });
  }

  async deleteGroup(tenantId: string, id: string) {
    const existing = await this.prisma.electiveGroup.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Elective group not found.');
    await this.prisma.subject.updateMany({
      where: { tenantId, electiveGroupId: id },
      data: { electiveGroupId: null, category: 'CORE' },
    });
    return this.prisma.electiveGroup.delete({ where: { id } });
  }

  async assignSubjectsToGroup(
    tenantId: string,
    groupId: string,
    items: Array<{ subjectId: string; maxSeats?: number | null; offeredToProgramIds?: string[] | null }>,
  ) {
    const group = await this.prisma.electiveGroup.findFirst({ where: { id: groupId, tenantId } });
    if (!group) throw new NotFoundException('Elective group not found.');

    const selectedIds = new Set((items || []).map((i) => i.subjectId).filter(Boolean));
    await this.prisma.$transaction(async (tx) => {
      await tx.subject.updateMany({
        where: { tenantId, electiveGroupId: groupId, id: { notIn: Array.from(selectedIds) } },
        data: { electiveGroupId: null, category: 'CORE' },
      });
      for (const item of items || []) {
        if (!item.subjectId) continue;
        await tx.subject.updateMany({
          where: { id: item.subjectId, tenantId },
          data: {
            electiveGroupId: groupId,
            category: group.category,
            maxSeats: item.maxSeats !== undefined && item.maxSeats !== null && String(item.maxSeats) !== ''
              ? Number(item.maxSeats)
              : null,
            offeredToProgramIds: Array.isArray(item.offeredToProgramIds) ? item.offeredToProgramIds : undefined,
          },
        });
      }
    });
    return this.getGroups(tenantId, { programId: group.programId, regulationId: group.regulationId });
  }

  // ==========================================
  // REGISTRATION WINDOWS
  // ==========================================
  async getWindows(tenantId: string, query: any = {}) {
    const where: any = { tenantId };
    if (query.cohortId) where.cohortId = query.cohortId;
    if (query.academicYearId) where.academicYearId = query.academicYearId;
    if (query.semester) where.semester = Number(query.semester);
    if (query.status && query.status !== 'ALL') where.status = String(query.status).toUpperCase();
    return this.prisma.subjectRegistrationWindow.findMany({
      where,
      include: {
        cohort: { select: { id: true, name: true, programId: true, regulationId: true } },
        academicYear: { select: { id: true, name: true } },
        _count: { select: { registrations: true } },
      },
      orderBy: [{ opensAt: 'desc' }],
    });
  }

  async upsertWindow(tenantId: string, dto: any) {
    if (!dto.cohortId || !dto.academicYearId || !dto.semester || !dto.opensAt || !dto.closesAt) {
      throw new BadRequestException('cohortId, academicYearId, semester, opensAt, and closesAt are required.');
    }
    const opensAt = new Date(dto.opensAt);
    const closesAt = new Date(dto.closesAt);
    if (Number.isNaN(opensAt.getTime()) || Number.isNaN(closesAt.getTime()) || opensAt >= closesAt) {
      throw new BadRequestException('opensAt must be strictly before closesAt.');
    }
    const data = {
      tenantId,
      cohortId: dto.cohortId,
      academicYearId: dto.academicYearId,
      semester: Number(dto.semester),
      opensAt,
      closesAt,
      approvalMode: String(dto.approvalMode || 'AUTO').toUpperCase(),
      status: String(dto.status || 'OPEN').toUpperCase(),
    };
    if (dto.id) {
      const existing = await this.prisma.subjectRegistrationWindow.findFirst({ where: { id: dto.id, tenantId } });
      if (!existing) throw new NotFoundException('Registration window not found.');
      return this.prisma.subjectRegistrationWindow.update({ where: { id: dto.id }, data });
    }
    return this.prisma.subjectRegistrationWindow.create({ data });
  }

  async updateWindowStatus(tenantId: string, id: string, status: string, user?: any) {
    const win = await this.prisma.subjectRegistrationWindow.findFirst({ where: { id, tenantId } });
    if (!win) throw new NotFoundException('Registration window not found.');
    const next = String(status || '').toUpperCase();
    if (!['DRAFT', 'OPEN', 'CLOSED', 'FINALISED'].includes(next)) {
      throw new BadRequestException('Invalid status. Use DRAFT, OPEN, CLOSED, or FINALISED.');
    }
    const updated = await this.prisma.subjectRegistrationWindow.update({ where: { id }, data: { status: next } });
    await this.auditService?.log({
      tenantId,
      module: 'Academics',
      subModule: 'Elective Registration Window',
      action: 'UPDATE',
      recordId: id,
      oldValue: { status: win.status },
      newValue: { status: next },
      performedBy: user?.email || user?.name || 'Admin',
    });
    return updated;
  }

  // ==========================================
  // STUDENT PORTAL & REGISTRATIONS
  // ==========================================
  async getStudentPortalOptions(tenantId: string, studentId: string) {
    const student = await this.prisma.studentProfile.findFirst({
      where: { id: studentId, tenantId },
      include: {
        cohort: { select: { id: true, name: true, regulationId: true, academicYearId: true } },
        program: { select: { id: true, name: true, code: true } },
      },
    });
    if (!student) throw new NotFoundException('Student not found.');

    const semester = student.currentSemester || 1;
    let regulationId = student.cohort?.regulationId || null;
    if (!regulationId) {
      const regs = await this.prisma.regulation.findMany({
        where: { tenantId, status: { equals: 'active', mode: 'insensitive' } },
        select: { id: true },
        take: 2,
      });
      if (regs.length === 1) regulationId = regs[0].id;
    }

    const [window, tracks, myTracks, groups, openElectiveSubjects, myRegs] = await Promise.all([
      student.cohortId
        ? this.prisma.subjectRegistrationWindow.findFirst({
            where: { tenantId, cohortId: student.cohortId, semester, status: { in: ['OPEN', 'CLOSED', 'FINALISED'] } },
            orderBy: { opensAt: 'desc' },
          })
        : null,
      student.programId && regulationId
        ? this.prisma.specializationTrack.findMany({
            where: { tenantId, programId: student.programId, regulationId, status: 'ACTIVE' },
            orderBy: { name: 'asc' },
          })
        : [],
      this.prisma.studentTrack.findMany({
        where: { tenantId, studentId },
        include: { track: true },
        orderBy: { chosenAt: 'desc' },
      }),
      student.programId && regulationId
        ? this.prisma.electiveGroup.findMany({
            where: { tenantId, programId: student.programId, regulationId, semester },
            include: {
              track: { select: { id: true, name: true, code: true } },
              subjects: {
                where: { status: { equals: 'active', mode: 'insensitive' } },
                select: { id: true, code: true, name: true, credits: true, category: true, maxSeats: true, offeredToProgramIds: true },
                orderBy: { code: 'asc' },
              },
            },
            orderBy: { code: 'asc' },
          })
        : [],
      this.prisma.subject.findMany({
        where: {
          tenantId,
          semester,
          category: 'OPEN_ELECTIVE',
          status: { equals: 'active', mode: 'insensitive' },
        },
        select: {
          id: true,
          code: true,
          name: true,
          credits: true,
          category: true,
          maxSeats: true,
          offeredToProgramIds: true,
          electiveGroupId: true,
          programId: true,
        },
      }),
      this.prisma.studentSubjectRegistration.findMany({
        where: { tenantId, studentId, semester },
        include: {
          subject: { select: { id: true, code: true, name: true, credits: true, category: true } },
          electiveGroup: { select: { id: true, name: true, code: true } },
          electiveClass: { select: { id: true, name: true, room: true } },
        },
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    const approvedTrack = myTracks.find((t) => t.status === 'APPROVED') || null;
    const filteredGroups = groups.filter((g) => !g.trackId || !approvedTrack || g.trackId === approvedTrack.trackId);

    const allowedOpenElectives = openElectiveSubjects.filter((s) => {
      if (s.programId === student.programId) return true;
      const list = Array.isArray(s.offeredToProgramIds) ? s.offeredToProgramIds : [];
      return student.programId ? list.includes(student.programId) : false;
    });

    // Live seat counts for all candidate subjects in this semester
    const subjectIds = new Set<string>();
    filteredGroups.forEach((g) => g.subjects.forEach((s) => subjectIds.add(s.id)));
    allowedOpenElectives.forEach((s) => subjectIds.add(s.id));

    const academicYearId = window?.academicYearId || student.cohort?.academicYearId || null;
    const regCounts = subjectIds.size > 0 && academicYearId
      ? await this.prisma.studentSubjectRegistration.groupBy({
          by: ['subjectId'],
          where: {
            tenantId,
            academicYearId,
            subjectId: { in: Array.from(subjectIds) },
            status: { in: ['APPROVED', 'PENDING'] },
          },
          _count: { _all: true },
        })
      : [];
    const countMap = new Map(regCounts.map((r) => [r.subjectId, r._count._all]));

    const enrichSubject = (s: any) => {
      const taken = countMap.get(s.id) || 0;
      return {
        ...s,
        seatsTaken: taken,
        seatsLeft: s.maxSeats !== null && s.maxSeats !== undefined ? Math.max(0, s.maxSeats - taken) : null,
      };
    };

    return {
      student: {
        id: student.id,
        programId: student.programId,
        programName: student.program?.name,
        cohortId: student.cohortId,
        cohortName: student.cohort?.name,
        semester,
      },
      window,
      tracks,
      approvedTrack,
      myTracks,
      groups: filteredGroups.map((g) => ({ ...g, subjects: g.subjects.map(enrichSubject) })),
      openElectives: allowedOpenElectives.map(enrichSubject),
      registrations: myRegs,
    };
  }

  async registerSubject(tenantId: string, studentId: string, dto: any, user?: any) {
    const subjectId = dto.subjectId;
    if (!subjectId) throw new BadRequestException('subjectId is required.');
    const source = String(dto.source || 'SELF').toUpperCase();

    return this.prisma.$transaction(async (tx) => {
      const [student, subject] = await Promise.all([
        tx.studentProfile.findFirst({
          where: { id: studentId, tenantId },
          include: { cohort: { select: { id: true, academicYearId: true } } },
        }),
        tx.subject.findFirst({ where: { id: subjectId, tenantId } }),
      ]);
      if (!student) throw new NotFoundException('Student not found.');
      if (!subject) throw new NotFoundException('Subject not found.');

      // Row locks so two requests cannot both take the last seat, or both pass the choice limit.
      await tx.$queryRaw`SELECT "id" FROM "subjects" WHERE "id" = ${subjectId}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT "id" FROM "student_profiles" WHERE "id" = ${studentId}::uuid FOR UPDATE`;

      const semester = Number(dto.semester || subject.semester || student.currentSemester || 1);

      // Program eligibility check (own program OR open elective offered to student's program)
      if (subject.programId && student.programId && subject.programId !== student.programId) {
        const offered = Array.isArray(subject.offeredToProgramIds) ? subject.offeredToProgramIds : [];
        if (subject.category !== 'OPEN_ELECTIVE' || !offered.includes(student.programId)) {
          throw new BadRequestException('You are not eligible to register for a subject outside your program.');
        }
      }

      const window = dto.windowId
        ? await tx.subjectRegistrationWindow.findFirst({ where: { id: dto.windowId, tenantId } })
        : student.cohortId
          ? await tx.subjectRegistrationWindow.findFirst({
              where: { tenantId, cohortId: student.cohortId, semester },
              orderBy: { opensAt: 'desc' },
            })
          : null;

      if (source === 'SELF') {
        if (!window || window.status !== 'OPEN') {
          throw new BadRequestException('Subject registration window is not currently OPEN.');
        }
        const now = new Date();
        if (now < window.opensAt || now > window.closesAt) {
          throw new BadRequestException('Subject registration window is outside its open dates.');
        }
      }

      const academicYearId = dto.academicYearId || window?.academicYearId || student.cohort?.academicYearId;
      if (!academicYearId) {
        throw new BadRequestException('Academic year could not be resolved for this registration.');
      }

      const electiveGroupId = dto.electiveGroupId || subject.electiveGroupId || null;
      if (electiveGroupId) {
        const group = await tx.electiveGroup.findFirst({ where: { id: electiveGroupId, tenantId } });
        if (group) {
          const activeInGroup = await tx.studentSubjectRegistration.count({
            where: {
              tenantId,
              studentId,
              electiveGroupId,
              academicYearId,
              status: { in: ['PENDING', 'APPROVED'] },
              subjectId: { not: subjectId },
            },
          });
          if (activeInGroup >= group.maxChoose) {
            throw new BadRequestException(
              `Choice limit reached for ${group.name} (max ${group.maxChoose}). Withdraw another choice first.`,
            );
          }
        }
      }

      // Transaction-safe seat check
      if (subject.maxSeats !== null && subject.maxSeats !== undefined) {
        const taken = await tx.studentSubjectRegistration.count({
          where: {
            tenantId,
            subjectId,
            academicYearId,
            status: { in: ['APPROVED', 'PENDING'] },
            studentId: { not: studentId },
          },
        });
        if (taken >= subject.maxSeats) {
          throw new BadRequestException('Seats full for this subject.');
        }
      }

      const autoApprove = source !== 'SELF' || !window || window.approvalMode === 'AUTO';
      const status = autoApprove ? 'APPROVED' : 'PENDING';

      const saved = await tx.studentSubjectRegistration.upsert({
        where: {
          studentId_subjectId_academicYearId: { studentId, subjectId, academicYearId },
        },
        update: {
          status,
          source,
          electiveGroupId,
          windowId: window?.id || null,
          semester,
          preferenceRank: dto.preferenceRank ? Number(dto.preferenceRank) : null,
          reason: null,
          decidedBy: autoApprove ? user?.id || user?.userId || user?.sub || null : null,
          decidedAt: autoApprove ? new Date() : null,
        },
        create: {
          tenantId,
          studentId,
          subjectId,
          electiveGroupId,
          windowId: window?.id || null,
          academicYearId,
          semester,
          status,
          source,
          preferenceRank: dto.preferenceRank ? Number(dto.preferenceRank) : null,
          decidedBy: autoApprove ? user?.id || user?.userId || user?.sub || null : null,
          decidedAt: autoApprove ? new Date() : null,
        },
      });

      await this.auditService?.log({
        tenantId,
        module: 'Academics',
        subModule: 'Subject Registration',
        action: 'CREATE',
        recordId: saved.id,
        recordLabel: `${student.rollNumber || studentId} -> ${subject.code} (${status})`,
        performedBy: user?.email || user?.name || 'Student',
      });
      return saved;
    });
  }

  async withdrawRegistration(tenantId: string, id: string, reason: string, user?: any) {
    const reg = await this.prisma.studentSubjectRegistration.findFirst({
      where: { id, tenantId },
      include: { window: true, subject: { select: { code: true } } },
    });
    if (!reg) throw new NotFoundException('Registration not found.');

    const role = String(user?.role || '').toUpperCase().replace(/-/g, '_');
    const isAdmin = ['CAMPUS_ADMIN', 'SUPER_ADMIN', 'ADMIN'].includes(role);
    if (!isAdmin && user?.studentId && reg.studentId !== user.studentId) {
      throw new ForbiddenException('You may only withdraw your own registration.');
    }

    if (reg.window?.status === 'FINALISED') {
      if (!isAdmin) {
        throw new BadRequestException('Registration window is finalised. Contact Admin to make changes.');
      }
      if (!String(reason || '').trim()) {
        throw new BadRequestException('A reason is required to withdraw after the window is finalised.');
      }
    }

    // Block withdrawal if marks already entered for this student & subject
    const [hasInternalMark, hasExamMark] = await Promise.all([
      this.prisma.continuousAssessmentMark.findFirst({
        where: {
          tenantId,
          studentId: reg.studentId,
          assessment: { subjectId: reg.subjectId },
        },
      }),
      this.prisma.examMark.findFirst({
        where: {
          tenantId,
          studentId: reg.studentId,
          schedule: { subjectId: reg.subjectId },
        },
      }),
    ]);
    if (hasInternalMark || hasExamMark) {
      throw new BadRequestException('Cannot withdraw: marks have already been entered for this subject.');
    }

    const updated = await this.prisma.studentSubjectRegistration.update({
      where: { id },
      data: {
        status: 'WITHDRAWN',
        reason: String(reason || 'Withdrawn').trim(),
        decidedBy: user?.id || user?.userId || user?.sub || null,
        decidedAt: new Date(),
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Academics',
      subModule: 'Subject Registration',
      action: 'UPDATE',
      recordId: id,
      oldValue: { status: reg.status },
      newValue: { status: 'WITHDRAWN', reason: updated.reason },
      performedBy: user?.email || user?.name || 'User',
    });
    return updated;
  }

  private async resolveHodDepartmentIds(tenantId: string, user?: any): Promise<string[] | null> {
    if (!user) return null;
    const role = String(user?.baseRole || user?.role || '').toUpperCase().replace(/-/g, '_');
    if (role === 'SUPER_ADMIN' || role === 'CAMPUS_ADMIN' || Boolean(user?.isOrgAdmin)) {
      return null;
    }
    if (role === 'STAFF') {
      return null;
    }
    const staff = await this.prisma.staffProfile.findFirst({
      where: {
        tenantId,
        OR: [
          ...(user?.id || user?.userId || user?.sub ? [{ userId: user.id || user.userId || user.sub }] : []),
          ...(user?.email ? [{ email: { equals: String(user.email), mode: 'insensitive' as const } }] : []),
        ],
      },
      select: { id: true },
    });
    if (!staff) {
      throw new ForbiddenException('Only Department HODs or Admins can access elective registrations.');
    }
    const depts = await this.prisma.department.findMany({
      where: { tenantId, headStaffId: staff.id },
      select: { id: true },
    });
    if (depts.length === 0) {
      throw new ForbiddenException('Only Department HODs or Admins can approve or view elective registrations.');
    }
    return depts.map((d) => d.id);
  }

  async decideRegistration(tenantId: string, id: string, decision: string, reason?: string, user?: any) {
    const hodDeptIds = await this.resolveHodDepartmentIds(tenantId, user);
    const next = String(decision || '').toUpperCase();
    if (!['APPROVED', 'REJECTED'].includes(next)) {
      throw new BadRequestException('Decision must be APPROVED or REJECTED.');
    }
    if (next === 'REJECTED' && !String(reason || '').trim()) {
      throw new BadRequestException('Reason is required when rejecting a subject registration.');
    }

    return this.prisma.$transaction(async (tx) => {
      const reg = await tx.studentSubjectRegistration.findFirst({
        where: { id, tenantId },
        include: { subject: true },
      });
      if (!reg) throw new NotFoundException('Registration not found.');
      if (hodDeptIds !== null && (!reg.subject?.departmentId || !hodDeptIds.includes(reg.subject.departmentId))) {
        throw new ForbiddenException('You can only decide elective registrations for subjects in your own department.');
      }

      if (next === 'APPROVED' && reg.subject.maxSeats !== null && reg.subject.maxSeats !== undefined) {
        const taken = await tx.studentSubjectRegistration.count({
          where: {
            tenantId,
            subjectId: reg.subjectId,
            academicYearId: reg.academicYearId,
            status: 'APPROVED',
            id: { not: reg.id },
          },
        });
        if (taken >= reg.subject.maxSeats) {
          throw new BadRequestException('Seats full for this subject.');
        }
      }

      const updated = await tx.studentSubjectRegistration.update({
        where: { id },
        data: {
          status: next,
          reason: reason ? String(reason).trim() : null,
          decidedBy: user?.id || user?.userId || user?.sub || null,
          decidedAt: new Date(),
        },
      });
      await this.auditService?.log({
        tenantId,
        module: 'Academics',
        subModule: 'Subject Registration',
        action: 'UPDATE',
        recordId: id,
        oldValue: { status: reg.status },
        newValue: { status: next, reason: updated.reason },
        performedBy: user?.email || user?.name || 'Admin',
      });
      try {
        const stu = await tx.studentProfile.findFirst({
          where: { id: reg.studentId, tenantId },
          select: { userId: true },
        });
        if (stu?.userId) {
          await tx.notification.create({
            data: {
              tenantId,
              userId: stu.userId,
              title: `Elective Registration ${next === 'APPROVED' ? 'Approved' : 'Rejected'}`,
              message: `Your registration for ${reg.subject?.code || ''} ${reg.subject?.name || 'elective'} was ${next.toLowerCase()}${updated.reason ? `: ${updated.reason}` : '.'}`,
              type: next === 'APPROVED' ? 'success' : 'warning',
            },
          });
        }
      } catch {
        // non-fatal
      }
      return updated;
    });
  }

  async listRegistrations(tenantId: string, query: any = {}, user?: any) {
    const hodDeptIds = await this.resolveHodDepartmentIds(tenantId, user);
    const where: any = { tenantId };
    if (hodDeptIds !== null) {
      where.subject = { departmentId: { in: hodDeptIds } };
    }
    if (query.windowId) where.windowId = query.windowId;
    if (query.academicYearId) where.academicYearId = query.academicYearId;
    if (query.subjectId) where.subjectId = query.subjectId;
    if (query.semester) where.semester = Number(query.semester);
    if (query.status && query.status !== 'ALL') where.status = String(query.status).toUpperCase();
    return this.prisma.studentSubjectRegistration.findMany({
      where,
      include: {
        student: {
          select: {
            id: true,
            rollNumber: true,
            firstName: true,
            lastName: true,
            programId: true,
            sectionId: true,
            program: { select: { name: true, code: true } },
            section: { select: { name: true } },
          },
        },
        subject: { select: { id: true, code: true, name: true, credits: true, maxSeats: true, category: true } },
        electiveGroup: { select: { id: true, name: true, code: true } },
        electiveClass: { select: { id: true, name: true } },
      },
      orderBy: [{ createdAt: 'desc' }],
    });
  }

  async bulkAssign(
    tenantId: string,
    dto: { academicYearId: string; semester: number; rows: Array<{ rollNumber: string; subjectCode: string }> },
    user?: any,
  ) {
    if (!dto.academicYearId || !dto.semester || !Array.isArray(dto.rows)) {
      throw new BadRequestException('academicYearId, semester, and rows are required.');
    }
    let assigned = 0;
    const errors: Array<{ row: number; rollNumber: string; subjectCode: string; error: string }> = [];

    for (let i = 0; i < dto.rows.length; i++) {
      const r = dto.rows[i];
      const roll = String(r.rollNumber || '').trim();
      const code = String(r.subjectCode || '').trim();
      if (!roll || !code) {
        errors.push({ row: i + 1, rollNumber: roll, subjectCode: code, error: 'Missing rollNumber or subjectCode' });
        continue;
      }
      try {
        const student = await this.prisma.studentProfile.findFirst({
          where: { tenantId, rollNumber: { equals: roll, mode: 'insensitive' } },
        });
        if (!student) throw new Error(`Student ${roll} not found`);

        const subject = await this.prisma.subject.findFirst({
          where: {
            tenantId,
            code: { equals: code, mode: 'insensitive' },
            OR: [
              { programId: student.programId },
              { category: 'OPEN_ELECTIVE' },
            ],
          },
        });
        if (!subject) throw new Error(`Subject ${code} not found`);

        await this.registerSubject(
          tenantId,
          student.id,
          {
            subjectId: subject.id,
            academicYearId: dto.academicYearId,
            semester: Number(dto.semester),
            source: 'BULK',
          },
          user,
        );
        assigned++;
      } catch (err: any) {
        errors.push({ row: i + 1, rollNumber: roll, subjectCode: code, error: err?.message || 'Failed' });
      }
    }
    return { assigned, skipped: errors.length, errors };
  }

  // ==========================================
  // ELECTIVE CLASSES, ALLOCATION & TIMETABLE
  // ==========================================
  async getClasses(tenantId: string, query: any = {}) {
    const where: any = { tenantId };
    if (query.academicYearId) where.academicYearId = query.academicYearId;
    if (query.subjectId) where.subjectId = query.subjectId;
    if (query.semester) where.semester = Number(query.semester);
    const classes = await this.prisma.electiveClass.findMany({
      where,
      include: {
        subject: { select: { id: true, code: true, name: true, credits: true, category: true } },
        academicYear: { select: { id: true, name: true } },
        registrations: {
          where: { status: 'APPROVED' },
          include: {
            student: { select: { id: true, rollNumber: true, firstName: true, lastName: true, sectionId: true } },
          },
        },
      },
      orderBy: [{ semester: 'asc' }, { name: 'asc' }],
    });
    const classIds = classes.map((c) => c.id);
    const allocs = classIds.length
      ? await this.prisma.facultySubjectAllocation.findMany({
          where: { tenantId, electiveClassId: { in: classIds } },
          include: { staff: { select: { id: true, firstName: true, lastName: true, employeeCode: true } } },
        })
      : [];
    const allocMap = new Map<string, typeof allocs>();
    allocs.forEach((a) => {
      if (!a.electiveClassId) return;
      const list = allocMap.get(a.electiveClassId) || [];
      list.push(a);
      allocMap.set(a.electiveClassId, list);
    });
    return classes.map((c) => ({ ...c, allocations: allocMap.get(c.id) || [] }));
  }

  async formClasses(tenantId: string, dto: { academicYearId: string; semester: number; subjectIds?: string[] }, user?: any) {
    if (!dto.academicYearId || !dto.semester) {
      throw new BadRequestException('academicYearId and semester are required.');
    }
    const where: any = {
      tenantId,
      academicYearId: dto.academicYearId,
      semester: Number(dto.semester),
      status: 'APPROVED',
    };
    if (Array.isArray(dto.subjectIds) && dto.subjectIds.length > 0) {
      where.subjectId = { in: dto.subjectIds };
    }

    const approved = await this.prisma.studentSubjectRegistration.findMany({
      where,
      include: {
        student: { select: { id: true, sectionId: true } },
        subject: { select: { id: true, code: true, name: true, maxSeats: true } },
      },
    });

    // Group by subjectId — subjects with 0 approved registrations create NO class
    const bySubject = new Map<string, typeof approved>();
    for (const reg of approved) {
      const list = bySubject.get(reg.subjectId) || [];
      list.push(reg);
      bySubject.set(reg.subjectId, list);
    }

    const createdClasses: any[] = [];
    await this.prisma.$transaction(async (tx) => {
      for (const [subjectId, regs] of bySubject.entries()) {
        if (!regs.length) continue;
        const subject = regs[0].subject;
        const sectionIds = Array.from(new Set(regs.map((r) => r.student?.sectionId).filter(Boolean)));
        let cls = await tx.electiveClass.findFirst({
          where: {
            tenantId,
            subjectId,
            academicYearId: dto.academicYearId,
            semester: Number(dto.semester),
          },
        });
        if (!cls) {
          cls = await tx.electiveClass.create({
            data: {
              tenantId,
              subjectId,
              academicYearId: dto.academicYearId,
              semester: Number(dto.semester),
              name: `${subject.code} Elective Batch`,
              sectionIds,
              capacity: subject.maxSeats || regs.length,
              status: 'ACTIVE',
            },
          });
        } else {
          cls = await tx.electiveClass.update({
            where: { id: cls.id },
            data: { sectionIds, capacity: subject.maxSeats || Math.max(cls.capacity || 0, regs.length) },
          });
        }

        await tx.studentSubjectRegistration.updateMany({
          where: { id: { in: regs.map((r) => r.id) } },
          data: { electiveClassId: cls.id },
        });
        createdClasses.push(cls);
      }
    });

    await this.auditService?.log({
      tenantId,
      module: 'Academics',
      subModule: 'Elective Classes',
      action: 'CREATE',
      recordLabel: `Formed ${createdClasses.length} elective classes (Sem ${dto.semester})`,
      performedBy: user?.email || user?.name || 'Admin',
    });

    return { count: createdClasses.length, classes: createdClasses };
  }

  async assignClassTeachingAndSlot(tenantId: string, classId: string, dto: any) {
    const cls = await this.prisma.electiveClass.findFirst({
      where: { id: classId, tenantId },
      include: { academicYear: true },
    });
    if (!cls) throw new NotFoundException('Elective class not found.');

    const updated = await this.prisma.electiveClass.update({
      where: { id: classId },
      data: {
        room: dto.room !== undefined ? dto.room : cls.room,
        capacity: dto.capacity !== undefined ? Number(dto.capacity) : cls.capacity,
      },
    });

    if (dto.staffId) {
      const acadYearName = cls.academicYear?.name || '';
      const existingAlloc = await this.prisma.facultySubjectAllocation.findFirst({
        where: { tenantId, electiveClassId: cls.id },
      });
      if (existingAlloc) {
        await this.prisma.facultySubjectAllocation.update({
          where: { id: existingAlloc.id },
          data: { staffId: dto.staffId, status: 'ACTIVE' },
        });
      } else {
        await this.prisma.facultySubjectAllocation.create({
          data: {
            tenantId,
            staffId: dto.staffId,
            subjectId: cls.subjectId,
            electiveClassId: cls.id,
            cohortName: cls.name,
            semesterName: `Semester ${cls.semester}`,
            academicYear: acadYearName,
            status: 'ACTIVE',
          },
        });
      }
    }

    if (dto.day && dto.periodId) {
      const existingSlot = await this.prisma.timetableSlot.findFirst({
        where: { tenantId, electiveClassId: cls.id, day: dto.day, periodId: dto.periodId, archivedAt: null },
      });
      if (!existingSlot) {
        await this.prisma.timetableSlot.create({
          data: {
            tenantId,
            day: dto.day,
            periodId: dto.periodId,
            subjectId: cls.subjectId,
            staffId: dto.staffId || null,
            room: dto.room || cls.room || null,
            academicYear: cls.academicYear?.name || null,
            semester: cls.semester,
            electiveClassId: cls.id,
          },
        });
      }
    }

    return updated;
  }
}
