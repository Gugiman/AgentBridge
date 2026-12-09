import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { abort, createConversation, postHuman, readConversation } from '../src/protocol.ts';

const BIN = fileURLToPath(new URL('../bin/agentbridge', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'agentbridge-cli-'));
after(() => rmSync(root, { recursive: true, force: true }));

const f = createConversation({
  dir: join(root, 'c'), title: 'CLI', maxRounds: 3,
  participants: [{ name: 'a', project: '/p/a', role: 'A' }, { name: 'b', project: '/p/b', role: 'B' }],
});
const run = (args: string[], input = '') => spawnSync(BIN, args, {
  input, encoding: 'utf8', cwd: root, env: { ...process.env, AGENTBRIDGE_CONVERSATION: f },
});

test('wait: Exit 3 bei Timeout', () => {
  const r = run(['wait', '--as', 'b', '--timeout', '0.3']);
  assert.equal(r.status, 3, r.stderr);
  assert.match(r.stderr, /erneut auf/);
});

test('post außer der Reihe: Exit 2', () => {
  const r = run(['post', '--as', 'b'], 'zu früh');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /Am Zug ist a/);
});

test('wait: Exit 0 mit den neuen Nachrichten', () => {
  const p = run(['post', '--as', 'a'], 'Vertrag liegt in docs/api.md\n');
  assert.equal(p.status, 0, p.stderr);
  const r = spawnSync(BIN, ['wait', '--timeout', '1'], {
    encoding: 'utf8', env: { ...process.env, AGENTBRIDGE_CONVERSATION: f, AGENTBRIDGE_AGENT: 'b' },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /### a · Runde 1\nVertrag liegt in docs\/api\.md/);
  assert.match(r.stdout, /Du bist dran/);
});

test('post zeigt, was seit dem letzten wait dazukam', () => {
  postHuman(f, 'Bitte JSON:API');
  const r = run(['post', '--as', 'b'], 'Antwort B');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Neu seit deinem letzten wait:\n\n### Mensch · Runde 1\nBitte JSON:API/);
});

test('wait: Exit 4 bei beendetem Gespräch', () => {
  abort(f);
  const r = run(['wait', '--as', 'a', '--timeout', '1']);
  assert.equal(r.status, 4);
  assert.match(r.stderr, /abgebrochen/);
  assert.match(r.stderr, /Dokumentiere deinen Stand im Projekt und beende/);
});

test('ask: Exit 4 bei beendetem Gespräch, auch mit --wait-only', () => {
  // f ist hier schon abgebrochen.
  assert.equal(run(['ask', '--as', 'a'], 'Frage?').status, 4);
  const r = run(['ask', '--as', 'a', '--wait-only', '--timeout', '1']);
  assert.equal(r.status, 4, r.stderr);
  assert.match(r.stderr, /Dokumentiere deinen Stand/);
});

const g = createConversation({
  dir: join(root, 'ask'), title: 'Ask', maxRounds: 3,
  participants: [{ name: 'a', project: '/p/a', role: 'A' }, { name: 'b', project: '/p/b', role: 'B' }],
});
const runG = (args: string[], input = '') => spawnSync(BIN, args, {
  input, encoding: 'utf8', cwd: root, env: { ...process.env, AGENTBRIDGE_CONVERSATION: g },
});

test('ask ohne --wait: Exit 0 sofort, Zug bleibt', () => {
  const none = runG(['ask', '--as', 'b', '--wait-only', '--timeout', '1']);
  assert.equal(none.status, 1);
  assert.match(none.stderr, /noch keine Frage/);
  const r = runG(['ask', '--as', 'b'], 'Port 8080 oder 3000?\n');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Frage gestellt/);
  const { meta, messages } = readConversation(g);
  assert.equal(meta.turn, 'a');
  assert.deepEqual([messages[0].from, messages[0].ask], ['b', true]);
});

test('ask --wait: Timeout mit Exit 3, --wait-only stellt keine neue Frage', () => {
  const r = runG(['ask', '--as', 'a', '--wait', '--timeout', '0.3'], 'Darf ich löschen?');
  assert.equal(r.status, 3, r.stderr);
  assert.match(r.stderr, /ask --as a --wait-only/);
  const w = runG(['ask', '--as', 'a', '--wait-only', '--timeout', '0.3']);
  assert.equal(w.status, 3, w.stderr);
  assert.equal(readConversation(g).messages.length, 2);
});

test('ask --wait-only: Exit 0 mit der Antwort, danach gesehen', async () => {
  const child = spawn(BIN, ['ask', '--as', 'a', '--wait-only', '--timeout', '10'], {
    env: { ...process.env, AGENTBRIDGE_CONVERSATION: g },
  });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  const code = new Promise((ok) => child.on('exit', ok));
  postHuman(g, 'Ja, löschen.');
  assert.equal(await code, 0);
  assert.match(out, /### Mensch · Runde 1\nJa, löschen\./);
  assert.match(out, /### b · Runde 1 · Frage\nPort 8080/);
  assert.equal(readConversation(g).meta.participants.a.seen, 3);
});

test('ask --wait: Exit 4, wenn das Gespräch während des Wartens endet', async () => {
  const child = spawn(BIN, ['ask', '--as', 'b', '--wait', '--timeout', '10'], {
    env: { ...process.env, AGENTBRIDGE_CONVERSATION: g },
  });
  child.stdin.end('Noch eine Frage?');
  let err = '';
  child.stderr.on('data', (d) => { err += d; });
  const code = new Promise((ok) => child.on('exit', ok));
  // Warten, bis die Frage steht, dann abbrechen.
  while (readConversation(g).messages.length < 4) await new Promise((ok) => setTimeout(ok, 50));
  abort(g);
  assert.equal(await code, 4, err);
  assert.match(err, /abgebrochen/);
});
