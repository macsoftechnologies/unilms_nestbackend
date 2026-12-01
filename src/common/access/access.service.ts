import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { ALL_PERMISSION_IDS, sanitizePermissions } from './permission-catalog';
import {
  ADMIN_GROUP_NAME,
  CLASS_TEACHER_GROUP_NAME,
  FACULTY_GROUP_NAME,
  HOD_GROUP_NAME,
  STANDARD_ACCESS_GROUPS,
  seedStandardAccessGroups,
} from '../constants/standard-access-groups';

export interface AccessContext {
  userId: string;
  tenantId: string;
  role: string;
  status: string;
  isPrimaryAdmin: boolean;
  isOrgAdmin: boolean;
  permissions: Set<string>;
  groups: { id: string; name: string }[];
  mustChangePassword: boolean;
}

const CONTEXT_TTL_MS = 30_000;
const TEACHING_GROUP_NAMES = new Set(
  [FACULTY_GROUP_NAME, CLASS_TEACHER_GROUP_NAME, HOD_GROUP_NAME].map((n) => n.toLowerCase()),
);
const LEGACY_MIGRATION_MARKER = 'system:rbac_v2_migrated';

/** Old login rule: guess a starting group from the job title. Used only for accounts that had none. */
export function defaultGroupForDesignation(designation?: string | null, role?: string | null): string | null {
  const r = String(role || '').toUpperCase();
  if (r === 'FACULTY') return FACULTY_GROUP_NAME;
  if (r !== 'STAFF' && r !== 'CAMPUS_ADMIN') return null;
  const des = String(designation || '').toLowerCase();
  if (des.includes('hr')) return 'HR Operations Executive';
  if (/\bit\b/.test(des) || des.includes('system') || des.includes('network') || des.includes('helpdesk')) return 'IT Systems & User Security Desk';
  if (des.includes('account') || des.includes('fee') || des.includes('cashier')) return 'Accounts Officer / Fee Cashier';
  if (des.includes('admiss')) return 'Admissions Counselor';
  if (des.includes('exam')) return 'Examinations Assistant';
  if (des.includes('hostel') || des.includes('warden')) return 'Hostel Warden';
  if (des.includes('transport')) return 'Transport Supervisor';
  if (des.includes('librar')) return 'Librarian / Library Assistant';
  if (des.includes('placement')) return 'Training & Placement Officer (TPO)';
  return 'Front Office / Reception Desk';
}

/**
 * Who may do what inside an institution. Access comes only from the access groups a user
 * belongs to (plus the institution's primary administrator account). Results are cached for
 * 30 seconds, and dropped at once when a user's groups or a group's permissions change.
 */
@Injectable()
export class AccessService implements OnModuleInit {
  private readonly logger = new Logger('AccessService');
  private readonly cache = new Map<string, { at: number; ctx: AccessContext }>();

  constructor(private readonly prisma: PrismaService) {}

  /** Platform content creator account exists and is active. */
  async isCreatorActive(creatorId: string): Promise<boolean> {
    if (!creatorId) return false;
    const c = await this.prisma.contentCreator
      .findUnique({ where: { id: creatorId }, select: { status: true } })
      .catch(() => null);
    return Boolean(c && String(c.status).toLowerCase() === 'active');
  }

  async onModuleInit() {
    try {
      await this.migrateLegacyOnce();
    } catch (e: any) {
      this.logger.error(`Access-group data migration did not run: ${e?.message || e}. Run "npx prisma migrate deploy" and restart.`);
    }
  }

  // ---------------------------------------------------------------- cache

  invalidateUser(userId: string) {
    for (const key of this.cache.keys()) if (key.endsWith(`:${userId}`)) this.cache.delete(key);
  }

  invalidateTenant(tenantId: string) {
    for (const key of this.cache.keys()) if (key.startsWith(`${tenantId}:`)) this.cache.delete(key);
  }

  // ---------------------------------------------------------------- context

