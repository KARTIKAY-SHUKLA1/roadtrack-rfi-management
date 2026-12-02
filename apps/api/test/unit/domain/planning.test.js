import { describe, expect, it } from 'vitest';
import {
  dateReaching,
  daysBehind,
  isMonth,
  monthOf,
  monthStart,
  nextMonth,
  plannedCumulativeAt,
} from '../../../src/domain/planning.js';

const DAY = 86_400_000;
// IST is UTC+05:30: November 2026 starts at 2026-10-31T18:30:00Z
const NOV = Date.parse('2026-10-31T18:30:00Z');
const DEC = Date.parse('2026-11-30T18:30:00Z');
const JAN = Date.parse('2026-12-31T18:30:00Z');
const plan = [
  { month: '2026-12', plannedM: 600 }, // given out of order on purpose
  { month: '2026-11', plannedM: 300 },
];

describe('months (IST)', () => {
  it('validates YYYY-MM', () => {
    expect(isMonth('2026-11')).toBe(true);
    for (const bad of ['2026-13', '2026-1', '26-11', 2026, null]) expect(isMonth(bad)).toBe(false);
  });

  it('monthStart is midnight IST, nextMonth rolls the year', () => {
    expect(monthStart('2026-11')).toBe(NOV);
    expect(() => monthStart('2026-00')).toThrow(/YYYY-MM/);
    expect(nextMonth('2026-11')).toBe('2026-12');
    expect(nextMonth('2026-12')).toBe('2027-01');
  });

  it('monthOf uses IST: 2026-11-30T19:00Z is already December', () => {
    expect(monthOf(Date.parse('2026-11-30T18:00:00Z'))).toBe('2026-11');
    expect(monthOf(Date.parse('2026-11-30T19:00:00Z'))).toBe('2026-12');
  });
});

describe('plannedCumulativeAt', () => {
  it('is 0 before the plan, linear within a month, the total after it', () => {
    expect(plannedCumulativeAt(plan, NOV - 1)).toBe(0);
    expect(plannedCumulativeAt(plan, NOV)).toBe(0);
    expect(plannedCumulativeAt(plan, NOV + 15 * DAY)).toBeCloseTo(150, 6); // November: 30 days
    expect(plannedCumulativeAt(plan, DEC)).toBe(300);
    expect(plannedCumulativeAt(plan, DEC + (31 * DAY) / 2)).toBeCloseTo(600, 6);
    expect(plannedCumulativeAt(plan, JAN)).toBe(900);
    expect(plannedCumulativeAt(plan, JAN + 100 * DAY)).toBe(900);
    expect(plannedCumulativeAt([], NOV)).toBe(0);
  });
});

describe('dateReaching', () => {
  it('interpolates inside the month that reaches the value', () => {
    expect(dateReaching(plan, 150)).toBeCloseTo(NOV + 15 * DAY, 0);
    expect(dateReaching(plan, 300)).toBe(DEC);
    expect(dateReaching(plan, 900)).toBe(JAN);
  });

  it('returns the plan start for 0, null beyond the plan or without one', () => {
    expect(dateReaching(plan, 0)).toBe(NOV);
    expect(dateReaching(plan, 901)).toBeNull();
    expect(dateReaching([], 10)).toBeNull();
  });

  it('skips months that plan nothing', () => {
    const gaps = [
      { month: '2026-11', plannedM: 0 },
      { month: '2026-12', plannedM: 310 },
    ];
    expect(dateReaching(gaps, 155)).toBeCloseTo(DEC + 15.5 * DAY, 0);
  });
});

describe('daysBehind', () => {
  it('is null without a plan and 0 when on or ahead of plan', () => {
    expect(daysBehind([], 0, DEC)).toBeNull();
    expect(daysBehind(plan, 300, DEC)).toBe(0);
    expect(daysBehind(plan, 1000, DEC)).toBe(0);
  });

  it('counts whole days since the plan reached the actual metres', () => {
    // on 1 Dec (IST) the plan expects 300 m; 150 m were planned 15 days earlier
    expect(daysBehind(plan, 150, DEC)).toBe(15);
    // nothing done: behind since the plan started (30 days)
    expect(daysBehind(plan, 0, DEC)).toBe(30);
  });
});
