import { Injectable, NotFoundException, BadRequestException, ConflictException, Optional } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../../common/audit/audit.service';

@Injectable()
export class FrontOfficeService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly auditService?: AuditService,
  ) {}

  private nextNumberFromCodes(codes: string[], prefix: string, startAt: number, pad: number): string {
    let maxSeq = startAt - 1;
    for (const c of codes) {
      if (c && c.startsWith(prefix)) {
        const suffix = Number.parseInt(c.slice(prefix.length), 10);
        if (!Number.isNaN(suffix) && suffix > maxSeq) maxSeq = suffix;
      }
    }
    return `${prefix}${String(maxSeq + 1).padStart(pad, '0')}`;
  }

  private async resolveProgram(tenantId: string, programId?: string | null, programName?: string | null) {
    if (programId) {
      const prog = await this.prisma.program.findFirst({ where: { id: programId, tenantId } });
      if (!prog) throw new BadRequestException('Selected program does not belong to this institution.');
      return prog;
    }
    const trimmed = (programName || '').trim();
    if (!trimmed || trimmed === '-- Undecided --' || trimmed.toLowerCase() === 'undecided') {
      return null;
    }
    const matched = await this.prisma.program.findFirst({
      where: {
        tenantId,
        OR: [
          { name: { equals: trimmed, mode: 'insensitive' } },
          { code: { equals: trimmed, mode: 'insensitive' } },
        ],
      },
    });
    if (!matched) {
      throw new BadRequestException(`Program "${trimmed}" does not exist in this institution. Select a valid program or Undecided.`);
    }
    return matched;
  }

  // ==========================================
  // DASHBOARD TELEMETRY STATS
  // ==========================================
  async getStats(tenantId: string) {
    const [visitors, postal, calls, enquiries] = await Promise.all([
      this.prisma.visitorPass.findMany({ where: { tenantId } }),
      this.prisma.postalRecord.findMany({ where: { tenantId } }),
      this.prisma.frontOfficeCallLog.findMany({ where: { tenantId } }),
      this.prisma.frontOfficeEnquiry.findMany({ where: { tenantId } })
    ]);

    const activeVisitors = visitors.filter(v => v.status === 'inside').length;
    const checkedOutVisitors = visitors.filter(v => v.status === 'out').length;

    const inwardPostal = postal.filter(p => p.type === 'INWARD').length;
    const outwardPostal = postal.filter(p => p.type === 'OUTWARD').length;

    const incomingCalls = calls.filter(c => c.callType === 'INCOMING').length;
    const outgoingCalls = calls.filter(c => c.callType === 'OUTGOING').length;

    const newEnquiries = enquiries.filter(e => e.status === 'New').length;
    const convertedEnquiries = enquiries.filter(e => e.status === 'Converted').length;

    return {
      totalVisitorsToday: visitors.length,
      currentlyInside: activeVisitors,
      checkedOut: checkedOutVisitors,
      totalPostalPackets: postal.length,
      inwardPostal,
      outwardPostal,
      totalCallsLogged: calls.length,
      incomingCalls,
      outgoingCalls,
      totalEnquiries: enquiries.length,
      newEnquiries,
      convertedEnquiries,
      recentVisitors: visitors.slice(0, 5),
      recentCalls: calls.slice(0, 5)
    };
  }

  // ==========================================
  // 1. VISITOR GATEPASSES CRUD
  // ==========================================
  async findVisitors(tenantId: string, status?: string) {
    return this.prisma.visitorPass.findMany({
      where: {
        tenantId,
        ...(status && status !== 'All' ? { status } : {})
      },
      orderBy: { inTime: 'desc' }
    });
  }

  async findVisitorById(tenantId: string, id: string) {
    const v = await this.prisma.visitorPass.findFirst({
      where: { id, tenantId }
    });
    if (!v) throw new NotFoundException('Visitor pass record not found.');
    return v;
  }

  async createVisitor(tenantId: string, dto: any) {
    const year = new Date().getFullYear();
    const prefix = `GP-${year}-`;
    const existingPasses = await this.prisma.visitorPass.findMany({
      where: { tenantId, passNumber: { startsWith: prefix } },
      select: { passNumber: true },
    });
    const passNumber = dto.passNumber || this.nextNumberFromCodes(existingPasses.map(p => p.passNumber), prefix, 101, 3);

    const created = await this.prisma.visitorPass.create({
      data: {
        tenantId,
        passNumber,
        visitorName: dto.visitorName || dto.visitor_name,
        phone: dto.phone,
        visitorType: dto.visitorType || dto.visitor_type || 'Guest',
        purpose: dto.purpose,
        personToMeet: dto.personToMeet || dto.person_to_meet,
        department: dto.department || null,
        idProof: dto.idProof || dto.id_proof || null,
        inTime: dto.inTime ? new Date(dto.inTime) : new Date(),
        status: 'inside'
      }
    });
    await this.auditService?.log({
      tenantId,
      module: 'Front Office',
      subModule: 'Visitors',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Visitor Pass ${created.passNumber}: ${created.visitorName} (Meet: ${created.personToMeet})`,
    });
    return created;
  }

  async updateVisitor(tenantId: string, id: string, dto: any) {
    const existing = await this.findVisitorById(tenantId, id);
    const updated = await this.prisma.visitorPass.update({
      where: { id: existing.id },
      data: {
        ...(dto.visitorName || dto.visitor_name ? { visitorName: dto.visitorName || dto.visitor_name } : {}),
        ...(dto.phone ? { phone: dto.phone } : {}),
        ...(dto.visitorType || dto.visitor_type ? { visitorType: dto.visitorType || dto.visitor_type } : {}),
        ...(dto.purpose ? { purpose: dto.purpose } : {}),
        ...(dto.personToMeet || dto.person_to_meet ? { personToMeet: dto.personToMeet || dto.person_to_meet } : {}),
        ...(dto.department !== undefined ? { department: dto.department } : {}),
        ...(dto.idProof !== undefined ? { idProof: dto.idProof } : {}),
        ...(dto.status ? { status: dto.status } : {})
      }
    });
    await this.auditService?.logDiff({
      tenantId,
      module: 'Front Office',
      subModule: 'Visitors',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Visitor Pass ${updated.passNumber}: ${updated.visitorName}`,
      before: existing,
      after: updated,
      fields: ['visitorName', 'purpose', 'personToMeet', 'status'],
    });
    return updated;
  }

  async checkoutVisitor(tenantId: string, id: string) {
    const existing = await this.findVisitorById(tenantId, id);
    const updated = await this.prisma.visitorPass.update({
      where: { id: existing.id },
      data: {
        status: 'out',
        outTime: new Date()
      }
    });
    await this.auditService?.log({
      tenantId,
      module: 'Front Office',
      subModule: 'Visitors',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Visitor checked out: ${existing.visitorName} (${existing.passNumber})`,
      fieldChanged: 'status',
      oldValue: existing.status,
      newValue: 'out',
    });
    return updated;
  }

  async deleteVisitor(tenantId: string, id: string) {
    const existing = await this.findVisitorById(tenantId, id);
    const deleted = await this.prisma.visitorPass.delete({
      where: { id: existing.id }
    });
    await this.auditService?.log({
      tenantId,
      module: 'Front Office',
      subModule: 'Visitors',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Visitor Pass deleted: ${existing.passNumber} (${existing.visitorName})`,
    });
    return deleted;
  }

  // ==========================================
  // 2. POSTAL & COURIER DISPATCHES CRUD
  // ==========================================
  async findPostal(tenantId: string, type?: string) {
    return this.prisma.postalRecord.findMany({
      where: {
        tenantId,
        ...(type && type !== 'All' ? { type } : {})
      },
      orderBy: { date: 'desc' }
    });
  }

  async createPostal(tenantId: string, dto: any) {
    let trackingNumber = dto.trackingNumber || dto.tracking_no || null;
    if (!trackingNumber) {
      const seqRows = await this.prisma.$queryRaw<Array<{ seq: bigint }>>`SELECT nextval('postal_tracking_seq')::bigint AS seq`;
      trackingNumber = `TRK-${String(Number(seqRows?.[0]?.seq || 1)).padStart(6, '0')}`;
    }
    const created = await this.prisma.postalRecord.create({
      data: {
        tenantId,
        type: dto.type || 'INWARD',
        trackingNumber,
        sender: dto.sender,
        recipient: dto.recipient,
        department: dto.department || null,
        notes: dto.notes || null,
        date: dto.date ? new Date(dto.date) : new Date(),
        status: dto.status && !(String(dto.type).toUpperCase() === 'OUTWARD' && dto.status === 'RECEIVED')
          ? dto.status
          : String(dto.type || '').toUpperCase() === 'OUTWARD' ? 'DISPATCHED' : 'RECEIVED'
      }
    });
    await this.auditService?.log({
      tenantId,
      module: 'Front Office',
      subModule: 'Postal',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Postal ${created.type}: ${created.sender} → ${created.recipient}`,
    });
    return created;
  }

  async updatePostal(tenantId: string, id: string, dto: any) {
    const existing = await this.prisma.postalRecord.findFirst({
      where: { id, tenantId }
    });
    if (!existing) throw new NotFoundException('Postal record not found');

    const updated = await this.prisma.postalRecord.update({
      where: { id: existing.id },
      data: {
        ...(dto.type ? { type: dto.type } : {}),
        ...(dto.trackingNumber || dto.tracking_no !== undefined ? { trackingNumber: dto.trackingNumber || dto.tracking_no } : {}),
        ...(dto.sender ? { sender: dto.sender } : {}),
        ...(dto.recipient ? { recipient: dto.recipient } : {}),
        ...(dto.department !== undefined ? { department: dto.department } : {}),
        ...(dto.notes !== undefined ? { notes: dto.notes } : {}),
        ...(dto.status ? { status: dto.status } : {})
      }
    });
    await this.auditService?.logDiff({
      tenantId,
      module: 'Front Office',
      subModule: 'Postal',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Postal ${updated.type}: ${updated.sender} → ${updated.recipient}`,
      before: existing,
      after: updated,
      fields: ['type', 'trackingNumber', 'sender', 'recipient', 'status'],
    });
    return updated;
  }

  async deletePostal(tenantId: string, id: string) {
    const existing = await this.prisma.postalRecord.findFirst({
      where: { id, tenantId }
    });
    if (!existing) throw new NotFoundException('Postal record not found');

    const deleted = await this.prisma.postalRecord.delete({
      where: { id: existing.id }
    });
    await this.auditService?.log({
      tenantId,
      module: 'Front Office',
      subModule: 'Postal',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Postal deleted: ${existing.sender} → ${existing.recipient}`,
    });
    return deleted;
  }

  // ==========================================
  // 3. TELEPHONE CALL LOGS CRUD
  // ==========================================
  async findCalls(tenantId: string) {
    return this.prisma.frontOfficeCallLog.findMany({
      where: { tenantId },
      orderBy: { callDate: 'desc' }
    });
  }

  async createCall(tenantId: string, dto: any) {
    const created = await this.prisma.frontOfficeCallLog.create({
      data: {
        tenantId,
        callerName: dto.callerName || dto.caller_name,
        phone: dto.phone,
        callType: dto.callType || dto.call_type || 'INCOMING',
        purpose: dto.purpose,
        duration: dto.duration || null,
        notes: dto.notes || null,
        callDate: dto.callDate ? new Date(dto.callDate) : new Date()
      }
    });
    await this.auditService?.log({
      tenantId,
      module: 'Front Office',
      subModule: 'Call Logs',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Call ${created.callType}: ${created.callerName} (${created.phone})`,
    });
    return created;
  }

  async updateCall(tenantId: string, id: string, dto: any) {
    const existing = await this.prisma.frontOfficeCallLog.findFirst({
      where: { id, tenantId }
    });
    if (!existing) throw new NotFoundException('Call log record not found');

    const updated = await this.prisma.frontOfficeCallLog.update({
      where: { id: existing.id },
      data: {
        ...(dto.callerName || dto.caller_name ? { callerName: dto.callerName || dto.caller_name } : {}),
        ...(dto.phone ? { phone: dto.phone } : {}),
        ...(dto.callType || dto.call_type ? { callType: dto.callType || dto.call_type } : {}),
        ...(dto.purpose ? { purpose: dto.purpose } : {}),
        ...(dto.duration !== undefined ? { duration: dto.duration } : {}),
        ...(dto.notes !== undefined ? { notes: dto.notes } : {})
      }
    });
    await this.auditService?.logDiff({
      tenantId,
      module: 'Front Office',
      subModule: 'Call Logs',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Call Log: ${updated.callerName}`,
      before: existing,
      after: updated,
      fields: ['callerName', 'phone', 'callType', 'purpose'],
    });
    return updated;
  }

  async deleteCall(tenantId: string, id: string) {
    const existing = await this.prisma.frontOfficeCallLog.findFirst({
      where: { id, tenantId }
    });
    if (!existing) throw new NotFoundException('Call log record not found');

    const deleted = await this.prisma.frontOfficeCallLog.delete({
      where: { id: existing.id }
    });
    await this.auditService?.log({
      tenantId,
      module: 'Front Office',
      subModule: 'Call Logs',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Call Log deleted: ${existing.callerName}`,
    });
    return deleted;
  }

  // ==========================================
  // 4. ADMISSION & PUBLIC ENQUIRIES CRUD
  // ==========================================
  async findEnquiries(tenantId: string, query?: any) {
    return this.prisma.frontOfficeEnquiry.findMany({
      where: {
        tenantId,
        ...(query?.status && query.status !== 'All' ? { status: query.status } : {}),
        ...(query?.source && query.source !== 'All' ? { enquirySource: query.source } : {})
      },
      include: {
        programRef: {
          select: { id: true, name: true, code: true }
        }
      },
      orderBy: { createdAt: 'desc' }
    });
  }

  /** F06-01: next follow-up date (blank clears it). */
  private parseFollowUpDate(v: any): Date | null {
    if (v === undefined || v === null || v === '') return null;
    const d = new Date(v);
    if (Number.isNaN(d.getTime())) throw new BadRequestException('Enter a valid follow-up date.');
    return d;
  }

  async createEnquiry(tenantId: string, dto: any) {
    const year = new Date().getFullYear();
    const prefix = `ENQ-${year}-`;
    const existingEnqs = await this.prisma.frontOfficeEnquiry.findMany({
      where: { tenantId, enquiryNumber: { startsWith: prefix } },
      select: { enquiryNumber: true }
    });
    const enquiryNumber = dto.enquiryNumber || this.nextNumberFromCodes(existingEnqs.map(e => e.enquiryNumber), prefix, 201, 3);

    const rawProgramId = dto.programId || (dto.program_id && /^[0-9a-f-]{36}$/i.test(dto.program_id) ? dto.program_id : null);
    const rawProgramName = dto.program || (!rawProgramId ? dto.program_id : null);
    const matchedProg = await this.resolveProgram(tenantId, rawProgramId, rawProgramName);

    const created = await this.prisma.frontOfficeEnquiry.create({
      data: {
        tenantId,
        enquiryNumber,
        studentName: dto.studentName || dto.student_name,
        parentName: dto.parentName || dto.parent_name || null,
        mobile: dto.mobile,
        email: dto.email || null,
        programId: matchedProg?.id || null,
        program: matchedProg?.name || 'Undecided',
        enquirySource: dto.enquirySource || dto.enquiry_source || 'Walk-In',
        assignedCounsellor: dto.assignedCounsellor || dto.assigned_counsellor || null,
        status: dto.status || 'New',
        remarks: dto.remarks || null,
        followups: dto.followups || [],
        nextFollowUpDate: this.parseFollowUpDate(dto.nextFollowUpDate ?? dto.next_follow_up_date),
      },
      include: { programRef: { select: { id: true, name: true, code: true } } }
    });
    await this.auditService?.log({
      tenantId,
      module: 'Front Office',
      subModule: 'Enquiries',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Enquiry ${created.enquiryNumber}: ${created.studentName} (${created.program})`,
    });
    return created;
  }

  async updateEnquiry(tenantId: string, id: string, dto: any) {
    const existing = await this.prisma.frontOfficeEnquiry.findFirst({
      where: { id, tenantId }
    });
    if (!existing) throw new NotFoundException('Enquiry record not found');

    let nextProgramId = existing.programId;
    let nextProgramName = existing.program;
    const rawProgramId = dto.programId !== undefined ? dto.programId : (dto.program_id && /^[0-9a-f-]{36}$/i.test(dto.program_id) ? dto.program_id : undefined);
    const rawProgramName = dto.program !== undefined ? dto.program : (!rawProgramId && dto.program_id !== undefined ? dto.program_id : undefined);

    if (rawProgramId !== undefined || rawProgramName !== undefined) {
      const matchedProg = await this.resolveProgram(tenantId, rawProgramId || null, rawProgramName || null);
      nextProgramId = matchedProg?.id || null;
      nextProgramName = matchedProg?.name || 'Undecided';
    }

    const updated = await this.prisma.frontOfficeEnquiry.update({
      where: { id: existing.id },
      data: {
        ...(dto.studentName || dto.student_name ? { studentName: dto.studentName || dto.student_name } : {}),
        ...(dto.parentName || dto.parent_name !== undefined ? { parentName: dto.parentName || dto.parent_name } : {}),
        ...(dto.mobile ? { mobile: dto.mobile } : {}),
        ...(dto.email !== undefined ? { email: dto.email } : {}),
        programId: nextProgramId,
        program: nextProgramName,
        ...(dto.enquirySource || dto.enquiry_source ? { enquirySource: dto.enquirySource || dto.enquiry_source } : {}),
        ...(dto.assignedCounsellor || dto.assigned_counsellor !== undefined ? { assignedCounsellor: dto.assignedCounsellor || dto.assigned_counsellor } : {}),
        ...(dto.status ? { status: dto.status } : {}),
        ...(dto.remarks !== undefined ? { remarks: dto.remarks } : {}),
        ...(dto.followups !== undefined ? { followups: dto.followups } : {}),
        ...((dto.nextFollowUpDate ?? dto.next_follow_up_date) !== undefined
          ? { nextFollowUpDate: this.parseFollowUpDate(dto.nextFollowUpDate ?? dto.next_follow_up_date) }
          : {})
      },
      include: { programRef: { select: { id: true, name: true, code: true } } }
    });
    await this.auditService?.logDiff({
      tenantId,
      module: 'Front Office',
      subModule: 'Enquiries',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Enquiry ${updated.enquiryNumber}: ${updated.studentName}`,
      before: existing,
      after: updated,
      fields: ['studentName', 'program', 'assignedCounsellor', 'status'],
    });
    return updated;
  }

  async addFollowup(tenantId: string, id: string, dto: { notes: string; counsellor?: string; nextFollowUpDate?: string }) {
    const enquiry = await this.prisma.frontOfficeEnquiry.findFirst({
      where: { id, tenantId }
    });
    if (!enquiry) throw new NotFoundException('Enquiry not found');

    const existingFollowups = Array.isArray(enquiry.followups) ? (enquiry.followups as any[]) : [];
    const newFollowup = {
      date: new Date().toISOString().split('T')[0],
      notes: dto.notes,
      counsellor: dto.counsellor || enquiry.assignedCounsellor || 'Staff',
      ...(dto.nextFollowUpDate ? { nextFollowUpDate: String(dto.nextFollowUpDate).slice(0, 10) } : {}),
    };

    const updated = await this.prisma.frontOfficeEnquiry.update({
      where: { id: enquiry.id },
      data: {
        followups: [newFollowup, ...existingFollowups],
        // F06-01: each follow-up can set the next follow-up date (blank clears it).
        nextFollowUpDate: this.parseFollowUpDate(dto.nextFollowUpDate),
        status: enquiry.status === 'New' ? 'Contacted' : enquiry.status
      }
    });
    await this.auditService?.log({
      tenantId,
      module: 'Front Office',
      subModule: 'Enquiries',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Follow-up added to ${enquiry.enquiryNumber}: ${enquiry.studentName}`,
      newValue: dto.notes,
    });
    return updated;
  }

  async convertToLead(tenantId: string, id: string) {
    const { enquiry, updated, lead } = await this.prisma.$transaction(async (tx) => {
      const enquiry = await tx.frontOfficeEnquiry.findFirst({
        where: { id, tenantId }
      });
      if (!enquiry) throw new NotFoundException('Enquiry not found');
      if (String(enquiry.status).toLowerCase() === 'converted') {
        throw new ConflictException(`Enquiry ${enquiry.enquiryNumber} has already been converted to a Lead.`);
      }

      const claimed = await tx.frontOfficeEnquiry.updateMany({
        where: { id: enquiry.id, tenantId, status: { not: 'Converted' } },
        data: { status: 'Converted' },
      });
      if (claimed.count === 0) {
        throw new ConflictException(`Enquiry ${enquiry.enquiryNumber} has already been converted to a Lead.`);
      }

      let programId = enquiry.programId;
      let programName = enquiry.program;
      if (programId) {
        const prog = await tx.program.findFirst({ where: { id: programId, tenantId } });
        if (prog) programName = prog.name;
        else programId = null;
      } else if (programName) {
        const prog = await tx.program.findFirst({
          where: {
            tenantId,
            OR: [
              { name: { equals: programName.trim(), mode: 'insensitive' } },
              { code: { equals: programName.trim(), mode: 'insensitive' } },
            ],
          },
        });
        if (prog) {
          programId = prog.id;
          programName = prog.name;
        }
      }

      // 1. Create Lead in Module 02 Admissions carrying the programId link
      const lead = await tx.lead.create({
        data: {
          tenantId,
          fullName: enquiry.studentName,
          phone: enquiry.mobile,
          email: enquiry.email || null,
          source: enquiry.enquirySource || 'Walk-In',
          programId,
          programName,
          status: 'New',
          assignedTo: enquiry.assignedCounsellor || null,
          notes: `Converted from Front Office Enquiry (${enquiry.enquiryNumber}). Parent: ${enquiry.parentName || 'N/A'}. Remarks: ${enquiry.remarks || 'None'}`
        }
      });

      const updated = await tx.frontOfficeEnquiry.findUnique({ where: { id: enquiry.id } });
      return { enquiry, updated, lead };
    });

    await this.auditService?.log({
      tenantId,
      module: 'Front Office',
      subModule: 'Enquiries',
      action: 'APPROVE',
      recordId: id,
      recordLabel: `Enquiry ${enquiry.enquiryNumber} converted to Admission Lead (${lead.fullName})`,
      fieldChanged: 'status',
      oldValue: enquiry.status,
      newValue: 'Converted',
    });

    return { enquiry: updated, lead };
  }

  async deleteEnquiry(tenantId: string, id: string) {
    const existing = await this.prisma.frontOfficeEnquiry.findFirst({
      where: { id, tenantId }
    });
    if (!existing) throw new NotFoundException('Enquiry record not found');

    const deleted = await this.prisma.frontOfficeEnquiry.delete({
      where: { id: existing.id }
    });
    await this.auditService?.log({
      tenantId,
      module: 'Front Office',
      subModule: 'Enquiries',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Enquiry deleted: ${existing.enquiryNumber} (${existing.studentName})`,
    });
    return deleted;
  }
}
