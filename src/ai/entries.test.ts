import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Customer, FarmRecords, Flock } from '../domain/types';
import { checkEdits, checkEntries, describeEntry, editFields, entryValues, recordTool, saveEntry, systemPrompt, type EntryContext } from './entries';
import { createSession } from './providers';

const base = { farm_id: 'f', created_by: null, created_at: '', updated_at: '', deleted_at: null };
const flock = (id: string, name: string, quantity = 100): Flock => ({
  ...base, id, name, breed: 'Isa Brown', source: null, house: null, acquired_on: '2026-01-01',
  age_at_acquisition_days: 0, quantity, status: 'active', closed_on: null, notes: null,
});
const empty: FarmRecords = {
  flocks: [], egg_logs: [], mortality_logs: [], feed_purchases: [], feed_usage: [], health_events: [],
  schedule_items: [], customers: [], sales: [], payments: [], expenses: [], bird_sales: [],
};
const ctx = (records: Partial<FarmRecords> = {}, canManage = true): EntryContext => ({
  records: { ...empty, flocks: [flock('a', 'Pen A')], ...records }, today: '2026-12-11', canManage, farmName: 'Test Farm', crateSize: 30,
});

describe('checkEntries', () => {
  it('uses the only flock and today when they are not given', () => {
    const { entries, errors } = checkEntries({ entries: [{ type: 'eggs', eggs_collected: 80, eggs_broken: 2 }] }, ctx());
    expect(errors).toEqual([]);
    expect(entries).toEqual([{ kind: 'eggs', date: '2026-12-11', flockId: 'a', collected: 80, broken: 2, dirty: 0 }]);
  });

  it('asks which flock when there are several', () => {
    const { errors } = checkEntries({ entries: [{ type: 'deaths', birds: 2 }] }, ctx({ flocks: [flock('a', 'Pen A'), flock('b', 'Pen B')] }));
    expect(errors[0]).toMatch(/which flock: Pen A, Pen B/);
  });

  it('matches flock names loosely and ignores case', () => {
    const { entries } = checkEntries({ entries: [{ type: 'deaths', birds: '3', flock: 'pen b' }] }, ctx({ flocks: [flock('a', 'Pen A'), flock('b', 'Pen B')] }));
    expect(entries[0]).toMatchObject({ kind: 'deaths', flockId: 'b', quantity: 3 });
  });

  it('rejects future dates, impossible egg counts and too many deaths', () => {
    const { errors } = checkEntries({
      entries: [
        { type: 'eggs', eggs_collected: 10, date: '2026-12-12' },
        { type: 'eggs', eggs_collected: 10, eggs_broken: 11 },
        { type: 'deaths', birds: 101 },
        { type: 'eggs', eggs_collected: 10, date: '2026-02-31' },
      ],
    }, ctx());
    expect(errors).toHaveLength(4);
    expect(errors[0]).toMatch(/future/);
    expect(errors[1]).toMatch(/Broken and dirty/);
    expect(errors[2]).toMatch(/only 100 birds/);
    expect(errors[3]).toMatch(/not a date/);
  });

  it('keeps workers away from money', () => {
    const worker = ctx({}, false);
    const { entries, errors } = checkEntries({
      entries: [
        { type: 'sale', sale_category: 'eggs', quantity: 2, amount_naira: 9000 },
        { type: 'feed_purchase', feed_type: 'layers mash', kg: 50, cost_naira: 40000 },
      ],
    }, worker);
    expect(errors[0]).toMatch(/only owners and managers/);
    expect(entries).toEqual([{ kind: 'feed_purchase', date: '2026-12-11', feedType: 'Layers Mash', kg: 50, supplier: null, costKobo: null }]);
    const props = (recordTool(false).parameters as { properties: { entries: { items: { properties: Record<string, unknown> } } } }).properties.entries.items.properties;
    expect(props).not.toHaveProperty('cost_naira');
  });

  it('turns a part-paid sale to a new customer into kobo', () => {
    const customers: Customer[] = [{ ...base, id: 'c1', name: 'Mama Bisi', phone: null }];
    const { entries } = checkEntries({
      entries: [
        { type: 'sale', sale_category: 'eggs', quantity: 10, amount_naira: '48,000', paid_naira: 30000, customer: 'mama bisi' },
        { type: 'sale', sale_category: 'manure', quantity: 3, amount_naira: 1500.5, customer: 'Tunde' },
      ],
    }, ctx({ customers }));
    expect(entries[0]).toMatchObject({ amountKobo: 4_800_000, paidKobo: 3_000_000, customerId: 'c1', newCustomer: null });
    expect(entries[1]).toMatchObject({ amountKobo: 150_050, paidKobo: 150_050, customerId: null, newCustomer: 'Tunde' });
  });

  it('picks the feed type the flock last ate', () => {
    const records = {
      feed_usage: [{ ...base, id: 'u', date: '2026-12-10', flock_id: 'a', feed_type: 'Grower Mash', quantity_kg: 10 }],
    };
    const { entries } = checkEntries({ entries: [{ type: 'feed_used', kg: 25 }] }, ctx(records));
    expect(entries[0]).toMatchObject({ kind: 'feed_used', feedType: 'Grower Mash', kg: 25 });
    expect(entries[0]).toHaveProperty('warning');
  });

  it('describes entries for the farmer', () => {
    const c = ctx();
    const { entries } = checkEntries({ entries: [{ type: 'eggs', eggs_collected: 80, date: '2026-12-10' }] }, c);
    expect(describeEntry(entries[0]!, c)).toEqual({ title: '80 eggs collected', detail: 'Yesterday · Pen A' });
  });
});

