import pino from 'pino';

export function createLogger({ level = 'info' } = {}) {
  return pino({
    level,
    base: { service: 'roadtrack-api' },
    redact: {
      paths: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]'],
      censor: '[redacted]',
    },
  });
}
