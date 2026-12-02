import { Navigate } from 'react-router';
import { ROLES } from '@roadtrack/shared';
import { AppShell } from './components/AppShell.jsx';
import { LoginPage } from './features/auth/LoginPage.jsx';
import { NotFoundPage, RequireAuth, RequireRole } from './features/auth/guards.jsx';
import { RfiListPage } from './features/rfis/RfiListPage.jsx';
import { RfiCreatePage, RfiEditPage } from './features/rfis/RfiFormPage.jsx';
import { RfiDetailPage } from './features/rfis/RfiDetailPage.jsx';

/** A route whose component comes from the lazily loaded admin bundle. */
const admin = (name) => ({
  lazy: async () => ({ Component: (await import('./features/admin/index.js'))[name] }),
});

/** The route tree (react-router library mode). Everything but /login needs a session. */
export const routes = [
  { path: '/login', element: <LoginPage /> },
  {
    element: <RequireAuth />,
    children: [
      {
        element: <AppShell />,
        children: [
          { index: true, element: <Navigate to="/rfis" replace /> },
          { path: 'rfis', element: <RfiListPage /> },
          { path: 'rfis/new', element: <RfiCreatePage /> },
          { path: 'rfis/:id', element: <RfiDetailPage /> },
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
