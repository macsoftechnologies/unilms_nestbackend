/**
 * Access groups every institution starts with. They are "system" groups: their names are
 * fixed and they cannot be deleted, but the college admin may change their permissions.
 * The permissions below are only the starting point given when a group is first created.
 */
export interface StandardAccessGroupDefinition {
  name: string;
  description: string;
  permissions: string[];
  /** Members are full institution administrators (every permission). */
  isAdminGroup?: boolean;
}

export const ADMIN_GROUP_NAME = 'Admin / College Administrator';
export const FACULTY_GROUP_NAME = 'Faculty / Teaching Staff';
export const CLASS_TEACHER_GROUP_NAME = 'Class Teacher';
export const HOD_GROUP_NAME = 'HOD (Head of Department)';

export const STANDARD_ACCESS_GROUPS: StandardAccessGroupDefinition[] = [
  {
    name: 'Front Office / Reception Desk',
    description: 'Visitor registration, gate passes, call register, postal dispatch and walk-in enquiries.',
    permissions: ['fo_visitors', 'fo_calls', 'fo_postal', 'fo_enquiries'],
  },
  {
    name: 'Accounts Officer / Fee Cashier',
    description: 'Fee collection, receipts, invoices, dues and the accounts day book.',
    permissions: [
      'fee_invoices', 'fee_collect', 'fee_dues', 'fee_reports', 'fee_structures', 'fee_discounts',
      'acc_view', 'acc_vouchers', 'acc_heads', 'acc_banks', 'acc_tally',
    ],
  },
  {
    name: 'Admissions Counselor',
    description: 'Leads, applicant verification, offer letters and enrollment.',
    permissions: ['adm_view', 'adm_create', 'adm_verify', 'adm_offers', 'adm_enroll', 'adm_payments', 'adm_reports', 'adm_funnel'],
  },
  {
    name: 'Examinations Assistant',
    description: 'Exam schedules, hall tickets, seating, external marks entry, backlog registrations and revaluation processing.',
    permissions: [
      'exam_schedule', 'exam_hallticket', 'exam_seating', 'exam_marks_entry',
      'exam_backlogs', 'exam_revaluation',
    ],
  },
  {
    name: 'Controller of Examinations',
    description: 'Full examination cell authority including result publishing, grace marks, moderation and official transcripts.',
    permissions: [
      'exam_schedule', 'exam_hallticket', 'exam_seating', 'exam_marks_entry',
      'exam_ratify', 'exam_backlogs', 'exam_revaluation',
    ],
  },
  {
    name: 'Hostel Warden',
    description: 'Hostel blocks, bed allotment, outings and hostel fee clearances.',
    permissions: ['hostel_view', 'hostel_setup', 'hostel_allot', 'hostel_outings', 'hostel_fees'],
  },
  {
    name: 'Transport Supervisor',
    description: 'Vehicles, routes, stops, student bus passes and vehicle log book.',
    permissions: ['tr_view', 'tr_fleet', 'tr_subscriptions', 'tr_logbook'],
  },
  {
    name: 'Librarian / Library Assistant',
    description: 'Cataloguing, issue and return, members, suppliers and stock audits.',
    permissions: ['lib_view', 'lib_catalog', 'lib_circulation', 'lib_members', 'lib_procurement'],
  },
  {
    name: 'HR Operations Executive',
    description: 'Employee records, staff leave approval, staff attendance logs and payroll.',
    permissions: ['hr_employees', 'hr_leaves', 'hr_attendance', 'hr_attendance_devices', 'hr_payroll', 'staff_view', 'staff_manage'],
  },
  {
    name: 'Training & Placement Officer (TPO)',
    description: 'Recruiters, placement drives, applications, offers and internships.',
    permissions: ['place_companies', 'place_drives', 'place_offers', 'place_internships'],
  },
  {
    name: 'IT Systems & User Security Desk',
    description: 'User accounts, passwords, access-group assignment and audit trails.',
    permissions: ['sys_users', 'sys_audit_logs'],
  },
  {
    name: 'Principal',
    description: 'Institution head: dashboards, reports, approvals for HOD leave, concessions and result publishing.',
    permissions: [
      'mis_executive_cockpit', 'mis_financial_reports', 'mis_academic_reports', 'mis_compliance_naac', 'iqac_manage',
      'acad_syllabus', 'acad_faculty', 'acad_attendance',
      'acad_obe', 'acad_attainment', 'acad_student_analysis', 'acad_risk_alerts',
      'stu_view', 'exam_schedule', 'exam_results', 'fee_reports', 'acc_view',
      // N2-08: no payroll access, so staff salaries stay hidden from the Principal.
      'hr_leaves', 'staff_view', 'adm_reports', 'adm_funnel',
      // Principal is a view-only oversight role: reports and project lists, no editing.
      'acad_teaching_report', 'acad_projects_view',
    ],
  },
  {
    name: 'IQAC Coordinator',
    description: 'NAAC/NBA/NIRF dashboards, accreditation evidence upload, OBE reports and surveys.',
    permissions: [
      'mis_academic_reports', 'mis_compliance_naac', 'iqac_manage',
      'acad_obe', 'acad_attainment', 'acad_student_analysis', 'acad_syllabus',
      'acad_teaching_methods', 'acad_teaching_report', 'acad_projects_view',
    ],
  },
  {
    name: 'Stores & Purchase',
    description: 'Stores inventory, indents, purchase orders, GRN, stock and asset register.',
    permissions: ['stores_view', 'stores_manage', 'assets_manage'],
  },
  {
    name: ADMIN_GROUP_NAME,
    description: 'Full control of every module and setting in the institution.',
    permissions: [],
    isAdminGroup: true,
  },
  {
    name: HOD_GROUP_NAME,
    description: 'Department leadership: faculty allocation, syllabus, OBE, attendance and marks oversight.',
    permissions: [
      'acad_syllabus', 'acad_faculty', 'acad_attendance', 'acad_obe', 'acad_attainment',
      'acad_student_analysis', 'acad_risk_alerts', 'stu_view', 'lms_progress',
      // Teaching methods report and projects: the services limit a HOD to their own department.
      'acad_teaching_report', 'acad_projects',
    ],
  },
  {
    name: CLASS_TEACHER_GROUP_NAME,
    description: 'Class mentoring: batch attendance, defaulters and student leave approval.',
    permissions: ['acad_attendance', 'acad_student_analysis', 'stu_view'],
  },
  {
    name: FACULTY_GROUP_NAME,
    description: 'Teaching: attendance, internal marks, assignments, quizzes and study materials.',
    permissions: [
      'acad_attendance', 'acad_obe',
      'lms_courses', 'lms_materials', 'lms_assignments', 'lms_quizzes', 'lms_progress',
    ],
  },
];

