import { describe, expect, it } from "vitest";

import {
  checkinBadge,
  deviceMismatch,
  daysLabel,
  daysLeft,
  expenseStatus,
  formatDate,
  formatINR,
  gstBreakup,
  invoiceNumber,
  isLowStock,
  leadFunnel,
  memberStatus,
  monthlyPoint,
  monthsBetween,
  netProfit,
  ptSessionCommission,
  punchVerdict,
  punchResult,
  remainingDue,
  renewalExpiry,
  riskBucket,
  riskLevel,
  unfreezeExpiry,
} from "@/lib/gym-rules";

const today = "2026-12-15";
const m = (expiry_date: string | null, over: { access_blocked?: boolean; frozen?: boolean } = {}) => ({
  expiry_date,
  access_blocked: false,
  frozen: false,
  ...over,
});

describe("gym rules", () => {
  it("treats members expiring in 5 days or fewer as expiring", () => {
    expect(memberStatus(m("2026-12-21"), today)).toBe("active");
    expect(memberStatus(m("2026-12-20"), today)).toBe("expiring");
    expect(memberStatus(m("2026-12-15"), today)).toBe("expiring");
    expect(memberStatus(m("2026-12-14"), today)).toBe("expired");
  });

  it("keeps open-ended memberships active and labels their validity clearly", () => {
    expect(memberStatus(m(null), today)).toBe("active");
    expect(punchResult(m(null), today)).toBe("active");
    expect(daysLeft(null, today)).toBe(Number.POSITIVE_INFINITY);
    expect(daysLabel(null, today)).toBe("No Expiry");
    expect(formatDate(null)).toBe("No Expiry");
  });

  it("groups blocked members with expired, and frozen members on their own", () => {
    expect(memberStatus(m("2027-03-01", { access_blocked: true }), today)).toBe("expired");
    expect(memberStatus(m("2027-03-01", { access_blocked: true, frozen: true }), today)).toBe(
      "frozen",
    );
  });

  it("labels the check-in feed the way the front desk reads it", () => {
    const badge = (expiry: string, over = {}) => {
      const member = m(expiry, over);
      return checkinBadge({
        method: "Fingerprint",
        result: punchResult(member, today),
        days_left: 2,
      }).label;
    };
    expect(badge("2027-03-01")).toBe("Active");
    expect(badge("2026-12-17")).toBe("Expiring in 2d");
    expect(badge("2026-12-01")).toBe("Denied - Expired");
    expect(badge("2027-03-01", { frozen: true })).toBe("Denied - Frozen");
  });

  it("flags inactive members after 7 days away and high risk after 15", () => {
    const visit = (last_visit: string) => ({ ...m("2027-03-01"), last_visit });
    expect(riskLevel(visit("2026-12-08"), today)).toBe("none");
    expect(riskLevel(visit("2026-12-07"), today)).toBe("inactive");
    expect(riskLevel(visit("2026-11-30"), today)).toBe("inactive");
    expect(riskLevel(visit("2026-11-29"), today)).toBe("high");
    expect(riskLevel({ ...m("2026-12-01"), last_visit: "2026-11-01" }, today)).toBe("none");
  });

  it("adds 18% GST on top, split equally into CGST and SGST", () => {
    expect(gstBreakup(1500, 18)).toEqual({ cgst: 135, sgst: 135, total: 1770 });
    expect(gstBreakup(1500, 0)).toEqual({ cgst: 0, sgst: 0, total: 1500 });
  });

  it("works out the remaining due on a part payment", () => {
    expect(remainingDue(4000, 2500)).toBe(1500);
    expect(remainingDue(4000, 4000)).toBe(0);
  });

  it("extends a renewal from the current expiry, or from the payment date once lapsed", () => {
    expect(renewalExpiry("2026-12-20", "2026-12-15", 90)).toBe("2027-03-20");
    expect(renewalExpiry("2026-12-01", "2026-12-15", 30)).toBe("2027-01-14");
  });

  it("gives the frozen days back when a membership is unfrozen", () => {
    expect(unfreezeExpiry("2027-01-10", "2026-12-05", today)).toBe("2027-01-20");
  });

  it("numbers invoices by Indian financial year", () => {
    expect(invoiceNumber(7, "2026-12-15")).toBe("KD/26-27/0007");
    expect(invoiceNumber(12, "2027-03-31")).toBe("KD/26-27/0012");
    expect(invoiceNumber(1, "2027-04-01")).toBe("KD/27-28/0001");
  });

  it("formats amounts as Indian Rupees", () => {
    expect(formatINR(150000)).toBe("₹1,50,000");
  });

  it("counts the lead funnel, with follow-ups due today or overdue on open leads only", () => {
    const lead = (stage: "New" | "Follow-up" | "Trial" | "Joined" | "Lost", follow_up_date: string | null) => ({
      stage,
      follow_up_date,
    });
    expect(
      leadFunnel(
        [
          lead("New", "2026-12-15"),
          lead("Follow-up", "2026-12-14"),
          lead("Follow-up", "2026-12-16"),
          lead("Trial", null),
          lead("Joined", "2026-12-15"),
          lead("Lost", "2026-12-10"),
        ],
        today,
      ),
    ).toEqual({ enquiries: 6, followups_today: 2, trials: 1, converted: 1 });
  });

  it("marks an expense Paid only when fully paid", () => {
    expect(expenseStatus({ amount: 9000, paid: 9000 })).toBe("Paid");
    expect(expenseStatus({ amount: 9000, paid: 5000 })).toBe("Part-Paid");
    expect(expenseStatus({ amount: 9000, paid: 0 })).toBe("Unpaid");
  });

  it("works out net profit as the month's collections minus its expenses", () => {
    const point = monthlyPoint(
      "2026-12",
      [
        { date: "2026-12-03", paid: 4000 },
        { date: "2026-11-30", paid: 1500 },
      ],
      [{ sold_at: "2026-12-10T10:00:00", total: 500 }],
      [
        { date: "2026-12-01", amount: 3000 },
        { date: "2027-01-01", amount: 3000 },
      ],
    );
    expect(point).toEqual({ month: "2026-12", revenue: 4500, expenses: 3000 });
    expect(netProfit(point.revenue, point.expenses)).toBe(1500);
  });

  it("flags a product as low stock at or below its alert level", () => {
    expect(isLowStock({ stock: 4, low_stock_at: 3 })).toBe(false);
    expect(isLowStock({ stock: 3, low_stock_at: 3 })).toBe(true);
  });

  it("pays the trainer their commission % of each PT session's share of the package", () => {
    expect(ptSessionCommission({ price: 6000, sessions: 12, commission_pct: 40 })).toBe(200);
    expect(ptSessionCommission({ price: 10800, sessions: 24, commission_pct: 40 })).toBe(180);
  });

  it("buckets members at risk by more than 7, 15 and 30 days inactive", () => {
    const visit = (last_visit: string) => ({ ...m("2027-03-01"), last_visit });
    expect(riskBucket(visit("2026-12-08"), today)).toBeNull();
    expect(riskBucket(visit("2026-12-07"), today)).toBe(7);
    expect(riskBucket(visit("2026-11-29"), today)).toBe(15);
    expect(riskBucket(visit("2026-11-15"), today)).toBe(15);
    expect(riskBucket(visit("2026-11-14"), today)).toBe(30);
  });

  it("lists every month of a report range, both ends included", () => {
    expect(monthsBetween("2026-11", "2027-01")).toEqual(["2026-11", "2026-12", "2027-01"]);
    expect(monthsBetween("2027-01", "2026-11")).toEqual([]);
  });

  it("words the front-desk punch banner as granted, warning or denied", () => {
    const punch = (
      result: "active" | "expiring" | "expired" | "frozen",
      days_left: number,
      pending_due = 0,
    ) => {
      const v = punchVerdict({ result, days_left, pending_due, method: "Fingerprint" });
      return `${v.title} — ${v.detail}`;
    };
    expect(punch("active", 24)).toBe("ACCESS GRANTED — Active (24 days left)");
    expect(punch("expiring", 2, 500)).toBe("WARNING — Expiring in 2 days | Pending Due: ₹500");
    expect(punch("expired", -3)).toBe("ACCESS DENIED — Membership Expired");
    expect(punch("frozen", 40)).toBe("ACCESS DENIED — Membership Frozen");
  });

  it("alerts the front desk aloud only for denied or overdue members", () => {
    const alert = (result: "active" | "expiring" | "expired", pending_due: number) =>
      punchVerdict({ result, days_left: 10, pending_due, method: "Fingerprint" }).alert;
    expect(alert("active", 0)).toBe(false);
    expect(alert("expiring", 0)).toBe(false);
    expect(alert("active", 500)).toBe(true);
    expect(alert("expired", 0)).toBe(true);
  });

  it("spots members the machine still lets in after they expired, and the reverse", () => {
    expect(deviceMismatch(m("2026-12-01"), true, today)).toBe("block");
    expect(deviceMismatch(m("2027-03-01", { frozen: true }), true, today)).toBe("block");
    expect(deviceMismatch(m("2027-03-01"), false, today)).toBe("unblock");
    expect(deviceMismatch(m("2027-03-01"), true, today)).toBe(null);
    expect(deviceMismatch(m("2026-12-01"), false, today)).toBe(null);
  });
});
