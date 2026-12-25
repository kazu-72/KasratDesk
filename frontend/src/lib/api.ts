// Single entry point for every call to the local Python engine (Flask on port 5000).
// If the engine is unreachable (e.g. inside the Lovable preview) every call falls back
// to in-memory mock data so the whole UI stays usable.
import {
  addBill,
  addCheckin,
  addSale,
  computeDashboard,
  createMockDb,
  logPtSession,
  memberTrend,
  monthlyReport,
  primaryDevice,
  queueCommand,
  trainerSummaries,
  type MockDb,
} from "./mock-data";
import {
  DEVICE_OFFLINE_REASON,
  addDaysISO,
  billsToCsv,
  fillTemplate,
  formatDate,
  formatINR,
  gstBreakup,
  memberStatus,
  renewalExpiry,
  toISODate,
  todayISO,
  unfreezeExpiry,
} from "./gym-rules";
import type {
  Bill,
  BioDevice,
  Checkin,
  Dashboard,
  DeviceInput,
  DeviceUser,
  DiscoveredDevice,
  Expense,
  ExpenseInput,
  Lead,
  LeadInput,
  LeadUpdate,
  LivePunch,
  Member,
  MemberDetails,
  MemberEdit,
  MemberHistory,
  MemberInput,
  MonthlyPoint,
  PaymentInput,
  Plan,
  PlanInput,
  Product,
  ProductInput,
  PtAssignInput,
  PtClient,
  PtPackage,
  PtPackageInput,
  QueueCommand,
  ReminderType,
  Sale,
  SaleInput,
  Settings,
  Trainer,
  TrainerInput,
  TrendPoint,
} from "./types";

export const API_BASE = "http://127.0.0.1:5000/api";
const USER_ACTION_TIMEOUT_MS = 30_000;
// A manual test can wait 17s for the current worker, then run for up to 15s.
const CONNECTION_TEST_TIMEOUT_MS = 40_000;
const REQUEST_TIMEOUT_MESSAGE =
  "Request timed out — the local engine is still running or the RS9n did not respond in time";

export type ApiMode = "unknown" | "live" | "demo";

export interface ExcelImportResult {
  imported: number;
  updated: number;
  skipped: number;
  errors: { row: number; reason: string }[];
}

export interface DeleteMemberResult {
  deleted: boolean;
  member_id: number;
  photo_cleanup_warning?: string;
  device_removal_confirmed: boolean;
  device_entries_removed: number;
  device_removal_message?: string;
}

let mode: ApiMode = "unknown";
const listeners = new Set<() => void>();

function setMode(next: ApiMode) {
  if (mode === next) return;
  mode = next;
  listeners.forEach((l) => l());
}
export function subscribeApiMode(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export const getApiMode = () => mode;

class EngineUnreachableError extends Error {}

function isAbortError(error: unknown) {
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    error.name === "AbortError"
  );
}

async function fetchFailure(error: unknown, method: string) {
  if (isAbortError(error)) return new Error(REQUEST_TIMEOUT_MESSAGE);
  const probe = new AbortController();
  const timer = setTimeout(() => probe.abort(), 2500);
  try {
    const response = await fetch(`${API_BASE}/health`, {
      signal: probe.signal, cache: "no-store",
    });
    if (!response.ok || (await response.json()).engine !== "local-flask") {
      return new Error("Port 5000 responded but the KasratDesk health check failed.");
    }
    return new Error(method === "GET"
      ? "The local engine is running. Refresh to load the data again."
      : "The local engine is running but the response was lost. Check the result before retrying.");
  } catch {
    return new EngineUnreachableError("Local engine on port 5000 is not reachable");
  } finally {
    clearTimeout(timer);
  }
}

async function http<T>(
  method: string,
  path: string,
  body?: unknown,
  as: "json" | "blob" = "json",
  timeoutMs?: number,
): Promise<T> {
  const controller = new AbortController();
  const timeout = timeoutMs ?? (mode === "live" ? 20_000 : 2_500);
  const timer = setTimeout(() => controller.abort(), timeout);
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method,
      signal: controller.signal,
      ...(body === undefined
        ? {}
        : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
    });
  } catch (error) {
    throw await fetchFailure(error, method);
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const data = (await res.json()) as { error?: string; message?: string };
      message = data.error ?? data.message ?? message;
    } catch {
      // non-JSON error body: keep the generic message
    }
    throw new Error(message);
  }
  if (as === "blob") return (await res.blob()) as T;
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

