import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, type Settings } from './api';
import { HUMAN } from './ui';

interface Row {
  key: number;
  name: string;
  project: string;
  role: string;
  goal: string;
  command: string;
  showCommand: boolean;
  path: { state: 'idle' | 'checking' | 'ok' | 'error'; msg: string };
}

const NAME_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
let nextKey = 1;
const emptyRow = (): Row => ({
  key: nextKey++,
  name: '',
  project: '',
  role: '',
  goal: '',
  command: '',
  showCommand: false,
  path: { state: 'idle', msg: '' },
});

function nameError(name: string, rows: Row[]) {
  if (!name) return 'Name fehlt';
  if (!NAME_RE.test(name)) return 'Nur a–z, 0–9 und -, max. 32 Zeichen, nicht mit - beginnen';
  if (name === HUMAN) return '„mensch“ ist reserviert';
  if (rows.filter((r) => r.name === name).length > 1) return 'Name doppelt';
  return '';
}

export default function NewConversation({
  template,
  onClose,
  onCreated,
}: {
  /** Path of a conversation whose title, rounds and participants prefill the form (not its folder). */
  template?: string;
  onClose: () => void;
  onCreated: (path: string, errors?: string[]) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [title, setTitle] = useState('');
  const [dir, setDir] = useState('');
  const [maxRounds, setMaxRounds] = useState('');
  const [rows, setRows] = useState<Row[]>(() => [emptyRow(), emptyRow()]);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const d = dialog.current;
    if (d && !d.open) d.showModal();
    // showModal() focuses the first button (close); the title field is the useful start.
    d?.querySelector<HTMLInputElement>('#nc-t')?.focus();
    api.settings().then(setSettings, () => {});
    if (template)
      api.template(template).then(
        (t) => {
          setTitle(t.title);
          setMaxRounds(String(t.maxRounds));
          // New rows start with path state 'idle', so each ParticipantRow runs its live path check on mount.
          setRows(
            t.participants.map((p) => ({
              ...emptyRow(),
              ...p,
              command: p.command ?? '',
              showCommand: !!p.command,
            })),
          );
        },
        (e: Error) => setError(e.message),
      );
  }, []);

  const update = (key: number, patch: Partial<Row>) =>
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  const move = (from: number, to: number) =>
    setRows((rs) => {
      if (to < 0 || to >= rs.length || from === to) return rs;
      const copy = [...rs];
      const [r] = copy.splice(from, 1);
      copy.splice(to, 0, r);
      return copy;
    });

  const roundsNum = maxRounds.trim() === '' ? undefined : Number(maxRounds);
  const roundsInvalid = roundsNum !== undefined && !(Number.isInteger(roundsNum) && roundsNum >= 1);
  const valid =
    title.trim() !== '' &&
    !roundsInvalid &&
    rows.length >= 2 &&
    rows.every(
      (r) => !nameError(r.name, rows) && r.path.state === 'ok' && r.role.trim() !== '' && r.goal.trim() !== '',
    );

  async function submit(e: FormEvent) {
    e.preventDefault();
    setTouched(true);
    if (!valid || busy) return;
    setBusy(true);
    setError('');
    try {
      const { path, errors } = await api.create({
        title: title.trim(),
        dir: dir.trim() || undefined,
        maxRounds: roundsNum,
        participants: rows.map((r) => ({
          name: r.name,
          project: r.project.trim(),
          role: r.role.trim(),
          goal: r.goal.trim(),
          command: r.command.trim() || undefined,
        })),
      });
      onCreated(path, errors?.length ? errors : undefined);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <dialog ref={dialog} className="modal" aria-labelledby="nc-title" onClose={onClose}>
      <form onSubmit={submit} noValidate>
        <header className="modal-head">
          <h2 id="nc-title">{template ? 'Neues Gespräch (aus Vorlage)' : 'Neues Gespräch'}</h2>
          <button type="button" className="btn btn-icon btn-ghost" aria-label="Schließen" onClick={onClose}>
            ✕
          </button>
        </header>
        <div className="modal-body">
          <div className="field">
            <label htmlFor="nc-t">Titel</label>
            <input id="nc-t" value={title} onChange={(e) => setTitle(e.target.value)} />
            {touched && !title.trim() && <span className="field-error">Titel fehlt</span>}
          </div>
          <div className="grid-2">
            <div className="field">
              <label htmlFor="nc-dir">Gesprächsordner (optional)</label>
              <input
                id="nc-dir"
                value={dir}
                onChange={(e) => setDir(e.target.value)}
                placeholder={settings?.conversationsDir ?? 'Standard aus den Einstellungen'}
              />
            </div>
            <div className="field">
              <label htmlFor="nc-r">Max. Runden (optional)</label>
              <input
                id="nc-r"
                type="number"
                min={1}
                inputMode="numeric"
                value={maxRounds}
                onChange={(e) => setMaxRounds(e.target.value)}
                placeholder={String(settings?.defaultRounds ?? 8)}
                aria-invalid={roundsInvalid}
              />
              {roundsInvalid && <span className="field-error">Ganze Zahl ab 1</span>}
            </div>
          </div>

          <div className="section-head">
            <h3>Teilnehmer</h3>
            <span className="muted small">Reihenfolge per Ziehen oder ↑↓. Oben startet.</span>
          </div>
          <ol className="participants">
            {rows.map((r, i) => (
              <ParticipantRow
                key={r.key}
                row={r}
                index={i}
                count={rows.length}
                nameErr={nameError(r.name, rows)}
                touched={touched}
                placeholderCommand={settings?.commandTemplate ?? ''}
                dragging={dragIndex === i}
                onChange={(patch) => update(r.key, patch)}
                onMove={(to) => move(i, to)}
                onRemove={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}
                onDragStart={() => setDragIndex(i)}
                onDragEnd={() => setDragIndex(null)}
                onDrop={() => {
                  if (dragIndex !== null) move(dragIndex, i);
                  setDragIndex(null);
                }}
              />
            ))}
          </ol>
          <button type="button" className="btn" onClick={() => setRows((rs) => [...rs, emptyRow()])}>
            + Teilnehmer
          </button>
          {error && (
            <p className="alert" role="alert">
              {error}
            </p>
          )}
        </div>
        <footer className="modal-foot">
          {touched && !valid && <span className="field-error">Bitte alle Felder prüfen.</span>}
          <span className="spacer" />
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Abbrechen
          </button>
          <button type="submit" className="btn btn-primary" disabled={!valid || busy}>
            {busy ? 'Lege an …' : 'Gespräch anlegen'}
          </button>
        </footer>
      </form>
    </dialog>
  );
}

