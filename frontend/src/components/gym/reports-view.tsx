import { addMonths, format } from "date-fns";
import { Download } from "lucide-react";
import { useState } from "react";
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, Tooltip, XAxis, YAxis } from "recharts";

import { Button } from "@/components/ui/button";
import { ChartContainer, type ChartConfig } from "@/components/ui/chart";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useHashView, useMemberTrend, useMembers, useMonthlyReport } from "@/hooks/use-gym-data";
import {
  daysAway,
  formatDate,
  formatINR,
  formatPhone,
  memberStatus,
  monthLabel,
  netProfit,
  riskBucket,
  toCsv,
  todayISO,
  type RiskBucket,
} from "@/lib/gym-rules";
import { cn } from "@/lib/utils";

import { ExportExcelButton } from "./excel-actions";
import { useGym } from "./gym-context";
import { EmptyRow, Field, Panel, Segmented, Stat, StatusPill, ViewTabs, downloadCsv, type Tone } from "./ui-bits";

const TABS = [
  { id: "", label: "Revenue vs Expenses" },
  { id: "members", label: "Active vs Expired" },
  { id: "risk", label: "Retention & At-Risk" },
] as const;

const MONEY_CONFIG = {
  revenue: { label: "Revenue", color: "var(--chart-1)" },
  expenses: { label: "Expenses", color: "var(--chart-4)" },
} satisfies ChartConfig;
const TREND_CONFIG = {
  active: { label: "Active", color: "var(--chart-2)" },
  expired: { label: "Expired", color: "var(--chart-4)" },
} satisfies ChartConfig;

const TOOLTIP_STYLE = {
  background: "var(--popover)",
  border: "1px solid var(--border)",
  borderRadius: 8,
  fontSize: 12,
  color: "var(--popover-foreground)",
};

const BUCKETS = [
  { value: "7", label: "All over 7 days" },
  { value: "15", label: "Over 15 days" },
  { value: "30", label: "Over 30 days" },
] as const;
const BUCKET_PILL: Record<RiskBucket, { label: string; tone: Tone }> = {
  7: { label: "Inactive · 7+ days", tone: "warning" },
  15: { label: "High risk · 15+ days", tone: "danger" },
  30: { label: "Lost touch · 30+ days", tone: "danger" },
};

