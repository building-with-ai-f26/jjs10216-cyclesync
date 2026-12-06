# SECURITY.md — CycleSync security audit (Build 3)

## Summary

| # | Class check | Status |
| --- | --- | --- |
| 1 | RLS on every table | Pass |
| 2 | Secret keys stay on the server | Pass |
| 3 | Private storage, expiring links | Pass (no files are stored) |
| 4 | Production out of the agent's reach; backups | Pass (manual backups) |
| 5 | Spending caps and rate limits | Pass |
| 6 | Dependencies | Pass |
| 7 | Agent review: attack, then fix | Pass |
| — | Build 5 demo path (open route, daily cap, demo data deletion) | See "Build 5: the demo path" below |

Details and evidence for each are below.

## My kind of app

- **No sign-in, but it saves data.** Friend testers open a personal invite link. The app remembers a random browser ID and their invite code. There are no names, emails or passwords.
- **The data is sensitive:** cycle dates, symptoms, and workout check-ins.
- **Where things run:**
  - **Dev:** laptop, `data/cyclesync-db.json`.
  - **Prod:** Vercel (`public/` + `api/`) and Supabase Postgres.
  - **AI:** OpenRouter.
  - **Analytics:** PostHog.
- **Only the app's server talks to the database**, using the Supabase secret key. That key lives only in Vercel's environment settings. The browser never talks to Supabase.

## What I checked

| # | Class check | How | Status |
| --- | --- | --- | --- |
| 1 | RLS on every table, with the test that fits the app | `supabase/schema.sql`: RLS on all 5 tables, no policies, no grants to `anon`/`authenticated`. `npm run test:security` uses the publishable key (and no key) to try to read, add, change and delete in every table and run `take_ai_slot` and `take_write_slot`. Live-site console test + screenshot: step 9. | Passed: database test Nov 17 (again Nov 19 with `write_calls`: 44/44), console test Nov 18 |
| 2 | Secret keys stay on the server | Search the repo, all Git history and the live site's files for `sb_secret_`, `service_role`, `sk-or-`, `sk-ant-`, `sk-proj-`, `sk_live_` and `phc_` | Passed Nov 17–18; full search again Nov 19: no real secrets found |
| 3 | Private storage, expiring links | No files are stored and there are no Supabase Storage buckets | Not applicable: confirmed Nov 18, no buckets in Supabase Storage |
| 4 | Production out of the agent's reach; backups | Dev and prod are separate. The agent has no Supabase or Vercel keys. Destructive commands (any SQL, deleting data, Supabase settings, keys, pushing to `main`) are on the "Ask Me First" list in AGENTS.md. Backups: the free plan keeps none, so Julia exports them by hand | Passed Nov 19: prod is out of the agent's reach, and Julia made a manual backup of all 5 tables |
| 5 | Spending caps and rate limits | $2 cap on the live OpenRouter key. A per-invite rate limit on every route that calls a paid API or saves data: `checkin` (AI limit + save limit), `onboarding`, `response`, `period` (save limit). Read-only routes (`context`, `config`, `health`) don't need one. | AI limit and $2 cap passed Nov 18. Save limit passed Nov 19 on the live site (`npm run test:live`, 33/33) |
| 6 | Dependencies | `npm audit`, fix anything rated high | Passed Nov 17: 0 vulnerabilities |
| 7 | Agent review: attack, then fix | `npm run test:live` (tests/live-check.mjs) against the live site + manual probing | Passed Nov 18 after one fix |

## What I found

- **Nov 17, `npm run test:security`:** all 34 attempts were refused. Supabase project settings: Data API on, automatic RLS on, "Automatically expose new tables" off.
  - With the publishable key, every read, add, change and delete on `invites`, `profiles`, `checkins` and `ai_calls` returned `401` with Postgres `42501` (permission denied). So did running `take_ai_slot`.
  - With no key, every attempt returned `401`.