  async getContext(tenantId: string, userId: string): Promise<AccessContext | null> {
    if (!tenantId || !userId) return null;
    const key = `${tenantId}:${userId}`;
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < CONTEXT_TTL_MS) return hit.ctx;

    const user = await this.prisma.user.findFirst({
      where: { id: userId, tenantId },
      select: {
        id: true, role: true, email: true, status: true, mustChangePassword: true,
        tenant: { select: { adminEmail: true } },
        accessGroups: { select: { group: { select: { id: true, name: true, permissions: true, isAdminGroup: true } } } },
      },
    });
    if (!user) return null;

    const adminEmail = String(user.tenant?.adminEmail || '').trim().toLowerCase();
    const isPrimaryAdmin =
      Boolean(adminEmail) && String(user.email || '').trim().toLowerCase() === adminEmail && user.role === 'CAMPUS_ADMIN';
    const groups = user.accessGroups.map((m) => m.group);
    const isOrgAdmin = isPrimaryAdmin || groups.some((g) => g.isAdminGroup);
    // Teaching groups (Faculty, Class Teacher, HOD) describe a person's teaching role; their work runs
    // through the faculty routes, which are scoped to the person's own subjects, sections and department.
    // They never unlock admin (desk) screens. Only other groups — Exam Cell, Librarian, HR, … — do.
    const deskGroups = groups.filter((g) => !TEACHING_GROUP_NAMES.has(String(g.name || '').trim().toLowerCase()));
    const permissions = new Set<string>(isOrgAdmin ? ALL_PERMISSION_IDS : deskGroups.flatMap((g) => g.permissions || []));