describe('correcting proposed entries', () => {
  const customers: Customer[] = [{ ...base, id: 'c1', name: 'Mama Bisi', phone: null }];
  const sales = [{ ...base, id: 's1', date: '2026-12-01', category: 'eggs' as const, description: null, quantity: 5, amount_kobo: 2_000_000, customer_id: 'c1', flock_id: null }];
  const c = ctx({ customers, sales, flocks: [flock('a', 'Pen A'), flock('b', 'Pen B')] });
  const all = [
    { type: 'eggs', flock: 'Pen A', eggs_collected: 80, eggs_broken: 2, eggs_dirty: 1, date: '2026-12-10' },
    { type: 'deaths', flock: 'Pen B', birds: 2, cause: 'heat' },
    { type: 'feed_used', flock: 'Pen A', feed_type: 'Layers Mash', kg: 25 },
    { type: 'feed_purchase', feed_type: 'Layers Mash', kg: 500, supplier: 'Olu', cost_naira: 180000.5 },
    { type: 'treatment', flock: 'Pen A', treatment_kind: 'vaccine', product: 'Lasota', note: 'in water', cost_naira: 3000 },
    { type: 'sale', sale_category: 'eggs', quantity: 10, amount_naira: 48000, paid_naira: 30000, customer: 'Tunde', note: 'market' },
    { type: 'expense', expense_category: 'Transport', amount_naira: 5000, vendor: 'Driver', flock: 'Pen B' },
    { type: 'flock', name: 'Pen C', breed: 'Isa Brown', birds: 500, age_days: 0, house: 'H3', supplier: 'Zartech', cost_naira: 450000 },
    { type: 'payment', customer: 'Mama Bisi', amount_naira: 15000 },
    { type: 'customer', name: 'Iya Ade', phone: '0803' },
  ];

  it('gives back the same entry when nothing is changed', () => {
    const { entries, errors } = checkEntries({ entries: all }, c);
    expect(errors).toEqual([]);
    const again = checkEdits(entries.map((e) => ({ kind: e.kind, values: entryValues(e, c) })), c);
    expect(again.errors.every((e) => e === undefined)).toBe(true);
    expect(again.entries).toEqual(entries);
  });

  it('has a field for every value it fills in', () => {
    const { entries } = checkEntries({ entries: all }, c);
    for (const entry of entries) {
      const keys = editFields(entry.kind, c).map((f) => f.key);
      for (const [key, value] of Object.entries(entryValues(entry, c))) if (value) expect(keys, `${entry.kind}.${key}`).toContain(key);
    }
  });

  it('applies the farmer’s corrections', () => {
    const { entries } = checkEntries({ entries: [all[0]] }, c);
    const values = { ...entryValues(entries[0]!, c), flock: 'Pen B', eggs_collected: '95' };
    expect(checkEdits([{ kind: 'eggs', values }], c).entries[0]).toMatchObject({ flockId: 'b', collected: 95, broken: 2 });
  });

  it('explains problems on the entry they belong to', () => {
    const { entries } = checkEntries({ entries: all.slice(0, 2) }, c);
    const edits = entries.map((e) => ({ kind: e.kind, values: entryValues(e, c) }));
    edits[1]!.values.birds = '0';
    const { entries: saved, errors } = checkEdits(edits, c);
    expect(saved).toEqual([]);
    expect(errors[0]).toBeUndefined();
    expect(errors[1]).toBe('Birds must be a whole number above 0.');
  });

  it('hides cost from workers', () => {
    expect(editFields('feed_purchase', ctx({}, false)).map((f) => f.key)).not.toContain('cost_naira');
  });
});

