import { ArrowSquareOut, CheckCircle, FilePdf, FileText, Gear, MagnifyingGlass, PaperPlaneRight, Paperclip, PencilSimple, Sparkle, Trash, X } from '@phosphor-icons/react';
import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { ACCEPT, AttachmentError, MAX_FILES, messageText, prepare, type Attachment, type AttachmentKind, type Prepared } from '../ai/attachments';
import { checkEdits, checkEntries, describeEntry, editFields, entryValues, recordTool, saveEntry, systemPrompt, TOOL_NAME, type EditField, type EditValues, type Entry, type EntryContext } from '../ai/entries';
import { fallbackModel, modelLabel, modelOptions, modelTag } from '../ai/models';
import { AiError, createSession, FALLBACK_KINDS, listModels, PROVIDER_IDS, PROVIDERS, type ChatSession, type ProviderId, type Reply, type SendInput, type ToolResult } from '../ai/providers';
import { REPORT_TOOL, reportTool, runReport } from '../ai/reports';
import { loadAiSettings, saveAiSettings, type AiSettings } from '../ai/settings';
import { useLocation, useNavigate } from 'react-router-dom';
import { useFarm } from '../ui/farm';
import { Field, PageHead, SelectField, useToast } from '../ui/kit';
import { RichText } from '../ui/RichText';

/** A file as shown in the chat once sent. */
interface SentFile { name: string; kind: AttachmentKind; preview?: string }

