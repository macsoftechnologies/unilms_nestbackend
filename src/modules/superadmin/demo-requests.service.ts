import {
  BadRequestException,
  Injectable,
  NotFoundException,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';

export const DEMO_REQUEST_STATUSES = ['NEW', 'CONTACTED', 'SCHEDULED', 'CLOSED'] as const;
export type DemoRequestStatus = (typeof DEMO_REQUEST_STATUSES)[number];

const ALLOWED_ROLES = new Set([
  'Principal / Director',
  'Trustee / Chairman',
  'IQAC Coordinator',
  'HOD / Dean',
  'IT Head / Admin',
]);

const ALLOWED_STRENGTHS = new Set([
  'Under 1,000 students',
  '1,000 – 3,000 students',
  '3,000 – 10,000 students',
  '10,000+ students',
]);

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const RATE_WINDOW_MS = 60 * 60 * 1000; // 1 hour
const RATE_MAX_PER_IP = 5;
const MIN_FORM_FILL_MS = 2500;
const DUPLICATE_WINDOW_MS = 10 * 60 * 1000; // 10 minutes

@Injectable()
export class DemoRequestsService {
  // Lightweight per-IP sliding-window limiter (no external dependency required).
  private readonly ipHits = new Map<string, number[]>();

  constructor(private readonly prisma: PrismaService) {}

  private checkIpRateLimit(ip: string) {
    const key = ip || 'unknown';
    const now = Date.now();
    const recent = (this.ipHits.get(key) || []).filter((ts) => now - ts < RATE_WINDOW_MS);
    if (recent.length >= RATE_MAX_PER_IP) {
      throw new HttpException(
        'Too many demo requests from this network. Please try again later.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    recent.push(now);
    this.ipHits.set(key, recent);

    // Opportunistic cleanup so memory stays bounded.
    if (this.ipHits.size > 2000) {
      for (const [k, hits] of this.ipHits.entries()) {
        const alive = hits.filter((ts) => now - ts < RATE_WINDOW_MS);
        if (alive.length === 0) this.ipHits.delete(k);
        else this.ipHits.set(k, alive);
      }
    }
  }

  async submitPublicRequest(
    body: {
      name?: string;
      role?: string;
      college?: string;
      strength?: string;
      phone?: string;
      email?: string;
      website?: string; // honeypot
      startedAt?: number; // anti-bot fill timer
    },
    meta: { ip: string; userAgent?: string },
  ) {
    // Layer 1: Honeypot — silently pretend success so bots don't adapt.
    if (body?.website && String(body.website).trim().length > 0) {
      return {
        success: true,
        message: 'Thank you! Our team will reach out shortly to schedule your demo.',
      };
    }

    // Layer 2: Rate limit by IP.
    this.checkIpRateLimit(meta.ip);

    // Layer 3: Minimum fill time (blocks instant curl/script bots).
    const startedAt = Number(body?.startedAt);
    if (!Number.isFinite(startedAt) || startedAt <= 0 || Date.now() - startedAt < MIN_FORM_FILL_MS) {
      throw new BadRequestException('Please wait a moment and submit the form again.');
    }

    // Layer 4: Strict server-side sanitization & validation.
    const name = String(body?.name || '').trim().slice(0, 120);
    const college = String(body?.college || '').trim().slice(0, 200);
    const email = String(body?.email || '').trim().toLowerCase().slice(0, 160);
    const phone = String(body?.phone || '').trim().slice(0, 30);
    const role = ALLOWED_ROLES.has(String(body?.role || '').trim())
      ? String(body?.role).trim()
      : 'Principal / Director';
    const strength = ALLOWED_STRENGTHS.has(String(body?.strength || '').trim())
      ? String(body?.strength).trim()
      : '1,000 – 3,000 students';

    if (name.length < 2) throw new BadRequestException('Please enter your full name.');
    if (college.length < 2) throw new BadRequestException('Please enter your college or university name.');
    if (!EMAIL_RE.test(email)) throw new BadRequestException('Please enter a valid work email address.');
    const digits = phone.replace(/\D/g, '');
    if (digits.length < 10 || digits.length > 15) {
      throw new BadRequestException('Please enter a valid 10–15 digit phone or WhatsApp number.');
    }

    // Layer 5: Duplicate suppression (same email within 10 minutes).
    const duplicate = await this.prisma.demoRequest.findFirst({
      where: {
        email,
        createdAt: { gte: new Date(Date.now() - DUPLICATE_WINDOW_MS) },
      },
      select: { id: true },
    });
    if (duplicate) {
      return {
        success: true,
        duplicate: true,
        message: 'We already received your demo request! Our team will contact you soon.',
      };
    }

    const created = await this.prisma.demoRequest.create({
      data: {
        name,
        role,
        college,
        strength,
        phone,
        email,
        status: 'NEW',
        ipAddress: (meta.ip || '').slice(0, 64) || null,
        userAgent: (meta.userAgent || '').slice(0, 300) || null,
      },
      select: { id: true, createdAt: true },
    });

    return {
      success: true,
      id: created.id,
      message: 'Thank you! Your demo request has been received. Our team will contact you shortly.',
    };
  }

  async list(query: { status?: string; search?: string }) {
    const status = String(query?.status || '').trim().toUpperCase();
    const search = String(query?.search || '').trim();

    const where: any = {};
    if (status && status !== 'ALL' && (DEMO_REQUEST_STATUSES as readonly string[]).includes(status)) {
      where.status = status;
    }
    if (search) {
      where.OR = [
        { name: { contains: search, mode: 'insensitive' } },
        { college: { contains: search, mode: 'insensitive' } },
        { email: { contains: search, mode: 'insensitive' } },
        { phone: { contains: search, mode: 'insensitive' } },
      ];
    }

    const [items, countsRaw] = await Promise.all([
      this.prisma.demoRequest.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: 300,
      }),
      this.prisma.demoRequest.groupBy({
        by: ['status'],
        _count: { _all: true },
      }),
    ]);

    const counts: Record<string, number> = { ALL: 0, NEW: 0, CONTACTED: 0, SCHEDULED: 0, CLOSED: 0 };
    for (const row of countsRaw) {
      counts[row.status] = row._count._all;
      counts.ALL += row._count._all;
    }

    return { items, counts };
  }

  async update(id: string, body: { status?: string; notes?: string }) {
    const existing = await this.prisma.demoRequest.findUnique({ where: { id }, select: { id: true } });
    if (!existing) throw new NotFoundException('Demo request not found.');

    const data: any = {};
    if (body?.status !== undefined) {
      const next = String(body.status).trim().toUpperCase();
      if (!(DEMO_REQUEST_STATUSES as readonly string[]).includes(next)) {
        throw new BadRequestException('Invalid status.');
      }
      data.status = next;
    }
    if (body?.notes !== undefined) {
      data.notes = String(body.notes || '').trim().slice(0, 2000) || null;
    }

    return this.prisma.demoRequest.update({
      where: { id },
      data,
    });
  }

  async remove(id: string) {
    const existing = await this.prisma.demoRequest.findUnique({ where: { id }, select: { id: true } });
    if (!existing) throw new NotFoundException('Demo request not found.');
    await this.prisma.demoRequest.delete({ where: { id } });
    return { success: true };
  }
}
