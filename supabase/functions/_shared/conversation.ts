// The WhatsApp daily-log conversation, as plain logic: given where a person
// is and what they sent, it says what to reply, where they are next and what
// to save. No network or database here, so every path is unit tested.
// Shared by the Deno edge function and the Vitest suite, so it imports nothing.

export interface FlockInfo {
  id: string;
  name: string;
  /** The feed this flock ate most recently, if any. */
  feedType: string | null;
  eggsToday: number;
}

export interface Context {
  name: string;
  farm: { name: string; crateSize: number };
  /** The farm's own calendar day, YYYY-MM-DD. */
  today: string;
  flocks: FlockInfo[];
  feedTypes: string[];
}

interface Draft {
  eggs?: number;
  broken?: number;
  deaths?: number;
  feedKg?: number;
  feedType?: string;
}

type Step = 'menu' | 'eggs' | 'broken' | 'deaths-any' | 'deaths' | 'feed' | 'feed-type' | 'confirm';

export interface State {
  step: Step;
  /** The day being logged, fixed when the log starts so midnight can't split it. */
  date: string;
  flock: number;
  drafts: Draft[];
  /** Record IDs chosen at the summary, so a retried save can't duplicate anything. */
  entries?: Entry[];
}

export type Entry =
  | { kind: 'eggs'; id: string; flockId: string; date: string; collected: number; broken: number }
  | { kind: 'deaths'; id: string; flockId: string; date: string; quantity: number }
  | { kind: 'feed'; id: string; flockId: string; date: string; feedType: string; kg: number };

export interface Button { id: string; title: string }
export type Reply =
  | { text: string; buttons?: Button[] }
  | { text: string; list: { button: string; rows: Button[] } };

/** What the person sent: typed text, or the ID of a button or list row they tapped. */
export interface Input { text?: string; choice?: string }

export interface Outcome {
  state: State | null;
  replies: Reply[];
  /** Records to save before sending the replies. */
  save?: Entry[];
}

const MAX_COUNT = 1_000_000;

const SKIP: Button = { id: 'skip', title: 'Skip' };
const MENU: Button[] = [{ id: 'log', title: 'Log today' }, { id: 'help', title: 'Help' }];

const HELP = 'Send *log* to record today’s eggs, deaths and feed for each flock. Send *cancel* at any time to stop without saving.\n\nRecords you save here show up in the FarmLedger app, under your name.';

const plural = (n: number, word: string) => `${n.toLocaleString('en-NG')} ${word}${n === 1 ? '' : 's'}`;

export function formatDate(day: string): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1];
  return `${d} ${month} ${y}`;
}