type Item =
  | { id: number; role: 'user'; text: string; files?: SentFile[] }
  | { id: number; role: 'assistant' | 'note' | 'lookup'; text: string }
  | { id: number; role: 'error'; text: string; link?: { href: string; label: string } }
  | { id: number; role: 'proposal'; callId: string; session: number; entries: Entry[]; status: 'pending' | 'saving' | 'saved' | 'discarded' | 'skipped' | 'failed'; error?: string;
      /** What the AI first proposed, kept once the farmer corrects it. */
      original?: string };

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
  const settingsRef = useRef(settings);
  const [showSetup, setShowSetup] = useState(() => !settings.keys[settings.provider]);
  const [items, setItemsState] = useState<Item[]>(memory.items);
  const [draft, setDraft] = useState('');
  const [attached, setAttached] = useState<Prepared[]>([]);
  const [reading, setReading] = useState(false);
  const [attachError, setAttachError] = useState<string>();
  const fileInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);

  const provider = settings.provider;
  const key = settings.keys[provider];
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

  // A message typed on another screen (the box on Today) is sent once on arrival.
  const location = useLocation();
  const navigate = useNavigate();
  const handedOver = useRef(false);
  useEffect(() => {
    const incoming = (location.state as { message?: string } | null)?.message?.trim();
    if (!incoming || handedOver.current) return;
    handedOver.current = true;
    navigate(location.pathname, { replace: true, state: null });
    if (settingsRef.current.keys[settingsRef.current.provider]) void sendText(incoming);
    else setDraft(incoming);
  }, []);

  const changeSettings = (next: AiSettings) => {
    settingsRef.current = next;
    setSettings(next);
    saveAiSettings(next);
  };
  const selectModel = (p: ProviderId, id: string) =>
    changeSettings({ ...settingsRef.current, models: { ...settingsRef.current.models, [p]: id } });

  /** A new provider, model or key starts a new conversation with the AI. */
  function session(): ChatSession {
    const { provider: p, models, keys } = settingsRef.current;
    const forWhat = `${p}|${models[p]}|${keys[p]}|${farm.canManage}`;
    if (!memory.session || memory.sessionFor !== forWhat) {
      if (memory.session) add({ role: 'note', text: `New conversation with ${modelLabel(models[p])}` });
      memory.session = createSession(p, models[p], keys[p] as string, [recordTool(farm.canManage), reportTool(farm.canManage)]);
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
      if (call.name === REPORT_TOOL) {
        // Looking things up changes nothing, so it runs straight away.
        const result = runReport(call.args, ctxRef.current);
        add({ role: 'lookup', text: `Looked up ${result.label}` });
        now.push({ id: call.id, name: call.name, content: result.content, isError: result.isError });
        continue;
      }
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

  async function run(text: string, files: Attachment[] = []) {
    let results: ToolResult[] = [...memory.waiting];
    // A new message instead of Save means those entries were not saved.
    for (const p of openProposals()) {
      updateProposal(p.id, { status: 'skipped' });
      results.push({ id: p.callId, name: TOOL_NAME, content: 'Not saved: the farmer sent a new message instead of tapping Save.' });
    }
    memory.waiting = [];
    setBusy(true);
    const tried = new Set<string>();
    try {
      for (;;) {
        const p = settingsRef.current.provider;
        const current = settingsRef.current.models[p];
        tried.add(current);
        let answered = false;
        try {
          const chat = session();
          let input: SendInput = { text, files, results };
          // A few rounds lets the AI fix entries the app rejected, without looping forever.
          for (let round = 0; round < 6; round += 1) {
            const reply = await chat.send(input, systemPrompt(ctxRef.current));
            answered = true;
            if (reply.text) add({ role: 'assistant', text: reply.text });
            const next = handleCalls(reply);
            if (!next) break;
            input = { results: next };
            results = next;
          }
          return;
        } catch (error) {
          // Out of credit, quota or capacity: retry the message on the provider's free or cheapest model.
          // Only before any reply, so nothing the AI already proposed is shown twice.
          const next = !answered && tried.size < 4 && error instanceof AiError && FALLBACK_KINDS.has(error.kind)
            ? fallbackModel(p, current, settingsRef.current.available[p] ?? [], tried)
            : undefined;
          if (!next) throw error;
          const why = error instanceof AiError && error.kind === 'credit' ? 'no credit or quota left' : error instanceof AiError && error.kind === 'model' ? 'not available on your account' : 'busy right now';
          add({ role: 'note', text: `${modelLabel(current)}: ${why}. Switched to ${modelLabel(next)}${modelTag(p, next) === 'free' ? ' (free)' : modelTag(p, next) === 'cheapest' ? ' (cheapest)' : ''}.` });
          selectModel(p, next);
          // The new model starts a fresh conversation, so the old tool answers don't apply.
          memory.session = null;
          results = [];
        }
      }
    } catch (error) {
      add(failure(error, tried.size > 1));
      if (error instanceof AiError && error.kind === 'auth') setShowSetup(true);
      // The failed message never reached the AI, so its answers stay waiting.
      if (results.length && !memory.waiting.length) memory.waiting = results;
    } finally {
      setBusy(false);
    }
  }

  /** An error the farmer can act on, with a link to fix it where there is one. */
  function failure(error: unknown, afterFallback: boolean): NewItem {
    if (!(error instanceof AiError)) return { role: 'error', text: 'Something went wrong with the AI.' };
    const p = settingsRef.current.provider;
    const pi = PROVIDERS[p];
    if (error.kind === 'credit') {
      return p === 'gemini'
        ? { role: 'error', text: `Google’s free limit is used up${afterFallback ? ' on every free Gemini model' : ''}. It resets after a minute, and the daily limit resets each day. To keep going now, turn on billing in Google AI Studio.`, link: { href: pi.billingUrl, label: 'Check Gemini usage' } }
        : { role: 'error', text: `Your ${pi.company} account has no credit left${afterFallback ? ', even for the cheapest model' : ''}. ${pi.label} has no free models. Add credit, or connect Gemini, which has a free tier.`, link: { href: pi.billingUrl, label: `Add ${pi.company} credit` } };
    }
    return { role: 'error', text: afterFallback ? `${error.message} Other models didn’t work either.` : error.message };
  }

  async function send(e?: FormEvent) {
    e?.preventDefault();
    const text = draft.trim();
    if ((!text && !attached.length) || busy || reading) return;
    if (!key) { setShowSetup(true); return; }
    const files = attached;
    setDraft('');
    setAttached([]);
    setAttachError(undefined);
    add({ role: 'user', text, ...(files.length ? { files: files.map((f) => ({ name: f.name, kind: f.kind, ...(f.kind === 'image' ? { preview: f.preview } : {}) })) } : {}) });
    await run(messageText(text, files), files.flatMap((f) => (f.kind === 'text' ? [] : [f.file])));
  }

  async function sendText(text: string) {
    add({ role: 'user', text });
    await run(text);
  }

  async function attach(list: FileList | null) {
    const picked = [...(list ?? [])];
    if (fileInput.current) fileInput.current.value = '';
    if (!picked.length) return;
    const room = MAX_FILES - attached.length;
    setAttachError(picked.length > room ? `You can attach up to ${MAX_FILES} files to one message.` : undefined);
    setReading(true);
    const ready: Prepared[] = [];
    for (const file of picked.slice(0, Math.max(0, room))) {
      try {
        ready.push(await prepare(file));
      } catch (error) {
        setAttachError(error instanceof AttachmentError ? error.message : `Couldn’t read ${file.name}.`);
      }
    }
    setAttached((now) => [...now, ...ready].slice(0, MAX_FILES));
    setReading(false);
  }

  /** Saves the entries on a card, as the AI proposed them or as the farmer corrected them. */
  async function saveProposal(p: Proposal, corrected?: Entry[]) {
    const entries = corrected ?? p.entries;
    const original = p.original ?? (corrected ? p.entries.map((x) => describeEntry(x, ctx).title).join('; ') : undefined);
    updateProposal(p.id, { status: 'saving', error: undefined, entries, original });
    let saved = 0;
    try {
      for (const entry of entries) {
        await saveEntry(entry, farm.save as never, farm.canManage);
        saved += 1;
      }
      updateProposal(p.id, { status: 'saved' });
      toast.show(entries.length === 1 ? 'Saved' : `Saved ${entries.length} records`);
      const after = entries.map((x) => describeEntry(x, ctx).title).join('; ');
      answer(p, original ? `The farmer corrected your entries before saving. You proposed: ${original}. Saved instead: ${after}.` : `Saved: ${after}.`);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Couldn’t save.';
      // Saved entries can't be saved twice, so only the rest stay on the card.
      updateProposal(p.id, { status: 'failed', error: message, entries: entries.slice(saved) });
      if (saved) answer(p, `Saved the first ${saved} entries${original ? ' (after the farmer corrected them)' : ''}; the rest failed: ${message}`);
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
    ...(farm.canManage
      ? ['Sold 10 crates to Mama Bisi for 48,000, she paid 30,000', 'What was my profit last month?', 'How much did I spend on feed this month?', 'Add a new flock: 500 Isa Brown day-old chicks for 450,000']
      : ['Gave Newcastle vaccine this morning', 'How many eggs did we collect this week?']),
  ];

  return (
    <div className="assistant">
      <PageHead title="Assistant" sub={key ? undefined : 'Type what happened on the farm and it’s filled in for you'}>
        {key && <ModelPicker compact provider={provider} settings={settings} onSelect={(id) => selectModel(provider, id)} />}
        {items.length > 0 && <button type="button" className="btn btn-ghost btn-sm" onClick={clearChat}><Trash size={17} />Clear chat</button>}
        <button type="button" className="btn btn-sm" aria-expanded={showSetup} onClick={() => setShowSetup((s) => !s)}><Gear size={17} />AI settings</button>
      </PageHead>

      {showSetup && <Setup settings={settings} onChange={changeSettings} onDone={() => setShowSetup(false)} />}

      <section className="card chat" aria-label="Conversation">
        <div className="chat-log" aria-live="polite">
          {items.length === 0 && (
            <div className="chat-empty">
              <span className="quick-icon" aria-hidden="true"><Sparkle size={24} /></span>
              <h3>Tell me what happened, or ask me anything</h3>
              <p className="muted small">Write it the way you’d say it. I’ll fill in records (shown to you before anything is saved), add flocks and customers, and answer questions about eggs, feed{farm.canManage ? ', expenses and profit' : ' and deaths'}. You can also attach a photo of your logbook, a receipt or a PDF.</p>
              <div className="chat-examples">
                {examples.map((ex) => <button key={ex} type="button" className="chip" onClick={() => setDraft(ex)}>{ex}</button>)}
              </div>
            </div>
          )}
          {items.map((item) => {
            if (item.role === 'proposal') return <ProposalCard key={item.id} item={item} ctx={ctx} onSave={(corrected) => void saveProposal(item, corrected)} onDiscard={() => discard(item)} />;
            if (item.role === 'note') return <p key={item.id} className="chat-note">{item.text}</p>;
            if (item.role === 'lookup') return <p key={item.id} className="chat-lookup"><MagnifyingGlass size={14} />{item.text}</p>;
            return (
              <div key={item.id} className={`bubble bubble-${item.role}`}>
                {item.role === 'user' && item.files && <SentFiles files={item.files} />}
                {item.role === 'assistant' ? <RichText text={item.text} /> : item.text}
                {item.role === 'error' && item.link && <a className="bubble-link" href={item.link.href} target="_blank" rel="noreferrer"><ArrowSquareOut size={15} />{item.link.label}</a>}
              </div>
            );
          })}
          {busy && <div className="bubble bubble-assistant bubble-typing" role="status" aria-label="The AI is replying"><span /><span /><span /></div>}
          <div ref={endRef} />
        </div>
        <form className="chat-compose" onSubmit={(e) => void send(e)}>
          {(attached.length > 0 || reading || attachError) && (
            <div className="compose-files">
              {attached.length > 0 && (
                <ul className="file-chips" aria-label="Attached files">
                  {attached.map((f, i) => (
                    <li key={`${f.name}-${i}`} className="file-chip">
                      <FileThumb kind={f.kind} preview={f.kind === 'image' ? f.preview : undefined} />
                      <span className="file-chip-name">{f.name}</span>
                      <button type="button" className="file-chip-remove" aria-label={`Remove ${f.name}`} onClick={() => setAttached((now) => now.filter((_, j) => j !== i))}><X size={14} /></button>
                    </li>
                  ))}
                </ul>
              )}
              {reading && <p className="muted small" role="status">Reading file…</p>}
              {attachError && <p className="field-error" role="alert">{attachError}</p>}
            </div>
          )}
          <input ref={fileInput} type="file" accept={ACCEPT} multiple hidden onChange={(e) => void attach(e.target.files)} />
          <button type="button" className="btn btn-ghost btn-icon" aria-label="Attach a photo or file" title="Attach a photo, PDF or CSV" disabled={!key || attached.length >= MAX_FILES} onClick={() => fileInput.current?.click()}><Paperclip size={21} /></button>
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
          <button type="submit" className="btn btn-primary btn-icon" aria-label="Send" disabled={busy || reading || (!draft.trim() && !attached.length)}><PaperPlaneRight size={20} weight="fill" /></button>
        </form>
      </section>
    </div>
  );
}

function ProposalCard({ item, ctx, onSave, onDiscard }: { item: Proposal; ctx: EntryContext; onSave: (corrected?: Entry[]) => void; onDiscard: () => void }) {
  const open = item.status === 'pending' || item.status === 'failed' || item.status === 'saving';
  const warnings = item.entries.flatMap((e) => ('warning' in e && e.warning ? [e.warning] : []));
  const [editing, setEditing] = useState<EditValues[] | null>(null);
  const [errors, setErrors] = useState<(string | undefined)[]>([]);

  const startEditing = () => { setErrors([]); setEditing(item.entries.map((e) => entryValues(e, ctx))); };
  const change = (i: number, key: string, value: string) =>
    setEditing((now) => now && now.map((v, j) => (j === i ? { ...v, [key]: value } : v)));

  function saveEdits(e: FormEvent) {
    e.preventDefault();
    if (!editing) return;
    const result = checkEdits(item.entries.map((entry, i) => ({ kind: entry.kind, values: editing[i] as EditValues })), ctx);
    setErrors(result.errors);
    if (!result.entries.length) return;
    setEditing(null);
    onSave(result.entries);
  }

  if (editing && open) {
    return (
      <form className="proposal proposal-editing" onSubmit={saveEdits} aria-label="Correct the entries">
        <div className="proposal-head small"><PencilSimple size={16} />Correct anything that’s wrong, then save</div>
        {item.entries.map((entry, i) => (
          <fieldset key={i} className="proposal-edit">
            <legend>{describeEntry(entry, ctx).title}</legend>
            <div className="field-row">
              {editFields(entry.kind, ctx).map((field) => (
                <EditInput key={field.key} field={field} value={editing[i]?.[field.key] ?? ''} today={ctx.today} onChange={(v) => change(i, field.key, v)} />
              ))}
            </div>
            {errors[i] && <p className="field-error" role="alert">{errors[i]}</p>}
          </fieldset>
        ))}
        <div className="row">
          <button type="submit" className="btn btn-primary btn-sm" disabled={item.status === 'saving'}><CheckCircle size={17} />Save</button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(null)}>Cancel</button>
        </div>
      </form>
    );
  }

  return (
    <div className={`proposal ${open ? '' : 'proposal-done'}`}>
      <div className="proposal-head small">
        {item.status === 'saved' ? <><CheckCircle size={16} weight="fill" className="pos" />Saved{item.original ? ' with your corrections' : ''}</>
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
          <button type="button" className="btn btn-primary btn-sm" disabled={item.status === 'saving'} onClick={() => onSave()}><CheckCircle size={17} />{item.status === 'failed' ? 'Try again' : 'Save'}</button>
          <button type="button" className="btn btn-sm" disabled={item.status === 'saving'} onClick={startEditing}><PencilSimple size={17} />Edit</button>
          <button type="button" className="btn btn-ghost btn-sm" disabled={item.status === 'saving'} onClick={onDiscard}>Discard</button>
        </div>
      )}
    </div>
  );
}

