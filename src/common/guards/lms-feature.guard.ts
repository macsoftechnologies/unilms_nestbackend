import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { REQUIRES_LMS_FEATURE_KEY } from '../decorators/requires-lms-feature.decorator';
import { isLmsFeatureOn, LmsFeatureKey } from '../constants/lms-features';

/**
 * Enforces per-feature LMS switches configured on the tenant (`tenants.lmsFeatures`).
 * Runs after ModuleAccessGuard. Routes without @RequiresLmsFeature are untouched.
 */
@Injectable()
export class LmsFeatureGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const key = this.reflector.getAllAndOverride<LmsFeatureKey>(REQUIRES_LMS_FEATURE_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!key) return true;

    const req = context.switchToHttp().getRequest();
    const role = String(req.user?.role || '').toUpperCase().replace(/-/g, '_');
    if (role === 'SUPER_ADMIN') return true;

    const tenant = req.tenantAccess?.tenant || req.tenant;
    if (!isLmsFeatureOn(tenant, key)) {
      throw new ForbiddenException({
        message: 'This feature is not enabled for your institution.',
        error: 'LMS_FEATURE_OFF',
        feature: key,
      });
    }
    return true;
  }
}
