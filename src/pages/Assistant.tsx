import { ArrowSquareOut, CheckCircle, Gear, PaperPlaneRight, Sparkle, Trash, X } from '@phosphor-icons/react';
import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { checkEntries, describeEntry, recordTool, saveEntry, systemPrompt, TOOL_NAME, type Entry, type EntryContext } from '../ai/entries';
import { AiError, createSession, listModels, PROVIDER_IDS, PROVIDERS, type ChatSession, type ProviderId, type Reply, type ToolResult } from '../ai/providers';
import { loadAiSettings, saveAiSettings, type AiSettings } from '../ai/settings';
import { useFarm } from '../ui/farm';
import { Field, PageHead, SelectField, useToast } from '../ui/kit';

type Item =
  | { id: number; role: 'user' | 'assistant' | 'error' | 'note'; text: string }
  | { id: number; role: 'proposal'; callId: string; session: number; entries: Entry[]; status: 'pending' | 'saving' | 'saved' | 'discarded' | 'skipped' | 'failed'; error?: string };

type Proposal = Extract<Item, { role: 'proposal' }>;
type NewItem = Item extends infer T ? (T extends Item ? Omit<T, 'id'> : never) : never;

/** Kept outside the component so the chat survives moving between screens. */
const memory: { items: Item[]; session: ChatSession | null; sessionId: number; sessionFor: string; waiting: ToolResult[] } = {
  items: [], session: null, sessionId: 0, sessionFor: '', waiting: [],
};
let nextId = 1;

/** Answers to the AI's last tool calls that are still waiting on the farmer. */
const openProposals = () => memory.items.filter((i): i is Proposal => i.role === 'proposal' && i.session === memory.sessionId && (i.status === 'pending' || i.status === 'failed'));