- **Nov 17, SQL Editor:** all 4 tables show `rls_enabled = true`, and there are no grants to `anon`, `authenticated` or `PUBLIC`.
- **Nov 17:** the old JWT API keys (`anon` / `service_role`) are disabled.
- **Nov 17, backups:** Supabase's page says "Free Plan does not include project backups."
- **Nov 19, manual backup (check 4):** Julia exported all 5 live tables (`invites`, `profiles`, `checkins`, `ai_calls`, `write_calls`) as CSV from the Supabase Table Editor. She saved them on her laptop, outside the repo and outside iCloud, so they never reach Git or a cloud sync.

- **Nov 17, live site (check 2):**
  - **Served files:** none of the 7 files the site serves contains `sb_secret_`, `service_role`, `sb_publishable_`, `sk_`/`sk-or-`, an old-style JWT key, or the names `SUPABASE_`/`OPENROUTER_`. `/api/config` returns only the public PostHog key (`phc_…`) and host.
  - **Private files:** 10 paths return 404: `server.js`, `lib/`, `.env`, `data/`, `package.json`, `vercel.json`, `supabase/schema.sql`, `tests/`, `.git/config`. `.vercelignore` uploads only `public/`, `api/`, `lib/`, `package.json` and `vercel.json`.
  - **Git history:** the only key-like strings are fake test keys (`sb_secret_TEST_ONLY_not_a_real_key`, `sk-or-v1-FAKE-TEST-KEY-not-real`) and the `.env.example` placeholder. `.env` and `data/` were never committed.
- **Nov 17, `npm audit` (check 6):** 0 vulnerabilities. The app has no npm packages, and `package-lock.json` lists none.
- **Nov 18, `npm run test:live` (checks 5 and 7): 29 of 29 passed.** It used two test invites, `security-check-a` and `security-check-b`.
  - **Closed without an invite:** all 6 data routes return 401 with no code or a made-up code.
  - **One tester can't reach another:** invite B gets 403 on every route for invite A's tester, including answering A's card. A's data was unchanged.
  - **Odd input is refused before the AI:** a made-up workout type, free text in place of a tap, energy 99, and a path in place of a user ID all return 400. A 2 MB request returns 413.
  - **Rate limit:** 30 check-ins at once → exactly 5 got through with a recommendation card, and 25 got 429 with the friendly message.
  - **Security headers:** CSP (own files + PostHog only), `Referrer-Policy: no-referrer`, `nosniff`, `X-Frame-Options: DENY`, and HSTS.
  - **Live database:** this run was also the first end-to-end test of the Supabase storage, covering setup, read-back, check-ins, the rate-limit function and responses.
- **Nov 18, console test (check 1), screenshots kept locally:** Julia ran the same add-and-delete snippet with the publishable key in two browser consoles.
  - **a) On the live site:** the browser blocked the request before it reached Supabase. The Content-Security-Policy (`connect-src 'self'` + PostHog only) refused the connection to `supabase.co`. A first try had a typo in the snippet (the key was missing its quotes) and never ran.
  - **b) In a blank tab (`about:blank`, no CSP):** the requests reached Supabase and were refused. `ADD 401` and `DELETE 401`, each with code `42501` ("permission denied for table invites").
  - **c) Supabase Table Editor afterwards:** `invites` still had only `security-check-a` and `security-check-b`. There was no `console-test` row, and `security-check-a` was not deleted.
- **Nov 18, Supabase Storage (check 3):** no buckets. The app stores no files.
- **Nov 18, manual live checks (Julia):**
  - **Real check-in on her phone:** saved in Supabase `checkins` with `source = ai`. The contraception rule held: `phase` is null.
  - **PostHog events:** `checkin_completed` has `source: "app"`, `$current_url` has no `?code=`, and there are no energy, sleep, cramps or phase properties.
  - **Session replay:** the setup form, the home screen's day and phase, the energy, sleep and cramps steps, and the recommendation card are all masked ("Hidden from recording").
  - **Test invites revoked:** `security-check-a` and `security-check-b` have `revoked_at` set (Nov 18). Julia's own invite is still active.
  - **Spending limits (check 5):** OpenRouter shows a $2 limit on the live key and $5 on the local key.
  - **Git history, all commits (check 2):** 0 OpenRouter keys and 0 commits of `.env`. The 2 matches for `sb_secret_` are the fake test key (`sb_secret_TEST_ONLY_not_a_real_key`), not a real key.
