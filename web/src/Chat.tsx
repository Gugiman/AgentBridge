import { Fragment, memo, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { api, type Message } from './api';
import { openQuestions, snippet } from './questions';
import { agentColor, Avatar, HUMAN } from './ui';

// Agent text is untrusted: render markdown, then sanitize before it touches the DOM.
const PURIFY = {
  FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select'],
  FORBID_ATTR: ['style'],
};
// Links must not replace the app (and its live terminals) in this tab.
DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A') {
    node.setAttribute('target', '_blank');
    node.setAttribute('rel', 'noopener noreferrer');
  }
});
const render = (md: string) => DOMPurify.sanitize(marked.parse(md, { async: false, gfm: true, breaks: true }), PURIFY);

const time = (at: string) => {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? at : d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
};

type Ask = 'open' | 'answered' | undefined;

const Bubble = memo(function Bubble({ m, order, ask }: { m: Message; order: string[]; ask: Ask }) {
  const human = m.from === HUMAN;
  return (
    <article
      className={`msg${human ? ' msg-human' : ''}${ask === 'open' ? ' msg-ask' : ''}`}
      data-n={m.n}
      style={{ '--accent': agentColor(m.from, order) } as CSSProperties}
    >
      <Avatar name={m.from} order={order} />
      <div className="msg-bubble">
        <header className="msg-head">
          <span className="msg-from">{human ? 'Du' : m.from}</span>
          <time dateTime={m.at} title={m.at}>
            {time(m.at)}
          </time>
          {m.done && <span className="badge-done">done</span>}
          {ask === 'open' && (
            <span className="badge-ask">
              <span className="ask-icon" aria-hidden="true">
                ?
              </span>
              Frage an dich
            </span>
          )}
          {ask === 'answered' && <span className="badge-ask-done">Frage, beantwortet</span>}
        </header>
        <div className="md" dangerouslySetInnerHTML={{ __html: render(m.body) }} />
      </div>
    </article>
  );
});

export default function Chat({ path, messages, order }: { path: string; messages: Message[]; order: string[] }) {
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const atBottom = useRef(true);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');

  useLayoutEffect(() => {
    const el = list.current;
    if (el && atBottom.current) el.scrollTop = el.scrollHeight;
  }, [messages]);

  async function submit() {
    const body = text.trim();
    if (!body || sending) return;
    setSending(true);
    setError('');
    try {
      await api.post(path, body);
      setText('');
      atBottom.current = true;
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSending(false);
    }
  }

  const open = openQuestions(messages);
  const openNs = new Set(open.map((q) => q.n));

  function jump(q: Message) {
    const el = list.current?.querySelector<HTMLElement>(`[data-n="${q.n}"]`);
    if (el) {
      const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
      el.scrollIntoView({ block: 'center', behavior: still ? 'auto' : 'smooth' });
      el.classList.remove('flash');
      void el.offsetWidth; // restart the animation on repeated clicks
      el.classList.add('flash');
      setTimeout(() => el.classList.remove('flash'), 1600);
    }
    const mention = `@${q.from} `;
    setText((t) => (t.startsWith(mention) ? t : mention + t));
    requestAnimationFrame(() => {
      const ta = input.current;
      if (!ta) return;
      ta.focus({ preventScroll: true });
      ta.setSelectionRange(ta.value.length, ta.value.length);
    });
  }

  let lastRound: number | null | undefined;
  return (
    <div className="chat">
      {open.length > 0 && (
        <section className="ask-bar" aria-label="Offene Fragen">
          <h2 className="ask-bar-title">
            <span className="ask-icon" aria-hidden="true">
              ?
            </span>
            Offene Fragen ({open.length})
          </h2>
          <ul>
            {open.map((q) => (
              <li key={q.n}>
                <button type="button" className="ask-item" onClick={() => jump(q)}>
                  <span className="dot" style={{ background: agentColor(q.from, order) }} aria-hidden="true" />
                  <strong>{q.from}</strong>
                  <span className="ask-item-text">{snippet(q.body)}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      <div
        className="chat-list"
        ref={list}
        role="log"
        aria-live="polite"
        aria-label="Chatverlauf"
        tabIndex={0}
        onScroll={(e) => {
          const el = e.currentTarget;
          atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
        }}
      >
        {messages.length === 0 && <p className="muted chat-empty">Noch keine Nachrichten.</p>}
        {messages.map((m) => {
          const sep = m.round != null && m.round !== lastRound;
          if (m.round != null) lastRound = m.round;
          return (
            <Fragment key={m.n}>
              {sep && (
                <div className="round-sep" role="separator">
                  <span>Runde {m.round}</span>
                </div>
              )}
              <Bubble m={m} order={order} ask={m.ask ? (openNs.has(m.n) ? 'open' : 'answered') : undefined} />
            </Fragment>
          );
        })}
      </div>
      <form
        className="chat-input"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        {error && (
          <p className="alert" role="alert">
            {error}
          </p>
        )}
        <label htmlFor="chat-text" className="sr-only">
          Nachricht an alle
        </label>
        <textarea
          id="chat-text"
          ref={input}
          rows={2}
          value={text}
          placeholder="Nachricht an alle …  (Strg/⌘ + Enter sendet)"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              submit();
            }
          }}
        />
        <button type="submit" className="btn btn-primary" disabled={!text.trim() || sending} aria-label="Senden">
          ➤
        </button>
      </form>
    </div>
  );
}
