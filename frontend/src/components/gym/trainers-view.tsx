import { CheckCircle2, Plus, UserPlus, X } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useMembers, usePtPackages, useTrainers } from "@/hooks/use-gym-data";
import { api } from "@/lib/api";
import { formatINR, formatPhone, monthLabel, ptSessionCommission, todayISO } from "@/lib/gym-rules";
import type { PaymentMode, PtClient, Trainer } from "@/lib/types";

import { FormDialog, type FormField, type FormValues } from "./form-dialog";
import { useGym } from "./gym-context";
import { MODES } from "./member-dialog";
import { MemberSearch } from "./member-search";
import { ActionButton, EmptyRow, Field, Initials, Segmented, Stat, StatusPill } from "./ui-bits";

const TRAINER_FIELDS: FormField[] = [
  { key: "name", label: "Name", kind: "text", wide: true },
  { key: "phone", label: "Phone (+91)", kind: "phone" },
  { key: "role", label: "Role", kind: "select", options: ["Head Trainer", "Personal Trainer", "Floor Trainer", "Front Desk"] },
];

const perSession = (c: PtClient) =>
  ptSessionCommission({ price: c.price, sessions: c.sessions_total, commission_pct: c.commission_pct });

export function TrainersView() {
  const { data: trainers, isError } = useTrainers();
  const { run, busy } = useGym();
  const [adding, setAdding] = useState(false);
  const [assignTo, setAssignTo] = useState<{ trainerId: number | null } | null>(null);
  const list = trainers ?? [];
  const clients = list.flatMap((t) => t.clients);
  const month = monthLabel(todayISO().slice(0, 7));

  if (isError) return <EmptyRow>Could not load trainers from the local engine.</EmptyRow>;

  const log = (t: Trainer, c: PtClient) =>
    run(`pt-${c.id}`, () => api.logPtSession(c.id), {
      loading: `Logging PT session for ${c.member_name}…`,
      success: (r) =>
        `Session logged — ${r.sessions_left} left for ${c.member_name}, ${formatINR(perSession(c))} to ${t.name}`,
    });

  const addTrainer = (v: FormValues) => {
    const name = (v["name"] ?? "").trim();
    return run(
      "trainer",
      () => api.createTrainer({ name, phone: v["phone"] ?? "", role: v["role"] ?? "Personal Trainer" }),
      { loading: "Adding trainer…", success: `${name} added to the team` },
    );
  };

  return (
    <div className="space-y-3">
      <div className="flex gap-3">
        <Stat label="Staff & Trainers" value={String(list.length)} hint="On the team" />
        <Stat
          label="PT Members"
          value={String(clients.filter((c) => c.sessions_left > 0).length)}
          hint="With sessions left"
        />
        <Stat
          label={`PT Sessions in ${month}`}
          value={String(list.reduce((t, x) => t + x.sessions_this_month, 0))}
          hint="Logged this month"
          testId="pt-sessions-month"
        />
        <Stat
          label={`Commission Payout for ${month}`}
          value={formatINR(list.reduce((t, x) => t + x.commission_this_month, 0))}
          hint="Worked out from logged sessions"
          tone="success"
          testId="pt-commission-month"
        />
      </div>

      <div className="flex items-center justify-end gap-2">
        <Button variant="outline" onClick={() => setAdding(true)}>
          <Plus /> Add Trainer
        </Button>
        <Button onClick={() => setAssignTo({ trainerId: null })}>
          <UserPlus /> Assign PT Member
        </Button>
      </div>

      <div className="grid grid-cols-2 items-start gap-3">
        {list.map((t) => (
          <section
            key={t.id}
            aria-label={t.name}
            className="rounded-xl border bg-card shadow-xs"
          >
            <header className="flex items-center gap-3 border-b px-5 py-3.5">
              <Initials name={t.name} className="size-10 text-sm" />
              <div className="min-w-0 flex-1">
                <h2 className="truncate text-sm font-semibold tracking-tight">{t.name}</h2>
                <p className="text-xs text-muted-foreground">
                  {t.role} · <span className="font-mono">{formatPhone(t.phone)}</span>
                </p>
              </div>
              <div className="text-right">
                <p className="text-lg leading-tight font-semibold text-success tabular-nums">
                  {formatINR(t.commission_this_month)}
                </p>
                <p className="text-xs text-muted-foreground tabular-nums">
                  {t.sessions_this_month} session(s) in {month}
                </p>
              </div>
            </header>
            {t.clients.length === 0 ? (
              <p className="px-5 py-6 text-center text-sm text-muted-foreground">
                No PT members assigned yet.
              </p>
            ) : (
              <ul className="divide-y">
                {t.clients.map((c) => {
                  const done = c.sessions_total - c.sessions_left;
                  return (
                    <li key={c.id} className="flex items-center gap-3 px-5 py-2.5">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium">{c.member_name}</p>
                        <p className="truncate text-xs text-muted-foreground">
                          {c.package_name} · {formatINR(perSession(c))} commission / session
                        </p>
                        <div className="mt-1.5 flex items-center gap-2">
                          <div className="h-1.5 w-32 overflow-hidden rounded-full bg-muted">
                            <div
                              className="h-full rounded-full bg-primary"
                              style={{ width: `${(done / c.sessions_total) * 100}%` }}
                            />
                          </div>
                          <p className="text-xs font-medium tabular-nums">
                            {done} of {c.sessions_total} done · {c.sessions_left} left
                          </p>
                        </div>
                      </div>
                      {c.sessions_left > 0 ? (
                        <ActionButton
                          size="sm"
                          variant="outline"
                          icon={<CheckCircle2 className="text-success" />}
                          loading={busy.has(`pt-${c.id}`)}
                          aria-label={`Log PT session for ${c.member_name}`}
                          onClick={() => log(t, c)}
                        >
                          Log PT Session
                        </ActionButton>
                      ) : (
                        <StatusPill tone="neutral">Package completed</StatusPill>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            <footer className="border-t px-5 py-2">
              <Button
                size="sm"
                variant="ghost"
                className="-ml-2 text-primary"
                aria-label={`Assign PT member to ${t.name}`}
                onClick={() => setAssignTo({ trainerId: t.id })}
              >
                <Plus /> Assign PT member
              </Button>
            </footer>
          </section>
        ))}
      </div>
      {trainers && list.length === 0 ? <EmptyRow>No trainers yet. Add your first one.</EmptyRow> : null}

      {adding ? (
        <FormDialog
          title="Add Trainer"
          description="Add a trainer or staff member to the directory."
          fields={TRAINER_FIELDS}
          initial={{ role: "Personal Trainer" }}
          submitLabel="Add Trainer"
          busyKey="trainer"
          onSubmit={addTrainer}
          onClose={() => setAdding(false)}
        />
      ) : null}
      {assignTo ? (
        <AssignDialog trainers={list} initialTrainerId={assignTo.trainerId} onClose={() => setAssignTo(null)} />
      ) : null}
    </div>
  );
}

function AssignDialog({
  trainers,
  initialTrainerId,
  onClose,
}: {
  trainers: Trainer[];
  initialTrainerId: number | null;
  onClose: () => void;
}) {
  const { run, busy } = useGym();
  const { data: members = [] } = useMembers();
  const { data: packages = [] } = usePtPackages();
  const [trainerId, setTrainerId] = useState(initialTrainerId ?? trainers[0]?.id ?? null);
  const [memberId, setMemberId] = useState<number | null>(null);
  const [packageId, setPackageId] = useState<number | null>(null);
  const [mode, setMode] = useState<PaymentMode>("UPI");
  const [tried, setTried] = useState(false);
  const member = members.find((m) => m.id === memberId);
  const pkg = packages.find((p) => p.id === packageId) ?? packages[0];
  const trainer = trainers.find((t) => t.id === trainerId);

  const save = async () => {
    setTried(true);
    if (!member || !pkg || !trainer) return;
    const saved = await run(
      "pt-assign",
      () => api.assignPt({ trainer_id: trainer.id, member_id: member.id, package_id: pkg.id, mode }),
      {
        loading: "Assigning PT package…",
        success: `${member.name} assigned to ${trainer.name} · ${formatINR(pkg.price)} billed`,
      },
    );
    if (saved) onClose();
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Assign PT Member</DialogTitle>
          <DialogDescription>
            Sell a PT package to a member and hand them to a trainer. The package is billed in full.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <Field label="Trainer" error={tried && !trainer ? "Add a trainer first" : undefined}>
            <Select
              value={trainerId === null ? "" : String(trainerId)}
              onValueChange={(v) => setTrainerId(Number(v))}
            >
              <SelectTrigger aria-label="Trainer" className="w-full">
                <SelectValue placeholder="Choose a trainer" />
              </SelectTrigger>
              <SelectContent>
                {trainers.map((t) => (
                  <SelectItem key={t.id} value={String(t.id)}>
                    {t.name} · {t.role}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          {member ? (
            <div className="flex items-center gap-3 rounded-lg border bg-muted/50 px-3 py-2">
              <Initials name={member.name} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{member.name}</p>
                <p className="font-mono text-xs text-muted-foreground">{formatPhone(member.phone)}</p>
              </div>
              <Button
                size="icon"
                variant="ghost"
                className="size-7"
                aria-label="Choose another member"
                onClick={() => setMemberId(null)}
              >
                <X />
              </Button>
            </div>
          ) : (
            <Field label="Member" error={tried ? "Select a member" : undefined}>
              <MemberSearch
                label="Select PT member"
                placeholder="Search name, phone or biometric ID"
                onPick={(m) => setMemberId(m.id)}
              />
            </Field>
          )}
          <Field
            label="PT Package"
            error={tried && !pkg ? "Add a PT package under Plans & PT Packages first" : undefined}
            hint={
              pkg
                ? `${pkg.sessions} sessions · trainer earns ${formatINR(ptSessionCommission(pkg))} per session`
                : undefined
            }
          >
            <Select value={pkg ? String(pkg.id) : ""} onValueChange={(v) => setPackageId(Number(v))}>
              <SelectTrigger aria-label="PT Package" className="w-full">
                <SelectValue placeholder="Choose a package" />
              </SelectTrigger>
              <SelectContent>
                {packages.map((p) => (
                  <SelectItem key={p.id} value={String(p.id)}>
                    {p.name} · {formatINR(p.price)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <div className="space-y-1.5">
            <p className="text-xs font-medium text-muted-foreground">Payment Mode</p>
            <Segmented label="Payment Mode" value={mode} options={MODES} onChange={setMode} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <ActionButton loading={busy.has("pt-assign")} onClick={save}>
            Assign &amp; Bill {pkg ? formatINR(pkg.price) : ""}
          </ActionButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
