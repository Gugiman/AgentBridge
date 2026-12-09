import { useEffect, useReducer, useRef, useState } from 'react';
import { api, type ListItem } from './api';
import { openQuestions, snippet } from './questions';
import { STATUS_LABEL } from './ui';

const KEY = 'agentbridge-notify';
const supported = typeof Notification !== 'undefined';

function wanted() {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}
function store(on: boolean) {
  try {
    localStorage.setItem(KEY, on ? '1' : '0');
  } catch {
    /* ignore */
  }
}
const enabled = () => supported && Notification.permission === 'granted' && wanted();

export function NotifyToggle() {
  const [, rerender] = useReducer((x: number) => x + 1, 0);
  if (!supported) return null;
  const denied = Notification.permission === 'denied';
  const on = enabled();
  const label = denied ? 'Benachrichtigungen: blockiert' : `Benachrichtigungen: ${on ? 'an' : 'aus'}`;
  return (
    <button
      type="button"
      className={`btn btn-sm btn-ghost notify-toggle${on ? ' is-on' : ''}${denied ? ' is-denied' : ''}`}
      aria-pressed={on}
      title={denied ? 'Im Browser blockiert. Gib Benachrichtigungen in den Website-Einstellungen frei.' : undefined}
      onClick={async () => {
        if (on) store(false);
        else store((await Notification.requestPermission()) === 'granted');
        rerender();
      }}
    >
      <span className="notify-dot" aria-hidden="true" />
      {label}
    </button>
  );
}

function show(title: string, body: string, onClick: () => void) {
  try {
    const n = new Notification(title, { body });
    n.onclick = () => {
      window.focus();
      onClick();
      n.close();
    };
  } catch {
    /* some browsers only allow notifications from a service worker */
  }
}

async function announce(old: ListItem, cur: ListItem, open: (path: string) => void) {
  if (!enabled()) return;
  const { title, status } = cur.meta;
  const go = () => open(cur.path);
  if (cur.openQuestions > old.openQuestions) {
    const q = await api.get(cur.path).then((c) => openQuestions(c.messages).at(-1), () => undefined);
    show(q ? `Frage von ${q.from} in ${title}` : `Neue Frage in ${title}`, q ? snippet(q.body, 140) : '', go);
  }
  if (old.meta.status === 'active' && status !== 'active')
    show(`Gespräch beendet: ${title} (${STATUS_LABEL[status] ?? status})`, '', go);
}

// The one poll of the conversation list: feeds the overview, the tab title and the notifications.
export function useConversations(enabledPoll: boolean, open: (path: string) => void) {
  const [items, setItems] = useState<ListItem[] | null>(null);
  const [error, setError] = useState('');
  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  });

  useEffect(() => {
    if (!enabledPoll) return;
    let alive = true;
    let prev: Map<string, ListItem> | null = null; // null until the first answer: nothing is announced on load
    const load = () =>
      api.list().then(
        (list) => {
          if (!alive) return;
          if (prev)
            for (const it of list) {
              const old = prev.get(it.path);
              if (old) announce(old, it, (p) => openRef.current(p));
            }
          prev = new Map(list.map((it) => [it.path, it]));
          setItems(list);
          setError('');
        },
        (e: Error) => alive && setError(e.message),
      );
    load();
    // shortcut: polling instead of a list channel on the socket; fine for a handful of local conversations.
    const t = setInterval(load, 5000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [enabledPoll]);

  const total = items?.reduce((s, it) => s + (it.openQuestions ?? 0), 0) ?? 0;
  useEffect(() => {
    document.title = total ? `(${total}) AgentBridge` : 'AgentBridge';
  }, [total]);

  return { items, error };
}
