import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { RedisService } from '../redis/redis.service';

/**
 * Per-route request limits for sign-in style endpoints.
 *
 * Two counters per window: one for the network address alone (stops spraying many accounts)
 * and one for address + account identifier (stops guessing one account's password).
 * Uses Redis when it is enabled so limits hold across server instances; otherwise an
 * in-memory counter per server process.
 */
export interface RateLimitOptions {
  /** Short name used in the counter key, e.g. "login". */
  name: string;
  /** Window length in seconds. */
  windowSeconds: number;
  /** Most requests per address + identifier in one window. */
  perIdentifier: number;
  /** Most requests per address in one window. */
  perAddress: number;
}

export const RATE_LIMIT_KEY = 'unilms_rate_limit';
export const RateLimit = (options: RateLimitOptions) => SetMetadata(RATE_LIMIT_KEY, options);

const memoryCounters = new Map<string, { count: number; resetAt: number }>();

function memoryIncr(key: string, ttlSeconds: number): number {
  const now = Date.now();
  const entry = memoryCounters.get(key);
  if (!entry || entry.resetAt <= now) {
    memoryCounters.set(key, { count: 1, resetAt: now + ttlSeconds * 1000 });
    if (memoryCounters.size > 50_000) {
      for (const [k, v] of memoryCounters) if (v.resetAt <= now) memoryCounters.delete(k);
    }
    return 1;
  }
  entry.count += 1;
  return entry.count;
}

@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly redis: RedisService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const options = this.reflector.get<RateLimitOptions>(RATE_LIMIT_KEY, context.getHandler());
    if (!options) return true;

    const req = context.switchToHttp().getRequest();
    const address = String(req.ip || req.socket?.remoteAddress || 'unknown');
    const body = req.body || {};
    const identifier = String(
      body.identifier || body.email || body.username || body.rollNumber || req.user?.id || '',
    )
      .trim()
      .toLowerCase()
      .slice(0, 200);
    const tenant = String(body.tenantCode || req.headers?.['x-tenant-code'] || '').toLowerCase().slice(0, 100);

    const window = Math.floor(Date.now() / 1000 / options.windowSeconds);
    const addrKey = `rl:${options.name}:a:${address}:${window}`;
    const idKey = `rl:${options.name}:i:${address}:${tenant}:${identifier}:${window}`;

    const count = async (key: string) =>
      (await this.redis.incrWithTtl(key, options.windowSeconds)) ?? memoryIncr(key, options.windowSeconds);

    const [addrCount, idCount] = await Promise.all([count(addrKey), identifier ? count(idKey) : Promise.resolve(0)]);
    if (addrCount > options.perAddress || idCount > options.perIdentifier) {
      const minutes = Math.max(1, Math.ceil(options.windowSeconds / 60));
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          message: `Too many attempts. Please wait up to ${minutes} minutes and try again.`,
          error: 'TOO_MANY_REQUESTS',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    return true;
  }
}
