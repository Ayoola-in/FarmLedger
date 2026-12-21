# Feed planner, calculator, spending totals and egg price planner

Approved in conversation, 2026-12-21.

## Why
Owners find out too late that feed is finished or eggs are underpriced. Pullet should help them plan ahead.

## What people get
- **Feed**: owners and managers can set kg per day for each feed type, or leave it blank to use logged feed.
  Each feed card shows days left, a buy-by date and a run-out date. Days with no feed logged count as the daily
  average in the countdown only, marked "estimated"; records and costs never change.
- **Warnings** (bell and Today): the existing low-feed warning stays, plus an urgent one at 1 day left.
- **Calculator**: simple, offline, in the menu for every role.
- **Totals** in Finance: pick a period; feed, every other expense category, total spent, total sales, difference.
- **Egg price planner** in Analytics, What if: enter a price per crate; crates per week is prefilled and editable.
  Shows profit per crate, still to recover, weeks to recover, weekly profit after. Below cost, it says the money
  is never recovered at that price and gives the lowest price that works.

## Rules
- "Still to recover" is everything spent, birds included, less all sales. Feed still in store is not counted twice.
- The planner assumes laying and costs stay as they are, and says so.
- Works offline. No new dependencies.
- The daily figure is shared by the whole farm, so it needs one database change. An app talking to a server
  without that change must keep syncing.

## Approaches
1. **In-app warnings, daily figure stored on the farm (chosen).** Works offline and for device-only farms.
2. Phone notifications as well. Harder to miss, but needs sign-in, permission and a daily server job. Next step.
3. Daily figure kept on each phone only. No database change, but people on one farm would see different dates.

## Not included
Phone or WhatsApp push notifications, saved calculator history, predicting changes in laying.
