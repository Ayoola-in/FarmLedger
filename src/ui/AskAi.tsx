// Ways into the AI assistant from anywhere in the app.
import { PaperPlaneRight, Sparkle } from '@phosphor-icons/react';
import { useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';

/** Floating "Ask AI" button on every screen except the assistant itself. */
export function AskFab() {
  const { pathname } = useLocation();
  if (pathname.startsWith('/app/assistant')) return null;
  return (
    <aside aria-label="AI assistant">
      <Link to="/app/assistant" className="ask-fab">
        <Sparkle size={20} weight="fill" aria-hidden="true" />Ask AI
      </Link>
    </aside>
  );
}

/** Type a message here and it opens the assistant and sends it. */
export function AskCard({ canManage }: { canManage: boolean }) {
  const navigate = useNavigate();
  const [message, setMessage] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    navigate('/app/assistant', { state: message.trim() ? { message: message.trim() } : null });
  };
  return (
    <form className="ask-card" onSubmit={submit} aria-labelledby="ask-card-title">
      <div className="ask-card-head">
        <span className="ask-card-icon" aria-hidden="true"><Sparkle size={22} weight="fill" /></span>
        <div>
          <h2 id="ask-card-title">Just tell the assistant</h2>
          <p className="small">
            {canManage
              ? 'Log the day, add a flock, or ask “what was my profit this month?”'
              : 'Log eggs, deaths and feed in one message, or ask how the week went.'}
          </p>
        </div>
      </div>
      <div className="ask-card-row">
        <label htmlFor="ask-card-input" className="sr-only">Message for the assistant</label>
        <input id="ask-card-input" className="input" value={message} onChange={(e) => setMessage(e.target.value)} placeholder="e.g. 230 eggs today, 2 birds died in Pen B" autoComplete="off" />
        <button type="submit" className="btn ask-card-send" aria-label="Ask the assistant"><PaperPlaneRight size={20} weight="fill" /></button>
      </div>
    </form>
  );
}
