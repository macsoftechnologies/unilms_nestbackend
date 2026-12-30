import { Controller, UnauthorizedException, Get, Post, Put, Patch, Delete, Body, Param, Query, NotFoundException, ForbiddenException, Res } from '@nestjs/common';
import { AccessService } from '../../common/access/access.service';
import { Response } from 'express';
import { ApiTags, ApiOperation, ApiHeader } from '@nestjs/swagger';
import { sendTabularExport } from '../../common/helpers/export.helper';
import { maskPii } from '../dpdp/dpdp.service';
import { StudentsService } from './students.service';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { Tenant } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

@ApiTags('Student Lifecycle & 360 Records')
@ApiHeader({ name: 'X-Tenant-Code', description: 'Institution Identifier (e.g. AIT, SXG, HAE)' })
@Controller('students')
export class StudentsController {
  constructor(
    private readonly studentsService: StudentsService,
    private readonly prisma: PrismaService,
    private readonly accessService: AccessService,
  ) { }

  private getTenantId(tenant?: Tenant, user?: any): string {
    const id = tenant?.id || user?.tenantId;
    if (!id) throw new UnauthorizedException('Tenant context required for student operations.');
    return id;
  }

  /**
   * Whose self-service records a call may see:
   *  - a student: only their own;
   *  - a parent: only a child linked to their parent account;
   *  - faculty: only when they also hold the desk permission for this register;
   *  - administrators / staff with the permission: everyone, or the student asked for.
   */
  private async resolveStudentId(tenantId: string, user: any, requestedStudentId?: string): Promise<string> {
    const role = String(user?.baseRole || user?.role || '').toUpperCase().replace(/-/g, '_');
    if (role === 'STUDENT') {
      if (!user?.studentId) {
        throw new ForbiddenException('Student profile not linked to user account.');
      }
      return user.studentId;
    }
    if (role === 'PARENT') {
      const wards = await this.prisma.parentProfile.findMany({
        where: {
          tenantId,
          OR: [{ userId: user?.id || '__none__' }, ...(user?.email ? [{ email: user.email }] : [])],
        },
        select: { studentId: true },
      });
      const ids = wards.map((w) => w.studentId).filter(Boolean) as string[];
      if (requestedStudentId) {
        if (!ids.includes(requestedStudentId)) {
          throw new ForbiddenException('This student is not linked to your parent account.');
        }
        return requestedStudentId;
      }
      if (ids.length === 1) return ids[0];
      throw new ForbiddenException(ids.length ? 'Choose which child to view.' : 'No student is linked to your parent account.');
    }
    if (role === 'FACULTY' && !user?.actingAsAdmin && !user?.isOrgAdmin) {
      throw new ForbiddenException('This register belongs to the student services desk.');
    }
    return requestedStudentId || user?.studentId || '';
  }

  // --- PHASE 13: STUDENT PORTAL SELF-SERVICE & DIGITAL ID ---

  @Get('portal/self-service-summary')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY', 'STUDENT', 'PARENT')
  @ApiOperation({ summary: 'Get student self-service telemetry summary KPIs' })
  async getSelfServiceSummary(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query('studentId') studentId?: string,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    const effectiveStudentId = await this.resolveStudentId(tenantId, user, studentId);
    return this.studentsService.getSelfServiceSummary(tenantId, effectiveStudentId);
  }

  @Get('apaar-status')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  @ApiOperation({ summary: 'Batch-wise APAAR / ABC ID coverage and missing student list' })
  async getApaarStatus(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query('cohortId') cohortId?: string,
    @Query('search') search?: string,
  ) {
    return this.studentsService.getApaarStatusReport(this.getTenantId(tenant, user), { cohortId, search });
  }

  @Get('apaar-status/export')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  @ApiOperation({ summary: 'Export students missing APAAR / ABC ID as Excel/CSV' })
  async exportApaarMissing(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query() query: any,
    @Res() res: Response,
  ) {
    return this.studentsService.exportApaarMissing(this.getTenantId(tenant, user), query, res);
  }

