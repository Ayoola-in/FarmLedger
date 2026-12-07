import { createHmac } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Context, Entry, State } from './conversation.ts';
import { handle, toWhatsApp, validSignature, type Deps, type WhatsAppMessage } from './webhook.ts';

const SECRET = 'app-secret';
const PHONE = '2348011111111';
const ctx: Context = {
  name: 'Wale', farm: { name: 'Green Acres', crateSize: 30 }, today: '2026-12-07',
  flocks: [{ id: 'a', name: 'Batch A', feedType: 'Layers Mash', eggsToday: 0 }], feedTypes: ['Layers Mash'],
};

let sent: WhatsAppMessage[];
let saved: Entry[][];
let sessions: Map<string, State>;
let seen: Set<string>;
let linked: Set<string>;
let failSave: boolean;
let deps: Deps;

beforeEach(() => {
  sent = []; saved = []; sessions = new Map(); seen = new Set(); linked = new Set([PHONE]); failSave = false;
  let n = 0;
  deps = {
    verifyToken: 'verify-me',
    appSecret: SECRET,
    firstSeen: async (id) => (seen.has(id) ? false : (seen.add(id), true)),
    linkPhone: async (code, phone) => (code === '123456' ? (linked.add(phone), 'Green Acres') : null),
    context: async (phone) => (linked.has(phone) ? ctx : null),
    getSession: async (phone) => sessions.get(phone) ?? null,
    putSession: async (phone, state) => { if (state) sessions.set(phone, state); else sessions.delete(phone); },
    save: async (_phone, entries) => { if (failSave) throw new Error('db down'); saved.push(entries); },
    send: async (message) => { sent.push(message); },
    newId: () => `id${++n}`,
  };
});

let messageCount = 0;
function delivery(from: string, message: Record<string, unknown>, id = `wamid.${++messageCount}`) {
  return JSON.stringify({ entry: [{ changes: [{ value: { messages: [{ from, id, ...message }] } }] }] });
}
function post(body: string, signature = `sha256=${createHmac('sha256', SECRET).update(body).digest('hex')}`) {
  return handle(new Request('https://x/whatsapp', { method: 'POST', body, headers: { 'x-hub-signature-256': signature } }), deps);
}
const say = (from: string, body: string, id?: string) => post(delivery(from, { type: 'text', text: { body } }, id));
const tap = (from: string, choice: string) => post(delivery(from, { type: 'interactive', interactive: { button_reply: { id: choice, title: choice } } }));
const lastText = () => {
  const m = sent.at(-1) as { text?: { body: string }; interactive?: { body: { text: string } } };
  return m.text?.body ?? m.interactive?.body.text;
};

describe('webhook setup and security', () => {
  it('answers Meta’s verification only with the right token', async () => {
    const ok = await handle(new Request('https://x/w?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=42'), deps);
    expect([ok.status, await ok.text()]).toEqual([200, '42']);
    const bad = await handle(new Request('https://x/w?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=42'), deps);
    expect(bad.status).toBe(403);
  });

  it('refuses deliveries without a valid signature, and does nothing with them', async () => {
    const body = delivery(PHONE, { type: 'text', text: { body: 'log' } });
    expect((await post(body, 'sha256=' + '0'.repeat(64))).status).toBe(401);
    expect((await post(body, '')).status).toBe(401);
    expect(sent).toEqual([]);
    expect(await validSignature(body, `sha256=${createHmac('sha256', SECRET).update(body).digest('hex')}`, '')).toBe(false);
  });

  it('handles a repeated delivery once', async () => {
    await say(PHONE, 'hi', 'wamid.same');
    await say(PHONE, 'hi', 'wamid.same');
    expect(sent).toHaveLength(1);
  });
});

describe('conversations', () => {
  it('links a new number with a code, and tells unlinked numbers how to connect', async () => {
    const stranger = '2348099999999';
    await say(stranger, 'log');
    expect(lastText()).toMatch(/isn’t connected to a FarmLedger farm/);
    await say(stranger, 'LINK 000000');
    expect(lastText()).toMatch(/That code didn’t work/);
    await say(stranger, ' link 123456 ');
    expect(lastText()).toMatch(/^This number is now connected to Green Acres\./);
    await say(stranger, 'hi');
    expect(lastText()).toBe('Hi Wale. Ready to log today’s records for Green Acres?');
  });

  it('runs a full log and saves it', async () => {
    await say(PHONE, 'log');
    await say(PHONE, '300');
    await tap(PHONE, 'none');
    await tap(PHONE, 'none');
    await say(PHONE, '40');
    expect(lastText()).toMatch(/^Here’s what I’ll save/);
    await tap(PHONE, 'save');
    expect(saved).toEqual([[
      { kind: 'eggs', id: 'id1', flockId: 'a', date: '2026-12-07', collected: 300, broken: 0 },
      { kind: 'feed', id: 'id2', flockId: 'a', date: '2026-12-07', feedType: 'Layers Mash', kg: 40 },
    ]]);
    expect(sessions.has(PHONE)).toBe(false);
    expect(lastText()).toMatch(/^Saved/);
  });

  it('keeps the summary if saving fails, so Save can be tapped again with the same records', async () => {
    for (const step of ['log', '300', 'none', 'none', '40']) await (['none'].includes(step) ? tap(PHONE, step) : say(PHONE, step));
    failSave = true;
    await tap(PHONE, 'save');
    expect(lastText()).toBe('Sorry, that didn’t save. Please tap Save to try again.');
    expect(sessions.get(PHONE)?.step).toBe('confirm');
    failSave = false;
    await tap(PHONE, 'save');
    expect(saved[0]?.map((e) => e.id)).toEqual(['id1', 'id2']);
  });

  it('asks for typed messages when sent a photo or voice note', async () => {
    await post(delivery(PHONE, { type: 'audio', audio: { id: 'x' } }));
    expect(lastText()).toBe('I can only read typed messages for now. Send *log* to record today’s work.');
  });
});

describe('toWhatsApp', () => {
  it('builds text, button and list messages within WhatsApp’s limits', () => {
    expect(toWhatsApp('1', { text: 'hello' })).toMatchObject({ type: 'text', to: '1', text: { body: 'hello' } });
    const buttons = toWhatsApp('1', { text: 'q', buttons: [{ id: 'a', title: 'A very long button title here' }, { id: 'b', title: 'B' }, { id: 'c', title: 'C' }, { id: 'd', title: 'D' }] });
    expect(buttons).toMatchObject({ type: 'interactive', interactive: { type: 'button' } });
    const action = (buttons.interactive as { action: { buttons: { reply: { title: string } }[] } }).action;
    expect(action.buttons).toHaveLength(3);
    expect(action.buttons[0]?.reply.title).toHaveLength(20);
    const list = toWhatsApp('1', { text: 'q', list: { button: 'Choose feed', rows: [{ id: 'feed:0', title: 'Layers Mash' }] } });
    expect(list).toMatchObject({ interactive: { type: 'list', action: { button: 'Choose feed', sections: [{ rows: [{ id: 'feed:0' }] }] } } });
  });
});
