import { Navigate } from 'react-router';
import { ROLES } from '@roadtrack/shared';
import { AppShell } from './components/AppShell.jsx';
import { LoginPage } from './features/auth/LoginPage.jsx';
import { LandingPage } from './features/landing/LandingPage.jsx';
import {
  HomeRedirect,
  NotFoundPage,
  RequireAnyRole,
  RequireAuth,
  RequireRole,
} from './features/auth/guards.jsx';
import { RfiListPage } from './features/rfis/RfiListPage.jsx';
import { RfiCreatePage, RfiEditPage } from './features/rfis/RfiFormPage.jsx';

/** A route whose component comes from the lazily loaded admin bundle. */
const admin = (name) => ({
  lazy: async () => ({ Component: (await import('./features/admin/index.js'))[name] }),
});

/** Report screens (dashboard, strip view, risk flags, audit) load on first visit. */
const reports = (name) => ({
  lazy: async () => ({ Component: (await import('./features/reports/pages.js'))[name] }),
});

/**
 * The route tree (react-router library mode). Public: / (landing page; signed-in
 * users go on to /home) and /login. Everything else needs a session.
 */
export const routes = [
  { path: '/', element: <LandingPage /> },
  { path: '/login', element: <LoginPage /> },
  {
    element: <RequireAuth />,
    children: [
      {
        element: <AppShell />,
        children: [
          { path: 'home', element: <HomeRedirect /> },
          { path: 'dashboard', ...reports('DashboardPage') },
          { path: 'strip', ...reports('StripPage') },
          { path: 'risk-flags', ...reports('RiskFlagsPage') },
          {
            path: 'audit',
            element: <RequireAnyRole roles={[ROLES.ADMIN, ROLES.PROJECT_MANAGER]} />,
            children: [{ index: true, ...reports('AuditPage') }],
          },
          { path: 'rfis', element: <RfiListPage /> },
          { path: 'rfis/new', element: <RfiCreatePage /> },
          {
            path: 'rfis/:id',
            lazy: async () => ({
              Component: (await import('./features/rfis/RfiDetailPage.jsx')).RfiDetailPage,
            }),
          },
          { path: 'rfis/:id/edit', element: <RfiEditPage /> },
          {
            path: 'admin',
            element: <RequireRole role={ROLES.ADMIN} />,
            children: [
              {
                ...admin('AdminLayout'),
                children: [
                  { index: true, element: <Navigate to="users" replace /> },
                  { path: 'users', ...admin('UsersPage') },
                  { path: 'companies', ...admin('CompaniesPage') },
                  { path: 'projects', ...admin('ProjectsPage') },
                  { path: 'packages', ...admin('PackagesPage') },
                  { path: 'layers', ...admin('LayersPage') },
                  { path: 'clock', ...admin('ClockPage') },
                ],
              },
            ],
          },
          { path: '*', element: <NotFoundPage /> },
        ],
      },
    ],
  },
];
