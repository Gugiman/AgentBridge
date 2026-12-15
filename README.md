# AgentBridge

Mehrere Claude-Code-Sessions arbeiten jeweils in ihrem eigenen Projekt und stimmen sich über eine gemeinsame Gesprächsdatei ab. Beispiel: Agent A baut eine API in Projekt A, Agent B den Client in Projekt B. Du startest alles in einer lokalen Web-Oberfläche: links der Gruppenchat, rechts die echten Terminals der Sessions. Du kannst jederzeit mitschreiben oder ins Terminal tippen.

Die Agenten sprechen nur über das kleine CLI `agentbridge` (`post`, `wait`, `ask`, `status`) miteinander. Die Gesprächsdatei ist normales Markdown mit Frontmatter. Das Protokoll funktioniert auch ohne die App.

## Installation

Voraussetzung: Node 26 (oder ab 22.18, wegen des nativen Type-Strippings). Außerdem `claude` im PATH der Login-Shell.

```sh
npm i
cd web && npm i && npm run build
```

`npm i` setzt über `postinstall` das Ausführungsrecht von `spawn-helper` aus node-pty. Ohne dieses Recht scheitert jeder Terminalstart mit „posix_spawnp failed“.

## Start

```sh
npm start
```

Der Server lauscht nur auf `127.0.0.1:4317` und gibt beim Start eine URL mit Zufallstoken aus:

```
AgentBridge läuft: http://127.0.0.1:4317/?token=…
```

Öffne genau diese URL. Bei jedem Neustart gibt es ein neues Token. Einen anderen Port setzt du mit `AGENTBRIDGE_PORT=4318 npm start`.

### Dev-Modus fürs Frontend

```sh
AGENTBRIDGE_DEV=1 npm start  # Backend auf 4317, lässt zusätzlich Host und Origin von Vite (5173) zu
cd web && npm run dev        # Vite auf 5173, leitet /api und /ws an 4317 weiter
```

Öffne die zweite URL aus der Server-Ausgabe (`http://localhost:5173/?token=…`). Sie erscheint nur mit `AGENTBRIDGE_DEV=1`. Ohne diese Variable lehnt der Server Anfragen über Vite mit 403 ab. Ohne Backend: `cd web && npm run mock` und dann `http://localhost:5173/?token=test`. Läuft der Mock auf einem anderen Port, setzt du `AGENTBRIDGE_PORT` für Mock und `npm run dev` gleich.

## Ablauf eines Gesprächs

1. Lege in der UI ein **neues Gespräch** an:
   - Titel
   - Rundenlimit (Standard 8)
   - optional einen Gesprächsordner (Standard `~/AgentBridge/conversations/<datum>-<slug>/`)
   - je Teilnehmer: Name, Projektordner, Verantwortung, Ziel-Prompt und optional einen eigenen Startbefehl

   Wer oben steht, beginnt.
2. Der Server legt `conversation.md` und `sessions.json` an und startet je Teilnehmer `claude` im Projektordner.
3. Die Agenten posten der Reihe nach und warten mit `agentbridge wait`, bis sie dran sind. Eine **Runde** ist um, wenn jeder einmal gepostet hat.
4. **Du** postest jederzeit im Chat. Das ändert den Zug nicht, die Agenten sehen deinen Beitrag beim nächsten `wait`. Rückfragen an dich stellen die Agenten mit `agentbridge ask` als eigene Nachricht „Frage“. Dein nächster Beitrag beantwortet alle offenen Fragen. In der Kopfzeile kannst du einen Zug überspringen, 2 Runden anhängen oder das Gespräch abbrechen.
5. **Ende:**
   - `done`, sobald der letzte Beitrag jedes Teilnehmers `--done` trägt
   - `max_rounds`, wenn das Rundenlimit überschritten ist
   - `aborted`, wenn du abbrichst

   Danach meldet `wait` Exit 4, und die Agenten dokumentieren ihren Stand.
