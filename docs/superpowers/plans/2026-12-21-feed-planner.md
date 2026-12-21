# Feed Planner Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Steps use checkbox syntax.

**Goal:** Help farmers plan: when to buy feed, quick sums, total spending, and when an egg price pays back what they've put in.
**Architecture:** Pure functions in `src/domain` with tests, thin React on top. The daily feed figure lives on the farm row, written through a manager-only database function.
**Tech Stack:** React, TypeScript, Dexie, Supabase, Vitest, PGlite, Playwright.
**Spec:** `docs/superpowers/specs/2026-12-21-feed-planner-design.md`

## Global Constraints
- Offline, no new dependencies. Money is whole kobo. Records and costs never change because of an estimate.
- An app talking to a server without the migration keeps syncing; only saving the daily figure fails, with a clear message.

## Review Focus
- Feed logged weekly in one entry: not counted twice by the estimate (Task 1).
- Feed bought after the estimate reached zero: the new delivery starts full (Task 1).
- Daily figure set on a farm with old purchases and no logs: counting starts from the day it was set (Task 1).
- Feed eaten but not logged: planner still charges for it when a daily figure is set (Task 4).
- Tiny weekly profit, zero crates or emptied fields: no NaN, Infinity or invalid date (Task 4).

### Task 1: Feed countdown and warnings
**Files:** `src/domain/types.ts`, `metrics.ts`, `health.ts`, `notifications.ts` and their tests.
**Produces:** `DailyFeed = Record<string, { kg: number; since: Day }>`, `Farm.daily_feed?: DailyFeed`;
`feedStock(purchases, usage, endDay, daily?: DailyFeed)` adding `estimatedKg`, `estimated`, `planned`, `runsOutOn`, `buyBy`;
`computeAlerts(records, on, lowFeedDays, eggs?, daily?)`; `NoticeOptions.dailyFeed?`.
- [ ] Failing tests: 150 kg at 50 a day, today unlogged: 3 days, runs out today+3, buy by today+2; each Review Focus case; urgent warning at 1 day.
- [ ] Implement. Unlogged extra = clamp(kg × days − logged, 0, kg × unlogged days), and never takes stock below zero before a delivery.
- [ ] Tests pass; commit.

### Task 2: Saving the daily figure
**Files:** new `supabase/migrations/20261221000000_daily_feed.sql`, `src/data/session.tsx`, `src/ui/forms.tsx`, `src/pages/Feed.tsx`, `Today.tsx`, `src/ui/Notifications.tsx`, `tests/rls.test.ts`.
**Produces:** SQL `set_daily_feed(feed_name text, kg numeric) returns jsonb`; session `setDailyFeed(feedType: string, kg: number | null)`; form `{ type: 'daily-feed'; feedType; kg? }`.
- [ ] Failing SQL tests: owner and manager can set and clear; worker and stranger refused; changing kg keeps `since`; zero refused.
- [ ] Implement, wire up, tests pass; commit.

### Task 3: Calculator
**Files:** new `src/domain/calculator.ts` + test, `src/pages/Calculator.tsx`, `src/App.tsx`, `src/ui/Shell.tsx`, `src/styles.css`.
**Produces:** `press(expression, key): string`, `evaluate(expression): number | null`.
- [ ] Failing tests: 2+3×4=14, 0.1+0.2=0.3, 200+10%=220, 50×10%=5, ÷0 is null, trailing operator ignored.
- [ ] Implement with no `eval`; keyboard works; commit.

### Task 4: Money-back planner
**Files:** new `src/domain/payback.ts` + test, `src/pages/Analytics.tsx`.
**Produces:** `paybackBasis(book, daily?)` and `payback(basis, priceKobo, cratesPerWeek)`.
- [ ] Failing tests: weekly cost, feed in store not double counted, weeks to recover, below cost gives lowest price, already recovered.
- [ ] Implement, add card to What if, whole farm only; commit.

### Task 5: Finance totals
**Files:** `src/domain/metrics.ts` + test, `src/pages/Finance.tsx`.
**Produces:** `spendingTotals(records, from, to): { feedKobo, others: { label, kobo }[], spentKobo, salesKobo, differenceKobo }`.
- [ ] Failing test: categories merge regardless of case; feed always listed. Implement; commit.

### Task 6: End to end
- [ ] Add browser tests for all four, run the whole suite on phone and desktop, look at screenshots, update README.
