import { Injectable, UnauthorizedException, NotFoundException, BadRequestException, ForbiddenException, ConflictException, Optional } from '@nestjs/common';
import { assertTenantAccess, evaluateTenantAccess, getGraceDays } from '../../common/subscription/subscription.policy';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../prisma/prisma.service';
import { LoginDto, SuperAdminLoginDto, RefreshTokenDto } from './dto/login.dto';
import { Role } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { createHash } from 'crypto';
import { seedStandardAccessGroups, CLASS_TEACHER_GROUP_NAME } from '../../common/constants/standard-access-groups';
import { AuditService } from '../../common/audit/audit.service';
import { AccessService } from '../../common/access/access.service';
import { PERMISSION_CATALOG, sanitizePermissions } from '../../common/access/permission-catalog';
import {
  ListQuery,
  parsePaging,
  isPagedRequest,
  pagedResult,
} from '../../common/helpers/paging.helper';

/**
 * The institution's primary administrator is the account created for it at provisioning:
 * role CAMPUS_ADMIN and email equal to the institution's registered admin email.
 */
export function isPrimaryInstitutionAdmin(
  user: { role?: any; email?: string | null } | null | undefined,
  tenant: { adminEmail?: string | null } | null | undefined,
): boolean {
  const adminEmail = String(tenant?.adminEmail || '').trim().toLowerCase();
  const email = String(user?.email || '').trim().toLowerCase();
  return Boolean(adminEmail) && email === adminEmail && String(user?.role || '').toUpperCase() === 'CAMPUS_ADMIN';
}

/** Password rule for every institution account: 8+ characters with a letter and a digit. */
export function assertPasswordStrength(password: any) {
  const p = String(password || '');
  if (p.length < 8 || !/[A-Za-z]/.test(p) || !/\d/.test(p)) {
    throw new BadRequestException('Password must be at least 8 characters and contain at least one letter and one number.');
  }
  if (p.length > 72) {
    throw new BadRequestException('Password must be 72 characters or fewer.');
  }
}