- **Nov 19, real incident: my own invite link shared by mistake.**
  - **What happened:** I accidentally shared my own personal invite link with a friend.
  - **Response:** I revoked it with one SQL line and issued new invites (`julia-2` and `tester-3`). The friend's check-ins from that morning stay under the revoked invite and are excluded from results.
  - **Follow-on bug:** my phone then showed "Could not reach the server" with the new link. It still held the old account's browser ID, whose setup belonged to the revoked invite, and the app showed that refusal as a network error.
  - **Fixed in commit `966658c`:**
    - A link in the URL now always replaces the saved code.
    - A new valid link on a phone with another invite's setup starts a fresh account. The old setup is left untouched.
    - A revoked link shows "This link no longer works. Ask Julia for a new one."
    - "Could not reach the server." now appears only for real network failures.
    - Tests added: `tests/invite-link.test.js`, `tests/invites.test.js` and a new browser-check section.

- **Nov 19, which routes save data (check 5):**

  | Route | Saves data | Paid API | Limit |
  | --- | --- | --- | --- |
  | `/api/checkin` | ✅ | ✅ OpenRouter | Save limit, then the AI limit (5 per 10 min, 20 per day per invite, 300 per day overall; Build 5: 3 per day for a demo copy, 600 per day overall) |
  | `/api/onboarding` (POST) | ✅ | ❌ | Save limit |
  | `/api/response` | ✅ | ❌ | Save limit |
  | `/api/period` | ✅ | ❌ | Save limit |
  | `/api/context`, `/api/config`, `/api/health` | ❌ read only | ❌ | Not needed |

  - **Save limit:** 30 saves per 10 minutes and 100 per day per invite, across all four routes (`take_write_slot()` in `supabase/schema.sql`, `takeWriteSlot()` in `lib/db-local.js`). Over the limit → 429 "You've made a lot of changes just now. Try again in a few minutes." and nothing is saved.
  - **Safety messages are never blocked.** Over the save limit, a check-in that triggers a safety rule still shows the message. It just isn't saved.
  - **Tests:** `tests/write-limit.test.js` covers each route's 31st save (429, nothing changed), 40 saves at once (exactly 30 get through), the safety exception, per-invite counting, the 10-minute and 24-hour windows, and revoked invites. The browser check shows the save-limit message on screen.
  - **Live database:** Julia ran the SQL in the SQL Editor ("Success"). `npm run test:security` then refused all 44 attempts. With the publishable key, `write_calls` (read, add, change, delete) and `take_write_slot` returned `401` with `42501` (permission denied).
