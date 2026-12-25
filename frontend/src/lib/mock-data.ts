// In-memory demo data used when the local Python engine is unreachable.
// Built lazily (never at module scope) so dates are relative to "today".
import { addDays, endOfMonth, parseISO } from "date-fns";

import {
  DEFAULT_PLANS,
  DEVICE_OFFLINE_REASON,
  addDaysISO,
  daysLeft,
  gstBreakup,
  invoiceNumber,
  memberStatus,
  monthlyPoint,
  monthsBetween,
  ptSessionCommission,
  punchResult,
  riskLevel,
  toISODate,
  todayISO,
} from "./gym-rules";
import type {
  Bill,
  BillKind,
  BioDevice,
  Checkin,
  CheckinMethod,
  CounterMode,
  Dashboard,
  DeviceUser,
  Expense,
  ExpenseCategory,
  GstRate,
  Lead,
  LeadSource,
  LeadStage,
  Member,
  MonthlyPoint,
  PaymentMode,
  Plan,
  Product,
  ProductCategory,
  QueueCommand,
  QueueCommandKind,
  PtClient,
  PtPackage,
  Sale,
  Settings,
  Trainer,
  TrainerInput,
  TrendPoint,
} from "./types";

export interface PtSessionLog {
  id: number;
  client_id: number;
  trainer_id: number;
  date: string;
  commission: number;
}

export interface MockDb {
  members: Member[];
  bills: Bill[];
  checkins: Checkin[];
  leads: Lead[];
  plans: Plan[];
  ptPackages: PtPackage[];
  products: Product[];
  sales: Sale[];
  expenses: Expense[];
  trainers: (TrainerInput & { id: number })[];
  ptClients: PtClient[];
  ptSessions: PtSessionLog[];
  devices: BioDevice[];
  /** Users enrolled on the machines that match no member in the software. */
  strayDeviceUsers: DeviceUser[];
  queue: QueueCommand[];
  /** Which demo case "Simulate Punch" plays next. */
  simCursor: number;
  settings: Settings;
  nextId: number;
  nextInvoice: number;
  lastPull: string | null;
}

type Seed = [
  name: string,
  phone: string,
  uid: number,
  months: number,
  /** Days until expiry, or "new" for someone who joined today. */
  expiryOffset: number | "new",
  due: number,
  backedUp: boolean,
  /** Days since the last visit; null = never came. */
  lastVisit: number | null,
  mode: PaymentMode,
  /** Days since the membership was frozen. */
  frozenDaysAgo?: number,
];

const SEED: Seed[] = [
  ["Demo User 1", "0000000001", 101, 3, "new", 0, true, 0, "UPI"],
  ["Demo User 2", "0000000002", 102, 1, 2, 0, true, 0, "Cash"],
  ["Demo User 3", "0000000003", 103, 1, -6, 0, true, 8, "UPI"],
  ["Demo User 4", "0000000004", 104, 6, 4, 2500, true, 1, "UPI"],
  ["Demo User 5", "0000000005", 105, 12, 212, 0, true, 0, "Card"],
  ["Demo User 6", "0000000006", 106, 1, -1, 500, false, 2, "Cash"],
  ["Demo User 7", "0000000007", 107, 3, 48, 1000, true, 9, "UPI"],
  ["Demo User 8", "0000000008", 108, 1, 5, 0, false, 0, "UPI"],
  ["Demo User 9", "0000000009", 109, 3, -14, 0, true, 16, "Cash"],
  ["Demo User 10", "0000000010", 110, 1, "new", 0, false, 0, "Cash"],
  ["Demo User 11", "0000000011", 111, 12, 301, 0, true, 7, "UPI", 6],
  ["Demo User 12", "0000000012", 112, 1, 0, 0, true, 0, "UPI"],
  ["Demo User 13", "0000000013", 113, 6, -30, 1500, true, 34, "Card"],
  ["Demo User 14", "0000000014", 114, 1, 19, 0, true, 18, "UPI"],
  ["Demo User 15", "0000000015", 115, 3, 61, 0, false, 11, "Cash"],
  ["Demo User 16", "0000000016", 116, 6, "new", 0, true, 0, "UPI"],
  ["Demo User 17", "0000000017", 117, 12, 95, 0, true, 13, "Card", 12],
  ["Demo User 18", "0000000018", 118, 3, 22, 2000, true, 3, "UPI"],
];

