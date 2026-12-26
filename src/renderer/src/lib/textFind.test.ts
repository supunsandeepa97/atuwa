import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findAll, fold } from './textFind.ts';

test('fold: case and Latin accents go, Sinhala vowel signs stay', () => {
  assert.equal(fold('Café CRÈME'), 'cafe creme');
  // NFD splits the two-part vowel sign; nothing is dropped, so it composes back the same
  assert.equal(fold('පොත').normalize('NFC'), 'පොත');
  assert.deepEqual(findAll('මගේ පොත', 'පොත').length, 1);
  assert.notEqual(fold('පොත'), fold('පත'));
});

test('findAll: offsets point into the original text, accents and case ignored', () => {
  const text = 'Résumé and resume and RESUME';
  const hits = findAll(text, 'resume');
  assert.equal(hits.length, 3);
  assert.deepEqual(hits.map(([a, b]) => text.slice(a, b)), ['Résumé', 'resume', 'RESUME']);
});

test('findAll: a separate combining accent in the text is matched without it', () => {
  const text = 'Café au lait';
  const [hit] = findAll(text, 'café');
  assert.ok(hit);
  assert.equal(text.slice(hit[0], hit[1]), 'Café'.slice(0, 4));
});

test('findAll: empty needle finds nothing; matches do not overlap', () => {
  assert.deepEqual(findAll('aaaa', ''), []);
  assert.equal(findAll('aaaa', 'aa').length, 2);
});
