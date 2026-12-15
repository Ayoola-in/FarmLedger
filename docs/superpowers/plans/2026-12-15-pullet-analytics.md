# Pullet Analytics Implementation Plan

**Goal:** Add the Analytics page and rename the product to Pullet, with logo options to pick from.

**Architecture:** `src/domain/analytics.ts` turns records into one `Book` (live rows, feed cost per use, one row per flock per day). Every figure is a pure function of a `Book`. `src/pages/Analytics.tsx` only renders.

**Spec:** docs/superpowers/specs/2026-12-15-pullet-analytics-design.md

## Global constraints
No new dependencies. Money is whole kobo. Deleted rows never count. Keep `farmledger` in storage keys, the database name and `BACKUP_FORMAT`.

## Review focus
- New farm with no records: every section explains what's missing, no NaN.
- Short history: no comparison with a half-empty earlier period.
- More feed used than bought, or feed with no cost: falls back to a known price.
- One flock selected: no farm-wide costs or other flocks' sales.
- Closed flock: stops counting bird-days after it closes.

### Task 1: Domain (`src/domain/analytics.ts`, `analytics.test.ts`, `metrics.ts`)
- [x] Tests first: FIFO feed cost, bridge sums exactly to the profit change, day rows, flock filter, customers and ageing, forecast gate and range, what-if, empty farm
- [x] `feedUseCost(purchases, usage, expenses): Map<usageId, kobo>` in metrics, also used by `crateEconomics`
- [x] `openBook`, `operating`, `profitBridge`, `trend`, `flockStats`, `layingCurve`, `customerStats`, `receivables`, `forecast`, `whatIf`, `insights`

### Task 2: Page (`src/pages/Analytics.tsx`, `charts.tsx`, `styles.css`, `App.tsx`, `Shell.tsx`, `Tour.tsx`)
- [x] Charts accept gaps and a range band; diverging bars; validated colours for four flocks
- [x] Route and menu for managers only, tour step, browser tests on phone and desktop, both themes

### Task 3: Name
- [x] Every visible use, README, manifest, WhatsApp replies and their tests

### Task 4: Logo
- [x] Three hand-built SVGs, shown at full and menu size; wired in after one is picked
