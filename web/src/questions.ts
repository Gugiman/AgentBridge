export const HUMAN = 'mensch';

type Msg = { n: number; from: string; ask?: boolean };

// A human message answers every question before it, so only asks after the last human message are open.
export function openQuestions<M extends Msg>(messages: M[]): M[] {
  const lastHuman = messages.reduce((max, m) => (m.from === HUMAN && m.n > max ? m.n : max), -Infinity);
  return messages.filter((m) => m.ask && m.n > lastHuman);
}

// One-line preview of a markdown body for the question bar and notifications.
export function snippet(body: string, max = 90) {
  const t = body.replace(/[`*_#>]/g, '').replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
}
