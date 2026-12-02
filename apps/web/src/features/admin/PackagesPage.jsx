import { useState } from 'react';
import { ROLES, formatChainage } from '@roadtrack/shared';
import { Button } from '../../components/Button.jsx';
import { CheckboxField, SelectField, TextField } from '../../components/Field.jsx';
import { Card, EmptyState, ErrorAlert, Loading } from '../../components/Feedback.jsx';
import { seg } from '../../lib/query.js';
import { useAdminMutation, useAdminQuery } from './api.js';
import { Table } from './Table.jsx';

function EngineersForm({ pkg, engineers, onClose }) {
  const [selected, setSelected] = useState(() => new Set(pkg.engineerIds ?? []));
  const save = useAdminMutation(
    (api, userIds) => api.put(`/admin/packages/${seg(pkg.id)}/engineers`, { userIds }),
    ['packages', 'users'],
  );
  const toggle = (id) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <form
      aria-label={`Engineers of ${pkg.code}`}
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate([...selected], { onSuccess: onClose });
      }}
      className="space-y-3 rounded-md border border-slate-200 bg-slate-50 p-3"
    >
      <ErrorAlert error={save.error} />
      <fieldset>
        <legend className="mb-2 text-sm font-medium text-slate-700">
          Engineers assigned to {pkg.code}
        </legend>
        {engineers.length === 0 ? (
          <p className="text-sm text-slate-500">There are no active engineers.</p>
        ) : (
          <div className="space-y-1.5">
            {engineers.map((u) => (
              <CheckboxField
                key={u.id}
                label={`${u.name} (${u.email})`}
                checked={selected.has(u.id)}
                onChange={() => toggle(u.id)}
              />
            ))}
          </div>
        )}
      </fieldset>
      <div className="flex gap-2">
        <Button type="submit" busy={save.isPending}>
          Save engineers
        </Button>
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

const EMPTY = { code: '', name: '', projectId: '', contractorCompanyId: '' };

function CreatePackageForm({ projects, contractors }) {
  const [values, setValues] = useState(EMPTY);
  const create = useAdminMutation((api, body) => api.post('/admin/packages', body), ['packages']);
  const set = (key) => (e) => setValues((v) => ({ ...v, [key]: e.target.value }));

  function onSubmit(event) {
    event.preventDefault();
    create.mutate(
      {
        code: values.code.trim(),
        name: values.name.trim(),
        projectId: Number(values.projectId),
        contractorCompanyId: Number(values.contractorCompanyId),
      },
      { onSuccess: () => setValues(EMPTY) },
    );
  }

  return (
    <Card title="New package" id="new-package">
      <form onSubmit={onSubmit} className="space-y-4">
        <p className="text-sm text-slate-500">Every package runs from 0+000 to 20+000.</p>
        <ErrorAlert error={create.error} />
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField label="Code" required value={values.code} onChange={set('code')} />
          <TextField label="Name" required value={values.name} onChange={set('name')} />
          <SelectField
            label="Project"
            required
            value={values.projectId}
            onChange={set('projectId')}
          >
            <option value="">Choose a project…</option>
            {projects.map((p) => (
              <option key={p.id} value={String(p.id)}>
                {p.code} · {p.name}
              </option>
            ))}
          </SelectField>
          <SelectField
            label="Contractor"
            required
            value={values.contractorCompanyId}
            onChange={set('contractorCompanyId')}
          >
            <option value="">Choose a contractor…</option>
            {contractors.map((c) => (
              <option key={c.id} value={String(c.id)}>
                {c.name}
              </option>
            ))}
          </SelectField>
        </div>
        <Button
          type="submit"
          busy={create.isPending}
          disabled={values.projectId === '' || values.contractorCompanyId === ''}
        >
          Create package
        </Button>
      </form>
    </Card>
  );
}

export function PackagesPage() {
  const packages = useAdminQuery('packages');
  const users = useAdminQuery('users');
  const projects = useAdminQuery('projects');
  const companies = useAdminQuery('companies');
  const [editing, setEditing] = useState(null);

  const allUsers = users.data?.users ?? [];
  const engineers = allUsers.filter((u) => u.role === ROLES.ENGINEER && u.isActive);
  const nameOf = (id) => allUsers.find((u) => u.id === id)?.name ?? `#${id}`;
  const contractors = (companies.data?.companies ?? []).filter((c) => c.kind === 'CONTRACTOR');

  return (
    <div className="space-y-6">
      <section aria-labelledby="packages-heading" className="space-y-3">
        <h2 id="packages-heading" className="text-lg font-semibold text-slate-900">
          Packages
        </h2>
        <ErrorAlert error={users.error ?? projects.error ?? companies.error} />
        {packages.isPending ? (
          <Loading label="Loading packages…" />
        ) : packages.isError ? (
          <ErrorAlert error={packages.error} title="Could not load packages" />
        ) : packages.data.packages.length === 0 ? (
          <EmptyState title="No packages yet" />
        ) : (
          <Table
            caption="Packages"
            rows={packages.data.packages}
            columns={[
              {
                label: 'Package',
                render: (p) => (
                  <>
                    <p className="font-medium text-slate-900">{p.code}</p>
                    <p className="text-xs text-slate-500">{p.name}</p>
                  </>
                ),
              },
              { label: 'Project', render: (p) => p.project?.code ?? '—' },
              { label: 'Contractor', render: (p) => p.contractorCompany?.name ?? '—' },
              {
                label: 'Chainage',
                render: (p) => (
                  <span className="whitespace-nowrap font-mono text-xs">
                    {formatChainage(p.startM)} – {formatChainage(p.endM)}
                  </span>
                ),
              },
              {
                label: 'Engineers',
                render: (p) =>
                  editing === p.id ? (
                    <EngineersForm pkg={p} engineers={engineers} onClose={() => setEditing(null)} />
                  ) : (
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-slate-700">
                        {p.engineerIds?.length ? p.engineerIds.map(nameOf).join(', ') : 'None'}
                      </span>
                      <Button
                        variant="secondary"
                        onClick={() => setEditing(p.id)}
                        aria-label={`Assign engineers to ${p.code}`}
                      >
                        Assign
                      </Button>
                    </div>
                  ),
              },
            ]}
          />
        )}
      </section>
      <CreatePackageForm projects={projects.data?.projects ?? []} contractors={contractors} />
    </div>
  );
}
