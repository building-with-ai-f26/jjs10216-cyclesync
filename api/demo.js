// POST /api/demo  { userId, today: "YYYY-MM-DD" }  → { ok, code }
// "Try the demo" (Build 5). The ONLY route that works without an invite.
// It makes this visitor their own fresh demo copy (lib/demo.js): a new invite
// flagged as demo, the made-up "Demo profile" and its sample check-ins. The
// browser then uses the returned code like a personal invite link.
//
//   - Over the daily cap (150 new copies in 24 hours, app-wide) → 429, nothing saved.
//   - A browser ID that already has a setup → 409 (an existing profile is never replaced).
//   - The database can't be reached → 503 with a clear message (JSON, like every error).
// The code is returned once and only its hash is saved.
import { readJson } from '../lib/request.js';
import { createDemoCopy } from '../lib/db.js';
import { isValidUserId } from '../lib/profile.js';
import { isValidToday } from '../lib/cycle.js';
import { makeInviteCode, hashInviteCode } from '../lib/invites.js';
import { DEMO_LIMITS, DEMO_FULL_MESSAGE, DEMO_UNAVAILABLE_MESSAGE, demoProfile, sampleCheckins } from '../lib/demo.js';

export async function POST(request) {
  const { body, problem } = await readJson(request);
  if (problem) return problem;
  if (!isValidUserId(body?.userId)) return error(400, 'Invalid user ID.');
  if (!isValidToday(body.today)) return error(400, "Today's date looks wrong. Please reload the page.");

  const code = makeInviteCode();
  const profile = demoProfile(body.today);
  let result;
  try {
    result = await createDemoCopy({
      codeHash: hashInviteCode(code),
      userId: body.userId,
      profile,
      checkins: sampleCheckins(body.today, profile),
      perDay: DEMO_LIMITS.perDay,
    });
  } catch (err) {
    // E.g. no database set up for this deployment, or the database is down
    // (Dec 6: a preview without SUPABASE_SECRET_KEY showed only "Something went
    // wrong"). The reason goes to the server log (never the key); the page
    // gets a clear message.
    console.error(`[CycleSync] demo copy failed: ${err.message}`);
    return error(503, DEMO_UNAVAILABLE_MESSAGE);
  }
  if (result === 'demo_full') return error(429, DEMO_FULL_MESSAGE);
  if (result !== 'ok') return error(409, 'Please reload the page and try again.');
  return Response.json({ ok: true, code });
}

function error(status, message) {
  return Response.json({ error: message }, { status });
}
