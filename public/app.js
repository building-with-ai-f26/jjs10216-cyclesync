// Runs in the browser: shows the right screen, sends answers to the server.

// ---------- Anonymous ID ----------
// A random ID made the first time, remembered in this browser. No names or emails.
function makeId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  // Fallback for browsers that only allow randomUUID on secure (https) pages.
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

function getUserId() {
  try {
    return localStorage.getItem('cyclesync.userId') || newUserId();
  } catch {
    return makeId(); // Storage blocked (e.g. private browsing): works for this visit only.
  }
}

// A brand-new ID, remembered in this browser. The old one's data is left as it is.
function newUserId() {
  const id = makeId();
  try { localStorage.setItem('cyclesync.userId', id); } catch {}
  return id;
}

let userId = getUserId();

// ---------- Helpers ----------
const $ = (id) => document.getElementById(id);

// Funnel events for PostHog (public/analytics.js). Only workout_type and
// response are ever sent with them, never health answers or card text.
function track(name, props) {
  try {
    window.csAnalytics?.track(name, props);
  } catch {
    // Analytics must never break the app.
  }
}

// Tabs (Build 5): "Today" (check-in, card or safety screen) and "Your month".
// Shown only on those screens, never during setup or "Update my cycle".
// Switching tabs only shows and hides screens, so her answers are kept.
const TODAY_SCREENS = ['checkin', 'result', 'safety'];
let lastTodayScreen = 'checkin';

function showScreen(name) {
  for (const el of document.querySelectorAll('main > section')) el.hidden = true;
  $('loading').hidden = true;
  $(`screen-${name}`).hidden = false;
  if (TODAY_SCREENS.includes(name)) lastTodayScreen = name;
  $('tabs').hidden = !(TODAY_SCREENS.includes(name) || name === 'month');
  if (name === 'month') $('tab-month').setAttribute('aria-current', 'page');
  else $('tab-month').removeAttribute('aria-current');
  if (TODAY_SCREENS.includes(name)) $('tab-today').setAttribute('aria-current', 'page');
  else $('tab-today').removeAttribute('aria-current');
  $('demo-note').hidden = !(isDemo && TODAY_SCREENS.includes(name) && !demoNoteClosed());
  window.scrollTo(0, 0);
}

// Today's date in her own time zone, as YYYY-MM-DD.
function todayLocal() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function radioValue(form, name) {
  return form.querySelector(`input[name="${name}"]:checked`)?.value ?? null;
}

function checkedValues(form, name) {
  return [...form.querySelectorAll(`input[name="${name}"]:checked`)].map((el) => el.value);
}

function setRadio(form, name, value) {
  const el = form.querySelector(`input[name="${name}"][value="${value}"]`);
  if (el) el.checked = true;
}

// Every API call carries her invite code (public/invite.js).
// - fetch itself fails (offline, server down) → NetworkError.
// - no code → the welcome screen ("Try the demo").
// - a dead code (revoked, unknown, malformed), or a setup made with another
//   invite → "This link no longer works." (allowOtherInvite: start() handles
//   the other-invite case itself.)
async function api(path, { allowOtherInvite = false, ...options } = {}) {
  let res;
  try {
    res = await fetch(path, {
      ...options,
      headers: { 'content-type': 'application/json', 'x-invite-code': globalThis.csInvite?.get() || '' },
    });
  } catch {
    throw new NetworkError();
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && (data.invite === 'required' || data.invite === 'invalid')) {
    showInviteScreen(data.invite === 'invalid' || globalThis.csInvite?.badLink());
    throw new InviteRequired();
  }
  if (res.status === 403 && data.invite === 'other' && !allowOtherInvite) {
    showInviteScreen(true);
    throw new InviteRequired();
  }
  return { ok: res.ok, status: res.status, data };
}

class InviteRequired extends Error {}
class NetworkError extends Error {}

// No code → the welcome screen. A dead personal link → only "This link no
// longer works." (never the welcome screen, so she knows her link is the problem).
function showInviteScreen(deadLink) {
  $('welcome').hidden = deadLink;
  $('invite-dead').hidden = !deadLink;
  $('demo-bar').hidden = true;
  isDemo = false;
  showScreen('invite');
}

// ---------- The demo (Build 5) ----------
// "Try the demo": the server makes this visitor their OWN copy of a made-up
// sample profile (a new demo invite) and returns its code, which is then used
// like a personal link. Over the daily cap → a friendly message, no button.
$('try-demo').addEventListener('click', async () => {
  const button = $('try-demo');
  $('demo-error').hidden = true;
  button.disabled = true;
  try {
    userId = newUserId(); // a fresh browser ID: never another setup's
    const { ok, status, data } = await api('/api/demo', {
      method: 'POST',
      body: JSON.stringify({ userId, today: todayLocal() }),
    });
    if (status === 429) {
      $('demo-full').textContent = data.error;
      $('demo-full').hidden = false;
      button.hidden = true;
      return;
    }
    if (!ok) {
      // The server's own message (e.g. "The demo isn't available right now...").
      $('demo-error').textContent = data.error || 'Something went wrong. Please try again.';
      $('demo-error').hidden = false;
      return;
    }
    globalThis.csInvite?.setDemo(data.code);
    window.csAnalytics?.setDemo(true);
    track('demo_started');
    await start();
  } catch (err) {
    $('demo-error').textContent = problemMessage(err);
    $('demo-error').hidden = false;
  } finally {
    button.disabled = false;
  }
});

