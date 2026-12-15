# Architektur

## Komponenten und Datenfluss

```
 Browser (web/, React + xterm)
   │  REST /api/*  (Header x-agentbridge-token)
   │  WS   /ws?token=  subscribe · input · resize  ⇄  conversation · output · scrollback · session
   ▼
 src/server.ts  (node:http + ws, nur 127.0.0.1)
   ├─ src/protocol.ts ──────── liest/schreibt ─────────┐
   ├─ fs.watch(Gesprächsordner) → Push „conversation“  │
   └─ src/sessions.ts                                  ▼
        node-pty: /bin/zsh -lc 'claude …'      <ordner>/conversation.md
        cwd = Projektordner                    <ordner>/sessions.json
              │                                        ▲
              └─ Agent ruft `agentbridge post|wait` ───┘
                 (bin/agentbridge → src/cli.ts → src/protocol.ts)
```

- **protocol.ts:** die einzige Stelle, die die Gesprächsdatei schreibt. CLI und Server nutzen dieses Modul gemeinsam.
- **cli.ts:** `post`, `wait` (Polling alle 2 s), `ask` und `status`. Es läuft auch ohne Server.
- **sessions.ts:** ein PTY je Teilnehmer, Scrollback im Speicher (gekappt auf ca. 200 KB), Session-IDs und Ziel-Prompts in `sessions.json`.
- **mcp.ts:** MCP-Server über stdio (zeilengetrenntes JSON-RPC 2.0, ohne SDK). Werkzeuge `gespraech_anlegen`, `gespraeche_auflisten` und `gespraech_lesen`. Anlegen nutzt `newConversation` aus `sessions.ts` wie `POST /api/conversations`, nimmt aber nur Titel, Rundenlimit und je Teilnehmer Name, Projekt, Rolle und Ziel an: kein `command` (liefe beim Start in einer Shell) und kein `dir` (nur unter `conversationsDir`). Lesen ist auf bekannte Gespräche begrenzt (`requireKnown`) und schreibt nichts, auch kein `seen`. Starten bleibt beim Menschen in der UI.
- **server.ts:** REST, WebSocket, Dateiüberwachung und Auslieferung von `web/dist` mit SPA-Fallback.
  - WS vom Client: `subscribe`, `unsubscribe`, `input`, `resize`.
  - WS vom Server: `conversation`, `output`, `scrollback`, `session`, außerdem `error` (`{type:'error', path, message}`, wenn `subscribe` fehlschlägt).
  - Ein Watcher je Gespräch läuft, solange es mindestens einen Abonnenten hat.
  - SIGINT, SIGTERM und SIGHUP beenden alle PTYs. Eine unbehandelte Ausnahme wird geloggt, räumt die PTYs auf und beendet den Server mit Exit 1.
- **Bekannte Gespräche:** alle Unterordner von `conversationsDir` mit einer `conversation.md`, dazu die Pfade in `config/known.local.json` (jedes in der UI angelegte Gespräch).

## Gesprächsdatei

```markdown
---
id: 2026-12-08-orders-api
title: Orders-API und Client
status: active            # active | done | max_rounds | aborted
max_rounds: 6
round: 2
turn: client-agent
order: [api-agent, client-agent]
participants:
  api-agent: { project: /…/projekt-a, role: REST-Schnittstelle, done: false, seen: 3 }
  client-agent: { project: /…/projekt-b, role: Client, done: false, seen: 2 }
---

<!-- msg n=1 from=api-agent round=1 at=2026-12-08T10:12:03Z done=true -->
### api-agent · Runde 1
Text in Markdown …

<!-- msg n=2 from=client-agent round=1 at=2026-12-08T10:15:40Z ask=true -->
### client-agent · Frage
Soll v1 parallel weiterlaufen? a) ja b) nein

<!-- msg n=3 from=mensch round=1 at=2026-12-08T10:20:11Z -->
### Mensch
Text …
```

