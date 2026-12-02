/**
 * Stops the server at startup when production settings are missing or unsafe,
 * instead of running with a default secret or an open CORS list.
 */
const KNOWN_WEAK_SECRETS = new Set([
  'unilms-super-secret-jwt-key-2026-production',
  'secret',
  'changeme',
  'change-me',
  'your-secret-key',
]);

export function checkProductionEnv(
  env: Record<string, string | undefined> = process.env,
): void {
  if (env.NODE_ENV !== 'production') return;

  const problems: string[] = [];
  const required = ['DATABASE_URL', 'JWT_SECRET', 'JWT_REFRESH_SECRET', 'ALLOWED_ORIGINS'];
  for (const key of required) {
    if (!String(env[key] || '').trim()) problems.push(`${key} is not set`);
  }
  for (const key of ['JWT_SECRET', 'JWT_REFRESH_SECRET']) {
    const value = String(env[key] || '');
    if (value && (value.length < 32 || KNOWN_WEAK_SECRETS.has(value))) {
      problems.push(`${key} must be a random value of at least 32 characters`);
    }
  }
  if (env.JWT_SECRET && env.JWT_SECRET === env.JWT_REFRESH_SECRET) {
    problems.push('JWT_SECRET and JWT_REFRESH_SECRET must be different');
  }
  const origins = String(env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (origins.some((o) => o === '*' || !/^https:\/\//.test(o))) {
    problems.push('ALLOWED_ORIGINS must list exact https:// origins, comma-separated (no "*")');
  }

  if (problems.length > 0) {
    // eslint-disable-next-line no-console
    console.error(`\nUniLMS will not start in production:\n - ${problems.join('\n - ')}\n`);
    throw new Error('Unsafe production configuration');
  }
}
