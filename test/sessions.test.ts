import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createConversation, type Meta } from '../src/protocol.ts';
import {
  buildCommand, conversationTemplate, events, readSessions, resize, sessionEnv, shellQuote, startSession, stopSession,
  STRIPPED_ENV, writeInput, writeSessions,
} from '../src/sessions.ts';

// Die Shell soll jedes Argument unverändert zurückgeben.
const echoArgs = (cmd: string) =>
  spawnSync('/bin/zsh', ['-c', `printf '%s\\0' ${cmd}`], { encoding: 'utf8' }).stdout.split('\0').slice(0, -1);

test('shellQuote übersteht Sonderzeichen', () => {
  const nasty = ["it's", 'a b', '$HOME `id` $(id)', 'zeile1\nzeile2', '"', '\\', '*', '', "''", '!#;&|<>~'];
  assert.deepEqual(echoArgs(nasty.map(shellQuote).join(' ')), nasty);
});

test('buildCommand: Start mit Session-ID und Ziel, Resume ohne Ziel', () => {
  const o = { base: 'echo', name: 'api', sessionId: 'id-1', convDir: '/c d', protocolPrompt: "Du bist 'api'\n## Regeln", goal: 'Baue $X' };
  assert.deepEqual(echoArgs(buildCommand({ ...o, resume: false })), [
    'echo', '--session-id', 'id-1', '--name', 'api', '--add-dir', '/c d', '--allowedTools', 'Bash(agentbridge:*)',
    '--append-system-prompt', o.protocolPrompt, '--', 'Baue $X',
  ]);
  const resumed = echoArgs(buildCommand({ ...o, resume: true }));
  assert.deepEqual(resumed.slice(0, 3), ['echo', '--resume', 'id-1']);
  assert.ok(!resumed.includes('Baue $X') && !resumed.includes('--'));
});

test('sessionEnv entfernt Schlüssel und geerbte Claude-Session-Kennungen, behält Vorlieben', () => {
  const inherited = ['ANTHROPIC_API_KEY', 'CLAUDECODE', 'CLAUDE_PID', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_CHILD_SESSION',
    'CLAUDE_CODE_MESSAGING_SOCKET', 'CLAUDE_CODE_MESSAGING_TOKEN', 'CLAUDE_CODE_EXECPATH', 'CLAUDE_CODE_AGENT'];
  const kept = { CLAUDE_EFFORT: 'high', CLAUDE_CODE_DISABLE_TELEMETRY: '1', HOME: '/h' };
  const env = sessionEnv({ ...Object.fromEntries(STRIPPED_ENV.map((v) => [v, 'x'])), ...kept });
  assert.deepEqual(env, kept);
  for (const v of inherited) assert.ok(STRIPPED_ENV.includes(v), v);
  // Dieselbe Liste landet als unset-Zeile im Befehl, weil die Login-Shell Dotfiles liest.
  const r = spawnSync('/bin/zsh', ['-c', `unset ${STRIPPED_ENV.join(' ')}; env`], {
    encoding: 'utf8', env: { ...process.env, ...Object.fromEntries(STRIPPED_ENV.map((v) => [v, 'x'])) },
  });
  for (const v of STRIPPED_ENV) assert.ok(!r.stdout.includes(`${v}=`), v);
});

test('conversationTemplate: Reihenfolge aus meta.order, Ziel und Befehl aus sessions.json, keine Session-ID', () => {
  const meta: Meta = {
    id: 'x', title: 'Orders', status: 'done', max_rounds: 6, round: 3, turn: 'b', order: ['b', 'a', 'c'],
    participants: {
      a: { project: '/p/a', role: 'Rolle A', done: true, seen: 0 },
      b: { project: '/p/b', role: 'Rolle B', done: true, seen: 0 },
      c: { project: '/p/c', role: 'Rolle C', done: false, seen: 0 },
    },
  };
  const dir = mkdtempSync(join(tmpdir(), 'agentbridge-tpl-'));
  try {
    const conv = join(dir, 'conversation.md');
    writeSessions(conv, { a: { sessionId: 'geheim-a', goal: 'Ziel A' }, b: { sessionId: 'geheim-b', goal: 'Ziel B', command: 'claude --x' } });
    const t = conversationTemplate(meta, readSessions(conv));
    assert.deepEqual(t, {
      title: 'Orders', maxRounds: 6, participants: [
        { name: 'b', project: '/p/b', role: 'Rolle B', goal: 'Ziel B', command: 'claude --x' },
        { name: 'a', project: '/p/a', role: 'Rolle A', goal: 'Ziel A' },
        { name: 'c', project: '/p/c', role: 'Rolle C', goal: '' },
      ],
    });
    assert.ok(!JSON.stringify(t).includes('geheim'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('PTY startet mit der vorher gemeldeten Größe und folgt einem Resize im Lauf', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agentbridge-pty-'));
  let out = '';
  const onOutput = (_p: string, n: string, data: string) => { if (n === 'a') out += data; };
  const until = (re: RegExp) => new Promise<void>((ok, fail) => {
    const t0 = Date.now();
    const tick = () => (re.test(out) ? ok() : Date.now() - t0 > 10_000 ? fail(new Error(`Zeitüberschreitung: ${JSON.stringify(out)}`)) : setTimeout(tick, 20));
    tick();
  });
  events.on('output', onOutput);
  let conv = '';
  try {
    conv = createConversation({ dir, title: 'PTY', maxRounds: 1, participants: [{ name: 'a', project: dir, role: '' }] });
    resize(conv, 'a', 87.6, 23.2); // ohne laufende Session: merken statt verwerfen
    resize(conv, 'a', Number.NaN, 0); // ungültig: ändert nichts
    startSession({
      convPath: conv, name: 'a', resume: false, protocolTemplate: '',
      commandTemplate: `bash -c 'echo "G1 $(stty size)"; read x; echo "G2 $(stty size)"' _`,
    });
    await until(/G1 23 87/);
    resize(conv, 'a', 101, 40);
    writeInput(conv, 'a', '\r');
    await until(/G2 40 101/);
    await until(/Prozess beendet/);
  } finally {
    stopSession(conv, 'a'); // sonst hält ein hängender PTY den Testlauf offen
    events.off('output', onOutput);
    rmSync(dir, { recursive: true, force: true });
  }
});
