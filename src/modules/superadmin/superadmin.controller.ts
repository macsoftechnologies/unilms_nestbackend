import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Put,
  Body,
  Param,
  Request,
  ParseIntPipe,
  Query,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { SuperAdminService } from './superadmin.service';
import { Roles } from '../../common/decorators/roles.decorator';
import { SubscriptionMonitorService } from '../../common/subscription/subscription-monitor.service';
import { LMS_FEATURES } from '../../common/constants/lms-features';

@ApiTags('Super Admin')
@ApiBearerAuth()
@Controller('superadmin')
@Roles('SUPER_ADMIN')
export class SuperAdminController {
  constructor(
    private readonly superAdminService: SuperAdminService,
    private readonly subscriptionMonitor: SubscriptionMonitorService,
  ) {}

  // ==========================================
  // DASHBOARD
  // ==========================================
  @Get('dashboard-stats')
  @ApiOperation({ summary: 'Platform global telemetry, KPIs, and recent activities' })
  async getDashboardStats() {
    return this.superAdminService.getDashboardStats();
  }

  @Get('lms-features/catalog')
  @ApiOperation({ summary: 'Return LMS feature switch catalog for Super Admin' })
  getLmsFeaturesCatalog() {
    return LMS_FEATURES;
  }

  // ==========================================
  // TENANTS
  // ==========================================
  @Get('tenants')
  @ApiOperation({ summary: 'List onboarded institutions (?deleted=true lists Trash)' })
  async getTenants(@Query('deleted') deleted?: string) {
    return this.superAdminService.getTenants({ deleted: deleted === 'true' });
  }

  @Get('tenants/:id')
  @ApiOperation({ summary: 'Get specific tenant institution details and affiliated users' })
  async getTenantById(@Param('id') id: string) {
    return this.superAdminService.getTenantById(id);
  }

  @Post('tenants')
  @ApiOperation({ summary: 'Provision new tenant institution & seed campus admin' })
  async provisionTenant(@Body() dto: any) {
    return this.superAdminService.provisionTenant(dto);
  }

  @Patch('tenants/:id')
  @ApiOperation({ summary: 'Update tenant institution details & configuration' })
  async updateTenant(@Param('id') id: string, @Body() dto: any) {
    return this.superAdminService.updateTenant(id, dto);
  }

  @Delete('tenants/:id')
  @ApiOperation({ summary: 'Move institution to Trash (soft delete). Body: { confirmCode }' })
  async deleteTenant(@Param('id') id: string, @Body() body: any) {
    return this.superAdminService.deleteTenant(id, body?.confirmCode);
  }

  @Post('tenants/:id/restore')
  @ApiOperation({ summary: 'Restore institution from Trash' })
  async restoreTenant(@Param('id') id: string) {
    return this.superAdminService.restoreTenant(id);
  }

  @Delete('tenants/:id/purge')
  @ApiOperation({ summary: 'PERMANENTLY delete an institution already in Trash. Body: { confirmCode }' })
  async purgeTenant(@Param('id') id: string, @Body() body: any) {
    return this.superAdminService.purgeTenant(id, body?.confirmCode);
  }

  @Post('subscriptions/run-check')
  @ApiOperation({ summary: 'Run the subscription expiry/reminder job now (normally runs every 6 hours)' })
  async runSubscriptionCheck() {
    return this.subscriptionMonitor.runOnce();
  }

  @Patch('tenants/:id/status')
  @ApiOperation({ summary: 'Toggle tenant status between ACTIVE and SUSPENDED' })
  async toggleStatus(@Param('id') id: string) {
    return this.superAdminService.toggleTenantStatus(id);
  }

  @Post('tenants/:id/renew')
  @ApiOperation({ summary: 'Renew or upgrade tenant subscription & record receipt' })
  async renewTenant(@Param('id') id: string, @Body() dto: any) {
    return this.superAdminService.renewTenant(id, dto);
  }

  // ==========================================
  // SUBSCRIPTION PLANS
  // ==========================================
  @Get('plans')
  @ApiOperation({ summary: 'List all subscription plans' })
  async getPlans() {
    return this.superAdminService.getPlans();
  }

  @Post('plans')
  @ApiOperation({ summary: 'Create new subscription plan' })
  async createPlan(@Body() dto: any) {
    return this.superAdminService.createPlan(dto);
  }

  @Patch('plans/:id')
  @ApiOperation({ summary: 'Update subscription plan' })
  async updatePlan(@Param('id', ParseIntPipe) id: number, @Body() dto: any) {
    return this.superAdminService.updatePlan(id, dto);
  }

  @Delete('plans/:id')
  @ApiOperation({ summary: 'Delete subscription plan' })
  async deletePlan(@Param('id', ParseIntPipe) id: number) {
    return this.superAdminService.deletePlan(id);
  }

