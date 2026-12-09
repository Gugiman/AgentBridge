# AgentBridge – Hinweise für die Entwicklung

Lokale Web-App, die mehrere Claude-Code-Sessions über eine gemeinsame Gesprächsdatei koordiniert. Zuerst lesen: `README.md` (Nutzung), `docs/ARCHITEKTUR.md` (Format, Regeln, Sicherheit).

## Stack
- Backend: Node 26 und TypeScript ohne Build über natives Type-Stripping, `"type": "module"`.
  - Nur Syntax, die sich löschen lässt: keine `enum`, keine Parameter Properties, keine `namespace` mit Werten.
  - Importe mit Endung `.ts`, Typ-Importe als `import { type X }`.
- Backend-Abhängigkeiten: nur `node-pty`, `ws` und `yaml`.
- Frontend in `web/`: React, Vite, `@xterm/xterm`, `marked` und `DOMPurify`, mit eigener `package.json`.

## Befehle
```sh
npm i                              # postinstall setzt +x auf node-pty spawn-helper
npm start                          # Server auf 127.0.0.1:4317, URL mit Token in der Ausgabe
AGENTBRIDGE_PORT=4318 npm start    # anderer Port (Vite-Proxy liest dieselbe Variable)
npm test                           # node --test 'test/*.test.ts'
cd web && npm i && npm run build   # Frontend nach web/dist
AGENTBRIDGE_DEV=1 npm start        # Backend erlaubt zusätzlich Host/Origin von Vite (5173)
cd web && npm run dev              # Vite auf 5173, Proxy auf das Backend
cd web && npm run mock             # Fake-Backend für UI-Arbeit, Token „test“
```

## Wo was liegt
- `src/protocol.ts`: Gesprächsdatei parsen und schreiben, Lock, Zug-, Runden- und Ende-Logik
- `src/cli.ts` und `bin/agentbridge`: CLI `post`, `wait`, `status`
- `src/sessions.ts`: PTY-Start, Befehl, Umgebung, Scrollback, `sessions.json`
- `src/server.ts`: REST, WebSocket, fs.watch, statisches `web/dist`
- `web/src/api.ts`: Client-Seite des API-Vertrags (Typen, REST, WS)
- `templates/protocol.de.md`: Protokoll-Prompt; `protocol.local.md` überschreibt ihn (gitignored)
- `config/agentbridge.json`: Vorgaben; `*.local.json` sind Laufzeitdaten (gitignored)
- `test/`: Tests mit `node:test`

## Regeln
- Ändere den API-Vertrag immer in `src/server.ts` und `web/src/api.ts` zugleich: Routen, Felder, WS-Nachrichten. Pass die Mock-Daten in `web/mock-server.mjs` mit an.
- Nur `src/protocol.ts` schreibt die Gesprächsdatei und ihr Frontmatter, immer über Lock und atomares rename. Kein anderer Code schreibt `conversation.md` direkt.
- Füge keine neuen Abhängigkeiten hinzu, solange Node oder eine vorhandene Abhängigkeit reicht. Nennt ein Auftrag einen Grund, schreib ihn in den Bericht.
- Teste mit `node --test`. Neue Logik in `protocol.ts`, `cli.ts` oder bei Befehl und Quoting in `sessions.ts` bekommt einen Test.
- Starte in Tests nie echtes `claude`. Für PTY-Tests überschreibst du den Startbefehl mit `bash -c '…' _`. Temporäre Dateien gehören unter `os.tmpdir()`.
- Halte den Server auf `127.0.0.1` mit Token-, Host- und Origin-Prüfung. Lockere das nie für Bequemlichkeit; 5173 bleibt an `AGENTBRIDGE_DEV=1` gebunden.
- Schreib Texte für Nutzer und Agenten auf Deutsch.
