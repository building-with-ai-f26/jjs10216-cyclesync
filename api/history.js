// GET /api/history?userId=...&today=YYYY-MM-DD  → { days: [...] }
// "Past 4 weeks" on the home screen (Build 5), for every tester and demo copy.
// Read only. Same invite check as the other routes: one invite can never read
// another invite's history (403).
//
// Each check-in comes back as { date, verdict, response } only: no answers,
// symptoms or card text. The AI never sees this history.
import { getProfile, listCheckins } from '../lib/db.js';
import { isValidUserId } from '../lib/profile.js';
import { isValidToday } from '../lib/cycle.js';
import { daysBefore } from '../lib/demo.js';
import { inviteFor, inviteRequired, otherInvite, ownsProfile } from '../lib/invites.js';

export const HISTORY_DAYS = 28;

export async function GET(request) {
  const invite = await inviteFor(request);
  if (!invite) return inviteRequired(request);
  const params = new URL(request.url).searchParams;
  const userId = params.get('userId');
  const today = params.get('today');
  if (!isValidUserId(userId)) return error(400, 'Invalid user ID.');
  if (!isValidToday(today)) return error(400, 'Invalid date.');

  const profile = await getProfile(userId);
  if (!profile) return error(404, 'No onboarding answers saved yet.');
  if (!(await ownsProfile(profile, invite, userId))) return otherInvite();

  // The 28 days ending today. Several check-ins on one day → the latest counts.
  const since = daysBefore(today, HISTORY_DAYS - 1);
  const latest = new Map();
  for (const c of await listCheckins(userId, since)) {
    if (c.date <= today) latest.set(c.date, c);
  }
  return Response.json({ since, today, days: [...latest.values()] });
}

function error(status, message) {
  return Response.json({ error: message }, { status });
}
