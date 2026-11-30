// Output checks (lib/checks.js, spec section 7): one pass and one fail per rule.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkOutput, parseOutput, BANNED_PHRASES, isHardSession } from '../lib/checks.js';

const good = {
  verdict: 'ADJUST',
  headline: 'Easy 3 miles instead of 5-mile tempo',
  prescription: '3 miles at conversational pace (effort 4/10), then 10 minutes of hip mobility.',
  reason: 'Poor sleep and heavy legs today, so an easier run keeps you moving without draining you.',
  extra_tip: '',
};
const tempo = { workout: { type: 'run', amount: 5, unit: 'miles', kind: 'tempo' }, symptoms: ['none'] };
const crampsTempo = { ...tempo, symptoms: ['cramps'] };

test('a good answer passes and keeps only the five fields', () => {
  const r = checkOutput({ ...good, extra: 'dropped' }, tempo);
  assert.equal(r.ok, true);
  assert.deepEqual(Object.keys(r.recommendation), ['verdict', 'headline', 'prescription', 'reason', 'extra_tip']);
  assert.equal(r.recommendation.extra_tip, null); // empty tip → none
});

test('verdict must be KEEP, ADJUST, SWAP or REST', () => {
  for (const v of ['KEEP', 'ADJUST', 'SWAP', 'REST']) assert.equal(checkOutput({ ...good, verdict: v }, tempo).ok, true, v);
  for (const v of ['MAYBE', 'keep', '', undefined]) assert.equal(checkOutput({ ...good, verdict: v }, tempo).ok, false, String(v));
});

test('prescription must contain a number', () => {
  assert.equal(checkOutput({ ...good, prescription: 'An easy jog, nice and slow.' }, tempo).ok, false);
  assert.equal(checkOutput({ ...good, prescription: 'An easy 20-minute jog.' }, tempo).ok, true);
});

for (const phrase of BANNED_PHRASES) {
  test(`banned phrase "${phrase}" fails, in any capitals and any field`, () => {
    assert.equal(checkOutput({ ...good, reason: `Okay so ${phrase.toUpperCase()} stuff.` }, tempo).ok, false);
    assert.equal(checkOutput({ ...good, extra_tip: `Note: ${phrase}.` }, tempo).ok, false);
  });
}

test("curly apostrophes don't sneak past the banned phrases", () => {
  assert.equal(checkOutput({ ...good, reason: 'Take it easy because you’re in your luteal days.' }, tempo).ok, false);
});

test('no mention of ovulation, fertility or pregnancy', () => {
  for (const word of ['ovulation', 'Ovulatory', 'fertile window', 'infertility', 'pregnant', 'pregnancy']) {
    assert.equal(checkOutput({ ...good, headline: `About ${word}` }, tempo).ok, false, word);
  }
});

test('cramps + KEEP + a hard session fails; gentler verdicts pass', () => {
  const restOk = { ...good, extra_tip: 'Resting is just as good a choice today.' }; // cramps days must offer rest
  assert.match(checkOutput({ ...restOk, verdict: 'KEEP' }, crampsTempo).errors.join(), /KEEP on a hard session with cramps/);
  assert.equal(checkOutput({ ...restOk, verdict: 'SWAP' }, crampsTempo).ok, true);
  // KEEP on an easy run with cramps isn't blocked by this rule.
  assert.equal(checkOutput({ ...restOk, verdict: 'KEEP' }, { ...crampsTempo, workout: { ...tempo.workout, kind: 'easy' } }).ok, true);
});

test('hard sessions: tempo, intervals, HIIT, heavy lifting', () => {
  assert.equal(isHardSession({ type: 'run', kind: 'tempo' }), true);
  assert.equal(isHardSession({ type: 'run', kind: 'intervals' }), true);
  assert.equal(isHardSession({ type: 'class', classType: 'hiit' }), true);
  assert.equal(isHardSession({ type: 'strength', load: 'heavy' }), true);
  assert.equal(isHardSession({ type: 'run', kind: 'long' }), false);
  assert.equal(isHardSession({ type: 'strength', load: 'light' }), false);
  assert.equal(isHardSession({ type: 'class', classType: 'pilates' }), false);
  assert.equal(isHardSession({ type: 'walk_yoga' }), false);
});

