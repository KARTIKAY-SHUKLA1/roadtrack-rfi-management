// Login rate limiting (src/auth/rateLimit.js, DEC-28): failed logins are
// counted per IP and per e-mail in a fixed window; a key over its limit is
// blocked until the window ends. Clock injected, no sleeps.
import { describe, expect, it } from 'vitest';
import {
  LOGIN_WINDOW_MS,
  MAX_FAILURES_PER_EMAIL,
  MAX_FAILURES_PER_IP,
  createLoginLimiter,
} from '../../../src/auth/rateLimit.js';

function clock(start = 1_000_000) {
  let t = start;
  return {
    now: () => t,
    advance: (ms) => {
      t += ms;
    },
  };
}

const failTimes = (limiter, attempt, n) => {
  for (let i = 0; i < n; i += 1) limiter.fail(attempt);
};

describe('defaults', () => {
  it('15-minute window, 5 failures per e-mail, 20 per IP', () => {
    expect(LOGIN_WINDOW_MS).toBe(15 * 60 * 1000);
    expect(MAX_FAILURES_PER_EMAIL).toBe(5);
    expect(MAX_FAILURES_PER_IP).toBe(20);
  });

  it('uses the defaults when built without options', () => {
    const c = clock();
    const limiter = createLoginLimiter({ now: c.now });
    const attempt = { ip: '10.0.0.1', email: 'a@x.test' };
    failTimes(limiter, attempt, 4);
    expect(limiter.retryAfter(attempt)).toBe(0);
    limiter.fail(attempt);
    expect(limiter.retryAfter(attempt)).toBe(900);
  });

  it('works with the real clock', () => {
    const limiter = createLoginLimiter();
    const attempt = { ip: '10.0.0.9', email: 'real@x.test' };
    expect(limiter.retryAfter(attempt)).toBe(0);
    failTimes(limiter, attempt, 5);
    const wait = limiter.retryAfter(attempt);
    expect(wait).toBeGreaterThan(895);
    expect(wait).toBeLessThanOrEqual(900);
  });
});

describe('per e-mail', () => {
  it('blocks the e-mail from any IP after maxPerEmail failures', () => {
    const c = clock();
    const limiter = createLoginLimiter({ now: c.now, maxPerEmail: 3, maxPerIp: 100 });
    limiter.fail({ ip: '10.0.0.1', email: 'victim@x.test' });
    limiter.fail({ ip: '10.0.0.2', email: 'victim@x.test' });
    expect(limiter.retryAfter({ ip: '10.0.0.3', email: 'victim@x.test' })).toBe(0);
    limiter.fail({ ip: '10.0.0.3', email: 'victim@x.test' });
    expect(limiter.retryAfter({ ip: '10.0.0.99', email: 'victim@x.test' })).toBe(900);
    // other e-mails from the same IPs are not affected
    expect(limiter.retryAfter({ ip: '10.0.0.1', email: 'other@x.test' })).toBe(0);
  });

  it('a success clears the e-mail counter', () => {
    const c = clock();
    const limiter = createLoginLimiter({ now: c.now, maxPerEmail: 3, maxPerIp: 100 });
    const attempt = { ip: '10.0.0.1', email: 'u@x.test' };
    failTimes(limiter, attempt, 2);
    limiter.succeed(attempt);
    failTimes(limiter, attempt, 2);
    expect(limiter.retryAfter(attempt)).toBe(0);
    limiter.fail(attempt);
    expect(limiter.retryAfter(attempt)).toBeGreaterThan(0);
  });

  it('a success also lifts an existing e-mail block', () => {
    const c = clock();
    const limiter = createLoginLimiter({ now: c.now, maxPerEmail: 2, maxPerIp: 100 });
    const attempt = { ip: '10.0.0.1', email: 'u@x.test' };
    failTimes(limiter, attempt, 2);
    expect(limiter.retryAfter(attempt)).toBe(900);
    limiter.succeed(attempt);
    expect(limiter.retryAfter(attempt)).toBe(0);
  });
});

describe('per IP', () => {
  it('blocks the IP for every e-mail after maxPerIp failures', () => {
    const c = clock();
    const limiter = createLoginLimiter({ now: c.now, maxPerEmail: 100, maxPerIp: 4 });
    for (let i = 0; i < 3; i += 1) limiter.fail({ ip: '10.0.0.7', email: `u${i}@x.test` });
    expect(limiter.retryAfter({ ip: '10.0.0.7', email: 'fresh@x.test' })).toBe(0);
    limiter.fail({ ip: '10.0.0.7', email: 'u3@x.test' });
    expect(limiter.retryAfter({ ip: '10.0.0.7', email: 'fresh@x.test' })).toBe(900);
    // another IP is unaffected
    expect(limiter.retryAfter({ ip: '10.0.0.8', email: 'fresh@x.test' })).toBe(0);
  });

  it('a success does not clear the IP counter', () => {
    const c = clock();
    const limiter = createLoginLimiter({ now: c.now, maxPerEmail: 100, maxPerIp: 3 });
    const attempt = { ip: '10.0.0.7', email: 'u@x.test' };
    failTimes(limiter, attempt, 2);
    limiter.succeed(attempt);
    limiter.fail({ ip: '10.0.0.7', email: 'other@x.test' });
    expect(limiter.retryAfter({ ip: '10.0.0.7', email: 'third@x.test' })).toBe(900);
    limiter.succeed(attempt);
    expect(limiter.retryAfter(attempt)).toBe(900);
  });
});

