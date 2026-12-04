import { CanActivate, ExecutionContext, ForbiddenException, Injectable, RequestMethod, UnauthorizedException } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { ROLES_KEY } from '../decorators/roles.decorator';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { AccessService } from '../access/access.service';
import { READ_ALL_PERMISSION, ROUTE_PERMISSIONS, RouteRequirement } from '../access/route-permissions';
import { PERMISSION_CATALOG } from '../access/permission-catalog';

/** Routes a user may still call while they must change their password. */
const ALLOWED_WHILE_PASSWORD_CHANGE_PENDING = new Set([
  'POST auth/change-password',
  'GET auth/me/access',
  'GET auth/permission-catalog',
  'GET tenants/subscription',
]);

const PERMISSION_LABELS = new Map(PERMISSION_CATALOG.flatMap((m) => m.permissions.map((p) => [p.id, `${m.label}: ${p.label}`] as [string, string])));

function trimSlashes(s: any): string {
  const v = Array.isArray(s) ? s[0] : s;
  return String(v ?? '').replace(/^\/+|\/+$/g, '');
}

/** "GET academics/departments" for the route being called, as written in the controllers. */
export function routeKey(context: ExecutionContext): string {
  const ctrlPath = trimSlashes(Reflect.getMetadata(PATH_METADATA, context.getClass()));
  const handlerPath = trimSlashes(Reflect.getMetadata(PATH_METADATA, context.getHandler()));
  const method = Reflect.getMetadata(METHOD_METADATA, context.getHandler());
  const verb = typeof method === 'number' ? RequestMethod[method] : String(method || 'GET');
  return `${verb} ${[ctrlPath, handlerPath].filter(Boolean).join('/')}`;
}

function normalizeRole(r: any): string {
  const v = String(r || '').toUpperCase().replace(/-/g, '_');
  return v === 'ADMIN' ? 'CAMPUS_ADMIN' : v;
}

