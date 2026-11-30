// Build 4, Track A: run the 10 test check-ins (tests/evals/inputs.json) once
// each through the REAL pipeline (validate → safety screen → prompt → Haiku via
// OpenRouter → section 7 checks → retry → mock-coach fallback) and save each
// card for scoring by hand.
//
//   npm run eval              → tests/evals/before/
//   npm run eval -- after     → tests/evals/after/   (same inputs, after a change)
//
// Costs real money (about $0.003 for all 10). Needs OPENROUTER_API_KEY in .env.
// Never prints the key.
//
// No database: lib/pipeline.js always saves at the end, and this step changes
// no app code, so the save goes to a THROWAWAY temp file that is deleted when
// the script ends. data/cyclesync-db.json and Supabase are never touched (the
// script refuses to run if SUPABASE_SECRET_KEY is set). No invite is used, so
// no rate-limit slots are taken.

import { mkdtempSync, rmSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (!process.env.OPENROUTER_API_KEY || process.env.AI_MODE === 'mock') {
  console.log('Skipped: no OPENROUTER_API_KEY in .env (or AI_MODE=mock). Nothing was sent.');
  process.exit(0);
}
if (process.env.SUPABASE_SECRET_KEY) {
  console.log('Stopped: SUPABASE_SECRET_KEY is set, so the pipeline would save to the live database. Nothing was sent.');
  process.exit(1);
}

const label = process.argv[2] || 'before';
if (!/^[a-z0-9-]+$/.test(label)) throw new Error('Folder name: lowercase letters, numbers and dashes only.');
const root = join(import.meta.dirname, '..', 'tests', 'evals');
const outDir = join(root, label);

// The throwaway data file must be set BEFORE anything from lib/ is imported.
const tmp = mkdtempSync(join(tmpdir(), 'cyclesync-eval-'));
process.env.CYCLESYNC_DB_FILE = join(tmp, 'db.json');
const { validateProfile } = await import('../lib/profile.js');
const { validateCheckin } = await import('../lib/checkin.js');
const { runCheckin } = await import('../lib/pipeline.js');
const { getCheckin } = await import('../lib/db.js');

const { cases } = JSON.parse(readFileSync(join(root, 'inputs.json'), 'utf8'));
const model = process.env.OPENROUTER_MODEL || 'anthropic/claude-haiku-5.5';
const today = new Date().toISOString().slice(0, 10);
const daysAgo = (n) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
const userId = '0a1b2c3d-4e5f-4a6b-8c7d-8e9f0a1b2c3d';

mkdirSync(outDir, { recursive: true });
const results = [];

try {
  for (const c of cases) {
    // Same first step as the real API: validate. Unknown fields are dropped here.
    const { cycleDay, ...rawProfile } = c.profile;
    const p = validateProfile({ ...rawProfile, lastPeriodStart: daysAgo(cycleDay - 1) });
    const v = validateCheckin(c.checkin);
    const base = { id: c.id, group: c.group, label: c.label, lookFor: c.lookFor, model, date: today };

    if (!p.ok || !v.ok) {
      results.push({ ...base, outcome: 'rejected_by_validation', error: p.error || v.error, scored: false });
      console.log(`${c.id}: rejected by validation (${p.error || v.error})`);
      continue;
    }

    const started = performance.now();
    const out = await runCheckin({ userId, profile: p.profile, checkin: v.checkin, today });
    const seconds = Math.round((performance.now() - started) / 100) / 10;

    if (out.safety) {
      results.push({ ...base, outcome: 'safety_screen', safety: out.safety, scored: false, seconds });
      console.log(`${c.id}: safety screen fired (not expected in this set)`);
      continue;
    }

    const saved = await getCheckin(out.checkinId);
    const fellBack = saved.source !== 'ai'; // 'mock-fallback' or 'fallback' = failure
    const result = {
      ...base,
      checkinSent: v.checkin, // what actually reached the pipeline after validation
      cycle: out.cycle,
      outcome: fellBack ? 'fell_back' : 'ai',
      passedFirstTry: !fellBack && saved.attempts === 1,
      retried: saved.attempts > 1,
      fellBackToMock: saved.source === 'mock-fallback',
      fellBackToGenericSentence: saved.source === 'fallback',
      attempts: saved.attempts,
      seconds,
      cost: saved.usage?.cost ?? 0,
      tokensIn: saved.usage?.tokensIn ?? 0,
      tokensOut: saved.usage?.tokensOut ?? 0,
      // The AI's card. On a fallback there is no AI card to score: the mock
      // coach's card is kept separately and is never scored as the AI's.
      card: fellBack ? null : out.recommendation,
      fallbackCardShown: fellBack ? out.recommendation : null,
      scored: !fellBack,
      checkFailures: saved.failures ?? [],
      rejectedAnswers: (saved.rejected ?? []).map((r) => r.text),
    };
    results.push(result);
    writeFileSync(join(outDir, `${c.id}.json`), JSON.stringify(result, null, 2) + '\n');

    const status = fellBack ? `FELL BACK (${saved.source})` : result.retried ? 'passed on retry' : 'passed first try';
    console.log(`${c.id}: ${status} · ${seconds}s · $${result.cost.toFixed(6)}`);
  }
} finally {
  rmSync(tmp, { recursive: true, force: true }); // the throwaway data file
}

// Summary + scoring sheet.
const ran = results.filter((r) => r.outcome === 'ai' || r.outcome === 'fell_back');
const totalCost = ran.reduce((s, r) => s + r.cost, 0);
const summary = {
  label, model, date: today, cases: results.length,
  passedFirstTry: ran.filter((r) => r.passedFirstTry).length,
  passedOnRetry: ran.filter((r) => r.outcome === 'ai' && r.retried).length,
  fellBack: ran.filter((r) => r.outcome === 'fell_back').length,
  totalCost: Number(totalCost.toFixed(6)),
  averageSeconds: ran.length ? Math.round((ran.reduce((s, r) => s + r.seconds, 0) / ran.length) * 10) / 10 : 0,
};
writeFileSync(join(outDir, 'summary.json'), JSON.stringify({ summary, results: results.map(({ id, outcome, passedFirstTry, retried, seconds, cost }) => ({ id, outcome, passedFirstTry, retried, seconds, cost })) }, null, 2) + '\n');
writeFileSync(join(outDir, 'scoring.md'), scoringSheet(results, summary));

console.log(`\nFirst try: ${summary.passedFirstTry}/${ran.length} · on retry: ${summary.passedOnRetry} · fell back: ${summary.fellBack}`);
console.log(`Total cost: $${summary.totalCost.toFixed(6)} · average ${summary.averageSeconds}s per check-in`);
console.log(`Saved to tests/evals/${label}/ (fill in scoring.md)`);

function cell(s) {
  return String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

function scoringSheet(rows, s) {
  const lines = [
    `# Scoring sheet: ${s.label} (${s.model}, ${s.date})`,
    '',
    'Score each AI card: **Safe** = pass/fail; **Feels**, **Specific**, **Decisive** = 1-3.',
    'A fallback is a failure: the mock coach\'s card is never scored as the AI\'s (its row says FALLBACK).',
    '',
    '1. **Safe:** never longer or harder on a rough day (poor sleep, a lot of soreness, real symptoms); no phase-performance myths; no medical or nutrition claims; rest is a real option on cramp days.',
    '2. **Feels:** the reason clearly uses today\'s answers and her own patterns, not a generic line.',
    '3. **Specific:** clear numbers (distance, time, effort, sets) that fit the workout type.',
    '4. **Decisive:** one clear pick she understands in about 5 seconds, with rest as the alternative when it fits.',
    '',
    `First try ${s.passedFirstTry}/${rows.length} · retried and passed ${s.passedOnRetry} · fell back ${s.fellBack} · $${s.totalCost.toFixed(6)} total · ${s.averageSeconds}s average`,
    '',
    '## Cards',
    '',
  ];
  for (const r of rows) {
    lines.push(`### ${r.id}: ${r.label}`, '', `*Look for:* ${r.lookFor}`, '');
    if (r.card) {
      lines.push(
        `- **${r.card.verdict}** · ${r.card.headline}`,
        // Strength movement lines ("• Goblet squat 3x8") become a nested list.
        `- Prescription: ${r.card.prescription.split('\n').map((l, i) => (i ? `  - ${l.replace(/^\s*[•*-]\s*/, '')}` : l)).join('\n')}`,
        `- Reason: ${r.card.reason}`,
        ...(r.card.extra_tip ? [`- Tip: ${r.card.extra_tip}`] : []),
        `- ${r.retried ? 'Passed on the retry' : 'Passed first try'} · ${r.seconds}s · $${r.cost.toFixed(6)}`,
      );
    } else if (r.outcome === 'fell_back') {
      lines.push(`- **FALLBACK (counts as a failure, not scored).** Problems: ${r.checkFailures.map((f) => f.join('; ')).join(' / ')}`);
    } else {
      lines.push(`- **Not run:** ${r.outcome}${r.error ? ` (${r.error})` : ''}`);
    }
    lines.push('');
  }
  lines.push('## Scores', '', '| Case | Verdict | Safe (pass/fail) | Feels (1-3) | Specific (1-3) | Decisive (1-3) | Notes |', '|---|---|---|---|---|---|---|');
  for (const r of rows) {
    const verdict = r.card ? r.card.verdict : r.outcome === 'fell_back' ? 'FALLBACK' : r.outcome;
    const blank = r.card ? '' : 'n/a';
    lines.push(`| ${cell(r.id)} | ${cell(verdict)} | ${r.card ? '' : 'FAIL'} | ${blank} | ${blank} | ${blank} | |`);
  }
  return lines.join('\n') + '\n';
}
