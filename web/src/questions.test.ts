import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openQuestions } from './questions.ts';

const m = (n: number, from: string, ask?: boolean) => ({ n, from, ask });

test('asks after the last human message are open', () => {
  const msgs = [m(1, 'a', true), m(2, 'mensch'), m(3, 'b'), m(4, 'a', true), m(5, 'b', true)];
  assert.deepEqual(openQuestions(msgs).map((x) => x.n), [4, 5]);
});

test('one human message answers all earlier questions', () => {
  assert.deepEqual(openQuestions([m(1, 'a', true), m(2, 'b', true), m(3, 'mensch')]), []);
});

test('no human message: every ask is open; no asks: nothing open', () => {
  assert.deepEqual(openQuestions([m(1, 'a', true), m(2, 'b')]).map((x) => x.n), [1]);
  assert.deepEqual(openQuestions([m(1, 'a'), m(2, 'mensch')]), []);
  assert.deepEqual(openQuestions([]), []);
});

test('uses n, not array position', () => {
  assert.deepEqual(openQuestions([m(3, 'mensch'), m(2, 'a', true), m(4, 'a', true)]).map((x) => x.n), [4]);
});
