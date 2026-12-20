import { createAwsApi } from './awsApi';
import type { BlankitApi } from './client';
import { createMockApi } from './mockApi';

/** The API address is public. Login codes are not, and are never read from the build. */
const base = import.meta.env.VITE_API_BASE as string | undefined;

export const api: BlankitApi = base ? createAwsApi(base) : createMockApi();
export * from './types';
export { newKey } from './client';