  // ==========================================
  // PLATFORM ADMINISTRATORS
  // ==========================================
  @Get('admins')
  @ApiOperation({ summary: 'List all platform super administrators' })
  async getAdmins() {
    return this.superAdminService.getAdmins();
  }

  @Post('admins')
  @ApiOperation({ summary: 'Add a new super administrator' })
  async createAdmin(@Body() dto: any) {
    return this.superAdminService.createAdmin(dto);
  }

  @Patch('admins/:id')
  @ApiOperation({ summary: 'Update administrator account' })
  async updateAdmin(@Param('id') id: string, @Body() dto: any, @Request() req: any) {
    const currentUserId = req.user?.id || req.user?.userId || req.user?.sub;
    return this.superAdminService.updateAdmin(id, dto, currentUserId);
  }

  @Delete('admins/:id')
  @ApiOperation({ summary: 'Delete administrator account' })
  async deleteAdmin(@Param('id') id: string, @Request() req: any) {
    const currentUserId = req.user?.id || req.user?.userId || req.user?.sub;
    return this.superAdminService.deleteAdmin(id, currentUserId);
  }

  // ==========================================
  // CONTENT CREATORS
  // ==========================================
  @Get('creators')
  @ApiOperation({ summary: 'List all platform course authors and creators' })
  async getCreators() {
    return this.superAdminService.getCreators();
  }

  @Post('creators')
  @ApiOperation({ summary: 'Create new course creator account' })
  async createCreator(@Body() dto: any) {
    return this.superAdminService.createCreator(dto);
  }

  @Patch('creators/:id')
  @ApiOperation({ summary: 'Update creator details' })
  async updateCreator(@Param('id') id: string, @Body() dto: any) {
    return this.superAdminService.updateCreator(id, dto);
  }

  @Delete('creators/:id')
  @ApiOperation({ summary: 'Delete creator account' })
  async deleteCreator(@Param('id') id: string) {
    return this.superAdminService.deleteCreator(id);
  }

  // ==========================================
  // PAYMENTS & RECEIPTS
  // ==========================================
  @Get('payments')
  @ApiOperation({ summary: 'List all subscription transaction receipts' })
  async getPayments() {
    return this.superAdminService.getPayments();
  }

  // ==========================================
  // GLOBAL AUDIT LOGS
  // ==========================================
  @Get('activity-logs')
  @ApiOperation({ summary: 'Global platform audit logs' })
  async getActivityLogs() {
    return this.superAdminService.getActivityLogs();
  }

  // ==========================================
  // PLATFORM SETTINGS (PAYMENT GATEWAYS, SMTP, SMS)
  // ==========================================
  @Get('tenants/:id/offered-degrees')
  @ApiOperation({ summary: 'Degrees this college may offer (from the degree catalogue)' })
  async getOfferedDegrees(@Param('id') id: string) {
    return this.superAdminService.getOfferedDegrees(id);
  }

  @Put('tenants/:id/offered-degrees')
  @ApiOperation({ summary: 'Set the degrees this college may offer. Body: { mode: ALL|SELECTED, codes: [], allowOther }' })
  async saveOfferedDegrees(@Param('id') id: string, @Body() body: any) {
    return this.superAdminService.saveOfferedDegrees(id, body);
  }

  @Get('degree-catalog')
  @ApiOperation({ summary: 'Degree catalogue used to create programs (saved or defaults)' })
  async getDegreeCatalog() {
    return this.superAdminService.getDegreeCatalogAdmin();
  }

  @Post('degree-catalog')
  @ApiOperation({ summary: 'Save the degree catalogue' })
  async saveDegreeCatalog(@Body() body: any) {
    return this.superAdminService.saveDegreeCatalog(body);
  }

  @Get('outcome-templates')
  @ApiOperation({ summary: 'Standard PO lists per program type: built-in and saved official wording' })
  async getOutcomeTemplates() {
    return this.superAdminService.getOutcomeTemplates();
  }

  @Post('outcome-templates')
  @ApiOperation({ summary: 'Save the official PO wording per program type' })
  async saveOutcomeTemplates(@Body() body: any) {
    return this.superAdminService.saveOutcomeTemplates(body);
  }

  @Post('outcome-templates/apply')
  @ApiOperation({ summary: 'Apply the saved PO wording to existing programs (dryRun=true to preview)' })
  async applyOutcomeTemplates(@Query('dryRun') dryRun?: string) {
    return this.superAdminService.applyOutcomeTemplates(dryRun === 'true' || dryRun === '1');
  }

  @Get('settings')
  @ApiOperation({ summary: 'Get global platform settings (Gateways, SMTP, SMS)' })
  async getSettings() {
    return this.superAdminService.getSettings();
  }

  @Post('settings/:key')
  @ApiOperation({ summary: 'Save or update global platform setting by key' })
  async saveSetting(@Param('key') key: string, @Body() body: any) {
    return this.superAdminService.updateSettings(key, body);
  }
}
