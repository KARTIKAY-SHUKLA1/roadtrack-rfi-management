import { NavLink, Outlet } from 'react-router';
import { PageHeader } from '../../components/Feedback.jsx';

const SECTIONS = [
  { to: 'users', label: 'Users' },
  { to: 'companies', label: 'Companies' },
  { to: 'projects', label: 'Projects' },
  { to: 'packages', label: 'Packages' },
  { to: 'layers', label: 'Layer order' },
  { to: 'clock', label: 'Dev clock' },
];

const tabClass = ({ isActive }) =>
  `whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-sky-600 ${
    isActive
      ? 'border-slate-900 text-slate-900'
      : 'border-transparent text-slate-500 hover:border-slate-300 hover:text-slate-700'
  }`;

export function AdminLayout() {
  return (
    <>
      <PageHeader
        title="Administration"
        subtitle="Users, companies, packages and the layer order."
      />
      <nav
        aria-label="Administration"
        className="mb-6 relative overflow-x-auto border-b border-slate-200"
      >
        <ul className="flex gap-1">
          {SECTIONS.map((s) => (
            <li key={s.to}>
              <NavLink to={s.to} className={tabClass}>
                {s.label}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
      <Outlet />
    </>
  );
}
