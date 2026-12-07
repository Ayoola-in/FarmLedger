// The WhatsApp migration on real Postgres (PGlite): linking a phone, what the
// webhook can read and save, and what everyone else can't.
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { beforeAll, describe, expect, it } from 'vitest';

const OWNER = '00000000-0000-4000-8000-00000000000a';
const WORKER = '00000000-0000-4000-8000-00000000000c';
const OTHER_OWNER = '00000000-0000-4000-8000-00000000000d';
const PHONE = '2348011111111';
const WORKER_PHONE = '2348022222222';
const FLOCK = '20000000-0000-4000-8000-000000000001';
const OTHER_FLOCK = '20000000-0000-4000-8000-000000000002';
const uuid = (n: number) => `30000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

let pg: PGlite;
let farm: string;
let otherFarm: string;

async function as<T = Record<string, unknown>>(role: string, user: string | null, sql: string, params: unknown[] = []): Promise<T[]> {
  await pg.exec(`begin; set local role ${role}; select set_config('request.jwt.claim.sub', '${user ?? ''}', true);`);
  try {
    const result = await pg.query<T>(sql, params);
    await pg.exec('commit');
    return result.rows;
  } catch (error) {
    await pg.exec('rollback');
    throw error;
  }
}
const user = <T = Record<string, unknown>>(id: string, sql: string, params: unknown[] = []) => as<T>('authenticated', id, sql, params);
const server = <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => as<T>('service_role', null, sql, params);

async function link(member: string, phone: string) {
  const code = (await user<{ c: string }>(member, 'select create_whatsapp_code() as c'))[0]!.c;
  return (await server<{ f: string | null }>('select whatsapp_link_phone($1, $2) as f', [code, phone]))[0]!.f;
}

beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(`
    create schema auth;
    create table auth.users (id uuid primary key);
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin bypassrls;
    grant usage on schema public, auth to authenticated, anon, service_role;
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant execute on function auth.uid() to authenticated, anon, service_role;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    insert into auth.users values ('${OWNER}'), ('${WORKER}'), ('${OTHER_OWNER}');
  `);
  await pg.exec(readFileSync('supabase/migrations/20261105000000_init.sql', 'utf8'));
  await pg.exec(readFileSync('supabase/migrations/20261207000000_whatsapp.sql', 'utf8'));
  farm = (await user<{ id: string }>(OWNER, `select create_farm('Green Acres', 'Ada') as id`))[0]!.id;
  otherFarm = (await user<{ id: string }>(OTHER_OWNER, `select create_farm('Other Farm', 'Bola') as id`))[0]!.id;
  const token = (await user<{ t: string }>(OWNER, `select create_invite('worker') as t`))[0]!.t;
  await user(WORKER, 'select accept_invite($1, $2)', [token, 'Wale']);
  await user(OWNER, `insert into flocks (id, farm_id, name, acquired_on, quantity) values ($1, $2, 'Batch A', '2026-01-01', 500)`, [FLOCK, farm]);
  await user(OTHER_OWNER, `insert into flocks (id, farm_id, name, acquired_on, quantity) values ($1, $2, 'Theirs', '2026-01-01', 500)`, [OTHER_FLOCK, otherFarm]);
  await user(OWNER, `insert into feed_purchases (id, farm_id, date, feed_type, quantity_kg) values ($1, $2, '2026-01-01', 'Layers Mash', 1000)`, [uuid(1), farm]);
});

describe('linking a phone', () => {
  it('links the sending phone with a fresh code, and the code works once', async () => {
    const code = (await user<{ c: string }>(OWNER, 'select create_whatsapp_code() as c'))[0]!.c;
    expect(code).toMatch(/^\d{6}$/);
    expect((await server<{ f: string }>('select whatsapp_link_phone($1, $2) as f', [code, PHONE]))[0]!.f).toBe('Green Acres');
    expect((await server<{ f: string | null }>('select whatsapp_link_phone($1, $2) as f', [code, '2348099999999']))[0]!.f).toBeNull();
    const mine = await user<{ phone: string }>(OWNER, 'select phone from whatsapp_links');
    expect(mine).toEqual([{ phone: PHONE }]);
  });

  it('rejects wrong and expired codes', async () => {
    expect((await server<{ f: string | null }>('select whatsapp_link_phone($1, $2) as f', ['000000', '2348000000000']))[0]!.f).toBeNull();
    const code = (await user<{ c: string }>(WORKER, 'select create_whatsapp_code() as c'))[0]!.c;
    await pg.exec(`update whatsapp_links set code_expires_at = now() - interval '1 minute' where code_expires_at is not null`);
    expect((await server<{ f: string | null }>('select whatsapp_link_phone($1, $2) as f', [code, WORKER_PHONE]))[0]!.f).toBeNull();
  });

  it('keeps each person’s number private from the rest of the farm and from the app', async () => {
    expect(await link(WORKER, WORKER_PHONE)).toBe('Green Acres');
    expect(await user(WORKER, 'select phone from whatsapp_links')).toEqual([{ phone: WORKER_PHONE }]);
    expect(await user(OTHER_OWNER, 'select phone from whatsapp_links')).toEqual([]);
    await expect(user(OWNER, 'select code_hash from whatsapp_links')).rejects.toThrow(/permission denied/);
    await expect(user(OWNER, 'select * from whatsapp_sessions')).rejects.toThrow(/permission denied/);
  });

  it('lets only the server use the webhook functions', async () => {
    for (const sql of [
      `select whatsapp_context('${PHONE}')`,
      `select whatsapp_save('${PHONE}', '[]'::jsonb)`,
      `select whatsapp_link_phone('123456', '${PHONE}')`,
      `select whatsapp_first_seen('x')`,
      `select whatsapp_put_session('${PHONE}', '{}'::jsonb)`,
    ]) {
      await expect(user(OWNER, sql), sql).rejects.toThrow(/permission denied/);
      await expect(as('anon', null, sql), sql).rejects.toThrow(/permission denied/);
    }
  });

  it('moves a phone to whoever links it last', async () => {
    await link(OWNER, '2348033333333');
    await link(WORKER, '2348033333333');
    expect(await user(OWNER, 'select phone from whatsapp_links')).toEqual([{ phone: null }]);
    await link(OWNER, PHONE);
    await link(WORKER, WORKER_PHONE);
  });

  it('unlinks on request', async () => {
    await link(OTHER_OWNER, '2348044444444');
    await user(OTHER_OWNER, 'select unlink_whatsapp()');
    expect(await server(`select whatsapp_context('2348044444444') as c`)).toEqual([{ c: null }]);
  });
});

describe('the webhook', () => {
  it('reads the person, farm, active flocks and feed types for a linked phone only', async () => {
    const ctx = (await server<{ c: Record<string, unknown> }>('select whatsapp_context($1) as c', [WORKER_PHONE]))[0]!.c;
    expect(ctx).toMatchObject({
      name: 'Wale', role: 'worker', farm: { name: 'Green Acres', crateSize: 30 },
      flocks: [{ id: FLOCK, name: 'Batch A', feedType: null, eggsToday: 0 }],
      feedTypes: ['Layers Mash'],
    });
    expect(ctx.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect((await server('select whatsapp_context($1) as c', ['2348000000000']))[0]).toEqual({ c: null });
  });

  it('saves records as the linked person, once, however often it is retried', async () => {
    const entries = [
      { kind: 'eggs', id: uuid(10), flockId: FLOCK, date: '2026-12-07', collected: 450, broken: 6 },
      { kind: 'deaths', id: uuid(11), flockId: FLOCK, date: '2026-12-07', quantity: 2 },
      { kind: 'feed', id: uuid(12), flockId: FLOCK, date: '2026-12-07', feedType: 'Layers Mash', kg: 55.5 },
    ];
    expect((await server<{ n: number }>('select whatsapp_save($1, $2) as n', [WORKER_PHONE, JSON.stringify(entries)]))[0]!.n).toBe(3);
    expect((await server<{ n: number }>('select whatsapp_save($1, $2) as n', [WORKER_PHONE, JSON.stringify(entries)]))[0]!.n).toBe(0);
    const eggs = await user<{ collected: number; broken: number; created_by: string; seq: string }>(OWNER, 'select collected, broken, created_by, seq from egg_logs where id = $1', [uuid(10)]);
    expect(eggs[0]).toMatchObject({ collected: 450, broken: 6, created_by: WORKER });
    expect(Number(eggs[0]!.seq)).toBeGreaterThan(0);
    // The worker can still correct it in the app, as with any record they made today.
    await user(WORKER, 'update egg_logs set collected = 460 where id = $1', [uuid(10)]);
    const ctx = (await server<{ c: { flocks: { feedType: string; eggsToday: number }[] } }>('select whatsapp_context($1) as c', [WORKER_PHONE]))[0]!.c;
    expect(ctx.flocks[0]?.feedType).toBe('Layers Mash');
  });

  it('refuses another farm’s flock, an unlinked phone and impossible numbers', async () => {
    const save = (phone: string, entry: object) => server('select whatsapp_save($1, $2)', [phone, JSON.stringify([entry])]);
    await expect(save(PHONE, { kind: 'eggs', id: uuid(20), flockId: OTHER_FLOCK, date: '2026-12-07', collected: 5 })).rejects.toThrow(/flock not found/);
    await expect(save('2348000000000', { kind: 'eggs', id: uuid(21), flockId: FLOCK, date: '2026-12-07', collected: 5 })).rejects.toThrow(/not linked/);
    await expect(save(PHONE, { kind: 'eggs', id: uuid(22), flockId: FLOCK, date: '2026-12-07', collected: 5, broken: 9 })).rejects.toThrow(/check constraint/);
    // Nothing from a failed save is kept.
    expect(await user(OWNER, 'select id from egg_logs where id = any($1)', [[uuid(20), uuid(21), uuid(22)]])).toEqual([]);
  });

  it('notices repeated deliveries and keeps sessions', async () => {
    expect((await server<{ n: boolean }>(`select whatsapp_first_seen('wamid.1') as n`))[0]!.n).toBe(true);
    expect((await server<{ n: boolean }>(`select whatsapp_first_seen('wamid.1') as n`))[0]!.n).toBe(false);
    await server('select whatsapp_put_session($1, $2)', [PHONE, JSON.stringify({ step: 'menu' })]);
    expect((await server('select whatsapp_get_session($1) as s', [PHONE]))[0]).toEqual({ s: { step: 'menu' } });
    await server('select whatsapp_put_session($1, null)', [PHONE]);
    expect((await server('select whatsapp_get_session($1) as s', [PHONE]))[0]).toEqual({ s: null });
  });
});