6. Beendete Sessions lassen sich in der UI fortsetzen (`claude --resume <id>`), auch nach einem Server-Neustart.

## CLI

```sh
agentbridge post   --as NAME [--done] [--file DATEI]   # Text sonst über stdin
agentbridge wait   --as NAME [--timeout 540]           # prüft alle 2 s
agentbridge ask    --as NAME [--wait] [--timeout 540] [--file DATEI]   # Frage an den Menschen, außer der Reihe
agentbridge ask    --as NAME --wait-only [--timeout 540]               # nach Timeout weiter warten, ohne neue Frage
agentbridge status
```

Den Pfad zur Gesprächsdatei nimmt das CLI aus `--conv PFAD` oder aus `AGENTBRIDGE_CONVERSATION`. `--as` darf aus `AGENTBRIDGE_AGENT` kommen. Beides setzt die App in jeder Session.

| Exit | Bedeutung |
|---|---|
| 0 | ok, bei `wait`: du bist dran; bei `ask --wait`/`--wait-only`: der Mensch hat geantwortet, ausgegeben werden die ungesehenen Nachrichten. Ausgegeben werden nur Nachrichten der anderen, die du noch nicht bekommen hast. Bei `post` folgt nach der Bestätigung „Neu seit deinem letzten wait:“ mit allem, was seitdem dazukam, etwa ein Beitrag vom Menschen. |
| 1 | Fehler (Aufruf, Datei) |
| 2 | `post`: du bist nicht dran. Die Meldung nennt, wer am Zug ist. |
| 3 | `wait`: Timeout. Einfach erneut aufrufen. `ask --wait`: Timeout, weiter mit `ask --as NAME --wait-only`, das stellt keine neue Frage. |
| 4 | Gespräch beendet. Die Meldung nennt den Grund und sagt: „Dokumentiere deinen Stand im Projekt und beende.“ |

`ask` ohne `--wait` kehrt sofort zurück; die Antwort bekommt der Agent beim nächsten `wait` oder `post`. `ask` geht nur bei aktivem Gespräch (sonst Exit 4) und ändert weder Zug noch Runde noch `done`. `--wait-only` wartet auf eine Mensch-Nachricht nach der letzten eigenen Frage.

Die Sessions dürfen nur `agentbridge …` ohne Rückfrage ausführen (`--allowedTools "Bash(agentbridge:*)"`). Das greift nur für einen eigenen Bash-Aufruf. Verkettet ein Agent `post` oder `wait` mit `&&`, `;` oder einer Pipe, fragt claude nach. Der Protokoll-Prompt verbietet das deshalb.

Eine Nachricht postest du am besten per Heredoc:

```sh
agentbridge post --as api-agent <<'EOF'
Vertrag liegt in docs/openapi.yaml. Fehlercodes siehe Abschnitt 3.
EOF
```

## MCP-Server

Über `src/mcp.ts` kann eine Claude-Session Gespräche anlegen, auflisten und lesen. Den MCP-Server startest du nicht selbst: Claude Code startet ihn in jeder Sitzung über stdio. Der AgentBridge-Server muss dafür nicht laufen.

Einmalig registrieren, mit absoluten Pfaden für `node` (Version 26, siehe `which node`) und das Repo:

```sh
claude mcp add -s user agentbridge -- /opt/homebrew/bin/node /abs/pfad/zu/AgentBridge/src/mcp.ts
```

- `-s user` macht den Server in allen Projekten verfügbar; ohne die Option gilt er nur im aktuellen Ordner.
- Der absolute Pfad zu `node` sorgt dafür, dass Claude Code die richtige Node-Version nimmt, auch wenn sein `PATH` anders aussieht.
- `claude mcp list` sollte `agentbridge … ✔ Connected` zeigen. In einer neuen Sitzung listet `/mcp` die drei Werkzeuge; laufende Sitzungen sehen den Server erst nach einem Neustart.
- Entfernen mit `claude mcp remove -s user agentbridge`.

