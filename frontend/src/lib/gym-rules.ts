import { addDays, addMonths, differenceInCalendarDays, format, parseISO } from "date-fns";

import type {
  Bill,
  Checkin,
  CheckinResult,
  DeviceConnection,
  DeviceRole,
  Expense,
  ExpenseCategory,
  FingerSlot,
  GstRate,
  Lead,
  LeadSource,
  LeadStage,
  LivePunch,
  Member,
  MonthlyPoint,
  PlanInput,
  Product,
  ProductCategory,
  PtPackageInput,
  Sale,
} from "./types";

/** Plans a fresh install starts with; the owner edits them under Plans & PT Packages. */
export const DEFAULT_PLANS: PlanInput[] = [
  { name: "Monthly", duration_days: 30, price: 1500, gst_rate: 0 },
  { name: "Quarterly", duration_days: 90, price: 4000, gst_rate: 0 },
  { name: "Half-Yearly", duration_days: 180, price: 7500, gst_rate: 18 },
  { name: "Yearly", duration_days: 365, price: 13000, gst_rate: 18 },
];

export const LEAD_STAGES = ["New", "Follow-up", "Trial", "Joined", "Lost"] as const satisfies
  readonly LeadStage[];
export const LEAD_SOURCES = ["Walk-in", "Instagram", "Referral", "Google", "WhatsApp"] as const satisfies
  readonly LeadSource[];
export const EXPENSE_CATEGORIES = [
  "Rent",
  "Staff Salaries",
  "Electricity",
  "Equipment Maintenance",
  "Misc",
] as const satisfies readonly ExpenseCategory[];
export const PRODUCT_CATEGORIES = ["Supplement", "Shaker", "Merchandise"] as const satisfies
  readonly ProductCategory[];

/** Members expiring within this many days count as "Expiring". */
export const EXPIRING_SOON_DAYS = 5;
/** No visit for more than this many days = inactive / high risk. */
export const INACTIVE_DAYS = 7;
export const HIGH_RISK_DAYS = 15;

export const toISODate = (d: Date) => format(d, "yyyy-MM-dd");
export const todayISO = () => toISODate(new Date());
export const addDaysISO = (iso: string, days: number) => toISODate(addDays(parseISO(iso), days));
export const addMonthsISO = (iso: string, months: number) => toISODate(addMonths(parseISO(iso), months));

/** A renewal extends from the current expiry, or from the payment date if already lapsed. */
export function renewalExpiry(currentExpiry: string | null, paymentDate: string, days: number) {
  const base = currentExpiry && currentExpiry > paymentDate ? currentExpiry : paymentDate;
  return addDaysISO(base, days);
}

export function daysLeft(expiry: string | null, today: string = todayISO()) {
  if (!expiry) return Number.POSITIVE_INFINITY;
  return differenceInCalendarDays(parseISO(expiry), parseISO(today));
}

type StatusFields = Pick<Member, "expiry_date" | "access_blocked" | "frozen">;

/** What the biometric machine should answer for a punch right now. */
export function punchResult(m: StatusFields, today: string = todayISO()): CheckinResult {
  const d = daysLeft(m.expiry_date, today);
  if (m.frozen) return "frozen";
  if (d < 0) return "expired";
  if (m.access_blocked) return "blocked";
  return d <= EXPIRING_SOON_DAYS ? "expiring" : "active";
}

export type MemberStatus = "active" | "expiring" | "frozen" | "expired";

export function memberStatus(m: StatusFields, today: string = todayISO()): MemberStatus {
  const r = punchResult(m, today);
  return r === "blocked" ? "expired" : r;
}

export type RiskLevel = "none" | "inactive" | "high";

/** Paying members who stopped coming: more than 7 days = inactive, more than 15 = high risk. */
export function riskLevel(
  m: StatusFields & Pick<Member, "last_visit">,
  today: string = todayISO(),
): RiskLevel {
  const status = memberStatus(m, today);
  if (status === "frozen" || status === "expired" || !m.last_visit) return "none";
  const away = differenceInCalendarDays(parseISO(today), parseISO(m.last_visit));
  if (away > HIGH_RISK_DAYS) return "high";
  return away > INACTIVE_DAYS ? "inactive" : "none";
}

export function daysLabel(expiry: string | null, today: string = todayISO()) {
  if (!expiry) return "No Expiry";
  const d = daysLeft(expiry, today);
  if (d === 0) return "Expires today";
  if (d > 0) return `${d} day${d === 1 ? "" : "s"} left`;
  return `${-d} day${d === -1 ? "" : "s"} overdue`;
}

