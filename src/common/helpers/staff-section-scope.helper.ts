import { PrismaService } from '../../prisma/prisma.service';

/**
 * Which class sections a signed-in staff member may see and correct attendance for.
 *
 * - Admins, org admins and desk users acting as admin are unrestricted.
 * - A plain faculty member may VIEW sections they teach, sections they are class teacher of,
 *   and (as HOD) every section in their department.
 * - They may CORRECT only as class teacher of that section or as HOD of its department.
 */
export interface StaffSectionScope {
  unrestricted: boolean;
  viewSectionIds: Set<string>;
  correctSectionIds: Set<string>;
}

export async function getStaffSectionScope(
  prisma: PrismaService,
  tenantId: string,
  user: any,
): Promise<StaffSectionScope> {
  const baseRole = String(user?.baseRole || user?.role || '').toUpperCase().replace(/-/g, '_');
  const effectiveRole = String(user?.role || '').toUpperCase().replace(/-/g, '_');
  const unrestricted =
    baseRole === 'SUPER_ADMIN' ||
    baseRole === 'CAMPUS_ADMIN' ||
    Boolean(user?.isOrgAdmin) ||
    Boolean(user?.actingAsAdmin) ||
    (effectiveRole === 'CAMPUS_ADMIN' && baseRole === 'STAFF');
  if (unrestricted) {
    return { unrestricted: true, viewSectionIds: new Set(), correctSectionIds: new Set() };
  }

  const userId = user?.id || user?.userId || user?.sub;
  const staff = userId
    ? await prisma.staffProfile.findFirst({ where: { tenantId, userId }, select: { id: true } })
    : null;
  if (!staff) {
    return { unrestricted: false, viewSectionIds: new Set(), correctSectionIds: new Set() };
  }

  const [allocations, hodDept] = await Promise.all([
    prisma.facultySubjectAllocation.findMany({
      where: { tenantId, staffId: staff.id },
      select: { sectionId: true, isClassTeacher: true },
    }),
    prisma.department.findFirst({ where: { tenantId, headStaffId: staff.id }, select: { id: true } }),
  ]);

  const viewSectionIds = new Set<string>();
  const correctSectionIds = new Set<string>();
  for (const a of allocations) {
    if (!a.sectionId) continue;
    viewSectionIds.add(a.sectionId);
    if (a.isClassTeacher) correctSectionIds.add(a.sectionId);
  }
  if (hodDept) {
    const deptSections = await prisma.section.findMany({
      where: { tenantId, cohort: { program: { departmentId: hodDept.id } } },
      select: { id: true },
    });
    for (const s of deptSections) {
      viewSectionIds.add(s.id);
      correctSectionIds.add(s.id);
    }
  }
  return { unrestricted: false, viewSectionIds, correctSectionIds };
}
