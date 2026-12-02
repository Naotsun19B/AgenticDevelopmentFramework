// Stand-in for the test API Claude Code provides to extension tests, built on Node's own test
// runner. It covers the matchers the pure tests use: toBe, toEqual, toContain and their negations.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

export { describe, test };

/** The checks one `expect(...)` offers. */
interface Matchers {
  /** Passes when the value is the expected one, compared by identity. */
  toBe(expected: unknown): void;

  /** Passes when the value equals the expected one, compared by structure. */
  toEqual(expected: unknown): void;

  /** Passes when the string or array contains the expected part. */
  toContain(expected: unknown): void;
}

/** Returns whether a string or an array contains the expected part. */
function contains(actual: unknown, expected: unknown): boolean {
  if (typeof actual === 'string') {
    return actual.includes(String(expected));
  }

  return (Array.isArray(actual) && actual.includes(expected));
}

/** Builds the matchers for one value, negated or not. */
function matchersFor(actual: unknown, isNegated: boolean): Matchers {
  return {
    toBe(expected: unknown): void {
      if (isNegated) {
        assert.notStrictEqual(actual, expected);
      } else {
        assert.strictEqual(actual, expected);
      }
    },
    toEqual(expected: unknown): void {
      if (isNegated) {
        assert.notDeepStrictEqual(actual, expected);
      } else {
        assert.deepStrictEqual(actual, expected);
      }
    },
    toContain(expected: unknown): void {
      const expectation = (isNegated ? 'not to contain' : 'to contain');
      const message = `expected ${JSON.stringify(actual)} ${expectation} ${JSON.stringify(expected)}`;
      assert.ok(contains(actual, expected) !== isNegated, message);
    },
  };
}

/** Starts a check on a value, as the harness's `expect` does. */
export function expect(actual: unknown): Matchers & { not: Matchers } {
  return { ...matchersFor(actual, false), not: matchersFor(actual, true) };
}
