// Shapes exchanged with the local Python engine. Flask endpoints must return these field names.
export type PaymentMode = "UPI" | "Cash" | "Card";
export type GstRate = 0 | 18;
export type PlanMode = "plan" | "custom";

export interface Member {
  id: number;
  name: string;
  /** 10-digit Indian mobile number, without the +91 prefix. */
  phone: string;
  email?: string;
  address?: string;
  photo_path?: string | null;
  photo_url?: string | null;
  biometric_uid: number;
  plan: string;
  plan_mode?: PlanMode;
  custom_label?: string | null;
  notes?: string | null;
  /** Id of the membership plan (see Plan) the member is currently on. */
  plan_id: number | null;
  plan_price: number;
  total_amount?: number;
  gst_rate?: GstRate;
  start_date: string;
  expiry_date: string | null;
  pending_due: number;
  /** Amount provided during bulk Excel import; it is not a payment ledger entry. */
  imported_amount_paid?: number;
  frozen: boolean;
  frozen_on: string | null;
  /** True once the fingerprint template is saved in the local vault (SQLite). */
  fingerprint_backed_up: boolean;
  /** Present on create responses when requested fingerprint sync is unavailable. */
  biometric_message?: string;
  finger_slot: FingerSlot;
  /** Optional RFID card number and door PIN; empty string when not set. */
  rfid_card: string;
  backup_pin: string;
  access_blocked: boolean;
  /** Date (yyyy-MM-dd) of the last allowed check-in. */
  last_visit: string | null;
}

export type FingerSlot = "Right Index" | "Right Thumb" | "Left Index" | "Left Thumb";

export interface MemberInput {
  name: string;
  phone: string;
  email?: string;
  address?: string;
  biometric_uid: number;
  finger_slot: FingerSlot;
  rfid_card: string;
  backup_pin: string;
  plan_mode?: PlanMode;
  plan_id: number | null;
  plan_price: number;
  total_amount?: number;
  gst_rate: GstRate;
  start_date: string;
  expiry_date?: string | null;
  custom_label?: string;
  notes?: string;
  due_amount?: number;
  amount_paid: number;
  mode: PaymentMode;
  reference: string;
  auto_fetch_fingerprint: boolean;
  photo_data?: string;
}

export interface MemberEdit {
  name: string;
  phone: string;
  email?: string;
  address?: string;
  biometric_uid: number;
  finger_slot: FingerSlot;
  rfid_card: string;
  backup_pin: string;
  plan_mode?: PlanMode;
  plan_id?: number | null;
  plan_price?: number;
  total_amount?: number;
  gst_rate?: GstRate;
  start_date?: string;
  expiry_date?: string | null;
  custom_label?: string;
  notes?: string;
  due_amount?: number;
}

export type BillKind = "New Membership" | "Renewal" | "Due Settlement" | "PT Package";

export interface Bill {
  id: number;
  invoice_no: string;
  member_id: number;
  member_name: string;
  member_phone: string;
  kind: BillKind;
  plan: string;
  plan_id?: number | null;
  plan_mode?: PlanMode;
  date: string;
  subtotal: number;
  gst_rate: GstRate;
  cgst: number;
  sgst: number;
  total: number;
  paid: number;
  /** Still owed after this entry (for a due settlement: the member's remaining due). */
  balance: number;
  mode: PaymentMode;
  reference: string;
  receipt_status: "Sent" | "Pending";
}

export interface PaymentInput {
  member_id: number;
  /** "renewal" raises a new bill; "due" settles part or all of the existing due. */
  kind: "renewal" | "due";
  plan_id: number | null;
  plan_price: number;
  gst_rate: GstRate;
  plan_mode?: PlanMode;
  total_amount?: number;
  expiry_date?: string | null;
  custom_label?: string;
  notes?: string;
  amount_paid: number;
  mode: PaymentMode;
  reference: string;
  payment_date: string;
}

export type CheckinMethod = "Fingerprint" | "RFID" | "Face" | "Manual";
export type CheckinResult = "active" | "expiring" | "expired" | "frozen" | "blocked";

export interface Checkin {
  id: number;
  member_id: number;
  member_name: string;
  biometric_uid: number;
  punch_time: string;
  /** Device the punch came from; "Front Desk" for a manual entry. */
  device_name: string;
  method: CheckinMethod;
  result: CheckinResult;
  days_left: number;
}

/** The primary (first LAN) device, as shown in the top bar. */
export interface DeviceStatus {
  connected: boolean | null;
  name: string;
  ip: string;
  templates_backed_up: number;
  total_members: number;
  last_pull: string | null;
}

export interface Dashboard {
  collected_today: { amount: number; count: number; cash: number; upi: number; card: number };
  dues: { amount: number; members: number };
  revenue_at_risk: { amount: number; members: number };
  checkins_today: { biometric: number; manual: number };
  members: { active: number; expiring: number; frozen: number; expired: number };
  renewals_due: number;
  at_risk: { inactive: number; high_risk: number };
  attention: Member[];
  recent_checkins: Checkin[];
  device: DeviceStatus;
}

export interface MemberHistory {
  bills: Bill[];
  attendance: Checkin[];
}

export interface MemberDetails extends Member {
  status: "active" | "expiring" | "frozen" | "expired";
  total_paid: number;
  recent_payments: Bill[];
  recent_attendance: Checkin[];
}

