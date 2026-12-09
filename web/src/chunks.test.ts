import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chunks } from './chunks.ts';

test('splits long input into pieces that fit the server limit and rejoin exactly', () => {
  const s = 'ä😀\u0001x'.repeat(10000);
  const parts = chunks(s);
  assert.equal(parts.join(''), s);
  assert.ok(parts.length > 1);
  for (const p of parts) assert.ok(Buffer.byteLength(JSON.stringify(p)) <= 64 * 1024);
  for (const p of parts) assert.ok(!/[\ud800-\udbff]$/.test(p), 'no split surrogate pair');
});

test('short input stays one message', () => {
  assert.deepEqual(chunks('ls\r'), ['ls\r']);
  assert.deepEqual(chunks(''), []);
});
