// Gesprächsdatei lesen und schreiben. CLI und Server teilen sich dieses Modul.
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';

export type Status = 'active' | 'done' | 'max_rounds' | 'aborted';
// seen = höchste Nachrichtennummer, die der Teilnehmer per wait oder post schon bekommen hat.
export interface Participant { project: string; role: string; done: boolean; seen: number }
export interface Meta {
  id: string;
  title: string;
  status: Status;
  max_rounds: number;
  round: number;
  turn: string;
  order: string[];
  participants: Record<string, Participant>;
}
// ask = Rückfrage an den Menschen, außer der Reihe gestellt.
export interface Message { n: number; from: string; round: number; at: string; done: boolean; ask: boolean; body: string }
export interface Conversation { meta: Meta; messages: Message[] }

export const HUMAN = 'mensch';
export const FILE_NAME = 'conversation.md';
const NAME_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const HEADER_RE = /^<!-- msg (.*?) -->$/gm;
const STALE_LOCK_MS = 10_000;

const fail = (code: string, message: string) => Object.assign(new Error(message), { code });

export function validateName(name: string): void {
  if (typeof name !== 'string' || !NAME_RE.test(name) || name === HUMAN) {
    throw new Error(`Ungültiger Teilnehmername „${name}“: erlaubt sind a-z, 0-9 und -, höchstens 32 Zeichen, nicht „${HUMAN}“.`);
  }
}

export function slugify(title: string): string {
  const s = title.toLowerCase()
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
  return s || 'gespraech';
}

export function conversationId(title: string, date = new Date()): string {
  return `${date.toISOString().slice(0, 10)}-${slugify(title)}`;
}

export function createConversation(opts: {
  dir: string;
  title: string;
  maxRounds: number;
  participants: { name: string; project: string; role: string }[];
}): string {
  const { dir, title, maxRounds, participants } = opts;
  if (!title?.trim()) throw new Error('Titel fehlt.');
  if (!Array.isArray(participants) || participants.length === 0) throw new Error('Mindestens ein Teilnehmer ist nötig.');
  if (!Number.isInteger(maxRounds) || maxRounds < 1) throw new Error('Rundenzahl muss eine ganze Zahl ab 1 sein.');
  const names = participants.map((p) => p.name);
  names.forEach(validateName);
  if (new Set(names).size !== names.length) throw new Error('Teilnehmernamen müssen eindeutig sein.');

  const file = join(dir, FILE_NAME);
  if (existsSync(file)) throw new Error(`Im Ordner ${dir} gibt es schon ein Gespräch.`);
  mkdirSync(dir, { recursive: true });
  const meta: Meta = {
    id: conversationId(title),
    title: title.trim(),
    status: 'active',
    max_rounds: maxRounds,
    round: 1,
    turn: names[0],
    order: names,
    participants: Object.fromEntries(participants.map((p) => [p.name, { project: p.project, role: p.role ?? '', done: false, seen: 0 }])),
  };
  writeAtomic(file, serialize({ meta, messages: [] }));
  return file;
}

