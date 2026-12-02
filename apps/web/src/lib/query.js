// Query-string building. Every value goes through URLSearchParams, which
// percent-encodes it: a chainage such as "10+000" becomes "10%2B000" (a bare
// "+" would otherwise reach the server as a space).

/**
 * @param {Record<string, string | number | null | undefined>} params
 * @returns {string} "" or "?a=1&b=2"
 */
export function toQueryString(params) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    search.append(key, String(value));
  }
  const text = search.toString();
  return text === '' ? '' : `?${text}`;
}

/** One path segment, encoded (ids come from URLs and must not break the path). */
export const seg = (value) => encodeURIComponent(String(value));
