import { describe, expect, it } from 'vitest';
import { formatDate, parseNumber, respond, type Context, type Input, type Outcome, type State } from './conversation.ts';

const ctx: Context = {
  name: 'Wale',
  farm: { name: 'Green Acres', crateSize: 30 },
  today: '2026-12-07',
  flocks: [
    { id: 'a', name: 'Batch A', feedType: 'Layers Mash', eggsToday: 0 },
    { id: 'b', name: 'Batch B', feedType: null, eggsToday: 0 },
  ],
  feedTypes: ['Grower Mash', 'Layers Mash'],
};

/** Plays a conversation and returns every outcome. */
function play(inputs: (string | Input)[], context = ctx): Outcome[] {
  let n = 0;
  let state: State | null = null;
  return inputs.map((raw) => {
    const input = typeof raw === 'string' ? { text: raw } : raw;
    const out = respond(state, input, context, () => `id${++n}`);
    state = out.state;
    return out;
  });
}
const tap = (choice: string): Input => ({ choice });
const text = (o: Outcome | undefined) => (o?.replies ?? []).map((r) => r.text).join('\n---\n');

describe('parseNumber', () => {
  it('reads plain and formatted numbers', () => {
    expect(parseNumber('540', false)).toBe(540);
    expect(parseNumber(' 1,200 ', false)).toBe(1200);
    expect(parseNumber('120kg', true)).toBe(120);
    expect(parseNumber('55.5 kg', true)).toBe(55.5);
    expect(parseNumber('3 eggs', false)).toBe(3);
  });
  it('rejects anything else', () => {
    for (const bad of ['', 'abc', '-5', '5.5', '1,20', 'five', '12 bags', '99999999']) expect(parseNumber(bad, false), bad).toBeNull();
  });
});