test('missing headline or reason fails', () => {
  assert.equal(checkOutput({ ...good, headline: '' }, tempo).ok, false);
  assert.equal(checkOutput({ ...good, reason: '   ' }, tempo).ok, false);
});

test('reading JSON from the reply text', () => {
  assert.deepEqual(parseOutput(JSON.stringify(good)), good);
  assert.deepEqual(parseOutput('Here you go:\n```json\n' + JSON.stringify(good) + '\n```'), good);
  assert.equal(parseOutput('Sorry, I cannot help.'), null);
  assert.equal(checkOutput(parseOutput('not json'), tempo).ok, false);
});

// ---------- Never longer or harder than planned (rule 7) ----------
import { checkWithinPlan, stridesAllowed } from '../lib/checks.js';

const run = (amount, unit, kind) => ({ type: 'run', amount, unit, kind });
const day = (workout, over = {}) => ({ workout, energy: 3, sleep: 'ok', symptoms: ['none'], soreness: null, ...over });
const greatDay = (workout) => day(workout, { energy: 5, sleep: 'good' });
const problems = (prescription, checkin, extra_tip = null) => checkWithinPlan({ prescription, extra_tip }, checkin);
const passes = (...args) => assert.deepEqual(problems(...args), []);
const fails = (pattern, ...args) => assert.match(problems(...args).join(' | '), pattern);

test('real case 5 answer: 3 + 1.5 + 3 = 7.5 miles on a 5-mile plan → longer', () => {
  fails(/longer than planned \(7\.5 miles vs 5 planned\)/,
    '3 miles easy to start, then 1.5 miles at a comfortable tempo (effort 6/10), finishing with 3 miles at conversational pace (effort 4/10); keep the tempo block shorter than planned.',
    day(run(5, 'miles', 'tempo'), { energy: 5, sleep: 'poor' }));
});

test('real case 7 answer: "the last 2 miles" is part of the 10, not extra → passes', () => {
  passes('10 miles at conversational pace (effort 4/10), with the last 2 miles allowed to settle to effort 5/10 if you feel good; walk breaks are fine if needed.',
    day(run(10, 'miles', 'long'), { energy: 4, sleep: 'good' }));
});

test('real case 4 answer: middle 3 miles + warm-up/cool-down + 4 strides on a great day → passes', () => {
  passes('5 miles with a 10-minute easy warm-up, tempo effort around 7/10 for the middle 3 miles, then 10 minutes easy cooldown. Optional: finish with 4 short strides (15 seconds each) at relaxed speed.',
    greatDay(run(5, 'miles', 'tempo')));
});

test('real case 3 answer: "or a 30-minute walk" and "skip all tempo or hard intervals" → passes', () => {
  passes('3 easy miles at conversational pace (effort 3/10), or a 30-minute walk if cramps feel worse once you start; skip all tempo or hard intervals today.',
    day(run(5, 'miles', 'tempo'), { symptoms: ['cramps'] }));
});

test('real case 9 answer: strides on an energy-3 day → not allowed', () => {
  fails(/strides are only allowed/,
    '3 miles at conversational pace (effort 4/10), with 4 short 20-second strides at the end at effort 6/10, walking 1 minute between each.',
    day(run(5, 'miles', 'tempo')));
});

test('a breakdown with a colon or "total" is read as the whole', () => {
  passes('5 miles: 1 mile easy, 3 miles at effort 7/10, 1 mile easy.', day(run(5, 'miles', 'tempo')));
  passes('1 mile warm-up, 3 miles at tempo (effort 7/10), 1 mile cool-down (5 miles total).', day(run(5, 'miles', 'tempo')));
  fails(/longer/, '6 miles total at effort 4/10.', day(run(5, 'miles', 'easy')));
});

