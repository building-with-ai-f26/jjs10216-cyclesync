// "Your month" (lib/month.js): calendar range, period markers and takeaways.
// Pure functions: no data file, nothing saved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { monthRange, monthView, takeaways, addDays, MIN_CHECKINS, dayStatus, checkinSentence } from '../lib/month.js';

const TODAY = '2026-12-06'; // a Sunday
const natural = (cycleDay, cycleLength = 28) => ({
  lastPeriodStart: addDays(TODAY, -(cycleDay - 1)), cycleLength, contraception: 'no',
  patterns: { energyLowerBeforePeriod: 'sometimes', crampsAffectWorkouts: 'sometimes' }, workoutDays: ['mon'], goal: 'feel_good',
});
const day = (daysAgo, response, workout = 'run', verdict = 'KEEP') => ({ date: addDays(TODAY, -daysAgo), response, workout, verdict });
const sunday = (iso) => new Date(`${iso}T00:00:00Z`).getUTCDay() === 0;
const saturday = (iso) => new Date(`${iso}T00:00:00Z`).getUTCDay() === 6;

// ---------- Range ----------

test('the calendar covers at least the last 4 weeks, Sunday to Saturday', () => {
  for (const today of ['2026-12-06', '2026-12-09', '2026-12-12', '2027-01-01']) {
    const r = monthRange(natural(10), today);
    assert.ok(sunday(r.start) && saturday(r.end), today);
    assert.ok(r.start <= addDays(today, -27) && r.start > addDays(today, -34), today);
    assert.ok(r.end >= today, today);
  }
});

test('the next expected period start is on the calendar when it is within 4 weeks', () => {
  const r = monthRange(natural(26), TODAY);
  assert.equal(r.nextPeriodEst, addDays(TODAY, 3));
  assert.ok(r.end >= r.nextPeriodEst && saturday(r.end));
  const early = monthRange(natural(3), TODAY); // next start 26 days away
  assert.equal(early.nextPeriodEst, addDays(TODAY, 26));
  assert.ok(early.end >= early.nextPeriodEst);
});

test('a long cycle: the next start more than 4 weeks away → not drawn, given as a line instead', () => {
  const v = monthView(natural(2, 45), TODAY, []);
  assert.equal(v.nextPeriodEst, null);
  assert.equal(v.nextPeriodLater, addDays(TODAY, 44));
  assert.ok(v.end < v.nextPeriodLater);
});

// ---------- Contraception rule: same as the phase today ----------

for (const [label, profile] of [
  ['hormonal contraception', { ...natural(26), contraception: 'yes' }],
  ['prefer not to say', { ...natural(26), contraception: 'prefer_not_to_say' }],
  ['a late period (day 33 of 28)', natural(33)],
]) {
  test(`${label}: no expected-period marker, "Period started" still shown, no period takeaway`, () => {
    const days = [day(1, 'rest'), day(2, 'do_this'), day(3, 'rest'), day(4, 'do_this')];
    const v = monthView(profile, TODAY, days);
    assert.equal(v.nextPeriodEst, null);
    assert.equal(v.nextPeriodLater, null);
    assert.equal(v.periodStart, profile.lastPeriodStart, 'her own logged date is still shown');
    assert.ok(v.takeaways.every((t) => !/period/i.test(t)), v.takeaways.join(' | '));
    assert.ok(saturday(v.end) && v.end < addDays(TODAY, 7), 'ends this week');
  });
}

// ---------- Days ----------

test('days outside the calendar or in the future are dropped; several on one day → the latest', () => {
  const v = monthView(natural(10), TODAY, [
    day(40, 'do_this'), day(2, 'rest'), day(2, 'do_this', 'class'), day(-1, 'do_this'),
  ]);
  assert.deepEqual(v.days, [{ date: addDays(TODAY, -2), verdict: 'KEEP', response: 'do_this', workout: 'class' }]);
});

// ---------- Takeaways ----------

test(`fewer than ${MIN_CHECKINS} check-ins → no takeaways (the empty state)`, () => {
  const v = monthView(natural(10), TODAY, [day(1, 'do_this'), day(2, 'rest')]);
  assert.equal(v.enough, false);
  assert.deepEqual(v.takeaways, []);
});

test('count and "You followed X of Y": safety-screen check-ins are not recommendations', () => {
  const range = monthRange(natural(10), TODAY);
  const t = takeaways({
    range, periodStart: natural(10).lastPeriodStart,
    days: [day(1, 'do_this'), day(2, 'do_this'), day(3, null, 'run', null), day(4, 'something_else'), day(5, null)],
  });
  assert.equal(t[0], 'You followed 2 of the 3 recommendations you answered.', 'only cards she tapped a response on count');
  assert.match(t[1], /^5 check-ins since Nov 8\.$/);
});

