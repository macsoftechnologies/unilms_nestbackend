import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../../common/audit/audit.service';
import { LIVE_SLOTS, slotTermFields } from '../../common/helpers/timetable-term.helper';

const DEFAULT_SETTINGS = {
  workingDays: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
  labBlockSize: 2,
  maxPeriodsPerTeacherPerDay: 5,
  maxSameSubjectPerDay: 2,
  maxConsecutiveTeacherPeriods: 3,
  preferFreePeriodAfterLab: true,
  timeLimitSeconds: 120,
};

@Injectable()
export class TimetableGeneratorService implements OnModuleInit {
  private readonly logger = new Logger(TimetableGeneratorService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  async onModuleInit() {
    const staleCutoff = new Date(Date.now() - 360_000);
    await this.prisma.timetableGenerationRun.updateMany({
      where: {
        status: { in: ['RUNNING', 'QUEUED'] },
        createdAt: { lt: staleCutoff },
      },
      data: { status: 'FAILED', finishedAt: new Date(), unplaced: [{ reason: 'Solver run timed out or server restarted.' }] },
    }).catch(() => {});
  }

  // ================= SETTINGS & UNAVAILABILITY =================
  async getSettings(tenantId: string) {
    const rec = await this.prisma.platformSetting.findUnique({
      where: { key: `${tenantId}:timetable_generator_settings` },
    });
    return { ...DEFAULT_SETTINGS, ...((rec?.value as any) || {}) };
  }

  async saveSettings(tenantId: string, dto: any) {
    const merged = {
      workingDays: Array.isArray(dto?.workingDays) && dto.workingDays.length > 0 ? dto.workingDays : DEFAULT_SETTINGS.workingDays,
      labBlockSize: Math.max(1, Math.min(4, Number(dto?.labBlockSize ?? DEFAULT_SETTINGS.labBlockSize))),
      maxPeriodsPerTeacherPerDay: Math.max(1, Number(dto?.maxPeriodsPerTeacherPerDay ?? DEFAULT_SETTINGS.maxPeriodsPerTeacherPerDay)),
      maxSameSubjectPerDay: Math.max(1, Number(dto?.maxSameSubjectPerDay ?? DEFAULT_SETTINGS.maxSameSubjectPerDay)),
      maxConsecutiveTeacherPeriods: Math.max(1, Number(dto?.maxConsecutiveTeacherPeriods ?? DEFAULT_SETTINGS.maxConsecutiveTeacherPeriods)),
      preferFreePeriodAfterLab: dto?.preferFreePeriodAfterLab !== false,
      timeLimitSeconds: Math.max(10, Math.min(300, Number(dto?.timeLimitSeconds ?? DEFAULT_SETTINGS.timeLimitSeconds))),
    };
    await this.prisma.platformSetting.upsert({
      where: { key: `${tenantId}:timetable_generator_settings` },
      create: { key: `${tenantId}:timetable_generator_settings`, value: merged },
      update: { value: merged },
    });
    return merged;
  }

  async listUnavailability(tenantId: string, staffId?: string) {
    return this.prisma.teacherUnavailability.findMany({
      where: { tenantId, ...(staffId ? { staffId } : {}) },
      include: {
        staff: { select: { id: true, firstName: true, lastName: true, employeeCode: true } },
        period: { select: { id: true, name: true, periodNumber: true, startTime: true, endTime: true } },
      },
      orderBy: [{ day: 'asc' }],
    });
  }

  async setTeacherUnavailability(tenantId: string, staffId: string, slots: { day: string; periodId: string }[]) {
    if (!staffId) throw new BadRequestException('staffId is required.');
    await this.prisma.$transaction(async (tx) => {
      await tx.teacherUnavailability.deleteMany({ where: { tenantId, staffId } });
      if (Array.isArray(slots) && slots.length > 0) {
        await tx.teacherUnavailability.createMany({
          data: slots.map((s) => ({ tenantId, staffId, day: s.day, periodId: s.periodId })),
          skipDuplicates: true,
        });
      }
    });
    return this.listUnavailability(tenantId, staffId);
  }

  // ================= QUEUE & BACKGROUND SOLVER =================
  async queueGeneration(tenantId: string, dto: { sectionIds?: string[]; cohortId?: string; hoursByAllocationId?: Record<string, number> }, user: any) {
    let sectionIds = Array.isArray(dto?.sectionIds) ? dto.sectionIds.filter(Boolean) : [];
    if (sectionIds.length === 0 && dto?.cohortId) {
      const secs = await this.prisma.section.findMany({ where: { tenantId, cohortId: dto.cohortId }, select: { id: true } });
      sectionIds = secs.map((s) => s.id);
    }
    if (sectionIds.length === 0) {
      throw new BadRequestException('Select at least one section (sectionIds) to generate a timetable.');
    }

    const userId = user?.id || user?.userId || user?.sub || null;
    const run = await this.prisma.timetableGenerationRun.create({
      data: {
        tenantId,
        scope: {
          sectionIds,
          cohortId: dto?.cohortId || null,
          hoursByAllocationId: dto?.hoursByAllocationId || {},
        },
        status: 'QUEUED',
        createdBy: userId,
      },
    });

    setTimeout(() => {
      this.executeRun(run.id, tenantId, { ...dto, sectionIds }).catch((err) => {
        this.logger.error(`Timetable generation run ${run.id} failed: ${err?.message}`);
      });
    }, 0);

    return { runId: run.id, status: 'QUEUED' };
  }

  private async executeRun(
    runId: string,
    tenantId: string,
    dto: { sectionIds?: string[]; cohortId?: string; hoursByAllocationId?: Record<string, number> },
  ) {
    await this.prisma.timetableGenerationRun.update({
      where: { id: runId },
      data: { status: 'RUNNING', startedAt: new Date() },
    });

    try {
      const settings = await this.getSettings(tenantId);
      const deadline = Date.now() + settings.timeLimitSeconds * 1000;

      const allocWhere: any = { tenantId };
      if (Array.isArray(dto?.sectionIds) && dto.sectionIds.length > 0) {
        allocWhere.sectionId = { in: dto.sectionIds };
      } else if (dto?.cohortId) {
        allocWhere.cohortId = dto.cohortId;
      }

      const [allocations, subjects, staffRows, studentCounts, allPeriods, unavailabilities, hallsRec, otherLiveSlots] = await Promise.all([
        this.prisma.facultySubjectAllocation.findMany({ where: allocWhere }),
        this.prisma.subject.findMany({ where: { tenantId } }),
        this.prisma.staffProfile.findMany({ where: { tenantId }, select: { id: true, firstName: true, lastName: true } }),
        this.prisma.studentProfile.groupBy({
          by: ['sectionId'],
          where: { tenantId, status: { equals: 'active', mode: 'insensitive' } },
          _count: true,
        }),
        this.prisma.timetablePeriod.findMany({
          where: { tenantId },
          orderBy: { periodNumber: 'asc' },
        }),
        this.prisma.teacherUnavailability.findMany({ where: { tenantId } }),
        this.prisma.platformSetting.findUnique({ where: { key: `${tenantId}:org_lecture_halls` } }),
        this.prisma.timetableSlot.findMany({
          where: {
            tenantId,
            ...LIVE_SLOTS,
            ...(Array.isArray(dto?.sectionIds) && dto.sectionIds.length > 0
              ? { sectionId: { notIn: dto.sectionIds } }
              : {}),
          },
        }),
      ]);
      const periods = allPeriods.filter((p) => !p.isBreak);

      const subjectById = new Map(subjects.map((s) => [s.id, s]));
      const staffById = new Map(staffRows.map((s) => [s.id, s]));
      const strengthBySection = new Map(studentCounts.filter((c) => c.sectionId).map((c) => [c.sectionId!, c._count]));

      if (allocations.length === 0 || periods.length === 0) {
        await this.prisma.timetableGenerationRun.update({
          where: { id: runId },
          data: {
            status: 'DONE',
            finishedAt: new Date(),
            score: 0,
            unplaced: [{ reason: allocations.length === 0 ? 'No subject allocations found for selected sections.' : 'No teaching periods configured.' }],
          },
        });
        return;
      }

      const days: string[] = settings.workingDays;
      const rawHalls = Array.isArray(hallsRec?.value) ? (hallsRec!.value as any[]) : [];
      const rooms = rawHalls.length > 0
        ? rawHalls.map((h: any) => ({
            name: String(h.name || h.roomName || h.code || 'Room'),
            type: String(h.roomType || h.type || 'Lecture Hall').toLowerCase(),
            capacity: Number(h.capacity || 60),
          }))
        : [{ name: 'Main Hall 1', type: 'lecture hall', capacity: 120 }, { name: 'Lab 1', type: 'lab', capacity: 60 }];

      const unavailableSet = new Set(unavailabilities.map((u) => `${u.staffId}:${u.day}:${u.periodId}`));
      const baseSecBusy = new Set<string>();
      const baseStaffBusy = new Set<string>();
      const baseRoomBusy = new Set<string>();

      for (const ls of otherLiveSlots) {
        if (ls.sectionId) baseSecBusy.add(`${ls.sectionId}:${ls.day}:${ls.periodId}`);
        if (ls.staffId) baseStaffBusy.add(`${ls.staffId}:${ls.day}:${ls.periodId}`);
        if (ls.room) baseRoomBusy.add(`${ls.room}:${ls.day}:${ls.periodId}`);
      }

      // Build valid consecutive non-break blocks from full allPeriods list (P6-5: never span across a break)
      const blockSize = settings.labBlockSize;
      const consecutiveBlocks: typeof allPeriods[] = [];
      for (let i = 0; i <= allPeriods.length - blockSize; i++) {
        const slice = allPeriods.slice(i, i + blockSize);
        if (slice.every((p) => !p.isBreak)) {
          consecutiveBlocks.push(slice);
        }
      }

      const periodIndexById = new Map(allPeriods.map((p, idx) => [p.id, idx]));

      const baseTasks = allocations.map((a) => {
        const subj = subjectById.get(a.subjectId);
        const stf = staffById.get(a.staffId);
        const isLab = String(subj?.type || '').toLowerCase().includes('lab') ||
          String(subj?.type || '').toLowerCase().includes('practical');
        const hours = Math.max(
          1,
          Math.min(10, Number(dto?.hoursByAllocationId?.[a.id] ?? Math.round(Number(subj?.credits || 3)))),
        );
        return { alloc: a, subj, stf, isLab, hours };
      });

      const totalHours = baseTasks.reduce((s, t) => s + t.hours, 0);
      let bestDraftSlots: any[] = [];
      let bestUnplaced: any[] = [];
      let bestPlacedHours = -1;

      const exceedsConsecutive = (staffBusy: Set<string>, staffId: string, day: string, candidatePeriodIds: string[]): boolean => {
        const maxConsec = settings.maxConsecutiveTeacherPeriods;
        const candSet = new Set(candidatePeriodIds);
        let run = 0;
        for (const p of allPeriods) {
          if (p.isBreak) {
            run = 0;
            continue;
          }
          if (staffBusy.has(`${staffId}:${day}:${p.id}`) || candSet.has(p.id)) {
            run++;
            if (run > maxConsec) return true;
          } else {
            run = 0;
          }
        }
        return false;
      };

      const maxAttempts = 15;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        if (Date.now() > deadline) break;

        const secBusy = new Set(baseSecBusy);
        const staffBusy = new Set(baseStaffBusy);
        const roomBusy = new Set(baseRoomBusy);
        const staffDayCount = new Map<string, number>();
        const secSubjectDayCount = new Map<string, number>();
        const draftSlots: any[] = [];
        const unplaced: any[] = [];
        let placedHours = 0;

        const labTasks = baseTasks.filter((t) => t.isLab);
        const theoryTasks = baseTasks.filter((t) => !t.isLab);
        if (attempt > 0) {
          labTasks.sort(() => Math.random() - 0.5);
          theoryTasks.sort(() => Math.random() - 0.5);
        } else {
          labTasks.sort((a, b) => b.hours - a.hours);
          theoryTasks.sort((a, b) => b.hours - a.hours);
        }
        const tasks = [...labTasks, ...theoryTasks];

        for (const task of tasks) {
          if (Date.now() > deadline) {
            unplaced.push({
              sectionId: task.alloc.sectionId,
              subject: task.subj?.name || task.alloc.subjectId,
              hoursRemaining: task.hours,
              reason: 'Solver time limit reached',
            });
            continue;
          }

          const secId = task.alloc.sectionId;
          const cohortId = task.alloc.cohortId || null;
          const strength = strengthBySection.get(secId) || 0;
          const staffId = task.alloc.staffId;
          let remaining = task.hours;

          if (task.isLab && remaining >= blockSize) {
            const labRooms = rooms.filter((r) => r.type.includes('lab') && r.capacity >= strength);
            const candidateRooms = labRooms.length > 0 ? labRooms : rooms.filter((r) => r.capacity >= strength);
            const dayOrder = attempt === 0 ? days : [...days].sort(() => Math.random() - 0.5);

            while (remaining >= blockSize) {
              let placedBlock = false;
              for (const day of dayOrder) {
                if (placedBlock) break;
                for (const blockPeriods of consecutiveBlocks) {
                  const secOk = blockPeriods.every((p) => !secBusy.has(`${secId}:${day}:${p.id}`));
                  const staffOk = blockPeriods.every(
                    (p) => !staffBusy.has(`${staffId}:${day}:${p.id}`) && !unavailableSet.has(`${staffId}:${day}:${p.id}`),
                  );
                  const staffDayOk = (staffDayCount.get(`${staffId}:${day}`) || 0) + blockSize <= settings.maxPeriodsPerTeacherPerDay;
                  const consecOk = !exceedsConsecutive(staffBusy, staffId, day, blockPeriods.map((p) => p.id));
                  if (!secOk || !staffOk || !staffDayOk || !consecOk) continue;

                  const rm = candidateRooms.find((r) => blockPeriods.every((p) => !roomBusy.has(`${r.name}:${day}:${p.id}`)));
                  if (!rm) continue;

                  for (const p of blockPeriods) {
                    secBusy.add(`${secId}:${day}:${p.id}`);
                    staffBusy.add(`${staffId}:${day}:${p.id}`);
                    roomBusy.add(`${rm.name}:${day}:${p.id}`);
                    draftSlots.push({
                      runId,
                      day,
                      periodId: p.id,
                      cohortId,
                      sectionId: secId,
                      subjectId: task.alloc.subjectId,
                      staffId,
                      room: rm.name,
                    });
                  }
                  staffDayCount.set(`${staffId}:${day}`, (staffDayCount.get(`${staffId}:${day}`) || 0) + blockSize);
                  secSubjectDayCount.set(`${secId}:${task.alloc.subjectId}:${day}`, (secSubjectDayCount.get(`${secId}:${task.alloc.subjectId}:${day}`) || 0) + blockSize);
                  remaining -= blockSize;
                  placedHours += blockSize;
                  placedBlock = true;
                  break;
                }
              }
              if (!placedBlock) break;
            }
          }

          const eligibleRooms = rooms.filter((r) => r.capacity >= strength);
          const roomPool = eligibleRooms.length > 0 ? eligibleRooms : rooms;

          while (remaining > 0) {
            let placedOne = false;
            const orderedDays = [...days].sort(
              (d1, d2) =>
                (secSubjectDayCount.get(`${secId}:${task.alloc.subjectId}:${d1}`) || 0) -
                (secSubjectDayCount.get(`${secId}:${task.alloc.subjectId}:${d2}`) || 0),
            );

            for (const day of orderedDays) {
              if (placedOne) break;
              if ((secSubjectDayCount.get(`${secId}:${task.alloc.subjectId}:${day}`) || 0) >= settings.maxSameSubjectPerDay) continue;
              if ((staffDayCount.get(`${staffId}:${day}`) || 0) >= settings.maxPeriodsPerTeacherPerDay) continue;

              for (const p of periods) {
                if (secBusy.has(`${secId}:${day}:${p.id}`)) continue;
                if (staffBusy.has(`${staffId}:${day}:${p.id}`) || unavailableSet.has(`${staffId}:${day}:${p.id}`)) continue;
                if (exceedsConsecutive(staffBusy, staffId, day, [p.id])) continue;
                const rm = roomPool.find((r) => !roomBusy.has(`${r.name}:${day}:${p.id}`));
                if (!rm) continue;

                secBusy.add(`${secId}:${day}:${p.id}`);
                staffBusy.add(`${staffId}:${day}:${p.id}`);
                roomBusy.add(`${rm.name}:${day}:${p.id}`);
                staffDayCount.set(`${staffId}:${day}`, (staffDayCount.get(`${staffId}:${day}`) || 0) + 1);
                secSubjectDayCount.set(`${secId}:${task.alloc.subjectId}:${day}`, (secSubjectDayCount.get(`${secId}:${task.alloc.subjectId}:${day}`) || 0) + 1);
                draftSlots.push({
                  runId,
                  day,
                  periodId: p.id,
                  cohortId,
                  sectionId: secId,
                  subjectId: task.alloc.subjectId,
                  staffId,
                  room: rm.name,
                });
                remaining--;
                placedHours++;
                placedOne = true;
                break;
              }
            }
            if (!placedOne) break;
          }

          if (remaining > 0) {
            unplaced.push({
              sectionId: secId,
              subject: `${task.subj?.code || ''} — ${task.subj?.name || task.alloc.subjectId}`,
              teacher: task.stf ? `${task.stf.firstName} ${task.stf.lastName || ''}`.trim() : task.alloc.staffId,
              hoursRemaining: remaining,
              reason: 'No clash-free period/room slot available respecting teacher unavailability, breaks, and daily limits.',
            });
          }
        }

        if (placedHours > bestPlacedHours) {
          bestPlacedHours = placedHours;
          bestDraftSlots = draftSlots;
          bestUnplaced = unplaced;
        }
        if (placedHours === totalHours) break;
      }

      const score = totalHours > 0 ? Math.round((bestPlacedHours / totalHours) * 100) : 100;

      await this.prisma.$transaction(async (tx) => {
        if (bestDraftSlots.length > 0) {
          await tx.timetableDraftSlot.createMany({ data: bestDraftSlots });
        }
        await tx.timetableGenerationRun.update({
          where: { id: runId },
          data: { status: 'DONE', finishedAt: new Date(), score, unplaced: bestUnplaced },
        });
      });
    } catch (err: any) {
      await this.prisma.timetableGenerationRun.update({
        where: { id: runId },
        data: { status: 'FAILED', finishedAt: new Date(), unplaced: [{ reason: err?.message || 'Solver error' }] },
      });
    }
  }

