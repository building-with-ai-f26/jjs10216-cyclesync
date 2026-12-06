// Runs first, before analytics.js loads PostHog (Plan.md B3-4).
// If the address has ?code=..., save the code in this browser and remove it
// from the address bar right away, so PostHog (and anyone looking over her
// shoulder) never sees it. The app sends it with every API call.
//
// A ?code= in the address always wins over a code saved earlier (bug, Nov 19:
// a phone kept using an old, revoked code). A malformed ?code= clears the
// saved code too, so an old one is never used by mistake.
//
// Demo copies (Build 5): "Try the demo" saves the code the server made for
// this visitor, plus a demo flag (used by analytics.js before the page knows
// anything else). "Leave demo" clears both. A personal link clears the flag.
(function () {
  const KEY = 'cyclesync.inviteCode';
  const DEMO_KEY = 'cyclesync.demo';
  const FORMAT = /^[A-Za-z0-9_-]{22}$/;
  let memory = null; // this visit's code from the address (also covers blocked storage)
  let fromLink = false; // a well-formed ?code= was in the address this visit
  let badLink = false; // a ?code= was there but malformed: treat as a dead link
  let demo = false; // a demo copy was started this visit (also covers blocked storage)

  try {
    const url = new URL(location.href);
    if (url.searchParams.has('code')) {
      const code = url.searchParams.get('code');
      url.searchParams.delete('code');
      history.replaceState(history.state, '', url.pathname + url.search + url.hash);
      try { localStorage.removeItem(DEMO_KEY); } catch {}
      if (FORMAT.test(code)) {
        memory = code;
        fromLink = true;
        try { localStorage.setItem(KEY, code); } catch {}
      } else {
        badLink = true;
        try { localStorage.removeItem(KEY); } catch {}
      }
    }
  } catch {}

  globalThis.csInvite = {
    get() {
      if (memory) return memory;
      if (badLink) return null;
      try { return localStorage.getItem(KEY); } catch { return null; }
    },
    fromLink: () => fromLink,
    badLink: () => badLink,
    // A demo copy's code, from POST /api/demo.
    setDemo(code) {
      if (!FORMAT.test(code)) return;
      memory = code;
      badLink = false;
      demo = true;
      try { localStorage.setItem(KEY, code); localStorage.setItem(DEMO_KEY, '1'); } catch {}
    },
    isDemo() {
      if (demo) return true;
      if (fromLink) return false;
      try { return localStorage.getItem(DEMO_KEY) === '1'; } catch { return false; }
    },
    // "Leave demo": forget the code and the demo flag.
    clear() {
      memory = null;
      fromLink = false;
      demo = false;
      try { localStorage.removeItem(KEY); localStorage.removeItem(DEMO_KEY); } catch {}
    },
  };
})();
