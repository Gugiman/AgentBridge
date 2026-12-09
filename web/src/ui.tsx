import { useState } from 'react';
import type { Status } from './api';
import { HUMAN } from './questions';

export { HUMAN };

// Color follows the position in `order`, so the same agent keeps its color everywhere in a conversation.
export function agentColor(name: string, order: string[]) {
  if (name === HUMAN) return 'var(--human)';
  const i = order.indexOf(name);
  return `var(--agent-${(i < 0 ? 0 : i) % 6})`;
}

export function initials(name: string) {
  if (name === HUMAN) return 'Du';
  const parts = name.split('-').filter(Boolean);
  return ((parts[0]?.[0] ?? '') + (parts[1]?.[0] ?? parts[0]?.[1] ?? '')).toUpperCase();
}

export const STATUS_LABEL: Record<Status, string> = {
  active: 'aktiv',
  done: 'fertig',
  max_rounds: 'Rundenlimit',
  aborted: 'abgebrochen',
};

export function StatusChip({ status }: { status: Status }) {
  return <span className={`chip chip-${status}`}>{STATUS_LABEL[status] ?? status}</span>;
}

export function Avatar({ name, order, size = 32 }: { name: string; order: string[]; size?: number }) {
  return (
    <span
      className="avatar"
      style={{ background: agentColor(name, order), width: size, height: size, fontSize: size * 0.38 }}
      aria-hidden="true"
    >
      {initials(name)}
    </span>
  );
}

export function formatDuration(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function shortPath(p: string) {
  const home = p.match(/^\/(Users|home)\/[^/]+/)?.[0];
  const s = home ? '~' + p.slice(home.length) : p;
  const parts = s.split('/');
  return parts.length > 4 ? `${parts[0]}/…/${parts.slice(-2).join('/')}` : s;
}

type Theme = 'dark' | 'light';

function storedTheme(): Theme | null {
  try {
    const t = localStorage.getItem('agentbridge-theme');
    if (t === 'dark' || t === 'light') return t;
  } catch {
    /* ignore */
  }
  return null;
}

const readTheme = (): Theme =>
  storedTheme() ?? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');

// Without a stored choice the CSS media query decides, so the page follows OS changes live.
export function applyStoredTheme() {
  const t = storedTheme();
  if (t) document.documentElement.dataset.theme = t;
}

export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>(readTheme);
  const next: Theme = theme === 'dark' ? 'light' : 'dark';
  return (
    <button
      type="button"
      className="btn btn-icon btn-ghost"
      aria-label={next === 'light' ? 'Helles Thema' : 'Dunkles Thema'}
      title={next === 'light' ? 'Helles Thema' : 'Dunkles Thema'}
      onClick={() => {
        document.documentElement.dataset.theme = next;
        try {
          localStorage.setItem('agentbridge-theme', next);
        } catch {
          /* ignore */
        }
        setTheme(next);
      }}
    >
      {next === 'light' ? '☀' : '☾'}
    </button>
  );
}
