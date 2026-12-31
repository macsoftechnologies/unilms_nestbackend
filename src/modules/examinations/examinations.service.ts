import { Injectable, NotFoundException, BadRequestException, ConflictException, ForbiddenException, InternalServerErrorException, Optional } from '@nestjs/common';
import { SmsService } from '../sms/sms.service';
import * as fs from 'fs';
import * as path from 'path';
import { PrismaService } from '../../prisma/prisma.service';
import { formatDateDDMMYYYY } from '../../common/helpers/export.helper';
import { assertSameTenant } from '../../common/tenant-scope';
import { AuditService } from '../../common/audit/audit.service';
import { getStudentAttendance, getActiveAcademicYear, eligibilityFromAttendance } from '../../common/helpers/attendance-calc.helper';
import { getTenantExemptionsMap, parseExemptionIds } from '../../common/helpers/student-subjects.helper';
import { computeSubjectResult, isResultExam, loadInternalPctMap, rulesFromRegulation, revaluedMarks } from '../../common/helpers/result-calc.helper';
import { computeStudentCgpaAndBacklogs, gradePointsForMark } from '../../common/helpers/student-academics.helper';
import { generateTenantInvoiceNumber } from '../../common/helpers/invoice-number.helper';
import {
  ListQuery,
  parsePaging,
  isPagedRequest,
  pagedResult,
} from '../../common/helpers/paging.helper';