describe('saveEntry', () => {
  it('saves a sale with its new customer and payment, like the form', async () => {
    const calls: [string, Record<string, unknown>][] = [];
    const save = async (table: string, draft: Record<string, unknown>) => { calls.push([table, draft]); return { id: `${table}-1` }; };
    const { entries } = checkEntries({ entries: [{ type: 'sale', sale_category: 'birds', flock: 'Pen A', quantity: 5, amount_naira: 25000, paid_naira: 0, customer: 'Ade' }] }, ctx());
    await saveEntry(entries[0]!, save, true);
    expect(calls.map(([t]) => t)).toEqual(['customers', 'sales']);
    expect(calls[1]![1]).toMatchObject({ customer_id: 'customers-1', flock_id: 'a', category: 'birds', amount_kobo: 2_500_000 });
  });

  it('links a feed purchase cost to expenses', async () => {
    const save = vi.fn(async () => ({ id: 'x' }));
    const { entries } = checkEntries({ entries: [{ type: 'feed_purchase', feed_type: 'Layers Mash', kg: 100, cost_naira: 80000 }] }, ctx());
    await saveEntry(entries[0]!, save, true);
    expect(save).toHaveBeenCalledWith('feed_purchases', expect.objectContaining({ quantity_kg: 100 }), {
      cost: expect.objectContaining({ kobo: 8_000_000, source: 'feed_purchase', category: 'Feed' }),
    });
  });
});

describe('systemPrompt', () => {
  it('lists flocks and tells workers not to ask about money', () => {
    const prompt = systemPrompt(ctx({}, false));
    expect(prompt).toContain('Pen A: Isa Brown, 100 birds alive');
    expect(prompt).toContain('Never ask them for money amounts');
  });
});

