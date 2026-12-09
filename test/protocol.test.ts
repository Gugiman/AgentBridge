import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { promisify } from 'node:util';
import {
  abort, askHuman, createConversation, extendRounds, markSeen, messagesSince, openQuestions, parseConversation, postHuman,
  postMessage, readConversation, serialize, skipTurn,
} from '../src/protocol.ts';

const root = mkdtempSync(join(tmpdir(), 'agentbridge-test-'));
after(() => rmSync(root, { recursive: true, force: true }));

let counter = 0;
function conv(maxRounds = 3, names = ['a', 'b']) {
  return createConversation({
    dir: join(root, `c${++counter}`),
    title: 'Test',
    maxRounds,
    participants: names.map((name) => ({ name, project: `/p/${name}`, role: `Rolle ${name}` })),
  });
}
const meta = (f: string) => readConversation(f).meta;

test('Zugwechsel und Rundenzählung', () => {
  const f = conv(3, ['a', 'b', 'c']);
  assert.equal(meta(f).turn, 'a');
  assert.equal(meta(f).round, 1);
  postMessage(f, { as: 'a', body: 'eins' });
  assert.deepEqual([meta(f).turn, meta(f).round], ['b', 1]);
  postMessage(f, { as: 'b', body: 'zwei' });
  postMessage(f, { as: 'c', body: 'drei' });
  assert.deepEqual([meta(f).turn, meta(f).round], ['a', 2]);
  const { messages } = readConversation(f);
  assert.deepEqual(messages.map((m) => [m.n, m.from, m.round]), [[1, 'a', 1], [2, 'b', 1], [3, 'c', 1]]);
});

test('max_rounds beendet das Gespräch', () => {
  const f = conv(1);
  postMessage(f, { as: 'a', body: 'x' });
  assert.equal(meta(f).status, 'active');
  postMessage(f, { as: 'b', body: 'y' });
  assert.equal(meta(f).status, 'max_rounds');
  assert.throws(() => postMessage(f, { as: 'a', body: 'z' }), { code: 'NOT_ACTIVE' });
  extendRounds(f, 2);
  assert.deepEqual([meta(f).status, meta(f).max_rounds], ['active', 3]);
  postMessage(f, { as: 'a', body: 'weiter' });
});

test('done-Logik inklusive Wiedereröffnen', () => {
  const f = conv(5);
  postMessage(f, { as: 'a', body: 'fertig', done: true });
  postMessage(f, { as: 'b', body: 'noch nicht' });
  assert.equal(meta(f).status, 'active');
  postMessage(f, { as: 'a', body: 'bestätigt', done: true });
  postMessage(f, { as: 'b', body: 'doch noch was' });
  postMessage(f, { as: 'a', body: 'wieder offen' }); // a öffnet wieder
  assert.equal(meta(f).participants.a.done, false);
  postMessage(f, { as: 'b', body: 'fertig', done: true });
  assert.equal(meta(f).status, 'active');
  postMessage(f, { as: 'a', body: 'fertig', done: true });
  assert.equal(meta(f).status, 'done');
  assert.equal(readConversation(f).messages.at(-1)?.done, true);
});

test('done hat Vorrang vor max_rounds', () => {
  const f = conv(1);
  postMessage(f, { as: 'a', body: 'x', done: true });
  postMessage(f, { as: 'b', body: 'y', done: true });
  assert.equal(meta(f).status, 'done');
});

test('Post außer der Reihe wird abgelehnt', () => {
  const f = conv();
  assert.throws(() => postMessage(f, { as: 'b', body: 'zu früh' }), { code: 'NOT_YOUR_TURN', message: /Am Zug ist a/ });
  assert.throws(() => postMessage(f, { as: 'x', body: 'fremd' }), { code: 'UNKNOWN' });
  assert.equal(readConversation(f).messages.length, 0);
});

test('Mensch-Post ohne Zugwechsel, auch nach Ende', () => {
  const f = conv();
  postHuman(f, 'Bitte JSON:API');
  assert.deepEqual([meta(f).turn, meta(f).round], ['a', 1]);
  const [m] = readConversation(f).messages;
  assert.deepEqual([m.from, m.n, m.body], ['mensch', 1, 'Bitte JSON:API']);
  abort(f);
  assert.equal(meta(f).status, 'aborted');
  postHuman(f, 'Danke');
  assert.equal(readConversation(f).messages.length, 2);
});

test('skipTurn gibt den Zug weiter', () => {
  const f = conv();
  skipTurn(f);
  skipTurn(f);
  assert.deepEqual([meta(f).turn, meta(f).round], ['a', 2]);
});

test('messagesSince liefert alles nach dem letzten eigenen Beitrag', () => {
  const f = conv();
  postMessage(f, { as: 'a', body: '1' });
  postHuman(f, '2');
  postMessage(f, { as: 'b', body: '3' });
  const c = readConversation(f);
  assert.deepEqual(messagesSince(c.meta, c.messages, 'a').map((m) => m.body), ['2', '3']);
  assert.deepEqual(messagesSince(c.meta, c.messages, 'c').map((m) => m.body), ['1', '2', '3']);
});

