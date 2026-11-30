import { Injectable, UnauthorizedException, NotFoundException, BadRequestException, ForbiddenException, Optional } from '@nestjs/common';
import { assertTenantAccess, evaluateTenantAccess, getGraceDays } from '../../common/subscription/subscription.policy';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../prisma/prisma.service';
import { LoginDto, SuperAdminLoginDto, RefreshTokenDto } from './dto/login.dto';
import { Role } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { seedStandardAccessGroups, STANDARD_ACCESS_GROUPS } from '../../common/constants/standard-access-groups';
import { AuditService } from '../../common/audit/audit.service';

/** Names of access groups that grant full institution (college) administrator rights. */
export const ORG_ADMIN_GROUP_NAMES = ['admin / college administrator', 'college administrator', 'super admin'];
/** Access group allowed to manage (non-admin) user accounts. */
export const USER_MANAGER_GROUP_NAME = 'it systems & user security desk';

export function groupsGrantOrgAdmin(groups: any[] | null | undefined): boolean {
  return (groups || []).some((g: any) =>
    ORG_ADMIN_GROUP_NAMES.includes(String(typeof g === 'string' ? g : g?.name || '').trim().toLowerCase()),
  );
}

/**
 * The institution's primary administrator is the account created for it at provisioning:
 * role CAMPUS_ADMIN and email equal to the institution's registered admin email.
 * (Replaces the old rule that treated ANY email starting with "vorg@" as an admin.)
 */