export const DEFAULT_SETTINGS: Settings = {
  gym_name: "Kasrat Fitness Club",
  gym_address: "",
  gym_phone: "",
  gstin: "",
  auto_block_time: "06:00",
  auto_block_enabled: true,
  biometric_auto_sync_enabled: false,
  whatsapp_mode: "free",
  wa_phone_number_id: "",
  wa_access_token: "",
  tpl_renewal:
    "Hi {name}, your {gym_name} membership expires on {expiry_date}. Please renew at the front desk to keep your fingerprint access active. Thank you!",
  tpl_due:
    "Hi {name}, a balance of {due_amount} is pending on your {gym_name} membership. Please clear it at the front desk or by UPI. Thank you!",
  tpl_receipt:
    "Hi {name}, we received {amount} at {gym_name}. Invoice {invoice_no}. Balance due: {due_amount}. Thank you!",
};

export interface NewBill {
  kind: BillKind;
  plan: string;
  plan_id?: number | null;
  plan_mode?: "plan" | "custom";
  subtotal: number;
  gst_rate: GstRate;
  paid: number;
  mode: PaymentMode;
  reference: string;
  date: string;
  /** Overrides total − paid (a due settlement shows the member's remaining due). */
  balance?: number;
}

export function addBill(db: MockDb, m: Member, f: NewBill): Bill {
  const { cgst, sgst, total } = gstBreakup(f.subtotal, f.gst_rate);
  const paid = Math.min(f.paid, total);
  const bill: Bill = {
    id: db.nextId++,
    invoice_no: invoiceNumber(db.nextInvoice++, f.date),
    member_id: m.id,
    member_name: m.name,
    member_phone: m.phone,
    kind: f.kind,
    plan: f.plan,
    ...(f.plan_id === undefined ? {} : { plan_id: f.plan_id }),
    ...(f.plan_mode === undefined ? {} : { plan_mode: f.plan_mode }),
    date: f.date,
    subtotal: f.subtotal,
    gst_rate: f.gst_rate,
    cgst,
    sgst,
    total,
    paid,
    balance: f.balance ?? total - paid,
    mode: f.mode,
    reference: f.reference,
    receipt_status: "Sent",
  };
  db.bills.unshift(bill);
  return bill;
}

export const primaryDevice = (db: MockDb) => db.devices.find((d) => d.connection === "lan");

/** One queue entry per door terminal: done at once when it is online, waiting when it is not. */
export function queueCommand(
  db: MockDb,
  command: QueueCommandKind,
  memberName: string,
  devices: BioDevice[] = db.devices.filter((d) => d.connection === "lan" && d.role !== "Enrollment Only"),
  memberId?: number,
) {
  let waiting = 0;
  for (const dev of devices) {
    if (!dev.online) waiting++;
    db.queue.unshift({
      id: db.nextId++,
      created_at: new Date().toISOString(),
      command,
      member_name: memberName,
      ...(memberId === undefined ? {} : { member_id: memberId }),
      device_id: dev.id,
      device_name: dev.name,
      status: dev.online ? "completed" : "pending",
      reason: dev.online ? "" : DEVICE_OFFLINE_REASON,
      attempts: 1,
    });
  }
  return { done: devices.length - waiting, waiting };
}