- Das Frontmatter liest und schreibt das Paket `yaml`. Ein Ende von `---` am Zeilenanfang kann im YAML nicht vorkommen.
- Nachrichten werden nur an der Kennung `<!-- msg … -->` getrennt. `###` und `---` im Text stören also nicht. Eine Zeile im Text, die selbst mit `<!-- msg ` beginnt, bekommt beim Schreiben ein Leerzeichen vorangestellt.
- Die Zeile `### …` schreibt das Programm selbst. Beim Parsen wird sie verworfen.
- `ask=true` kennzeichnet eine Rückfrage an den Menschen (Überschrift `<name> · Frage`). Fehlt das Attribut, etwa in älteren Dateien, ist `ask` false.
- `at` ist UTC (ISO 8601). Bei Nachrichten vom Menschen ist `round` die laufende Runde.
- `seen` ist die höchste Nachrichtennummer, die der Teilnehmer schon ausgegeben bekommen hat.
  - `wait` setzt sie bei Exit 0 unter dem Lock auf die letzte Nummer.
  - `post` setzt sie auf die Nummer des eigenen Beitrags.
  - `messagesSince` liefert alle Nachrichten anderer mit `n > seen`.
  - `post` gibt außerdem aus, was zwischen dem letzten `wait` und dem Post dazukam („Neu seit deinem letzten wait:“). So geht ein Mensch-Post in dieser Lücke nicht verloren.
  - Ältere Dateien ohne `seen` fallen auf „alles nach dem letzten eigenen Beitrag“ zurück.

## Zug, Runde, Ende

- Nach `post` geht der Zug an den nächsten Teilnehmer in `order`. Springt er vom letzten zum ersten, wird `round` hochgezählt.
- `post` wirft einen Fehler, wenn der Absender nicht dran ist (CLI Exit 2) oder `status` nicht `active` ist (Exit 4).
- `done` eines Teilnehmers ist das Flag seines letzten Beitrags. Wer ohne `--done` postet, öffnet wieder.
- Nach jedem Zugwechsel wird in dieser Reihenfolge geprüft:
  1. Sind alle Teilnehmer `done`, wird `status: done` gesetzt. Das hat Vorrang.
  2. Sonst wird bei `round > max_rounds` `status: max_rounds` gesetzt.
- Ein fertiger Agent bekommt weiter den Zug und bestätigt mit `--done`.
- `postHuman` ändert den Zug nicht und ist auch nach dem Ende erlaubt.
- `askHuman` (CLI `ask`) ist außer der Reihe erlaubt, aber nur bei `status: active` und für bekannte Teilnehmer. Es ändert weder Zug noch Runde noch `done`.
- **Offene Fragen** (`openQuestions`): alle `ask`-Nachrichten, nach denen keine Nachricht von `mensch` mit höherem `n` kam. Eine Mensch-Nachricht beantwortet also alle Fragen davor. `GET /api/conversations` liefert je Gespräch die Zahl als `openQuestions`.
- `ask --wait` und `ask --wait-only` pollen alle 2 s, bis eine Mensch-Nachricht nach der letzten eigenen Frage existiert, und geben dann wie `wait` die ungesehenen Nachrichten aus (`markSeen`). Timeout: Exit 3, weiter mit `--wait-only`, das keine neue Frage stellt. Gesprächsende: Exit 4.
- `skip` gibt den Zug weiter wie ein Post, nur ohne Nachricht.
- `extend n` erhöht `max_rounds`. Ein Gespräch im Status `max_rounds` wird dadurch wieder `active`.
- `abort` setzt `aborted`. Das geht nur, solange das Gespräch aktiv ist.

## Lock und atomares Schreiben

- Jede Änderung läuft so ab: Lock holen, Datei lesen, ändern, schreiben, Lock freigeben.
- Lock: Die Datei `conversation.md.lock` wird mit `openSync(…, 'wx')` exklusiv angelegt.
  - Belegt: neuer Versuch nach 10 bis 50 ms.
  - Ein Lock, der älter als 10 s ist, gilt als veraltet und wird gelöscht.
  - Nach 15 s ohne Erfolg gibt es einen Fehler.
- Schreiben: zuerst in `conversation.md.tmp-<pid>-<zufall>`, dann `rename`. Leser sehen also immer eine vollständige Datei.
- Der Server beobachtet deshalb den **Ordner**, nicht die Datei, denn `rename` ersetzt den Inode. Bevor er pusht, wartet er 50 ms ab, damit schnell folgende Änderungen nur einen Push auslösen.

## Session-Start

Je Teilnehmer startet `node-pty` den Prozess `/bin/zsh -lc '<cmd>'` mit cwd = Projektordner. Der Ordner muss existieren. Die Login-Shell liefert den PATH aus `.zprofile`. Ohne `-i` wird `.zshrc` nicht geladen, so greift der Alias `claude` nicht doppelt.

