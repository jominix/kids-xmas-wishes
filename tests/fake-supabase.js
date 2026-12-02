// Test-only stand-in for the supabase-js UMD bundle. It is served instead of
// the CDN script by tests/ui-cloud.mjs and forwards auth and RPC calls to the
// local test server, which runs them against a throwaway Postgres database.
(function () {
  const SESSION_KEY = 'fake-supabase-session';

  function readSession() {
    try {
      return JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
    } catch (err) {
      return null;
    }
  }

  async function post(path, body) {
    const session = readSession();
    const res = await fetch('/fake/' + path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-test-uid': session ? session.user.id : '',
        'x-test-anon': session && session.user.is_anonymous ? '1' : '0',
      },
      body: JSON.stringify(body || {}),
    });
    return res.json();
  }

  function createClient() {
    return {
      auth: {
        async getSession() {
          return { data: { session: readSession() }, error: null };
        },
        async signInWithOtp({ email }) {
          return post('otp', { email });
        },
        async verifyOtp(args) {
          const out = await post('verify', args);
          if (out.data && out.data.user) localStorage.setItem(SESSION_KEY, JSON.stringify({ user: out.data.user }));
          return out;
        },
        async exchangeCodeForSession() {
          return { data: null, error: { message: 'Not supported in tests' } };
        },
        async signInAnonymously() {
          const out = await post('anon', {});
          if (out.data && out.data.user) localStorage.setItem(SESSION_KEY, JSON.stringify({ user: out.data.user }));
          return out;
        },
        async signOut() {
          localStorage.removeItem(SESSION_KEY);
          return { error: null };
        },
      },
      async rpc(name, args) {
        return post('rpc/' + name, args);
      },
      channel() {
        const ch = { on() { return ch; }, subscribe() { return ch; } };
        return ch;
      },
      removeChannel() {},
    };
  }

  window.supabase = { createClient };
})();