  @Get('promotion-preview')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Preview semester promotion eligibility, attendance, condonations and backlogs' })
  async getPromotionPreview(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query('cohortIds') cohortIds?: string,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    const ids = String(cohortIds || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    return this.studentsService.getPromotionPreview(tenantId, ids);
  }

  @Get('portal/digital-id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY', 'STUDENT', 'PARENT')
  @ApiOperation({ summary: 'Get verified student digital ID card dossier' })
  async getDigitalId(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query('studentId') studentId?: string,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    const effectiveStudentId = await this.resolveStudentId(tenantId, user, studentId);
    return this.studentsService.getDigitalId(tenantId, effectiveStudentId);
  }

  @Get('portal/certificate-requests')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY', 'STUDENT', 'PARENT')
  @ApiOperation({ summary: 'List student official certificate requests' })
  async getCertificateRequests(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query('studentId') studentId?: string,
    @Query('programId') programId?: string,
    @Query('cohortId') cohortId?: string,
    @Query('sectionId') sectionId?: string,
    @Query('status') status?: string,
    @Query() query?: any,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    const role = String(user?.baseRole || user?.role || '').toUpperCase().replace(/-/g, '_');
    if (role === 'STUDENT' || role === 'PARENT') {
      const effectiveStudentId = await this.resolveStudentId(tenantId, user, studentId);
      return this.studentsService.getCertificateRequests(tenantId, effectiveStudentId);
    }
    if (role === 'FACULTY' && !user?.actingAsAdmin && !user?.isOrgAdmin) {
      throw new ForbiddenException('This register belongs to the student services desk.');
    }
    return this.studentsService.getCertificateRequests(tenantId, studentId, {
      ...(query || {}),
      programId,
      cohortId,
      sectionId,
      status,
    });
  }

  @Get('portal/certificate-requests/export')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  @ApiOperation({ summary: 'Export student official certificate requests as Excel/CSV' })
  async exportCertificateRequests(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query() query: any,
    @Res() res: Response,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.studentsService.exportCertificateRequests(tenantId, query, res);
  }

  @Post('portal/certificate-requests')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY', 'STUDENT', 'PARENT')
  @ApiOperation({ summary: 'Submit application for official certificate' })
  async createCertificateRequest(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Body() dto: any,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    const effectiveStudentId = await this.resolveStudentId(tenantId, user, dto?.studentId);
    return this.studentsService.createCertificateRequest(tenantId, { ...dto, studentId: effectiveStudentId });
  }

  @Patch('portal/certificate-requests/:id/cancel')
  @Roles('STUDENT')
  @ApiOperation({ summary: 'Cancel a pending certificate request as the signed-in student' })
  async cancelCertificateRequest(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    if (!user?.studentId) throw new ForbiddenException('Student profile not linked to user account.');
    return this.studentsService.cancelCertificateRequest(tenantId, user.studentId, id);
  }

  @Patch('portal/certificate-requests/:id/decide')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY')
  @ApiOperation({ summary: 'Approve (issue PDF) or reject a student certificate request' })
  async decideCertificateRequest(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: { decision: string; rejectReason?: string },
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.studentsService.decideCertificateRequest(tenantId, user, id, dto);
  }

  @Get('portal/complaints')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY', 'STUDENT', 'PARENT')
  @ApiOperation({ summary: 'List student grievances & helpdesk complaints' })
  async getComplaints(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query('studentId') studentId?: string,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    const effectiveStudentId = await this.resolveStudentId(tenantId, user, studentId);
    return this.studentsService.getComplaints(tenantId, effectiveStudentId);
  }

  @Post('portal/complaints')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY', 'STUDENT', 'PARENT')
  @ApiOperation({ summary: 'Submit confidential grievance or service complaint' })
  async createComplaint(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Body() dto: any,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    const effectiveStudentId = await this.resolveStudentId(tenantId, user, dto?.studentId);
    return this.studentsService.createComplaint(tenantId, { ...dto, studentId: effectiveStudentId });
  }

  @Patch('portal/complaints/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Update grievance status or resolution remarks' })
  async updateComplaint(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: any,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.studentsService.updateComplaint(tenantId, id, dto);
  }

  @Get('portal/feedbacks')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY', 'STUDENT', 'PARENT')
  @ApiOperation({ summary: 'List submitted student course and faculty feedback' })
  async getFeedbacks(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query('studentId') studentId?: string,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    const effectiveStudentId = await this.resolveStudentId(tenantId, user, studentId);
    return this.studentsService.getFeedbacks(tenantId, effectiveStudentId);
  }

