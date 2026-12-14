// Fake AgentBridge server for UI work without the real backend: `npm run mock`, then open http://localhost:5173/?token=test
// Test hooks: a title containing "fehler" returns 400, "teilfehler" returns {path, errors}; typing into a stopped
// terminal sends a WS error; AGENTBRIDGE_MOCK_TOKEN=other simulates a server restart with a new token.
// New question from an agent (for the bar and notifications):
//   curl -H 'x-agentbridge-token: test' -d '{"path":"/mock/2026-12-08-orders-api/conversation.md","from":"api-agent","body":"Frage?"}' 127.0.0.1:4317/mock/ask
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import { openQuestions } from './src/questions.ts';

const PORT = Number(process.env.AGENTBRIDGE_PORT ?? 4317);
const TOKEN = process.env.AGENTBRIDGE_MOCK_TOKEN ?? 'test';
const home = os.homedir();

let settings = {
  protocolPrompt:
    'Du bist {{name}}, verantwortlich für {{role}}.\nTeilnehmer: {{teilnehmer_und_rollen}}\nReihenfolge: {{order}}, max. {{max_rounds}} Runden.\nGespräch: {{conversation}}\n\nPoste nur über `agentbridge post`, warte mit `agentbridge wait --as {{name}}`.',
  commandTemplate:
    'claude --append-system-prompt-file ~/Anwendungen/claude-system-prompt.txt --agent orchestrator',
  defaultRounds: 8,
  conversationsDir: '~/AgentBridge/conversations',
};

const ago = (min) => new Date(Date.now() - min * 60000).toISOString();
const conversations = new Map();

function addConv(p, meta, messages, running) {
  const sessions = {};
  for (const n of meta.order) sessions[n] = { running: running.includes(n), sessionId: `uuid-${n}` };
  conversations.set(p, { path: p, meta, messages, sessions, screens: {} });
}

addConv(
  '/mock/2026-12-08-orders-api/conversation.md',
  {
    id: '2026-12-08-orders-api',
    title: 'Orders-API und Client',
    status: 'active',
    max_rounds: 6,
    round: 2,
    turn: 'client-agent',
    order: ['api-agent', 'client-agent'],
    participants: {
      'api-agent': { project: `${home}/Projekte/projekt-a`, role: 'Baut die REST-Schnittstelle /orders', done: false },
      'client-agent': { project: `${home}/Projekte/projekt-b`, role: 'Baut den Client mit Retry', done: false },
    },
  },
  [
    { n: 1, from: 'api-agent', round: 1, at: ago(40), done: false, body: 'Vorschlag Vertrag: `POST /orders`\n\n```json\n{ "sku": "A-1", "qty": 2 }\n```\n\nDatei: `projekt-a/docs/openapi.yaml`' },
    { n: 2, from: 'client-agent', round: 1, at: ago(32), done: false, body: 'Passt. Ich brauche zusätzlich das Feld **`currency`** und einen Fehlercode für ausverkaufte Artikel.\n\n- 409 bei Konflikt?\n- 422 bei Validierung?' },
    { n: 3, from: 'api-agent', round: 1, at: ago(28), done: false, ask: true, body: 'Soll `currency` ein Pflichtfeld sein oder default **EUR**?' },
    { n: 4, from: 'mensch', round: null, at: ago(25), done: false, body: 'Bitte das JSON:API-Format nutzen. `currency` ist Pflicht.' },
    { n: 5, from: 'api-agent', round: 2, at: ago(4), done: true, body: '> JSON:API\n\nUmgestellt. 409 für ausverkauft, 422 für Validierung. Vertrag aktualisiert, mein Teil ist fertig.' },
    { n: 6, from: 'client-agent', round: 2, at: ago(2), done: false, ask: true, body: 'Soll der Client bei **409** automatisch erneut versuchen oder dem Nutzer direkt einen Fehler zeigen? Retry ergibt bei ausverkauften Artikeln wenig Sinn.' },
  ],
  ['api-agent', 'client-agent'],
);
addConv(
  '/mock/2026-12-07-auth/conversation.md',
  {
    id: '2026-12-07-auth',
    title: 'Login-Flow abstimmen',
    status: 'done',
    max_rounds: 4,
    round: 3,
    turn: 'backend',
    order: ['backend', 'frontend', 'docs'],
    participants: {
      backend: { project: `${home}/Projekte/auth-api`, role: 'Auth-API', done: true },
      frontend: { project: `${home}/Projekte/web`, role: 'Login-Seite', done: true },
      docs: { project: `${home}/Projekte/docs`, role: 'Doku', done: true },
    },
  },
  [],
  [],
);

