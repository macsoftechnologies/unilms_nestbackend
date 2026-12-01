/**
 * Lists every college API route and how the access guard treats it, and fails if a route
 * that staff could reach is missing from ROUTE_PERMISSIONS (or the table names a route that
 * does not exist). Run: npx ts-node --transpile-only scripts/check-route-permissions.ts
 */
import 'reflect-metadata';
import * as fs from 'fs';
import * as path from 'path';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { RequestMethod } from '@nestjs/common';
import { ROUTE_PERMISSIONS } from '../src/common/access/route-permissions';
import { ALL_PERMISSION_IDS } from '../src/common/access/permission-catalog';
import { ROLES_KEY } from '../src/common/decorators/roles.decorator';
import { IS_PUBLIC_KEY } from '../src/common/decorators/public.decorator';

function trim(s: any) {
  const v = Array.isArray(s) ? s[0] : s;
  return String(v ?? '').replace(/^\/+|\/+$/g, '');
}

function controllerFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return controllerFiles(p);
    return e.name.endsWith('.controller.ts') ? [p] : [];
  });
}

export function collectRoutes() {
  const routes: { key: string; roles: string[]; isPublic: boolean; ctrl: string }[] = [];
  for (const file of controllerFiles(path.join(__dirname, '..', 'src', 'modules'))) {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require(file);
    for (const exported of Object.values(mod)) {
      if (typeof exported !== 'function') continue;
      const ctrlPath = Reflect.getMetadata(PATH_METADATA, exported);
      if (ctrlPath === undefined) continue;
      const classRoles: string[] = Reflect.getMetadata(ROLES_KEY, exported) || [];
      const classPublic = Boolean(Reflect.getMetadata(IS_PUBLIC_KEY, exported));
      const proto = (exported as any).prototype;
      for (const name of Object.getOwnPropertyNames(proto)) {
        const handler = proto[name];
        if (typeof handler !== 'function' || name === 'constructor') continue;
        const method = Reflect.getMetadata(METHOD_METADATA, handler);
        if (method === undefined) continue;
        const handlerPath = Reflect.getMetadata(PATH_METADATA, handler);
        const key = `${RequestMethod[method]} ${[trim(ctrlPath), trim(handlerPath)].filter(Boolean).join('/')}`;
        routes.push({
          key,
          roles: (Reflect.getMetadata(ROLES_KEY, handler) || classRoles).map((r: string) => r.toUpperCase()),
          isPublic: classPublic || Boolean(Reflect.getMetadata(IS_PUBLIC_KEY, handler)),
          ctrl: trim(ctrlPath),
        });
      }
    }
  }
  return routes;
}

if (require.main === module) {
  const routes = collectRoutes();
  const keys = new Set(routes.map((r) => r.key));
  const problems: string[] = [];

  for (const k of Object.keys(ROUTE_PERMISSIONS)) {
    if (!keys.has(k)) problems.push(`Table names a route that does not exist: ${k}`);
    for (const p of ROUTE_PERMISSIONS[k].any || []) {
      if (!ALL_PERMISSION_IDS.includes(p)) problems.push(`Unknown permission "${p}" on ${k}`);
    }
  }

  const unlisted = routes.filter((r) => !r.isPublic && r.ctrl !== 'superadmin' && !ROUTE_PERMISSIONS[r.key]);
  const openToStaff = unlisted.filter((r) => r.roles.length === 0);
  const closedToStaff = unlisted.filter((r) => r.roles.length > 0);

  console.log(`Routes: ${routes.length}  listed: ${Object.keys(ROUTE_PERMISSIONS).length}`);
  console.log(`Not listed, open to every signed-in user (each limits to own records):`);
  openToStaff.forEach((r) => console.log(`   ${r.key}`));
  console.log(`Not listed, closed to staff (students / parents / platform only):`);
  closedToStaff.forEach((r) => console.log(`   ${r.key}  [${r.roles.join(', ')}]`));
  // A route that lets CAMPUS_ADMIN in but is not listed is closed to staff: flag it so a
  // module page never silently breaks for permission holders.
  const adminOnlyUnlisted = closedToStaff.filter(
    (r) => r.roles.includes('CAMPUS_ADMIN') && !r.roles.some((x) => ['STUDENT', 'PARENT'].includes(x)),
  );
  adminOnlyUnlisted.forEach((r) => problems.push(`Admin route without a permission (staff can never use it): ${r.key}`));

  if (problems.length) {
    console.log('\nPROBLEMS:');
    problems.forEach((p) => console.log(' - ' + p));
    process.exit(1);
  }
  console.log('\nOK: every staff-reachable route has a permission.');
}
