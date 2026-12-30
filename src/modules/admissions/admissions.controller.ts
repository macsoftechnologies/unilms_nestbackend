import { Controller, Get, Post, Put, Patch, Delete, Body, Param, Query, UnauthorizedException, Res } from '@nestjs/common';
import { Response } from 'express';
import { ApiTags, ApiOperation, ApiHeader } from '@nestjs/swagger';
import { sendTabularExport } from '../../common/helpers/export.helper';
import { AdmissionsService } from './admissions.service';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { Tenant } from '@prisma/client';

@ApiTags('Admissions & Student Lifecycle CRM')
@ApiHeader({ name: 'X-Tenant-Code', description: 'Institution Identifier' })
@Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
@Controller('admissions')
export class AdmissionsController {
  constructor(private readonly admissionsService: AdmissionsService) {}

  private ensureTenant(tenant: Tenant): string {
    if (!tenant?.id) {
      throw new UnauthorizedException('Tenant context required for admissions operations.');
    }
    return tenant.id;
  }

  @Get('dashboard-stats')
  @ApiOperation({ summary: 'Get dynamic admissions KPI metrics and batch-wise intake analytics' })
  async getDashboardStats(@CurrentTenant() tenant: Tenant, @Query('cohortId') cohortId?: string) {
    return this.admissionsService.getDashboardStats(this.ensureTenant(tenant), cohortId);
  }

  // --- LEADS CRM ---
  @Get('leads')
  @ApiOperation({ summary: 'List admissions leads with search & status filters' })
  async getLeads(@CurrentTenant() tenant: Tenant, @Query() query: any) {
    return this.admissionsService.findAllLeads(this.ensureTenant(tenant), query);
  }

  @Get('leads/export')
  @ApiOperation({ summary: 'Export filtered admissions leads as XLSX or CSV' })
  async exportLeads(@CurrentTenant() tenant: Tenant, @Query() query: any, @Res() res: Response) {
    const rows = await this.admissionsService.exportLeads(this.ensureTenant(tenant), query);
    return sendTabularExport(res, {
      filename: 'admissions_leads_export',
      sheetName: 'Leads',
      format: query?.format,
      rows,
      columns: [
        { header: 'Full Name', value: (l) => l.fullName },
        { header: 'Phone', value: (l) => l.phone },
        { header: 'Email', value: (l) => l.email || '' },
        { header: 'City', value: (l) => l.city || '' },
        { header: 'Program', value: (l) => l.program?.name || l.programName || '' },
        { header: 'Source', value: (l) => l.source || '' },
        { header: 'Status', value: (l) => l.status },
        { header: 'Created', value: (l) => l.createdAt },
      ],
    });
  }

  @Post('leads')
  @ApiOperation({ summary: 'Create new admissions lead' })
  async createLead(@CurrentTenant() tenant: Tenant, @Body() dto: any) {
    return this.admissionsService.createLead(this.ensureTenant(tenant), dto);
  }

  @Patch('leads/:id')
  @ApiOperation({ summary: 'Update admissions lead details or status' })
  async updateLead(@CurrentTenant() tenant: Tenant, @Param('id') id: string, @Body() dto: any, @CurrentUser() user: any) {
    // F06-02: the stage history records who moved the lead.
    return this.admissionsService.updateLead(this.ensureTenant(tenant), id, { ...dto, changedBy: user?.name || user?.email || undefined });
  }

  @Post('leads/:id/convert')
  @ApiOperation({ summary: 'Convert admissions lead to formal application atomically' })
  async convertLeadToApplication(@CurrentTenant() tenant: Tenant, @Param('id') id: string, @Body() dto: any) {
    return this.admissionsService.convertLeadToApplication(this.ensureTenant(tenant), id, dto);
  }

  @Delete('leads/:id')
  @ApiOperation({ summary: 'Delete lead' })
  async deleteLead(@CurrentTenant() tenant: Tenant, @Param('id') id: string) {
    return this.admissionsService.deleteLead(this.ensureTenant(tenant), id);
  }

