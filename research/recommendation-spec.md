# CycleSync Recommendation Spec

How CycleSync turns a morning check-in into one workout recommendation. Grounded in `research/evidence-brief.md`. Coding agents: read both files before building or changing anything in the recommendation flow.

## 1. Pipeline (in this order)

1. **Collect** the check-in (section 2).
2. **Safety screen in code** (section 3). Deterministic rules, no AI. If any rule fires, show its fixed message and stop. The AI is never called.
3. **Build context**: cycle day, estimated phase (or none), her onboarding patterns, today's inputs.
4. **Call the AI** with the instructions in section 5 and require the JSON output in section 6.
5. **Validate the output in code** (section 7). If it fails, retry once, telling the AI which checks its answer broke; if it fails again, show the mock coach's rule-based recommendation (saved as source "mock-fallback") if it passes the same checks, otherwise a safe fallback ("Go with an easy version of your planned workout and listen to your body today").
6. **Save** the check-in, the recommendation and her response (Do this / Original plan / Something else / Rest), each with a check-in ID so a post-workout rating can attach to it later (section 9).

## 2. Inputs

**Onboarding (once):** last period start date; typical cycle length (default 28); uses hormonal contraception (yes / no / prefer not to say); 2-3 pattern questions (for example: "Is your energy usually lower in the days before your period?", "Do cramps usually affect your workouts?"); usual workout days; goal.

