// Browser check: clicks through the real app in headless Chrome, at phone size.
//
//   npm run test:browser
//
// - Needs Google Chrome installed (no npm packages). Set CHROME_PATH if Chrome
//   isn't in /Applications.
// - Starts its own server on port 3131 with a TEMPORARY data file, so your
//   real data/cyclesync-db.json is never touched.
// - Covers the safety screen: heavy flow + a warning sign, unusual cramps, and a
//   normal check-in that passes through.
// - Covers the recommendation card (mock AI), the four response buttons, and
//   that the check-in and response are saved under one ID.
// - Covers the demo (Build 5): the welcome screen, "Try the demo", the
//   "Demo profile" label on every screen, a check-in, the safety screen,
//   "Leave demo", the daily cap, and a personal link winning.
// - Covers the "Today" / "Your month" tabs (Build 5): the calendar, period
//   markers, takeaways, the empty state, answers kept across a tab switch,
//   the contraception rule, and the month screen at 375px wide.
// - Covers analytics: with no PostHog key nothing loads; with a fake key, a
//   fake PostHog (served by Chrome, nothing goes online) records every event
//   the app would send, and the check confirms no health data is in them.
// - Saves screenshots to a temporary folder and prints where.
// - Not part of `npm test` (that stays fast and browser-free).

import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeInviteCode, hashInviteCode } from '../lib/invites.js';

const REPO = join(import.meta.dirname, '..');
const WORK = mkdtempSync(join(tmpdir(), 'cyclesync-browser-'));
const SHOTS = process.env.SHOTS_DIR || join(WORK, 'screenshots'); // SHOTS_DIR keeps them (design review)
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = 3131;
const PH_PORT = 3132; // second server with a fake PostHog key
const DEBUG_PORT = 9334;
const BASE = `http://localhost:${PORT}`;
const PH_BASE = `http://localhost:${PH_PORT}`;
const FAKE_KEY = 'phc_browser_check_fake_key';

// Build 3: every data call needs an invite. Both test servers start with one.
const CODE = makeInviteCode();
const seedDb = () => JSON.stringify({
  invites: { 'b0000000-0000-4000-8000-000000000001': { id: 'b0000000-0000-4000-8000-000000000001', codeHash: hashInviteCode(CODE), label: 'browser-check', createdAt: new Date().toISOString(), revokedAt: null } },
  profiles: {}, checkins: {},
});
writeFileSync(join(WORK, 'db.json'), seedDb());
writeFileSync(join(WORK, 'db-ph.json'), seedDb());

// Each test user gets their own invite, so the rate limit (5 AI check-ins per
// 10 minutes per invite) never trips by accident. The server reads the data
// file on every request, so a new invite works straight away.
const userCodes = {};
function newInvite(base, id) {
  const file = join(WORK, base === PH_BASE ? 'db-ph.json' : 'db.json');
  const data = JSON.parse(readFileSync(file, 'utf8'));
  const code = makeInviteCode();
  const inviteId = `b0000000-0000-4000-8000-${String(Object.keys(data.invites).length + 1).padStart(12, '0')}`;
  data.invites[inviteId] = { id: inviteId, codeHash: hashInviteCode(code), label: `user-${id.slice(0, 4)}`, createdAt: new Date().toISOString(), revokedAt: null };
  writeFileSync(file, JSON.stringify(data));
  userCodes[id] = code;
  return code;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
function check(label, cond, detail = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${!cond && detail !== '' ? `  → got: ${detail}` : ''}`);
  if (!cond) failures++;
}

async function waitFor(fn, tries = 150) {
  for (let i = 0; i < tries; i++) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {}
    await sleep(200);
  }
  throw new Error('Timed out waiting. Is Chrome installed, and are ports 3131 and 9334 free?');
}

// ---------- Start the server and Chrome ----------
const server = spawn('node', ['server.js'], {
  cwd: REPO,
  env: { ...process.env, PORT: String(PORT), CYCLESYNC_DB_FILE: join(WORK, 'db.json'), AI_MODE: 'mock', POSTHOG_KEY: '' }, // never the real AI
  stdio: 'ignore',
});
const phServer = spawn('node', ['server.js'], {
  cwd: REPO,
  env: { ...process.env, PORT: String(PH_PORT), CYCLESYNC_DB_FILE: join(WORK, 'db-ph.json'), AI_MODE: 'mock', POSTHOG_KEY: FAKE_KEY, POSTHOG_HOST: 'https://us.i.posthog.com' },
  stdio: 'ignore',
});
const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${DEBUG_PORT}`, `--user-data-dir=${join(WORK, 'chrome')}`,
  '--no-first-run', '--no-default-browser-check', 'about:blank',
], { stdio: 'ignore' });

async function cleanup() {
  chrome.kill();
  server.kill();
  phServer.kill();
  await sleep(1000);
  try { rmSync(join(WORK, 'chrome'), { recursive: true, force: true }); } catch {}
}