test('Mensch-Post zwischen wait und post geht nicht verloren', () => {
  const f = conv();
  postMessage(f, { as: 'a', body: 'A1' });
  assert.deepEqual(markSeen(f, 'b').since.map((m) => m.body), ['A1']); // b: wait kehrt zurück
  postHuman(f, 'Mensch');
  const posted = postMessage(f, { as: 'b', body: 'B1' });
  assert.deepEqual(posted.unseen.map((m) => m.body), ['Mensch']); // b sieht ihn in der Post-Bestätigung
  // a hat nicht gewartet: die Post-Bestätigung bringt alles seit A1 mit.
  assert.deepEqual(postMessage(f, { as: 'a', body: 'A2' }).unseen.map((m) => m.body), ['Mensch', 'B1']);
  assert.deepEqual(markSeen(f, 'b').since.map((m) => m.body), ['A2']);
  const c = readConversation(f);
  assert.deepEqual([c.meta.participants.a.seen, c.meta.participants.b.seen], [4, 4]);
  assert.deepEqual(messagesSince(c.meta, c.messages, 'b'), []);
});

test('Nachrichtentext mit ###, --- und Kennungszeile bricht das Parsen nicht', () => {
  const f = conv();
  const body = '### Überschrift\n\n---\ntitle: kein frontmatter\n---\n\n```\n<!-- msg n=99 from=b round=9 at=x -->\n```\n  eingerückt';
  postMessage(f, { as: 'a', body });
  postMessage(f, { as: 'b', body: 'antwort' });
  const { meta: m, messages } = readConversation(f);
  assert.equal(m.turn, 'a');
  assert.equal(messages.length, 2);
  assert.equal(messages[0].body, body.replace('<!-- msg n=99', ' <!-- msg n=99'));
  assert.equal(messages[1].body, 'antwort');
});

test('Ungültige Namen werden abgelehnt', () => {
  for (const names of [['mensch', 'b'], ['A', 'b'], ['a b', 'c'], ['a', 'a'], ['-a', 'b']]) {
    assert.throws(() => conv(3, names));
  }
});

test('Parallel-Posts mit Lock (zwei Child-Prozesse)', async () => {
  const f = conv();
  const url = new URL('../src/protocol.ts', import.meta.url).href;
  const child = (tag: string) => promisify(execFile)(process.execPath, ['--input-type=module', '-e',
    `import { postHuman } from ${JSON.stringify(url)};
     for (let i = 0; i < 25; i++) postHuman(${JSON.stringify(f)}, '${tag}' + i);`]);
  await Promise.all([child('x'), child('y')]);
  const { messages } = readConversation(f);
  assert.equal(messages.length, 50);
  assert.deepEqual(messages.map((m) => m.n), Array.from({ length: 50 }, (_, i) => i + 1));
  assert.equal(new Set(messages.map((m) => m.body)).size, 50);
});

test('ask: außer der Reihe, ohne Zugwechsel, mit Attribut und Überschrift', () => {
  const f = conv();
  postMessage(f, { as: 'a', body: 'A1' });
  askHuman(f, { as: 'a', body: 'REST oder GraphQL?' });
  const c = readConversation(f);
  assert.deepEqual([c.meta.turn, c.meta.round, c.meta.participants.a.done], ['b', 1, false]);
  assert.deepEqual(c.messages.map((m) => [m.n, m.from, m.ask]), [[1, 'a', false], [2, 'a', true]]);
  const text = serialize(c);
  assert.match(text, /<!-- msg n=2 from=a round=1 at=\S+ ask=true -->\n### a · Frage\nREST oder GraphQL\?/);
  assert.deepEqual(parseConversation(text), c);
  // Ältere Dateien ohne Attribut ergeben ask: false.
  assert.equal(parseConversation(text.replace(' ask=true', '')).messages[1].ask, false);
  assert.throws(() => askHuman(f, { as: 'x', body: 'fremd' }), { code: 'UNKNOWN' });
});

test('ask bei beendetem Gespräch wird abgelehnt', () => {
  const f = conv();
  abort(f);
  assert.throws(() => askHuman(f, { as: 'a', body: 'zu spät' }), { code: 'NOT_ACTIVE' });
  assert.equal(readConversation(f).messages.length, 0);
});

test('openQuestions: eine Mensch-Nachricht beantwortet alle Fragen davor', () => {
  const f = conv();
  askHuman(f, { as: 'a', body: 'Q1' });
  askHuman(f, { as: 'b', body: 'Q2' });
  assert.deepEqual(openQuestions(readConversation(f).messages).map((m) => m.body), ['Q1', 'Q2']);
  postHuman(f, 'Antwort');
  postMessage(f, { as: 'a', body: 'keine Frage' });
  assert.deepEqual(openQuestions(readConversation(f).messages), []);
  askHuman(f, { as: 'b', body: 'Q3' });
  assert.deepEqual(openQuestions(readConversation(f).messages).map((m) => m.n), [5]);
});