@Injectable()
export class ExaminationsService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly auditService?: AuditService,
    @Optional() private readonly sms?: SmsService,
  ) {}

  /** Version 1.1: SMS to students (and parents) of the exam's programme and semester. Never blocks the action. */
  private smsExamAudience(tenantId: string, exam: { id: string; title: string; programId?: string | null; semester?: number | null; startDate?: Date | null }, event: 'EXAM_ANNOUNCED' | 'RESULTS_PUBLISHED', fromMarks = false) {
    if (!this.sms) return;
    const sms = this.sms;
    setTimeout(async () => {
      try {
        if (!(await sms.isEventOn(tenantId, event))) return;
        let studentIds: string[] = [];
        if (fromMarks) {
          const marks = await this.prisma.examMark.findMany({ where: { tenantId, schedule: { examId: exam.id } }, select: { studentId: true }, distinct: ['studentId'] });
          studentIds = marks.map((m) => m.studentId).filter(Boolean) as string[];
        } else if (exam.programId) {
          const st = await this.prisma.studentProfile.findMany({ where: { tenantId, programId: exam.programId, currentSemester: exam.semester || undefined, status: { in: ['Active', 'active', 'ACTIVE'] } }, select: { id: true } });
          studentIds = st.map((s) => s.id);
        }
        if (!studentIds.length) return;
        const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { name: true } });
        const recipients = await sms.studentAndParentRecipients(tenantId, studentIds);
        const vars = event === 'EXAM_ANNOUNCED'
          ? [exam.title, exam.startDate ? new Date(exam.startDate).toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata' }) : 'the announced date']
          : [exam.title, tenant?.name || 'College'];
        await sms.sendEvent(tenantId, event, recipients, vars);
      } catch { /* logged inside SmsService */ }
    }, 0);
  }

  private async ensureAcademicYearBelongsToTenant(tenantId: string, academicYear: string) {
    const year = await this.prisma.academicYear.findFirst({
      where: { tenantId, name: academicYear },
      select: { id: true },
    });
    if (!year) {
      throw new BadRequestException('Select an academic year configured for this institution.');
    }
  }

  // --- EXAM CYCLES ---
  async findAllExams(tenantId: string) {
    return this.prisma.exam.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
      include: {
        _count: { select: { schedules: true } },
      },
    });
  }

  async createExam(tenantId: string, dto: {
    title?: string;
    name?: string;
    examType?: string;
    type?: string;
    academicYear?: string;
    semester?: number;
    startDate?: string;
    endDate?: string;
    examFee?: number | string;
    programId?: string;
    regulationId?: string;
    description?: string;
  }) {
    const title = dto.title || dto.name;
    if (!title) {
      throw new BadRequestException('Exam title is required.');
    }
    if (dto.academicYear !== undefined && typeof dto.academicYear !== 'string') {
      throw new BadRequestException('Academic year must be a configured year name.');
    }
    let academicYear = dto.academicYear?.trim();
    if (!academicYear) {
      const activeYear = await getActiveAcademicYear(this.prisma, tenantId);
      if (!activeYear) {
        throw new BadRequestException('Set an active academic year first.');
      }
      academicYear = activeYear.name;
    }
    await this.ensureAcademicYearBelongsToTenant(tenantId, academicYear);

    const parseSemester = (semVal: any, termVal?: any): number => {
      if (semVal !== undefined && semVal !== null && String(semVal).trim() !== '') {
        const parsed = parseInt((String(semVal).match(/\d+/) || [''])[0], 10);
        if (Number.isFinite(parsed) && parsed > 0) return parsed;
      }
      if (typeof termVal === 'string' && termVal.trim()) {
        const parsed = parseInt((termVal.match(/\d+/) || [''])[0], 10);
        if (Number.isFinite(parsed) && parsed > 0) return parsed;
      }
      return 1;
    };

    const startDate = dto.startDate ? new Date(dto.startDate) : null;
    const endDate = dto.endDate ? new Date(dto.endDate) : null;
    if (startDate && endDate && endDate < startDate) {
      throw new BadRequestException('Exam end date cannot be before start date.');
    }

    await assertSameTenant(this.prisma, tenantId, [
      ['program', dto.programId || null, 'Program'],
      ['regulation', dto.regulationId || null, 'Regulation'],
    ]);

    const created = await this.prisma.exam.create({
      data: {
        tenantId,
        title,
        examType: dto.examType || dto.type || 'REGULAR',
        academicYear,
        semester: parseSemester(dto.semester, (dto as any).term),
        examFee: dto.examFee !== undefined && dto.examFee !== '' ? Number(dto.examFee) : 0,
        programId: dto.programId || null,
        regulationId: dto.regulationId || null,
        description: dto.description || null,
        startDate,
        endDate,
        status: 'PUBLISHED',
        resultsPublished: false,
      },
      include: {
        _count: { select: { schedules: true } },
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Examinations & Marks',
      subModule: 'Exam Cycles',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Exam: ${created.title} (${created.examType}, Sem ${created.semester})`,
    });
    this.smsExamAudience(tenantId, created, 'EXAM_ANNOUNCED');
    return created;
  }

  async updateExam(tenantId: string, id: string, dto: any) {
    const existing = await this.prisma.exam.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Exam cycle not found.');

    if (dto.academicYear !== undefined && typeof dto.academicYear !== 'string') {
      throw new BadRequestException('Academic year must be a configured year name.');
    }
    const academicYear = typeof dto.academicYear === 'string' ? dto.academicYear.trim() : '';
    if (academicYear && academicYear !== existing.academicYear) {
      await this.ensureAcademicYearBelongsToTenant(tenantId, academicYear);
    }

    const parsedTermSem =
      dto.semester !== undefined && dto.semester !== null && String(dto.semester).trim() !== ''
        ? parseInt(String(dto.semester).replace(/\D/g, ''), 10) || existing.semester
        : typeof dto.term === 'string' && dto.term.trim()
        ? parseInt((dto.term.match(/\d+/) || [''])[0], 10) || existing.semester
        : existing.semester;

    const nextProgramId = dto.programId !== undefined ? (dto.programId || null) : (existing as any).programId;
    const nextRegulationId = dto.regulationId !== undefined ? (dto.regulationId || null) : (existing as any).regulationId;
    await assertSameTenant(this.prisma, tenantId, [
      ['program', nextProgramId, 'Program'],
      ['regulation', nextRegulationId, 'Regulation'],
    ]);

    const updated = await this.prisma.exam.update({
      where: { id },
      data: {
        title: dto.title || dto.name || existing.title,
        examType: dto.examType || dto.type || existing.examType,
        academicYear: academicYear || existing.academicYear,
        semester: parsedTermSem,
        examFee: dto.examFee !== undefined && dto.examFee !== '' ? Number(dto.examFee) : existing.examFee,
        programId: nextProgramId,
        regulationId: nextRegulationId,
        description: dto.description !== undefined ? (dto.description || null) : (existing as any).description,
        startDate: dto.startDate ? new Date(dto.startDate) : existing.startDate,
        endDate: dto.endDate ? new Date(dto.endDate) : existing.endDate,
        status: dto.status || existing.status,
      },
    });
    await this.auditService?.logDiff({
      tenantId,
      module: 'Examinations & Marks',
      subModule: 'Exam Cycles',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Exam: ${updated.title}`,
      before: existing,
      after: updated,
      fields: ['title', 'examType', 'academicYear', 'semester', 'status'],
    });
    return updated;
  }

  async deleteExam(tenantId: string, id: string) {
    const existing = await this.prisma.exam.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Exam cycle not found.');

    await this.prisma.exam.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'Examinations & Marks',
      subModule: 'Exam Cycles',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Exam deleted: ${existing.title}`,
      oldValue: existing.title,
    });
    return { success: true, message: `Exam cycle "${existing.title}" deleted.` };
  }

  async publishExamResults(tenantId: string, examId: string, published: boolean, publishDate?: string) {
    const existing = await this.prisma.exam.findFirst({
      where: { id: examId, tenantId },
      include: { schedules: { include: { subject: { select: { id: true, code: true, name: true } } } } },
    });
    if (!existing) throw new NotFoundException('Exam cycle not found.');

    if (published) {
      const todayEnd = new Date();
      todayEnd.setHours(23, 59, 59, 999);
      const lastSchedDate = (existing.schedules || []).reduce<Date | null>((maxD, s) => {
        if (!s.date) return maxD;
        const d = new Date(s.date);
        return !maxD || d > maxD ? d : maxD;
      }, null);
      const effectiveLastDate = lastSchedDate || (existing.endDate ? new Date(existing.endDate) : null);
      if (effectiveLastDate && effectiveLastDate.getTime() > todayEnd.getTime()) {
        throw new BadRequestException(
          `Results cannot be published before the last exam date (${effectiveLastDate.toLocaleDateString('en-GB')}).`,
        );
      }

      // Check that subjects with external marks also have internal marks when regulation requires internal share
      const schedIds = (existing.schedules || []).map((s) => s.id);
      if (schedIds.length > 0 && isResultExam(existing.examType)) {
        const subjectIds = Array.from(new Set((existing.schedules || []).map((s) => s.subjectId).filter(Boolean)));
        const [marksCountBySubject, assessments] = await Promise.all([
          this.prisma.examMark.groupBy({
            by: ['scheduleId'],
            where: { tenantId, scheduleId: { in: schedIds } },
            _count: { _all: true },
          }),
          this.prisma.continuousAssessment.findMany({
            where: { tenantId, subjectId: { in: subjectIds } },
            select: { subjectId: true, _count: { select: { marks: true } } },
          }),
        ]);
        const schedHasMarks = new Set(marksCountBySubject.filter((m) => m._count._all > 0).map((m) => m.scheduleId));
        const subjHasInternal = new Set(assessments.filter((a) => a._count.marks > 0).map((a) => a.subjectId));
        const missingInternal = (existing.schedules || [])
          .filter((s) => schedHasMarks.has(s.id) && !subjHasInternal.has(s.subjectId))
          .map((s) => s.subject?.code || s.subject?.name || s.subjectId);
        if (missingInternal.length > 0) {
          throw new BadRequestException(
            `Internal (CIE) marks are missing for: ${Array.from(new Set(missingInternal)).join(', ')}. Enter internal marks before publishing results.`,
          );
        }
      }
    }

    const pubDate = published ? (publishDate ? new Date(publishDate) : new Date()) : null;
    const updated = await this.prisma.exam.update({
      where: { id: examId },
      data: {
        resultsPublished: published,
        resultsPublishedAt: pubDate,
      },
      include: { _count: { select: { schedules: true } } },
    });

    await this.auditService?.log({
      tenantId,
      module: 'Examinations & Marks',
      subModule: 'Exam Cycles',
      action: 'UPDATE',
      recordId: examId,
      recordLabel: `${published ? 'Published' : 'Unpublished'} results for ${existing.title}`,
      fieldChanged: 'resultsPublished',
      oldValue: String(existing.resultsPublished),
      newValue: String(published),
    });
    if (published && !existing.resultsPublished) this.smsExamAudience(tenantId, existing, 'RESULTS_PUBLISHED', true);

    return updated;
  }

  // --- EXAM SCHEDULES & TIMETABLE ---
  async findSchedules(tenantId: string, examId?: string) {
    const where: any = { tenantId };
    if (examId && examId !== 'undefined' && examId !== 'null' && examId !== 'ALL') where.examId = examId;

    const schedules = await this.prisma.examSchedule.findMany({
      where,
      orderBy: [{ date: 'asc' }, { startTime: 'asc' }],
      include: {
        exam: { select: { id: true, title: true, examType: true, academicYear: true, startDate: true, endDate: true, resultsPublished: true } },
        subject: { select: { id: true, name: true, code: true, credits: true, departmentId: true } },
        evaluator: { select: { id: true, firstName: true, lastName: true, email: true } },
        _count: { select: { marks: true } },
      },
    });

    return schedules.map(s => ({
      ...s,
      hallRoomNo: s.venue,
      passingMarks: s.passMarks,
      evaluatorName: s.evaluator ? `${s.evaluator.firstName} ${s.evaluator.lastName || ''}`.trim() : null,
      subject_name: s.subject ? `${s.subject.name} (${s.subject.code})` : 'Subject',
      exam_name: s.exam?.title || 'Exam',
    }));
  }

  private assertDateInExamWindow(dateStr: string | Date, exam: { title?: string; startDate?: Date | null; endDate?: Date | null }) {
    const toIsoDay = (d: string | Date) => new Date(d).toISOString().slice(0, 10);
    const slotDay = toIsoDay(dateStr);
    if (exam.startDate) {
      const startDay = toIsoDay(exam.startDate);
      if (slotDay < startDay) {
        throw new BadRequestException(
          `Exam slot date (${slotDay}) cannot be before the exam cycle start date (${startDay}) for "${exam.title || 'this cycle'}".`,
        );
      }
    }
    if (exam.endDate) {
      const endDay = toIsoDay(exam.endDate);
      if (slotDay > endDay) {
        throw new BadRequestException(
          `Exam slot date (${slotDay}) cannot be after the exam cycle end date (${endDay}) for "${exam.title || 'this cycle'}".`,
        );
      }
    }
  }

  private parseTimeToMinutes(raw: string): number | null {
    const s = String(raw || '').trim().toUpperCase();
    const m = s.match(/^(\d{1,2}):(\d{2})(?:\s*(AM|PM))?$/);
    if (!m) return null;
    let h = Number(m[1]);
    const min = Number(m[2]);
    if (m[3] === 'PM' && h < 12) h += 12;
    if (m[3] === 'AM' && h === 12) h = 0;
    return h * 60 + min;
  }

  private async assertNoExamScheduleClash(
    tenantId: string,
    opts: { examId: string; subjectId: string; date: string | Date; startTime: string; endTime: string; venue?: string | null; excludeId?: string },
  ) {
    const { examId, subjectId, date, startTime, endTime, venue, excludeId } = opts;
    const dupSubject = await this.prisma.examSchedule.findFirst({
      where: { tenantId, examId, subjectId, ...(excludeId ? { NOT: { id: excludeId } } : {}) },
      include: { exam: true, subject: true },
    });
    if (dupSubject) {
      throw new ConflictException(
        `${dupSubject.subject?.code || 'This subject'} already has a schedule in "${dupSubject.exam?.title || 'this exam cycle'}".`,
      );
    }

    const d = new Date(date);
    if (!Number.isNaN(d.getTime())) {
      const dayStart = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 0, 0, 0));
      const dayEnd = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 23, 59, 59, 999));
      const startA = this.parseTimeToMinutes(startTime);
      const endA = this.parseTimeToMinutes(endTime);
      const dateStr = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', year: 'numeric' }).format(d);

      const targetSubject = await this.prisma.subject.findFirst({
        where: { id: subjectId, tenantId },
        select: { id: true, programId: true },
      });
      const targetProgramId = targetSubject?.programId || null;

      // 1. Refuse same exam / semester & same programme having two papers at the same date & time (any hall)
      const sameDayExam = await this.prisma.examSchedule.findMany({
        where: {
          tenantId,
          examId,
          date: { gte: dayStart, lte: dayEnd },
          ...(excludeId ? { NOT: { id: excludeId } } : {}),
        },
        include: { subject: true },
      });
      for (const s of sameDayExam) {
        if (targetProgramId && s.subject?.programId && targetProgramId !== s.subject.programId) {
          continue;
        }
        const startB = this.parseTimeToMinutes(s.startTime);
        const endB = this.parseTimeToMinutes(s.endTime);
        const overlaps =
          startA != null && endA != null && startB != null && endB != null
            ? startA < endB && endA > startB
            : s.startTime === startTime;
        if (overlaps) {
          throw new ConflictException(
            `Schedule clash: ${s.subject?.code || 'another subject'} in the same exam/semester is already scheduled on ${dateStr} (${s.startTime}–${s.endTime}).`,
          );
        }
      }

      // 2. Check hall/room clash
      const cleanVenue = String(venue || '').trim();
      if (!cleanVenue) return;

      const sameDayRoom = await this.prisma.examSchedule.findMany({
        where: {
          tenantId,
          venue: { equals: cleanVenue, mode: 'insensitive' },
          date: { gte: dayStart, lte: dayEnd },
          ...(excludeId ? { NOT: { id: excludeId } } : {}),
        },
        include: { exam: true, subject: true },
      });

      for (const s of sameDayRoom) {
        const startB = this.parseTimeToMinutes(s.startTime);
        const endB = this.parseTimeToMinutes(s.endTime);
        const overlaps =
          startA != null && endA != null && startB != null && endB != null
            ? startA < endB && endA > startB
            : s.startTime === startTime;
        if (overlaps) {
          throw new ConflictException(
            `Room ${cleanVenue} is already booked by ${s.exam?.title || 'another exam'} (${s.subject?.code || ''} on ${dateStr} ${s.startTime}–${s.endTime}).`,
          );
        }
      }
    }
  }

  async createSchedule(tenantId: string, dto: {
    examId: string;
    subjectId: string;
    date: string;
    startTime: string;
    endTime: string;
    venue?: string;
    hallRoomNo?: string;
    maxMarks?: number;
    passMarks?: number;
    passingMarks?: number;
    evaluatorStaffId?: string;
  }) {
    if (!dto.examId || !dto.subjectId || !dto.date || !dto.startTime || !dto.endTime) {
      throw new BadRequestException('Exam, subject, date, startTime, and endTime are required.');
    }
    // Linked records must belong to this institution.
    await assertSameTenant(this.prisma, tenantId, [
      ['exam', dto.examId, 'Exam'],
      ['subject', dto.subjectId, 'Subject'],
      ...(dto.evaluatorStaffId ? ([['staffProfile', dto.evaluatorStaffId, 'Evaluator']] as any) : []),
    ]);

    const parentExam = await this.prisma.exam.findFirst({ where: { id: dto.examId, tenantId } });
    if (parentExam) {
      this.assertDateInExamWindow(dto.date, parentExam);
    }

    await this.assertNoExamScheduleClash(tenantId, {
      examId: dto.examId,
      subjectId: dto.subjectId,
      date: dto.date,
      startTime: dto.startTime,
      endTime: dto.endTime,
      venue: dto.venue || dto.hallRoomNo || null,
    });

    const created = await this.prisma.examSchedule.create({
      data: {
        tenantId,
        examId: dto.examId,
        subjectId: dto.subjectId,
        date: new Date(dto.date),
        startTime: dto.startTime,
        endTime: dto.endTime,
        venue: dto.venue || dto.hallRoomNo || 'Main Examination Hall A-101',
        maxMarks: dto.maxMarks ? parseInt(String(dto.maxMarks), 10) : 100,
        passMarks: dto.passMarks || dto.passingMarks ? parseInt(String(dto.passMarks || dto.passingMarks), 10) : 40,
        evaluatorStaffId: dto.evaluatorStaffId || null,
      },
      include: {
        exam: true,
        subject: true,
        evaluator: { select: { id: true, firstName: true, lastName: true, email: true } },
      },
    });

    await this.auditService?.log({
      tenantId,
      module: 'Examinations & Marks',
      subModule: 'Exam Schedules',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Schedule: ${created.subject?.code || dto.subjectId} (${created.exam?.title || ''}) on ${dto.date}`,
    });

    return {
      ...created,
      hallRoomNo: created.venue,
      passingMarks: created.passMarks,
      evaluatorName: created.evaluator ? `${created.evaluator.firstName} ${created.evaluator.lastName || ''}`.trim() : null,
    };
  }

  async updateSchedule(tenantId: string, id: string, dto: any) {
    const existing = await this.prisma.examSchedule.findFirst({
      where: { id, tenantId },
      include: { exam: true },
    });
    if (!existing) throw new NotFoundException('Exam schedule slot not found.');
    if (dto.date && existing.exam) {
      this.assertDateInExamWindow(dto.date, existing.exam);
    }
    if (dto.evaluatorStaffId) {
      await assertSameTenant(this.prisma, tenantId, [['staffProfile', dto.evaluatorStaffId, 'Evaluator']]);
    }

    await this.assertNoExamScheduleClash(tenantId, {
      examId: existing.examId,
      subjectId: existing.subjectId,
      date: dto.date || existing.date,
      startTime: dto.startTime || existing.startTime,
      endTime: dto.endTime || existing.endTime,
      venue: dto.venue ?? dto.hallRoomNo ?? existing.venue,
      excludeId: id,
    });

    const updated = await this.prisma.examSchedule.update({
      where: { id },
      data: {
        date: dto.date ? new Date(dto.date) : existing.date,
        startTime: dto.startTime || existing.startTime,
        endTime: dto.endTime || existing.endTime,
        venue: dto.venue || dto.hallRoomNo || existing.venue,
        maxMarks: dto.maxMarks ? parseInt(String(dto.maxMarks), 10) : existing.maxMarks,
        passMarks: dto.passMarks || dto.passingMarks ? parseInt(String(dto.passMarks || dto.passingMarks), 10) : existing.passMarks,
        evaluatorStaffId: dto.evaluatorStaffId !== undefined ? (dto.evaluatorStaffId || null) : existing.evaluatorStaffId,
      },
      include: {
        exam: true,
        subject: true,
        evaluator: { select: { id: true, firstName: true, lastName: true, email: true } },
      },
    });

    await this.auditService?.logDiff({
      tenantId,
      module: 'Examinations & Marks',
      subModule: 'Exam Schedules',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Schedule: ${updated.subject?.code || id} (${updated.exam?.title || ''})`,
      before: existing,
      after: updated,
      fields: ['date', 'startTime', 'endTime', 'venue', 'maxMarks', 'passMarks'],
    });

    return {
      ...updated,
      hallRoomNo: updated.venue,
      passingMarks: updated.passMarks,
    };
  }

  async deleteSchedule(tenantId: string, id: string) {
    const existing = await this.prisma.examSchedule.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Exam schedule slot not found.');

    await this.prisma.examSchedule.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'Examinations & Marks',
      subModule: 'Exam Schedules',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Schedule slot deleted (${existing.venue})`,
    });
    return { success: true, message: 'Exam schedule slot deleted.' };
  }

  // --- MARKS ENTRY (CIE / SEE) ---
  async findMarks(tenantId: string, scheduleId: string) {
    const [schedule, marks, exemptMap, lockSetting] = await Promise.all([
      this.prisma.examSchedule.findFirst({ where: { tenantId, id: scheduleId }, select: { subjectId: true } }),
      this.prisma.examMark.findMany({
        where: { tenantId, scheduleId },
        include: {
          student: {
            select: {
              id: true,
              rollNumber: true,
              firstName: true,
              lastName: true,
              program: { select: { code: true, name: true } },
            },
          },
        },
        orderBy: { student: { rollNumber: 'asc' } },
      }),
      getTenantExemptionsMap(this.prisma, tenantId),
      this.prisma.platformSetting.findUnique({
        where: { key: `exam_schedule_locked_${tenantId}_${scheduleId}` },
      }).catch(() => null),
    ]);
    const isLocked = lockSetting?.value === true || (lockSetting?.value as any)?.locked === true;
    const list = !schedule?.subjectId ? marks : marks.filter((m) => !exemptMap.get(m.studentId)?.has(schedule.subjectId));
    return list.map((m) => ({ ...m, isScheduleLocked: isLocked }));
  }

  async setScheduleMarksLock(tenantId: string, scheduleId: string, locked: boolean, reason?: string, user?: any) {
    const schedule = await this.prisma.examSchedule.findFirst({
      where: { id: scheduleId, tenantId },
      include: { subject: { select: { code: true, name: true } }, exam: { select: { title: true } } },
    });
    if (!schedule) throw new NotFoundException('Exam schedule not found.');
    if (!locked && !String(reason || '').trim()) {
      throw new BadRequestException('A reason is required to unlock external marks.');
    }
    const key = `exam_schedule_locked_${tenantId}_${scheduleId}`;
    await this.prisma.platformSetting.upsert({
      where: { key },
      update: { value: { locked, reason: reason || null, updatedAt: new Date().toISOString() } },
      create: { key, value: { locked, reason: reason || null, updatedAt: new Date().toISOString() } },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Examinations & Marks',
      subModule: 'External Marks Lock',
      action: locked ? 'LOCK' : 'UNLOCK',
      recordId: scheduleId,
      recordLabel: `${schedule.subject?.code || ''} ${schedule.exam?.title || ''}`.trim(),
      newValue: reason || (locked ? 'Marks locked' : 'Marks unlocked'),
      performedBy: user?.email || user?.name || user?.id || user?.userId || user?.sub || undefined,
    });
    return { scheduleId, locked };
  }

  async recordMarksBatch(tenantId: string, scheduleId: string, marks: Array<{
    studentId: string;
    marksObtained: number;
    maxMarks?: number;
    isAbsent?: boolean;
    grade?: string;
    remarks?: string;
  }>) {
    if (!Array.isArray(marks)) {
      throw new BadRequestException('Marks array is required.');
    }

    const schedule = await this.prisma.examSchedule.findFirst({
      where: { id: scheduleId, tenantId },
      include: { exam: true, subject: true },
    });
    if (!schedule) {
      throw new NotFoundException('Exam schedule slot not found.');
    }
    const lockSetting = await this.prisma.platformSetting.findUnique({
      where: { key: `exam_schedule_locked_${tenantId}_${scheduleId}` },
    }).catch(() => null);
    if (lockSetting?.value === true || (lockSetting?.value as any)?.locked === true) {
      throw new ForbiddenException('External marks for this exam schedule are locked. Unlock them before editing.');
    }

    // S2: marks cannot be entered before the exam has been held (compare calendar dates in IST).
    if (schedule.date) {
      const istDay = (d: Date) => new Date(d.getTime() + 330 * 60000).toISOString().slice(0, 10);
      const examDay = new Date(schedule.date).toISOString().slice(0, 10);
      if (istDay(new Date()) < examDay) {
        const [y, m, d] = examDay.split('-');
        throw new BadRequestException(`Marks can be entered only on or after the exam date (${d}/${m}/${y}).`);
      }
    }

    const exemptMap = await getTenantExemptionsMap(this.prisma, tenantId);
    const exemptedSubmitted = schedule.subjectId
      ? marks.filter((m) => exemptMap.get(m.studentId)?.has(schedule.subjectId))
      : [];
    if (exemptedSubmitted.length > 0) {
      throw new BadRequestException(
        `${exemptedSubmitted.length} student(s) are exempted from "${schedule.subject?.name || schedule.subject?.code || 'this subject'}" (already passed) and cannot be graded here.`,
      );
    }

    const existingMarks = await this.prisma.examMark.findMany({
      where: { tenantId, scheduleId },
      include: { student: { select: { rollNumber: true, firstName: true, lastName: true } } },
    });
    const prevMap = new Map(existingMarks.map((em) => [em.studentId, em]));

    const scheduleMax = Number(schedule.maxMarks || 100);
    const schedulePass = Number(schedule.passMarks || 40);

    // Rows left blank (not marked absent) are skipped, so they are not saved as 0,
    // graded F and turned into a backlog. Entered marks must be within 0..max.
    const isBlank = (v: any) => v === null || v === undefined || String(v).trim() === '';
    marks = marks.filter((m) => m && m.studentId && (Boolean(m.isAbsent) || !isBlank(m.marksObtained)));
    for (const m of marks) {
      if (m.isAbsent) continue;
      const v = Number(m.marksObtained);
      const maxVal = Number(m.maxMarks || scheduleMax) || 100;
      if (!Number.isFinite(v) || v < 0 || v > maxVal) {
        throw new BadRequestException(`Marks must be a number between 0 and ${maxVal}.`);
      }
    }
    if (marks.length === 0) {
      return { success: true, count: 0, message: 'No marks entered — nothing was saved.' };
    }

    // Result exams (regular / supplementary) are graded on internal + external by the batch's
    // regulation; mid-terms are graded on their own marks and never create backlogs.
    const resultExam = isResultExam(schedule.exam?.examType);
    const studentRows = await this.prisma.studentProfile.findMany({
      where: { tenantId, id: { in: marks.map((m) => m.studentId) } },
      select: { id: true, cohort: { select: { regulation: true } } },
    });
    const rulesByStudent = new Map(studentRows.map((st) => [st.id, rulesFromRegulation((st as any).cohort?.regulation)]));
    const ruleOf = (id: string) => rulesByStudent.get(id) || rulesFromRegulation(null);
    const internalMap = resultExam && schedule.subjectId
      ? await loadInternalPctMap(this.prisma, tenantId, marks.map((m) => m.studentId), [schedule.subjectId], ruleOf)
      : new Map<string, number>();

    const evaluate = (m: (typeof marks)[number]) => {
      const marksVal = m.isAbsent ? 0 : Number(m.marksObtained) || 0;
      const maxVal = Number(m.maxMarks || scheduleMax) || 100;
      if (!resultExam) {
        const passed = !m.isAbsent && marksVal >= schedulePass * (maxVal / scheduleMax);
        const grade = m.isAbsent
          ? 'AB'
          : m.grade || (passed ? gradePointsForMark({ marksObtained: marksVal, maxMarks: maxVal }, null).grade : 'F');
        return { marksVal, maxVal, grade, passed, failReason: passed ? null : m.isAbsent ? 'Absent' : `Below pass marks (${schedulePass})` };
      }
      const key = `${m.studentId}:${schedule.subjectId}`;
      const res = computeSubjectResult({
        rules: ruleOf(m.studentId),
        externalObtained: marksVal,
        externalMax: maxVal,
        isAbsent: Boolean(m.isAbsent),
        internalPct: internalMap.has(key) ? internalMap.get(key)! : null,
      });
      let grade = res.isAbsent ? 'AB' : !res.passed ? 'F' : gradePointsForMark({ marksObtained: res.totalMarks, maxMarks: 100 }, null).grade;
      if (res.passed && grade === 'F') grade = 'P';
      return { marksVal, maxVal, grade, passed: res.passed, failReason: res.failReason, total: res.totalMarks };
    };
    const evaluated = new Map(marks.map((m) => [m.studentId, evaluate(m)]));

    const operations = marks.map((m) => {
      const ev = evaluated.get(m.studentId)!;
      return this.prisma.examMark.upsert({
        where: {
          scheduleId_studentId: { scheduleId, studentId: m.studentId },
        },
        update: {
          marksObtained: ev.marksVal,
          maxMarks: ev.maxVal,
          isAbsent: Boolean(m.isAbsent),
          grade: ev.grade,
          remarks: m.remarks || null,
        },
        create: {
          tenantId,
          scheduleId,
          studentId: m.studentId,
          marksObtained: ev.marksVal,
          maxMarks: ev.maxVal,
          isAbsent: Boolean(m.isAbsent),
          grade: ev.grade,
          remarks: m.remarks || null,
        },
      });
    });

    await this.prisma.$transaction(operations);

    // Backlogs: only result exams create or clear them (fail / absent => pending backlog; pass => cleared).
    if (resultExam && schedule.subjectId) {
      for (const m of marks) {
        const ev = evaluated.get(m.studentId)!;
        if (!ev.passed) {
          const existingBacklog = await this.prisma.examBacklog.findFirst({
            where: {
              tenantId,
              studentId: m.studentId,
              subjectId: schedule.subjectId,
              status: { notIn: ['Cleared', 'CLEARED', 'cleared'] },
            },
          });
          if (!existingBacklog) {
            await this.prisma.examBacklog.create({
              data: {
                tenantId,
                studentId: m.studentId,
                subjectId: schedule.subjectId,
                examId: schedule.examId,
                semester: schedule.exam?.semester || 1,
                attempt: 1,
                status: 'Pending',
                remarks: m.isAbsent
                  ? `Absent in ${schedule.exam?.title || 'Exam'}`
                  : `${ev.failReason || 'Failed'} — ${schedule.exam?.title || 'Exam'}`,
              },
            });
          }
        } else {
          await this.prisma.examBacklog.updateMany({
            where: {
              tenantId,
              studentId: m.studentId,
              subjectId: schedule.subjectId,
              status: { notIn: ['Cleared', 'CLEARED', 'cleared'] },
            },
            data: {
              status: 'Cleared',
              remarks: `Cleared in ${schedule.exam?.title || 'Exam'}${ev.total !== undefined ? ` (${ev.total}/100)` : ''}`,
            },
          });
        }
      }
    }

    let modifiedCount = 0;
    for (const m of marks) {
      const prev = prevMap.get(m.studentId);
      const nextScore = m.isAbsent ? 'AB' : String(Number(m.marksObtained) || 0);
      if (prev) {
        const prevScore = prev.isAbsent ? 'AB' : String(Number(prev.marksObtained));
        if (prevScore !== nextScore) {
          modifiedCount++;
          await this.auditService?.log({
            tenantId,
            module: 'Examinations & Marks',
            subModule: 'Marks Entry',
            action: 'UPDATE',
            recordId: m.studentId,
            recordLabel: `Marks changed: ${prev.student?.rollNumber || m.studentId} (${prev.student?.firstName || ''})`.trim(),
            fieldChanged: 'marksObtained',
            oldValue: prevScore,
            newValue: nextScore,
          });
        }
      }
    }
    if (modifiedCount === 0 && marks.length > 0) {
      await this.auditService?.log({
        tenantId,
        module: 'Examinations & Marks',
        subModule: 'Marks Entry',
        action: 'CREATE',
        recordId: scheduleId,
        recordLabel: `Marks batch recorded for ${marks.length} student(s)`,
        newValue: `${marks.length} records`,
      });
    }

    return { success: true, count: marks.length };
  }

  // --- HALL TICKET GENERATION WITH MODULE 03 FEE CLEARANCE GATE ---
  async generateHallTicket(tenantId: string, studentId: string, examId: string) {
    const student = await this.prisma.studentProfile.findFirst({
      where: { tenantId, id: studentId },
      include: {
        user: { select: { name: true, email: true } },
        program: true,
        cohort: true,
        section: true,
      },
    });

    if (!student) throw new NotFoundException('Student profile not found.');

    const exam = await this.prisma.exam.findFirst({
      where: { tenantId, id: examId },
    });

    if (!exam) throw new NotFoundException('Exam cycle not found.');

    const [rawSchedules, exemptionSetting] = await Promise.all([
      this.prisma.examSchedule.findMany({
        where: { tenantId, examId },
        include: { subject: true },
        orderBy: [{ date: 'asc' }, { startTime: 'asc' }],
      }),
      this.prisma.platformSetting.findUnique({
        where: { key: `student_exemptions_${tenantId}_${studentId}` },
      }),
    ]);
    const exemptSet = new Set(parseExemptionIds(exemptionSetting?.value));
    const schedules = exemptSet.size > 0
      ? rawSchedules.filter((s) => !exemptSet.has(s.subjectId))
      : rawSchedules;

    // Check Module 03 Fee Clearance Gate & Attendance Eligibility Gate (same source as faculty/monitor/defaulters)
    const [invoices, att] = await Promise.all([
      this.prisma.studentInvoice.findMany({ where: { tenantId, studentId } }),
      getStudentAttendance(this.prisma, tenantId, studentId, { allowNoActiveYear: true }),
    ]);

    const totalBilled = invoices.reduce((sum, inv) => sum + Number(inv.totalAmount || 0), 0);
    const totalPaid = invoices.reduce((sum, inv) => sum + Number(inv.paidAmount || 0), 0);
    const balanceDue = invoices.reduce((sum, inv) => sum + Number(inv.balanceAmount || 0), 0);

    const isFeeCleared = balanceDue <= 0;
    const feeStatus = isFeeCleared ? 'CLEARED' : (totalPaid > 0 ? 'PARTIAL' : 'PENDING');

    const totalSessions = att.overall.classesHeld;
    const presentSessions = att.overall.present;
    const requiredAttendancePct = att.rules.attendanceThresholdPct || 75;
    const hasAttendanceData = totalSessions > 0;
    const attendancePct = hasAttendanceData ? att.overall.percentage : null;
    const elig = eligibilityFromAttendance(att);
    const isAttendanceEligible = elig.status === 'ELIGIBLE' || elig.status === 'NO_DATA';

    const isEligible = isFeeCleared && isAttendanceEligible;
    const withheldReasons: string[] = [];
    if (!isFeeCleared) {
      withheldReasons.push(`Outstanding Fee Dues: ₹${balanceDue.toLocaleString()}`);
    }
    if (hasAttendanceData && !isAttendanceEligible) {
      withheldReasons.push(elig.reason);
    }

    const studentFullName = student.user?.name || `${student.firstName} ${student.lastName || ''}`.trim();
    const rollNo = student.rollNumber || student.id.slice(0, 8).toUpperCase();

    const publishedSeats = schedules.length > 0
      ? await this.prisma.examSeat.findMany({
          where: {
            tenantId,
            studentId: student.id,
            examScheduleId: { in: schedules.map((s) => s.id) },
            isPublished: true,
          },
          include: { room: { select: { name: true } } },
        })
      : [];
    const seatBySchedule = new Map(publishedSeats.map((st) => [st.examScheduleId, st]));

    return {
      ticketNumber: `HT-${exam.academicYear?.slice(0, 4) || '2026'}-${rollNo.replace(/[^a-zA-Z0-9]/g, '')}`,
      qrToken: `QR-AUTH-${exam.id.slice(0, 6)}-${student.id.slice(0, 6)}`.toUpperCase(),
      issuedAt: new Date(),
      status: !isAttendanceEligible ? 'DETAINED_WITHHELD' : (isEligible ? 'VERIFIED_ELIGIBLE' : 'CONDITIONAL_WITHHELD'),
      isEligible,
      attendance: {
        percentage: attendancePct,
        hasData: hasAttendanceData,
        totalSessions,
        presentSessions,
        requiredPct: requiredAttendancePct,
        isEligible: isAttendanceEligible,
      },
      feeClearance: {
        status: feeStatus,
        isCleared: isFeeCleared,
        totalBilled,
        totalPaid,
        balanceDue,
        withholdingNotice: withheldReasons.length > 0
          ? withheldReasons.join(' | ')
          : 'Fee & Attendance Clearance Verified.',
      },
      student: {
        id: student.id,
        name: studentFullName,
        firstName: student.firstName,
        lastName: student.lastName,
        rollNumber: rollNo,
        universityRegNo: (student as any).universityRegNo || null,
        photoUrl: student.photoUrl || null,
        photoFileId: student.photoFileId || null,
        programName: student.program?.name || 'Degree Program',
        programCode: student.program?.code || 'DEGREE',
        cohortName: student.cohort?.name || 'Class of 2026',
        sectionName: student.section?.name || 'Section A',
      },
      exam: {
        id: exam.id,
        name: exam.title,
        title: exam.title,
        examType: exam.examType,
        academicYear: exam.academicYear,
        semester: exam.semester,
      },
      schedules: schedules.map((s) => {
        const seat = seatBySchedule.get(s.id);
        return {
          ...s,
          hallRoomNo: seat?.room?.name || s.venue || 'Exam Hall A-101',
          seatLabel: seat?.seatLabel || null,
        };
      }),
    };
  }

  async getHallTicketAttendanceSummary(tenantId: string) {
    const students = await this.prisma.studentProfile.findMany({
      where: { tenantId, status: { in: ['ACTIVE', 'active', 'Active'] } },
      select: { id: true },
    });
    const entries = await Promise.all(
      students.map(async (st) => {
        const att = await getStudentAttendance(this.prisma, tenantId, st.id, { allowNoActiveYear: true });
        const totalSessions = att.overall.classesHeld;
        const hasData = totalSessions > 0;
        const requiredPct = att.rules.attendanceThresholdPct || 75;
        const elig = eligibilityFromAttendance(att);
        const isEligible = elig.status === 'ELIGIBLE' || elig.status === 'NO_DATA';
        return [
          st.id,
          {
            percentage: hasData ? att.overall.percentage : null,
            hasData,
            totalSessions,
            requiredPct,
            isEligible,
            eligibilityStatus: elig.status,
            eligibilityReason: elig.reason,
          },
        ] as const;
      }),
    );
    return Object.fromEntries(entries);
  }

  // --- EXAMINATION REPORTS & GAZETTE ---
  async getReports(tenantId: string, examId?: string) {
    const where: any = { tenantId };
    if (examId && examId !== 'undefined' && examId !== 'null' && examId !== 'ALL') where.id = examId;

    const exams = await this.prisma.exam.findMany({
      where,
      include: {
        schedules: {
          include: {
            subject: true,
            marks: {
              include: { student: { include: { user: true, program: true } } },
            },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    const defaulterInvoices = await this.prisma.studentInvoice.findMany({
      where: {
        tenantId,
        balanceAmount: { gt: 0 },
        OR: [
          { title: { contains: 'Exam', mode: 'insensitive' } },
          { title: { contains: 'Arrear', mode: 'insensitive' } },
          { title: { contains: 'Backlog', mode: 'insensitive' } },
          { title: { contains: 'Hall Ticket', mode: 'insensitive' } },
        ],
      },
      include: {
        student: { include: { user: true, program: true } },
      },
    });

    const selectedExamTitle = exams.length === 1 ? exams[0].title : (exams[0]?.title || 'Institutional Examination');

    const defaulters = defaulterInvoices.map((inv) => ({
      id: inv.id,
      exam_name: selectedExamTitle,
      invoice_title: inv.title || 'Exam Fee',
      first_name: inv.student?.firstName || 'Student',
      last_name: inv.student?.lastName || '',
      roll_number: inv.student?.rollNumber || '—',
      program: inv.student?.program?.name || 'Degree Program',
      due_amount: `₹${Number(inv.balanceAmount).toLocaleString()}`,
    }));

    return {
      exams,
      defaulters,
    };
  }

  // --- ACADEMIC BACKLOGS & ARREARS REMEDIATION ---
  private buildBacklogWhere(tenantId: string, query?: ListQuery & { studentId?: string }) {
    const where: any = { tenantId };
    if (query?.studentId) where.studentId = query.studentId;
    if (query?.status && query.status !== 'ALL') {
      where.status = { equals: query.status, mode: 'insensitive' };
    }
    if (query?.semester && query.semester !== 'ALL' && !Number.isNaN(Number(query.semester))) {
      where.semester = Number(query.semester);
    }
    const studentWhere: any = {};
    if (query?.departmentId && query.departmentId !== 'ALL') {
      studentWhere.program = { departmentId: query.departmentId };
    }
    if (query?.programId && query.programId !== 'ALL') studentWhere.programId = query.programId;
    if (query?.cohortId && query.cohortId !== 'ALL') studentWhere.cohortId = query.cohortId;
    if (query?.sectionId && query.sectionId !== 'ALL') studentWhere.sectionId = query.sectionId;
    if (Object.keys(studentWhere).length > 0) {
      where.student = studentWhere;
    }
    const searchTerm = String(query?.search || '').trim();
    if (searchTerm) {
      where.OR = [
        { student: { rollNumber: { contains: searchTerm, mode: 'insensitive' } } },
        { student: { firstName: { contains: searchTerm, mode: 'insensitive' } } },
        { student: { lastName: { contains: searchTerm, mode: 'insensitive' } } },
        { subject: { code: { contains: searchTerm, mode: 'insensitive' } } },
        { subject: { name: { contains: searchTerm, mode: 'insensitive' } } },
      ];
    }
    return where;
  }

  async findAllBacklogs(tenantId: string, queryOrStudentId?: string | (ListQuery & { studentId?: string })) {
    const query: ListQuery & { studentId?: string } =
      typeof queryOrStudentId === 'string' ? { studentId: queryOrStudentId } : (queryOrStudentId || {});
    const where = this.buildBacklogWhere(tenantId, query);
    const include = {
      student: { include: { program: true, cohort: true, section: true } },
      subject: true,
      exam: true,
    };

    if (!isPagedRequest(query)) {
      return this.prisma.examBacklog.findMany({
        where,
        include,
        orderBy: { createdAt: 'desc' },
      });
    }

    const { page, pageSize, skip, take, orderBy } = parsePaging(
      query,
      ['createdAt', 'semester', 'attempt', 'status'],
      'createdAt:desc',
    );
    const wantCounts = query?.withCounts === 'status';
    const countsWhere = { ...where };
    delete countsWhere.status;

    const [items, total, statusGroups] = await Promise.all([
      this.prisma.examBacklog.findMany({ where, skip, take, orderBy, include }),
      this.prisma.examBacklog.count({ where }),
      wantCounts
        ? this.prisma.examBacklog.groupBy({ by: ['status'], where: countsWhere, _count: { _all: true } })
        : Promise.resolve(null),
    ]);

    let counts: Record<string, number> | undefined;
    if (statusGroups) {
      counts = {};
      for (const row of statusGroups as any[]) {
        counts[String(row.status || 'Pending')] = row._count?._all ?? 0;
      }
    }

    return pagedResult(items, total, page, pageSize, counts ? { counts } : undefined);
  }

  async exportBacklogs(tenantId: string, query?: ListQuery & { studentId?: string }) {
    const where = this.buildBacklogWhere(tenantId, query);
    return this.prisma.examBacklog.findMany({
      where,
      take: 50_001,
      orderBy: { createdAt: 'desc' },
      include: {
        student: { include: { program: true, cohort: true, section: true } },
        subject: true,
        exam: true,
      },
    });
  }

  async createBacklog(tenantId: string, dto: any) {
    if (!dto.studentId || !dto.subjectId) {
      throw new BadRequestException('Student ID and Subject ID are required');
    }
// Linked records must belong to this institution.
await assertSameTenant(this.prisma, tenantId, [['subject', dto.subjectId, 'Subject'], ['exam', dto.examId || null, 'Exam'], ['studentProfile', dto.studentId, 'Student']]);

    const created = await this.prisma.examBacklog.create({
      data: {
        tenantId,
        studentId: dto.studentId,
        subjectId: dto.subjectId,
        examId: dto.examId || null,
        semester: dto.semester ? parseInt(String(dto.semester), 10) : 1,
        attempt: dto.attempt ? parseInt(String(dto.attempt), 10) : 2,
        status: dto.status || 'Pending',
        remarks: dto.remarks || null,
      },
      include: {
        student: { include: { program: true } },
        subject: true,
        exam: true,
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Examinations & Marks',
      subModule: 'Backlogs',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Backlog: ${created.subject?.code || dto.subjectId} for ${created.student?.rollNumber || dto.studentId}`,
    });
    return created;
  }

  async updateBacklog(tenantId: string, id: string, dto: any) {
    const existing = await this.prisma.examBacklog.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Backlog record not found.');

    const updated = await this.prisma.examBacklog.update({
      where: { id },
      data: {
        status: dto.status || existing.status,
        attempt: dto.attempt !== undefined ? parseInt(String(dto.attempt), 10) : existing.attempt,
        remarks: dto.remarks !== undefined ? dto.remarks : existing.remarks,
        examId: dto.examId !== undefined ? dto.examId : existing.examId,
      },
      include: {
        student: { include: { program: true } },
        subject: true,
        exam: true,
      },
    });
    await this.auditService?.logDiff({
      tenantId,
      module: 'Examinations & Marks',
      subModule: 'Backlogs',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Backlog: ${updated.subject?.code || id} (${updated.student?.rollNumber || ''})`,
      before: existing,
      after: updated,
      fields: ['status', 'attempt', 'remarks'],
    });
    return updated;
  }

  async deleteBacklog(tenantId: string, id: string) {
    const existing = await this.prisma.examBacklog.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Backlog record not found.');

    const deleted = await this.prisma.examBacklog.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'Examinations & Marks',
      subModule: 'Backlogs',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Backlog record deleted (#${id})`,
    });
    return deleted;
  }

  // --- EXAM APPLICATIONS DESK (Approve / Reject + Hall Ticket Sequence + Fee Invoice) ---
  private async migrateLegacyExamApplicationsOnce(tenantId: string) {
    const setting = await this.prisma.platformSetting.findFirst({
      where: { key: 'exam_applications_live' },
    });
    if (!setting?.value) return;
    let parsed: any[] = [];
    try {
      const val = typeof setting.value === 'string' ? JSON.parse(setting.value) : setting.value;
      if (Array.isArray(val)) parsed = val;
    } catch {
      return;
    }
    if (parsed.length === 0) return;

    for (const row of parsed) {
      const studentId = row?.studentId;
      if (!studentId) continue;
      const examName = String(row?.examName || row?.examTitle || 'Semester Examination').trim();
      const exists = await this.prisma.studentExamRegistration.findFirst({
        where: { tenantId, studentId, examName },
        select: { id: true },
      });
      if (!exists) {
        await this.prisma.studentExamRegistration
          .create({
            data: {
              tenantId,
              studentId,
              examId: row?.examId || null,
              examName,
              examType: row?.examType || 'Regular',
              hallTicketNumber: row?.hallTicketNumber || null,
              feeStatus: row?.feeStatus || 'Pending',
              status: row?.status === 'Approved' || row?.status === 'Rejected' ? row.status : 'Pending',
            },
          })
          .catch(() => null);
      }
    }
    await this.prisma.platformSetting.update({
      where: { id: setting.id },
      data: { value: [] },
    });
  }

  private buildExamApplicationWhere(
    tenantId: string,
    query?: ListQuery & { programId?: string; cohortId?: string; sectionId?: string; examId?: string; status?: string },
  ) {
    const studentWhere: any = {};
    if (query?.sectionId && query.sectionId !== 'ALL') studentWhere.sectionId = query.sectionId;
    if (query?.cohortId && query.cohortId !== 'ALL') studentWhere.cohortId = query.cohortId;
    if (query?.programId && query.programId !== 'ALL') studentWhere.programId = query.programId;
    if (query?.departmentId && query.departmentId !== 'ALL') studentWhere.program = { departmentId: query.departmentId };

    const where: any = { tenantId };
    if (Object.keys(studentWhere).length > 0) where.student = studentWhere;
    if (query?.examId && query.examId !== 'ALL') where.examId = query.examId;
    if (query?.status && query.status !== 'All' && query.status !== 'ALL') {
      where.status = { equals: query.status, mode: 'insensitive' };
    }
    const searchTerm = String(query?.search || '').trim();
    if (searchTerm) {
      where.OR = [
        { hallTicketNumber: { contains: searchTerm, mode: 'insensitive' } },
        { student: { rollNumber: { contains: searchTerm, mode: 'insensitive' } } },
        { student: { firstName: { contains: searchTerm, mode: 'insensitive' } } },
        { student: { lastName: { contains: searchTerm, mode: 'insensitive' } } },
        { student: { email: { contains: searchTerm, mode: 'insensitive' } } },
      ];
    }
    return where;
  }

  async getApplications(
    tenantId: string,
    query?: ListQuery & { programId?: string; cohortId?: string; sectionId?: string; examId?: string; status?: string },
  ) {
    await this.migrateLegacyExamApplicationsOnce(tenantId).catch(() => null);

    const where = this.buildExamApplicationWhere(tenantId, query);
    const include = {
      student: {
        select: {
          id: true,
          rollNumber: true,
          firstName: true,
          lastName: true,
          email: true,
          programId: true,
          cohortId: true,
          sectionId: true,
          program: { select: { id: true, name: true, code: true } },
          cohort: { select: { id: true, name: true } },
          section: { select: { id: true, name: true } },
        },
      },
    };

    if (!isPagedRequest(query)) {
      const rows = await this.prisma.studentExamRegistration.findMany({
        where,
        include,
        orderBy: { createdAt: 'asc' },
      });

      return rows.sort((a, b) => {
        const aPend = a.status === 'Pending' ? 0 : 1;
        const bPend = b.status === 'Pending' ? 0 : 1;
        if (aPend !== bPend) return aPend - bPend;
        return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
      });
    }

    const { page, pageSize, skip, take, orderBy } = parsePaging(
      query,
      ['createdAt', 'status', 'hallTicketNumber'],
      'createdAt:desc',
    );
    const wantCounts = query?.withCounts === 'status';
    const countsWhere = { ...where };
    delete countsWhere.status;

    const [items, total, statusGroups] = await Promise.all([
      this.prisma.studentExamRegistration.findMany({ where, skip, take, orderBy, include }),
      this.prisma.studentExamRegistration.count({ where }),
      wantCounts
        ? this.prisma.studentExamRegistration.groupBy({ by: ['status'], where: countsWhere, _count: { _all: true } })
        : Promise.resolve(null),
    ]);

    let counts: Record<string, number> | undefined;
    if (statusGroups) {
      counts = {};
      for (const row of statusGroups as any[]) {
        counts[String(row.status || 'Pending')] = row._count?._all ?? 0;
      }
    }

    return pagedResult(items, total, page, pageSize, counts ? { counts } : undefined);
  }

  async exportApplications(tenantId: string, query?: ListQuery) {
    const where = this.buildExamApplicationWhere(tenantId, query);
    return this.prisma.studentExamRegistration.findMany({
      where,
      take: 50_001,
      orderBy: { createdAt: 'desc' },
      include: {
        student: {
          select: {
            rollNumber: true,
            firstName: true,
            lastName: true,
            program: { select: { name: true } },
            cohort: { select: { name: true } },
            section: { select: { name: true } },
          },
        },
      },
    });
  }

  async createApplication(tenantId: string, user: any, dto: any) {
    const studentId = dto?.studentId || dto?.student_id;
    const examId = dto?.examId || dto?.exam_id;
    if (!studentId || !examId) {
      throw new BadRequestException('studentId and examId are required.');
    }
    const [student, exam] = await Promise.all([
      this.prisma.studentProfile.findFirst({ where: { id: studentId, tenantId } }),
      this.prisma.exam.findFirst({ where: { id: examId, tenantId } }),
    ]);
    if (!student) throw new NotFoundException('Student not found.');
    if (!exam) throw new NotFoundException('Exam not found.');

    const feePaid = dto?.feePaid !== undefined ? Boolean(dto.feePaid) : dto?.feeStatus === 'Paid';
    const feeStatus = feePaid ? 'Paid' : (dto?.feeStatus || 'Pending');
    const desiredStatus = String(dto?.status || 'Pending').trim();
    const isApproved = desiredStatus.toLowerCase() === 'approved';

    const existing = await this.prisma.studentExamRegistration.findFirst({
      where: { tenantId, studentId, examId },
    });
    if (existing) {
      throw new ConflictException('Student is already registered for this exam.');
    }

    // A DEBAR decision blocks registration for debarSemesters semesters (6 months each)
    // from the decision date; after that the student may register again.
    const debarCases = await this.prisma.malpracticeCase.findMany({
      where: { tenantId, studentId, status: 'DECIDED', decision: 'DEBAR' },
      orderBy: { decidedAt: 'desc' },
      select: { decidedAt: true, debarSemesters: true, reportedAt: true },
    });
    const refDate = exam.startDate ? new Date(exam.startDate) : new Date();
    for (const dc of debarCases) {
      const from = new Date(dc.decidedAt || dc.reportedAt);
      const until = new Date(from);
      until.setMonth(until.getMonth() + 6 * Math.max(1, Number(dc.debarSemesters || 1)));
      if (refDate < until) {
        const d = until;
        const untilText = `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
        throw new ForbiddenException(
          `Student is debarred from examinations for ${Math.max(1, Number(dc.debarSemesters || 1))} semester(s) due to malpractice, until ${untilText}.`,
        );
      }
    }

    const hallTicketNumber = isApproved
      ? `HT-${String(exam.academicYear || '2026').replace(/\D/g, '').slice(0, 4) || '2026'}-${student.rollNumber}`
      : null;

    const created = await this.prisma.studentExamRegistration.create({
      data: {
        tenantId,
        studentId,
        examId,
        examName: exam.title,
        examType: exam.examType || 'REGULAR',
        feeStatus,
        status: isApproved ? 'Approved' : 'Pending',
        hallTicketNumber,
        approvedAt: isApproved ? new Date() : null,
      },
      include: { student: { include: { program: true, cohort: true } } },
    });

    await this.auditService?.log({
      tenantId,
      module: 'Examinations & Marks',
      subModule: 'Exam Applications',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `${student.rollNumber} -> ${exam.title} (${created.status})`,
    });

    return created;
  }

  async toggleApplicationFee(tenantId: string, id: string, dto?: any) {
    const existing = await this.prisma.studentExamRegistration.findFirst({
      where: { id, tenantId },
    });
    if (!existing) throw new NotFoundException('Exam application not found.');

    const currentlyCleared = existing.feeStatus === 'Paid' || existing.feeStatus === 'Free';
    const nextPaid = dto?.feePaid !== undefined ? Boolean(dto.feePaid) : !currentlyCleared;
    const nextFeeStatus = nextPaid ? 'Paid' : 'Pending';

    const updated = await this.prisma.studentExamRegistration.update({
      where: { id: existing.id },
      data: { feeStatus: nextFeeStatus },
    });

    await this.auditService?.log({
      tenantId,
      module: 'Examinations & Marks',
      subModule: 'Exam Applications',
      action: 'UPDATE',
      recordId: existing.id,
      recordLabel: `${existing.examName} fee clearance`,
      fieldChanged: 'feeStatus',
      oldValue: existing.feeStatus,
      newValue: nextFeeStatus,
    });

    return updated;
  }

  async decideApplication(
    tenantId: string,
    user: any,
    id: string,
    dto: { decision: string; rejectReason?: string },
  ) {
    const decision = String(dto?.decision || '').trim();
    if (decision !== 'Approved' && decision !== 'Rejected') {
      throw new BadRequestException('Decision must be Approved or Rejected.');
    }
    const rejectReason = String(dto?.rejectReason || '').trim();
    if (decision === 'Rejected' && !rejectReason) {
      throw new BadRequestException('Rejection reason is required.');
    }

    const app = await this.prisma.studentExamRegistration.findFirst({
      where: { id, tenantId },
      include: {
        student: { select: { id: true, userId: true, rollNumber: true, firstName: true, lastName: true } },
      },
    });
    if (!app) {
      throw new NotFoundException('Exam application not found.');
    }
    if (app.status !== 'Pending') {
      throw new BadRequestException(`This exam application is already ${app.status}.`);
    }

    const exam = app.examId
      ? await this.prisma.exam.findFirst({
          where: { id: app.examId, tenantId },
          select: { id: true, title: true, academicYear: true, semester: true, examFee: true },
        })
      : null;

    const userId = user?.id || user?.userId || user?.sub;
    const staff = userId
      ? await this.prisma.staffProfile.findFirst({
          where: { tenantId, userId },
          select: { id: true, firstName: true, lastName: true },
        })
      : null;
    const staffName = staff
      ? `${staff.firstName} ${staff.lastName || ''}`.trim()
      : user?.name || user?.email || 'Examinations Desk';

    let hallTicketNumber: string | null = null;
    let isProvisional = false;
    if (decision === 'Approved') {
      if (app.studentId) {
        const examSchedules = exam?.id
          ? await this.prisma.examSchedule.findMany({
              where: { tenantId, examId: exam.id },
              select: { subjectId: true },
            })
          : [];
        const examSubjectIds = examSchedules.map((s) => s.subjectId).filter(Boolean);
        const att = await getStudentAttendance(this.prisma, tenantId, app.studentId);

        let uncondonedShortSubjects = att.subjects.filter(
          (s) =>
            s.shortage &&
            (examSubjectIds.length === 0 || examSubjectIds.includes(s.subjectId)),
        );
        if (att.rules.attendanceBasis === 'OVERALL') {
          uncondonedShortSubjects = att.overall.shortage ? att.subjects.filter((s) => s.shortage) : [];
        }

        const hasShortage =
          att.rules.attendanceBasis === 'OVERALL'
            ? att.overall.shortage
            : uncondonedShortSubjects.length > 0;

        if (hasShortage) {
          const summaryStr =
            uncondonedShortSubjects.length > 0
              ? uncondonedShortSubjects.map((s) => `${s.subjectCode || s.subjectName} (${s.percentage}%)`).join(', ')
              : `Overall (${att.overall.percentage}%)`;

          if (att.rules.hallTicketOnShortage === 'BLOCK') {
            throw new BadRequestException(
              `Hall ticket blocked due to attendance shortage below ${att.rules.attendanceThresholdPct}%: ${summaryStr}.`,
            );
          }
          isProvisional = true;
        }
      }

      const seqRows = await this.prisma.$queryRaw<Array<{ seq: bigint }>>`
        SELECT nextval('hall_ticket_number_seq')::bigint AS seq
      `;
      const rawSeq = seqRows?.[0]?.seq;
      if (!rawSeq) {
        throw new InternalServerErrorException('Failed to generate hall ticket number from sequence.');
      }
      const seqVal = Number(rawSeq);
      const year = new Date().getUTCFullYear();
      hallTicketNumber = `HT-${year}-${String(seqVal).padStart(6, '0')}${isProvisional ? ' (Provisional)' : ''}`;
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      let invoiceId: string | null = null;
      const examFee = Number(exam?.examFee || 0);
      if (decision === 'Approved' && examFee > 0) {
        const resolvedExamYear = exam?.academicYear || (await getActiveAcademicYear(this.prisma, tenantId))!.name;
        const invNum = await generateTenantInvoiceNumber(tx, tenantId);
        const inv = await tx.studentInvoice.create({
          data: {
            tenantId,
            studentId: app.studentId!,
            invoiceNumber: invNum,
            title: `Exam Fee: ${app.examName}`,
            academicYear: resolvedExamYear,
            semester: String(exam?.semester || '1'),
            totalAmount: examFee,
            paidAmount: 0,
            balanceAmount: examFee,
            dueDate: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
            status: 'PENDING',
          },
        });
        invoiceId = inv.id;
      }

      const claim = await tx.studentExamRegistration.updateMany({
        where: { id, tenantId, status: 'Pending' },
        data: {
          status: decision,
          hallTicketNumber,
          approvedByStaffId: staff?.id || null,
          approvedAt: new Date(),
          rejectReason: decision === 'Rejected' ? rejectReason : null,
          invoiceId,
          feeStatus: decision === 'Approved' ? (examFee > 0 ? 'Invoiced' : 'Free') : app.feeStatus,
        },
      });
      if (claim.count !== 1) {
        throw new BadRequestException('This exam application has already been decided or cancelled.');
      }

      if (app.student?.userId) {
        await tx.notification.create({
          data: {
            tenantId,
            userId: app.student.userId,
            title:
              decision === 'Approved'
                ? `Exam Application Approved (${hallTicketNumber})`
                : 'Exam Application Rejected',
            message:
              decision === 'Approved'
                ? `Your application for ${app.examName} is approved. Hall Ticket: ${hallTicketNumber}.`
                : `Your application for ${app.examName} was rejected: ${rejectReason}`,
            type: 'examination',
          },
        });
      }

      return tx.studentExamRegistration.findFirst({
        where: { id, tenantId },
        include: {
          student: { select: { id: true, rollNumber: true, firstName: true, lastName: true } },
        },
      });
    });

    await this.auditService?.log({
      tenantId,
      module: 'Examinations & Marks',
      subModule: 'Exam Applications',
      action: decision === 'Approved' ? 'APPROVE' : 'REJECT',
      recordId: id,
      recordLabel: `${app.student?.rollNumber || app.studentId} ${app.examName}: ${decision}${hallTicketNumber ? ` (${hallTicketNumber})` : ''}`,
      oldValue: 'Pending',
      newValue: decision,
      performedBy: staffName,
    });

    return updated;
  }

  // ========================================================
  // PHASE 2: INVIGILATION, PAPERS, EXTERNAL REG, FINANCE, GRADING SCALES
  // ========================================================
  async getInvigilationDuties(tenantId: string, user?: any) {
    const isFacultyOnly = user?.baseRole === 'FACULTY' && !user?.actingAsAdmin && !user?.isOrgAdmin;
    let staffIdFilter: string | undefined;
    if (isFacultyOnly) {
      const staff = user?.staffId
        ? { id: user.staffId }
        : await this.prisma.staffProfile.findFirst({ where: { tenantId, userId: user?.userId || user?.id }, select: { id: true } });
      if (!staff) return [];
      staffIdFilter = staff.id;
    }
    return this.prisma.examInvigilationDuty.findMany({
      where: { tenantId, ...(staffIdFilter ? { staffId: staffIdFilter } : {}) },
      orderBy: [{ examDate: 'desc' }, { createdAt: 'desc' }],
    });
  }

  async createInvigilationDuty(tenantId: string, dto: any) {
    if (!dto?.examName || !dto?.hallRoom || !dto?.facultyName) {
      throw new BadRequestException('Exam name, hall/room, and faculty name are required.');
    }
    // Linked records must belong to this institution.
    await assertSameTenant(this.prisma, tenantId, [['staffProfile', dto.staffId || null, 'Staff member']]);
    const sessions = Math.max(1, parseInt(dto.sessions, 10) || 1);
    const ratePerSession = Math.max(0, Number(dto.ratePerSession ?? dto.chargePerSession ?? 0) || 0);
    const created = await this.prisma.examInvigilationDuty.create({
      data: {
        tenantId,
        examId: dto.examId || null,
        examName: String(dto.examName).trim(),
        examDate: dto.examDate ? new Date(dto.examDate) : new Date(),
        sessionSlot: dto.sessionSlot || 'FN',
        sessions,
        ratePerSession,
        hallRoom: String(dto.hallRoom).trim(),
        staffId: dto.staffId || null,
        facultyName: String(dto.facultyName).trim(),
        role: dto.role || 'Invigilator',
        status: dto.status || 'Assigned',
      } as any,
    });
    if (created.staffId) {
      const staffRec = await this.prisma.staffProfile.findFirst({
        where: { id: created.staffId, tenantId },
        select: { userId: true },
      });
      if (staffRec?.userId) {
        const dateLabel = created.examDate
          ? new Intl.DateTimeFormat('en-IN', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Asia/Kolkata' }).format(new Date(created.examDate))
          : '';
        await this.prisma.notification.create({
          data: {
            tenantId,
            userId: staffRec.userId,
            title: 'Invigilation Duty Assigned',
            message: `You have been assigned invigilation duty for ${created.examName} in ${created.hallRoom}${dateLabel ? ` on ${dateLabel}` : ''} (${created.sessionSlot}).`,
            type: 'info',
          },
        });
      }
    }
    await this.auditService?.log({
      tenantId,
      module: 'Examinations & Marks',
      subModule: 'Invigilation',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `${created.facultyName} -> ${created.hallRoom} (${created.examName})`,
    });
    return created;
  }

  async updateInvigilationDuty(tenantId: string, id: string, dto: any) {
    const existing = await this.prisma.examInvigilationDuty.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Invigilation duty not found.');
    const updated = await this.prisma.examInvigilationDuty.update({
      where: { id },
      data: {
        status: dto?.status ?? existing.status,
        hallRoom: dto?.hallRoom ?? existing.hallRoom,
        role: dto?.role ?? existing.role,
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Examinations & Marks',
      subModule: 'Invigilation',
      action: 'UPDATE',
      recordId: updated.id,
      recordLabel: `${updated.facultyName} -> ${updated.hallRoom} (${updated.examName})`,
      oldValue: existing.status,
      newValue: updated.status,
    });
    return updated;
  }

  async deleteInvigilationDuty(tenantId: string, id: string) {
    const existing = await this.prisma.examInvigilationDuty.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Invigilation duty not found.');
    await this.prisma.examInvigilationDuty.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'Examinations & Marks',
      subModule: 'Invigilation',
      action: 'DELETE',
      recordId: id,
      recordLabel: `${existing.facultyName} -> ${existing.hallRoom} (${existing.examName})`,
    });
    return { deleted: true, id };
  }

  private async getFacultyFullName(tenantId: string, userId?: string): Promise<string | null> {
    if (!userId) return null;
    const staff = await this.prisma.staffProfile.findFirst({
      where: { tenantId, userId },
      select: { firstName: true, lastName: true },
    });
    const fullName = `${staff?.firstName || ''} ${staff?.lastName || ''}`.trim();
    return fullName || null;
  }

  async getQuestionPapers(tenantId: string, user?: any) {
    const isFaculty = user?.role === 'FACULTY';
    let where: any = { tenantId };
    if (isFaculty) {
      const fullName = await this.getFacultyFullName(tenantId, user?.id);
      where = {
        tenantId,
        OR: [
          { setterUserId: user.id },
          ...(fullName ? [{ facultyName: { equals: fullName, mode: 'insensitive' } }] : []),
        ],
      };
    }
    const rows = await this.prisma.examQuestionPaper.findMany({
      where,
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((p) => {
      if (String(p.status || '').toLowerCase() === 'locked') {
        return { ...p, questionsJson: null, questionsHidden: true };
      }
      return p;
    });
  }

  async createQuestionPaper(tenantId: string, dto: any, user?: any) {
    if (!dto?.examName || !dto?.subjectCode || !dto?.subjectName) {
      throw new BadRequestException('Exam name, subject code, and subject name are required.');
    }
    const isFaculty = user?.role === 'FACULTY';
    const setterUserId = isFaculty ? user.id : (dto.setterUserId || null);
    const created = await this.prisma.examQuestionPaper.create({
      data: {
        tenantId,
        examName: String(dto.examName).trim(),
        subjectCode: String(dto.subjectCode).trim(),
        subjectName: String(dto.subjectName).trim(),
        setLabel: dto.setLabel || 'Set A',
        setterUserId,
        facultyName: dto.facultyName || null,
        maxMarks: Number(dto.maxMarks || 100),
        durationMinutes: Number(dto.durationMinutes || 180),
        instructions: dto.instructions || null,
        questionsJson: dto.questionsJson ?? dto.questions ?? null,
        status: isFaculty && String(dto.status || '').toLowerCase() === 'locked' ? 'Draft' : (dto.status || 'Draft'),
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Examinations & Marks',
      subModule: 'Question Papers',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `${created.subjectCode} ${created.setLabel} (${created.examName})`,
    });
    return created;
  }

  async updateQuestionPaper(tenantId: string, id: string, dto: any, user?: any) {
    const existing = await this.prisma.examQuestionPaper.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Question paper not found.');

    const isFaculty = user?.role === 'FACULTY';
    if (isFaculty) {
      const fullName = await this.getFacultyFullName(tenantId, user?.id);
      const isOwner =
        existing.setterUserId === user?.id ||
        (fullName && existing.facultyName && existing.facultyName.trim().toLowerCase() === fullName.toLowerCase());
      if (!isOwner) {
        throw new ForbiddenException('You can only modify question papers assigned to you.');
      }
      if (String(existing.status || '').toLowerCase() === 'locked') {
        throw new ForbiddenException('This question paper is locked and cannot be modified by faculty.');
      }
      if (dto?.status !== undefined && String(dto.status).toLowerCase() === 'locked') {
        throw new ForbiddenException('Only examination cell staff can lock a question paper.');
      }
    } else if (
      String(existing.status || '').toLowerCase() === 'locked' &&
      (dto.questionsJson !== undefined || dto.questions !== undefined || dto.instructions !== undefined) &&
      (dto.status === undefined || String(dto.status).toLowerCase() === 'locked')
    ) {
      throw new BadRequestException('Unlock the question paper before modifying its questions or instructions.');
    }

    const updated = await this.prisma.examQuestionPaper.update({
      where: { id },
      data: {
        ...(dto.status !== undefined ? { status: dto.status } : {}),
        ...(dto.instructions !== undefined ? { instructions: dto.instructions } : {}),
        ...(dto.questionsJson !== undefined || dto.questions !== undefined
          ? { questionsJson: dto.questionsJson ?? dto.questions }
          : {}),
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Examinations & Marks',
      subModule: 'Question Papers',
      action: 'UPDATE',
      recordId: updated.id,
      recordLabel: `${updated.subjectCode} ${updated.setLabel} (${updated.examName})`,
      oldValue: existing.status,
      newValue: updated.status,
    });
    return String(updated.status || '').toLowerCase() === 'locked'
      ? { ...updated, questionsJson: null, questionsHidden: true }
      : updated;
  }

  async deleteQuestionPaper(tenantId: string, id: string) {
    const existing = await this.prisma.examQuestionPaper.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Question paper not found.');
    await this.prisma.examQuestionPaper.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'Examinations & Marks',
      subModule: 'Question Papers',
      action: 'DELETE',
      recordId: id,
      recordLabel: `${existing.subjectCode} ${existing.setLabel} (${existing.examName})`,
    });
    return { deleted: true, id };
  }

  async getExternalRegistrations(tenantId: string) {
    return this.prisma.examExternalRegistration.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
    });
  }

  async createExternalRegistration(tenantId: string, dto: any) {
    if (!dto?.studentName || !dto?.examName) {
      throw new BadRequestException('Student name and exam name are required.');
    }
    const seqRows = await this.prisma.$queryRaw<Array<{ seq: bigint }>>`SELECT nextval('exam_ext_reg_seq')::bigint AS seq`;
    const regNumber = `EXT-REG-${String(Number(seqRows?.[0]?.seq || 1)).padStart(6, '0')}`;
    const created = await this.prisma.examExternalRegistration.create({
      data: {
        tenantId,
        regNumber,
        studentName: String(dto.studentName).trim(),
        rollNumber: dto.rollNumber || null,
        universityName: dto.universityName || null,
        examName: String(dto.examName).trim(),
        subjectCodes: dto.subjectCodes || null,
        feeAmount: Number(dto.feeAmount || 0),
        paymentStatus: dto.paymentStatus || 'Pending',
        status: dto.status || 'Registered',
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Examinations & Marks',
      subModule: 'External Registrations',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `${created.regNumber}: ${created.studentName}`,
    });
    return created;
  }

  async updateExternalRegistration(tenantId: string, id: string, dto: any) {
    const existing = await this.prisma.examExternalRegistration.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('External registration not found.');
    const updated = await this.prisma.examExternalRegistration.update({
      where: { id },
      data: {
        ...(dto.status !== undefined ? { status: dto.status } : {}),
        ...(dto.paymentStatus !== undefined ? { paymentStatus: dto.paymentStatus } : {}),
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Examinations & Marks',
      subModule: 'External Registrations',
      action: 'UPDATE',
      recordId: updated.id,
      recordLabel: `${updated.regNumber}: ${updated.studentName}`,
      oldValue: `${existing.status} / ${existing.paymentStatus}`,
      newValue: `${updated.status} / ${updated.paymentStatus}`,
    });
    return updated;
  }

  async deleteExternalRegistration(tenantId: string, id: string) {
    const existing = await this.prisma.examExternalRegistration.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('External registration not found.');
    await this.prisma.examExternalRegistration.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'Examinations & Marks',
      subModule: 'External Registrations',
      action: 'DELETE',
      recordId: id,
      recordLabel: `${existing.regNumber}: ${existing.studentName}`,
    });
    return { deleted: true, id };
  }

  async getExamFinanceRecords(tenantId: string) {
    return this.prisma.examFinanceRecord.findMany({
      where: { tenantId },
      orderBy: [{ recordDate: 'desc' }, { createdAt: 'desc' }],
    });
  }

  async createExamFinanceRecord(tenantId: string, dto: any) {
    if (!dto?.examName || !dto?.category || !dto?.payeeName) {
      throw new BadRequestException('Exam name, category, and payee name are required.');
    }
    if (dto?.amount === undefined || dto?.amount === null || dto?.amount === '') {
      throw new BadRequestException('Amount is required.');
    }
    const parsedAmount = Number(dto.amount);
    if (!Number.isFinite(parsedAmount) || parsedAmount < 0) {
      throw new BadRequestException('Amount must be a valid non-negative number.');
    }
    const created = await this.prisma.examFinanceRecord.create({
      data: {
        tenantId,
        examName: String(dto.examName).trim(),
        category: String(dto.category).trim(),
        payeeName: String(dto.payeeName).trim(),
        amount: parsedAmount,
        status: dto.status || 'Pending',
        remarks: dto.remarks || null,
        recordDate: dto.recordDate ? new Date(dto.recordDate) : new Date(),
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Examinations & Marks',
      subModule: 'Exam Finance',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `${created.category}: ${created.payeeName} (${created.amount})`,
    });
    return created;
  }

  async updateExamFinanceRecord(tenantId: string, id: string, dto: any) {
    const existing = await this.prisma.examFinanceRecord.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Exam finance record not found.');
    let parsedAmount: number | undefined;
    if (dto?.amount !== undefined) {
      if (dto.amount === null || dto.amount === '') {
        throw new BadRequestException('Amount must be a valid non-negative number.');
      }
      parsedAmount = Number(dto.amount);
      if (!Number.isFinite(parsedAmount) || parsedAmount < 0) {
        throw new BadRequestException('Amount must be a valid non-negative number.');
      }
    }
    const updated = await this.prisma.examFinanceRecord.update({
      where: { id },
      data: {
        ...(dto.examName !== undefined ? { examName: String(dto.examName).trim() } : {}),
        ...(dto.category !== undefined ? { category: String(dto.category).trim() } : {}),
        ...(dto.payeeName !== undefined ? { payeeName: String(dto.payeeName).trim() } : {}),
        ...(parsedAmount !== undefined ? { amount: parsedAmount } : {}),
        ...(dto.status !== undefined ? { status: dto.status } : {}),
        ...(dto.remarks !== undefined ? { remarks: dto.remarks } : {}),
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Examinations & Marks',
      subModule: 'Exam Finance',
      action: 'UPDATE',
      recordId: updated.id,
      recordLabel: `${updated.category}: ${updated.payeeName} (${updated.amount})`,
      oldValue: existing.status,
      newValue: updated.status,
    });
    return updated;
  }

  async deleteExamFinanceRecord(tenantId: string, id: string) {
    const existing = await this.prisma.examFinanceRecord.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Exam finance record not found.');
    await this.prisma.examFinanceRecord.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'Examinations & Marks',
      subModule: 'Exam Finance',
      action: 'DELETE',
      recordId: id,
      recordLabel: `${existing.category}: ${existing.payeeName} (${existing.amount})`,
    });
    return { deleted: true, id };
  }

  async getGradingScales(tenantId: string, scheduleId?: string) {
    return this.prisma.gradingScale.findMany({
      where: {
        tenantId,
        ...(scheduleId ? { scheduleId } : {}),
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async saveGradingScale(tenantId: string, dto: any) {
    const rawBands = dto?.bandsJson || dto?.bands;
    if (!Array.isArray(rawBands) || rawBands.length === 0) {
      throw new BadRequestException('Grading scale bands array is required.');
    }

    const normalized = rawBands.map((b: any, idx: number) => {
      const grade = String(b?.grade ?? '').trim();
      const minPct = Number(b?.minPct);
      if (!grade) {
        throw new BadRequestException(`Grading band #${idx + 1} is missing a grade label.`);
      }
      if (!Number.isFinite(minPct) || minPct < 0 || minPct > 100) {
        throw new BadRequestException(`Grading band "${grade}" has invalid minPct (${b?.minPct}); must be between 0 and 100.`);
      }
      return {
        ...b,
        grade,
        minPct,
        ...(b?.gradePoint !== undefined ? { gradePoint: Number(b.gradePoint) } : {}),
      };
    });

    normalized.sort((a, b) => b.minPct - a.minPct);
    for (let i = 1; i < normalized.length; i++) {
      if (normalized[i].minPct === normalized[i - 1].minPct) {
        throw new BadRequestException(`Duplicate or overlapping minPct (${normalized[i].minPct}%) between "${normalized[i - 1].grade}" and "${normalized[i].grade}".`);
      }
    }
    if (normalized[normalized.length - 1].minPct !== 0) {
      throw new BadRequestException('Grading scale bands must cover down to 0% (lowest band must have minPct = 0).');
    }

    const scaleName = String(dto?.name || 'Institutional Grading Scale').trim();
    const scheduleId = dto?.scheduleId || null;
    const regulationCode = dto?.regulationCode || null;
    const existing = scheduleId
      ? await this.prisma.gradingScale.findFirst({ where: { tenantId, scheduleId } })
      : await this.prisma.gradingScale.findFirst({ where: { tenantId, scheduleId: null, name: scaleName } });

    if (existing) {
      return this.prisma.gradingScale.update({
        where: { id: existing.id },
        data: {
          name: scaleName,
          regulationCode,
          bandsJson: normalized,
          isDefault: Boolean(dto?.isDefault),
        },
      });
    }
    return this.prisma.gradingScale.create({
      data: {
        tenantId,
        name: scaleName,
        regulationCode,
        scheduleId,
        bandsJson: normalized,
        isDefault: Boolean(dto?.isDefault),
      },
    });
  }

  async exportNadResults(tenantId: string, examId: string, mode: string, res: any) {
    if (!examId) throw new BadRequestException('examId is required for NAD export.');
    const [tenant, exam, schedules] = await Promise.all([
      this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { code: true, name: true } }),
      this.prisma.exam.findFirst({ where: { id: examId, tenantId } }),
      this.prisma.examSchedule.findMany({
        where: { tenantId, examId },
        include: {
          subject: { select: { id: true, code: true, name: true, credits: true, type: true } },
          marks: {
            include: {
              student: {
                select: {
                  id: true,
                  rollNumber: true,
                  universityRegNo: true,
                  apaarId: true,
                  firstName: true,
                  lastName: true,
                  gender: true,
                  dob: true,
                  parentName: true,
                  motherName: true,
                  email: true,
                  phone: true,
                  program: { select: { code: true, name: true } },
                  cohort: { select: { name: true } },
                },
              },
            },
          },
        },
        orderBy: { subject: { code: 'asc' } },
      }),
    ]);

    if (!exam) throw new NotFoundException('Examination not found.');

    const byStudent = new Map<string, { student: any; subjects: any[] }>();
    for (const sch of schedules) {
      for (const m of sch.marks || []) {
        if (!m.student) continue;
        if (!byStudent.has(m.studentId)) {
          byStudent.set(m.studentId, { student: m.student, subjects: [] });
        }
        byStudent.get(m.studentId)!.subjects.push({
          subject: sch.subject,
          marksObtained: Number(m.marksObtained || 0),
          maxMarks: Number(m.maxMarks || sch.maxMarks || 100),
          passMarks: Number(sch.passMarks || 40),
          isAbsent: Boolean(m.isAbsent),
          grade: m.grade || '',
        });
      }
    }

    const withApaar: { student: any; subjects: any[] }[] = [];
    const missingApaar: { student: any; subjects: any[] }[] = [];
    for (const entry of byStudent.values()) {
      if (entry.student.apaarId && /^\d{12}$/.test(entry.student.apaarId)) {
        withApaar.push(entry);
      } else {
        missingApaar.push(entry);
      }
    }

    const esc = (v: any) => `"${String(v ?? '').replace(/"/g, '""')}"`;

    if (String(mode || '').toLowerCase() === 'missing') {
      const headers = ['Roll Number', 'University Reg No', 'Student Name', 'Program', 'Batch', 'Email', 'Phone'];
      const lines = [
        headers.map(esc).join(','),
        ...missingApaar.map(({ student: s }) =>
          [
            s.rollNumber,
            s.universityRegNo || '',
            `${s.firstName || ''} ${s.lastName || ''}`.trim(),
            s.program?.name || '',
            s.cohort?.name || '',
            s.email || '',
            s.phone || '',
          ].map(esc).join(','),
        ),
      ];
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="nad-missing-apaar-${examId.slice(0, 8)}.csv"`);
      res.send('\uFEFF' + lines.join('\r\n'));
      return;
    }

    // Read official column order from docs/nad-template.csv
    const tplPath = path.resolve(process.cwd(), 'docs', 'nad-template.csv');
    const tplHeaderLine = fs.existsSync(tplPath)
      ? fs.readFileSync(tplPath, 'utf8').split(/\r?\n/)[0].trim()
      : 'ORG_CODE,ORG_NAME,ACADEMIC_COURSE_ID,COURSE_NAME,STREAM,SESSION,REGN_NO,RROLL,CNAME,GENDER,DOB,FNAME,MNAME,MRKS_REC_STATUS,RESULT,YEAR,MONTH,PERCENT,CGPA,SGPA,ABC_ACCOUNT_ID';
    const columns = tplHeaderLine.split(',').map((c) => c.trim()).filter(Boolean);
    const usingBuiltInHeader = !fs.existsSync(tplPath);

    const examYear = exam.startDate
      ? Number(new Intl.DateTimeFormat('en-IN', { year: 'numeric', timeZone: 'Asia/Kolkata' }).format(new Date(exam.startDate)))
      : new Date().getFullYear();
    const titleMonthMatch = String((exam as any).title || '').match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/i);
    const examMonth = titleMonthMatch
      ? titleMonthMatch[1].slice(0, 3).toUpperCase()
      : exam.startDate
      ? new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'Asia/Kolkata' }).format(new Date(exam.startDate)).toUpperCase()
      : 'MAY';

    // Real results: internal + external per regulation, credit-weighted SGPA (this exam's semester) and CGPA.
    const summaries = new Map<string, Awaited<ReturnType<typeof computeStudentCgpaAndBacklogs>>>();
    for (const { student: st } of withApaar) {
      summaries.set(st.id, await computeStudentCgpaAndBacklogs(this.prisma as any, tenantId, st.id));
    }
    const examSemester = Number(exam.semester || 0);

    const records = withApaar.map(({ student: s, subjects }) => {
      const summary = summaries.get(s.id)!;
      const resultBySubject = new Map(summary.latestResults.map((r) => [r.subjectId, r]));
      const rows = subjects.map((x) => ({ x, r: resultBySubject.get(x.subject?.id) }));
      const totals = rows.map(({ x, r }) => (r ? r.totalMarks : x.maxMarks ? (x.marksObtained / x.maxMarks) * 100 : 0));
      const pct = totals.length ? (totals.reduce((a, b) => a + b, 0) / totals.length).toFixed(2) : '0.00';
      const passedAll = rows.every(({ x, r }) => (r ? r.passed : !x.isAbsent && x.marksObtained >= x.passMarks));
      const semRow = summary.semesters.find((sm) => sm.semester === examSemester);
      const sgpa = (semRow ? semRow.sgpa : summary.sgpa).toFixed(2);
      const cgpa = summary.cgpa.toFixed(2);

      const record: Record<string, any> = {
        ORG_CODE: tenant?.code || '',
        ORG_NAME: tenant?.name || '',
        ACADEMIC_COURSE_ID: s.program?.code || '',
        COURSE_NAME: s.program?.name || '',
        STREAM: s.program?.code || '',
        SESSION: exam.academicYear || '',
        REGN_NO: s.universityRegNo || s.rollNumber || '',
        RROLL: s.rollNumber || '',
        CNAME: `${s.firstName || ''} ${s.lastName || ''}`.trim().toUpperCase(),
        GENDER: s.gender || '',
        DOB: s.dob ? formatDateDDMMYYYY(s.dob) : '',
        FNAME: s.parentName || '',
        MNAME: s.motherName || '',
        MRKS_REC_STATUS: 'O',
        RESULT: passedAll ? 'PASS' : 'FAIL',
        YEAR: examYear,
        MONTH: examMonth,
        PERCENT: pct,
        CGPA: cgpa,
        SGPA: sgpa,
        ABC_ACCOUNT_ID: s.apaarId,
      };

      rows.forEach(({ x: sub, r }, idx) => {
        const n = idx + 1;
        record[`SUB${n}NM`] = sub.subject?.name || '';
        record[`SUB${n}`] = sub.subject?.code || '';
        record[`SUB${n}_TH_MRKS`] = sub.isAbsent ? 'AB' : r ? r.externalMarks : sub.marksObtained;
        record[`SUB${n}_PR_MRKS`] = '';
        record[`SUB${n}_CE_MRKS`] = r && !r.externalOnly ? r.internalMarks : '';
        record[`SUB${n}_TOT`] = sub.isAbsent ? 'AB' : r ? r.totalMarks : sub.marksObtained;
        record[`SUB${n}_GRADE`] = r ? r.grade : sub.grade || '';
        record[`SUB${n}_GRADE_POINTS`] = r ? r.gradePoint : '';
        record[`SUB${n}_CREDIT`] = sub.subject?.credits ?? '';
        record[`SUB${n}_REMARKS`] = r ? (r.passed ? 'PASS' : 'FAIL') : '';
      });

      return record;
    });

    // Without docs/nad-template.csv the built-in header has no subject columns, so the
    // per-subject marks were dropped. Add SUBn columns for the largest number of subjects.
    if (usingBuiltInHeader) {
      const maxSubjects = withApaar.reduce((m, e) => Math.max(m, e.subjects.length), 0);
      const subCols = ['NM', '', '_TH_MRKS', '_PR_MRKS', '_CE_MRKS', '_TOT', '_GRADE', '_GRADE_POINTS', '_CREDIT', '_REMARKS'];
      for (let n = 1; n <= maxSubjects; n++) {
        for (const suffix of subCols) {
          const col = `SUB${n}${suffix}`;
          if (!columns.includes(col)) columns.push(col);
        }
      }
    }
    const rowsCsv = records.map((record) => columns.map((col) => esc(record[col] ?? '')).join(','));

    res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, X-NAD-Exported-Count, X-NAD-Missing-Count');
    res.setHeader('X-NAD-Exported-Count', String(withApaar.length));
    res.setHeader('X-NAD-Missing-Count', String(missingApaar.length));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="nad-results-${examId.slice(0, 8)}.csv"`);
    res.send('\uFEFF' + [columns.map(esc).join(','), ...rowsCsv].join('\r\n'));
  }

  // ========================================================
  // REVALUATION / RECOUNTING
  // ========================================================
  private async revaluationRows(tenantId: string, rows: any[]) {
    if (!rows.length) return [];
    const [marks, students] = await Promise.all([
      this.prisma.examMark.findMany({
        where: { tenantId, id: { in: rows.map((r) => r.examMarkId) } },
        select: {
          id: true,
          maxMarks: true,
          schedule: {
            select: {
              id: true,
              exam: { select: { id: true, title: true, semester: true, academicYear: true } },
              subject: { select: { id: true, code: true, name: true } },
            },
          },
        },
      }),
      this.prisma.studentProfile.findMany({
        where: { tenantId, id: { in: rows.map((r) => r.studentId) } },
        select: { id: true, rollNumber: true, firstName: true, lastName: true, program: { select: { code: true } }, cohort: { select: { name: true } } },
      }),
    ]);
    const mm = new Map(marks.map((m) => [m.id, m]));
    const sm = new Map(students.map((st) => [st.id, st]));
    return rows.map((r) => {
      const m: any = mm.get(r.examMarkId);
      const st: any = sm.get(r.studentId);
      return {
        ...r,
        oldMarks: Number(r.oldMarks),
        newMarks: r.newMarks === null ? null : Number(r.newMarks),
        finalMarks: r.finalMarks === null ? null : Number(r.finalMarks),
        maxMarks: m ? Number(m.maxMarks) : null,
        examTitle: m?.schedule?.exam?.title || '',
        semester: m?.schedule?.exam?.semester || null,
        academicYear: m?.schedule?.exam?.academicYear || '',
        subjectCode: m?.schedule?.subject?.code || '',
        subjectName: m?.schedule?.subject?.name || '',
        rollNumber: st?.rollNumber || '',
        studentName: st ? `${st.firstName || ''} ${st.lastName || ''}`.trim() : '',
        program: st?.program?.code || '',
        batch: st?.cohort?.name || '',
      };
    });
  }

  /** Marks a student can still ask to revalue: published result exams, inside the regulation's window. */
  async getMyRevaluationOptions(tenantId: string, studentId: string) {
    if (!studentId) throw new ForbiddenException('Student profile not linked.');
    const student = await this.prisma.studentProfile.findFirst({
      where: { id: studentId, tenantId },
      select: { cohort: { select: { regulation: true } } },
    });
    const rules = rulesFromRegulation((student as any)?.cohort?.regulation);
    const [marks, open, malpracticeCases] = await Promise.all([
      this.prisma.examMark.findMany({
        where: { tenantId, studentId, isAbsent: false, schedule: { exam: { resultsPublished: true } } },
        include: { schedule: { include: { exam: true, subject: { select: { id: true, code: true, name: true } } } } },
      }),
      this.prisma.examRevaluation.findMany({
        where: { tenantId, studentId, status: { in: ['Applied', 'Completed'] } },
        select: { examMarkId: true, type: true, status: true },
      }),
      this.prisma.malpracticeCase.findMany({
        where: {
          tenantId,
          studentId,
          status: 'DECIDED',
          decision: { in: ['CANCEL_SUBJECT', 'CANCEL_ALL_SUBJECTS', 'DEBAR'] },
        },
        select: { scheduleId: true, decision: true },
      }),
    ]);
    const cancelledScheduleIds = new Set(malpracticeCases.filter((c) => c.decision === 'CANCEL_SUBJECT').map((c) => c.scheduleId));
    const examLevelCaseScheduleIds = malpracticeCases
      .filter((c) => c.decision === 'CANCEL_ALL_SUBJECTS' || c.decision === 'DEBAR')
      .map((c) => c.scheduleId);
    const examLevelSchedules = examLevelCaseScheduleIds.length > 0
      ? await this.prisma.examSchedule.findMany({
          where: { tenantId, id: { in: examLevelCaseScheduleIds } },
          select: { examId: true },
        })
      : [];
    const cancelledExamIds = new Set(examLevelSchedules.map((s) => s.examId).filter(Boolean));
    const now = Date.now();
    return marks
      .filter((m) => isResultExam(m.schedule?.exam?.examType))
      .map((m) => {
        const publishedAt = m.schedule?.exam?.resultsPublishedAt ? new Date(m.schedule.exam.resultsPublishedAt) : null;
        const lastDate = publishedAt ? new Date(publishedAt.getTime() + rules.revaluationWindowDays * 86400000) : null;
        const existing = open.filter((o) => o.examMarkId === m.id);
        const cancelledMalpractice =
          cancelledScheduleIds.has(m.scheduleId) ||
          Boolean(m.schedule?.examId && cancelledExamIds.has(m.schedule.examId));
        const examFee = Number((m.schedule?.exam as any)?.examFee || 0);
        return {
          examMarkId: m.id,
          examTitle: m.schedule?.exam?.title || '',
          subjectCode: m.schedule?.subject?.code || '',
          subjectName: m.schedule?.subject?.name || '',
          marksObtained: Number(m.marksObtained),
          maxMarks: Number(m.maxMarks),
          grade: m.grade || '',
          lastDate,
          windowOpen: !cancelledMalpractice && (!lastDate || lastDate.getTime() >= now),
          cancelledMalpractice,
          revaluationFee: examFee > 0 ? examFee : null,
          alreadyApplied: existing.map((e) => `${e.type} (${e.status})`),
        };
      });
  }

  async applyRevaluation(tenantId: string, studentId: string, dto: { examMarkId: string; type?: string; reason?: string }) {
    if (!studentId) throw new ForbiddenException('Student profile not linked.');
    const type = String(dto?.type || 'REVALUATION').toUpperCase() === 'RECOUNTING' ? 'RECOUNTING' : 'REVALUATION';
    const mark = await this.prisma.examMark.findFirst({
      where: { id: dto?.examMarkId, tenantId, studentId },
      include: { schedule: { include: { exam: true } } },
    });
    if (!mark) throw new NotFoundException('Exam result not found.');
    if (!mark.schedule?.exam?.resultsPublished) throw new BadRequestException('Results of this exam are not published yet.');
    if (!isResultExam(mark.schedule.exam.examType)) throw new BadRequestException('Revaluation is only for end-semester and supplementary exams.');
    if (mark.isAbsent) throw new BadRequestException('You were absent for this exam, so there is nothing to revalue.');
    const examScheduleIds = mark.schedule?.examId
      ? (await this.prisma.examSchedule.findMany({
          where: { tenantId, examId: mark.schedule.examId },
          select: { id: true },
        })).map((s) => s.id)
      : [];
    const malpracticeCancel = await this.prisma.malpracticeCase.findFirst({
      where: {
        tenantId,
        studentId,
        status: 'DECIDED',
        OR: [
          { scheduleId: mark.scheduleId, decision: 'CANCEL_SUBJECT' },
          ...(examScheduleIds.length > 0
            ? [{ scheduleId: { in: examScheduleIds }, decision: { in: ['CANCEL_ALL_SUBJECTS', 'DEBAR'] } }]
            : []),
        ],
      },
      select: { id: true },
    });
    if (malpracticeCancel) {
      throw new BadRequestException('Revaluation cannot be requested for a subject cancelled due to malpractice.');
    }
    const student = await this.prisma.studentProfile.findFirst({ where: { id: studentId, tenantId }, select: { cohort: { select: { regulation: true } } } });
    const rules = rulesFromRegulation((student as any)?.cohort?.regulation);
    const publishedAt = mark.schedule.exam.resultsPublishedAt ? new Date(mark.schedule.exam.resultsPublishedAt) : null;
    if (publishedAt && publishedAt.getTime() + rules.revaluationWindowDays * 86400000 < Date.now()) {
      throw new BadRequestException(`The last date to apply was ${rules.revaluationWindowDays} days after the results were published.`);
    }
    const dup = await this.prisma.examRevaluation.findFirst({
      where: { tenantId, examMarkId: mark.id, type, status: { in: ['Applied', 'Completed'] } },
    });
    if (dup) throw new ConflictException(`You have already applied for ${type.toLowerCase()} of this subject.`);
    const created = await this.prisma.examRevaluation.create({
      data: {
        tenantId,
        examMarkId: mark.id,
        scheduleId: mark.scheduleId,
        studentId,
        type,
        status: 'Applied',
        reason: dto?.reason ? String(dto.reason).slice(0, 2000) : null,
        oldMarks: mark.marksObtained,
      },
    });
    return (await this.revaluationRows(tenantId, [created]))[0];
  }

  async listMyRevaluations(tenantId: string, studentId: string) {
    if (!studentId) throw new ForbiddenException('Student profile not linked.');
    const rows = await this.prisma.examRevaluation.findMany({ where: { tenantId, studentId }, orderBy: { createdAt: 'desc' } });
    return this.revaluationRows(tenantId, rows);
  }

  async cancelMyRevaluation(tenantId: string, studentId: string, id: string) {
    const row = await this.prisma.examRevaluation.findFirst({ where: { id, tenantId, studentId } });
    if (!row) throw new NotFoundException('Request not found.');
    if (row.status !== 'Applied') throw new BadRequestException('Only a request that is still waiting can be cancelled.');
    return this.prisma.examRevaluation.update({ where: { id }, data: { status: 'Cancelled' } });
  }

  async listRevaluations(tenantId: string, query: { status?: string; examId?: string }) {
    const where: any = { tenantId };
    if (query?.status && query.status !== 'ALL') where.status = query.status;
    if (query?.examId) {
      const scheduleIds = (await this.prisma.examSchedule.findMany({ where: { tenantId, examId: query.examId }, select: { id: true } })).map((x) => x.id);
      where.scheduleId = { in: scheduleIds };
    }
    const rows = await this.prisma.examRevaluation.findMany({ where, orderBy: { createdAt: 'asc' } });
    return this.revaluationRows(tenantId, rows);
  }

  /**
   * Complete (with the re-checked marks) or reject a request. On completion the regulation's rule
   * decides the final marks (default: the higher of old and new), and the result, grade and backlog
   * are worked out again.
   */
  async decideRevaluation(tenantId: string, id: string, dto: { action: string; newMarks?: any; remarks?: string }, user?: any) {
    const row = await this.prisma.examRevaluation.findFirst({ where: { id, tenantId } });
    if (!row) throw new NotFoundException('Request not found.');
    if (row.status !== 'Applied') throw new BadRequestException(`This request is already ${row.status.toLowerCase()}.`);
    const decidedBy = user?.name || user?.email || 'Examinations';
    const action = String(dto?.action || '').toUpperCase();
    if (action === 'REJECT') {
      if (!dto?.remarks || !String(dto.remarks).trim()) throw new BadRequestException('Give a reason for rejecting.');
      await this.auditService?.log({
        tenantId,
        module: 'Examinations & Marks',
        subModule: row.type === 'RECOUNTING' ? 'Recounting' : 'Revaluation',
        action: 'UPDATE',
        recordId: row.examMarkId,
        recordLabel: `${row.type === 'RECOUNTING' ? 'Recounting' : 'Revaluation'} rejected for student ${row.studentId}`,
        newValue: String(dto.remarks).trim(),
      });
      return this.prisma.examRevaluation.update({
        where: { id },
        data: { status: 'Rejected', remarks: String(dto.remarks).trim(), decidedBy, decidedAt: new Date() },
      });
    }
    if (action !== 'COMPLETE') throw new BadRequestException('Action must be COMPLETE or REJECT.');
    const mark = await this.prisma.examMark.findFirst({ where: { id: row.examMarkId, tenantId } });
    if (!mark) throw new NotFoundException('The exam mark no longer exists.');
    const max = Number(mark.maxMarks || 100);
    const newMarks = Number(dto?.newMarks);
    if (dto?.newMarks === undefined || dto?.newMarks === null || dto?.newMarks === '' || !Number.isFinite(newMarks) || newMarks < 0 || newMarks > max) {
      throw new BadRequestException(`Enter the re-checked marks (0 to ${max}).`);
    }
    const student = await this.prisma.studentProfile.findFirst({ where: { id: row.studentId, tenantId }, select: { cohort: { select: { regulation: true } } } });
    const rules = rulesFromRegulation((student as any)?.cohort?.regulation);
    const current = Number(mark.marksObtained);
    const finalMarks = revaluedMarks(current, newMarks, rules.revaluationRule);
    if (finalMarks !== current) {
      // Re-grade and update the backlog through the normal marks path.
      await this.recordMarksBatch(tenantId, mark.scheduleId, [
        { studentId: row.studentId, marksObtained: finalMarks, maxMarks: max, isAbsent: false, remarks: `${row.type === 'RECOUNTING' ? 'Recounted' : 'Revalued'}: ${current} -> ${finalMarks}` },
      ]);
    }
    // NAAC 2.5.2: keep a record of every revaluation outcome.
    await this.auditService?.log({
      tenantId,
      module: 'Examinations & Marks',
      subModule: row.type === 'RECOUNTING' ? 'Recounting' : 'Revaluation',
      action: 'UPDATE',
      recordId: row.examMarkId,
      recordLabel: `${row.type === 'RECOUNTING' ? 'Recounting' : 'Revaluation'} completed for student ${row.studentId}`,
      fieldChanged: 'marksObtained',
      oldValue: String(current),
      newValue: `re-checked ${newMarks}, final ${finalMarks} (${rules.revaluationRule === 'HIGHER' ? 'higher of the two kept' : 'new marks used'})`,
    });
    return this.prisma.examRevaluation.update({
      where: { id },
      data: {
        status: 'Completed',
        newMarks,
        finalMarks,
        remarks: dto?.remarks ? String(dto.remarks).trim() : finalMarks !== current ? `Marks changed from ${current} to ${finalMarks}.` : 'No change in marks.',
        decidedBy,
        decidedAt: new Date(),
      },
    });
  }
}
