// "Your month" (lib/month.js): calendar range, period markers and takeaways.
// Pure functions: no data file, nothing saved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { monthRange, monthView, takeaways, addDays, MIN_CHECKINS } from '../lib/month.js';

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
  assert.match(t[0], /^5 check-ins since Nov 8\.$/);
  assert.equal(t[1], 'You followed 2 of the 3 recommendations you answered.', 'only cards she tapped a response on count');
});

test('"You followed": every card answered → the short wording', () => {
  const range = monthRange(natural(10), TODAY);
  const t = takeaways({ range, periodStart: null, days: [day(1, 'do_this'), day(2, 'rest'), day(3, 'do_this'), day(4, null, 'run', null)] });
  assert.equal(t[1], 'You followed 2 of 3 recommendations.', 'a safety-screen check-in has no card to answer');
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
  const say = (rests) => takeaways({ range, periodStart: p.lastPeriodStart, days: [...base, ...rests] })[2];
  assert.equal(say([day(2, 'rest')]), 'Your rest day was in the week before or the start of your period.');
  assert.equal(say([day(25, 'rest'), day(2, 'rest')]), 'Both your rest days were in the week before or the start of your period.');
  assert.equal(say([day(25, 'rest'), day(24, 'rest'), day(1, 'rest')]), 'All 3 of your rest days were in the week before or the start of your period.');
});

test('one rest day away from any period start → no rest line; the most common workout instead', () => {
  const p = natural(26);
  const range = monthRange(p, TODAY);
  const t = takeaways({ range, periodStart: p.lastPeriodStart, days: [day(15, 'rest'), day(2, 'rest'), day(3, 'do_this', 'strength'), day(4, 'do_this')] });
  assert.equal(t[2], 'Runs were your most common workout (3 of 4).');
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
