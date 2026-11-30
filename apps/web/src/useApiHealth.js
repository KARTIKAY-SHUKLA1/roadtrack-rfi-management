import { useEffect, useState } from 'react';
import { HEALTH_PATH } from '@roadtrack/shared';

/**
 * Reads the API health endpoint once.
 * state: 'checking' | 'ok' | 'degraded' | 'unreachable'
 */
export function useApiHealth() {
  const [health, setHealth] = useState({ state: 'checking' });

  useEffect(() => {
    const controller = new AbortController();

    fetch(HEALTH_PATH, { signal: controller.signal, headers: { Accept: 'application/json' } })
      .then(async (res) => {
        const body = await res.json().catch(() => ({}));
        setHealth({
          state: res.ok && body.status === 'ok' ? 'ok' : 'degraded',
          db: body.db,
          version: body.version,
        });
      })
      .catch((err) => {
        if (err.name !== 'AbortError') setHealth({ state: 'unreachable' });
      });

    return () => controller.abort();
  }, []);

  return health;
}
