/**
 * F07-01: a college can set its own receipt prefix (e.g. RCPT-ABC) in Fees -> Accounting Settings.
 * Stored as a platform setting so no table change is needed.
 */
export const receiptPrefixKey = (tenantId: string) => `${tenantId}:receipt_prefix`;

/** Letters, digits and dashes only, 2-20 characters, upper case. Returns '' for blank. */
export function cleanReceiptPrefix(raw: any): string {
  const v = String(raw ?? '').trim().toUpperCase().replace(/\s+/g, '-');
  if (!v) return '';
  if (!/^[A-Z0-9][A-Z0-9-]{1,19}$/.test(v)) {
    throw new Error('Receipt prefix may use letters, digits and dashes only (2 to 20 characters).');
  }
  return v.replace(/-+$/, '');
}

export async function getReceiptPrefix(prisma: any, tenantId: string): Promise<string> {
  try {
    const row = await prisma.platformSetting.findUnique({ where: { key: receiptPrefixKey(tenantId) } });
    const v = typeof row?.value === 'string' ? row.value : (row?.value as any)?.prefix;
    return v ? String(v) : '';
  } catch {
    return '';
  }
}

/** Receipt number: <college prefix or fallback>-<year>-<random>. */
export async function buildReceiptNumber(prisma: any, tenantId: string, fallbackPrefix: string, random: string): Promise<string> {
  const prefix = (await getReceiptPrefix(prisma, tenantId)) || fallbackPrefix;
  return `${prefix}-${new Date().getFullYear()}-${random}`;
}