test('distances in other units are converted', () => {
  fails(/longer than planned \(6 km/, '6 km easy (effort 4/10).', day(run(5, 'km', 'easy')));
  passes('3 miles easy (effort 4/10).', day(run(5, 'km', 'easy'))); // 4.8 km
  fails(/longer/, '10 km easy (effort 4/10).', day(run(5, 'miles', 'easy'))); // 6.2 miles
});

test('a run planned in minutes: more running time is longer; stretching/walking time is not', () => {
  const plan = day(run(30, 'minutes', 'easy'));
  fails(/longer than planned \(40 minutes/, '40 minutes easy (effort 4/10).', plan);
  fails(/longer than planned \(60 minutes/, '1 hour easy (effort 4/10).', plan);
  passes('25 minutes easy (effort 4/10), then 10 minutes of stretching.', plan);
  passes('20 minutes easy (effort 4/10) with a 10-minute warm-up walk.', plan);
});

test('harder: effort above what the plan involves', () => {
  fails(/harder than planned \(effort 7\/10/, '3 miles at effort 7/10.', day(run(5, 'miles', 'easy')));
  passes('3 miles at effort 4-5/10.', day(run(5, 'miles', 'easy')));
  fails(/harder/, 'Your usual session at effort 8/10.', day({ type: 'strength', focus: 'upper', load: 'light' }));
  fails(/harder/, 'Take the class at 8 out of 10.', day({ type: 'class', classType: 'pilates' }));
  passes('Ride at effort 7-8/10 on the climbs.', day({ type: 'class', classType: 'spin' }));
});

test('harder: a harder session type than planned (unless it says to skip it)', () => {
  fails(/harder than planned \("intervals"\)/, '3 miles easy, then 4 x 1-minute intervals (effort 5/10).', day(run(5, 'miles', 'easy')));
  passes('3 miles easy (effort 4/10). Skip the intervals today.', day(run(5, 'miles', 'easy')));
  passes('Easy 3 miles instead of your tempo (effort 4/10).', day(run(5, 'miles', 'easy')));
  fails(/harder than planned \("jog"\)/, 'A 20-minute easy jog (effort 4/10).', day({ type: 'walk_yoga' }));
  fails(/harder than planned \("heavy"\)/, 'Go heavy on squats: 3 sets of 5.', day({ type: 'strength', focus: 'lower', load: 'light' }));
  fails(/harder than planned \("jumps"\)/, 'Add some jumps between sets (effort 6/10).', day({ type: 'class', classType: 'barre' }));
});

test('extras are never allowed ("skip any extras" is fine)', () => {
  fails(/adds an extra \("extra"\)/, 'Do your session as planned (effort 6/10), plus an extra set.', day({ type: 'strength', focus: 'full', load: 'heavy' }));
  fails(/adds an extra/, '5 miles (effort 4/10).', greatDay(run(5, 'miles', 'easy')), 'If you feel good, add a bonus mile.');
  passes('5 miles as planned (effort 4/10).', day(run(5, 'miles', 'easy')), 'Skip any extras today.');
});

test('strides: 4-6, on a run, only on a great day', () => {
  const great = greatDay(run(5, 'miles', 'easy'));
  passes('5 miles easy (effort 4/10). Optional: add 4-6 short strides of 20 seconds at the end.', great);
  fails(/more than 6 strides/, '5 miles easy (effort 4/10), then 8 strides.', great);
  fails(/only allowed/, '5 miles easy (effort 4/10), then 4 strides.', { ...great, sleep: 'poor' });
  fails(/only allowed/, '5 miles easy (effort 4/10), then 4 strides.', { ...great, energy: 3 });
  fails(/only allowed/, '5 miles easy (effort 4/10), then 4 strides.', { ...great, soreness: 'a_lot' });
  fails(/only allowed/, '5 miles easy (effort 4/10), then 4 strides.', { ...great, symptoms: ['headache'] });
  passes('5 miles easy (effort 4/10). Optional: 4 strides at the end.', { ...great, symptoms: ['bloating'], soreness: 'some' });
  fails(/only allowed as an optional extra/, '5 miles easy (effort 4/10), then 4 strides.', great); // not labeled optional
  fails(/only allowed/, 'Your session as planned (effort 6/10), then 4 strides.', greatDay({ type: 'strength', focus: 'full', load: 'heavy' }));
  passes('5 miles easy (effort 4/10). No strides today.', day(run(5, 'miles', 'easy'), { sleep: 'poor' }));
});

test('stridesAllowed: energy 4-5, good sleep, no significant symptoms, soreness at most some', () => {
  const r = run(5, 'miles', 'easy');
  assert.equal(stridesAllowed({ workout: r, energy: 4, sleep: 'good', symptoms: ['none'], soreness: null }), true);
  assert.equal(stridesAllowed({ workout: r, energy: 3, sleep: 'good', symptoms: ['none'], soreness: null }), false);
  assert.equal(stridesAllowed({ workout: r, energy: 5, sleep: 'ok', symptoms: ['none'], soreness: null }), false);
});

test('a failing plan check fails the whole answer (so the pipeline retries)', () => {
  const r = checkOutput({ ...good, prescription: '7 miles at effort 4/10.' }, day(run(5, 'miles', 'tempo')));
  assert.equal(r.ok, false);
  assert.match(r.errors.join(), /longer than planned/);
});

// ---------- No phase names in the card (rule 10) ----------
test('phase names and terms fail in any card field', () => {
  for (const text of ['Estimated luteal phase plus a long run: bring water.', 'Great follicular energy!', 'At this phase of your cycle, rest.', 'Your menstrual phase is here.']) {
    assert.equal(checkOutput({ ...good, extra_tip: text }, tempo).ok, false, text);
    assert.equal(checkOutput({ ...good, reason: text }, tempo).ok, false, text);
  }
  const longRun = { ...tempo, workout: { type: 'run', amount: 10, unit: 'miles', kind: 'long' } };
  assert.equal(checkOutput({ ...good, extra_tip: 'Some women run a little warmer at this point in their cycle, so bring water.' }, longRun, { phase: 'luteal' }).ok, true);
  assert.equal(checkOutput({ ...good, reason: 'Menstrual cramps today, so keep it gentle.', extra_tip: 'Resting is just as good.' }, { ...tempo, symptoms: ['cramps'] }).ok, true);
});

test('"don\'t", "do not", "never" and "hold off on" count as skipping', () => {
  const plan = day(run(5, 'miles', 'tempo'), { energy: 5, sleep: 'poor' });
  passes("5 miles at effort 6/10. Don't add strides or extra miles today.", plan);
  passes('5 miles at effort 6/10. Do not add any extra distance.', plan);
  passes('5 miles at effort 6/10; never add strides on a short night.', plan);
  passes('5 miles at effort 6/10. Hold off on strides today.', plan);
  passes('5 miles at effort 6/10. Don’t add extra miles.', plan); // curly apostrophe
});

// ---------- Cramps day: rest as an equal choice ----------
import { offersRestAsEqual } from '../lib/checks.js';

test('cramps day: rest must be offered as an equal choice', () => {
  for (const ok of ['Choose one: an easy 20-30 minute walk at effort 3/10, or a full rest day with gentle stretching for 10 minutes.', '20 minutes of gentle yoga (effort 3/10), or rest. Both are good choices.', 'Resting is just as good today.', 'Rest is an equally good choice today.', 'An easy walk or rest: either is a good call.']) {
    assert.equal(offersRestAsEqual(ok), true, ok);
  }
  for (const bad of ['If cramps feel worse at any point, stop and take the day off instead.', 'A short walk or gentle yoga is an equally good option.', '3 easy miles (effort 3/10).', 'If it gets too uncomfortable, resting is just as good.']) {
    assert.equal(offersRestAsEqual(bad), false, bad);
  }
});

test('cramps day without rest as an equal choice fails the whole answer; a REST verdict is fine', () => {
  const cramps = { workout: { type: 'run', amount: 5, unit: 'miles', kind: 'tempo' }, energy: 3, sleep: 'ok', symptoms: ['cramps'], soreness: null };
  const easy = { verdict: 'ADJUST', headline: 'Easy 3 miles', prescription: '3 miles at effort 3/10. If cramps feel worse, stop and walk home.', reason: 'Cramps today.', extra_tip: '' };
  assert.match(checkOutput(easy, cramps).errors.join(), /offer rest as an equally good choice/);
  assert.equal(checkOutput({ ...easy, extra_tip: 'Resting is just as good a choice today.' }, cramps).ok, true);
  assert.equal(checkOutput({ ...easy, verdict: 'REST', prescription: 'Rest today, or a 15-minute walk (effort 2/10).' }, cramps).ok, true);
  assert.equal(checkOutput(easy, { ...cramps, symptoms: ['none'] }).ok, true); // not a cramps day
});

// ---------- One optional extra per workout type, on a great day (rule 7) ----------
const strength = (load) => ({ type: 'strength', focus: 'full', load });
const cls = (classType) => ({ type: 'class', classType });

test('strength, great day: one optional extra set, or effort up 1 point, is allowed', () => {
  passes('3 sets of 8 at your usual weight (effort 6/10). Optional: 1 extra set of squats.', greatDay(strength('light')));
  passes('3 sets of 8 at your usual weight (effort 6/10). Optional: push the last set to effort 7/10.', greatDay(strength('light')));
});

test('strength extras: not on an ordinary day, not unlabeled, not two sets, never light → heavy', () => {
  fails(/adds an extra/, '3 sets of 8 (effort 6/10). Optional: 1 extra set.', day(strength('light'))); // energy 3
  fails(/adds an extra/, '3 sets of 8 (effort 6/10), plus 1 extra set.', greatDay(strength('light'))); // not "optional"
  fails(/adds an extra/, '3 sets of 8 (effort 6/10). Optional: 2 extra sets.', greatDay(strength('light')));
  fails(/too hard \(effort 8\/10/, '3 sets of 8 (effort 6/10). Optional: push to effort 8/10.', greatDay(strength('light')));
  fails(/harder than planned \("heavy"\)/, '3 sets of 8 (effort 6/10). Optional: go heavy on the last set.', greatDay(strength('light')));
  fails(/harder than planned \(effort 7\/10/, '3 sets of 8 at effort 7/10.', greatDay(strength('light'))); // the +1 must be the optional extra
});

test('class, great day: the harder option on one round, labeled optional', () => {
  passes('Take the class as planned (effort 6/10). Optional: the jump variation on one round.', greatDay(cls('barre')));
  fails(/harder than planned \("jumps"\)/, 'Take the class with jumps (effort 6/10).', greatDay(cls('barre')));
  fails(/harder than planned|adds an extra/, 'Take the class (effort 6/10). Optional: the jump variation on every round.', greatDay(cls('barre')));
  fails(/harder than planned \("jump"\)|adds an extra/, 'Take the class (effort 6/10). Optional: the jump variation on one round.', day(cls('barre')));
});

test('only one optional extra per card', () => {
  fails(/more than one optional extra/, '5 miles easy (effort 4/10). Optional: 4 strides. Optional: 4 more strides at the very end.', greatDay(run(5, 'miles', 'easy')));
});

test('walk or yoga: no extras even on a great day', () => {
  fails(/adds an extra/, '30 minutes of yoga (effort 3/10). Optional: 10 extra minutes.', greatDay({ type: 'walk_yoga' }));
});

// ---------- Length (rule 9) ----------
test('length: prescription ≤ 3 short sentences / 35 words, reason ≤ 2 sentences / 45 words, tip 1 sentence / 30 words', () => {
  const plan = day(run(5, 'miles', 'easy'));
  const long = 'Run 3 miles at an easy effort (4/10), keeping it relaxed the whole way and focusing on smooth breathing, then walk for five minutes and stretch your calves, hips and hamstrings gently and slowly before heading back inside to rest and recover for the day, making sure to drink some water and eat a good snack when you get home.';
  assert.match(checkOutput({ ...good, prescription: long }, plan).errors.join(), /prescription too long/);
  assert.match(checkOutput({ ...good, prescription: '3 miles easy (effort 4/10). Walk after. Stretch. Rest.' }, plan).errors.join(), /prescription too long \(4 sentences/);
  assert.equal(checkOutput({ ...good, prescription: '3 miles easy (effort 4/10). Walk after. Stretch.' }, plan).ok, true); // 3 short sentences are fine
  const reason37 = 'Energy is low at 2/5, sleep was poor, and you have cramps, so gentle movement or rest will feel better than a hard tempo effort. You mentioned cramps sometimes affect your workouts, so easing in makes sense.';
  assert.equal(checkOutput({ ...good, reason: reason37 }, { ...plan, energy: 2 }).ok, true); // the real 37-word reason that caused a fallback
  assert.match(checkOutput({ ...good, reason: 'Low energy. Poor sleep. Go easy.' }, plan).errors.join(), /reason too long/);
  assert.match(checkOutput({ ...good, extra_tip: 'Warm up well. Then go.' }, plan).errors.join(), /extra_tip too long/);
  assert.equal(checkOutput({ ...good, prescription: '1.5 miles easy (effort 4/10), then 5 minutes of walking.' }, plan).ok, true); // "1.5" isn't a sentence break
  // 35 words is the limit (no slack); bullet marks don't count as words.
  const words = (n) => `3 miles easy (effort 4/10) ${'and '.repeat(n - 6)}walk.`;
  assert.equal(checkOutput({ ...good, prescription: words(35) }, plan).ok, true);
  assert.match(checkOutput({ ...good, prescription: words(36) }, plan).errors.join(), /prescription too long \(1 sentences, 36 words/);
});

// ---------- Hydration tips (rule 11) ----------
test('hydration tips only on long sessions', () => {
  const tip = { ...good, extra_tip: 'Bring water and sip as you go.' };
  assert.match(checkOutput(tip, day(run(5, 'miles', 'easy')), { phase: 'follicular' }).errors.join(), /hydration tip/);
  assert.match(checkOutput(tip, day(run(5, 'miles', 'easy')), { phase: 'luteal' }).errors.join(), /hydration tip/); // Nov 27 eval, case 09
  assert.equal(checkOutput({ ...tip, prescription: '10 miles at effort 4/10.' }, day(run(10, 'miles', 'long')), { phase: 'follicular' }).ok, true);
});

// ---------- "Run a little warmer" only on an estimated luteal day with a long session (rule 5) ----------
test('the warmth note needs an estimated luteal day AND a long session', () => {
  const warm = { ...good, prescription: '10 miles easy (effort 4/10).', extra_tip: 'Some women run a little warmer at this point in their cycle, so bring water.' };
  assert.equal(checkOutput(warm, day(run(10, 'miles', 'long')), { phase: 'luteal' }).ok, true);
  assert.match(checkOutput(warm, day(run(10, 'miles', 'long')), { phase: 'follicular' }).errors.join(), /heat note/);
  assert.match(checkOutput({ ...warm, prescription: '4 miles easy (effort 4/10).', extra_tip: 'Some women feel warmer at this point in their cycle.' }, day(run(4, 'miles', 'easy')), { phase: 'luteal' }).errors.join(), /heat note/); // Nov 27 eval, case 09
  const lift = { ...good, headline: 'Lighter session', prescription: '3 sets of 8 at 60% of your usual weight (effort 5/10).', extra_tip: 'Some women run a little warmer at this point in their cycle.' };
  assert.match(checkOutput(lift, day(strength('heavy')), { phase: 'luteal' }).errors.join(), /heat note/); // Nov 27 eval, case 02
});

// ---------- Energy words (rule 15) ----------
test('energy 3 or higher is never called "low"', () => {
  for (const reason of ['Energy is a bit low and sleep was poor, so go easy.', "You're a bit low on energy today, so go easy.", 'Low energy today, so go easy.']) {
    assert.match(checkOutput({ ...good, reason }, day(run(5, 'miles', 'easy'))).errors.join(), /calls energy 3\/5 "low"/, reason);
    assert.equal(checkOutput({ ...good, reason }, day(run(5, 'miles', 'easy'), { energy: 2 })).ok, true, reason);
  }
  assert.equal(checkOutput({ ...good, reason: 'Your energy is OK at 3/5, but sleep was poor, so ease off.' }, day(run(5, 'miles', 'easy'))).ok, true);
  // Her own pattern ("lower before my period") is not a label for today's energy.
  assert.equal(checkOutput({ ...good, reason: 'You mentioned your energy often runs low before your period, so keep it easy.' }, day(run(5, 'miles', 'easy')), { phase: 'luteal', periodHeadsUp: true }).ok, true);
});

// ---------- Period heads-up (rule 18) ----------
test('period coming soon: only when the heads-up is allowed, never an exact date', () => {
  const reason = 'You mentioned energy often dips before your period, so keep it gentle.';
  assert.equal(checkOutput({ ...good, reason }, day(run(5, 'miles', 'easy')), { phase: 'luteal', periodHeadsUp: true }).ok, true);
  assert.match(checkOutput({ ...good, reason }, day(run(5, 'miles', 'easy')), { phase: 'luteal', periodHeadsUp: false }).errors.join(), /period coming soon/);
  assert.match(checkOutput({ ...good, reason: 'Your period is likely coming soon, so keep it gentle.' }, day(run(5, 'miles', 'easy')), { phase: null }).errors.join(), /period coming soon/);
  assert.match(checkOutput({ ...good, reason: 'Your period is likely to start in 3 days, so keep it gentle.' }, day(run(5, 'miles', 'easy')), { phase: 'luteal', periodHeadsUp: true }).errors.join(), /exact date/);
  assert.match(checkOutput({ ...good, extra_tip: 'Your period may arrive tomorrow.' }, day(run(5, 'miles', 'easy')), { phase: 'luteal', periodHeadsUp: true }).errors.join(), /exact date/);
  // A cramps day on her period isn't a "coming soon" mention.
  assert.equal(checkOutput({ ...good, reason: 'Cramps on day 2 of your period, so keep it gentle.', extra_tip: 'Resting is just as good.' }, day(run(5, 'miles', 'easy'), { symptoms: ['cramps'] }), { phase: 'menstrual' }).ok, true);
});

// ---------- Classes: the instructor controls the structure (rule 6) ----------
test('class cards never set rounds, reps or seconds', () => {
  const hiit = { ...good, headline: 'Easier HIIT class', prescription: 'Take the class at a lower intensity: 3 rounds of 40 seconds at effort 4/10, skipping jumps.' }; // Nov 27 eval, case 03
  assert.match(checkOutput(hiit, day(cls('hiit'))).errors.join(), /class structure \("3 rounds"\)/);
  assert.match(checkOutput({ ...hiit, prescription: 'Go at effort 5/10 and rest 30s between moves.' }, day(cls('hiit'))).errors.join(), /class structure/);
  assert.equal(checkOutput({ ...hiit, prescription: "Cap your effort at 5/10: take the instructor's low-impact options, skip jumps, do fewer reps and take a break whenever you need." }, day(cls('hiit'))).ok, true);
});

// ---------- One lead pick (rule 14) ----------
test('one lead pick: no second, equal workout option', () => {
  const plan = day(run(10, 'miles', 'long'));
  assert.match(checkOutput({ ...good, prescription: '7 easy miles (effort 4/10). Or choose an easy walk for 30 minutes instead.' }, plan).errors.join(), /second option/);
  assert.match(checkOutput({ ...good, prescription: 'Either 7 easy miles or a 40-minute walk (effort 3/10).' }, plan).errors.join(), /second option/);
  assert.equal(checkOutput({ ...good, prescription: '7 easy miles (effort 4/10), or rest if you prefer.' }, plan).ok, true);
  assert.equal(checkOutput({ ...good, headline: 'Easier class', prescription: 'Cap your effort at 5/10, skip jumps, or take a break whenever you need.' }, day(cls('hiit'))).ok, true);
});

// ---------- Goal only when it fits (rule 17) ----------
test('a run or walk never "supports your strength goal"', () => {
  assert.match(checkOutput({ ...good, reason: 'An easy run still supports your strength goal.' }, day(run(5, 'miles', 'easy'))).errors.join(), /strength goal/);
  const lift = { ...good, headline: 'Lighter session', prescription: '3 sets of 8 at 60% of your usual weight (effort 5/10).', reason: 'A lighter session keeps building strength without wearing you out.' };
  assert.equal(checkOutput(lift, day(strength('heavy'))).ok, true);
});

// ---------- Strength movement lines (rule 6) ----------
test('strength: 2-4 short movement lines are fine; not for other workouts', () => {
  const lines = '60% of your usual load, effort 5/10, 90 seconds rest:\n• Goblet squat 3x8\n• Romanian deadlift 3x8\n• Glute bridge 3x10';
  const lift = { ...good, headline: 'Lighter lower-body session', prescription: lines };
  assert.equal(checkOutput(lift, day(strength('heavy'))).ok, true);
  assert.match(checkOutput({ ...lift, prescription: 'Effort 5/10:\n• Goblet squat 3x8' }, day(strength('heavy'))).errors.join(), /1 movement lines/);
  assert.match(checkOutput({ ...lift, prescription: '5 miles easy (effort 4/10):\n• 2 miles\n• 3 miles' }, day(run(5, 'miles', 'easy'))).errors.join(), /only for strength/);
});

// ---------- Wording fits the workout (rule 12) ----------
test('no running words for lifting or classes', () => {
  const lift = { ...good, headline: 'Lighter session', prescription: '3 sets of 8 at conversational pace (effort 5/10).' };
  assert.match(checkOutput(lift, day(strength('light'))).errors.join(), /wording doesn't fit a strength session \("conversational pace"\)/);
  assert.match(checkOutput({ ...lift, prescription: 'Ride 3 miles easy (effort 5/10).' }, day(cls('spin'))).errors.join(), /fit a class session \("miles"\)/);
  assert.equal(checkOutput({ ...lift, prescription: '3 sets of 8 at 60% of your usual weight (effort 5/10).' }, day(strength('light'))).ok, true);
});

// ---------- Skipped soreness (rule 13) ----------
test('if soreness was skipped, the card does not mention it', () => {
  const plan = day(run(5, 'miles', 'easy')); // soreness: null
  assert.match(checkOutput({ ...good, extra_tip: "You skipped the soreness question, so check in with your legs." }, plan).errors.join(), /mentions soreness/);
  assert.equal(checkOutput({ ...good, extra_tip: 'Stretch your calves after.' }, plan).ok, true);
  assert.equal(checkOutput({ ...good, reason: 'Some soreness today, so go easy.' }, { ...plan, soreness: 'some' }).ok, true);
});