export default function Assistant() {
  const farm = useFarm();
  const toast = useToast();
  const [settings, setSettings] = useState<AiSettings>(loadAiSettings);
  const [showSetup, setShowSetup] = useState(() => !settings.keys[settings.provider]);
  const [items, setItemsState] = useState<Item[]>(memory.items);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);

  const provider = settings.provider;
  const key = settings.keys[provider];
  const model = settings.models[provider];
  const info = PROVIDERS[provider];

  const ctx: EntryContext = useMemo(() => ({
    records: farm.records, today: farm.today, canManage: farm.canManage,
    farmName: farm.workspace.farm.name, crateSize: farm.workspace.farm.crate_size,
  }), [farm.records, farm.today, farm.canManage, farm.workspace.farm.name, farm.workspace.farm.crate_size]);
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;

  const setItems = (update: (items: Item[]) => Item[]) => {
    memory.items = update(memory.items);
    setItemsState(memory.items);
  };
  const add = (item: NewItem) => setItems((list) => [...list, { ...item, id: nextId++ } as Item]);
  const updateProposal = (id: number, patch: Partial<Proposal>) =>
    setItems((list) => list.map((i) => (i.id === id && i.role === 'proposal' ? { ...i, ...patch } : i)));

  useEffect(() => { endRef.current?.scrollIntoView({ block: 'end', behavior: 'smooth' }); }, [items.length, busy]);

  const changeSettings = (next: AiSettings) => {
    setSettings(next);
    saveAiSettings(next);
  };

  /** A new provider, model or key starts a new conversation with the AI. */
  function session(): ChatSession {
    const forWhat = `${provider}|${model}|${key}|${farm.canManage}`;
    if (!memory.session || memory.sessionFor !== forWhat) {
      if (memory.session) add({ role: 'note', text: `New conversation with ${info.label} · ${model}` });
      memory.session = createSession(provider, model, key as string, recordTool(farm.canManage));
      memory.sessionFor = forWhat;
      memory.sessionId += 1;
      memory.waiting = [];
    }
    return memory.session;
  }

  /** Handles the AI's tool calls. Returns results to send back right away, or null when the farmer must decide first. */
  function handleCalls(reply: Reply): ToolResult[] | null {
    const now: ToolResult[] = [];
    let proposed = false;
    for (const call of reply.calls) {
      if (call.name !== TOOL_NAME) {
        now.push({ id: call.id, name: call.name, content: `Unknown tool ${call.name}.`, isError: true });
        continue;
      }
      const { entries, errors } = checkEntries(call.args, ctxRef.current);
      if (errors.length) {
        now.push({ id: call.id, name: call.name, isError: true, content: `Nothing was shown to the farmer. Problems:\n${errors.join('\n')}` });
      } else {
        proposed = true;
        add({ role: 'proposal', callId: call.id, session: memory.sessionId, entries, status: 'pending' });
      }
    }
    if (proposed) {
      memory.waiting = now;
      return null;
    }
    return now.length ? now : null;
  }

  async function run(text: string) {
    let results: ToolResult[] = [...memory.waiting];
    // A new message instead of Save means those entries were not saved.
    for (const p of openProposals()) {
      updateProposal(p.id, { status: 'skipped' });
      results.push({ id: p.callId, name: TOOL_NAME, content: 'Not saved: the farmer sent a new message instead of tapping Save.' });
    }
    memory.waiting = [];
    setBusy(true);
    try {
      const chat = session();
      let input: { text?: string; results?: ToolResult[] } = { text, results };
      // A few rounds lets the AI fix entries the app rejected, without looping forever.
      for (let round = 0; round < 4; round += 1) {
        const reply = await chat.send(input, systemPrompt(ctxRef.current));
        if (reply.text) add({ role: 'assistant', text: reply.text });
        const next = handleCalls(reply);
        if (!next) break;
        input = { results: next };
        results = next;
      }
    } catch (error) {
      add({ role: 'error', text: error instanceof AiError ? error.message : 'Something went wrong with the AI.' });
      if (error instanceof AiError && error.kind === 'auth') setShowSetup(true);
      // The failed message never reached the AI, so its answers stay waiting.
      if (results.length && !memory.waiting.length) memory.waiting = results;
    } finally {
      setBusy(false);
    }
  }

  async function send(e?: FormEvent) {
    e?.preventDefault();
    const text = draft.trim();
    if (!text || busy) return;
    if (!key) { setShowSetup(true); return; }
    setDraft('');
    add({ role: 'user', text });
    await run(text);
  }

  async function saveProposal(p: Proposal) {
    updateProposal(p.id, { status: 'saving', error: undefined });
    let saved = 0;
    try {
      for (const entry of p.entries) {
        await saveEntry(entry, farm.save as never, farm.canManage);
        saved += 1;
      }
      updateProposal(p.id, { status: 'saved' });
      toast.show(p.entries.length === 1 ? 'Saved' : `Saved ${p.entries.length} records`);
      answer(p, `Saved: ${p.entries.map((x) => describeEntry(x, ctx).title).join('; ')}.`);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Couldn’t save.';
      // Saved entries can't be saved twice, so only the rest stay on the card.
      updateProposal(p.id, { status: 'failed', error: message, entries: p.entries.slice(saved) });
      if (saved) answer(p, `Saved the first ${saved} entries; the rest failed: ${message}`);
    }
  }

  function discard(p: Proposal) {
    updateProposal(p.id, { status: 'discarded' });
    answer(p, 'The farmer tapped Discard. Nothing was saved.');
  }

  /** Records the farmer's decision; the AI receives it with the next message. */
  function answer(p: Proposal, content: string) {
    if (p.session !== memory.sessionId) return;
    memory.waiting = [...memory.waiting.filter((r) => r.id !== p.callId), { id: p.callId, name: TOOL_NAME, content }];
  }

  function clearChat() {
    memory.items = [];
    memory.session = null;
    memory.sessionFor = '';
    memory.waiting = [];
    setItemsState([]);
  }

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); }
  };

  const examples = [
    'Collected 230 eggs today, 6 broken',
    'Yesterday 2 birds died, looked like heat stress',
    'Gave the birds 3 bags of layers mash today',
    ...(farm.canManage ? ['Sold 10 crates to Mama Bisi for 48,000, she paid 30,000'] : ['Gave Newcastle vaccine this morning']),
  ];

  return (
    <div className="assistant">
      <PageHead title="Assistant" sub={key ? `${info.label} · ${model}` : 'Type what happened on the farm and it’s filled in for you'}>
        {items.length > 0 && <button type="button" className="btn btn-ghost btn-sm" onClick={clearChat}><Trash size={17} />Clear chat</button>}
        <button type="button" className="btn btn-sm" aria-expanded={showSetup} onClick={() => setShowSetup((s) => !s)}><Gear size={17} />AI settings</button>
      </PageHead>

      {showSetup && <Setup settings={settings} onChange={changeSettings} onDone={() => setShowSetup(false)} />}

      <section className="card chat" aria-label="Conversation">
        <div className="chat-log" aria-live="polite">
          {items.length === 0 && (
            <div className="chat-empty">
              <span className="quick-icon" aria-hidden="true"><Sparkle size={24} /></span>
              <h3>Tell me what happened today</h3>
              <p className="muted small">Write it the way you’d say it. I’ll fill in the records and show them to you before anything is saved.</p>
              <div className="chat-examples">
                {examples.map((ex) => <button key={ex} type="button" className="chip" onClick={() => setDraft(ex)}>{ex}</button>)}
              </div>
            </div>
          )}
          {items.map((item) => {
            if (item.role === 'proposal') return <ProposalCard key={item.id} item={item} ctx={ctx} onSave={() => void saveProposal(item)} onDiscard={() => discard(item)} />;
            if (item.role === 'note') return <p key={item.id} className="chat-note">{item.text}</p>;
            return <div key={item.id} className={`bubble bubble-${item.role}`}>{item.text}</div>;
          })}
          {busy && <div className="bubble bubble-assistant bubble-typing" role="status" aria-label="The AI is replying"><span /><span /><span /></div>}
          <div ref={endRef} />
        </div>
        <form className="chat-compose" onSubmit={(e) => void send(e)}>
          <label htmlFor="chat-input" className="sr-only">Message</label>
          <textarea
            id="chat-input"
            className="input"
            rows={1}
            value={draft}
            placeholder={key ? 'e.g. 230 eggs today, 2 birds died in Pen B' : `Connect ${info.label} in AI settings to start`}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={onKeyDown}
          />
          <button type="submit" className="btn btn-primary btn-icon" aria-label="Send" disabled={busy || !draft.trim()}><PaperPlaneRight size={20} weight="fill" /></button>
        </form>
      </section>
    </div>
  );
}

