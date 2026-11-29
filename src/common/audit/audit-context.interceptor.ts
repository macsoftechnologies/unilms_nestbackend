import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { getAuditContext, extractClientIp } from './audit-context';

@Injectable()
export class AuditContextInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const req = context.switchToHttp().getRequest();
    const store = getAuditContext();

    if (store && req) {
      const user = req.user;
      if (user) {
        store.performedBy =
          user.email ||
          user.name ||
          (user.userId ? `user:${user.userId}` : undefined);
        store.userId = user.userId || user.sub || user.id;
      }
      store.tenantId = req.tenantId || req.tenant?.id || user?.tenantId || store.tenantId;
      if (!store.ipAddress) store.ipAddress = extractClientIp(req);
    }

    return next.handle();
  }
}
