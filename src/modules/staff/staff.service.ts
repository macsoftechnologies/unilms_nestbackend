import { checkEmail, checkPhone, optionalText, requireText, requireTextIfPresent } from '../../common/helpers/input-validation.helper';
import { Injectable, NotFoundException, BadRequestException, ForbiddenException, ConflictException, Optional } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import * as bcrypt from 'bcryptjs';
import * as crypto from 'crypto';
import { Role } from '@prisma/client';
import { AuditService } from '../../common/audit/audit.service';
import { AccessService, defaultGroupForDesignation } from '../../common/access/access.service';
import { assertPasswordStrength } from '../auth/auth.service';
import { isPagedRequest, parsePaging, pagedResult } from '../../common/helpers/paging.helper';
import { sendTabularExport, formatDateDDMMYYYY, parseImportDateDDMMYYYY, EXPORT_ROW_CAP } from '../../common/helpers/export.helper';

@Injectable()
export class StaffService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    @Optional() private readonly auditService?: AuditService,
  ) { }

  private normalizePhone(rawPhone?: any): string | null {
    if (rawPhone === undefined || rawPhone === null) return null;
    const trimmed = String(rawPhone).trim();
    if (!trimmed) return null;
    if (!/^\d{10}$/.test(trimmed)) {
      throw new BadRequestException('Phone number must be exactly 10 digits (numbers only).');
    }
    return trimmed;
  }

  private buildStaffWhere(tenantId: string, query?: { search?: string; departmentId?: string; staffType?: string; status?: string }) {
    const where: any = { tenantId };

    if (query?.departmentId && query.departmentId !== 'ALL' && query.departmentId !== 'All') {
      where.departmentId = query.departmentId;
    }
    if (query?.staffType && query.staffType !== 'ALL' && query.staffType !== 'All') {
      where.staffType = { equals: query.staffType, mode: 'insensitive' };
    }
    if (query?.status && query.status !== 'ALL' && query.status !== 'All') {
      where.status = { equals: query.status, mode: 'insensitive' };
    }

    if (query?.search) {
      where.OR = [
        { employeeCode: { contains: query.search, mode: 'insensitive' } },
        { firstName: { contains: query.search, mode: 'insensitive' } },
        { lastName: { contains: query.search, mode: 'insensitive' } },
        { email: { contains: query.search, mode: 'insensitive' } },
        { phone: { contains: query.search, mode: 'insensitive' } },
        { designation: { contains: query.search, mode: 'insensitive' } },
      ];
    }
    return where;
  }

  async findAll(tenantId: string, query?: any) {
    const where = this.buildStaffWhere(tenantId, query);

    if (!isPagedRequest(query)) {
      return this.prisma.staffProfile.findMany({
        where,
        orderBy: { employeeCode: 'asc' },
        include: {
          department: { select: { id: true, name: true, code: true } },
        },
      });
    }

    const { page, pageSize, skip, take, orderBy } = parsePaging(
      query,
      ['employeeCode', 'firstName', 'createdAt', 'joiningDate', 'status'],
      'employeeCode:asc',
    );

    const [items, total] = await Promise.all([
      this.prisma.staffProfile.findMany({
        where,
        orderBy,
        skip,
        take,
        include: {
          department: { select: { id: true, name: true, code: true } },
        },
      }),
      this.prisma.staffProfile.count({ where }),
    ]);

    let counts: Record<string, number> | undefined;
    if (String(query?.withCounts) === 'true' || String(query?.withCounts) === '1') {
      const baseWhere = this.buildStaffWhere(tenantId, {
        search: query?.search,
        departmentId: query?.departmentId,
        staffType: query?.staffType,
      });
      const grouped = await this.prisma.staffProfile.groupBy({
        by: ['status'],
        where: baseWhere,
        _count: { _all: true },
      });
      counts = { all: 0, ACTIVE: 0, INACTIVE: 0 };
      for (const g of grouped) {
        const key = String(g.status || 'ACTIVE').toUpperCase();
        counts.all += g._count._all;
        counts[key] = (counts[key] || 0) + g._count._all;
      }
    }

    return pagedResult(items, total, page, pageSize, { counts });
  }

  async exportStaff(tenantId: string, query: any, res: any, stripSensitive = false) {
    const where = this.buildStaffWhere(tenantId, query);
    const rows = await this.prisma.staffProfile.findMany({
      where,
      orderBy: { employeeCode: 'asc' },
      include: { department: { select: { name: true, code: true } } },
      take: EXPORT_ROW_CAP + 1,
    });

    const columns: any[] = [
      { header: 'Employee Code', value: (s: any) => s.employeeCode || '' },
      { header: 'Name', value: (s: any) => `${s.firstName || ''} ${s.lastName || ''}`.trim() },
      { header: 'Email', value: (s: any) => s.email || '' },
      { header: 'Phone', value: (s: any) => s.phone || '' },
      { header: 'Department', value: (s: any) => s.department?.name || '' },
      { header: 'Staff Type', value: (s: any) => s.staffType || '' },
      { header: 'Designation', value: (s: any) => s.designation || '' },
      { header: 'Joining Date', value: (s: any) => formatDateDDMMYYYY(s.joiningDate) },
      { header: 'Status', value: (s: any) => s.status || 'Active' },
    ];
    if (!stripSensitive) {
      columns.push({ header: 'Base Salary', value: (s: any) => (s.basicSalary != null ? Number(s.basicSalary) : '') });
    }

    return sendTabularExport(res, {
      format: query?.format === 'csv' ? 'csv' : 'xlsx',
      filename: 'staff-directory',
      sheetName: 'Staff Directory',
      columns,
      rows,
    });
  }

  async findById(tenantId: string, id: string) {
    const staff = await this.prisma.staffProfile.findFirst({
      where: { id, tenantId },
      include: {
        department: true,
        user: { select: { id: true, email: true, role: true, status: true } },
        leaveApplications: {
          orderBy: { createdAt: 'desc' },
          take: 5,
        },
        payslips: {
          orderBy: { createdAt: 'desc' },
          take: 6,
        },
        duties: {
          orderBy: { createdAt: 'desc' },
        },
        certificates: {
          orderBy: { createdAt: 'desc' },
        },
        checklists: {
          orderBy: { createdAt: 'desc' },
        },
      },
    });

    if (!staff) {
      throw new NotFoundException(`Staff member #${id} not found.`);
    }

    return staff;
  }

  private async assertCanManageStaffLogin(tenantId: string, targetUserId: string, actor?: any) {
    const actorBaseRole = String(actor?.baseRole || actor?.role || '')
      .toUpperCase()
      .replace(/-/g, '_');
    const actorIsRealAdmin =
      (actorBaseRole === 'CAMPUS_ADMIN' || actorBaseRole === 'SUPER_ADMIN') && !actor?.actingAsAdmin;
    if (actorIsRealAdmin) return;

    const target = await this.prisma.user.findFirst({
      where: { id: targetUserId, tenantId },
      select: { id: true, role: true },
    });
    if (!target) return;

    if (target.role === Role.CAMPUS_ADMIN || target.role === Role.SUPER_ADMIN) {
      throw new ForbiddenException('Only a campus administrator can create or reset an administrator login.');
    }
    const ctx = await this.access.getContext(tenantId, target.id);
    if (ctx?.isOrgAdmin) {
      throw new ForbiddenException('Only a campus administrator can create or reset an administrator login.');
    }
  }

  async create(tenantId: string, dto: any, actor?: any) {
    const employeeCode = dto.employeeCode || dto.employee_code;
    const firstName = dto.firstName || dto.first_name;
    const lastName = dto.lastName || dto.last_name || null;
    const email = dto.email;
    const designation = dto.designation || 'Assistant Professor';

    if (!employeeCode || !firstName || !email) {
      throw new BadRequestException('Employee code, first name, and email are required.');
    }
    // M6: length, email and phone checks on the server.
    requireText(employeeCode, 'Employee code', 50);
    requireText(firstName, 'First name', 100);
    optionalText(lastName, 'Last name', 100);
    checkEmail(email, 'Official email', true);
    checkPhone(dto.phone, 'Phone number');
    if (dto.createAuthAccount && dto.password) {
      assertPasswordStrength(dto.password);
    }

    const existing = await this.prisma.staffProfile.findUnique({
      where: {
        tenantId_employeeCode: {
          tenantId,
          employeeCode,
        },
      },
    });

    if (existing) {
      throw new ConflictException(`Staff member with Employee Code '${employeeCode}' already exists.`);
    }

    const existingEmail = await this.prisma.staffProfile.findFirst({
      where: {
        tenantId,
        email: email.toLowerCase(),
      },
    });

    if (existingEmail) {
      throw new ConflictException(`Staff member with Official Email '${email}' already exists in your organization (${existingEmail.firstName} ${existingEmail.lastName || ''} - ${existingEmail.employeeCode}).`);
    }

    const normalizedPhone = this.normalizePhone(dto.phone);
    const departmentId = dto.departmentId || dto.department_id || null;
    let resolvedDeptName: string | null = dto.departmentName || null;
    if (departmentId && !resolvedDeptName) {
      try {
        const dept = await this.prisma.department.findFirst({
          where: { id: departmentId, tenantId },
          select: { name: true },
        });
        if (dept?.name) resolvedDeptName = dept.name;
      } catch {}
    }

    let userId: string | null = null;
    let temporaryPassword: string | null = null;
    const staffTypeLower = (dto.staffType || dto.staff_type || 'Teaching').toString().toLowerCase();
    const isTeaching = staffTypeLower === 'teaching' || staffTypeLower === 'faculty';
    const userRole: Role = isTeaching ? Role.FACULTY : Role.STAFF;

    const existingUser = await this.prisma.user.findFirst({
      where: {
        tenantId,
        OR: [
          { email: { equals: email, mode: 'insensitive' } },
          { employeeCode: { equals: employeeCode, mode: 'insensitive' } },
        ],
      },
      include: { staffProfile: { select: { id: true } } },
    });

    if (existingUser) {
      await this.assertCanManageStaffLogin(tenantId, existingUser.id, actor);
      if (existingUser.staffProfile) {
        throw new ConflictException(`A staff login already exists for email '${email}' or employee code '${employeeCode}'.`);
      }
      if (existingUser.role !== Role.FACULTY && existingUser.role !== Role.STAFF) {
        throw new ConflictException(`Email '${email}' or code '${employeeCode}' is already used by another account.`);
      }
      userId = existingUser.id;
      temporaryPassword = dto.password || crypto.randomBytes(6).toString('base64url');
      const passwordHash = await bcrypt.hash(temporaryPassword, 10);
      await this.prisma.user.update({
        where: { id: existingUser.id },
        data: {
          passwordHash,
          mustChangePassword: true,
          status: 'active',
          phone: normalizedPhone ?? existingUser.phone,
          department: resolvedDeptName ?? existingUser.department,
          designation: designation || existingUser.designation,
        },
      });
    } else {
      temporaryPassword = dto.password || crypto.randomBytes(6).toString('base64url');
      const passwordHash = await bcrypt.hash(temporaryPassword, 10);
      const user = await this.prisma.user.create({
        data: {
          tenantId,
          role: userRole,
          name: `${firstName} ${lastName || ''}`.trim(),
          email: email.toLowerCase(),
          passwordHash,
          mustChangePassword: true,
          phone: normalizedPhone,
          employeeCode,
          department: resolvedDeptName,
          designation,
          status: 'active',
        },
      });
      userId = user.id;

      // Starting access group from the job title; the IT desk / admin can change it in Users.
      const startingGroup = defaultGroupForDesignation(designation, userRole);
      if (startingGroup) await this.access.addUserGroupByName(tenantId, user.id, startingGroup);
    }

    const created = await this.prisma.staffProfile.create({
      data: {
        tenantId,
        userId,
        departmentId,
        employeeCode,
        firstName,
        lastName,
        email: email.toLowerCase(),
        phone: normalizedPhone,
        designation,
        staffType: dto.staffType || dto.staff_type || 'Teaching',
        employmentType: String(dto.employmentType ?? dto.employment_type ?? '').trim() || null,
        joiningDate: dto.joiningDate || dto.joining_date ? new Date(dto.joiningDate || dto.joining_date) : null,
        qualification: dto.qualification || null,
        specialization: dto.specialization || null,
        photoUrl: dto.photoUrl || dto.photo_url || null,
        experienceYears: dto.experienceYears ? parseInt(dto.experienceYears, 10) : 0,
        panNumber: dto.panNumber || dto.pan_number || null,
        uan: dto.uan || null,
        esiNumber: dto.esiNumber || dto.esi_no || null,
        bankAccount: dto.bankAccount || dto.bank_account || null,
        bankIfsc: dto.bankIfsc || dto.bank_ifsc || null,
        basicSalary: dto.basicSalary || dto.basic_salary ? parseFloat(dto.basicSalary || dto.basic_salary) : 45000,
        status: dto.status || 'active',
      } as any,
      include: {
        department: true,
      },
    });
    if (!dto._bulkImport) {
      await this.auditService?.log({
        tenantId,
        module: 'HR & Staff',
        subModule: 'Staff Directory',
        action: 'CREATE',
        recordId: created.id,
        recordLabel: `Staff: ${created.firstName} ${created.lastName || ''} (${created.employeeCode})`.trim(),
      });
    }
    return {
      ...created,
      ...(temporaryPassword ? { temporaryPassword } : {}),
    };
  }

  async resetStaffPassword(tenantId: string, staffId: string, actor?: any) {
    const staff = await this.prisma.staffProfile.findFirst({
      where: { id: staffId, tenantId },
    });
    if (!staff) throw new NotFoundException('Staff member not found in this institution.');

    const plainPassword = crypto.randomBytes(6).toString('base64url');
    const passwordHash = await bcrypt.hash(plainPassword, 10);
    const staffTypeLower = (staff.staffType || 'Teaching').toLowerCase();
    const isTeaching = staffTypeLower === 'teaching' || staffTypeLower === 'faculty';
    const userRole: Role = isTeaching ? Role.FACULTY : Role.STAFF;

    if (staff.userId) {
      await this.assertCanManageStaffLogin(tenantId, staff.userId, actor);
    }

    await this.prisma.$transaction(async (tx) => {
      if (staff.userId) {
        await tx.user.update({
          where: { id: staff.userId },
          data: { passwordHash, mustChangePassword: true, status: 'active' },
        });
        return;
      }

      if (staff.email) {
        const emailOwner = await tx.user.findFirst({
          where: { tenantId, email: { equals: staff.email, mode: 'insensitive' } },
          include: { staffProfile: { select: { id: true } } },
        });
        if (emailOwner) {
          await this.assertCanManageStaffLogin(tenantId, emailOwner.id, actor);
          if (emailOwner.staffProfile || (emailOwner.role !== Role.FACULTY && emailOwner.role !== Role.STAFF)) {
            throw new ConflictException(`Email '${staff.email}' is already used by another account.`);
          }
          await tx.user.update({
            where: { id: emailOwner.id },
            data: { passwordHash, mustChangePassword: true, status: 'active' },
          });
          await tx.staffProfile.update({
            where: { id: staff.id },
            data: { userId: emailOwner.id },
          });
          return;
        }
      }

      const codeOwner = await tx.user.findFirst({
        where: { tenantId, employeeCode: { equals: staff.employeeCode, mode: 'insensitive' } },
        include: { staffProfile: { select: { id: true } } },
      });
      if (codeOwner) {
        await this.assertCanManageStaffLogin(tenantId, codeOwner.id, actor);
        if (codeOwner.staffProfile || (codeOwner.role !== Role.FACULTY && codeOwner.role !== Role.STAFF)) {
          throw new ConflictException(`Employee code '${staff.employeeCode}' is already linked to another login.`);
        }
        await tx.user.update({
          where: { id: codeOwner.id },
          data: { passwordHash, mustChangePassword: true, status: 'active' },
        });
        await tx.staffProfile.update({
          where: { id: staff.id },
          data: { userId: codeOwner.id },
        });
        return;
      }

      const user = await tx.user.create({
        data: {
          tenantId,
          role: userRole,
          name: `${staff.firstName} ${staff.lastName || ''}`.trim(),
          email: staff.email.toLowerCase(),
          phone: staff.phone || null,
          employeeCode: staff.employeeCode,
          designation: staff.designation || null,
          passwordHash,
          mustChangePassword: true,
          status: 'active',
        },
      });
      await tx.staffProfile.update({
        where: { id: staff.id },
        data: { userId: user.id },
      });
      const startingGroup = defaultGroupForDesignation(staff.designation, userRole);
      if (startingGroup) await this.access.addUserGroupByName(tenantId, user.id, startingGroup);
    });

    await this.auditService?.log({
      tenantId,
      module: 'HR & Staff',
      subModule: 'Password Reset',
      action: 'UPDATE',
      recordId: staff.id,
      recordLabel: `One-time password reset for staff ${staff.employeeCode} (${staff.email})`,
    });

    return {
      staffId: staff.id,
      employeeCode: staff.employeeCode,
      email: staff.email,
      temporaryPassword: plainPassword,
    };
  }

  async bulkImport(tenantId: string, items: any[]) {
    if (!Array.isArray(items) || items.length === 0) {
      throw new BadRequestException('Import payload must be a non-empty array of employee records.');
    }

    const departments = await this.prisma.department.findMany({
      where: { tenantId },
      select: { id: true, name: true, code: true },
    });

    const results: any[] = [];
    const errors: any[] = [];
    const seenCodes = new Set<string>();
    const seenEmails = new Set<string>();

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const rowNum = i + 1;
      const employeeCode = (item.employeeCode || item.employee_code || item['staff code'] || item['employee id'] || '').toString().trim();
      const firstName = (item.firstName || item.first_name || item['first name'] || '').toString().trim();
      const lastName = (item.lastName || item.last_name || item['last name'] || '').toString().trim() || null;
      const email = (item.email || item['official email'] || item['email address'] || '').toString().trim().toLowerCase();
      const phone = (item.phone || item['phone number'] || item.mobile || '').toString().trim() || null;
      const designation = (item.designation || item.role || item['designation / role'] || 'Staff Member').toString().trim();
      const staffType = (item.staffType || item.staff_type || item['staff type'] || (designation.toLowerCase().includes('prof') || designation.toLowerCase().includes('faculty') || designation.toLowerCase().includes('lectur') ? 'Teaching' : 'Non-Teaching')).toString().trim();
      const rawDept = (item.department || item.department_name || item['department'] || '').toString().trim();
      const rawSalary = item.basicSalary ?? item.basic_salary ?? item['basic salary'] ?? item.salary;
      const basicSalary = rawSalary !== undefined && rawSalary !== null && String(rawSalary).trim() !== ''
        ? (parseFloat(rawSalary) || 0)
        : 0;
      const rawJoiningDate = item.joiningDate ?? item.joining_date ?? item['joining date'];
      let joiningDate: string | null = null;
      try {
        joiningDate = parseImportDateDDMMYYYY(rawJoiningDate, rowNum, 'Joining Date') || null;
      } catch (dateErr: any) {
        errors.push({
          row: rowNum,
          code: employeeCode || 'N/A',
          email: email || 'N/A',
          reason: dateErr.message,
        });
        continue;
      }
      const panNumber = (item.panNumber || item.pan || '').toString().trim() || null;
      const bankAccount = (item.bankAccount || item.bank_account || '').toString().trim() || null;
      const bankIfsc = (item.bankIfsc || item.ifsc || '').toString().trim() || null;

      if (!employeeCode || !firstName || !email) {
        errors.push({
          row: rowNum,
          code: employeeCode || 'N/A',
          email: email || 'N/A',
          reason: 'Employee code, first name, and email are required.',
        });
        continue;
      }

      const codeUpper = employeeCode.toUpperCase();
      if (seenCodes.has(codeUpper)) {
        errors.push({
          row: rowNum,
          code: employeeCode,
          email,
          reason: `Duplicate employee code '${employeeCode}' in this import file.`,
        });
        continue;
      }
      if (seenEmails.has(email)) {
        errors.push({
          row: rowNum,
          code: employeeCode,
          email,
          reason: `Duplicate email '${email}' in this import file.`,
        });
        continue;
      }

      // Check DB conflict
      const existingCode = await this.prisma.staffProfile.findUnique({
        where: { tenantId_employeeCode: { tenantId, employeeCode } },
      });
      if (existingCode) {
        errors.push({
          row: rowNum,
          code: employeeCode,
          email,
          reason: `Employee code '${employeeCode}' already exists in your organization (${existingCode.firstName} ${existingCode.lastName || ''}).`,
        });
        continue;
      }

      const existingEmail = await this.prisma.staffProfile.findFirst({
        where: { tenantId, email },
      });
      if (existingEmail) {
        errors.push({
          row: rowNum,
          code: employeeCode,
          email,
          reason: `Email '${email}' is already registered to ${existingEmail.firstName} ${existingEmail.lastName || ''} (${existingEmail.employeeCode}).`,
        });
        continue;
      }

      seenCodes.add(codeUpper);
      seenEmails.add(email);

      // Match Department
      let departmentId: string | null = null;
      if (rawDept && rawDept.toLowerCase() !== 'central administration' && !rawDept.toLowerCase().includes('general')) {
        const matched = departments.find(
          (d) =>
            d.name.toLowerCase() === rawDept.toLowerCase() ||
            (d.code && d.code.toLowerCase() === rawDept.toLowerCase()) ||
            d.name.toLowerCase().includes(rawDept.toLowerCase())
        );
        if (matched) departmentId = matched.id;
      }

      try {
        const created = await this.create(tenantId, {
          employeeCode,
          firstName,
          lastName,
          email,
          phone,
          designation,
          staffType,
          departmentId,
          departmentName: rawDept,
          basicSalary,
          joiningDate,
          panNumber,
          uan: item.uan || null,
          esiNumber: item.esiNumber || item.esi_no || null,
          bankAccount,
          bankIfsc,
          _bulkImport: true,
        });
        results.push(created);
      } catch (err: any) {
        errors.push({
          row: rowNum,
          code: employeeCode,
          email,
          reason: err.message || 'Failed to save staff record.',
        });
      }
    }

    if (results.length > 0) {
      await this.auditService?.log({
        tenantId,
        module: 'HR & Staff',
        subModule: 'Bulk Import',
        action: 'CREATE',
        recordId: `bulk-${Date.now()}`,
        recordLabel: `Bulk import: ${results.length} staff member(s) added (${errors.length} skipped)`,
        newValue: `${results.length} imported`,
      });
    }

    return {
      total: items.length,
      imported: results.length,
      failed: errors.length,
      errors,
      results,
    };
  }

  async update(tenantId: string, id: string, dto: any) {
    const existing = await this.prisma.staffProfile.findFirst({
      where: { id, tenantId },
    });

    if (!existing) {
      throw new NotFoundException(`Staff member #${id} not found.`);
    }

    // M6: same checks as create, for the fields being changed.
    requireTextIfPresent(dto.firstName ?? dto.first_name, 'First name', 100);
    if ((dto.lastName ?? dto.last_name) !== undefined) optionalText(dto.lastName ?? dto.last_name, 'Last name', 100);
    if (dto.email !== undefined) checkEmail(dto.email, 'Official email', true);
    if (dto.phone !== undefined) checkPhone(dto.phone, 'Phone number');

    if (dto.email && dto.email.toLowerCase() !== existing.email.toLowerCase()) {
      const emailConflict = await this.prisma.staffProfile.findFirst({
        where: {
          tenantId,
          email: dto.email.toLowerCase(),
          id: { not: id },
        },
      });
      if (emailConflict) {
        throw new ConflictException(`Official Email '${dto.email}' is already registered to another staff member (${emailConflict.firstName} ${emailConflict.lastName || ''} - ${emailConflict.employeeCode}).`);
      }
    }

    const normalizedPhone = dto.phone !== undefined ? this.normalizePhone(dto.phone) : existing.phone;
    const nextDepartmentId = dto.departmentId !== undefined
      ? (dto.departmentId || null)
      : (dto.department_id !== undefined ? (dto.department_id || null) : existing.departmentId);

    const updated = await this.prisma.staffProfile.update({
      where: { id },
      data: {
        firstName: dto.firstName ?? dto.first_name ?? existing.firstName,
        lastName: dto.lastName ?? dto.last_name ?? existing.lastName,
        email: dto.email ? dto.email.toLowerCase() : existing.email,
        phone: normalizedPhone,
        departmentId: nextDepartmentId,
        designation: dto.designation ?? existing.designation,
        staffType: dto.staffType ?? dto.staff_type ?? existing.staffType,
        employmentType: dto.employmentType !== undefined || dto.employment_type !== undefined
          ? (String(dto.employmentType ?? dto.employment_type ?? '').trim() || null)
          : (existing as any).employmentType,
        joiningDate: dto.joiningDate !== undefined ? (dto.joiningDate ? new Date(dto.joiningDate) : null) : existing.joiningDate,
        qualification: dto.qualification ?? existing.qualification,
        specialization: dto.specialization !== undefined ? (dto.specialization || null) : (existing as any).specialization,
        photoUrl: dto.photoUrl !== undefined || dto.photo_url !== undefined ? (dto.photoUrl || dto.photo_url || null) : (existing as any).photoUrl,
        experienceYears: dto.experienceYears !== undefined ? parseInt(dto.experienceYears, 10) : existing.experienceYears,
        panNumber: dto.panNumber ?? existing.panNumber,
        bankAccount: dto.bankAccount ?? existing.bankAccount,
        bankIfsc: dto.bankIfsc ?? existing.bankIfsc,
        basicSalary: dto.basicSalary !== undefined ? parseFloat(dto.basicSalary) : existing.basicSalary,
        status: dto.status ?? existing.status,
      } as any,
      include: {
        department: true,
      },
    });
    if (existing.userId) {
      await this.prisma.user.update({
        where: { id: existing.userId },
        data: {
          name: `${updated.firstName} ${updated.lastName || ''}`.trim(),
          email: updated.email,
          phone: updated.phone,
          designation: updated.designation,
          department: (updated as any).department?.name || null,
        },
      }).catch(() => {});
    }
    await this.auditService?.logDiff({
      tenantId,
      module: 'HR & Staff',
      subModule: 'Staff Directory',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Staff: ${updated.firstName} ${updated.lastName || ''} (${updated.employeeCode})`.trim(),
      before: existing,
      after: updated,
      fields: ['firstName', 'lastName', 'email', 'phone', 'departmentId', 'designation', 'staffType', 'employmentType', 'basicSalary', 'status'],
    });
    return updated;
  }

  async delete(tenantId: string, id: string) {
    const existing = await this.prisma.staffProfile.findFirst({
      where: { id, tenantId },
    });

    if (!existing) {
      throw new NotFoundException(`Staff member #${id} not found.`);
    }

    const deleted = await this.prisma.staffProfile.delete({
      where: { id },
    });
    await this.auditService?.log({
      tenantId,
      module: 'HR & Staff',
      subModule: 'Staff Directory',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Staff removed: ${existing.firstName} ${existing.lastName || ''} (${existing.employeeCode})`.trim(),
      oldValue: existing.employeeCode,
    });
    return deleted;
  }

  // ==========================================
  // STAFF DUTIES & WORKLOAD
  // ==========================================
  async findAllDuties(tenantId: string, query?: { staffId?: string; status?: string }) {
    const where: any = { tenantId };
    if (query?.staffId && query.staffId !== 'All') {
      where.staffId = query.staffId;
    }
    if (query?.status && query.status !== 'All') {
      where.status = query.status;
    }

    return this.prisma.staffDuty.findMany({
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

  async createDuty(tenantId: string, dto: any) {
    if (!dto.staffId && !dto.staff_id) {
      throw new BadRequestException('Staff ID is required.');
    }
    if (!dto.taskName && !dto.task_name) {
      throw new BadRequestException('Task name is required.');
    }

    const staffId = dto.staffId || dto.staff_id;
    const taskName = (dto.taskName || dto.task_name).trim();
    const assignedBy = dto.assignedBy || dto.assigned_by || 'Dean Academics';
    const dueDate = dto.dueDate || dto.due_date ? new Date(dto.dueDate || dto.due_date) : null;
    const status = dto.status || 'Pending';
    const remarks = dto.remarks || null;

    const created = await this.prisma.staffDuty.create({
      data: {
        tenantId,
        staffId,
        taskName,
        assignedBy,
        dueDate,
        status,
        remarks,
      },
      include: {
        staff: true,
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'HR & Staff',
      subModule: 'Staff Duties',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Duty: ${created.taskName} → ${created.staff?.firstName || staffId}`,
    });
    return created;
  }

  async updateDuty(tenantId: string, id: string, dto: any) {
    const existing = await this.prisma.staffDuty.findFirst({
      where: { id, tenantId },
    });
    if (!existing) {
      throw new NotFoundException(`Duty #${id} not found.`);
    }

    const updated = await this.prisma.staffDuty.update({
      where: { id },
      data: {
        staffId: dto.staffId ?? dto.staff_id ?? existing.staffId,
        taskName: dto.taskName ?? dto.task_name ?? existing.taskName,
        assignedBy: dto.assignedBy ?? dto.assigned_by ?? existing.assignedBy,
        dueDate: dto.dueDate !== undefined ? (dto.dueDate ? new Date(dto.dueDate) : null) : existing.dueDate,
        status: dto.status ?? existing.status,
        remarks: dto.remarks !== undefined ? dto.remarks : existing.remarks,
      },
      include: {
        staff: true,
      },
    });
    await this.auditService?.logDiff({
      tenantId,
      module: 'HR & Staff',
      subModule: 'Staff Duties',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Duty: ${updated.taskName}`,
      before: existing,
      after: updated,
      fields: ['taskName', 'status', 'dueDate', 'remarks'],
    });
    return updated;
  }

  async deleteDuty(tenantId: string, id: string) {
    const existing = await this.prisma.staffDuty.findFirst({
      where: { id, tenantId },
    });
    if (!existing) {
      throw new NotFoundException(`Duty #${id} not found.`);
    }

    const deleted = await this.prisma.staffDuty.delete({
      where: { id },
    });
    await this.auditService?.log({
      tenantId,
      module: 'HR & Staff',
      subModule: 'Staff Duties',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Duty deleted: ${existing.taskName}`,
      oldValue: existing.taskName,
    });
    return deleted;
  }

  // ==========================================
  // STAFF CERTIFICATES
  // ==========================================
  async findAllCertificates(tenantId: string, query?: { staffId?: string; certificateType?: string }) {
    const where: any = { tenantId };
    if (query?.staffId && query.staffId !== 'All') {
      where.staffId = query.staffId;
    }
    if (query?.certificateType && query.certificateType !== 'All') {
      where.certificateType = query.certificateType;
    }

    return this.prisma.staffCertificate.findMany({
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

  async createCertificate(tenantId: string, dto: any) {
    const staffId = dto.staffId || dto.staff_id;
    if (!staffId) {
      throw new BadRequestException('Staff ID is required.');
    }
    const certificateType = dto.certificateType || dto.certificate_type || 'Experience Certificate';
    const issueDate = dto.issueDate || dto.issue_date ? new Date(dto.issueDate || dto.issue_date) : new Date();
    const signatory = dto.signatory || 'Registrar & Authorized Signatory';
    const remarks = dto.remarks || null;

    const created = await this.prisma.staffCertificate.create({
      data: {
        tenantId,
        staffId,
        certificateType,
        issueDate,
        signatory,
        status: 'Issued',
        remarks,
      },
      include: {
        staff: true,
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'HR & Staff',
      subModule: 'Certificates',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Certificate: ${created.certificateType} for ${created.staff?.firstName || staffId}`,
    });
    return created;
  }

  async deleteCertificate(tenantId: string, id: string) {
    const existing = await this.prisma.staffCertificate.findFirst({
      where: { id, tenantId },
    });
    if (!existing) {
      throw new NotFoundException(`Certificate #${id} not found.`);
    }

    const deleted = await this.prisma.staffCertificate.delete({
      where: { id },
    });
    await this.auditService?.log({
      tenantId,
      module: 'HR & Staff',
      subModule: 'Certificates',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Certificate deleted: ${existing.certificateType}`,
      oldValue: existing.certificateType,
    });
    return deleted;
  }

  // ==========================================
  // STAFF CHECKLISTS
  // ==========================================
  async findAllChecklists(tenantId: string, query?: { staffId?: string; checklistType?: string; status?: string }) {
    const where: any = { tenantId };
    if (query?.staffId && query.staffId !== 'All') {
      where.staffId = query.staffId;
    }
    if (query?.checklistType && query.checklistType !== 'All') {
      where.checklistType = query.checklistType;
    }

    return this.prisma.staffChecklist.findMany({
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

  async createChecklist(tenantId: string, dto: any) {
    const staffId = dto.staffId || dto.staff_id;
    const itemName = dto.itemName || dto.item_name;
    if (!staffId || !itemName) {
      throw new BadRequestException('Staff ID and Item description are required.');
    }

    const created = await this.prisma.staffChecklist.create({
      data: {
        tenantId,
        staffId,
        checklistType: dto.checklistType || dto.checklist_type || 'Joining',
        itemName: itemName.trim(),
        isCompleted: Boolean(dto.isCompleted ?? dto.is_completed),
        completedAt: dto.isCompleted || dto.is_completed ? new Date() : null,
      },
      include: {
        staff: true,
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'HR & Staff',
      subModule: 'Checklists',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Checklist: ${created.itemName} (${created.staff?.firstName || staffId})`,
    });
    return created;
  }

  async updateChecklist(tenantId: string, id: string, dto: any) {
    const existing = await this.prisma.staffChecklist.findFirst({
      where: { id, tenantId },
    });
    if (!existing) {
      throw new NotFoundException(`Checklist item #${id} not found.`);
    }

    const isCompleted = dto.isCompleted !== undefined ? Boolean(dto.isCompleted) : (dto.is_completed !== undefined ? Boolean(dto.is_completed) : existing.isCompleted);

    const updated = await this.prisma.staffChecklist.update({
      where: { id },
      data: {
        staffId: dto.staffId ?? dto.staff_id ?? existing.staffId,
        checklistType: dto.checklistType ?? dto.checklist_type ?? existing.checklistType,
        itemName: dto.itemName ?? dto.item_name ?? existing.itemName,
        isCompleted,
        completedAt: isCompleted ? (existing.completedAt || new Date()) : null,
      },
      include: {
        staff: true,
      },
    });
    await this.auditService?.logDiff({
      tenantId,
      module: 'HR & Staff',
      subModule: 'Checklists',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Checklist: ${updated.itemName}`,
      before: existing,
      after: updated,
      fields: ['itemName', 'checklistType', 'isCompleted'],
    });
    return updated;
  }

  async deleteChecklist(tenantId: string, id: string) {
    const existing = await this.prisma.staffChecklist.findFirst({
      where: { id, tenantId },
    });
    if (!existing) {
      throw new NotFoundException(`Checklist item #${id} not found.`);
    }

    const deleted = await this.prisma.staffChecklist.delete({
      where: { id },
    });
    await this.auditService?.log({
      tenantId,
      module: 'HR & Staff',
      subModule: 'Checklists',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Checklist deleted: ${existing.itemName}`,
      oldValue: existing.itemName,
    });
    return deleted;
  }

  // ==========================================
  // SEED HELPERS
  // ==========================================
  private async seedInitialStaff(tenantId: string) {
    if (process.env.NODE_ENV === 'production') return;
    const depts = await this.prisma.department.findMany({ where: { tenantId } });
    const cseDept = depts.find(d => d.code === 'CSE') || depts[0];
    const eceDept = depts.find(d => d.code === 'ECE') || depts[0];
    const aiDept = depts.find(d => d.code === 'AI') || depts[0];
    const domsDept = depts.find(d => d.code === 'DOMS') || depts[0];

    const initialStaff = [
      {
        employeeCode: 'EMP-101',
        firstName: 'Dr. Rajesh',
        lastName: 'Kumar',
        email: 'rajesh.kumar@apex.edu',
        phone: '+91 98450 12341',
        designation: 'Professor & Head of Department',
        staffType: 'Faculty',
        departmentId: cseDept?.id || null,
        qualification: 'Ph.D. in Distributed Cloud Systems',
        experienceYears: 16,
        joiningDate: new Date('2020-07-01'),
        basicSalary: 98000,
        status: 'active',
      },
      {
        employeeCode: 'EMP-102',
        firstName: 'Dr. Ananya',
        lastName: 'Sharma',
        email: 'ananya.sharma@apex.edu',
        phone: '+91 98450 12342',
        designation: 'Associate Professor',
        staffType: 'Faculty',
        departmentId: aiDept?.id || null,
        qualification: 'Ph.D. in Deep Learning & Neural Architectures',
        experienceYears: 11,
        joiningDate: new Date('2021-08-15'),
        basicSalary: 84000,
        status: 'active',
      },
      {
        employeeCode: 'EMP-103',
        firstName: 'Prof. Vikram',
        lastName: 'Malhotra',
        email: 'vikram.malhotra@apex.edu',
        phone: '+91 98450 12343',
        designation: 'Assistant Professor',
        staffType: 'Faculty',
        departmentId: eceDept?.id || null,
        qualification: 'M.Tech in VLSI & Embedded Systems',
        experienceYears: 7,
        joiningDate: new Date('2022-09-01'),
        basicSalary: 67000,
        status: 'active',
      },
      {
        employeeCode: 'EMP-104',
        firstName: 'Smt. Sunita',
        lastName: 'Rao',
        email: 'sunita.rao@apex.edu',
        phone: '+91 98450 12344',
        designation: 'Associate Professor',
        staffType: 'Faculty',
        departmentId: domsDept?.id || null,
        qualification: 'MBA, M.Phil in Strategic Management',
        experienceYears: 13,
        joiningDate: new Date('2021-02-10'),
        basicSalary: 74000,
        status: 'active',
      },
      {
        employeeCode: 'EMP-105',
        firstName: 'Sri. Suresh',
        lastName: 'Nair',
        email: 'suresh.nair@apex.edu',
        phone: '+91 98450 12345',
        designation: 'Administrative Officer',
        staffType: 'Administrative',
        departmentId: cseDept?.id || null,
        qualification: 'B.Com, M.A. Public Administration',
        experienceYears: 9,
        joiningDate: new Date('2021-11-01'),
        basicSalary: 52000,
        status: 'active',
      },
    ];

    for (const s of initialStaff) {
      await this.prisma.staffProfile.create({
        data: {
          tenantId,
          ...s,
        },
      });
    }
  }

  private async seedInitialDuties(tenantId: string) {
    if (process.env.NODE_ENV === 'production') return;
    const staff = await this.prisma.staffProfile.findMany({ where: { tenantId } });
    if (staff.length === 0) return;

    const s1 = staff[0];
    const s2 = staff[1] || staff[0];
    const s3 = staff[2] || staff[0];
    const s4 = staff[3] || staff[0];

    await this.prisma.staffDuty.createMany({
      data: [
        {
          tenantId,
          staffId: s1.id,
          taskName: 'End-Sem Question Paper Setting - CS401 Distributed Systems',
          assignedBy: 'Dean Academics & Controller of Examinations',
          dueDate: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000),
          status: 'In Progress',
          remarks: 'Strict syllabus coverage according to OBE Bloom Taxonomy',
        },
        {
          tenantId,
          staffId: s2.id,
          taskName: 'AI Lab GPU Cluster & Workstation Annual Audit',
          assignedBy: 'Head of Department',
          dueDate: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
          status: 'Pending',
          remarks: 'Verify physical asset tags and license compliance for 16 workstations',
        },
        {
          tenantId,
          staffId: s3.id,
          taskName: 'NBA Criterion 5 Faculty Contribution Dossier & Portfolio',
          assignedBy: 'IQAC Coordinator',
          dueDate: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
          status: 'Completed',
          remarks: 'All 3 years publication metrics compiled and attested',
        },
        {
          tenantId,
          staffId: s4.id,
          taskName: 'Organize 5-Day Faculty Development Program (FDP)',
          assignedBy: 'Director of Academics',
          dueDate: new Date(Date.now() + 21 * 24 * 60 * 60 * 1000),
          status: 'In Progress',
          remarks: 'AICTE sponsored workshop on Agile Project Leadership',
        },
      ],
    });
  }

  private async seedInitialCertificates(tenantId: string) {
    if (process.env.NODE_ENV === 'production') return;
    const staff = await this.prisma.staffProfile.findMany({ where: { tenantId } });
    if (staff.length === 0) return;

    const s1 = staff[0];
    const s2 = staff[1] || staff[0];
    const s3 = staff[2] || staff[0];

    await this.prisma.staffCertificate.createMany({
      data: [
        {
          tenantId,
          staffId: s1.id,
          certificateType: 'Experience Certificate',
          issueDate: new Date('2026-02-15'),
          signatory: 'Registrar & Authorized Signatory',
          status: 'Issued',
          remarks: 'Certified 5+ years of distinguished academic service at Apex University',
        },
        {
          tenantId,
          staffId: s2.id,
          certificateType: 'NOC for Higher Studies',
          issueDate: new Date('2026-04-10'),
          signatory: 'Dean Academics & Research',
          status: 'Issued',
          remarks: 'Permission granted for Post-Doctoral Fellowship at IISc Bangalore',
        },
        {
          tenantId,
          staffId: s3.id,
          certificateType: 'Salary Certificate',
          issueDate: new Date('2026-06-01'),
          signatory: 'Finance Comptroller & Accounts Officer',
          status: 'Issued',
          remarks: 'Official salary attestation for bank loan verification',
        },
      ],
    });
  }

  private async seedInitialChecklists(tenantId: string) {
    if (process.env.NODE_ENV === 'production') return;
    const staff = await this.prisma.staffProfile.findMany({ where: { tenantId } });
    if (staff.length === 0) return;

    const s1 = staff[0];
    const s2 = staff[1] || staff[0];

    await this.prisma.staffChecklist.createMany({
      data: [
        {
          tenantId,
          staffId: s1.id,
          checklistType: 'Joining',
          itemName: 'Faculty Identity Badge & Biometric RFID Access Card Issued',
          isCompleted: true,
          completedAt: new Date('2020-07-02'),
        },
        {
          tenantId,
          staffId: s1.id,
          checklistType: 'Joining',
          itemName: 'Institutional Email & UniLMS Portal Admin Login Activated',
          isCompleted: true,
          completedAt: new Date('2020-07-02'),
        },
        {
          tenantId,
          staffId: s1.id,
          checklistType: 'Annual Review',
          itemName: 'Performance Appraisal & Student Feedback Dossier Approved by IQAC',
          isCompleted: true,
          completedAt: new Date('2026-06-15'),
        },
        {
          tenantId,
          staffId: s2.id,
          checklistType: 'Joining',
          itemName: 'Central Library Clearance & Research Repository Access Granted',
          isCompleted: true,
          completedAt: new Date('2021-08-16'),
        },
        {
          tenantId,
          staffId: s2.id,
          checklistType: 'Annual Review',
          itemName: 'Scopus Indexed Research Publications & Patent Disclosure Filed',
          isCompleted: false,
        },
      ],
    });
  }

  // ==========================================
  // STAFF APPRAISALS (A15)
  // ==========================================
  private static readonly APPRAISAL_ORDER = ['Draft', 'Submitted', 'Reviewed', 'Closed'];

  async getAppraisals(tenantId: string, query?: { cycle?: string; status?: string; staffId?: string }) {
    const where: any = { tenantId };
    if (query?.cycle) where.cycle = String(query.cycle);
    if (query?.status && query.status !== 'All') where.status = String(query.status);
    if (query?.staffId) where.staffId = String(query.staffId);

    return this.prisma.staffAppraisal.findMany({
      where,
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
      orderBy: [{ createdAt: 'desc' }],
    });
  }

  async createAppraisal(tenantId: string, dto: any, actor?: any) {
    const staffId = String(dto?.staffId || '').trim();
    const cycle = String(dto?.cycle || '').trim();
    if (!staffId || !cycle) {
      throw new BadRequestException('staffId and appraisal cycle are required.');
    }
    const staff = await this.prisma.staffProfile.findFirst({
      where: { id: staffId, tenantId },
      select: { id: true, employeeCode: true, firstName: true, lastName: true },
    });
    if (!staff) throw new NotFoundException('Staff member not found.');

    const status = dto?.status && StaffService.APPRAISAL_ORDER.includes(dto.status) ? dto.status : 'Draft';
    if (status === 'Closed') {
      throw new BadRequestException('New appraisals cannot be created directly as Closed.');
    }

    try {
      const created = await this.prisma.staffAppraisal.create({
        data: {
          tenantId,
          staffId,
          cycle,
          reviewerUserId: dto?.reviewerUserId || actor?.id || null,
          selfScore: dto?.selfScore !== undefined && dto.selfScore !== '' ? Number(dto.selfScore) : null,
          reviewerScore: dto?.reviewerScore !== undefined && dto.reviewerScore !== '' ? Number(dto.reviewerScore) : null,
          finalRating: dto?.finalRating ? String(dto.finalRating).trim() : null,
          strengths: dto?.strengths ? String(dto.strengths) : null,
          improvements: dto?.improvements ? String(dto.improvements) : null,
          status,
          submittedAt: status === 'Submitted' || status === 'Reviewed' ? new Date() : null,
          reviewedAt: status === 'Reviewed' ? new Date() : null,
        },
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

      await this.auditService?.log({
        tenantId,
        module: 'HR & Staff',
        subModule: 'Appraisals',
        action: 'CREATE',
        recordId: created.id,
        recordLabel: `${staff.employeeCode} (${cycle}): ${status}`,
        performedBy: actor?.name || actor?.email || 'HR Admin',
      });
      return created;
    } catch (e: any) {
      if (e?.code === 'P2002') {
        throw new ConflictException(`An appraisal for ${staff.employeeCode} in cycle "${cycle}" already exists.`);
      }
      throw e;
    }
  }

  async updateAppraisal(tenantId: string, id: string, dto: any, actor?: any) {
    const existing = await this.prisma.staffAppraisal.findFirst({
      where: { id, tenantId },
      include: { staff: { select: { employeeCode: true } } },
    });
    if (!existing) throw new NotFoundException('Appraisal record not found.');
    if (existing.status === 'Closed') {
      throw new BadRequestException('Closed appraisals are read-only and cannot be edited.');
    }

    let nextStatus = existing.status;
    if (dto?.status !== undefined && dto.status !== existing.status) {
      const curIdx = StaffService.APPRAISAL_ORDER.indexOf(existing.status);
      const nextIdx = StaffService.APPRAISAL_ORDER.indexOf(String(dto.status));
      if (nextIdx === -1) {
        throw new BadRequestException(`Invalid status "${dto.status}". Allowed: ${StaffService.APPRAISAL_ORDER.join(', ')}.`);
      }
      if (nextIdx < curIdx) {
        throw new BadRequestException(
          `Appraisal status can only move forward (${StaffService.APPRAISAL_ORDER.join(' -> ')}); cannot move from ${existing.status} to ${dto.status}.`,
        );
      }
      nextStatus = String(dto.status);
    }

    const updated = await this.prisma.staffAppraisal.update({
      where: { id },
      data: {
        ...(dto?.selfScore !== undefined ? { selfScore: dto.selfScore === '' || dto.selfScore === null ? null : Number(dto.selfScore) } : {}),
        ...(dto?.reviewerScore !== undefined ? { reviewerScore: dto.reviewerScore === '' || dto.reviewerScore === null ? null : Number(dto.reviewerScore) } : {}),
        ...(dto?.finalRating !== undefined ? { finalRating: dto.finalRating ? String(dto.finalRating).trim() : null } : {}),
        ...(dto?.strengths !== undefined ? { strengths: dto.strengths } : {}),
        ...(dto?.improvements !== undefined ? { improvements: dto.improvements } : {}),
        status: nextStatus,
        ...(nextStatus === 'Submitted' && !existing.submittedAt ? { submittedAt: new Date() } : {}),
        ...(nextStatus === 'Reviewed' && !existing.reviewedAt ? { reviewedAt: new Date(), reviewerUserId: actor?.id || existing.reviewerUserId } : {}),
      },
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

    await this.auditService?.log({
      tenantId,
      module: 'HR & Staff',
      subModule: 'Appraisals',
      action: 'UPDATE',
      recordId: updated.id,
      recordLabel: `${existing.staff?.employeeCode || existing.staffId} (${existing.cycle})`,
      oldValue: existing.status,
      newValue: nextStatus,
      performedBy: actor?.name || actor?.email || 'HR Admin',
    });

    return updated;
  }
}