function ParticipantRow(props: {
  row: Row;
  index: number;
  count: number;
  nameErr: string;
  touched: boolean;
  placeholderCommand: string;
  dragging: boolean;
  onChange: (patch: Partial<Row>) => void;
  onMove: (to: number) => void;
  onRemove: () => void;
  onDragStart: () => void;
  onDragEnd: () => void;
  onDrop: () => void;
}) {
  const { row: r, index: i, onChange } = props;
  const li = useRef<HTMLLIElement>(null);
  const id = `p${r.key}`;

  // Debounced live check; the cleanup flag drops answers for paths the user already changed.
  useEffect(() => {
    const p = r.project.trim();
    if (!p) {
      onChange({ path: { state: 'idle', msg: '' } });
      return;
    }
    let stale = false;
    onChange({ path: { state: 'checking', msg: '' } });
    const t = setTimeout(() => {
      api.validatePath(p).then(
        (v) => {
          if (stale) return;
          if (!v.exists) onChange({ path: { state: 'error', msg: `Existiert nicht: ${v.resolved}` } });
          else if (!v.isDir) onChange({ path: { state: 'error', msg: `Kein Ordner: ${v.resolved}` } });
          else onChange({ path: { state: 'ok', msg: v.resolved } });
        },
        (e: Error) => !stale && onChange({ path: { state: 'error', msg: e.message } }),
      );
    }, 350);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [r.project]);

  const showNameErr = props.nameErr && (props.touched || r.name !== '');
  return (
    <li
      ref={li}
      className={`participant card${props.dragging ? ' is-dragging' : ''}`}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        props.onDrop();
      }}
    >
      <div className="participant-head">
        <span
          className="drag-handle"
          draggable
          title="Ziehen zum Umsortieren"
          aria-hidden="true"
          onDragStart={(e) => {
            e.dataTransfer.effectAllowed = 'move';
            if (li.current) e.dataTransfer.setDragImage(li.current, 20, 20);
            props.onDragStart();
          }}
          onDragEnd={props.onDragEnd}
        >
          ⠿
        </span>
        <span className="participant-pos">
          {i + 1}.{i === 0 && <span className="muted small"> startet</span>}
        </span>
        <span className="spacer" />
        <button
          type="button"
          className="btn btn-icon btn-ghost"
          aria-label={`Teilnehmer ${i + 1} nach oben`}
          disabled={i === 0}
          onClick={() => props.onMove(i - 1)}
        >
          ↑
        </button>
        <button
          type="button"
          className="btn btn-icon btn-ghost"
          aria-label={`Teilnehmer ${i + 1} nach unten`}
          disabled={i === props.count - 1}
          onClick={() => props.onMove(i + 1)}
        >
          ↓
        </button>
        <button
          type="button"
          className="btn btn-icon btn-ghost"
          aria-label={`Teilnehmer ${i + 1} entfernen`}
          disabled={props.count <= 2}
          onClick={props.onRemove}
        >
          ✕
        </button>
      </div>
      <div className="grid-2">
        <div className="field">
          <label htmlFor={`${id}-n`}>Name</label>
          <input
            id={`${id}-n`}
            value={r.name}
            placeholder="z. B. api-agent"
            autoCapitalize="off"
            spellCheck={false}
            aria-invalid={!!showNameErr}
            aria-describedby={showNameErr ? `${id}-ne` : undefined}
            onChange={(e) => onChange({ name: e.target.value })}
          />
          {showNameErr && (
            <span id={`${id}-ne`} className="field-error">
              {props.nameErr}
            </span>
          )}
        </div>
        <div className="field">
          <label htmlFor={`${id}-p`}>Projektordner</label>
          <input
            id={`${id}-p`}
            value={r.project}
            placeholder="/Users/…/projekt"
            spellCheck={false}
            aria-invalid={r.path.state === 'error'}
            aria-describedby={`${id}-ps`}
            onChange={(e) => onChange({ project: e.target.value })}
          />
          <span id={`${id}-ps`} className={`path-state path-${r.path.state}`} aria-live="polite">
            {r.path.state === 'ok' && `✓ ${r.path.msg}`}
            {r.path.state === 'error' && r.path.msg}
            {r.path.state === 'checking' && 'prüfe …'}
            {r.path.state === 'idle' && props.touched && 'Projektordner fehlt'}
          </span>
        </div>
      </div>
      <div className="field">
        <label htmlFor={`${id}-r`}>Verantwortung</label>
        <input
          id={`${id}-r`}
          value={r.role}
          placeholder="z. B. Baut die REST-Schnittstelle, verantwortlich für den Vertrag"
          onChange={(e) => onChange({ role: e.target.value })}
        />
        {props.touched && !r.role.trim() && <span className="field-error">Verantwortung fehlt</span>}
      </div>
      <div className="field">
        <label htmlFor={`${id}-g`}>Ziel-Prompt</label>
        <textarea id={`${id}-g`} rows={3} value={r.goal} onChange={(e) => onChange({ goal: e.target.value })} />
        {props.touched && !r.goal.trim() && <span className="field-error">Ziel-Prompt fehlt</span>}
      </div>
      <button
        type="button"
        className="btn-link"
        aria-expanded={r.showCommand}
        aria-controls={`${id}-c`}
        onClick={() => onChange({ showCommand: !r.showCommand })}
      >
        {r.showCommand ? '▾' : '▸'} Startbefehl anpassen
      </button>
      {r.showCommand && (
        <div className="field">
          <label htmlFor={`${id}-c`}>Startbefehl (leer = Vorlage)</label>
          <input
            id={`${id}-c`}
            className="mono-input"
            value={r.command}
            placeholder={props.placeholderCommand}
            spellCheck={false}
            onChange={(e) => onChange({ command: e.target.value })}
          />
        </div>
      )}
    </li>
  );
}
