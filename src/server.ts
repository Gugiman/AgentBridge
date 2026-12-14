// HTTP + WebSocket-Server, nur auf 127.0.0.1.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream, existsSync, readdirSync, readFileSync, statSync, watch, writeFileSync, type FSWatcher } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream';
import { WebSocketServer, WebSocket } from 'ws';
import {
  abort, conversationId, createConversation, extendRounds, FILE_NAME, openQuestions, postHuman, readConversation, skipTurn,
} from './protocol.ts';
import {
  conversationTemplate, events, expandHome, readSessions, REPO_DIR, resize, scrollback, sessionInfo, startSession, stopAll,
  stopSession, writeInput, writeSessions,
} from './sessions.ts';

const CONFIG_DIR = join(REPO_DIR, 'config');
const LOCAL_SETTINGS = join(CONFIG_DIR, 'settings.local.json');
const KNOWN_FILE = join(CONFIG_DIR, 'known.local.json');
const PROMPT_DEFAULT = join(REPO_DIR, 'templates', 'protocol.de.md');
const PROMPT_LOCAL = join(REPO_DIR, 'templates', 'protocol.local.md');
const DIST = join(REPO_DIR, 'web', 'dist');

interface Settings { port: number; conversationsDir: string; defaultRounds: number; commandTemplate: string }

const readJson = (f: string, fallback: unknown = undefined) => (existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : fallback);
const settings = (): Settings => ({ ...readJson(join(CONFIG_DIR, 'agentbridge.json')), ...readJson(LOCAL_SETTINGS, {}) });
const protocolTemplate = () => readFileSync(existsSync(PROMPT_LOCAL) ? PROMPT_LOCAL : PROMPT_DEFAULT, 'utf8');
const httpError = (status: number, message: string) => Object.assign(new Error(message), { status });

// Gleiche Variable wie der Vite-Proxy in web/, damit Dev-Server und Backend denselben Port nutzen.
const PORT = Number(process.env.AGENTBRIDGE_PORT) || settings().port;
const TOKEN = Buffer.from(randomBytes(24).toString('hex'));
// Vite (5173) nur im Dev-Modus. Der Vite-Proxy reicht Host und Origin unverändert durch (changeOrigin aus).
const DEV = process.env.AGENTBRIDGE_DEV === '1';
const HOSTS = [`127.0.0.1:${PORT}`, `localhost:${PORT}`, ...(DEV ? ['127.0.0.1:5173', 'localhost:5173'] : [])];
const ORIGINS = new Set(HOSTS.map((h) => `http://${h}`));

const tokenOk = (t: unknown) => {
  const b = Buffer.from(String(t ?? ''));
  return b.length === TOKEN.length && timingSafeEqual(b, TOKEN);
};
// Ohne Origin-Header (curl, CLI) reicht das Token; Browser schicken immer einen Origin mit.
const originOk = (req: IncomingMessage) => !req.headers.origin || ORIGINS.has(req.headers.origin);
// Host-Prüfung gegen DNS-Rebinding: eine fremde Domain, die auf 127.0.0.1 zeigt, schickt ihren eigenen Host.
const hostOk = (req: IncomingMessage) => HOSTS.includes(req.headers.host ?? '');

// ---------- Gespräche ----------

function knownPaths(): string[] {
  const dir = expandHome(settings().conversationsDir);
  const fromDir = existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => join(dir, d.name, FILE_NAME))
    : [];
  return [...new Set([...fromDir, ...readJson(KNOWN_FILE, [])])].filter((p) => existsSync(p));
}

function requireKnown(p: unknown): string {
  const path = resolve(expandHome(String(p ?? '')));
  if (!knownPaths().includes(path)) throw httpError(404, 'Gespräch unbekannt.');
  return path;
}

function remember(path: string): void {
  const known: string[] = readJson(KNOWN_FILE, []);
  if (!known.includes(path)) writeFileSync(KNOWN_FILE, JSON.stringify([...known, path], null, 2) + '\n');
}

function conversationData(path: string) {
  const { meta, messages } = readConversation(path);
  return { path, meta, messages, sessions: sessionInfo(path, meta) };
}

const start = (path: string, name: string, resume: boolean) =>
  startSession({ convPath: path, name, resume, commandTemplate: settings().commandTemplate, protocolTemplate: protocolTemplate() });

function create(b: any) {
  const s = settings();
  const list: any[] = Array.isArray(b.participants) ? b.participants : [];
  if (!list.length) throw new Error('Mindestens ein Teilnehmer ist nötig.');
  const participants = list.map((p) => {
    const project = resolve(expandHome(String(p.project ?? '')));
    if (!p.project || !existsSync(project) || !statSync(project).isDirectory()) throw new Error(`Projektordner fehlt: ${p.project ?? ''}`);
    return { name: p.name, project, role: String(p.role ?? '') };
  });
  let dir = b.dir ? resolve(expandHome(String(b.dir))) : '';
  if (!dir) {
    const base = join(expandHome(s.conversationsDir), conversationId(String(b.title ?? '')));
    dir = base;
    for (let i = 2; existsSync(join(dir, FILE_NAME)); i++) dir = `${base}-${i}`;
  }
  const path = createConversation({
    dir, title: b.title, participants, maxRounds: b.maxRounds == null || b.maxRounds === '' ? s.defaultRounds : Number(b.maxRounds),
  });
  writeSessions(path, Object.fromEntries(list.map((p) => [p.name, {
    sessionId: '', goal: String(p.goal ?? ''), ...(p.command?.trim() ? { command: p.command.trim() } : {}),
  }])));
  remember(path);
  const errors: string[] = [];
  for (const p of participants) {
    try { start(path, p.name, false); } catch (e) { errors.push(`${p.name}: ${(e as Error).message}`); }
  }
  return errors.length ? { path, errors } : { path };
}