export function checkinBadge(c: Pick<Checkin, "result" | "days_left" | "method">): {
  label: string;
  tone: "success" | "warning" | "danger";
} {
  const manual = c.method === "Manual";
  switch (c.result) {
    case "active":
      return { label: "Active", tone: "success" };
    case "expiring":
      return {
        label: c.days_left === 0 ? "Expires today" : `Expiring in ${c.days_left}d`,
        tone: "warning",
      };
    case "expired":
      return { label: manual ? "Expired · Manual entry" : "Denied - Expired", tone: "danger" };
    case "frozen":
      return { label: manual ? "Frozen · Manual entry" : "Denied - Frozen", tone: "danger" };
    case "blocked":
      return { label: manual ? "Blocked · Manual entry" : "Denied - Blocked", tone: "danger" };
  }
}

/** GST is added on top of the plan price and split equally into CGST and SGST. */
export function gstBreakup(subtotal: number, rate: GstRate) {
  const half = Math.round((subtotal * rate) / 200);
  return { cgst: half, sgst: half, total: subtotal + half * 2 };
}

export const remainingDue = (total: number, paid: number) => Math.max(0, total - paid);

/** Freezing pauses the plan: on unfreeze the expiry moves out by the days spent frozen. */
export function unfreezeExpiry(expiry: string | null, frozenOn: string, today: string = todayISO()) {
  if (!expiry) return null;
  const paused = Math.max(0, differenceInCalendarDays(parseISO(today), parseISO(frozenOn)));
  return toISODate(addDays(parseISO(expiry), paused));
}

/** Invoice numbers restart each Indian financial year (1 April – 31 March). */
export function invoiceNumber(seq: number, dateISO: string) {
  const d = parseISO(dateISO);
  const start = d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1;
  const yy = (y: number) => String(y % 100).padStart(2, "0");
  return `KD/${yy(start)}-${yy(start + 1)}/${String(seq).padStart(4, "0")}`;
}

export function fillTemplate(template: string, vars: Record<string, string>) {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => vars[key] ?? match);
}

const inr = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 0,
});
export const formatINR = (n: number) => inr.format(n);
export const formatDate = (iso: string | null) => (iso ? format(parseISO(iso), "d MMM yyyy") : "No Expiry");
export const formatPhone = (p: string) =>
  p.length === 10 ? `+91 ${p.slice(0, 5)} ${p.slice(5)}` : `+91 ${p}`;
export const initials = (name: string) =>
  name
    .split(" ")
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join("");

export function matchesMember(m: Pick<Member, "name" | "phone" | "biometric_uid">, query: string) {
  const q = query.trim().toLowerCase();
  if (!q) return false;
  const digits = q.replace(/\D/g, "");
  return (
    m.name.toLowerCase().includes(q) ||
    (digits.length > 0 && m.phone.includes(digits.replace(/^91(?=\d{10}$)/, ""))) ||
    String(m.biometric_uid) === q
  );
}

export function toCsv(header: string[], rows: (string | number)[][]) {
  const esc = (v: string | number) => `"${String(v).replaceAll('"', '""')}"`;
  return [header.join(","), ...rows.map((r) => r.map(esc).join(","))].join("\r\n");
}

export function billsToCsv(bills: Bill[]) {
  return toCsv(
    [
      "Invoice No",
      "Date",
      "Member Name",
      "Type",
      "Plan",
      "Subtotal (INR)",
      "CGST",
      "SGST",
      "Total",
      "Paid",
      "Balance Due",
      "Mode",
      "Reference",
    ],
    bills.map((b) => [
      b.invoice_no,
      b.date,
      b.member_name,
      b.kind,
      b.plan,
      b.subtotal,
      b.cgst,
      b.sgst,
      b.total,
      b.paid,
      b.balance,
      b.mode,
      b.reference,
    ]),
  );
}

/** Lead funnel: a follow-up counts for today once its date has arrived and the lead is still open. */
export function leadFunnel(
  leads: Pick<Lead, "stage" | "follow_up_date">[],
  today: string = todayISO(),
) {
  const open = (l: Pick<Lead, "stage">) => l.stage !== "Joined" && l.stage !== "Lost";
  return {
    enquiries: leads.length,
    followups_today: leads.filter(
      (l) => open(l) && l.follow_up_date !== null && l.follow_up_date <= today,
    ).length,
    trials: leads.filter((l) => l.stage === "Trial").length,
    converted: leads.filter((l) => l.stage === "Joined").length,
  };
}

export type ExpenseStatus = "Paid" | "Part-Paid" | "Unpaid";
export function expenseStatus(e: Pick<Expense, "amount" | "paid">): ExpenseStatus {
  if (e.paid >= e.amount) return "Paid";
  return e.paid > 0 ? "Part-Paid" : "Unpaid";
}

export const netProfit = (collections: number, expenses: number) => collections - expenses;

export const isLowStock = (p: Pick<Product, "stock" | "low_stock_at">) => p.stock <= p.low_stock_at;

/** A trainer earns their commission % of one session's share of the package price. */
export function ptSessionCommission(p: Pick<PtPackageInput, "price" | "sessions" | "commission_pct">) {
  return p.sessions > 0 ? Math.round(((p.price / p.sessions) * p.commission_pct) / 100) : 0;
}

export function daysAway(lastVisit: string | null, today: string = todayISO()) {
  return lastVisit ? differenceInCalendarDays(parseISO(today), parseISO(lastVisit)) : null;
}