function ExportButton({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  return (
    <Button variant="outline" size="sm" disabled={disabled === true} onClick={onClick}>
      <Download /> Export CSV
    </Button>
  );
}

export function ReportsView() {
  const [, sub, setView] = useHashView();
  const tab = TABS.find((t) => t.id === sub)?.id ?? "";
  const thisMonth = todayISO().slice(0, 7);
  const [from, setFrom] = useState(() => format(addMonths(new Date(), -5), "yyyy-MM"));
  const [to, setTo] = useState(thisMonth);
  const rangeOk = from !== "" && to !== "" && from <= to;

  return (
    <div className="space-y-3">
      <div className="flex items-end justify-between gap-3">
        <ViewTabs label="Reports" tabs={TABS} value={tab} onChange={(id) => setView("reports", id)} />
        <div className="flex items-end gap-2">
          {tab === "risk" ? null : (
            <>
              <Field label="From month" htmlFor="r-from">
                <Input
                  id="r-from"
                  type="month"
                  className="h-9 w-40 bg-card"
                  max={to}
                  value={from}
                  onChange={(e) => setFrom(e.target.value)}
                />
              </Field>
              <Field label="To month" htmlFor="r-to">
                <Input
                  id="r-to"
                  type="month"
                  className="h-9 w-40 bg-card"
                  min={from}
                  max={thisMonth}
                  value={to}
                  onChange={(e) => setTo(e.target.value)}
                />
              </Field>
            </>
          )}
          <ExportExcelButton />
        </div>
      </div>
      {tab !== "risk" && !rangeOk ? (
        <EmptyRow>Pick a From month that is not after the To month.</EmptyRow>
      ) : null}
      {tab === "" && rangeOk ? <MoneyReport from={from} to={to} /> : null}
      {tab === "members" && rangeOk ? <TrendReport from={from} to={to} /> : null}
      {tab === "risk" ? <RiskReport /> : null}
    </div>
  );
}

function MoneyReport({ from, to }: { from: string; to: string }) {
  const { data, isError } = useMonthlyReport(from, to);
  const rows = data ?? [];
  const revenue = rows.reduce((t, r) => t + r.revenue, 0);
  const expenses = rows.reduce((t, r) => t + r.expenses, 0);
  const net = netProfit(revenue, expenses);
  if (isError) return <EmptyRow>Could not load this report from the local engine.</EmptyRow>;

  const exportCsv = () =>
    downloadCsv(
      toCsv(
        ["Month", "Revenue (INR)", "Expenses (INR)", "Net Profit (INR)"],
        rows.map((r) => [r.month, r.revenue, r.expenses, netProfit(r.revenue, r.expenses)]),
      ),
      `kasratdesk-revenue-vs-expenses-${from}-to-${to}.csv`,
    );

  return (
    <>
      <div className="flex gap-3">
        <Stat label="Revenue in Range" value={formatINR(revenue)} tone="success" testId="report-revenue" />
        <Stat label="Expenses in Range" value={formatINR(expenses)} tone="danger" testId="report-expenses" />
        <Stat label={net < 0 ? "Net Loss" : "Net Profit"} value={formatINR(net)} tone={net < 0 ? "danger" : "neutral"} />
      </div>
      <Panel
        title="Monthly Revenue vs Expenses"
        description="Revenue is money received from bills and counter sales."
        action={<ExportButton onClick={exportCsv} disabled={rows.length === 0} />}
      >
        <div className="p-4">
          <ChartContainer config={MONEY_CONFIG} className="aspect-auto h-72 w-full">
            <BarChart data={rows.map((r) => ({ ...r, label: monthLabel(r.month) }))} barGap={4}>
              <CartesianGrid vertical={false} />
              <XAxis dataKey="label" tickLine={false} axisLine={false} />
              <YAxis
                width={56}
                tickLine={false}
                axisLine={false}
                tickFormatter={(v: number) => (v >= 1000 ? `₹${v / 1000}k` : `₹${v}`)}
              />
              <Tooltip
                cursor={{ fill: "var(--muted)" }}
                contentStyle={TOOLTIP_STYLE}
                formatter={(v) => formatINR(Number(v))}
              />
              <Legend />
              <Bar dataKey="revenue" name="Revenue" fill="var(--color-revenue)" isAnimationActive={false} radius={[4, 4, 0, 0]} />
              <Bar dataKey="expenses" name="Expenses" fill="var(--color-expenses)" isAnimationActive={false} radius={[4, 4, 0, 0]} />
            </BarChart>
          </ChartContainer>
        </div>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="pl-5">Month</TableHead>
              <TableHead className="text-right">Revenue</TableHead>
              <TableHead className="text-right">Expenses</TableHead>
              <TableHead className="pr-5 text-right">Net Profit</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => {
              const rowNet = netProfit(r.revenue, r.expenses);
              return (
                <TableRow key={r.month}>
                  <TableCell className="py-2 pl-5 font-medium">{monthLabel(r.month)}</TableCell>
                  <TableCell className="py-2 text-right tabular-nums">{formatINR(r.revenue)}</TableCell>
                  <TableCell className="py-2 text-right tabular-nums">{formatINR(r.expenses)}</TableCell>
                  <TableCell
                    className={cn(
                      "py-2 pr-5 text-right font-semibold tabular-nums",
                      rowNet < 0 && "text-destructive",
                    )}
                  >
                    {formatINR(rowNet)}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
          <TableFooter>
            <TableRow>
              <TableCell className="pl-5 font-medium">Total</TableCell>
              <TableCell className="text-right tabular-nums">{formatINR(revenue)}</TableCell>
              <TableCell className="text-right tabular-nums">{formatINR(expenses)}</TableCell>
              <TableCell className="pr-5 text-right font-semibold tabular-nums">{formatINR(net)}</TableCell>
            </TableRow>
          </TableFooter>
        </Table>
      </Panel>
    </>
  );
}

function TrendReport({ from, to }: { from: string; to: string }) {
  const { data, isError } = useMemberTrend(from, to);
  const rows = data ?? [];
  const latest = rows.at(-1);
  if (isError) return <EmptyRow>Could not load this report from the local engine.</EmptyRow>;

  const exportCsv = () =>
    downloadCsv(
      toCsv(["Month", "Active Members", "Expired Members"], rows.map((r) => [r.month, r.active, r.expired])),
      `kasratdesk-active-vs-expired-${from}-to-${to}.csv`,
    );

  return (
    <>
      <div className="flex gap-3">
        <Stat label="Active at End of Range" value={latest ? String(latest.active) : "—"} tone="success" />
        <Stat label="Expired at End of Range" value={latest ? String(latest.expired) : "—"} tone="danger" />
        <Stat
          label="Change in Active Members"
          value={latest && rows[0] ? `${latest.active - rows[0].active >= 0 ? "+" : ""}${latest.active - rows[0].active}` : "—"}
          hint="First month to last month"
        />
      </div>
      <Panel
        title="Active vs Expired Members"
        description="Counted at the end of each month."
        action={<ExportButton onClick={exportCsv} disabled={rows.length === 0} />}
      >
        <div className="p-4">
          <ChartContainer config={TREND_CONFIG} className="aspect-auto h-72 w-full">
            <LineChart data={rows.map((r) => ({ ...r, label: monthLabel(r.month) }))}>
              <CartesianGrid vertical={false} />
              <XAxis dataKey="label" tickLine={false} axisLine={false} padding={{ left: 16, right: 16 }} />
              <YAxis width={36} tickLine={false} axisLine={false} allowDecimals={false} />
              <Tooltip contentStyle={TOOLTIP_STYLE} />
              <Legend />
              <Line type="monotone" dataKey="active" name="Active" stroke="var(--color-active)" strokeWidth={2.5} dot={{ r: 3 }} isAnimationActive={false} />
              <Line type="monotone" dataKey="expired" name="Expired" stroke="var(--color-expired)" strokeWidth={2.5} dot={{ r: 3 }} isAnimationActive={false} />
            </LineChart>
          </ChartContainer>
        </div>
      </Panel>
    </>
  );
}

function RiskReport() {
  const { data: members, isError } = useMembers();
  const { openDrawer } = useGym();
  const [min, setMin] = useState<"7" | "15" | "30">("7");
  const all = members ?? [];
  const paying = all.filter((m) => {
    const status = memberStatus(m);
    return status === "active" || status === "expiring";
  });
  const atRisk = paying
    .map((m) => ({ m, bucket: riskBucket(m), away: daysAway(m.last_visit) ?? 0 }))
    .filter((x): x is { m: (typeof all)[number]; bucket: RiskBucket; away: number } => x.bucket !== null)
    .sort((a, b) => b.away - a.away);
  const shown = atRisk.filter((x) => x.bucket >= Number(min));
  const count = (b: RiskBucket) => atRisk.filter((x) => x.bucket >= b).length;
  const retention = paying.length > 0 ? Math.round(((paying.length - atRisk.length) / paying.length) * 100) : 0;
  if (isError) return <EmptyRow>Could not load members from the local engine.</EmptyRow>;

  const exportCsv = () =>
    downloadCsv(
      toCsv(
        ["Member Name", "Phone", "Plan", "Expiry Date", "Last Visit", "Days Inactive", "Risk"],
        shown.map((x) => [
          x.m.name,
          x.m.phone,
          x.m.plan,
          formatDate(x.m.expiry_date),
          x.m.last_visit ?? "",
          x.away,
          BUCKET_PILL[x.bucket].label,
        ]),
      ),
      `kasratdesk-members-at-risk-${todayISO()}.csv`,
    );

  return (
    <>
      <div className="flex gap-3">
        <Stat
          label="Retention"
          value={members ? `${retention}%` : "—"}
          hint="Paying members who came in the last 7 days"
          tone="success"
          testId="retention"
        />
        <Stat label="Inactive over 7 days" value={String(count(7))} tone="warning" testId="risk-7" />
        <Stat label="Inactive over 15 days" value={String(count(15))} tone="danger" testId="risk-15" />
        <Stat label="Inactive over 30 days" value={String(count(30))} tone="danger" testId="risk-30" />
      </div>
      <Panel
        title="Members at Risk"
        description="Paying members who have stopped coming. Click a row to open the member."
        action={
          <div className="flex items-center gap-2">
            <Segmented label="Days inactive" value={min} options={BUCKETS} onChange={setMin} />
            <ExportButton onClick={exportCsv} disabled={shown.length === 0} />
          </div>
        }
      >
        {shown.length === 0 ? (
          <EmptyRow>No paying member has been away this long.</EmptyRow>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-5">Member</TableHead>
                <TableHead>Plan &amp; Expiry</TableHead>
                <TableHead>Last Visit</TableHead>
                <TableHead className="text-right">Days Inactive</TableHead>
                <TableHead className="pr-5">Risk</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map(({ m, bucket, away }) => (
                <TableRow key={m.id} className="cursor-pointer" onClick={() => openDrawer(m.id)}>
                  <TableCell className="py-2 pl-5">
                    <p className="font-medium">{m.name}</p>
                    <p className="font-mono text-xs text-muted-foreground">{formatPhone(m.phone)}</p>
                  </TableCell>
                  <TableCell className="py-2">
                    {m.plan} · {formatDate(m.expiry_date)}
                  </TableCell>
                  <TableCell className="py-2 whitespace-nowrap">
                    {m.last_visit ? formatDate(m.last_visit) : "—"}
                  </TableCell>
                  <TableCell className="py-2 text-right font-semibold tabular-nums">{away}</TableCell>
                  <TableCell className="py-2 pr-5">
                    <StatusPill tone={BUCKET_PILL[bucket].tone}>{BUCKET_PILL[bucket].label}</StatusPill>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Panel>
    </>
  );
}