/** Roles the Users screen may create. Students and parents are created from the Students module. */
const MANAGEABLE_ROLES: Record<string, Role> = {
  admin: Role.CAMPUS_ADMIN,
  staff: Role.STAFF,
  faculty: Role.FACULTY,
};

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly access: AccessService,
    @Optional() private readonly auditService?: AuditService,
  ) {}

  private normalizePhone(rawPhone?: any): string | null {
    if (rawPhone === undefined || rawPhone === null) return null;
    const trimmed = String(rawPhone).trim();
    if (!trimmed) return null;
    if (!/^\d{10}$/.test(trimmed)) {
      throw new BadRequestException('Phone number must be exactly 10 digits (numbers only).');
    }
    return trimmed;
  }

  /** Short fingerprint of the stored password hash: changes whenever the password changes. */
  private passwordVersion(passwordHash?: string | null): string {
    return createHash('sha256').update(String(passwordHash || '')).digest('hex').slice(0, 16);
  }

  private signTokens(payload: Record<string, any>, passwordHash?: string | null) {
    const pv = this.passwordVersion(passwordHash);
    const accessToken = this.jwtService.sign(
      { ...payload, pv },
      {
        secret: this.configService.get('JWT_SECRET'),
        expiresIn: this.configService.get('JWT_EXPIRES_IN', '15m'),
      },
    );
    // The refresh token carries the password fingerprint, so a password change or an
    // admin reset ends every existing session at its next refresh.
    const refreshToken = this.jwtService.sign(
      { ...payload, pv },
      {
        secret: this.configService.get('JWT_REFRESH_SECRET'),
        expiresIn: this.configService.get('JWT_REFRESH_EXPIRES_IN', '7d'),
      },
    );
    return { accessToken, refreshToken };
  }

  /** Portal role shown to the screens: admin, staff, faculty, student or parent. */
  private portalRole(dbRole: string, isOrgAdmin: boolean): string {
    if (isOrgAdmin) return 'admin';
    switch (String(dbRole).toUpperCase()) {
      case 'FACULTY': return 'faculty';
      case 'STUDENT': return 'student';
      case 'PARENT': return 'parent';
      case 'CREATOR': return 'creator';
      case 'SUPERVISOR': return 'supervisor';
      default: return 'staff';
    }
  }

  async login(dto: LoginDto) {
    const orgCode = dto.orgCode.toUpperCase().trim();

    const tenant = await this.prisma.tenant.findUnique({
      where: { code: orgCode },
    });

    if (!tenant) {
      throw new UnauthorizedException(`Institution code "${orgCode}" does not exist.`);
    }

    // Lifecycle / subscription check: suspended, deleted, or expired beyond grace => no login
    const tenantAccess = evaluateTenantAccess(tenant, await getGraceDays(this.prisma));
    assertTenantAccess(tenantAccess);

    // Resolve the user inside the institution. An identifier that matches more than one
    // account (two people sharing a phone, for example) is refused rather than guessed.
    const identifier = dto.identifier.trim();
    const candidates = await this.prisma.user.findMany({
      where: {
        tenantId: tenant.id,
        OR: [
          { rollNumber: { equals: identifier, mode: 'insensitive' } },
          { studentProfile: { is: { rollNumber: { equals: identifier, mode: 'insensitive' } } } },
          { employeeCode: { equals: identifier, mode: 'insensitive' } },
          { email: { equals: identifier, mode: 'insensitive' } },
          { phone: identifier },
        ],
      },
      include: {
        studentProfile: {
          include: {
            program: { select: { name: true, code: true, termType: true } },
            cohort: { select: { name: true, regulation: { select: { code: true, name: true } } } },
          },
        },
        staffProfile: true,
      },
      take: 2,
    });

    if (candidates.length === 0) {
      throw new UnauthorizedException('Invalid user identifier for this institution.');
    }
    if (candidates.length > 1) {
      throw new UnauthorizedException('More than one account uses this identifier. Sign in with your roll number, employee code or email instead.');
    }
    const user = candidates[0];

    if (!user.passwordHash || user.passwordHash === 'PENDING_IT_PROVISIONING' || user.status === 'pending_provisioning') {
      throw new UnauthorizedException('Account not yet provisioned with portal credentials by the IT Administrator. Please contact IT Helpdesk.');
    }
    if (['inactive', 'suspended', 'disabled', 'blocked', 'deleted'].includes(String(user.status || '').toLowerCase())) {
      throw new UnauthorizedException('This account has been deactivated. Contact your institution administrator.');
    }

    const isValid = await bcrypt.compare(dto.password, user.passwordHash);
    if (!isValid) {
      throw new UnauthorizedException('Incorrect password.');
    }

    // Access comes only from the user's access groups (and the primary admin account).
    this.access.invalidateUser(user.id);
    const ctx = await this.access.getContext(tenant.id, user.id);
    const isOrgAdmin = Boolean(ctx?.isOrgAdmin);
    const groupNames = (ctx?.groups || []).map((g) => g.name);
    const effectiveRole = this.portalRole(user.role, isOrgAdmin);

    const payload = {
      sub: user.id,
      tenantId: tenant.id,
      tenantCode: tenant.code,
      role: isOrgAdmin ? Role.CAMPUS_ADMIN : user.role,
      userRole: effectiveRole,
      isOrgAdmin,
      accessGroups: groupNames,
      name: user.name,
      email: user.email,
      studentId: user.studentProfile?.id,
      staffId: user.staffProfile?.id,
    };
    const { accessToken, refreshToken } = this.signTokens(payload, user.passwordHash);

    await this.auditService?.log({
      tenantId: tenant.id,
      module: 'Users & Security',
      subModule: 'Authentication',
      action: 'LOGIN',
      recordId: user.id,
      recordLabel: `${user.name} (${user.email || user.rollNumber || user.employeeCode}) logged in`,
      performedBy: user.email || user.name || dto.identifier,
    });

    return {
      accessToken,
      refreshToken,
      user: {
        id: user.id,
        name: user.name,
        role: effectiveRole,
        is_org_admin: isOrgAdmin,
        access_groups: groupNames,
        permissions: Array.from(ctx?.permissions || []),
        must_change_password: Boolean(user.mustChangePassword),
        designation: user.designation || user.staffProfile?.designation || (isOrgAdmin ? 'Organization Admin' : groupNames[0] || null),
        email: user.email,
        rollNumber: user.rollNumber,
        employeeCode: user.employeeCode,
        studentId: user.studentProfile?.id,
        staffId: user.staffProfile?.id,
        programName: (user.studentProfile as any)?.program?.name || null,
        termType: (user.studentProfile as any)?.program?.termType || 'SEMESTER',
        cohortName: (user.studentProfile as any)?.cohort?.name || null,
        regulationCode: (user.studentProfile as any)?.cohort?.regulation?.code || null,
        currentSemester: user.studentProfile?.currentSemester || 1,
        tenant: {
          id: tenant.id,
          code: tenant.code,
          name: tenant.name,
          primaryColor: tenant.primaryColor,
          // Plan modules, so apps can show or hide LMS / OBE right after login.
          lmsEnabled: Boolean((tenant as any).lmsEnabled),
          cmsEnabled: Boolean((tenant as any).cmsEnabled),
          obeEnabled: Boolean((tenant as any).obeEnabled),
        },
      },
    };
  }

  async superAdminLogin(dto: SuperAdminLoginDto) {
    const superAdmin = await this.prisma.superAdmin.findUnique({
      where: { email: dto.email.trim().toLowerCase() },
    });

    if (!superAdmin) {
      throw new UnauthorizedException('Invalid Super Admin credentials.');
    }

    const isValid = await bcrypt.compare(dto.password, superAdmin.passwordHash);
    if (!isValid) {
      throw new UnauthorizedException('Invalid Super Admin credentials.');
    }

    const payload = {
      sub: superAdmin.id,
      role: 'super_admin',
      name: superAdmin.name,
      email: superAdmin.email,
      pv: this.passwordVersion(superAdmin.passwordHash),
    };

    const accessToken = this.jwtService.sign(payload, {
      secret: this.configService.get('JWT_SECRET'),
      expiresIn: this.configService.get('JWT_EXPIRES_IN', '15m'),
    });

    return {
      accessToken,
      user: {
        id: superAdmin.id,
        name: superAdmin.name,
        email: superAdmin.email,
        role: 'super_admin',
      },
    };
  }


  /** Platform content creator login (no college). Token carries role CREATOR and no tenant. */
  async creatorLogin(dto: SuperAdminLoginDto) {
    const email = String(dto.email || '').trim().toLowerCase();
    const creator = await this.prisma.contentCreator.findUnique({ where: { email } });
    if (!creator || !(await bcrypt.compare(dto.password, creator.passwordHash))) {
      throw new UnauthorizedException('Invalid email or password.');
    }
    if (String(creator.status).toLowerCase() !== 'active') {
      throw new UnauthorizedException('Your creator account is not active. Contact the platform administrator.');
    }
    const payload = { sub: creator.id, role: 'CREATOR', name: creator.name, email: creator.email };
    const accessToken = this.jwtService.sign(payload, {
      secret: this.configService.get('JWT_SECRET'),
      expiresIn: this.configService.get('CREATOR_JWT_EXPIRES_IN', '8h'),
    });
    return {
      accessToken,
      user: { id: creator.id, name: creator.name, email: creator.email, role: 'creator' },
    };
  }

  async refresh(dto: RefreshTokenDto) {
    let decoded: any;
    try {
      decoded = this.jwtService.verify(dto.refreshToken, {
        secret: this.configService.get('JWT_REFRESH_SECRET'),
      });
    } catch {
      throw new UnauthorizedException('Session expired. Please log in again.');
    }

    const user = await this.prisma.user.findUnique({
      where: { id: decoded.sub },
      include: {
        studentProfile: { select: { id: true } },
        staffProfile: { select: { id: true } },
      },
    });

    if (!user || (user.status && user.status.toLowerCase() !== 'active')) {
      throw new UnauthorizedException('User account is inactive or revoked.');
    }
    if (!decoded.pv || decoded.pv !== this.passwordVersion(user.passwordHash)) {
      throw new UnauthorizedException('Your password was changed. Please log in again.');
    }

    // Do not mint new access tokens for institutions that are suspended, deleted or expired
    const refreshTenant = await this.prisma.tenant.findUnique({ where: { id: user.tenantId } });
    if (!refreshTenant) {
      throw new UnauthorizedException('Institution account no longer exists.');
    }
    assertTenantAccess(evaluateTenantAccess(refreshTenant, await getGraceDays(this.prisma)));

    const ctx = await this.access.getContext(user.tenantId, user.id);
    const isOrgAdmin = Boolean(ctx?.isOrgAdmin);

    const payload = {
      sub: user.id,
      tenantId: user.tenantId,
      tenantCode: refreshTenant.code,
      role: isOrgAdmin ? Role.CAMPUS_ADMIN : user.role,
      userRole: this.portalRole(user.role, isOrgAdmin),
      isOrgAdmin,
      accessGroups: (ctx?.groups || []).map((g) => g.name),
      name: user.name || decoded.name || 'User',
      email: user.email,
      studentId: user.studentProfile?.id || decoded.studentId,
      staffId: user.staffProfile?.id || decoded.staffId,
    };

    const newAccessToken = this.jwtService.sign(payload, {
      secret: this.configService.get('JWT_SECRET'),
      expiresIn: this.configService.get('JWT_EXPIRES_IN', '15m'),
    });

    return { accessToken: newAccessToken };
  }

  // ------------------------------------------------------------------ my access

  /** What the signed-in user may do right now (menus and buttons are built from this). */
  async getMyAccess(user: any) {
    const tenantId = user?.tenantId;
    const userId = user?.userId || user?.id || user?.sub;
    const ctx = await this.access.getContext(tenantId, userId);
    if (!ctx) throw new UnauthorizedException('Account not found.');
    return {
      role: this.portalRole(ctx.role, ctx.isOrgAdmin),
      is_org_admin: ctx.isOrgAdmin,
      permissions: Array.from(ctx.permissions),
      access_groups: ctx.groups.map((g) => g.name),
      groups: ctx.groups,
      must_change_password: ctx.mustChangePassword,
    };
  }

  getPermissionCatalog() {
    return PERMISSION_CATALOG;
  }

  /** Any signed-in institution user changes their own password. */
  async changePassword(user: any, currentPassword: string, newPassword: string) {
    const tenantId = user?.tenantId;
    const userId = user?.userId || user?.id || user?.sub;
    const account = await this.prisma.user.findFirst({ where: { id: userId, tenantId } });
    if (!account) throw new NotFoundException('Account not found.');
    if (!currentPassword || !(await bcrypt.compare(String(currentPassword), account.passwordHash || ''))) {
      throw new BadRequestException('Your current password is incorrect.');
    }
    assertPasswordStrength(newPassword);
    if (await bcrypt.compare(String(newPassword), account.passwordHash || '')) {
      throw new BadRequestException('Choose a password different from your current one.');
    }
    await this.prisma.user.update({
      where: { id: account.id },
      data: { passwordHash: await bcrypt.hash(String(newPassword), 10), mustChangePassword: false, status: 'active' },
    });
    this.access.invalidateUser(account.id);
    await this.auditService?.log({
      tenantId,
      module: 'Users & Security',
      subModule: 'Credentials',
      action: 'UPDATE',
      recordId: account.id,
      recordLabel: `${account.name} changed their own password`,
      fieldChanged: 'Account Password',
      oldValue: 'Previous Password (Hidden)',
      newValue: 'New Password Set (Hidden)',
    });
    return { success: true, message: 'Password changed.' };
  }

  private async syncUserDepartmentAndClassTeacher(
    tenantId: string,
    user: any,
    data: any,
    groupNames: string[] | null,
  ) {
    const deptId = data.department_id ?? data.departmentId;
    let resolvedDeptName: string | undefined = data.department || undefined;
    if (deptId) {
      const dept = await this.prisma.department
        .findFirst({ where: { id: deptId, tenantId }, select: { id: true, name: true } })
        .catch(() => null);
      if (dept) resolvedDeptName = dept.name;
    }

    if (resolvedDeptName !== undefined) {
      await this.prisma.user
        .update({ where: { id: user.id }, data: { department: resolvedDeptName || null } })
        .catch(() => {});
    }

    // Sync linked StaffProfile (or create one for directly provisioned FACULTY accounts)
    if (user.role === Role.FACULTY || deptId !== undefined || data.designation || data.phone !== undefined || data.full_name) {
      const existingStaff = await this.prisma.staffProfile
        .findFirst({
          where: {
            tenantId,
            OR: [
              { userId: user.id },
              ...(user.email ? [{ email: user.email.toLowerCase() }] : []),
              ...(user.employeeCode ? [{ employeeCode: user.employeeCode }] : []),
            ],
          },
        })
        .catch(() => null);

      if (existingStaff) {
        const nameParts = (user.name || '').trim().split(/\s+/);
        await this.prisma.staffProfile
          .update({
            where: { id: existingStaff.id },
            data: {
              userId: user.id,
              firstName: data.full_name ? (nameParts[0] || existingStaff.firstName) : existingStaff.firstName,
              lastName: data.full_name ? (nameParts.slice(1).join(' ') || null) : existingStaff.lastName,
              email: user.email || existingStaff.email,
              phone: data.phone !== undefined ? (user.phone || null) : existingStaff.phone,
              designation: user.designation || existingStaff.designation,
              ...(deptId !== undefined ? { departmentId: deptId || null } : {}),
            },
          })
          .catch(() => {});
      } else if (user.role === Role.FACULTY && user.email) {
        const nameParts = (user.name || 'Faculty').trim().split(/\s+/);
        const empCode = user.employeeCode || `FAC-${Date.now().toString().slice(-4)}`;
        await this.prisma.staffProfile
          .create({
            data: {
              tenantId,
              userId: user.id,
              departmentId: deptId || null,
              employeeCode: empCode,
              firstName: nameParts[0] || 'Faculty',
              lastName: nameParts.slice(1).join(' ') || null,
              email: user.email.toLowerCase(),
              phone: user.phone || null,
              designation: user.designation || 'Assistant Professor',
              staffType: 'Teaching',
              status: 'active',
            },
          })
          .catch(() => {});
      }
    }

    // Persist Class Teacher assigned sections in section_class_teachers (and sync legacy setting)
    if (Array.isArray(groupNames)) {
      const hasCT = groupNames.some(
        (g: any) => String(g || '').trim().toLowerCase() === CLASS_TEACHER_GROUP_NAME.toLowerCase(),
      );
      const ctKey = `${tenantId}:user_class_teacher:${user.id}`;
      const staffRow = await this.prisma.staffProfile
        .findFirst({ where: { tenantId, userId: user.id }, select: { id: true } })
        .catch(() => null);

      if (hasCT) {
        const rawSections = Array.isArray(data.class_teacher_sections)
          ? data.class_teacher_sections
          : data.class_teacher_sections
          ? [data.class_teacher_sections]
          : null;
        if (rawSections !== null) {
          const cleaned = rawSections.map((s: any) => String(s || '').trim()).filter(Boolean);
          await this.prisma.platformSetting.upsert({
            where: { key: ctKey },
            update: { value: cleaned },
            create: { key: ctKey, value: cleaned },
          });
          if (staffRow) {
            const allSections = await this.prisma.section.findMany({
              where: { tenantId },
              include: { cohort: { select: { name: true } } },
            });
            const matchedIds = new Set<string>();
            for (const sec of allSections) {
              const fullLabel = `${String(sec.cohort?.name || '').trim()} • ${String(sec.name || '').trim()}`.toLowerCase();
              if (cleaned.some((l) => l.toLowerCase() === fullLabel || l === sec.id)) {
                matchedIds.add(sec.id);
              }
            }
            // Close sections no longer assigned to this teacher
            const existingOpen = await this.prisma.sectionClassTeacher.findMany({
              where: { tenantId, staffId: staffRow.id, toDate: null },
            });
            for (const row of existingOpen) {
              if (!matchedIds.has(row.sectionId)) {
                await this.prisma.sectionClassTeacher.update({
                  where: { id: row.id },
                  data: { toDate: new Date() },
                });
              }
            }
            // Open/replace newly assigned sections
            for (const secId of matchedIds) {
              const already = existingOpen.find((r) => r.sectionId === secId);
              if (already) continue;
              await this.prisma.$transaction(async (tx) => {
                await tx.sectionClassTeacher.updateMany({
                  where: { tenantId, sectionId: secId, toDate: null },
                  data: { toDate: new Date() },
                });
                await tx.sectionClassTeacher.create({
                  data: { tenantId, sectionId: secId, staffId: staffRow.id, assignedBy: 'users-group-save' },
                });
              });
            }
          }
        }
      } else {
        await this.prisma.platformSetting.deleteMany({ where: { key: ctKey } }).catch(() => {});
        if (staffRow) {
          await this.prisma.sectionClassTeacher
            .updateMany({ where: { tenantId, staffId: staffRow.id, toDate: null }, data: { toDate: new Date() } })
            .catch(() => {});
          await this.prisma.facultySubjectAllocation
            .updateMany({
              where: { tenantId, staffId: staffRow.id, isClassTeacher: true },
              data: { isClassTeacher: false },
            })
            .catch(() => {});
        }
      }
    }
  }


  // ------------------------------------------------------------------ users

  private buildUserWhere(tenantId: string, query?: ListQuery) {
    const where: any = { tenantId };
    if (query?.status && query.status !== 'ALL') {
      where.status = { equals: query.status, mode: 'insensitive' };
    }
    if (query?.role && query.role !== 'ALL') {
      const r = String(query.role).toUpperCase().replace(/-/g, '_');
      if (r === 'STAFF_FACULTY') {
        where.role = { in: [Role.CAMPUS_ADMIN, Role.FACULTY, Role.STAFF] };
      } else if (r === 'ADMIN' || r === 'ORG_ADMIN' || r === 'CAMPUS_ADMIN') {
        where.role = Role.CAMPUS_ADMIN;
      } else if (Object.values(Role).includes(r as Role)) {
        where.role = r as Role;
      }
    }
    const searchTerm = String(query?.search || '').trim();
    if (searchTerm) {
      where.OR = [
        { name: { contains: searchTerm, mode: 'insensitive' } },
        { email: { contains: searchTerm, mode: 'insensitive' } },
        { employeeCode: { contains: searchTerm, mode: 'insensitive' } },
        { rollNumber: { contains: searchTerm, mode: 'insensitive' } },
        { phone: { contains: searchTerm, mode: 'insensitive' } },
      ];
    }
    return where;
  }

  async getUsers(tenantId: string, query?: ListQuery) {
    const tenantRecord = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { adminEmail: true },
    });

    // Employees added by HR without a login appear here as "pending" so the IT desk can give
    // them a password. No password is set and nothing else is created.
    try {
      const unlinkedStaff = await this.prisma.staffProfile.findMany({
        where: { tenantId, userId: null },
        include: { department: true },
      });
      for (const staff of unlinkedStaff) {
        let u = await this.prisma.user.findFirst({
          where: {
            tenantId,
            OR: [
              { employeeCode: staff.employeeCode },
              { email: staff.email.toLowerCase() },
            ],
          },
        });
        if (!u) {
          const isTeaching = staff.staffType === 'Teaching' || staff.staffType === 'Faculty';
          u = await this.prisma.user.create({
            data: {
              tenantId,
              role: isTeaching ? Role.FACULTY : Role.STAFF,
              name: `${staff.firstName} ${staff.lastName || ''}`.trim(),
              email: staff.email.toLowerCase(),
              phone: staff.phone || null,
              passwordHash: 'PENDING_IT_PROVISIONING',
              employeeCode: staff.employeeCode,
              department: staff.department?.name || null,
              designation: staff.designation || null,
              status: 'pending_provisioning',
            },
          });
        }
        await this.prisma.staffProfile.update({
          where: { id: staff.id },
          data: { userId: u.id },
        });
      }
    } catch {
      // A failed link is retried on the next load.
    }

    const where = this.buildUserWhere(tenantId, query);
    const paged = isPagedRequest(query);
    const paging = paged
      ? parsePaging(query, ['createdAt', 'name', 'email', 'role', 'status'], 'createdAt:desc')
      : null;
    const wantCounts = paged && query?.withCounts === 'status';
    const countsWhere = { ...where };
    delete countsWhere.status;

    const [users, total, statusGroups, groupsByUser, ctSettings, adminGroupRows] = await Promise.all([
      this.prisma.user.findMany({
        where,
        ...(paging ? { skip: paging.skip, take: paging.take } : {}),
        orderBy: paging ? paging.orderBy : { createdAt: 'desc' },
        include: {
          studentProfile: { select: { rollNumber: true, program: { select: { name: true } } } },
          staffProfile: {
            select: {
              id: true,
              employeeCode: true,
              designation: true,
              departmentId: true,
              department: { select: { id: true, name: true, code: true } },
              facultySubjectAllocations: {
                where: { isClassTeacher: true },
                select: { cohortName: true, sectionId: true },
              },
              sectionClassTeachers: {
                where: { toDate: null },
                include: { section: { include: { cohort: { select: { name: true } } } } },
              },
            },
          },
        },
      }),
      paged ? this.prisma.user.count({ where }) : Promise.resolve(0),
      wantCounts
        ? this.prisma.user.groupBy({ by: ['status'], where: countsWhere, _count: { _all: true } })
        : Promise.resolve(null),
      this.access.getGroupNamesByUser(tenantId),
      this.prisma.platformSetting.findMany({
        where: { key: { startsWith: `${tenantId}:user_class_teacher:` } },
      }),
      this.prisma.accessGroup.findMany({ where: { tenantId, isAdminGroup: true }, select: { id: true } }),
    ]);
    const adminGroupIds = new Set(adminGroupRows.map((g) => g.id));

    const ctMap = new Map<string, string[]>();
    for (const s of ctSettings) {
      const userId = s.key.replace(`${tenantId}:user_class_teacher:`, '');
      if (Array.isArray(s.value)) ctMap.set(userId, s.value as string[]);
    }

    const mappedUsers = users.map((u) => {
      const groups = groupsByUser.get(u.id) || [];
      const isPrimaryAdmin = isPrimaryInstitutionAdmin(u, tenantRecord);
      const isFullAdmin = isPrimaryAdmin || groups.some((g) => adminGroupIds.has(g.id));
      const computedRole = this.portalRole(u.role, isFullAdmin);
      const code = u.employeeCode || u.staffProfile?.employeeCode || u.rollNumber || u.studentProfile?.rollNumber || null;

      const openCtSections = ((u.staffProfile as any)?.sectionClassTeachers || [])
        .map((r: any) =>
          r.section?.cohort?.name && r.section?.name
            ? `${r.section.cohort.name} • ${r.section.name}`
            : r.section?.name || null,
        )
        .filter(Boolean) as string[];
      const settingClassSections = ctMap.get(u.id) || [];
      const allocClassSections = (u.staffProfile?.facultySubjectAllocations || [])
        .map((a) => a.cohortName || a.sectionId)
        .filter(Boolean) as string[];
      const resolvedCtSections = openCtSections.length > 0
        ? Array.from(new Set(openCtSections))
        : Array.from(new Set([...settingClassSections, ...allocClassSections]));

      return {
        id: u.id,
        staffId: u.staffProfile?.id || null,
        employee_code: code,
        full_name: u.name,
        email: u.email || null,
        phone: u.phone || null,
        department_id: u.staffProfile?.departmentId || null,
        department: u.staffProfile?.department?.name || u.department || null,
        class_teacher_sections: resolvedCtSections,
        designation:
          u.designation ||
          u.staffProfile?.designation ||
          (computedRole === 'student'
            ? (u.studentProfile?.program?.name || null)
            : computedRole === 'parent'
            ? 'Parent / Guardian'
            : null),
        role: computedRole,
        is_org_admin: isFullAdmin ? 1 : 0,
        is_primary_admin: isPrimaryAdmin,
        access_groups: groups.map((g) => g.name),
        access_group_ids: groups.map((g) => g.id),
        must_change_password: Boolean(u.mustChangePassword),
        status: (u.passwordHash === 'PENDING_IT_PROVISIONING' || u.status === 'pending_provisioning') ? 'pending_provisioning' : (u.status || 'active'),
        created_at: u.createdAt,
      };
    });

    if (!paged || !paging) return mappedUsers;

    let counts: Record<string, number> | undefined;
    if (statusGroups) {
      counts = {};
      for (const row of statusGroups as any[]) {
        counts[String(row.status || 'active')] = row._count?._all ?? 0;
      }
    }
    return pagedResult(mappedUsers, total, paging.page, paging.pageSize, counts ? { counts } : undefined);
  }

  async exportUsers(tenantId: string, query?: ListQuery): Promise<any[]> {
    const res = await this.getUsers(tenantId, { ...(query || {}), page: undefined, pageSize: undefined });
    return (Array.isArray(res) ? res : (res as any).items || []).slice(0, 50_000);
  }

  private async assertUniqueIdentity(tenantId: string, data: { email?: string | null; employeeCode?: string | null }, exceptUserId?: string) {
    if (data.email) {
      const clash = await this.prisma.user.findFirst({
        where: { tenantId, email: { equals: data.email, mode: 'insensitive' }, ...(exceptUserId ? { NOT: { id: exceptUserId } } : {}) },
        select: { id: true },
      });
      if (clash) throw new ConflictException(`Another account in this institution already uses the email ${data.email}.`);
    }
    if (data.employeeCode) {
      const clash = await this.prisma.user.findFirst({
        where: { tenantId, employeeCode: data.employeeCode, ...(exceptUserId ? { NOT: { id: exceptUserId } } : {}) },
        select: { id: true },
      });
      if (clash) throw new ConflictException(`Another account in this institution already uses the employee code ${data.employeeCode}.`);
    }
  }

  /** Group references sent by the screen (ids preferred, names accepted), checked against this institution. */
  private async resolveRequestedGroups(tenantId: string, data: any) {
    const refs = Array.isArray(data.access_group_ids) ? data.access_group_ids
      : Array.isArray(data.access_groups) ? data.access_groups : null;
    if (refs === null) return null;
    const { groups, unknown } = await this.access.resolveGroups(tenantId, refs);
    if (unknown.length) throw new BadRequestException(`Unknown access group: ${unknown.join(', ')}.`);
    return groups;
  }

  async createUser(tenantId: string, data: any) {
    const roleKey = String(data.role || '').toLowerCase();
    if (roleKey === 'student' || roleKey === 'parent') {
      throw new BadRequestException('Students and parents get their accounts from the Students module, linked to their student record.');
    }
    let role: Role | undefined = MANAGEABLE_ROLES[roleKey];
    if (!role) throw new BadRequestException('Choose a role: Administrator, Faculty or Non-teaching staff.');

    const name = String(data.full_name || data.name || '').trim();
    if (!name) throw new BadRequestException('Full name is required.');
    const email = data.email ? String(data.email).trim().toLowerCase() : null;
    const employeeCode = data.employee_code ? String(data.employee_code).trim() : null;
    if (!email && !employeeCode) throw new BadRequestException('Enter an email or an employee code: the user signs in with one of them.');
    assertPasswordStrength(data.password);
    await this.assertUniqueIdentity(tenantId, { email, employeeCode });

    let groups = (await this.resolveRequestedGroups(tenantId, data)) || [];
    const adminGroup = await this.findAdminGroup(tenantId);
    if (role === Role.CAMPUS_ADMIN && adminGroup && !groups.some((g) => g.id === adminGroup.id)) groups = [...groups, adminGroup];
    if (groups.some((g) => g.isAdminGroup)) role = Role.CAMPUS_ADMIN;

    const user = await this.prisma.user.create({
      data: {
        tenantId,
        role,
        name,
        email,
        phone: this.normalizePhone(data.phone),
        passwordHash: await bcrypt.hash(String(data.password), 10),
        mustChangePassword: true,
        employeeCode,
        designation: data.designation || null,
        department: data.department || null,
        status: 'active',
      },
    });

    await this.access.setUserGroups(tenantId, user.id, groups.map((g) => g.id));
    await this.syncUserDepartmentAndClassTeacher(tenantId, user, data, groups.map((g) => g.name));

    await this.auditService?.log({
      tenantId,
      module: 'Users & Security',
      subModule: 'User Directory',
      action: 'CREATE',
      recordId: user.id,
      recordLabel: `User: ${user.name} (${user.email || user.employeeCode || user.id})`,
      fieldChanged: 'Assigned Access Groups',
      newValue: groups.map((g) => g.name).join(', ') || 'None',
    });

    const { passwordHash, ...safe } = user;
    return safe;
  }

  private async findAdminGroup(tenantId: string) {
    await seedStandardAccessGroups(this.prisma, tenantId);
    return this.prisma.accessGroup.findFirst({
      where: { tenantId, isAdminGroup: true },
      select: { id: true, name: true, isAdminGroup: true, permissions: true },
    });
  }

  async updateUser(tenantId: string, id: string, data: any) {
    const existing = await this.prisma.user.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('User not found within your institution.');
    const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { adminEmail: true } });
    const isPrimary = isPrimaryInstitutionAdmin(existing, tenant);
    const prevGroups = await this.access.getUserGroups(tenantId, id);

    const updateData: any = {};
    // Name, email and employee code of staff and students are managed in their HR / student
    // profile, not on Systems → Users (the edit form shows them read-only).
    const managedElsewhere = Boolean(
      (await this.prisma.staffProfile.findFirst({ where: { tenantId, userId: id }, select: { id: true } })) ||
      (await this.prisma.studentProfile.findFirst({ where: { tenantId, userId: id }, select: { id: true } })),
    );
    if (managedElsewhere) {
      delete data.full_name;
      delete data.email;
      delete data.employee_code;
    }
    if (data.full_name) updateData.name = String(data.full_name).trim();
    if (data.email !== undefined && data.email !== null && String(data.email).trim()) {
      const email = String(data.email).trim().toLowerCase();
      if (isPrimary && email !== String(existing.email || '').toLowerCase()) {
        throw new BadRequestException('The primary administrator\'s email is the institution\'s login email; ask the platform administrator to change it.');
      }
      await this.assertUniqueIdentity(tenantId, { email }, id);
      updateData.email = email;
    }
    if (data.phone !== undefined) updateData.phone = this.normalizePhone(data.phone);
    if (data.designation !== undefined) updateData.designation = data.designation || null;
    if (data.employee_code && String(data.employee_code).trim() !== existing.employeeCode) {
      const employeeCode = String(data.employee_code).trim();
      await this.assertUniqueIdentity(tenantId, { employeeCode }, id);
      updateData.employeeCode = employeeCode;
    }

    // Role: only staff roles can be changed here; students and parents keep theirs.
    const isStudentOrParent = existing.role === Role.STUDENT || existing.role === Role.PARENT;
    let newRole: Role = existing.role;
    if (data.role && !isStudentOrParent) {
      const roleKey = String(data.role).toLowerCase();
      if (roleKey === 'student' || roleKey === 'parent') {
        throw new BadRequestException('A staff account cannot be turned into a student or parent account.');
      }
      const mapped = MANAGEABLE_ROLES[roleKey];
      if (!mapped) throw new BadRequestException('Choose a role: Administrator, Faculty or Non-teaching staff.');
      newRole = mapped;
    }

    let groups = await this.resolveRequestedGroups(tenantId, data);
    if (isStudentOrParent && groups && groups.length > 0) {
      throw new BadRequestException('Students and parents do not get access groups.');
    }
    if (!isStudentOrParent) {
      const adminGroup = await this.findAdminGroup(tenantId);
      if (groups) {
        if (newRole === Role.CAMPUS_ADMIN && adminGroup && !groups.some((g) => g.id === adminGroup.id)) {
          // Role "Administrator" without the admin group: give the group.
          groups = [...groups, adminGroup];
        }
        if (groups.some((g) => g.isAdminGroup)) newRole = Role.CAMPUS_ADMIN;
        else if (newRole === Role.CAMPUS_ADMIN) newRole = existing.role === Role.FACULTY ? Role.FACULTY : Role.STAFF;
      }
    }
    if (isPrimary && newRole !== Role.CAMPUS_ADMIN) {
      throw new BadRequestException('The primary administrator account always stays an administrator.');
    }
    if (newRole !== existing.role) updateData.role = newRole;

    const passwordChanged = Boolean(data.password && String(data.password).trim().length > 0);
    if (passwordChanged) {
      assertPasswordStrength(data.password);
      updateData.passwordHash = await bcrypt.hash(String(data.password), 10);
      updateData.mustChangePassword = true;
      if (existing.status === 'pending_provisioning' || existing.passwordHash === 'PENDING_IT_PROVISIONING') {
        updateData.status = 'active';
      }
    }
    if (data.status && ['active', 'inactive'].includes(String(data.status))) {
      if (isPrimary && data.status === 'inactive') throw new BadRequestException('The primary administrator account cannot be deactivated.');
      if (!(passwordChanged && updateData.status)) updateData.status = data.status;
    }

    const updated = await this.prisma.user.update({ where: { id }, data: updateData });
    if (groups) await this.access.setUserGroups(tenantId, id, groups.map((g) => g.id));
    this.access.invalidateUser(id);

    await this.syncUserDepartmentAndClassTeacher(
      tenantId, updated, data, groups ? groups.map((g) => g.name) : null,
    );

    const label = `User: ${updated.name} (${updated.email || updated.employeeCode || id})`;
    const isInitialProvision =
      existing.status === 'pending_provisioning' || existing.passwordHash === 'PENDING_IT_PROVISIONING';
    if (passwordChanged) {
      await this.auditService?.log({
        tenantId,
        module: 'Users & Security',
        subModule: 'Credentials',
        action: isInitialProvision ? 'PROVISION' : 'RESET',
        recordId: id,
        recordLabel: label,
        fieldChanged: 'Account Password',
        oldValue: isInitialProvision ? 'Pending IT Setup' : 'Previous Password (Hidden)',
        newValue: isInitialProvision ? 'Account Activated (Hidden)' : 'New Password Set (Hidden)',
      });
    }
    const prevNames = prevGroups.map((g) => g.name).join(', ');
    const nextNames = groups ? groups.map((g) => g.name).join(', ') : prevNames;
    const groupsChanged = Boolean(groups) && nextNames !== prevNames;
    if (groupsChanged) {
      await this.auditService?.log({
        tenantId,
        module: 'Users & Security',
        subModule: 'Role Assignment',
        action: 'UPDATE',
        recordId: id,
        recordLabel: label,
        fieldChanged: 'Assigned Access Groups',
        oldValue: prevNames || 'None',
        newValue: nextNames || 'None',
      });
    }
    await this.auditService?.logDiff({
      tenantId,
      module: 'Users & Security',
      subModule: 'User Directory',
      action: 'UPDATE',
      recordId: id,
      recordLabel: label,
      before: existing,
      after: updated,
      fields: ['name', 'email', 'phone', 'designation', 'employeeCode', 'role', 'status'],
      skipIfEmpty: passwordChanged || groupsChanged,
    });

    const { passwordHash, ...safe } = updated;
    return safe;
  }

  async deleteUser(tenantId: string, id: string, actor?: any) {
    const existing = await this.prisma.user.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('User not found within your institution.');
    const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { adminEmail: true } });
    if (isPrimaryInstitutionAdmin(existing, tenant)) {
      throw new BadRequestException('The primary administrator account cannot be deleted.');
    }
    if (actor && (actor.userId || actor.id) === id) {
      throw new BadRequestException('You cannot delete your own account.');
    }

    // The login account goes; the employee / student records stay (unlinked).
    await this.prisma.staffProfile.updateMany({ where: { tenantId, userId: id }, data: { userId: null } });
    await this.prisma.studentProfile.updateMany({ where: { tenantId, userId: id }, data: { userId: null } });
    await this.prisma.platformSetting.deleteMany({ where: { key: `${tenantId}:user_class_teacher:${id}` } });

    await this.prisma.user.delete({ where: { id } });
    this.access.invalidateUser(id);

    await this.auditService?.log({
      tenantId,
      module: 'Users & Security',
      subModule: 'User Directory',
      action: 'DELETE',
      recordId: id,
      recordLabel: `User deleted: ${existing.name} (${existing.email || existing.employeeCode || id})`,
      oldValue: existing.email || existing.name,
    });

    return { success: true, id };
  }

  async getAccessGroups(tenantId: string) {
    await seedStandardAccessGroups(this.prisma, tenantId);
    const groups = await this.prisma.accessGroup.findMany({
      where: { tenantId },
      orderBy: [{ isSystem: 'desc' }, { createdAt: 'asc' }],
      include: { _count: { select: { members: true } } },
    });
    return groups.map((g) => ({
      id: g.id,
      name: g.name,
      description: g.description,
      permissions: g.isAdminGroup ? [] : sanitizePermissions(g.permissions),
      permissions_count: g.isAdminGroup ? 'All' : sanitizePermissions(g.permissions).length,
      users_count: g._count.members,
      is_system: g.isSystem,
      is_admin_group: g.isAdminGroup,
      created_by: g.createdBy || 'System',
      created_at: g.createdAt,
    }));
  }

  /**
   * Who may create / edit / delete user accounts and assign access groups:
   *  - Super Admin and institution administrators: everything.
   *  - Holders of "Manage user accounts" (sys_users): non-admin accounts only. They may not
   *    give the admin group, nor groups that carry user / access-group management, and may
   *    not change their own groups.
   */
  async assertCanManageUsers(
    tenantId: string,
    actor: any,
    opts: { targetUserId?: string; newGroups?: any[] | null; newRole?: string | null; newEmail?: string | null } = {},
  ): Promise<void> {
    const role = String(actor?.role || '').toUpperCase().replace(/-/g, '_');
    if (role === 'SUPER_ADMIN' || actor?.isOrgAdmin) return;

    const actorId = actor?.userId || actor?.id || actor?.sub;
    if (!(await this.access.hasAnyPermission(tenantId, actorId, ['sys_users']))) {
      throw new ForbiddenException('Only institution administrators or holders of "Manage user accounts" can manage user accounts.');
    }
    if (String(opts.newRole || '').toLowerCase() === 'admin') {
      throw new ForbiddenException('Only an institution administrator can create or promote administrators.');
    }
    if (opts.newGroups) {
      const { groups } = await this.access.resolveGroups(tenantId, opts.newGroups);
      if (groups.some((g) => g.isAdminGroup)) {
        throw new ForbiddenException('Only an institution administrator can grant administrator access.');
      }
      if (groups.some((g) => (g.permissions || []).some((p) => p === 'sys_users' || p === 'sys_access_groups'))) {
        throw new ForbiddenException('Only an institution administrator can give user-management or access-group rights.');
      }
    }
    if (opts.newEmail) {
      const t = await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { adminEmail: true } });
      if (t?.adminEmail && String(opts.newEmail).trim().toLowerCase() === t.adminEmail.trim().toLowerCase()) {
        throw new ForbiddenException('This email is reserved for the institution administrator account.');
      }
    }
    if (opts.targetUserId) {
      if (opts.targetUserId === actorId && opts.newGroups) {
        throw new ForbiddenException('You cannot change your own access groups.');
      }
      const target = await this.access.getContext(tenantId, opts.targetUserId);
      if (target?.isOrgAdmin) {
        throw new ForbiddenException('Only an institution administrator can modify an administrator account.');
      }
    }
  }
}
