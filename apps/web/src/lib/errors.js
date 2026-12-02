// Turns any thrown value into what the UI shows. Server messages are shown
// verbatim (ARCHITECTURE §18): the client never rewrites a rule's reason.
import { ApiError } from './apiClient.js';

/**
 * @param {unknown} error
 * @returns {{ message: string, code: string | null, status: number | null,
 *   issues: { path: string, message: string }[] }}
 */
export function describeError(error) {
  if (error instanceof ApiError) {
    const raw = Array.isArray(error.details?.issues) ? error.details.issues : [];
    const issues = raw.map((issue) => ({
      path: Array.isArray(issue.path) ? issue.path.join('.') : String(issue.path ?? ''),
      message: String(issue.message ?? ''),
    }));
    return { message: error.message, code: error.code, status: error.status, issues };
  }
  return {
    message: 'Could not reach the server. Check your connection and try again.',
    code: null,
    status: null,
    issues: [],
  };
}

export const isApiError = (error, code) => error instanceof ApiError && error.code === code;