```
unset <STRIPPED_ENV aus src/sessions.ts>;
export PATH='<repo>/bin':"$PATH";
<commandTemplate oder Override des Teilnehmers>
  --session-id <uuid>          # bei Resume: --resume <uuid>
  --name <name>
  --add-dir <gesprächsordner>
  --allowedTools 'Bash(agentbridge:*)'
  --append-system-prompt '<gerenderter Protokoll-Prompt>'
  -- '<Ziel-Prompt>'           # nur beim Erststart; -- damit ein Ziel mit „-“ keine Option wird
```

- Alle angehängten Argumente werden in einfache Anführungszeichen gesetzt (`shellQuote`). Die Vorlage selbst bleibt Shell-Text, damit z. B. `~` funktioniert.
- `--add-dir` und `--allowedTools` nehmen mehrere Werte. Deshalb folgt auf sie immer eine andere Option, bevor der Ziel-Prompt kommt.
- Ein neuer Start ohne Resume vergibt eine frische UUID, weil eine schon benutzte Session-ID nicht noch einmal vergeben werden kann.
- **Umgebung:**
  - Ausgangspunkt ist `process.env`.
  - Entfernt werden `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_USE_BEDROCK` und `CLAUDE_CODE_USE_VERTEX` (Abrechnung über den Login).
  - Ebenso entfernt werden die Kennungen einer Claude-Session, aus der der Server gestartet wurde: `CLAUDECODE`, `CLAUDE_PID`, `CLAUDE_CODE_ENTRYPOINT`, `CLAUDE_CODE_SESSION_ID`, `CLAUDE_CODE_CHILD_SESSION`, `CLAUDE_CODE_SESSION_ATTENDED`, `CLAUDE_CODE_CHILD_NOTES_DIR`, `CLAUDE_CODE_MESSAGING_SOCKET`, `CLAUDE_CODE_MESSAGING_TOKEN`, `CLAUDE_CODE_EXECPATH` und `CLAUDE_CODE_AGENT`. Sonst hielte sich claude für eine Kind-Session ohne Transcript, `--resume` ginge nicht, und die Agenten könnten über den Messaging-Socket fremde Sessions anschreiben. Vorlieben wie `CLAUDE_EFFORT` oder `CLAUDE_CODE_DISABLE_*` bleiben erhalten. Die Liste steht einmal als `STRIPPED_ENV` in `src/sessions.ts` und gilt für die Umgebung und für die `unset`-Zeile.
  - Gesetzt werden `AGENTBRIDGE_CONVERSATION`, `AGENTBRIDGE_AGENT` und `TERM=xterm-256color`.
  - Die Login-Shell liest Dotfiles, die Schlüssel wieder setzen könnten. Darum werden sie im Befehl noch einmal mit `unset` entfernt, also nach dem Lesen der Dotfiles.
  - `PATH` setzt nur das `export` im Befehl, nach `/etc/zprofile`, denn path_helper sortiert den PATH um.
- **Scrollback:** Er wird auf ca. 200 KB gekappt und beginnt danach an einem Zeilenanfang, damit vorn keine halbe Escape-Sequenz steht.
- **Fehler beim Start:** `POST /api/conversations` startet jede Session einzeln. Schlägt ein Start fehl, bleibt das Gespräch bestehen, und die Antwort ist `{path, errors: ["name: Grund"]}`.

## Sicherheitsmodell

Ein Web-Terminal bedeutet Code-Ausführung. Deshalb gilt:

- Der Server bindet nur an `127.0.0.1`.
- Bei jedem Start entsteht ein neues Token (`crypto.randomBytes(24)`).
  - `/api/*` verlangt den Header `x-agentbridge-token`, `/ws` den Parameter `?token=`.
  - Der Vergleich läuft mit `timingSafeEqual`.
  - Das Frontend verschiebt das Token aus der URL in den `sessionStorage`.