function EditInput({ field, value, today, onChange }: { field: EditField; value: string; today: string; onChange: (v: string) => void }) {
  if (field.input === 'select') {
    const options = field.options ?? [];
    // Keeps a value the AI chose that isn't in the list, such as a new expense category.
    const all = value && !options.some((o) => o.value === value) ? [{ value, label: value }, ...options]
      : !value && !options.some((o) => o.value === '') ? [{ value: '', label: 'Choose…' }, ...options]
      : options;
    return <SelectField label={field.label} value={value} onChange={onChange} options={all} />;
  }
  const props = {
    date: { type: 'date', max: today },
    text: { type: 'text' },
    count: { type: 'text', inputMode: 'numeric' as const, autoComplete: 'off' },
    decimal: { type: 'text', inputMode: 'decimal' as const, autoComplete: 'off' },
    money: { type: 'text', inputMode: 'decimal' as const, autoComplete: 'off', prefix: '₦' },
  }[field.input];
  return <Field label={field.label} value={value} onChange={onChange} {...props} />;
}

function FileThumb({ kind, preview }: { kind: AttachmentKind; preview?: string }) {
  if (preview) return <img className="file-thumb" src={preview} alt="" />;
  return <span className="file-thumb file-thumb-icon" aria-hidden="true">{kind === 'pdf' ? <FilePdf size={20} /> : <FileText size={20} />}</span>;
}

