import { format } from "date-fns";
import { AlertTriangle, Check, DownloadCloud, IndianRupee, X } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  useDashboard,
  useDevices,
  useHashView,
  useMembers,
  useQueue,
  useRecentAttendance,
} from "@/hooks/use-gym-data";
import { api } from "@/lib/api";
import { checkinBadge, daysLabel, formatDate, formatPhone, punchResult } from "@/lib/gym-rules";
import { cn } from "@/lib/utils";

import { DeviceManager } from "./device-manager";
import { DeviceUsers } from "./device-users";
import { useGym } from "./gym-context";
import { LiveMonitor } from "./live-monitor";
import { MemberSearch } from "./member-search";
import { SyncQueue } from "./sync-queue";
import {
  ActionButton,
  EmptyRow,
  Initials,
  MemberStatusPill,
  Panel,
  StatusPill,
  ViewTabs,
} from "./ui-bits";

const DENIED_REASON = {
  expired: "Plan expired",
  frozen: "Membership is frozen",
  blocked: "Blocked on the biometric machine",
} as const;

const TABS = [
  { id: "", label: "Live Monitor & Check-in" },
  { id: "devices", label: "Devices" },
  { id: "users", label: "Device User Sync & Import" },
  { id: "queue", label: "Hardware Sync Queue" },
] as const;

export function AttendanceView() {
  const [, sub, setView] = useHashView();
  const { data: queue = [] } = useQueue();
  const tab = TABS.find((t) => t.id === sub)?.id ?? "";
  const waiting = queue.filter((q) => q.status !== "completed").length;
  return (
    <div className="space-y-3">
      <ViewTabs
        label="Attendance and biometric"
        tabs={TABS.map((t) => (t.id === "queue" ? { ...t, count: waiting } : t))}
        value={tab}
        onChange={(id) => setView("attendance", id)}
      />
      {tab === "" ? <LiveTab /> : null}
      {tab === "devices" ? <DeviceManager /> : null}
      {tab === "users" ? <DeviceUsers /> : null}
      {tab === "queue" ? <SyncQueue /> : null}
    </div>
  );
}

