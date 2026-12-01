// Road layer ordering (ARCHITECTURE §5 `layer`, §9 layer rule, §11 cascade).
//
// Layers are configuration data (admin-managed, global, frozen once RFIs
// exist), so the order is always passed in. A lower `sequence` means the
// layer is built first, closer to the ground: with the PDF layers,
// Embankment < Subgrade < GSB < WMM < DBM < BC.
//
// Validation mirrors the planned `layer` table: unique id, unique code and
// unique integer sequence. Gaps in the sequence (10, 20, 30) are allowed;
// only the relative order matters.

import { ERROR_CODES } from '@roadtrack/shared';
import { DomainError } from './errors.js';

const isPositiveId = (value) => Number.isSafeInteger(value) && value > 0;

function show(value) {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/** Collects every problem in a layer configuration (empty when valid). */
function findProblems(layers) {
  if (!Array.isArray(layers)) return [`Layers must be an array, got ${show(layers)}`];
  if (layers.length === 0) return ['At least one layer is required'];

  const problems = [];
  const seen = { id: new Map(), code: new Map(), sequence: new Map() };

  layers.forEach((layer, index) => {
    const where = `Layer at position ${index}`;
    if (layer === null || typeof layer !== 'object' || Array.isArray(layer)) {
      problems.push(`${where} must be an object, got ${show(layer)}`);
      return;
    }
    if (!isPositiveId(layer.id)) {
      problems.push(`${where} has an invalid id ${show(layer.id)}: use a positive whole number`);
    }
    if (typeof layer.code !== 'string' || layer.code.trim() === '') {
      problems.push(`${where} has an invalid code ${show(layer.code)}: use non-empty text`);
    }
    if (!Number.isSafeInteger(layer.sequence)) {
      problems.push(
        `${where} has a missing or invalid sequence ${show(layer.sequence)}: use a whole number`,
      );
    }
    for (const field of ['id', 'code', 'sequence']) {
      const value = layer[field];
      if (value === undefined) continue;
      if (seen[field].has(value)) {
        problems.push(
          `${where} repeats ${field} ${show(value)} already used at position ${seen[field].get(value)}`,
        );
      } else {
        seen[field].set(value, index);
      }
    }
  });

  return problems;
}

/**
 * Throws when a layer configuration is invalid: not a non-empty array, or a
 * layer with an invalid id, code or sequence, or a repeated id, code or
 * sequence.
 * @param {ReadonlyArray<import('./types.js').Layer>} layers
 * @throws {DomainError} VALIDATION, with every problem in details.problems
 */
export function assertValidLayerOrder(layers) {
  const problems = findProblems(layers);
  if (problems.length > 0) {
    throw new DomainError(ERROR_CODES.VALIDATION, `Invalid layer configuration: ${problems[0]}`, {
      problems,
    });
  }
}

/**
 * Validates a layer configuration and returns it sorted bottom-to-top.
 * The input is not modified; the result and its layers are frozen copies.
 * @param {ReadonlyArray<import('./types.js').Layer>} layers
 * @returns {ReadonlyArray<import('./types.js').Layer>} lowest sequence first
 * @throws {DomainError} VALIDATION (see assertValidLayerOrder)
 */
export function orderLayers(layers) {
  assertValidLayerOrder(layers);
  return Object.freeze(
    [...layers].sort((a, b) => a.sequence - b.sequence).map((layer) => Object.freeze({ ...layer })),
  );
}

function positionOf(ordered, layerId) {
  const index = ordered.findIndex((layer) => layer.id === layerId);
  if (index === -1) {
    throw new DomainError(ERROR_CODES.VALIDATION, `Unknown layer id ${show(layerId)}`, {
      layerId,
    });
  }
  return index;
}

/**
 * The layer directly below, or null for the bottom layer.
 * @param {ReadonlyArray<import('./types.js').Layer>} layers any order
 * @param {number} layerId
 * @returns {import('./types.js').Layer | null}
 */
export function lowerLayerOf(layers, layerId) {
  const ordered = orderLayers(layers);
  const index = positionOf(ordered, layerId);
  return index === 0 ? null : ordered[index - 1];
}

/**
 * Every layer above the given one, nearest first (e.g. GSB -> WMM, DBM, BC).
 * Empty for the top layer.
 * @param {ReadonlyArray<import('./types.js').Layer>} layers any order
 * @param {number} layerId
 * @returns {ReadonlyArray<import('./types.js').Layer>}
 */
export function layersAbove(layers, layerId) {
  const ordered = orderLayers(layers);
  const index = positionOf(ordered, layerId);
  return Object.freeze(ordered.slice(index + 1));
}