// "Leave demo": forget the demo code and start again from the welcome screen.
// The demo copy stays in the database until all demo data is deleted.
$('leave-demo').addEventListener('click', () => {
  globalThis.csInvite?.clear();
  isDemo = false;
  demoNoteClosedThisVisit = false;
  window.csAnalytics?.setDemo(false);
  userId = newUserId();
  profile = null;
  cycle = null;
  currentCheckinId = null;
  $('demo-full').hidden = true;
  $('try-demo').hidden = false;
  showInviteScreen(false);
});

let isDemo = false;
function showDemoBar(demo) {
  isDemo = demo;
  $('demo-bar').hidden = !demo;
  window.csAnalytics?.setDemo(demo);
}

// The demo's first-visit note: closed once → closed for this demo copy (each
// copy has its own browser ID).
const demoNoteKey = () => `cyclesync.demoNoteClosed.${userId}`;
let demoNoteClosedThisVisit = false; // covers blocked storage
function demoNoteClosed() {
  try { return demoNoteClosedThisVisit || localStorage.getItem(demoNoteKey()) === '1'; } catch { return demoNoteClosedThisVisit; }
}
$('demo-note-close').addEventListener('click', () => {
  demoNoteClosedThisVisit = true;
  try { localStorage.setItem(demoNoteKey(), '1'); } catch {}
  $('demo-note').hidden = true;
});

// The message for an error caught around an API call. "Could not reach the
// server" only when the request never got an answer.
function problemMessage(err) {
  return err instanceof NetworkError
    ? 'Could not reach the server.'
    : 'Something went wrong. Please try again.';
}

// ---------- Onboarding ----------
const onboardingForm = $('onboarding-form');
$('lastPeriodStart').max = todayLocal();

function readOnboarding() {
  const f = onboardingForm;
  return {
    lastPeriodStart: f.lastPeriodStart.value,
    cycleLength: Number(f.cycleLength.value),
    contraception: radioValue(f, 'contraception'),
    patterns: {
      energyLowerBeforePeriod: radioValue(f, 'energyLowerBeforePeriod'),
      crampsAffectWorkouts: radioValue(f, 'crampsAffectWorkouts'),
    },
    workoutDays: checkedValues(f, 'workoutDays'),
    goal: radioValue(f, 'goal'),
  };
}

function fillOnboarding(profile) {
  const f = onboardingForm;
  f.lastPeriodStart.value = profile.lastPeriodStart;
  f.cycleLength.value = profile.cycleLength;
  setRadio(f, 'contraception', profile.contraception);
  setRadio(f, 'energyLowerBeforePeriod', profile.patterns.energyLowerBeforePeriod);
  setRadio(f, 'crampsAffectWorkouts', profile.patterns.crampsAffectWorkouts);
  for (const box of f.querySelectorAll('input[name="workoutDays"]')) {
    box.checked = profile.workoutDays.includes(box.value);
  }
  setRadio(f, 'goal', profile.goal);
}

onboardingForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const errorBox = $('onboarding-error');
  const button = onboardingForm.querySelector('button[type="submit"]');
  errorBox.hidden = true;
  button.disabled = true;

  try {
    const { ok, data } = await api('/api/onboarding', {
      method: 'POST',
      body: JSON.stringify({ userId, profile: readOnboarding() }),
    });
    if (!ok) {
      errorBox.textContent = data.error || 'Something went wrong. Please try again.';
      errorBox.hidden = false;
      return;
    }
    await start();
  } catch (err) {
    errorBox.textContent = problemMessage(err);
    errorBox.hidden = false;
  } finally {
    button.disabled = false;
  }
});

$('edit-setup').addEventListener('click', async () => {
  const { ok, data } = await api(`/api/onboarding?userId=${userId}`);
  if (ok) fillOnboarding(data.profile);
  showScreen('onboarding');
});

// ---------- Today's context (greeting, cycle day, phase) ----------
let profile = null; // her setup answers
let cycle = null; // from the server: cycleDay, phase, phaseInfo, periodDue, periodLate...

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const WEEKDAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

function greeting(hour) {
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}

async function loadContext() {
  const { ok, status, data } = await api(`/api/context?userId=${userId}&today=${todayLocal()}`, { allowOtherInvite: true });
  if (status === 403 && data.invite === 'other') return 'other-invite';
  if (!ok) return status === 404 ? 'not-set-up' : 'error';
  profile = data.profile;
  cycle = data.cycle;
  showDemoBar(data.demo === true);
  return 'ok';
}

function usesHormonal() {
  return profile?.contraception === 'yes' || profile?.contraception === 'prefer_not_to_say';
}

