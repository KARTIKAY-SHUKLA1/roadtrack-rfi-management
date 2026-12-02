import { z } from 'zod';

/**
 * JWT secrets that ship in this repository (Compose defaults, .env.example).
 * They are fine for local development and are refused in production.
 */
export const DEVELOPMENT_JWT_SECRETS = Object.freeze([
  'roadtrack-dev-only-jwt-secret-not-for-production',
  'change_me_to_a_random_string_of_at_least_32_bytes',
]);

/** Minimum JWT secret size (ARCHITECTURE §15: HS256 secret ≥ 32 bytes). */
export const MIN_JWT_SECRET_BYTES = 32;

/** Origins the SPA is served from in local development (nginx, Vite). */
const DEVELOPMENT_ORIGINS = 'http://localhost:8080,http://localhost:5173';

const originSchema = z
  .string()
  .trim()
  .refine((value) => {
    try {
      const url = new URL(value);
      // An origin is scheme://host[:port] with nothing after it. Scheme and
      // host are case-insensitive, so compare in lower case.
      return (
        (url.protocol === 'http:' || url.protocol === 'https:') &&
        url.origin === value.replace(/\/$/, '').toLowerCase()
      );
    } catch {
      return false;
    }
  }, 'each ALLOWED_ORIGINS entry must be an origin such as https://roadtrack.example.com')
  .transform((value) => new URL(value).origin);

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    DATABASE_URL: z
      .string({ error: 'DATABASE_URL is required' })
      .regex(/^postgres(ql)?:\/\//, 'DATABASE_URL must be a postgres:// or postgresql:// URL'),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    APP_VERSION: z.string().min(1).default('0.1.0'),
    JWT_SECRET: z
      .string({ error: 'JWT_SECRET is required' })
      .refine(
        (value) => Buffer.byteLength(value, 'utf8') >= MIN_JWT_SECRET_BYTES,
        `JWT_SECRET must be at least ${MIN_JWT_SECRET_BYTES} bytes`,
      ),
    // Comma-separated origins allowed to send writes (Origin/Referer check).
    ALLOWED_ORIGINS: z.string().optional(),
    // Which proxies to trust for X-Forwarded-For (client IP for the login
    // rate limiter): Express 'trust proxy' syntax, a hop count (e.g. "2"
    // behind Vercel -> Render) or names/CIDRs. Default: the nginx hop.
    TRUST_PROXY: z
      .string()
      .trim()
      .min(1)
      .default('loopback, uniquelocal')
      .transform((v) => (/^\d+$/.test(v) ? Number(v) : v)),
  })
  .transform((env, ctx) => {
    const production = env.NODE_ENV === 'production';
    const rawOrigins = env.ALLOWED_ORIGINS ?? (production ? '' : DEVELOPMENT_ORIGINS);
    const entries = rawOrigins
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const origins = [];
    for (const entry of entries) {
      const parsed = originSchema.safeParse(entry);
      if (!parsed.success) {
        ctx.addIssue({
          code: 'custom',
          path: ['ALLOWED_ORIGINS'],
          message: parsed.error.issues[0].message,
        });
        return z.NEVER;
      }
      origins.push(parsed.data);
    }
    if (origins.length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['ALLOWED_ORIGINS'],
        message: 'ALLOWED_ORIGINS is required in production',
      });
      return z.NEVER;
    }
    if (production) {
      for (const problem of productionProblems(env.JWT_SECRET, origins)) {
        ctx.addIssue({ code: 'custom', path: [problem.path], message: problem.message });
      }
    }
    const { ALLOWED_ORIGINS: _ignored, ...rest } = env;
    return { ...rest, ALLOWED_ORIGINS: Object.freeze(origins) };
  });

/**
 * Production-only rules (ARCHITECTURE §15 "Production guard"): no secret
 * that ships in this repository, no low-variety secret, and HTTPS origins
 * only (cookies are Secure in production).
 */
function productionProblems(secret, origins) {
  const problems = [];
  const lowered = secret.toLowerCase();
  if (
    DEVELOPMENT_JWT_SECRETS.includes(secret) ||
    /change[_-]?me|dev[_-]?only|example|placeholder/.test(lowered)
  ) {
    problems.push({
      path: 'JWT_SECRET',
      message: 'JWT_SECRET is a development default or placeholder; set a random secret',
    });
  } else if (new Set(secret).size < 12) {
    problems.push({
      path: 'JWT_SECRET',
      message: 'JWT_SECRET has too little variety; use at least 32 random bytes',
    });
  }
  for (const origin of origins) {
    if (!origin.startsWith('https://')) {
      problems.push({
        path: 'ALLOWED_ORIGINS',
        message: `production origins must use https (got ${origin})`,
      });
    }
  }
  return problems;
}

/**
 * Validates configuration once at start-up and fails fast with a readable
 * message, so a misconfigured container never starts half-working.
 * Secret values are never included in the message.
 */
export function loadEnv(source = process.env) {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues
      .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${problems}`);
  }
  return Object.freeze(result.data);
}
