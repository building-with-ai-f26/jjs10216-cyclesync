// GET /api/history?userId=...&today=YYYY-MM-DD
// "Your month" tab (Build 5), for every tester and demo copy. Read only.
// Same invite check as the other routes: one invite can never read another
// invite's history (403).
//
// Returns the calendar range, her last logged period start, the next
// expected start (null when the app hides the phase today: hormonal
// contraception, "prefer not to say", or a late period), short takeaways
// computed in code (lib/month.js), and one entry per day with a check-in:
// { date, verdict, response, workout } (workout = run / strength / class /
// walk_yoga). No energy, sleep, symptoms or card text. The AI never sees this.
import { getProfile, listCheckins } from '../lib/db.js';
import { isValidUserId } from '../lib/profile.js';
import { isValidToday } from '../lib/cycle.js';
import { monthRange, monthView } from '../lib/month.js';
import { inviteFor, inviteRequired, otherInvite, ownsProfile } from '../lib/invites.js';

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

  const { start } = monthRange(profile, today);
  return Response.json(monthView(profile, today, await listCheckins(userId, start)));
}

function error(status, message) {
  return Response.json({ error: message }, { status });
}
