// The demo path (Build 5): "Try the demo" gives each visitor their own fresh
// copy of a made-up sample profile. Also the "Your month" history route.
//
// Uses a temporary data file, set BEFORE anything from lib/ is imported, so
// the real data/cyclesync-db.json is never touched.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const dir = mkdtempSync(join(tmpdir(), 'cyclesync-demo-'));
const file = join(dir, 'db.json');
const read = () => JSON.parse(readFileSync(file, 'utf8'));

let db, invites, demo, cycle, api;
let realCode, realInviteId;
const realUser = randomUUID();
const today = (() => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
})();

const easyRun = { workout: { type: 'run', amount: 4, unit: 'miles', kind: 'easy' }, energy: 3, sleep: 'ok', symptoms: ['none'], soreness: null };
const heavyFlow = {
  ...easyRun, symptoms: ['heavy_flow'],
  heavyFlow: { soakingHourly: true, over7Days: false, largeClots: false, dizzyOrBreathless: false },
};

before(async () => {
  process.env.CYCLESYNC_DB_FILE = file;
  process.env.AI_MODE = 'mock';
  db = await import('../lib/db.js');
  invites = await import('../lib/invites.js');
  demo = await import('../lib/demo.js');
  cycle = await import('../lib/cycle.js');
  api = {
    demo: await import('../api/demo.js'),
    context: await import('../api/context.js'),
    history: await import('../api/history.js'),
    checkin: await import('../api/checkin.js'),
    response: await import('../api/response.js'),
    onboarding: await import('../api/onboarding.js'),
    period: await import('../api/period.js'),
  };

  // One real tester with a setup and a check-in, to prove nothing of theirs changes.
  realCode = invites.makeInviteCode();
  realInviteId = await db.addInvite('tester-1', invites.hashInviteCode(realCode));
  await db.saveProfile(realUser, demo.demoProfile(today), realInviteId);
  const res = await post(api.checkin, { userId: realUser, today, checkin: easyRun }, realCode);
  assert.equal(res.status, 200);
});
after(() => rmSync(dir, { recursive: true, force: true }));

function get(route, query, code) {
  const headers = code === undefined ? {} : { 'x-invite-code': code };
  return route.GET(new Request(`http://x/api?${new URLSearchParams(query)}`, { headers }));
}
function post(route, body, code) {
  const headers = code === undefined ? {} : { 'x-invite-code': code };
  return route.POST(new Request('http://x/api', { method: 'POST', headers, body: JSON.stringify(body) }));
}

// A visitor taps "Try the demo": a fresh browser ID, then POST /api/demo.
async function startDemo() {
  const userId = randomUUID();
  const res = await post(api.demo, { userId, today });
  const body = await res.json();
  return { res, body, userId, code: body.code };
}

// Everything that belongs to the real tester, as saved text.
function realRows() {
  const data = read();
  return JSON.stringify({
    invite: data.invites[realInviteId],
    profile: data.profiles[realUser],
    checkins: Object.values(data.checkins).filter((c) => c.inviteId === realInviteId),
  });
}

// ---------- The made-up profile and sample check-ins ----------

test('demo profile: 28-day cycle, no hormonal contraception, "sometimes" patterns, half-marathon goal', () => {
  const p = demo.demoProfile(today);
  assert.equal(p.cycleLength, 28);
  assert.equal(p.contraception, 'no');
  assert.deepEqual(p.patterns, { energyLowerBeforePeriod: 'sometimes', crampsAffectWorkouts: 'sometimes' });
  assert.equal(p.goal, 'train_for_event');
});

test('today is day 26 of 28: estimated luteal, period soon and due', () => {
  const c = cycle.cycleContext(demo.demoProfile(today), today);
  assert.equal(c.cycleDay, 26);
  assert.equal(c.phase, 'luteal');
  assert.equal(c.periodSoon, true);
  assert.equal(c.periodDue, true);
  assert.equal(c.periodLate, false);
});

