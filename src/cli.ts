// agentbridge post | wait | ask | status
import { readFileSync, writeSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { askHuman, HUMAN, markSeen, messagesSince, postMessage, readConversation, type Message, type Meta } from './protocol.ts';

const POLL_MS = 2000;
const USAGE = `Verwendung:
  agentbridge post   --as NAME [--done] [--file DATEI]   (Text sonst über stdin)
  agentbridge wait   --as NAME [--timeout 540]
  agentbridge ask    --as NAME [--wait] [--timeout 540] [--file DATEI]   (Frage an den Menschen, Text sonst über stdin)
  agentbridge ask    --as NAME --wait-only [--timeout 540]   (nach Timeout weiter auf die Antwort warten, ohne neue Frage)
  agentbridge status
Optionen: --conv PFAD (sonst AGENTBRIDGE_CONVERSATION), --as (sonst AGENTBRIDGE_AGENT)
Exit-Codes: 0 ok/du bist dran/Antwort da, 1 Fehler, 2 nicht dran, 3 Timeout, 4 Gespräch beendet`;

const END_REASON: Record<string, (m: Meta) => string> = {
  done: () => 'Alle Teilnehmer haben ihren Teil mit --done abgeschlossen.',
  max_rounds: (m) => `Das Rundenlimit (${m.max_rounds}) ist erreicht.`,
  aborted: () => 'Der Mensch hat das Gespräch abgebrochen.',
};

function die(code: number, msg: string): never {
  // writeSync statt process.stdout: Pipes sind unter macOS asynchron, exit() würde lange Ausgaben abschneiden.
  writeSync(code === 0 ? 1 : 2, msg + '\n');
  process.exit(code);
}

function formatMessages(list: Message[]): string {
  return list.map((m) => {
    const who = m.from === 'mensch' ? 'Mensch' : m.from;
    return `### ${who} · Runde ${m.round}${m.ask ? ' · Frage' : ''}${m.done ? ' · done' : ''}\n${m.body}\n`;
  }).join('\n');
}

function endText(meta: Meta, since: Message[]): string {
  const news = since.length ? `Neue Nachrichten:\n\n${formatMessages(since)}\n` : '';
  return `${news}Gespräch beendet: ${END_REASON[meta.status]?.(meta) ?? meta.status}\n` +
    'Dokumentiere deinen Stand im Projekt und beende.';
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    as: { type: 'string' },
    conv: { type: 'string' },
    done: { type: 'boolean', default: false },
    file: { type: 'string' },
    timeout: { type: 'string', default: '540' },
    wait: { type: 'boolean', default: false },
    'wait-only': { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h' },
  },
});
const [cmd] = positionals;
if (values.help || !cmd) die(values.help ? 0 : 1, USAGE);

const convArg = values.conv ?? process.env.AGENTBRIDGE_CONVERSATION;
if (!convArg) die(1, 'Kein Gespräch angegeben: --conv PFAD oder AGENTBRIDGE_CONVERSATION setzen.');
const conv = resolve(convArg);
const as = values.as ?? process.env.AGENTBRIDGE_AGENT;
const needAs = () => as ?? die(1, 'Name fehlt: --as NAME oder AGENTBRIDGE_AGENT setzen.');
const timeoutMs = () => {
  const ms = Number(values.timeout) * 1000;
  return ms >= 0 ? ms : die(1, `Ungültiger Timeout: ${values.timeout}`);
};

