export type LmsFeatureKey =
  | 'masterclasses'
  | 'creatorContent'
  | 'resumeBuilder'
  | 'portfolio'
  | 'careerHub'
  | 'interviewPrep';

export const LMS_FEATURES: Array<{
  key: LmsFeatureKey;
  label: string;
  description: string;
  defaultOn: boolean;
}> = [
  {
    key: 'masterclasses',
    label: 'Masterclasses',
    description: 'Video courses for students (/lms/learn)',
    defaultOn: true,
  },
  {
    key: 'creatorContent',
    label: 'Creator courses (licensed content)',
    description: 'Courses published by platform creators and licensed to this college',
    defaultOn: true,
  },
  {
    key: 'resumeBuilder',
    label: 'Resume Builder',
    description: 'Students build and download their resume',
    defaultOn: true,
  },
  {
    key: 'portfolio',
    label: 'Digital Portfolio',
    description: 'Public portfolio page with a shareable link',
    defaultOn: true,
  },
  {
    key: 'careerHub',
    label: 'Career Hub',
    description: 'Career overview page for students',
    defaultOn: true,
  },
  {
    key: 'interviewPrep',
    label: 'Interview Prep',
    description: 'Resume-based mock interview practice',
    defaultOn: true,
  },
];

/** True only if LMS is on AND the feature is not switched off. Missing = on. */
export function isLmsFeatureOn(
  tenant: { lmsEnabled?: boolean; lmsFeatures?: any } | null | undefined,
  key: LmsFeatureKey,
): boolean {
  if (!tenant || tenant.lmsEnabled !== true) return false;
  const f =
    tenant.lmsFeatures && typeof tenant.lmsFeatures === 'object'
      ? tenant.lmsFeatures
      : {};
  return f[key] !== false;
}

/** Keeps only known keys with boolean false (we store only switched-off features). */
export function cleanLmsFeatures(input: any): Record<string, false> {
  const out: Record<string, false> = {};
  if (!input || typeof input !== 'object') return out;
  for (const f of LMS_FEATURES) {
    if (input[f.key] === false) out[f.key] = false;
  }
  return out;
}