/**
 * Who may call each API.
 *
 *  - Super Admin: everything. Platform-only routes (@Roles('SUPER_ADMIN') alone): nobody else.
 *  - Institution administrators (primary admin account or the Admin access group): everything
 *    inside their own institution.
 *  - Staff and faculty: what their access groups' permissions allow (ROUTE_PERMISSIONS).
 *    Faculty also keep their own teaching routes (those listing 'FACULTY' in @Roles).
 *    When a permission is what lets a staff member in, the request is handled with the
 *    administrator's view of the data ("acting as admin" for that route only).
 *  - Students and parents: only routes that list their role, or that list no role at all;
 *    each of those routes limits them to their own records.
 *
 * Access is read from the database (cached 30 s), not from the login token, so removing a
 * permission or deactivating an account takes effect within seconds.
 */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly access: AccessService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [context.getHandler(), context.getClass()]);
    if (isPublic) return true;

    const requiredRoles = (this.reflector.getAllAndOverride<string[]>(ROLES_KEY, [context.getHandler(), context.getClass()]) || [])
      .map(normalizeRole);
    const req = context.switchToHttp().getRequest();
    const user = req.user;
    if (!user || !user.role) {
      throw new ForbiddenException('User authentication or role missing from session context.');
    }

    const tokenRole = normalizeRole(user.role);
    if (tokenRole === 'SUPER_ADMIN') return true;

    // Platform content creators (no college): only routes that list CREATOR, and only while active.
    if (tokenRole === 'CREATOR' && !user.tenantId) {
      if (!requiredRoles.includes('CREATOR')) {
        throw new ForbiddenException('Content creators can only use the creator studio.');
      }
      const active = await this.access.isCreatorActive(user.userId || user.id || user.sub);
      if (!active) throw new UnauthorizedException('Your creator account is not active.');
      user.baseRole = 'CREATOR';
      user.creatorId = user.userId || user.id || user.sub;
      return true;
    }

    if (requiredRoles.length > 0 && requiredRoles.every((r) => r === 'SUPER_ADMIN')) {
      throw new ForbiddenException('Access denied: this action is restricted to platform Super Administrators.');
    }

    const key = routeKey(context);
    const requirement: RouteRequirement | undefined = ROUTE_PERMISSIONS[key];

    // ---- Institution users: read the live account and its access groups.
    const ctx = await this.access.getContext(user.tenantId, user.userId || user.id || user.sub);
    if (!ctx) throw new UnauthorizedException('Your account no longer exists. Please sign in again.');
    const status = ctx.status.toLowerCase();
    if (['inactive', 'suspended', 'disabled', 'blocked', 'deleted'].includes(status)) {
      throw new UnauthorizedException('Your account has been deactivated. Contact your institution administrator.');
    }
    if (ctx.mustChangePassword && !ALLOWED_WHILE_PASSWORD_CHANGE_PENDING.has(key)) {
      throw new ForbiddenException({ message: 'Please change your password before continuing.', error: 'PASSWORD_CHANGE_REQUIRED' });
    }

    const dbRole = normalizeRole(ctx.role);
    user.baseRole = dbRole;
    user.isOrgAdmin = ctx.isOrgAdmin;
    user.permissions = Array.from(ctx.permissions);

    if (ctx.isOrgAdmin) {
      user.role = 'CAMPUS_ADMIN';
      return true;
    }

    // The token's role is only a hint: the database decides (a demoted admin is STAFF now).
    user.role = dbRole;

    if (dbRole === 'STUDENT' || dbRole === 'PARENT' || dbRole === 'CREATOR' || dbRole === 'SUPERVISOR') {
      if (requirement?.staffOnly) throw this.denied(requirement);
      if (requirement?.any?.length && !requirement?.self && requiredRoles.length === 0) {
        throw this.denied(requirement, requiredRoles);
      }
      if (requiredRoles.length === 0 || requiredRoles.includes(dbRole)) return true;
      throw this.denied(requirement, requiredRoles);
    }

    // Faculty keep their own teaching routes (explicitly tagged with 'FACULTY') with their own scope.
    // Routes without @Roles('FACULTY') fall through to ROUTE_PERMISSIONS checks below.
    if (dbRole === 'FACULTY' && requiredRoles.includes('FACULTY')) {
      if (requirement?.any?.some((p) => ctx.permissions.has(p))) user.actingAsAdmin = true;
      return true;
    }

    // Reference data (departments, programs, ...) for every staff member.
    if (requirement?.ref) return true;

    if (requirement?.any?.length) {
      const isRead = req.method === 'GET';
      const granted =
        requirement.any.some((p) => ctx.permissions.has(p)) || (isRead && ctx.permissions.has(READ_ALL_PERMISSION));
      if (granted) {
        user.role = 'CAMPUS_ADMIN';
        user.actingAsAdmin = true;
        return true;
      }
    }

    // Self-service routes that limit staff to their own records (own leave, own payslips).
    if (requirement?.self && (requiredRoles.length === 0 || requiredRoles.includes(dbRole))) {
      return true;
    }

    // Routes with no role list and no entry in the table are generic signed-in routes.
    if (!requirement && requiredRoles.length === 0) return true;

    throw this.denied(requirement, requiredRoles);
  }

  private denied(requirement?: RouteRequirement, requiredRoles?: string[]) {
    if (requirement?.any?.length) {
      const names = requirement.any.slice(0, 3).map((p) => PERMISSION_LABELS.get(p) || p);
      return new ForbiddenException({
        message: `You do not have access to this action. Ask your administrator for one of these permissions: ${names.join('; ')}${requirement.any.length > 3 ? '; ...' : ''}.`,
        error: 'PERMISSION_DENIED',
        requiredPermissions: requirement.any,
      });
    }
    return new ForbiddenException({
      message: `You do not have access to this action${requiredRoles?.length ? ` (allowed: ${requiredRoles.join(', ')})` : ''}.`,
      error: 'PERMISSION_DENIED',
    });
  }
}