export function addCheckin(
  db: MockDb,
  m: Member,
  method: CheckinMethod,
  at: Date,
  deviceName: string = method === "Manual" ? "Front Desk" : (primaryDevice(db)?.name ?? "Biometric machine"),
): Checkin {
  const day = toISODate(at);
  const checkin: Checkin = {
    id: db.nextId++,
    member_id: m.id,
    member_name: m.name,
    biometric_uid: m.biometric_uid,
    punch_time: at.toISOString(),
    device_name: deviceName,
    method,
    result: punchResult(m, day),
    days_left: daysLeft(m.expiry_date, day),
  };
  db.checkins.push(checkin);
  db.checkins.sort((a, b) => b.punch_time.localeCompare(a.punch_time));
  return checkin;
}

export function addSale(db: MockDb, product: Product, qty: number, mode: CounterMode, at: Date): Sale {
  const sale: Sale = {
    id: db.nextId++,
    sold_at: at.toISOString(),
    product_id: product.id,
    product_name: product.name,
    qty,
    total: product.price * qty,
    mode,
  };
  product.stock -= qty;
  db.sales.unshift(sale);
  return sale;
}

export function logPtSession(db: MockDb, client: PtClient, date: string) {
  client.sessions_left -= 1;
  db.ptSessions.push({
    id: db.nextId++,
    client_id: client.id,
    trainer_id: client.trainer_id,
    date,
    commission: ptSessionCommission({
      price: client.price,
      sessions: client.sessions_total,
      commission_pct: client.commission_pct,
    }),
  });
}

export function trainerSummaries(db: MockDb): Trainer[] {
  const month = todayISO().slice(0, 7);
  return db.trainers.map((t) => {
    const logged = db.ptSessions.filter((s) => s.trainer_id === t.id && s.date.startsWith(month));
    return {
      ...t,
      clients: db.ptClients.filter((c) => c.trainer_id === t.id),
      sessions_this_month: logged.length,
      commission_this_month: logged.reduce((sum, s) => sum + s.commission, 0),
    };
  });
}

export function monthlyReport(db: MockDb, from: string, to: string): MonthlyPoint[] {
  return monthsBetween(from, to).map((m) => monthlyPoint(m, db.bills, db.sales, db.expenses));
}

/** Members whose plan was running, or had run out, at the end of each month. */
export function memberTrend(db: MockDb, from: string, to: string): TrendPoint[] {
  const today = todayISO();
  return monthsBetween(from, to).map((month) => {
    const monthEnd = toISODate(endOfMonth(parseISO(`${month}-01`)));
    const ref = monthEnd < today ? monthEnd : today;
    const joined = db.members.filter((m) => m.start_date <= ref);
    const active = joined.filter((m) => !m.expiry_date || m.expiry_date >= ref).length;
    return { month, active, expired: joined.length - active };
  });
}

const MONTHS_TO_DAYS: Record<number, number> = { 1: 30, 3: 90, 6: 180, 12: 365 };

type LeadSeed = [
  name: string,
  phone: string,
  interest: string,
  note: string,
  source: LeadSource,
  stage: LeadStage,
  /** Days from today to the follow-up; null = none planned. */
  followUp: number | null,
  createdDaysAgo: number,
];
const LEAD_SEED: LeadSeed[] = [
  ["Demo User 19", "0000000019", "Quarterly", "Wants a morning batch, visiting on Saturday", "Walk-in", "New", 2, 1],
  ["Demo User 20", "0000000020", "Monthly", "Asked about student discount", "Instagram", "New", 0, 0],
  ["Demo User 21", "0000000021", "Personal Training", "Post-pregnancy fitness, prefers a female trainer", "Referral", "Follow-up", 0, 4],
  ["Demo User 22", "0000000022", "Half-Yearly", "Comparing with another gym nearby", "Google", "Follow-up", -1, 6],
  ["Demo User 23", "0000000023", "Quarterly", "Trial booked for tomorrow 7 am", "WhatsApp", "Trial", 1, 3],
  ["Demo User 24", "0000000024", "Yearly", "Did a trial on Monday, liked the floor", "Walk-in", "Trial", 0, 5],
  ["Demo User 16", "0000000016", "Half-Yearly", "Joined after trial", "Referral", "Joined", null, 12],
  ["Demo User 26", "0000000026", "Monthly", "Moved to another city", "Instagram", "Lost", null, 15],
];

