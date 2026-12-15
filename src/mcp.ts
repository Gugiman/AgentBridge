// MCP-Server über stdio (zeilengetrenntes JSON-RPC 2.0): Gespräche anlegen, auflisten und lesen, nie starten.
// stdout gehört allein dem Protokoll, Meldungen gehen auf stderr.
import { createInterface } from 'node:readline';
import { HUMAN, readConversation } from './protocol.ts';
import { listConversations, newConversation, requireKnown, settings } from './sessions.ts';

// Für Tests: Gesprächsordner ohne Eingriff in die Einstellungen umlenken.
const conversationsDir = () => process.env.AGENTBRIDGE_CONVERSATIONS_DIR || settings().conversationsDir;

const TOOLS = [
  {
    name: 'gespraech_anlegen',
    description: 'Legt ein AgentBridge-Gespräch an, startet es aber nicht. Die Sessions startet der Mensch in der AgentBridge-Oberfläche.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Titel des Gesprächs' },
        maxRounds: { type: 'integer', minimum: 1, description: 'Rundenlimit; ohne Angabe gilt die Vorgabe aus den Einstellungen' },
        participants: {
          type: 'array', minItems: 1, description: 'Teilnehmer in Zugreihenfolge; wer oben steht, beginnt',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string', description: 'a-z, 0-9 und -, höchstens 32 Zeichen' },
              project: { type: 'string', description: 'Pfad zum vorhandenen Projektordner (~ erlaubt)' },
              role: { type: 'string', description: 'Verantwortung im Gespräch' },
              goal: { type: 'string', description: 'Ziel-Prompt, den die Session beim Start bekommt' },
            },
            required: ['name', 'project'],
            additionalProperties: false,
          },
        },
      },
      required: ['title', 'participants'],
      additionalProperties: false,
    },
  },
  {
    name: 'gespraeche_auflisten',
    description: 'Listet die bekannten AgentBridge-Gespräche mit Pfad, Status, Runde, Zug und offenen Fragen. Nur lesend.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'gespraech_lesen',
    description: 'Liest ein bekanntes AgentBridge-Gespräch: Kopfdaten, Teilnehmer und Nachrichten. Nur lesend.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Pfad der conversation.md, wie ihn gespraeche_auflisten liefert' },
        since: { type: 'integer', minimum: 0, description: 'Nur Nachrichten mit größerer Nummer' },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
];

function anlegen(a: any): string {
  const list = Array.isArray(a?.participants) ? a.participants : [];
  // Nur diese Felder: command liefe beim Start in einer Shell, dir legte das Gespräch außerhalb von conversationsDir an.
  const path = newConversation({
    title: a?.title,
    maxRounds: a?.maxRounds,
    participants: list.map((p: any) => ({ name: p?.name, project: p?.project, role: p?.role, goal: p?.goal })),
  }, { conversationsDir: conversationsDir(), defaultRounds: settings().defaultRounds });
  return `Gespräch angelegt: ${path}\nGestartet ist noch nichts. Die Sessions startet der Mensch in der AgentBridge-Oberfläche.`;
}

function auflisten(): string {
  const list = listConversations(conversationsDir());
  if (!list.length) return 'Keine Gespräche gefunden.';
  return list.map(({ path, meta, openQuestions }) =>
    `- ${meta.title} (${meta.id}) · Status ${meta.status} · Runde ${meta.round}/${meta.max_rounds} · dran: ${meta.turn}`
    + ` · offene Fragen: ${openQuestions}\n  ${path}`).join('\n');
}

function lesen(a: any): string {
  const path = requireKnown(a?.path, conversationsDir());
  const since = Number(a?.since ?? 0);
  if (!Number.isInteger(since) || since < 0) throw new Error('since muss eine ganze Zahl ab 0 sein.');
  const { meta, messages } = readConversation(path);
  const head = [
    `# ${meta.title} (${meta.id})`,
    `Status ${meta.status} · Runde ${meta.round}/${meta.max_rounds} · dran: ${meta.turn}`,
    'Teilnehmer:',
    ...meta.order.map((n) => `- ${n}: ${meta.participants[n].role} (Projekt: ${meta.participants[n].project})`),
  ];
  const shown = messages.filter((m) => m.n > since);
  const body = shown.map((m) => {
    const label = m.from === HUMAN ? 'Mensch' : m.ask ? `${m.from} · Frage` : `${m.from} · Runde ${m.round}${m.done ? ' · fertig' : ''}`;
    return `## #${m.n} ${label} (${m.at})\n${m.body}`;
  });
  return [...head, '', shown.length ? body.join('\n\n') : 'Keine Nachrichten.'].join('\n');
}

const rpcError = (code: number, message: string) => Object.assign(new Error(message), { code });
const TOOL_FNS: Record<string, (a: any) => string> = { gespraech_anlegen: anlegen, gespraeche_auflisten: auflisten, gespraech_lesen: lesen };

function handle(m: any): unknown {
  switch (m.method) {
    case 'initialize':
      return {
        protocolVersion: m.params?.protocolVersion ?? '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'agentbridge', version: '0.1.0' },
      };
    case 'ping': return {};
    case 'tools/list': return { tools: TOOLS };
    case 'tools/call': {
      const fn = TOOL_FNS[m.params?.name];
      if (!fn) throw rpcError(-32602, `Unbekanntes Werkzeug: ${m.params?.name}`);
      try {
        return { content: [{ type: 'text', text: fn(m.params.arguments ?? {}) }] };
      } catch (e) {
        return { content: [{ type: 'text', text: (e as Error).message }], isError: true };
      }
    }
    default: throw rpcError(-32601, `Unbekannte Methode: ${m.method}`);
  }
}

const send = (msg: object) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');

createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  let m: any;
  try { m = JSON.parse(line); } catch { return send({ id: null, error: { code: -32700, message: 'Ungültiges JSON.' } }); }
  // Benachrichtigungen (notifications/*) haben keine id und bekommen keine Antwort.
  if (m?.id === undefined || m.id === null) return;
  try {
    send({ id: m.id, result: handle(m) });
  } catch (e) {
    const code = (e as { code?: unknown }).code;
    console.error(`MCP ${m.method}: ${(e as Error).message}`);
    send({ id: m.id, error: { code: Number.isInteger(code) ? code : -32603, message: (e as Error).message } });
  }
});
