import { SetMetadata } from '@nestjs/common';
import { LmsFeatureKey } from '../constants/lms-features';

export const REQUIRES_LMS_FEATURE_KEY = 'requiresLmsFeature';
export const RequiresLmsFeature = (key: LmsFeatureKey) =>
  SetMetadata(REQUIRES_LMS_FEATURE_KEY, key);
