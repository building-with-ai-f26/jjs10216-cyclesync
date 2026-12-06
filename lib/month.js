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
// - Each day has one status (dayStatus): followed, changed, rested, checked
//   (checked in, no button tapped), or none. "Do this" on a REST card counts
//   as rested: that's what she did (bug, Dec 7).
// - The tap-for-details sentences and "Last 7 days" are built here too, so
//   the page only displays them.

import { cycleContext } from './cycle.js';

export const MIN_CHECKINS = 3;
export const MAX_TAKEAWAYS = 3;
const PAST_DAYS = 27; // today + 27 days before it = 4 weeks
const AHEAD_DAYS = 28; // the next expected start is drawn only if it's this close

const WORKOUT_PLURAL = { run: 'Runs', strength: 'Strength sessions', class: 'Classes', walk_yoga: 'Walks or yoga' };
const A_WORKOUT = { run: 'a run', strength: 'a strength session', class: 'a class', walk_yoga: 'a walk or yoga' };
const LAST_DAYS = 7;

// What she did that day, from her latest check-in.
export function dayStatus(c) {
  if (!c) return null;
  if (c.response === 'rest' || (c.response === 'do_this' && c.verdict === 'REST')) return 'rested';
  if (c.response === 'do_this') return 'followed';
  if (c.response === 'original_plan' || c.response === 'something_else') return 'changed';
  return 'checked';
}

// One plain sentence about a check-in, no colons.
export function checkinSentence(c) {
  const w = A_WORKOUT[c.workout] ?? 'a workout';
  if (c.response === 'do_this') {
    return c.verdict === 'REST' ? `You planned ${w} and rested, as CycleSync suggested.` : `You planned ${w} and followed CycleSync's suggestion.`;
  }
  if (c.response === 'original_plan') return `You planned ${w} and kept your original plan.`;
  if (c.response === 'something_else') return `You planned ${w} and did something else.`;
  if (c.response === 'rest') return `You planned ${w} and took a rest day.`;
  return `You checked in for ${w} but didn't pick an option.`;
}

// "Sunday, Nov 23." or "Today, Sunday Dec 6."
export function datePrefix(date, today) {
  const d = new Date(`${date}T00:00:00Z`);
  const weekdayName = d.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
  return date === today ? `Today, ${weekdayName} ${shortDate(date)}.` : `${weekdayName}, ${shortDate(date)}.`;
}

// The details line for one calendar day.
export function daySentence({ date, today, checkin, periodStart, nextPeriodEst }) {
  const parts = [datePrefix(date, today)];
  if (checkin) parts.push(checkinSentence(checkin));
  else if (date <= today) parts.push('No check-in.');
  if (date === periodStart) parts.push('Your period started.');
  if (date === nextPeriodEst) parts.push('Your next period may start around this day (estimate).');
  return parts.join(' ');
}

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
// Strongest first: the cycle/rest line (when it shows), "followed", the count.
// When there's no rest line, the most common workout comes last instead, but
// only when it's a real pattern: 3 or more check-ins AND more than half of them.
export function takeaways({ days, range, periodStart }) {
  if (days.length < MIN_CHECKINS) return [];
  const out = [];

  const rests = days.filter((d) => dayStatus(d) === 'rested');
  const starts = [periodStart, range.nextPeriodEst].filter(Boolean);
  // "Around a period": in the 7 days before a period start, or on its first 2 days.
  const nearStart = (date) => starts.some((s) => {
    const before = daysBetween(date, s);
    return (before >= 0 && before <= 7) || (before < 0 && before >= -1);
  });
  const restLine = range.estimatesShown && rests.length > 0 && rests.every((d) => nearStart(d.date));
  if (restLine) {
    const who = rests.length === 1 ? 'Your rest day came'
      : rests.length === 2 ? 'Both your rest days came'
      : `All ${rests.length} of your rest days came`;
    out.push(`${who} just before or at the start of your period.`);
  }

  // "Followed": only check-ins where she tapped a response count ("Do this" on
  // a REST card too: she followed it). Every card answered → the short
  // wording; some not → "...you answered"; none answered or none followed → skipped.
  const cards = days.filter((d) => d.verdict || d.response);
  const answered = cards.filter((d) => d.response);
  const followed = answered.filter((d) => d.response === 'do_this').length;
  if (answered.length > 0 && followed > 0) {
    out.push(answered.length === cards.length
      ? `You followed ${followed} of ${answered.length} recommendation${answered.length === 1 ? '' : 's'}.`
      : `You followed ${followed} of the ${answered.length} recommendation${answered.length === 1 ? '' : 's'} you answered.`);
  }

  out.push(`${days.length} check-ins since ${shortDate(range.start)}.`);

  if (!restLine) {
    const counts = {};
    for (const d of days) if (WORKOUT_PLURAL[d.workout]) counts[d.workout] = (counts[d.workout] ?? 0) + 1;
    const ranked = Object.entries(counts).sort((x, y) => y[1] - x[1]);
    if (ranked.length && ranked[0][1] >= 3 && ranked[0][1] > days.length / 2) {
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
  const nextPeriodEst = range.nextPeriodLater ? null : range.nextPeriodEst;
  const periodStart = profile.lastPeriodStart;

  // One entry per calendar day: its status, markers and details sentence.
  const calendar = [];
  for (let date = range.start; date <= range.end; date = addDays(date, 1)) {
    const checkin = latest.get(date);
    calendar.push({
      date,
      status: dayStatus(checkin),
      period: date === periodStart,
      expected: date === nextPeriodEst,
      sentence: daySentence({ date, today, checkin, periodStart, nextPeriodEst }),
    });
  }
  // "Last 7 days": days with a check-in, newest first.
  const weekStart = addDays(today, -(LAST_DAYS - 1));
  const lastWeek = calendar.filter((d) => d.status && d.date >= weekStart && d.date <= today).reverse().map((d) => d.sentence);

  return {
    today,
    start: range.start,
    end: range.end,
    periodStart,
    nextPeriodEst,
    nextPeriodLater: range.nextPeriodLater,
    days,
    calendar,
    lastWeek,
    enough: days.length >= MIN_CHECKINS,
    takeaways: takeaways({ days, range, periodStart: profile.lastPeriodStart }),
  };
}
