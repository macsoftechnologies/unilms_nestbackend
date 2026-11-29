import { AsyncLocalStorage } from 'async_hooks';

export interface AuditRequestContext {
  performedBy?: string;
  userId?: string;
  tenantId?: string;
  ipAddress?: string;
  userAgent?: string;
}

export const auditContextStorage = new AsyncLocalStorage<AuditRequestContext>();

export function getAuditContext(): AuditRequestContext | undefined {
  return auditContextStorage.getStore();
}

export function extractClientIp(req: any): string | undefined {
  if (!req) return undefined;
  const fwd = req.headers?.['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0].trim().slice(0, 50);
  }
  const raw = req.ip || req.connection?.remoteAddress || req.socket?.remoteAddress;
  return typeof raw === 'string' ? raw.slice(0, 50) : undefined;
}