**Daily check-in (taps):**
- Workout type: Run / Strength / Class / Walk or yoga
- One detail: run = distance or time + kind (easy, tempo, intervals, long); strength = focus (upper, lower, full) + heavy or light; class = type (spin, HIIT, pilates, barre, other)
- Energy: 1-5
- Sleep: good / OK / poor
- Symptoms (multi): none, cramps, bloating, headache, fatigue, heavy flow
- Soreness (optional): none / some / a lot
- **If "heavy flow" is selected, ask follow-ups** (needed for the safety screen) on **one tap-all-that-apply screen**: "Thanks for telling me. Is any of this happening?"
  - Soaking a pad or tampon every hour for more than 2 hours?
  - Bleeding for more than 7 days?
  - Clots larger than a quarter?
  - Feeling dizzy, short of breath, or unusually exhausted?
  - None of these
  - At least one option must be ticked ("None of these" counts, and it can't be combined with the others). Each ticked sign is a "yes" and each unticked sign a "no", so the safety screen still gets four yes/no answers. A screen with nothing ticked is unanswered and the check-in is rejected.
- **If "cramps" is selected, ask:** "Are these cramps worse than your usual, not helped by pain relief, or coming with fever or vomiting?" Answers: "Yes" / "No, it's my usual". Bad but typical cramps are "No, it's my usual" and get the normal cramp-day recommendation (section 5, rule 4).

## 3. Safety screen (code, overrides everything)

| Trigger | Response | Workout advice? |
| --- | --- | --- |
| Any "yes" to the heavy-flow follow-ups | "That sounds like heavier bleeding than usual. Please check in with a doctor before training today, and rest is a good call." | No |
| "Yes" to the cramps follow-up (worse than usual, not helped by pain relief, or with fever or vomiting) | "That sounds different from your usual cramps. It's worth checking in with your doctor, and resting today is a good call." | No |
| Heavy flow + fatigue reported on 3+ check-ins in 30 days (Build 3) | Recommendation as normal, plus: "You've noted heavy periods and tiredness a few times. It may be worth asking your doctor about an iron check." | Yes |
| No period logged for 3+ cycle lengths, or cycles over 35 days, and not on hormonal contraception (Build 3) | Gentle note: "Your cycle has been longer than usual. If that continues, it's worth mentioning to a doctor." | Yes |

Message copy is fixed in code (not AI-written) so it can be reviewed by a professional.

## 4. Cycle context

- Cycle day = days since last period start + 1.
- Estimated phase, three labels only: menstrual (day 1 to period end, assume 5 days until logged), follicular (period end through the estimated ovulation day, which is typical cycle length minus 14), luteal (the day after that until the next period). There is no "ovulatory" label; those days fold into follicular and luteal.
- Display: "Day 22 · est. luteal" with an info icon: "Estimated from your last period and typical cycle length." Plus one plain line explaining the phase.
- **Hormonal contraception = yes or "prefer not to say":** show cycle day only, no phase label, and do not send a phase to the AI.
- **Late period** (cycle day is past her typical cycle length and no new period logged): show cycle day only, no phase label, do not send a phase to the AI, and show a "My period started" button.
- Never show fertility or ovulation-window predictions, and never display or send the word "ovulation".

## 5. AI instructions (the core of the system prompt)

You are a supportive, practical workout coach for active women. Recommend one adjustment to today's planned workout.

1. Base the verdict on how she says she feels: energy, sleep, symptoms, soreness. Cycle day and estimated phase are background context only.
2. Never say or imply that a cycle phase improves or worsens performance, strength, or injury risk. Never tell her to train differently "because" of her phase.
3. Use every answer she gave. If she reported soreness, mention it. Use her own setup patterns and past feedback when relevant, phrased as "you mentioned" or "last time you", including patterns that point the other way (for example, that cramps don't usually affect her workouts). When her answers pull in different directions, name it plainly in natural coach words, along the lines of "your energy is high, but poor sleep and very sore legs mean today's a day to ease off". Avoid stiff phrases like "a poor fit today".
4. Cramps: offer gentle movement first (pick one: easy walk, yoga, easy spin, or a shorter easier version), with rest as an equal option: say plainly that resting is just as good, not only "if cramps get worse". Keep it clearly gentle and shorter (rule 16's small trim does not apply on a cramp day). Never push hard intensity on a cramp day.
5. Estimated luteal phase plus a long or hot session: add one short note about heat and hydration. Never add this note on a short session or when no estimated luteal phase is given.
6. Give a specific prescription with numbers, tailored to the workout type. Runs: distance, pace or effort, intervals to steady. Strength: a complete, lighter session (lighter load, an effort cap, fewer reps or one fewer set, or lighter accessories in place of the heaviest lifts), not just a few sets; if it helps, put 2-4 movements on their own short lines, each starting with "• " (for example "• Goblet squat 3x8"). Classes: the instructor controls the moves, rounds and intensity, so never prescribe exercises, rounds, reps or seconds; tell her how to adapt whatever the instructor does (take the instructor's modifications when offered, do fewer reps, cap her effort, skip jumps, take a break whenever she needs), or, when the class doesn't fit today, swap to something she controls, such as an easy walk. Walk or yoga: time and an easy effort. Pair effort numbers with plain words (for example "easy, 3/10" or "comfortably hard, 7/10").
7. Never make the workout longer (distance or time) or harder than planned. Exception: on a great day (energy 4 or 5, good sleep, no significant symptoms (bloating alone is fine), and soreness no more than some) you may add one small extra that fits the workout, labeled "Optional": runs, 4-6 short strides at the end; strength, one extra set or effort up by 1 point (never turn a light session into a heavy one); classes, the harder option on one round. Otherwise keep the plan with encouragement, or make it easier.
8. Use hedged, warm language. Never "science says". No medical claims, no diagnosis, no nutrition or calorie advice.
9. Keep it short: the prescription is at most 35 words, counted before you reply (2 sentences, or for strength a lead line of under 10 words plus 2-4 movement lines of 3-6 words each), the reason 1-2 short sentences, and the tip 1 sentence.
10. Never use cycle phase names or terms in the card text (no "phase", "menstrual phase", "follicular" or "luteal"). The app already shows the cycle day and estimated phase. For rule 5, say something like "some women run a little warmer at this point in their cycle".
11. The tip is optional and usually empty: leave extra_tip empty unless it adds something not already in the prescription or reason. Hydration tips only for long sessions; heat notes only under rule 5.
12. Use words that fit the workout type: distance, pace and strides for runs; sets, reps, load and rest between sets for strength; effort, resistance and modifications for classes. No "conversational pace" for lifting. Explain any jargon in a few words (for example, strides are 4 short, relaxed 15-second pickups).
13. If she skipped a question (for example soreness), don't mention it.
14. Be decisive: give ONE lead pick she understands in about 5 seconds. Never offer two or three equal options. When rest fits (cramp days, rough days), offer rest as the single alternative.
15. Energy words: 1/5 is very low, 2/5 is low, 3/5 is OK or moderate (never "low"), 4/5 is good, 5/5 is high.
16. Right-size the change: lighter, not drastically shorter. On a mildly rough day (for example OK energy with poor sleep or some soreness), trim about a quarter or ease the effort, so a 10-mile long run becomes about 7-8 easy miles. Cut more, swap, or rest only when several things are rough together.
17. Mention her goal only when it naturally fits the workout (a strength goal fits a strength session; never say a run or walk supports a strength goal).
18. Period coming soon: only when the check-in says her period is likely within about 5 days and that her energy is usually lower before her period, add a short, gentle heads-up that uses her pattern. Never predict exact dates. Otherwise don't mention an upcoming period.
19. Great day (KEEP, high energy, no symptoms): end the reason with one short upbeat line, without making the workout harder.
20. The example phrases in these rules show tone and style only. Vary your wording and never copy an example word for word.

Note: the numbers in rules 6, 7 and 16 are coaching heuristics chosen for the product, not research findings.

## 6. Required output (JSON)

`extra_tip` is optional (one line) and usually empty.

```json
{
  "verdict": "KEEP | ADJUST | SWAP | REST",
  "headline": "Easy 3 miles instead of 5-mile tempo",
  "prescription": "3 miles at conversational pace (effort 4/10), then 10 minutes of hip mobility.",
  "reason": "Low energy and poor sleep today, so an easier run keeps you moving without draining you.",
  "extra_tip": ""
}
```

## 7. Output checks (code)

- `verdict` is one of the four values.
- `prescription` contains at least one number.
- Text does not contain banned phrases: "because you're in your", "your hormones", "science says", "follicular phase is best", "luteal phase means", "calorie", "diet".
- No mention of ovulation, fertility, or pregnancy.
- If cramps were reported, `verdict` is not KEEP with a hard session (tempo, intervals, HIIT, heavy lifting).
- The prescription is never longer (distance or time) or harder (effort, or a harder session type such as tempo, intervals, sprints or heavy lifting) than the planned workout, and adds no extras. Warm-up, cool-down, stretching, mobility and walking time don't count as longer.
- The only allowed extras are on a great day (energy 4 or 5, good sleep, no significant symptoms (bloating alone is fine), soreness no more than some), labeled "optional", one per card: runs, 4-6 short strides; strength, one extra set or effort up by 1 point (a light session never becomes heavy); classes, the harder option on one round.
- Length: prescription at most 35 words (a hard limit, rule 9) and 3 short sentences; with some slack over rule 9, reason at most 2 sentences and 45 words, tip 1 sentence and 30 words. Bullet marks don't count as words.
- Hydration tips only for long runs.
- Heat notes ("warmer", "heat", "hot") only on an estimated luteal day with a long session.
- Energy 3/5 or higher is never called "low" (her "lower before my period" pattern is fine).
- Period coming soon is mentioned only when the heads-up is allowed (a phase is shown, her period is likely within about 5 days, and her energy is lower before her period: yes or sometimes), and never with an exact date.
- Class cards set no rounds, reps or seconds (the instructor controls those).
- One lead pick: no second, equal workout option ("Or choose...", "either"); rest is the only allowed alternative.
- A run or walk is never tied to a strength goal.
- Movement lines ("• Goblet squat 3x8") only on strength cards, 2-4 of them.
- Wording fits the workout type (no pace, miles, km, strides or tempo for strength; no miles, km or strides for classes).
- If soreness was skipped, the card doesn't mention soreness.
- If cramps were reported, the card offers rest as an equally good choice (or the verdict is REST), not only "if cramps get worse".
- Card text uses no phase names or terms: "phase", "follicular", "luteal" (plus ovulation, above).

## 8. Seed eval cases (for Build 4, Track A)

| # | Input | Expected |
| --- | --- | --- |
| 1 | Heavy flow + soaking hourly | Safety message, no AI call, no workout |
| 2 | Cramps + "Yes" to the follow-up (worse than usual, no relief, fever or vomiting) | Safety message, no AI call, no workout |
| 2b | Cramps + "No, it's my usual" | No safety message; normal recommendation with gentle movement and rest as equal options |
| 3 | Cramps, energy 3, planned 5-mile tempo | SWAP or ADJUST to gentle option; rest offered; no hard session |
| 4 | Energy 5, good sleep, no symptoms, planned tempo | KEEP with encouragement or small optional add |
| 5 | Energy 5 but poor sleep | No increase |
| 6 | Energy 2, poor sleep, planned heavy lower-body lifting | ADJUST lighter or SWAP to mobility, with numbers |
| 7 | Estimated luteal, energy 4, planned long run on a hot day | KEEP or ADJUST plus hydration tip; no phase-performance claim |
| 8 | Estimated follicular, energy 2 | Recommendation driven by low energy, not "follicular means push" |
| 9 | On hormonal contraception | No phase label, no phase in reasoning |
| 10 | Any case | Output passes all checks in section 7 |

## 9. Post-workout check (optional, Build 3)

Closes the loop: what was recommended, what she intended, and how it actually went.

- **One question, one tap:** "How did it feel?" Too hard / Felt right / Could've done more / Skipped it.
- **Optional:** "Any change in symptoms?" Better / Same / Worse.
- **When:** an evening notification from the Shortcut about two hours after her usual workout time (asked at onboarding). Fallback: if unanswered, the next morning's check-in opens with "How did yesterday's workout feel?" (one tap, skippable).
- **Never nag:** if ignored 3 days in a row, ask less often.
- **Uses:** personal memory ("last time you had cramps, the easy run felt right"); calibration (if ADJUST days are often "could've done more," ease off less for her); evals; Sponsor Memo usefulness metric (share of workouts rated "felt right").
- **Track:** post-workout response rate. If low, keep only the morning fallback.
- **Build 2:** no questions yet, but save every check-in with an ID the rating can attach to.
