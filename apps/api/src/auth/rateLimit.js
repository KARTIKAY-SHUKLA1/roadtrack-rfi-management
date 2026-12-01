// Login rate limiting (ARCHITECTURE §15 "login rate-limited", DEC-28).
//
// Counts FAILED logins in a fixed window, separately per client IP and per
// e-mail address; a key with too many failures is blocked until its window
// ends. A successful login clears the e-mail's counter (not the IP's). State
// is in memory: right for the single API instance of this deployment; a
// multi-instance deployment would need a shared store.

export const LOGIN_WINDOW_MS = 15 * 60 * 1000;
export const MAX_FAILURES_PER_EMAIL = 5;
export const MAX_FAILURES_PER_IP = 20;
const MAX_TRACKED_KEYS = 10_000;

/**
 * @param {{ windowMs?: number, maxPerEmail?: number, maxPerIp?: number, now?: () => number }} [options]
 */
export function createLoginLimiter({
  windowMs = LOGIN_WINDOW_MS,
  maxPerEmail = MAX_FAILURES_PER_EMAIL,
  maxPerIp = MAX_FAILURES_PER_IP,
  now = Date.now,
} = {}) {
  /** key -> { count, resetAt } */
  const entries = new Map();

  function current(key) {
    const entry = entries.get(key);
    if (entry && entry.resetAt <= now()) {
      entries.delete(key);
      return undefined;
    }
    return entry;
  }

  function prune() {
    const t = now();
    for (const [key, entry] of entries) if (entry.resetAt <= t) entries.delete(key);
    // Still too many keys (an attack spraying addresses): drop the oldest.
    while (entries.size >= MAX_TRACKED_KEYS) entries.delete(entries.keys().next().value);
  }

  function blockedFor(key, max) {
    const entry = current(key);
    return entry && entry.count >= max ? Math.ceil((entry.resetAt - now()) / 1000) : 0;
  }

  return {
    /**
     * Seconds until the caller may try again, or 0 when allowed.
     * @param {{ ip: string, email: string }} attempt
     */
    retryAfter({ ip, email }) {
      return Math.max(blockedFor(`ip:${ip}`, maxPerIp), blockedFor(`email:${email}`, maxPerEmail));
    },
    /** Records a failed attempt. */
    fail({ ip, email }) {
      if (entries.size >= MAX_TRACKED_KEYS) prune();
      for (const key of [`ip:${ip}`, `email:${email}`]) {
        const entry = current(key);
        if (entry) entry.count += 1;
        else entries.set(key, { count: 1, resetAt: now() + windowMs });
      }
    },
    /** Clears the e-mail's failures after a successful login. */
    succeed({ email }) {
      entries.delete(`email:${email}`);
    },
  };
}
