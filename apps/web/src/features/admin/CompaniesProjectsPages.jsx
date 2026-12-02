import { useState } from 'react';
import { Button } from '../../components/Button.jsx';
import { SelectField, TextField } from '../../components/Field.jsx';
import { Card, EmptyState, ErrorAlert, Loading } from '../../components/Feedback.jsx';
import { useAdminMutation, useAdminQuery } from './api.js';
import { Table } from './Table.jsx';

function ListSection({ title, query, field, columns, emptyTitle }) {
  return (
    <section aria-label={title} className="space-y-3">
      <h2 className="text-lg font-semibold text-slate-900">{title}</h2>
      {query.isPending ? (
        <Loading />
      ) : query.isError ? (
        <ErrorAlert error={query.error} title={`Could not load ${title.toLowerCase()}`} />
      ) : query.data[field].length === 0 ? (
        <EmptyState title={emptyTitle} />
      ) : (
        <Table caption={title} rows={query.data[field]} columns={columns} />
      )}
    </section>
  );
}

export function CompaniesPage() {
  const companies = useAdminQuery('companies');
  const [values, setValues] = useState({ name: '', kind: 'CONTRACTOR' });
  const create = useAdminMutation((api, body) => api.post('/admin/companies', body), ['companies']);

  function onSubmit(event) {
    event.preventDefault();
    create.mutate(
      { name: values.name.trim(), kind: values.kind },
      { onSuccess: () => setValues({ name: '', kind: values.kind }) },
    );
  }

  return (
    <div className="space-y-6">
      <ListSection
        title="Companies"
        query={companies}
        field="companies"
        emptyTitle="No companies yet"
        columns={[
          { label: 'Name', render: (c) => c.name },
          { label: 'Kind', render: (c) => (c.kind === 'CONTRACTOR' ? 'Contractor' : 'Client') },
        ]}
      />
      <Card title="New company" id="new-company">
        <form onSubmit={onSubmit} className="space-y-4">
          <ErrorAlert error={create.error} />
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField
              label="Name"
              required
              value={values.name}
              onChange={(e) => setValues((v) => ({ ...v, name: e.target.value }))}
            />
            <SelectField
              label="Kind"
              value={values.kind}
              onChange={(e) => setValues((v) => ({ ...v, kind: e.target.value }))}
            >
              <option value="CONTRACTOR">Contractor</option>
              <option value="CLIENT">Client</option>
            </SelectField>
          </div>
          <Button type="submit" busy={create.isPending}>
            Create company
          </Button>
        </form>
      </Card>
    </div>
  );
}

export function ProjectsPage() {
  const projects = useAdminQuery('projects');
  const [values, setValues] = useState({ code: '', name: '' });
  const create = useAdminMutation((api, body) => api.post('/admin/projects', body), ['projects']);

  function onSubmit(event) {
    event.preventDefault();
    create.mutate(
      { code: values.code.trim(), name: values.name.trim() },
      { onSuccess: () => setValues({ code: '', name: '' }) },
    );
  }

  return (
    <div className="space-y-6">
      <ListSection
        title="Projects"
        query={projects}
        field="projects"
        emptyTitle="No projects yet"
        columns={[
          { label: 'Code', render: (p) => <span className="font-mono text-xs">{p.code}</span> },
          { label: 'Name', render: (p) => p.name },
        ]}
      />
      <Card title="New project" id="new-project">
        <form onSubmit={onSubmit} className="space-y-4">
          <ErrorAlert error={create.error} />
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField
              label="Code"
              required
              value={values.code}
              onChange={(e) => setValues((v) => ({ ...v, code: e.target.value }))}
            />
            <TextField
              label="Name"
              required
              value={values.name}
              onChange={(e) => setValues((v) => ({ ...v, name: e.target.value }))}
            />
          </div>
          <Button type="submit" busy={create.isPending}>
            Create project
          </Button>
        </form>
      </Card>
    </div>
  );
}
