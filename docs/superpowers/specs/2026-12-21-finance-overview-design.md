# Finance in one place, with list and card views

Approved in conversation, 2026-12-21.

**Why:** open Finance and see at once whether the farm makes money and where it goes, with full details of each record.

**What people get**
- One period for the whole Finance page, starting on All time: total sales, total expenses, overall profit, owed, and every list.
- Where the money went: Feed, Health, Labour and Other always listed, plus any other category, with total and share. Tapping one shows only those expenses.
- List or card view for expenses, sales, feed purchases and treatments. One choice, remembered on the device.
- Costs that belong to a feed purchase, treatment or flock open that record to edit.
- Feed and Health show what each record cost and the total spent. Workers never see money.
- The picture in shared links points at the live site.

**Rules:** overall profit is all sales less everything spent, birds and stored feed included. Works offline, no database change.

**Approaches:** improve Finance (chosen); a separate money dashboard (two places to check); extend Reports (it is for printed statements).

**Plan**
1. `expenseBreakdown(expenses, from, to)` and `categoryKey(category)` in `src/domain/metrics.ts`, replacing `spendingTotals`; tested.
2. `src/ui/records.tsx`: `useRecordView()`, `ViewToggle`, `RecordCards`, `RecordCard`.
3. Finance, then Feed and Health.
4. Browser tests, screenshots, merge, confirm live.
