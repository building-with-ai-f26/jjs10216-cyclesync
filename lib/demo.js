// The demo path (Build 5): a stranger taps "Try the demo" and gets their OWN
// fresh copy of a made-up "Demo profile", so visitors never see each other's
// check-ins. Each copy is a new invite flagged is_demo, made by the server.
//
// Everything here is made up. The same "today" always gives the same data,
// so tests can check it.
//
// - The profile: late 20s, half-marathon training, runs + strength + classes,
//   28-day cycle, no hormonal contraception, energy and cramps "sometimes".
// - Today is day 26 of 28: estimated luteal, period likely in about 2-3 days,
//   so today's card can give the period heads-up and the "period due" prompt shows.
// - 20 sample check-ins over the past 4 weeks: 14 "Do this", 4 "Something
//   else", 2 "Rest". Their cards come from the rule-based coach
//   (lib/mock-ai.js) and pass the same output checks as the AI's.
//
// Limits: at most DEMO_LIMITS.perDay new copies in 24 hours, app-wide
// (create_demo_copy() in supabase/schema.sql). Each copy also gets only
// AI_LIMITS.demoPerDay AI check-ins a day (take_ai_slot()).

import { cycleContext } from './cycle.js';
import { buildContext, periodHeadsUpAllowed } from './prompt.js';
import { checkOutput } from './checks.js';
import { mockRecommendation } from './mock-ai.js';
import { validateProfile } from './profile.js';

export const DEMO_LIMITS = { perDay: 150 };
export const DEMO_LABEL = 'demo';
export const DEMO_CYCLE_DAY = 26;
export const DEMO_FULL_MESSAGE = 'The demo is full for today. Please try again tomorrow.';
export const DEMO_UNAVAILABLE_MESSAGE = "The demo isn't available right now. Please try again in a few minutes.";

const DAY_MS = 86_400_000;

// YYYY-MM-DD, n days before `today` (also YYYY-MM-DD).
export function daysBefore(today, n) {
  const [y, m, d] = today.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d) - n * DAY_MS).toISOString().slice(0, 10);
}

export function demoProfile(today) {
  const result = validateProfile({
    lastPeriodStart: daysBefore(today, DEMO_CYCLE_DAY - 1),
    cycleLength: 28,
    contraception: 'no',
    patterns: { energyLowerBeforePeriod: 'sometimes', crampsAffectWorkouts: 'sometimes' },
    workoutDays: ['mon', 'tue', 'thu', 'sat', 'sun'],
    goal: 'train_for_event',
  }, new Date(`${today}T12:00:00Z`));
  if (!result.ok) throw new Error(`Demo profile is invalid: ${result.error}`);
  return result.profile;
}

const run = (amount, kind) => ({ type: 'run', amount, unit: 'miles', kind });
const lift = (focus, load) => ({ type: 'strength', focus, load });
const cls = (classType) => ({ type: 'class', classType });
const feel = (energy, sleep, symptoms = ['none'], soreness = null) => ({ energy, sleep, symptoms, soreness });

// [days ago, planned workout, how she felt, what she tapped]
// Days 25 and 24 ago are her last period (cycle days 1-2): usual cramps.
const SAMPLE_DAYS = [
  [27, run(4, 'easy'), feel(3, 'ok'), 'do_this'],
  [26, lift('full', 'light'), feel(3, 'ok', ['fatigue']), 'something_else'],
  [25, cls('spin'), { ...feel(2, 'ok', ['cramps']), crampsUnusual: false }, 'rest'],
  [24, run(3, 'easy'), { ...feel(3, 'good', ['cramps']), crampsUnusual: false }, 'do_this'],
  [22, lift('lower', 'heavy'), feel(3, 'ok'), 'do_this'],
  [21, run(5, 'tempo'), feel(4, 'good'), 'do_this'],
  [18, run(8, 'long'), feel(4, 'good', ['none'], 'none'), 'do_this'],
  [17, lift('upper', 'heavy'), feel(4, 'ok', ['none'], 'some'), 'do_this'],
  [16, run(4, 'easy'), feel(5, 'good'), 'do_this'],
  [15, cls('barre'), feel(3, 'poor'), 'something_else'],
  [13, run(5, 'intervals'), feel(4, 'good'), 'do_this'],
  [12, lift('lower', 'heavy'), feel(4, 'good', ['none'], 'some'), 'do_this'],
  [11, run(10, 'long'), feel(4, 'good'), 'do_this'],
  [9, run(3, 'easy'), feel(3, 'ok', ['none'], 'a_lot'), 'do_this'],
  [8, cls('pilates'), feel(4, 'good'), 'do_this'],
  [6, run(6, 'tempo'), feel(2, 'poor', ['headache']), 'something_else'],
  [5, lift('full', 'light'), feel(3, 'ok'), 'do_this'],
  [4, run(11, 'long'), feel(3, 'ok', ['fatigue']), 'something_else'],
  [2, cls('spin'), feel(2, 'poor', ['fatigue']), 'rest'],
  [1, run(4, 'easy'), feel(3, 'ok', ['bloating']), 'do_this'],
];

// The sample check-ins, oldest first, in the same shape lib/pipeline.js saves
// (plus response, respondedAt and createdAt). userId and inviteId are added
// when the copy is saved.
export function sampleCheckins(today, profile = demoProfile(today)) {
  return SAMPLE_DAYS.map(([daysAgo, workout, felt, response]) => {
    const date = daysBefore(today, daysAgo);
    // Days before her last period started belong to the cycle before it.
    const start = date >= profile.lastPeriodStart ? profile.lastPeriodStart : daysBefore(profile.lastPeriodStart, profile.cycleLength);
    const cycle = cycleContext({ ...profile, lastPeriodStart: start }, date);
    const checkin = { workout, ...felt };
    const context = buildContext(profile, checkin, cycle);
    const checked = checkOutput(mockRecommendation(context), checkin, { phase: cycle.phase, periodHeadsUp: periodHeadsUpAllowed(context) });
    if (!checked.ok) throw new Error(`Demo sample for ${daysAgo} days ago fails the output checks: ${checked.errors.join('; ')}`);
    const at = `${date}T07:30:00.000Z`;
    return {
      date, checkin, cycle: { cycleDay: cycle.cycleDay, phase: cycle.phase },
      safety: null, recommendation: checked.recommendation, source: 'sample', attempts: 0, model: null,
      response, respondedAt: at, createdAt: at,
    };
  });
}
