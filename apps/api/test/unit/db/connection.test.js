import { describe, expect, it } from 'vitest';
import { withUtcSession } from '../../../src/db/connection.js';

const optionsOf = (url) => new URL(url).searchParams.get('options');

describe('withUtcSession', () => {
  it('adds the UTC pin to a URL without options', () => {
    const url = withUtcSession('postgresql://u:p@db:5432/roadtrack');
    expect(optionsOf(url)).toBe('-c TimeZone=UTC');
    expect(new URL(url).pathname).toBe('/roadtrack');
  });

  it('keeps existing options and appends the pin last, so it wins', () => {
    const url = withUtcSession('postgresql://u:p@db/rt?options=-c%20role%3Droadtrack_app');
    expect(optionsOf(url)).toBe('-c role=roadtrack_app -c TimeZone=UTC');
    const overridden = withUtcSession(
      'postgresql://u:p@db/rt?options=-c%20TimeZone%3DAsia%2FTokyo',
    );
    expect(optionsOf(overridden)).toBe('-c TimeZone=Asia/Tokyo -c TimeZone=UTC');
  });

  it('keeps credentials, host, port and other parameters', () => {
    const url = new URL(
      withUtcSession('postgresql://us%40r:p%3Ass@db.local:6543/rt?sslmode=require'),
    );
    expect(url.username).toBe('us%40r');
    expect(url.password).toBe('p%3Ass');
    expect(url.host).toBe('db.local:6543');
    expect(url.searchParams.get('sslmode')).toBe('require');
  });
});
