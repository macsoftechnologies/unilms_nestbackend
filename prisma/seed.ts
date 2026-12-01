import { PrismaClient, Role } from '@prisma/client';
import * as bcrypt from 'bcryptjs';

const prisma = new PrismaClient();

async function main() {
  console.log('🌱 Initializing UniLMS Production Seed (Subscription Plans & SuperAdmin)...');

  // 1. Seed Platform Subscription Plans
  const starter = await prisma.subscriptionPlan.upsert({
    where: { name: 'Starter' },
    update: {},
    create: {
      name: 'Starter',
      price: 1999.0,
      durationMonths: 1,
      maxStudents: 500,
      features: 'Basic LMS Module, Up to 500 Students, Standard Reports',
      cmsEnabled: false,
      lmsEnabled: true,
      obeEnabled: false,
    },
  });

  const pro = await prisma.subscriptionPlan.upsert({
    where: { name: 'Professional' },
    update: {},
    create: {
      name: 'Professional',
      price: 4999.0,
      durationMonths: 6,
      maxStudents: 2500,
      features: 'Full LMS & CMS Modules, Up to 2500 Students, OBE Attainment System',
      cmsEnabled: true,
      lmsEnabled: true,
      obeEnabled: true,
    },
  });

  const enterprise = await prisma.subscriptionPlan.upsert({
    where: { name: 'Enterprise' },
    update: {},
    create: {
      name: 'Enterprise',
      price: 14999.0,
      durationMonths: 12,
      maxStudents: 999999,
      features: 'Unlimited Students & Storage, Multi-Campus Management, Dedicated Database',
      cmsEnabled: true,
      lmsEnabled: true,
      obeEnabled: true,
    },
  });

  console.log('  ✔ Subscription Plans ready (Starter, Professional, Enterprise)');

  // 1b. Platform master data: degree streams used by institutions when creating programs.
  //     Editable later in Super Admin → Settings → Master Data. Existing values are never overwritten.
  await prisma.platformSetting.upsert({
    where: { key: 'degree_streams' },
    update: {},
    create: {
      key: 'degree_streams',
      value: [
        { id: 'UG', code: 'UG', name: 'Undergraduate (UG)', examples: 'B.Pharm, B.Tech', defaultDuration: 4, active: true },
        { id: 'Degree', code: 'Degree', name: 'General Degree', examples: 'B.Sc, B.Com, B.A, BBA', defaultDuration: 3, active: true },
        { id: 'PG', code: 'PG', name: 'Postgraduate (PG)', examples: 'M.Pharm, M.Tech, MBA, MCA, M.Sc', defaultDuration: 2, active: true },
        { id: 'PharmD', code: 'PharmD', name: 'Doctor of Pharmacy (Pharm.D)', examples: 'Clinical Pharmacy', defaultDuration: 6, active: true },
        { id: 'Diploma', code: 'Diploma', name: 'Diploma / Polytechnic', examples: 'D.Pharm, Polytechnic', defaultDuration: 2, active: true },
      ],
    },
  });
  console.log('  ✔ Master data ready (degree streams)');

  // 2. Seed Initial Super Admin User
  const superAdminEmail = (process.env.SUPERADMIN_EMAIL || 'admin@superadmin.com').toLowerCase().trim();
  const superAdminPassword = process.env.SUPERADMIN_PASSWORD || 'password123';
  // Production: never create the platform owner with the built-in email or a weak password.
  if (process.env.NODE_ENV === 'production') {
    const weak =
      !process.env.SUPERADMIN_EMAIL ||
      !process.env.SUPERADMIN_PASSWORD ||
      superAdminPassword.length < 12 ||
      ['password123', 'admin123', 'changeme'].includes(superAdminPassword.toLowerCase());
    if (weak) {
      throw new Error(
        'Set SUPERADMIN_EMAIL and a strong SUPERADMIN_PASSWORD (12+ characters) before seeding a production database.',
      );
    }
  }
  const defaultPassword = await bcrypt.hash(superAdminPassword, 10);
  const superAdmin = await prisma.superAdmin.upsert({
    where: { email: superAdminEmail },
    update: {},
    create: {
      email: superAdminEmail,
      passwordHash: defaultPassword,
      name: process.env.SUPERADMIN_NAME || 'Chief Platform Administrator',
      role: Role.SUPER_ADMIN,
    },
  });

  console.log(`  ✔ Super Admin account ready: ${superAdmin.email} (Change password immediately upon first production login)`);
  console.log('✅ Production database initialization complete.');
}

main()
  .catch((e) => {
    console.error('❌ Error during database seed:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