export type LeadStage = "New" | "Follow-up" | "Trial" | "Joined" | "Lost";
export type LeadSource = "Walk-in" | "Instagram" | "Referral" | "Google" | "WhatsApp";

export interface LeadInput {
  name: string;
  phone: string;
  interest: string;
  note: string;
  source: LeadSource;
  /** yyyy-MM-dd of the next call or visit, if one is planned. */
  follow_up_date: string | null;
}
export interface Lead extends LeadInput {
  id: number;
  created_at: string;
  stage: LeadStage;
}
export interface LeadUpdate {
  stage: LeadStage;
  follow_up_date: string | null;
}

export type ExpenseCategory =
  | "Rent"
  | "Staff Salaries"
  | "Electricity"
  | "Equipment Maintenance"
  | "Misc";

export interface ExpenseInput {
  date: string;
  category: ExpenseCategory;
  description: string;
  /** Full bill value. */
  amount: number;
  /** How much of it has been paid so far. */
  paid: number;
  recurring: boolean;
  mode: PaymentMode;
}
export interface Expense extends ExpenseInput {
  id: number;
}

export interface PlanInput {
  name: string;
  duration_days: number;
  price: number;
  gst_rate: GstRate;
}
export interface Plan extends PlanInput {
  id: number;
}

export interface PtPackageInput {
  name: string;
  sessions: number;
  price: number;
  /** Share of the package price that goes to the trainer, in percent. */
  commission_pct: number;
}
export interface PtPackage extends PtPackageInput {
  id: number;
}

export type ProductCategory = "Supplement" | "Shaker" | "Merchandise";
export interface ProductInput {
  name: string;
  category: ProductCategory;
  price: number;
  stock: number;
  /** At or below this count the product shows a low-stock badge. */
  low_stock_at: number;
}
export interface Product extends ProductInput {
  id: number;
}

export type CounterMode = "Cash" | "UPI";
export interface SaleInput {
  product_id: number;
  qty: number;
  mode: CounterMode;
}
export interface Sale {
  id: number;
  /** ISO timestamp of the sale. */
  sold_at: string;
  product_id: number;
  product_name: string;
  qty: number;
  total: number;
  mode: CounterMode;
}

export interface PtClient {
  id: number;
  trainer_id: number;
  member_id: number;
  member_name: string;
  package_name: string;
  sessions_total: number;
  sessions_left: number;
  price: number;
  commission_pct: number;
  start_date: string;
}
export interface TrainerInput {
  name: string;
  phone: string;
  role: string;
}
export interface Trainer extends TrainerInput {
  id: number;
  clients: PtClient[];
  /** PT sessions logged in the current calendar month, and what they earn the trainer. */
  sessions_this_month: number;
  commission_this_month: number;
}
export interface PtAssignInput {
  trainer_id: number;
  member_id: number;
  package_id: number;
  mode: PaymentMode;
}

/** One calendar month ("yyyy-MM") of money in and out. */
export interface MonthlyPoint {
  month: string;
  revenue: number;
  expenses: number;
}
/** Member counts as they stood at the end of a calendar month ("yyyy-MM"). */
export interface TrendPoint {
  month: string;
  active: number;
  expired: number;
}

export type ReminderType = "renewal" | "due";

export interface Settings {
  gym_name: string;
  gym_address: string;
  gym_phone: string;
  gstin: string;
  /** 24-hour HH:mm */
  auto_block_time: string;
  auto_block_enabled: boolean;
  biometric_auto_sync_enabled: boolean;
  whatsapp_mode: "free" | "cloud";
  wa_phone_number_id: string;
  wa_access_token: string;
  tpl_renewal: string;
  tpl_due: string;
  tpl_receipt: string;
}

export type DeviceConnection = "lan" | "usb";
export type DeviceRole = "Entry & Access Control" | "Attendance Only" | "Enrollment Only";

export interface DeviceInput {
  name: string;
  location: string;
  connection: DeviceConnection;
  role: DeviceRole;
  /** Empty for a USB scanner. */
  ip: string;
  port: number;
  comm_key: number;
  /** A relay / door lock is wired to the device, so the door can be unlocked remotely. */
  has_relay: boolean;
}
export interface DeviceStorage {
  users: number;
  users_capacity: number;
  fingerprints: number;
  fingerprints_capacity: number;
  logs: number;
  logs_capacity: number;
}
export interface BioDevice extends DeviceInput {
  id: number;
  online: boolean | null;
  firmware: string;
  /** null for USB scanners, which store nothing. */
  storage: DeviceStorage | null;
  last_seen: string | null;
}

/** A terminal answering on the gym's subnet. */
export interface DiscoveredDevice {
  ip: string;
  port: number;
  model: string;
  serial: string;
  already_added: boolean;
}

/** A user as stored on the physical machine. */
export interface DeviceUser {
  uid: number;
  name: string;
  fingerprints: number | null;
  /** False when the machine refuses this user at the door. */
  enabled: boolean;
}

export interface LivePunch extends Checkin {
  pending_due: number;
}

export type QueueCommandKind = "Block" | "Unblock" | "Template Backup" | "Template Push";
export type QueueStatus = "pending" | "completed" | "failed";
export interface QueueCommand {
  id: number;
  created_at: string;
  command: QueueCommandKind;
  member_name: string;
  member_id?: number;
  device_id: number;
  device_name: string;
  status: QueueStatus;
  /** Why it is waiting or failed; empty when completed. */
  reason: string;
  attempts: number;
}
