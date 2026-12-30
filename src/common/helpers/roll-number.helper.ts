import { BadRequestException, ConflictException } from '@nestjs/common';

export function normaliseRollNumber(v: string): string {
  return String(v ?? '').trim().toUpperCase();
}

export async function assertRollNumberFree(
  prisma: any,
  tenantId: string,
  roll: string,
  exceptStudentId?: string,
): Promise<string> {
  const norm = normaliseRollNumber(roll);
  if (!norm) {
    throw new BadRequestException('Roll number is required.');
  }
  if (!/^[A-Z0-9\-\/]{3,30}$/.test(norm)) {
    throw new BadRequestException('Roll number: 3–30 letters, digits, - or / only.');
  }
  const clash = await prisma.studentProfile.findFirst({
    where: {
      tenantId,
      rollNumber: { equals: norm, mode: 'insensitive' },
      ...(exceptStudentId ? { NOT: { id: exceptStudentId } } : {}),
    },
    select: { firstName: true, lastName: true },
  });
  if (clash) {
    const name = `${clash.firstName || ''} ${clash.lastName || ''}`.trim() || 'another student';
    throw new ConflictException(`Roll number ${norm} is already used by ${name}.`);
  }
  return norm;
}
