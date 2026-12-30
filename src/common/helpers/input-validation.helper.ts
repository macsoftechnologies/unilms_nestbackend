import { BadRequestException } from '@nestjs/common';

/**
 * M6: small server-side checks so the API does not rely on the screen.
 * Each throws a 400 with a plain message instead of saving bad data or failing with a 500.
 */

/** Required text: trims, refuses blank, refuses longer than `max`. Returns the trimmed value. */
export function requireText(value: any, label: string, max = 255): string {
  const v = String(value ?? '').trim();
  if (!v) throw new BadRequestException(`${label} is required.`);
  if (v.length > max) throw new BadRequestException(`${label} must be at most ${max} characters.`);
  return v;
}

/** Optional text: blank becomes null; otherwise trimmed and length-checked. */
export function optionalText(value: any, label: string, max = 255): string | null {
  if (value === undefined || value === null) return null;
  const v = String(value).trim();
  if (!v) return null;
  if (v.length > max) throw new BadRequestException(`${label} must be at most ${max} characters.`);
  return v;
}

/** When a field is being updated (not undefined), apply the same required-text rule. */
export function requireTextIfPresent(value: any, label: string, max = 255): string | undefined {
  if (value === undefined) return undefined;
  return requireText(value, label, max);
}

/**
 * Indian mobile/landline style phone: digits with optional +, spaces, dashes and brackets,
 * 10 to 15 digits in total. Blank is allowed unless `required`.
 */
export function checkPhone(value: any, label = 'Phone number', required = false): string | null {
  const v = String(value ?? '').trim();
  if (!v) {
    if (required) throw new BadRequestException(`${label} is required.`);
    return null;
  }
  if (!/^[+]?[0-9\s\-()]+$/.test(v)) {
    throw new BadRequestException(`${label} may contain only digits, spaces, + and -.`);
  }
  const digits = v.replace(/\D/g, '');
  if (digits.length < 10 || digits.length > 15) {
    throw new BadRequestException(`${label} must have 10 to 15 digits.`);
  }
  return v;
}

/** Basic email shape check. Blank is allowed unless `required`. */
export function checkEmail(value: any, label = 'Email', required = false): string | null {
  const v = String(value ?? '').trim();
  if (!v) {
    if (required) throw new BadRequestException(`${label} is required.`);
    return null;
  }
  if (v.length > 255 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) {
    throw new BadRequestException(`${label} is not a valid email address.`);
  }
  return v;
}
