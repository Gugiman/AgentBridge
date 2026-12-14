import { useEffect, useState } from 'react';
import { isAuthFailed, onAuthFailed, token } from './api';
import ConversationList from './ConversationList';
import ConversationView from './ConversationView';
import NewConversation from './NewConversation';
import { NotifyToggle, useConversations } from './notify';
import Settings from './Settings';
import { ThemeToggle } from './ui';

type View = { kind: 'list' } | { kind: 'conversation'; path: string; notice?: string[] } | { kind: 'settings' };

export default function App() {
  const [view, setView] = useState<View>({ kind: 'list' });
  // false = closed, true = empty dialog, string = path of the conversation used as template.
  const [creating, setCreating] = useState<boolean | string>(false);
  const [authFailed, setAuthFailed] = useState(isAuthFailed);
  useEffect(() => onAuthFailed(() => setAuthFailed(true)), []);
  const home = () => setView({ kind: 'list' });
  const { items, error } = useConversations(!!token && !authFailed, (path) => setView({ kind: 'conversation', path }));

  if (authFailed) {
    return (
      <main className="center-note" role="alert">
        <h1>AgentBridge</h1>
        <p>Server neu gestartet – öffne die neue URL aus der Server-Konsole.</p>
      </main>
    );
  }

  if (!token) {
    return (
      <main className="center-note">
        <h1>AgentBridge</h1>
        <p>Kein Zugangstoken gefunden. Öffne die URL, die der Server beim Start ausgibt.</p>
      </main>
    );
  }

  if (view.kind === 'conversation')
    return <ConversationView key={view.path} path={view.path} notice={view.notice} onBack={home} />;

  return (
    <div className="page">
      <header className="topbar">
        <button type="button" className="brand" onClick={home}>
          <span className="brand-mark" aria-hidden="true">◆</span> AgentBridge
        </button>
        <span className="spacer" />
        <NotifyToggle />
        <ThemeToggle />
        <button
          type="button"
          className="btn btn-icon btn-ghost"
          aria-label="Einstellungen"
          title="Einstellungen"
          aria-current={view.kind === 'settings' ? 'page' : undefined}
          onClick={() => setView({ kind: 'settings' })}
        >
          ⚙
        </button>
      </header>
      {view.kind === 'settings' ? (
        <Settings onBack={home} />
      ) : (
        <ConversationList
          items={items}
          error={error}
          onOpen={(path) => setView({ kind: 'conversation', path })}
          onNew={() => setCreating(true)}
          onTemplate={setCreating}
        />
      )}
      {creating && (
        <NewConversation
          template={typeof creating === 'string' ? creating : undefined}
          onClose={() => setCreating(false)}
          onCreated={(path, notice) => {
            setCreating(false);
            setView({ kind: 'conversation', path, notice });
          }}
        />
      )}
    </div>
  );
}