const ESC = '\x1b[';
function initialScreen(name) {
  return (
    `${ESC}1;35m✻ Claude Code${ESC}0m  ${ESC}2m(${name})${ESC}0m\r\n\r\n` +
    `${ESC}32m⏺${ESC}0m Bash(agentbridge wait --as ${name})\r\n` +
    `  ${ESC}2m⎿ wartet (2:41)${ESC}0m\r\n` +
    `${ESC}33m⏺${ESC}0m Edit ${ESC}36msrc/OrdersClient.ts${ESC}0m\r\n` +
    `  ${ESC}32m+ 12${ESC}0m ${ESC}31m- 3${ESC}0m\r\n\r\n` +
    `${ESC}1m>${ESC}0m `
  );
}
const screen = (c, n) => (c.screens[n] ??= initialScreen(n));

const clients = new Map(); // ws -> Set(paths)
function broadcast(p, msg) {
  const s = JSON.stringify(msg);
  for (const [ws, paths] of clients) if (paths.has(p) && ws.readyState === 1) ws.send(s);
}
const pub = (c) => ({ path: c.path, meta: c.meta, messages: c.messages, sessions: c.sessions });
const pushConv = (c) => broadcast(c.path, { type: 'conversation', path: c.path, data: pub(c) });
function output(c, name, data) {
  c.screens[name] = screen(c, name) + data;
  broadcast(c.path, { type: 'output', path: c.path, name, data });
}

