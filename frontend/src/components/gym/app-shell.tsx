import { format } from "date-fns";
import {
  BarChart3,
  ClipboardList,
  Dumbbell,
  FileText,
  Fingerprint,
  IndianRupee,
  LayoutDashboard,
  Plus,
  RefreshCw,
  Settings as SettingsIcon,
  UserPlus,
  Users,
  Wallet,
  X,
  type LucideIcon,
} from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { useApiMode, useDevices, useHashView, type View } from "@/hooks/use-gym-data";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";

import { AttendanceView } from "./attendance-view";
import { BillingView } from "./billing-view";
import { DashboardView } from "./dashboard-view";
import { ExpensesView } from "./expenses-view";
import { GymProvider, useGym } from "./gym-context";
import { MemberSearch } from "./member-search";
import { LeadsView } from "./leads-view";
import { MembersView } from "./members-view";
import { PlansView } from "./plans-view";
import { ReportsView } from "./reports-view";
import { SettingsView } from "./settings-view";
import { TrainersView } from "./trainers-view";
import { ActionButton, LogoMark } from "./ui-bits";

interface NavItem {
  view: View;
  sub?: string;
  label: string;
  title: string;
  icon: LucideIcon;
}

const NAV: { group: string; items: NavItem[] }[] = [
  {
    group: "Overview",
    items: [
      { view: "dashboard", label: "Owner Dashboard", title: "Owner Dashboard", icon: LayoutDashboard },
    ],
  },
  {
    group: "Members",
    items: [
      { view: "members", label: "All Members", title: "All Members", icon: Users },
      {
        view: "attendance",
        label: "Attendance & Biometric",
        title: "Attendance & Biometric",
        icon: Fingerprint,
      },
      { view: "leads", label: "Leads CRM", title: "Leads CRM", icon: UserPlus },
    ],
  },
  {
    group: "Operations",
    items: [
      { view: "billing", label: "Billing & Dues", title: "Billing & Dues", icon: IndianRupee },
      { view: "billing", sub: "gst", label: "GST Invoices", title: "GST Invoices", icon: FileText },
      { view: "expenses", label: "Expenses", title: "Expenses", icon: Wallet },
    ],
  },
  {
    group: "Catalog & Staff",
    items: [
      { view: "plans", label: "Plans & PT Packages", title: "Plans & PT Packages", icon: ClipboardList },
      { view: "trainers", label: "Trainers & Commissions", title: "Trainers & Commissions", icon: Dumbbell },
    ],
  },
  {
    group: "System",
    items: [
      { view: "reports", label: "Reports & Export", title: "Reports & Export", icon: BarChart3 },
      {
        view: "settings",
        label: "Hardware & WhatsApp Settings",
        title: "Hardware & WhatsApp Settings",
        icon: SettingsIcon,
      },
    ],
  },
];
const ALL_ITEMS = NAV.flatMap((g) => g.items);

export function KasratDeskApp() {
  return (
    <GymProvider>
      <Shell />
    </GymProvider>
  );
}