export const STANDARD_GROUP_NAMES = new Set(STANDARD_ACCESS_GROUPS.map((g) => g.name.toLowerCase()));

/**
 * Makes sure the standard groups exist for the institution. Existing groups keep the
 * permissions the college has given them; only missing groups are created.
 */
export async function seedStandardAccessGroups(prisma: any, tenantId: string): Promise<void> {
  if (!tenantId) return;
  const existing: { name: string; isSystem: boolean; isAdminGroup: boolean }[] = await prisma.accessGroup.findMany({
    where: { tenantId },
    select: { name: true, isSystem: true, isAdminGroup: true },
  });
  const byName = new Map(existing.map((g) => [g.name.toLowerCase(), g]));
  for (const group of STANDARD_ACCESS_GROUPS) {
    const found = byName.get(group.name.toLowerCase());
    try {
      if (!found) {
        await prisma.accessGroup.create({
          data: {
            tenantId,
            name: group.name,
            description: group.description,
            permissions: group.permissions,
            permissionsCount: group.permissions.length,
            isSystem: true,
            isAdminGroup: Boolean(group.isAdminGroup),
            createdBy: 'System',
          },
        });
      } else if (!found.isSystem || found.isAdminGroup !== Boolean(group.isAdminGroup)) {
        await prisma.accessGroup.updateMany({
          where: { tenantId, name: group.name },
          data: { isSystem: true, isAdminGroup: Boolean(group.isAdminGroup) },
        });
      }
    } catch {
      // Created concurrently by another request: nothing to do.
    }
  }
}
