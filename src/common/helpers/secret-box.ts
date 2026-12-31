import * as crypto from 'crypto';

/**
 * Encrypts small secrets (payment gateway keys, SMS API keys) before they are stored in settings.
 * Same scheme as the platform SMTP password: AES-256-GCM with a key derived from JWT_SECRET.
 */
function key(): Buffer {
  const secret = process.env.JWT_SECRET || 'unilms-default-smtp-key';
  return crypto.createHash('sha256').update(secret).digest();
}

export function encryptSecret(text: string): string {
  if (!text) return '';
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return `${iv.toString('hex')}:${cipher.getAuthTag().toString('hex')}:${enc.toString('hex')}`;
}

export function decryptSecret(payload: string | null | undefined): string {
  if (!payload || !payload.includes(':')) return '';
  try {
    const [ivHex, tagHex, dataHex] = payload.split(':');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(ivHex, 'hex'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    return Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]).toString('utf8');
  } catch {
    return '';
  }
}

/** "rzp_test_ABCD1234" → "rzp_test_••••1234"; empty → "". */
export function maskSecret(value: string | null | undefined, keepEnd = 4): string {
  const v = String(value || '');
  if (!v) return '';
  if (v.length <= keepEnd) return '••••';
  const prefixMatch = /^(rzp_(test|live)_)/.exec(v);
  const prefix = prefixMatch ? prefixMatch[1] : '';
  return `${prefix}••••${v.slice(-keepEnd)}`;
}

/** Constant-time comparison of two hex signatures. */
export function safeEqualHex(a: string, b: string): boolean {
  const x = Buffer.from(String(a || ''), 'utf8');
  const y = Buffer.from(String(b || ''), 'utf8');
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