describe('window', () => {
  it('Retry-After counts down in whole seconds (rounded up)', () => {
    const c = clock();
    const limiter = createLoginLimiter({ now: c.now, maxPerEmail: 1 });
    const attempt = { ip: '10.0.0.1', email: 'u@x.test' };
    limiter.fail(attempt);
    expect(limiter.retryAfter(attempt)).toBe(900);
    c.advance(1);
    expect(limiter.retryAfter(attempt)).toBe(900);
    c.advance(999);
    expect(limiter.retryAfter(attempt)).toBe(899);
    c.advance(LOGIN_WINDOW_MS - 1000 - 1);
    expect(limiter.retryAfter(attempt)).toBe(1);
  });

  it('the block ends exactly when the window ends', () => {
    const c = clock();
    const limiter = createLoginLimiter({ now: c.now, maxPerEmail: 2, windowMs: 60_000 });
    const attempt = { ip: '10.0.0.1', email: 'u@x.test' };
    failTimes(limiter, attempt, 2);
    c.advance(59_999);
    expect(limiter.retryAfter(attempt)).toBe(1);
    c.advance(1);
    expect(limiter.retryAfter(attempt)).toBe(0);
  });

  it('the window is fixed from the first failure and a new one starts after it', () => {
    const c = clock();
    const limiter = createLoginLimiter({ now: c.now, maxPerEmail: 3, windowMs: 60_000 });
    const attempt = { ip: '10.0.0.1', email: 'u@x.test' };
    limiter.fail(attempt);
    c.advance(50_000);
    limiter.fail(attempt);
    c.advance(10_000); // first window over: counts reset
    limiter.fail(attempt);
    limiter.fail(attempt);
    expect(limiter.retryAfter(attempt)).toBe(0);
    limiter.fail(attempt);
    expect(limiter.retryAfter(attempt)).toBe(60);
  });

  it('reports the longer of the IP and e-mail waits', () => {
    const c = clock();
    const limiter = createLoginLimiter({
      now: c.now,
      maxPerEmail: 2,
      maxPerIp: 2,
      windowMs: 100_000,
    });
    limiter.fail({ ip: 'ip-a', email: 'one@x.test' });
    c.advance(40_000);
    limiter.fail({ ip: 'ip-a', email: 'two@x.test' }); // ip-a blocked until t0+100 s
    limiter.fail({ ip: 'ip-b', email: 'two@x.test' }); // two@ blocked until t0+140 s
    expect(limiter.retryAfter({ ip: 'ip-a', email: 'two@x.test' })).toBe(100);
    expect(limiter.retryAfter({ ip: 'ip-a', email: 'free@x.test' })).toBe(60);
    expect(limiter.retryAfter({ ip: 'ip-c', email: 'two@x.test' })).toBe(100);
  });
});

describe('isolation', () => {
  it('limiters do not share state', () => {
    const c = clock();
    const a = createLoginLimiter({ now: c.now, maxPerEmail: 1 });
    const b = createLoginLimiter({ now: c.now, maxPerEmail: 1 });
    a.fail({ ip: '1', email: 'u@x.test' });
    expect(a.retryAfter({ ip: '1', email: 'u@x.test' })).toBeGreaterThan(0);
    expect(b.retryAfter({ ip: '1', email: 'u@x.test' })).toBe(0);
  });

  it('IP and e-mail keys cannot collide', () => {
    const c = clock();
    const limiter = createLoginLimiter({ now: c.now, maxPerEmail: 1, maxPerIp: 100 });
    limiter.fail({ ip: 'same', email: 'same' });
    // "same" as an IP has 1 of 100 failures; as an e-mail it is blocked
    expect(limiter.retryAfter({ ip: 'same', email: 'different' })).toBe(0);
  });

  it('stays usable after many distinct keys (memory cap)', () => {
    const c = clock();
    const limiter = createLoginLimiter({ now: c.now, maxPerEmail: 2, maxPerIp: 1_000_000 });
    for (let i = 0; i < 12_000; i += 1) limiter.fail({ ip: 'spray', email: `s${i}@x.test` });
    const attempt = { ip: '10.0.0.1', email: 'late@x.test' };
    failTimes(limiter, attempt, 2);
    expect(limiter.retryAfter(attempt)).toBe(900);
  });
});