  // --- APPLICATIONS ---
  @Get('applications')
  @ApiOperation({ summary: 'List student admission applications' })
  async getApplications(@CurrentTenant() tenant: Tenant, @Query() query: any) {
    return this.admissionsService.findAllApplications(this.ensureTenant(tenant), query);
  }

  @Get('applications/export')
  @ApiOperation({ summary: 'Export filtered admission applications as XLSX or CSV' })
  async exportApplications(@CurrentTenant() tenant: Tenant, @Query() query: any, @Res() res: Response) {
    const rows = await this.admissionsService.exportApplications(this.ensureTenant(tenant), query);
    return sendTabularExport(res, {
      filename: 'admissions_applications_export',
      sheetName: 'Applications',
      format: query?.format,
      rows,
      columns: [
        { header: 'Application No', value: (a) => a.applicationNumber },
        { header: 'Applicant Name', value: (a) => a.fullName },
        { header: 'Phone', value: (a) => a.phone },
        { header: 'Email', value: (a) => a.email || '' },
        { header: 'Program', value: (a) => a.program?.name || a.programName || '' },
        { header: 'Regulation', value: (a) => a.regulation?.code || '' },
        { header: 'Admission Type', value: (a) => a.admissionType || 'REGULAR' },
        { header: 'Entry Semester', value: (a) => a.entrySemester || 1 },
        { header: 'Offer Fee', value: (a) => (a.offerFee != null ? Number(a.offerFee) : '') },
        { header: 'Status', value: (a) => a.status },
        { header: 'Created', value: (a) => a.createdAt },
      ],
    });
  }

  @Post('applications')
  @ApiOperation({ summary: 'Submit new student application' })
  async createApplication(@CurrentTenant() tenant: Tenant, @Body() dto: any) {
    return this.admissionsService.createApplication(this.ensureTenant(tenant), dto);
  }

  @Patch('applications/:id/status')
  @ApiOperation({ summary: 'Update application review status' })
  async updateApplicationStatus(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body('status') status: string,
    @Body('overrideMissingDocuments') overrideMissingDocuments?: boolean,
    @Body('overrideReason') overrideReason?: string,
  ) {
    return this.admissionsService.updateApplicationStatus(this.ensureTenant(tenant), id, status, user, {
      overrideMissingDocuments: overrideMissingDocuments === true || String(overrideMissingDocuments) === 'true',
      overrideReason,
    });
  }

  // D3: which documents must be in before an application can be approved.
  @Get('settings/mandatory-documents')
  @ApiOperation({ summary: 'Mandatory admission documents for approval' })
  async getMandatoryDocuments(@CurrentTenant() tenant: Tenant) {
    return this.admissionsService.getMandatoryDocuments(this.ensureTenant(tenant));
  }

  @Put('settings/mandatory-documents')
  @ApiOperation({ summary: 'Set the mandatory admission documents' })
  async setMandatoryDocuments(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body('documentTypes') documentTypes: any) {
    return this.admissionsService.setMandatoryDocuments(this.ensureTenant(tenant), documentTypes, user);
  }

  @Patch('applications/:id')
  @ApiOperation({ summary: 'Update application academic details & info' })
  async updateApplication(
    @CurrentTenant() tenant: Tenant,
    @Param('id') id: string,
    @Body() dto: any,
  ) {
    return this.admissionsService.updateApplication(this.ensureTenant(tenant), id, dto);
  }

  @Post('applications/:id/offer-letter')
  @ApiOperation({ summary: 'Generate and issue formal offer letter' })
  async issueOfferLetter(
    @CurrentTenant() tenant: Tenant,
    @Param('id') id: string,
    @Body() dto: any,
  ) {
    return this.admissionsService.issueOfferLetter(this.ensureTenant(tenant), id, dto);
  }