function SentFiles({ files }: { files: SentFile[] }) {
  return (
    <ul className="sent-files" aria-label="Attached files">
      {files.map((f, i) => (
        <li key={`${f.name}-${i}`} className={f.preview ? 'sent-photo' : 'sent-file'}>
          {f.preview ? <img src={f.preview} alt={f.name} /> : <><FileThumb kind={f.kind} /><span>{f.name}</span></>}
        </li>
      ))}
    </ul>
  );
}

const CUSTOM = '__custom__';
const TAG_TEXT = { free: ' · free', cheapest: ' · cheapest' } as const;

const FREE_NOTE: Record<ProviderId, string> = {
  gemini: 'Flash and Flash-Lite models are free within Google’s limits. If a model runs out of credit or quota, the assistant switches to a free one by itself.',
  anthropic: 'Claude has no free models. If a model runs out of credit or is busy, the assistant switches to the cheapest one by itself.',
  openai: 'ChatGPT has no free models. If a model runs out of credit or is busy, the assistant switches to the cheapest one by itself.',
};

/** Every model the account offers, grouped, with plain names and which are free or cheapest. */
function ModelPicker({ provider, settings, onSelect, compact, allowCustom }: {
  provider: ProviderId; settings: AiSettings; onSelect: (id: string) => void; compact?: boolean; allowCustom?: boolean;
}) {
  const info = PROVIDERS[provider];
  const loaded = settings.available[provider] ?? [];
  const model = settings.models[provider];
  const ids = loaded.length ? loaded : info.models;
  const [custom, setCustom] = useState(false);
  const options = modelOptions(provider, ids.includes(model) ? ids : [model, ...ids]);
  const recommended = options.filter((o) => info.models.includes(o.id) || o.id === model && !ids.includes(model));
  const free = options.filter((o) => o.tag && !recommended.includes(o));
  const rest = options.filter((o) => !recommended.includes(o) && !free.includes(o));
  const groups = [
    { label: 'Recommended', items: recommended },
    { label: provider === 'gemini' ? 'Free' : 'Cheapest', items: free },
    { label: loaded.length ? `All models on your ${info.company} account` : 'More', items: rest },
  ].filter((g) => g.items.length);
  const id = `model-${provider}${compact ? '-top' : ''}`;

  return (
    <div className={compact ? 'model-pick-compact' : 'field'}>
      <label className={compact ? 'sr-only' : 'field-label'} htmlFor={id}>{compact ? `${info.label} model` : 'Model'}</label>
      <select
        id={id}
        className="input"
        value={custom ? CUSTOM : model}
        onChange={(e) => {
          if (e.target.value === CUSTOM) return setCustom(true);
          setCustom(false);
          onSelect(e.target.value);
        }}
      >
        {groups.map((g) => (
          <optgroup key={g.label} label={g.label}>
            {g.items.map((o) => <option key={o.id} value={o.id}>{compact ? `${info.label}: ` : ''}{o.label}{o.tag ? TAG_TEXT[o.tag] : ''}</option>)}
          </optgroup>
        ))}
        {allowCustom && <option value={CUSTOM}>Other (type the model ID)…</option>}
      </select>
      {!compact && <div className="field-hint">{loaded.length ? `${loaded.length} models on your ${info.company} account. ` : ''}{FREE_NOTE[provider]}</div>}
      {custom && <Field label="Model ID" value={model} onChange={(v) => onSelect(v.trim())} placeholder={info.models[0]} />}
    </div>
  );
}

