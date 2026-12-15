# Pullet: new name, new logo, business analytics

Approved in conversation, 2026-12-15.

## Why
Reports says what happened. Owners also need why profit moved, what is coming and what to change.
The product also needs a name and mark that look like a company, not a utility.

## What people get
- **Analytics page** (owners and managers), with period and flock filters:
  - Insights: what matters most, in plain words, with the naira effect.
  - Profit: what moved it since the previous equal period, sales against costs, crate price against crate cost.
  - Production: laying rate by flock age, feed per crate, deaths, broken eggs, flocks side by side.
  - Sales: best customers, price trend, days to pay, money overdue.
  - Forecast: next 30 days of eggs, feed and cash, as a range.
  - What if: feed price, egg price and laying rate against profit.
- **Name**: Pullet everywhere people see it, including receipts, exports, the installed app and WhatsApp.
- **Logo**: one solid young hen, few curves, one colour, vector. Three versions are shown and one is picked before any goes in.

## Rules
- Works offline, derived from records, nothing stored, no new dependencies, no server change.
- Profit here is *operating* profit: sales, less feed eaten (oldest stock first, at the price paid), less running costs. Buying birds is left out. The page says so, because Reports counts feed when bought.
- With one flock selected, only sales and costs linked to that flock count.
- No comparison is shown unless records cover the whole earlier period. No forecast without two weeks of egg logs.
- "Overdue" means unpaid for more than 14 days; sales carry no due date.
- Internal names stay as they are (database, storage keys, backup format), so nobody loses records and old backups import.

## Approaches
1. **Calculate on the device from existing records (chosen).** Offline, private, matches the rest of the app.
2. Calculate in Postgres. Scales further, but fails offline and for device-only farms.
3. Send records to an AI model for insights. Costs money, needs a key, and numbers can't be checked.

## Not included
Trademark and domain checks, a new web address, industry benchmarks (no verified source), changes to Reports beyond crate cost using the same feed pricing.