test('"You followed": every card answered → the short wording', () => {
  const range = monthRange(natural(10), TODAY);
  const t = takeaways({ range, periodStart: null, days: [day(1, 'do_this'), day(2, 'rest'), day(3, 'do_this'), day(4, null, 'run', null)] });
  assert.equal(t[0], 'You followed 2 of 3 recommendations.', 'a safety-screen check-in has no card to answer');
});

test('"You followed" is left out when she followed none of the cards she answered', () => {
  const range = monthRange(natural(10), TODAY);
  const t = takeaways({ range, periodStart: null, days: [day(1, 'rest'), day(2, 'something_else'), day(3, 'original_plan')] });
  assert.ok(t.every((x) => !x.startsWith('You followed')), t.join(' | '));
});

test('"You followed" is left out when she answered none of her cards', () => {
  const range = monthRange(natural(10), TODAY);
  const t = takeaways({ range, periodStart: null, days: [day(1, null), day(2, null), day(3, null)] });
  assert.ok(t.every((x) => !x.startsWith('You followed')), t.join(' | '));
});

test('rest days around a period: 1, 2 and 3+ get their own wording', () => {
  const p = natural(26); // started 25 days ago, next est. in 3 days
  const range = monthRange(p, TODAY);
  const base = [day(10, 'do_this'), day(11, 'do_this'), day(12, 'do_this')];
  const say = (rests) => takeaways({ range, periodStart: p.lastPeriodStart, days: [...base, ...rests] });
  assert.equal(say([day(2, 'rest')])[0], 'Your rest day came just before or at the start of your period.');
  assert.equal(say([day(25, 'rest'), day(2, 'rest')])[0], 'Both your rest days came just before or at the start of your period.');
  assert.equal(say([day(25, 'rest'), day(24, 'rest'), day(1, 'rest')])[0], 'All 3 of your rest days came just before or at the start of your period.');
});

test('takeaways, strongest first: the rest line, then "followed", then the count', () => {
  const p = natural(26);
  const range = monthRange(p, TODAY);
  const t = takeaways({ range, periodStart: p.lastPeriodStart, days: [day(2, 'rest'), day(3, 'do_this'), day(4, 'do_this')] });
  assert.deepEqual(t, [
    'Your rest day came just before or at the start of your period.',
    'You followed 2 of 3 recommendations.',
    '3 check-ins since Nov 8.',
  ]);
});

// ---------- Bug (Dec 7): "Do this" on a REST card is a rest day ----------
test('"Do this" on a REST card counts as Rested: status, rest takeaway and sentence', () => {
  assert.equal(dayStatus({ verdict: 'REST', response: 'do_this' }), 'rested');
  assert.equal(dayStatus({ verdict: 'KEEP', response: 'do_this' }), 'followed');
  assert.equal(dayStatus({ verdict: 'ADJUST', response: 'rest' }), 'rested');
  assert.equal(dayStatus({ verdict: 'KEEP', response: 'original_plan' }), 'changed');
  assert.equal(dayStatus({ verdict: 'SWAP', response: 'something_else' }), 'changed');
  assert.equal(dayStatus({ verdict: null, response: null }), 'checked');
  assert.equal(dayStatus(undefined), null);

  const p = natural(26);
  const range = monthRange(p, TODAY);
  const restCard = day(2, 'do_this', 'strength', 'REST');
  const t = takeaways({ range, periodStart: p.lastPeriodStart, days: [restCard, day(10, 'do_this'), day(11, 'do_this')] });
  assert.equal(t[0], 'Your rest day came just before or at the start of your period.', 'counted as a rest day');
  assert.equal(t[1], 'You followed 3 of 3 recommendations.', 'and she still followed the card');

  const v = monthView(p, TODAY, [restCard]);
  const entry = v.calendar.find((d) => d.date === restCard.date);
  assert.equal(entry.status, 'rested');
  assert.match(entry.sentence, /You planned a strength session and rested, as CycleSync suggested\.$/);
});

// ---------- Plain sentences: tap-for-details and "Last 7 days" ----------
test('one sentence per check-in, no colons', () => {
  const say = (response, workout = 'run', verdict = 'KEEP') => checkinSentence({ response, workout, verdict });
  assert.equal(say('do_this'), "You planned a run and followed CycleSync's suggestion.");
  assert.equal(say('do_this', 'strength', 'REST'), 'You planned a strength session and rested, as CycleSync suggested.');
  assert.equal(say('original_plan'), 'You planned a run and kept your original plan.');
  assert.equal(say('something_else', 'class'), 'You planned a class and did something else.');
  assert.equal(say('rest'), 'You planned a run and took a rest day.');
  assert.equal(say(null, 'walk_yoga', null), "You checked in for a walk or yoga but didn't pick an option.");
  for (const r of ['do_this', 'original_plan', 'something_else', 'rest', null]) assert.ok(!say(r).includes(':'));
});

