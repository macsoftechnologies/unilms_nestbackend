# UniLMS — Production Deployment Runbook

Backend: NestJS + Prisma + PostgreSQL (`unilms_db`). Frontend: React/Vite static build.
Messages are in-app only (no SMS or email). Gateway payments are recorded by hand.

## 1. Server prerequisites
- Node.js 20 LTS, PostgreSQL 16 (or managed Postgres), Redis 7 (recommended), a reverse proxy with TLS (nginx / load balancer).
- A persistent volume for uploaded files (`UPLOAD_DIR`) that is included in backups.
- Postgres client tools on the API server (`pg_dump`, `pg_restore`) for backups.

## 2. Configuration
1. Copy `nestbackend/.env.example` to the server's environment (never commit real values).
2. Generate two different secrets:
   `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`
3. Set `ALLOWED_ORIGINS` to the exact https origin(s) of the web app, and `TRUST_PROXY=1` behind a proxy.
4. The server **refuses to start** in production with missing/weak secrets or a wildcard origin — fix the message it prints.

## 3. First deployment
```bash
cd nestbackend
npm ci
npx prisma migrate deploy            # applies every migration in order
npx prisma generate
SUPERADMIN_EMAIL=owner@yourdomain.in SUPERADMIN_PASSWORD='<strong 12+ chars>' NODE_ENV=production npx prisma db seed
npm run build
NODE_ENV=production node dist/src/main.js     # run under pm2 / systemd so it restarts on failure
```
Frontend: set the API base URL for the build, then `npm ci && npm run build` and serve `dist/` behind the same TLS proxy.

Seed scripts in `scripts/seed_*.js` are **for testing only** — never run them on production.

## 4. Each release
1. Take a backup (`./scripts/backup.sh`).
2. `git pull`, `npm ci`, `npx prisma migrate deploy`, `npx prisma generate`, `npm run build`.
3. Restart the API; check `GET /api/v1/health` returns `{"status":"ok"}`.
4. Migration folders are applied in name order — name new ones `YYYYMMDD_HHMM_description`.

## 5. Backups (required before go-live)
- Daily cron: `30 1 * * * cd /opt/unilms/nestbackend && ./scripts/backup.sh >> /var/log/unilms-backup.log 2>&1`
- The script writes a verified `pg_dump` and an uploads archive to `BACKUP_DIR` and keeps `RETENTION_DAYS` (default 14).
- Copy `BACKUP_DIR` off the server every day (object storage or another machine).
- **Monthly restore test:** `createdb unilms_restore_test && pg_restore --no-owner -d unilms_restore_test <latest db-*.dump>`, then spot-check a college's data.

## 6. Monitoring
- Uptime check every minute on `https://<api-host>/api/v1/health` (200 = healthy, 503 = database down). Alert on 2 failures.
- Keep API stdout/stderr (pm2 logs / journald) for at least 30 days; alert on repeated `500` responses.
- Watch disk space on the database and `UPLOAD_DIR` volumes (alert at 80%).
- The audit log (Systems › Audit Logs) records every create/update/delete per college.

## 7. Security notes
- Logins, token refresh and password changes are rate-limited (Redis shares the counters across instances).
- Refresh tokens last 7 days and stop working when the password changes or is reset.
- Swagger (`/api/docs`) is off in production unless `SWAGGER_ENABLED=true`.
- Every record a request links to (student, section, route, hostel, …) must belong to the caller's college.

## 8. Go-live checklist
- [ ] Production `.env` filled; server starts without config errors
- [ ] `prisma migrate deploy` clean on the production database
- [ ] Super Admin seeded with a real email and strong password; logged in and password changed
- [ ] `/api/v1/health` monitored; alerts reach a person
- [ ] Daily backup running, copied off-server, one restore test done
- [ ] TLS on both web app and API; `ALLOWED_ORIGINS` exact
- [ ] 43-step new-organization test passed on a fresh database