export function isPrimaryInstitutionAdmin(
  user: { role?: any; email?: string | null } | null | undefined,
  tenant: { adminEmail?: string | null } | null | undefined,
): boolean {
  const adminEmail = String(tenant?.adminEmail || '').trim().toLowerCase();
  const email = String(user?.email || '').trim().toLowerCase();
  return Boolean(adminEmail) && email === adminEmail && String(user?.role || '').toUpperCase() === 'CAMPUS_ADMIN';
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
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

  async login(dto: LoginDto) {
    const orgCode = dto.orgCode.toUpperCase().trim();

    // 1. Resolve Tenant
    const tenant = await this.prisma.tenant.findUnique({
      where: { code: orgCode },
    });

    if (!tenant) {
      throw new UnauthorizedException(`Institution code "${orgCode}" does not exist.`);
    }

    // Lifecycle / subscription check: suspended, deleted, or expired beyond grace => no login
    const tenantAccess = evaluateTenantAccess(tenant, await getGraceDays(this.prisma));
    assertTenantAccess(tenantAccess);

    // 2. Resolve User within Tenant
    let user = await this.prisma.user.findFirst({
      where: {
        tenantId: tenant.id,
        OR: [
          { rollNumber: dto.identifier.trim() },
          { employeeCode: dto.identifier.trim() },
          { email: dto.identifier.trim().toLowerCase() },
          { phone: dto.identifier.trim() },
        ],
      },
      include: {
        studentProfile: true,
        staffProfile: true,
      },
    });

    // NOTE: accounts are never auto-created at login. A student record without a login
    // account must be given one by the institution (Students / Users), so nobody can
    // sign in as a student just by knowing a roll number and a default password.

    if (!user) {
      throw new UnauthorizedException('Invalid user identifier for this institution.');
    }

    // 3. Verify Password & Provisioning State
    if (!user.passwordHash || user.passwordHash === 'PENDING_IT_PROVISIONING' || user.status === 'pending_provisioning') {
      throw new UnauthorizedException('Account not yet provisioned with portal credentials by the IT Administrator. Please contact IT Helpdesk.');
    }

    const isValid = await bcrypt.compare(dto.password, user.passwordHash);
    if (!isValid) {
      throw new UnauthorizedException('Incorrect password.');
    }

    // 4. Generate Tokens & Load RBAC Access Groups
    let userGroups: string[] = [];
    try {
      const setting = await this.prisma.platformSetting.findUnique({
        where: { key: `${tenant.id}:user_access_group:${user.id}` },
      });
      if (setting && Array.isArray(setting.value)) {
        userGroups = setting.value as string[];
      }
    } catch {}

    // Check if user is the primary college administrator or has the full Admin access group
    const isPrimaryAdmin = isPrimaryInstitutionAdmin(user, tenant);
    const hasAdminGroup = userGroups.some(g => {
      const str = (typeof g === 'string' ? g : '').toLowerCase().trim();
      return str === 'admin / college administrator' || str === 'college administrator' || str === 'super admin';
    });
    const isFullOrgAdmin = isPrimaryAdmin || hasAdminGroup;

    // If no access groups explicitly stored, determine standard default
    if (userGroups.length === 0) {
      if (isFullOrgAdmin) {
        userGroups = ['Admin / College Administrator'];
      } else if (user.role === Role.FACULTY) {
        userGroups = ['Faculty / Teaching Staff'];
      } else {
        const des = (user.designation || '').toLowerCase();
        if (des.includes('it') || des.includes('system') || des.includes('network') || des.includes('helpdesk')) userGroups = ['IT Systems & User Security Desk'];
        else if (des.includes('hr')) userGroups = ['HR Operations Executive'];
        else if (des.includes('account') || des.includes('fee')) userGroups = ['Accounts Officer / Fee Cashier'];
        else if (des.includes('admiss')) userGroups = ['Admissions Counselor'];
        else if (des.includes('exam')) userGroups = ['Examinations Assistant'];
        else if (des.includes('hostel') || des.includes('warden')) userGroups = ['Hostel Warden'];
        else if (des.includes('transport')) userGroups = ['Transport Supervisor'];
        else if (des.includes('librar')) userGroups = ['Librarian / Library Assistant'];
        else userGroups = ['Front Office / Reception Desk'];
      }
    }

    const effectiveRole = isFullOrgAdmin
      ? 'admin'
      : (user.role === Role.FACULTY ? 'faculty' : (user.role === Role.STUDENT ? 'student' : (user.role === Role.PARENT ? 'parent' : 'staff')));

    const payload = {
      sub: user.id,
      tenantId: tenant.id,
      tenantCode: tenant.code,
      role: isFullOrgAdmin ? Role.CAMPUS_ADMIN : (user.role || Role.FACULTY),
      userRole: effectiveRole,
      isOrgAdmin: isFullOrgAdmin,
      accessGroups: userGroups,
      name: user.name,
      email: user.email,
      studentId: user.studentProfile?.id,
      staffId: user.staffProfile?.id,
    };

    const accessToken = this.jwtService.sign(payload, {
      secret: this.configService.get('JWT_SECRET'),
      expiresIn: this.configService.get('JWT_EXPIRES_IN', '15m'),
    });

    const refreshToken = this.jwtService.sign(payload, {
      secret: this.configService.get('JWT_REFRESH_SECRET'),
      expiresIn: this.configService.get('JWT_REFRESH_EXPIRES_IN', '90d'),
    });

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
        is_org_admin: isFullOrgAdmin,
        access_groups: userGroups,
        designation: user.designation || user.staffProfile?.designation || (isFullOrgAdmin ? 'Organization Admin' : userGroups[0]),
        email: user.email,
        rollNumber: user.rollNumber,
        employeeCode: user.employeeCode,
        studentId: user.studentProfile?.id,
        staffId: user.staffProfile?.id,
        tenant: {
          id: tenant.id,
          code: tenant.code,
          name: tenant.name,
          primaryColor: tenant.primaryColor,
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

  async refresh(dto: RefreshTokenDto) {
    try {
      const decoded = this.jwtService.verify(dto.refreshToken, {
        secret: this.configService.get('JWT_REFRESH_SECRET'),
      });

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

      // Do not mint new access tokens for institutions that are suspended, deleted or expired
      const refreshTenant = await this.prisma.tenant.findUnique({ where: { id: user.tenantId } });
      if (!refreshTenant) {
        throw new UnauthorizedException('Institution account no longer exists.');
      }
      assertTenantAccess(evaluateTenantAccess(refreshTenant, await getGraceDays(this.prisma)));

      const studentId = user.studentProfile?.id || decoded.studentId;
      const staffId = user.staffProfile?.id || decoded.staffId;

      const payload = {
        sub: user.id,
        tenantId: user.tenantId,
        tenantCode: decoded.tenantCode || user.tenantId,
        role: user.role,
        name: user.name || decoded.name || 'User',
        email: user.email,
        studentId,
        staffId,
      };

      const newAccessToken = this.jwtService.sign(payload, {
        secret: this.configService.get('JWT_SECRET'),
        expiresIn: this.configService.get('JWT_EXPIRES_IN', '15m'),
      });

      return {
        accessToken: newAccessToken,
      };
    } catch {
      throw new UnauthorizedException('Session expired. Please log in again.');
    }
  }

  async ensureAllInstitutionalUsers(tenantId: string) {
    const defaultPasswordHash = await bcrypt.hash('password123', 10);

    // 1. Sync students
    const studentList = await this.prisma.studentProfile.findMany({
      where: { tenantId },
      include: { program: true },
    });

    for (const student of studentList) {
      if (!student.userId) {
        let existingUser = await this.prisma.user.findFirst({
          where: {
            tenantId,
            OR: [
              { rollNumber: student.rollNumber },
              ...(student.email ? [{ email: student.email.toLowerCase() }] : []),
            ],
          },
        });

        if (!existingUser) {
          const studentEmail = student.email
            ? student.email.toLowerCase()
            : `${student.rollNumber.toLowerCase().replace(/[^a-z0-9]/g, '')}@campus.edu`;

          existingUser = await this.prisma.user.create({
            data: {
              tenantId,
              role: Role.STUDENT,
              name: `${student.firstName} ${student.lastName || ''}`.trim(),
              email: studentEmail,
              phone: student.phone || '9876543210',
              passwordHash: defaultPasswordHash,
              rollNumber: student.rollNumber,
              program: student.program?.name || 'B.Tech CSE',
              status: 'active',
            },
          });
        }

        await this.prisma.studentProfile.update({
          where: { id: student.id },
          data: { userId: existingUser.id },
        });
      }
    }

    // 2. Ensure sample Parent account
    const parentUser = await this.prisma.user.findFirst({
      where: { tenantId, role: Role.PARENT },
    });
    if (!parentUser && studentList.length > 0) {
      const firstStudent = studentList[0];
      await this.prisma.user.create({
        data: {
          tenantId,
          role: Role.PARENT,
          name: 'Ramesh Sharma (Parent / Guardian)',
          email: 'ramesh.sharma@parent.edu',
          phone: '9820099881',
          passwordHash: defaultPasswordHash,
          employeeCode: 'PAR001',
          designation: 'Guardian of ' + firstStudent.firstName + ' ' + (firstStudent.lastName || ''),
          studentId: firstStudent.id,
          status: 'active',
        },
      });
    }
  }

  async getUsers(tenantId: string) {
    const tenantRecord = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { adminEmail: true },
    });
    // Ensure all existing staff profiles are linked to a User account for IT governance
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
              role: isTeaching ? Role.FACULTY : Role.CAMPUS_ADMIN,
              name: `${staff.firstName} ${staff.lastName || ''}`.trim(),
              email: staff.email.toLowerCase(),
              phone: staff.phone || null,
              passwordHash: 'PENDING_IT_PROVISIONING',
              employeeCode: staff.employeeCode,
              department: staff.department?.name || 'Central Administration',
              designation: staff.designation || 'Staff Member',
              status: 'pending_provisioning',
            },
          });
          let defaultGroup = 'Faculty / Teaching Staff';
          if (!isTeaching) {
            const des = (staff.designation || '').toLowerCase();
            if (des.includes('hr')) defaultGroup = 'HR Operations Executive';
            else if (/\bit\b/.test(des) || des.includes('system') || des.includes('network') || des.includes('helpdesk')) defaultGroup = 'IT Systems & User Security Desk';
            else if (des.includes('account') || des.includes('fee')) defaultGroup = 'Accounts Officer / Fee Cashier';
            else if (des.includes('admiss')) defaultGroup = 'Admissions Counselor';
            else if (des.includes('exam')) defaultGroup = 'Examinations Assistant';
            else if (des.includes('hostel') || des.includes('warden')) defaultGroup = 'Hostel Warden';
            else if (des.includes('transport')) defaultGroup = 'Transport Supervisor';
            else if (des.includes('librar')) defaultGroup = 'Librarian / Library Assistant';
            else if (des.includes('placement')) defaultGroup = 'Training & Placement Officer (TPO)';
            else defaultGroup = 'Front Office / Reception Desk';
          }

          const settingKey = `${tenantId}:user_access_group:${u.id}`;
          await this.prisma.platformSetting.upsert({
            where: { key: settingKey },
            create: { key: settingKey, value: [defaultGroup] },
            update: { value: [defaultGroup] },
          });
        }
        await this.prisma.staffProfile.update({
          where: { id: staff.id },
          data: { userId: u.id },
        });
      }
    } catch (e) {
      // Continue even if unlinked staff sync hit transient issue
    }

    await this.ensureAllInstitutionalUsers(tenantId);

    const [users, rbacSettings, ctSettings] = await Promise.all([
      this.prisma.user.findMany({
        where: { tenantId },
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
            },
          },
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.platformSetting.findMany({
        where: { key: { startsWith: `${tenantId}:user_access_group:` } },
      }),
      this.prisma.platformSetting.findMany({
        where: { key: { startsWith: `${tenantId}:user_class_teacher:` } },
      }),
    ]);

    const groupsMap = new Map<string, string[]>();
    for (const s of rbacSettings) {
      const prefix = `${tenantId}:user_access_group:`;
      const userId = s.key.replace(prefix, '');
      if (Array.isArray(s.value)) {
        groupsMap.set(userId, s.value as string[]);
      }
    }

    const ctMap = new Map<string, string[]>();
    for (const s of ctSettings) {
      const prefix = `${tenantId}:user_class_teacher:`;
      const userId = s.key.replace(prefix, '');
      if (Array.isArray(s.value)) {
        ctMap.set(userId, s.value as string[]);
      }
    }

    return users.map((u, idx) => {
      let code =
        u.employeeCode ||
        u.staffProfile?.employeeCode ||
        u.rollNumber ||
        u.studentProfile?.rollNumber;

      const des = (u.designation || u.staffProfile?.designation || '').toLowerCase();

      let groups = groupsMap.get(u.id);
      if (!groups || groups.length === 0) {
        if (isPrimaryInstitutionAdmin(u, tenantRecord) || des.includes('college admin') || des.includes('principal') || des.includes('director')) {
          groups = ['Admin / College Administrator'];
        } else if (des.includes('it') || des.includes('system') || des.includes('network') || des.includes('helpdesk')) {
          groups = ['IT Systems & User Security Desk'];
        } else if (u.role === Role.FACULTY) {
          groups = ['Faculty / Teaching Staff'];
        } else if (des.includes('hr')) {
          groups = ['HR Operations Executive'];
        } else if (des.includes('account') || des.includes('fee')) {
          groups = ['Accounts Officer / Fee Cashier'];
        } else if (des.includes('admiss')) {
          groups = ['Admissions Counselor'];
        } else if (des.includes('exam')) {
          groups = ['Examinations Assistant'];
        } else if (des.includes('hostel') || des.includes('warden')) {
          groups = ['Hostel Warden'];
        } else if (des.includes('transport')) {
          groups = ['Transport Supervisor'];
        } else if (des.includes('librar')) {
          groups = ['Librarian / Library Assistant'];
        } else if (des.includes('placement')) {
          groups = ['Training & Placement Officer (TPO)'];
        } else if (u.role === Role.STUDENT) {
          groups = ['Student Council'];
        } else if (u.role === Role.PARENT) {
          groups = ['Parent Portal Access'];
        } else if (u.role === Role.CAMPUS_ADMIN) {
          groups = ['Front Office / Reception Desk'];
        } else {
          groups = ['General Access'];
        }
      }

      const hasAdminGroup = groups.some((g: any) => {
        const str = (typeof g === 'string' ? g : g?.name || '').trim().toLowerCase();
        return str === 'admin / college administrator' || str === 'college administrator' || str === 'super admin';
      });
      const isPrimaryAdmin = isPrimaryInstitutionAdmin(u, tenantRecord);
      const isFullAdmin = isPrimaryAdmin || hasAdminGroup;

      let computedRole = 'staff';
      if (isFullAdmin) {
        computedRole = 'admin';
      } else if (u.role === Role.FACULTY) {
        computedRole = 'faculty';
      } else if (u.role === Role.STUDENT) {
        computedRole = 'student';
      } else if (u.role === Role.PARENT) {
        computedRole = 'parent';
      } else {
        computedRole = 'staff';
      }

      if (!code) {
        if (isFullAdmin) code = 'ADM001';
        else if (computedRole === 'parent') code = 'PAR001';
        else code = `USR-${idx + 1}`;
      }

      const settingClassSections = ctMap.get(u.id) || [];
      const allocClassSections = (u.staffProfile?.facultySubjectAllocations || [])
        .map((a) => a.cohortName || a.sectionId)
        .filter(Boolean) as string[];
      const mergedClassSections = Array.from(new Set([...settingClassSections, ...allocClassSections]));
      const resolvedGroups = Array.isArray(groups) ? [...groups] : [];
      if (allocClassSections.length > 0 && !resolvedGroups.some((g) => String(g).toLowerCase() === 'class teacher')) {
        resolvedGroups.push('Class Teacher');
      }

      return {
        id: u.id,
        employee_code: code,
        full_name: u.name,
        email: u.email || 'N/A',
        phone: u.phone || 'N/A',
        department_id: u.staffProfile?.departmentId || null,
        department: u.staffProfile?.department?.name || u.department || null,
        class_teacher_sections: mergedClassSections,
        designation:
          u.designation ||
          u.staffProfile?.designation ||
          (computedRole === 'student'
            ? (u.studentProfile?.program?.name || 'B.Tech CSE')
            : computedRole === 'parent'
            ? 'Parent / Guardian'
            : isFullAdmin
            ? 'System Administrator'
            : 'Staff Member'),
        role: computedRole,
        is_org_admin: isFullAdmin ? 1 : 0,
        access_groups: resolvedGroups,
        status: (u.passwordHash === 'PENDING_IT_PROVISIONING' || u.status === 'pending_provisioning') ? 'pending_provisioning' : (u.status || 'active'),
        created_at: u.createdAt,
      };
    });
  }

  private async syncUserDepartmentAndClassTeacher(
    tenantId: string,
    user: any,
    data: any,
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

    // Persist Class Teacher assigned cohorts/sections when access groups are saved
    if (Array.isArray(data.access_groups)) {
      const hasCT = data.access_groups.some(
        (g: any) => String(g || '').trim().toLowerCase() === 'class teacher',
      );
      const ctKey = `${tenantId}:user_class_teacher:${user.id}`;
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
        }
      } else {
        await this.prisma.platformSetting.deleteMany({ where: { key: ctKey } }).catch(() => {});
        // Also clear allocation-level Class Teacher flag if admin unchecked Class Teacher role
        const staffRow = await this.prisma.staffProfile
          .findFirst({ where: { tenantId, userId: user.id }, select: { id: true } })
          .catch(() => null);
        if (staffRow) {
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

  async createUser(tenantId: string, data: any) {
    const normalizedPhone = this.normalizePhone(data.phone);
    const passwordHash = await bcrypt.hash(data.password || 'password123', 10);
    let role: Role = Role.FACULTY;
    const r = (data.role || '').toLowerCase();
    if (r === 'admin') role = Role.CAMPUS_ADMIN;
    else if (r === 'staff') role = Role.CAMPUS_ADMIN;
    else if (r === 'student') role = Role.STUDENT;
    else if (r === 'parent') role = Role.PARENT;

    const user = await this.prisma.user.create({
      data: {
        tenantId,
        role,
        name: data.full_name || data.name,
        email: data.email ? data.email.toLowerCase() : null,
        phone: normalizedPhone,
        passwordHash,
        employeeCode: data.employee_code || null,
        rollNumber: r === 'student' ? data.employee_code : null,
        designation: data.designation || null,
        department: data.department || null,
        status: 'active',
      },
    });

    if (data.access_groups && Array.isArray(data.access_groups) && data.access_groups.length > 0) {
      const settingKey = `${tenantId}:user_access_group:${user.id}`;
      await this.prisma.platformSetting.upsert({
        where: { key: settingKey },
        update: { value: data.access_groups },
        create: {
          key: settingKey,
          value: data.access_groups,
        },
      });
    }

    await this.syncUserDepartmentAndClassTeacher(tenantId, user, data);

    await this.auditService?.log({
      tenantId,
      module: 'Users & Security',
      subModule: 'User Directory',
      action: 'CREATE',
      recordId: user.id,
      recordLabel: `User: ${user.name} (${user.email || user.employeeCode || user.id})`,
      fieldChanged: 'Assigned Access Roles',
      newValue: Array.isArray(data.access_groups) ? data.access_groups.join(', ') : user.role,
    });

    return user;
  }

  async updateUser(tenantId: string, id: string, data: any) {
    const existing = await this.prisma.user.findFirst({
      where: { id, tenantId },
    });
    if (!existing) {
      throw new NotFoundException('User not found within your institution.');
    }
    const prevGroupsSetting = await this.prisma.platformSetting
      .findUnique({ where: { key: `${tenantId}:user_access_group:${id}` } })
      .catch(() => null);
    const prevGroups = Array.isArray(prevGroupsSetting?.value)
      ? (prevGroupsSetting.value as string[]).join(', ')
      : '';

    const updateData: any = {};
    if (data.full_name) updateData.name = data.full_name;
    if (data.email) updateData.email = data.email.toLowerCase();
    if (data.phone !== undefined) {
      updateData.phone = this.normalizePhone(data.phone);
    }
    if (data.designation !== undefined) updateData.designation = data.designation || null;
    if (data.employee_code) {
      updateData.employeeCode = data.employee_code;
      if (data.role === 'student') updateData.rollNumber = data.employee_code;
    }
    if (data.role) {
      let r: Role = Role.FACULTY;
      const roleStr = data.role.toLowerCase();
      if (roleStr === 'admin') r = Role.CAMPUS_ADMIN;
      else if (roleStr === 'staff') r = Role.CAMPUS_ADMIN;
      else if (roleStr === 'student') r = Role.STUDENT;
      else if (roleStr === 'parent') r = Role.PARENT;
      updateData.role = r;
    }
    const passwordChanged = Boolean(data.password && data.password.trim().length > 0);
    if (passwordChanged) {
      updateData.passwordHash = await bcrypt.hash(data.password, 10);
      updateData.status = 'active';
    }

    if (data.access_groups && Array.isArray(data.access_groups)) {
      const settingKey = `${tenantId}:user_access_group:${id}`;
      await this.prisma.platformSetting.upsert({
        where: { key: settingKey },
        update: { value: data.access_groups },
        create: {
          key: settingKey,
          value: data.access_groups,
        },
      });
    }

    const updated = await this.prisma.user.update({
      where: { id },
      data: updateData,
    });

    await this.syncUserDepartmentAndClassTeacher(tenantId, updated, data);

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
    const groupsChanged = Boolean(
      data.access_groups &&
        Array.isArray(data.access_groups) &&
        data.access_groups.join(', ') !== prevGroups,
    );
    if (groupsChanged) {
      const nextGroups = data.access_groups.join(', ');
      await this.auditService?.log({
        tenantId,
        module: 'Users & Security',
        subModule: 'Role Assignment',
        action: 'UPDATE',
        recordId: id,
        recordLabel: label,
        fieldChanged: 'Assigned Access Roles',
        oldValue: prevGroups || 'Default Role',
        newValue: nextGroups || 'None',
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

    return updated;
  }

  async deleteUser(tenantId: string, id: string) {
    const existing = await this.prisma.user.findFirst({
      where: { id, tenantId },
    });
    if (!existing) {
      throw new NotFoundException('User not found within your institution.');
    }

    // Clean up associated access group settings and linked staff profile
    await this.prisma.platformSetting.deleteMany({
      where: { key: `${tenantId}:user_access_group:${id}` },
    });
    await this.prisma.staffProfile.deleteMany({
      where: { userId: id },
    });

    const deleted = await this.prisma.user.delete({
      where: { id },
    });

    await this.auditService?.log({
      tenantId,
      module: 'Users & Security',
      subModule: 'User Directory',
      action: 'DELETE',
      recordId: id,
      recordLabel: `User deleted: ${existing.name} (${existing.email || existing.employeeCode || id})`,
      oldValue: existing.email || existing.name,
    });

    return deleted;
  }

  async getAccessGroups(tenantId?: string) {
    if (tenantId) {
      await seedStandardAccessGroups(this.prisma, tenantId);
      const groups = await this.prisma.accessGroup.findMany({
        where: { tenantId },
        orderBy: { createdAt: 'asc' },
      });
      if (groups && groups.length > 0) {
        return groups.map((g) => ({
          id: g.id,
          name: g.name,
          description: g.description,
          permissions_count: g.permissionsCount,
          users_count: 0,
          created_by: g.createdBy || 'System',
          created_at: g.createdAt ? new Date(g.createdAt).toLocaleDateString('en-GB') : 'System Default',
        }));
      }
    }

    return STANDARD_ACCESS_GROUPS.map((g, idx) => ({
      id: String(idx + 1),
      name: g.name,
      description: g.description,
      permissions_count: g.permissionsCount,
      users_count: 0,
      created_by: 'System',
      created_at: 'System Default',
    }));
  }

  /**
   * Who may create / edit / delete user accounts and assign access groups:
   *  - Super Admin and full institution admins: everything.
   *  - "IT Systems & User Security Desk" staff: non-admin accounts only, and they may not
   *    grant the admin group or change their own access.
   *  - Everyone else: no.
   */
  async assertCanManageUsers(
    tenantId: string,
    actor: any,
    opts: { targetUserId?: string; newGroups?: any[] | null; newEmail?: string | null } = {},
  ): Promise<void> {
    const role = String(actor?.role || '').toUpperCase().replace(/-/g, '_');
    if (role === 'SUPER_ADMIN' || actor?.isOrgAdmin) return;

    const actorGroups: any[] = Array.isArray(actor?.accessGroups) ? actor.accessGroups : [];
    const isUserManager = actorGroups.some(
      (g: any) => String(typeof g === 'string' ? g : g?.name || '').trim().toLowerCase() === USER_MANAGER_GROUP_NAME,
    );
    if (!isUserManager) {
      throw new ForbiddenException('Only institution administrators or the IT & User Security desk can manage user accounts.');
    }
    if (opts.newGroups && groupsGrantOrgAdmin(opts.newGroups)) {
      throw new ForbiddenException('Only an institution administrator can grant administrator access.');
    }
    if (opts.newEmail) {
      const t = await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { adminEmail: true } });
      if (t?.adminEmail && String(opts.newEmail).trim().toLowerCase() === t.adminEmail.trim().toLowerCase()) {
        throw new ForbiddenException('This email is reserved for the institution administrator account.');
      }
    }
    if (opts.targetUserId) {
      if (opts.targetUserId === (actor?.id || actor?.userId) && opts.newGroups) {
        throw new ForbiddenException('You cannot change your own access groups.');
      }
      const [target, tenant, setting] = await Promise.all([
        this.prisma.user.findFirst({ where: { id: opts.targetUserId, tenantId }, select: { role: true, email: true } }),
        this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { adminEmail: true } }),
        this.prisma.platformSetting.findUnique({ where: { key: `${tenantId}:user_access_group:${opts.targetUserId}` } }),
      ]);
      const targetGroups = Array.isArray(setting?.value) ? (setting!.value as any[]) : [];
      if (target && (isPrimaryInstitutionAdmin(target, tenant) || groupsGrantOrgAdmin(targetGroups))) {
        throw new ForbiddenException('Only an institution administrator can modify an administrator account.');
      }
    }
  }
}
