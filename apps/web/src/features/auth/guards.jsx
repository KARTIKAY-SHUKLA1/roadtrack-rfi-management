import { Link, Navigate, Outlet, useLocation } from 'react-router';
import { ROLES } from '@roadtrack/shared';
import { ErrorAlert, Loading } from '../../components/Feedback.jsx';
import { Button } from '../../components/Button.jsx';
import { useAuth } from './AuthContext.jsx';

/** Every route except /login: signed-in users only, else back to sign-in (then here again). */
export function RequireAuth() {
  const { user, checking, error, retry } = useAuth();
  const location = useLocation();
  if (checking) {
    return (
      <div className="flex min-h-full items-center justify-center">
        <Loading label="Checking your session…" />
      </div>
    );
  }
  if (error) {
    return (
      <div className="mx-auto max-w-md space-y-4 px-4 py-16">
        <ErrorAlert error={error} title="Could not check your session" />
        <Button variant="secondary" onClick={retry}>
          Try again
        </Button>
      </div>
    );
  }
  if (!user) return <Navigate to="/login" replace state={{ from: location }} />;
  return <Outlet />;
}

/** A role-only area (e.g. admin). Others get a clear "not authorised" page. */
export function RequireRole({ role }) {
  const { user } = useAuth();
  if (user?.role !== role) return <NotAuthorisedPage />;
  return <Outlet />;
}

/** An area open to several roles (e.g. the audit trail: admin and project manager). */
export function RequireAnyRole({ roles }) {
  const { user } = useAuth();
  if (!roles.includes(user?.role)) return <NotAuthorisedPage />;
  return <Outlet />;
}

/** The landing page: the dashboard for project managers and admins, the RFI list otherwise. */
export function HomeRedirect() {
  const { user } = useAuth();
  const home =
    user?.role === ROLES.PROJECT_MANAGER || user?.role === ROLES.ADMIN ? '/dashboard' : '/rfis';
  return <Navigate to={home} replace />;
}

export function NotAuthorisedPage() {
  return (
    <div className="mx-auto max-w-lg py-16 text-center">
      <h1 className="text-2xl font-semibold text-slate-900">Not authorised</h1>
      <p className="mt-2 text-sm text-slate-600">
        Your role does not give access to this page. If you think it should, ask an administrator.
      </p>
      <Link
        to="/rfis"
        className="mt-6 inline-block text-sm font-medium text-sky-700 underline hover:text-sky-900"
      >
        Back to RFIs
      </Link>
    </div>
  );
}

export function NotFoundPage() {
  return (
    <div className="mx-auto max-w-lg py-16 text-center">
      <h1 className="text-2xl font-semibold text-slate-900">Page not found</h1>
      <p className="mt-2 text-sm text-slate-600">There is nothing at this address.</p>
      <Link
        to="/rfis"
        className="mt-6 inline-block text-sm font-medium text-sky-700 underline hover:text-sky-900"
      >
        Back to RFIs
      </Link>
    </div>
  );
}
