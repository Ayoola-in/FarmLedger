// The way into the AI assistant from Today: type a message and it opens the
// assistant and sends it. The assistant is also in the menu, and in the top bar on phones.
import { ArrowRight, Sparkle } from '@phosphor-icons/react';
import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';

export function AskBar({ canManage }: { canManage: boolean }) {
  const navigate = useNavigate();
  const [message, setMessage] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    navigate('/app/assistant', { state: message.trim() ? { message: message.trim() } : null });
  };
  return (
    <form className="ask-bar" onSubmit={submit} role="search" aria-label="Ask the assistant">
      <Sparkle size={20} weight="fill" aria-hidden="true" />
      <label htmlFor="ask-card-input" className="sr-only">Message for the assistant</label>
      <input
        id="ask-card-input"
        value={message}
        onChange={(e) => setMessage(e.target.value)}
        placeholder={canManage ? 'What happened today? Or ask about your farm' : 'What happened today?'}
        autoComplete="off"
        enterKeyHint="send"
      />
      <button type="submit" className="btn btn-sm" aria-label="Ask the assistant">
        <span className="hide-sm">Ask</span><ArrowRight size={16} weight="bold" aria-hidden="true" />
      </button>
    </form>
  );
}
