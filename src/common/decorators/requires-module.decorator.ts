import { SetMetadata } from '@nestjs/common';

export type PlanModule = 'lms' | 'cms' | 'obe';
export const REQUIRES_MODULE_KEY = 'requiresModule';

/**
 * Marks a controller/route as belonging to a subscription module.
 * ModuleAccessGuard blocks the request (403 MODULE_DISABLED) when the
 * institution's plan/tenant has that module switched off.
 */
export const RequiresModule = (module: PlanModule) => SetMetadata(REQUIRES_MODULE_KEY, module);