export type RiskBucket = 7 | 15 | 30;
/** Paying members by days since the last visit: more than 7, more than 15, more than 30. */
export function riskBucket(
  m: StatusFields & Pick<Member, "last_visit">,
  today: string = todayISO(),
): RiskBucket | null {
  const status = memberStatus(m, today);
  const away = daysAway(m.last_visit, today);
  if (status === "frozen" || status === "expired" || away === null) return null;
  if (away > 30) return 30;
  if (away > HIGH_RISK_DAYS) return 15;
  return away > INACTIVE_DAYS ? 7 : null;
}

/** Calendar months ("yyyy-MM") from one month to another, both included. */
export function monthsBetween(from: string, to: string) {
  const months: string[] = [];
  if (!/^\d{4}-\d{2}$/.test(from) || !/^\d{4}-\d{2}$/.test(to)) return months;
  let cursor = parseISO(`${from}-01`);
  // Capped so a mistyped year cannot build thousands of columns.
  while (format(cursor, "yyyy-MM") <= to && months.length < 36) {
    months.push(format(cursor, "yyyy-MM"));
    cursor = addMonths(cursor, 1);
  }
  return months;
}
export const monthLabel = (month: string) => format(parseISO(`${month}-01`), "MMM yy");

/** Money received (bills + counter sales) and expense bills dated in one calendar month. */
export function monthlyPoint(
  month: string,
  bills: Pick<Bill, "date" | "paid">[],
  sales: Pick<Sale, "sold_at" | "total">[],
  expenses: Pick<Expense, "date" | "amount">[],
): MonthlyPoint {
  const inMonth = (iso: string) => iso.startsWith(month);
  return {
    month,
    revenue:
      bills.filter((b) => inMonth(b.date)).reduce((t, b) => t + b.paid, 0) +
      sales.filter((s) => inMonth(toISODate(new Date(s.sold_at)))).reduce((t, s) => t + s.total, 0),
    expenses: expenses.filter((e) => inMonth(e.date)).reduce((t, e) => t + e.amount, 0),
  };
}

export const FINGER_SLOTS = ["Right Index", "Right Thumb", "Left Index", "Left Thumb"] as const satisfies
  readonly FingerSlot[];
export const DEVICE_ROLES = [
  "Entry & Access Control",
  "Attendance Only",
  "Enrollment Only",
] as const satisfies readonly DeviceRole[];
export const CONNECTION_LABEL: Record<DeviceConnection, string> = {
  lan: "LAN / Wi-Fi Terminal (eSSL / ZKTeco / BioMax / Realtime)",
  usb: "USB Desktop Scanner (Mantra / SecuGen / ZK4500)",
};
export const DEVICE_OFFLINE_REASON =
  "Queued — the device was powered off or disconnected. It will run when the device is back online.";

export const isIpv4 = (v: string) =>
  /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/.test(v);

export const usagePercent = (used: number, capacity: number) =>
  capacity > 0 ? Math.min(100, Math.round((used / capacity) * 100)) : 0;

/** The big front-desk banner for a punch, and whether staff should be alerted aloud. */
export function punchVerdict(p: Pick<LivePunch, "result" | "days_left" | "pending_due" | "method">): {
  tone: "success" | "warning" | "danger";
  title: string;
  detail: string;
  alert: boolean;
} {
  const days = (n: number) => `${n} day${n === 1 ? "" : "s"}`;
  if (p.result === "active" || p.result === "expiring") {
    const validity =
      p.result === "active"
        ? `Active (${days(p.days_left)} left)`
        : p.days_left === 0
          ? "Expires today"
          : `Expiring in ${days(p.days_left)}`;
    const due = p.pending_due > 0 ? `Pending Due: ${formatINR(p.pending_due)}` : "";
    if (p.result === "active" && !due) {
      return { tone: "success", title: "ACCESS GRANTED", detail: validity, alert: false };
    }
    return {
      tone: "warning",
      title: "WARNING",
      detail: [validity, due].filter(Boolean).join(" | "),
      alert: p.pending_due > 0,
    };
  }
  const why = { expired: "Membership Expired", frozen: "Membership Frozen", blocked: "Blocked on Device" }[
    p.result
  ];
  // Staff let the member in by hand, so the door was not refused.
  if (p.method === "Manual") return { tone: "warning", title: "MANUAL ENTRY", detail: why, alert: true };
  return { tone: "danger", title: "ACCESS DENIED", detail: why, alert: true };
}

/** Software and machine disagree: who must be blocked or unblocked on the device. */
export function deviceMismatch(
  m: StatusFields,
  enabledOnDevice: boolean,
  today: string = todayISO(),
): "block" | "unblock" | null {
  const r = punchResult(m, today);
  const allowed = r === "active" || r === "expiring";
  if (!allowed && enabledOnDevice) return "block";
  return allowed && !enabledOnDevice ? "unblock" : null;
}