  @Post('portal/feedbacks')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY', 'STUDENT', 'PARENT')
  @ApiOperation({ summary: 'Submit course evaluation feedback' })
  async createFeedback(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Body() dto: any,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    const effectiveStudentId = await this.resolveStudentId(tenantId, user, dto?.studentId);
    return this.studentsService.createFeedback(tenantId, { ...dto, studentId: effectiveStudentId });
  }

  @Get('portal/notices')
  @ApiOperation({ summary: 'Get student academic diary notices and circulars' })
  async getAcademicNotices(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.studentsService.getAcademicNotices(tenantId);
  }

  @Post('portal/notices')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Publish academic notice or circular' })
  async createAcademicNotice(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Body() dto: any,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.studentsService.createAcademicNotice(tenantId, dto);
  }

  @Patch('portal/notices/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Edit an academic notice or circular' })
  async updateAcademicNotice(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: any,
  ) {
    return this.studentsService.updateAcademicNotice(this.getTenantId(tenant, user), id, dto);
  }

  @Delete('portal/notices/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Delete an academic notice or circular' })
  async deleteAcademicNotice(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string) {
    return this.studentsService.deleteAcademicNotice(this.getTenantId(tenant, user), id);
  }

  @Get('portal/exam-registrations')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY', 'STUDENT', 'PARENT')
  @ApiOperation({ summary: 'List student enrolled exam registrations' })
  async getExamRegistrations(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query('studentId') studentId?: string,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    const effectiveStudentId = await this.resolveStudentId(tenantId, user, studentId);
    return this.studentsService.getExamRegistrations(tenantId, effectiveStudentId);
  }

  @Post('portal/exam-registrations')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY', 'STUDENT', 'PARENT')
  @ApiOperation({ summary: 'Submit exam registration application (Pending exams desk approval)' })
  async createExamRegistration(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Body() dto: any,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    const effectiveStudentId = await this.resolveStudentId(tenantId, user, dto?.studentId);
    return this.studentsService.createExamRegistration(tenantId, { ...dto, studentId: effectiveStudentId });
  }

  @Patch('portal/exam-registrations/:id/cancel')
  @Roles('STUDENT')
  @ApiOperation({ summary: 'Cancel a pending exam registration application' })
  async cancelExamRegistration(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    if (!user?.studentId) throw new ForbiddenException('Student profile not linked to user account.');
    return this.studentsService.cancelExamRegistration(tenantId, user.studentId, id);
  }

  @Get('me/teachers')
  @Roles('STUDENT')
  @ApiOperation({ summary: 'List faculty teaching the signed-in student current subjects and section' })
  async getMyTeachers(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any) {
    const tenantId = this.getTenantId(tenant, user);
    if (!user?.studentId) throw new ForbiddenException('Student profile not linked to user account.');
    return this.studentsService.getMyTeachers(tenantId, user.studentId);
  }

  @Get()
  @Roles('CAMPUS_ADMIN', 'FACULTY', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'List student profiles (Faculty scoped to allocated sections; HOD to department)' })
  async getStudents(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query() query: any,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    const res: any = await this.studentsService.findAll(tenantId, query, user);
    const hasPii = String(user?.role || '').toUpperCase() === 'SUPER_ADMIN' || (Array.isArray(user?.permissions) && user.permissions.includes('pii_view'));
    if (hasPii) return res;
    const maskRow = (r: any) => (r && r.aadharNumber ? { ...r, aadharNumber: maskPii(r.aadharNumber) } : r);
    if (Array.isArray(res)) return res.map(maskRow);
    if (res && Array.isArray(res.items)) return { ...res, items: res.items.map(maskRow) };
    return res;
  }

  @Get('lookup')
  @Roles('CAMPUS_ADMIN', 'FACULTY', 'SUPER_ADMIN', 'STAFF')
  @ApiOperation({ summary: 'Lightweight student typeahead lookup (max 100 rows)' })
  async lookupStudents(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query() query: any,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    // S13: parent contact fields only for the Add Parent screen, and only for users who manage students.
    let withParent = false;
    if (String(query?.withParent || '') === 'true') {
      const role = String(user?.baseRole || user?.role || '').toUpperCase();
      const userId = user?.id || user?.userId || user?.sub;
      withParent = role === 'SUPER_ADMIN' || role === 'CAMPUS_ADMIN' || Boolean(user?.isOrgAdmin)
        || (userId ? await this.accessService.hasAnyPermission(tenantId, userId, ['stu_manage']) : false);
    }
    return this.studentsService.lookup(tenantId, query, user, withParent);
  }

  @Get('export')
  @Roles('CAMPUS_ADMIN', 'FACULTY', 'SUPER_ADMIN', 'STAFF')
  @ApiOperation({ summary: 'Export filtered student directory as XLSX or CSV (max 50,000 rows)' })
  async exportStudents(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query() query: any,
    @Res() res: Response,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    const rows = await this.studentsService.exportList(tenantId, query, user);
    return sendTabularExport(res, {
      filename: 'students_export',
      sheetName: 'Students',
      format: query?.format,
      rows,
      columns: [
        { header: 'Roll Number', value: (s) => s.rollNumber },
        { header: 'University Reg No', value: (s) => s.universityRegNo || '' },
        { header: 'First Name', value: (s) => s.firstName },
        { header: 'Last Name', value: (s) => s.lastName || '' },
        { header: 'Email', value: (s) => s.email || '' },
        { header: 'Phone', value: (s) => s.phone || '' },
        { header: 'Program', value: (s) => s.program?.name || '' },
        { header: 'Batch', value: (s) => s.cohort?.name || '' },
        { header: 'Section', value: (s) => s.section?.name || '' },
        { header: 'Semester', value: (s) => s.currentSemester ?? '' },
        { header: 'Status', value: (s) => s.status },
      ],
    });
  }

  @Post()
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Enroll new student profile' })
  async createStudent(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Body() dto: any,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.studentsService.create(tenantId, dto);
  }

  @Get('parents')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY')
  @ApiOperation({ summary: 'List registered parent/guardian accounts linked to students (faculty scoped to own sections)' })
  async listParents(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query('studentId') studentId?: string,
    @Query() query?: any,
  ) {
    return this.studentsService.listParents(this.getTenantId(tenant, user), studentId, user, query);
  }

  @Get('parents/export')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY')
  @ApiOperation({ summary: 'Export registered parent/guardian accounts as Excel/CSV' })
  async exportParents(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query() query: any,
    @Res() res: Response,
  ) {
    return this.studentsService.exportParents(this.getTenantId(tenant, user), user, query, res);
  }

  @Get(':id/parents')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY')
  @ApiOperation({ summary: 'List parent/guardian accounts linked to a specific student (faculty scoped to own sections)' })
  async listStudentParents(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
  ) {
    return this.studentsService.listParents(this.getTenantId(tenant, user), id, user);
  }

  @Post(':id/parent')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  @ApiOperation({ summary: 'Create a parent/guardian login (with one-time password) and link to student' })
  async createParentForStudent(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: any,
  ) {
    return this.studentsService.createParentForStudent(this.getTenantId(tenant, user), id, dto);
  }

  @Post(':id/reset-password')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  @ApiOperation({ summary: 'Reset student login password to a new one-time password' })
  async resetStudentPassword(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
  ) {
    return this.studentsService.resetStudentPassword(this.getTenantId(tenant, user), id);
  }

  @Post('parents/:parentId/reset-password')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  @ApiOperation({ summary: 'Reset parent login password to a new one-time password' })
  async resetParentPassword(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('parentId') parentId: string,
  ) {
    return this.studentsService.resetParentPassword(this.getTenantId(tenant, user), parentId);
  }

  @Get('roll-number-available')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  @ApiOperation({ summary: 'Check if a roll number is available within the institution' })
  async rollNumberAvailable(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query('value') value: string,
    @Query('exceptId') exceptId?: string,
  ) {
    return this.studentsService.checkRollNumberAvailable(this.getTenantId(tenant, user), value, exceptId);
  }

  @Get(':id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'STUDENT', 'PARENT')
  @ApiOperation({ summary: 'Get full 360-degree student profile' })
  async getStudentById(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
  ) {
    const role = String(user?.baseRole || user?.role || '').toUpperCase().replace(/-/g, '_');
    const tenantId = this.getTenantId(tenant, user);
    if (role === 'STUDENT' && user?.studentId !== id) {
      throw new ForbiddenException('Access denied: students may only view their own profile.');
    }
    if (role === 'PARENT') {
      // Throws unless this student is linked to the parent account.
      await this.resolveStudentId(tenantId, user, id);
    }
    const student: any = await this.studentsService.findById(tenantId, id);
    const hasPii =
      role === 'SUPER_ADMIN' ||
      role === 'STUDENT' ||
      (Array.isArray(user?.permissions) && user.permissions.includes('pii_view'));
    if (!hasPii && student) {
      if (student.aadharNumber) student.aadharNumber = maskPii(student.aadharNumber);
      if (student.aadhar_number) student.aadhar_number = maskPii(student.aadhar_number);
    }
    return student;
  }

  @Get(':id/attendance')
  @Roles('CAMPUS_ADMIN', 'FACULTY', 'SUPER_ADMIN', 'STAFF', 'STUDENT', 'PARENT')
  @ApiOperation({ summary: 'Get student subject-wise attendance, date-wise history, and condonation status' })
  async getStudentAttendanceDetails(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
  ) {
    const role = String(user?.baseRole || user?.role || '').toUpperCase().replace(/-/g, '_');
    const tenantId = this.getTenantId(tenant, user);
    if (role === 'STUDENT' && user?.studentId !== id) {
      throw new ForbiddenException('Access denied: students may only view their own attendance.');
    }
    if (role === 'PARENT') {
      await this.resolveStudentId(tenantId, user, id);
    }
    return this.studentsService.getStudentAttendanceDetails(tenantId, id, user);
  }

  @Put(':id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Update student profile details' })
  async updateStudent(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: any,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.studentsService.update(tenantId, id, dto);
  }

  @Delete(':id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Remove student profile' })
  async deleteStudent(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.studentsService.delete(tenantId, id);
  }

  @Post('bulk-promote')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Bulk promote cohort of students to next semester/year' })
  async bulkPromote(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Body() dto: any,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.studentsService.bulkPromote(tenantId, dto, user);
  }

  @Get(':id/readmit-preview')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Preview junior batches and regulation subject differences for re-admitting a detained student' })
  async getReadmitPreview(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Query('targetCohortId') targetCohortId?: string,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.studentsService.getReadmitPreview(tenantId, id, targetCohortId);
  }

  @Post(':id/readmit')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Re-admit a detained student into a junior batch while preserving roll number and recording history' })
  async readmitStudent(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: any,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.studentsService.readmitStudent(tenantId, id, dto, user);
  }

  @Get('me/assignments')
  @Roles('STUDENT')
  @ApiOperation({ summary: 'List assignments scoped to the signed-in student current subjects and section' })
  async getMyAssignments(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any) {
    const tenantId = this.getTenantId(tenant, user);
    if (!user?.studentId) throw new ForbiddenException('Student profile not linked to user account.');
    return this.studentsService.getMyAssignments(tenantId, user.studentId);
  }

  @Get('me/materials')
  @Roles('STUDENT')
  @ApiOperation({ summary: 'List study materials scoped to the signed-in student current subjects and section' })
  async getMyMaterials(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any) {
    const tenantId = this.getTenantId(tenant, user);
    if (!user?.studentId) throw new ForbiddenException('Student profile not linked to user account.');
    return this.studentsService.getMyMaterials(tenantId, user.studentId);
  }

  @Get('me/leaves')
  @Roles('STUDENT')
  @ApiOperation({ summary: 'List leave requests submitted by the signed-in student' })
  async getMyLeaves(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any) {
    const tenantId = this.getTenantId(tenant, user);
    if (!user?.studentId) throw new ForbiddenException('Student profile not linked to user account.');
    return this.studentsService.getMyLeaves(tenantId, user.studentId);
  }

  @Post('me/leaves')
  @Roles('STUDENT')
  @ApiOperation({ summary: 'Submit a new leave request as the signed-in student' })
  async createMyLeave(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Body() dto: any,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    if (!user?.studentId) throw new ForbiddenException('Student profile not linked to user account.');
    const userId = user?.id || user?.userId || user?.sub;
    return this.studentsService.createLeaveRequest(tenantId, user.studentId, userId, dto);
  }

  @Patch('me/leaves/:id/cancel')
  @Roles('STUDENT')
  @ApiOperation({ summary: 'Cancel a pending leave request as the signed-in student' })
  async cancelMyLeave(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    if (!user?.studentId) throw new ForbiddenException('Student profile not linked to user account.');
    return this.studentsService.cancelLeaveRequest(tenantId, user.studentId, id);
  }

  @Post('bulk-import')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Bulk import student roster records into institutional database' })
  async bulkImport(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Body() body: any,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    const students = Array.isArray(body) ? body : (body?.students || []);
    return this.studentsService.bulkImport(tenantId, students);
  }
}
