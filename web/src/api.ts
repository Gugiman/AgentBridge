export type Status = 'active' | 'done' | 'max_rounds' | 'aborted';

export interface Meta {
  id: string;
  title: string;
  status: Status;
  max_rounds: number;
  round: number;
  turn: string;
  order: string[];
  participants: Record<string, { project: string; role: string; done: boolean }>;
}

export interface Message {
  n: number;
  from: string;
  round?: number | null;
  at: string;
  done?: boolean;
  /** Question to the human, posted out of turn. */
  ask?: boolean;
  body: string;
}

export interface ListItem {
  path: string;
  meta: Meta;
  openQuestions: number;
}

export interface Conversation {
  path: string;
  meta: Meta;
  messages: Message[];
  sessions: Record<string, { running: boolean; sessionId?: string | null }>;
}

export interface Settings {
  protocolPrompt: string;
  commandTemplate: string;
  defaultRounds: number;
  conversationsDir: string;
}

export interface NewParticipant {
  name: string;
  project: string;
  role: string;
  goal: string;
  command?: string;
}

/** Settings of an existing conversation for prefilling a new one (without folder and session IDs). */
export interface Template {
  title: string;
  maxRounds: number;
  participants: NewParticipant[];
}

export type ServerMsg =
  | { type: 'conversation'; path: string; data: Conversation }
  | { type: 'output' | 'scrollback'; path: string; name: string; data: string }
  | { type: 'session'; path: string; name: string; running: boolean }
  | { type: 'error'; path: string; message: string };

type ClientMsg =
  | { type: 'subscribe' | 'unsubscribe'; path: string }
  | { type: 'input'; path: string; name: string; data: string }
  | { type: 'resize'; path: string; name: string; cols: number; rows: number };

const TOKEN_KEY = 'agentbridge-token';

// The token comes once via ?token= and is moved to sessionStorage so it does not linger in the URL/history.
function initToken(): string | null {
  const url = new URL(location.href);
  const fromUrl = url.searchParams.get('token');
  if (fromUrl) {
    try {
      sessionStorage.setItem(TOKEN_KEY, fromUrl);
    } catch {
      /* storage blocked: token lives only in memory */
    }
    url.searchParams.delete('token');
    history.replaceState(history.state, '', url);
    return fromUrl;
  }
  try {
    return sessionStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export const token = initToken();

// The server makes a new token on every start; once ours is rejected, retrying is pointless until reload.
let authFailed = false;
const authListeners = new Set<() => void>();
export const isAuthFailed = () => authFailed;
export function onAuthFailed(l: () => void) {
  authListeners.add(l);
  return () => void authListeners.delete(l);
}
function failAuth() {
  if (authFailed) return;
  authFailed = true;
  ws?.close();
  authListeners.forEach((l) => l());
}

async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: {
      'x-agentbridge-token': token ?? '',
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401) failAuth();
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error ?? `${res.status} ${res.statusText}`);
  return data as T;
}

const q = encodeURIComponent;

export const api = {
  list: () => req<ListItem[]>('GET', '/api/conversations'),
  create: (body: { title: string; dir?: string; maxRounds?: number; participants: NewParticipant[] }) =>
    req<{ path: string; errors?: string[] }>('POST', '/api/conversations', body),
  get: (path: string) => req<Conversation>('GET', `/api/conversation?path=${q(path)}`),
  template: (path: string) => req<Template>('GET', `/api/conversations/template?path=${q(path)}`),
  post: (path: string, body: string) => req<unknown>('POST', '/api/conversation/post', { path, body }),
  action: (path: string, action: 'skip' | 'extend' | 'abort', rounds?: number) =>
    req<unknown>('POST', '/api/conversation/action', { path, action, rounds }),
  start: (path: string, name: string, resume: boolean) =>
    req<unknown>('POST', '/api/session/start', { path, name, resume }),
  stop: (path: string, name: string) => req<unknown>('POST', '/api/session/stop', { path, name }),
  settings: () => req<Settings>('GET', '/api/settings'),
  saveSettings: (s: Settings) => req<unknown>('PUT', '/api/settings', s),
  validatePath: (p: string) =>
    req<{ resolved: string; exists: boolean; isDir: boolean }>('GET', `/api/validate-path?p=${q(p)}`),
};

// One shared socket; subscriptions are replayed after every reconnect.
let ws: WebSocket | null = null;
let retry = 0;
let reconnecting = false;
const subscribed = new Set<string>();
const listeners = new Set<(m: ServerMsg) => void>();
const statusListeners = new Set<(online: boolean) => void>();

function connect() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const sock = new WebSocket(`${proto}://${location.host}/ws?token=${q(token ?? '')}`);
  ws = sock;
  let opened = false;
  sock.onopen = () => {
    opened = true;
    retry = 0;
    statusListeners.forEach((l) => l(true));
    for (const path of subscribed) send({ type: 'subscribe', path });
  };
  sock.onmessage = (e) => {
    let msg: ServerMsg;
    try {
      msg = JSON.parse(e.data);
    } catch {
      return;
    }
    listeners.forEach((l) => l(msg));
  };
  sock.onclose = async () => {
    ws = null;
    reconnecting = true;
    statusListeners.forEach((l) => l(false));
    if (authFailed) return;
    // Closed before open: either the server is down (keep retrying) or it rejected the token (a REST probe gets 401).
    if (!opened) await fetch('/api/settings', { headers: { 'x-agentbridge-token': token ?? '' } }).then(
      (r) => r.status === 401 && failAuth(),
      () => {},
    );
    if (authFailed) return;
    setTimeout(() => {
      reconnecting = false;
      connect();
    }, Math.min(500 * 2 ** retry++, 8000));
  };
}

export function send(msg: ClientMsg) {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}

export function onMessage(l: (m: ServerMsg) => void) {
  listeners.add(l);
  return () => void listeners.delete(l);
}

export function onConnection(l: (online: boolean) => void) {
  statusListeners.add(l);
  return () => void statusListeners.delete(l);
}

export function subscribe(path: string) {
  subscribed.add(path);
  // A pending reconnect will replay the subscription; connecting now as well would open a second socket.
  if (!ws && !reconnecting && !authFailed) connect();
  else send({ type: 'subscribe', path });
  return () => {
    subscribed.delete(path);
    send({ type: 'unsubscribe', path });
  };
}
