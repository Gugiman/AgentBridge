import { type ListItem } from './api';
import { agentColor, Avatar, StatusChip } from './ui';

export default function ConversationList({
  items,
  error,
  onOpen,
  onNew,
  onTemplate,
}: {
  items: ListItem[] | null;
  error: string;
  onOpen: (path: string) => void;
  onNew: () => void;
  onTemplate: (path: string) => void;
}) {
  return (
    <main className="container">
      <div className="page-head">
        <h1>Gespräche</h1>
        <button type="button" className="btn btn-primary" onClick={onNew}>
          + Neues Gespräch
        </button>
      </div>
      {error && <p className="alert" role="alert">{error}</p>}
      {items && items.length === 0 && (
        <div className="empty">
          <h2>Noch keine Gespräche</h2>
          <p>
            Ein Gespräch verbindet zwei oder mehr Claude-Sessions, die je in ihrem eigenen Projekt arbeiten und sich
            reihum über eine gemeinsame Datei abstimmen. Du siehst den Chat und jedes Terminal live und kannst jederzeit
            eingreifen.
          </p>
          <button type="button" className="btn btn-primary" onClick={onNew}>
            Erstes Gespräch anlegen
          </button>
        </div>
      )}
      {items === null && !error && <p className="muted">Lade …</p>}
      <ul className="cards">
        {items?.map(({ path, meta, openQuestions }) => (
          <li key={path} className="conv-item">
            <button type="button" className="card conv-card" onClick={() => onOpen(path)}>
              <span className="conv-card-head">
                <span className="conv-card-title">{meta.title}</span>
                {openQuestions > 0 && (
                  <span className="chip chip-ask">
                    <span className="ask-icon" aria-hidden="true">
                      ?
                    </span>
                    {openQuestions} {openQuestions === 1 ? 'offene Frage' : 'offene Fragen'}
                  </span>
                )}
                <StatusChip status={meta.status} />
              </span>
              <span className="conv-card-meta">
                <span>
                  Runde {meta.round}/{meta.max_rounds}
                </span>
                {meta.status === 'active' && meta.turn && (
                  <span>
                    dran: <strong style={{ color: agentColor(meta.turn, meta.order) }}>{meta.turn}</strong>
                  </span>
                )}
              </span>
              <span className="avatars">
                {meta.order.map((n) => (
                  <span key={n} className="avatar-with-name">
                    <Avatar name={n} order={meta.order} size={24} />
                    <span>{n}</span>
                  </span>
                ))}
              </span>
            </button>
            {/* Sibling, not child, of the card button: nested buttons are invalid HTML. */}
            <button
              type="button"
              className="btn btn-sm btn-ghost conv-template"
              aria-label={`„${meta.title}“ als Vorlage für ein neues Gespräch`}
              title="Neues Gespräch mit diesen Einstellungen"
              onClick={() => onTemplate(path)}
            >
              Als Vorlage
            </button>
          </li>
        ))}
      </ul>
    </main>
  );
}
