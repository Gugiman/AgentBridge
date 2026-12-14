// PTY-Sessions je Teilnehmer: Start, Resume, Ein-/Ausgabe, Scrollback.
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pty from 'node-pty';
import { readConversation, type Meta } from './protocol.ts';

export const REPO_DIR = fileURLToPath(new URL('..', import.meta.url));
const BIN_DIR = join(REPO_DIR, 'bin');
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
const key = (path: string, name: string) => `${path}\0${name}`;

export const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
export const expandHome = (p: string) => (p === '~' || p.startsWith('~/') ? homedir() + p.slice(1) : p);

const sessionsFile = (convPath: string) => join(dirname(convPath), 'sessions.json');
export function readSessions(convPath: string): Record<string, SessionEntry> {
  const f = sessionsFile(convPath);
  return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : {};
}
export function writeSessions(convPath: string, data: Record<string, SessionEntry>): void {
  writeFileSync(sessionsFile(convPath), JSON.stringify(data, null, 2) + '\n');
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
  const proc = pty.spawn('/bin/zsh', ['-lc', cmd], { name: 'xterm-256color', cols: 120, rows: 32, cwd: p.project, env });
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
  const s = live.get(key(convPath, name));
  if (s?.running && cols > 0 && rows > 0) s.proc.resize(Math.floor(cols), Math.floor(rows));
}

export function stopAll(): void {
  for (const s of live.values()) if (s.running) s.proc.kill();
}