  @Post('applications/:id/enroll')
  @ApiOperation({ summary: 'Enroll applicant directly as active student profile' })
  async enrollApplication(
    @CurrentTenant() tenant: Tenant,
    @Param('id') id: string,
    @Body() dto: any,
  ) {
    return this.admissionsService.enrollApplication(this.ensureTenant(tenant), id, dto);
  }

  @Delete('applications/:id')
  @ApiOperation({ summary: 'Delete student admission application' })
  async deleteApplication(@CurrentTenant() tenant: Tenant, @Param('id') id: string) {
    return this.admissionsService.deleteApplication(this.ensureTenant(tenant), id);
  }

  // --- DOCUMENT VERIFICATION ---
  @Get('documents')
  @ApiOperation({ summary: 'List applicants with document verification checklists' })
  async getDocuments(@CurrentTenant() tenant: Tenant, @Query() query: any) {
    return this.admissionsService.getDocuments(this.ensureTenant(tenant), query);
  }

  @Post('documents/:applicationId')
  @ApiOperation({ summary: 'Upload or attach a document for an applicant' })
  async uploadDocument(
    @CurrentTenant() tenant: Tenant,
    @Param('applicationId') applicationId: string,
    @Body() dto: { documentType: string; documentName?: string; remarks?: string; status?: string },
  ) {
    return this.admissionsService.uploadDocument(this.ensureTenant(tenant), applicationId, dto);
  }

  @Patch('documents/:id')
  @ApiOperation({ summary: 'Update candidate document verification status' })
  async updateDocumentVerification(
    @CurrentTenant() tenant: Tenant,
    @Param('id') id: string,
    @Body() dto: any,
    @CurrentUser() user: any,
  ) {
    // F06-04: record the signed-in user as the verifier, not a fixed label.
    const verifiedBy = user?.name || user?.email || dto?.verifiedBy;
    return this.admissionsService.updateDocumentVerification(this.ensureTenant(tenant), id, { ...dto, verifiedBy });
  }

  // --- QUOTAS & CATEGORIES ---
  @Get('categories')
  @ApiOperation({ summary: 'List admission quota categories with live enrolled counts' })
  async getCategories(@CurrentTenant() tenant: Tenant) {
    return this.admissionsService.getCategories(this.ensureTenant(tenant));
  }

  @Post('categories')
  @ApiOperation({ summary: 'Create admission quota category' })
  async createCategory(@CurrentTenant() tenant: Tenant, @Body() dto: any) {
    return this.admissionsService.createCategory(this.ensureTenant(tenant), dto);
  }

  @Patch('categories/:id')
  @ApiOperation({ summary: 'Update admission quota category' })
  async updateCategory(
    @CurrentTenant() tenant: Tenant,
    @Param('id') id: string,
    @Body() dto: any,
  ) {
    return this.admissionsService.updateCategory(this.ensureTenant(tenant), id, dto);
  }

  @Delete('categories/:id')
  @ApiOperation({ summary: 'Delete admission quota category' })
  async deleteCategory(@CurrentTenant() tenant: Tenant, @Param('id') id: string) {
    return this.admissionsService.deleteCategory(this.ensureTenant(tenant), id);
  }

  // --- SCHOLARSHIPS ---
  @Get('scholarships')
  @ApiOperation({ summary: 'List student scholarships and fee concessions' })
  async getScholarships(@CurrentTenant() tenant: Tenant, @Query() query: any) {
    return this.admissionsService.getScholarships(this.ensureTenant(tenant), query);
  }

  @Post('scholarships')
  @ApiOperation({ summary: 'Grant or apply for scholarship' })
  async createScholarship(@CurrentTenant() tenant: Tenant, @Body() dto: any) {
    return this.admissionsService.createScholarship(this.ensureTenant(tenant), dto);
  }

  @Patch('scholarships/:id')
  @ApiOperation({ summary: 'Update scholarship status or amount' })
  async updateScholarship(
    @CurrentTenant() tenant: Tenant,
    @Param('id') id: string,
    @Body() dto: any,
  ) {
    return this.admissionsService.updateScholarship(this.ensureTenant(tenant), id, dto);
  }

