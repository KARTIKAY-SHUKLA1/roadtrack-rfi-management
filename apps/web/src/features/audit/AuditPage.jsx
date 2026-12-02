// /audit: the whole audit trail for admins and project managers, newest
// first, filtered by entity type, action and entity id, paged with "Load more".
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { Button } from '../../components/Button.jsx';
import { SelectField, TextField } from '../../components/Field.jsx';
import { Card, PageHeader } from '../../components/Feedback.jsx';
import { useAudit } from './api.js';
import { AuditEntries, actionLabel } from './AuditEntries.jsx';

const KEYS = ['entityType', 'action', 'entityId'];
const ENTITY_TYPES = [
  ['rfi', 'RFI'],
  ['risk_flag', 'Risk flag'],
  ['plan', 'Plan'],
  ['user', 'User'],
  ['company', 'Company'],
  ['project', 'Project'],
  ['package', 'Package'],
  ['package_engineer', 'Engineer assignment'],
  ['layer', 'Layer'],
  ['dev_clock', 'Dev clock'],
];
const ACTIONS = [
  'create',
  'edit',
  'submit',
  'schedule',
  'inspect',
  'approve',
  'reject',
  'partApprove',
  'revise',
  'revoke',
  'raise',
  'clear',
  'resolve',
  'supersede',
  'resolveFlagByRevoke',
  'upload',
  'set',
  'auth.login',
  'auth.logout',
  'admin.create',
  'admin.update',
  'admin.engineers',
  'admin.reorder',
  'seed.create',
];

const filtersOf = (params) =>
  Object.fromEntries(KEYS.map((k) => [k, params.get(k) ?? '']).filter(([, v]) => v !== ''));

export function AuditPage() {
  const [params, setParams] = useSearchParams();
  const filters = filtersOf(params);
  const [draft, setDraft] = useState(() => ({
    entityType: '',
    action: '',
    entityId: '',
    ...filters,
  }));
  const query = useAudit({ ...filters, limit: 50 });
  const set = (key) => (e) => setDraft((d) => ({ ...d, [key]: e.target.value }));

  return (
    <>
      <PageHeader
        title="Audit trail"
        subtitle="Every change, who made it and when (IST), newest first. Entries are append-only."
      />
      <form
        aria-label="Filter audit entries"
        onSubmit={(e) => {
          e.preventDefault();
          setParams(filtersOf(new URLSearchParams({ ...draft, entityId: draft.entityId.trim() })));
        }}
        className="mb-6 grid gap-4 rounded-lg border border-slate-200 bg-white p-4 shadow-xs sm:grid-cols-2 lg:grid-cols-4"
      >
        <SelectField label="Entity type" value={draft.entityType} onChange={set('entityType')}>
          <option value="">Any</option>
          {ENTITY_TYPES.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </SelectField>
        <SelectField label="Action" value={draft.action} onChange={set('action')}>
          <option value="">Any</option>
          {ACTIONS.map((a) => (
            <option key={a} value={a}>
              {actionLabel(a)} ({a})
            </option>
          ))}
        </SelectField>
        <TextField
          label="Entity id"
          placeholder="e.g. an RFI id"
          inputClassName="font-mono"
          value={draft.entityId}
          onChange={set('entityId')}
        />
        <div className="flex items-end gap-2">
          <Button type="submit">Apply</Button>
          <Button
            variant="ghost"
            disabled={Object.keys(filters).length === 0}
            onClick={() => {
              setDraft({ entityType: '', action: '', entityId: '' });
              setParams({});
            }}
          >
            Reset
          </Button>
        </div>
      </form>
      <Card>
        <AuditEntries query={query} showEntity emptyText="No audit entries match these filters." />
      </Card>
    </>
  );
}