    const ctx: AccessContext = {
      userId: user.id,
      tenantId,
      role: String(user.role),
      status: String(user.status || 'active'),
      isPrimaryAdmin,
      isOrgAdmin,
      permissions,
      groups: groups.map((g) => ({ id: g.id, name: g.name })),
      mustChangePassword: Boolean(user.mustChangePassword),
    };
    this.cache.set(key, { at: Date.now(), ctx });
    return ctx;
  }

  async hasAnyPermission(tenantId: string, userId: string, perms: string[]): Promise<boolean> {
    const ctx = await this.getContext(tenantId, userId);
    if (!ctx) return false;
    if (ctx.isOrgAdmin) return true;
    return perms.some((p) => ctx.permissions.has(p));
  }

  // ---------------------------------------------------------------- membership

  /** Group names per user id, for lists. */
  async getGroupNamesByUser(tenantId: string): Promise<Map<string, { id: string; name: string }[]>> {
    const rows = await this.prisma.userAccessGroup.findMany({
      where: { tenantId },
      select: { userId: true, group: { select: { id: true, name: true } } },
      orderBy: { createdAt: 'asc' },
    });
    const map = new Map<string, { id: string; name: string }[]>();
    for (const r of rows) {
      const list = map.get(r.userId) || [];
      list.push(r.group);
      map.set(r.userId, list);
    }
    return map;
  }

  async getUserGroups(tenantId: string, userId: string) {
    const rows = await this.prisma.userAccessGroup.findMany({
      where: { tenantId, userId },
      select: { group: { select: { id: true, name: true, isAdminGroup: true, permissions: true } } },
    });
    return rows.map((r) => r.group);
  }

  /**
   * Resolve group references (ids or names, as sent by the screens) to groups of this
   * institution. Unknown references are returned in `unknown` so the caller can refuse them.
   */
  async resolveGroups(tenantId: string, refs: any[]) {
    await seedStandardAccessGroups(this.prisma, tenantId);
    const wanted = (refs || []).map((r) => String(typeof r === 'string' ? r : r?.id || r?.name || '').trim()).filter(Boolean);
    if (wanted.length === 0) return { groups: [] as { id: string; name: string; isAdminGroup: boolean; permissions: string[] }[], unknown: [] as string[] };
    const all = await this.prisma.accessGroup.findMany({
      where: { tenantId },
      select: { id: true, name: true, isAdminGroup: true, permissions: true },
    });
    const groups: typeof all = [];
    const unknown: string[] = [];
    for (const ref of wanted) {
      const g = all.find((x) => x.id === ref) || all.find((x) => x.name.toLowerCase() === ref.toLowerCase());
      if (!g) unknown.push(ref);
      else if (!groups.some((x) => x.id === g.id)) groups.push(g);
    }
    return { groups, unknown };
  }

  /** Replace a user's groups. */
  async setUserGroups(tenantId: string, userId: string, groupIds: string[]) {
    const ids = Array.from(new Set(groupIds));
    await this.prisma.$transaction([
      this.prisma.userAccessGroup.deleteMany({ where: { tenantId, userId, groupId: { notIn: ids } } }),
      this.prisma.userAccessGroup.createMany({
        data: ids.map((groupId) => ({ tenantId, userId, groupId })),
        skipDuplicates: true,
      }),
    ]);
    this.invalidateUser(userId);
  }

  async addUserGroupByName(tenantId: string, userId: string, groupName: string) {
    const { groups } = await this.resolveGroups(tenantId, [groupName]);
    if (!groups[0]) return;
    await this.prisma.userAccessGroup.createMany({
      data: [{ tenantId, userId, groupId: groups[0].id }],
      skipDuplicates: true,
    });
    this.invalidateUser(userId);
  }

  async removeUserGroupByName(tenantId: string, userId: string, groupName: string) {
    const group = await this.prisma.accessGroup.findFirst({
      where: { tenantId, name: { equals: groupName, mode: 'insensitive' } },
      select: { id: true },
    });
    if (!group) return;
    await this.prisma.userAccessGroup.deleteMany({ where: { tenantId, userId, groupId: group.id } });
    this.invalidateUser(userId);
  }

  // ---------------------------------------------------------------- one-time data migration

  /**
   * Moves the old access data into the new tables, once:
   *  1. every institution gets the standard groups (as system groups);
   *  2. "user_access_group:<userId>" settings (lists of group names) become memberships;
   *  3. accounts that had no group get the starting group the old login used to guess;
   *  4. non-teaching staff move from the college-admin role to the STAFF role, unless they
   *     are the primary admin or members of the admin group.
   */
  private async migrateLegacyOnce() {
    const done = await this.prisma.platformSetting.findUnique({ where: { key: LEGACY_MIGRATION_MARKER } });
    if (done) return;

    const tenants = await this.prisma.tenant.findMany({ select: { id: true, adminEmail: true } });
    let memberships = 0;
    let demoted = 0;

    for (const tenant of tenants) {
      await seedStandardAccessGroups(this.prisma, tenant.id);
      // Standard groups get their starting permissions added to whatever was ticked before
      // (the old form had no Library, Transport, Accounts ... permissions to tick).
      for (const std of STANDARD_ACCESS_GROUPS) {
        const g = await this.prisma.accessGroup.findFirst({
          where: { tenantId: tenant.id, name: std.name },
          select: { id: true, permissions: true },
        });
        if (!g) continue;
        const merged = sanitizePermissions([...(g.permissions || []), ...std.permissions]);
        await this.prisma.accessGroup.update({ where: { id: g.id }, data: { permissions: merged, permissionsCount: merged.length } });
      }
      const groups = await this.prisma.accessGroup.findMany({ where: { tenantId: tenant.id }, select: { id: true, name: true } });
      const byName = new Map(groups.map((g) => [g.name.trim().toLowerCase(), g.id]));
      const users = await this.prisma.user.findMany({
        where: { tenantId: tenant.id },
        select: { id: true, role: true, email: true, designation: true },
      });
      const legacy = await this.prisma.platformSetting.findMany({
        where: { key: { startsWith: `${tenant.id}:user_access_group:` } },
      });
      const legacyByUser = new Map<string, string[]>();
      for (const s of legacy) {
        const uid = s.key.slice(`${tenant.id}:user_access_group:`.length);
        if (Array.isArray(s.value)) legacyByUser.set(uid, (s.value as any[]).map((v) => String(v || '')));
      }

      for (const u of users) {
        if (u.role === 'STUDENT' || u.role === 'PARENT' || u.role === 'CREATOR' || u.role === 'SUPERVISOR') continue;
        const names = legacyByUser.get(u.id) || [];
        let ids = names.map((n) => byName.get(n.trim().toLowerCase())).filter(Boolean) as string[];
        // Old names for the admin group.
        if (names.some((n) => ['college administrator', 'super admin'].includes(n.trim().toLowerCase()))) {
          const adminId = byName.get(ADMIN_GROUP_NAME.toLowerCase());
          if (adminId) ids.push(adminId);
        }
        const adminEmailLc = String(tenant.adminEmail || '').trim().toLowerCase();
        const isPrimaryAccount = u.role === 'CAMPUS_ADMIN' && Boolean(adminEmailLc) && String(u.email || '').trim().toLowerCase() === adminEmailLc;
        if (ids.length === 0 && !isPrimaryAccount) {
          const guess = defaultGroupForDesignation(u.designation, u.role);
          const gid = guess ? byName.get(guess.toLowerCase()) : undefined;
          if (gid) ids = [gid];
        }
        if (ids.length > 0) {
          const res = await this.prisma.userAccessGroup.createMany({
            data: Array.from(new Set(ids)).map((groupId) => ({ tenantId: tenant.id, userId: u.id, groupId })),
            skipDuplicates: true,
          });
          memberships += res.count;
        }

        if (u.role === 'CAMPUS_ADMIN') {
          const adminEmail = String(tenant.adminEmail || '').trim().toLowerCase();
          const isPrimary = Boolean(adminEmail) && String(u.email || '').trim().toLowerCase() === adminEmail;
          const adminGroupId = byName.get(ADMIN_GROUP_NAME.toLowerCase());
          const inAdminGroup = Boolean(adminGroupId && ids.includes(adminGroupId));
          if (!isPrimary && !inAdminGroup) {
            await this.prisma.user.update({ where: { id: u.id }, data: { role: 'STAFF' } });
            demoted += 1;
          }
        }
      }

      // Class teachers recorded by allocations keep their Class Teacher group.
      const ctKeys = await this.prisma.platformSetting.findMany({
        where: { key: { startsWith: `${tenant.id}:user_class_teacher:` } },
        select: { key: true },
      });
      const ctGroupId = byName.get(CLASS_TEACHER_GROUP_NAME.toLowerCase());
      if (ctGroupId && ctKeys.length > 0) {
        const uids = ctKeys.map((k) => k.key.slice(`${tenant.id}:user_class_teacher:`.length));
        const valid = users.filter((u) => uids.includes(u.id)).map((u) => u.id);
        if (valid.length) {
          await this.prisma.userAccessGroup.createMany({
            data: valid.map((userId) => ({ tenantId: tenant.id, userId, groupId: ctGroupId })),
            skipDuplicates: true,
          });
        }
      }

      await this.prisma.platformSetting.deleteMany({ where: { key: { startsWith: `${tenant.id}:user_access_group:` } } });
    }

    // Keep only known permission ids on every group (old screens wrote free-form lists).
    const allGroups = await this.prisma.accessGroup.findMany({ select: { id: true, permissions: true } });
    for (const g of allGroups) {
      const clean = sanitizePermissions(g.permissions);
      if (clean.length !== (g.permissions || []).length) {
        await this.prisma.accessGroup.update({ where: { id: g.id }, data: { permissions: clean, permissionsCount: clean.length } });
      }
    }

    await this.prisma.platformSetting.create({
      data: { key: LEGACY_MIGRATION_MARKER, value: { at: new Date().toISOString(), memberships, demoted } },
    });
    this.cache.clear();
    this.logger.log(`Access groups migrated: ${memberships} memberships created, ${demoted} staff accounts moved to the STAFF role.`);
  }
}
