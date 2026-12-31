import { Injectable, NotFoundException, BadRequestException, ForbiddenException, Optional } from '@nestjs/common';
import { SmsService } from '../sms/sms.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../../common/audit/audit.service';
import { assertLeaveAllowed } from '../../common/helpers/hr-policy.helper';

@Injectable()
export class LeavesService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly auditService?: AuditService,
    @Optional() private readonly sms?: SmsService,
  ) { }

  async findAll(tenantId: string, query?: { staffId?: string; status?: string; leaveType?: string }, currentUser?: any) {
    const where: any = { tenantId };

    // Scoping: only admins or users acting with leave-approval permission may view all staff leaves
    const role = (currentUser?.role || '').toUpperCase().replace(/-/g, '_');
    const isAdminOrApprover = role === 'CAMPUS_ADMIN' || role === 'SUPER_ADMIN' || Boolean(currentUser?.actingAsAdmin);
    if (!isAdminOrApprover) {
      if (role === 'STUDENT' || role === 'PARENT' || !currentUser?.id) {
        throw new ForbiddenException('Only staff members may view staff leave applications.');
      }
      const staffRecord = await this.prisma.staffProfile.findFirst({
        where: { tenantId, userId: currentUser.id },
      });
      // No employee record: nothing of theirs to show (never everyone's leaves).
      where.staffId = staffRecord ? staffRecord.id : '00000000-0000-0000-0000-000000000000';
    } else if (query?.staffId && query.staffId !== 'ALL' && query.staffId !== 'All') {
      where.staffId = query.staffId;
    }

    if (query?.status && query.status !== 'ALL' && query.status !== 'All') {
      where.status = { equals: query.status, mode: 'insensitive' };
    }
    if (query?.leaveType && query.leaveType !== 'ALL' && query.leaveType !== 'All') {
      where.leaveType = { equals: query.leaveType, mode: 'insensitive' };
    }

    return this.prisma.leaveApplication.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: {
        staff: {
          select: {
            id: true,
            employeeCode: true,
            firstName: true,
            lastName: true,
            designation: true,
            department: { select: { name: true } },
          },
        },
      },
    });
  }

  async apply(tenantId: string, dto: any, currentUser?: any) {
    const role = (currentUser?.role || '').toUpperCase().replace(/-/g, '_');
    if (role === 'STUDENT' || role === 'PARENT') {
      throw new ForbiddenException('Students and parents cannot submit staff leave applications.');
    }
    const isAdminOrApprover = role === 'CAMPUS_ADMIN' || role === 'SUPER_ADMIN' || Boolean(currentUser?.actingAsAdmin);

    let resolvedStaffId = dto.staffId || dto.staff_id;
    if (!isAdminOrApprover) {
      const staff = currentUser?.id
        ? await this.prisma.staffProfile.findFirst({ where: { tenantId, userId: currentUser.id } })
        : null;
      if (!staff) {
        throw new ForbiddenException('No staff profile linked to your account.');
      }
      if (resolvedStaffId && resolvedStaffId !== staff.id) {
        throw new ForbiddenException('You can only submit leave applications for yourself.');
      }
      resolvedStaffId = staff.id;
    } else if (!resolvedStaffId && currentUser?.id) {
      const staff = await this.prisma.staffProfile.findFirst({
        where: { tenantId, userId: currentUser.id },
      });
      if (staff) resolvedStaffId = staff.id;
    }

    const leaveType = dto.leaveType || dto.leave_type;
    const startDateStr = dto.startDate || dto.start_date;
    const endDateStr = dto.endDate || dto.end_date;

    if (!resolvedStaffId || !startDateStr || !endDateStr || !leaveType) {
      throw new BadRequestException('Staff ID, start date, end date, and leave type are required.');
    }

    const start = new Date(startDateStr);
    const end = new Date(endDateStr);
    const diffTime = Math.abs(end.getTime() - start.getTime());
    const days = Math.ceil(diffTime / (1000 * 60 * 60 * 24)) + 1;
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) throw new BadRequestException('Valid start and end dates are required.');
    if (end < start) throw new BadRequestException('End date cannot be before start date.');
    // Leave types and yearly quotas from HR → HR Settings (only when the college has set them up).
    await assertLeaveAllowed(this.prisma, tenantId, resolvedStaffId, leaveType, start, days);

    const created = await this.prisma.leaveApplication.create({
      data: {
        tenantId,
        staffId: resolvedStaffId,
        leaveType,
        startDate: start,
        endDate: end,
        daysCount: days,
        reason: (dto.reason || 'Personal leave').trim(),
        status: isAdminOrApprover ? (dto.status || 'pending') : 'pending',
      },
      include: {
        staff: true,
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Leave Management',
      subModule: 'Leave Applications',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Leave applied: ${created.staff?.firstName || resolvedStaffId} ${created.staff?.lastName || ''} (${created.leaveType}, ${created.daysCount} days)`.trim(),
      performedBy: currentUser?.email,
    });
    return created;
  }

  async updateStatus(tenantId: string, id: string, status: string, approvedBy?: string, currentUser?: any) {
    const role = (currentUser?.role || '').toUpperCase().replace(/-/g, '_');
    const isAdminOrApprover = role === 'CAMPUS_ADMIN' || role === 'SUPER_ADMIN' || Boolean(currentUser?.actingAsAdmin);
    if (!isAdminOrApprover) {
      throw new ForbiddenException('You do not have permission to approve or reject staff leave applications.');
    }

    const existing = await this.prisma.leaveApplication.findFirst({
      where: { id, tenantId },
      include: {
        staff: true,
      },
    });

    if (!existing) {
      throw new NotFoundException(`Leave application #${id} not found.`);
    }

    const updated = await this.prisma.leaveApplication.update({
      where: { id },
      data: {
        status: status.toLowerCase(),
        approvedBy: approvedBy || (currentUser?.name || 'Campus Administrator'),
      },
      include: {
        staff: true,
      },
    });
    const normStatus = status.toLowerCase();
    await this.auditService?.log({
      tenantId,
      module: 'Leave Management',
      subModule: 'Leave Approvals',
      action: normStatus === 'approved' ? 'APPROVE' : (normStatus === 'rejected' ? 'REJECT' : 'UPDATE'),
      recordId: id,
      recordLabel: `Leave ${normStatus.toUpperCase()}: ${existing.staff?.firstName || existing.staffId} ${existing.staff?.lastName || ''} (${existing.leaveType})`.trim(),
      fieldChanged: 'status',
      oldValue: existing.status,
      newValue: updated.status,
      performedBy: currentUser?.email || approvedBy,
    });
    // Version 1.1: leave decision SMS to the staff member (only when the college switched it on).
    if (this.sms && (normStatus === 'approved' || normStatus === 'rejected') && existing.status !== updated.status) {
      const from = existing.startDate;
      this.sms.sendLater(tenantId, 'LEAVE_DECISION', [{ phone: existing.staff?.phone, name: existing.staff?.firstName }], [
        existing.staff?.firstName || 'Staff', from ? new Date(from).toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata' }) : '-', normStatus,
      ]);
    }
    return updated;
  }

  async delete(tenantId: string, id: string) {
    const existing = await this.prisma.leaveApplication.findFirst({
      where: { id, tenantId },
    });

    if (!existing) {
      throw new NotFoundException(`Leave application #${id} not found.`);
    }

    const deleted = await this.prisma.leaveApplication.delete({
      where: { id },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Leave Management',
      subModule: 'Leave Applications',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Leave deleted: ${existing.leaveType} (${existing.daysCount} days)`,
      oldValue: existing.status,
    });
    return deleted;
  }

  private async seedInitialLeaves(tenantId: string) {
    if (process.env.NODE_ENV === 'production') return;
    let staff = await this.prisma.staffProfile.findMany({ where: { tenantId } });
    if (staff.length === 0) return;

    const s1 = staff[0];
    const s2 = staff[1] || staff[0];
    const s3 = staff[2] || staff[0];
    const s4 = staff[3] || staff[0];

    const today = new Date();
    const d1Start = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 2);
    const d1End = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 4);

    const d2Start = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 10);
    const d2End = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 8);

    const d3Start = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 5);
    const d3End = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 6);

    const d4Start = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 5);
    const d4End = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 4);

    await this.prisma.leaveApplication.createMany({
      data: [
        {
          tenantId,
          staffId: s1.id,
          leaveType: 'Casual Leave (CL)',
          startDate: d1Start,
          endDate: d1End,
          daysCount: 3,
          reason: 'Annual medical health checkup and personal appointment',
          status: 'pending',
        },
        {
          tenantId,
          staffId: s2.id,
          leaveType: 'On Duty (OD)',
          startDate: d2Start,
          endDate: d2End,
          daysCount: 3,
          reason: 'Invited Keynote Speaker at IEEE International Neural Systems Conference',
          status: 'approved',
          approvedBy: 'Director & Principal',
        },
        {
          tenantId,
          staffId: s3.id,
          leaveType: 'Casual Leave (CL)',
          startDate: d3Start,
          endDate: d3End,
          daysCount: 2,
          reason: 'Family event and personal travel',
          status: 'pending',
        },
        {
          tenantId,
          staffId: s4.id,
          leaveType: 'Earned Leave (EL)',
          startDate: d4Start,
          endDate: d4End,
          daysCount: 2,
          reason: 'Personal leave during mid-term exam cycle',
          status: 'rejected',
          approvedBy: 'Dean Academics',
        },
      ],
    });
  }
}
