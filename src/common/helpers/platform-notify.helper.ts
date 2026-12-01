/**
 * In-app notices for platform accounts that are not part of any college
 * (Super Admins and content creators). Failures never break the caller.
 */
type Db = { platformNotification: any; superAdmin: any };

export async function notifySuperAdmins(prisma: Db, title: string, message: string, type = 'info') {
  try {
    const admins = await prisma.superAdmin.findMany({ select: { id: true } });
    if (!admins.length) return;
    await prisma.platformNotification.createMany({
      data: admins.map((a: { id: string }) => ({ recipientType: 'SUPER_ADMIN', recipientId: a.id, title, message, type })),
    });
  } catch {
    /* a notice must never fail the action that triggered it */
  }
}

export async function notifyCreator(prisma: Db, creatorId: string | null | undefined, title: string, message: string, type = 'info') {
  if (!creatorId) return;
  try {
    await prisma.platformNotification.create({
      data: { recipientType: 'CREATOR', recipientId: creatorId, title, message, type },
    });
  } catch {
    /* a notice must never fail the action that triggered it */
  }
}