/** Reads a typed number: "540", "1,200", "120kg", "55.5 kg". Null if it isn't one. */
export function parseNumber(text: string | undefined, decimals: boolean): number | null {
  if (!text) return null;
  const match = /^\s*(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?\s*(kg|kgs|eggs?|birds?)?\s*$/i.exec(text);
  if (!match) return null;
  if (match[2] && !decimals) return null;
  const value = Number(`${match[1]!.replace(/,/g, '')}${match[2] ?? ''}`);
  return Number.isFinite(value) && value <= MAX_COUNT ? value : null;
}

const word = (input: Input) => (input.choice ?? input.text ?? '').trim().toLowerCase();

export function respond(state: State | null, input: Input, ctx: Context, newId: () => string): Outcome {
  const said = word(input);

  if (['cancel', 'stop', 'quit'].includes(said)) {
    return { state: null, replies: [{ text: state ? 'Cancelled. Nothing was saved. Send *log* whenever you’re ready.' : 'Nothing to cancel. Send *log* to record today’s work.' }] };
  }
  if (said === 'help') return { state: state ?? null, replies: [{ text: HELP, buttons: state ? undefined : MENU }] };
  if (['log', 'start', 'restart', 'again'].includes(said)) return begin(ctx);
  if (!state) {
    return { state: null, replies: [{ text: `Hi ${ctx.name || 'there'}. Ready to log today’s records for ${ctx.farm.name}?`, buttons: MENU }] };
  }
  return answer(state, input, ctx, newId);
}

function begin(ctx: Context): Outcome {
  if (ctx.flocks.length === 0) {
    return { state: null, replies: [{ text: `${ctx.farm.name} has no active flocks yet. Add one in the FarmLedger app first.` }] };
  }
  const state: State = { step: 'eggs', date: ctx.today, flock: 0, drafts: ctx.flocks.map(() => ({})) };
  return { state, replies: [question(state, ctx)] };
}

function flockTitle(state: State, ctx: Context): string {
  const flock = ctx.flocks[state.flock]!;
  return ctx.flocks.length > 1 ? `*${flock.name}* (${state.flock + 1} of ${ctx.flocks.length})` : `*${flock.name}*`;
}

/** The feed type to record, if it can be known without asking. */
function knownFeedType(flock: FlockInfo, ctx: Context): string | null {
  if (flock.feedType) return flock.feedType;
  return ctx.feedTypes.length === 1 ? ctx.feedTypes[0]! : null;
}

function question(state: State, ctx: Context): Reply {
  const flock = ctx.flocks[state.flock]!;
  const draft = state.drafts[state.flock]!;
  switch (state.step) {
    case 'eggs': {
      const already = flock.eggsToday > 0 && state.date === ctx.today
        ? `\n\n${plural(flock.eggsToday, 'egg')} already logged today. What you send now is added to that.`
        : '';
      return { text: `${flockTitle(state, ctx)}\nHow many eggs were collected today?${already}`, buttons: [SKIP] };
    }
    case 'broken':
      return { text: `How many of the ${plural(draft.eggs ?? 0, 'egg')} were broken?`, buttons: [{ id: 'none', title: 'None' }] };
    case 'deaths-any':
      return { text: `Any deaths in ${flock.name} today?`, buttons: [{ id: 'none', title: 'None' }, { id: 'yes', title: 'Yes' }] };
    case 'deaths':
      return { text: 'How many birds died?' };
    case 'feed':
      return { text: `How many kg of feed did ${flock.name} eat today?`, buttons: [SKIP] };
    case 'feed-type': {
      const rows = ctx.feedTypes.slice(0, 10).map((t, i) => ({ id: `feed:${i}`, title: t.slice(0, 24) }));
      return rows.length <= 3
        ? { text: 'Which feed was it?', buttons: rows.map((r) => ({ ...r, title: r.title.slice(0, 20) })) }
        : { text: 'Which feed was it?', list: { button: 'Choose feed', rows } };
    }
    case 'confirm':
    case 'menu':
      return summary(state, ctx);
  }
}

/** Moves past the current flock's last question: the next flock, or the summary. */
function nextFlock(state: State, ctx: Context, newId: () => string): Outcome {
  if (state.flock + 1 < ctx.flocks.length) {
    const next: State = { ...state, step: 'eggs', flock: state.flock + 1 };
    return { state: next, replies: [question(next, ctx)] };
  }
  const entries = toEntries(state, ctx, newId);
  if (entries.length === 0) {
    return { state: null, replies: [{ text: 'You skipped everything, so there’s nothing to save. Send *log* to start again.' }] };
  }
  const done: State = { ...state, step: 'confirm', entries };
  return { state: done, replies: [summary(done, ctx)] };
}

function afterDeaths(state: State, ctx: Context, newId: () => string): Outcome {
  // Feed can only be recorded against a feed the farm has bought or used.
  if (ctx.feedTypes.length === 0) return nextFlock(state, ctx, newId);
  const next: State = { ...state, step: 'feed' };
  return { state: next, replies: [question(next, ctx)] };
}

function withDraft(state: State, changes: Draft): State {
  const drafts = state.drafts.map((d, i) => (i === state.flock ? { ...d, ...changes } : d));
  return { ...state, drafts };
}

const again = (state: State, ctx: Context, problem: string): Outcome => ({ state, replies: [{ ...question(state, ctx), text: `${problem}\n\n${question(state, ctx).text}` }] });

function answer(state: State, input: Input, ctx: Context, newId: () => string): Outcome {
  // A flock removed mid-conversation would leave the indexes pointing elsewhere.
  if (state.drafts.length !== ctx.flocks.length) return begin(ctx);
  const said = word(input);
  const flock = ctx.flocks[state.flock]!;

  switch (state.step) {
    case 'menu':
      return { state: null, replies: [{ text: `Hi ${ctx.name || 'there'}. Ready to log today’s records for ${ctx.farm.name}?`, buttons: MENU }] };

    case 'eggs': {
      if (said === 'skip') return { state: { ...state, step: 'deaths-any' }, replies: [question({ ...state, step: 'deaths-any' }, ctx)] };
      const eggs = parseNumber(input.text, false);
      if (eggs === null) return again(state, ctx, 'Please reply with a number, like 540, or tap Skip.');
      const next = withDraft(state, { eggs, broken: 0 });
      const step: Step = eggs > 0 ? 'broken' : 'deaths-any';
      return { state: { ...next, step }, replies: [question({ ...next, step }, ctx)] };
    }

    case 'broken': {
      const broken = said === 'none' ? 0 : parseNumber(input.text, false);
      if (broken === null) return again(state, ctx, 'Please reply with a number, or tap None.');
      const eggs = state.drafts[state.flock]!.eggs ?? 0;
      if (broken > eggs) return again(state, ctx, `That’s more than the ${plural(eggs, 'egg')} collected.`);
      const next = { ...withDraft(state, { broken }), step: 'deaths-any' as const };
      return { state: next, replies: [question(next, ctx)] };
    }

    case 'deaths-any': {
      if (said === 'none' || said === 'no' || said === '0') return afterDeaths(withDraft(state, { deaths: 0 }), ctx, newId);
      if (said === 'yes') return { state: { ...state, step: 'deaths' }, replies: [question({ ...state, step: 'deaths' }, ctx)] };
      // Typing the number straight away works too.
      const deaths = parseNumber(input.text, false);
      if (deaths !== null) return afterDeaths(withDraft(state, { deaths }), ctx, newId);
      return again(state, ctx, 'Please tap None or Yes.');
    }

    case 'deaths': {
      const deaths = parseNumber(input.text, false);
      if (deaths === null) return again(state, ctx, 'Please reply with a number, like 2.');
      return afterDeaths(withDraft(state, { deaths }), ctx, newId);
    }

    case 'feed': {
      if (said === 'skip') return nextFlock(state, ctx, newId);
      const kg = parseNumber(input.text, true);
      if (kg === null) return again(state, ctx, 'Please reply with the kg used, like 120, or tap Skip.');
      if (kg === 0) return nextFlock(state, ctx, newId);
      const type = knownFeedType(flock, ctx);
      const next = withDraft(state, { feedKg: Math.round(kg * 100) / 100, feedType: type ?? undefined });
      if (type) return nextFlock(next, ctx, newId);
      return { state: { ...next, step: 'feed-type' }, replies: [question({ ...next, step: 'feed-type' }, ctx)] };
    }

    case 'feed-type': {
      const index = input.choice?.startsWith('feed:') ? Number(input.choice.slice(5)) : -1;
      const typed = ctx.feedTypes.find((t) => t.toLowerCase() === said);
      const type = ctx.feedTypes[index] ?? typed;
      if (!type) return again(state, ctx, 'Please choose one of these.');
      return nextFlock(withDraft(state, { feedType: type }), ctx, newId);
    }

    case 'confirm': {
      if (said === 'save' || said === 'yes') {
        // The webhook keeps the old state if saving fails, so Save can be tapped again.
        return { state: null, save: state.entries ?? [], replies: [{ text: `Saved. Thank you${ctx.name ? `, ${ctx.name}` : ''}. Today’s records are in FarmLedger.` }] };
      }
      return { state, replies: [summary(state, ctx)] };
    }
  }
}

function toEntries(state: State, ctx: Context, newId: () => string): Entry[] {
  const entries: Entry[] = [];
  ctx.flocks.forEach((flock, i) => {
    const d = state.drafts[i]!;
    const base = { flockId: flock.id, date: state.date };
    if (d.eggs !== undefined && d.eggs > 0) entries.push({ kind: 'eggs', id: newId(), ...base, collected: d.eggs, broken: d.broken ?? 0 });
    if (d.deaths !== undefined && d.deaths > 0) entries.push({ kind: 'deaths', id: newId(), ...base, quantity: d.deaths });
    if (d.feedKg !== undefined && d.feedKg > 0 && d.feedType) entries.push({ kind: 'feed', id: newId(), ...base, feedType: d.feedType, kg: d.feedKg });
  });
  return entries;
}

function summary(state: State, ctx: Context): Reply {
  const lines = ctx.flocks.map((flock, i) => {
    const d = state.drafts[i]!;
    const parts: string[] = [];
    if (d.eggs !== undefined && d.eggs > 0) {
      const size = Math.max(1, ctx.farm.crateSize);
      const crates = Math.floor((d.eggs - (d.broken ?? 0)) / size);
      parts.push(`• Eggs: ${d.eggs.toLocaleString('en-NG')}${d.broken ? ` (${d.broken} broken)` : ''}${crates > 0 ? `, about ${plural(crates, 'crate')}` : ''}`);
    }
    if (d.deaths) parts.push(`• Deaths: ${d.deaths.toLocaleString('en-NG')}`);
    if (d.feedKg && d.feedType) parts.push(`• Feed: ${d.feedKg.toLocaleString('en-NG')} kg ${d.feedType}`);
    return `*${flock.name}*\n${parts.length > 0 ? parts.join('\n') : '• Nothing recorded'}`;
  });
  return {
    text: `Here’s what I’ll save for ${formatDate(state.date)}:\n\n${lines.join('\n\n')}`,
    buttons: [{ id: 'save', title: 'Save' }, { id: 'again', title: 'Start again' }, { id: 'cancel', title: 'Cancel' }],
  };
}