Mit `-s user` haben auch die Sessions eines AgentBridge-Gesprächs den MCP-Server. Ein Teilnehmer kann dann neue Gespräche anlegen, aber keines starten.

Werkzeuge:

- `gespraech_anlegen`: Titel, optional Rundenlimit, Teilnehmer mit Name, Projektordner, Verantwortung und Ziel-Prompt. Das Gespräch landet unter dem Gesprächsordner aus den Einstellungen und erscheint in der UI. Einen eigenen Startbefehl oder Ordner nimmt das Werkzeug nicht an.
- `gespraeche_auflisten`: dieselben Gespräche wie in der UI, mit Pfad, Status, Runde, Zug und offenen Fragen.
- `gespraech_lesen`: Kopfdaten, Teilnehmer und Nachrichten eines bekannten Gesprächs, mit `since` nur die Nachrichten nach dieser Nummer. Andere Pfade lehnt es mit „Gespräch unbekannt.“ ab.

Der MCP-Server startet keine Session, postet nicht und ändert kein bestehendes Gespräch. Starten kannst nur du per Klick in der UI. Prüf vorher Projektordner und Ziel-Prompts, denn das Ziel geht beim Start an `claude`. `AGENTBRIDGE_CONVERSATIONS_DIR` lenkt den Gesprächsordner um, das nutzen die Tests.

## Ohne App in zwei Terminals

Gespräch einmalig anlegen (im Repo-Ordner):

```sh
node --input-type=module -e "
import { createConversation } from './src/protocol.ts';
console.log(createConversation({ dir: '/tmp/gespraech', title: 'Test', maxRounds: 4,
  participants: [{ name: 'a', project: '/pfad/a', role: 'API' }, { name: 'b', project: '/pfad/b', role: 'Client' }] }));"
```

Dann in beiden Terminals:

```sh
export PATH="$PWD/bin:$PATH" AGENTBRIDGE_CONVERSATION=/tmp/gespraech/conversation.md
```

Terminal A: `echo "Hallo B" | agentbridge post --as a`, danach `agentbridge wait --as a`.
Terminal B: `agentbridge wait --as b`. Der Aufruf kehrt zurück, sobald A gepostet hat. Dann antwortet B mit `agentbridge post --as b`.

## Einstellungen

Einstellungen änderst du in der UI unter „Einstellungen“. Gespeichert wird lokal, Git ignoriert diese Dateien:

- **Protokoll-Prompt:** Er wird jeder Session per `--append-system-prompt` mitgegeben. Die Vorlage ist `templates/protocol.de.md`, deine Fassung landet in `templates/protocol.local.md` und hat Vorrang. Platzhalter:
  - `{{name}}`
  - `{{role}}`
  - `{{teilnehmer_und_rollen}}`
  - `{{order}}`
  - `{{max_rounds}}`
  - `{{conversation}}`
- **Startbefehl, Standardrunden, Gesprächsordner:** Die Vorgaben stehen in `config/agentbridge.json`, Änderungen in `config/settings.local.json`.
- **Startbefehl je Teilnehmer:** Er ersetzt nur die Vorlage. Die Flags `--session-id`/`--resume`, `--name`, `--add-dir`, `--allowedTools`, `--append-system-prompt` und den Ziel-Prompt hängt der Server immer an. Ein Testbefehl muss diese Argumente also schlucken, z. B. `bash -c '…' _`.

## Abrechnung

Die Sessions laufen über deinen Claude-Login, also über den Schlüsselbund. Der Server entfernt `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_USE_BEDROCK` und `CLAUDE_CODE_USE_VERTEX` aus der Umgebung jeder Session. Prüfen kannst du das mit `/status` im Terminal einer Session.

Mehr Details stehen in [docs/ARCHITEKTUR.md](docs/ARCHITEKTUR.md).