function renderContext() {
  const now = new Date();
  $('greeting').textContent = greeting(now.getHours());
  $('cycle-message').hidden = true;

  // "Tuesday · Day 4 · est. menstrual"
  const weekday = WEEKDAYS[now.getDay()];
  const parts = [weekday, `Day ${cycle.cycleDay}`];
  if (cycle.phase) parts.push(`est. ${cycle.phase}`);
  $('context-text').textContent = parts.join(' · ');

  $('info-toggle').hidden = !cycle.phase;
  $('info-toggle').setAttribute('aria-expanded', 'false');
  $('estimate-note').hidden = true;
  $('estimate-note').textContent = cycle.estimateNote ?? '';
  // The estimate note and the phase explanation stay behind the ⓘ until tapped.
  $('phase-info').hidden = true;
  $('phase-info').textContent = cycle.phaseInfo ?? '';
  // With hormonal birth control (or "prefer not to say") no phase is shown,
  // so one line says why and it doesn't look broken.
  $('no-phase-note').hidden = !usesHormonal();

  const usualDay = profile.workoutDays.includes(WEEKDAY_KEYS[now.getDay()]);
  $('workout-day').dataset.usual = String(usualDay);
  $('workout-day').hidden = !usualDay || checkinStarted;
  $('workout-day').textContent = `${weekday} is one of your usual workout days.`;

  renderPeriodBox();
}

$('info-toggle').addEventListener('click', () => {
  const open = $('estimate-note').hidden;
  $('estimate-note').hidden = !open;
  $('phase-info').hidden = !open || !cycle.phaseInfo;
  $('info-toggle').setAttribute('aria-expanded', String(open));
});

// ---------- Saving a new period start ----------
// Used by "Has your period started?" and "Update my cycle". Refreshes the
// header (cycle day, phase) without losing check-in answers she's already given.
async function savePeriodStart(date) {
  const { ok, status, data } = await api('/api/period', {
    method: 'POST',
    body: JSON.stringify({ userId, date }),
  });
  if (!ok) {
    const err = new Error(data.error || 'Could not save. Please try again.');
    err.fromServer = true;
    err.status = status;
    throw err;
  }
  if ((await loadContext()) === 'ok') {
    renderContext();
    renderStep();
  }
  $('cycle-message').textContent = `Saved. Today is day ${cycle.cycleDay}.`;
  $('cycle-message').hidden = false;
}

// ---------- "Has your period started?" ----------
// Only shown when her period is due or late. Never during her period.
// "Not yet" hides it for the rest of today only (saved in this browser for
// this browser ID); it comes back tomorrow if she still hasn't logged it.
const notYetKey = () => `cyclesync.periodNotYet.${userId}`;
function notYetToday() {
  try { return localStorage.getItem(notYetKey()) === todayLocal(); } catch { return notYetThisVisit; }
}
let notYetThisVisit = false; // covers blocked storage

// The estimate comes from the server's cycle math (daysUntilPeriod), which is
// null whenever the app hides the phase: hormonal contraception, "prefer not
// to say", or a late period. Then no estimate is shown.
function periodPromptText() {
  if (cycle.periodLate) return 'Your period might be late. Has it started?';
  const n = cycle.daysUntilPeriod;
  if (n === 0) return 'Your period may be due today. Has it started?';
  if (n === 1) return 'Your period is due tomorrow. Has it started?';
  if (n > 1) return `Your period is due in about ${n} days. Has it started?`;
  return 'Your period may be due. Has it started?';
}

function renderPeriodBox() {
  $('period-box').hidden = !(cycle.periodDue || cycle.periodLate) || notYetToday();
  $('period-prompt').textContent = periodPromptText();
  $('period-confirm').hidden = true;
  $('period-answers').hidden = false;
  $('period-error').hidden = true;
}

$('period-not-yet').addEventListener('click', () => {
  notYetThisVisit = true;
  try { localStorage.setItem(notYetKey(), todayLocal()); } catch {}
  $('period-box').hidden = true;
});

$('period-start').addEventListener('click', () => {
  $('period-confirm-text').textContent = `You're on day ${cycle.cycleDay}. Start a new cycle from today?`;
  $('period-answers').hidden = true;
  $('period-confirm').hidden = false;
});

$('period-cancel').addEventListener('click', () => {
  $('period-confirm').hidden = true;
  $('period-answers').hidden = false;
});

$('period-yes').addEventListener('click', async () => {
  try {
    await savePeriodStart(todayLocal());
  } catch (err) {
    $('period-error').textContent = err.fromServer ? err.message : problemMessage(err);
    $('period-error').hidden = false;
  }
});

// ---------- "Update my cycle" ----------
// Log a period that came early, or correct the last start date.
function friendlyDate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' });
}

$('update-cycle').addEventListener('click', () => {
  $('cycle-summary').textContent =
    `Your last period started ${friendlyDate(profile.lastPeriodStart)}, so today is day ${cycle.cycleDay}.`;
  $('cycleStart').value = profile.lastPeriodStart;
  $('cycleStart').max = todayLocal();
  $('cycle-error').hidden = true;
  showScreen('cycle');
});