function Setup({ settings, onChange, onDone }: { settings: AiSettings; onChange: (s: AiSettings) => void; onDone: () => void }) {
  const provider = settings.provider;
  const info = PROVIDERS[provider];
  const savedKey = settings.keys[provider];
  const [keyInput, setKeyInput] = useState('');
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string>();
  const model = settings.models[provider];
  const select = (id: string) => onChange({ ...settings, models: { ...settings.models, [provider]: id } });

  const pick = (p: ProviderId) => { setKeyInput(''); setError(undefined); onChange({ ...settings, provider: p }); };

  async function connect(e: FormEvent) {
    e.preventDefault();
    const key = keyInput.trim();
    if (!key) return setError('Paste your API key.');
    setChecking(true);
    setError(undefined);
    try {
      const available = await listModels(provider, key);
      // Keep the farmer's choice when the account has it; otherwise the first recommended, then a free model.
      const keep = available.includes(model) || !available.length
        ? model
        : (info.models.find((m) => available.includes(m)) ?? fallbackModel(provider, '', available, new Set()) ?? available[0] as string);
      onChange({ ...settings, keys: { ...settings.keys, [provider]: key }, available: { ...settings.available, [provider]: available }, models: { ...settings.models, [provider]: keep } });
      setKeyInput('');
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

      <ModelPicker key={provider} provider={provider} settings={settings} onSelect={select} allowCustom />

      {savedKey ? (
        <div className="stack">
          <p className="small">Connected with the key ending <strong>…{savedKey.slice(-4)}</strong>.</p>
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
            <li>Paste it below and tap Connect. Your full list of models then appears above.</li>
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