function ProposalCard({ item, ctx, onSave, onDiscard }: { item: Proposal; ctx: EntryContext; onSave: () => void; onDiscard: () => void }) {
  const open = item.status === 'pending' || item.status === 'failed' || item.status === 'saving';
  const warnings = item.entries.flatMap((e) => ('warning' in e && e.warning ? [e.warning] : []));
  return (
    <div className={`proposal ${open ? '' : 'proposal-done'}`}>
      <div className="proposal-head small">
        {item.status === 'saved' ? <><CheckCircle size={16} weight="fill" className="pos" />Saved</>
          : item.status === 'discarded' ? <><X size={16} />Discarded</>
          : item.status === 'skipped' ? 'Not saved'
          : `Ready to save · ${item.entries.length} ${item.entries.length === 1 ? 'record' : 'records'}`}
      </div>
      <ul className="proposal-list">
        {item.entries.map((entry, i) => {
          const d = describeEntry(entry, ctx);
          return <li key={i}><strong>{d.title}</strong><span className="muted small">{d.detail}</span></li>;
        })}
      </ul>
      {open && warnings.map((w) => <p key={w} className="notice warn small">{w}</p>)}
      {item.error && <p className="field-error">{item.error}</p>}
      {open && (
        <div className="row">
          <button type="button" className="btn btn-primary btn-sm" disabled={item.status === 'saving'} onClick={onSave}><CheckCircle size={17} />{item.status === 'failed' ? 'Try again' : 'Save'}</button>
          <button type="button" className="btn btn-ghost btn-sm" disabled={item.status === 'saving'} onClick={onDiscard}>Discard</button>
        </div>
      )}
    </div>
  );
}

const CUSTOM = '__custom__';