$('cycle-today').addEventListener('click', () => {
  $('cycleStart').value = todayLocal();
});

$('cycle-cancel').addEventListener('click', () => showScreen('checkin'));

$('cycle-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = $('cycle-form').querySelector('button[type="submit"]');
  $('cycle-error').hidden = true;
  button.disabled = true;
  try {
    await savePeriodStart($('cycleStart').value);
    showScreen('checkin');
  } catch (err) {
    $('cycle-error').textContent = err.status === 429 ? err.message // over the save limit
      : err.fromServer ? 'Please pick a date within the past year, not in the future.'
      : problemMessage(err);
    $('cycle-error').hidden = false;
  } finally {
    button.disabled = false;
  }
});

// ---------- Morning check-in: one question at a time ----------
const checkinForm = $('checkin-form');
let currentStep = null;
// Progress dots: Workout · Energy · Sleep · Symptoms · Soreness.
const SECTION_OF = { crampsFirst: 0, workout: 0, energy: 1, sleep: 2, symptoms: 3, soreness: 4 };
const SECTION_COUNT = 5;
let advanceTimer = null;
let checkinStarted = false; // has checkin_started been sent for this check-in?

// Ask "Any cramps today?" first on period days, if she said cramps usually
// (or sometimes) affect her workouts.
function asksCrampsFirst() {
  const affects = profile?.patterns.crampsAffectWorkouts;
  return Boolean(cycle?.isPeriodDay && (affects === 'yes' || affects === 'sometimes'));
}

// The questions to ask, in order, given the answers so far.
function stepList() {
  const f = checkinForm;
  const steps = [];
  const crampsFirst = asksCrampsFirst();
  if (crampsFirst) {
    steps.push('crampsFirst');
    if (radioValue(f, 'crampsToday') === 'yes') steps.push('crampsCheck');
  }

  steps.push('workout');
  const type = radioValue(f, 'workoutType');
  if (type === 'run') steps.push('runAmount', 'runKind');
  if (type === 'strength') steps.push('strengthFocus', 'strengthLoad');
  if (type === 'class') steps.push('classType');

  steps.push('energy', 'sleep', 'symptoms');

  const symptoms = checkedValues(f, 'symptoms');
  if (symptoms.includes('heavy_flow')) steps.push('heavyFlow');
  // Cramps picked here (and not already asked about up front): ask about severity now.
  if (symptoms.includes('cramps') && !steps.includes('crampsCheck')) steps.push('crampsCheck');

  steps.push('soreness');
  return steps;
}

// Is this question answered? (Soreness is optional, so always "done".)
function isAnswered(step) {
  const f = checkinForm;
  switch (step) {
    case 'crampsFirst': return radioValue(f, 'crampsToday') !== null;
    case 'crampsCheck': return radioValue(f, 'crampsUnusual') !== null;
    case 'workout': return radioValue(f, 'workoutType') !== null;
    case 'runAmount': return Number(f.runAmount.value) > 0 && radioValue(f, 'runUnit') !== null;
    case 'runKind': return radioValue(f, 'runKind') !== null;
    case 'strengthFocus': return radioValue(f, 'strengthFocus') !== null;
    case 'strengthLoad': return radioValue(f, 'strengthLoad') !== null;
    case 'classType': return radioValue(f, 'classType') !== null;
    case 'energy': return radioValue(f, 'energy') !== null;
    case 'sleep': return radioValue(f, 'sleep') !== null;
    case 'symptoms': return checkedValues(f, 'symptoms').length > 0;
    case 'heavyFlow': return checkedValues(f, 'heavyFlowSigns').length > 0;
    default: return true;
  }
}

function renderStep() {
  const steps = stepList();
  if (!steps.includes(currentStep)) currentStep = steps[0];
  const index = steps.indexOf(currentStep);

  for (const el of checkinForm.querySelectorAll('.step')) {
    el.hidden = el.dataset.step !== currentStep;
  }

  // Five dots, always: one per section. Follow-up questions (cramps, run
  // details, heavy flow...) light the same dot as the question before them,
  // so the count never jumps between 5 and 10.
  let section = 0;
  for (const step of steps.slice(0, index + 1)) section = SECTION_OF[step] ?? section;
  $('dots').replaceChildren(
    ...Array.from({ length: SECTION_COUNT }, (_, i) => {
      const dot = document.createElement('span');
      if (i < section) dot.className = 'done';
      if (i === section) dot.className = 'on';
      return dot;
    }),
  );
  $('step-back').disabled = index === 0;
  // "Edit my setup", "Update my cycle" and the science panel only before the check-in starts.
  $('home-links').hidden = checkinStarted || index !== 0;
  $('home-science').hidden = $('home-links').hidden;
  $('workout-day').hidden = $('home-links').hidden || $('workout-day').dataset.usual !== 'true';

  // Coming back to a tap-to-answer question she already answered: show
  // "Next" so she isn't stuck. (Steps with their own Next button don't need it.)
  const stepEl = checkinForm.querySelector(`.step[data-step="${currentStep}"]`);
  const hasOwnButton = !!stepEl.querySelector('[data-next], [type="submit"]');
  $('step-continue').hidden = hasOwnButton || !isAnswered(currentStep);

  // "Next" buttons (run distance, symptoms) only work once answered.
  for (const btn of checkinForm.querySelectorAll('[data-next]')) {
    btn.disabled = !isAnswered(btn.closest('.step').dataset.step);
  }
  $('checkin-error').hidden = true;
}

