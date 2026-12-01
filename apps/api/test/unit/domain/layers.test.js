import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { ERROR_CODES } from '@roadtrack/shared';
import {
  assertValidLayerOrder,
  layersAbove,
  lowerLayerOf,
  orderLayers,
} from '../../../src/domain/layers.js';
import { DomainError } from '../../../src/domain/errors.js';
import * as domain from '../../../src/domain/index.js';

// The six PDF layers as test data. In the application they come from the
// database; the domain never hard-codes them.
const PDF_LAYERS = [
  { id: 1, code: 'EMBANKMENT', name: 'Embankment', sequence: 1 },
  { id: 2, code: 'SUBGRADE', name: 'Subgrade', sequence: 2 },
  { id: 3, code: 'GSB', name: 'Granular Sub-Base', sequence: 3 },
  { id: 4, code: 'WMM', name: 'Wet Mix Macadam', sequence: 4 },
  { id: 5, code: 'DBM', name: 'Dense Bituminous Macadam', sequence: 5 },
  { id: 6, code: 'BC', name: 'Bituminous Concrete', sequence: 6 },
];
const SHUFFLED = [
  PDF_LAYERS[3],
  PDF_LAYERS[0],
  PDF_LAYERS[5],
  PDF_LAYERS[2],
  PDF_LAYERS[4],
  PDF_LAYERS[1],
];
const codes = (layers) => layers.map((l) => l.code);
const ID = { EMBANKMENT: 1, SUBGRADE: 2, GSB: 3, WMM: 4, DBM: 5, BC: 6 };

function problemsOf(fn) {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(DomainError);
    expect(err.code).toBe(ERROR_CODES.VALIDATION);
    return err.details.problems;
  }
  throw new Error('expected a DomainError');
}

describe('orderLayers', () => {
  it('sorts bottom (lowest sequence) to top', () => {
    expect(codes(orderLayers(SHUFFLED))).toEqual([
      'EMBANKMENT',
      'SUBGRADE',
      'GSB',
      'WMM',
      'DBM',
      'BC',
    ]);
  });

  it('returns frozen copies and does not modify the input', () => {
    const input = SHUFFLED.map((l) => ({ ...l }));
    const snapshot = JSON.stringify(input);
    const ordered = orderLayers(input);
    expect(JSON.stringify(input)).toBe(snapshot);
    expect(Object.isFrozen(ordered)).toBe(true);
    expect(ordered.every(Object.isFrozen)).toBe(true);
    expect(ordered[0]).not.toBe(input[1]);
  });

  it('allows gaps and any whole-number sequences; only the order matters', () => {
    const layers = [
      { id: 7, code: 'TOP', sequence: 300 },
      { id: 8, code: 'BOTTOM', sequence: -5 },
      { id: 9, code: 'MIDDLE', sequence: 20 },
    ];
    expect(codes(orderLayers(layers))).toEqual(['BOTTOM', 'MIDDLE', 'TOP']);
  });

  it('accepts a single layer', () => {
    expect(codes(orderLayers([{ id: 1, code: 'ONLY', sequence: 1 }]))).toEqual(['ONLY']);
  });
});

