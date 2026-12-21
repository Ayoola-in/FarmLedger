<img src="assets/logo-tile.svg" alt="Pullet logo" width="88" height="88">

# Pullet

Poultry farm records and accounts for owners and their teams. Log eggs, feed, deaths and treatments from a phone, with or without signal, and see real profit per flock and for the whole farm.

## What it does

- **Today:** quick logging, key figures and what needs attention, including an early warning when deaths rise above a flock's normal rate
- **Flocks:** birds alive, age, laying rate, mortality, cost per bird and per-flock profit
- **Eggs:** daily collection and the total collected so far, in eggs and crates, with checks for impossible entries and alerts when laying drops. Shows crates in store (laid less broken and sold) and warns when unsold eggs are getting old
- **Feed:** stock by type, days remaining, and the date to buy by. Set how much is eaten a day, or let it work that out from the logs. Warns when stock is low and again at one day left
- **Health:** treatment records and an editable vaccination schedule with due dates per flock
- **Finance:** sales, expenses, customers, credit balances and WhatsApp receipts, with overall profit and spending by category for any period. Records show as a list or as cards with full details
- **Analytics:** what moved profit and by how much, flocks compared at the same age, customers and late payers, a 30-day forecast of eggs, feed and cash, a what-if calculator, and how long a chosen egg price takes to earn back everything spent. Owners and managers only
- **Reports:** profit and loss, period comparison, cost to produce a crate against its selling price, flock performance, CSV and print to PDF
- **Team:** owner, manager and worker roles through single-use invite links. Workers never receive financial data.
- **WhatsApp logging:** link a phone once, then send *log* and answer a few questions to record each flock's eggs, deaths and feed. The farmer always messages first, so every reply is free.
- **Calculator:** for quick sums, on every role's menu
- **Works offline:** installable PWA. Every screen works without signal, and changes sync when back online.

## Run it locally

Requires Node 24.

```bash
npm install
npm run dev
```

With no Supabase settings, the app runs in local-only mode: one device, no accounts. The demo farm is available either way.

## Connect the backend

