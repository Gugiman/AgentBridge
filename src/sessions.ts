// PTY-Sessions je Teilnehmer: Start, Resume, Ein-/Ausgabe, Scrollback.
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pty from 'node-pty';
import { conversationId, createConversation, FILE_NAME, openQuestions, readConversation, type Meta } from './protocol.ts';

export const REPO_DIR = fileURLToPath(new URL('..', import.meta.url));
const BIN_DIR = join(REPO_DIR, 'bin');
export const CONFIG_DIR = join(REPO_DIR, 'config');
export const LOCAL_SETTINGS = join(CONFIG_DIR, 'settings.local.json');
export const KNOWN_FILE = join(CONFIG_DIR, 'known.local.json');
const SCROLLBACK_MAX = 200_000;
// Abrechnung nur über den Login, nicht per Schlüssel oder Cloud-Anbieter.
// Dazu die Kennungen der Claude-Session, aus der der Server evtl. gestartet wurde: Sonst hält sich claude für
// ein Kind (kein Transcript, kein --resume) und könnte über den Messaging-Socket fremde Sessions anschreiben.
// Vorlieben wie CLAUDE_EFFORT oder CLAUDE_CODE_DISABLE_* bleiben erhalten.
export const STRIPPED_ENV = [
  'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX',
  'CLAUDECODE', 'CLAUDE_PID',
  'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_SESSION_ATTENDED',
  'CLAUDE_CODE_CHILD_NOTES_DIR',
  'CLAUDE_CODE_MESSAGING_SOCKET', 'CLAUDE_CODE_MESSAGING_TOKEN', 'CLAUDE_CODE_EXECPATH', 'CLAUDE_CODE_AGENT',
];

export function sessionEnv(base: NodeJS.ProcessEnv): Record<string, string> {
  const env = { ...base } as Record<string, string>;
  for (const v of STRIPPED_ENV) delete env[v];
  return env;
}

export interface SessionEntry { sessionId: string; goal: string; command?: string }
interface Live { proc: pty.IPty; scrollback: string; running: boolean }

// 'output' (path, name, data) und 'session' (path, name, running)
export const events = new EventEmitter();
const live = new Map<string, Live>();
// Zuletzt gemeldete Terminalgröße je Teilnehmer, auch ohne laufende Session, damit der Start sie übernimmt.
const sizes = new Map<string, { cols: number; rows: number }>();
const key = (path: string, name: string) => `${path}\0${name}`;

export const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
export const expandHome = (p: string) => (p === '~' || p.startsWith('~/') ? homedir() + p.slice(1) : p);

export interface Settings { port: number; conversationsDir: string; defaultRounds: number; commandTemplate: string }
export const readJson = (f: string, fallback: unknown = undefined) => (existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : fallback);
export const settings = (): Settings => ({ ...readJson(join(CONFIG_DIR, 'agentbridge.json')), ...readJson(LOCAL_SETTINGS, {}) });

const sessionsFile = (convPath: string) => join(dirname(convPath), 'sessions.json');
export function readSessions(convPath: string): Record<string, SessionEntry> {
  const f = sessionsFile(convPath);
  return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : {};
}
export function writeSessions(convPath: string, data: Record<string, SessionEntry>): void {
  writeFileSync(sessionsFile(convPath), JSON.stringify(data, null, 2) + '\n');
}

// Bekannt: alle Unterordner von conversationsDir mit conversation.md, dazu die Pfade aus known.local.json.
export function knownPaths(conversationsDir = settings().conversationsDir): string[] {
  const dir = expandHome(conversationsDir);
  const fromDir = existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => join(dir, d.name, FILE_NAME))
    : [];
  return [...new Set([...fromDir, ...readJson(KNOWN_FILE, [])])].filter((p) => existsSync(p));
}

export function requireKnown(p: unknown, conversationsDir?: string): string {
  const path = resolve(expandHome(String(p ?? '')));
  if (!knownPaths(conversationsDir).includes(path)) throw Object.assign(new Error('Gespräch unbekannt.'), { status: 404 });
  return path;
}

export function listConversations(conversationsDir?: string) {
  return knownPaths(conversationsDir).flatMap((path) => {
    try {
      const { meta, messages } = readConversation(path);
      return [{ path, meta, openQuestions: openQuestions(messages).length, mtime: statSync(path).mtimeMs }];
    } catch {
      return [];
    }
  }).sort((a, b) => b.mtime - a.mtime).map(({ mtime, ...rest }) => rest);
}

// Legt Gespräch und sessions.json an, startet aber keine Session. Ohne b.dir unter conversationsDir, bei Kollision mit -2, -3 …
export function newConversation(b: any, s: { conversationsDir: string; defaultRounds: number }): string {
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
  return path;
}

// Einstellungen eines Gesprächs als Vorlage für ein neues: Reihenfolge aus meta.order, ohne Session-ID.
export function conversationTemplate(meta: Meta, sessions: Record<string, SessionEntry>) {
  return {
    title: meta.title,
    maxRounds: meta.max_rounds,
    participants: meta.order.map((name) => {
      const s = sessions[name];
      return {
        name, project: meta.participants[name].project, role: meta.participants[name].role, goal: s?.goal ?? '',
        ...(s?.command ? { command: s.command } : {}),
      };
    }),
  };
}

export function renderPrompt(template: string, meta: Meta, name: string, convPath: string): string {
  const vars: Record<string, string> = {
    name,
    role: meta.participants[name].role,
    teilnehmer_und_rollen: meta.order.map((n) => `- ${n}: ${meta.participants[n].role} (Projekt: ${meta.participants[n].project})`).join('\n'),
    order: meta.order.join(' → '),
    max_rounds: String(meta.max_rounds),
    conversation: convPath,
  };
  return template.replace(/\{\{(\w+)\}\}/g, (m, k) => vars[k] ?? m);
}