function goNext() {
  clearTimeout(advanceTimer);
  const steps = stepList();
  const index = steps.indexOf(currentStep);
  if (index < steps.length - 1) currentStep = steps[index + 1];
  renderStep();
  window.scrollTo(0, 0);
}

function goBack() {
  clearTimeout(advanceTimer);
  const steps = stepList();
  const index = steps.indexOf(currentStep);
  if (index > 0) currentStep = steps[index - 1];
  renderStep();
}

function resetCheckin() {
  checkinForm.reset();
  currentStep = null;
  checkinStarted = false;
  renderStep();
}

$('step-back').addEventListener('click', goBack);
$('step-continue').addEventListener('click', goNext);
for (const btn of checkinForm.querySelectorAll('[data-next]')) btn.addEventListener('click', goNext);

// Keep "Any cramps today?" and the symptom list in step with each other,
// and keep "None" from being picked together with other symptoms.
checkinForm.addEventListener('change', (event) => {
  const { name, value, checked } = event.target;

  // Her first answer in this check-in.
  if (!checkinStarted) {
    checkinStarted = true;
    $('home-links').hidden = true;
    $('home-science').hidden = true;
    $('workout-day').hidden = true;
    track('checkin_started');
  }

  if (name === 'crampsToday') {
    const cramps = checkinForm.querySelector('input[name="symptoms"][value="cramps"]');
    cramps.checked = value === 'yes';
    if (value === 'yes') checkinForm.querySelector('input[name="symptoms"][value="none"]').checked = false;
  }

  // "Nothing, I feel good" / "None of these" can't be picked with anything else.
  if ((name === 'symptoms' || name === 'heavyFlowSigns') && checked) {
    for (const box of checkinForm.querySelectorAll(`input[name="${name}"]`)) {
      if (value === 'none' ? box.value !== 'none' : box.value === 'none') box.checked = false;
    }
  }

  renderStep();
});

checkinForm.addEventListener('input', (event) => {
  if (event.target.name === 'runAmount') renderStep();
});

// Auto-advance: tapping an answer moves to the next question after a short
// pause (so she sees her choice). Tapping the same answer again also advances,
// which matters after using the back arrow.
// Not on: symptoms and heavy-flow signs (pick several, then Next), unless
// "Nothing, I feel good" / "None of these";
// run distance (type a number); soreness (last question, has its own button).
checkinForm.addEventListener('click', (event) => {
  const input = event.target;
  if (input.tagName !== 'INPUT') return;
  const step = input.closest('.step')?.dataset.step;
  if (!step || step === 'soreness') return;

  let advance = false;
  if (input.type === 'radio' && step !== 'runAmount') advance = true;
  if (step === 'runAmount' && input.name === 'runUnit') advance = isAnswered('runAmount');
  if (step === 'symptoms' || step === 'heavyFlow') advance = input.value === 'none' && input.checked;

  if (advance) {
    clearTimeout(advanceTimer);
    advanceTimer = setTimeout(goNext, 250);
  }
});

// Enter on the distance box = Next, instead of submitting the form.
$('runAmount').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    if (isAnswered('runAmount')) goNext();
  }
});

// The one "Is any of this happening?" screen → the same four yes/no answers
// the safety screen expects. Ticked = true, not ticked = false.
// Nothing ticked at all = unanswered (null), which the server rejects.
const HEAVY_FLOW_QUESTIONS = ['soakingHourly', 'over7Days', 'largeClots', 'dizzyOrBreathless'];
function heavyFlowAnswers(ticked) {
  const answered = ticked.length > 0;
  return Object.fromEntries(HEAVY_FLOW_QUESTIONS.map((q) => [q, answered ? ticked.includes(q) : null]));
}

// "yes" → true, "no" → false, unanswered → null
function yesNo(name) {
  const v = radioValue(checkinForm, name);
  return v === 'yes' ? true : v === 'no' ? false : null;
}

function readCheckin() {
  const f = checkinForm;
  const type = radioValue(f, 'workoutType');
  const workout = { type };
  if (type === 'run') {
    workout.amount = f.runAmount.value === '' ? null : Number(f.runAmount.value);
    workout.unit = radioValue(f, 'runUnit');
    workout.kind = radioValue(f, 'runKind');
  } else if (type === 'strength') {
    workout.focus = radioValue(f, 'strengthFocus');
    workout.load = radioValue(f, 'strengthLoad');
  } else if (type === 'class') {
    workout.classType = radioValue(f, 'classType');
  }

  const symptoms = checkedValues(f, 'symptoms');
  const checkin = {
    workout,
    energy: Number(radioValue(f, 'energy')),
    sleep: radioValue(f, 'sleep'),
    symptoms,
    soreness: radioValue(f, 'soreness'),
  };
  if (symptoms.includes('heavy_flow')) checkin.heavyFlow = heavyFlowAnswers(checkedValues(f, 'heavyFlowSigns'));
  if (symptoms.includes('cramps')) checkin.crampsUnusual = yesNo('crampsUnusual');
  return checkin;
}

checkinForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const errorBox = $('checkin-error');

  // Anything skipped (other than soreness)? Go back to it.
  const missing = stepList().find((step) => !isAnswered(step));
  if (missing) {
    currentStep = missing;
    renderStep();
    errorBox.textContent = 'Just this one first.';
    errorBox.hidden = false;
    return;
  }

  const button = checkinForm.querySelector('button[type="submit"]');
  errorBox.hidden = true;
  button.disabled = true;
  const checkin = readCheckin();
  currentWorkoutType = checkin.workout.type;
  currentWorkout = checkin.workout;
  track('checkin_completed', { workout_type: currentWorkoutType });

  try {
    const { ok, data } = await api('/api/checkin', {
      method: 'POST',
      body: JSON.stringify({ userId, today: todayLocal(), checkin }),
    });
    if (!ok) {
      errorBox.textContent = data.error || 'Something went wrong. Please try again.';
      errorBox.hidden = false;
      return;
    }
    // The server ran the safety screen. If a rule fired, show only its fixed
    // message(s): no workout advice, and no recommendation.
    if (data.safety) {
      showSafety(data.safety);
    } else {
      showResult(data);
    }
    // Same event either way, so it never hints at a safety message.
    track('result_shown', { workout_type: currentWorkoutType });
  } catch (err) {
    errorBox.textContent = problemMessage(err);
    errorBox.hidden = false;
  } finally {
    button.disabled = false;
  }
});

// Safety messages are plain text from the server (textContent, never HTML).
function showSafety(rules) {
  const box = $('safety-messages');
  box.replaceChildren();
  for (const { message } of rules) {
    const p = document.createElement('p');
    p.className = 'safety-msg';
    p.textContent = message;
    box.append(p);
  }
  showScreen('safety');
}

$('safety-back').addEventListener('click', () => {
  resetCheckin();
  showScreen('checkin');
});

// ---------- Recommendation card ----------
const VERDICT_LABELS = { KEEP: 'Keep', ADJUST: 'Adjust', SWAP: 'Swap', REST: 'Rest' };
let currentCheckinId = null;
let currentWorkoutType = null; // run / strength / class / walk_yoga, for analytics
let currentWorkout = null; // the planned workout, for the "You're set" panel
let currentVerdict = null; // the card's verdict, for the "You're set" panel
let currentHeadline = ''; // the card's title, for the "You're set" panel

// The planned workout in a few words: "run", "spin class", "strength session"...
const WORKOUT_NAMES = { run: 'run', strength: 'strength session', walk_yoga: 'session' }; // walk or yoga → "Enjoy your session!"
const CLASS_NAMES = { spin: 'spin class', hiit: 'HIIT class', pilates: 'pilates class', barre: 'barre class', other: 'class' };
function workoutName(w) {
  return w?.type === 'class' ? CLASS_NAMES[w.classType] : WORKOUT_NAMES[w?.type];
}
// For "Your planned …": walk or yoga by its full name.
const PLANNED_NAMES = { run: 'run', strength: 'strength session', class: 'class', walk_yoga: 'walk or yoga' };

// The warm line after she taps a response.
// "Do this" names the recommended workout when the app knows it: KEEP and
// ADJUST keep her planned workout (ADJUST is an easier version of it), REST is
// a rest day. A SWAP's new workout is only in the card's text, and the safe
// fallback card has no verdict, so those say "today's workout".
function warmLine(response) {
  const planned = workoutName(currentWorkout);
  if (response === 'do_this') {
    if (currentVerdict === 'REST') return 'Enjoy your rest day.';
    if ((currentVerdict === 'KEEP' || currentVerdict === 'ADJUST') && planned) return `Enjoy your ${planned}!`;
    return "Enjoy today's workout!";
  }
  if (response === 'original_plan') return planned ? `Enjoy your ${planned}!` : "Enjoy today's workout!";
  if (response === 'something_else') return 'Have a good one!';
  return 'Enjoy your rest day.';
}

// What she chose, in a few words.
function choiceLine(response) {
  if (response === 'do_this') return currentHeadline;
  if (response === 'original_plan') return `Your planned ${PLANNED_NAMES[currentWorkout?.type] ?? 'workout'}`;
  if (response === 'something_else') return 'Something else today';
  return 'A rest day';
}

// The period estimate, only on days the "Has your period started?" prompt
// would show (even if she tapped "Not yet"), and only when there's an
// estimate: never with hormonal contraception, "prefer not to say", or late.
function periodLine() {
  if (!cycle || !(cycle.periodDue || cycle.periodLate)) return '';
  const n = cycle.daysUntilPeriod;
  if (n === 0) return 'Your period may be due today.';
  if (n === 1) return 'Your period is due tomorrow.';
  if (n > 1) return `Your period is due in about ${n} days.`;
  return '';
}

