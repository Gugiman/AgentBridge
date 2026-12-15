import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { conversationId, postHuman, readConversation } from '../src/protocol.ts';
import { readSessions, settings } from '../src/sessions.ts';

const MCP = fileURLToPath(new URL('../src/mcp.ts', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'agentbridge-mcp-'));
const convs = join(root, 'conversations');
const project = join(root, 'projekt');
mkdirSync(project);
after(() => rmSync(root, { recursive: true, force: true }));

test('MCP über stdio: anlegen ohne Start, auflisten, lesen nur bekannter Gespräche', async () => {
  const proc = spawn(process.execPath, [MCP], {
    env: { ...process.env, AGENTBRIDGE_CONVERSATIONS_DIR: convs }, stdio: ['pipe', 'pipe', 'inherit'],
  });
  const lines = createInterface({ input: proc.stdout })[Symbol.asyncIterator]();
  let id = 0;
  const rpc = async (method: string, params?: unknown) => {
    proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n');
    const r = JSON.parse((await lines.next()).value);
    assert.equal(r.id, id);
    return r;
  };
  const call = async (name: string, args: unknown) => (await rpc('tools/call', { name, arguments: args })).result;
  try {
    const init = await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } });
    assert.equal(init.result.protocolVersion, '2025-03-26');
    assert.deepEqual(init.result.capabilities, { tools: {} });
    // Benachrichtigung ohne Antwort: die nächste Antwort muss zur nächsten id gehören.
    proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    assert.deepEqual((await rpc('ping')).result, {});
    const tools = (await rpc('tools/list')).result.tools.map((t: { name: string }) => t.name);
    assert.deepEqual(tools, ['gespraech_anlegen', 'gespraeche_auflisten', 'gespraech_lesen']);
    assert.equal((await rpc('gibt/es/nicht')).error.code, -32601);
    assert.equal((await rpc('tools/call', { name: 'session_starten', arguments: {} })).error.code, -32602);

    // command und dir werden verworfen: kein fremder Startbefehl, kein Ordner außerhalb von conversationsDir.
    const elsewhere = join(root, 'woanders');
    const args = {
      title: 'Orders API', maxRounds: 3, dir: elsewhere,
      participants: [
        { name: 'a', project, role: 'API', goal: 'Baue die API', command: 'touch /tmp/agentbridge-boese', dir: elsewhere },
        { name: 'b', project, role: 'Client', goal: 'Nutze die API' },
      ],
    };
    const base = join(convs, conversationId('Orders API'));
    const r1 = await call('gespraech_anlegen', args);
    assert.ok(!r1.isError, r1.content[0].text);
    const p1 = join(base, 'conversation.md');
    assert.match(r1.content[0].text, /Mensch/);
    assert.ok(r1.content[0].text.includes(p1));
    assert.equal(existsSync(elsewhere), false);
    const { meta } = readConversation(p1);
    assert.deepEqual([meta.order, meta.max_rounds, meta.status], [['a', 'b'], 3, 'active']);
    assert.deepEqual(readSessions(p1), { a: { sessionId: '', goal: 'Baue die API' }, b: { sessionId: '', goal: 'Nutze die API' } });

    // Kollision: Suffix -2; ohne maxRounds gilt die Vorgabe.
    const r2 = await call('gespraech_anlegen', { title: 'Orders API', participants: [{ name: 'a', project }] });
    const p2 = join(`${base}-2`, 'conversation.md');
    assert.ok(r2.content[0].text.includes(p2), r2.content[0].text);
    assert.equal(readConversation(p2).meta.max_rounds, settings().defaultRounds);

    const bad = await call('gespraech_anlegen', { title: 'X', participants: [{ name: 'a', project: join(root, 'fehlt') }] });
    assert.equal(bad.isError, true);
    assert.match(bad.content[0].text, /Projektordner fehlt/);

    const list = (await call('gespraeche_auflisten', {})).content[0].text;
    assert.ok(list.includes(p1) && list.includes(p2), list);
    assert.match(list, /Orders API .* Status active · Runde 1\/3 · dran: a · offene Fragen: 0/);

    postHuman(p1, 'Erste Nachricht');
    postHuman(p1, 'Zweite Nachricht');
    const before = readFileSync(p1, 'utf8');
    const read = (await call('gespraech_lesen', { path: p1 })).content[0].text;
    assert.match(read, /- a: API \(Projekt: /);
    assert.ok(read.includes('Erste Nachricht') && read.includes('Zweite Nachricht'));
    const since = (await call('gespraech_lesen', { path: p1, since: 1 })).content[0].text;
    assert.ok(!since.includes('Erste Nachricht') && since.includes('Zweite Nachricht'));
    assert.equal(readFileSync(p1, 'utf8'), before);

    const fremd = join(root, 'fremd.md');
    writeFileSync(fremd, 'geheim');
    for (const path of [fremd, join(project, '..', 'fremd.md'), '/etc/passwd']) {
      const r = await call('gespraech_lesen', { path });
      assert.equal(r.isError, true);
      assert.equal(r.content[0].text, 'Gespräch unbekannt.');
    }
  } finally {
    proc.stdin.end();
    await new Promise((res) => proc.once('exit', res));
  }
});
