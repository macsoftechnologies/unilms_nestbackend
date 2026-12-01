import { modulePermissions, READ_ALL_PERMISSION } from './permission-catalog';

/**
 * What each college-portal API needs from a staff member (or a faculty member acting
 * outside their own teaching work). The RolesGuard reads this table on every request.
 *
 *  any        the caller needs at least one of these permissions
 *  ref        reference data any staff/faculty may read (departments, programs, ...)
 *  self       the route already limits STAFF to their own records (e.g. own payslips)
 *  staffOnly  students and parents may never call it
 *
 * Key: "<HTTP verb> <controller path>/<route path>", exactly as written in the controllers.
 * Routes that are not listed and have an @Roles(...) list are closed to staff; routes
 * that are not listed and have no @Roles(...) are open to every signed-in user.
 * The checker in scripts/check-route-permissions.ts lists any college route missing here.
 */
export interface RouteRequirement {
  any?: string[];
  ref?: boolean;
  self?: boolean;
  staffOnly?: boolean;
}

const m = (id: string) => modulePermissions(id);
const uniq = (...lists: string[][]) => Array.from(new Set(lists.flat()));
const REF: RouteRequirement = { ref: true };
const need = (...perms: (string | string[])[]): RouteRequirement => ({ any: uniq(...perms.map((p) => (Array.isArray(p) ? p : [p]))) });

/** Modules whose staff routinely need to look a student up (fee counter, library desk, ...). */
const STUDENT_LOOKUP = uniq(
  m('students'), m('admissions'), m('academics'), m('lms'), m('examinations'), m('fees'),
  m('hostel'), m('transport'), m('library'), m('placements'), m('administration'),
);

const ADM = m('admissions');
const EXAM = m('examinations');
const FEES = m('fees');
const ACC = m('accounts');
const HOSTEL = m('hostel');
const TR = m('transport');
const LIB = m('library');
const PLACE = m('placements');
const FO = m('front_office');

