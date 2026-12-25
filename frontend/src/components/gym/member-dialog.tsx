import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useBills, useMembers, usePlans } from "@/hooks/use-gym-data";
import { api } from "@/lib/api";
import {
  FINGER_SLOTS,
  addDaysISO,
  addMonthsISO,
  formatDate,
  formatINR,
  gstBreakup,
  remainingDue,
  todayISO,
} from "@/lib/gym-rules";
import type { DeviceUser, FingerSlot, Lead, Member, PaymentMode, PlanMode } from "@/lib/types";

import { useGym } from "./gym-context";
import { ActionButton, Field, Segmented } from "./ui-bits";
import { PassportPhotoCapture } from "./passport-photo-capture";

export const MODES = [
  { value: "UPI", label: "UPI" },
  { value: "Cash", label: "Cash" },
  { value: "Card", label: "Card" },
] as const satisfies readonly { value: PaymentMode; label: string }[];

const digits = (v: string) => v.replace(/\D/g, "");

export function MemberDialog({
  member,
  lead,
  deviceUser,
  onClose,
}: {
  member: Member | null;
  /** Enquiry being converted: pre-fills name and phone, and is marked Joined once saved. */
  lead: Lead | null;
  /** A fingerprint already on a machine: pre-fills the name and keeps its device UID. */
  deviceUser: DeviceUser | null;
  onClose: () => void;
}) {
  const { run, busy } = useGym();
  const { data: members = [] } = useMembers();
  const { data: plans = [] } = usePlans();
  const { data: bills = [] } = useBills();
  const editing = member !== null;

  const [name, setName] = useState(member?.name ?? lead?.name ?? deviceUser?.name ?? "");
  const [phone, setPhone] = useState(member?.phone ?? lead?.phone ?? "");
  const [email, setEmail] = useState(member?.email ?? "");
  const [address, setAddress] = useState(member?.address ?? "");
  // Blank until typed: a new member defaults to the next free biometric ID.
  const [uidText, setUidText] = useState<string | null>(
    member ? String(member.biometric_uid) : deviceUser ? String(deviceUser.uid) : null,
  );
  const [slot, setSlot] = useState<FingerSlot>(member?.finger_slot ?? "Right Index");
  const [rfid, setRfid] = useState(member?.rfid_card ?? "");
  const [pin, setPin] = useState(member?.backup_pin ?? "");
  const [planMode, setPlanMode] = useState<PlanMode>(member?.plan_mode ?? "plan");
  const [planId, setPlanId] = useState<number | null>(member?.plan_id ?? null);
  const [priceText, setPriceText] = useState<string | null>(
    member ? String(member.plan_price) : null,
  );
  const [paidText, setPaidText] = useState<string | null>(null);
  const [start, setStart] = useState(member?.start_date ?? todayISO());
  const [customExpiry, setCustomExpiry] = useState(member?.expiry_date ?? "");
  const [noExpiry, setNoExpiry] = useState(!member?.expiry_date);
  const [notes, setNotes] = useState(member?.notes ?? member?.custom_label ?? "");
  const [mode, setMode] = useState<PaymentMode>("UPI");
  const [reference, setReference] = useState("");
  const [autoFetch, setAutoFetch] = useState(true);
  const [tried, setTried] = useState(false);
  const [photoData, setPhotoData] = useState<string | null>(null);

  const nextUid = members.reduce((max, m) => Math.max(max, m.biometric_uid), 100) + 1;
  const uid = Number(uidText ?? nextUid);
  // Until the staff picks one: the member's current plan, lead's interest, or first plan.
  const plan =
    plans.find((p) => p.id === planId) ??
    (planId === null ? plans.find((p) => p.name === (member?.plan ?? lead?.interest)) : undefined) ??
    plans[0];
  const price = Number(
    priceText ?? (planMode === "custom" ? member?.plan_price ?? 0 : plan?.price ?? 0),
  );
  const gstRate = planMode === "plan" ? plan?.gst_rate ?? 0 : 0;
  const total = planMode === "custom" ? price : gstBreakup(price, gstRate).total;
  const paidToDate = member
    ? Math.max(
        member.imported_amount_paid ?? 0,
        bills
          .filter((bill) => bill.member_id === member.id)
          .reduce((sum, bill) => sum + bill.paid, 0),
      )
    : 0;
  const paid = editing ? paidToDate : Number(paidText ?? total);
  const memberPlan =
    member?.plan_id === null ? undefined : plans.find((item) => item.id === member?.plan_id);
  const previousTotal = member
    ? member.total_amount ??
      (member.plan_mode === "custom"
        ? member.plan_price
        : gstBreakup(member.plan_price, member.gst_rate ?? memberPlan?.gst_rate ?? 0).total)
    : 0;
  const dueAmount = editing
    ? Math.max(0, (member?.pending_due ?? 0) + total - previousTotal)
    : remainingDue(total, paid);
  const samePlan = Boolean(
    editing &&
      member.plan_mode !== "custom" &&
      planId === member.plan_id &&
      start === member.start_date,
  );
  const planExpiry =
    start && plan
      ? samePlan && member?.expiry_date
        ? member.expiry_date
        : addDaysISO(start, plan.duration_days)
      : "";
  const expiry = planMode === "custom" ? (noExpiry ? "" : customExpiry) : planExpiry;
  const validityBase = start > todayISO() ? start : todayISO();

  const errors = {
    name: name.trim() ? undefined : "Enter the member's name",
    phone: /^[6-9]\d{9}$/.test(phone) ? undefined : "Enter a 10-digit mobile number",
    uid: Number.isInteger(uid) && uid > 0 ? undefined : "Enter the ID used on the biometric machine",
    price:
      Number.isFinite(price) && price >= 0 && (planMode === "custom" || price > 0)
        ? undefined
        : planMode === "custom"
          ? "Enter a non-negative agreed amount"
          : "Enter the plan price",
    paid:
      editing || (Number.isFinite(paid) && paid >= 0 && paid <= total)
        ? undefined
        : "Amount paid must be between ₹0 and the total",
    plan: planMode === "custom" || plan ? undefined : "Add a membership plan first",
    start: start ? undefined : "Pick a start date",
    expiry:
      planMode !== "custom" || noExpiry || expiry
        ? undefined
        : "Pick a valid-until date or choose No Expiry",
    expiryOrder:
      planMode !== "custom" || noExpiry || !expiry || expiry >= start
        ? undefined
        : "Expiry Date cannot be before Start Date",
    pin: pin === "" || /^\d{4,8}$/.test(pin) ? undefined : "Use 4 to 8 digits",
  };
  const invalid = Object.values(errors).some(Boolean);
  const show = <K extends keyof typeof errors>(key: K) => (tried ? errors[key] : undefined);

  const save = async () => {
    setTried(true);
    if (invalid) return;
    const cleanName = name.trim();
    let saved = editing
      ? await run(
          "member-save",
          () =>
            api.updateMember(member.id, {
              name: cleanName,
              phone,
              email: email.trim(),
              address: address.trim(),
              biometric_uid: uid,
              finger_slot: slot,
              rfid_card: rfid.trim(),
              backup_pin: pin,
              plan_mode: planMode,
              plan_id: planMode === "plan" ? plan?.id ?? null : null,
              plan_price: price,
              total_amount: total,
              gst_rate: gstRate,
              start_date: start,
              expiry_date: planMode === "custom" ? (noExpiry ? null : customExpiry) : planExpiry,
              custom_label: planMode === "custom" ? notes.trim() : "",
              notes: notes.trim(),
            }),
          { loading: "Saving member…", success: `${cleanName} updated` },
        )
      : await run(
          "member-save",
          async () => {
            const created = await api.createMember({
              name: cleanName,
              phone,
              email: email.trim(),
              address: address.trim(),
              biometric_uid: uid,
              finger_slot: slot,
              rfid_card: rfid.trim(),
              backup_pin: pin,
              plan_mode: planMode,
              plan_id: planMode === "plan" ? plan?.id ?? null : null,
              plan_price: price,
              total_amount: total,
              gst_rate: gstRate,
              start_date: start,
              expiry_date: planMode === "custom" ? (noExpiry ? null : customExpiry) : planExpiry,
              custom_label: planMode === "custom" ? notes.trim() : "",
              notes: notes.trim(),
              amount_paid: paid,
              mode,
              reference: reference.trim(),
              auto_fetch_fingerprint: autoFetch,
              ...(photoData ? { photo_data: photoData } : {}),
            });
            if (lead) await api.updateLead(lead.id, { stage: "Joined", follow_up_date: null });
            return created;
          },
          {
            loading: autoFetch
              ? "Adding member and checking fingerprint support…"
              : "Adding member…",
            success: (created) =>
              [
                `${cleanName} added`,
                remainingDue(total, paid) > 0 ? `${formatINR(remainingDue(total, paid))} due` : "",
                autoFetch && !created.fingerprint_backed_up ? created.biometric_message : "",
              ]
                .filter(Boolean)
                .join(" — "),
          },
        );
    if (editing && saved && photoData) {
      saved = await run(
        "member-photo",
        () => api.uploadMemberPhoto(member.id, photoData),
        {
          loading: "Saving member photo…",
          success: "Member photo updated",
        },
      );
    }
    if (saved) onClose();
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{editing ? "Edit Member" : "Add Member"}</DialogTitle>
          <DialogDescription>
            {editing
              ? "Update the profile. Plans and payments are changed from Collect Payment."
              : lead
                ? `Converting the enquiry from ${lead.name}. Take the first payment and link the fingerprint.`
                : deviceUser
                  ? `Creating a profile for device user ${deviceUser.uid}. The fingerprint already on the machine is kept.`
                  : "Create the membership, take the first payment and link the fingerprint."}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap items-center gap-4 rounded-lg border bg-muted/30 p-3">
          <PassportPhotoCapture
            value={photoData}
            photoUrl={member?.photo_url ?? null}
            onChange={setPhotoData}
          />
          <p className="max-w-sm text-xs text-muted-foreground">
            Capture a passport-style portrait or upload an image. The photo is cropped to 3:4 and
            stored locally with the member profile.
          </p>
        </div>

        <div className="grid grid-cols-6 gap-3">
          <Field label="Name" htmlFor="m-name" error={show("name")} className="col-span-6">
            <Input id="m-name" value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Phone (+91)" htmlFor="m-phone" error={show("phone")} className="col-span-3">
            <Input
              id="m-phone"
              inputMode="numeric"
              maxLength={10}
              value={phone}
              onChange={(e) => setPhone(digits(e.target.value))}
            />
          </Field>
          <Field label="Email (optional)" htmlFor="m-email" className="col-span-3">
            <Input
              id="m-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </Field>
          <Field label="Address (optional)" htmlFor="m-address" className="col-span-6">
            <Input
              id="m-address"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
            />
          </Field>
          <Field label="Biometric Device UID" htmlFor="m-uid" error={show("uid")} className="col-span-3">
            <Input
              id="m-uid"
              inputMode="numeric"
              value={uidText ?? String(nextUid)}
              onChange={(e) => setUidText(digits(e.target.value))}
            />
          </Field>
          <Field label="Finger Slot" className="col-span-2">
            <Select
              value={slot}
              onValueChange={(v) => setSlot(FINGER_SLOTS.find((s) => s === v) ?? "Right Index")}
            >
              <SelectTrigger aria-label="Finger Slot" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {FINGER_SLOTS.map((s) => (
                  <SelectItem key={s} value={s}>
                    {s}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="RFID Card No. (optional)" htmlFor="m-rfid" className="col-span-2">
            <Input
              id="m-rfid"
              className="font-mono"
              value={rfid}
              onChange={(e) => setRfid(e.target.value)}
            />
          </Field>
          <Field label="Backup PIN (optional)" htmlFor="m-pin" error={show("pin")} className="col-span-2">
            <Input
              id="m-pin"
              inputMode="numeric"
              maxLength={8}
              className="font-mono"
              value={pin}
              onChange={(e) => setPin(digits(e.target.value))}
            />
          </Field>

          <div className="col-span-6 flex flex-col gap-2">
            <p className="text-xs font-medium text-muted-foreground">Membership / Billing Mode</p>
            <Segmented
              label="Membership billing mode"
              value={planMode}
              options={[
                { value: "plan", label: "Select Plan" },
                { value: "custom", label: "Custom Amount (No Plan)" },
              ]}
              onChange={(nextMode) => {
                setPlanMode(nextMode);
                setPriceText(
                  nextMode === "custom" ? (member ? String(member.plan_price) : "0") : null,
                );
                setPaidText(null);
                if (nextMode === "custom" && member) {
                  setCustomExpiry(member.expiry_date ?? "");
                  setNoExpiry(!member.expiry_date);
                }
              }}
            />
          </div>

          {planMode === "plan" ? (
            <>
              <Field label="Select Plan" className="col-span-3" error={show("plan")}>
                <Select
                  value={plan ? String(plan.id) : ""}
                  onValueChange={(value) => {
                    setPlanId(Number(value));
                    setPriceText(null);
                    setPaidText(null);
                  }}
                >
                  <SelectTrigger aria-label="Select Plan">
                    <SelectValue placeholder="Choose a package" />
                  </SelectTrigger>
                  <SelectContent>
                    {plans.map((item) => (
                      <SelectItem key={item.id} value={String(item.id)}>
                        {item.name} · {formatINR(item.price)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field
                label="Plan Price (₹)"
                htmlFor="m-price"
                error={show("price")}
                hint={gstRate > 0 ? `+ ${gstRate}% GST = ${formatINR(total)}` : undefined}
                className="col-span-3"
              >
                <Input
                  id="m-price"
                  inputMode="numeric"
                  className="tabular-nums"
                  value={priceText ?? String(plan?.price ?? "")}
                  onChange={(event) => {
                    setPriceText(digits(event.target.value));
                    setPaidText(null);
                  }}
                />
              </Field>
              <Field
                label="Start Date"
                htmlFor="m-start"
                error={show("start")}
                hint={planExpiry ? `Expires ${formatDate(planExpiry)}` : undefined}
                className="col-span-6"
              >
                <Input
                  id="m-start"
                  type="date"
                  value={start}
                  onChange={(event) => setStart(event.target.value)}
                />
              </Field>
            </>
          ) : (
            <>
              <Field
                label="Total Agreed Amount (₹)"
                htmlFor="m-price"
                error={show("price")}
                className="col-span-3"
              >
                <Input
                  id="m-price"
                  inputMode="numeric"
                  className="tabular-nums"
                  value={priceText ?? String(member?.plan_price ?? 0)}
                  onChange={(event) => {
                    setPriceText(digits(event.target.value));
                    setPaidText(null);
                  }}
                />
              </Field>
              <Field label="Start Date" htmlFor="m-start" error={show("start")} className="col-span-3">
                <Input
                  id="m-start"
                  type="date"
                  value={start}
                  onChange={(event) => setStart(event.target.value)}
                />
              </Field>
              <Field
                label="Valid Until"
                htmlFor="m-expiry"
                error={show("expiry") ?? show("expiryOrder")}
                hint={noExpiry ? "This membership will not expire automatically." : undefined}
                className="col-span-6"
              >
                <Input
                  id="m-expiry"
                  type="date"
                  min={start}
                  value={noExpiry ? "" : customExpiry}
                  disabled={noExpiry}
                  onChange={(event) => {
                    setCustomExpiry(event.target.value);
                    setNoExpiry(false);
                  }}
                />
                <div className="flex flex-wrap gap-2 pt-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setCustomExpiry(addDaysISO(validityBase, 15));
                      setNoExpiry(false);
                    }}
                  >
                    +15 Days
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setCustomExpiry(addMonthsISO(validityBase, 1));
                      setNoExpiry(false);
                    }}
                  >
                    +1 Month
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setCustomExpiry(addMonthsISO(validityBase, 3));
                      setNoExpiry(false);
                    }}
                  >
                    +3 Months
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={noExpiry ? "secondary" : "outline"}
                    onClick={() => {
                      setCustomExpiry("");
                      setNoExpiry(true);
                    }}
                  >
                    No Expiry / Open
                  </Button>
                </div>
              </Field>
              <Field
                label="Note / Label (optional)"
                htmlFor="m-notes"
                className="col-span-6"
              >
                <Input
                  id="m-notes"
                  placeholder="Friend / Family / Custom deal"
                  value={notes}
                  onChange={(event) => setNotes(event.target.value)}
                />
              </Field>
            </>
          )}

          {!editing ? (
            <Field
              label="Amount Paid Now (₹)"
              htmlFor="m-paid"
              error={show("paid")}
              hint={planMode === "custom" ? "Enter ₹0 for a complimentary membership" : undefined}
              className="col-span-2"
            >
              <Input
                id="m-paid"
                inputMode="numeric"
                className="tabular-nums"
                value={paidText ?? String(total)}
                onChange={(event) => setPaidText(digits(event.target.value))}
              />
            </Field>
          ) : (
            <div className="col-span-2 space-y-1.5">
              <p className="text-xs font-medium text-muted-foreground">Paid to Date</p>
              <p className="flex h-9 items-center rounded-md border bg-muted px-3 text-sm tabular-nums">
                {formatINR(paid)}
              </p>
            </div>
          )}
          <div className="col-span-2 space-y-1.5">
            <p className="text-xs font-medium text-muted-foreground">
              {editing ? "Due Amount" : "Remaining Due"}
            </p>
            <p
              data-testid="remaining-due"
              className={`flex h-9 items-center rounded-md border bg-muted px-3 text-sm font-semibold tabular-nums ${
                dueAmount > 0 ? "text-destructive" : "text-success"
              }`}
            >
              {formatINR(dueAmount)}
            </p>
          </div>
          {!editing ? (
            <>
              <div className="col-span-2 space-y-1.5">
                <p className="text-xs font-medium text-muted-foreground">Payment Mode</p>
                <Segmented label="Payment Mode" value={mode} options={MODES} onChange={setMode} />
              </div>
              <Field label="Reference ID (optional)" htmlFor="m-ref" className="col-span-6">
                <Input
                  id="m-ref"
                  placeholder="UPI transaction ID or card slip number"
                  value={reference}
                  onChange={(event) => setReference(event.target.value)}
                />
              </Field>
              <label className="col-span-6 flex cursor-pointer items-center gap-2.5 rounded-lg border bg-muted/50 px-3 py-2.5 text-sm">
                <Checkbox checked={autoFetch} onCheckedChange={(value) => setAutoFetch(value === true)} />
                Auto-fetch fingerprint template from biometric device
              </label>
            </>
          ) : null}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <ActionButton loading={busy.has("member-save")} onClick={save}>
            {editing ? "Save Changes" : "Add Member"}
          </ActionButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