let ws;
try {
  await waitFor(() => fetch(`${BASE}/api/health`).then((r) => r.ok));
  await waitFor(() => fetch(`${PH_BASE}/api/health`).then((r) => r.ok));
  const targets = await waitFor(() => fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`).then((r) => r.json()));
  ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve) => (ws.onopen = resolve));
} catch (err) {
  console.error(err.message);
  await cleanup();
  process.exit(1);
}

// ---------- Talking to Chrome (DevTools protocol) ----------
let nextId = 1;
const pending = new Map();
const eventHandlers = {};
ws.onmessage = (m) => {
  const msg = JSON.parse(m.data);
  if (msg.id && pending.has(msg.id)) {
    pending.get(msg.id)(msg);
    pending.delete(msg.id);
  } else if (msg.method && eventHandlers[msg.method]) {
    eventHandlers[msg.method](msg.params);
  }
};
const cdp = (method, params = {}) =>
  new Promise((resolve) => {
    const id = nextId++;
    pending.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });
async function js(expr) {
  const r = await cdp('Runtime.evaluate', { expression: `(async () => { ${expr} })()`, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description);
  return r.result?.result?.value;
}
async function shot(name) {
  const r = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
  writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(r.result.data, 'base64'));
}
await cdp('Page.enable');
await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });

// ---------- Helpers ----------
function iso(daysFromToday) {
  const d = new Date();
  d.setDate(d.getDate() + daysFromToday);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
// Exact wording from research/recommendation-spec.md section 3.
const HEAVY_MSG = 'That sounds like heavier bleeding than usual. Please check in with a doctor before training today, and rest is a good call.';
const CRAMPS_MSG = "That sounds different from your usual cramps. It's worth checking in with your doctor, and resting today is a good call.";
const WEEKDAY = new Date().toLocaleDateString('en-US', { weekday: 'long' });
// "Wednesday" and "Nov 11" for a YYYY-MM-DD date (the month sentences' wording).
const weekdayOf = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
const shortIso = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const ALL_DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const BASE_PROFILE = {
  cycleLength: 28,
  contraception: 'no',
  patterns: { energyLowerBeforePeriod: 'yes', crampsAffectWorkouts: 'sometimes' },
  workoutDays: ALL_DAYS,
  goal: 'stay_consistent',
};

async function makeUser(id, profile, base = BASE) {
  const code = userCodes[id] || newInvite(base, id);
  const res = await fetch(`${base}/api/onboarding`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-invite-code': code },
    body: JSON.stringify({ userId: id, profile }),
  });
  if (!res.ok) throw new Error(await res.text());
}
// Opens the app as this user. viaLink: arrive through the personal invite
// link (/?code=...) instead of having the code saved already.
async function openAs(id, base = BASE, { viaLink = false } = {}) {
  const code = userCodes[id] || CODE;
  await cdp('Page.navigate', { url: `${base}/` });
  await sleep(500);
  await js(`localStorage.setItem('cyclesync.userId', '${id}')`);
  if (viaLink) {
    await js(`localStorage.removeItem('cyclesync.inviteCode')`);
    await cdp('Page.navigate', { url: `${base}/?code=${code}` });
  } else {
    await js(`localStorage.setItem('cyclesync.inviteCode', '${code}')`);
    await cdp('Page.reload');
  }
  await waitFor(() => js(`return !document.getElementById('screen-checkin').hidden || !document.getElementById('screen-onboarding').hidden`));
}
// "Your month" helpers
const openMonthTab = async () => {
  await click('tab-month');
  await waitFor(() => js(`return document.querySelectorAll('#month-grid .cal-day').length > 0 && document.getElementById('month-range').textContent !== ''`));
  await sleep(100);
};
const cell = (date) => `document.querySelector('#month-grid .cal-day[data-date="${date}"]')`;
const cellInfo = (date) => js(`const c = ${cell(date)}; return c ? { cls: c.className, date: c.querySelector('.cal-date').className, period: !!c.querySelector('.cal-period'), moon: !!c.querySelector('.cal-moon'), label: c.getAttribute('aria-label') } : null`);
// Contrast ratio (WCAG) between two CSS rgb() colours, in the page.
const CONTRAST_JS = `const rgb = (c) => c.match(/[\\d.]+/g).slice(0, 3).map(Number);
  const lum = (c) => { const [r, g, b] = rgb(c).map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  const pageBg = getComputedStyle(document.body).backgroundColor;
  const fillOf = (cell) => { const bg = getComputedStyle(cell).backgroundColor; return bg === 'rgba(0, 0, 0, 0)' ? pageBg : bg; };`;
// Every mark on every day square, with its contrast against what's behind it.
const markContrasts = () => js(`${CONTRAST_JS}
  const out = [];
  for (const c of document.querySelectorAll('#month-grid .cal-day')) {
    const fill = fillOf(c);
    const d = c.dataset.date;
    out.push({ d, what: 'date', r: ratio(getComputedStyle(c.querySelector('.cal-date')).color, fill) });
    const p = c.querySelector('.cal-period'); if (p) out.push({ d, what: 'period dot', r: ratio(getComputedStyle(p).backgroundColor, fill) });
    const e = c.querySelector('.cal-est'); if (e) out.push({ d, what: 'dashed circle', r: ratio(getComputedStyle(e).borderTopColor, fill) });
    const m = c.querySelector('.cal-moon'); if (m) out.push({ d, what: 'moon', r: ratio(getComputedStyle(m).boxShadow.match(/rgba?\\([^)]*\\)/)[0], fill) });
    if (c.classList.contains('today')) out.push({ d, what: 'today outline (on the page)', r: ratio(getComputedStyle(c).outlineColor, pageBg), offset: parseFloat(getComputedStyle(c).outlineOffset) });
  }
  return out;`);
const keyText = () => js(`return [...document.querySelectorAll('#month-key li')].filter((li) => !li.hidden).map((li) => li.textContent.trim()).join(' · ')`);
const visibleStep = () => js(`return [...document.querySelectorAll('.step')].filter((s) => !s.hidden).map((s) => s.dataset.step).join(',')`);
const isShown = (id) => js(`const el = document.getElementById('${id}'); return !!el && el.offsetParent !== null`);
const text = (id) => js(`return document.getElementById('${id}').textContent.trim()`);
const isChecked = (name, value) => js(`return document.querySelector('input[name="${name}"][value="${value}"]').checked`);
const click = async (id) => { await js(`document.getElementById('${id}').click()`); await sleep(150); };
const clickNext = async (step) => { await js(`document.querySelector('[data-step="${step}"] [data-next]').click()`); await sleep(150); };
async function tap(name, value) {
  await js(`document.querySelector('input[name="${name}"][value="${value}"]').click()`);
  await sleep(400); // auto-advance waits 250ms
}
async function submit() {
  await js(`document.querySelector('#checkin-form button[type="submit"]').click()`);
  await waitFor(() => js(`return !document.getElementById('screen-result').hidden || !document.getElementById('screen-safety').hidden`));
}
async function respond(value) {
  await js(`document.querySelector('#response-buttons [data-response="${value}"]').click()`);
  await waitFor(() => isShown('done-panel'));
  await sleep(150);
}
// The "You're set for today" panel, as she sees it.
const panel = () => js(`const shown = (id) => document.getElementById(id).offsetParent !== null;
  return { shown: shown('done-panel') && shown('done-actions'), heading: document.querySelector('#done-panel h2').textContent,
    choice: document.getElementById('done-choice').textContent, warm: document.getElementById('done-warm').textContent,
    period: shown('done-period') ? document.getElementById('done-period').textContent : null,
    all: document.getElementById('done-panel').textContent.replace(/\\s+/g, ' ').trim(),
    month: document.getElementById('done-month').textContent, redo: document.getElementById('done-redo').textContent,
    links: shown('result-month') && shown('result-new') }`);
// How each response button looks: solid (main green), plain (outline) or chosen (plum tint).
const looks = () => js(`return [...document.querySelectorAll('#response-buttons button')].filter((b) => !b.hidden).map((b) => {
  const bg = getComputedStyle(b).backgroundColor;
  return b.textContent.replace('✓ ', '') + ':' + (bg === 'rgb(94, 115, 80)' ? 'solid' : bg === 'rgb(243, 232, 238)' ? 'chosen' : bg === 'rgb(255, 253, 249)' ? 'plain' : bg);
}).join(' / ')`);
const panelIs = async (choice, warm, period = null) => {
  const p = await panel();
  return p.shown && p.heading === "You're set for today" && p.choice === choice && p.warm === warm && p.period === period;
};
// Reads the temporary data file the test server writes to.
function savedCheckin(id) {
  try {
    return JSON.parse(readFileSync(join(WORK, 'db.json'), 'utf8')).checkins[id];
  } catch {
    return undefined;
  }
}
async function setDate(id, value) {
  await js(`document.getElementById('${id}').value = '${value}'`);
}

try {
  mkdirSync(SHOTS, { recursive: true });

  // ===== 1. Day 4 of a natural cycle, cramps "sometimes" affect workouts =====
  console.log('\n— Day 4, natural cycle, cramps sometimes affect workouts —');
  const day4 = '11111111-1111-4111-8111-111111111111';
  await makeUser(day4, { ...BASE_PROFILE, lastPeriodStart: iso(-3) });
  await openAs(day4);
  check('opens on the check-in screen', await isShown('screen-checkin'));
  await sleep(300);
  check('no PostHog key → PostHog never loads, app works', await js(`return window.posthog === undefined && !document.querySelector('script[src*="posthog"]')`));
  const hour = new Date().getHours();
  const hello = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  check(`greeting is "${hello}"`, (await text('greeting')) === hello, await text('greeting'));
  check(`context reads "${WEEKDAY} · Day 4 · est. menstrual"`, (await text('context-text')) === `${WEEKDAY} · Day 4 · est. menstrual`, await text('context-text'));
  check('estimate note and phase explanation hidden until ⓘ is tapped', !(await isShown('phase-info')) && !(await isShown('estimate-note')));
  await click('info-toggle');
  check('tapping ⓘ shows the estimate note and the phase explanation', (await isShown('estimate-note')) && (await isShown('phase-info')));
  await shot('1a-info-open');
  await click('info-toggle');
  check('tapping ⓘ again hides them', !(await isShown('estimate-note')) && !(await isShown('phase-info')));
  check('usual-workout-day line shows', (await text('workout-day')) === `${WEEKDAY} is one of your usual workout days.`, await text('workout-day'));
  check('during her period: NO "has your period started" prompt', !(await isShown('period-box')));
  check('"Set today as day 1?" never shows on its own', !(await isShown('period-confirm')));
  check('"Edit my setup" and "Update my cycle" links show', (await isShown('edit-setup')) && (await isShown('update-cycle')));
  check('back arrow disabled on the first question', await js(`return document.getElementById('step-back').disabled`));
  check('5 progress dots on the first question (cramps day)', (await js(`return document.querySelectorAll('#dots span').length`)) === 5);
  check('progress dots line up with the text (same left edge as the heading)',
    await js(`return Math.abs(document.getElementById('dots').getBoundingClientRect().left - document.getElementById('greeting').getBoundingClientRect().left) < 1`));
  check('every step button says "Next" except the last, "Get my recommendation"',
    (await js(`return [...document.querySelectorAll('#checkin-form .next-btn')].map((b) => b.type === 'submit' ? 'submit:' + b.textContent.trim() : b.textContent.trim()).filter((t) => t !== 'Next').join(',')`)) === 'submit:Get my recommendation');
  check('"Next" (step-continue) hidden on a question not answered yet', !(await isShown('step-continue')));
  check('science panel on the home screen, closed', await js(`const d = document.querySelector('.science-slot[data-screen="home"] details'); return !!d && !d.open && d.offsetParent !== null`));
  check('no "Demo profile" label for a real tester', !(await isShown('demo-bar')));
  check('tabs show, "Today" selected', (await isShown('tabs')) && (await js(`return document.getElementById('tab-today').getAttribute('aria-current') === 'page' && !document.getElementById('tab-month').hasAttribute('aria-current')`)));
  check('no grid on the home screen any more', (await js(`return document.getElementById('history') === null`)));

  // "Your month" for a real tester with no check-ins yet (day 4 of 28)
  await openMonthTab();
  check('"Your month" tab → the calendar, tab selected', (await isShown('screen-month')) && (await js(`return document.getElementById('tab-month').getAttribute('aria-current') === 'page'`)));
  check('weekday letters S M T W T F S across the top', (await js(`return [...document.querySelectorAll('.cal-head span')].map((s) => s.textContent).join('')`)) === 'SMTWTFS');
  const firstDay = await js(`return document.querySelector('#month-grid .cal-day').dataset.date`);
  check('starts on a Sunday, at least 4 weeks back', new Date(`${firstDay}T12:00:00`).getDay() === 0 && firstDay <= iso(-27), firstDay);
  check('whole weeks only (a multiple of 7 days)', (await js(`return document.querySelectorAll('#month-grid .cal-day').length % 7`)) === 0);
  const todayCell = await cellInfo(iso(0));
  check('today is outlined', todayCell?.cls.includes('today'), todayCell?.cls);
  check('"Period started": a dot under the date on her start date', (await cellInfo(iso(-3)))?.period
    && (await js(`const c = ${cell(iso(-3))}; return c.querySelector('.cal-period').getBoundingClientRect().top >= c.querySelector('.cal-date').getBoundingClientRect().bottom`)));
  check('"Next period (est.)": a dashed circle around the date, 28 days after it', (await cellInfo(iso(25)))?.date.includes('cal-est')
    && (await js(`return getComputedStyle(${cell(iso(25))}.querySelector('.cal-date')).borderTopStyle === 'dashed'`)));
  check('empty state: "Check in for a few days to see your month."', (await isShown('month-empty')) && !(await isShown('month-takeaways')) && (await text('month-empty')) === 'Check in for a few days to see your month.');
  check('key: one row of labelled chips, "Followed · Changed · Rested · Period · Expected"', (await keyText()) === 'Followed · Changed · Rested · Period · Expected', await keyText());
  check('…directly above the calendar, and no other key', (await js(`const k = document.getElementById('month-key').getBoundingClientRect(); return k.bottom <= document.querySelector('.cal-head').getBoundingClientRect().top && document.querySelector('.cal-head').previousElementSibling.id === 'month-key'`))
    && (await js(`return document.getElementById('month-legend') === null && document.querySelectorAll('.cal-legend').length === 0`)));
  check('no workout emoji or other marks in the squares', (await js(`return document.querySelectorAll('#month-grid .cal-icon, #month-grid .cal-mark').length`)) === 0);
  check('"Last 7 days" hidden with no check-ins', !(await isShown('month-week')));
  await shot('1b-month-empty');
  await click('tab-today');
  check('"Today" tab → back to the check-in', (await isShown('screen-checkin')) && (await visibleStep()) === 'crampsFirst');
  // Tap targets ≥ 44px and form text ≥ 16px (iPhone Safari zooms in below 16px)
  const small = await js(`return [...document.querySelectorAll('#screen-checkin button, #screen-checkin .chip span, #screen-checkin input[type=number], summary')]
    .filter((el) => el.offsetParent !== null && el.getBoundingClientRect().height < 44).map((el) => el.id || el.textContent.trim().slice(0, 20)).join(', ')`);
  check('every visible tap target on the home screen is at least 44px tall', small === '', small);
  await shot('1-open-day4');

  check('first question: "Any cramps today?"', (await visibleStep()) === 'crampsFirst', await visibleStep());
  await tap('crampsToday', 'yes');
  check('after the first answer: "Edit my setup" and "Update my cycle" are hidden', !(await isShown('edit-setup')) && !(await isShown('update-cycle')));
  check('after the first answer: the science panel is hidden', !(await isShown('home-science')));
  check('after the first answer: the usual-workout-day line is hidden', !(await isShown('workout-day')));
  check('"Yes" → asks if the cramps are unusual', (await visibleStep()) === 'crampsCheck', await visibleStep());
  // Switching tabs in the middle of a check-in keeps her answers.
  check('tabs still show during the check-in', await isShown('tabs'));
  await openMonthTab();
  await click('tab-today');
  check('switching to "Your month" and back keeps her place and answers',
    (await visibleStep()) === 'crampsCheck' && (await isChecked('crampsToday', 'yes')) && (await isChecked('symptoms', 'cramps')), await visibleStep());
  check('it asks the new cramps question with "Yes" / "No, it\'s my usual"',
    (await js(`const s = document.querySelector('[data-step="crampsCheck"]'); return s.querySelector('.step-q').textContent.trim() + ' | ' + [...s.querySelectorAll('.chip span')].map((x) => x.textContent).join(' / ')`)) === `Are these cramps worse than your usual, not helped by pain relief, or coming with fever or vomiting? | Yes / No, it's my usual`);
  await tap('crampsUnusual', 'no');
  check('→ "What\'s on the plan today?"', (await visibleStep()) === 'workout', await visibleStep());
  await shot('1b-workout');
  await tap('workoutType', 'run');
  check('Run → "How far or how long?"', (await visibleStep()) === 'runAmount', await visibleStep());
  check('Next disabled before a distance is typed', await js(`return document.querySelector('[data-step="runAmount"] [data-next]').disabled`));
  await js(`const i = document.getElementById('runAmount'); i.value = '5'; i.dispatchEvent(new Event('input', { bubbles: true }))`);
  await tap('runUnit', 'miles');
  check('5 + miles → "What kind of run?"', (await visibleStep()) === 'runKind', await visibleStep());
  await tap('runKind', 'tempo');
  check('→ energy', (await visibleStep()) === 'energy', await visibleStep());
  check('5 dots, second one on (run follow-ups share the Workout dot)',
    JSON.stringify(await js(`return [document.querySelectorAll('#dots span').length, [...document.querySelectorAll('#dots span')].findIndex((d) => d.className === 'on')]`)) === '[5,1]');
  await click('step-back');
  check('back to an answered tap-to-answer question → "Next" shows', (await visibleStep()) === 'runKind' && (await isShown('step-continue')) && (await text('step-continue')) === 'Next');
  await shot('2b-back-continue');
  await click('step-continue');
  check('"Next" → next question, answer kept', (await visibleStep()) === 'energy' && (await isChecked('runKind', 'tempo')), await visibleStep());
  await shot('2-energy');
  await tap('energy', '2');
  check('→ sleep', (await visibleStep()) === 'sleep', await visibleStep());
  await tap('sleep', 'poor');
  check('→ symptoms', (await visibleStep()) === 'symptoms', await visibleStep());
  check('cramps already ticked from the first question', await isChecked('symptoms', 'cramps'));
  await tap('symptoms', 'heavy_flow');
  check('ticking a symptom does NOT auto-advance', (await visibleStep()) === 'symptoms', await visibleStep());
  await clickNext('symptoms');

  // Heavy flow: one screen, tap all that apply
  check('Next → ONE heavy-flow screen', (await visibleStep()) === 'heavyFlow', await visibleStep());
  check('it reads "Thanks for telling me. Is any of this happening?"',
    (await js(`return document.querySelector('[data-step="heavyFlow"] .step-q').textContent.trim()`)) === 'Thanks for telling me. Is any of this happening?');
  check('Next disabled until something is ticked', await js(`return document.querySelector('[data-step="heavyFlow"] [data-next]').disabled`));
  await tap('heavyFlowSigns', 'largeClots');
  check('ticking a sign does NOT auto-advance', (await visibleStep()) === 'heavyFlow', await visibleStep());
  await shot('3-heavy-flow');
  check('safety answers: clots = yes, the other three = no',
    JSON.stringify(await js(`return readCheckin().heavyFlow`)) === JSON.stringify({ soakingHourly: false, over7Days: false, largeClots: true, dizzyOrBreathless: false }),
    JSON.stringify(await js(`return readCheckin().heavyFlow`)));
  await tap('heavyFlowSigns', 'none');
  check('"None of these" clears the other ticks', !(await isChecked('heavyFlowSigns', 'largeClots')));
  check('"None of these" auto-advances (severity not asked twice) → soreness', (await visibleStep()) === 'soreness', await visibleStep());
  check('safety answers with "None of these": all four = no',
    JSON.stringify(await js(`return readCheckin().heavyFlow`)) === JSON.stringify({ soakingHourly: false, over7Days: false, largeClots: false, dizzyOrBreathless: false }));
  const dots = await js(`return { total: document.querySelectorAll('#dots span').length, on: [...document.querySelectorAll('#dots span')].findIndex((d) => d.className === 'on') }`);
  check('worst-day check-in (10 questions) still shows 5 dots, on the last', dots.total === 5 && dots.on === 4, JSON.stringify(dots));
  await click('step-back');
  check('back arrow → heavy-flow screen, answer kept', (await visibleStep()) === 'heavyFlow' && (await isChecked('heavyFlowSigns', 'none')));
  await tap('heavyFlowSigns', 'soakingHourly');
  check('ticking a sign clears "None of these"', !(await isChecked('heavyFlowSigns', 'none')));
  await clickNext('heavyFlow');
  check('Next → soreness', (await visibleStep()) === 'soreness', await visibleStep());
  await shot('4-soreness');
  await js(`document.querySelector('#checkin-form button[type="submit"]').click()`);
  await waitFor(() => isShown('screen-safety'));
  console.log('\n— Safety screen: heavy flow + soaking hourly —');
  check('soreness skipped is fine; soaking hourly → the safety screen', await isShown('screen-safety'));
  check('it shows the heavy-bleeding message, word for word',
    (await text('safety-messages')) === HEAVY_MSG, await text('safety-messages'));
  check('only that one message (cramps were "my usual")', (await js(`return document.querySelectorAll('#safety-messages p').length`)) === 1);
  check('no recommendation card', !(await isShown('screen-result')));
  check('safety screen is hidden from PostHog replays', await js(`return document.getElementById('screen-safety').classList.contains('ph-no-capture')`));
  check('no "You\'re set" panel on the safety screen', !(await panel()).shown && !(await isShown('done-actions')));
  await shot('4b-safety-heavy');

  // Update my cycle
  console.log('\n— Update my cycle —');
  await click('safety-back');
  check('back to a fresh check-in', (await visibleStep()) === 'crampsFirst', await visibleStep());
  check('fresh check-in: "Edit my setup", "Update my cycle", the science panel and the workout-day line show again', (await isShown('edit-setup')) && (await isShown('update-cycle')) && (await isShown('home-science')) && (await isShown('workout-day')));
  await click('update-cycle');
  check('"Update my cycle" opens its screen', await isShown('screen-cycle'));
  const summary = await text('cycle-summary');
  check('it shows the saved start date and today\'s day', summary.includes('so today is day 4.'), summary);
  check('date box starts at the saved start date', (await js(`return document.getElementById('cycleStart').value`)) === iso(-3));
  await shot('5-update-cycle');
  await setDate('cycleStart', iso(10));
  await js(`document.querySelector('#cycle-form button[type="submit"]').click()`);
  await waitFor(() => isShown('cycle-error'));
  check('a future date is refused, with a message', (await isShown('cycle-error')) && (await isShown('screen-cycle')));
  await setDate('cycleStart', iso(-5));
  await js(`document.querySelector('#cycle-form button[type="submit"]').click()`);
  await waitFor(() => isShown('screen-checkin'));
  check(`correcting the date → "${WEEKDAY} · Day 6 · est. follicular"`, (await text('context-text')) === `${WEEKDAY} · Day 6 · est. follicular`, await text('context-text'));
  check('confirmation: "Saved. Today is day 6."', (await text('cycle-message')) === 'Saved. Today is day 6.', await text('cycle-message'));
  check('not a period day any more → starts with the workout question', (await visibleStep()) === 'workout', await visibleStep());
  check('"Update my cycle" still shows after saving a date', await isShown('update-cycle'));
  await click('update-cycle');
  await click('cycle-today');
  check('"Today" fills in today\'s date', (await js(`return document.getElementById('cycleStart').value`)) === iso(0));
  await js(`document.querySelector('#cycle-form button[type="submit"]').click()`);
  await waitFor(() => isShown('screen-checkin'));
  check(`early period logged → "${WEEKDAY} · Day 1 · est. menstrual"`, (await text('context-text')) === `${WEEKDAY} · Day 1 · est. menstrual`, await text('context-text'));
  check('still no "has your period started" prompt on day 1', !(await isShown('period-box')));
  await click('update-cycle');
  await click('cycle-cancel');
  check('Cancel goes back to the check-in', await isShown('screen-checkin'));

  // ===== 2. Day 10: not a period day =====
  console.log('\n— Day 10, natural cycle —');
  const day10 = '22222222-2222-4222-8222-222222222222';
  await makeUser(day10, { ...BASE_PROFILE, lastPeriodStart: iso(-9) });
  await openAs(day10);
  check(`context reads "${WEEKDAY} · Day 10 · est. follicular"`, (await text('context-text')) === `${WEEKDAY} · Day 10 · est. follicular`, await text('context-text'));
  check('no period prompt (not due)', !(await isShown('period-box')));
  check('starts with the workout question', (await visibleStep()) === 'workout', await visibleStep());
  await tap('workoutType', 'walk_yoga');
  check('Walk or yoga → no detail question, straight to energy', (await visibleStep()) === 'energy', await visibleStep());
  await tap('energy', '4');
  await tap('sleep', 'good');
  await tap('symptoms', 'none');
  check('"Nothing, I feel good" auto-advances to soreness', (await visibleStep()) === 'soreness', await visibleStep());
  await click('step-back');
  await tap('symptoms', 'cramps');
  check('ticking cramps clears "Nothing, I feel good"', !(await isChecked('symptoms', 'none')));
  await clickNext('symptoms');
  check('cramps ticked here → cramps follow-up asked after symptoms', (await visibleStep()) === 'crampsCheck', await visibleStep());
  await tap('crampsUnusual', 'yes');
  check('"Yes" → soreness', (await visibleStep()) === 'soreness', await visibleStep());
  await js(`document.querySelector('#checkin-form button[type="submit"]').click()`);
  await waitFor(() => isShown('screen-safety'));
  console.log('\n— Safety screen: unusual cramps —');
  check('cramps "Yes" → the safety screen', await isShown('screen-safety'));
  check('it shows the unusual-cramps message, word for word',
    (await text('safety-messages')) === CRAMPS_MSG, await text('safety-messages'));
  check('no recommendation card', !(await isShown('screen-result')));
  await shot('6b-safety-cramps');
  await click('safety-back');
  check('"Back to check-in" → a fresh check-in', (await isShown('screen-checkin')) && (await visibleStep()) === 'workout', await visibleStep());

  console.log('\n— Great day: recommendation card (mock AI) —');
  await tap('workoutType', 'walk_yoga');
  await tap('energy', '5');
  await tap('sleep', 'good');
  await tap('symptoms', 'none');
  await submit();
  check('no symptoms → past the safety screen to the recommendation card', (await isShown('screen-result')) && !(await isShown('screen-safety')));
  check(`card shows "Day 10 · est. follicular"`, (await text('result-context')) === 'Day 10 · est. follicular', await text('result-context'));
  check('verdict "Keep"', (await text('result-verdict')) === 'Keep', await text('result-verdict'));
  check('headline "Keep your walk or yoga"', (await text('result-headline')) === 'Keep your walk or yoga', await text('result-headline'));
  check('prescription has a number', /\d/.test(await text('result-prescription')), await text('result-prescription'));
  check('reason shows', (await text('result-reason')).length > 0);
  check('no tip → tip box hidden', !(await isShown('result-tip')));
  const visibleButtons = () => js(`return [...document.querySelectorAll('#response-buttons button')].filter((b) => !b.hidden).map((b) => b.textContent).join(' / ')`);
  check('KEEP card: "Original plan" is hidden (the plan IS the recommendation)', (await visibleButtons()) === 'Do this / Something else / Rest', await visibleButtons());
  check('no button is marked chosen before she taps one', await js(`return [...document.querySelectorAll('#response-buttons button')].every((b) => !b.classList.contains('chosen'))`));
  check('"Do this" is the one solid main button; the others are light', await js(`const bs = [...document.querySelectorAll('#response-buttons button')]; return !bs[0].classList.contains('btn-secondary') && bs.slice(1).every((b) => b.classList.contains('btn-secondary'))`));
  const rows = () => js(`return [...document.querySelectorAll('#response-buttons button')].filter((b) => !b.hidden).map((b) => Math.round(b.getBoundingClientRect().top))`);
  const keepRows = await rows();
  check('KEEP card: "Do this" on its own row, "Something else" + "Rest" side by side (no lone button)', keepRows.length === 3 && keepRows[0] < keepRows[1] && keepRows[1] === keepRows[2], JSON.stringify(keepRows));
  check('card and response buttons are hidden from PostHog (ph-no-capture)', await js(`return ['result-context', 'result-headline', 'response-buttons'].every((id) => document.getElementById(id).closest('.ph-no-capture'))`));
  check('"Start a new check-in" is outside ph-no-capture, so its clicks are tracked', await js(`return !document.getElementById('result-new').closest('.ph-no-capture')`));
  await shot('7-card-great-day');
  let id = await js(`return currentCheckinId`);
  check('the check-in was saved with an ID', !!savedCheckin(id), id);
  check('saved: answers, recommendation, day/phase, and no response yet', (() => {
    const c = savedCheckin(id);
    return c.checkin.energy === 5 && c.recommendation.verdict === 'KEEP' && c.cycle.phase === 'follicular' && c.response === null && c.source === 'mock';
  })());
  check('before she answers: "See your month →" and "Start a new check-in" under the card, no panel',
    (await panel()).links && !(await panel()).shown && (await text('result-month')) === 'See your month →' && (await text('result-new')) === 'Start a new check-in');
  check('before she answers: "Do this" is the solid main button, the others plain', (await looks()) === 'Do this:solid / Something else:plain / Rest:plain', await looks());
  await respond('do_this');
  check('once saved: the two links are hidden, the panel shows instead', !(await panel()).links && (await panel()).shown);
  check('after "Do this": only her choice stands out', (await looks()) === 'Do this:chosen / Something else:plain / Rest:plain', await looks());
  check('"Do this" → panel: the card\'s title + "Enjoy your session!" (walk or yoga)', await panelIs('Keep your walk or yoga', 'Enjoy your session!'), JSON.stringify(await panel()));
  check('panel: "Saved to your month.", "Come back tomorrow morning…", "See your month" and "Redo today\'s check-in"', await (async () => {
    const p = await panel();
    return p.all.includes('Saved to your month.') && p.all.endsWith('Come back tomorrow morning for your next check-in.') && p.month === 'See your month' && p.redo === "Redo today's check-in";
  })(), JSON.stringify(await panel()));
  check('panel: no period line on day 10 (no prompt today)', (await panel()).period === null);
  check('panel: no "Saved." line any more, no colons', !(await panel()).all.includes('Saved.') && !(await panel()).all.includes(':'));
  check('panel sits right under the response buttons; card and buttons still visible',
    await js(`const b = document.getElementById('response-buttons'); return document.getElementById('done-panel').getBoundingClientRect().top >= b.getBoundingClientRect().bottom && b.offsetParent !== null && document.getElementById('result-headline').offsetParent !== null`));
  check('"See your month" is a main button', await js(`return document.getElementById('done-month').classList.contains('btn')`));
  check('panel text is hidden from PostHog; its two buttons stay trackable', await js(`return !!document.getElementById('done-panel').closest('.ph-no-capture') && !document.getElementById('done-month').closest('.ph-no-capture') && !document.getElementById('done-redo').closest('.ph-no-capture')`));
  check('card says who wrote it: "From CycleSync\'s built-in coach" (mock AI here)', (await isShown('result-author')) && (await text('result-author')) === "From CycleSync's built-in coach", await text('result-author'));
  check('response saved on the same check-in ID', savedCheckin(id).response === 'do_this');
  const filled = () => js(`return [...document.querySelectorAll('#response-buttons button')].filter((b) => b.classList.contains('chosen') && getComputedStyle(b).backgroundColor === 'rgb(243, 232, 238)').map((b) => b.textContent).join(',')`);
  check('the tapped button ("Do this") is marked chosen (plum tint + ✓)', (await filled()) === 'Do this', await filled());
  await respond('rest');
  check('changing to "Rest" updates the panel: "A rest day", "Enjoy your rest day."', savedCheckin(id).response === 'rest' && (await panelIs('A rest day', 'Enjoy your rest day.')), JSON.stringify(await panel()));
  check('now "Rest" is the chosen one', (await filled()) === 'Rest', await filled());
  check('after switching to "Rest": "Do this" is plain now, only "Rest" stands out', (await looks()) === 'Do this:plain / Something else:plain / Rest:chosen', await looks());
  await respond('something_else');
  check('"Something else" → "Something else today", "Have a good one!"', await panelIs('Something else today', 'Have a good one!'), JSON.stringify(await panel()));

  console.log('\n— Low-energy day: tempo run, energy 2, poor sleep —');
  await click('done-redo');
  check('"Redo today\'s check-in" → a fresh check-in', (await isShown('screen-checkin')) && (await visibleStep()) === 'workout', await visibleStep());
  check('…and the card area is back to its starting look (links, no panel, nothing chosen)',
    (await js(`return !document.getElementById('response-buttons').classList.contains('answered') && !document.querySelector('#response-buttons .chosen')`)) && !(await panel()).shown
      && (await js(`return !document.getElementById('result-month').hidden && !document.getElementById('result-new').hidden`)));
  await tap('workoutType', 'run');
  await js(`document.getElementById('runAmount').value = '5'; document.getElementById('runAmount').dispatchEvent(new Event('input', { bubbles: true }))`);
  await tap('runUnit', 'miles');
  await tap('runKind', 'tempo');
  await tap('energy', '2');
  await tap('sleep', 'poor');
  await tap('symptoms', 'none');
  await submit();
  check('verdict "Adjust"', (await text('result-verdict')) === 'Adjust', await text('result-verdict'));
  check('headline "Easy 3 miles instead of your 5-mile tempo run"', (await text('result-headline')) === 'Easy 3 miles instead of your 5-mile tempo run', await text('result-headline'));
  check('"5-mile" can\'t break across lines', (await js(`return [...document.querySelectorAll('#result-headline .nowrap')].map((s) => s.textContent).join(',')`)) === '5-mile');
  check('a tip shows', await isShown('result-tip'));
  check('the next card starts with the starting look: "Do this" solid, others plain, links shown',
    (await looks()) === 'Do this:solid / Original plan:plain / Something else:plain / Rest:plain' && (await panel()).links && !(await panel()).shown, await looks());
  check('ADJUST card: all four buttons, including "Original plan"', (await visibleButtons()) === 'Do this / Original plan / Something else / Rest', await visibleButtons());
  const adjRows = await rows();
  check('ADJUST card: "Do this", then "Original plan", then "Something else" + "Rest" on the same bottom row', adjRows[0] < adjRows[1] && adjRows[1] < adjRows[2] && adjRows[2] === adjRows[3], JSON.stringify(adjRows));
  await shot('8-card-low-energy');
  await respond('original_plan');
  check('"Original plan" → "Your planned run", "Enjoy your run!"', await panelIs('Your planned run', 'Enjoy your run!'), JSON.stringify(await panel()));
  check('after "Original plan": "Do this" is plain, only "Original plan" stands out', (await looks()) === 'Do this:plain / Original plan:chosen / Something else:plain / Rest:plain', await looks());
  await respond('do_this');
  check('changing to "Do this" on an ADJUST card → the card\'s title, "Enjoy your run!"', await panelIs('Easy 3 miles instead of your 5-mile tempo run', 'Enjoy your run!'), JSON.stringify(await panel()));

  console.log('\n— Cramps, "No, it\'s my usual" passes through —');
  await click('done-redo');
  await tap('workoutType', 'walk_yoga');
  await tap('energy', '3');
  await tap('sleep', 'ok');
  await tap('symptoms', 'cramps');
  await clickNext('symptoms');
  await tap('crampsUnusual', 'no');
  check('"No, it\'s my usual" → soreness', (await visibleStep()) === 'soreness', await visibleStep());
  await submit();
  check('usual cramps → recommendation card, no doctor message', (await isShown('screen-result')) && !(await isShown('screen-safety')));
  check('gentle option, not "Keep"', (await text('result-verdict')) === 'Adjust', await text('result-verdict'));
  check('rest offered as an equal option', /or rest/.test(await text('result-prescription')), await text('result-prescription'));
  check('no buttons were pre-selected, and no panel, before she answers this card', !(await js(`return !!document.querySelector('#response-buttons .chosen')`)) && !(await panel()).shown);
  await shot('9-card-cramps');
  await respond('rest');

  console.log('\n— REST card: energy 1 —');
  await click('done-redo');
  await tap('workoutType', 'strength');
  await tap('strengthFocus', 'full');
  await tap('strengthLoad', 'light');
  await tap('energy', '1');
  await tap('sleep', 'poor');
  await tap('symptoms', 'none');
  await submit();
  check('verdict "Rest"', (await text('result-verdict')) === 'Rest', await text('result-verdict'));
  check('REST card: "Rest" is hidden (it would repeat "Do this")', (await visibleButtons()) === 'Do this / Original plan / Something else', await visibleButtons());
  const restRows = await rows();
  check('REST card: each button on its own row (no lone half-width button)', restRows.length === 3 && restRows[0] < restRows[1] && restRows[1] < restRows[2]
    && (await js(`const w = [...document.querySelectorAll('#response-buttons button')].filter((b) => !b.hidden).map((b) => Math.round(b.getBoundingClientRect().width)); return w.every((x) => x === w[0])`)), JSON.stringify(restRows));
  check('hint above the buttons: "Tap one so your month shows what you did."', (await js(`const h = document.querySelector('#screen-result .response-hint'); return h.textContent === 'Tap one so your month shows what you did.' && h.offsetParent !== null && h.getBoundingClientRect().bottom <= document.getElementById('response-buttons').getBoundingClientRect().top`)));
  check('the hint never says CycleSync learns', !/learn/i.test(await js(`return document.querySelector('#screen-result .response-hint').textContent`)));
  await cdp('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 2, mobile: true });
  await sleep(300);
  check('375px: the REST card has no sideways scrolling', await js(`return document.documentElement.scrollWidth <= 375`));
  await shot('9b-card-rest-375');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await respond('do_this');
  check('"Do this" on a REST card → its title, "Enjoy your rest day."', await panelIs('Rest day instead of your light full-body session', 'Enjoy your rest day.'), JSON.stringify(await panel()));

  console.log('\n— SWAP card: run with usual cramps; the "You\'re set" panel —');
  await click('done-redo');
  await tap('workoutType', 'run');
  await js(`document.getElementById('runAmount').value = '5'; document.getElementById('runAmount').dispatchEvent(new Event('input', { bubbles: true }))`);
  await tap('runUnit', 'miles');
  await tap('runKind', 'easy');
  await tap('energy', '3');
  await tap('sleep', 'ok');
  await tap('symptoms', 'cramps');
  await clickNext('symptoms');
  await tap('crampsUnusual', 'no');
  await submit();
  check('verdict "Swap"', (await text('result-verdict')) === 'Swap', await text('result-verdict'));
  const swapTitle = await text('result-headline');
  await respond('do_this');
  check('"Do this" on a SWAP card → its title, "Enjoy today\'s workout!"', await panelIs(swapTitle, "Enjoy today's workout!"), JSON.stringify(await panel()));
  await cdp('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 2, mobile: true });
  await sleep(300);
  check('375px: card, buttons and panel with no sideways scrolling', await js(`return document.documentElement.scrollWidth <= 375`));
  await js(`document.getElementById('done-actions').scrollIntoView({ block: 'end' })`);
  await shot('11a-panel-swap-do-this-375');
  await respond('rest');
  check('then "Rest" → "A rest day", "Enjoy your rest day."', await panelIs('A rest day', 'Enjoy your rest day.'), JSON.stringify(await panel()));
  await js(`document.getElementById('done-actions').scrollIntoView({ block: 'end' })`);
  await shot('11b-panel-rest-375');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  // Saving fails (no connection): no panel, only the existing error.
  await js(`window.__realFetch = window.fetch; window.fetch = (url, opts) => String(url).includes('/api/response') ? Promise.reject(new TypeError('offline')) : window.__realFetch(url, opts)`);
  await js(`document.querySelector('#response-buttons [data-response="something_else"]').click()`);
  await waitFor(() => isShown('response-error'));
  check('saving fails → no panel, the error says it wasn\'t saved', !(await panel()).shown && (await text('response-error')) === 'Could not save that. Please try again.', JSON.stringify(await panel()));
  check('…and the two links are back under the card', (await panel()).links);
  // Over the save limit (429): same, with the server's own message.
  await js(`window.fetch = (url, opts) => String(url).includes('/api/response') ? Promise.resolve(new Response(JSON.stringify({ error: 'Too many changes for now. Please try again later.' }), { status: 429, headers: { 'content-type': 'application/json' } })) : window.__realFetch(url, opts)`);
  await js(`document.querySelector('#response-buttons [data-response="do_this"]').click()`);
  await waitFor(async () => (await text('response-error')).startsWith('Too many'));
  check('over the save limit → no panel, the limit message shows, links visible', !(await panel()).shown && (await panel()).links && (await text('response-error')) === 'Too many changes for now. Please try again later.', await text('response-error'));
  await js(`window.fetch = window.__realFetch`);
  await respond('rest');
  check('a later save that works brings the panel back and hides the links', (await panelIs('A rest day', 'Enjoy your rest day.')) && !(await panel()).links && !(await isShown('response-error')));

  // ===== 3. Late period =====
  console.log('\n— Day 37 of a 28-day cycle (late) —');
  const late = '33333333-3333-4333-8333-333333333333';
  await makeUser(late, { ...BASE_PROFILE, lastPeriodStart: iso(-36) });
  await openAs(late);
  check(`context reads "${WEEKDAY} · Day 37" (no phase)`, (await text('context-text')) === `${WEEKDAY} · Day 37`, await text('context-text'));
  check('no ⓘ icon or phase line', !(await isShown('info-toggle')) && !(await isShown('phase-info')));
  check('"might be late" prompt shows at the top', (await isShown('period-box')) && (await text('period-prompt')) === 'Your period might be late. Has it started?');
  await shot('6-late');
  await click('period-start');
  check('confirm reads "You\'re on day 37. Start a new cycle from today?"', (await text('period-confirm-text')) === "You're on day 37. Start a new cycle from today?", await text('period-confirm-text'));
  await click('period-cancel');
  check('Cancel hides the confirmation', !(await isShown('period-confirm')));
  await click('period-start');
  await click('period-yes');
  await waitFor(async () => (await text('context-text')).includes('Day 1'));
  check(`"Yes, start day 1" → "${WEEKDAY} · Day 1 · est. menstrual"`, (await text('context-text')) === `${WEEKDAY} · Day 1 · est. menstrual`, await text('context-text'));
  check('prompt disappears (now on her period)', !(await isShown('period-box')));
  check('confirmation: "Saved. Today is day 1."', (await text('cycle-message')) === 'Saved. Today is day 1.', await text('cycle-message'));

  // ===== 4. Period due =====
  console.log('\n— Day 27 of 28 (due) —');
  const due = '44444444-4444-4444-8444-444444444444';
  await makeUser(due, { ...BASE_PROFILE, lastPeriodStart: iso(-26) });
  await openAs(due);
  check('day 27 of 28: "Your period is due in about 2 days. Has it started?"', (await isShown('period-box')) && (await text('period-prompt')) === 'Your period is due in about 2 days. Has it started?', await text('period-prompt'));
  check('"Yes, it started today" and "Not yet" side by side', (await isShown('period-start')) && (await isShown('period-not-yet'))
    && (await js(`return document.getElementById('period-start').getBoundingClientRect().top === document.getElementById('period-not-yet').getBoundingClientRect().top`)));
  check('both period buttons are at least 44px tall', await js(`return ['period-start', 'period-not-yet'].every((id) => document.getElementById(id).getBoundingClientRect().height >= 44)`));
  await shot('10a-period-due');
  await click('period-not-yet');
  check('"Not yet" hides the prompt', !(await isShown('period-box')));
  check('…and nothing was saved (still day 27)', (await text('context-text')).includes('Day 27'), await text('context-text'));
  await cdp('Page.reload');
  await waitFor(() => isShown('screen-checkin'));
  check('…for the rest of today, even after a reload', !(await isShown('period-box')));
  await js(`localStorage.setItem('cyclesync.periodNotYet.${due}', '${iso(-1)}')`); // as if she tapped it yesterday
  await cdp('Page.reload');
  await waitFor(() => isShown('screen-checkin'));
  check('…and it comes back the next day if her period still isn\'t logged', await isShown('period-box'));

  console.log('\n— Day 28 of 28 (due tomorrow) —');
  const dueTomorrow = '44444444-5555-4444-8444-444444444444';
  await makeUser(dueTomorrow, { ...BASE_PROFILE, lastPeriodStart: iso(-27) });
  await openAs(dueTomorrow);
  check('day 28 of 28: "Your period is due tomorrow. Has it started?"', (await text('period-prompt')) === 'Your period is due tomorrow. Has it started?', await text('period-prompt'));

  // ===== 5. Hormonal contraception / prefer not to say =====
  for (const [contraception, id] of [['yes', '55555555-5555-4555-8555-555555555555'], ['prefer_not_to_say', '66666666-6666-4666-8666-666666666666']]) {
    console.log(`\n— Contraception "${contraception}" —`);
    await makeUser(id, { ...BASE_PROFILE, contraception, lastPeriodStart: iso(-3), workoutDays: ['sat'] });
    await openAs(id);
    check(`context reads "${WEEKDAY} · Day 4" (no phase)`, (await text('context-text')) === `${WEEKDAY} · Day 4`, await text('context-text'));
    check('no phase line, no ⓘ icon', !(await isShown('phase-info')) && !(await isShown('info-toggle')));
    check('one line explains why no phase is shown', (await isShown('no-phase-note')) && (await text('no-phase-note')) === 'No phase is shown when you use hormonal birth control or prefer not to say. How you feel still guides your plan.');
    if (contraception === 'yes') await shot('10-home-no-phase');
    await tap('crampsToday', 'no');
    await tap('workoutType', 'walk_yoga');
    await tap('energy', '3');
    await tap('sleep', 'ok');
    await tap('symptoms', 'none');
    await submit();
    check('card shows "Day 4" only (no phase)', (await text('result-context')) === 'Day 4', await text('result-context'));
    check('…with the same one-line explanation', await isShown('result-no-phase'));
    if (contraception === 'yes') await shot('10b-card-no-phase');
    await click('tab-month');
    await waitFor(() => js(`return !!${cell(iso(0))}`));
    check('"Your month" tab opens the calendar', await isShown('screen-month'));
    check('no dashed "Expected" circle anywhere, and "Expected" not in the key',
      (await js(`return document.querySelectorAll('#month-grid .cal-est').length`)) === 0 && !(await isShown('key-expected')) && !(await isShown('month-later')) && (await keyText()) === 'Followed · Changed · Rested · Period');
    check('"Period started" dot is still there (her own date)', (await cellInfo(iso(-3)))?.period);
    check('today\'s check-in shows right away: a faint grey square, no symbol (no button tapped)',
      (await cellInfo(iso(0)))?.cls.includes('s-checked') && (await js(`const c = ${cell(iso(0))}; return getComputedStyle(c).backgroundColor === 'rgb(230, 227, 220)' && c.children.length === 1`)), JSON.stringify(await cellInfo(iso(0))));
    check('…and its sentence', (await cellInfo(iso(0)))?.label === `Today, ${WEEKDAY} ${shortIso(iso(0))}. You checked in for a walk or yoga but didn't pick an option.`, (await cellInfo(iso(0)))?.label);
    check('no estimate sentence on any day', (await js(`return [...document.querySelectorAll('#month-grid .cal-day')].every((c) => !c.getAttribute('aria-label').includes('estimate'))`)));
    if (WEEKDAY !== 'Saturday') check('not a usual workout day → no workout-day line', !(await isShown('workout-day')));
    await makeUser(id, { ...BASE_PROFILE, contraception, lastPeriodStart: iso(-40), workoutDays: ['sat'] });
    await openAs(id);
    check('day 41: no "late" prompt', !(await isShown('period-box')));
  }

  // ===== 5b. Rate limit =====
  console.log('\n— Rate limit —');
  const busy = '99999999-9999-4999-8999-999999999999';
  await makeUser(busy, { ...BASE_PROFILE, lastPeriodStart: iso(-9) });
  const quick = { workout: { type: 'walk_yoga' }, energy: 3, sleep: 'ok', symptoms: ['none'], soreness: null };
  // Setup + 20 check-ins = 21 saves, under the save limit (30 per 10 minutes),
  // so this tests the AI limit (5 per 10 minutes).
  const rapid = (count) => Promise.all(Array.from({ length: count }, () => fetch(`${BASE}/api/checkin`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-invite-code': userCodes[busy] },
    body: JSON.stringify({ userId: busy, today: iso(0), checkin: quick }),
  }).then((r) => r.status)));
  const statuses = await rapid(20);
  check('20 rapid check-ins → 5 get through, 15 refused with 429',
    statuses.filter((x) => x === 200).length === 5 && statuses.filter((x) => x === 429).length === 15, statuses.join(','));
  await openAs(busy);
  await tap('workoutType', 'walk_yoga');
  await tap('energy', '3');
  await tap('sleep', 'ok');
  await tap('symptoms', 'none');
  await js(`document.querySelector('#checkin-form button[type="submit"]').click()`);
  await waitFor(() => isShown('checkin-error'));
  check('the 6th, from the screen, shows "try again in a few minutes"', (await text('checkin-error')) === "You've checked in a lot just now. Try again in a few minutes.", await text('checkin-error'));
  await shot('rate-limited');
  // Past 30 saves in 10 minutes: the save limit (every route that writes data)
  await rapid(9);
  await js(`document.querySelector('#checkin-form button[type="submit"]').click()`);
  await waitFor(async () => (await text('checkin-error')).startsWith("You've made"));
  check('past 30 saves in 10 minutes, the screen shows the save-limit message', (await text('checkin-error')) === "You've made a lot of changes just now. Try again in a few minutes.", await text('checkin-error'));

  // ===== 6. Invite links and new visitors =====
  console.log('\n— Invite links —');
  await cdp('Page.navigate', { url: `${BASE}/` });
  await sleep(300);
  await js(`localStorage.clear()`);
  await cdp('Page.reload');
  await waitFor(() => isShown('screen-invite'));
  check('no invite code → the welcome screen, nothing else', (await isShown('welcome')) && !(await isShown('screen-onboarding')) && !(await isShown('screen-checkin')) && !(await isShown('tabs')));
  check('welcome: says what CycleSync does', (await text('welcome')).includes('20-second morning check-in. It tells you whether to keep, adjust, swap or rest today\'s workout, based on how you feel and your cycle.'));
  check('welcome: a big "Try the demo" button', (await text('try-demo')) === 'Try the demo' && (await js(`return document.getElementById('try-demo').getBoundingClientRect().height >= 52`)));
  check('welcome: "Have a personal link?" and the made-up sample profile line',
    (await text('welcome')).includes('Have a personal link? Open it to use your own account.') && (await text('welcome')).includes('The demo uses a made-up sample profile'));
  check('welcome: the demo label, "demo is full" and "link no longer works" start hidden',
    !(await isShown('demo-bar')) && !(await isShown('demo-full')) && !(await isShown('invite-dead')) && !(await isShown('demo-error')));
  await shot('welcome');

  await cdp('Page.navigate', { url: `${BASE}/?code=not-a-real-code-at-all` });
  await waitFor(() => isShown('screen-invite'));
  check('a wrong code → "This link no longer works" (not the welcome screen)', (await isShown('invite-dead')) && !(await isShown('welcome')));
  check('…and the wrong code is removed from the address bar too', !(await js(`return location.href`)).includes('code='), await js(`return location.href`));

  await cdp('Page.navigate', { url: `${BASE}/?code=${CODE}` });
  await waitFor(() => isShown('screen-onboarding'));
  check('a new visitor with her invite link sees onboarding', await isShown('screen-onboarding'));
  check('no tabs during first-time setup', !(await isShown('tabs')));
  check('setup says "Your answers stay private."', await js(`return document.querySelector('#screen-onboarding .muted').textContent.includes('Your answers stay private.')`));
  await shot('0-setup');
  check('setup: empty date field shows "Tap to pick a date"', await js(`const p = document.querySelector('#screen-onboarding .date-placeholder'); return p.textContent === 'Tap to pick a date' && getComputedStyle(p).display !== 'none'`));
  check('setup: science panel shows, closed', await js(`const d = document.querySelector('.science-slot[data-screen="setup"] details'); return !!d && !d.open && d.offsetParent !== null`));
  const smallText = await js(`return [...document.querySelectorAll('input[type=date], input[type=number]')].filter((i) => parseFloat(getComputedStyle(i).fontSize) < 16).map((i) => i.id || i.name).join(', ')`);
  check('every form field uses 16px+ text (no iPhone zoom)', smallText === '', smallText);
  await js(`document.querySelector('.science-slot[data-screen="setup"] summary').click()`);
  check('tapping it opens the four points', (await js(`return document.querySelectorAll('.science-slot[data-screen="setup"] details[open] .panel-body p').length`)) === 4);
  check('…starting "Studies find your cycle phase has only a small effect"', (await js(`return document.querySelector('.science-slot[data-screen="setup"] .panel-body p').textContent`)).startsWith('Studies find your cycle phase has only a small effect on performance on average'));
  await shot('0b-setup-science');
  await js(`document.querySelector('.science-slot[data-screen="setup"] summary').click()`);
  await js(`const i = document.getElementById('lastPeriodStart'); i.value = '2026-11-01'; i.dispatchEvent(new Event('input', { bubbles: true }))`);
  check('placeholder hides once a date is picked', await js(`return getComputedStyle(document.querySelector('#screen-onboarding .date-placeholder')).display === 'none'`));
  await js(`document.getElementById('lastPeriodStart').value = ''`);
  const href = await js(`return location.href`);
  check('the code is removed from the address bar right away', href === `${BASE}/`, href);
  check('the code is saved in this browser', (await js(`return localStorage.getItem('cyclesync.inviteCode')`)) === CODE);
  await cdp('Page.reload');
  await waitFor(() => isShown('screen-onboarding'));
  check('after a reload (no code in the address) she still gets in', await isShown('screen-onboarding'));

  // ===== 6b. Old and new links on the same phone (bug, Nov 19) =====
  // Her phone had a setup made with an old invite, then that invite was
  // revoked and she got a new link. Normal Safari said "Could not reach the
  // server"; a Private tab (empty storage) worked.
  console.log('\n— Old and new links on the same phone —');
  const dbFile = join(WORK, 'db.json');
  const readDb = () => JSON.parse(readFileSync(dbFile, 'utf8'));
  const deadShown = async () => (await isShown('screen-invite')) && (await isShown('invite-dead')) && !(await isShown('welcome'));
  const phone = 'dddddddd-1111-4111-8111-111111111111';
  await makeUser(phone, { ...BASE_PROFILE, lastPeriodStart: iso(-5) }); // her setup, made with her old invite
  const oldCode = userCodes[phone];
  const newCode = newInvite(BASE, 'eeeeeeee-new-link'); // her new link, no setup yet
  const oldProfile = JSON.stringify(readDb().profiles[phone]);

  // No link this visit, saved code is someone else's invite → dead link.
  await openAs(phone);
  await cdp('Page.navigate', { url: `${BASE}/` });
  await sleep(300);
  await js(`localStorage.setItem('cyclesync.inviteCode', '${newCode}')`);
  await cdp('Page.reload');
  await waitFor(deadShown);
  check('saved setup belongs to another invite, no link this visit → "This link no longer works"', await deadShown());
  check('…with the exact wording', (await text('invite-dead')) === 'This link no longer works. Ask Julia for a new one.', await text('invite-dead'));
  check('…and the browser ID is kept', (await js(`return localStorage.getItem('cyclesync.userId')`)) === phone);
  await shot('dead-link');

  // Option (b): she opens the NEW link while the phone still has the old
  // code and the old browser ID → fresh browser ID, onboarding.
  await js(`localStorage.setItem('cyclesync.inviteCode', '${oldCode}')`);
  await cdp('Page.navigate', { url: `${BASE}/?code=${newCode}` });
  await waitFor(() => isShown('screen-onboarding'));
  check('new link on a phone set up with another invite → onboarding', await isShown('screen-onboarding'));
  const freshId = await js(`return localStorage.getItem('cyclesync.userId')`);
  check('…with a fresh browser ID', /^[0-9a-f-]{36}$/.test(freshId) && freshId !== phone, freshId);
  check('…and the new code replaced the old saved one', (await js(`return localStorage.getItem('cyclesync.inviteCode')`)) === newCode);
  check('…and the old setup is untouched in the data file', JSON.stringify(readDb().profiles[phone]) === oldProfile);
  check('…and nothing was saved for the fresh ID yet', !readDb().profiles[freshId]);

  // Revoked code saved, no link this visit → dead link (not "Could not reach").
  const data = readDb();
  const oldInvite = Object.values(data.invites).find((i) => i.codeHash === hashInviteCode(oldCode));
  oldInvite.revokedAt = new Date().toISOString();
  writeFileSync(dbFile, JSON.stringify(data));
  await js(`localStorage.setItem('cyclesync.userId', '${phone}'); localStorage.setItem('cyclesync.inviteCode', '${oldCode}')`);
  await cdp('Page.navigate', { url: `${BASE}/` });
  await waitFor(deadShown);
  check('revoked code saved, no link → "This link no longer works"', await deadShown());

  // A malformed link clears the saved code and is a dead link too.
  await cdp('Page.navigate', { url: `${BASE}/?code=${newCode}x` });
  await waitFor(deadShown);
  check('malformed ?code= → "This link no longer works"', await deadShown());
  check('…and the saved code is cleared', (await js(`return localStorage.getItem('cyclesync.inviteCode')`)) === null);

  // "Could not reach the server" only when the request really fails.
  let interceptContext = (requestId) => cdp('Fetch.failRequest', { requestId, errorReason: 'InternetDisconnected' });
  eventHandlers['Fetch.requestPaused'] = ({ requestId }) => interceptContext(requestId);
  await cdp('Fetch.enable', { patterns: [{ urlPattern: '*/api/context*' }] });
  await js(`localStorage.setItem('cyclesync.inviteCode', '${newCode}')`);
  await cdp('Page.reload');
  await waitFor(async () => (await text('loading')) !== 'Loading…');
  check('network failure → "Could not reach the server"', (await text('loading')) === 'Could not reach the server.', await text('loading'));
  interceptContext = (requestId) => cdp('Fetch.fulfillRequest', {
    requestId, responseCode: 500, responseHeaders: [{ name: 'content-type', value: 'application/json' }],
    body: Buffer.from('{"error":"boom"}').toString('base64'),
  });
  await cdp('Page.reload');
  await waitFor(async () => (await text('loading')) !== 'Loading…');
  check('server error → "Something went wrong", not "Could not reach"', (await text('loading')) === 'Something went wrong. Please try again.', await text('loading'));
  await shot('11-error');
  await cdp('Fetch.disable');
  delete eventHandlers['Fetch.requestPaused'];


  // ===== 6b1. Contraception on a "due" day: no period line in the panel =====
  console.log('\n— Hormonal contraception, day 26 of 28: no period line in the panel —');
  const pillDue = '57575757-5757-4575-8575-575757575757';
  await makeUser(pillDue, { ...BASE_PROFILE, contraception: 'yes', lastPeriodStart: iso(-25) });
  await openAs(pillDue);
  await tap('workoutType', 'walk_yoga');
  await tap('energy', '4');
  await tap('sleep', 'good');
  await tap('symptoms', 'none');
  await submit();
  await respond('do_this');
  check('panel shows, with no period estimate (contraception rule)', (await panel()).shown && (await panel()).period === null && !(await panel()).all.includes('period'), JSON.stringify(await panel()));

  console.log('\n— Saving fails on a fresh card (first tap) —');
  await click('done-redo');
  await tap('workoutType', 'walk_yoga');
  await tap('energy', '4');
  await tap('sleep', 'good');
  await tap('symptoms', 'none');
  await submit();
  await js(`window.realFetch = window.fetch; window.fetch = (url, opts) => String(url).includes('/api/response') ? Promise.reject(new TypeError('offline')) : realFetch(url, opts)`);
  await js(`document.querySelector('#response-buttons [data-response="do_this"]').click()`);
  await waitFor(() => isShown('response-error'));
  check('first tap not saved → no panel, links still there, nothing chosen, "Do this" still solid',
    !(await panel()).shown && (await panel()).links && (await looks()) === 'Do this:solid / Something else:plain / Rest:plain', await looks());
  await js(`window.fetch = window.realFetch`);

  // ===== 6b2. A real tester's month with only a few check-ins =====
  // Seeded straight into the temporary data file (past days can't be sent
  // through the app). Includes the Dec 7 bug: "Do this" on a REST card.
  console.log('\n— A real tester\'s month, few check-ins —');
  const few = 'ffffffff-1111-4111-8111-111111111111';
  await makeUser(few, { ...BASE_PROFILE, lastPeriodStart: iso(-12) });
  {
    const data = readDb();
    const inviteId = data.profiles[few].inviteId;
    const seed = [[-9, 'run', 'KEEP', 'do_this'], [-6, 'strength', 'REST', 'do_this'], [-4, 'class', 'ADJUST', 'something_else'], [-1, 'run', 'KEEP', null], [0, 'walk_yoga', 'ADJUST', 'rest']];
    for (const [ago, type, verdict, response] of seed) {
      const id = `seed-${few}-${ago}`;
      data.checkins[id] = { id, userId: few, inviteId, date: iso(ago), checkin: { workout: { type } }, recommendation: { verdict }, response, source: 'mock', createdAt: new Date(Date.now() + ago * 86_400_000).toISOString() };
    }
    writeFileSync(dbFile, JSON.stringify(data));
  }
  await openAs(few);
  await openMonthTab();
  await waitFor(() => js(`return !!document.querySelector('#month-grid .s-rested')`));
  check('"Do this" on a REST card shows as Rested (bug fix), with its sentence',
    (await cellInfo(iso(-6)))?.cls.includes('s-rested') && (await cellInfo(iso(-6)))?.moon
      && (await cellInfo(iso(-6)))?.label === `${weekdayOf(iso(-6))}, ${shortIso(iso(-6))}. You planned a strength session and rested, as CycleSync suggested.`, JSON.stringify(await cellInfo(iso(-6))));
  check('today on a rested day: outline still clearly visible around the deep plum square',
    (await cellInfo(iso(0)))?.cls.includes('today') && (await cellInfo(iso(0)))?.cls.includes('s-rested')
      && (await markContrasts()).some((m) => m.d === iso(0) && m.what.startsWith('today') && m.r >= 3 && m.offset >= 1));
  const fewWeak = (await markContrasts()).filter((m) => m.r < (m.what === 'date' ? 4.5 : 3));
  check('every date and mark readable here too', fewWeak.length === 0, JSON.stringify(fewWeak));
  const fewTakeaways = await js(`return [...document.querySelectorAll('#month-takeaways li')].map((li) => li.textContent)`);
  check('takeaways: followed 2 of the 4 answered (the REST card counts as followed), then the count',
    fewTakeaways[0] === 'You followed 2 of the 4 recommendations you answered.' && /^5 check-ins since /.test(fewTakeaways[1]), JSON.stringify(fewTakeaways));
  check('no "most common workout" line for 2 runs of 5 (too weak)', fewTakeaways.length === 2, JSON.stringify(fewTakeaways));
  const fewWeek = await js(`return [...document.querySelectorAll('#month-week-list li')].map((li) => li.textContent)`);
  check('"Last 7 days": 4 lines, newest first, plain sentences', JSON.stringify(fewWeek) === JSON.stringify([
    `Today, ${WEEKDAY} ${shortIso(iso(0))}. You planned a walk or yoga and took a rest day.`,
    `${weekdayOf(iso(-1))}, ${shortIso(iso(-1))}. You checked in for a run but didn't pick an option.`,
    `${weekdayOf(iso(-4))}, ${shortIso(iso(-4))}. You planned a class and did something else.`,
    `${weekdayOf(iso(-6))}, ${shortIso(iso(-6))}. You planned a strength session and rested, as CycleSync suggested.`,
  ]), JSON.stringify(fewWeek));
  check('checked in with no tap: a faint grey square, no symbol', (await cellInfo(iso(-1)))?.cls.includes('s-checked')
    && (await js(`const c = ${cell(iso(-1))}; return getComputedStyle(c).backgroundColor === 'rgb(230, 227, 220)' && c.children.length === 1`)));
  check('no dots except the period dot anywhere', (await js(`return document.querySelectorAll('#month-grid .cal-dot').length`)) === 0);
  await cdp('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 2, mobile: true });
  await sleep(300);
  check('375px: no sideways scrolling', await js(`return document.documentElement.scrollWidth <= 375`));
  await shot('month-few-checkins-375');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });

  // ===== 6c. The demo (Build 5) =====
  console.log('\n— The demo —');
  await cdp('Page.navigate', { url: `${BASE}/` });
  await sleep(300);
  await js(`localStorage.clear()`);
  await cdp('Page.reload');
  await waitFor(() => isShown('welcome'));
  const demoInvitesBefore = Object.values(readDb().invites).filter((i) => i.isDemo).length;
  await click('try-demo');
  await waitFor(() => isShown('screen-checkin'));
  const demoUser = await js(`return localStorage.getItem('cyclesync.userId')`);
  check('"Try the demo" → straight to today\'s check-in (no setup)', await isShown('screen-checkin'));
  check('…as a new demo copy of its own', Object.values(readDb().invites).filter((i) => i.isDemo).length === demoInvitesBefore + 1
    && readDb().profiles[demoUser] && Object.values(readDb().invites).find((i) => i.id === readDb().profiles[demoUser].inviteId)?.isDemo === true);
  check('"Demo profile · sample data" label shows', (await isShown('demo-bar')) && (await text('demo-bar')).startsWith('Demo profile · sample data'));
  check(`demo is on day 26, est. luteal`, (await text('context-text')) === `${WEEKDAY} · Day 26 · est. luteal`, await text('context-text'));
  check('…so "Your period is due in about 3 days" shows', (await isShown('period-box')) && (await text('period-prompt')) === 'Your period is due in about 3 days. Has it started?', await text('period-prompt'));
  check('"Leave demo" is at least 44px tall', await js(`return document.getElementById('leave-demo').getBoundingClientRect().height >= 44`));
  check('first visit: the demo note shows at the top of Today',
    (await isShown('demo-note')) && (await text('demo-note')).startsWith('This is a sample profile. Do a quick check-in, then open Your month to see her last four weeks.')
      && (await js(`return document.getElementById('tabs').getBoundingClientRect().bottom <= document.getElementById('demo-note').getBoundingClientRect().top && document.getElementById('demo-note').getBoundingClientRect().bottom <= document.getElementById('screen-checkin').getBoundingClientRect().top`)));
  check('its close button is at least 44px', await js(`const r = document.getElementById('demo-note-close').getBoundingClientRect(); return r.width >= 44 && r.height >= 44`));
  await shot('demo-0-note');
  check('tabs show under the demo bar', (await isShown('tabs')) && (await js(`return document.getElementById('demo-bar').getBoundingClientRect().bottom <= document.getElementById('tabs').getBoundingClientRect().top`)));
  await shot('demo-1-home');

  // "Your month" in the demo: 20 sample check-ins, period markers, takeaways
  await openMonthTab();
  check('the demo note is only on Today', !(await isShown('demo-note')));
  await click('tab-today');
  check('…back on Today it shows again until closed', await isShown('demo-note'));
  await click('demo-note-close');
  check('"×" closes it', !(await isShown('demo-note')));
  await cdp('Page.reload');
  await waitFor(() => isShown('screen-checkin'));
  check('…and it stays closed for this demo copy (after a reload)', (await isShown('demo-bar')) && !(await isShown('demo-note')));
  await openMonthTab();
  check('label shows on "Your month"', await isShown('demo-bar'));
  const fills = await js(`const n = {}; for (const c of document.querySelectorAll('#month-grid .cal-day')) for (const k of ['s-followed', 's-changed', 's-rested', 's-checked']) if (c.classList.contains(k)) n[k] = (n[k] ?? 0) + 1; return JSON.stringify(n)`);
  check('one fill per day: 14 Followed, 4 Changed, 2 Rested', fills === JSON.stringify({ 's-followed': 14, 's-changed': 4, 's-rested': 2 }), fills);
  check('no workout emoji or other marks in the squares', (await js(`return document.querySelectorAll('#month-grid .cal-icon, #month-grid .cal-mark').length`)) === 0);
  check('rested days have a tiny moon', (await js(`return [...document.querySelectorAll('#month-grid .s-rested')].every((c) => c.querySelector('.cal-moon'))`)));
  const grey = await js(`${CONTRAST_JS} const f = (cls) => getComputedStyle(document.querySelector('#month-grid .' + cls)).backgroundColor;
    const plain = getComputedStyle(document.querySelector('#month-grid .cal-day:not([class*=" s-"]):not(.future)')).backgroundColor;
    return [ratio(plain, f('s-changed')), ratio(f('s-changed'), f('s-followed')), ratio(f('s-followed'), f('s-rested'))].map((r) => Math.round(r * 100) / 100)`);
  check('fills step clearly in lightness (readable in grayscale): plain → Changed → Followed → Rested', grey.every((r) => r >= 1.4), JSON.stringify(grey));
  check('today outlined, no check-in yet', (await cellInfo(iso(0)))?.cls.includes('today') && !(await cellInfo(iso(0)))?.cls.includes(' s-'));
  check('"Period started" 25 days ago (a rested day), "Expected" in 3 days',
    (await cellInfo(iso(-25)))?.period && (await cellInfo(iso(-25)))?.cls.includes('s-rested') && (await cellInfo(iso(3)))?.date.includes('cal-est'));
  const demoMarks = await markContrasts();
  const weakDemo = demoMarks.filter((m) => m.r < (m.what === 'date' ? 4.5 : 3));
  check('every date is readable on its fill (4.5+), every mark visible (3+)', weakDemo.length === 0, JSON.stringify(weakDemo));
  check('period dot on a rested day (Nov 11-style): white on deep plum',
    demoMarks.some((m) => m.d === iso(-25) && m.what === 'period dot' && m.r >= 7), JSON.stringify(demoMarks.filter((m) => m.d === iso(-25))));
  const dotMoon = await js(`const c = ${cell(iso(-25))}; const r = (el) => el.getBoundingClientRect(); return { cell: [r(c).top, r(c).bottom], dot: [r(c.querySelector('.cal-period')).top, r(c.querySelector('.cal-period')).bottom], moon: [r(c.querySelector('.cal-moon')).top, r(c.querySelector('.cal-moon')).bottom] }`);
  check('period dot and moon on the same day don\'t overlap', dotMoon.dot[1] + 2 <= dotMoon.moon[0], JSON.stringify(dotMoon));
  check('today\'s outline sits outside the square, on the page', demoMarks.some((m) => m.what.startsWith('today') && m.offset >= 1 && m.r >= 3));
  check('days after today are shown as upcoming', (await cellInfo(iso(1)))?.cls.includes('future'));
  const takeawaysText = await js(`return [...document.querySelectorAll('#month-takeaways li')].map((li) => li.textContent)`);
  check('3 takeaways, strongest first: rest days near a period, followed 14 of 20, the count',
    takeawaysText.length === 3 && takeawaysText[0] === 'Both your rest days came just before or at the start of your period.'
      && takeawaysText[1] === 'You followed 14 of 20 recommendations.' && /^20 check-ins since /.test(takeawaysText[2]), JSON.stringify(takeawaysText));
  const week = await js(`return [...document.querySelectorAll('#month-week-list li')].map((li) => li.textContent)`);
  check('"Last 7 days" under the calendar: 5 check-ins, newest first, same sentences',
    (await isShown('month-week')) && week.length === 5 && week[0].startsWith(`${weekdayOf(iso(-1))}, ${shortIso(iso(-1))}. `) && week[1] === `${weekdayOf(iso(-2))}, ${shortIso(iso(-2))}. You planned a class and took a rest day.`
      && (await js(`return document.getElementById('month-week').getBoundingClientRect().top >= document.getElementById('month-grid').getBoundingClientRect().bottom`)), JSON.stringify(week));
  check('no empty-state line when there are enough check-ins', !(await isShown('month-empty')));
  check('takeaways sit above the calendar, under the date range',
    await js(`const r = (id) => document.getElementById(id).getBoundingClientRect(); return r('month-range').bottom <= r('month-takeaways').top && r('month-takeaways').bottom <= r('month-grid').top`));
  check('"Tap a day for details." until a day is tapped', (await text('month-detail')) === 'Tap a day for details.');
  check('only today has an outline', await js(`return [...document.querySelectorAll('#month-grid .cal-day')].filter((c) => getComputedStyle(c).outlineStyle !== 'none').map((c) => c.dataset.date).join(',')`) === iso(0));
  await js(`${cell(iso(-25))}.click()`);
  await sleep(100);
  const detail = await text('month-detail');
  check('tap a day → one plain sentence starting with the date, no colons',
    detail === `${weekdayOf(iso(-25))}, ${shortIso(iso(-25))}. You planned a class and took a rest day. Your period started.` && !detail.includes(':'), detail);
  check('the tapped day keeps its fill and gets no outline (underlined date instead)',
    await js(`const c = ${cell(iso(-25))}; const s = getComputedStyle(c); return c.classList.contains('picked') && s.backgroundColor === 'rgb(90, 45, 77)' && s.outlineStyle === 'none' && getComputedStyle(c.querySelector('.cal-date')).textDecorationLine === 'underline'`));
  await js(`${cell(iso(3))}.click()`);
  await sleep(100);
  check('the expected day says it\'s an estimate', (await text('month-detail')) === `${weekdayOf(iso(3))}, ${shortIso(iso(3))}. Your next period may start around this day (estimate).`, await text('month-detail'));
  await js(`${cell(iso(-25))}.click()`);
  await shot('demo-1b-month');

  // Phone width 375px: everything fits, nothing scrolls sideways
  await cdp('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 2, mobile: true });
  await sleep(300);
  check('375px: no sideways scrolling', (await js(`return document.documentElement.scrollWidth <= 375`)), await js(`return document.documentElement.scrollWidth`));
  check('375px: all 7 days of a week fit in one row', (await js(`const cs = [...document.querySelectorAll('#month-grid .cal-day')].slice(0, 7).map((c) => c.getBoundingClientRect().top); return cs.every((t) => t === cs[0])`)));
  check('375px: dates and marks are not cut off', await js(`return [...document.querySelectorAll('#month-grid .cal-day')].every((c) => c.scrollWidth <= c.clientWidth + 1)`));
  check('375px: key words are readable (13px or more)', await js(`return parseFloat(getComputedStyle(document.querySelector('#month-key li')).fontSize) >= 13`));
  check('375px: the key fits on one row', await js(`const ts = [...document.querySelectorAll('#month-key li')].map((li) => li.getBoundingClientRect().top); const k = document.getElementById('month-key'); return ts.every((t) => t === ts[0]) && k.scrollWidth <= k.clientWidth`));
  await shot('demo-1c-month-375');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await click('tab-today');

  await click('update-cycle');
  check('label shows on "Update my cycle"', (await isShown('screen-cycle')) && (await isShown('demo-bar')));
  check('no tabs on "Update my cycle"', !(await isShown('tabs')));
  await click('cycle-cancel');
  await click('edit-setup');
  await waitFor(() => isShown('screen-onboarding'));
  check('no tabs on setup', !(await isShown('tabs')));
  check('label shows on setup, filled with the sample profile',
    (await isShown('demo-bar')) && (await js(`return document.getElementById('cycleLength').value`)) === '28' && (await isChecked('goal', 'train_for_event')));
  await js(`document.querySelector('#onboarding-form button[type="submit"]').click()`);
  await waitFor(() => isShown('screen-checkin'));

  // A real check-in for today (mock AI here; the live site uses the real AI)
  await tap('workoutType', 'run');
  await js(`const i = document.getElementById('runAmount'); i.value = '5'; i.dispatchEvent(new Event('input', { bubbles: true }))`);
  await tap('runUnit', 'miles');
  await tap('runKind', 'tempo');
  await tap('energy', '3');
  await tap('sleep', 'ok');
  await tap('symptoms', 'none');
  await submit();
  check('demo check-in → a recommendation card', await isShown('screen-result'));
  check('label shows on the card', await isShown('demo-bar'));
  check('card context: "Day 26 · est. luteal"', (await text('result-context')) === 'Day 26 · est. luteal', await text('result-context'));
  await shot('demo-2-card');
  await respond('do_this');
  check('demo "Do this" on a KEEP run → its title, "Enjoy your run!", and the period line (day 26 of 28)',
    await panelIs('Keep your 5-mile tempo run', 'Enjoy your run!', 'Your period is due in about 3 days.'), JSON.stringify(await panel()));
  await cdp('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 2, mobile: true });
  await sleep(300);
  check('375px: the card has no sideways scrolling', await js(`return document.documentElement.scrollWidth <= 375`));
  await shot('demo-2b-card-do-this-375');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  check('"See your month" button in the panel', (await isShown('done-month')) && (await text('done-month')) === 'See your month' && !(await isShown('result-month')));
  await click('done-month');
  await waitFor(async () => (await cellInfo(iso(0)))?.cls.includes('s-followed'));
  check('today\'s check-in shows right away: a Followed square, still outlined',
    (await cellInfo(iso(0)))?.cls.includes('today') && (await cellInfo(iso(0)))?.label === `Today, ${WEEKDAY} ${shortIso(iso(0))}. You planned a run and followed CycleSync's suggestion.`, JSON.stringify(await cellInfo(iso(0))));
  check('…and tops "Last 7 days"', (await js(`return document.querySelector('#month-week-list li').textContent`)).startsWith('Today, '));
  check('takeaways update: 21 check-ins, followed 15 of 21',
    (await js(`return [...document.querySelectorAll('#month-takeaways li')].map((li) => li.textContent).join(' | ')`)).includes('You followed 15 of 21 recommendations.'));
  await click('tab-today');
  check('"Today" goes back to the card', await isShown('screen-result'));
  await click('done-redo');

  // Safety rules work the same in the demo
  await tap('workoutType', 'class');
  await tap('classType', 'spin');
  await tap('energy', '3');
  await tap('sleep', 'ok');
  await tap('symptoms', 'heavy_flow');
  await clickNext('symptoms');
  await tap('heavyFlowSigns', 'dizzyOrBreathless');
  await clickNext('heavyFlow');
  await submit();
  check('demo: heavy flow + a warning sign → the same safety screen', (await isShown('screen-safety')) && (await text('safety-messages')) === HEAVY_MSG);
  check('label shows on the safety screen', await isShown('demo-bar'));
  await shot('demo-3-safety');
  await click('safety-back');

  // Reload: still the same demo copy
  await cdp('Page.reload');
  await waitFor(() => isShown('screen-checkin'));
  check('after a reload: same demo copy, label still there', (await isShown('demo-bar')) && (await js(`return localStorage.getItem('cyclesync.userId')`)) === demoUser);

  // "Leave demo"
  await click('leave-demo');
  await waitFor(() => isShown('welcome'));
  check('"Leave demo" → back to the welcome screen, label gone', (await isShown('welcome')) && !(await isShown('demo-bar')));
  check('…the demo code and flag are forgotten, and the browser ID is new',
    (await js(`return localStorage.getItem('cyclesync.inviteCode') === null && localStorage.getItem('cyclesync.demo') === null`))
      && (await js(`return localStorage.getItem('cyclesync.userId')`)) !== demoUser);
  await cdp('Page.reload');
  await waitFor(() => isShown('welcome'));
  check('…and stays on the welcome screen after a reload', await isShown('welcome'));

  // A personal link always wins over a demo copy on the same phone.
  await click('try-demo');
  await waitFor(() => isShown('screen-checkin'));
  const linkCode = newInvite(BASE, 'ffffffff-link-after-demo');
  await cdp('Page.navigate', { url: `${BASE}/?code=${linkCode}` });
  await waitFor(() => isShown('screen-onboarding'));
  check('personal link after a demo → her own setup, no demo label', (await isShown('screen-onboarding')) && !(await isShown('demo-bar')));
  check('…the demo flag is cleared and her code is saved',
    (await js(`return localStorage.getItem('cyclesync.demo') === null && localStorage.getItem('cyclesync.inviteCode')`)) === linkCode);

  // The daily cap: 150 demo copies made in the last 24 hours → friendly message.
  const capped = readDb();
  const made = Object.values(capped.invites).filter((i) => i.isDemo).length;
  for (let i = made; i < 150; i++) {
    const id = `c0000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
    capped.invites[id] = { id, codeHash: String(i).padStart(64, 'f'), label: 'demo', isDemo: true, createdAt: new Date().toISOString(), revokedAt: null };
  }
  writeFileSync(dbFile, JSON.stringify(capped));
  await js(`localStorage.clear()`);
  await cdp('Page.navigate', { url: `${BASE}/` });
  await waitFor(() => isShown('welcome'));
  await click('try-demo');
  await waitFor(() => isShown('demo-full'));
  check('over the daily cap → "The demo is full for today", button gone',
    (await text('demo-full')) === 'The demo is full for today. Please try again tomorrow.' && !(await isShown('try-demo')) && !(await isShown('screen-checkin')));
  await shot('demo-4-full');

  console.log('\n— Privacy note and security headers —');
  check('"About your data" shows under the screen, closed', (await isShown('privacy')) && !(await js(`return document.getElementById('privacy').open`)));
  await js(`document.querySelector('#privacy summary').click()`);
  await sleep(150);
  const privacy = await text('privacy');
  check('it opens and covers what, AI, analytics, where, and deletion by Dec 31, 2026',
    ['CycleSync saves the answers from your setup', 'random ID tied to your personal link', 'OpenRouter. Your ID and link never do.', 'PostHog', 'Supabase database in the US', 'deleted by December 31, 2026', 'just message Julia'].every((w) => privacy.includes(w)), privacy.slice(0, 80));
  check('…and the demo: your own copy of a made-up profile, marked as demo, deleted after Demo Day',
    ['You get your own copy of a made-up profile', 'Demo visits are marked as demo in PostHog', 'every demo copy is deleted after Demo Day'].every((w) => privacy.includes(w)));
  check('…in 7 short paragraphs, ending "CycleSync gives workout suggestions, not medical advice."',
    (await js(`return document.querySelectorAll('#privacy .panel-body p').length`)) === 7 && (await js(`return document.querySelector('#privacy .panel-body p:last-child').textContent`)) === 'CycleSync gives workout suggestions, not medical advice.');
  await shot('privacy-note');
  await js(`document.querySelector('#privacy summary').click()`);
  const manifest = await fetch(`${BASE}/manifest.json`).then((r) => r.json());
  const touchIcon = await fetch(`${BASE}/apple-touch-icon.png`);
  check('home-screen name is "CycleSync" (manifest + iPhone title) and the icon is served',
    manifest.name === 'CycleSync' && manifest.short_name === 'CycleSync' && touchIcon.ok && touchIcon.headers.get('content-type') === 'image/png'
      && (await js(`return document.querySelector('meta[name="apple-mobile-web-app-title"]').content`)) === 'CycleSync');
  const headers = await fetch(`${BASE}/`).then((r) => Object.fromEntries(r.headers));
  check('security headers from vercel.json are sent (CSP, no-referrer, nosniff, no framing)',
    headers['content-security-policy']?.includes("default-src 'self'") && headers['referrer-policy'] === 'no-referrer' && headers['x-content-type-options'] === 'nosniff' && headers['x-frame-options'] === 'DENY',
    JSON.stringify(headers));

  // ===== 7. Analytics: what PostHog would receive =====
  console.log('\n— Analytics (fake PostHog key; nothing goes online) —');
  // A stand-in for PostHog's script. It runs every event through the app's
  // before_send check, exactly like the real one, and keeps what would be sent.
  const FAKE_POSTHOG = `
    window.__ph = { sent: [], key: null, config: null };
    window.posthog = {
      _reg: {},
      init(key, config) {
        __ph.key = key; __ph.config = config; config.loaded(this);
        if (config.autocapture) this._autocapture();
        this.capture('$pageview', { $current_url: location.href });
      },
      register(p) { Object.assign(this._reg, p); },
      unregister(k) { delete this._reg[k]; },
      _autocapture() {
        // Like PostHog's autocapture: clicks on buttons, links and form fields,
        // skipped if the element or any parent has the ph-no-capture class.
        document.addEventListener('click', (e) => {
          const el = e.target.closest('button, a, input, label, select, textarea');
          if (!el || el.closest('.ph-no-capture')) return;
          this.capture('$autocapture', { $el_text: el.textContent.trim() });
        }, true);
      },
      capture(event, properties) {
        const out = __ph.config.before_send({ event, properties: { token: __ph.key, distinct_id: 'anon', ...this._reg, ...properties } });
        if (out) __ph.sent.push(JSON.parse(JSON.stringify(out)));
      },
    };`;
  const phRequests = [];
  eventHandlers['Fetch.requestPaused'] = ({ requestId, request }) => {
    phRequests.push(request.url);
    const body = request.url.endsWith('/static/array.js') ? FAKE_POSTHOG : '';
    cdp('Fetch.fulfillRequest', {
      requestId, responseCode: 200,
      responseHeaders: [{ name: 'content-type', value: 'text/javascript' }, { name: 'access-control-allow-origin', value: '*' }],
      body: Buffer.from(body).toString('base64'),
    });
  };
  await cdp('Fetch.enable', { patterns: [{ urlPattern: '*posthog.com*' }] });

  const phUser = '77777777-7777-4777-8777-777777777777';
  await makeUser(phUser, { ...BASE_PROFILE, lastPeriodStart: iso(-21) }, PH_BASE);
  await openAs(phUser, PH_BASE, { viaLink: true }); // arrives through her invite link
  await waitFor(() => js(`return !!window.__ph?.config`));
  const firstUrl = await js(`return __ph.sent[0]?.properties.$current_url`);
  check('PostHog\'s first pageview URL has no invite code', firstUrl === `${PH_BASE}/`, firstUrl);
  check('PostHog script requested from us-assets.i.posthog.com', phRequests[0] === 'https://us-assets.i.posthog.com/static/array.js', phRequests[0]);
  check('it starts with the key from .env', (await js(`return __ph.key`)) === FAKE_KEY);
  check('replay settings: inputs masked, health screens blocked',
    await js(`return __ph.config.session_recording.maskAllInputs === true && __ph.config.session_recording.blockClass === 'ph-no-capture'`));

  // Every clickable element PostHog's click tracking can see (outside
  // ph-no-capture), across all screens. Nothing that shows health information.
  const trackable = await js(`return [...document.querySelectorAll('button, a, input, label, select, textarea')].filter((el) => !el.closest('.ph-no-capture')).map((el) => el.id || el.textContent.trim()).join(', ')`);
  check('clicks are tracked only on: Leave demo, the two tabs, Try the demo, ← back, Edit my setup, Update my cycle, the panel\'s two buttons, See your month →, Start a new check-in',
    trackable === 'leave-demo, tab-today, tab-month, try-demo, step-back, edit-setup, update-cycle, done-month, done-redo, result-month, result-new', trackable);
  const healthOutside = await js(`return ['onboarding-form', 'context-text', 'cycle-message', 'period-box', 'checkin-form', 'cycle-summary', 'cycle-form', 'screen-safety', 'result-context', 'result-headline', 'result-prescription', 'result-reason', 'result-tip', 'response-buttons', 'month-body']
    .filter((id) => !document.getElementById(id).closest('.ph-no-capture')).join(', ')`);
  check('every health screen, the safety screen and the card are inside ph-no-capture', healthOutside === '', healthOutside);

  await js(`document.querySelector('.science-slot[data-screen="home"] summary').click()`);
  await sleep(100);

  await click('update-cycle');
  await click('cycle-cancel');
  // A normal check-in with cramps ("my usual"), then a response
  await tap('workoutType', 'run');
  await js(`const i = document.getElementById('runAmount'); i.value = '5'; i.dispatchEvent(new Event('input', { bubbles: true }))`);
  await tap('runUnit', 'miles');
  await tap('runKind', 'tempo');
  await tap('energy', '2');
  await tap('sleep', 'poor');
  await tap('symptoms', 'cramps');
  await clickNext('symptoms');
  await tap('crampsUnusual', 'no');
  await tap('soreness', 'a_lot');
  await submit();
  const cardText = await js(`return document.getElementById('screen-result').textContent`);
  await respond('rest');
  // Then one that ends on the safety screen
  await click('done-redo');
  await tap('workoutType', 'strength');
  await tap('strengthFocus', 'lower');
  await tap('strengthLoad', 'heavy');
  await tap('energy', '3');
  await tap('sleep', 'ok');
  await tap('symptoms', 'heavy_flow');
  await clickNext('symptoms');
  await tap('heavyFlowSigns', 'soakingHourly');
  await clickNext('heavyFlow');
  await submit();
  check('(safety screen shown)', await isShown('screen-safety'));
  const safetyText = await text('safety-messages');
  await sleep(200);

  const sent = await js(`return __ph.sent`);
  const own = (e) => Object.fromEntries(Object.entries(e.properties).filter(([k]) => !['token', 'distinct_id', '$current_url'].includes(k)));
  const sentSummary = sent.map((e) => `${e.event} ${JSON.stringify(own(e))}`);
  const expected = [
    '$pageview {"source":"app"}',
    'science_opened {"source":"app","screen":"home"}',
    '$autocapture {"source":"app","$el_text":"Update my cycle"}',
    'checkin_started {"source":"app"}',
    'checkin_completed {"source":"app","workout_type":"run"}',
    'result_shown {"source":"app","workout_type":"run"}',
    'response_tapped {"source":"app","workout_type":"run","response":"rest"}',
    '$autocapture {"source":"app","$el_text":"Redo today\'s check-in"}',
    'checkin_started {"source":"app"}',
    'checkin_completed {"source":"app","workout_type":"strength"}',
    'result_shown {"source":"app","workout_type":"strength"}',
  ];
  check('exactly the funnel events, in order, with only workout_type / response', JSON.stringify(sentSummary) === JSON.stringify(expected), "\n    " + sentSummary.join('\n    '));
  check('every event has source: "app"', sent.length > 0 && sent.every((e) => e.properties.source === 'app'));
  check('result_shown looks the same for the card and the safety screen', sentSummary[5].replace('run', 'X') === sentSummary[10].replace('strength', 'X'));
  const all = JSON.stringify(sent);
  const leaks = ['cramps', 'heavy_flow', 'soakingHourly', 'a_lot', 'poor', 'tempo', 'lower', 'heavy"', 'menstrual', 'follicular', 'luteal', 'ADJUST', 'SWAP', 'KEEP', 'REST', '"energy', 'Day ', 'cycleDay', 'phase', 'verdict', 'safety', cardText.trim().slice(0, 25), safetyText.slice(0, 25)]
    .filter((w) => w && all.includes(w));
  check('no health answers, symptoms, cycle day, phase, verdict or card text in any event', leaks.length === 0, leaks.join(', '));
  check('the invite code is in no event', !all.includes(CODE));
  check('a real tester\'s events never carry the demo tag', sent.every((e) => !('demo' in e.properties)));

  // Demo visits are tagged demo: true, from "Try the demo" on.
  console.log('\n— Analytics in the demo —');
  await cdp('Page.navigate', { url: `${PH_BASE}/` });
  await sleep(300);
  await js(`localStorage.clear()`);
  await cdp('Page.reload');
  await waitFor(() => isShown('welcome'));
  await waitFor(() => js(`return !!window.__ph?.config`));
  await click('try-demo');
  await waitFor(() => isShown('screen-checkin'));
  await tap('workoutType', 'walk_yoga');
  await tap('energy', '2');
  await tap('sleep', 'poor');
  await tap('symptoms', 'fatigue');
  await clickNext('symptoms');
  await submit();
  const demoCard = await js(`return document.getElementById('screen-result').textContent`);
  await respond('something_else');
  await click('done-month');
  await waitFor(() => js(`return __ph.sent.some((e) => e.event === 'month_viewed')`));
  await sleep(200);
  const demoSent = await js(`return __ph.sent`);
  const demoSummary = demoSent.map((e) => `${e.event} ${JSON.stringify(own(e))}`);
  const demoExpected = [
    '$pageview {"source":"app"}',
    '$autocapture {"source":"app","$el_text":"Try the demo"}',
    'demo_started {"source":"app","demo":true}',
    'checkin_started {"source":"app","demo":true}',
    'checkin_completed {"source":"app","demo":true,"workout_type":"walk_yoga"}',
    'result_shown {"source":"app","demo":true,"workout_type":"walk_yoga"}',
    'response_tapped {"source":"app","demo":true,"workout_type":"walk_yoga","response":"something_else"}',
    '$autocapture {"source":"app","demo":true,"$el_text":"See your month"}',
    'month_viewed {"source":"app","demo":true}',
  ];
  check('demo: demo_started, then every event tagged demo: true, with only workout_type / response; month_viewed has nothing',
    JSON.stringify(demoSummary) === JSON.stringify(demoExpected), '\n    ' + demoSummary.join('\n    '));
  const demoAll = JSON.stringify(demoSent);
  const demoLeaks = ['fatigue', 'poor', 'luteal', 'Day ', 'cycleDay', 'phase', 'verdict', 'ADJUST', 'SWAP', 'REST', demoCard.trim().slice(0, 25)].filter((w) => w && demoAll.includes(w));
  check('demo: no health answers, cycle day, phase or card text in any event', demoLeaks.length === 0, demoLeaks.join(', '));
  check('demo: the demo code is in no event', !demoAll.includes(await js(`return localStorage.getItem('cyclesync.inviteCode')`)));

  await cdp('Page.reload'); // a demo copy reopened later is tagged from its first event
  await waitFor(() => isShown('screen-checkin'));
  await waitFor(() => js(`return __ph.sent.length > 0`));
  const reopened = await js(`return __ph.sent[0]`);
  check('demo reopened: its first pageview is already tagged demo: true', reopened.event === '$pageview' && reopened.properties.demo === true, JSON.stringify(reopened.properties));

  await click('leave-demo');
  await waitFor(() => isShown('welcome'));
  await cdp('Page.reload');
  await waitFor(() => isShown('welcome'));
  await waitFor(() => js(`return __ph.sent.length > 0`));
  const afterLeaving = await js(`return __ph.sent[0]`);
  check('after "Leave demo": events are no longer tagged', afterLeaving.event === '$pageview' && !('demo' in afterLeaving.properties), JSON.stringify(afterLeaving.properties));
  await cdp('Fetch.disable');
} catch (err) {
  failures++;
  console.error(`\nStopped early: ${err.message}`);
}

ws.close();
await cleanup();
console.log(`\nScreenshots: ${SHOTS}`);
console.log(failures === 0 ? 'ALL PASSED' : `${failures} FAILED`);
process.exit(failures ? 1 : 0);