  // ================= DRAFT REVIEW, EDIT & PUBLISH =================
  listRuns(tenantId: string) {
    return this.prisma.timetableGenerationRun.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
      take: 20,
      include: { _count: { select: { draftSlots: true } } },
    });
  }

  async getRun(tenantId: string, runId: string) {
    const run = await this.prisma.timetableGenerationRun.findFirst({
      where: { id: runId, tenantId },
      include: {
        draftSlots: {
          include: {
            period: true,
            subject: { select: { id: true, code: true, name: true, type: true } },
            staff: { select: { id: true, firstName: true, lastName: true } },
          },
          orderBy: [{ day: 'asc' }, { period: { periodNumber: 'asc' } }],
        },
      },
    });
    if (!run) throw new NotFoundException('Generation run not found.');
    return run;
  }

  async updateDraftSlot(tenantId: string, slotId: string, dto: { day?: string; periodId?: string; room?: string }) {
    const slot = await this.prisma.timetableDraftSlot.findFirst({
      where: { id: slotId, run: { tenantId } },
      include: { run: true },
    });
    if (!slot) throw new NotFoundException('Draft slot not found.');

    const day = dto.day ?? slot.day;
    const periodId = dto.periodId ?? slot.periodId;
    const room = dto.room !== undefined ? dto.room : slot.room;
    const scopeSections: string[] = Array.isArray((slot.run?.scope as any)?.sectionIds) ? (slot.run.scope as any).sectionIds : [];

    // B2 clash checks inside draft AND against live timetable of other sections
    if (slot.sectionId) {
      const secClash = await this.prisma.timetableDraftSlot.findFirst({
        where: { runId: slot.runId, day, periodId, sectionId: slot.sectionId, NOT: { id: slotId } },
      });
      if (secClash) throw new BadRequestException('Section already has a class in this day & period.');
    }
    if (slot.staffId) {
      const unavail = await this.prisma.teacherUnavailability.findFirst({
        where: { tenantId, staffId: slot.staffId, day, periodId },
      });
      if (unavail) throw new BadRequestException('Teacher is marked unavailable for this day & period.');

      const staffClash = await this.prisma.timetableDraftSlot.findFirst({
        where: { runId: slot.runId, day, periodId, staffId: slot.staffId, NOT: { id: slotId } },
      });
      if (staffClash) throw new BadRequestException('Teacher is already booked in another section at this time.');

      const liveStaffClash = await this.prisma.timetableSlot.findFirst({
        where: {
          tenantId,
          ...LIVE_SLOTS,
          day,
          periodId,
          staffId: slot.staffId,
          ...(scopeSections.length > 0 ? { sectionId: { notIn: scopeSections } } : {}),
        },
      });
      if (liveStaffClash) throw new BadRequestException('Teacher is already booked in another section’s live timetable at this time.');
    }
    if (room) {
      const roomClash = await this.prisma.timetableDraftSlot.findFirst({
        where: { runId: slot.runId, day, periodId, room, NOT: { id: slotId } },
      });
      if (roomClash) throw new BadRequestException(`Room "${room}" is already occupied at this time.`);

      const liveRoomClash = await this.prisma.timetableSlot.findFirst({
        where: {
          tenantId,
          ...LIVE_SLOTS,
          day,
          periodId,
          room,
          ...(scopeSections.length > 0 ? { sectionId: { notIn: scopeSections } } : {}),
        },
      });
      if (liveRoomClash) throw new BadRequestException(`Room "${room}" is already booked in another section’s live timetable at this time.`);
    }

    return this.prisma.timetableDraftSlot.update({
      where: { id: slotId },
      data: { day, periodId, room },
    });
  }

  async publishRun(tenantId: string, runId: string, dto: { sectionIds?: string[]; confirmOverwriteWithSessions?: boolean }) {
    const run = await this.getRun(tenantId, runId);
    if (run.status !== 'DONE') throw new BadRequestException('Only completed draft runs can be published.');

    const targetSectionIds = Array.isArray(dto?.sectionIds) && dto.sectionIds.length > 0
      ? dto.sectionIds
      : Array.from(new Set(run.draftSlots.map((d) => d.sectionId).filter(Boolean) as string[]));

    if (targetSectionIds.length === 0) throw new BadRequestException('No sections to publish.');

    const slotsToPublish = run.draftSlots.filter((d) => d.sectionId && targetSectionIds.includes(d.sectionId));

    // Re-check against live timetable slots outside targetSectionIds (P6-11)
    const otherLive = await this.prisma.timetableSlot.findMany({
      where: { tenantId, ...LIVE_SLOTS, sectionId: { notIn: targetSectionIds } },
    });
    const liveStaffBusy = new Set(otherLive.filter((s) => s.staffId).map((s) => `${s.staffId}:${s.day}:${s.periodId}`));
    const liveRoomBusy = new Set(otherLive.filter((s) => s.room).map((s) => `${s.room}:${s.day}:${s.periodId}`));
    for (const sl of slotsToPublish) {
      if (sl.staffId && liveStaffBusy.has(`${sl.staffId}:${sl.day}:${sl.periodId}`)) {
        throw new BadRequestException(`Cannot publish: teacher clash on ${sl.day} against another section’s live timetable.`);
      }
      if (sl.room && liveRoomBusy.has(`${sl.room}:${sl.day}:${sl.periodId}`)) {
        throw new BadRequestException(`Cannot publish: room "${sl.room}" clash on ${sl.day} against another section’s live timetable.`);
      }
    }

    const sessionsCount = await this.prisma.classSession.count({
      where: { tenantId, sectionId: { in: targetSectionIds } },
    });
    if (sessionsCount > 0 && !dto?.confirmOverwriteWithSessions) {
      return {
        requiresConfirmation: true,
        sessionsCount,
        message: `${sessionsCount} attendance class session(s) already exist for the selected sections. Confirm overwrite to publish.`,
      };
    }

    const termBySection = await slotTermFields(this.prisma, tenantId, targetSectionIds);
    await this.prisma.$transaction(async (tx) => {
      const prev = await tx.timetableSlot.findMany({
        where: { tenantId, ...LIVE_SLOTS, sectionId: { in: targetSectionIds } },
      });
      await tx.timetableGenerationRun.update({
        where: { id: runId },
        data: {
          publishedSectionIds: targetSectionIds,
          previousSlots: prev.map((p) => ({
            day: p.day,
            periodId: p.periodId,
            cohortId: p.cohortId,
            sectionId: p.sectionId,
            subjectId: p.subjectId,
            staffId: p.staffId,
            room: p.room,
          })),
        },
      });
      await tx.timetableSlot.deleteMany({
        where: { tenantId, ...LIVE_SLOTS, sectionId: { in: targetSectionIds } },
      });
      if (slotsToPublish.length > 0) {
        await tx.timetableSlot.createMany({
          data: slotsToPublish.map((s) => ({
            tenantId,
            day: s.day,
            periodId: s.periodId,
            cohortId: s.cohortId,
            sectionId: s.sectionId,
            subjectId: s.subjectId,
            staffId: s.staffId,
            room: s.room,
            academicYear: (s.sectionId && termBySection.get(s.sectionId)?.academicYear) || null,
            semester: (s.sectionId && termBySection.get(s.sectionId)?.semester) || null,
          })),
        });
      }
    });

    await this.auditService?.log({
      tenantId,
      module: 'Academics',
      subModule: 'Timetable Generator',
      action: 'APPROVE',
      recordId: runId,
      recordLabel: `Published generated timetable for ${targetSectionIds.length} section(s)`,
    });

    return { published: true, sectionCount: targetSectionIds.length, slotsPublished: slotsToPublish.length };
  }

  async restorePrevious(tenantId: string, runId: string) {
    const run = await this.prisma.timetableGenerationRun.findFirst({ where: { id: runId, tenantId } });
    if (!run) throw new NotFoundException('Generation run not found.');
    const prev = Array.isArray(run.previousSlots) ? (run.previousSlots as any[]) : null;
    if (!prev) throw new BadRequestException('No previous timetable snapshot saved on this run.');

    const publishedIds = Array.isArray((run as any).publishedSectionIds)
      ? ((run as any).publishedSectionIds as string[])
      : Array.from(new Set(prev.map((p) => p.sectionId).filter(Boolean)));

    const restoreTerms = await slotTermFields(this.prisma, tenantId, publishedIds);
    await this.prisma.$transaction(async (tx) => {
      if (publishedIds.length > 0) {
        await tx.timetableSlot.deleteMany({ where: { tenantId, ...LIVE_SLOTS, sectionId: { in: publishedIds } } });
      }
      if (prev.length > 0) {
        await tx.timetableSlot.createMany({
          data: prev.map((p) => ({
            academicYear: (p.sectionId && restoreTerms.get(p.sectionId)?.academicYear) || null,
            semester: (p.sectionId && restoreTerms.get(p.sectionId)?.semester) || null,
            tenantId,
            day: p.day,
            periodId: p.periodId,
            cohortId: p.cohortId || null,
            sectionId: p.sectionId || null,
            subjectId: p.subjectId,
            staffId: p.staffId || null,
            room: p.room || null,
          })),
        });
      }
    });

    await this.auditService?.log({
      tenantId,
      module: 'Academics',
      subModule: 'Timetable Generator',
      action: 'UPDATE',
      recordId: runId,
      recordLabel: `Restored previous timetable from run ${runId.slice(0, 8)}`,
    });

    return { restored: true, slotsRestored: prev.length };
  }
}
