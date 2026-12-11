// Recovery for a phone browser bug: in an installed app, after time in the
// background, a write to IndexedDB can hang without ever finishing or failing
// (WebKit bugs 315804, 277615, 226547). Dexie can't work around it; a reload
// clears it. So a save that takes too long is kept here, the page reloads,
// and the save is finished on start-up. Records carry a fixed ID, so finishing
// one again after it did land can't create a duplicate.
import type { SyncTable } from '../domain/types';
import { save, type Draft, type SaveOptions, type WriteContext } from './repo';

/** A normal save takes well under a second, even on slow phones. */
export const SAVE_TIMEOUT_MS = 6_000;
const PENDING_KEY = 'farmledger.pending-writes';

export class StorageStuckError extends Error {
  constructor() {
    super('Your phone’s storage stopped responding. FarmLedger is reloading to finish saving. Nothing you entered is lost.');
  }
}

/** Rejects with StorageStuckError if the work hasn't finished in time. */
export function withWatchdog<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new StorageStuckError()), ms);
    work.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error: unknown) => { clearTimeout(timer); reject(error); },
    );
  });
}

export interface PendingWrite {
  farmId: string;
  table: SyncTable;
  /** Always has an id, so replaying it is safe. */
  draft: Record<string, unknown> & { id: string };
  options?: SaveOptions;
}

type KeyValue = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const browserStorage = (): KeyValue | null => (typeof localStorage === 'undefined' ? null : localStorage);

export function pendingWrites(storage: KeyValue | null = browserStorage()): PendingWrite[] {
  try {
    return JSON.parse(storage?.getItem(PENDING_KEY) ?? '[]') as PendingWrite[];
  } catch {
    return [];
  }
}

function setPending(list: PendingWrite[], storage: KeyValue | null): void {
  if (!storage) return;
  if (list.length) storage.setItem(PENDING_KEY, JSON.stringify(list));
  else storage.removeItem(PENDING_KEY);
}

/** localStorage keeps working when IndexedDB is stuck, so the entry survives the reload. */
export function stashWrite(write: PendingWrite, storage: KeyValue | null = browserStorage()): void {
  // A later edit of the same record replaces the earlier one.
  setPending([...pendingWrites(storage).filter((w) => !(w.table === write.table && w.draft.id === write.draft.id)), write], storage);
}

/** Finishes this farm's stashed saves in order. Returns how many were saved. */
export async function replayPendingWrites(ctx: WriteContext, storage: KeyValue | null = browserStorage()): Promise<number> {
  let done = 0;
  for (const write of pendingWrites(storage)) {
    if (write.farmId !== ctx.farmId) continue;
    await save(ctx, write.table, write.draft as unknown as Draft<typeof write.table>, write.options ?? {});
    // Removed one at a time, so a crash part-way leaves only unfinished ones.
    setPending(pendingWrites(storage).filter((w) => w !== write && !(w.table === write.table && w.draft.id === write.draft.id)), storage);
    done += 1;
  }
  return done;
}
