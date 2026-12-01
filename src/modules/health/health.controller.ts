import { Controller, Get, HttpException, HttpStatus } from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { Public } from '../../common/decorators/public.decorator';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../../common/redis/redis.service';

/**
 * Health check for load balancers and uptime monitors.
 * 200 when the database answers; 503 otherwise. Reveals no data.
 */
@ApiTags('Health')
@Controller('health')
export class HealthController {
  private readonly startedAt = Date.now();

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  @Public()
  @Get()
  @ApiOperation({ summary: 'Liveness and database readiness' })
  async check() {
    const started = Date.now();
    let database = 'down';
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      database = 'up';
    } catch {
      database = 'down';
    }
    const body = {
      status: database === 'up' ? 'ok' : 'error',
      database,
      redis: this.redis.isConnected ? 'up' : 'off',
      uptimeSeconds: Math.floor((Date.now() - this.startedAt) / 1000),
      responseMs: Date.now() - started,
    };
    if (database !== 'up') {
      throw new HttpException(body, HttpStatus.SERVICE_UNAVAILABLE);
    }
    return body;
  }
}