- **Nov 19, full key search (check 2): no real secrets found.** Searched for `sb_secret_`, `service_role`, `sk-or-`, `sk-ant-`, `sk-proj-`, `sk_live_` and `phc_`.
  - **Repo (files in Git):** `sb_secret_` 10 hits in 6 files, all the placeholder `sb_secret_...` or the fake `sb_secret_TEST_ONLY_not_a_real_key`, plus mentions in docs. `service_role` 15 hits in 5 files: the role name in `supabase/schema.sql` grants, a comment, docs and a search pattern. `sk-or-` 4 hits in 3 files: the fake `sk-or-v1-FAKE-TEST-KEY-not-real` and search patterns. `phc_` 8 hits in 5 files: test fakes, a search pattern, and the public PostHog key in `docs/index.html` (the Product Page's analytics; the same public key the app uses). `sk-ant-`, `sk-proj-`, `sk_live_`: 0.
  - **Files Git ignores:** only `.env` matches (the local OpenRouter key and the public PostHog key). It has no Supabase secret key.
  - **All Git history (55 commits, all branches):** `sk-ant-`, `sk-proj-` and `sk_live_` never appear. The only key-like values ever committed are the fakes and placeholders above, the public PostHog key, and `sk-or-v1-replace-with-your-key` (template text in the first commit's `.env.example`, Nov 5). `.env` and `data/` were never committed.
  - **Live site** (`index.html`, `invite.js`, `analytics.js`, `app.js`, `styles.css`, `/api/config`, `/api/health`): 0 hits for every secret pattern (also 0 for `sb_publishable_` and `eyJ`). One `phc_`: `/api/config` returns the public PostHog key and host only.
  - Real key values were compared inside a script and never printed.

- **Nov 19, `npm run test:live` after the save limit went live (checks 5 and 7): 33 of 33 passed.** It used two new test invites, `security-check-c` and `security-check-d`.
  - **Save limit:** invite D set up its own test user, then made 30 period updates at once. Exactly 29 got through and 1 got 429 with "You've made a lot of changes just now. Try again in a few minutes."
  - **AI limit:** 20 check-ins at once → exactly 5 got through with a recommendation card, 15 got 429 with the friendly message.
  - **Everything else from Nov 18 still holds:** all 6 data routes closed without an invite, 10 private paths 404, no secrets in served files, security headers, invite D can't reach invite C's user, odd input refused (400 / 413).
  - **Test invites revoked:** all four `security-check-*` invites have `revoked_at` set (Julia, Nov 19).

## What I fixed

- **Request size (found by the agent's review, Nov 17).** The local server refused bodies over 100 KB, but on Vercel only Vercel's 4.5 MB platform limit applied, so a huge check-in would have been read and processed. `lib/request.js` now refuses anything over 100 KB with a 413 in every `api/` route that reads a body. A unit test covers it, and on Nov 18 the live site returned 413 for 150 KB and 2 MB requests.
- **Rate limits covered only the AI route (found Nov 19).** Safety-screen check-ins, setup, card responses and period updates saved data with no limit. Every route that saves data now takes a write slot first (see "Which routes save data" above). The SQL was run on the live database on Nov 19. The code went live on Nov 19 (commit `b4aa15a`) and `npm run test:live` confirmed it.
- **Test data in the real local file (Nov 17).** A test wrote fake rows into the local `data/cyclesync-db.json`. Only local test data was affected, never the live database. The rows were removed, the test fixed, and `lib/db-local.js` now refuses the real file while tests run.

## What is left

- **Backups are manual.** The Supabase free plan keeps none, so Julia exports the tables by hand. She'll take another backup before submitting and before any database change.
- **No full sign-in.** Anyone who has a person's link can use that account. That's why links are sent privately, one per person, and can be revoked with one SQL line (as on Nov 19).
- **The database can pause.** Supabase pauses free projects after a period of no activity. The app stops working until the project is restored from the Supabase dashboard.
- **Tester data is temporary.** All tester data is deleted at the end of the semester (by December 31, 2026, as the privacy note says).
- **The security test can't prove it would catch a broken lock.** It shows refusals, but we can't safely loosen the lock on the live database to see a failure. The SQL Editor check (no grants to `anon`/`authenticated`) is the second piece of evidence.

## Build 5 launch checks (Dec 5, 2026)

- **Key search: no real secrets found.** Searched for `sb_secret_`, `service_role`, `sk-or-`, `sk-ant-`, `sk-proj-` and `sk_live_`.
  - **Repo (all files except `.env`):** `sb_secret_` hits are the placeholder `sb_secret_...`, the fake `sb_secret_TEST_ONLY_not_a_real_key`, a prefix check in `lib/db-supabase.js`, and mentions in docs. `service_role` is the role name in `supabase/schema.sql` grants, comments and docs. `sk-or-` is the fake `sk-or-v1-FAKE-TEST-KEY-not-real` and a search pattern in `tests/live-check.mjs`. `sk-ant-`, `sk-proj-`, `sk_live_`: 0.
  - **All Git history (75 commits, every local and remote branch):** the only key-shaped values ever committed are `sb_secret_TEST_ONLY_not_a_real_key`, `sk-or-v1-FAKE-TEST-KEY-not-real` and `sk-or-v1-replace-with-your-key` (template text in the first `.env.example`). `sk-ant-`, `sk-proj-` and `sk_live_` never appear. `.env` and `data/` were never committed.
  - **Live site** (`index.html` and every file it loads: `invite.js`, `analytics.js`, `app.js`, `styles.css`, `manifest.json`; plus `/api/config`): 0 hits for every pattern. `/api/config` returns only the public PostHog key and host. PostHog's own script (`array.js`, loaded by `analytics.js`) also has 0 hits.
- **Spending cap:** the `cyclesync-live` OpenRouter key, used only by the live app, has a $2 limit (confirmed Dec 5). The rate limits from Build 3 still apply on top of it.
- **Where logs live (Vercel):**
  - **Build logs:** Deployments → a deployment → Deploy Logs.
  - **Runtime logs** (what the `api/` routes print while running): the Logs tab.
  - A `[tls-profile] applied 'aws' -> …` line shows up in the runtime logs for `/api/context` and `/api/config`. It doesn't come from our code: nothing in the repo or its Git history prints it, and the app has no npm packages. The `/var/runtime/` path points to the hosting runtime our functions run on, not to anything we ship.
- **Rollback drill: passed, under 1 minute.**
  - Instant Rollback from `fcf70bd` to `e41f1de`: Vercel showed "Rolled back 57s ago".
  - Undone with Manage → Promote `fcf70bd`, which turned automatic assignment of production domains back on (a rollback turns it off, so new pushes to `main` wouldn't go live until it's back on).
  - `fcf70bd` is Production Current again.

## Build 5: the demo path (Dec 6, 2026)

Strangers (Demo Day QR code, "someone else can complete the workflow unassisted") can now try CycleSync without a personal link.

- **What it is:** with no saved code and no `?code=`, the app shows a welcome screen with "Try the demo". `POST /api/demo` gives that visitor their **own** fresh copy: a new invite with `is_demo = true`, a made-up "Demo profile", and 20 made-up check-ins from the past 4 weeks (`lib/demo.js`). The browser then uses that copy's code like a personal link. There's no shared demo account, so visitors never see each other's check-ins.
- **The one open route:** `/api/demo` is the only route that works without an invite. It only creates a copy, and it never returns anyone's data. It checks the browser ID and date, refuses a browser ID that already has a setup (409, so an existing profile is never replaced), and saves only the hash of the new code. If the database can't be reached, it returns 503 with a clear JSON message and writes the reason (never the key) to the server log. This was added after a preview without the database key showed only "Something went wrong" (Dec 6).
- **Limits:**

  | Limit | Value | Where |
  | --- | --- | --- |
  | New demo copies | 150 per 24 hours, app-wide → 429 "The demo is full for today" | `create_demo_copy()` (lock + count, one transaction); `createDemoCopy()` locally |
  | AI check-ins per demo copy | 3 per day (real testers: 20) → 429 "The demo allows 3 check-ins a day" | `take_ai_slot()` |
  | AI check-ins, whole app | **600 per day** (raised from 300). Over it: no AI call; the rule-based coach's card instead, same output checks, saved as `limit-fallback` | `take_ai_slot()` + `lib/pipeline.js` |
  | Everything else | Same as real testers: 5 AI check-ins per 10 min, 30/100 saves, the $2 OpenRouter cap | unchanged |

  - Worst case: 150 × 3 = 450 demo AI calls a day, which leaves at least 150 of the 600 for real testers. Even past 600, nobody sees an error: everyone gets the rule-based card until the 24-hour window moves on.
  - Cost at the limit: 600 Haiku check-ins at about $0.0003 each ≈ $0.18/day. The $2 OpenRouter cap still stops anything unexpected.
- **Safety:** demo check-ins go through the same pipeline. Safety rules run in code before any AI call, and the safety screen is the same.
- **Isolation:** a demo copy is an ordinary invite, so the invite check, the 403 for another invite's data, and revoking all work the same way. `tests/demo.test.js` checks two visitors against each other on all 6 data routes, and a demo visitor against a real tester.
- **Analytics:** a demo visit's events carry `demo: true` (registered by `public/analytics.js`). `cleanEvent()` lets `demo` through only with the value `true`, and real testers' events never have it. There's one new event, `demo_started`, with no properties. There's still no health data, and replay masking is the same (the "Your month" calendar is inside `ph-no-capture`).
- **"Your month" tab (`GET /api/history`, everyone):** read only, with the same invite check and the same 403 for another invite's data. It returns, for her own check-ins in the calendar range (the last 4+ weeks), only `{ date, verdict, response, workout }`, where `workout` is just the planned type (`run` / `strength` / `class` / `walk_yoga`). There's no energy, sleep, symptoms or card text. It also returns the calendar range, her last logged period start (already sent to her own browser by `/api/context`), the next expected start, and up to 3 takeaways computed in code (`lib/month.js`). The expected start and any period takeaway are left out whenever the app hides the phase today (hormonal contraception, "prefer not to say", or a late period). It sits inside `ph-no-capture`, and the AI never sees it. Opening the tab sends `month_viewed` to PostHog, with no properties.
- **Database (Julia runs the SQL, section 4c of `supabase/schema.sql` + the updated `take_ai_slot`):** a new `invites.is_demo` column (default `false`, so every existing invite stays a real one) and `create_demo_copy()`. Execute is revoked from `public`, `anon` and `authenticated` and granted to `service_role` only. `npm run test:security` now also tries to run `create_demo_copy` with the publishable key and with no key.
- **Deleting demo data after Demo Day:** one line, `delete from public.invites where is_demo;`. The demo profiles, check-ins, `ai_calls` and `write_calls` go with it (`on delete cascade`). Real testers' rows are untouched.
- **If someone uses up the cap on purpose:** there's no per-IP limit, because that would mean storing something derived from visitors' IP addresses. A single SQL line in section 4c of `supabase/schema.sql` lets new demos start again right away.

### Known limits

- **A script could use up the 150 daily demo copies.** The reset line above fixes it in a minute.
- **Past 600 AI check-ins in a day, cards come from the rule-based coach.** Nobody sees an error (fixed Dec 6; before, it was "CycleSync has reached its limit for today"), but those cards are the simpler rule-based ones, not the AI's. Her own limits (5 per 10 minutes; 20, or 3 for a demo, per day) still show their messages.
- **Demo check-in answers are real input from strangers.** They're saved with the demo copy and sent to the AI like any check-in, as the privacy note says, and deleted with the demo data after Demo Day.

### Checks

- `npm test`: `tests/rate-limit.test.js` (600 a day overall → the `limit-fallback` card with no AI call, safety rules still first, her own limits still 429), `tests/demo.test.js` (profile, day 26 / luteal / period due, the 14/4/2 sample mix, separate copies, 403s, the 409 for an existing setup, the safety screen, the 3-per-day demo AI limit, revoking, the cap with 10 visitors at once, history), plus `tests/analytics.test.js` (demo tag only `true`, never on real testers) and `tests/db-supabase.test.js` (the `create_demo_copy` and history requests).
- `npm run test:browser`: the welcome screen, "Try the demo", the label on every screen, check-in, card, safety screen, "Leave demo", a personal link winning over a demo, the cap message, and the PostHog events in the demo. Also the "Today" / "Your month" tabs: the calendar, markers, takeaways, the empty state, answers kept across a tab switch, the contraception rule, and 375px wide.
- After the SQL is run and the branch is live: `npm run test:security` (now 46 attempts) and `npm run test:live` (7 data routes closed without an invite; `/api/demo` refuses bad input).
