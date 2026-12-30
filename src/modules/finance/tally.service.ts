import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../../common/audit/audit.service';
import { formatDateDDMMYYYY } from '../../common/helpers/export.helper';

function escapeXml(str: string): string {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function toTallyDate(d: Date): string {
  const ist = new Date(d.getTime() + 330 * 60 * 1000);
  return ist.toISOString().slice(0, 10).replace(/-/g, '');
}

@Injectable()
export class TallyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  async getMappings(tenantId: string) {
    const [feeTypes, accountHeads, bankAccounts, saved] = await Promise.all([
      this.prisma.feeType.findMany({ where: { tenantId }, orderBy: { name: 'asc' }, select: { id: true, name: true, code: true } }),
      this.prisma.accountHead.findMany({ where: { tenantId }, orderBy: { code: 'asc' }, select: { id: true, code: true, name: true, type: true } }),
      this.prisma.bankAccount.findMany({ where: { tenantId }, orderBy: { accountName: 'asc' }, select: { id: true, accountName: true, accountType: true, accountNumber: true } }),
      this.prisma.tallyLedgerMapping.findMany({ where: { tenantId } }),
    ]);

    const mapByKey = new Map<string, string>();
    for (const m of saved) {
      mapByKey.set(`${m.sourceType}:${m.sourceId || 'SINGLETON'}`, m.tallyLedgerName);
    }

    return {
      feeHeads: feeTypes.map((f) => ({
        sourceType: 'FEE_HEAD',
        sourceId: f.id,
        label: f.code ? `${f.name} (${f.code})` : f.name,
        tallyLedgerName: mapByKey.get(`FEE_HEAD:${f.id}`) || '',
      })),
      accountHeads: accountHeads.map((a) => ({
        sourceType: 'ACCOUNT_HEAD',
        sourceId: a.id,
        label: `${a.code} — ${a.name} (${a.type})`,
        tallyLedgerName: mapByKey.get(`ACCOUNT_HEAD:${a.id}`) || '',
      })),
      bankAccounts: bankAccounts.map((b) => ({
        sourceType: 'BANK_ACCOUNT',
        sourceId: b.id,
        label: `${b.accountName} (${b.accountType} • ${b.accountNumber})`,
        tallyLedgerName: mapByKey.get(`BANK_ACCOUNT:${b.id}`) || '',
      })),
      systemLedgers: [
        {
          sourceType: 'CASH',
          sourceId: null,
          label: 'Cash-in-Hand (for cash receipts/payments without a specific bank account)',
          tallyLedgerName: mapByKey.get('CASH:SINGLETON') || '',
        },
        {
          sourceType: 'FEE_RECEIPT_BANK',
          sourceId: null,
          label: 'Bank Ledger for Fee Receipts (used for non-cash student fee payments)',
          tallyLedgerName: mapByKey.get('FEE_RECEIPT_BANK:SINGLETON') || '',
        },
        {
          sourceType: 'SUNDRY_CREDITORS',
          sourceId: null,
          label: 'Sundry Creditors (credit side for GRN / Purchase Journal payables)',
          tallyLedgerName: mapByKey.get('SUNDRY_CREDITORS:SINGLETON') || '',
        },
        {
          sourceType: 'STUDENT_DEBTORS',
          sourceId: null,
          label: 'Student Debtors / General Tuition Fees (fallback when invoice has no fee head)',
          tallyLedgerName: mapByKey.get('STUDENT_DEBTORS:SINGLETON') || '',
        },
      ],
    };
  }

  async saveMappings(tenantId: string, items: { sourceType: string; sourceId?: string | null; tallyLedgerName: string }[]) {
    if (!Array.isArray(items)) throw new BadRequestException('Mappings must be an array.');

    await this.prisma.$transaction(async (tx) => {
      for (const item of items) {
        const sourceType = String(item.sourceType || '').trim().toUpperCase();
        const sourceId = item.sourceId ? String(item.sourceId).trim() : null;
        const ledger = String(item.tallyLedgerName || '').trim();
        if (!sourceType) continue;

        const existing = await tx.tallyLedgerMapping.findFirst({
          where: { tenantId, sourceType, sourceId: sourceId ?? null },
        });
        if (!ledger) {
          if (existing) await tx.tallyLedgerMapping.delete({ where: { id: existing.id } });
          continue;
        }
        if (existing) {
          await tx.tallyLedgerMapping.update({ where: { id: existing.id }, data: { tallyLedgerName: ledger } });
        } else {
          await tx.tallyLedgerMapping.create({
            data: { tenantId, sourceType, sourceId, tallyLedgerName: ledger },
          });
        }
      }
    });

    return this.getMappings(tenantId);
  }

  async exportTallyXml(
    tenantId: string,
    dto: { from: string; to: string; includeAlreadyExported?: boolean },
    userId: string | null,
  ) {
    if (!dto?.from || !dto?.to) throw new BadRequestException('from and to dates (YYYY-MM-DD) are required.');
    const fromDb = new Date(`${dto.from}T00:00:00Z`);
    const toDb = new Date(`${dto.to}T00:00:00Z`);
    if (Number.isNaN(fromDb.getTime()) || Number.isNaN(toDb.getTime()) || fromDb > toDb) {
      throw new BadRequestException('Invalid date range.');
    }

    const fromStart = new Date(fromDb.getTime() - 330 * 60 * 1000);
    const toEnd = new Date(toDb.getTime() + 86399999 - 330 * 60 * 1000);

    const [feePayments, finTxns, mappings, alreadyExported, feeTypes, bankAccounts, accountHeads] = await Promise.all([
      this.prisma.feePayment.findMany({
        where: { tenantId, paidAt: { gte: fromStart, lte: toEnd } },
        include: {
          invoice: {
            include: {
              student: { select: { firstName: true, lastName: true, rollNumber: true } },
            },
          },
        },
        orderBy: { paidAt: 'asc' },
      }),
      this.prisma.financialTransaction.findMany({
        where: { tenantId, status: 'POSTED', transactionDate: { gte: fromDb, lte: toDb } },
        include: { accountHead: true, bankAccount: true },
        orderBy: { transactionDate: 'asc' },
      }),
      this.prisma.tallyLedgerMapping.findMany({ where: { tenantId } }),
      this.prisma.tallyExportedVoucher.findMany({ where: { tenantId } }),
      this.prisma.feeType.findMany({ where: { tenantId }, select: { id: true, name: true } }),
      this.prisma.bankAccount.findMany({ where: { tenantId }, select: { id: true, accountName: true, accountType: true } }),
      this.prisma.accountHead.findMany({ where: { tenantId }, select: { id: true, name: true, code: true } }),
    ]);

    const mapByKey = new Map<string, string>();
    for (const m of mappings) mapByKey.set(`${m.sourceType}:${m.sourceId || 'SINGLETON'}`, m.tallyLedgerName);

    const exportedSet = new Set(alreadyExported.map((e) => `${e.sourceKind}:${e.sourceId}`));
    const includeExported = Boolean(dto.includeAlreadyExported);

    const activePayments = includeExported ? feePayments : feePayments.filter((p) => !exportedSet.has(`FEE_PAYMENT:${p.id}`));
    const activeTxns = includeExported ? finTxns : finTxns.filter((t) => !exportedSet.has(`FIN_TXN:${t.id}`));

    const defaultBank = bankAccounts.find((b) => String(b.accountType).toLowerCase() !== 'cash') || bankAccounts[0] || null;
    const missingMap = new Map<string, { sourceType: string; sourceId: string | null; label: string }>();
    const addMissing = (sourceType: string, sourceId: string | null, label: string) => {
      const k = `${sourceType}:${sourceId || 'SINGLETON'}`;
      if (!missingMap.has(k)) missingMap.set(k, { sourceType, sourceId, label });
    };

    const vouchersXml: string[] = [];
    const exportedRows: { sourceKind: string; sourceId: string }[] = [];

    for (const p of activePayments) {
      const amt = Number(p.amountPaid || 0);
      if (amt <= 0) continue;

      const isCash = String(p.paymentMode || '').toLowerCase() === 'cash';
      let drLedger = '';
      if (isCash) {
        drLedger = mapByKey.get('CASH:SINGLETON') || '';
        if (!drLedger) addMissing('CASH', null, 'Cash-in-Hand');
      } else {
        drLedger = mapByKey.get('FEE_RECEIPT_BANK:SINGLETON') || (defaultBank ? mapByKey.get(`BANK_ACCOUNT:${defaultBank.id}`) || '' : '');
        if (!drLedger) addMissing('FEE_RECEIPT_BANK', null, 'Bank Ledger for Fee Receipts');
      }

      const invTitle = String(p.invoice?.title || '').toLowerCase();
      const matchedFeeType = feeTypes.find((ft) => invTitle.includes(ft.name.toLowerCase()));
      let crLedger = '';
      if (matchedFeeType) {
        crLedger = mapByKey.get(`FEE_HEAD:${matchedFeeType.id}`) || '';
        if (!crLedger) addMissing('FEE_HEAD', matchedFeeType.id, matchedFeeType.name);
      } else {
        crLedger = mapByKey.get('STUDENT_DEBTORS:SINGLETON') || '';
        if (!crLedger) addMissing('STUDENT_DEBTORS', null, 'Student Debtors / General Tuition Fees');
      }

      if (!drLedger || !crLedger) continue;

      const st = p.invoice?.student;
      const stName = st ? `${st.firstName} ${st.lastName || ''}`.trim() : 'Student';
      const narration = `Receipt ${p.receiptNumber} - ${stName} (${st?.rollNumber || '-'})`;

      vouchersXml.push(this.buildVoucherXml({
        voucherType: 'Receipt',
        date: toTallyDate(p.paidAt),
        voucherNumber: p.receiptNumber,
        narration,
        entries: [
          { ledger: drLedger, amount: -amt, isDeemedPositive: true },
          { ledger: crLedger, amount: amt, isDeemedPositive: false },
        ],
      }));
      exportedRows.push({ sourceKind: 'FEE_PAYMENT', sourceId: p.id });
    }

    for (const tx of activeTxns) {
      const amt = Number(tx.amount || 0);
      if (amt <= 0) continue;

      let headLedger = '';
      if (tx.headId) {
        headLedger = mapByKey.get(`ACCOUNT_HEAD:${tx.headId}`) || '';
        if (!headLedger) {
          const h = accountHeads.find((x) => x.id === tx.headId);
          addMissing('ACCOUNT_HEAD', tx.headId, h ? `${h.code} — ${h.name}` : tx.headId);
        }
      } else {
        headLedger = mapByKey.get('STUDENT_DEBTORS:SINGLETON') || '';
        if (!headLedger) addMissing('STUDENT_DEBTORS', null, 'Student Debtors / Default Head');
      }

      let bankLedger = '';
      const isJournal = String(tx.voucherType || '').toLowerCase() === 'journal';
      if (tx.bankAccountId) {
        bankLedger = mapByKey.get(`BANK_ACCOUNT:${tx.bankAccountId}`) || '';
        if (!bankLedger) {
          const b = bankAccounts.find((x) => x.id === tx.bankAccountId);
          addMissing('BANK_ACCOUNT', tx.bankAccountId, b ? b.accountName : tx.bankAccountId);
        }
      } else if (isJournal) {
        bankLedger = mapByKey.get('SUNDRY_CREDITORS:SINGLETON') || '';
        if (!bankLedger) addMissing('SUNDRY_CREDITORS', null, 'Sundry Creditors');
      } else {
        bankLedger = mapByKey.get('CASH:SINGLETON') || '';
        if (!bankLedger) addMissing('CASH', null, 'Cash-in-Hand');
      }

      if (!headLedger || !bankLedger) continue;

      const isCredit = String(tx.transactionType || '').toLowerCase().includes('credit');
      const drLedger = isCredit ? bankLedger : headLedger;
      const crLedger = isCredit ? headLedger : bankLedger;
      const narration = [tx.voucherNumber, tx.partyName, tx.referenceNo, tx.description].filter(Boolean).join(' | ');

      vouchersXml.push(this.buildVoucherXml({
        voucherType: tx.voucherType || 'Payment',
        date: toTallyDate(tx.transactionDate),
        voucherNumber: tx.voucherNumber,
        narration,
        entries: [
          { ledger: drLedger, amount: -amt, isDeemedPositive: true },
          { ledger: crLedger, amount: amt, isDeemedPositive: false },
        ],
      }));
      exportedRows.push({ sourceKind: 'FIN_TXN', sourceId: tx.id });
    }

    if (missingMap.size > 0) {
      throw new BadRequestException({
        message: 'Tally ledger mapping is missing for one or more used accounts. Map them first before exporting.',
        missing: Array.from(missingMap.values()),
      });
    }

    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<ENVELOPE>
  <HEADER>
    <TALLYREQUEST>Import Data</TALLYREQUEST>
  </HEADER>
  <BODY>
    <IMPORTDATA>
      <REQUESTDESC>
        <REPORTNAME>Vouchers</REPORTNAME>
      </REQUESTDESC>
      <REQUESTDATA>
${vouchersXml.join('\n')}
      </REQUESTDATA>
    </IMPORTDATA>
  </BODY>
</ENVELOPE>`;

    const batch = await this.prisma.$transaction(async (tx) => {
      const createdBatch = await tx.tallyExportBatch.create({
        data: {
          tenantId,
          fromDate: fromDb,
          toDate: toDb,
          voucherCount: exportedRows.length,
          xmlContent: xml,
          exportedBy: userId,
        },
      });
      if (exportedRows.length > 0) {
        await tx.tallyExportedVoucher.createMany({
          data: exportedRows.map((r) => ({
            batchId: createdBatch.id,
            tenantId,
            sourceKind: r.sourceKind,
            sourceId: r.sourceId,
          })),
          skipDuplicates: true,
        });
      }
      return createdBatch;
    });

    await this.auditService?.log({
      tenantId,
      module: 'Finance & Accounts',
      subModule: 'Tally Export',
      action: 'CREATE',
      recordId: batch.id,
      recordLabel: `Exported ${exportedRows.length} vouchers to Tally XML (${formatDateDDMMYYYY(fromDb)} – ${formatDateDDMMYYYY(toDb)})`,
    });

    return {
      batchId: batch.id,
      voucherCount: exportedRows.length,
      filename: `tally-vouchers-${dto.from}-to-${dto.to}.xml`,
      xml,
    };
  }

  private buildVoucherXml(v: {
    voucherType: string;
    date: string;
    voucherNumber: string;
    narration: string;
    entries: { ledger: string; amount: number; isDeemedPositive: boolean }[];
  }): string {
    const ledgerNodes = v.entries.map((e) => `          <ALLLEDGERENTRIES.LIST>
            <LEDGERNAME>${escapeXml(e.ledger)}</LEDGERNAME>
            <ISDEEMEDPOSITIVE>${e.isDeemedPositive ? 'Yes' : 'No'}</ISDEEMEDPOSITIVE>
            <AMOUNT>${e.amount.toFixed(2)}</AMOUNT>
          </ALLLEDGERENTRIES.LIST>`).join('\n');

    return `        <TALLYMESSAGE xmlns:UDF="TallyUDF">
          <VOUCHER VCHTYPE="${escapeXml(v.voucherType)}" ACTION="Create">
            <DATE>${v.date}</DATE>
            <VOUCHERTYPENAME>${escapeXml(v.voucherType)}</VOUCHERTYPENAME>
            <VOUCHERNUMBER>${escapeXml(v.voucherNumber)}</VOUCHERNUMBER>
            <NARRATION>${escapeXml(v.narration)}</NARRATION>
${ledgerNodes}
          </VOUCHER>
        </TALLYMESSAGE>`;
  }

  async listBatches(tenantId: string) {
    const batches = await this.prisma.tallyExportBatch.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
      select: { id: true, fromDate: true, toDate: true, voucherCount: true, createdAt: true },
      take: 50,
    });
    return batches.map((b) => ({
      id: b.id,
      fromDate: formatDateDDMMYYYY(b.fromDate),
      toDate: formatDateDDMMYYYY(b.toDate),
      voucherCount: b.voucherCount,
      createdAt: formatDateDDMMYYYY(b.createdAt),
    }));
  }

  async downloadBatch(tenantId: string, id: string, res: any) {
    const batch = await this.prisma.tallyExportBatch.findFirst({ where: { id, tenantId } });
    if (!batch || !batch.xmlContent) throw new NotFoundException('Tally export batch not found.');
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="tally-batch-${batch.id.slice(0, 8)}.xml"`);
    return res.send(batch.xmlContent);
  }
}
