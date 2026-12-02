import { useState } from 'react';
import { ROLES } from '@roadtrack/shared';
import { Button } from '../../components/Button.jsx';
import { CheckboxField, SelectField, TextField } from '../../components/Field.jsx';
import { Card, EmptyState, ErrorAlert, Loading, SuccessNote } from '../../components/Feedback.jsx';
import { ROLE_LABEL } from '../../lib/format.js';
import { seg } from '../../lib/query.js';
import { useAdminMutation, useAdminQuery } from './api.js';
import { Table } from './Table.jsx';

const PASSWORD_HINT = 'At least 10 characters.';

function RoleOptions() {
  return Object.values(ROLES).map((r) => (
    <option key={r} value={r}>
      {ROLE_LABEL[r]}
    </option>
  ));
}

function CompanyOptions({ companies }) {
  return (
    <>
      <option value="">No company</option>
      {companies.map((c) => (
        <option key={c.id} value={String(c.id)}>
          {c.name} ({c.kind === 'CONTRACTOR' ? 'contractor' : 'client'})
        </option>
      ))}
    </>
  );
}

const EMPTY_USER = { email: '', name: '', role: ROLES.CONTRACTOR, companyId: '', password: '' };

function CreateUserForm({ companies }) {
  const [values, setValues] = useState(EMPTY_USER);
  const [created, setCreated] = useState(null);
  const create = useAdminMutation((api, body) => api.post('/admin/users', body), ['users']);
  const set = (key) => (e) => setValues((v) => ({ ...v, [key]: e.target.value }));

  function onSubmit(event) {
    event.preventDefault();
    setCreated(null);
    const body = {
      email: values.email.trim(),
      name: values.name.trim(),
      role: values.role,
      password: values.password,
    };
    if (values.companyId !== '') body.companyId = Number(values.companyId);
    create.mutate(body, {
      onSuccess: (data) => {
        setCreated(`User ${data.user?.email ?? body.email} created.`);
        setValues(EMPTY_USER);
      },
    });
  }

  return (
    <Card title="New user" id="new-user">
      <form onSubmit={onSubmit} className="space-y-4">
        <ErrorAlert error={create.error} />
        <SuccessNote>{created}</SuccessNote>
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField
            label="Email"
            type="email"
            required
            value={values.email}
            onChange={set('email')}
          />
          <TextField label="Name" required value={values.name} onChange={set('name')} />
          <SelectField label="Role" required value={values.role} onChange={set('role')}>
            <RoleOptions />
          </SelectField>
          <SelectField label="Company" value={values.companyId} onChange={set('companyId')}>
            <CompanyOptions companies={companies} />
          </SelectField>
          <TextField
            label="Initial password"
            type="password"
            autoComplete="new-password"
            required
            minLength={10}
            hint={PASSWORD_HINT}
            value={values.password}
            onChange={set('password')}
          />
        </div>
        <Button type="submit" busy={create.isPending}>
          Create user
        </Button>
      </form>
    </Card>
  );
}

function EditUserForm({ user, companies, onClose }) {
  const [values, setValues] = useState({
    name: user.name,
    role: user.role,
    companyId:
      user.companyId === null || user.companyId === undefined ? '' : String(user.companyId),
    isActive: user.isActive,
    password: '',
  });
  const update = useAdminMutation(
    (api, body) => api.patch(`/admin/users/${seg(user.id)}`, body),
    ['users'],
  );
  const set = (key) => (e) => setValues((v) => ({ ...v, [key]: e.target.value }));

  function onSubmit(event) {
    event.preventDefault();
    // only what changed is sent
    const body = {};
    if (values.name.trim() !== user.name) body.name = values.name.trim();
    if (values.role !== user.role) body.role = values.role;
    const companyId = values.companyId === '' ? null : Number(values.companyId);
    if (companyId !== (user.companyId ?? null)) body.companyId = companyId;
    if (values.isActive !== user.isActive) body.isActive = values.isActive;
    if (values.password !== '') body.password = values.password;
    if (Object.keys(body).length === 0) {
      onClose();
      return;
    }
    update.mutate(body, { onSuccess: onClose });
  }

  return (
    <form
      onSubmit={onSubmit}
      aria-label={`Edit ${user.email}`}
      className="space-y-3 rounded-md border border-slate-200 bg-slate-50 p-3"
    >
      <ErrorAlert error={update.error} />
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField label="Name" required value={values.name} onChange={set('name')} />
        <SelectField label="Role" value={values.role} onChange={set('role')}>
          <RoleOptions />
        </SelectField>
        <SelectField label="Company" value={values.companyId} onChange={set('companyId')}>
          <CompanyOptions companies={companies} />
        </SelectField>
        <TextField
          label="New password"
          type="password"
          autoComplete="new-password"
          minLength={10}
          hint="Leave empty to keep the current password. At least 10 characters."
          value={values.password}
          onChange={set('password')}
        />
      </div>
      <CheckboxField
        label="Active"
        hint="Deactivating, or changing the role, signs the user out everywhere."
        checked={values.isActive}
        onChange={(e) => setValues((v) => ({ ...v, isActive: e.target.checked }))}
      />
      <div className="flex gap-2">
        <Button type="submit" busy={update.isPending}>
          Save
        </Button>
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

export function UsersPage() {
  const users = useAdminQuery('users');
  const companies = useAdminQuery('companies');
  const [editing, setEditing] = useState(null);
  const companyList = companies.data?.companies ?? [];

  return (
    <div className="space-y-6">
      <section aria-labelledby="users-heading" className="space-y-3">
        <h2 id="users-heading" className="text-lg font-semibold text-slate-900">
          Users
        </h2>
        <ErrorAlert error={companies.error} title="Could not load companies" />
        {users.isPending ? (
          <Loading label="Loading users…" />
        ) : users.isError ? (
          <ErrorAlert error={users.error} title="Could not load users" />
        ) : users.data.users.length === 0 ? (
          <EmptyState title="No users yet" />
        ) : (
          <Table
            caption="Users"
            rows={users.data.users}
            columns={[
              {
                label: 'User',
                render: (u) =>
                  editing === u.id ? (
                    <EditUserForm
                      user={u}
                      companies={companyList}
                      onClose={() => setEditing(null)}
                    />
                  ) : (
                    <>
                      <p className="font-medium text-slate-900">{u.name}</p>
                      <p className="text-xs text-slate-500">{u.email}</p>
                    </>
                  ),
              },
              { label: 'Role', render: (u) => ROLE_LABEL[u.role] ?? u.role },
              { label: 'Company', render: (u) => u.company?.name ?? '—' },
              {
                label: 'Packages',
                render: (u) => (u.packageIds?.length ? u.packageIds.length : '—'),
              },
              {
                label: 'Status',
                render: (u) =>
                  u.isActive ? (
                    <span className="text-emerald-700">Active</span>
                  ) : (
                    <span className="text-slate-500">Inactive</span>
                  ),
              },
              {
                label: 'Actions',
                className: 'text-right',
                render: (u) =>
                  editing === u.id ? null : (
                    <Button
                      variant="secondary"
                      onClick={() => setEditing(u.id)}
                      aria-label={`Edit ${u.email}`}
                    >
                      Edit
                    </Button>
                  ),
              },
            ]}
          />
        )}
      </section>
      <CreateUserForm companies={companyList} />
    </div>
  );
}
