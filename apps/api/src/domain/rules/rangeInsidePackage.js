// Rule A (BR-01, BR-02): the range must be a valid half-open range in whole
// metres and lie entirely inside the package, [pkg.startM, pkg.endM).

import { ERROR_CODES, formatRange, isRange, subtract } from '@roadtrack/shared';
import { violation } from '../errors.js';
import { formatStretches } from './pipeline.js';

/** @param {object} ctx rule context (see pipeline.js) */
export function rangeInsidePackage(ctx) {
  const { range, pkg } = ctx;
  if (!isRange(range)) {
    return [
      violation(
        ERROR_CODES.INVALID_RANGE,
        'The range must be whole metres with start before end (minimum length 1 m)',
        { range },
      ),
    ];
  }

  const bounds = { start: pkg.startM, end: pkg.endM };
  const outside = subtract([range], [bounds]);
  if (outside.length === 0) return [];

  const label = pkg.code ? `package ${pkg.code}` : 'the package';
  return [
    violation(
      ERROR_CODES.RANGE_OUTSIDE_PACKAGE,
      `${formatRange(range)} extends outside ${label} (${formatRange(bounds)}) on ${formatStretches(outside)}`,
      { range, package: bounds, outside },
    ),
  ];
}
