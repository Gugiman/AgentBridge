# AgentBridge Web

Vite + React frontend. The real server serves the build from `web/dist`.

```sh
npm install
npm run build   # tsc + vite, output in dist/
npm test        # small node:test checks
```

## Development

The dev server (port 5173) proxies `/api` and `/ws` to `127.0.0.1:${AGENTBRIDGE_PORT:-4317}`.

Against the real server: start it in the repo root with `AGENTBRIDGE_DEV=1 npm start`. Without that flag it
rejects the 5173 origin. Then open `http://localhost:5173/?token=<token from the server console>`.

Against the mock (no Claude sessions, fake data):

```sh
npm run mock    # 127.0.0.1:4317, token "test"
npm run dev     # open http://localhost:5173/?token=test
```

If 4317 is taken, set `AGENTBRIDGE_PORT=4318` for both commands. Test hooks of the mock are listed at the top of
`mock-server.mjs`.