export const ROUTE_PERMISSIONS: Record<string, RouteRequirement> = {
  // ---------- Academics ----------
  'GET academics/departments': REF,
  'POST academics/departments': need('acad_structure'),
  'PUT academics/departments/:id': need('acad_structure'),
  'DELETE academics/departments/:id': need('acad_structure'),
  'GET academics/programs': REF,
  'POST academics/programs': need('acad_structure'),
  'PUT academics/programs/:id': need('acad_structure'),
  'DELETE academics/programs/:id': need('acad_structure'),
  'GET academics/academic-years': REF,
  'POST academics/academic-years': need('acad_structure'),
  'PUT academics/academic-years/:id': need('acad_structure'),
  'DELETE academics/academic-years/:id': need('acad_structure'),
  'GET academics/semesters': REF,
  'POST academics/semesters': need('acad_structure'),
  'PUT academics/semesters/:id': need('acad_structure'),
  'DELETE academics/semesters/:id': need('acad_structure'),
  'GET academics/cohorts': REF,
  'POST academics/cohorts': need('acad_structure'),
  'PUT academics/cohorts/:id': need('acad_structure'),
  'DELETE academics/cohorts/:id': need('acad_structure'),
  'GET academics/sections': REF,
  'POST academics/sections': need('acad_structure'),
  'PUT academics/sections/:id': need('acad_structure'),
  'DELETE academics/sections/:id': need('acad_structure'),
  'GET academics/subjects': REF,
  'POST academics/subjects': need('acad_syllabus'),
  'PUT academics/subjects/:id': need('acad_syllabus'),
  'DELETE academics/subjects/:id': need('acad_syllabus'),
  'GET academics/regulations': REF,
  'POST academics/regulations': need('acad_syllabus'),
  'PUT academics/regulations/:id': need('acad_syllabus'),
  'DELETE academics/regulations/:id': need('acad_syllabus'),
  'GET academics/timetable/periods': REF,
  'POST academics/timetable/periods': need('acad_timetable'),
  'PUT academics/timetable/periods/:id': need('acad_timetable'),
  'DELETE academics/timetable/periods/:id': need('acad_timetable'),
  'GET academics/timetable/slots': REF,
  'POST academics/timetable/slots': need('acad_timetable'),
  'DELETE academics/timetable/slots/:id': need('acad_timetable'),
  'GET academics/materials': REF,
  'POST academics/materials': need('lms_materials'),
  'PATCH academics/materials/:id': need('lms_materials'),
  'DELETE academics/materials/:id': need('lms_materials'),
  'GET academics/assessments': REF,
  'POST academics/assessments': need('lms_assignments'),
  'PATCH academics/assessments/:id': need('lms_assignments'),
  'DELETE academics/assessments/:id': need('lms_assignments'),
  'GET academics/assessments/:id/marks': need('lms_assignments', 'lms_progress', 'exam_marks_entry'),
  'POST academics/assessments/:id/marks': need('lms_assignments'),
  'GET academics/access-groups': { ...need('sys_access_groups', 'sys_users'), staffOnly: true },
  'POST academics/access-groups': need('sys_access_groups'),
  'PUT academics/access-groups/:id': need('sys_access_groups'),
  'DELETE academics/access-groups/:id': need('sys_access_groups'),

  // ---------- Admissions ----------
  'GET admissions/dashboard-stats': need(ADM),
  'GET admissions/leads': need(ADM),
  'POST admissions/leads': need('adm_create'),
  'PATCH admissions/leads/:id': need('adm_create'),
  'POST admissions/leads/:id/convert': need('adm_create'),
  'DELETE admissions/leads/:id': need('adm_create'),
  'GET admissions/applications': need(ADM),
  'POST admissions/applications': need('adm_create'),
  'PATCH admissions/applications/:id': need('adm_create', 'adm_verify'),
  'PATCH admissions/applications/:id/status': need('adm_verify', 'adm_offers'),
  'POST admissions/applications/:id/offer-letter': need('adm_offers'),
  'POST admissions/applications/:id/enroll': need('adm_enroll'),
  'DELETE admissions/applications/:id': need('adm_create'),
  'GET admissions/documents': need(ADM),
  'POST admissions/documents/:applicationId': need('adm_create', 'adm_verify'),
  'PATCH admissions/documents/:id': need('adm_verify'),
  'GET admissions/categories': need(ADM, FEES),
  'POST admissions/categories': need('adm_setup'),
  'PATCH admissions/categories/:id': need('adm_setup'),
  'DELETE admissions/categories/:id': need('adm_setup'),
  'GET admissions/scholarships': need(ADM, FEES),
  'POST admissions/scholarships': need('adm_setup'),
  'PATCH admissions/scholarships/:id': need('adm_setup'),
  'DELETE admissions/scholarships/:id': need('adm_setup'),
  'GET admissions/payments': need(ADM, FEES),
  'POST admissions/payments': need('adm_payments'),
  'GET admissions/college-strength': need(ADM, 'stu_view'),
  'GET admissions/detained': need(ADM, 'stu_view'),
  'POST admissions/detained/:id/readmit': need('adm_enroll'),
  'GET admissions/funnel': need('adm_funnel', 'adm_reports', 'adm_narrative'),

  // ---------- Attendance ----------
  'GET attendance/records': need('acad_attendance', 'acad_student_analysis'),
  'POST attendance/mark-batch': need('acad_attendance'),
  'GET attendance/summary': need('acad_attendance', 'acad_student_analysis'),

  // ---------- Users, access groups, audit (auth) ----------
  'GET auth/users': need('sys_users'),
  'POST auth/users': need('sys_users'),
  'PUT auth/users/:id': need('sys_users'),
  'DELETE auth/users/:id': need('sys_users'),
  'GET auth/access-groups': { ...need('sys_access_groups', 'sys_users'), staffOnly: true },
  'GET auth/audit-logs/summary': need('sys_audit_logs'),
  'GET auth/audit-logs': need('sys_audit_logs'),

  // ---------- Online exams (CBT) ----------
  'GET cbt/session/:id': need('lms_quizzes', 'lms_progress'),
  'GET cbt/quizzes': need('lms_quizzes', 'lms_progress'),
  'GET cbt/quizzes/:id': need('lms_quizzes', 'lms_progress'),
  'GET cbt/quizzes/:id/results': need('lms_progress', 'lms_quizzes'),
  'POST cbt/quizzes': need('lms_quizzes'),
  'PATCH cbt/quizzes/:id': need('lms_quizzes'),
  'DELETE cbt/quizzes/:id': need('lms_quizzes'),
  'POST cbt/quizzes/:id/questions/sync': need('lms_quizzes'),

  // ---------- Examinations ----------
  'GET examinations': need(EXAM),
  'POST examinations': need('exam_schedule'),
  'PATCH examinations/:id': need('exam_schedule'),
  'DELETE examinations/:id': need('exam_schedule'),
  'GET examinations/schedules': need(EXAM),
  'POST examinations/schedules': need('exam_schedule'),
  'PATCH examinations/schedules/:id': need('exam_schedule'),
  'DELETE examinations/schedules/:id': need('exam_schedule'),
  'GET examinations/schedules/:id/marks': need('exam_marks_entry', 'exam_ratify'),
  'POST examinations/schedules/:id/marks': need('exam_marks_entry'),
  'GET examinations/hall-ticket': need('exam_hallticket'),
  'GET examinations/reports': need('exam_ratify', 'mis_academic_reports'),
  'GET examinations/backlogs': need(EXAM),
  'POST examinations/backlogs': need('exam_backlogs'),
  'PATCH examinations/backlogs/:id': need('exam_backlogs'),
  'DELETE examinations/backlogs/:id': need('exam_backlogs'),

  // ---------- Faculty workspace & staff profiles ----------
  'GET faculty/stats': need('acad_faculty', 'staff_view', 'hr_employees'),
  'GET faculty/me/privileges': REF,
  'GET faculty/privileges': REF,
  'GET faculty/allocations': need('acad_faculty', 'acad_timetable'),
  'POST faculty/allocations': need('acad_faculty'),
  'PATCH faculty/allocations/:id': need('acad_faculty'),
  'DELETE faculty/allocations/:id': need('acad_faculty'),
  'GET faculty/sessions': need('acad_attendance'),
  'GET faculty/sessions/:id': need('acad_attendance'),
  'POST faculty/sessions': need('acad_attendance'),
  'GET faculty/assessments': need('lms_assignments', 'exam_marks_entry'),
  'POST faculty/assessments': need('lms_assignments'),
  'DELETE faculty/assessments/:id': need('lms_assignments'),
  'GET faculty/assessments/:id/marks': need('lms_assignments', 'exam_marks_entry', 'lms_progress'),
  'POST faculty/assessments/:id/marks': need('lms_assignments', 'exam_marks_entry'),
  'GET faculty/lesson-plans': need('acad_syllabus'),
  'POST faculty/lesson-plans': need('acad_syllabus'),
  'PATCH faculty/lesson-plans/:id': need('acad_syllabus'),
  'DELETE faculty/lesson-plans/:id': need('acad_syllabus'),
  'GET faculty/monitor/defaulters': need('acad_student_analysis', 'acad_attendance'),
  'GET faculty/timetable': REF,
  'GET faculty/leaves': need('hr_leaves'),
  'POST faculty/leaves': need('hr_leaves'),
  'PATCH faculty/leaves/:id/status': need('hr_leaves'),
  'DELETE faculty/leaves/:id': need('hr_leaves'),
  'GET faculty/profiles': need('hr_employees', 'staff_view', 'acad_faculty'),
  'POST faculty/profiles': need('hr_employees'),
  'PUT faculty/profiles/:id': need('hr_employees'),
  'DELETE faculty/profiles/:id': need('hr_employees'),

  // ---------- Accounts ----------
  'GET accounts/stats': need(ACC, 'mis_financial_reports'),
  'GET accounts/heads': need(ACC),
  'POST accounts/heads': need('acc_heads'),
  'PUT accounts/heads/:id': need('acc_heads'),
  'DELETE accounts/heads/:id': need('acc_heads'),
  'GET accounts/banks': need(ACC),
  'POST accounts/banks': need('acc_banks'),
  'PUT accounts/banks/:id': need('acc_banks'),
  'DELETE accounts/banks/:id': need('acc_banks'),
  'GET accounts/transactions': need(ACC),
  'POST accounts/transactions': need('acc_vouchers'),
  'PUT accounts/transactions/:id': need('acc_vouchers'),
  'DELETE accounts/transactions/:id': need('acc_vouchers'),
  'GET accounts/daybook': need(ACC, 'mis_financial_reports'),
  'GET accounts/pl-statement': need(ACC, 'mis_financial_reports'),

  // ---------- Fees ----------
  'GET finance/structures': need(FEES, 'adm_payments'),
  'POST finance/structures': need('fee_structures'),
  'PATCH finance/structures/:id': need('fee_structures'),
  'DELETE finance/structures/:id': need('fee_structures'),
  'GET finance/types': need(FEES),
  'POST finance/types': need('fee_structures'),
  'PATCH finance/types/:id': need('fee_structures'),
  'DELETE finance/types/:id': need('fee_structures'),
  'GET finance/invoices': need(FEES),
  'POST finance/invoices': need('fee_invoices'),
  'POST finance/invoices/bulk': need('fee_invoices'),
  'POST finance/payments': need('fee_collect'),
  'GET finance/payments/:id/receipt': need(FEES),
  'GET finance/daybook': need('fee_reports', 'fee_collect', 'mis_financial_reports'),
  'POST finance/daybook': need('fee_collect'),

  // ---------- Front office ----------
  'GET front-office/stats': need(FO),
  'GET front-office/visitors': need('fo_visitors'),
  'GET front-office/visitors/:id': need('fo_visitors'),
  'POST front-office/visitors': need('fo_visitors'),
  'PUT front-office/visitors/:id': need('fo_visitors'),
  'PUT front-office/visitors/:id/checkout': need('fo_visitors'),
  'DELETE front-office/visitors/:id': need('fo_visitors'),
  'GET front-office/postal': need('fo_postal'),
  'POST front-office/postal': need('fo_postal'),
  'PUT front-office/postal/:id': need('fo_postal'),
  'DELETE front-office/postal/:id': need('fo_postal'),
  'GET front-office/calls': need('fo_calls'),
  'POST front-office/calls': need('fo_calls'),
  'PUT front-office/calls/:id': need('fo_calls'),
  'DELETE front-office/calls/:id': need('fo_calls'),
  'GET front-office/enquiries': need('fo_enquiries'),
  'POST front-office/enquiries': need('fo_enquiries'),
  'PUT front-office/enquiries/:id': need('fo_enquiries'),
  'POST front-office/enquiries/:id/followups': need('fo_enquiries'),
  'POST front-office/enquiries/:id/convert-to-lead': need('fo_enquiries'),
  'DELETE front-office/enquiries/:id': need('fo_enquiries'),

  // ---------- Hostel ----------
  'GET hostel': need(HOSTEL),
  'POST hostel': need('hostel_setup'),
  'PUT hostel/:id': need('hostel_setup'),
  'DELETE hostel/:id': need('hostel_setup'),
  'GET hostel/rooms': need(HOSTEL),
  'POST hostel/rooms': need('hostel_setup'),
  'PUT hostel/rooms/:id': need('hostel_setup'),
  'DELETE hostel/rooms/:id': need('hostel_setup'),
  'GET hostel/allocations': need(HOSTEL),
  'POST hostel/allocations': need('hostel_allot'),
  'DELETE hostel/allocations/:id': need('hostel_allot'),
  'GET hostel/outings': need(HOSTEL),
  'POST hostel/outings': need('hostel_outings'),
  'PUT hostel/outings/:id/status': need('hostel_outings'),
  'DELETE hostel/outings/:id': need('hostel_outings'),

  // ---------- Leaves (staff & student leave register) ----------
  'GET leaves': { ...need('hr_leaves', 'acad_attendance'), self: true },
  'POST leaves': { self: true },
  'PATCH leaves/:id/status': need('hr_leaves', 'acad_attendance'),
  'DELETE leaves/:id': need('hr_leaves'),

  // ---------- Library ----------
  'GET library/stats': need(LIB),
  'GET library/categories': need(LIB),
  'POST library/categories': need('lib_catalog'),
  'PUT library/categories/:id': need('lib_catalog'),
  'DELETE library/categories/:id': need('lib_catalog'),
  'GET library/books': need(LIB),
  'POST library/books': need('lib_catalog'),
  'PUT library/books/:id': need('lib_catalog'),
  'DELETE library/books/:id': need('lib_catalog'),
  'GET library/issues': need(LIB),
  'POST library/issues': need('lib_circulation'),
  'PUT library/issues/:id/return': need('lib_circulation'),
  'PUT library/issues/:id/renew': need('lib_circulation'),
  'DELETE library/issues/:id': need('lib_circulation'),
  'GET library/members': need(LIB),
  'POST library/members': need('lib_members'),
  'PUT library/members/:id': need('lib_members'),
  'DELETE library/members/:id': need('lib_members'),
  'GET library/periodicals': need(LIB),
  'POST library/periodicals': need('lib_catalog'),
  'PUT library/periodicals/:id': need('lib_catalog'),
  'DELETE library/periodicals/:id': need('lib_catalog'),
  'GET library/suppliers': need('lib_procurement', 'lib_view'),
  'POST library/suppliers': need('lib_procurement'),
  'PUT library/suppliers/:id': need('lib_procurement'),
  'DELETE library/suppliers/:id': need('lib_procurement'),
  'GET library/audits': need('lib_procurement', 'lib_view'),
  'POST library/audits': need('lib_procurement'),
  'PUT library/audits/:id': need('lib_procurement'),
  'DELETE library/audits/:id': need('lib_procurement'),

  // ---------- LMS ----------
  'GET lms/courses': REF,
  'GET lms/my-courses': need('lms_courses', 'lms_progress'),
  'POST lms/courses/:id/enroll': need('lms_courses'),
  'PATCH lms/courses/:id/progress': need('lms_courses'),
  'GET lms/courses/:id': REF,
  'POST lms/courses': need('lms_courses'),
  'PUT lms/courses/:id': need('lms_courses'),
  'POST lms/courses/:id/modules': need('lms_courses'),
  'POST lms/modules/:id/lessons': need('lms_courses'),

  // ---------- In-app notifications ----------
  'POST notifications': need('corr_send'),

  // ---------- OBE ----------
  'GET obe/cos': need('acad_obe', 'acad_attainment'),
  'POST obe/cos': need('acad_obe'),
  'GET obe/pos': need('acad_obe', 'acad_attainment'),
  'POST obe/pos': need('acad_obe'),
  'PUT obe/pos/:id': need('acad_obe'),
  'DELETE obe/pos/:id': need('acad_obe'),
  'POST obe/pos/seed/:programId': need('acad_obe'),
  'GET obe/matrix/:subjectId': need('acad_obe', 'acad_attainment'),
  'POST obe/matrix/mapping': need('acad_obe'),
  'GET obe/attainment-report': need('acad_attainment', 'acad_obe', 'mis_academic_reports'),

  // ---------- Payroll ----------
  'GET payroll/runs': need('hr_payroll'),
  'POST payroll/runs': need('hr_payroll'),
  'POST payroll/runs/:id/disburse': need('hr_payroll'),
  'GET payroll/payslips': { ...need('hr_payroll'), self: true },
  'GET payroll/components': need('hr_payroll'),
  'POST payroll/components': need('hr_payroll'),
  'PUT payroll/components/:id': need('hr_payroll'),
  'DELETE payroll/components/:id': need('hr_payroll'),
  'GET payroll/structures': need('hr_payroll'),
  'POST payroll/structures': need('hr_payroll'),
  'PUT payroll/structures/:id': need('hr_payroll'),
  'DELETE payroll/structures/:id': need('hr_payroll'),

  // ---------- Placements ----------
  'GET placements/companies': need(PLACE),
  'POST placements/companies': need('place_companies'),
  'PATCH placements/companies/:id': need('place_companies'),
  'DELETE placements/companies/:id': need('place_companies'),
  'GET placements/drives': need(PLACE),
  'POST placements/drives': need('place_drives'),
  'PATCH placements/drives/:id': need('place_drives'),
  'DELETE placements/drives/:id': need('place_drives'),
  'GET placements/applications': need(PLACE),
  'POST placements/applications': need('place_drives'),
  'PATCH placements/applications/:id': need('place_drives'),
  'DELETE placements/applications/:id': need('place_drives'),
  'GET placements/offers': need(PLACE),
  'POST placements/offers': need('place_offers'),
  'PATCH placements/offers/:id': need('place_offers'),
  'DELETE placements/offers/:id': need('place_offers'),
  'GET placements/internships': need(PLACE),
  'POST placements/internships': need('place_internships'),
  'PATCH placements/internships/:id': need('place_internships'),
  'DELETE placements/internships/:id': need('place_internships'),

  // ---------- Staff (HR employee records, duties, certificates) ----------
  'GET staff': need('staff_view', 'staff_manage', 'hr_employees', 'acad_faculty', 'hr_payroll', 'hr_leaves'),
  'POST staff': need('hr_employees'),
  'POST staff/bulk-import': need('hr_employees'),
  'GET staff/duties': need('staff_view', 'staff_manage'),
  'POST staff/duties': need('staff_manage'),
  'PUT staff/duties/:id': need('staff_manage'),
  'DELETE staff/duties/:id': need('staff_manage'),
  'GET staff/certificates': need('staff_view', 'staff_manage'),
  'POST staff/certificates': need('staff_manage'),
  'DELETE staff/certificates/:id': need('staff_manage'),
  'GET staff/checklists': need('staff_view', 'staff_manage'),
  'POST staff/checklists': need('staff_manage'),
  'PUT staff/checklists/:id': need('staff_manage'),
  'DELETE staff/checklists/:id': need('staff_manage'),
  'GET staff/:id': need('staff_view', 'staff_manage', 'hr_employees', 'acad_faculty', 'hr_payroll', 'hr_leaves'),
  'PUT staff/:id': need('hr_employees'),
  'DELETE staff/:id': need('hr_employees'),

  // ---------- Students & student self-service desk ----------
  'GET students/portal/self-service-summary': need(STUDENT_LOOKUP),
  'GET students/portal/digital-id': need(STUDENT_LOOKUP),
  'POST students/portal/feedbacks': need('admin_complaints'),
  'GET students/portal/certificate-requests': need('admin_certificates', 'admin_view', 'stu_view'),
  'POST students/portal/certificate-requests': need('admin_certificates'),
  'GET students/portal/complaints': need('admin_complaints', 'admin_view'),
  'POST students/portal/complaints': need('admin_complaints'),
  'PATCH students/portal/complaints/:id': need('admin_complaints'),
  'GET students/portal/feedbacks': need('admin_view', 'admin_complaints', 'stu_view'),
  'GET students/portal/notices': REF,
  'POST students/portal/notices': need('corr_send', 'admin_settings'),
  'GET students/portal/exam-registrations': need('exam_schedule', 'exam_backlogs', 'stu_view'),
  'POST students/portal/exam-registrations': need('exam_schedule'),
  'GET students': need(STUDENT_LOOKUP),
  'POST students': need('stu_manage'),
  'GET students/:id': need(STUDENT_LOOKUP),
  'PUT students/:id': need('stu_manage'),
  'DELETE students/:id': need('stu_manage'),
  'POST students/bulk-promote': need('stu_promote'),
  'POST students/bulk-import': need('stu_import'),

  // ---------- Institution settings ----------
  'GET tenants/subscription': REF,
  'GET tenants/master-data/:key': REF,
  'GET tenants/settings/:key': REF,
  // Checked per key inside TenantsController (see SETTING_KEY_PERMISSIONS).
  'POST tenants/settings/:key': REF,
  'PATCH tenants/settings': need('sys_college_details'),

  // ---------- Transport ----------
  'GET transport/vehicles': need(TR),
  'POST transport/vehicles': need('tr_fleet'),
  'PUT transport/vehicles/:id': need('tr_fleet'),
  'DELETE transport/vehicles/:id': need('tr_fleet'),
  'GET transport/routes': need(TR),
  'POST transport/routes': need('tr_fleet'),
  'PUT transport/routes/:id': need('tr_fleet'),
  'DELETE transport/routes/:id': need('tr_fleet'),
  'GET transport/stops': need(TR),
  'POST transport/stops': need('tr_fleet'),
  'PUT transport/stops/:id': need('tr_fleet'),
  'DELETE transport/stops/:id': need('tr_fleet'),
  'GET transport/subscriptions': need(TR),
  'POST transport/subscriptions': need('tr_subscriptions'),
  'PUT transport/subscriptions/:id': need('tr_subscriptions'),
  'DELETE transport/subscriptions/:id': need('tr_subscriptions'),
  'GET transport/logs': need('tr_logbook', 'tr_view'),
  'POST transport/logs': need('tr_logbook'),
  'PUT transport/logs/:id': need('tr_logbook'),
  'DELETE transport/logs/:id': need('tr_logbook'),
};