let db: MockDb | null = null;
const getDb = () => (db ??= createMockDb());
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function call<T>(
  method: string,
  path: string,
  body: unknown,
  mock: (db: MockDb) => T | Promise<T>,
  as: "json" | "blob" = "json",
  allowDemoFallback = true,
  timeoutMs?: number,
): Promise<T> {
  if (mode !== "demo" || !allowDemoFallback) {
    try {
      const actionTimeout = timeoutMs ?? (method === "GET" ? undefined : USER_ACTION_TIMEOUT_MS);
      const result = await http<T>(method, path, body, as, actionTimeout);
      setMode("live");
      return result;
    } catch (error) {
      // Only an unreachable engine on a session that never went live switches to demo.
      if (
        !(error instanceof EngineUnreachableError) ||
        getApiMode() === "live" ||
        !allowDemoFallback
      ) {
        throw error;
      }
      setMode("demo");
    }
  }
  return mock(getDb());
}

function findMember(d: MockDb, id: number): Member {
  const member = d.members.find((m) => m.id === id);
  if (!member) throw new Error("Member not found");
  return member;
}

function findDevice(d: MockDb, id: number): BioDevice {
  const device = d.devices.find((x) => x.id === id);
  if (!device) throw new Error("Device not found");
  return device;
}

function assertOnline(device: BioDevice) {
  if (!device.online) {
    throw new Error(
      `${device.name} did not respond — it may be powered off or disconnected from the LAN`,
    );
  }
}

/** A hardware action on one device; the demo twin waits, then refuses if the device is offline. */
function deviceAction<T>(id: number, action: string, ms: number, mock: (device: BioDevice, d: MockDb) => T) {
  return call<T>("POST", `/biometric/devices/${id}/${action}`, undefined, async (d) => {
    const device = findDevice(d, id);
    await wait(ms);
    assertOnline(device);
    device.last_seen = new Date().toISOString();
    return mock(device, d);
  }, "json", true, action === "test" ? CONNECTION_TEST_TIMEOUT_MS : undefined);
}

const toLivePunch = (d: MockDb, c: Checkin): LivePunch => ({
  ...c,
  pending_due: d.members.find((m) => m.id === c.member_id)?.pending_due ?? 0,
});

/** Demo "Simulate Punch" plays these members in turn: granted, warning, denied, frozen, due. */
const SIM_UIDS = [105, 104, 103, 111, 107];
const SIM_METHODS = ["Fingerprint", "RFID", "Face"] as const;

function findPlan(d: MockDb, id: number): Plan {
  const plan = d.plans.find((p) => p.id === id);
  if (!plan) throw new Error("Plan not found");
  return plan;
}

/** Shared by the catalog lists: replaces the row with the given id. */
function updateRow<T extends { id: number }>(rows: T[], id: number, input: Omit<T, "id">, what: string) {
  const row = rows.find((r) => r.id === id);
  if (!row) throw new Error(`${what} not found`);
  Object.assign(row, input);
  return row;
}

function findLead(d: MockDb, id: number): Lead {
  const lead = d.leads.find((l) => l.id === id);
  if (!lead) throw new Error("Enquiry not found");
  return lead;
}

function assertUniqueUid(d: MockDb, uid: number, exceptId?: number) {
  const clash = d.members.find((m) => m.biometric_uid === uid && m.id !== exceptId);
  if (clash) throw new Error(`Biometric ID ${uid} is already assigned to ${clash.name}`);
}

/** A paid-up, unfrozen member gets fingerprint access back. */
function restoreAccess(m: Member) {
  if (!m.frozen && (!m.expiry_date || m.expiry_date >= todayISO())) m.access_blocked = false;
}

function randomPunch(d: MockDb, deviceName?: string) {
  const m = d.members[Math.floor(Math.random() * d.members.length)];
  if (!m) return;
  const punch = addCheckin(d, m, "Fingerprint", new Date(), deviceName);
  if (punch.result === "active" || punch.result === "expiring") m.last_visit = todayISO();
}

function waLink(d: MockDb, m: Member, template: string, extra: Record<string, string> = {}) {
  if (d.settings.whatsapp_mode !== "free") return {};
  const text = fillTemplate(template, {
    name: m.name,
    gym_name: d.settings.gym_name,
    expiry_date: formatDate(m.expiry_date),
    due_amount: formatINR(m.pending_due),
    ...extra,
  });
  return { wa_url: `https://wa.me/91${m.phone}?text=${encodeURIComponent(text)}` };
}

type Ok = { ok?: boolean };
type WaResult = { wa_url?: string };