function listConversations() {
  return knownPaths().flatMap((path) => {
    try {
      const { meta, messages } = readConversation(path);
      return [{ path, meta, openQuestions: openQuestions(messages).length, mtime: statSync(path).mtimeMs }];
    } catch {
      return [];
    }
  }).sort((a, b) => b.mtime - a.mtime).map(({ mtime, ...rest }) => rest);
}

function getSettings() {
  const { commandTemplate, defaultRounds, conversationsDir } = settings();
  return { protocolPrompt: protocolTemplate(), commandTemplate, defaultRounds, conversationsDir };
}

function putSettings(b: any) {
  const local = readJson(LOCAL_SETTINGS, {});
  if (b.commandTemplate !== undefined) {
    if (typeof b.commandTemplate !== 'string' || !b.commandTemplate.trim()) throw new Error('Startbefehl darf nicht leer sein.');
    local.commandTemplate = b.commandTemplate.trim();
  }
  if (b.defaultRounds !== undefined) {
    if (!Number.isInteger(Number(b.defaultRounds)) || Number(b.defaultRounds) < 1) throw new Error('Rundenzahl muss eine ganze Zahl ab 1 sein.');
    local.defaultRounds = Number(b.defaultRounds);
  }
  if (b.conversationsDir !== undefined) {
    if (typeof b.conversationsDir !== 'string' || !b.conversationsDir.trim()) throw new Error('Gesprächsordner darf nicht leer sein.');
    local.conversationsDir = b.conversationsDir.trim();
  }
  if (b.protocolPrompt !== undefined) {
    if (typeof b.protocolPrompt !== 'string' || !b.protocolPrompt.trim()) throw new Error('Protokoll-Prompt darf nicht leer sein.');
    writeFileSync(PROMPT_LOCAL, b.protocolPrompt);
  }
  writeFileSync(LOCAL_SETTINGS, JSON.stringify(local, null, 2) + '\n');
  return getSettings();
}

// ---------- HTTP ----------

async function readBody(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 2_000_000) throw httpError(413, 'Anfrage zu groß.');
    chunks.push(c);
  }
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    return v && typeof v === 'object' ? v : {};
  } catch {
    throw httpError(400, 'Ungültiges JSON.');
  }
}

async function api(req: IncomingMessage, url: URL): Promise<unknown> {
  const q = (k: string) => url.searchParams.get(k);
  switch (`${req.method} ${url.pathname}`) {
    case 'GET /api/conversations': return listConversations();
    case 'POST /api/conversations': return create(await readBody(req));
    case 'GET /api/conversation': return conversationData(requireKnown(q('path')));
    case 'GET /api/conversations/template': {
      const path = requireKnown(q('path'));
      return conversationTemplate(readConversation(path).meta, readSessions(path));
    }
    case 'POST /api/conversation/post': {
      const b = await readBody(req);
      postHuman(requireKnown(b.path), String(b.body ?? ''));
      return { ok: true };
    }
    case 'POST /api/conversation/action': {
      const b = await readBody(req);
      const path = requireKnown(b.path);
      if (b.action === 'skip') skipTurn(path);
      else if (b.action === 'extend') extendRounds(path, b.rounds == null ? 2 : Number(b.rounds));
      else if (b.action === 'abort') abort(path);
      else throw new Error(`Unbekannte Aktion: ${b.action}`);
      return { ok: true };
    }
    case 'POST /api/session/start': {
      const b = await readBody(req);
      start(requireKnown(b.path), String(b.name), !!b.resume);
      return { ok: true };
    }
    case 'POST /api/session/stop': {
      const b = await readBody(req);
      stopSession(requireKnown(b.path), String(b.name));
      return { ok: true };
    }
    case 'GET /api/settings': return getSettings();
    case 'PUT /api/settings': return putSettings(await readBody(req));
    case 'GET /api/validate-path': {
      const resolved = resolve(expandHome(q('p') ?? ''));
      const exists = existsSync(resolved);
      return { resolved, exists, isDir: exists && statSync(resolved).isDirectory() };
    }
    default: throw httpError(404, 'Unbekannte Route.');
  }
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.map': 'application/json', '.txt': 'text/plain; charset=utf-8',
};

