// Cookie names and attributes (src/auth/cookies.js, ARCHITECTURE §15, DEC-27)
// and the Cookie header parser used by the session middleware.
import { describe, expect, it } from 'vitest';
import { cookieSettings, parseCookies } from '../../../src/auth/cookies.js';

describe('cookieSettings', () => {
  it('production: __Host- names, Secure, HttpOnly, SameSite=Strict, Path=/, 8 h', () => {
    const c = cookieSettings({ production: true });
    expect(c.sessionName).toBe('__Host-rt_session');
    expect(c.csrfName).toBe('__Host-rt_csrf');
    const expected = {
      httpOnly: true,
      sameSite: 'strict',
      secure: true,
      path: '/',
      maxAge: 8 * 3600 * 1000,
    };
    expect(c.session).toEqual(expected);
    expect(c.csrf).toEqual(expected);
    expect(c.clear).toEqual({ httpOnly: true, sameSite: 'strict', secure: true, path: '/' });
  });

  it('development and tests: plain names, not Secure, otherwise identical', () => {
    const c = cookieSettings({ production: false });
    expect(c.sessionName).toBe('rt_session');
    expect(c.csrfName).toBe('rt_csrf');
    const expected = {
      httpOnly: true,
      sameSite: 'strict',
      secure: false,
      path: '/',
      maxAge: 28_800_000,
    };
    expect(c.session).toEqual(expected);
    expect(c.csrf).toEqual(expected);
    expect(c.clear).toEqual({ httpOnly: true, sameSite: 'strict', secure: false, path: '/' });
  });

  it('never sets a Domain (required by the __Host- prefix)', () => {
    for (const production of [true, false]) {
      const c = cookieSettings({ production });
      for (const opts of [c.session, c.csrf, c.clear]) expect(opts).not.toHaveProperty('domain');
    }
  });

  it('is frozen', () => {
    const c = cookieSettings({ production: true });
    expect(Object.isFrozen(c)).toBe(true);
    expect(Object.isFrozen(c.session)).toBe(true);
    expect(Object.isFrozen(c.csrf)).toBe(true);
    expect(Object.isFrozen(c.clear)).toBe(true);
  });
});

describe('parseCookies', () => {
  it.each([undefined, null, '', 42, {}])('returns an empty map for %s', (header) => {
    expect(Object.keys(parseCookies(header))).toEqual([]);
  });

  it('parses name=value pairs, trimming whitespace', () => {
    expect({ ...parseCookies('a=1; b=2;c=3 ;  d = 4 ') }).toEqual({
      a: '1',
      b: '2',
      c: '3',
      d: '4',
    });
  });

  it('keeps "=" inside a value (base64 padding, JWT)', () => {
    expect(parseCookies('t=abc==; j=x.y.z')).toMatchObject({ t: 'abc==', j: 'x.y.z' });
  });

  it('skips malformed pairs', () => {
    const cookies = parseCookies('novalue; =orphan; ;;; ok=yes; =; also');
    expect({ ...cookies }).toEqual({ ok: 'yes' });
  });

  it('accepts an empty value', () => {
    expect({ ...parseCookies('empty=; x=1') }).toEqual({ empty: '', x: '1' });
  });

  it('strips one pair of surrounding double quotes', () => {
    expect(parseCookies('q="quoted value"').q).toBe('quoted value');
    expect(parseCookies('q=""').q).toBe('');
    expect(parseCookies('q="').q).toBe('"');
    expect(parseCookies('q="half').q).toBe('"half');
  });

  it('percent-decodes values', () => {
    expect(parseCookies('n=a%20b%3Dc').n).toBe('a b=c');
  });

  it('ignores a cookie with invalid percent-encoding, keeping the others', () => {
    const cookies = parseCookies('bad=%E0%A4%A; good=1; worse=%zz');
    expect({ ...cookies }).toEqual({ good: '1' });
  });

  it('first value wins for a repeated name', () => {
    expect(parseCookies('rt_session=first; rt_session=second').rt_session).toBe('first');
  });

  it('is case-sensitive in names', () => {
    expect({ ...parseCookies('RT_SESSION=a; rt_session=b') }).toEqual({
      RT_SESSION: 'a',
      rt_session: 'b',
    });
  });

  it('treats prototype keys as ordinary cookies and never pollutes Object.prototype', () => {
    const cookies = parseCookies(
      '__proto__=polluted; constructor=c; toString=t; hasOwnProperty=h; x=1',
    );
    expect(Object.getPrototypeOf(cookies)).toBeNull();
    expect(cookies.__proto__).toBe('polluted');
    expect(cookies.constructor).toBe('c');
    expect(cookies.toString).toBe('t');
    expect(cookies.x).toBe('1');
    expect({}.polluted).toBeUndefined();
    expect(Object.prototype.toString).toBeTypeOf('function');
  });

  it('a missing cookie is undefined even when its name is an Object.prototype key', () => {
    const cookies = parseCookies('x=1');
    expect(cookies.constructor).toBeUndefined();
    expect(cookies.__proto__).toBeUndefined();
    expect(cookies.rt_session).toBeUndefined();
  });
});
