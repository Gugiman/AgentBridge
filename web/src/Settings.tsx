import { useEffect, useState, type FormEvent } from 'react';
import { api, type Settings as S } from './api';

const PLACEHOLDERS: [string, string][] = [
  ['{{name}}', 'Name des Agenten'],
  ['{{role}}', 'seine Verantwortung'],
  ['{{teilnehmer_und_rollen}}', 'alle Teilnehmer mit Rollen'],
  ['{{order}}', 'Reihenfolge'],
  ['{{max_rounds}}', 'Rundenlimit'],
  ['{{conversation}}', 'Pfad der Gesprächsdatei'],
];

export default function Settings({ onBack }: { onBack: () => void }) {
  const [s, setS] = useState<S | null>(null);
  const [state, setState] = useState<{ kind: 'idle' | 'saving' | 'saved' | 'error'; msg?: string }>({ kind: 'idle' });

  useEffect(() => {
    api.settings().then(setS, (e: Error) => setState({ kind: 'error', msg: e.message }));
  }, []);

  const set = <K extends keyof S>(k: K, v: S[K]) => {
    setS((cur) => (cur ? { ...cur, [k]: v } : cur));
    setState({ kind: 'idle' });
  };

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!s) return;
    setState({ kind: 'saving' });
    try {
      await api.saveSettings(s);
      setState({ kind: 'saved' });
    } catch (err) {
      setState({ kind: 'error', msg: (err as Error).message });
    }
  }

  const roundsValid = !!s && Number.isInteger(s.defaultRounds) && s.defaultRounds >= 1;

  return (
    <main className="container">
      <div className="page-head">
        <button type="button" className="btn btn-ghost" onClick={onBack}>
          ← Zurück
        </button>
        <h1>Einstellungen</h1>
      </div>
      {!s && state.kind !== 'error' && <p className="muted">Lade …</p>}
      {s && (
        <form className="settings card" onSubmit={save}>
          <div className="field">
            <label htmlFor="st-p">Protokoll-Prompt</label>
            <textarea
              id="st-p"
              className="mono-input"
              rows={18}
              value={s.protocolPrompt}
              spellCheck={false}
              aria-describedby="st-legend"
              onChange={(e) => set('protocolPrompt', e.target.value)}
            />
            <dl id="st-legend" className="legend">
              {PLACEHOLDERS.map(([k, v]) => (
                <div key={k}>
                  <dt>
                    <code>{k}</code>
                  </dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>
          </div>
          <div className="field">
            <label htmlFor="st-c">Startbefehl-Vorlage</label>
            <input
              id="st-c"
              className="mono-input"
              value={s.commandTemplate}
              spellCheck={false}
              onChange={(e) => set('commandTemplate', e.target.value)}
            />
          </div>
          <div className="grid-2">
            <div className="field">
              <label htmlFor="st-r">Standard-Runden</label>
              <input
                id="st-r"
                type="number"
                min={1}
                value={Number.isNaN(s.defaultRounds) ? '' : s.defaultRounds}
                aria-invalid={!roundsValid}
                onChange={(e) => set('defaultRounds', e.target.valueAsNumber)}
              />
              {!roundsValid && <span className="field-error">Ganze Zahl ab 1</span>}
            </div>
            <div className="field">
              <label htmlFor="st-d">Standard-Gesprächsordner</label>
              <input
                id="st-d"
                value={s.conversationsDir}
                spellCheck={false}
                onChange={(e) => set('conversationsDir', e.target.value)}
              />
            </div>
          </div>
          <div className="form-actions">
            <span role="status" className={`save-state save-${state.kind}`}>
              {state.kind === 'saved' && '✓ Gespeichert'}
              {state.kind === 'saving' && 'Speichere …'}
            </span>
            <span className="spacer" />
            <button type="submit" className="btn btn-primary" disabled={!roundsValid || state.kind === 'saving'}>
              Speichern
            </button>
          </div>
        </form>
      )}
      {state.kind === 'error' && (
        <p className="alert" role="alert">
          {state.msg}
        </p>
      )}
    </main>
  );
}