function serveStatic(pathname: string, res: ServerResponse): void {
  if (!existsSync(DIST)) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Frontend nicht gebaut: cd web && npm run build');
    return;
  }
  let file = resolve(DIST, '.' + decodeURIComponent(pathname));
  if (file !== DIST && !file.startsWith(DIST + sep)) throw httpError(403, 'Verboten.');
  if (!existsSync(file) || !statSync(file).isFile()) file = join(DIST, 'index.html'); // SPA-Fallback
  res.writeHead(200, {
    'content-type': MIME[extname(file)] ?? 'application/octet-stream',
    'x-content-type-options': 'nosniff',
    'cache-control': file.endsWith('index.html') ? 'no-cache' : 'public, max-age=3600',
  });
  // Verschwindet die Datei (z. B. beim Neu-Build), bricht nur diese Antwort ab, nicht der Server.
  pipeline(createReadStream(file), res, () => {});
}

const send = (res: ServerResponse, status: number, body: unknown) =>
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' }).end(JSON.stringify(body));

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  try {
    if (!hostOk(req)) return send(res, 403, { error: 'Host nicht erlaubt.' });
    if (url.pathname.startsWith('/api/')) {
      if (!originOk(req)) return send(res, 403, { error: 'Origin nicht erlaubt.' });
      if (!tokenOk(req.headers['x-agentbridge-token'])) return send(res, 401, { error: 'Token fehlt oder ist falsch.' });
      return send(res, 200, await api(req, url));
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Methode nicht erlaubt.' });
    serveStatic(url.pathname, res);
  } catch (e) {
    const err = e as Error & { status?: number };
    if (!res.headersSent) send(res, err.status ?? 400, { error: err.message });
    else res.destroy();
  }
});

// ---------- WebSocket ----------

const wss = new WebSocketServer({ noServer: true, maxPayload: 1 << 20 });
const subs = new Map<WebSocket, Set<string>>();
const watchers = new Map<string, FSWatcher>();

const sendTo = (ws: WebSocket, msg: unknown) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(msg));
function broadcast(path: string, msg: unknown): void {
  for (const [ws, paths] of subs) if (paths.has(path)) sendTo(ws, msg);
}
const pushConversation = (path: string) => broadcast(path, { type: 'conversation', path, data: conversationData(path) });

function watchConversation(path: string): void {
  if (watchers.has(path)) return;
  let timer: NodeJS.Timeout | undefined;
  // Ordner beobachten, nicht die Datei: atomares rename ersetzt die Datei samt Inode.
  const w = watch(dirname(path), (_ev, file) => {
    if (file && file !== FILE_NAME && file !== 'sessions.json') return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      try { pushConversation(path); } catch (e) { console.warn(`Lesen fehlgeschlagen: ${path}: ${(e as Error).message}`); }
    }, 50);
  });
  w.on('error', () => { w.close(); watchers.delete(path); });
  watchers.set(path, w);
}

function release(path: string): void {
  for (const paths of subs.values()) if (paths.has(path)) return;
  watchers.get(path)?.close();
  watchers.delete(path);
}

events.on('output', (path: string, name: string, data: string) => broadcast(path, { type: 'output', path, name, data }));
events.on('session', (path: string, name: string, running: boolean) => broadcast(path, { type: 'session', path, name, running }));

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (url.pathname !== '/ws' || !hostOk(req) || !originOk(req) || !tokenOk(url.searchParams.get('token'))) {
    socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    const mine = new Set<string>();
    subs.set(ws, mine);
    // Ohne error-Listener würfe ws bei zu großer Nachricht oder ungültigem UTF-8 eine unbehandelte Ausnahme.
    ws.on('error', () => ws.terminate());
    ws.on('close', () => {
      subs.delete(ws);
      for (const path of mine) release(path);
    });
    ws.on('message', (raw) => {
      let m: any;
      try { m = JSON.parse(String(raw)); } catch { return; }
      try {
        if (m.type === 'subscribe') {
          try {
            const path = requireKnown(m.path);
            const data = conversationData(path);
            mine.add(path);
            watchConversation(path);
            sendTo(ws, { type: 'conversation', path, data });
            for (const name of data.meta.order) sendTo(ws, { type: 'scrollback', path, name, data: scrollback(path, name) });
          } catch (e) {
            sendTo(ws, { type: 'error', path: m.path, message: (e as Error).message });
          }
        } else if (m.type === 'unsubscribe' && mine.delete(m.path)) {
          release(m.path);
        } else if (m.type === 'input' && mine.has(m.path)) {
          writeInput(m.path, String(m.name), String(m.data));
        } else if (m.type === 'resize' && mine.has(m.path)) {
          resize(m.path, String(m.name), Number(m.cols), Number(m.rows));
        }
      } catch (e) {
        console.warn(`WS ${m.type}: ${(e as Error).message}`);
      }
    });
  });
});

// ---------- Start ----------

for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(sig, () => { stopAll(); process.exit(0); });
process.on('uncaughtException', (e) => {
  console.error('Unerwarteter Fehler, Server wird beendet:', e);
  stopAll();
  process.exit(1);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`AgentBridge läuft: http://127.0.0.1:${PORT}/?token=${TOKEN}`);
  if (DEV) console.log(`Frontend-Entwicklung (Vite): http://localhost:5173/?token=${TOKEN}`);
});

