#!/usr/bin/env bash
# UniLMS backup: database (pg_dump custom format) + uploaded files, with retention.
#
# Usage (from cron, e.g. daily at 01:30):
#   30 1 * * *  cd /opt/unilms/nestbackend && ./scripts/backup.sh >> /var/log/unilms-backup.log 2>&1
#
# Settings (environment or .env in the current folder):
#   DATABASE_URL     postgresql://user:pass@host:5432/unilms_db?schema=public   (required)
#   UPLOAD_DIR       folder with uploaded files (default ./uploads)
#   BACKUP_DIR       where backups are written (default ./backups) — copy it off this server too
#   RETENTION_DAYS   how many days of backups to keep (default 14)
#
# Restore test (do this monthly):
#   createdb unilms_restore_test
#   pg_restore --no-owner -d unilms_restore_test BACKUP_DIR/db-YYYYmmdd-HHMMSS.dump
set -euo pipefail

if [[ -f .env && -z "${DATABASE_URL:-}" ]]; then
  # shellcheck disable=SC1091
  set -a; source .env; set +a
fi

: "${DATABASE_URL:?DATABASE_URL is not set}"
UPLOAD_DIR="${UPLOAD_DIR:-./uploads}"
BACKUP_DIR="${BACKUP_DIR:-./backups}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"

# pg_dump does not understand Prisma's ?schema=... parameter.
PG_URL="${DATABASE_URL%%\?*}"
STAMP="$(date +%Y%m%d-%H%M%S)"
mkdir -p "$BACKUP_DIR"

DB_FILE="$BACKUP_DIR/db-$STAMP.dump"
echo "[$(date -Is)] Dumping database to $DB_FILE"
pg_dump --format=custom --no-owner --no-privileges --file="$DB_FILE" "$PG_URL"

# A dump that pg_restore cannot read is not a backup.
pg_restore --list "$DB_FILE" > /dev/null
echo "[$(date -Is)] Database dump verified ($(du -h "$DB_FILE" | cut -f1))"

if [[ -d "$UPLOAD_DIR" ]]; then
  FILES_ARCHIVE="$BACKUP_DIR/uploads-$STAMP.tar.gz"
  echo "[$(date -Is)] Archiving uploads from $UPLOAD_DIR"
  tar -czf "$FILES_ARCHIVE" -C "$(dirname "$UPLOAD_DIR")" "$(basename "$UPLOAD_DIR")"
  tar -tzf "$FILES_ARCHIVE" > /dev/null
  echo "[$(date -Is)] Uploads archive verified ($(du -h "$FILES_ARCHIVE" | cut -f1))"
else
  echo "[$(date -Is)] No upload folder at $UPLOAD_DIR — skipped"
fi

echo "[$(date -Is)] Removing backups older than $RETENTION_DAYS days"
find "$BACKUP_DIR" -maxdepth 1 -type f \( -name 'db-*.dump' -o -name 'uploads-*.tar.gz' \) -mtime +"$RETENTION_DAYS" -print -delete

echo "[$(date -Is)] Backup finished"
