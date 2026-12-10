import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STRINGS, translator } from '../../src/client/strings.ts';

test('strings: every placeholder is a plain {word}', () => {
  for (const [k, v] of Object.entries(STRINGS)) {
    assert.equal(typeof v, 'string', k);
    for (const m of v.match(/\{[^}]*\}/g) ?? []) assert.match(m, /^\{\w+\}$/, `${k}: ${m}`);
  }
});
