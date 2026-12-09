export async function generateTenantInvoiceNumber(prismaOrTx: any, tenantId: string): Promise<string> {
  const year = new Date().getUTCFullYear();
  const prefix = `INV-${year}-`;

  // Acquire per-tenant + year transaction advisory lock when inside a transaction to keep sequences strictly monotonic per tenant.
  try {
    await prismaOrTx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${tenantId}:${year}`}))`;
  } catch {
    // Non-fatal if driver/connection skips advisory lock
  }

  const latest = await prismaOrTx.studentInvoice.findFirst({
    where: {
      tenantId,
      invoiceNumber: { startsWith: prefix },
    },
    orderBy: { invoiceNumber: 'desc' },
    select: { invoiceNumber: true },
  });

  const rawSuffix = latest?.invoiceNumber ? String(latest.invoiceNumber).slice(prefix.length) : '';
  const lastSeq = parseInt(rawSuffix, 10);
  const nextSeq = Number.isFinite(lastSeq) && lastSeq >= 0 ? lastSeq + 1 : 1;

  return `${prefix}${String(nextSeq).padStart(6, '0')}`;
}
