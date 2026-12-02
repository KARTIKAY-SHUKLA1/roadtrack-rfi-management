import { useState } from 'react';
import { Navigate, useLocation } from 'react-router';
import { Button } from '../../components/Button.jsx';
import { TextField } from '../../components/Field.jsx';
import { ErrorAlert } from '../../components/Feedback.jsx';
import { Footer } from '../../components/HealthBadge.jsx';
import { useAuth } from './AuthContext.jsx';

/** Where to go after signing in: the page that was asked for, else the role's home page. */
function targetOf(location) {
  const from = location.state?.from;
  if (!from?.pathname || from.pathname === '/login') return '/';
  return `${from.pathname}${from.search ?? ''}${from.hash ?? ''}`;
}

export function LoginPage() {
  const { user, login } = useAuth();
  const location = useLocation();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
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

  return (
    <div className="flex min-h-full flex-col">
      <main className="flex flex-1 items-center justify-center px-4 py-12">
        <div className="w-full max-w-sm">
          <div className="mb-8 text-center">
            <p className="text-sm font-semibold uppercase tracking-widest text-slate-500">
              RoadTrack
            </p>
            <h1 className="mt-2 text-2xl font-semibold tracking-tight text-slate-900">Sign in</h1>
            <p className="mt-1 text-sm text-slate-500">RFI workflow and layer-wise progress</p>
          </div>
          <form
            onSubmit={onSubmit}
            noValidate
            className="space-y-4 rounded-lg border border-slate-200 bg-white p-6 shadow-xs"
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
        </div>
      </main>
      <Footer />
    </div>
  );
}
