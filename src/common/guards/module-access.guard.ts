import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { PlanModule, REQUIRES_MODULE_KEY } from '../decorators/requires-module.decorator';

const MODULE_LABELS: Record<PlanModule, { flag: string; label: string }> = {
  lms: { flag: 'lmsEnabled', label: 'LMS (Learning Management)' },
  cms: { flag: 'cmsEnabled', label: 'CMS (Campus Management)' },
  obe: { flag: 'obeEnabled', label: 'OBE (Outcome Based Education)' },
};

/**
 * Enforces the institution's enabled modules (from its subscription) on the server,
 * so switched-off modules cannot be used by calling the API directly.
 * Runs after TenantBindingGuard, which loads `req.tenantAccess.tenant`.
 */
@Injectable()
export class ModuleAccessGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const required = this.reflector.getAllAndOverride<PlanModule>(REQUIRES_MODULE_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!required) return true;

    const req = context.switchToHttp().getRequest();
    const role = String(req.user?.role || '').toUpperCase().replace(/-/g, '_');
    if (role === 'SUPER_ADMIN') return true;

    const tenant = req.tenantAccess?.tenant || req.tenant;
    const meta = MODULE_LABELS[required];
    const blocked =
      required === 'lms'
        ? !tenant || !meta || tenant[meta.flag] !== true
        : Boolean(tenant && meta && tenant[meta.flag] === false);
    if (blocked) {
      throw new ForbiddenException({
        message: `The ${meta?.label || required} module is not included in your institution's plan.`,
        error: 'MODULE_NOT_IN_PLAN',
      });
    }
    return true;
  }
}
