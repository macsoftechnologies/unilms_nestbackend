/**
 * The single list of permissions an institution can grant through Access Groups.
 *
 * - The server enforces these on every request (see route-permissions.ts + RolesGuard).
 * - The Access Group form and the menus read this list from GET /auth/permission-catalog,
 *   so the screens can never offer a permission the server does not know.
 * - Permission ids are stored in access_groups.permissions; never rename an id without a
 *   data migration.
 */

export interface PermissionDef {
  id: string;
  label: string;
  /** true = this permission only lets the holder read; it never allows a change. */
  readOnly?: boolean;
}

export interface PermissionModule {
  id: string;
  label: string;
  /** Top-menu module (in the college portal) that this section belongs to. */
  menu: string;
  permissions: PermissionDef[];
}

export const PERMISSION_CATALOG: PermissionModule[] = [
  {
    id: 'admissions',
    label: 'Admissions',
    menu: 'admissions',
    permissions: [
      { id: 'adm_view', label: 'View leads, applications and admission records', readOnly: true },
      { id: 'adm_create', label: 'Create and edit leads and applications' },
      { id: 'adm_verify', label: 'Verify documents and eligibility' },
      { id: 'adm_offers', label: 'Issue provisional offer letters' },
      { id: 'adm_enroll', label: 'Complete enrollment and re-admit detained students' },
      { id: 'adm_payments', label: 'Record admission fee payments' },
      { id: 'adm_setup', label: 'Manage admission categories and scholarships' },
      { id: 'adm_reports', label: 'Export admission reports', readOnly: true },
      { id: 'adm_funnel', label: 'View admission-to-joining funnel analytics', readOnly: true },
      { id: 'adm_narrative', label: 'View admissions executive briefing', readOnly: true },
    ],
  },
  {
    id: 'students',
    label: 'Students',
    menu: 'academics',
    permissions: [
      { id: 'stu_view', label: 'View student directory and profiles', readOnly: true },
      { id: 'stu_manage', label: 'Add and edit student records' },
      { id: 'stu_import', label: 'Bulk import students' },
      { id: 'stu_promote', label: 'Promote students to the next semester' },
    ],
  },
  {
    id: 'academics',
    label: 'Academics',
    menu: 'academics',
    permissions: [
      { id: 'acad_structure', label: 'Manage academic years, semesters, departments, programs, batches and sections' },
      { id: 'acad_syllabus', label: 'Manage regulations, subjects and lesson plans' },
      { id: 'acad_timetable', label: 'Build and publish class timetables' },
      { id: 'timetable_publish', label: 'Publish and restore auto-generated timetables' },
      { id: 'acad_faculty', label: 'Allocate faculty to subjects' },
      { id: 'acad_attendance', label: 'Mark, edit and audit attendance' },
      { id: 'acad_obe', label: 'Set up OBE course outcomes and mappings' },
      { id: 'acad_attainment', label: 'View PO/CO attainment reports', readOnly: true },
      { id: 'acad_student_analysis', label: 'View student scorecards and at-risk lists', readOnly: true },
      { id: 'acad_risk_alerts', label: 'Raise early-warning and detention alerts' },
      { id: 'research_manage', label: 'Verify faculty research, publications and IQAC records' },
      { id: 'acad_teaching_methods', label: 'Manage the teaching methods list' },
      { id: 'acad_teaching_report', label: 'View teaching method reports and the NAAC 2.3.1 export', readOnly: true },
      { id: 'acad_projects', label: 'Manage student projects: cycles, teams, guides, panels and marks sheets' },
      { id: 'acad_projects_view', label: 'View student projects, marks sheets and the NAAC project list', readOnly: true },
    ],
  },
  {
    id: 'lms',
    label: 'LMS',
    menu: 'academics',
    permissions: [
      { id: 'lms_courses', label: 'Create and publish online courses' },
      { id: 'lms_materials', label: 'Upload lectures, PDFs and notes' },
      { id: 'lms_assignments', label: 'Create assignments and assessments, evaluate submissions' },
      { id: 'lms_quizzes', label: 'Build online quizzes and question banks' },
      { id: 'lms_progress', label: 'View course progress and quiz results', readOnly: true },
    ],
  },
  {
    id: 'examinations',
    label: 'Examinations',
    menu: 'examinations',
    permissions: [
      { id: 'exam_schedule', label: 'Configure exams, schedules and date sheets' },
      { id: 'exam_hallticket', label: 'Generate and release hall tickets' },
      { id: 'exam_seating', label: 'Generate and publish exam seating plans' },
      { id: 'exam_marks_entry', label: 'Enter internal and external marks' },
      { id: 'exam_ratify', label: 'Ratify marks, publish results and view exam reports' },
      { id: 'exam_backlogs', label: 'Manage supplementary / backlog registrations' },
      { id: 'exam_revaluation', label: 'Process revaluation and scrutiny requests' },
    ],
  },
  {
    id: 'fees',
    label: 'Fees',
    menu: 'fees',
    permissions: [
      { id: 'fee_structures', label: 'Configure fee types and fee structures' },
      { id: 'fee_invoices', label: 'Raise student fee invoices' },
      { id: 'fee_collect', label: 'Collect fees and issue receipts' },
      { id: 'fee_dues', label: 'View defaulter lists and dues', readOnly: true },
      { id: 'fee_discounts', label: 'Apply scholarships and fee concessions' },
      { id: 'fee_reports', label: 'View daily collection and ledger reports', readOnly: true },
    ],
  },
  {
    id: 'accounts',
    label: 'Accounts',
    menu: 'accounts',
    permissions: [
      { id: 'acc_view', label: 'View ledgers, day book and P&L statement', readOnly: true },
      { id: 'acc_heads', label: 'Manage account heads' },
      { id: 'acc_banks', label: 'Manage bank and cash accounts' },
      { id: 'acc_vouchers', label: 'Post income and expense vouchers' },
      { id: 'acc_tally', label: 'Map ledgers and export Tally XML vouchers' },
    ],
  },
  {
    id: 'hr',
    label: 'HR & Payroll',
    menu: 'hr',
    permissions: [
      { id: 'hr_employees', label: 'Manage employee profiles and HR settings' },
      { id: 'hr_leaves', label: 'Review and approve staff leave' },
      { id: 'hr_payroll', label: 'Run payroll and generate payslips' },
      { id: 'hr_appraisals', label: 'Conduct staff appraisals' },
      { id: 'hr_attendance', label: 'View and manage staff attendance & muster' },
      { id: 'hr_attendance_devices', label: 'Manage biometric attendance devices and API keys' },
    ],
  },
  {
    id: 'staff',
    label: 'Academic Staff',
    menu: 'staff',
    permissions: [
      { id: 'staff_view', label: 'View staff directory, duties and certificates', readOnly: true },
      { id: 'staff_manage', label: 'Manage staff duties, checklists and certificates' },
    ],
  },
  {
    id: 'hostel',
    label: 'Hostel',
    menu: 'hostel',
    permissions: [
      { id: 'hostel_view', label: 'View hostel blocks and room vacancies', readOnly: true },
      { id: 'hostel_setup', label: 'Manage hostel blocks and rooms' },
      { id: 'hostel_allot', label: 'Register residents and allot beds' },
      { id: 'hostel_outings', label: 'Approve outings and gate passes' },
      { id: 'hostel_fees', label: 'Track hostel and mess fee clearances' },
    ],
  },
  {
    id: 'transport',
    label: 'Transport',
    menu: 'transport',
    permissions: [
      { id: 'tr_view', label: 'View vehicles, routes and subscriptions', readOnly: true },
      { id: 'tr_fleet', label: 'Manage vehicles, routes and stops' },
      { id: 'tr_subscriptions', label: 'Manage student transport subscriptions' },
      { id: 'tr_logbook', label: 'Maintain the vehicle log book' },
    ],
  },
  {
    id: 'library',
    label: 'Library',
    menu: 'library',
    permissions: [
      { id: 'lib_view', label: 'View catalogue, members and circulation', readOnly: true },
      { id: 'lib_catalog', label: 'Manage books, categories and periodicals' },
      { id: 'lib_circulation', label: 'Issue, return and renew books' },
      { id: 'lib_members', label: 'Manage library members' },
      { id: 'lib_procurement', label: 'Manage suppliers and stock audits' },
    ],
  },
  {
    id: 'placements',
    label: 'Placements',
    menu: 'placements',
    permissions: [
      { id: 'place_companies', label: 'Manage recruiters and company contacts' },
      { id: 'place_drives', label: 'Schedule drives and manage applications' },
      { id: 'place_offers', label: 'Record offer letters and packages' },
      { id: 'place_internships', label: 'Manage internship postings and records' },
      { id: 'place_internship_certify', label: 'Audit internships and issue or revoke certificates' },
    ],
  },
  {
    id: 'front_office',
    label: 'Front Office',
    menu: 'front_office',
    permissions: [
      { id: 'fo_visitors', label: 'Log visitors and issue badges' },
      { id: 'fo_calls', label: 'Maintain telephone registers' },
      { id: 'fo_postal', label: 'Manage courier and postal registry' },
      { id: 'fo_enquiries', label: 'Track walk-in and general enquiries' },
    ],
  },
  {
    id: 'correspondence',
    label: 'Correspondence',
    menu: 'correspondence',
    permissions: [
      { id: 'corr_view', label: 'View notices and circulars', readOnly: true },
      { id: 'corr_send', label: 'Publish notices, circulars and in-app notifications' },
    ],
  },
  {
    id: 'administration',
    label: 'Administration',
    menu: 'administration',
    permissions: [
      { id: 'admin_view', label: 'View administration settings and registers', readOnly: true },
      { id: 'admin_settings', label: 'Manage holidays, rooms, locations, agents and general settings' },
      { id: 'admin_complaints', label: 'Resolve student complaints' },
      { id: 'admin_certificates', label: 'Process student certificate requests and templates' },
    ],
  },
  {
    id: 'mis',
    label: 'MIS & Reports',
    menu: 'mis',
    permissions: [
      { id: 'mis_executive_cockpit', label: 'View the executive dashboard (read-only access to every module)', readOnly: true },
      { id: 'mis_financial_reports', label: 'View fee revenue and recovery reports', readOnly: true },
      { id: 'mis_academic_reports', label: 'View pass rates and attainment reports', readOnly: true },
      { id: 'mis_compliance_naac', label: 'Generate NAAC, NIRF and AICTE reports', readOnly: true },
      { id: 'iqac_manage', label: 'Manage NAAC, NBA and NIRF accreditation evidence and exports' },
    ],
  },
  {
    id: 'systems',
    label: 'Systems',
    menu: 'systems',
    permissions: [
      { id: 'sys_users', label: 'Manage user accounts and passwords, assign access groups' },
      { id: 'sys_access_groups', label: 'Create and edit access groups' },
      { id: 'sys_college_details', label: 'Update the college profile, contact details and logo' },
      { id: 'sys_audit_logs', label: 'Inspect audit trails and login history', readOnly: true },
      { id: 'pii_view', label: 'View unmasked Aadhaar, PAN and bank account numbers (audited)' },
    ],
  },
  {
    id: 'stores',
    label: 'Stores, Purchase & Assets',
    menu: 'stores',
    permissions: [
      { id: 'stores_view', label: 'View items, indents, stock balances and assets', readOnly: true },
      { id: 'stores_manage', label: 'Manage items, vendors, stores, GRNs and stock issues' },
      { id: 'stores_approve', label: 'Approve or reject department indents' },
      { id: 'purchase_approve', label: 'Approve or cancel purchase orders' },
      { id: 'assets_manage', label: 'Manage fixed assets, transfers, repairs and depreciation' },
    ],
  },
];

export const ALL_PERMISSION_IDS: string[] = PERMISSION_CATALOG.flatMap((m) => m.permissions.map((p) => p.id));
const ALL_PERMISSION_SET = new Set(ALL_PERMISSION_IDS);

/** Read-only oversight permission: may read (GET) every module, never change anything. */
export const READ_ALL_PERMISSION = 'mis_executive_cockpit';

/** Keep only known permission ids, without duplicates, in catalog order. */
export function sanitizePermissions(input: any): string[] {
  const wanted = new Set(
    (Array.isArray(input) ? input : [])
      .map((p: any) => String(p || '').trim())
      .filter((p: string) => ALL_PERMISSION_SET.has(p)),
  );
  return ALL_PERMISSION_IDS.filter((id) => wanted.has(id));
}

/** All permission ids of one catalog section. */
export function modulePermissions(moduleId: string): string[] {
  return (PERMISSION_CATALOG.find((m) => m.id === moduleId)?.permissions || []).map((p) => p.id);
}
