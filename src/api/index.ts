import type { BlankitApi } from './client';
import { createHttpApi } from './httpApi';
import { createMockApi } from './mockApi';

const base = import.meta.env.VITE_API_BASE as string | undefined;

/** Demo tokens for seeded actors, issued by the backend and pasted into .env.local as JSON: {"act-hub":"…"}. */
const tokens: Record<string, string> = (() => {
  try {
    return JSON.parse((import.meta.env.VITE_DEMO_TOKENS as string | undefined) ?? '{}');
  } catch {
    return {};
  }
})();

export const api: BlankitApi = base ? createHttpApi(base, (a) => tokens[a.id]) : createMockApi();
export * from './types';
export { newKey } from './client';
