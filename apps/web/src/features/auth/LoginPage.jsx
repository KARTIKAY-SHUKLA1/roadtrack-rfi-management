import { useState } from 'react';
import { Link, Navigate, useLocation } from 'react-router';
import { Button } from '../../components/Button.jsx';
import { TextField } from '../../components/Field.jsx';
import { ErrorAlert } from '../../components/Feedback.jsx';
import { Footer } from '../../components/HealthBadge.jsx';
import { Logo } from '../../components/Logo.jsx';
import { useAuth } from './AuthContext.jsx';
import { DEMO_ACCOUNTS, demoPassword } from './demoAccounts.js';

/** Where to go after signing in: the page that was asked for, else the role's home page. */
function targetOf(location) {
  const from = location.state?.from;
  if (!from?.pathname || from.pathname === '/login' || from.pathname === '/') return '/home';
  return `${from.pathname}${from.search ?? ''}${from.hash ?? ''}`;
}

const HIGHLIGHTS = [
  'Layer order enforced along the chainage, on the server',
  'Partial approvals split the RFI into a revision',
  'Km done worked out from approved RFIs only',
  'Revoked approvals flag every layer above as at risk',
];

export function LoginPage() {
  const { user, login } = useAuth();
  const location = useLocation();
  const demoEmail = location.state?.demoEmail;
  const [email, setEmail] = useState(demoEmail ?? '');
  const [password, setPassword] = useState(demoEmail ? demoPassword() : '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  // signed in (now or already): go where the user was heading
  if (user) return <Navigate to={targetOf(location)} replace />;

  async function onSubmit(event) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await login(email.trim(), password); // sets the user: the redirect above follows
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  function fillDemo(account) {
    setEmail(account.email);
    setPassword(demoPassword());
    setError(null);
  }

  return (
    <div className="flex min-h-full flex-col">
      <div className="grid flex-1 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <aside className="relative hidden overflow-hidden bg-slate-950 px-10 py-12 lg:flex lg:flex-col lg:justify-between">
          <div
            aria-hidden="true"
            className="absolute inset-0 bg-[radial-gradient(40rem_24rem_at_10%_0%,rgba(14,165,233,0.22),transparent)]"
          />
          <Link
            to="/"
            className="relative rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
          >
            <Logo inverted />
          </Link>
          <div className="relative">
            <p className="text-2xl font-semibold leading-snug tracking-tight text-white">
              Road progress you can certify, layer by layer.
            </p>
            <ul className="mt-6 space-y-3">
              {HIGHLIGHTS.map((h) => (
                <li key={h} className="flex gap-3 text-sm text-slate-300">
                  <span aria-hidden="true" className="text-sky-400">
                    ✓
                  </span>
                  {h}
                </li>
              ))}
            </ul>
          </div>
          <p className="relative text-xs text-slate-500">
            Rodic case study · Assignment 4 · Variant B (revoked approval)
          </p>
        </aside>

        <main className="flex items-center justify-center px-4 py-12 sm:px-8">
          <div className="w-full max-w-md">
            <div className="mb-8">
              <Link
                to="/"
                className="inline-block rounded lg:hidden focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-600"
              >
                <Logo />
              </Link>
              <h1 className="mt-6 text-2xl font-semibold tracking-tight text-slate-900 lg:mt-0">
                Sign in
              </h1>
              <p className="mt-1 text-sm text-slate-500">
                RFI workflow and layer-wise progress.{' '}
                <Link to="/" className="font-medium text-sky-700 underline hover:text-sky-900">
                  About RoadTrack
                </Link>
              </p>
            </div>
            <form
              onSubmit={onSubmit}
              noValidate
              className="space-y-4 rounded-xl border border-slate-200 bg-white p-6 shadow-sm"
            >
              <ErrorAlert error={error} />
              <TextField
                label="Email"
                type="email"
                name="email"
                autoComplete="username"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
              <TextField
                label="Password"
                type="password"
                name="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
              <Button
                type="submit"
                className="w-full"
                busy={busy}
                disabled={email.trim() === '' || password === ''}
              >
                {busy ? 'Signing in…' : 'Sign in'}
              </Button>
            </form>

            <section aria-labelledby="demo-accounts" className="mt-8">
              <h2 id="demo-accounts" className="text-sm font-semibold text-slate-900">
                Demo accounts
              </h2>
              <p className="mt-1 text-xs text-slate-500">
                Choose a role to fill in its email and the demo password (
                <code className="font-mono">{demoPassword()}</code>), then press Sign in.
              </p>
              <ul className="mt-3 grid gap-2 sm:grid-cols-2">
                {DEMO_ACCOUNTS.map((a) => (
                  <li key={a.email}>
                    <button
                      type="button"
                      onClick={() => fillDemo(a)}
                      className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-left hover:border-sky-300 hover:bg-sky-50 focus-visible:outline-2 focus-visible:outline-sky-600"
                    >
                      <span className="block text-sm font-medium text-slate-900">{a.role}</span>
                      <span className="block truncate text-xs text-slate-500">{a.email}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          </div>
        </main>
      </div>
      <Footer />
    </div>
  );
}
