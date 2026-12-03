import { useState } from 'react';
import { NavLink, Outlet } from 'react-router';
import { ROLES } from '@roadtrack/shared';
import { useAuth } from '../features/auth/AuthContext.jsx';
import { ROLE_LABEL } from '../lib/format.js';
import { Button } from './Button.jsx';
import { Footer } from './HealthBadge.jsx';
import { Logo } from './Logo.jsx';
import { useRiskFlags } from '../features/flags/api.js';

const navClass = ({ isActive }) =>
  `rounded-md px-3 py-1.5 text-sm font-medium focus-visible:outline-2 focus-visible:outline-sky-600 ${
    isActive ? 'bg-slate-900 text-white' : 'text-slate-700 hover:bg-slate-100'
  }`;

/** "Risk flags" with the number of open flags (engineers and project managers). */
function RiskFlagsNavLink({ showCount }) {
  const open = useRiskFlags({ open: 'true' }, { enabled: showCount, staleTime: 30_000 });
  const count = showCount && open.isSuccess ? open.data.length : 0;
  return (
    <NavLink to="/risk-flags" className={navClass}>
      Risk flags
      {count > 0 && ' '}
      {count > 0 && (
        <span className="ml-1 inline-flex min-w-5 items-center justify-center rounded-full bg-orange-700 px-1.5 text-xs font-semibold text-white">
          {count}
          <span className="sr-only"> open</span>
        </span>
      )}
    </NavLink>
  );
}

/** Header (brand, navigation, signed-in user, sign out), page, footer (health). */
export function AppShell() {
  const { user, logout } = useAuth();
  const [leaving, setLeaving] = useState(false);

  async function onLogout() {
    setLeaving(true);
    try {
      await logout();
    } catch {
      // signed out locally either way
    }
    // no navigation here: with no user, the route guard sends the page to /login
  }

  return (
    <div className="flex min-h-full flex-col">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded focus:bg-white focus:px-3 focus:py-2 focus:shadow"
      >
        Skip to content
      </a>
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur supports-[backdrop-filter]:bg-white/80">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3 sm:px-6">
          <NavLink
            to="/home"
            aria-label="RoadTrack home"
            className="rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-600"
          >
            <Logo />
          </NavLink>
          <nav aria-label="Main" className="flex flex-1 flex-wrap items-center gap-1">
            <NavLink to="/dashboard" className={navClass}>
              Dashboard
            </NavLink>
            <NavLink to="/rfis" className={navClass}>
              RFIs
            </NavLink>
            <NavLink to="/strip" className={navClass}>
              Strip view
            </NavLink>
            <RiskFlagsNavLink
              showCount={user?.role === ROLES.ENGINEER || user?.role === ROLES.PROJECT_MANAGER}
            />
            {(user?.role === ROLES.ADMIN || user?.role === ROLES.PROJECT_MANAGER) && (
              <NavLink to="/audit" className={navClass}>
                Audit
              </NavLink>
            )}
            {user?.role === ROLES.ADMIN && (
              <NavLink to="/admin" className={navClass}>
                Admin
              </NavLink>
            )}
          </nav>
          <div className="flex items-center gap-3">
            <span
              aria-hidden="true"
              className="hidden h-8 w-8 items-center justify-center rounded-full bg-sky-100 text-xs font-semibold text-sky-800 sm:flex"
            >
              {(user?.name ?? '')
                .split(' ')
                .map((w) => w[0])
                .join('')
                .slice(0, 2)}
            </span>
            <div className="text-right leading-tight sm:text-left">
              <p className="text-sm font-medium text-slate-900">{user?.name}</p>
              <p className="text-xs text-slate-500">{ROLE_LABEL[user?.role] ?? user?.role}</p>
            </div>
            <Button variant="secondary" onClick={onLogout} busy={leaving}>
              Sign out
            </Button>
          </div>
        </div>
      </header>
      <main id="main" className="mx-auto w-full max-w-7xl flex-1 px-4 py-8 sm:px-6">
        <Outlet />
      </main>
      <Footer />
    </div>
  );
}
