// The WhatsApp webhook, with its database and sending passed in, so it runs
// the same in the edge function and in tests.
import { respond, type Context, type Entry, type Input, type Reply, type State } from './conversation.ts';

export interface Deps {
  /** Chosen by us and entered in Meta's webhook settings. */
  verifyToken: string;
  /** The Meta app secret, which signs every delivery. */
  appSecret: string;
  firstSeen(messageId: string): Promise<boolean>;
  linkPhone(code: string, phone: string): Promise<string | null>;
  context(phone: string): Promise<Context | null>;
  getSession(phone: string): Promise<State | null>;
  putSession(phone: string, state: State | null): Promise<void>;
  save(phone: string, entries: Entry[]): Promise<void>;
  send(message: WhatsAppMessage): Promise<void>;
  newId(): string;
  log?(message: string, error?: unknown): void;
}

interface IncomingMessage {
  from: string;
  id: string;
  type: string;
  text?: { body?: string };
  interactive?: { button_reply?: { id?: string }; list_reply?: { id?: string } };
  button?: { payload?: string; text?: string };
}

export type WhatsAppMessage = Record<string, unknown> & { to: string };

const NOT_LINKED = 'This number isn’t connected to a FarmLedger farm yet. In the FarmLedger app, open Settings, then WhatsApp, and tap Connect.';
const LINKED = (farm: string) => `This number is now connected to ${farm}. Send *log* any day to record eggs, deaths and feed.\n\nTip: save this chat so it’s easy to find each evening.`;
const BAD_CODE = 'That code didn’t work. Codes last 15 minutes. Open Settings, then WhatsApp, in the FarmLedger app for a new one.';
const TEXT_ONLY = 'I can only read typed messages for now. Send *log* to record today’s work.';
const SAVE_FAILED = 'Sorry, that didn’t save. Please tap Save to try again.';

export async function handle(req: Request, deps: Deps): Promise<Response> {
  const url = new URL(req.url);
  if (req.method === 'GET') {
    // Meta checks the webhook once when it is set up.
    const ok = url.searchParams.get('hub.mode') === 'subscribe' && deps.verifyToken !== ''
      && url.searchParams.get('hub.verify_token') === deps.verifyToken;
    return ok ? new Response(url.searchParams.get('hub.challenge') ?? '', { status: 200 }) : new Response('Forbidden', { status: 403 });
  }
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });

  const body = await req.text();
  if (!(await validSignature(body, req.headers.get('x-hub-signature-256'), deps.appSecret))) {
    return new Response('Bad signature', { status: 401 });
  }

  let payload: { entry?: { changes?: { value?: { messages?: IncomingMessage[] } }[] }[] };
  try {
    payload = JSON.parse(body);
  } catch {
    return new Response('Bad JSON', { status: 400 });
  }
  const messages = (payload.entry ?? []).flatMap((e) => (e.changes ?? []).flatMap((c) => c.value?.messages ?? []));
  for (const message of messages) {
    try {
      await handleMessage(message, deps);
    } catch (error) {
      // Answer 200 anyway: a failure here would only make Meta resend the
      // same message, which is already marked as seen.
      deps.log?.(`whatsapp: failed on message ${message.id}`, error);
    }
  }
  return new Response('OK', { status: 200 });
}

async function handleMessage(message: IncomingMessage, deps: Deps): Promise<void> {
  if (!message.from || !message.id || !(await deps.firstSeen(message.id))) return;
  const phone = message.from;
  const say = (reply: Reply) => deps.send(toWhatsApp(phone, reply));

  const input = readInput(message);
  if (!input) return say({ text: TEXT_ONLY });

  const code = /^\s*link\s*(\d{6})\s*$/i.exec(input.text ?? '')?.[1];
  if (code) {
    const farm = await deps.linkPhone(code, phone);
    return say({ text: farm ? LINKED(farm) : BAD_CODE });
  }

  const ctx = await deps.context(phone);
  if (!ctx) return say({ text: NOT_LINKED });

  const state = await deps.getSession(phone);
  const outcome = respond(state, input, ctx, deps.newId);
  if (outcome.save && outcome.save.length > 0) {
    try {
      await deps.save(phone, outcome.save);
    } catch (error) {
      deps.log?.('whatsapp: save failed', error);
      return say({ text: SAVE_FAILED });
    }
  }
  await deps.putSession(phone, outcome.state);
  for (const reply of outcome.replies) await say(reply);
}

function readInput(message: IncomingMessage): Input | null {
  switch (message.type) {
    case 'text': return { text: message.text?.body ?? '' };
    case 'interactive': {
      const choice = message.interactive?.button_reply?.id ?? message.interactive?.list_reply?.id;
      return choice ? { choice } : null;
    }
    case 'button': return { text: message.button?.payload ?? message.button?.text ?? '' };
    default: return null;
  }
}

/** The Cloud API message for a reply: plain text, up to three buttons, or a list. */
export function toWhatsApp(to: string, reply: Reply): WhatsAppMessage {
  const base = { messaging_product: 'whatsapp', recipient_type: 'individual', to };
  const body = { text: reply.text.slice(0, 1024) };
  if ('list' in reply) {
    return {
      ...base,
      type: 'interactive',
      interactive: {
        type: 'list',
        body,
        action: {
          button: reply.list.button.slice(0, 20),
          sections: [{ title: 'Options', rows: reply.list.rows.slice(0, 10).map((r) => ({ id: r.id, title: r.title.slice(0, 24) })) }],
        },
      },
    };
  }
  if (reply.buttons && reply.buttons.length > 0) {
    return {
      ...base,
      type: 'interactive',
      interactive: {
        type: 'button',
        body,
        action: { buttons: reply.buttons.slice(0, 3).map((b) => ({ type: 'reply', reply: { id: b.id, title: b.title.slice(0, 20) } })) },
      },
    };
  }
  return { ...base, type: 'text', text: { body: reply.text.slice(0, 4096), preview_url: false } };
}

/** Meta signs each delivery with the app secret: HMAC-SHA256 of the raw body. */
export async function validSignature(body: string, header: string | null, secret: string): Promise<boolean> {
  if (!secret || !header?.startsWith('sha256=')) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body)));
  const expected = Array.from(mac, (b) => b.toString(16).padStart(2, '0')).join('');
  const given = header.slice('sha256='.length).toLowerCase();
  if (given.length !== expected.length) return false;
  // Compare every character, so timing reveals nothing about the signature.
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ given.charCodeAt(i);
  return diff === 0;
}
