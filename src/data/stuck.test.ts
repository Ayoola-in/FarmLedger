import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { openDb, type FarmDb } from './db';
import type { WriteContext } from './repo';
import { pendingWrites, replayPendingWrites, stashWrite, StorageStuckError, withWatchdog } from './stuck';

class MemoryStorage {
  data = new Map<string, string>();
  getItem(k: string) { return this.data.get(k) ?? null; }
  setItem(k: string, v: string) { this.data.set(k, v); }
  removeItem(k: string) { this.data.delete(k); }
}

let store: FarmDb;
let storage: MemoryStorage;
const ctx = (): WriteContext => ({ farmId: 'farm-1', userId: null, queue: false, store });

beforeEach(async () => {
  store = openDb(`stuck-${Math.random()}`);
  storage = new MemoryStorage();
});

describe('withWatchdog', () => {
  it('passes through work that finishes in time', async () => {
    await expect(withWatchdog(Promise.resolve(5), 50)).resolves.toBe(5);
  });

  it('gives up on work that never finishes', async () => {
    await expect(withWatchdog(new Promise(() => undefined), 20)).rejects.toBeInstanceOf(StorageStuckError);
  });
});

describe('stashed writes', () => {
  const egg = { id: 'egg-1', date: '2026-12-11', flock_id: 'f1', collected: 120, broken: 2, dirty: 0 };

  it('are kept in order and replayed into the database after a reload', async () => {
    stashWrite({ farmId: 'farm-1', table: 'egg_logs', draft: egg }, storage);
    stashWrite({ farmId: 'farm-1', table: 'mortality_logs', draft: { id: 'm-1', date: '2026-12-11', flock_id: 'f1', quantity: 2, cause: null } }, storage);
    expect(pendingWrites(storage).map((w) => w.table)).toEqual(['egg_logs', 'mortality_logs']);

    const done = await replayPendingWrites(ctx(), storage);
    expect(done).toBe(2);
    expect(await store.egg_logs.get('egg-1')).toMatchObject({ collected: 120, farm_id: 'farm-1' });
    expect(await store.mortality_logs.get('m-1')).toMatchObject({ quantity: 2 });
    expect(pendingWrites(storage)).toEqual([]);
  });

  it('never makes a duplicate when a write already landed before the reload', async () => {
    stashWrite({ farmId: 'farm-1', table: 'egg_logs', draft: egg }, storage);
    await replayPendingWrites(ctx(), storage);
    stashWrite({ farmId: 'farm-1', table: 'egg_logs', draft: egg }, storage);
    await replayPendingWrites(ctx(), storage);
    expect(await store.egg_logs.count()).toBe(1);
  });

  it('keeps writes for another farm aside instead of saving them here', async () => {
    stashWrite({ farmId: 'other-farm', table: 'egg_logs', draft: egg }, storage);
    expect(await replayPendingWrites(ctx(), storage)).toBe(0);
    expect(await store.egg_logs.count()).toBe(0);
    expect(pendingWrites(storage)).toHaveLength(1);
  });

  it('replays a linked cost too', async () => {
    stashWrite({
      farmId: 'farm-1', table: 'feed_purchases',
      draft: { id: 'fp-1', date: '2026-12-11', feed_type: 'Layers Mash', supplier: null, quantity_kg: 50 },
      options: { cost: { kobo: 4_000_000, date: '2026-12-11', category: 'Feed', description: '50 kg', source: 'feed_purchase' } },
    }, storage);
    await replayPendingWrites(ctx(), storage);
    const expenses = await store.expenses.toArray();
    expect(expenses).toHaveLength(1);
    expect(expenses[0]).toMatchObject({ amount_kobo: 4_000_000, source_id: 'fp-1' });
  });
});