  @Delete('scholarships/:id')
  @ApiOperation({ summary: 'Delete scholarship' })
  async deleteScholarship(@CurrentTenant() tenant: Tenant, @Param('id') id: string) {
    return this.admissionsService.deleteScholarship(this.ensureTenant(tenant), id);
  }

  // --- PAYMENTS & SEAT BOOKING ---
  @Get('payments')
  @ApiOperation({ summary: 'List seat booking and admission fee payments' })
  async getPayments(@CurrentTenant() tenant: Tenant, @Query() query: any) {
    return this.admissionsService.getPayments(this.ensureTenant(tenant), query);
  }

  @Get('payments/export')
  @ApiOperation({ summary: 'Export filtered admission payments as XLSX or CSV' })
  async exportPayments(@CurrentTenant() tenant: Tenant, @Query() query: any, @Res() res: Response) {
    const rows = await this.admissionsService.exportPayments(this.ensureTenant(tenant), query);
    return sendTabularExport(res, {
      filename: 'admissions_payments_export',
      sheetName: 'Payments',
      format: query?.format,
      rows,
      columns: [
        { header: 'Receipt No', value: (p) => p.receiptNumber },
        { header: 'Application No', value: (p) => p.application?.applicationNumber || 'DIRECT' },
        { header: 'Applicant Name', value: (p) => p.applicantName },
        { header: 'Program', value: (p) => p.application?.program?.name || p.application?.programName || '' },
        { header: 'Amount', value: (p) => Number(p.amount || 0) },
        { header: 'Mode', value: (p) => p.paymentMode },
        { header: 'Reference', value: (p) => p.gatewayReference || '' },
        { header: 'Status', value: (p) => p.status },
        { header: 'Paid At', value: (p) => p.createdAt },
      ],
    });
  }

  @Post('payments')
  @ApiOperation({ summary: 'Record admission seat booking or application payment' })
  async createPayment(@CurrentTenant() tenant: Tenant, @Body() dto: any) {
    return this.admissionsService.createPayment(this.ensureTenant(tenant), dto);
  }

  // --- COLLEGE STRENGTH CENSUS ---
  @Get('college-strength')
  @ApiOperation({ summary: 'Get live department-wise and program-wise college strength census' })
  async getCollegeStrength(@CurrentTenant() tenant: Tenant) {
    return this.admissionsService.getCollegeStrength(this.ensureTenant(tenant));
  }

  // --- DETAINED STUDENTS ---
  @Get('detained')
  @ApiOperation({ summary: 'List detained or barred students' })
  async getDetainedStudents(@CurrentTenant() tenant: Tenant) {
    return this.admissionsService.getDetainedStudents(this.ensureTenant(tenant));
  }

  @Post('detained')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Record or update a detained student with reason' })
  async saveDetainedStudent(@CurrentTenant() tenant: Tenant, @Body() dto: any) {
    return this.admissionsService.saveDetainedStudent(this.ensureTenant(tenant), dto);
  }

  @Patch('detained/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Update detained student record' })
  async updateDetainedStudent(@CurrentTenant() tenant: Tenant, @Param('id') id: string, @Body() dto: any) {
    return this.admissionsService.saveDetainedStudent(this.ensureTenant(tenant), { ...dto, studentId: dto?.studentId || id });
  }

  @Post('detained/:id/readmit')
  @ApiOperation({ summary: 'Readmit detained student back to active status' })
  async readmitStudent(@CurrentTenant() tenant: Tenant, @Param('id') id: string) {
    return this.admissionsService.readmitStudent(this.ensureTenant(tenant), id);
  }

  // --- CONVERSION FUNNEL ---
  @Get('funnel')
  @ApiOperation({ summary: 'Get 7-stage conversion funnel analytics' })
  async getFunnel(@CurrentTenant() tenant: Tenant) {
    return this.admissionsService.getFunnel(this.ensureTenant(tenant));
  }
}