function readBody(req) {
  return new Promise((resolve) => {
    let s = '';
    req.on('data', (d) => (s += d));
    req.on('end', () => {
      try {
        resolve(JSON.parse(s || '{}'));
      } catch {
        resolve({});
      }
    });
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const json = (code, data) => {
    res.writeHead(code, { 'content-type': 'application/json' });
    res.end(JSON.stringify(data));
  };
  if (req.headers['x-agentbridge-token'] !== TOKEN) return json(401, { error: 'Token fehlt oder falsch' });
  const body = req.method === 'GET' ? {} : await readBody(req);
  const c = conversations.get(body.path ?? url.searchParams.get('path'));
  const route = `${req.method} ${url.pathname}`;

  switch (route) {
    case 'GET /api/conversations':
      return json(
        200,
        [...conversations.values()].map((x) => ({ path: x.path, meta: x.meta, openQuestions: openQuestions(x.messages).length })),
      );
    case 'POST /api/conversations': {
      if (!body.title || !Array.isArray(body.participants) || body.participants.length < 2)
        return json(400, { error: 'Titel und mindestens 2 Teilnehmer nötig' });
      const partial = body.title.toLowerCase().includes('teilfehler');
      if (!partial && body.title.toLowerCase().includes('fehler')) return json(400, { error: 'Mock: Gesprächsordner existiert bereits' });
      const id = `2026-12-08-${body.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
      const p = `/mock/${id}/conversation.md`;
      const order = body.participants.map((x) => x.name);
      addConv(
        p,
        {
          id,
          title: body.title,
          status: 'active',
          max_rounds: body.maxRounds ?? settings.defaultRounds,
          round: 1,
          turn: order[0],
          order,
          participants: Object.fromEntries(body.participants.map((x) => [x.name, { project: x.project, role: x.role, done: false }])),
        },
        [],
        [],
      );
      return json(200, partial ? { path: p, errors: [`Session ${order[1]} konnte nicht starten: claude nicht gefunden`] } : { path: p });
    }
    case 'GET /api/conversations/template':
      if (!c) return json(404, { error: 'Gespräch nicht gefunden' });
      return json(200, {
        title: c.meta.title,
        maxRounds: c.meta.max_rounds,
        participants: c.meta.order.map((name, i) => ({
          name,
          project: c.meta.participants[name].project,
          role: c.meta.participants[name].role,
          goal: `Ziel von ${name} (Mock)`,
          ...(i === 0 ? { command: 'claude --model opus' } : {}),
        })),
      });
    case 'GET /api/conversation':
      return c ? json(200, pub(c)) : json(404, { error: 'Gespräch nicht gefunden' });
    case 'POST /api/conversation/post': {
      if (!c) return json(404, { error: 'Gespräch nicht gefunden' });
      // A human post answers all open questions, because openQuestions only counts asks after the last human message.
      c.messages.push({ n: c.messages.length + 1, from: 'mensch', round: null, at: new Date().toISOString(), done: false, body: body.body });
      pushConv(c);
      return json(200, { ok: true });
    }
    case 'POST /mock/ask': {
      if (!c) return json(404, { error: 'Gespräch nicht gefunden' });
      const from = c.meta.order.includes(body.from) ? body.from : c.meta.turn;
      c.messages.push({ n: c.messages.length + 1, from, round: c.meta.round, at: new Date().toISOString(), done: false, ask: true, body: body.body || 'Kurze Frage?' });
      pushConv(c);
      return json(200, { ok: true });
    }
    case 'POST /api/conversation/action': {
      if (!c) return json(404, { error: 'Gespräch nicht gefunden' });
      const m = c.meta;
      if (body.action === 'skip') {
        const i = (m.order.indexOf(m.turn) + 1) % m.order.length;
        if (i === 0) m.round++;
        m.turn = m.order[i];
      } else if (body.action === 'extend') {
        m.max_rounds += body.rounds ?? 2;
        if (m.status === 'max_rounds') m.status = 'active';
      } else if (body.action === 'abort') m.status = 'aborted';
      else return json(400, { error: 'Unbekannte Aktion' });
      pushConv(c);
      return json(200, { ok: true });
    }
    case 'POST /api/session/start':
    case 'POST /api/session/stop': {
      if (!c || !c.sessions[body.name]) return json(404, { error: 'Session nicht gefunden' });
      const running = route.endsWith('start');
      c.sessions[body.name].running = running;
      output(c, body.name, running ? `\r\n${ESC}32m● gestartet${body.resume ? ' (resume)' : ''}${ESC}0m\r\n> ` : `\r\n${ESC}31m● beendet${ESC}0m\r\n`);
      broadcast(c.path, { type: 'session', path: c.path, name: body.name, running });
      return json(200, { ok: true });
    }
    case 'GET /api/settings':
      return json(200, settings);
    case 'PUT /api/settings':
      settings = { ...settings, ...body };
      return json(200, settings);
    case 'GET /api/validate-path': {
      const raw = url.searchParams.get('p') ?? '';
      const resolved = path.resolve(raw.replace(/^~(?=\/|$)/, home));
      let st = null;
      try {
        st = fs.statSync(resolved);
      } catch {}
      return json(200, { resolved, exists: !!st, isDir: !!st?.isDirectory() });
    }
  }
  json(404, { error: `Unbekannt: ${route}` });
});

const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname !== '/ws' || url.searchParams.get('token') !== TOKEN) return socket.destroy();
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws));
});

wss.on('connection', (ws) => {
  clients.set(ws, new Set());
  ws.on('close', () => clients.delete(ws));
  ws.on('message', (raw) => {
    let m;
    try {
      m = JSON.parse(raw);
    } catch {
      return;
    }
    const c = conversations.get(m.path);
    if (!c) return;
    if (m.type === 'subscribe') {
      clients.get(ws).add(m.path);
      ws.send(JSON.stringify({ type: 'conversation', path: c.path, data: pub(c) }));
      for (const n of c.meta.order) ws.send(JSON.stringify({ type: 'scrollback', path: c.path, name: n, data: screen(c, n) }));
    } else if (m.type === 'unsubscribe') {
      clients.get(ws).delete(m.path);
      console.log(`unsubscribe ${m.path}`);
    } else if (m.type === 'input') {
      console.log(`input ${m.name} ${m.data.length} Zeichen`);
      if (!c.sessions[m.name]?.running)
        return ws.send(JSON.stringify({ type: 'error', path: c.path, message: `Session ${m.name} läuft nicht, Eingabe verworfen` }));
      // Echo like a line-mode shell: CR becomes a newline plus a colored reply.
      const echo = m.data.replace(/\r/g, `\r\n${ESC}36mecho:${ESC}0m ok\r\n> `).replace(/\x7f/g, '\b \b');
      output(c, m.name, echo);
    } else if (m.type === 'resize') {
      console.log(`resize ${m.name} ${m.cols}x${m.rows}`);
    }
  });
});

// A little live activity so the "arbeitet" state and streaming are visible.
setInterval(() => {
  for (const c of conversations.values()) {
    const n = c.meta.turn;
    if (c.meta.status === 'active' && c.sessions[n]?.running)
      output(c, n, `\r\n${ESC}2m· ${new Date().toLocaleTimeString('de-DE')} ${ESC}0m${ESC}34mtool${ESC}0m Read src/index.ts\r\n> `);
  }
}, 7000);

server.listen(PORT, '127.0.0.1', () => console.log(`Mock auf http://127.0.0.1:${PORT}, Token: ${TOKEN}`));
