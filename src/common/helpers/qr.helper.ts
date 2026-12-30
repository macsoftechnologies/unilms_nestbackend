import { createHmac, timingSafeEqual } from 'crypto';
import * as QRCode from 'qrcode';

/**
 * Generates an SVG QR code string on our own server (no external qrserver.com calls).
 */
export async function generateQrSvg(payload: string, size = 140): Promise<string> {
  return QRCode.toString(payload, {
    type: 'svg',
    width: size,
    margin: 1,
    color: { dark: '#111827', light: '#FFFFFF' },
  });
}

export async function generateQrDataUri(payload: string, size = 140): Promise<string> {
  const svg = await generateQrSvg(payload, size);
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}


/**
 * Signed verification tokens for printed documents that have no stored token of their own
 * (hall tickets, fee receipts). Format: <kind>.<id parts joined by '.'>.<signature>.
 * Only ids go in the token; the verification page looks the record up on our server.
 */
function docSecret(): string {
  return process.env.DOC_VERIFY_SECRET || process.env.JWT_SECRET || 'unilms-doc-verify';
}

function docSignature(body: string): string {
  return createHmac('sha256', docSecret()).update(body).digest('hex').slice(0, 24);
}

export function signDocToken(kind: string, parts: string[]): string {
  const body = [kind, ...parts].join('.');
  return `${body}.${docSignature(body)}`;
}

export function parseDocToken(token: string): { kind: string; parts: string[] } | null {
  const segs = String(token || '').trim().split('.');
  if (segs.length < 3) return null;
  const sig = segs.pop() as string;
  const body = segs.join('.');
  const expected = docSignature(body);
  if (sig.length !== expected.length) return null;
  if (!timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  return { kind: segs[0], parts: segs.slice(1) };
}

/** Verification URL + QR (SVG data URI) for a signed document token. */
export async function docQr(kind: string, parts: string[], size = 110): Promise<{ verifyUrl: string; qrDataUri: string }> {
  const token = signDocToken(kind, parts);
  const verifyUrl = `${process.env.FRONTEND_URL || ''}/verify/${token}`;
  return { verifyUrl, qrDataUri: await generateQrDataUri(verifyUrl, size) };
}
