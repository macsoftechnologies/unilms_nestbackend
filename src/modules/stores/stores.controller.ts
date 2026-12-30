import { Body, Controller, Get, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Roles } from '../../common/decorators/roles.decorator';
import { StoresService } from './stores.service';

@ApiTags('Stores & Assets')
@ApiBearerAuth()
@Controller('stores')
export class StoresController {
  constructor(private readonly storesService: StoresService) {}

  @Get('categories')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF', 'FACULTY')
  listCategories(@Req() req: any) { return this.storesService.listCategories(req.tenantId); }

  @Post('categories')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  createCategory(@Req() req: any, @Body() dto: any) { return this.storesService.createCategory(req.tenantId, dto); }

  @Get('items')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF', 'FACULTY')
  listItems(@Req() req: any, @Query() query: any) { return this.storesService.listItems(req.tenantId, query); }

  @Post('items')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  createItem(@Req() req: any, @Body() dto: any) { return this.storesService.createItem(req.tenantId, dto); }

  @Get('vendors')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  listVendors(@Req() req: any) { return this.storesService.listVendors(req.tenantId); }

  @Post('vendors')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  createVendor(@Req() req: any, @Body() dto: any) { return this.storesService.createVendor(req.tenantId, dto); }

  @Get('locations')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF', 'FACULTY')
  listStores(@Req() req: any) { return this.storesService.listStores(req.tenantId); }

  @Post('locations')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  createStore(@Req() req: any, @Body() dto: any) { return this.storesService.createStore(req.tenantId, dto); }

  @Get('indents')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF', 'FACULTY')
  listIndents(@Req() req: any, @Query() query: any) { return this.storesService.listIndents(req.tenantId, query, req.user); }

  @Post('indents')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF', 'FACULTY')
  createIndent(@Req() req: any, @Body() dto: any) { return this.storesService.createIndent(req.tenantId, dto, req.user); }

  @Post('indents/:id/approve')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF', 'FACULTY')
  approveIndent(@Req() req: any, @Param('id') id: string) { return this.storesService.decideIndent(req.tenantId, id, 'APPROVED', req.user); }

  @Post('indents/:id/reject')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF', 'FACULTY')
  rejectIndent(@Req() req: any, @Param('id') id: string) { return this.storesService.decideIndent(req.tenantId, id, 'REJECTED', req.user); }

  @Get('purchase-orders')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  listPOs(@Req() req: any, @Query() query: any) { return this.storesService.listPOs(req.tenantId, query); }

  @Post('purchase-orders')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  createPO(@Req() req: any, @Body() dto: any) { return this.storesService.createPO(req.tenantId, dto); }

  @Post('purchase-orders/:id/approve')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  approvePO(@Req() req: any, @Param('id') id: string) { return this.storesService.approvePO(req.tenantId, id, req.user); }

  @Post('purchase-orders/:id/cancel')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  cancelPO(@Req() req: any, @Param('id') id: string) { return this.storesService.cancelPO(req.tenantId, id); }

  @Get('grns')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  listGRNs(@Req() req: any, @Query() query: any) { return this.storesService.listGRNs(req.tenantId, query); }

  @Post('grns')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  createGRN(@Req() req: any, @Body() dto: any) { return this.storesService.createGRN(req.tenantId, dto, req.user); }

  @Post('grns/:id/payable-voucher')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  createPayableVoucher(@Req() req: any, @Param('id') id: string, @Body() dto: any) {
    return this.storesService.createPayableVoucher(req.tenantId, id, dto);
  }

  @Get('stock')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  getStockBalances(@Req() req: any, @Query() query: any) { return this.storesService.getStockBalances(req.tenantId, query); }

  @Get('stock/ledger')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  getStockLedger(@Req() req: any, @Query('storeId') storeId: string, @Query('itemId') itemId: string) {
    return this.storesService.getStockLedger(req.tenantId, storeId, itemId);
  }

  @Get('issues')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  listIssues(@Req() req: any, @Query() query: any) { return this.storesService.listIssues(req.tenantId, query); }

  @Post('issues')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  createIssue(@Req() req: any, @Body() dto: any) { return this.storesService.createIssue(req.tenantId, dto, req.user); }

  @Get('assets')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  listAssets(@Req() req: any, @Query() query: any) { return this.storesService.listAssets(req.tenantId, query); }

  @Patch('assets/:id')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  updateAsset(@Req() req: any, @Param('id') id: string, @Body() dto: any) { return this.storesService.updateAsset(req.tenantId, id, dto); }

  @Post('assets/:id/transfer')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  transferAsset(@Req() req: any, @Param('id') id: string, @Body() dto: any) {
    return this.storesService.transferAsset(req.tenantId, id, dto, req.user);
  }

  @Post('assets/:id/maintenance')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  addMaintenance(@Req() req: any, @Param('id') id: string, @Body() dto: any) {
    return this.storesService.addMaintenance(req.tenantId, id, dto);
  }

  @Post('assets/:id/dispose')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  disposeAsset(@Req() req: any, @Param('id') id: string, @Body() dto: any) {
    return this.storesService.disposeAsset(req.tenantId, id, dto);
  }

  @Get('assets/depreciation')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  getDepreciation(@Req() req: any, @Query('financialYear') fy?: string) {
    return this.storesService.getDepreciationReport(req.tenantId, fy);
  }

  @Get('assets/depreciation/export')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  exportDepreciation(@Req() req: any, @Query('financialYear') fy: string, @Query('format') format: string, @Res() res: any) {
    return this.storesService.exportDepreciation(req.tenantId, fy, format, res);
  }
}