type ProductSeed = [string, ProductCategory, price: number, stock: number, lowAt: number];
const PRODUCT_SEED: ProductSeed[] = [
  ["Whey Protein 1 kg", "Supplement", 2400, 8, 3],
  ["Creatine 250 g", "Supplement", 900, 2, 3],
  ["Protein Bar", "Supplement", 120, 30, 10],
  ["Shaker Bottle 700 ml", "Shaker", 250, 14, 5],
  ["Gym T-Shirt", "Merchandise", 499, 4, 5],
  ["Lifting Straps", "Merchandise", 350, 6, 3],
];

function seedExpenses(db: MockDb, now: Date) {
  const add = (
    monthsAgo: number,
    day: number,
    category: ExpenseCategory,
    description: string,
    amount: number,
    recurring: boolean,
    paid = amount,
  ) => {
    const d = new Date(now.getFullYear(), now.getMonth() - monthsAgo, day);
    // Nothing in the demo is dated in the future.
    const date = d > now ? now : d;
    db.expenses.push({
      id: db.nextId++,
      date: toISODate(date),
      category,
      description,
      amount,
      paid,
      recurring,
      mode: category === "Misc" ? "Cash" : "UPI",
    });
  };
  for (let back = 5; back >= 0; back--) {
    add(back, 1, "Rent", "Hall rent — Shree Complex", 8000, true);
    add(back, 5, "Staff Salaries", "Trainer and helper salaries", 6000, true, back === 0 ? 3500 : 6000);
    add(back, 10, "Electricity", "MSEDCL electricity bill", 2400 + ((back * 370) % 900), true);
    add(back, 14, "Misc", "Cleaning supplies and drinking water", 650, false);
  }
  add(4, 18, "Equipment Maintenance", "Treadmill belt service", 1800, false);
  add(1, 22, "Equipment Maintenance", "Dumbbell rack re-welding", 1200, false);
  add(0, 9, "Equipment Maintenance", "Cable crossover pulley replacement", 3500, false, 1500);
  db.expenses.sort((a, b) => b.date.localeCompare(a.date));
}

function seedTrainers(db: MockDb, now: Date) {
  db.ptPackages = [
    { id: db.nextId++, name: "PT · 12 Sessions", sessions: 12, price: 6000, commission_pct: 40 },
    { id: db.nextId++, name: "PT · 24 Sessions", sessions: 24, price: 10800, commission_pct: 40 },
    { id: db.nextId++, name: "Couple PT · 12 Sessions", sessions: 12, price: 9000, commission_pct: 35 },
  ];
  const trainer = (name: string, phone: string, role: string) => {
    const t = { id: db.nextId++, name, phone, role };
    db.trainers.push(t);
    return t;
  };
  const amit = trainer("Demo User 27", "0000000027", "Head Trainer");
  const sneha = trainer("Demo User 28", "0000000028", "Personal Trainer");
  trainer("Demo User 29", "0000000029", "Floor Trainer");

  const assign = (trainerId: number, uid: number, pkgIndex: number, done: number) => {
    const m = db.members.find((x) => x.biometric_uid === uid);
    const pkg = db.ptPackages[pkgIndex];
    if (!m || !pkg) return;
    const client: PtClient = {
      id: db.nextId++,
      trainer_id: trainerId,
      member_id: m.id,
      member_name: m.name,
      package_name: pkg.name,
      sessions_total: pkg.sessions,
      sessions_left: pkg.sessions,
      price: pkg.price,
      commission_pct: pkg.commission_pct,
      start_date: toISODate(addDays(now, -done * 2 - 1)),
    };
    db.ptClients.push(client);
    // One session every other day, the latest one yesterday.
    for (let i = done - 1; i >= 0; i--) logPtSession(db, client, toISODate(addDays(now, -(i * 2 + 1))));
  };
  assign(amit.id, 105, 1, 9);
  assign(amit.id, 118, 0, 8);
  assign(sneha.id, 104, 0, 11);
  assign(sneha.id, 116, 0, 0);
}