1. Create a project at [supabase.com](https://supabase.com).
2. In the SQL editor, run `supabase/migrations/20261105000000_init.sql`, then `supabase/migrations/20261221000000_daily_feed.sql`. If you use the Supabase CLI, run `supabase db push` instead.
3. Copy `.env.example` to `.env.local` and fill in the project URL and anon key from **Project Settings > API**. Never use the `service_role` key here.
4. Under **Authentication > URL Configuration**, set the Site URL to your domain and add these redirect URLs:
   - `https://YOUR-DOMAIN/onboarding`
   - `https://YOUR-DOMAIN/auth/reset`
5. Under **Authentication > SMTP Settings**, add an email provider. Supabase's built-in sender is heavily rate limited and not meant for real users.

## WhatsApp logging (optional)

The farmer always sends the first message (the link code, then *log* each day), so every reply falls in WhatsApp's free customer-service window. There is no subscription; Pullet never starts a conversation.

1. Apply `supabase/migrations/20261207000000_whatsapp.sql` as well: `supabase db push` runs every migration.
2. In [Meta for Developers](https://developers.facebook.com/), create a **Business** app and add **WhatsApp**. Add a phone number that isn't already on the WhatsApp or WhatsApp Business app, and complete business verification.
3. Create a **System User** in Business Settings, give it the app with `whatsapp_business_messaging`, and generate a permanent token.
4. Deploy the webhook and give it its secrets:
   ```bash
   supabase functions deploy whatsapp --no-verify-jwt
   supabase secrets set WHATSAPP_VERIFY_TOKEN=<any long random string>      WHATSAPP_APP_SECRET=<App settings > Basic > App secret>      WHATSAPP_ACCESS_TOKEN=<system user token>      WHATSAPP_PHONE_NUMBER_ID=<WhatsApp > API setup > Phone number ID>
   ```
   `--no-verify-jwt` is needed because Meta can't sign in to Supabase. The function checks Meta's signature on every delivery instead.
5. In the app's **WhatsApp > Configuration**, set the callback URL to `https://<project-ref>.supabase.co/functions/v1/whatsapp`, enter the same verify token, and subscribe to **messages**.
6. Set `VITE_WHATSAPP_NUMBER` (digits with country code) in `.env.local` and in Vercel, then redeploy. **Connect WhatsApp** appears in Settings.

Records saved over WhatsApp go through the same database rules as the app and carry the person's name. The conversation logic is in `supabase/functions/_shared` and is unit tested.

## AI assistant

**Assistant** in the menu lets anyone on the farm type what happened ("230 eggs today, 2 birds died in Pen B, used 3 bags of layers mash") and get the matching records filled in. Each person picks Claude, ChatGPT or Gemini, taps the button that opens that company's API key page, pastes their key and chooses a model from the ones their account offers.

- Models are listed by name (Gemini 3.8 Flash, Claude Haiku 5.5…), grouped into Recommended, Free/Cheapest and everything else the account offers, and can be switched from the top of the chat.
- If a request fails because the model has no credit or quota left, is busy, or isn't on the account, the assistant picks another model by itself and resends the message. Gemini falls back to its free Flash and Flash-Lite models. Claude and ChatGPT have no free API models, so they fall back to their cheapest one (Haiku, mini/nano). When nothing works, the farmer sees a link to add credit or check usage. The logic is in `src/ai/models.ts`.
- It can also add a flock, a customer, or a payment from a customer (spread over their oldest unpaid sales), and answer questions such as "what was my profit last month?", "how much did I spend on feed?", "who owes me?" or "how is Pen A doing?". Answers come from a read-only lookup (`src/ai/reports.ts`) that uses the same calculations as the Reports and Finance screens. Each lookup shows as a line in the chat.
- It's easy to reach: an **Ask AI** button on every screen, an ask box at the top of Today that sends the message straight to the assistant, and **Ask the assistant** in the sidebar.
- Nothing is saved until the farmer taps **Save** on the summary card. Entries are checked against the farm's records first (flock names, birds alive, egg counts, future dates), and are saved through the same code as the forms, so linked costs, sync and the worker rules all apply.
- Workers can record eggs, deaths, feed and treatments. Only owners and managers can record sales, expenses and costs.
- The key stays on the device (in `localStorage`) and goes only to the chosen provider, straight from the browser. Pullet's server never sees it. It is removed on sign-out, and use is billed to the farmer's own account with that provider.
- The code is in `src/ai/` (`entries.ts`: what may be recorded and how it is checked; `providers.ts`: Claude through `@anthropic-ai/sdk`, OpenAI and Gemini over their REST APIs) and `src/pages/Assistant.tsx`. The CSP in `vercel.json` allows those three API hosts.

## Deploy

The app is a static site, and `vercel.json` sets up routing and security headers.

1. Import the repository into Vercel.
2. Add `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` as environment variables.
3. Deploy.

The Content Security Policy allows connections only to the app itself and `*.supabase.co`. Update `vercel.json` if you add other services or use a custom Supabase domain.

## Test

```bash
npm run typecheck
npm test            # business logic, sync engine, database security rules
npm run build
npm run e2e         # browser tests on phone and desktop, under the production CSP
```

First run of the browser tests needs `npx playwright install chromium`. Database security tests run the real migration on PGlite, so Docker isn't needed. GitHub Actions runs all of this on every push.

## How it works

```
React UI ──> src/data/repo.ts ──> IndexedDB + upload queue ──> Supabase Postgres
   ^                                     ^                          |
   └──────── live queries ───────────────┴──── src/data/sync.ts ────┘
```

- **Device first.** The UI only reads and writes the on-device database. A write and its queue entry share one transaction, so neither can exist alone.
- **No duplicates.** Devices create record IDs, so a retried upload lands on the same record.
- **Ordered downloads.** Each farm has its own sequence counter, locked until commit, so numbers become visible strictly in order and a device can't skip a row.
- **Conflicts.** The last edit to reach the server wins, and the earlier version is kept in `audit_log`. Separate log entries never conflict.
- **Derived numbers.** Birds alive and feed stock are calculated from logs and never stored, so they can't drift.
- **Two profit figures, on purpose.** Reports counts feed when it's bought. Analytics (`src/domain/analytics.ts`) shows operating profit: feed counts when it's eaten, oldest delivery first, and buying birds is left out.
- **The old name lives on inside.** The app was called FarmLedger. The on-device database, storage keys and backup format keep that name so nobody loses records. Don't rename them.
- **One copy of each cost.** Costs live only in `expenses`, linked to their source record. This also keeps money out of every table workers can read.
- **Money and dates.** Amounts are whole kobo. Record dates are calendar days in the farm's time zone.
- **Security.** Row-level security in Postgres separates farms and enforces roles. App checks only decide what to show.

| Folder | Contents |
|---|---|
| `src/domain` | Pure business rules: metrics, health schedule, old-app import, exports |
| `src/data` | On-device database, write layer, sync engine, session, Supabase connection |
| `src/ui` | Shell, forms, charts and shared components |
| `src/pages` | One file per screen |
| `supabase/migrations` | Database schema and security rules |
| `tests`, `e2e` | Database security tests and browser tests |

## Moving from the old app

Export a backup from the old version, then choose **Settings > Your data > Import a backup**. The import corrects old faults as it goes: bird sales go back to the amount charged, flock costs reach expenses, and duplicate feed and vaccine costs are removed. Old backups never included vaccine records, so those can't be recovered from the file.
