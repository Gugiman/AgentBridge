import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { api, onConnection, onMessage, subscribe, type Conversation } from './api';
import Chat from './Chat';
import TerminalPane from './TerminalPane';
import { agentColor, formatDuration, StatusChip, ThemeToggle } from './ui';

type Layout = 'columns' | 'tabs' | 'focus';
const LAYOUTS: [Layout, string][] = [
  ['columns', 'Spalten'],
  ['tabs', 'Tabs'],
  ['focus', 'Fokus'],
];
const WARN_MS = 15 * 60 * 1000;

function useMedia(query: string) {
  const [match, setMatch] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const mq = matchMedia(query);
    const on = () => setMatch(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [query]);
  return match;
}

export default function ConversationView({
  path,
  notice,
  onBack,
}: {
  path: string;
  notice?: string[];
  onBack: () => void;
}) {
  const [conv, setConv] = useState<Conversation | null>(null);
  const [error, setError] = useState(() => notice?.join('\n') ?? '');
  const [online, setOnline] = useState(true);
  const [now, setNow] = useState(Date.now);
  const [layout, setLayout] = useState<Layout>('columns');
  const [picked, setPicked] = useState<string | null>(null);
  const [mobileTab, setMobileTab] = useState<'chat' | 'terms'>('chat');
  const [chatWidth, setChatWidth] = useState(440);
  const [confirmAbort, setConfirmAbort] = useState(false);
  const [busy, setBusy] = useState(false);
  const main = useRef<HTMLDivElement>(null);
  const narrow = useMedia('(max-width: 899px)');

  useEffect(() => {
    api.get(path).then(setConv, (e: Error) => setError(e.message));
  }, [path]);

  // Subscribe only after the first render with panes, so their output listeners exist before scrollback arrives.
  const loaded = conv !== null;
  useEffect(() => {
    if (!loaded) return;
    const offMsg = onMessage((m) => {
      if (m.path !== path) return;
      if (m.type === 'conversation') setConv(m.data);
      else if (m.type === 'error') setError(m.message);
      else if (m.type === 'session')
        setConv((c) => c && { ...c, sessions: { ...c.sessions, [m.name]: { ...c.sessions[m.name], running: m.running } } });
    });
    const offConn = onConnection(setOnline);
    const unsub = subscribe(path);
    return () => {
      offMsg();
      offConn();
      unsub();
    };
  }, [loaded, path]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  if (!conv) {
    return (
      <main className="center-note">
        {error ? (
          <p className="alert" role="alert">
            {error}
          </p>
        ) : (
          <p className="muted">Lade Gespräch …</p>
        )}
        <button type="button" className="btn" onClick={onBack}>
          ← Zur Übersicht
        </button>
      </main>
    );
  }

  const { meta, messages, sessions } = conv;
  const active = meta.status === 'active';
  const lastAt = messages.length ? new Date(messages[messages.length - 1].at).getTime() : NaN;
  const waited = now - lastAt;
  const current = picked && meta.order.includes(picked) ? picked : meta.order.includes(meta.turn) ? meta.turn : meta.order[0];

  async function act(fn: () => Promise<unknown>) {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function dragSplit(e: PointerEvent<HTMLDivElement>) {
    if (!e.currentTarget.hasPointerCapture(e.pointerId) || !main.current) return;
    const box = main.current.getBoundingClientRect();
    setChatWidth(Math.min(Math.max(e.clientX - box.left, 280), box.width - 320));
  }

  function keySplit(e: KeyboardEvent<HTMLDivElement>) {
    const step = e.key === 'ArrowLeft' ? -32 : e.key === 'ArrowRight' ? 32 : 0;
    if (!step) return;
    e.preventDefault();
    const max = (main.current?.clientWidth ?? 1200) - 320;
    setChatWidth((w) => Math.min(Math.max(w + step, 280), max));
  }

  return (
    <div className="conv">
      <header className="conv-head">
        <button type="button" className="btn btn-icon btn-ghost" aria-label="Zur Übersicht" onClick={onBack}>
          ←
        </button>
        <h1 className="conv-title" title={meta.title}>
          {meta.title}
        </h1>
        <div className="rounds" role="img" aria-label={`Runde ${meta.round} von ${meta.max_rounds}`}>
          <span className="rounds-bar" aria-hidden="true">
            {Array.from({ length: Math.max(meta.max_rounds, 1) }, (_, i) => (
              <span key={i} className={i < meta.round ? 'on' : ''} />
            ))}
          </span>
          <span className="rounds-text" aria-hidden="true">
            {meta.round}/{meta.max_rounds}
          </span>
        </div>
        <StatusChip status={meta.status} />
        {active && meta.turn && (
          <span className={`turn-info${waited >= WARN_MS ? ' is-warn' : ''}`}>
            <span className="dot" style={{ background: agentColor(meta.turn, meta.order) }} aria-hidden="true" />
            dran: <strong>{meta.turn}</strong>
            {!Number.isNaN(waited) && (
              <span className="turn-time" title="seit der letzten Nachricht">
                {formatDuration(waited)}
              </span>
            )}
          </span>
        )}
        {!online && (
          <span className="offline" role="status">
            Verbindung getrennt, verbinde neu …
          </span>
        )}
        <span className="spacer" />
        <div className="conv-actions">
          <button type="button" className="btn btn-sm" disabled={!active || busy} onClick={() => act(() => api.action(path, 'skip'))}>
            Zug überspringen
          </button>
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => act(() => api.action(path, 'extend', 2))}>
            +2 Runden
          </button>
          {confirmAbort ? (
            <span className="confirm" role="group" aria-label="Abbrechen bestätigen">
              <span>Wirklich abbrechen?</span>
              <button
                type="button"
                className="btn btn-sm btn-danger"
                autoFocus
                onClick={() => {
                  setConfirmAbort(false);
                  act(() => api.action(path, 'abort'));
                }}
              >
                Ja, abbrechen
              </button>
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => setConfirmAbort(false)}>
                Nein
              </button>
            </span>
          ) : (
            <button
              type="button"
              className="btn btn-sm btn-danger-outline"
              disabled={!active || busy}
              onClick={() => setConfirmAbort(true)}
            >
              Abbrechen
            </button>
          )}
        </div>
        <span className="theme-slot">
          <ThemeToggle />
        </span>
      </header>
      {error && (
        <div className="alert alert-bar" role="alert">
          <span>{error}</span>
          <button type="button" className="btn btn-icon btn-ghost" aria-label="Meldung schließen" onClick={() => setError('')}>
            ✕
          </button>
        </div>
      )}

      {narrow && (
        <div className="tabs mobile-tabs" role="tablist" aria-label="Ansicht">
          {(['chat', 'terms'] as const).map((t) => (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={mobileTab === t}
              className="tab"
              onClick={() => setMobileTab(t)}
            >
              {t === 'chat' ? 'Chat' : 'Terminals'}
            </button>
          ))}
        </div>
      )}

      <div
        className={`conv-main${narrow ? ' is-narrow' : ''}`}
        ref={main}
        style={{ '--chat-w': `${chatWidth}px` } as CSSProperties}
      >
        <section className="chat-pane" aria-label="Chat" hidden={narrow && mobileTab !== 'chat'}>
          <Chat path={path} messages={messages} order={meta.order} />
        </section>
        {!narrow && (
          <div
            className="splitter"
            role="separator"
            aria-orientation="vertical"
            aria-label="Breite des Chats"
            aria-valuemin={280}
            aria-valuemax={Math.max(280, (main.current?.clientWidth ?? 1200) - 320)}
            aria-valuenow={Math.round(chatWidth)}
            tabIndex={0}
            onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
            onPointerMove={dragSplit}
            onKeyDown={keySplit}
          />
        )}
        <section className="terms-pane" aria-label="Terminals" hidden={narrow && mobileTab !== 'terms'}>
          <div className="terms-toolbar">
            <div className="segmented" role="group" aria-label="Layout">
              {LAYOUTS.map(([l, label]) => (
                <button key={l} type="button" aria-pressed={layout === l} onClick={() => setLayout(l)}>
                  {label}
                </button>
              ))}
            </div>
            {layout === 'tabs' && (
              <div className="tabs" role="tablist" aria-label="Terminal wählen">
                {meta.order.map((n) => (
                  <button
                    key={n}
                    type="button"
                    role="tab"
                    className="tab"
                    aria-selected={current === n}
                    onClick={() => setPicked(n)}
                  >
                    <span className="dot" style={{ background: agentColor(n, meta.order) }} aria-hidden="true" />
                    {n}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className={`terms terms-${layout}`}>
            {meta.order.map((n) => (
              <TerminalPane
                key={n}
                path={path}
                name={n}
                order={meta.order}
                project={meta.participants[n]?.project ?? ''}
                isTurn={active && meta.turn === n}
                done={!!meta.participants[n]?.done}
                running={!!sessions[n]?.running}
                sessionId={sessions[n]?.sessionId}
                mode={layout === 'columns' || n === current ? 'full' : layout === 'tabs' ? 'hidden' : 'collapsed'}
                now={now}
                onFocus={layout === 'focus' && n !== current ? () => setPicked(n) : undefined}
                onError={setError}
              />
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