describe('the daily log', () => {
  it('greets with a menu, then asks for each flock and saves what was entered', () => {
    const outs = play(['hi', tap('log'), '540', '8', tap('yes'), '3', '120', '0', tap('none'), '60.5', tap('feed:0'), tap('save')]);
    expect(text(outs[0])).toBe('Hi Wale. Ready to log today’s records for Green Acres?');
    expect(text(outs[1])).toContain('*Batch A* (1 of 2)\nHow many eggs were collected today?');
    expect(text(outs[2])).toBe('How many of the 540 eggs were broken?');
    expect(text(outs[3])).toBe('Any deaths in Batch A today?');
    expect(text(outs[5])).toBe('How many kg of feed did Batch A eat today?');
    // Batch A's feed type is known from history, so the next flock comes straight away.
    expect(text(outs[6])).toContain('*Batch B* (2 of 2)');
    // Zero eggs skips the broken question.
    expect(text(outs[7])).toBe('Any deaths in Batch B today?');
    // Batch B has no history and the farm has two feeds, so it asks which.
    expect(outs[9]?.replies[0]).toMatchObject({ text: 'Which feed was it?', buttons: [{ id: 'feed:0', title: 'Grower Mash' }, { id: 'feed:1', title: 'Layers Mash' }] });
    expect(text(outs[10])).toBe('Here’s what I’ll save for 7 Dec 2026:\n\n*Batch A*\n• Eggs: 540 (8 broken), about 17 crates\n• Deaths: 3\n• Feed: 120 kg Layers Mash\n\n*Batch B*\n• Feed: 60.5 kg Grower Mash');
    expect(outs[11]?.save).toEqual([
      { kind: 'eggs', id: 'id1', flockId: 'a', date: '2026-12-07', collected: 540, broken: 8 },
      { kind: 'deaths', id: 'id2', flockId: 'a', date: '2026-12-07', quantity: 3 },
      { kind: 'feed', id: 'id3', flockId: 'a', date: '2026-12-07', feedType: 'Layers Mash', kg: 120 },
      { kind: 'feed', id: 'id4', flockId: 'b', date: '2026-12-07', feedType: 'Grower Mash', kg: 60.5 },
    ]);
    expect(outs[11]?.state).toBeNull();
    expect(text(outs[11])).toBe('Saved. Thank you, Wale. Today’s records are in FarmLedger.');
  });

  it('keeps the same record IDs if Save is tapped again after a failure', () => {
    const first = play(['log', '10', tap('none'), tap('none'), tap('skip'), tap('skip'), tap('none'), tap('skip')]);
    const confirm = first[7]!.state!;
    const a = respond(confirm, tap('save'), ctx, () => 'new');
    const b = respond(confirm, tap('save'), ctx, () => 'other');
    expect(a.save).toEqual(b.save);
    expect(a.save?.[0]?.id).toBe('id1');
  });

  it('asks again on answers it can’t use, explaining why', () => {
    const outs = play(['log', 'lots', '50', '60', '5', 'maybe', '2']);
    expect(text(outs[1])).toMatch(/^Please reply with a number, like 540, or tap Skip\.\n\n\*Batch A\*/);
    expect(outs[1]?.state?.step).toBe('eggs');
    expect(text(outs[3])).toBe('That’s more than the 50 eggs collected.\n\nHow many of the 50 eggs were broken?');
    expect(text(outs[5])).toBe('Please tap None or Yes.\n\nAny deaths in Batch A today?');
    // A number typed instead of tapping Yes is taken as the deaths.
    expect(outs[6]?.state?.drafts[0]).toMatchObject({ eggs: 50, broken: 5, deaths: 2 });
  });

  it('can be cancelled or restarted at any point, and nothing is saved', () => {
    const outs = play(['log', '100', 'cancel', 'cancel']);
    expect(outs[2]).toMatchObject({ state: null, replies: [{ text: 'Cancelled. Nothing was saved. Send *log* whenever you’re ready.' }] });
    expect(text(outs[3])).toBe('Nothing to cancel. Send *log* to record today’s work.');
    const restart = play(['log', '100', tap('none'), tap('again')]);
    expect(restart[3]?.state).toMatchObject({ step: 'eggs', flock: 0, drafts: [{}, {}] });
    expect(outs.every((o) => !o.save)).toBe(true);
  });

  it('says so when everything was skipped', () => {
    const outs = play(['log', tap('skip'), tap('none'), tap('skip'), tap('skip'), tap('none'), tap('skip')]);
    expect(outs[6]).toMatchObject({ state: null, replies: [{ text: 'You skipped everything, so there’s nothing to save. Send *log* to start again.' }] });
  });

  it('mentions eggs already logged today', () => {
    const outs = play(['log'], { ...ctx, flocks: [{ ...ctx.flocks[0]!, eggsToday: 320 }] });
    expect(text(outs[0])).toBe('*Batch A*\nHow many eggs were collected today?\n\n320 eggs already logged today. What you send now is added to that.');
  });

  it('skips the feed question when the farm has no feed yet, and handles a farm with no flocks', () => {
    const noFeed = { ...ctx, feedTypes: [], flocks: [{ id: 'a', name: 'Batch A', feedType: null, eggsToday: 0 }] };
    const outs = play(['log', '10', tap('none'), tap('none')], noFeed);
    expect(outs[3]?.state?.step).toBe('confirm');
    expect(text(play(['log'], { ...ctx, flocks: [] })[0])).toBe('Green Acres has no active flocks yet. Add one in the FarmLedger app first.');
  });

  it('uses a list when there are more than three feeds, and accepts a typed feed name', () => {
    const many = { ...ctx, feedTypes: ['A', 'B', 'C', 'D'], flocks: [{ id: 'x', name: 'X', feedType: null, eggsToday: 0 }] };
    const outs = play(['log', tap('skip'), tap('none'), '40'], many);
    expect(outs[3]?.replies[0]).toMatchObject({ list: { button: 'Choose feed' } });
    const typed = respond(outs[3]!.state, { text: 'c' }, many, () => 'z');
    expect(typed.state?.drafts[0]?.feedType).toBe('C');
  });

  it('starts over if the farm’s flocks changed mid-conversation', () => {
    const outs = play(['log']);
    const fewer = { ...ctx, flocks: [ctx.flocks[0]!] };
    expect(respond(outs[0]!.state, { text: '10' }, fewer, () => 'z').state).toMatchObject({ step: 'eggs', drafts: [{}] });
  });

  it('formats dates the farmer’s way', () => {
    expect(formatDate('2026-01-05')).toBe('5 Jan 2026');
  });
});
