import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../../common/audit/audit.service';
import { formatDateDDMMYYYY, sendTabularExport } from '../../common/helpers/export.helper';
import { isPagedRequest, parsePaging, pagedResult } from '../../common/helpers/paging.helper';

function getCurrentFy(): string {
  const now = new Date();
  const ist = new Date(now.getTime() + 330 * 60 * 1000);
  const y = ist.getUTCFullYear();
  const m = ist.getUTCMonth() + 1;
  const startYear = m >= 4 ? y : y - 1;
  return `${startYear}-${String(startYear + 1).slice(-2)}`;
}

function parseFyBounds(fy?: string): { fy: string; fyStart: Date; fyEnd: Date } {
  const target = fy && /^\d{4}-\d{2}$/.test(fy) ? fy : getCurrentFy();
  const startYear = Number(target.slice(0, 4));
  return {
    fy: target,
    fyStart: new Date(Date.UTC(startYear, 3, 1)),
    fyEnd: new Date(Date.UTC(startYear + 1, 2, 31)),
  };
}

function monthsBetweenInclusive(a: Date, b: Date): number {
  if (a > b) return 0;
  const months = (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + (b.getUTCMonth() - a.getUTCMonth()) + 1;
  return Math.max(0, Math.min(12, months));
}

@Injectable()
export class StoresService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  private async nextDocNumber(tx: any, table: 'indent' | 'purchaseOrder' | 'goodsReceipt' | 'stockIssue', tenantId: string, prefixCode: string): Promise<string> {
    const fy = getCurrentFy();
    const prefix = `${prefixCode}/${fy}/`;
    const rows = await tx[table].findMany({
      where: { tenantId, number: { startsWith: prefix } },
      select: { number: true },
    });
    let maxSeq = 0;
    for (const r of rows) {
      const num = parseInt(String(r.number).slice(prefix.length), 10);
      if (Number.isFinite(num) && num > maxSeq) maxSeq = num;
    }
    return `${prefix}${String(maxSeq + 1).padStart(4, '0')}`;
  }

  // ================= CATEGORIES, ITEMS, VENDORS, STORES =================
  listCategories(tenantId: string) {
    return this.prisma.itemCategory.findMany({ where: { tenantId }, orderBy: { name: 'asc' } });
  }

  async createCategory(tenantId: string, dto: any) {
    if (!dto?.name) throw new BadRequestException('Category name is required.');
    const created = await this.prisma.itemCategory.create({
      data: {
        tenantId,
        name: String(dto.name).trim(),
        type: dto.type === 'ASSET' ? 'ASSET' : 'CONSUMABLE',
        defaultDepreciationMethod: dto.defaultDepreciationMethod === 'WDV' ? 'WDV' : 'SLM',
        defaultDepreciationRatePct: Number(dto.defaultDepreciationRatePct ?? 15),
        defaultUsefulLifeYears: Math.max(1, Number(dto.defaultUsefulLifeYears ?? 5)),
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Stores',
      subModule: 'Category',
      action: 'CREATE',
      recordId: created.id,
      newValue: { name: created.name, type: created.type },
    });
    return created;
  }

  async listItems(tenantId: string, query?: any) {
    const where: any = { tenantId };
    if (query?.search) {
      const s = String(query.search).trim();
      where.OR = [
        { code: { contains: s, mode: 'insensitive' } },
        { name: { contains: s, mode: 'insensitive' } },
      ];
    }
    if (isPagedRequest(query)) {
      const paging = parsePaging(query, ['name', 'code', 'createdAt'], 'name:asc');
      const [items, total] = await Promise.all([
        this.prisma.item.findMany({ where, include: { category: true }, skip: paging.skip, take: paging.take, orderBy: paging.orderBy }),
        this.prisma.item.count({ where }),
      ]);
      return pagedResult(items, total, paging.page, paging.pageSize);
    }
    return this.prisma.item.findMany({ where, include: { category: true }, orderBy: { name: 'asc' } });
  }

  async createItem(tenantId: string, dto: any) {
    if (!dto?.code || !dto?.name || !dto?.categoryId) {
      throw new BadRequestException('Item code, name, and categoryId are required.');
    }
    const created = await this.prisma.item.create({
      data: {
        tenantId,
        categoryId: dto.categoryId,
        code: String(dto.code).trim().toUpperCase(),
        name: String(dto.name).trim(),
        unit: String(dto.unit || 'Nos').trim(),
        reorderLevel: Number(dto.reorderLevel ?? 0),
        isActive: dto.isActive !== false,
      },
      include: { category: true },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Stores',
      subModule: 'Item',
      action: 'CREATE',
      recordId: created.id,
      newValue: { code: created.code, name: created.name, categoryId: created.categoryId },
    });
    return created;
  }

  listVendors(tenantId: string) {
    return this.prisma.vendor.findMany({ where: { tenantId }, orderBy: { name: 'asc' } });
  }

  async createVendor(tenantId: string, dto: any) {
    if (!dto?.name) throw new BadRequestException('Vendor name is required.');
    const created = await this.prisma.vendor.create({
      data: {
        tenantId,
        name: String(dto.name).trim(),
        gstin: dto.gstin || null,
        pan: dto.pan || null,
        phone: dto.phone || null,
        email: dto.email || null,
        address: dto.address || null,
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Stores',
      subModule: 'Vendor',
      action: 'CREATE',
      recordId: created.id,
      newValue: { name: created.name, gstin: created.gstin },
    });
    return created;
  }

  listStores(tenantId: string) {
    return this.prisma.store.findMany({ where: { tenantId }, orderBy: { name: 'asc' } });
  }

  async createStore(tenantId: string, dto: any) {
    if (!dto?.name) throw new BadRequestException('Store name is required.');
    const created = await this.prisma.store.create({
      data: {
        tenantId,
        name: String(dto.name).trim(),
        location: dto.location || null,
        inchargeStaffId: dto.inchargeStaffId || null,
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Stores',
      subModule: 'Store',
      action: 'CREATE',
      recordId: created.id,
      newValue: { name: created.name, location: created.location },
    });
    return created;
  }

  // ================= INDENTS =================
  async listIndents(tenantId: string, query?: any, user?: any) {
    const where: any = { tenantId };
    if (query?.status && query.status !== 'ALL') where.status = query.status;
    if (query?.search) where.number = { contains: String(query.search).trim(), mode: 'insensitive' };

    const role = String(user?.role || '').toUpperCase();
    const perms: string[] = Array.isArray(user?.permissions) ? user.permissions : [];
    if (role === 'FACULTY' && !perms.includes('stores_approve') && !perms.includes('stores_manage')) {
      const userId = user?.id || user?.userId || user?.sub;
      const staff = await this.prisma.staffProfile.findFirst({ where: { tenantId, userId }, select: { id: true, departmentId: true } });
      const hodDepts = staff
        ? await this.prisma.department.findMany({ where: { tenantId, headStaffId: staff.id }, select: { id: true } })
        : [];
      const deptIds = Array.from(new Set([...(staff?.departmentId ? [staff.departmentId] : []), ...hodDepts.map((d) => d.id)]));
      where.OR = [
        { requestedBy: userId },
        ...(deptIds.length > 0 ? [{ departmentId: { in: deptIds } }] : []),
      ];
    }

    const include = { lines: { include: { item: true } } };
    if (isPagedRequest(query)) {
      const paging = parsePaging(query, ['createdAt', 'number', 'status'], 'createdAt:desc');
      const [items, total] = await Promise.all([
        this.prisma.indent.findMany({ where, include, skip: paging.skip, take: paging.take, orderBy: paging.orderBy }),
        this.prisma.indent.count({ where }),
      ]);
      return pagedResult(items, total, paging.page, paging.pageSize);
    }
    return this.prisma.indent.findMany({ where, include, orderBy: { createdAt: 'desc' } });
  }

  async createIndent(tenantId: string, dto: any, user: any) {
    const lines = Array.isArray(dto?.lines) ? dto.lines.filter((l: any) => l.itemId && Number(l.qty) > 0) : [];
    if (lines.length === 0) throw new BadRequestException('At least one indent line with positive qty is required.');
    const userId = user?.id || user?.userId || user?.sub;

    return this.prisma.$transaction(async (tx) => {
      const number = await this.nextDocNumber(tx, 'indent', tenantId, 'IND');
      return tx.indent.create({
        data: {
          tenantId,
          number,
          departmentId: dto.departmentId || null,
          requestedBy: userId,
          status: 'SUBMITTED',
          remarks: dto.remarks || null,
          lines: {
            create: lines.map((l: any) => ({ itemId: l.itemId, qty: Number(l.qty), remarks: l.remarks || null })),
          },
        },
        include: { lines: { include: { item: true } } },
      });
    });
  }

  async decideIndent(tenantId: string, id: string, decision: 'APPROVED' | 'REJECTED', user: any) {
    const indent = await this.prisma.indent.findFirst({ where: { id, tenantId } });
    if (!indent) throw new NotFoundException('Indent not found.');
    if (!['DRAFT', 'SUBMITTED'].includes(indent.status)) {
      throw new BadRequestException(`Indent is already ${indent.status}.`);
    }
    const userId = user?.id || user?.userId || user?.sub;
    if (decision === 'APPROVED' && indent.requestedBy === userId) {
      throw new ForbiddenException('You cannot approve your own indent.');
    }
    const perms: string[] = Array.isArray(user?.permissions) ? user.permissions : [];
    const role = String(user?.role || '').toUpperCase();
    const isAdmin = role === 'SUPER_ADMIN' || role === 'CAMPUS_ADMIN' || perms.includes('stores_approve');
    if (!isAdmin) {
      // Only the department's designated HOD (headStaffId) can approve indents for their department
      const staff = await this.prisma.staffProfile.findFirst({ where: { tenantId, userId }, select: { id: true } });
      const hodDept = staff && indent.departmentId
        ? await this.prisma.department.findFirst({
            where: { id: indent.departmentId, tenantId, headStaffId: staff.id },
            select: { id: true },
          })
        : null;
      if (!hodDept) {
        throw new ForbiddenException('Only the department HOD or an authorized stores approver can approve/reject this indent.');
      }
    }

    const updated = await this.prisma.indent.update({
      where: { id },
      data: { status: decision, approvedBy: userId, approvedAt: new Date() },
      include: { lines: { include: { item: true } } },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Stores & Assets',
      subModule: 'Indents',
      action: decision === 'APPROVED' ? 'APPROVE' : 'UPDATE',
      recordId: id,
      recordLabel: `Indent ${indent.number} ${decision}`,
    });
    return updated;
  }

  // ================= PURCHASE ORDERS =================
  async listPOs(tenantId: string, query?: any) {
    const where: any = { tenantId };
    if (query?.status && query.status !== 'ALL') where.status = query.status;
    if (query?.search) where.number = { contains: String(query.search).trim(), mode: 'insensitive' };
    const include = { vendor: true, lines: { include: { item: true } } };
    if (isPagedRequest(query)) {
      const paging = parsePaging(query, ['orderDate', 'number', 'status', 'totalAmount'], 'createdAt:desc');
      const [items, total] = await Promise.all([
        this.prisma.purchaseOrder.findMany({ where, include, skip: paging.skip, take: paging.take, orderBy: paging.orderBy }),
        this.prisma.purchaseOrder.count({ where }),
      ]);
      return pagedResult(items, total, paging.page, paging.pageSize);
    }
    return this.prisma.purchaseOrder.findMany({ where, include, orderBy: { createdAt: 'desc' } });
  }

  async createPO(tenantId: string, dto: any) {
    if (!dto?.vendorId) throw new BadRequestException('Vendor is required.');
    if (dto?.indentId) {
      const ind = await this.prisma.indent.findFirst({ where: { id: dto.indentId, tenantId } });
      if (!ind) throw new NotFoundException('Linked indent not found.');
      if (ind.status !== 'APPROVED') {
        throw new BadRequestException(`PO can only be created from an APPROVED indent (current: ${ind.status}).`);
      }
    }
    const lines = Array.isArray(dto?.lines) ? dto.lines.filter((l: any) => l.itemId && Number(l.qty) > 0) : [];
    if (lines.length === 0) throw new BadRequestException('At least one PO line is required.');

    let totalAmount = 0;
    let taxAmount = 0;
    const computedLines = lines.map((l: any) => {
      const qty = Number(l.qty);
      const rate = Number(l.rate || 0);
      const taxPct = Number(l.taxPct || 0);
      const base = qty * rate;
      const tax = (base * taxPct) / 100;
      totalAmount += base + tax;
      taxAmount += tax;
      return { itemId: l.itemId, qty, rate, taxPct, amount: Number((base + tax).toFixed(2)) };
    });

    return this.prisma.$transaction(async (tx) => {
      const number = await this.nextDocNumber(tx, 'purchaseOrder', tenantId, 'PO');
      return tx.purchaseOrder.create({
        data: {
          tenantId,
          number,
          vendorId: dto.vendorId,
          indentId: dto.indentId || null,
          orderDate: dto.orderDate ? new Date(`${String(dto.orderDate).slice(0, 10)}T00:00:00Z`) : new Date(),
          status: 'DRAFT',
          totalAmount: Number(totalAmount.toFixed(2)),
          taxAmount: Number(taxAmount.toFixed(2)),
          lines: { create: computedLines },
        },
        include: { vendor: true, lines: { include: { item: true } } },
      });
    });
  }

  async approvePO(tenantId: string, id: string, user: any) {
    const po = await this.prisma.purchaseOrder.findFirst({ where: { id, tenantId } });
    if (!po) throw new NotFoundException('Purchase Order not found.');
    if (po.status !== 'DRAFT') throw new BadRequestException(`Only DRAFT POs can be approved (current: ${po.status}).`);
    const userId = user?.id || user?.userId || user?.sub || null;
    const updated = await this.prisma.purchaseOrder.update({
      where: { id },
      data: { status: 'APPROVED', approvedBy: userId },
      include: { vendor: true, lines: { include: { item: true } } },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Stores & Assets',
      subModule: 'Purchase Orders',
      action: 'APPROVE',
      recordId: id,
      recordLabel: `Approved PO ${po.number}`,
    });
    return updated;
  }

  async cancelPO(tenantId: string, id: string) {
    const po = await this.prisma.purchaseOrder.findFirst({ where: { id, tenantId } });
    if (!po) throw new NotFoundException('Purchase Order not found.');
    if (['RECEIVED', 'PARTLY_RECEIVED'].includes(po.status)) {
      throw new BadRequestException('Cannot cancel a PO that has already received goods.');
    }
    return this.prisma.purchaseOrder.update({ where: { id }, data: { status: 'CANCELLED' } });
  }

  // ================= GOODS RECEIPT (GRN) =================
  async listGRNs(tenantId: string, query?: any) {
    const where: any = { tenantId };
    if (query?.search) where.number = { contains: String(query.search).trim(), mode: 'insensitive' };
    const include = {
      po: { include: { vendor: true } },
      store: true,
      lines: { include: { item: true } },
    };
    if (isPagedRequest(query)) {
      const paging = parsePaging(query, ['receivedOn', 'number', 'createdAt'], 'createdAt:desc');
      const [items, total] = await Promise.all([
        this.prisma.goodsReceipt.findMany({ where, include, skip: paging.skip, take: paging.take, orderBy: paging.orderBy }),
        this.prisma.goodsReceipt.count({ where }),
      ]);
      return pagedResult(items, total, paging.page, paging.pageSize);
    }
    return this.prisma.goodsReceipt.findMany({ where, include, orderBy: { createdAt: 'desc' } });
  }

  async createGRN(tenantId: string, dto: any, user: any) {
    if (!dto?.poId || !dto?.storeId) throw new BadRequestException('poId and storeId are required.');
    const lines = Array.isArray(dto?.lines) ? dto.lines.filter((l: any) => l.poLineId && Number(l.qtyAccepted) > 0) : [];
    if (lines.length === 0) throw new BadRequestException('At least one GRN line with positive qtyAccepted is required.');

    const po = await this.prisma.purchaseOrder.findFirst({
      where: { id: dto.poId, tenantId },
      include: { lines: { include: { item: { include: { category: true } }, grnLines: true } } },
    });
    if (!po) throw new NotFoundException('Purchase Order not found.');
    if (!['APPROVED', 'PARTLY_RECEIVED'].includes(po.status)) {
      throw new BadRequestException(`GRN can only be created against an APPROVED or PARTLY_RECEIVED PO (current: ${po.status}).`);
    }

    const receivedOn = dto.receivedOn ? new Date(`${String(dto.receivedOn).slice(0, 10)}T00:00:00Z`) : new Date();
    const userId = user?.id || user?.userId || user?.sub || null;
    const fy = getCurrentFy();

    return this.prisma.$transaction(async (tx) => {
      const number = await this.nextDocNumber(tx, 'goodsReceipt', tenantId, 'GRN');
      const grn = await tx.goodsReceipt.create({
        data: {
          tenantId,
          number,
          poId: po.id,
          storeId: dto.storeId,
          receivedOn,
          invoiceNo: dto.invoiceNo || null,
          invoiceDate: dto.invoiceDate ? new Date(`${String(dto.invoiceDate).slice(0, 10)}T00:00:00Z`) : null,
          receivedBy: userId,
        },
      });

      const assetPrefix = `AST/${fy}/`;
      const existingAssets = await tx.asset.findMany({
        where: { tenantId, tag: { startsWith: assetPrefix } },
        select: { tag: true },
      });
      let assetSeq = 0;
      for (const a of existingAssets) {
        const n = parseInt(String(a.tag).slice(assetPrefix.length), 10);
        if (Number.isFinite(n) && n > assetSeq) assetSeq = n;
      }

      for (const l of lines) {
        const poLine = po.lines.find((p) => p.id === l.poLineId);
        if (!poLine) throw new BadRequestException(`Invalid poLineId ${l.poLineId}.`);

        const prevAccepted = poLine.grnLines.reduce((acc, g) => acc + Number(g.qtyAccepted), 0);
        const qtyAccepted = Number(l.qtyAccepted);
        const qtyReceived = Number(l.qtyReceived ?? qtyAccepted);
        if (prevAccepted + qtyAccepted > Number(poLine.qty) + 0.0001) {
          throw new BadRequestException(
            `Cannot receive more than ordered for ${poLine.item.name}: ordered ${poLine.qty}, already accepted ${prevAccepted}, trying ${qtyAccepted}.`,
          );
        }

        const rate = Number(poLine.rate);
        const grnLine = await tx.grnLine.create({
          data: {
            grnId: grn.id,
            poLineId: poLine.id,
            itemId: poLine.itemId,
            qtyReceived,
            qtyAccepted,
            rate,
          },
        });

        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${dto.storeId}:${poLine.itemId}`}))`;
        const latestLedger = await tx.stockLedger.findFirst({
          where: { tenantId, storeId: dto.storeId, itemId: poLine.itemId },
          orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
        });
        const prevBal = Number(latestLedger?.balanceQty || 0);
        await tx.stockLedger.create({
          data: {
            tenantId,
            storeId: dto.storeId,
            itemId: poLine.itemId,
            date: receivedOn,
            refType: 'GRN',
            refId: grn.id,
            qtyIn: qtyAccepted,
            qtyOut: 0,
            rate,
            balanceQty: prevBal + qtyAccepted,
          },
        });

        if (poLine.item.category?.type === 'ASSET') {
          const units = Math.floor(qtyAccepted);
          const cat = poLine.item.category;
          for (let u = 0; u < units; u++) {
            assetSeq++;
            const tag = `AST/${fy}/${String(assetSeq).padStart(4, '0')}`;
            await tx.asset.create({
              data: {
                tenantId,
                tag,
                itemId: poLine.itemId,
                description: poLine.item.name,
                grnLineId: grnLine.id,
                purchaseDate: receivedOn,
                cost: rate,
                depreciationMethod: cat.defaultDepreciationMethod || 'SLM',
                depreciationRatePct: Number(cat.defaultDepreciationRatePct ?? 15),
                usefulLifeYears: Number(cat.defaultUsefulLifeYears ?? 5),
                salvageValue: 0,
                status: 'IN_USE',
              },
            });
          }
        }
      }

      // Check whether all PO lines are now fully received
      const refreshedLines = await tx.poLine.findMany({
        where: { poId: po.id },
        include: { grnLines: true },
      });
      const allReceived = refreshedLines.every(
        (pl) => pl.grnLines.reduce((acc, g) => acc + Number(g.qtyAccepted), 0) >= Number(pl.qty) - 0.0001,
      );
      await tx.purchaseOrder.update({
        where: { id: po.id },
        data: { status: allReceived ? 'RECEIVED' : 'PARTLY_RECEIVED' },
      });

      return tx.goodsReceipt.findUnique({
        where: { id: grn.id },
        include: { po: { include: { vendor: true } }, store: true, lines: { include: { item: true } } },
      });
    });
  }

  async createPayableVoucher(tenantId: string, grnId: string, dto: any) {
    if (!dto?.headId) {
      throw new BadRequestException('Purchase or Asset Account Head (headId) is required to create a payable voucher.');
    }
    const grn = await this.prisma.goodsReceipt.findFirst({
      where: { id: grnId, tenantId },
      include: { po: { include: { vendor: true } }, lines: true },
    });
    if (!grn) throw new NotFoundException('GRN not found.');
    if (grn.payableVoucherId) {
      throw new BadRequestException('Payable voucher has already been created for this GRN.');
    }
    const total = grn.lines.reduce((acc, l) => acc + Number(l.qtyAccepted) * Number(l.rate), 0);
    if (total <= 0) throw new BadRequestException('GRN total amount is zero.');

    const fy = getCurrentFy();
    const prefix = `JV/${fy}/`;
    const existing = await this.prisma.financialTransaction.findMany({
      where: { tenantId, voucherNumber: { startsWith: prefix } },
      select: { voucherNumber: true },
    });
    let maxSeq = 0;
    for (const e of existing) {
      const n = parseInt(String(e.voucherNumber).slice(prefix.length), 10);
      if (Number.isFinite(n) && n > maxSeq) maxSeq = n;
    }
    const voucherNumber = `${prefix}${String(maxSeq + 1).padStart(4, '0')}`;

    const txn = await this.prisma.$transaction(async (tx) => {
      const created = await tx.financialTransaction.create({
        data: {
          tenantId,
          voucherNumber,
          transactionDate: grn.receivedOn,
          voucherType: 'Journal',
          transactionType: 'Debit',
          headId: dto?.headId || null,
          bankAccountId: dto?.bankAccountId || null,
          amount: Number(total.toFixed(2)),
          partyName: grn.po.vendor.name,
          referenceNo: grn.number,
          description: `Payable for ${grn.number} (PO ${grn.po.number}${grn.invoiceNo ? `, Inv ${grn.invoiceNo}` : ''})`,
          status: 'POSTED',
        },
      });
      await tx.goodsReceipt.update({
        where: { id: grn.id },
        data: { payableVoucherId: created.id },
      });
      return created;
    });

    await this.auditService?.log({
      tenantId,
      module: 'Stores & Assets',
      subModule: 'Payable Voucher',
      action: 'CREATE',
      recordId: txn.id,
      recordLabel: `Created payable voucher ${txn.voucherNumber} for ${grn.number}`,
    });

    return txn;
  }

  // ================= STOCK BALANCES & ISSUES =================
  async getStockBalances(tenantId: string, query?: { storeId?: string; lowStockOnly?: string }) {
    const items = await this.prisma.item.findMany({
      where: { tenantId, isActive: true },
      include: { category: true },
      orderBy: { name: 'asc' },
    });
    const stores = await this.prisma.store.findMany({
      where: { tenantId, ...(query?.storeId ? { id: query.storeId } : {}) },
      orderBy: { name: 'asc' },
    });

    const balances: any[] = [];
    for (const st of stores) {
      for (const it of items) {
        const latest = await this.prisma.stockLedger.findFirst({
          where: { tenantId, storeId: st.id, itemId: it.id },
          orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
        });
        const balanceQty = Number(latest?.balanceQty || 0);
        const reorderLevel = Number(it.reorderLevel || 0);
        const isLowStock = balanceQty <= reorderLevel;
        if (query?.lowStockOnly === 'true' && !isLowStock) continue;
        balances.push({
          storeId: st.id,
          storeName: st.name,
          itemId: it.id,
          itemCode: it.code,
          itemName: it.name,
          categoryName: it.category?.name || '',
          unit: it.unit,
          reorderLevel,
          balanceQty,
          isLowStock,
        });
      }
    }
    return balances;
  }

  async getStockLedger(tenantId: string, storeId: string, itemId: string) {
    const rows = await this.prisma.stockLedger.findMany({
      where: { tenantId, storeId, itemId },
      orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
    });
    return rows.map((r) => ({
      ...r,
      displayDate: formatDateDDMMYYYY(r.date),
      qtyIn: Number(r.qtyIn),
      qtyOut: Number(r.qtyOut),
      rate: Number(r.rate),
      balanceQty: Number(r.balanceQty),
    }));
  }

  async listIssues(tenantId: string, query?: any) {
    const where: any = { tenantId };
    const include = { store: true, lines: { include: { item: true } } };
    if (isPagedRequest(query)) {
      const paging = parsePaging(query, ['issuedOn', 'number', 'createdAt'], 'createdAt:desc');
      const [items, total] = await Promise.all([
        this.prisma.stockIssue.findMany({ where, include, skip: paging.skip, take: paging.take, orderBy: paging.orderBy }),
        this.prisma.stockIssue.count({ where }),
      ]);
      return pagedResult(items, total, paging.page, paging.pageSize);
    }
    return this.prisma.stockIssue.findMany({ where, include, orderBy: { createdAt: 'desc' } });
  }

  async createIssue(tenantId: string, dto: any, user: any) {
    if (!dto?.storeId) throw new BadRequestException('storeId is required.');
    const lines = Array.isArray(dto?.lines) ? dto.lines.filter((l: any) => l.itemId && Number(l.qty) > 0) : [];
    if (lines.length === 0) throw new BadRequestException('At least one issue line with positive qty is required.');
    const issuedOn = dto.issuedOn ? new Date(`${String(dto.issuedOn).slice(0, 10)}T00:00:00Z`) : new Date();
    const userId = user?.id || user?.userId || user?.sub || null;

    return this.prisma.$transaction(async (tx) => {
      const number = await this.nextDocNumber(tx, 'stockIssue', tenantId, 'ISS');
      const issue = await tx.stockIssue.create({
        data: {
          tenantId,
          number,
          storeId: dto.storeId,
          issuedToDepartmentId: dto.issuedToDepartmentId || null,
          issuedToStaffId: dto.issuedToStaffId || null,
          issuedOn,
          issuedBy: userId,
        },
      });

      for (const l of lines) {
        const qty = Number(l.qty);
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${dto.storeId}:${l.itemId}`}))`;
        const latest = await tx.stockLedger.findFirst({
          where: { tenantId, storeId: dto.storeId, itemId: l.itemId },
          orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
        });
        const bal = Number(latest?.balanceQty || 0);
        if (bal < qty) {
          const item = await tx.item.findUnique({ where: { id: l.itemId }, select: { name: true } });
          throw new BadRequestException(
            `Insufficient stock for ${item?.name || l.itemId}: available ${bal}, requested ${qty}. Balance cannot go negative.`,
          );
        }
        await tx.stockIssueLine.create({
          data: { issueId: issue.id, itemId: l.itemId, qty },
        });
        await tx.stockLedger.create({
          data: {
            tenantId,
            storeId: dto.storeId,
            itemId: l.itemId,
            date: issuedOn,
            refType: 'ISSUE',
            refId: issue.id,
            qtyIn: 0,
            qtyOut: qty,
            rate: Number(latest?.rate || 0),
            balanceQty: bal - qty,
          },
        });
      }

      return tx.stockIssue.findUnique({
        where: { id: issue.id },
        include: { store: true, lines: { include: { item: true } } },
      });
    });
  }

  // ================= ASSETS, TRANSFERS, MAINTENANCE & DEPRECIATION =================
  async listAssets(tenantId: string, query?: any) {
    const where: any = { tenantId };
    if (query?.status && query.status !== 'ALL') where.status = query.status;
    if (query?.search) {
      const s = String(query.search).trim();
      where.OR = [
        { tag: { contains: s, mode: 'insensitive' } },
        { description: { contains: s, mode: 'insensitive' } },
        { serialNo: { contains: s, mode: 'insensitive' } },
      ];
    }
    const include = { item: { include: { category: true } }, transfers: true, maintenances: true };
    if (isPagedRequest(query)) {
      const paging = parsePaging(query, ['tag', 'purchaseDate', 'cost', 'status'], 'createdAt:desc');
      const [items, total] = await Promise.all([
        this.prisma.asset.findMany({ where, include, skip: paging.skip, take: paging.take, orderBy: paging.orderBy }),
        this.prisma.asset.count({ where }),
      ]);
      return pagedResult(items, total, paging.page, paging.pageSize);
    }
    return this.prisma.asset.findMany({ where, include, orderBy: { createdAt: 'desc' } });
  }

  async updateAsset(tenantId: string, id: string, dto: any) {
    const existing = await this.prisma.asset.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Asset not found.');
    return this.prisma.asset.update({
      where: { id },
      data: {
        ...(dto.tag !== undefined ? { tag: String(dto.tag).trim() } : {}),
        ...(dto.description !== undefined ? { description: dto.description } : {}),
        ...(dto.serialNo !== undefined ? { serialNo: dto.serialNo } : {}),
        ...(dto.location !== undefined ? { location: dto.location } : {}),
        ...(dto.departmentId !== undefined ? { departmentId: dto.departmentId || null } : {}),
        ...(dto.custodianStaffId !== undefined ? { custodianStaffId: dto.custodianStaffId || null } : {}),
        ...(dto.depreciationMethod !== undefined ? { depreciationMethod: dto.depreciationMethod === 'WDV' ? 'WDV' : 'SLM' } : {}),
        ...(dto.depreciationRatePct !== undefined ? { depreciationRatePct: Number(dto.depreciationRatePct) } : {}),
        ...(dto.usefulLifeYears !== undefined ? { usefulLifeYears: Math.max(1, Number(dto.usefulLifeYears)) } : {}),
        ...(dto.salvageValue !== undefined ? { salvageValue: Number(dto.salvageValue) } : {}),
        ...(dto.status !== undefined ? { status: dto.status } : {}),
      },
    });
  }

  async transferAsset(tenantId: string, assetId: string, dto: any, user: any) {
    const asset = await this.prisma.asset.findFirst({ where: { id: assetId, tenantId } });
    if (!asset) throw new NotFoundException('Asset not found.');
    const userId = user?.id || user?.userId || user?.sub || null;
    const transferredOn = dto.transferredOn ? new Date(`${String(dto.transferredOn).slice(0, 10)}T00:00:00Z`) : new Date();

    return this.prisma.$transaction(async (tx) => {
      const tr = await tx.assetTransfer.create({
        data: {
          assetId,
          fromLocation: asset.location,
          toLocation: dto.toLocation || asset.location,
          fromCustodian: asset.custodianStaffId,
          toCustodian: dto.toCustodian || null,
          transferredOn,
          by: userId,
        },
      });
      await tx.asset.update({
        where: { id: assetId },
        data: {
          location: dto.toLocation ?? asset.location,
          custodianStaffId: dto.toCustodian ?? asset.custodianStaffId,
        },
      });
      return tr;
    });
  }

  async addMaintenance(tenantId: string, assetId: string, dto: any) {
    const asset = await this.prisma.asset.findFirst({ where: { id: assetId, tenantId } });
    if (!asset) throw new NotFoundException('Asset not found.');
    return this.prisma.assetMaintenance.create({
      data: {
        assetId,
        date: dto.date ? new Date(`${String(dto.date).slice(0, 10)}T00:00:00Z`) : new Date(),
        vendorId: dto.vendorId || null,
        cost: Number(dto.cost || 0),
        description: dto.description || null,
        nextDueOn: dto.nextDueOn ? new Date(`${String(dto.nextDueOn).slice(0, 10)}T00:00:00Z`) : null,
      },
    });
  }

  async disposeAsset(tenantId: string, id: string, dto: any) {
    const asset = await this.prisma.asset.findFirst({ where: { id, tenantId } });
    if (!asset) throw new NotFoundException('Asset not found.');
    return this.prisma.asset.update({
      where: { id },
      data: {
        status: 'DISPOSED',
        disposedOn: dto?.disposedOn ? new Date(`${String(dto.disposedOn).slice(0, 10)}T00:00:00Z`) : new Date(),
        disposalValue: dto?.disposalValue !== undefined ? Number(dto.disposalValue) : 0,
      },
    });
  }

  async getDepreciationReport(tenantId: string, fyParam?: string) {
    const { fy, fyStart, fyEnd } = parseFyBounds(fyParam);
    const assets = await this.prisma.asset.findMany({
      where: {
        tenantId,
        purchaseDate: { lte: fyEnd },
        OR: [{ disposedOn: null }, { disposedOn: { gte: fyStart } }],
      },
      include: { item: { include: { category: true } } },
      orderBy: { tag: 'asc' },
    });

    const rows = assets.map((a) => {
      const cost = Number(a.cost);
      const salvage = Number(a.salvageValue || 0);
      const life = Math.max(1, Number(a.usefulLifeYears || 5));
      const ratePct = Number(a.depreciationRatePct || 15);
      const method = String(a.depreciationMethod || 'SLM').toUpperCase();

      const activeStart = a.purchaseDate > fyStart ? a.purchaseDate : fyStart;
      const activeEnd = a.disposedOn && a.disposedOn < fyEnd ? a.disposedOn : fyEnd;
      const monthsInFy = monthsBetweenInclusive(activeStart, activeEnd);

      let openingValue = cost;
      let fyDepreciation = 0;

      if (method === 'SLM') {
        const annualDep = Math.max(0, (cost - salvage) / life);
        // Prior years depreciation before fyStart
        if (a.purchaseDate < fyStart) {
          const priorEnd = new Date(fyStart.getTime() - 86400000);
          const priorMonths = Math.max(
            0,
            (priorEnd.getUTCFullYear() - a.purchaseDate.getUTCFullYear()) * 12 +
              (priorEnd.getUTCMonth() - a.purchaseDate.getUTCMonth()) +
              1,
          );
          const priorDep = Math.min(cost - salvage, (annualDep * priorMonths) / 12);
          openingValue = Math.max(salvage, cost - priorDep);
        }
        fyDepreciation = Math.min(Math.max(0, openingValue - salvage), (annualDep * monthsInFy) / 12);
      } else {
        // WDV: roll forward year-by-year from purchase FY to target FY
        const purMonth = a.purchaseDate.getUTCMonth() + 1;
        const purFyStartYear = purMonth >= 4 ? a.purchaseDate.getUTCFullYear() : a.purchaseDate.getUTCFullYear() - 1;
        const targetFyStartYear = fyStart.getUTCFullYear();
        let wdv = cost;
        for (let yr = purFyStartYear; yr < targetFyStartYear; yr++) {
          const yStart = new Date(Date.UTC(yr, 3, 1));
          const yEnd = new Date(Date.UTC(yr + 1, 2, 31));
          const mStart = a.purchaseDate > yStart ? a.purchaseDate : yStart;
          const mCount = monthsBetweenInclusive(mStart, yEnd);
          const dep = Math.min(Math.max(0, wdv - salvage), (wdv * (ratePct / 100) * mCount) / 12);
          wdv = Math.max(salvage, wdv - dep);
        }
        openingValue = wdv;
        fyDepreciation = Math.min(Math.max(0, openingValue - salvage), (openingValue * (ratePct / 100) * monthsInFy) / 12);
      }

      const closingValue = Math.max(salvage, openingValue - fyDepreciation);
      return {
        id: a.id,
        tag: a.tag,
        description: a.description || a.item.name,
        categoryName: a.item.category?.name || 'Asset',
        purchaseDate: formatDateDDMMYYYY(a.purchaseDate),
        method,
        ratePct,
        usefulLifeYears: life,
        cost: Number(cost.toFixed(2)),
        openingValue: Number(openingValue.toFixed(2)),
        depreciation: Number(fyDepreciation.toFixed(2)),
        closingValue: Number(closingValue.toFixed(2)),
      };
    });

    return {
      financialYear: fy,
      rows,
      totals: {
        cost: Number(rows.reduce((s, r) => s + r.cost, 0).toFixed(2)),
        openingValue: Number(rows.reduce((s, r) => s + r.openingValue, 0).toFixed(2)),
        depreciation: Number(rows.reduce((s, r) => s + r.depreciation, 0).toFixed(2)),
        closingValue: Number(rows.reduce((s, r) => s + r.closingValue, 0).toFixed(2)),
      },
    };
  }

  async exportDepreciation(tenantId: string, fyParam: string | undefined, format: string | undefined, res: any) {
    const rep = await this.getDepreciationReport(tenantId, fyParam);
    return sendTabularExport(res, {
      format: format === 'csv' ? 'csv' : 'xlsx',
      filename: `depreciation-${rep.financialYear}`,
      sheetName: `FY ${rep.financialYear}`,
      columns: [
        { header: 'Asset Tag', value: (r) => r.tag },
        { header: 'Description', value: (r) => r.description },
        { header: 'Category', value: (r) => r.categoryName },
        { header: 'Purchase Date', value: (r) => r.purchaseDate },
        { header: 'Method', value: (r) => r.method },
        { header: 'Cost', value: (r) => r.cost },
        { header: 'Opening Value', value: (r) => r.openingValue },
        { header: 'Depreciation', value: (r) => r.depreciation },
        { header: 'Closing Value', value: (r) => r.closingValue },
      ],
      rows: rep.rows,
    });
  }
}
