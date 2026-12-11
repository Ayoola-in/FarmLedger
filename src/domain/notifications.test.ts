import { describe, expect, it } from 'vitest';
import { farmNotices, noticeKey, unseenCount } from './notifications';
import type { FarmRecords, Flock } from './types';

const base = { farm_id: 'f', created_by: null, created_at: '', updated_at: '', deleted_at: null };
const flock: Flock = {
  ...base, id: 'a', name: 'House A', breed: '', source: null, house: null, acquired_on: '2026-01-01',
  age_at_acquisition_days: 140, quantity: 100, status: 'active', closed_on: null, notes: null,
};
const empty: FarmRecords = {
  flocks: [], egg_logs: [], mortality_logs: [], feed_purchases: [], feed_usage: [], health_events: [],
  schedule_items: [], customers: [], sales: [], payments: [], expenses: [], bird_sales: [],
};
const buy = { ...base, id: 'p', date: '2026-01-01', feed_type: 'Layers', supplier: null, quantity_kg: 150 };
const use = { ...base, id: 'u', date: '2026-01-10', flock_id: 'a', feed_type: 'Layers', quantity_kg: 140 };

describe('farmNotices', () => {
  it('reminds about missing egg logs only in the afternoon', () => {
    const records = { ...empty, flocks: [flock] };
    expect(farmNotices(records, '2026-01-10', { lowFeedDays: 7, hour: 9 })).toHaveLength(0);
    const afternoon = farmNotices(records, '2026-01-10', { lowFeedDays: 7, hour: 15 });
    expect(afternoon).toHaveLength(1);
    expect(afternoon[0]).toMatchObject({ level: 'info', title: 'Eggs not logged today: House A', link: '/app/eggs' });
  });
  it('drops the reminder once eggs are logged', () => {
    const log = { ...base, id: 'e', date: '2026-01-10', flock_id: 'a', collected: 80, broken: 0, dirty: 0 };
    expect(farmNotices({ ...empty, flocks: [flock], egg_logs: [log] }, '2026-01-10', { lowFeedDays: 7, hour: 15 })).toHaveLength(0);
  });
  it('puts alerts before reminders', () => {
    const notices = farmNotices({ ...empty, flocks: [flock], feed_purchases: [buy], feed_usage: [use] }, '2026-01-10', { lowFeedDays: 7, hour: 15 });
    expect(notices.map((n) => n.level)).toEqual(['warning', 'info']);
  });
});

describe('seen notices', () => {
  it('counts a notice as new again when the problem gets worse', () => {
    const low = farmNotices({ ...empty, feed_purchases: [buy], feed_usage: [use] }, '2026-01-10', { lowFeedDays: 7, hour: 9 });
    const seen = new Set(low.map(noticeKey));
    expect(unseenCount(low, seen)).toBe(0);
    const out = farmNotices({ ...empty, feed_purchases: [{ ...buy, quantity_kg: 140 }], feed_usage: [use] }, '2026-01-10', { lowFeedDays: 7, hour: 9 });
    expect(unseenCount(out, seen)).toBe(1);
  });
});