export function parseConversation(text: string): Conversation {
  if (!text.startsWith('---\n')) throw new Error('Gesprächsdatei ohne Frontmatter.');
  const end = text.indexOf('\n---\n', 3);
  if (end < 0) throw new Error('Frontmatter der Gesprächsdatei ist nicht abgeschlossen.');
  const meta = parseYaml(text.slice(4, end)) as Meta;
  const rest = text.slice(end + 5);
  const headers = [...rest.matchAll(HEADER_RE)];
  const messages = headers.map((h, i) => {
    const attrs = Object.fromEntries([...h[1].matchAll(/(\w+)=(\S+)/g)].map((a) => [a[1], a[2]]));
    const chunk = rest.slice(h.index + h[0].length, headers[i + 1]?.index ?? rest.length);
    // Erste Zeile ist die von uns geschriebene Überschrift, der Rest ist Nachrichtentext.
    const body = chunk.replace(/^\n/, '').replace(/^### .*(\n|$)/, '');
    return {
      n: Number(attrs.n),
      from: attrs.from,
      round: Number(attrs.round),
      at: attrs.at,
      done: attrs.done === 'true',
      ask: attrs.ask === 'true',
      body: cleanBody(body),
    };
  });
  return { meta, messages };
}

export function serialize({ meta, messages }: Conversation): string {
  return `---\n${stringifyYaml(meta)}---\n` + messages.map((m) => {
    const attrs = `n=${m.n} from=${m.from} round=${m.round} at=${m.at}${m.done ? ' done=true' : ''}${m.ask ? ' ask=true' : ''}`;
    const heading = m.from === HUMAN ? 'Mensch' : `${m.from} · ${m.ask ? 'Frage' : `Runde ${m.round}`}`;
    return `\n<!-- msg ${attrs} -->\n### ${heading}\n${m.body}\n`;
  }).join('');
}

export function readConversation(file: string): Conversation {
  return parseConversation(readFileSync(file, 'utf8'));
}

export function postMessage(file: string, opts: { as: string; body: string; done?: boolean }): Conversation & { unseen: Message[] } {
  let unseen: Message[] = [];
  const conv = update(file, (c) => {
    const { meta } = c;
    if (meta.status !== 'active') throw fail('NOT_ACTIVE', `Gespräch ist beendet (Status: ${meta.status}).`);
    if (!meta.participants[opts.as]) throw fail('UNKNOWN', `„${opts.as}“ ist kein Teilnehmer. Teilnehmer: ${meta.order.join(', ')}.`);
    if (meta.turn !== opts.as) throw fail('NOT_YOUR_TURN', `${opts.as} ist nicht dran. Am Zug ist ${meta.turn}.`);
    // Was seit dem letzten wait dazukam (etwa ein Mensch-Post), bekommt der Agent mit der Post-Bestätigung.
    unseen = messagesSince(meta, c.messages, opts.as);
    addMessage(c, opts.as, opts.body, !!opts.done);
    meta.participants[opts.as].done = !!opts.done;
    meta.participants[opts.as].seen = c.messages.at(-1)!.n;
    advance(meta);
  });
  return { ...conv, unseen };
}

// wait bei Exit 0: liefert die neuen Nachrichten und merkt sie unter dem Lock als gesehen.
export function markSeen(file: string, name: string): Conversation & { since: Message[] } {
  let since: Message[] = [];
  const conv = update(file, ({ meta, messages }) => {
    if (!meta.participants[name]) throw fail('UNKNOWN', `„${name}“ ist kein Teilnehmer. Teilnehmer: ${meta.order.join(', ')}.`);
    since = messagesSince(meta, messages, name);
    meta.participants[name].seen = messages.at(-1)?.n ?? 0;
  });
  return { ...conv, since };
}

export function postHuman(file: string, body: string): Conversation {
  return update(file, (c) => addMessage(c, HUMAN, body, false));
}

// Rückfrage an den Menschen: außer der Reihe, ändert weder Zug noch Runde noch done.
export function askHuman(file: string, opts: { as: string; body: string }): Conversation {
  return update(file, (c) => {
    const { meta } = c;
    if (meta.status !== 'active') throw fail('NOT_ACTIVE', `Gespräch ist beendet (Status: ${meta.status}).`);
    if (!meta.participants[opts.as]) throw fail('UNKNOWN', `„${opts.as}“ ist kein Teilnehmer. Teilnehmer: ${meta.order.join(', ')}.`);
    addMessage(c, opts.as, opts.body, false, true);
  });
}

// Offen ist eine Frage, solange danach keine Nachricht vom Menschen kam. Eine Mensch-Nachricht beantwortet alle Fragen davor.
export function openQuestions(messages: Message[]): Message[] {
  const lastHuman = messages.findLast((m) => m.from === HUMAN)?.n ?? 0;
  return messages.filter((m) => m.ask && m.n > lastHuman);
}

export function skipTurn(file: string): Conversation {
  return update(file, ({ meta }) => {
    if (meta.status !== 'active') throw fail('NOT_ACTIVE', `Gespräch ist beendet (Status: ${meta.status}).`);
    advance(meta);
  });
}

export function extendRounds(file: string, n: number): Conversation {
  if (!Number.isInteger(n) || n < 1) throw new Error('Rundenzahl muss eine ganze Zahl ab 1 sein.');
  return update(file, ({ meta }) => {
    meta.max_rounds += n;
    if (meta.status === 'max_rounds' && meta.round <= meta.max_rounds) meta.status = 'active';
  });
}

export function abort(file: string): Conversation {
  return update(file, ({ meta }) => {
    if (meta.status !== 'active') throw fail('NOT_ACTIVE', `Gespräch ist bereits beendet (Status: ${meta.status}).`);
    meta.status = 'aborted';
  });
}

export function messagesSince(meta: Meta, messages: Message[], name: string): Message[] {
  // Ältere Dateien ohne seen: alles nach dem letzten eigenen Beitrag.
  const seen = meta.participants[name]?.seen ?? messages.findLast((m) => m.from === name)?.n ?? 0;
  return messages.filter((m) => m.n > seen && m.from !== name);
}

function addMessage(c: Conversation, from: string, body: string, done: boolean, ask = false): void {
  // Eine Zeile, die wie eine Nachrichtenkennung aussieht, würde das Parsen zerschneiden.
  const text = cleanBody(String(body ?? '')).replace(/^<!-- msg /gm, ' <!-- msg ');
  if (!text) throw fail('EMPTY', 'Leere Nachricht.');
  c.messages.push({
    n: (c.messages.at(-1)?.n ?? 0) + 1,
    from,
    round: c.meta.round,
    at: new Date().toISOString().slice(0, 19) + 'Z',
    done,
    ask,
    body: text,
  });
}

function advance(meta: Meta): void {
  const next = (meta.order.indexOf(meta.turn) + 1) % meta.order.length;
  if (next === 0) meta.round++;
  meta.turn = meta.order[next];
  if (meta.order.every((n) => meta.participants[n].done)) meta.status = 'done';
  else if (meta.round > meta.max_rounds) meta.status = 'max_rounds';
}

const cleanBody = (s: string) => s.replace(/^\n+/, '').trimEnd();

function update(file: string, fn: (c: Conversation) => void): Conversation {
  return withLock(file, () => {
    const c = readConversation(file);
    fn(c);
    writeAtomic(file, serialize(c));
    return c;
  });
}

function writeAtomic(file: string, text: string): void {
  const tmp = `${file}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
}

const sleepSync = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

export function withLock<T>(file: string, fn: () => T): T {
  const lock = `${file}.lock`;
  const started = Date.now();
  for (;;) {
    try {
      closeSync(openSync(lock, 'wx'));
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
    try {
      // shortcut: zwei Prozesse können denselben veralteten Lock gleichzeitig entfernen; tritt nur nach einem Absturz auf.
      if (Date.now() - statSync(lock).mtimeMs > STALE_LOCK_MS) { unlinkSync(lock); continue; }
    } catch { /* Lock wurde zwischenzeitlich freigegeben */ }
    if (Date.now() - started > STALE_LOCK_MS + 5_000) throw new Error(`Gesprächsdatei bleibt gesperrt: ${lock}`);
    sleepSync(10 + Math.random() * 40);
  }
  try {
    return fn();
  } finally {
    rmSync(lock, { force: true });
  }
}
