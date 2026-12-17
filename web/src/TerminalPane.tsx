import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { api, onMessage, send } from './api';
import { chunks } from './chunks';
import { agentColor, shortPath } from './ui';

// The terminal stays dark in both themes: agent TUIs pick their ANSI colors for a dark background.
const TERM_THEME = {
  background: '#0d1117',
  foreground: '#d6dde6',
  cursor: '#d6dde6',
  selectionBackground: '#33415588',
};

export interface PaneProps {
  path: string;
  name: string;
  order: string[];
  project: string;
  isTurn: boolean;
  done: boolean;
  running: boolean;
  sessionId?: string | null;
  mode: 'full' | 'collapsed' | 'hidden';
  now: number;
  onFocus?: () => void;
  onError: (msg: string) => void;
}

export default function TerminalPane(p: PaneProps) {
  const host = useRef<HTMLDivElement>(null);
  const lastOutput = useRef(0);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const el = host.current!;
    const term = new Terminal({
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      fontSize: 13,
      cursorBlink: true,
      scrollback: 5000,
      theme: TERM_THEME,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);

    let size = '';
    // Hidden panes (tabs, focus strip, narrow layout) have no size; fitting them would collapse the terminal.
    const refit = () => {
      if (!el.offsetWidth || !el.offsetHeight) return;
      fit.fit();
      const s = `${term.cols}x${term.rows}`;
      if (s !== size) {
        size = s;
        send({ type: 'resize', path: p.path, name: p.name, cols: term.cols, rows: term.rows });
      }
    };
    const ro = new ResizeObserver(refit);
    ro.observe(el);

    const input = term.onData((data) => {
      for (const part of chunks(data)) send({ type: 'input', path: p.path, name: p.name, data: part });
    });
    const off = onMessage((m) => {
      if (m.path !== p.path || !('name' in m) || m.name !== p.name) return;
      if (m.type === 'output') {
        lastOutput.current = Date.now();
        term.write(m.data);
      } else if (m.type === 'scrollback') {
        term.reset();
        term.write(m.data);
        size = ''; // the server may have restarted the PTY with a default size
        refit();
      } else if (m.type === 'session' && m.running) {
        size = ''; // a fresh PTY may have started before the server knew our size
        refit();
      }
    });
    return () => {
      off();
      input.dispose();
      ro.disconnect();
      term.dispose();
    };
  }, [p.path, p.name]);

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      p.onError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const working = p.now - lastOutput.current < 3000;
  const status = p.isTurn
    ? { label: 'dran', cls: 'turn' }
    : p.done
      ? { label: 'fertig', cls: 'done' }
      : !p.running
        ? { label: 'beendet', cls: 'stopped' }
        : working
          ? { label: 'arbeitet', cls: 'working' }
          : { label: 'wartet', cls: 'waiting' };
  const color = agentColor(p.name, p.order);

  return (
    <section
      className={`term-card is-${p.mode}${p.isTurn ? ' is-turn' : ''}`}
      style={{ '--accent': color } as CSSProperties}
      aria-label={`Terminal ${p.name}`}
    >
      <header className="term-head">
        <span className="dot" style={{ background: color }} aria-hidden="true" />
        {p.onFocus ? (
          <button type="button" className="term-name btn-link" onClick={p.onFocus}>
            {p.name}
          </button>
        ) : (
          <span className="term-name">{p.name}</span>
        )}
        <span className="term-path" title={p.project}>
          {shortPath(p.project)}
        </span>
        <span className={`term-status st-${status.cls}`}>{status.label}</span>
        <span className="spacer" />
        {!p.running && (
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => run(() => api.start(p.path, p.name, false))}>
            Start
          </button>
        )}
        {!p.running && p.sessionId && (
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => run(() => api.start(p.path, p.name, true))}>
            Fortsetzen
          </button>
        )}
        {p.running && (
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => run(() => api.stop(p.path, p.name))}>
            Stop
          </button>
        )}
      </header>
      <div className="term-body" ref={host} />
    </section>
  );
}