function showDonePanel(response) {
  $('done-choice').textContent = choiceLine(response);
  $('done-warm').textContent = warmLine(response);
  const period = periodLine();
  $('done-period').textContent = period;
  $('done-period').hidden = !period;
  $('done-panel').hidden = false;
  $('done-actions').hidden = false;
  $('result-month').hidden = true;
  $('result-new').hidden = true;
}
// No saved answer to show (a new card, or saving failed): the two links instead.
function hideDonePanel() {
  $('done-panel').hidden = true;
  $('done-actions').hidden = true;
  $('result-month').hidden = false;
  $('result-new').hidden = false;
}

const AUTHOR_LINES = { ai: 'Written by AI · safety rules checked first', coach: "From CycleSync's built-in coach" };

// Put text in an element, keeping hyphenated words ("5-mile") on one line.
function setNoBreakHyphens(el, text) {
  el.replaceChildren(...text.split(/(\S+-\S+)/).filter(Boolean).map((part) => {
    if (!/\S-\S/.test(part)) return document.createTextNode(part);
    const span = document.createElement('span');
    span.className = 'nowrap';
    span.textContent = part;
    return span;
  }));
}

// Fills the card from the server's answer. Text only (textContent, never HTML).
// If the AI's answer failed the checks twice, the server sends the safe
// fallback: no verdict, just the message as the headline.
function showResult({ checkinId, recommendation: rec, cycle: c, author }) {
  currentCheckinId = checkinId;
  currentVerdict = rec.verdict ?? null;
  currentHeadline = rec.headline ?? '';
  $('result-author').textContent = AUTHOR_LINES[author] ?? '';
  $('result-author').hidden = !AUTHOR_LINES[author];
  $('result-context').textContent = c.phase ? `Day ${c.cycleDay} · est. ${c.phase}` : `Day ${c.cycleDay}`;
  $('result-no-phase').hidden = !usesHormonal();
  document.querySelector('.rec-card').classList.toggle('rec-rest', rec.verdict === 'REST');
  const verdict = $('result-verdict');
  verdict.hidden = !rec.verdict;
  verdict.textContent = VERDICT_LABELS[rec.verdict] ?? '';
  verdict.className = `verdict verdict-${(rec.verdict ?? '').toLowerCase()}`;
  setNoBreakHyphens($('result-headline'), rec.headline);
  for (const [id, value] of [['result-prescription', rec.prescription], ['result-reason', rec.reason], ['result-tip', rec.extra_tip]]) {
    $(id).textContent = value ?? '';
    $(id).hidden = !value;
  }
  for (const b of document.querySelectorAll('#response-buttons button')) {
    b.disabled = false;
    b.classList.remove('chosen');
    // On a KEEP card the recommendation IS the original plan, and on a REST
    // card it IS rest, so the duplicate button is hidden.
    b.hidden = (b.dataset.response === 'original_plan' && rec.verdict === 'KEEP')
      || (b.dataset.response === 'rest' && rec.verdict === 'REST');
  }
  $('response-buttons').dataset.verdict = rec.verdict ?? '';
  $('response-buttons').classList.remove('answered');
  hideDonePanel();
  $('response-error').hidden = true;
  showScreen('result');
}

$('response-buttons').addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-response]');
  if (!button || !currentCheckinId) return;
  const buttons = document.querySelectorAll('#response-buttons button');
  for (const b of buttons) b.disabled = true;
  $('response-error').hidden = true;
  try {
    const { ok, status, data } = await api('/api/response', {
      method: 'POST',
      body: JSON.stringify({ userId, checkinId: currentCheckinId, response: button.dataset.response }),
    });
    if (!ok) throw Object.assign(new Error(data.error), { overLimit: status === 429 });
    for (const b of buttons) b.classList.toggle('chosen', b === button);
    // Once she has picked, only her choice stands out ("Do this" turns plain too).
    $('response-buttons').classList.add('answered');
    showDonePanel(button.dataset.response);
    track('response_tapped', { workout_type: currentWorkoutType, response: button.dataset.response });
  } catch (err) {
    // Not saved: no "You're set" panel, only the error.
    hideDonePanel();
    $('response-error').textContent = err.overLimit ? err.message : 'Could not save that. Please try again.';
    $('response-error').hidden = false;
  } finally {
    // She can change her mind: tapping another button saves the new answer.
    for (const b of buttons) b.disabled = false;
  }
});

// "Start a new check-in" (before an answer) and "Redo today's check-in" (in
// the panel) do the same: a fresh check-in; the next card starts with the
// starting look (showResult resets the buttons and the panel).
function startOver() {
  currentCheckinId = null;
  for (const b of document.querySelectorAll('#response-buttons button')) b.classList.remove('chosen');
  $('response-buttons').classList.remove('answered');
  $('response-error').hidden = true;
  hideDonePanel();
  resetCheckin();
  showScreen('checkin');
}
$('result-new').addEventListener('click', startOver);
$('done-redo').addEventListener('click', startOver);