export function buildCommand(o: {
  base: string; name: string; sessionId: string; resume: boolean; convDir: string; protocolPrompt: string; goal: string;
}): string {
  // base ist vertrauenswürdige Konfiguration und bleibt Shell-Text (z. B. ~ in Pfaden).
  const parts = [
    o.base,
    o.resume ? '--resume' : '--session-id', o.sessionId,
    '--name', o.name,
    '--add-dir', o.convDir,
    '--allowedTools', 'Bash(agentbridge:*)',
    '--append-system-prompt', o.protocolPrompt,
  ].map((p, i) => (i === 0 ? p : shellQuote(p)));
  // '--' beendet die Optionen, damit ein Ziel, das mit „-“ beginnt, nicht als Option gilt.
  if (!o.resume && o.goal) parts.push('--', shellQuote(o.goal));
  return parts.join(' ');
}

export function startSession(o: { convPath: string; name: string; resume: boolean; commandTemplate: string; protocolTemplate: string }): void {
  const { convPath, name } = o;
  const k = key(convPath, name);
  if (live.get(k)?.running) throw new Error(`Session ${name} läuft bereits.`);
  const { meta } = readConversation(convPath);
  const p = meta.participants[name];
  if (!p) throw new Error(`„${name}“ ist kein Teilnehmer.`);
  if (!existsSync(p.project) || !statSync(p.project).isDirectory()) throw new Error(`Projektordner fehlt: ${p.project}`);

  const all = readSessions(convPath);
  const entry = all[name] ?? { sessionId: '', goal: '' };
  if (o.resume && !entry.sessionId) throw new Error(`Für ${name} gibt es keine Session zum Fortsetzen.`);
  if (!o.resume) {
    // Eine benutzte Session-ID lässt sich nicht neu vergeben, darum bei jedem Neustart eine frische.
    entry.sessionId = randomUUID();
    all[name] = entry;
    writeSessions(convPath, all);
  }

  // Die Login-Shell liest Dotfiles, die Schlüssel wieder setzen könnten; PATH erst danach, weil path_helper umsortiert.
  const cmd = `unset ${STRIPPED_ENV.join(' ')}; export PATH=${shellQuote(BIN_DIR)}:"$PATH"; ` + buildCommand({
    base: entry.command || o.commandTemplate,
    name,
    sessionId: entry.sessionId,
    resume: o.resume,
    convDir: dirname(convPath),
    protocolPrompt: renderPrompt(o.protocolTemplate, meta, name, convPath),
    goal: entry.goal,
  });
  const env = sessionEnv(process.env);
  Object.assign(env, {
    AGENTBRIDGE_CONVERSATION: convPath,
    AGENTBRIDGE_AGENT: name,
    TERM: 'xterm-256color',
  });

  // Login-Shell für PATH aus .zprofile, ohne -i, damit Aliase aus .zshrc nicht doppelt greifen.
  const { cols, rows } = sizes.get(k) ?? { cols: 120, rows: 32 };
  const proc = pty.spawn('/bin/zsh', ['-lc', cmd], { name: 'xterm-256color', cols, rows, cwd: p.project, env });
  const s: Live = { proc, scrollback: live.get(k)?.scrollback ?? '', running: true };
  live.set(k, s);
  const emit = (data: string) => {
    let sb = s.scrollback + data;
    if (sb.length > SCROLLBACK_MAX) {
      // Ab einem Zeilenanfang, damit keine halbe Escape-Sequenz vorn steht.
      const cut = sb.indexOf('\n', sb.length - SCROLLBACK_MAX);
      sb = cut < 0 ? sb.slice(-SCROLLBACK_MAX) : sb.slice(cut + 1);
    }
    s.scrollback = sb;
    events.emit('output', convPath, name, data);
  };
  proc.onData(emit);
  proc.onExit(({ exitCode }) => {
    s.running = false;
    emit(`\r\n[Prozess beendet, Code ${exitCode}]\r\n`);
    if (live.get(k) === s) events.emit('session', convPath, name, false);
  });
  events.emit('session', convPath, name, true);
}

export function stopSession(convPath: string, name: string): void {
  const s = live.get(key(convPath, name));
  if (s?.running) s.proc.kill();
}

export function sessionInfo(convPath: string, meta: Meta): Record<string, { running: boolean; sessionId: string }> {
  const stored = readSessions(convPath);
  return Object.fromEntries(meta.order.map((n) => [n, {
    running: !!live.get(key(convPath, n))?.running,
    sessionId: stored[n]?.sessionId ?? '',
  }]));
}

export const scrollback = (convPath: string, name: string) => live.get(key(convPath, name))?.scrollback ?? '';

export function writeInput(convPath: string, name: string, data: string): void {
  const s = live.get(key(convPath, name));
  if (s?.running) s.proc.write(data);
}

export function resize(convPath: string, name: string, cols: number, rows: number): void {
  const ok = (n: number) => Number.isFinite(n) && n >= 1 && n <= 1000;
  if (!ok(cols) || !ok(rows)) return;
  const k = key(convPath, name);
  const size = { cols: Math.floor(cols), rows: Math.floor(rows) };
  sizes.set(k, size);
  const s = live.get(k);
  if (s?.running) s.proc.resize(size.cols, size.rows);
}

export function stopAll(): void {
  for (const s of live.values()) if (s.running) s.proc.kill();
}
