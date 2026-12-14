import { useState } from 'react';
import { ArrowRightLeft, Building2, UserPlus } from 'lucide-react';
import { WORKSPACE_ROLES, WORKSPACE_ROLE_HINT, WORKSPACE_ROLE_LABEL, type WorkspaceRole } from '@realytica/shared';
import { api } from '../lib/api';
import { reloadMe } from '../lib/useMe';
import { useAsync } from '../lib/useAsync';
import { Badge, Button, Callout, Card, CardBody, CardHeader, Field, Input, PageHeader, Select, Skeleton, useToast } from '../components/ui/kit';

/**
 * The firms on this deployment, for whoever runs it (`REALYTICA_OPERATORS`).
 *
 * Three things, each one form: add a firm with its first owner, put a person
 * in a firm with a role, and move a project from its firm to another. The
 * API answers anybody else 404, and the sidebar lists this page only for
 * those it would answer.
 */
export default function Operator() {
  const { data, error, loading, refresh } = useAsync(() => api.operatorFirms(), []);
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  const [firmName, setFirmName] = useState('');
  const [ownerEmail, setOwnerEmail] = useState('');

  const [personFirm, setPersonFirm] = useState('');
  const [personEmail, setPersonEmail] = useState('');
  const [personRole, setPersonRole] = useState<WorkspaceRole>('staff');
  const [personPhone, setPersonPhone] = useState('');

  const [moveProject, setMoveProject] = useState('');
  const [moveTo, setMoveTo] = useState('');

  const firms = data?.firms ?? [];
  const projects = firms.flatMap((firm) => firm.projectList.map((project) => ({ ...project, firmId: firm.id, firmName: firm.name })));

  async function run(fn: () => Promise<string>) {
    setBusy(true);
    try {
      const said = await fn();
      await refresh();
      // The switcher lists the signed-in person's firms; adding them to one changes it.
      reloadMe();
      toast(said, 'good');
    } catch (e) {
      toast(e instanceof Error ? e.message : 'That did not go through', 'critical');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <PageHeader eyebrow="This deployment" title="Firms" subtitle="Each firm sees only its own projects and people. A person may be in several, with a role in each." />

      {error ? <Callout tone="critical" title="Could not load the firms">{error}</Callout> : null}
      {loading && !data ? <Skeleton className="h-40 w-full" /> : null}

      {data ? (
        <Card>
          <CardHeader title="Firms" subtitle={`${firms.length} on this deployment`} />
          <CardBody className="divide-y divide-hairline p-0">
            {firms.map((firm) => (
              <div key={firm.id} className="px-4 py-3">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <p className="text-[14px] font-semibold text-ink">{firm.name}</p>
                  <p className="text-[12px] text-ink-muted">
                    {firm.people} {firm.people === 1 ? 'person' : 'people'} · {firm.projects} {firm.projects === 1 ? 'project' : 'projects'}
                  </p>
                </div>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {firm.members.map((member) => (
                    <Badge key={member.email} tone={member.signedIn ? 'neutral' : 'info'}>
                      {member.email} · {WORKSPACE_ROLE_LABEL[member.role]}
                      {member.signedIn ? '' : ' · invited'}
                    </Badge>
                  ))}
                </div>
                {firm.projectList.length ? (
                  <p className="mt-1.5 text-[12px] text-ink-secondary">{firm.projectList.map((p) => `${p.reference} ${p.name}`).join(' · ')}</p>
                ) : null}
              </div>
            ))}
          </CardBody>
        </Card>
      ) : null}

      <Card>
        <CardHeader title="Add a firm" subtitle="Its first owner gets in by signing in with that address. They may already be in another firm." />
        <CardBody>
          <div className="flex flex-wrap items-end gap-2">
            <Field label="Firm name" className="min-w-[14rem] flex-grow">
              <Input value={firmName} onChange={(e) => setFirmName(e.target.value)} placeholder="Sukruti Engineering" />
            </Field>
            <Field label="First owner's email" className="min-w-[16rem] flex-grow">
              <Input type="email" value={ownerEmail} onChange={(e) => setOwnerEmail(e.target.value)} placeholder="name@firm.in" />
            </Field>
            <Button
              icon={<Building2 size={14} />}
              disabled={busy || firmName.trim().length < 2 || !ownerEmail.trim()}
              onClick={() =>
                void run(async () => {
                  const made = await api.operatorAddFirm(firmName.trim(), ownerEmail.trim());
                  setFirmName('');
                  setOwnerEmail('');
                  return `Added ${made.firm.name}`;
                })
              }
            >
              Add firm
            </Button>
          </div>
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="Put a person in a firm" subtitle="Somebody new, or somebody already in another firm. Already in this one, their role there changes." />
        <CardBody>
          <div className="flex flex-wrap items-end gap-2">
            <Field label="Firm">
              <Select value={personFirm} onChange={(e) => setPersonFirm(e.target.value)} className="w-52">
                <option value="">Choose a firm</option>
                {firms.map((firm) => (
                  <option key={firm.id} value={firm.id}>{firm.name}</option>
                ))}
              </Select>
            </Field>
            <Field label="Email" className="min-w-[14rem] flex-grow">
              <Input type="email" value={personEmail} onChange={(e) => setPersonEmail(e.target.value)} placeholder="name@firm.in" />
            </Field>
            <Field label="Phone" hint="Optional. Left empty, their phone in another firm is carried over." className="w-48">
              <Input type="tel" value={personPhone} onChange={(e) => setPersonPhone(e.target.value)} placeholder="+91 98000 00000" />
            </Field>
            <Field label="Role" hint={WORKSPACE_ROLE_HINT[personRole]}>
              <Select value={personRole} onChange={(e) => setPersonRole(e.target.value as WorkspaceRole)} className="w-40">
                {WORKSPACE_ROLES.map((r) => (
                  <option key={r} value={r}>{WORKSPACE_ROLE_LABEL[r]}</option>
                ))}
              </Select>
            </Field>
            <Button
              icon={<UserPlus size={14} />}
              disabled={busy || !personFirm || !personEmail.trim()}
              onClick={() =>
                void run(async () => {
                  const done = await api.operatorAddPerson(personFirm, personEmail.trim(), personRole, personPhone);
                  setPersonEmail('');
                  setPersonPhone('');
                  return done.added ? `Added ${done.email}` : `${done.email} is now ${WORKSPACE_ROLE_LABEL[done.role]} there`;
                })
              }
            >
              Put in firm
            </Button>
          </div>
        </CardBody>
      </Card>

      <Card>
        <CardHeader
          title="Move a project to another firm"
          subtitle="Its collaborators' access goes with it. People on its team who are not in the new firm are kept on the team and named, for the new firm to invite."
        />
        <CardBody>
          <div className="flex flex-wrap items-end gap-2">
            <Field label="Project" className="min-w-[16rem] flex-grow">
              <Select value={moveProject} onChange={(e) => setMoveProject(e.target.value)}>
                <option value="">Choose a project</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>{p.reference} {p.name} · {p.firmName}</option>
                ))}
              </Select>
            </Field>
            <Field label="To firm">
              <Select value={moveTo} onChange={(e) => setMoveTo(e.target.value)} className="w-52">
                <option value="">Choose a firm</option>
                {firms
                  .filter((firm) => firm.id !== projects.find((p) => p.id === moveProject)?.firmId)
                  .map((firm) => (
                    <option key={firm.id} value={firm.id}>{firm.name}</option>
                  ))}
              </Select>
            </Field>
            <Button
              icon={<ArrowRightLeft size={14} />}
              disabled={busy || !moveProject || !moveTo}
              onClick={() =>
                void run(async () => {
                  const moved = await api.operatorMoveProject(moveProject, moveTo);
                  setMoveProject('');
                  setMoveTo('');
                  const flagged = moved.teamNotInFirm.length ? ` On its team but not in that firm: ${moved.teamNotInFirm.join(', ')}.` : '';
                  return `Moved ${moved.project.reference}.${flagged}`;
                })
              }
            >
              Move
            </Button>
          </div>
        </CardBody>
      </Card>
    </div>
  );
}
