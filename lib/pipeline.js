// The check-in pipeline (research/recommendation-spec.md section 1), in this order:
//   1. Collect: the check-in has already passed validateCheckin (lib/checkin.js).
//   2. Safety screen in code (lib/safety.js). If a rule fires: save, stop.
//      The AI is NEVER called.
//   3. Build context: cycle day, estimated phase (or none), her patterns, today.
//   4. Call the AI (lib/ai.js) with the section 5 instructions.
//   5. Check the output (lib/checks.js). Fails → retry once, telling the AI what
//      was wrong. Fails again → the mock coach's card (source "mock-fallback"),
//      or, if even that fails the checks, the generic safe sentence below.
//      Over the app-wide daily AI limit (Build 5): no AI call at all, straight
//      to the mock coach's card (source "limit-fallback"), same checks.
//   6. Save the check-in and recommendation under a check-in ID. Her response
//      (Do this / Original plan / Something else / Rest) attaches to it later.

import { safetyScreen } from './safety.js';
import { cycleContext } from './cycle.js';
import { SYSTEM_PROMPT, buildContext, buildUserMessage, periodHeadsUpAllowed } from './prompt.js';
import { parseOutput, checkOutput } from './checks.js';
import { getRecommendation } from './ai.js';
import { mockRecommendation } from './mock-ai.js';
import { saveCheckin, takeAiSlot, takeWriteSlot } from './db.js';

// Section 1, step 5: shown when the AI's answer fails the checks twice.
export const FALLBACK_MESSAGE = 'Go with an easy version of your planned workout and listen to your body today';

const MAX_ATTEMPTS = 2; // first try + one retry

// `ai` can be swapped in tests (for example, a fake that records whether it was called).
// `ai` and `mock` can be swapped in tests (for example, a fake that records whether it was called).
export async function runCheckin({ userId, inviteId = null, profile, checkin, today }, { ai = getRecommendation, mock = mockRecommendation } = {}) {
  const cycle = cycleContext(profile, today);
  const cycleSummary = { cycleDay: cycle.cycleDay, phase: cycle.phase };

  // 2. Safety screen first.
  const safety = safetyScreen(checkin);
  // Save limit (lib/rate-limit.js): every check-in takes a write slot.
  const writeSlot = inviteId ? await takeWriteSlot(inviteId, 'checkin') : 'ok';
  if (writeSlot === 'invalid_invite') return { rateLimited: writeSlot };

  if (safety) {
    // The safety message is never blocked. Over the save limit it still
    // shows; that one check-in just isn't saved (checkinId null).
    const checkinId = writeSlot !== 'ok' ? null : await saveCheckin({
      userId, inviteId, date: today, checkin, cycle: cycleSummary,
      safety: safety.rules.map((r) => r.rule),
      recommendation: null, source: 'safety', attempts: 0,
    });
    return { checkinId, safety: safety.rules };
  }
  if (writeSlot !== 'ok') return { rateLimited: writeSlot };

  // AI rate limit (Build 3): checked only now, so safety-screen check-ins never
  // count. Over her own limits → nothing is saved and the AI is never called.
  // Over the app-wide daily limit ('global_day', Build 5) → still no AI call,
  // but she gets the rule-based coach's card instead of an error.
  let overAppLimit = false;
  if (inviteId) {
    const slot = await takeAiSlot(inviteId);
    if (slot === 'global_day') overAppLimit = true;
    else if (slot !== 'ok') return { rateLimited: slot };
  }

  // 3. Context, 4. AI, 5. checks (retry once).
  const context = buildContext(profile, checkin, cycle);
  const user = buildUserMessage(context);
  const checkContext = { phase: cycle.phase, periodHeadsUp: periodHeadsUpAllowed(context) };
  let recommendation = null;
  let model = null;
  const usage = { tokensIn: 0, tokensOut: 0, cost: 0 };
  const failures = [];
  const rejected = []; // answers that failed the checks, kept so they can be reviewed
  let attempts = 0;

  while (!overAppLimit && attempts < MAX_ATTEMPTS && !recommendation) {
    attempts++;
    try {
      // On the retry, tell the AI what was wrong with its first answer (if it gave one).
      const last = rejected.at(-1);
      const retry = attempts > 1 && last ? { previous: last.text, problems: last.problems } : null;
      const reply = await ai({ system: SYSTEM_PROMPT, user, context, retry });
      model = reply.model;
      usage.tokensIn += reply.usage?.tokensIn ?? 0;
      usage.tokensOut += reply.usage?.tokensOut ?? 0;
      usage.cost += reply.usage?.cost ?? 0;
      const result = checkOutput(parseOutput(reply.text), checkin, checkContext);
      if (result.ok) recommendation = result.recommendation;
      else {
        failures.push(result.errors);
        rejected.push({ text: reply.text, problems: result.errors });
      }
    } catch (err) {
      failures.push([`AI call failed: ${err.message}`]);
    }
    // A note in the server window (never the key or her answers) so problems are visible.
    if (!recommendation) console.warn(`[CycleSync] AI attempt ${attempts} failed: ${failures.at(-1).join('; ')}`);
  }

  let source = recommendation ? (model === 'mock' ? 'mock' : 'ai') : 'fallback';

  // Fallback 1: the mock coach's specific, rule-based card, if it passes the same checks.
  if (!recommendation) {
    const backup = checkOutput(mock(context), checkin, checkContext);
    if (backup.ok) {
      recommendation = backup.recommendation;
      source = overAppLimit ? 'limit-fallback' : 'mock-fallback';
    }
  }
  // Fallback 2: the generic safe sentence (section 1).
  if (!recommendation) {
    recommendation = { verdict: null, headline: FALLBACK_MESSAGE, prescription: null, reason: null, extra_tip: null };
  }

  // 6. Save.
  const checkinId = await saveCheckin({
    userId, inviteId, date: today, checkin, cycle: cycleSummary,
    safety: null, recommendation, source, attempts, failures, rejected, model, usage,
  });
  // Who wrote the card, for the line on it (Build 5): 'ai' only when the AI's
  // own answer passed the checks; every other card is the built-in coach's
  // (the rule-based mock, its fallback, the over-the-limit card, or the
  // generic safe sentence).
  const author = source === 'ai' ? 'ai' : 'coach';
  return { checkinId, recommendation, cycle: cycleSummary, author };
}
