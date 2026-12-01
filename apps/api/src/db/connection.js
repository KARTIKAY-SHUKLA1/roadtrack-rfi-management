// Connection-string helpers. No Prisma import, so they are unit-testable
// without a generated client.

/**
 * Adds `-c TimeZone=UTC` to the connection URL's `options` parameter. It must
 * be merged INTO the URL: `pg` lets an `options` value in the URL (e.g.
 * `?options=-c role=roadtrack_app`) replace one passed in the config, which
 * silently dropped the UTC pin.
 * @param {string} connectionString postgres:// or postgresql:// URL
 */
export function withUtcSession(connectionString) {
  const url = new URL(connectionString);
  const existing = url.searchParams.get('options');
  const pin = '-c TimeZone=UTC';
  url.searchParams.set('options', existing ? `${existing} ${pin}` : pin);
  return url.toString();
}
