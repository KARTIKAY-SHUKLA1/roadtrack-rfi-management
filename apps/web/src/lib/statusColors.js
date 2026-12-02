// The strip vocabulary (ARCHITECTURE §10, BR-43), one place for every screen
// that paints progress: the strip view, the dashboard and the legends.
// Variant B is made visible by two colours used nowhere else: AT_RISK orange
// (approved, but the layer below was revoked) and REVOKED dark red.
import { STRIP_STATUS } from '@roadtrack/shared';

/** Priority / legend order (the strip painter's order). */
export const STRIP_ORDER = Object.freeze([
  STRIP_STATUS.REVOKED,
  STRIP_STATUS.AT_RISK,
  STRIP_STATUS.APPROVED,
  STRIP_STATUS.UNDER_INSPECTION,
  STRIP_STATUS.REJECTED,
  STRIP_STATUS.NOT_STARTED,
]);

/**
 * fill: SVG colour; pattern: an SVG pattern id drawn on top (texture, so
 * orange "at risk" never relies on hue alone next to amber); swatch: Tailwind
 * classes for HTML legends; text: a readable ink on the fill.
 */
export const STRIP_STYLE = Object.freeze({
  [STRIP_STATUS.REVOKED]: {
    label: 'Revoked',
    description: 'Approval withdrawn after a failed lab test; rework pending',
    fill: '#7f1d1d',
    pattern: null,
    swatch: 'bg-red-900',
  },
  [STRIP_STATUS.AT_RISK]: {
    label: 'At risk',
    description: 'Approved, but the layer below was revoked here',
    fill: '#f97316',
    pattern: 'strip-hatch-at-risk',
    swatch:
      'bg-orange-500 bg-[repeating-linear-gradient(135deg,transparent_0_3px,rgba(124,45,18,0.55)_3px_5px)]',
  },
  [STRIP_STATUS.APPROVED]: {
    label: 'Approved',
    description: 'Certified (km done)',
    fill: '#16a34a',
    pattern: null,
    swatch: 'bg-green-600',
  },
  [STRIP_STATUS.UNDER_INSPECTION]: {
    label: 'Under inspection',
    description: 'Submitted, scheduled or inspected; awaiting a decision',
    fill: '#fbbf24',
    pattern: null,
    swatch: 'bg-amber-400',
  },
  [STRIP_STATUS.REJECTED]: {
    label: 'Rejected',
    description: 'Rejected; a revision is due',
    fill: '#dc2626',
    pattern: null,
    swatch: 'bg-red-600',
  },
  [STRIP_STATUS.NOT_STARTED]: {
    label: 'Not started',
    description: 'No RFI in progress',
    fill: '#e2e8f0',
    pattern: null,
    swatch: 'bg-slate-200',
  },
});

export const stripStyle = (status) => STRIP_STYLE[status] ?? STRIP_STYLE[STRIP_STATUS.NOT_STARTED];
