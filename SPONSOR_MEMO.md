# CycleSync Sponsor Memo

Julia Simon · [Live app](https://jjs10216-cyclesync.vercel.app) · [Product Page](https://building-with-ai-f26.github.io/jjs10216-cyclesync/)

**My call is to continue (invest) with a 3-month pilot.** CycleSync is a quick morning check-in that tells active women whether to keep, adjust, swap or rest their planned workout, based on how they feel and where they are in their cycle. It works, costs less than a tenth of a cent per check-in, and most people who answered a card followed it. My riskiest assumption, that women keep checking in after the first week, is still unproven. After adding sign-in and a morning reminder, I'll run it with 10–15 women who train 3–5 times a week, and I'll stop if fewer than half still check in by week 4. I'll also track how many cards get a response, since 8 of 38 got none.

**Actual usage (PostHog and my database, live app, Nov 17 – Dec 9):** 49 browsers opened the app across 94 sessions, and 15 finished a check-in (8 on personal invite links, mine included, and 7 on the demo). 40 of 43 started check-ins were finished. Of 38 recommendation cards shown, 30 got a response, and 26 of those were Do this (87%). Of the 11 browsers that responded, 9 only ever chose Do this. **Retention is unproven:** besides my own testing, no one checked in on more than 3 days. A first-time user finished the demo unaided and found it intuitive.

| Total cost of ownership | So far | Next 3 months |
| --- | --- | --- |
| AI (Claude Haiku 5.5 via OpenRouter) | $0.06 (171 calls) | about $0.54 |
| Claude Pro (coding agent) | about $30 | $60 |
| Vercel Pro (domain included), Supabase Pro (daily backups), PostHog (free) | $0 (free plans) | $135 |
| My time at $100/hour (based on a $200k salary) | 35 hours, $3,500 | 65 hours (5/week), $6,500 |
| **Total** | **about $3,530** | **about $6,700** |

**Fixed costs** for the next 3 months are about $195 (Claude Pro, Vercel Pro and Supabase Pro). **Variable cost** per check-in (Week 2 formula; OpenRouter, 171 calls including my tests and evals): about 1,880 tokens in × $0.10 per million + 340 out × $0.50 per million ≈ $0.00036 per call, or about $0.0004 with retries (1 in 10). That's about 1.2 cents a month for someone who checks in daily, or about $0.54 for 15 daily users over 3 months, which the $5 of credits I already bought covers. So far, total cost is about $235 per browser that finished a check-in, and my time (33 logged hours plus 2 for Demo Day prep and this memo) is over 99% of it. A $2 spending cap on the live AI key, more than the pilot needs, keeps costs from running away.

**What broke:** The AI turned a 5-mile tempo run into 7.5 miles on poor sleep, so a code check blocks anything longer or harder than planned. My first cramps safety rule was too alarming for normal period pain, so it triggers only on medical red flags. An example in my instructions made the AI add a "run a little warmer" tip where it didn't belong, until I cut that example. My fixes overcorrected (a cramps day before a 20-miler became a 30-minute walk), and advice still varies (a sore-legs day got a lighter session in my eval but full rest for a tester). Real use found what 300+ tests missed (a rest day shown as a workout, a confusing calendar key), fixed same-day. A rollback drill took under a minute, and my coding agent has no production keys and must ask before deleting data, touching keys, editing safety rules or deploying.

**What I realistically need:** Not more intelligence. Haiku passed all 10 safety cases and scored 87/90, up from 78 after I rewrote its instructions, and medical red flags are caught in code before Claude ever sees a check-in. What's left is the harness (instructions, code checks and retries) to make cards less templated and more consistent. My eval also has limits (I wrote the rubric, graded alone and ran each case once), so I'll run each case 3 times and add a second grader who didn't write the rubric. The rest is product work: email-link sign-in through a free email sender before strangers use it, and free monitoring (uptime, errors and AI cost). For retention, I'll add a morning reminder and pull period and sleep data from Apple Health through a Shortcut, so the check-in is shorter.

**Expertise:** A sports medicine or women's health clinician to review my red-flag, cramp and heavy-flow advice, and a coach to check workouts are realistic. **Meetings:** I don't need help. I'll contact NYU Langone's Center for Women's Sports Medicine and recruit through NYU Runners Club.
