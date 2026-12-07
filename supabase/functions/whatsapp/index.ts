// Supabase Edge Function: the WhatsApp Cloud API webhook.
// Deploy with: supabase functions deploy whatsapp --no-verify-jwt
// (Meta can't send a Supabase login, so the function checks Meta's own signature instead.)
//
// Secrets (supabase secrets set ...):
//   WHATSAPP_VERIFY_TOKEN     any long random string, also entered in Meta's webhook settings
//   WHATSAPP_APP_SECRET       Meta app > App settings > Basic > App secret
//   WHATSAPP_ACCESS_TOKEN     a permanent System User token with whatsapp_business_messaging
//   WHATSAPP_PHONE_NUMBER_ID  WhatsApp > API setup > Phone number ID
//   WHATSAPP_API_VERSION      optional, defaults to v23.0
import { createClient } from 'npm:@supabase/supabase-js@2';
import { handle, type WhatsAppMessage } from '../_shared/webhook.ts';
import type { Context, Entry, State } from '../_shared/conversation.ts';

const env = (key: string) => Deno.env.get(key) ?? '';
const db = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } });

async function rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await db.rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as T;
}

async function send(message: WhatsAppMessage): Promise<void> {
  const version = env('WHATSAPP_API_VERSION') || 'v23.0';
  const res = await fetch(`https://graph.facebook.com/${version}/${env('WHATSAPP_PHONE_NUMBER_ID')}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env('WHATSAPP_ACCESS_TOKEN')}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(message),
  });
  if (!res.ok) throw new Error(`WhatsApp send failed: ${res.status} ${await res.text()}`);
}

Deno.serve((req) =>
  handle(req, {
    verifyToken: env('WHATSAPP_VERIFY_TOKEN'),
    appSecret: env('WHATSAPP_APP_SECRET'),
    firstSeen: (id) => rpc<boolean>('whatsapp_first_seen', { message_id: id }),
    linkPhone: (code, phone) => rpc<string | null>('whatsapp_link_phone', { link_code: code, from_phone: phone }),
    context: (phone) => rpc<Context | null>('whatsapp_context', { from_phone: phone }),
    getSession: (phone) => rpc<State | null>('whatsapp_get_session', { from_phone: phone }),
    putSession: (phone, state) => rpc<void>('whatsapp_put_session', { from_phone: phone, new_state: state }),
    save: async (phone, entries: Entry[]) => { await rpc<number>('whatsapp_save', { from_phone: phone, entries }); },
    send,
    newId: () => crypto.randomUUID(),
    log: (message, error) => console.error(message, error),
  }),
);
