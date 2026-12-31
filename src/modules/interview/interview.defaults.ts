export interface InterviewDomainConfig {
  key: string;
  label: string;
  programMatch: string[];
  roles: string[];
}

export const DEFAULT_DOMAINS: InterviewDomainConfig[] = [
  {
    key: 'PHARMACY',
    label: 'Pharmacy',
    programMatch: ['PHARM', 'PHARMACY', 'B.PHARM', 'D.PHARM', 'PHARM.D', 'M.PHARM'],
    roles: [
      'Quality Control Analyst',
      'Quality Assurance',
      'Production / Manufacturing',
      'Formulation R&D',
      'Pharmacovigilance / Drug Safety',
      'Clinical Research Associate',
      'Regulatory Affairs',
      'Medical Representative',
      'Hospital / Clinical Pharmacist',
    ],
  },
  {
    key: 'CSE',
    label: 'Computer Science & IT',
    programMatch: ['CSE', 'CS', 'IT', 'COMPUTER', 'SOFTWARE', 'MCA', 'BCA', 'AI', 'DATA SCIENCE'],
    roles: [
      'Software Engineer',
      'Full Stack Developer',
      'Backend Developer',
      'Frontend Developer',
      'Data Analyst / Data Scientist',
      'QA / Test Automation Engineer',
      'Cloud / DevOps Engineer',
    ],
  },
  {
    key: 'ECE',
    label: 'Electronics & Communication',
    programMatch: ['ECE', 'ELECTRONICS', 'COMMUNICATION', 'VLSI', 'EMBEDDED'],
    roles: [
      'Embedded Systems Engineer',
      'VLSI Design Engineer',
      'RF / Telecom Engineer',
      'Hardware Test Engineer',
      'IoT Developer',
    ],
  },
  {
    key: 'EEE',
    label: 'Electrical & Electronics',
    programMatch: ['EEE', 'ELECTRICAL', 'POWER'],
    roles: [
      'Electrical Design Engineer',
      'Power Systems Engineer',
      'Control & Automation Engineer',
      'Maintenance Engineer',
    ],
  },
  {
    key: 'MECH',
    label: 'Mechanical Engineering',
    programMatch: ['MECH', 'MECHANICAL', 'AUTOMOBILE', 'PRODUCTION'],
    roles: [
      'Design / CAD Engineer',
      'Production / Manufacturing Engineer',
      'Quality Control Engineer',
      'Maintenance & Reliability Engineer',
    ],
  },
  {
    key: 'CIVIL',
    label: 'Civil Engineering',
    programMatch: ['CIVIL', 'STRUCTURAL', 'CONSTRUCTION'],
    roles: [
      'Site Engineer',
      'Structural Design Engineer',
      'Quantity Surveyor / Estimation',
      'QA / QC Civil Engineer',
    ],
  },
  {
    key: 'MGMT',
    label: 'Management & Commerce',
    programMatch: ['MBA', 'BBA', 'B.COM', 'M.COM', 'MGMT', 'MANAGEMENT', 'FINANCE', 'HR', 'MARKETING'],
    roles: [
      'Business Analyst',
      'HR Executive',
      'Financial Analyst',
      'Marketing / Sales Associate',
      'Operations Executive',
    ],
  },
  {
    key: 'GENERAL',
    label: 'General / Aptitude & HR',
    programMatch: [],
    roles: [
      'Graduate Trainee',
      'Associate Analyst',
      'Operations Associate',
      'Customer Success / Support',
    ],
  },
];

function keywordMatches(hay: string, kw: string): boolean {
  const esc = kw.toUpperCase().trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  return new RegExp(`(^|[^A-Z0-9])${esc}([^A-Z0-9]|$)`).test(hay);
}

export function resolveDomainFromProgram(
  domains: InterviewDomainConfig[],
  programCode?: string | null,
  programName?: string | null,
  departmentName?: string | null,
): InterviewDomainConfig {
  const hay = `${programCode || ''} ${programName || ''} ${departmentName || ''}`.toUpperCase();
  for (const d of domains) {
    if (d.key === 'GENERAL') continue;
    // Whole words only: "CS" must not match inside "ELECTRONICS", nor "IT" inside "CIVIL ENGINEERING".
    if ((d.programMatch || []).some((kw) => kw && keywordMatches(hay, kw))) {
      return d;
    }
  }
  return domains.find((d) => d.key === 'GENERAL') || DEFAULT_DOMAINS[DEFAULT_DOMAINS.length - 1];
}