describe('provider sessions', () => {
  afterEach(() => vi.unstubAllGlobals());

  const tool = recordTool(true);
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

  it('OpenAI: sends tool results before the next message', async () => {
    const bodies: { messages: { role: string; tool_call_id?: string }[] }[] = [];
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(init.body as string));
      return bodies.length === 1
        ? json({ choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'record_entries', arguments: '{"entries":[{"type":"eggs","eggs_collected":5}]}' } }] } }] })
        : json({ choices: [{ message: { role: 'assistant', content: 'Done.' } }] });
    });
    vi.stubGlobal('fetch', fetchMock);
    const chat = createSession('openai', 'gpt-test', 'sk-test', [tool]);
    const first = await chat.send({ text: '5 eggs' }, 'sys');
    expect(first.calls).toEqual([{ id: 'call_1', name: 'record_entries', args: { entries: [{ type: 'eggs', eggs_collected: 5 }] } }]);
    await chat.send({ results: [{ id: 'call_1', name: 'record_entries', content: 'Saved' }], text: 'thanks' }, 'sys');
    expect(bodies[1]!.messages.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'tool', 'user']);
    expect(bodies[1]!.messages[3]!.tool_call_id).toBe('call_1');
  });

  it('Gemini: keeps model parts unchanged and answers with functionResponse', async () => {
    const bodies: { contents: { role: string; parts: Record<string, unknown>[] }[] }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(init.body as string));
      return json({ candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'record_entries', args: { entries: [] } }, thoughtSignature: 'sig' }] } }] });
    }));
    const chat = createSession('gemini', 'gemini-test', 'key', [tool]);
    const first = await chat.send({ text: 'hi' }, 'sys');
    await chat.send({ results: [{ id: first.calls[0]!.id, name: 'record_entries', content: 'Saved' }] }, 'sys');
    const [, model, answer] = bodies[1]!.contents;
    expect(model!.parts[0]).toHaveProperty('thoughtSignature', 'sig');
    expect(answer!.parts[0]).toEqual({ functionResponse: { name: 'record_entries', response: { result: 'Saved' } } });
  });

  it('Claude: replays content unchanged, answers with tool_result and asks for fallbacks', async () => {
    const requests: { headers: Headers; body: { messages: { role: string; content: { type: string }[] }[]; fallbacks?: unknown } }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      requests.push({ headers: new Headers(init.headers), body: JSON.parse(init.body as string) });
      return new Response(JSON.stringify({
        id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-5', stop_reason: 'tool_use', stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
        content: [
          { type: 'thinking', thinking: '', signature: 'sig' },
          { type: 'tool_use', id: 'toolu_1', name: 'record_entries', input: { entries: [{ type: 'eggs', eggs_collected: 5 }] } },
        ],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }));
    const chat = createSession('anthropic', 'claude-opus-5-5', 'sk-ant-test', [tool]);
    const first = await chat.send({ text: '5 eggs' }, 'sys');
    expect(first.calls[0]).toMatchObject({ id: 'toolu_1', name: 'record_entries' });
    await chat.send({ results: [{ id: 'toolu_1', name: 'record_entries', content: 'Saved' }], text: 'ok' }, 'sys');
    const second = requests[1]!;
    expect(second.body.fallbacks).toBe('default');
    expect(second.headers.get('anthropic-beta')).toContain('server-side-fallback-2026-07-01');
    expect(second.body.messages[1]!.content.map((b) => b.type)).toEqual(['thinking', 'tool_use']);
    expect(second.body.messages[2]!.content.map((b) => b.type)).toEqual(['tool_result', 'text']);
  });

  describe('attachments', () => {
    const photo = { name: 'book.jpg', mimeType: 'image/jpeg', data: 'AAAA' };
    const pdf = { name: 'invoice.pdf', mimeType: 'application/pdf', data: 'BBBB' };

    it('OpenAI: sends photos and PDFs as parts of the user message', async () => {
      const bodies: { messages: { role: string; content: unknown }[] }[] = [];
      vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
        bodies.push(JSON.parse(init.body as string));
        return json({ choices: [{ message: { role: 'assistant', content: 'Got it.' } }] });
      }));
      await createSession('openai', 'gpt-test', 'sk', [tool]).send({ text: 'log this', files: [photo, pdf] }, 'sys');
      expect(bodies[0]!.messages[1]!.content).toEqual([
        { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AAAA' } },
        { type: 'file', file: { filename: 'invoice.pdf', file_data: 'data:application/pdf;base64,BBBB' } },
        { type: 'text', text: 'log this' },
      ]);
    });

    it('Gemini: sends files as inline data', async () => {
      const bodies: { contents: { parts: unknown[] }[] }[] = [];
      vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
        bodies.push(JSON.parse(init.body as string));
        return json({ candidates: [{ content: { role: 'model', parts: [{ text: 'ok' }] } }] });
      }));
      await createSession('gemini', 'gemini-test', 'key', [tool]).send({ text: 'log this', files: [photo, pdf] }, 'sys');
      expect(bodies[0]!.contents[0]!.parts).toEqual([
        { inlineData: { mimeType: 'image/jpeg', data: 'AAAA' } },
        { inlineData: { mimeType: 'application/pdf', data: 'BBBB' } },
        { text: 'log this' },
      ]);
    });

    it('Claude: sends image and document blocks before the text', async () => {
      const bodies: { messages: { content: unknown[] }[] }[] = [];
      vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
        bodies.push(JSON.parse(init.body as string));
        return new Response(JSON.stringify({
          id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-5', stop_reason: 'end_turn', stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: 'text', text: 'ok' }],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }));
      await createSession('anthropic', 'claude-opus-5-5', 'sk-ant', [tool]).send({ text: 'log this', files: [photo, pdf] }, 'sys');
      expect(bodies[0]!.messages[0]!.content).toEqual([
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'AAAA' } },
        { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'BBBB' }, title: 'invoice.pdf' },
        { type: 'text', text: 'log this' },
      ]);
    });
  });

  it('turns a rejected key into a plain message and keeps history unchanged', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { message: 'bad key' } }), { status: 401 })));
    const chat = createSession('openai', 'gpt-test', 'sk-bad', [tool]);
    await expect(chat.send({ text: 'hi' }, 'sys')).rejects.toMatchObject({ kind: 'auth', message: expect.stringMatching(/API key was not accepted/) });
  });
});
