import { Body, Controller, Delete, ForbiddenException, Get, Param, Patch, Post, Put, Query, UnauthorizedException } from '@nestjs/common';
import { ApiHeader, ApiTags } from '@nestjs/swagger';
import { Tenant } from '@prisma/client';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { OpsS5Service } from './ops-s5.service';

@ApiTags('Operations S5 (ID Cards, Hostel Room Change, Vehicle Docs, Library Rules)')
@ApiHeader({ name: 'X-Tenant-Code', description: 'Institution Identifier' })
@Controller('ops')
export class OpsS5Controller {
  constructor(private readonly opsS5Service: OpsS5Service) {}

  private ensureTenant(tenant: Tenant, user?: any): string {
    const id = tenant?.id || user?.tenantId;
    if (!id) throw new UnauthorizedException('Tenant context missing.');
    return id;
  }

  // --- ID CARDS ---
  @Get('id-cards/templates')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  async getIdCardTemplates(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any) {
    return this.opsS5Service.getIdCardTemplates(this.ensureTenant(tenant, user));
  }

  @Post('id-cards/templates')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async saveIdCardTemplate(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    return this.opsS5Service.saveIdCardTemplate(this.ensureTenant(tenant, user), dto);
  }

  @Get('id-cards/generate')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  async generateIdCards(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Query() query: any) {
    return this.opsS5Service.generateIdCards(this.ensureTenant(tenant, user), query);
  }

  // --- HOSTEL ROOM CHANGES ---
  @Get('hostel/room-changes')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'STUDENT')
  async listRoomChanges(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Query() query: any) {
    const tenantId = this.ensureTenant(tenant, user);
    const role = String(user?.role || '').toUpperCase();
    if (role === 'STUDENT') {
      if (!user?.studentId) throw new ForbiddenException('Student profile not linked.');
      return this.opsS5Service.listHostelRoomChanges(tenantId, { ...query, studentId: user.studentId });
    }
    return this.opsS5Service.listHostelRoomChanges(tenantId, query);
  }

  @Post('hostel/room-changes')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'STUDENT')
  async requestRoomChange(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    const tenantId = this.ensureTenant(tenant, user);
    const role = String(user?.role || '').toUpperCase();
    if (role === 'STUDENT' && !user?.studentId) throw new ForbiddenException('Student profile not linked.');
    const payload = role === 'STUDENT' ? { ...dto, studentId: user.studentId } : dto;
    return this.opsS5Service.requestHostelRoomChange(tenantId, payload, user);
  }

  @Patch('hostel/room-changes/:id/decide')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  async decideRoomChange(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: { decision: string },
  ) {
    return this.opsS5Service.decideHostelRoomChange(this.ensureTenant(tenant, user), id, dto?.decision, user);
  }

  // --- VEHICLE & DRIVER DOCUMENTS ---
  @Get('transport/documents')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  async listVehicleDocuments(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Query() query: any) {
    return this.opsS5Service.listVehicleDocuments(this.ensureTenant(tenant, user), query);
  }

  @Post('transport/documents')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  async saveVehicleDocument(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    return this.opsS5Service.saveVehicleDocument(this.ensureTenant(tenant, user), dto);
  }

  @Delete('transport/documents/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  async deleteVehicleDocument(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string) {
    return this.opsS5Service.deleteVehicleDocument(this.ensureTenant(tenant, user), id);
  }

  // --- LIBRARY SETTINGS & LOST/DAMAGED ---
  @Get('library/settings')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  async getLibrarySettings(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any) {
    return this.opsS5Service.getLibrarySettings(this.ensureTenant(tenant, user));
  }

  @Put('library/settings')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  async saveLibrarySettings(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    return this.opsS5Service.saveLibrarySettings(this.ensureTenant(tenant, user), dto);
  }

  @Post('library/issues/:id/lost-or-damaged')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  async markLostOrDamaged(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: any,
  ) {
    return this.opsS5Service.markBookLostOrDamaged(this.ensureTenant(tenant, user), id, dto, user);
  }
}

@ApiTags('Public Document Verification')
@Controller('verify')
export class PublicVerifyController {
  constructor(private readonly opsS5Service: OpsS5Service) {}

  @Public()
  @Get(':token')
  async verifyToken(@Param('token') token: string) {
    return this.opsS5Service.verifyPublicToken(token);
  }
}