function Setup({ settings, onChange, onDone }: { settings: AiSettings; onChange: (s: AiSettings) => void; onDone: () => void }) {
  const provider = settings.provider;
  const info = PROVIDERS[provider];
  const savedKey = settings.keys[provider];
  const [keyInput, setKeyInput] = useState('');
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string>();
  const models = settings.available[provider]?.length ? settings.available[provider] as string[] : info.models;
  const model = settings.models[provider];
  const [custom, setCustom] = useState(!models.includes(model));

  const pick = (p: ProviderId) => { setKeyInput(''); setError(undefined); setCustom(false); onChange({ ...settings, provider: p }); };

  async function connect(e: FormEvent) {
    e.preventDefault();
    const key = keyInput.trim();
    if (!key) return setError('Paste your API key.');
    setChecking(true);
    setError(undefined);
    try {
      const available = await listModels(provider, key);
      const keep = available.includes(model) || !available.length ? model : (info.models.find((m) => available.includes(m)) ?? available[0] as string);
      onChange({ ...settings, keys: { ...settings.keys, [provider]: key }, available: { ...settings.available, [provider]: available }, models: { ...settings.models, [provider]: keep } });
      setKeyInput('');
      setCustom(false);
      onDone();
    } catch (err) {
      setError(err instanceof AiError ? err.message : 'Couldn’t check that key.');
    } finally {
      setChecking(false);
    }
  }

  function removeKey() {
    const keys = { ...settings.keys };
    delete keys[provider];
    onChange({ ...settings, keys });
  }

  return (
    <section className="card card-pad stack ai-setup" aria-labelledby="ai-setup">
      <h2 id="ai-setup">Choose your AI</h2>
      <div className="segments" role="radiogroup" aria-label="AI provider">
        {PROVIDER_IDS.map((p) => (
          <button key={p} type="button" role="radio" aria-checked={p === provider} className={`segment ${p === provider ? 'active' : ''}`} onClick={() => pick(p)}>
            {PROVIDERS[p].label}{settings.keys[p] ? ' ✓' : ''}
          </button>
        ))}
      </div>

      {savedKey ? (
        <div className="stack">
          <p className="small">Connected with the key ending <strong>…{savedKey.slice(-4)}</strong>.</p>
          <SelectField
            label="Model"
            value={custom ? CUSTOM : model}
            onChange={(v) => {
              if (v === CUSTOM) return setCustom(true);
              setCustom(false);
              onChange({ ...settings, models: { ...settings.models, [provider]: v } });
            }}
            options={[...models.map((m) => ({ value: m, label: m })), { value: CUSTOM, label: 'Other (type the model name)' }]}
            hint={settings.available[provider]?.length ? `${models.length} models available on your ${info.company} account` : undefined}
          />
          {custom && <Field label="Model name" value={model} onChange={(v) => onChange({ ...settings, models: { ...settings.models, [provider]: v.trim() } })} placeholder={info.models[0]} />}
          <div className="row">
            <button type="button" className="btn btn-primary btn-sm" onClick={onDone}>Done</button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={removeKey}><Trash size={16} />Remove key</button>
          </div>
        </div>
      ) : (
        <form className="stack" onSubmit={(e) => void connect(e)}>
          <ol className="setup-steps small">
            <li>Open {info.company}’s key page and sign in or create an account.</li>
            <li>Create a new API key and copy it.</li>
            <li>Paste it below and tap Connect.</li>
          </ol>
          <div>
            <a className="btn btn-sm" href={info.keyUrl} target="_blank" rel="noreferrer"><ArrowSquareOut size={17} />Get your {info.label} API key</a>
          </div>
          <Field label={`${info.label} API key`} type="password" autoComplete="off" spellCheck={false} value={keyInput} onChange={setKeyInput} placeholder={info.keyPlaceholder} error={error} />
          <div><button type="submit" className="btn btn-primary btn-sm" disabled={checking}>{checking ? 'Checking…' : 'Connect'}</button></div>
        </form>
      )}
      <p className="small muted">Your key is kept only on this device and sent only to {info.company}. {info.company} bills its use to your own account. It’s removed when you sign out.</p>
    </section>
  );
}