describe('assertValidLayerOrder: rejected configurations', () => {
  it.each([
    ['not an array', { id: 1 }, /must be an array/],
    ['null', null, /must be an array/],
    ['an empty list', [], /At least one layer is required/],
    ['a null layer', [null], /must be an object/],
    ['an array as a layer', [[1, 'GSB', 1]], /must be an object/],
  ])('%s', (_label, layers, pattern) => {
    expect(problemsOf(() => assertValidLayerOrder(layers))[0]).toMatch(pattern);
  });

  it.each([
    ['missing', undefined],
    ['null', null],
    ['fractional', 1.5],
    ['text', '1'],
    ['NaN', Number.NaN],
    ['unsafe integer', Number.MAX_SAFE_INTEGER + 1],
  ])('rejects a %s sequence', (_label, sequence) => {
    const problems = problemsOf(() => assertValidLayerOrder([{ id: 1, code: 'GSB', sequence }]));
    expect(problems).toEqual([expect.stringMatching(/missing or invalid sequence/)]);
  });

  it('rejects a duplicate sequence and names both positions', () => {
    const problems = problemsOf(() =>
      orderLayers([
        { id: 1, code: 'GSB', sequence: 3 },
        { id: 2, code: 'WMM', sequence: 3 },
      ]),
    );
    expect(problems).toEqual(['Layer at position 1 repeats sequence 3 already used at position 0']);
  });

  it('rejects duplicate ids and duplicate codes', () => {
    expect(
      problemsOf(() =>
        orderLayers([
          { id: 1, code: 'GSB', sequence: 1 },
          { id: 1, code: 'WMM', sequence: 2 },
        ]),
      ),
    ).toEqual([expect.stringMatching(/repeats id 1/)]);
    expect(
      problemsOf(() =>
        orderLayers([
          { id: 1, code: 'GSB', sequence: 1 },
          { id: 2, code: 'GSB', sequence: 2 },
        ]),
      ),
    ).toEqual([expect.stringMatching(/repeats code "GSB"/)]);
  });

  it.each([
    ['zero id', { id: 0, code: 'GSB', sequence: 1 }, /invalid id/],
    ['negative id', { id: -1, code: 'GSB', sequence: 1 }, /invalid id/],
    ['text id', { id: '1', code: 'GSB', sequence: 1 }, /invalid id/],
    ['empty code', { id: 1, code: '', sequence: 1 }, /invalid code/],
    ['blank code', { id: 1, code: '  ', sequence: 1 }, /invalid code/],
    ['missing code', { id: 1, sequence: 1 }, /invalid code/],
  ])('rejects a layer with %s', (_label, layer, pattern) => {
    expect(problemsOf(() => assertValidLayerOrder([layer]))[0]).toMatch(pattern);
  });

  it('reports every problem at once, not just the first', () => {
    const problems = problemsOf(() =>
      assertValidLayerOrder([
        { id: 1, code: 'GSB', sequence: 1 },
        { id: 1, code: '', sequence: 1 },
        { id: 3, code: 'BC' },
      ]),
    );
    expect(problems).toHaveLength(4);
    expect(problems.join('\n')).toMatch(/invalid code/);
    expect(problems.join('\n')).toMatch(/repeats id 1/);
    expect(problems.join('\n')).toMatch(/repeats sequence 1/);
    expect(problems.join('\n')).toMatch(/missing or invalid sequence/);
  });

  it('puts the first problem in the message for humans', () => {
    expect(() => assertValidLayerOrder([])).toThrow(
      'Invalid layer configuration: At least one layer is required',
    );
  });

  it('accepts the PDF layers', () => {
    expect(() => assertValidLayerOrder(PDF_LAYERS)).not.toThrow();
  });
});

describe('lowerLayerOf', () => {
  it.each([
    ['SUBGRADE', 'EMBANKMENT'],
    ['GSB', 'SUBGRADE'],
    ['WMM', 'GSB'],
    ['DBM', 'WMM'],
    ['BC', 'DBM'],
  ])('below %s is %s', (layer, below) => {
    expect(lowerLayerOf(SHUFFLED, ID[layer]).code).toBe(below);
  });

  it('returns null for the bottom layer (no prerequisite, BR-30)', () => {
    expect(lowerLayerOf(SHUFFLED, ID.EMBANKMENT)).toBeNull();
  });

  it('uses the configured order, not ids or input position', () => {
    const layers = [
      { id: 10, code: 'A', sequence: 30 },
      { id: 20, code: 'B', sequence: 10 },
      { id: 30, code: 'C', sequence: 20 },
    ];
    expect(lowerLayerOf(layers, 10).code).toBe('C');
    expect(lowerLayerOf(layers, 30).code).toBe('B');
    expect(lowerLayerOf(layers, 20)).toBeNull();
  });

  it('rejects an unknown layer id', () => {
    try {
      lowerLayerOf(PDF_LAYERS, 99);
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(DomainError);
      expect(err.code).toBe(ERROR_CODES.VALIDATION);
      expect(err.message).toBe('Unknown layer id 99');
      expect(err.details).toEqual({ layerId: 99 });
    }
  });

  it('validates the configuration first', () => {
    expect(() => lowerLayerOf([], 1)).toThrow(DomainError);
  });
});

