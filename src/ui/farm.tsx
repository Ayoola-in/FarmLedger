import { useLiveQuery } from 'dexie-react-hooks';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, type ReactNode } from 'react';
import { db, loadRecords } from '../data/db';
import { useSession, type Workspace } from '../data/session';
import { newId, remove, save, saveAll, stamp, type Draft, type SaveOptions } from '../data/repo';
import { replayPendingWrites, SAVE_TIMEOUT_MS, stashWrite, StorageStuckError, withWatchdog } from '../data/stuck';
import { nudgeSync } from '../data/syncController';
import { today as farmToday } from '../domain/dates';
import type { Base, FarmRecords, SyncTable } from '../domain/types';
import { useToast } from './kit';

interface FarmValue {
  workspace: Workspace;
  records: FarmRecords;
  today: string;
  /** Owners and managers. Decides what to show; the server enforces it regardless. */
  canManage: boolean;
  isOwner: boolean;
  /** Whether this person may edit a given record under the worker 24-hour rule. */
  canEdit(row: Base): boolean;
  save<T extends SyncTable>(table: T, draft: Draft<T>, options?: SaveOptions): Promise<FarmRecords[T][number]>;
  saveAll(records: Partial<FarmRecords>): Promise<number>;
  /** Deletes a record and offers Undo. */
  remove(table: SyncTable, id: string, label: string): Promise<void>;
}

const FarmContext = createContext<FarmValue | null>(null);

export function useFarm(): FarmValue {
  const value = useContext(FarmContext);
  if (!value) throw new Error('useFarm must be used inside FarmProvider');
  return value;
}

const DAY_MS = 86_400_000;

/** Reloads shortly after the last stuck save, so a burst of saves all get kept first. */
let reloadTimer: ReturnType<typeof setTimeout> | undefined;
function reloadSoon(): void {
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(() => location.reload(), 1_500);
}

/** A tiny write to see whether the phone's storage is answering. */
const probeStorage = () => withWatchdog(db.meta.put({ key: 'storage-check', value: Date.now() }), 3_000);

export function FarmProvider({ children, fallback }: { children: ReactNode; fallback: ReactNode }) {
  const session = useSession();
  const toast = useToast();
  const workspace = session.workspace as Workspace;
  const canManage = workspace.member.role !== 'worker';
  const records = useLiveQuery(async () => {
    const loaded = await loadRecords(db);
    if (canManage) return loaded;
    // Workers can't read sales, so counts use the server's money-free copy.
    const sales: FarmRecords['sales'] = loaded.bird_sales.map((b) => ({
      ...b, category: 'birds', description: null, amount_kobo: 0, customer_id: null,
    }));
    return { ...loaded, sales };
  }, [canManage]);

  const context = session.writeContext;
  /** Set once a write has hung, so later saves go straight to the reload path. */
  const stuck = useRef(false);

  const keepForReload = useCallback((table: SyncTable, draft: Draft<SyncTable> & { id: string }, options?: SaveOptions) => {
    stuck.current = true;
    stashWrite({ farmId: workspace.farm.id, table, draft: draft as unknown as Record<string, unknown> & { id: string }, options });
    reloadSoon();
  }, [workspace.farm.id]);

  const saveRecord = useCallback<FarmValue['save']>(async (table, draft, options) => {
    for (const key of ['date', 'acquired_on'] as const) {
      const value = (draft as Record<string, unknown>)[key];
      if (value === undefined) continue;
      if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error('Please choose a date.');
      if (value > farmToday(workspace.farm.time_zone)) throw new Error('The date can’t be in the future.');
    }
    // A fixed ID makes finishing this save after a reload safe to repeat.
    const withId = { ...draft, id: draft.id ?? newId() };
    const ctx = context();
    if (!stuck.current) {
      try {
        const row = await withWatchdog(save(ctx, table, withId, options), SAVE_TIMEOUT_MS);
        nudgeSync();
        return row;
      } catch (error) {
        if (!(error instanceof StorageStuckError)) throw error;
        toast.show('Your phone’s storage stopped responding. Reloading to finish saving…');
      }
    }
    keepForReload(table, withId as Draft<SyncTable> & { id: string }, options);
    // What the record will be once saved, so the form and the assistant carry on as normal.
    return stamp(ctx, withId);
  }, [context, workspace.farm.time_zone, keepForReload, toast]);

  // Finishes saves kept from before a reload.
  useEffect(() => {
    void (async () => {
      try {
        const done = await withWatchdog(replayPendingWrites(context()), SAVE_TIMEOUT_MS * 2);
        if (done > 0) {
          nudgeSync();
          toast.show(done === 1 ? 'Finished saving your entry' : `Finished saving ${done} entries`);
        }
      } catch (error) {
        if (error instanceof StorageStuckError) reloadSoon();
      }
    })();
  }, [context, toast]);

  // Coming back from the background is when phones leave storage stuck, so check then.
  useEffect(() => {
    const check = () => {
      if (document.visibilityState !== 'visible' || stuck.current) return;
      probeStorage().catch((error: unknown) => {
        if (!(error instanceof StorageStuckError)) return;
        stuck.current = true;
        // Reload now unless a form is open; a save from that form takes the reload path itself.
        if (!document.querySelector('dialog[open]')) location.reload();
      });
    };
    document.addEventListener('visibilitychange', check);
    window.addEventListener('pageshow', check);
    return () => {
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('pageshow', check);
    };
  }, []);

  const saveMany = useCallback<FarmValue['saveAll']>(async (rows) => {
    const count = await saveAll(context(), rows);
    nudgeSync();
    return count;
  }, [context]);

  const removeRecord = useCallback<FarmValue['remove']>(async (table, id, label) => {
    let undo: () => Promise<void>;
    try {
      undo = await withWatchdog(remove(context(), table, id), SAVE_TIMEOUT_MS);
    } catch (error) {
      if (!(error instanceof StorageStuckError)) throw error;
      toast.show('Your phone’s storage stopped responding, so that wasn’t deleted. Reload and try again.', { tone: 'bad', action: { label: 'Reload', run: () => location.reload() } });
      return;
    }
    nudgeSync();
    toast.show(`${label} deleted`, {
      action: {
        label: 'Undo',
        run: () => void undo().then(() => { nudgeSync(); }),
      },
    });
  }, [context, toast]);

  const value = useMemo<FarmValue | null>(() => {
    if (!records) return null;
    return {
      workspace,
      records,
      today: farmToday(workspace.farm.time_zone),
      canManage,
      isOwner: workspace.member.role === 'owner',
      canEdit: (row) =>
        canManage ||
        (row.created_by === workspace.userId && Date.now() - new Date(row.created_at).getTime() < DAY_MS),
      save: saveRecord,
      saveAll: saveMany,
      remove: removeRecord,
    };
  }, [records, workspace, canManage, saveRecord, saveMany, removeRecord]);

  if (!value) return <>{fallback}</>;
  return <FarmContext.Provider value={value}>{children}</FarmContext.Provider>;
}
