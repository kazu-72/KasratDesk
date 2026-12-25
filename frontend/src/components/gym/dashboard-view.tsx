import { format } from "date-fns";
import {
  AlertTriangle,
  Fingerprint,
  IndianRupee,
  Lock,
  LockOpen,
  MessageCircle,
  ReceiptIndianRupee,
  TrendingDown,
  Users,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useDashboard, useHashView, useRecentAttendance } from "@/hooks/use-gym-data";
import { api } from "@/lib/api";
import {
  checkinBadge,
  daysLabel,
  daysLeft,
  formatDate,
  formatINR,
  formatPhone,
  memberStatus,
} from "@/lib/gym-rules";
import { cn } from "@/lib/utils";

import { ExportExcelButton } from "./excel-actions";
import { useGym } from "./gym-context";
import { ActionButton, EmptyRow, Initials, Panel, StatusPill, type Tone } from "./ui-bits";

const ACCENT: Record<Tone, string> = {
  success: "bg-success/12 text-success",
  warning: "bg-warning/15 text-warning",
  danger: "bg-destructive/10 text-destructive",
  neutral: "bg-accent text-primary",
};

const BAR: Record<Tone, string> = {
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-destructive",
  neutral: "bg-primary",
};

function Kpi({
  label,
  value,
  icon: Icon,
  tone,
  children,
}: {
  label: string;
  value: string;
  icon: LucideIcon;
  tone: Tone;
  children: ReactNode;
}) {
  return (
    <div className="rounded-xl border bg-card p-3.5 shadow-xs">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-medium text-muted-foreground">{label}</p>
        <span className={cn("grid size-7 shrink-0 place-items-center rounded-lg", ACCENT[tone])}>
          <Icon className="size-3.5" />
        </span>
      </div>
      <p className="mt-1 text-2xl font-semibold tracking-tight tabular-nums">{value}</p>
      <div className="mt-1 text-xs text-muted-foreground tabular-nums">{children}</div>
    </div>
  );
}

function AlertCard({
  tone,
  title,
  figure,
  detail,
  onOpen,
  action,
}: {
  tone: Tone;
  title: string;
  figure: string;
  detail: string;
  onOpen: () => void;
  action: ReactNode;
}) {
  return (
    <div className="relative flex items-center gap-3 rounded-xl border bg-card p-3.5 shadow-xs transition-colors hover:border-primary/40">
      <span className={cn("h-10 w-1 shrink-0 rounded-full", BAR[tone])} />
      <div className="min-w-0 flex-1">
        {/* The title button stretches over the whole card; the action sits above it. */}
        <button
          type="button"
          onClick={onOpen}
          className="cursor-pointer text-left text-sm font-semibold after:absolute after:inset-0 after:rounded-xl"
        >
          {title}
        </button>
        <p className="text-xs text-muted-foreground">
          <span className="text-base font-semibold text-foreground tabular-nums">{figure}</span>{" "}
          {detail}
        </p>
      </div>
      <div className="relative z-10">{action}</div>
    </div>
  );
}