test('20 sample check-ins over the past 4 weeks: 14 "Do this", 4 "Something else", 2 "Rest"', () => {
  const samples = demo.sampleCheckins(today);
  assert.equal(samples.length, 20);
  const count = (r) => samples.filter((c) => c.response === r).length;
  assert.deepEqual([count('do_this'), count('something_else'), count('rest')], [14, 4, 2]);
  const oldest = demo.daysBefore(today, 27);
  for (const c of samples) {
    assert.ok(c.date >= oldest && c.date < today, c.date);
    assert.equal(c.source, 'sample');
    assert.equal(c.safety, null);
    assert.ok(['KEEP', 'ADJUST', 'SWAP', 'REST'].includes(c.recommendation.verdict), 'a real card, not the fallback sentence');
  }
  // The two days of her last period have cramps and the menstrual label.
  const periodDays = samples.filter((c) => c.cycle.cycleDay <= 2);
  assert.equal(periodDays.length, 2);
  for (const c of periodDays) {
    assert.equal(c.cycle.phase, 'menstrual');
    assert.ok(c.checkin.symptoms.includes('cramps'));
  }
});

test('the same day always gives the same sample data', () => {
  assert.deepEqual(demo.sampleCheckins(today), demo.sampleCheckins(today));
});

// ---------- POST /api/demo ----------

test('"Try the demo" → a new demo invite with its own profile and 20 sample check-ins', async () => {
  const before = realRows();
  const { res, body, userId, code } = await startDemo();
  assert.equal(res.status, 200);
  assert.match(code, /^[A-Za-z0-9_-]{22}$/);
  assert.ok(!readFileSync(file, 'utf8').includes(code), 'only the hash of the code is saved');

  const data = read();
  const invite = Object.values(data.invites).find((i) => i.codeHash === invites.hashInviteCode(code));
  assert.equal(invite.isDemo, true);
  assert.equal(invite.label, 'demo');
  assert.equal(data.profiles[userId].inviteId, invite.id);
  const mine = Object.values(data.checkins).filter((c) => c.userId === userId);
  assert.equal(mine.length, 20);
  assert.ok(mine.every((c) => c.inviteId === invite.id), 'every sample row hangs off the demo invite, so deleting it removes them');

  const ctx = await (await get(api.context, { userId, today }, code)).json();
  assert.equal(ctx.demo, true);
  assert.equal(ctx.cycle.cycleDay, 26);
  assert.equal(body.ok, true);
  assert.equal(realRows(), before, "the real tester's data is unchanged");
});

test('a real invite is never marked as demo', async () => {
  const ctx = await (await get(api.context, { userId: realUser, today }, realCode)).json();
  assert.equal(ctx.demo, false);
});

test('two visitors get separate copies and can never reach each other (403)', async () => {
  const a = await startDemo();
  const b = await startDemo();
  assert.notEqual(a.code, b.code);
  const aCheckin = Object.values(read().checkins).find((c) => c.userId === a.userId);
  const before = JSON.stringify(read().profiles[a.userId]);

  const tries = {
    'GET context': () => get(api.context, { userId: a.userId, today }, b.code),
    'GET history': () => get(api.history, { userId: a.userId, today }, b.code),
    'GET onboarding': () => get(api.onboarding, { userId: a.userId }, b.code),
    'POST checkin': () => post(api.checkin, { userId: a.userId, today, checkin: easyRun }, b.code),
    'POST response': () => post(api.response, { userId: a.userId, checkinId: aCheckin.id, response: 'rest' }, b.code),
    'POST period': () => post(api.period, { userId: a.userId, date: today }, b.code),
  };
  for (const [name, call] of Object.entries(tries)) {
    assert.equal((await call()).status, 403, name);
  }
  // Nor can a demo visitor reach a real tester.
  assert.equal((await get(api.history, { userId: realUser, today }, a.code)).status, 403);
  assert.equal(JSON.stringify(read().profiles[a.userId]), before);
});

test('a browser ID that already has a setup is refused, and that setup is unchanged', async () => {
  const before = realRows();
  const res = await post(api.demo, { userId: realUser, today });
  assert.equal(res.status, 409);
  assert.equal(realRows(), before);
});