/**
 * Institution setting keys (POST /tenants/settings/:key) and the permission needed to save
 * them. A key ending in "*" matches every key that starts with it.
 */
export const SETTING_KEY_PERMISSIONS: Record<string, string[]> = {
  org_agents: ['admin_settings'],
  org_holidays: ['admin_settings'],
  org_lecture_halls: ['admin_settings'],
  org_locations: ['admin_settings'],
  org_general_settings: ['admin_settings'],
  org_college_details: ['sys_college_details'],
  org_contact_details: ['sys_college_details'],
  certificate_templates: ['admin_certificates'],
  exam_applications_live: ['exam_schedule'],
  org_external_registrations: ['exam_schedule'],
  exam_invigilation: ['exam_schedule'],
  org_examination_papers: ['exam_schedule'],
  exam_finance: ['exam_schedule'],
  'unilms_grading_scale_*': ['exam_ratify', 'exam_marks_entry'],
  unilms_marks_scores: ['exam_marks_entry'],
  'graded_assessments_*': ['lms_assignments'],
  org_assessment_submissions: ['lms_assignments'],
  org_assignment_submissions: ['lms_assignments'],
  'obe_*': ['acad_obe'],
  org_hr_settings: ['hr_employees'],
  org_hr_appraisals: ['hr_appraisals'],
  org_lms_courses: ['lms_courses'],
  org_timetable_schedules: ['acad_timetable'],
  timetable_templates: ['acad_timetable'],
  'unilms_correspondence_*': ['corr_send'],
};

export function settingKeyPermissions(key: string): string[] | null {
  const k = String(key || '').trim();
  if (SETTING_KEY_PERMISSIONS[k]) return SETTING_KEY_PERMISSIONS[k];
  for (const [pattern, perms] of Object.entries(SETTING_KEY_PERMISSIONS)) {
    if (pattern.endsWith('*') && k.startsWith(pattern.slice(0, -1))) return perms;
  }
  return null;
}

export { READ_ALL_PERMISSION };