export function createMockDb(): MockDb {
  const today = todayISO();
  const now = new Date();
  const db: MockDb = {
    members: [],
    bills: [],
    checkins: [],
    leads: [],
    plans: [],
    ptPackages: [],
    products: [],
    sales: [],
    expenses: [],
    trainers: [],
    ptClients: [],
    ptSessions: [],
    devices: [],
    strayDeviceUsers: [
      { uid: 201, name: "Suresh Patil", fingerprints: 2, enabled: true },
      { uid: 202, name: "", fingerprints: 1, enabled: true },
      { uid: 9001, name: "ADMIN STAFF", fingerprints: 1, enabled: true },
    ],
    queue: [],
    simCursor: 0,
    settings: { ...DEFAULT_SETTINGS },
    nextId: 1,
    nextInvoice: 1,
    lastPull: new Date(now.getTime() - 14 * 60_000).toISOString(),
  };

  db.plans = DEFAULT_PLANS.map((p) => ({ id: db.nextId++, ...p }));
  db.devices = [
    {
      id: db.nextId++,
      name: "Main Entry Gate - eSSL X990",
      location: "Ground floor entrance",
      connection: "lan",
      role: "Entry & Access Control",
      ip: "192.168.1.201",
      port: 4370,
      comm_key: 0,
      has_relay: true,
      online: true,
      firmware: "Ver 6.60 Apr 2023",
      storage: {
        users: 184,
        users_capacity: 3000,
        fingerprints: 420,
        fingerprints_capacity: 3000,
        logs: 12450,
        logs_capacity: 100000,
      },
      last_seen: now.toISOString(),
    },
    {
      id: db.nextId++,
      name: "Exit Turnstile - ZKTeco K40",
      location: "Ground floor exit",
      connection: "lan",
      role: "Entry & Access Control",
      ip: "192.168.1.202",
      port: 4370,
      comm_key: 0,
      has_relay: true,
      online: false,
      firmware: "Ver 6.60 Sep 2021",
      storage: {
        users: 181,
        users_capacity: 1000,
        fingerprints: 402,
        fingerprints_capacity: 1000,
        logs: 46800,
        logs_capacity: 50000,
      },
      last_seen: new Date(now.getTime() - 3 * 3_600_000).toISOString(),
    },
    {
      id: db.nextId++,
      name: "Front Desk USB Scanner",
      location: "Reception desk",
      connection: "usb",
      role: "Enrollment Only",
      ip: "",
      port: 4370,
      comm_key: 0,
      has_relay: false,
      online: true,
      firmware: "ZK4500 SDK 5.3",
      storage: null,
      last_seen: now.toISOString(),
    },
  ];

  const firstBills: { m: Member; bill: NewBill }[] = [];
  SEED.forEach(([name, phone, uid, months, offset, due, backedUp, lastVisit, mode, frozenAgo]) => {
    const days = MONTHS_TO_DAYS[months] ?? 30;
    const plan = db.plans.find((p) => p.duration_days === days);
    if (!plan) return;
    const expiry = offset === "new" ? addDaysISO(today, days) : toISODate(addDays(now, offset));
    // Some members have renewed before, so reports have a few months of history.
    const earlier = Math.min(uid % 4, Math.floor(200 / days));
    const frozen = frozenAgo !== undefined;
    const m: Member = {
      id: db.nextId++,
      name,
      phone,
      biometric_uid: uid,
      plan: plan.name,
      plan_id: plan.id,
      plan_price: plan.price,
      start_date: addDaysISO(expiry, -days * (earlier + 1)),
      expiry_date: expiry,
      pending_due: due,
      frozen,
      frozen_on: frozen ? toISODate(addDays(now, -frozenAgo)) : null,
      fingerprint_backed_up: backedUp,
      finger_slot: uid % 5 === 0 ? "Right Thumb" : "Right Index",
      rfid_card: uid % 3 === 0 ? `00${uid}4471` : "",
      backup_pin: uid % 6 === 0 ? String(1000 + uid * 7) : "",
      access_blocked: frozen || (offset !== "new" && offset < -3),
      last_visit: lastVisit === null ? null : toISODate(addDays(now, -lastVisit)),
    };
    db.members.push(m);
    const total = gstBreakup(plan.price, plan.gst_rate).total;
    for (let back = earlier; back >= 0; back--) {
      firstBills.push({
        m,
        bill: {
          kind: back === earlier ? "New Membership" : "Renewal",
          plan: plan.name,
          subtotal: plan.price,
          gst_rate: plan.gst_rate,
          paid: back === 0 ? total - due : total,
          mode,
          reference: mode === "UPI" ? `UPI${uid}${months}482${back}` : "",
          date: addDaysISO(expiry, -days * (back + 1)),
        },
      });
    }

    // A few past visits per member, ending on the last visit day.
    if (lastVisit !== null && lastVisit > 0) {
      for (const back of [0, 1, 3, 5]) {
        const at = addDays(now, -(lastVisit + back));
        at.setHours(6 + (uid % 4), (uid * 7) % 60, 0, 0);
        db.checkins.push({
          id: db.nextId++,
          member_id: m.id,
          member_name: name,
          biometric_uid: uid,
          punch_time: at.toISOString(),
          device_name: "Main Entry Gate - eSSL X990",
          method: "Fingerprint",
          result: "active",
          days_left: 30,
        });
      }
    }
  });

  firstBills.sort((a, b) => a.bill.date.localeCompare(b.bill.date));
  for (const { m, bill } of firstBills) addBill(db, m, bill);

  // Today's punches: everyone who came today, plus two refused at the door.
  const byUid = (uid: number) => db.members.find((m) => m.biometric_uid === uid);
  const todaysPunches: [uid: number, method: CheckinMethod][] = [
    [101, "Fingerprint"],
    [105, "Fingerprint"],
    [103, "Fingerprint"],
    [108, "Manual"],
    [102, "Fingerprint"],
    [116, "Fingerprint"],
    [111, "Fingerprint"],
    [112, "Fingerprint"],
    [110, "Manual"],
  ];
  todaysPunches.forEach(([uid, method], i) => {
    const m = byUid(uid);
    if (m) addCheckin(db, m, method, new Date(now.getTime() - (i * 11 + 3) * 60_000));
  });

  for (const [name, phone, interest, note, source, stage, followUp, createdAgo] of LEAD_SEED) {
    db.leads.push({
      id: db.nextId++,
      name,
      phone,
      interest,
      note,
      source,
      stage,
      follow_up_date: followUp === null ? null : toISODate(addDays(now, followUp)),
      created_at: new Date(now.getTime() - (createdAgo * 24 + 2) * 3_600_000).toISOString(),
    });
  }

  db.products = PRODUCT_SEED.map(([name, category, price, stock, low_stock_at]) => ({
    id: db.nextId++,
    name,
    category,
    price,
    stock,
    low_stock_at,
  }));
  const bar = db.products.find((p) => p.name === "Protein Bar");
  const shaker = db.products.find((p) => p.category === "Shaker");
  if (bar) addSale(db, bar, 2, "Cash", new Date(now.getTime() - 95 * 60_000));
  if (shaker) addSale(db, shaker, 1, "UPI", new Date(now.getTime() - 40 * 60_000));

  const [gate, turnstile] = db.devices;
  if (gate && turnstile) {
    const entry = (
      command: QueueCommandKind,
      member_name: string,
      dev: BioDevice,
      status: QueueCommand["status"],
      reason: string,
      minutesAgo: number,
    ) =>
      db.queue.push({
        id: db.nextId++,
        created_at: new Date(now.getTime() - minutesAgo * 60_000).toISOString(),
        command,
        member_name,
        device_id: dev.id,
        device_name: dev.name,
        status,
        reason,
        attempts: status === "completed" ? 1 : 2,
      });
    entry("Template Push", "Demo User 8", gate, "failed", "The device was busy and did not confirm the template in time.", 38);
    entry("Block", "Demo User 13", turnstile, "pending", DEVICE_OFFLINE_REASON, 95);
    entry("Block", "Demo User 9", turnstile, "pending", DEVICE_OFFLINE_REASON, 96);
    entry("Block", "Demo User 13", gate, "completed", "", 95);
    entry("Block", "Demo User 9", gate, "completed", "", 96);
    entry("Template Backup", "Demo User 16", gate, "completed", "", 180);
  }

  seedExpenses(db, now);
  seedTrainers(db, now);

  return db;
}