test('database failure → 503 with a clear JSON message, not a bare server error', async () => {
  const saved = readFileSync(file, 'utf8');
  writeFileSync(file, '{ this is not json'); // stands in for "no database" / "database down"
  const errors = [];
  const original = console.error;
  console.error = (msg) => errors.push(String(msg));
  try {
    const res = await post(api.demo, { userId: randomUUID(), today });
    assert.equal(res.status, 503);
    assert.equal((await res.json()).error, "The demo isn't available right now. Please try again in a few minutes.");
    assert.match(errors.join(' '), /demo copy failed/, 'the reason goes to the server log');
  } finally {
    console.error = original;
    writeFileSync(file, saved);
  }
});

test('bad input is refused before anything is saved', async () => {
  const count = () => Object.keys(read().invites).length;
  const n = count();
  for (const body of [{}, { userId: 'abc', today }, { userId: randomUUID(), today: '2020-01-01' }, { userId: randomUUID(), today: 'yesterday' }]) {
    assert.equal((await post(api.demo, body)).status, 400, JSON.stringify(body));
  }
  assert.equal(count(), n);
});

test('safety rules work exactly the same in the demo: the AI is never called', async () => {
  const { userId, code } = await startDemo();
  const res = await post(api.checkin, { userId, today, checkin: heavyFlow }, code);
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.safety[0].rule, 'heavy_bleeding');
  assert.equal(body.recommendation, undefined);
  const saved = read().checkins[body.checkinId];
  assert.equal(saved.source, 'safety');
});

test('a demo copy gets 3 AI check-ins a day; the 4th gets a friendly 429. Real testers keep 20', async () => {
  const { userId, code } = await startDemo();
  for (let i = 0; i < 3; i++) {
    const res = await post(api.checkin, { userId, today, checkin: easyRun }, code);
    assert.equal(res.status, 200, `check-in ${i + 1}`);
  }
  const fourth = await post(api.checkin, { userId, today, checkin: easyRun }, code);
  assert.equal(fourth.status, 429);
  assert.equal((await fourth.json()).error, 'The demo allows 3 check-ins a day. Thanks for trying CycleSync!');
  // Safety messages are never blocked, even over the demo's AI limit.
  assert.equal((await post(api.checkin, { userId, today, checkin: heavyFlow }, code)).status, 200);

  // The real tester (1 check-in so far) can do 3 more without hitting a limit.
  for (let i = 0; i < 3; i++) {
    assert.equal((await post(api.checkin, { userId: realUser, today, checkin: easyRun }, realCode)).status, 200);
  }
});

test('a revoked demo copy stops working like any revoked link', async () => {
  const { userId, code } = await startDemo();
  const data = read();
  const invite = Object.values(data.invites).find((i) => i.codeHash === invites.hashInviteCode(code));
  invite.revokedAt = new Date().toISOString();
  writeFileSync(file, JSON.stringify(data));
  const res = await get(api.context, { userId, today }, code);
  assert.equal(res.status, 401);
  assert.equal((await res.json()).invite, 'invalid');
});

// ---------- GET /api/history ("Your month", everyone) ----------

test('history: no invite → 401; bad input → 400', async () => {
  assert.equal((await get(api.history, { userId: realUser, today })).status, 401);
  assert.equal((await get(api.history, { userId: 'abc', today }, realCode)).status, 400);
  assert.equal((await get(api.history, { userId: realUser, today: '2020-01-01' }, realCode)).status, 400);
});

