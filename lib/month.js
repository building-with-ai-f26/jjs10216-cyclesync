// "Your month" (Build 5): the calendar range, the period markers and the
// short takeaways under the calendar. All computed here in code from her own
// check-ins, never by the AI, and never sent to the AI.
//
// - Weeks run Sunday to Saturday. The calendar starts on the Sunday on or
//   before the day 27 days ago (so at least the last 4 weeks show) and ends
//   on the Saturday after today, or after the next expected period start if
//   that is within 4 weeks.
// - "Period started": the start date she last logged. Always shown: it's her
//   own date, not an estimate.
// - "Next period (est.)": last start + cycle length. Shown only when the app
//   shows a phase today (cycleContext): never with hormonal contraception,
//   "prefer not to say", or a late period. Period takeaways follow the same rule.
// - Takeaways only when she has at least MIN_CHECKINS check-ins in view.
//   Descriptive only: no medical claims, never "because of your phase".

import { cycleContext } from './cycle.js';

export const MIN_CHECKINS = 3;
export const MAX_TAKEAWAYS = 3;
const PAST_DAYS = 27; // today + 27 days before it = 4 weeks
const AHEAD_DAYS = 28; // the next expected start is drawn only if it's this close

const WORKOUT_PLURAL = { run: 'Runs', strength: 'Strength sessions', class: 'Classes', walk_yoga: 'Walks or yoga' };

export function addDays(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
const weekday = (iso) => new Date(`${iso}T00:00:00Z`).getUTCDay(); // 0 = Sunday
const daysBetween = (a, b) => (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000;
export const shortDate = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

// The first and last day of the calendar, and the next expected start (or null).
export function monthRange(profile, today) {
  const cycle = cycleContext(profile, today);
  const estimatesShown = cycle.phase !== null;
  const nextPeriodEst = estimatesShown ? addDays(profile.lastPeriodStart, profile.cycleLength) : null;
  const earliest = addDays(today, -PAST_DAYS);
  const start = addDays(earliest, -weekday(earliest));
  const drawNext = nextPeriodEst && daysBetween(today, nextPeriodEst) <= AHEAD_DAYS;
  const last = drawNext && nextPeriodEst > today ? nextPeriodEst : today;
  const end = addDays(last, 6 - weekday(last));
  return { start, end, estimatesShown, nextPeriodEst, nextPeriodLater: nextPeriodEst && !drawNext ? nextPeriodEst : null };
}

// days: her check-ins in view, one per date (the latest), each { date, response, workout, verdict }.
export function takeaways({ days, range, periodStart }) {
  if (days.length < MIN_CHECKINS) return [];
  const out = [];
  out.push(`${days.length} check-ins since ${shortDate(range.start)}.`);

  // "Followed": only check-ins where she tapped a response count. Every card
  // answered → the short wording; some not → "...you answered"; none
  // answered, or none followed → skipped.
  const cards = days.filter((d) => d.verdict || d.response);
  const answered = cards.filter((d) => d.response);
  const followed = answered.filter((d) => d.response === 'do_this').length;
  if (answered.length > 0 && followed > 0) {
    out.push(answered.length === cards.length
      ? `You followed ${followed} of ${answered.length} recommendation${answered.length === 1 ? '' : 's'}.`
      : `You followed ${followed} of the ${answered.length} recommendation${answered.length === 1 ? '' : 's'} you answered.`);
  }

  const rests = days.filter((d) => d.response === 'rest');
  const starts = [periodStart, range.nextPeriodEst].filter(Boolean);
  // "Around a period": in the 7 days before a period start, or on its first 2 days.
  const nearStart = (date) => starts.some((s) => {
    const before = daysBetween(date, s);
    return (before >= 0 && before <= 7) || (before < 0 && before >= -1);
  });
  if (range.estimatesShown && rests.length > 0 && rests.every((d) => nearStart(d.date))) {
    const who = rests.length === 1 ? 'Your rest day was'
      : rests.length === 2 ? 'Both your rest days were'
      : `All ${rests.length} of your rest days were`;
    out.push(`${who} in the week before or the start of your period.`);
  } else {
    const counts = {};
    for (const d of days) if (WORKOUT_PLURAL[d.workout]) counts[d.workout] = (counts[d.workout] ?? 0) + 1;
    const ranked = Object.entries(counts).sort((a, b) => b[1] - a[1]);
    if (ranked.length && ranked[0][1] >= 2 && ranked[0][1] > (ranked[1]?.[1] ?? 0)) {
      out.push(`${WORKOUT_PLURAL[ranked[0][0]]} were your most common workout (${ranked[0][1]} of ${days.length}).`);
    }
  }
  return out.slice(0, MAX_TAKEAWAYS);
}

// Everything the "Your month" tab needs. checkins: from listCheckins(), oldest
// first; several on one day → the latest counts.
export function monthView(profile, today, checkins) {
  const range = monthRange(profile, today);
  const latest = new Map();
  for (const c of checkins) {
    if (c.date >= range.start && c.date <= today) latest.set(c.date, c);
  }
  const days = [...latest.values()].map(({ date, verdict, response, workout }) => ({ date, verdict, response, workout }));
  return {
    today,
    start: range.start,
    end: range.end,
    periodStart: profile.lastPeriodStart,
    nextPeriodEst: range.nextPeriodLater ? null : range.nextPeriodEst,
    nextPeriodLater: range.nextPeriodLater,
    days,
    enough: days.length >= MIN_CHECKINS,
    takeaways: takeaways({ days, range, periodStart: profile.lastPeriodStart }),
  };
}