export function computeDashboard(db: MockDb): Dashboard {
  const today = todayISO();
  const todaysBills = db.bills.filter((b) => b.date === today);
  // Counter sales count towards the day's collection alongside membership bills.
  const todaysSales = db.sales.filter((s) => toISODate(new Date(s.sold_at)) === today);
  const collected = (mode?: PaymentMode) =>
    todaysBills.filter((b) => !mode || b.mode === mode).reduce((sum, b) => sum + b.paid, 0) +
    todaysSales.filter((s) => !mode || s.mode === mode).reduce((sum, s) => sum + s.total, 0);
  const withStatus = db.members.map((m) => ({ m, status: memberStatus(m, today) }));
  const count = (status: string) => withStatus.filter((x) => x.status === status).length;
  const lapsing = withStatus.filter((x) => x.status === "expiring" || x.status === "expired");
  const owing = db.members.filter((m) => m.pending_due > 0);
  const allowedToday = db.checkins.filter(
    (c) =>
      toISODate(new Date(c.punch_time)) === today &&
      (c.method === "Manual" || c.result === "active" || c.result === "expiring"),
  );
  const todaysPunches = db.checkins.filter((c) => toISODate(new Date(c.punch_time)) === today);

  return {
    collected_today: {
      amount: collected(),
      count: todaysBills.filter((b) => b.paid > 0).length + todaysSales.length,
      cash: collected("Cash"),
      upi: collected("UPI"),
      card: collected("Card"),
    },
    dues: {
      amount: owing.reduce((sum, m) => sum + m.pending_due, 0),
      members: owing.length,
    },
    revenue_at_risk: {
      amount: lapsing.reduce((sum, x) => sum + x.m.plan_price, 0),
      members: lapsing.length,
    },
    checkins_today: {
      biometric: allowedToday.filter((c) => c.method === "Fingerprint").length,
      manual: allowedToday.filter((c) => c.method === "Manual").length,
    },
    members: {
      active: count("active"),
      expiring: count("expiring"),
      frozen: count("frozen"),
      expired: count("expired"),
    },
    renewals_due: lapsing.length,
    at_risk: {
      inactive: db.members.filter((m) => riskLevel(m, today) === "inactive").length,
      high_risk: db.members.filter((m) => riskLevel(m, today) === "high").length,
    },
    attention: withStatus
      .filter((x) => x.status === "expiring" || x.status === "expired" || x.m.pending_due > 0)
      .map((x) => x.m)
      .sort((a, b) => daysLeft(a.expiry_date, today) - daysLeft(b.expiry_date, today)),
    recent_checkins: todaysPunches.slice(0, 12),
    device: {
      connected: primaryDevice(db)?.online ?? false,
      name: primaryDevice(db)?.name ?? "No device added",
      ip: primaryDevice(db)?.ip ?? "",
      templates_backed_up: db.members.filter((m) => m.fingerprint_backed_up).length,
      total_members: db.members.length,
      last_pull: db.lastPull,
    },
  };
}
