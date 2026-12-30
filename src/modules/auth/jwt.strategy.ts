import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';

export interface JwtPayload {
  sub: string;
  tenantId?: string;
  tenantCode?: string;
  role: string;
  isOrgAdmin?: boolean;
  accessGroups?: string[];
  name?: string;
  email?: string;
  studentId?: string;
  staffId?: string;
  pv?: string;
  iat?: number;
  exp?: number;
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor(
    private readonly configService: ConfigService,
    private readonly prisma: PrismaService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: (() => {
        const secret = configService.get<string>('JWT_SECRET');
        if (!secret && process.env.NODE_ENV === 'production') {
          throw new Error('FATAL: JWT_SECRET must be configured in production environment.');
        }
        return secret || 'unilms-super-secret-jwt-key-2026-production';
      })(),
    });
  }

  async validate(payload: JwtPayload) {
    if (!payload || !payload.sub) {
      throw new UnauthorizedException('Invalid token payload: missing subject identifier.');
    }
    if (payload.pv) {
      let hash: string | null | undefined;
      if (String(payload.role || '').toLowerCase() === 'super_admin') {
        const sa = await this.prisma.superAdmin.findUnique({ where: { id: payload.sub }, select: { passwordHash: true } });
        hash = sa?.passwordHash;
      } else if (String(payload.role || '').toUpperCase() !== 'CREATOR') {
        const u = await this.prisma.user.findUnique({ where: { id: payload.sub }, select: { passwordHash: true } });
        hash = u?.passwordHash;
      }
      if (hash !== undefined) {
        const currentPv = createHash('sha256').update(String(hash || '')).digest('hex').slice(0, 16);
        if (currentPv !== payload.pv) {
          throw new UnauthorizedException('Your password was changed. Please log in again.');
        }
      }
    }
    return {
      id: payload.sub,
      userId: payload.sub,
      tenantId: payload.tenantId,
      tenantCode: payload.tenantCode,
      role: payload.role,
      isOrgAdmin: payload.isOrgAdmin,
      accessGroups: payload.accessGroups,
      name: payload.name,
      email: payload.email,
      studentId: payload.studentId,
      staffId: payload.staffId,
    };
  }
}