describe('layersAbove', () => {
  it('lists every layer above, nearest first (the Variant B cascade order)', () => {
    expect(codes(layersAbove(SHUFFLED, ID.GSB))).toEqual(['WMM', 'DBM', 'BC']);
  });

  it('is empty for the top layer and has all others for the bottom layer', () => {
    expect(layersAbove(SHUFFLED, ID.BC)).toEqual([]);
    expect(codes(layersAbove(SHUFFLED, ID.EMBANKMENT))).toEqual([
      'SUBGRADE',
      'GSB',
      'WMM',
      'DBM',
      'BC',
    ]);
  });

  it('returns a frozen list', () => {
    expect(Object.isFrozen(layersAbove(PDF_LAYERS, ID.GSB))).toBe(true);
  });

  it('rejects an unknown layer id', () => {
    expect(() => layersAbove(PDF_LAYERS, 0)).toThrow('Unknown layer id 0');
  });
});

// ---------- property tests ----------
// Random valid configurations (unique ids, codes and sequences, any order),
// checked against an independent definition of "below" and "above".
const configArb = fc
  .uniqueArray(fc.integer({ min: -1000, max: 1000 }), { minLength: 1, maxLength: 8 })
  .chain((sequences) =>
    fc.shuffledSubarray(
      sequences.map((sequence, i) => ({ id: i + 1, code: `L${i + 1}`, sequence })),
      { minLength: sequences.length, maxLength: sequences.length },
    ),
  );

describe('layer ordering (properties)', () => {
  it('orders by sequence regardless of input order', () => {
    fc.assert(
      fc.property(configArb, (layers) => {
        const ordered = orderLayers(layers);
        const sequences = ordered.map((l) => l.sequence);
        expect(sequences).toEqual([...sequences].sort((a, b) => a - b));
        expect(orderLayers([...layers].reverse())).toEqual(ordered);
      }),
      { numRuns: 300 },
    );
  });

  it('the layer below is the one with the largest smaller sequence', () => {
    fc.assert(
      fc.property(configArb, (layers) => {
        for (const layer of layers) {
          const smaller = layers.filter((l) => l.sequence < layer.sequence);
          const expected = smaller.length
            ? smaller.reduce((a, b) => (b.sequence > a.sequence ? b : a))
            : null;
          expect(lowerLayerOf(layers, layer.id)?.id ?? null).toBe(expected?.id ?? null);
        }
      }),
      { numRuns: 300 },
    );
  });

  it('every other layer is either below or above, and above lists are nearest first', () => {
    fc.assert(
      fc.property(configArb, (layers) => {
        for (const layer of layers) {
          const above = layersAbove(layers, layer.id);
          const belowCount = layers.filter((l) => l.sequence < layer.sequence).length;
          expect(above.length + belowCount + 1).toBe(layers.length);
          expect(above.every((l) => l.sequence > layer.sequence)).toBe(true);
          if (above.length > 0) expect(lowerLayerOf(layers, above[0].id).id).toBe(layer.id);
        }
      }),
      { numRuns: 300 },
    );
  });

  it('rejects any configuration that repeats a sequence', () => {
    fc.assert(
      fc.property(configArb, fc.nat(), (layers, pick) => {
        const copy = layers[pick % layers.length];
        const withDuplicate = [...layers, { id: 9999, code: 'DUP', sequence: copy.sequence }];
        expect(() => orderLayers(withDuplicate)).toThrow(/repeats sequence/);
      }),
      { numRuns: 300 },
    );
  });
});

describe('error messages for values JSON cannot print', () => {
  it('still names the offending value (e.g. a BigInt sequence)', () => {
    const problems = problemsOf(() =>
      assertValidLayerOrder([{ id: 1, code: 'GSB', sequence: 3n }]),
    );
    expect(problems).toEqual([
      'Layer at position 0 has a missing or invalid sequence 3: use a whole number',
    ]);
  });
});

describe('domain entry point', () => {
  it('re-exports layer functions', () => {
    expect(domain.assertValidLayerOrder).toBe(assertValidLayerOrder);
    expect(domain.orderLayers).toBe(orderLayers);
    expect(domain.lowerLayerOf).toBe(lowerLayerOf);
    expect(domain.layersAbove).toBe(layersAbove);
  });
});