function Shell() {
  const [view, sub, setView] = useHashView();
  const mode = useApiMode();
  const [stripDismissed, setStripDismissed] = useState(false);
  const current =
    ALL_ITEMS.find((i) => i.view === view && (i.sub ?? "") === sub) ??
    // A sub that is only a tab inside the screen (e.g. #/plans/pos) keeps the screen's item.
    ALL_ITEMS.find((i) => i.view === view && !i.sub);

  return (
    <div className="flex h-screen min-w-[1240px] flex-col overflow-hidden bg-background">
      {mode === "demo" && !stripDismissed ? (
        <div
          role="status"
          className="flex shrink-0 items-center justify-center gap-3 bg-primary px-4 py-1 text-xs font-medium text-primary-foreground"
        >
          <span>
            Demo Mode — Connect local Python engine on port 5000 for live eSSL/ZKTeco sync
          </span>
          <button
            type="button"
            aria-label="Dismiss demo mode strip"
            onClick={() => setStripDismissed(true)}
            className="cursor-pointer rounded p-0.5 hover:bg-primary-foreground/20"
          >
            <X className="size-3.5" />
          </button>
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1">
        <aside className="flex w-56 shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground">
          <div className="flex h-14 shrink-0 items-center gap-2.5 border-b border-sidebar-border px-4">
            <LogoMark className="size-7" />
            <div className="leading-tight">
              <p className="text-[15px] font-semibold tracking-tight text-foreground">KasratDesk</p>
              <p className="text-[10px] tracking-wider text-muted-foreground uppercase">
                Gym front desk
              </p>
            </div>
          </div>
          <nav aria-label="Main" className="flex-1 space-y-3 overflow-y-auto px-2.5 py-3">
            {NAV.map((group) => (
              <div key={group.group}>
                <p className="px-2.5 pb-1 text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">
                  {group.group}
                </p>
                <div className="space-y-0.5">
                  {group.items.map((item) => {
                    const active = item === current;
                    return (
                      <button
                        key={item.label}
                        type="button"
                        aria-current={active ? "page" : undefined}
                        onClick={() => setView(item.view, item.sub)}
                        className={cn(
                          "flex w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-[13px] font-medium transition-colors",
                          active
                            ? "bg-sidebar-accent text-sidebar-accent-foreground"
                            : "hover:bg-muted hover:text-foreground",
                        )}
                      >
                        <item.icon className="size-4 shrink-0" />
                        <span className="leading-tight">{item.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </nav>
          <div className="border-t border-sidebar-border px-4 py-3 text-xs">
            <p className="flex items-center gap-2 font-medium">
              <span
                className={cn(
                  "size-2 rounded-full",
                  mode === "live" ? "bg-success" : mode === "demo" ? "bg-warning" : "bg-border",
                )}
              />
              {mode === "live"
                ? "Local engine connected"
                : mode === "demo"
                  ? "Demo mode"
                  : "Connecting…"}
            </p>
            <p className="mt-0.5 font-mono text-muted-foreground">127.0.0.1:5000</p>
          </div>
        </aside>

        <div className="flex min-w-0 flex-1 flex-col">
          <TopBar />
          <main className="flex-1 overflow-y-auto p-5">
            <div className="mb-4 flex items-baseline gap-3">
              <h1 className="text-lg font-semibold tracking-tight">
                {current?.title ?? "Owner Dashboard"}
              </h1>
              <p className="text-xs text-muted-foreground">
                {format(new Date(), "EEEE, d MMM yyyy")}
              </p>
            </div>
            {view === "dashboard" ? <DashboardView /> : null}
            {view === "members" ? <MembersView /> : null}
            {view === "attendance" ? <AttendanceView /> : null}
            {view === "billing" ? <BillingView /> : null}
            {view === "settings" ? <SettingsView /> : null}
            {view === "leads" ? <LeadsView /> : null}
            {view === "expenses" ? <ExpensesView /> : null}
            {view === "plans" ? <PlansView /> : null}
            {view === "trainers" ? <TrainersView /> : null}
            {view === "reports" ? <ReportsView /> : null}
          </main>
        </div>
      </div>
    </div>
  );
}

function TopBar() {
  const { data: devices } = useDevices();
  const online = devices?.filter((d) => d.online).length ?? 0;
  const unchecked = devices?.filter((d) => d.online === null).length ?? 0;
  const deviceStatusClass = !devices
    ? "bg-muted text-muted-foreground ring-border"
    : online === devices.length && online > 0
      ? "bg-success/12 text-success ring-success/30"
      : online > 0
        ? "bg-warning/15 text-warning ring-warning/35"
        : unchecked > 0
          ? "bg-muted text-muted-foreground ring-border"
          : "bg-destructive/10 text-destructive ring-destructive/30";
  const deviceStatusLabel = !devices
    ? "Checking devices…"
    : devices.length === 0
      ? "No biometric device"
      : unchecked === devices.length
        ? `${devices.length} device${devices.length === 1 ? "" : "s"} not checked`
        : `${online} of ${devices.length} devices online${unchecked ? ` · ${unchecked} not checked` : ""}`;
  const { run, busy, openMember, openPayment, openEnquiry, openDrawer } = useGym();

  return (
    <header className="flex h-14 shrink-0 items-center gap-2 border-b bg-card px-5">
      <MemberSearch
        label="Search members"
        placeholder="Name, phone or bio ID"
        className="min-w-40 flex-1"
        onPick={(m) => openDrawer(m.id)}
      />
      <span
        data-testid="device-status"
        className={cn(
          "inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-xs font-semibold whitespace-nowrap ring-1 ring-inset",
          deviceStatusClass,
        )}
      >
        <span className="size-2 rounded-full bg-current" />
        {deviceStatusLabel}
      </span>
      <ActionButton
        size="sm"
        variant="outline"
        icon={<RefreshCw />}
        loading={busy.has("sync")}
        onClick={() =>
          run("sync", api.syncAll, {
            loading: "Syncing with the biometric machine…",
            success: (r) =>
              `Machine synced — ${r.blocked ?? 0} expired or frozen member(s) blocked`,
          })
        }
      >
        Sync &amp; Auto-Block
      </ActionButton>
      <span className="mx-1 h-6 w-px bg-border" />
      <Button size="sm" variant="outline" onClick={openEnquiry}>
        <Plus /> New Enquiry
      </Button>
      <Button size="sm" variant="outline" onClick={() => openMember()}>
        <Plus /> Add Member
      </Button>
      <Button size="sm" onClick={() => openPayment()}>
        <Plus /> Collect Payment
      </Button>
    </header>
  );
}