- **Host:** Der Host-Header muss `127.0.0.1:<port>` oder `localhost:<port>` sein, sonst kommt 403. Das gilt für REST, statische Dateien und das WS-Upgrade und schützt vor DNS-Rebinding.
- **Origin:** Erlaubt sind nur `http://127.0.0.1:<port>` und `http://localhost:<port>`. Fehlt der Origin-Header (curl, CLI), reicht das Token.
- **Dev-Modus:** Mit `AGENTBRIDGE_DEV=1` sind zusätzlich Host und Origin `localhost:5173` bzw. `127.0.0.1:5173` erlaubt. Der Vite-Proxy reicht beide unverändert durch, weil `changeOrigin` aus ist.
- REST und WS nehmen nur Pfade an, die zu bekannten Gesprächen gehören, sonst kommt 404. `input` und `resize` wirken nur auf Gespräche, die der Socket abonniert hat.
- Statische Dateien werden gegen Pfad-Traversal geprüft (Ergebnis muss unter `web/dist` liegen).
- Pfade aus der UI werden aufgelöst (`~`) und auf Existenz geprüft.
- Agententext wird im Frontend mit DOMPurify bereinigt.
- Die Gesprächsdatei ist kein Sicherheitsrand. Jeder lokale Prozess kann sie lesen. Die Agenten dürfen sie laut Prompt nur nicht direkt ändern.

## Bekannte Grenzen

- **Zustand „arbeitet“ oder „wartet“ ist geschätzt:** Das Frontend zeigt „arbeitet“, wenn das Terminal in den letzten 3 s Ausgabe hatte, sonst „wartet“. Ob ein Agent wirklich in `wait` hängt, weiß der Server nicht.
- **Startseite pollt:** Die Gesprächsliste wird alle 5 s per REST neu geladen. Es gibt keinen Listen-Kanal auf dem Socket.
- **Lock-Shortcut:** Zwei Prozesse können denselben veralteten Lock gleichzeitig entfernen. Das tritt nur nach einem Absturz mitten im Schreiben auf.
- **Scrollback nur im Speicher:** Nach einem Server-Neustart ist die Terminal-Historie weg. Das Gespräch selbst bleibt, die Session lässt sich mit `--resume` fortsetzen.
- **Nicht mit echtem `claude` geprüft:**
  - ob es `--name` gibt
  - ob `Bash(agentbridge:*)` einen Heredoc-Aufruf ohne Freigabe durchlässt
  - ob `--append-system-prompt` beim Resume greift
- **Startbefehl je Teilnehmer:** Der Override ersetzt nur die Vorlage, die Flags kommen immer dazu. Ein nacktes `bash` scheitert daran.
- **Sortierung der Liste:** nach mtime, also nach zuletzt geändertem Gespräch, nicht nach Erstellung.

## Optionaler LLM-Moderator (später)

Heute moderiert die App nach Regeln: Reihenfolge, Rundenlimit, `--done`. Ein LLM-Moderator wäre ein zusätzlicher Agent.

**Wann er sich lohnt**
- Ab etwa 3 Agenten. Dann wird es schwer, alle Nachrichten zu lesen, und eine starre Reihenfolge verschenkt Züge.
- Für Zusammenfassungen am Ende jeder Runde: Entscheidungen, offene Punkte, wer wartet auf wen.
- Für einen Kickoff-Vertrag in Runde 1: Er sammelt Ziele und Schnittstellen und legt fest, wer was liefert.
- Bei zwei Agenten mit klarem Vertrag lohnt er sich nicht.

**Wie er sich einfügen würde**
- Er ist ein normaler Teilnehmer in `order`, etwa an erster oder letzter Stelle, ohne eigenes Projekt (cwd = Gesprächsordner, nur Leserechte).
- Er bekommt eine eigene Vorlage `templates/moderator.de.md` statt `protocol.de.md`. Darin steht seine Aufgabe: zusammenfassen, Fragen bündeln, offene Punkte nachhalten, bei Einigkeit alle zu `--done` auffordern.
- Er nutzt dasselbe CLI (`wait`, `post`). An `protocol.ts` ändert sich nichts.
- Optional bekommt er ein Recht, das der Server prüft, etwa `skip` oder einen Zug gezielt vergeben. Dafür bräuchte es eine neue Funktion in `protocol.ts` und eine CLI-Option.

**Kosten und Risiken**
- Jede Runde kostet einen zusätzlichen Modellaufruf, und der Kontext wächst, weil er alles liest.
- Er braucht Rundenbudget: Bei gleichem `max_rounds` bleiben den Fach-Agenten weniger Züge.
- Er kann Inhalte falsch zusammenfassen oder Entscheidungen erfinden. Seine Beiträge müssen darum als Moderation erkennbar sein und dürfen keinen Vertrag ersetzen. Verträge bleiben Dateien in den Projekten.
- Er kann das Gespräch vorschnell beenden oder unnötig verlängern. `--done` bleibt daher bei den Fach-Agenten, `aborted` beim Menschen.