test('the details line starts with the date, then period and estimate notes', () => {
  const p = natural(26); // started Nov 11 (25 days ago); next est. Dec 9
  const v = monthView(p, TODAY, [{ date: '2026-11-11', verdict: 'KEEP', response: 'rest', workout: 'class' }]);
  const at = (date) => v.calendar.find((d) => d.date === date);
  assert.equal(at('2026-11-11').sentence, 'Wednesday, Nov 11. You planned a class and took a rest day. Your period started.');
  assert.equal(at('2026-11-11').period, true);
  assert.equal(at(TODAY).sentence, 'Today, Sunday Dec 6. No check-in.');
  assert.equal(at('2026-11-23').sentence, 'Monday, Nov 23. No check-in.');
  assert.equal(at('2026-12-09').sentence, 'Wednesday, Dec 9. Your next period may start around this day (estimate).');
  assert.equal(at('2026-12-09').expected, true);
  assert.equal(at('2026-12-08').sentence, 'Tuesday, Dec 8.', 'a future day with nothing on it');
});

test('no estimate sentence or dashed circle when the phase is hidden (hormonal contraception)', () => {
  const v = monthView({ ...natural(26), contraception: 'yes' }, TODAY, []);
  assert.ok(v.calendar.every((d) => !d.expected && !d.sentence.includes('estimate')));
  assert.ok(v.calendar.some((d) => d.period), 'her own logged start still shows');
});

test('"Last 7 days": days with a check-in, newest first, today included; empty when none', () => {
  const p = natural(10);
  const v = monthView(p, TODAY, [
    { date: addDays(TODAY, -7), verdict: 'KEEP', response: 'do_this', workout: 'run' }, // 8 days ago counting today: out
    { date: addDays(TODAY, -6), verdict: 'KEEP', response: 'do_this', workout: 'run' },
    { date: addDays(TODAY, -2), verdict: 'REST', response: 'do_this', workout: 'class' },
    { date: TODAY, verdict: null, response: null, workout: 'walk_yoga' },
  ]);
  assert.deepEqual(v.lastWeek, [
    "Today, Sunday Dec 6. You checked in for a walk or yoga but didn't pick an option.",
    'Friday, Dec 4. You planned a class and rested, as CycleSync suggested.',
    "Monday, Nov 30. You planned a run and followed CycleSync's suggestion.",
  ]);
  assert.deepEqual(monthView(p, TODAY, []).lastWeek, []);
});

test('one rest day away from any period start → no rest line; the most common workout instead', () => {
  const p = natural(26);
  const range = monthRange(p, TODAY);
  const t = takeaways({ range, periodStart: p.lastPeriodStart, days: [day(15, 'rest'), day(2, 'rest'), day(3, 'do_this', 'strength'), day(4, 'do_this')] });
  assert.equal(t[2], 'Runs were your most common workout (3 of 4).');
});

test('most common workout: only with 3+ check-ins AND more than half of them', () => {
  const range = monthRange(natural(10), TODAY);
  const line = (days) => takeaways({ range, periodStart: null, days }).find((t) => t.includes('most common'));
  assert.equal(line([day(1, null), day(2, null), day(3, null, 'class'), day(4, null, 'strength'), day(5, null, 'walk_yoga')]), undefined, '2 of 5: too weak');
  assert.equal(line([day(1, null), day(2, null), day(3, null), day(4, null, 'class'), day(5, null, 'strength'), day(6, null, 'walk_yoga')]), undefined, '3 of 6: not more than half');
  assert.equal(line([day(1, null), day(2, null), day(3, null), day(4, null, 'class'), day(5, null, 'strength')]), 'Runs were your most common workout (3 of 5).');
});

test('no clear most common workout (a tie) → no workout line', () => {
  const range = monthRange(natural(10), TODAY);
  const t = takeaways({ range, periodStart: null, days: [day(1, 'do_this', 'run'), day(2, 'do_this', 'class'), day(3, 'do_this', 'run'), day(4, 'do_this', 'class')] });
  assert.equal(t.length, 2);
});

test('takeaways never make medical or phase claims', () => {
  const p = natural(26);
  const range = monthRange(p, TODAY);
  const days = [day(25, 'rest'), day(2, 'rest'), day(3, 'do_this'), day(4, 'do_this'), day(5, 'something_else')];
  const all = takeaways({ range, periodStart: p.lastPeriodStart, days }).join(' ');
  assert.doesNotMatch(all, /luteal|follicular|menstrual|phase|because|hormone|doctor|should|injur|perform/i);
});