test('history: the demo month, one entry per day, only date, verdict, response and workout type', async () => {
  const { userId, code } = await startDemo();
  const res = await get(api.history, { userId, today }, code);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(body.start <= demo.daysBefore(today, 27), 'at least the last 4 weeks');
  assert.equal(new Date(`${body.start}T00:00:00Z`).getUTCDay(), 0, 'starts on a Sunday');
  assert.equal(body.today, today);
  assert.equal(body.periodStart, demo.daysBefore(today, 25));
  assert.equal(body.nextPeriodEst, demo.daysBefore(today, -3), 'day 26 of 28 → next period in 3 days');
  assert.ok(body.end >= body.nextPeriodEst, 'the next expected start is on the calendar');
  assert.equal(body.days.length, 20);
  for (const day of body.days) {
    assert.deepEqual(Object.keys(day).sort(), ['date', 'response', 'verdict', 'workout']);
    assert.ok(['run', 'strength', 'class', 'walk_yoga'].includes(day.workout));
  }
  assert.deepEqual(body.takeaways, [
    'Both your rest days came just before or at the start of your period.',
    'You followed 14 of 20 recommendations.',
    `20 check-ins since ${new Date(`${body.start}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })}.`,
  ]);
  assert.equal(body.calendar.find((d) => d.date === body.periodStart).sentence.endsWith('You planned a class and took a rest day. Your period started.'), true);
  assert.equal(body.lastWeek.length, 5, 'the demo has 5 check-ins in the last 7 days');
  assert.doesNotMatch(JSON.stringify(body), /cramps|energy|symptoms|sleep|headline|luteal|menstrual|soreness/);

  // Today's check-in shows up; two on one day → only the latest counts.
  await post(api.checkin, { userId, today, checkin: easyRun }, code);
  await post(api.checkin, { userId, today, checkin: heavyFlow }, code);
  const after = await (await get(api.history, { userId, today }, code)).json();
  assert.equal(after.days.length, 21);
  assert.deepEqual(after.days.at(-1), { date: today, verdict: null, response: null, workout: 'run' });
});

test('history works for real testers too', async () => {
  const body = await (await get(api.history, { userId: realUser, today }, realCode)).json();
  assert.ok(body.days.length >= 1);
  assert.ok(body.days.every((d) => d.date === today));
});

// ---------- The daily cap (last: it fills the cap) ----------

test('the cap is 150 new demo copies in 24 hours, the same in code and SQL', () => {
  assert.equal(demo.DEMO_LIMITS.perDay, 150);
  const sql = readFileSync(join(import.meta.dirname, '..', 'supabase', 'schema.sql'), 'utf8');
  assert.match(sql, /where is_demo and created_at > now\(\) - interval '24 hours'\) >= 150/);
  assert.match(sql, /revoke execute on function public\.create_demo_copy\(text, uuid, jsonb, jsonb\) from public, anon, authenticated;/);
  assert.match(sql, /-- delete from public\.invites where is_demo;/);
});

test('at the cap: 10 visitors at once → exactly the copies left get through, the rest see "The demo is full"', async () => {
  // Fill up to 2 below the cap with demo invites made today, plus some from
  // two days ago that no longer count.
  const data = read();
  const madeToday = Object.values(data.invites).filter((i) => i.isDemo).length;
  const add = (createdAt) => {
    const id = randomUUID();
    data.invites[id] = { id, codeHash: randomUUID().replace(/-/g, '').padEnd(64, '0'), label: 'demo', isDemo: true, createdAt, revokedAt: null };
  };
  for (let i = madeToday; i < demo.DEMO_LIMITS.perDay - 2; i++) add(new Date().toISOString());
  for (let i = 0; i < 20; i++) add(new Date(Date.now() - 2 * 86_400_000).toISOString());
  writeFileSync(file, JSON.stringify(data));
  const before = realRows();

  const results = await Promise.all(Array.from({ length: 10 }, () => startDemo()));
  const statuses = results.map((r) => r.res.status);
  assert.equal(statuses.filter((s) => s === 200).length, 2);
  assert.equal(statuses.filter((s) => s === 429).length, 8);
  const full = results.find((r) => r.res.status === 429);
  assert.equal(full.body.error, 'The demo is full for today. Please try again tomorrow.');
  assert.equal(full.body.code, undefined);
  assert.equal(read().profiles[full.userId], undefined, 'nothing saved over the cap');
  assert.equal(realRows(), before, 'real tester data unchanged');
});
