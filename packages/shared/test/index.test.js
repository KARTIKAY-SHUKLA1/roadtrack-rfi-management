import { describe, expect, it } from 'vitest';
import { API_PREFIX, HEALTH_PATH } from '../src/index.js';

describe('shared constants', () => {
  it('exposes a versioned API prefix', () => {
    expect(API_PREFIX).toBe('/api/v1');
  });

  it('derives the health path from the API prefix', () => {
    expect(HEALTH_PATH).toBe('/api/v1/health');
  });
});
