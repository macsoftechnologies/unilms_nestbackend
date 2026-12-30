import { BadRequestException } from '@nestjs/common';

/**
 * HR → HR Settings stores employment types and leave policies in the tenant setting
 * `org_hr_settings` ({ designations, employmentTypes, leavePolicies }).
 * Leave policies are enforced only for employment types that have at least one policy;
 * colleges that never fill HR Settings keep the old behaviour (any leave type, no quota).
 */
export type LeavePolicy = { empType: string; leaveType: string; annualQuota: number };

const norm = (s: any) => String(s ?? '').trim().toLowerCase();
export const isLopLeave = (leaveType: any) => /\blop\b|loss of pay/i.test(String(leaveType || ''));
export const LOP_LEAVE_TYPE = 'Loss of Pay (LOP)';

export async function getHrPolicies(prisma: any, tenantId: string): Promise<{ employmentTypes: string[]; leavePolicies: LeavePolicy[] }> {
  const row = await prisma.platformSetting.findUnique({ where: { key: `${tenantId}:org_hr_settings` } }).catch(() => null);
  let v: any = row?.value;
  if (v && typeof v === 'object' && !Array.isArray(v) && v.value && typeof v.value === 'object') v = v.value;
  const employmentTypes = Array.isArray(v?.employmentTypes)
    ? Array.from(new Set((v.employmentTypes as any[]).map((e) => String((e && typeof e === 'object' ? e.name : e) || '').trim()).filter(Boolean)))
    : [];
  const leavePolicies: LeavePolicy[] = Array.isArray(v?.leavePolicies)
    ? (v.leavePolicies as any[])
        .map((p) => ({ empType: String(p?.empType || '').trim(), leaveType: String(p?.leaveType || '').trim(), annualQuota: Number(p?.annualQuota) }))
        .filter((p) => p.empType && p.leaveType && Number.isFinite(p.annualQuota) && p.annualQuota >= 0)
    : [];
  return { employmentTypes, leavePolicies };
}

/** Staff with no employment type are treated as the first employment type in HR Settings. */
export function effectiveEmploymentType(staffType: string | null | undefined, employmentTypes: string[]): string | null {
  const t = String(staffType || '').trim();
  if (t) return t;
  return employmentTypes[0] || null;
}

export async function getLeaveBalance(prisma: any, tenantId: string, staffId: string, year?: number) {
  const staff = await prisma.staffProfile.findFirst({
    where: { id: staffId, tenantId },
    select: { id: true, firstName: true, lastName: true, employmentType: true },
  });
  if (!staff) throw new BadRequestException('Staff member not found.');
  const { employmentTypes, leavePolicies } = await getHrPolicies(prisma, tenantId);
  const empType = effectiveEmploymentType(staff.employmentType, employmentTypes);
  const policies = empType ? leavePolicies.filter((p) => norm(p.empType) === norm(empType)) : [];
  const y = Number.isFinite(year) && year ? Number(year) : new Date().getFullYear();
  const from = new Date(Date.UTC(y, 0, 1));
  const to = new Date(Date.UTC(y, 11, 31, 23, 59, 59));
  const rows = await prisma.leaveApplication.findMany({
    where: { tenantId, staffId, status: { in: ['pending', 'approved'] }, startDate: { gte: from, lte: to } },
    select: { leaveType: true, daysCount: true, status: true },
  });
  const baseLeaveName = (v: any) =>
    String(v || '')
      .replace(/\s*\([^)]*\)\s*/g, ' ')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, ' ');
  const types = policies.map((p) => {
    const pBase = baseLeaveName(p.leaveType);
    const mine = rows.filter((r: any) => norm(r.leaveType) === norm(p.leaveType) || (pBase && baseLeaveName(r.leaveType) === pBase));
    const used = mine.filter((r: any) => r.status === 'approved').reduce((a: number, r: any) => a + Number(r.daysCount || 0), 0);
    const pending = mine.filter((r: any) => r.status === 'pending').reduce((a: number, r: any) => a + Number(r.daysCount || 0), 0);
    return { leaveType: p.leaveType, annualQuota: p.annualQuota, used, pending, remaining: Math.max(0, p.annualQuota - used - pending) };
  });
  return {
    staffId,
    staffName: `${staff.firstName || ''} ${staff.lastName || ''}`.trim(),
    employmentType: staff.employmentType || null,
    appliedEmploymentType: empType,
    year: y,
    enforced: policies.length > 0,
    types,
    alwaysAllowed: [LOP_LEAVE_TYPE],
  };
}

/** Throws when the leave type is not allowed for the staff member or the yearly quota would be exceeded. */
export async function assertLeaveAllowed(prisma: any, tenantId: string, staffId: string, leaveType: string, start: Date, days: number) {
  if (isLopLeave(leaveType)) return; // loss of pay is always allowed (deducted in payroll)
  const bal = await getLeaveBalance(prisma, tenantId, staffId, start.getUTCFullYear());
  if (!bal.enforced) return;
  const t = bal.types.find(
    (x) =>
      norm(x.leaveType) === norm(leaveType) ||
      x.leaveType.replace(/\s*\([^)]*\)\s*/g, ' ').trim().toLowerCase() ===
        String(leaveType || '').replace(/\s*\([^)]*\)\s*/g, ' ').trim().toLowerCase(),
  );
  if (!t) {
    throw new BadRequestException(
      `"${leaveType}" is not a leave type for ${bal.appliedEmploymentType} staff. Allowed: ${bal.types.map((x) => x.leaveType).join(', ')} or ${LOP_LEAVE_TYPE}.`,
    );
  }
  if (days > t.remaining) {
    throw new BadRequestException(
      `Only ${t.remaining} day(s) of ${t.leaveType} left for ${bal.year} (yearly quota ${t.annualQuota}, used ${t.used}, pending ${t.pending}). Apply for fewer days or use ${LOP_LEAVE_TYPE}.`,
    );
  }
}