export function DashboardView() {
  const { data, isError } = useDashboard();
  const { data: recentAttendance = [] } = useRecentAttendance();
  const [, , setView] = useHashView();
  const { openPayment, remind, toggleBlock, run, busy } = useGym();

  if (isError) return <EmptyRow>Could not load the dashboard from the local engine.</EmptyRow>;
  const d = data;
  const dash = "—";

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <ExportExcelButton />
      </div>
      <div className="grid grid-cols-5 gap-3">
        <Kpi
          label="Collected Today"
          value={d ? formatINR(d.collected_today.amount) : dash}
          icon={IndianRupee}
          tone="success"
        >
          {d ? (
            <>
              {d.collected_today.count} txn · Cash {formatINR(d.collected_today.cash)} · UPI{" "}
              {formatINR(d.collected_today.upi)}
            </>
          ) : (
            dash
          )}
        </Kpi>
        <Kpi
          label="Dues Outstanding"
          value={d ? formatINR(d.dues.amount) : dash}
          icon={ReceiptIndianRupee}
          tone="warning"
        >
          {d ? `${d.dues.members} member(s) owe money` : dash}
        </Kpi>
        <Kpi
          label="Revenue at Risk"
          value={d ? formatINR(d.revenue_at_risk.amount) : dash}
          icon={TrendingDown}
          tone="danger"
        >
          {d ? `${d.revenue_at_risk.members} expiring or expired plan(s)` : dash}
        </Kpi>
        <Kpi
          label="Check-ins Today"
          value={d ? String(d.checkins_today.biometric + d.checkins_today.manual) : dash}
          icon={Fingerprint}
          tone="neutral"
        >
          {d ? `${d.checkins_today.biometric} biometric · ${d.checkins_today.manual} manual` : dash}
        </Kpi>
        <Kpi
          label="Active Members"
          value={d ? String(d.members.active + d.members.expiring) : dash}
          icon={Users}
          tone="neutral"
        >
          {d ? (
            <span className="flex flex-wrap gap-x-2">
              <span className="text-success">{d.members.active} active</span>
              <span className="text-warning">{d.members.expiring} expiring</span>
              <span>{d.members.frozen} frozen</span>
              <span className="text-destructive">{d.members.expired} expired</span>
            </span>
          ) : (
            dash
          )}
        </Kpi>
      </div>

      <div className="grid grid-cols-3 gap-3">
        <AlertCard
          tone="warning"
          title="Renewals Due"
          figure={d ? String(d.renewals_due) : dash}
          detail="expiring within 5 days or expired"
          onOpen={() => setView("members", "expiring")}
          action={
            <ActionButton
              size="sm"
              variant="outline"
              icon={<MessageCircle className="text-success" />}
              loading={busy.has("wa-all")}
              disabled={!d || d.renewals_due === 0}
              onClick={() =>
                run("wa-all", api.remindAllRenewals, {
                  loading: "Sending renewal reminders on WhatsApp…",
                  success: (r) => `Renewal reminder sent to ${r.sent} member(s)`,
                })
              }
            >
              Send WhatsApp All
            </ActionButton>
          }
        />
        <AlertCard
          tone="danger"
          title="Pending Dues"
          figure={d ? formatINR(d.dues.amount) : dash}
          detail={d ? `from ${d.dues.members} member(s)` : ""}
          onOpen={() => setView("billing", "dues")}
          action={
            <ActionButton size="sm" icon={<IndianRupee />} onClick={() => setView("billing", "dues")}>
              Collect Now
            </ActionButton>
          }
        />
        <AlertCard
          tone="neutral"
          title="Members at Risk"
          figure={d ? String(d.at_risk.inactive + d.at_risk.high_risk) : dash}
          detail={
            d ? `${d.at_risk.inactive} inactive > 7 days · ${d.at_risk.high_risk} high risk > 15 days` : ""
          }
          onOpen={() => setView("members", "risk")}
          action={
            <ActionButton
              size="sm"
              variant="outline"
              icon={<AlertTriangle />}
              onClick={() => setView("members", "risk")}
            >
              Follow Up
            </ActionButton>
          }
        />
      </div>

      <div className="grid grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] items-start gap-4">
        <Panel
          title="Expiring Soon & Pending Dues"
          description="Collect, remind or block in one click"
        >
          {d && d.attention.length === 0 ? (
            <EmptyRow>No renewals or dues need attention right now.</EmptyRow>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-5">Member</TableHead>
                  <TableHead>Plan &amp; Expiry</TableHead>
                  <TableHead className="text-right">Pending Due</TableHead>
                  <TableHead className="pr-5 text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(d?.attention ?? []).map((m) => {
                  const status = memberStatus(m);
                  const lapsing = status === "expiring" || status === "expired";
                  return (
                    <TableRow key={m.id}>
                      <TableCell className="py-2 pl-5">
                        <p className="font-medium whitespace-nowrap">{m.name}</p>
                        <p className="font-mono text-xs whitespace-nowrap text-muted-foreground">
                          {formatPhone(m.phone)}
                        </p>
                      </TableCell>
                      <TableCell className="py-2">
                        <p className="whitespace-nowrap">
                          {m.plan} · {formatDate(m.expiry_date)}
                        </p>
                        <p
                          className={cn(
                            "text-xs font-semibold whitespace-nowrap",
                            daysLeft(m.expiry_date) < 0
                              ? "text-destructive"
                              : lapsing
                                ? "text-warning"
                                : "text-muted-foreground",
                          )}
                        >
                          {status === "frozen" ? "Frozen" : daysLabel(m.expiry_date)}
                        </p>
                      </TableCell>
                      <TableCell
                        className={cn(
                          "py-2 text-right font-semibold tabular-nums",
                          m.pending_due > 0 ? "text-destructive" : "text-muted-foreground",
                        )}
                      >
                        {m.pending_due > 0 ? formatINR(m.pending_due) : "—"}
                      </TableCell>
                      <TableCell className="py-2 pr-5">
                        <div className="flex justify-end gap-1.5">
                          <ActionButton
                            size="sm"
                            icon={<IndianRupee />}
                            aria-label={`Collect payment from ${m.name}`}
                            onClick={() => openPayment(m.id)}
                          >
                            Collect
                          </ActionButton>
                          <ActionButton
                            size="icon"
                            variant="outline"
                            className="size-8"
                            icon={<MessageCircle className="text-success" />}
                            loading={busy.has(`wa-${m.id}`)}
                            aria-label={`WhatsApp reminder to ${m.name}`}
                            title="WhatsApp Reminder"
                            onClick={() => remind(m, lapsing ? "renewal" : "due")}
                          />
                          <ActionButton
                            size="icon"
                            variant="outline"
                            className="size-8"
                            icon={m.access_blocked ? <LockOpen /> : <Lock />}
                            loading={busy.has(`block-${m.id}`)}
                            aria-label={`${m.access_blocked ? "Unblock" : "Block"} ${m.name}`}
                            title={m.access_blocked ? "Unblock on biometric" : "Block on biometric"}
                            onClick={() => toggleBlock(m)}
                          />
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </Panel>

        <Panel
          title="Live Biometric Check-in Feed"
          action={
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-success">
              <span className="size-2 rounded-full bg-success" />
              Live
            </span>
          }
        >
          {recentAttendance.length === 0 ? (
            <EmptyRow>No punches yet today.</EmptyRow>
          ) : (
            <ul className="divide-y">
              {recentAttendance.slice(0, 10).map((c) => {
                const badge = checkinBadge(c);
                return (
                  <li key={c.id} className="flex items-center gap-2.5 px-4 py-2">
                    <Initials name={c.member_name} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{c.member_name}</p>
                      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                        <span className="rounded border bg-muted px-1.5 py-px font-medium">
                          {c.method}
                        </span>
                        <span className="font-mono">{format(new Date(c.punch_time), "hh:mm a")}</span>
                      </p>
                    </div>
                    <StatusPill tone={badge.tone}>{badge.label}</StatusPill>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>
      </div>
    </div>
  );
}