try {
  if (cmd === 'post') {
    const name = needAs();
    const body = values.file ? readFileSync(values.file, 'utf8') : readFileSync(0, 'utf8');
    try {
      const { meta, unseen } = postMessage(conv, { as: name, body, done: values.done });
      const next = meta.status === 'active'
        ? `Am Zug ist jetzt ${meta.turn} (Runde ${meta.round}/${meta.max_rounds}).`
        : `Gespräch beendet: ${END_REASON[meta.status]?.(meta) ?? meta.status}`;
      const news = unseen.length ? `\n\nNeu seit deinem letzten wait:\n\n${formatMessages(unseen)}` : '';
      die(0, `Gepostet. ${next}${news}`);
    } catch (e) {
      const err = e as Error & { code?: string };
      if (err.code === 'NOT_YOUR_TURN') die(2, `${err.message} Warte mit: agentbridge wait --as ${name}`);
      if (err.code === 'NOT_ACTIVE') die(4, `${err.message}\nDokumentiere deinen Stand im Projekt und beende.`);
      throw e;
    }
  } else if (cmd === 'wait') {
    const name = needAs();
    const deadline = Date.now() + timeoutMs();
    for (;;) {
      const { meta, messages } = readConversation(conv);
      if (!meta.participants[name]) die(1, `„${name}“ ist kein Teilnehmer. Teilnehmer: ${meta.order.join(', ')}.`);
      if (meta.status !== 'active') die(4, endText(meta, messagesSince(meta, messages, name)));
      if (meta.turn === name) {
        const { since: fresh } = markSeen(conv, name);
        const last = meta.round === meta.max_rounds ? ' Das ist die letzte Runde.' : '';
        const head = fresh.length ? `Neue Nachrichten:\n\n${formatMessages(fresh)}\n` : 'Noch keine neuen Nachrichten.\n';
        die(0, `${head}Du bist dran (Runde ${meta.round}/${meta.max_rounds}).${last}\n` +
          `Antworte mit: agentbridge post --as ${name} <<'EOF' … EOF`);
      }
      const left = deadline - Date.now();
      if (left <= 0) die(3, `Timeout: ${meta.turn} ist noch dran. Rufe agentbridge wait --as ${name} erneut auf.`);
      await delay(Math.min(POLL_MS, left));
    }
  } else if (cmd === 'ask') {
    const name = needAs();
    const waitOnly = values['wait-only'];
    const deadline = Date.now() + timeoutMs();
    if (!waitOnly) {
      const body = values.file ? readFileSync(values.file, 'utf8') : readFileSync(0, 'utf8');
      try {
        const { messages } = askHuman(conv, { as: name, body });
        if (!values.wait) {
          die(0, `Frage gestellt (Nachricht ${messages.at(-1)!.n}). Arbeite weiter; die Antwort bekommst du beim nächsten wait oder post.`);
        }
      } catch (e) {
        const err = e as Error & { code?: string };
        if (err.code === 'NOT_ACTIVE') die(4, `${err.message}\nDokumentiere deinen Stand im Projekt und beende.`);
        throw e;
      }
    }
    for (;;) {
      const { meta, messages } = readConversation(conv);
      if (!meta.participants[name]) die(1, `„${name}“ ist kein Teilnehmer. Teilnehmer: ${meta.order.join(', ')}.`);
      if (meta.status !== 'active') die(4, endText(meta, messagesSince(meta, messages, name)));
      // Gewartet wird auf die letzte eigene Frage, so findet --wait-only sie ohne Nummer wieder.
      const q = messages.findLast((m) => m.ask && m.from === name);
      if (!q) die(1, `${name} hat noch keine Frage gestellt. Frage mit: agentbridge ask --as ${name} <<'EOF' … EOF`);
      if (messages.some((m) => m.from === HUMAN && m.n > q.n)) {
        const { since } = markSeen(conv, name);
        die(0, `Der Mensch hat geantwortet. Neue Nachrichten:\n\n${formatMessages(since)}`);
      }
      const left = deadline - Date.now();
      if (left <= 0) {
        die(3, `Timeout: Der Mensch hat noch nicht geantwortet. Rufe agentbridge ask --as ${name} --wait-only erneut auf; das stellt keine neue Frage.`);
      }
      await delay(Math.min(POLL_MS, left));
    }
  } else if (cmd === 'status') {
    const { meta, messages } = readConversation(conv);
    const people = meta.order.map((n) => `  ${n === meta.turn ? '▶' : ' '} ${n}${meta.participants[n].done ? ' (done)' : ''} – ${meta.participants[n].role}`);
    die(0, [
      `${meta.title} [${meta.id}]`,
      `Status: ${meta.status} · Runde ${meta.round}/${meta.max_rounds} · dran: ${meta.turn} · ${messages.length} Nachrichten`,
      ...people,
    ].join('\n'));
  } else {
    die(1, `Unbekannter Befehl: ${cmd}\n${USAGE}`);
  }
} catch (e) {
  die(1, `Fehler: ${(e as Error).message}`);
}