$('result-month').addEventListener('click', () => openMonth());
$('done-month').addEventListener('click', () => openMonth());

// ---------- Tabs and "Your month" (Build 5) ----------
$('tab-today').addEventListener('click', () => showScreen(lastTodayScreen));
$('tab-month').addEventListener('click', () => openMonth());

// A calendar of her check-ins and period dates, plus short takeaways. Everything
// comes from GET /api/history (computed in code by lib/month.js), fetched fresh
// each time the tab opens, so today's check-in shows as soon as it's done.
// One signal per day: the square's fill says what she did (followed, changed,
// rested); the details sentence comes from the server too.
const DEFAULT_DETAIL = 'Tap a day for details.';

async function openMonth() {
  showScreen('month');
  track('month_viewed');
  $('month-error').hidden = true;
  try {
    const { ok, data } = await api(`/api/history?userId=${userId}&today=${todayLocal()}`);
    if (!ok) throw new Error(data.error);
    renderMonth(data);
  } catch (err) {
    if (err instanceof InviteRequired) return;
    $('month-error').textContent = err instanceof NetworkError ? problemMessage(err) : 'Could not load your month. Please try again.';
    $('month-error').hidden = false;
  }
}

function shortDate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function renderMonth(view) {
  $('month-range').textContent = `${shortDate(view.start)} – ${shortDate(view.end)}`;
  const cells = view.calendar.map((d) => {
    const cell = document.createElement('button');
    cell.type = 'button';
    cell.className = `cal-day${d.status ? ` s-${d.status}` : ''}`;
    cell.dataset.date = d.date;
    if (d.date === view.today) cell.classList.add('today');
    if (d.date > view.today) cell.classList.add('future');

    const num = document.createElement('span');
    num.className = 'cal-date';
    num.textContent = Number(d.date.slice(8)) === 1 || d.date === view.start ? shortDate(d.date) : String(Number(d.date.slice(8)));
    if (d.expected) num.classList.add('cal-est'); // dashed circle around the date
    cell.append(num);
    // Small marks, all aria-hidden: the sentence says it in words.
    const mark = (cls) => {
      const m = document.createElement('span');
      m.className = cls;
      m.setAttribute('aria-hidden', 'true');
      cell.append(m);
    };
    if (d.period) mark('cal-period'); // dot under the date
    if (d.status === 'rested') mark('cal-moon');

    cell.setAttribute('aria-label', d.sentence);
    cell.addEventListener('click', () => {
      for (const other of $('month-grid').children) other.classList.toggle('picked', other === cell);
      $('month-detail').textContent = d.sentence;
    });
    return cell;
  });
  $('month-grid').replaceChildren(...cells);
  $('month-detail').textContent = DEFAULT_DETAIL;

  // Hidden whenever the app hides the phase today (lib/month.js decides).
  $('key-expected').hidden = !view.nextPeriodEst;
  $('month-later').hidden = !view.nextPeriodLater;
  $('month-later').textContent = view.nextPeriodLater ? `Next period est. ${shortDate(view.nextPeriodLater)}.` : '';

  $('month-takeaways').replaceChildren(...view.takeaways.map((t) => {
    const li = document.createElement('li');
    li.textContent = t;
    return li;
  }));
  $('month-takeaways').hidden = view.takeaways.length === 0;
  $('month-empty').hidden = view.enough;

  $('month-week-list').replaceChildren(...view.lastWeek.map((t) => {
    const li = document.createElement('li');
    li.textContent = t;
    return li;
  }));
  $('month-week').hidden = view.lastWeek.length === 0;
}

// ---------- "The science behind CycleSync" (setup and home screens) ----------
// One copy in <template>, placed in each slot. Opening it sends one
// non-health event: which screen it was opened on.
for (const slot of document.querySelectorAll('.science-slot')) {
  const panel = $('science-template').content.firstElementChild.cloneNode(true);
  panel.addEventListener('toggle', () => {
    if (panel.open) track('science_opened', { screen: slot.dataset.screen });
  });
  slot.append(panel);
}

// ---------- Start ----------
// Set up already? Open the check-in with today's context. Otherwise, onboarding.
//
// Her saved browser ID's setup belongs to a different invite (e.g. an old,
// revoked link on this phone):
// - she just opened a new link (?code=) → start fresh with a new browser ID
//   and go to onboarding. The old setup stays in the database, untouched.
// - no link this visit → "This link no longer works."
let startedFresh = false;
async function start() {
  let result = await loadContext();
  if (result === 'other-invite' && globalThis.csInvite?.fromLink() && !startedFresh) {
    startedFresh = true;
    userId = newUserId();
    result = await loadContext();
  }
  if (result === 'other-invite') return showInviteScreen(true);
  if (result === 'not-set-up') return showScreen('onboarding');
  if (result === 'error') throw new Error('Could not load');
  renderContext();
  resetCheckin();
  showScreen('checkin');
}

start().catch((err) => {
  if (err instanceof InviteRequired) return; // the welcome (or dead-link) screen is already showing
  $('loading').textContent = problemMessage(err);
});
