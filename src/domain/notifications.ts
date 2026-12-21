// What the bell shows: the farm's alerts, plus a nudge to log eggs later in the day.
import { computeAlerts, missingEggLogs, type Alert } from './health';
import type { DailyFeed, Day, FarmRecords } from './types';

/** Before this hour most farms haven't collected yet, so a missing egg log isn't news. */
export const EGG_REMINDER_HOUR = 14;

export interface NoticeOptions {
  lowFeedDays: number;
  dailyFeed?: DailyFeed;
  /** Only for people who can see sales (see computeAlerts). */
  eggs?: { crateSize: number };
  /** The farmer's local hour, 0–23. */
  hour: number;
}

export function farmNotices(records: FarmRecords, on: Day, options: NoticeOptions): Alert[] {
  const notices = computeAlerts(records, on, options.lowFeedDays, options.eggs, options.dailyFeed);
  if (options.hour >= EGG_REMINDER_HOUR) {
    for (const flock of missingEggLogs(records, on)) {
      notices.push({ id: `eggs-missing-${flock.id}-${on}`, level: 'info', title: `Eggs not logged today: ${flock.name}`, detail: 'Log today’s collection', link: '/app/eggs' });
    }
  }
  return notices;
}

/**
 * Identifies a notice as the farmer saw it. When a problem gets worse its level
 * or title changes (feed going from low to run out, a dose becoming overdue),
 * so it counts as new again. Figures in the detail change daily and don't.
 */
export const noticeKey = (n: Pick<Alert, 'id' | 'level' | 'title'>): string => `${n.id}|${n.level}|${n.title}`;

export function unseenCount(notices: Alert[], seen: ReadonlySet<string>): number {
  return notices.filter((n) => !seen.has(noticeKey(n))).length;
}
