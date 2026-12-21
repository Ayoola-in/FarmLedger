import { useMemo } from 'react';
import { startOfMonth } from '../domain/dates';
import { categoryKey, expenseBreakdown } from '../domain/metrics';
import { formatMoney } from '../domain/money';
import { useFarm } from './farm';
import { Tile } from './kit';

/** Total and this month's spending on one category, matching Finance. Nothing for workers, who never see money. */
export function SpendTiles({ category }: { category: 'Feed' | 'Health' }) {
  const { records, today, canManage } = useFarm();
  const [all, month] = useMemo(() => {
    const spent = (from: string, to: string) => expenseBreakdown(records.expenses, from, to).find((g) => g.key === categoryKey(category))?.kobo ?? 0;
    return [spent('0000-01-01', '9999-12-31'), spent(startOfMonth(today), today)];
  }, [records.expenses, today, category]);
  if (!canManage) return null;
  const name = category.toLowerCase();
  return (
    <section className="grid-tiles" aria-label={`${category} spending`}>
      <Tile label={`Total spent on ${name}`} value={formatMoney(all)} />
      <Tile label={`Spent on ${name} this month`} value={formatMoney(month)} />
    </section>
  );
}