export const api = {
  getDashboard: () =>
    call<Dashboard>("GET", "/dashboard", undefined, (d) => {
      if (Math.random() < 0.2) randomPunch(d);
      return computeDashboard(d);
    }),

  getMembers: () => call<Member[]>("GET", "/members", undefined, (d) => [...d.members]),

  deleteMember: (id: number, removeFromDevice = false) =>
    call<DeleteMemberResult>(
      "DELETE",
      `/members/${id}`,
      {
        remove_from_device: removeFromDevice,
      },
      (d) => {
        const member = findMember(d, id);
        const clientIds = new Set(
          d.ptClients.filter((client) => client.member_id === id).map((client) => client.id),
        );
        d.members = d.members.filter((candidate) => candidate.id !== id);
        d.bills = d.bills.filter((bill) => bill.member_id !== id);
        d.checkins = d.checkins.filter((checkin) => checkin.member_id !== id);
        d.ptClients = d.ptClients.filter((client) => client.member_id !== id);
        d.ptSessions = d.ptSessions.filter((session) => !clientIds.has(session.client_id));
        d.queue = d.queue.filter((command) => command.member_id !== id);
        return {
          deleted: true,
          member_id: id,
          device_removal_confirmed: removeFromDevice && member.biometric_uid > 0,
          device_entries_removed: removeFromDevice && member.biometric_uid > 0 ? 1 : 0,
          device_removal_message: removeFromDevice ? "Simulated removal from the RS9n." : undefined,
        };
      },
      "json",
      !removeFromDevice,
    ),

  getMemberDetails: (id: number) =>
    call<MemberDetails>("GET", `/members/${id}`, undefined, (d) => {
      const member = findMember(d, id);
      const bills = d.bills.filter((bill) => bill.member_id === id);
      const attendance = d.checkins.filter((checkin) => checkin.member_id === id);
      const paidFromLedger = bills.reduce((total, bill) => total + bill.paid, 0);
      return {
        ...member,
        status: memberStatus(member),
        total_paid: Math.max(paidFromLedger, member.imported_amount_paid ?? 0),
        recent_payments: bills.slice(0, 15),
        recent_attendance: attendance.slice(0, 15),
      };
    }),

  getMemberHistory: (id: number) =>
    call<MemberHistory>("GET", `/members/${id}/history`, undefined, (d) => ({
      bills: d.bills.filter((b) => b.member_id === id),
      attendance: d.checkins.filter((c) => c.member_id === id).slice(0, 15),
    })),

  createMember: (input: MemberInput) =>
    call<Member>("POST", "/members", input, async (d) => {
      assertUniqueUid(d, input.biometric_uid);
      await wait(input.auto_fetch_fingerprint ? 1500 : 400);
      const planMode = input.plan_mode ?? "plan";
      if (planMode === "plan" && input.plan_id === null) {
        throw new Error("Select a membership plan");
      }
      const plan = planMode === "plan" ? findPlan(d, input.plan_id ?? -1) : null;
      const price = input.total_amount ?? input.plan_price;
      const total = planMode === "custom" ? price : gstBreakup(price, input.gst_rate).total;
      const paid = Math.min(input.amount_paid, total);
      const planLabel =
        planMode === "custom" ? input.custom_label?.trim() || "Custom / No Plan" : plan!.name;
      const member: Member = {
        id: d.nextId++,
        name: input.name,
        phone: input.phone,
        ...(input.email === undefined ? {} : { email: input.email }),
        ...(input.address === undefined ? {} : { address: input.address }),
        biometric_uid: input.biometric_uid,
        plan: planLabel,
        plan_mode: planMode,
        custom_label: planMode === "custom" ? input.custom_label?.trim() || null : null,
        notes: input.notes ?? "",
        plan_id: plan?.id ?? null,
        plan_price: price,
        total_amount: total,
        gst_rate: planMode === "custom" ? 0 : input.gst_rate,
        start_date: input.start_date,
        expiry_date:
          planMode === "custom"
            ? input.expiry_date ?? null
            : addDaysISO(input.start_date, plan!.duration_days),
        pending_due: total - paid,
        frozen: false,
        frozen_on: null,
        fingerprint_backed_up: input.auto_fetch_fingerprint,
        finger_slot: input.finger_slot,
        rfid_card: input.rfid_card,
        backup_pin: input.backup_pin,
        access_blocked: false,
        last_visit: null,
        photo_path: null,
        photo_url: input.photo_data ?? null,
      };
      d.members.unshift(member);
      addBill(d, member, {
        kind: "New Membership",
        plan: planLabel,
        plan_id: plan?.id ?? null,
        plan_mode: planMode,
        subtotal: price,
        gst_rate: planMode === "custom" ? 0 : input.gst_rate,
        paid,
        mode: input.mode,
        reference: input.reference,
        date: todayISO(),
      });
      return member;
    }),

  updateMember: (id: number, input: MemberEdit) =>
    call<Member>("PUT", `/members/${id}`, input, async (d) => {
      const member = findMember(d, id);
      assertUniqueUid(d, input.biometric_uid, id);
      await wait(300);
      if (input.plan_mode) {
        const oldPlan = member.plan_id === null ? undefined : d.plans.find((p) => p.id === member.plan_id);
        const oldTotal =
          member.total_amount ??
          (member.plan_mode === "custom"
            ? member.plan_price
            : gstBreakup(member.plan_price, member.gst_rate ?? oldPlan?.gst_rate ?? 0).total);
        const plan = input.plan_mode === "plan" && input.plan_id !== undefined && input.plan_id !== null
          ? findPlan(d, input.plan_id)
          : null;
        const total = input.total_amount ?? (
          input.plan_mode === "custom"
            ? input.plan_price ?? oldTotal
            : gstBreakup(input.plan_price ?? plan?.price ?? oldTotal, input.gst_rate ?? plan?.gst_rate ?? 0).total
        );
        Object.assign(member, {
          plan_mode: input.plan_mode,
          plan_id: input.plan_mode === "custom" ? null : plan?.id ?? input.plan_id ?? null,
          plan: input.plan_mode === "custom"
            ? input.custom_label?.trim() || "Custom / No Plan"
            : plan?.name ?? member.plan,
          custom_label: input.plan_mode === "custom" ? input.custom_label?.trim() || null : null,
          plan_price: input.plan_price ?? total,
          total_amount: total,
          gst_rate: input.plan_mode === "custom" ? 0 : input.gst_rate ?? plan?.gst_rate ?? 0,
          start_date: input.start_date ?? member.start_date,
          expiry_date: input.expiry_date ?? (input.plan_mode === "custom" ? null : member.expiry_date),
          notes: input.notes ?? member.notes ?? "",
          pending_due: Math.max(0, member.pending_due + total - oldTotal),
        });
      }
      Object.assign(member, input);
      for (const b of d.bills) {
        if (b.member_id === id) Object.assign(b, { member_name: input.name, member_phone: input.phone });
      }
      for (const c of d.checkins) {
        if (c.member_id === id) Object.assign(c, { member_name: input.name, biometric_uid: input.biometric_uid });
      }
      return member;
    }),

  uploadMemberPhoto: (id: number, photoData: string) =>
    call<Member>("POST", `/members/${id}/photo`, { photo_data: photoData }, async (d) => {
      const member = findMember(d, id);
      await wait(250);
      member.photo_url = photoData;
      member.photo_path = null;
      return member;
    }),

  /** Pauses the plan, then blocks the fingerprint on the machine. */
  freezeMember: async (id: number) => {
    await call<Member>("POST", `/members/${id}/freeze`, undefined, async (d) => {
      const member = findMember(d, id);
      await wait(300);
      member.frozen = true;
      member.frozen_on = todayISO();
      return member;
    });
    return api.blockMember(id);
  },

  /** Resumes the plan (expiry moves out by the frozen days), then unblocks if still valid. */
  unfreezeMember: async (id: number) => {
    const member = await call<Member>("POST", `/members/${id}/unfreeze`, undefined, async (d) => {
      const m = findMember(d, id);
      await wait(300);
      if (m.frozen_on) m.expiry_date = unfreezeExpiry(m.expiry_date, m.frozen_on);
      m.frozen = false;
      m.frozen_on = null;
      return { ...m };
    });
    if (!member.expiry_date || member.expiry_date >= todayISO()) await api.unblockMember(id);
    return member;
  },

  getBills: () => call<Bill[]>("GET", "/bills", undefined, (d) => [...d.bills]),

  createPayment: (input: PaymentInput) =>
    call<Bill>("POST", "/payments", input, async (d) => {
      const member = findMember(d, input.member_id);
      await wait(1000);
      let bill: Bill;
      if (input.kind === "due") {
        const paid = Math.min(input.amount_paid, member.pending_due);
        member.pending_due -= paid;
        bill = addBill(d, member, {
          kind: "Due Settlement",
          plan: member.plan,
          subtotal: paid,
          gst_rate: 0,
          paid,
          mode: input.mode,
          reference: input.reference,
          date: input.payment_date,
          balance: member.pending_due,
        });
      } else {
        if (input.plan_mode === "custom") {
          const total = input.total_amount ?? input.plan_price;
          const label = input.custom_label?.trim() || "Custom / No Plan";
          bill = addBill(d, member, {
            kind: "Renewal",
            plan: label,
            plan_id: null,
            plan_mode: "custom",
            subtotal: total,
            gst_rate: 0,
            paid: input.amount_paid,
            mode: input.mode,
            reference: input.reference,
            date: input.payment_date,
          });
          member.plan_mode = "custom";
          member.plan = label;
          member.custom_label = input.custom_label?.trim() || null;
          member.plan_id = null;
          member.plan_price = total;
          member.total_amount = total;
          member.gst_rate = 0;
          member.expiry_date = input.expiry_date ?? null;
          member.notes = input.notes ?? member.notes ?? "";
        } else {
          if (input.plan_id === null) throw new Error("Select a membership plan");
          const plan = findPlan(d, input.plan_id);
          bill = addBill(d, member, {
            kind: "Renewal",
            plan: plan.name,
            plan_id: plan.id,
            plan_mode: "plan",
            subtotal: input.plan_price,
            gst_rate: input.gst_rate,
            paid: input.amount_paid,
            mode: input.mode,
            reference: input.reference,
            date: input.payment_date,
          });
          member.expiry_date = renewalExpiry(member.expiry_date, input.payment_date, plan.duration_days);
          member.plan_mode = "plan";
          member.plan = plan.name;
          member.custom_label = null;
          member.plan_id = plan.id;
          member.plan_price = input.plan_price;
          member.total_amount = bill.total;
          member.gst_rate = input.gst_rate;
        }
        member.pending_due += bill.balance;
      }
      restoreAccess(member);
      return bill;
    }),

  getAttendance: () =>
    call<Checkin[]>("GET", "/attendance/today", undefined, (d) => {
      const today = todayISO();
      return d.checkins.filter((c) => toISODate(new Date(c.punch_time)) === today);
    }),

  getRecentAttendance: () =>
    call<Checkin[]>("GET", "/attendance/recent", undefined, (d) =>
      d.checkins
        .filter((c) => toISODate(new Date(c.punch_time)) === todayISO())
        .sort((a, b) => b.punch_time.localeCompare(a.punch_time))
        .slice(0, 100),
    ),

  manualCheckin: (memberId: number) =>
    call<Checkin>("POST", "/attendance/manual", { member_id: memberId }, async (d) => {
      const member = findMember(d, memberId);
      await wait(400);
      member.last_visit = todayISO();
      return addCheckin(d, member, "Manual", new Date());
    }),

  syncAll: () =>
    call<{ blocked?: number }>("POST", "/biometric/sync-all", undefined, async (d) => {
      await wait(1800);
      let blocked = 0;
      for (const m of d.members) {
        const status = memberStatus(m);
        if ((status === "expired" || status === "frozen") && !m.access_blocked) {
          m.access_blocked = true;
          queueCommand(d, "Block", m.name, undefined, m.id);
          blocked++;
        }
      }
      d.lastPull = new Date().toISOString();
      return { blocked };
    }),

  backupFingerprint: (id: number) =>
    call<Ok>("POST", `/biometric/backup/${id}`, undefined, async (d) => {
      await wait(1600);
      const member = findMember(d, id);
      const gate = primaryDevice(d);
      if (gate) assertOnline(gate);
      member.fingerprint_backed_up = true;
      if (gate) queueCommand(d, "Template Backup", member.name, [gate], member.id);
      return { ok: true };
    }),

  blockMember: (id: number) =>
    call<Ok>("POST", `/biometric/block/${id}`, undefined, async (d) => {
      await wait(1200);
      const member = findMember(d, id);
      member.access_blocked = true;
      queueCommand(d, "Block", member.name, undefined, member.id);
      return { ok: true };
    }),

  unblockMember: (id: number) =>
    call<Ok>("POST", `/biometric/unblock/${id}`, undefined, async (d) => {
      await wait(1200);
      const member = findMember(d, id);
      member.access_blocked = false;
      queueCommand(d, "Unblock", member.name, undefined, member.id);
      return { ok: true };
    }),

  getDevices: () =>
    call<BioDevice[]>("GET", "/biometric/devices", undefined, (d) => d.devices.map((x) => ({ ...x }))),

  createDevice: (input: DeviceInput) =>
    call<BioDevice>("POST", "/biometric/devices", input, async (d) => {
      const clash = input.connection === "lan" ? d.devices.find((x) => x.ip === input.ip) : undefined;
      if (clash) throw new Error(`${input.ip} is already used by ${clash.name}`);
      await wait(900);
      const device: BioDevice = {
        id: d.nextId++,
        ...input,
        online: true,
        firmware: input.connection === "lan" ? "Ver 6.60 Jan 2024" : "USB SDK 5.3",
        storage:
          input.connection === "lan"
            ? {
                users: 0,
                users_capacity: 3000,
                fingerprints: 0,
                fingerprints_capacity: 3000,
                logs: 0,
                logs_capacity: 100000,
              }
            : null,
        last_seen: new Date().toISOString(),
      };
      d.devices.push(device);
      return device;
    }),

  deleteDevice: (id: number) =>
    call<Ok>("DELETE", `/biometric/devices/${id}`, undefined, async (d) => {
      findDevice(d, id);
      await wait(400);
      d.devices = d.devices.filter((x) => x.id !== id);
      return { ok: true };
    }),

  /** Looks for terminals answering on port 4370 across the gym's subnet. */
  discoverDevices: () =>
    call<DiscoveredDevice[]>("POST", "/biometric/discover", undefined, async (d) => {
      await wait(2500);
      const found: Omit<DiscoveredDevice, "already_added">[] = [
        { ip: "192.168.1.201", port: 4370, model: "eSSL X990", serial: "CGKK213560042" },
        { ip: "192.168.1.203", port: 4370, model: "ZKTeco F18", serial: "A8N5204760118" },
        { ip: "192.168.1.207", port: 4370, model: "BioMax N-BM60W", serial: "BMX60W2210073" },
      ];
      return found.map((f) => ({ ...f, already_added: d.devices.some((x) => x.ip === f.ip) }));
    }),

  testDevice: (id: number) =>
    deviceAction<{ connected: boolean; message?: string }>(id, "test", 1400, () => ({
      connected: true,
    })),

  unlockDoor: (id: number) =>
    deviceAction<Ok>(id, "unlock", 900, (device) => {
      if (!device.has_relay) throw new Error(`${device.name} has no door lock attached`);
      return { ok: true };
    }),

  syncDeviceTime: (id: number) => deviceAction<Ok>(id, "sync-time", 1000, () => ({ ok: true })),

  pullDeviceLogs: async (id: number) => {
    const job = await call<
      { imported: number } | { job_id: string; status: "queued" | "running" }
    >("POST", `/biometric/devices/${id}/pull-logs`, undefined, async (d) => {
      const device = findDevice(d, id);
      await wait(1800);
      assertOnline(device);
      device.last_seen = new Date().toISOString();
      const imported = 1 + Math.floor(Math.random() * 3);
      for (let i = 0; i < imported; i++) randomPunch(d, device.name);
      if (device.storage) device.storage.logs += imported;
      d.lastPull = new Date().toISOString();
      return { imported };
    });
    if ("imported" in job) return job;

    while (true) {
      await wait(500);
      const status = await call<
        | { job_id: string; status: "queued" | "running" }
        | { job_id: string; status: "completed"; imported: number }
        | { job_id: string; status: "failed"; message: string }
      >("GET", `/biometric/sync-jobs/${job.job_id}`, undefined, () => job);
      if (status.status === "completed") return { imported: status.imported };
      if (status.status === "failed") throw new Error(status.message);
    }
  },

  restartDevice: (id: number) => deviceAction<Ok>(id, "restart", 2600, () => ({ ok: true })),

  /** Restores every active member's saved template onto one device, e.g. a replacement machine. */
  pushAllActive: (id: number) =>
    deviceAction<{ pushed: number; skipped: number }>(id, "push-all-active", 2800, (device, d) => {
      const active = d.members.filter((m) => {
        const status = memberStatus(m);
        return status === "active" || status === "expiring";
      });
      const pushed = active.filter((m) => m.fingerprint_backed_up).length;
      if (device.storage) {
        device.storage.users = Math.max(device.storage.users, active.length);
        device.storage.fingerprints = Math.max(device.storage.fingerprints, pushed);
      }
      return { pushed, skipped: active.length - pushed };
    }),

  /** Everyone enrolled on the physical machine, whether or not the software knows them. */
  getDeviceUsers: (id: number) =>
    call<DeviceUser[]>(
      "GET",
      `/biometric/devices/${id}/users`,
      undefined,
      async (d) => {
        const device = findDevice(d, id);
        await wait(1500);
        assertOnline(device);
        if (device.connection === "usb") throw new Error("A USB scanner does not store users");
        const known = d.members.map<DeviceUser>((m) => ({
          uid: m.biometric_uid,
          name: m.name,
          fingerprints: m.fingerprint_backed_up ? 2 : 1,
          enabled: !m.access_blocked,
        }));
        const stray = d.strayDeviceUsers.filter((u) => !known.some((k) => k.uid === u.uid));
        return [...known, ...stray].sort((a, b) => a.uid - b.uid);
      },
      "json",
      true,
      USER_ACTION_TIMEOUT_MS,
    ),

  /** Newest punches first; the front-desk monitor polls this every 2 seconds. */
  getLiveFeed: () =>
    call<LivePunch[]>("GET", "/biometric/live-feed", undefined, (d) =>
      d.checkins.slice(0, 12).map((c) => toLivePunch(d, c)),
    ),

  /** Demo Mode only: plays the next sample punch so the monitor can be tried without hardware. */
  simulatePunch: async () => {
    if (getApiMode() !== "demo") throw new Error("Simulate Punch is available in Demo Mode only");
    const d = getDb();
    const step = d.simCursor++;
    const member =
      d.members.find((m) => m.biometric_uid === SIM_UIDS[step % SIM_UIDS.length]) ?? d.members[0];
    if (!member) throw new Error("No members to simulate");
    await wait(300);
    const punch = addCheckin(d, member, SIM_METHODS[step % SIM_METHODS.length] ?? "Fingerprint", new Date());
    if (punch.result === "active" || punch.result === "expiring") member.last_visit = todayISO();
    return toLivePunch(d, punch);
  },

  getQueue: () => call<QueueCommand[]>("GET", "/biometric/queue", undefined, (d) => [...d.queue]),

  /** Runs every waiting or failed command again; ones for offline devices stay queued. */
  retryQueue: () =>
    call<{ completed: number; waiting: number }>("POST", "/biometric/queue/retry", undefined, async (d) => {
      await wait(1600);
      let completed = 0;
      let waiting = 0;
      for (const q of d.queue) {
        if (q.status === "completed") continue;
        const device = d.devices.find((x) => x.id === q.device_id);
        q.attempts += 1;
        if (device?.online) {
          q.status = "completed";
          q.reason = "";
          completed++;
        } else {
          q.status = device ? "pending" : "failed";
          q.reason = device ? DEVICE_OFFLINE_REASON : "The device was removed from KasratDesk.";
          waiting++;
        }
      }
      return { completed, waiting };
    }),

  remindWhatsApp: (id: number, type: ReminderType) =>
    call<WaResult>("POST", `/whatsapp/remind/${id}`, { type }, async (d) => {
      const member = findMember(d, id);
      await wait(600);
      return waLink(d, member, type === "due" ? d.settings.tpl_due : d.settings.tpl_renewal);
    }),

  /** Renewal reminders to every expiring or expired member in one go. */
  remindAllRenewals: () =>
    call<{ sent: number }>("POST", "/whatsapp/remind-all", undefined, async (d) => {
      await wait(1500);
      return { sent: computeDashboard(d).renewals_due };
    }),

  sendInvoiceWhatsApp: (billId: number) =>
    call<WaResult>("POST", `/whatsapp/invoice/${billId}`, undefined, async (d) => {
      const bill = d.bills.find((b) => b.id === billId);
      if (!bill) throw new Error("Invoice not found");
      await wait(600);
      return waLink(d, findMember(d, bill.member_id), d.settings.tpl_receipt, {
        amount: formatINR(bill.paid),
        invoice_no: bill.invoice_no,
        due_amount: formatINR(bill.balance),
      });
    }),

  getLeads: () => call<Lead[]>("GET", "/leads", undefined, (d) => [...d.leads]),

  createLead: (input: LeadInput) =>
    call<Lead>("POST", "/leads", input, async (d) => {
      await wait(300);
      const lead: Lead = {
        id: d.nextId++,
        ...input,
        stage: "New",
        created_at: new Date().toISOString(),
      };
      d.leads.unshift(lead);
      return lead;
    }),

  updateLead: (id: number, input: LeadUpdate) =>
    call<Lead>("PUT", `/leads/${id}`, input, async (d) => {
      await wait(250);
      return updateRow<Lead>(d.leads, id, { ...findLead(d, id), ...input }, "Enquiry");
    }),

  getExpenses: () => call<Expense[]>("GET", "/expenses", undefined, (d) => [...d.expenses]),

  createExpense: (input: ExpenseInput) =>
    call<Expense>("POST", "/expenses", input, async (d) => {
      await wait(300);
      const expense: Expense = { id: d.nextId++, ...input };
      d.expenses.push(expense);
      d.expenses.sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);
      return expense;
    }),

  getPlans: () => call<Plan[]>("GET", "/plans", undefined, (d) => [...d.plans]),

  createPlan: (input: PlanInput) =>
    call<Plan>("POST", "/plans", input, async (d) => {
      await wait(300);
      const plan: Plan = { id: d.nextId++, ...input };
      d.plans.push(plan);
      return plan;
    }),

  /** Changes apply to new bills only; members keep the price they were billed. */
  updatePlan: (id: number, input: PlanInput) =>
    call<Plan>("PUT", `/plans/${id}`, input, async (d) => {
      await wait(300);
      return updateRow<Plan>(d.plans, id, input, "Plan");
    }),

  getPtPackages: () =>
    call<PtPackage[]>("GET", "/pt-packages", undefined, (d) => [...d.ptPackages]),

  createPtPackage: (input: PtPackageInput) =>
    call<PtPackage>("POST", "/pt-packages", input, async (d) => {
      await wait(300);
      const pkg: PtPackage = { id: d.nextId++, ...input };
      d.ptPackages.push(pkg);
      return pkg;
    }),

  updatePtPackage: (id: number, input: PtPackageInput) =>
    call<PtPackage>("PUT", `/pt-packages/${id}`, input, async (d) => {
      await wait(300);
      return updateRow<PtPackage>(d.ptPackages, id, input, "PT package");
    }),

  getProducts: () => call<Product[]>("GET", "/products", undefined, (d) => [...d.products]),

  createProduct: (input: ProductInput) =>
    call<Product>("POST", "/products", input, async (d) => {
      await wait(300);
      const product: Product = { id: d.nextId++, ...input };
      d.products.push(product);
      return product;
    }),

  updateProduct: (id: number, input: ProductInput) =>
    call<Product>("PUT", `/products/${id}`, input, async (d) => {
      await wait(300);
      return updateRow<Product>(d.products, id, input, "Product");
    }),

  getSalesToday: () =>
    call<Sale[]>("GET", "/sales/today", undefined, (d) => {
      const today = todayISO();
      return d.sales.filter((s) => toISODate(new Date(s.sold_at)) === today);
    }),

  /** Counter sale: takes the items out of stock and adds the money to today's collection. */
  createSale: (input: SaleInput) =>
    call<Sale>("POST", "/sales", input, async (d) => {
      const product = d.products.find((p) => p.id === input.product_id);
      if (!product) throw new Error("Product not found");
      if (input.qty > product.stock) throw new Error(`Only ${product.stock} ${product.name} in stock`);
      await wait(400);
      return addSale(d, product, input.qty, input.mode, new Date());
    }),

  getTrainers: () => call<Trainer[]>("GET", "/trainers", undefined, (d) => trainerSummaries(d)),

  createTrainer: (input: TrainerInput) =>
    call<Ok>("POST", "/trainers", input, async (d) => {
      await wait(300);
      d.trainers.push({ id: d.nextId++, ...input });
      return { ok: true };
    }),

  /** Sells a PT package to a member (billed in full) and assigns them to a trainer. */
  assignPt: (input: PtAssignInput) =>
    call<PtClient>("POST", "/pt/assign", input, async (d) => {
      const member = findMember(d, input.member_id);
      const pkg = d.ptPackages.find((p) => p.id === input.package_id);
      if (!pkg) throw new Error("PT package not found");
      if (!d.trainers.some((t) => t.id === input.trainer_id)) throw new Error("Trainer not found");
      await wait(500);
      const client: PtClient = {
        id: d.nextId++,
        trainer_id: input.trainer_id,
        member_id: member.id,
        member_name: member.name,
        package_name: pkg.name,
        sessions_total: pkg.sessions,
        sessions_left: pkg.sessions,
        price: pkg.price,
        commission_pct: pkg.commission_pct,
        start_date: todayISO(),
      };
      d.ptClients.push(client);
      addBill(d, member, {
        kind: "PT Package",
        plan: pkg.name,
        subtotal: pkg.price,
        gst_rate: 0,
        paid: pkg.price,
        mode: input.mode,
        reference: "",
        date: todayISO(),
      });
      return client;
    }),

  logPtSession: (clientId: number) =>
    call<PtClient>("POST", `/pt/clients/${clientId}/log-session`, undefined, async (d) => {
      const client = d.ptClients.find((c) => c.id === clientId);
      if (!client) throw new Error("PT member not found");
      if (client.sessions_left <= 0) throw new Error("No sessions left in this package");
      await wait(400);
      logPtSession(d, client, todayISO());
      return { ...client };
    }),

  /** from / to are calendar months, "yyyy-MM". */
  getMonthlyReport: (from: string, to: string) =>
    call<MonthlyPoint[]>("GET", `/reports/monthly?from=${from}&to=${to}`, undefined, (d) =>
      monthlyReport(d, from, to),
    ),

  getMemberTrend: (from: string, to: string) =>
    call<TrendPoint[]>("GET", `/reports/member-trend?from=${from}&to=${to}`, undefined, (d) =>
      memberTrend(d, from, to),
    ),

  getSettings: () => call<Settings>("GET", "/settings", undefined, (d) => ({ ...d.settings })),

  saveSettings: (settings: Settings) =>
    call<Settings>("POST", "/settings", settings, async (d) => {
      await wait(400);
      d.settings = { ...settings };
      return { ...d.settings };
    }),

  exportPayments: (from: string, to: string) => {
    const query = new URLSearchParams();
    if (from) query.set("from", from);
    if (to) query.set("to", to);
    const suffix = query.size > 0 ? `?${query.toString()}` : "";
    return call<Blob>(
      "GET",
      `/export/payments${suffix}`,
      undefined,
      (d) => {
        const rows = d.bills.filter((b) => (!from || b.date >= from) && (!to || b.date <= to));
        return new Blob([billsToCsv(rows)], { type: "text/csv;charset=utf-8" });
      },
      "blob",
    );
  },

  exportExcel: () => http<Blob>("GET", "/export/excel", undefined, "blob", USER_ACTION_TIMEOUT_MS),

  downloadMemberImportTemplate: () =>
    http<Blob>("GET", "/import/excel-template", undefined, "blob", USER_ACTION_TIMEOUT_MS),

  importMembersFromExcel: async (file: File, updateExisting: boolean) => {
    const formData = new FormData();
    formData.append("file", file);
    formData.append("update_existing", String(updateExisting));

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), USER_ACTION_TIMEOUT_MS);
    let response: Response;
    try {
      response = await fetch(`${API_BASE}/import/excel`, {
        method: "POST",
        body: formData,
        signal: controller.signal,
      });
    } catch (error) {
      throw await fetchFailure(error, "POST");
    } finally {
      clearTimeout(timer);
    }

    if (!response.ok) {
      let message = `Request failed (${response.status})`;
      try {
        const data = (await response.json()) as { error?: string; message?: string };
        message = data.error ?? data.message ?? message;
      } catch {
        // Keep the generic message when the server does not return JSON.
      }
      throw new Error(message);
    }
    setMode("live");
    return (await response.json()) as ExcelImportResult;
  },

  backupDb: () =>
    call<{ path?: string }>("POST", "/backup/db", undefined, async () => {
      await wait(1200);
      return { path: `C:\\KasratDesk\\backups\\kasratdesk-${todayISO()}.db` };
    }),
};
