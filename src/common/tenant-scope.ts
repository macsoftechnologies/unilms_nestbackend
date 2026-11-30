import { BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Verifies that every referenced record belongs to the given institution (tenant)
 * before it is linked or modified. Prevents one college from attaching or touching
 * another college's records by sending their IDs.
 *
 * Usage:
 *   await assertSameTenant(this.prisma, tenantId, [
 *     ['subject', dto.subjectId],
 *     ['staffProfile', dto.staffId],
 *   ]);
 * Empty / null IDs are skipped (optional links).
 */
export async function assertSameTenant(
  prisma: PrismaService,
  tenantId: string,
  refs: Array<[model: string, id: string | null | undefined, label?: string]>,
): Promise<void> {
  for (const [model, id, label] of refs) {
    if (id === null || id === undefined || id === '') continue;
    const delegate = (prisma as any)[model];
    if (!delegate?.count) {
      throw new Error(`assertSameTenant: unknown model "${model}"`);
    }
    const found = await delegate.count({ where: { id: String(id), tenantId } });
    if (!found) {
      throw new BadRequestException(`${label || model} not found in your institution.`);
    }
  }
}