function LiveTab() {
  const { data: log = [], isError } = useRecentAttendance();
  const { data: members = [] } = useMembers();
  const { data: dashboard } = useDashboard();
  const { data: devices = [] } = useDevices();
  const { run, busy, openPayment, openDrawer } = useGym();
  const [pickedId, setPickedId] = useState<number | null>(null);
  const picked = members.find((m) => m.id === pickedId);
  const result = picked ? punchResult(picked) : null;
  const denied = result === "expired" || result === "frozen" || result === "blocked" ? result : null;
  const device = dashboard?.device;

  const markPresent = async () => {
    if (!picked) return;
    const saved = await run("manual-checkin", () => api.manualCheckin(picked.id), {
      loading: `Marking ${picked.name} present…`,
      success: `${picked.name} marked present`,
    });
    if (saved) setPickedId(null);
  };

  return (
    <div className="space-y-4">
      <LiveMonitor />
      <div className="grid grid-cols-[minmax(0,1fr)_320px] items-start gap-4">
      <div className="space-y-4">
        <Panel
          title="Manual Check-in"
          description="For members whose fingerprint did not scan"
        >
          <div className="space-y-3 p-4">
            <MemberSearch
              label="Find member to check in"
              placeholder="Search name, phone or biometric ID, then mark present"
              onPick={(m) => setPickedId(m.id)}
            />
            {picked ? (
              <div
                className={cn(
                  "flex items-center gap-3 rounded-lg border px-3 py-2.5",
                  denied ? "border-destructive/40 bg-destructive/5" : "bg-muted/50",
                )}
              >
                <Initials name={picked.name} />
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2 text-sm font-medium">
                    {picked.name} <MemberStatusPill member={picked} />
                  </p>
                  <p className="font-mono text-xs text-muted-foreground">
                    {formatPhone(picked.phone)} · {picked.plan} till {formatDate(picked.expiry_date)}
                  </p>
                  {denied ? (
                    <p role="alert" className="mt-1 flex items-center gap-1.5 text-xs font-semibold text-destructive">
                      <AlertTriangle className="size-3.5" />
                      {DENIED_REASON[denied]}
                      {denied === "expired" ? ` — ${daysLabel(picked.expiry_date)}` : ""}. Entry
                      should not be allowed.
                    </p>
                  ) : null}
                </div>
                {denied === "expired" ? (
                  <Button size="sm" onClick={() => openPayment(picked.id, "renewal")}>
                    <IndianRupee /> Collect Payment
                  </Button>
                ) : null}
                {denied === "frozen" ? (
                  <Button size="sm" variant="outline" onClick={() => openDrawer(picked.id)}>
                    Open Member
                  </Button>
                ) : null}
                <ActionButton
                  size="sm"
                  variant={denied ? "outline" : "default"}
                  icon={<Check />}
                  loading={busy.has("manual-checkin")}
                  onClick={markPresent}
                >
                  {denied ? "Mark Present Anyway" : "Mark Present"}
                </ActionButton>
                <Button
                  size="icon"
                  variant="ghost"
                  className="size-7"
                  aria-label="Clear selected member"
                  onClick={() => setPickedId(null)}
                >
                  <X />
                </Button>
              </div>
            ) : null}
          </div>
        </Panel>

        <Panel
          title="Today's Check-in Log"
          description={log ? `${log.length} punch(es) today` : "Loading…"}
        >
          {isError ? (
            <EmptyRow>Could not load today's punches from the local engine.</EmptyRow>
          ) : log && log.length === 0 ? (
            <EmptyRow>No punches yet today.</EmptyRow>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-5">Punch Time</TableHead>
                  <TableHead>Member</TableHead>
                  <TableHead>Bio ID</TableHead>
                  <TableHead>Device</TableHead>
                  <TableHead>Method</TableHead>
                  <TableHead className="pr-5">Plan Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(log ?? []).map((c) => {
                  const badge = checkinBadge(c);
                  return (
                    <TableRow key={c.id}>
                      <TableCell className="py-2 pl-5 font-mono text-xs">
                        {format(new Date(c.punch_time), "hh:mm a")}
                      </TableCell>
                      <TableCell className="py-2 font-medium">{c.member_name}</TableCell>
                      <TableCell className="py-2 font-mono text-xs">{c.biometric_uid}</TableCell>
                      <TableCell className="py-2 text-xs text-muted-foreground">{c.device_name}</TableCell>
                      <TableCell className="py-2">
                        <span className="rounded border bg-muted px-1.5 py-0.5 text-xs font-medium text-muted-foreground">
                          {c.method}
                        </span>
                      </TableCell>
                      <TableCell className="py-2 pr-5">
                        <StatusPill tone={badge.tone}>{badge.label}</StatusPill>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </Panel>
      </div>

      <Panel title="Devices" description="Pull the latest punches from each machine">
        <ul className="divide-y">
          {devices
            .filter((d) => d.connection === "lan")
            .map((d) => (
              <li key={d.id} className="flex items-center gap-2 px-4 py-2.5">
                <span
                  className={cn(
                    "size-2 shrink-0 rounded-full",
                    d.online === null ? "bg-muted-foreground" : d.online ? "bg-success" : "bg-destructive",
                  )}
                />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{d.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {d.online === null ? "Not checked" : d.online ? "Online" : "Offline"}
                  </p>
                </div>
                <ActionButton
                  size="sm"
                  variant="outline"
                  icon={<DownloadCloud />}
                  loading={busy.has(`dev-${d.id}-pull-logs`)}
                  aria-label={`Pull logs from ${d.name}`}
                  onClick={() =>
                    run(`dev-${d.id}-pull-logs`, () => api.pullDeviceLogs(d.id), {
                      loading: `Pulling punches from ${d.name}…`,
                      success: (r) => `${r.imported} new punch(es) pulled from ${d.name}`,
                    })
                  }
                >
                  Pull Logs
                </ActionButton>
              </li>
            ))}
        </ul>
        <dl className="space-y-2 border-t p-4 text-sm">
          <div className="flex justify-between gap-3">
            <dt className="text-muted-foreground">Templates backed up</dt>
            <dd data-testid="templates-backed-up" className="font-medium tabular-nums">
              {device ? `${device.templates_backed_up} of ${device.total_members}` : "—"}
            </dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-muted-foreground">Logs last pulled</dt>
            <dd className="font-medium">
              {device?.last_pull ? format(new Date(device.last_pull), "hh:mm a") : "—"}
            </dd>
          </div>
        </dl>
      </Panel>
      </div>
    </div>
  );
}
