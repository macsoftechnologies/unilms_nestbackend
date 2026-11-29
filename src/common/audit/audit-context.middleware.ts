import { Injectable, NestMiddleware } from '@nestjs/common';
import { Request, Response, NextFunction } from 'express';
import { auditContextStorage, AuditRequestContext, extractClientIp } from './audit-context';

@Injectable()
export class AuditContextMiddleware implements NestMiddleware {
  use(req: Request, _res: Response, next: NextFunction) {
    const ctx: AuditRequestContext = {
      ipAddress: extractClientIp(req),
      userAgent: typeof req.headers['user-agent'] === 'string'
        ? req.headers['user-agent'].slice(0, 500)
        : undefined,
    };

    auditContextStorage.run(ctx, () => next());
  }
}
