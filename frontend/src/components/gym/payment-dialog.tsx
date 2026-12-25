import { Info, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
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
import { Switch } from "@/components/ui/switch";
import { useMembers, usePlans } from "@/hooks/use-gym-data";
import { api } from "@/lib/api";
import {
  addDaysISO,
  addMonthsISO,
  formatDate,
  formatINR,
  formatPhone,
  gstBreakup,
  memberStatus,
  remainingDue,
  renewalExpiry,
  todayISO,
} from "@/lib/gym-rules";
import type { PaymentMode, PlanMode } from "@/lib/types";

import { useGym } from "./gym-context";
import { MODES } from "./member-dialog";
import { MemberSearch } from "./member-search";
import { ActionButton, Field, Initials, Segmented } from "./ui-bits";

type Kind = "renewal" | "due";
const digits = (v: string) => v.replace(/\D/g, "");

function Line({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={`flex justify-between ${strong ? "font-semibold text-foreground" : ""}`}>
      <dt>{label}</dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  );
}

export function PaymentDialog({
  initialMemberId,
  initialKind,
  onClose,
}: {
  initialMemberId: number | null;
  initialKind: Kind | null;
  onClose: () => void;
}) {
  const { run, busy } = useGym();
  const { data: members = [] } = useMembers();
  const [memberId, setMemberId] = useState(initialMemberId);
  const [kindChoice, setKindChoice] = useState<Kind | null>(initialKind);
  const { data: plans = [] } = usePlans();
  const [planMode, setPlanMode] = useState<PlanMode>("plan");
  const [planId, setPlanId] = useState<number | null>(null);
  const [priceText, setPriceText] = useState<string | null>(null);
  const [customExpiry, setCustomExpiry] = useState("");
  const [noExpiry, setNoExpiry] = useState(false);
  const [customLabel, setCustomLabel] = useState("");
  // Until the switch is touched, GST follows the plan's own GST %.
  const [gstChoice, setGstChoice] = useState<boolean | null>(null);
  const [amountText, setAmountText] = useState<string | null>(null);
  const [mode, setMode] = useState<PaymentMode>("UPI");
  const [reference, setReference] = useState("");
  const [tried, setTried] = useState(false);
  const initializedMemberId = useRef<number | null>(null);

  const member = members.find((m) => m.id === memberId);
  const today = todayISO();
  const due = member?.pending_due ?? 0;
  // With a due and a plan that is still running, settling the due is the likelier job.
  const defaultKind: Kind =
    member &&
    due > 0 &&
    memberStatus(member) !== "expiring" &&
    (!member.expiry_date || member.expiry_date >= today)
      ? "due"
      : "renewal";
  const kind: Kind = due > 0 ? (kindChoice ?? defaultKind) : "renewal";

  const plan =
    planMode === "plan"
      ? plans.find((p) => p.id === (planId ?? member?.plan_id)) ?? plans[0]
      : undefined;
  const gst = planMode === "plan" && (gstChoice ?? plan?.gst_rate === 18);
  const price = Number(
    priceText ??
      (planMode === "custom"
        ? member?.plan_mode === "custom"
          ? member.plan_price
          : 0
        : plan?.price ?? 0),
  );
  const bill = gstBreakup(price, gst ? 18 : 0);
  const renewalTotal = planMode === "custom" ? price : bill.total;
  const payable = kind === "due" ? due : renewalTotal;
  const amount = Number(amountText ?? payable);
  const balance = remainingDue(payable, amount);
  const newExpiry =
    member && plan ? renewalExpiry(member.expiry_date, today, plan.duration_days) : "";
  const renewalBase =
    member?.expiry_date && member.expiry_date > today ? member.expiry_date : today;

  useEffect(() => {
    if (
      !member ||
      member.id !== initialMemberId ||
      initializedMemberId.current === member.id
    ) {
      return;
    }
    initializedMemberId.current = member.id;
    const initialMode = member.plan_mode ?? "plan";
    setPlanMode(initialMode);
    setPlanId(member.plan_id);
    setPriceText(initialMode === "custom" ? String(member.plan_price) : null);
    setCustomExpiry(member.expiry_date ?? "");
    setNoExpiry(!member.expiry_date);
    setCustomLabel(member.custom_label ?? member.notes ?? "");
  }, [initialMemberId, member]);

  const error = !member
    ? "Select a member"
    : !Number.isFinite(amount) || amount < 0 || (kind === "due" && amount === 0)
      ? "Enter the amount received"
      : amount > payable
        ? `Cannot be more than ${formatINR(payable)}`
        : kind === "renewal" && (!Number.isFinite(price) || price < 0 || (planMode === "plan" && price === 0))
          ? planMode === "custom" ? "Enter a non-negative agreed amount" : "Enter the plan price"
          : kind === "renewal" && planMode === "plan" && !plan
            ? "Add a membership plan first"
            : kind === "renewal" &&
                planMode === "custom" &&
                !noExpiry &&
                (!customExpiry || customExpiry < today)
              ? "Choose a valid-until date or No Expiry"
              : undefined;

  const reset = (next: () => void) => {
    next();
    setAmountText(null);
  };

  const save = async () => {
    setTried(true);
    if (error || !member) return;
    const saved = await run(
      "payment",
      () =>
        api.createPayment({
          member_id: member.id,
          kind,
          plan_id: kind === "due" ? member.plan_id : planMode === "plan" ? plan?.id ?? null : null,
          plan_price: price,
          gst_rate: gst && kind === "renewal" && planMode === "plan" ? 18 : 0,
          plan_mode: planMode,
          total_amount: planMode === "custom" ? price : renewalTotal,
          ...(kind === "renewal" && planMode === "custom"
            ? {
                expiry_date: noExpiry ? null : customExpiry,
                custom_label: customLabel.trim(),
                notes: customLabel.trim(),
              }
            : {}),
          amount_paid: amount,
          mode,
          reference: reference.trim(),
          payment_date: today,
        }),
      {
        loading: "Saving payment, unblocking fingerprint and sending WhatsApp receipt…",
        success: (b) =>
          `${formatINR(b.paid)} received from ${member.name} · ${b.invoice_no}${
            b.balance > 0 ? ` · ${formatINR(b.balance)} still due` : ""
          }`,
      },
    );
    if (saved) onClose();
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>Collect Payment / Clear Due</DialogTitle>
          <DialogDescription>
            Settle a pending due or raise a new renewal bill for a member.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          {member ? (
            <div className="flex items-center gap-3 rounded-lg border bg-muted/50 px-3 py-2">
              <Initials name={member.name} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{member.name}</p>
                <p className="font-mono text-xs text-muted-foreground">
                  {formatPhone(member.phone)} · {member.plan} till {formatDate(member.expiry_date)}
                </p>
              </div>
              <p className="text-right text-xs text-muted-foreground">
                Pending due
                <span
                  className={`block text-sm font-semibold tabular-nums ${due > 0 ? "text-destructive" : "text-foreground"}`}
                >
                  {formatINR(due)}
                </span>
              </p>
              <Button
                size="icon"
                variant="ghost"
                className="size-7"
                aria-label="Choose another member"
                onClick={() =>
                  reset(() => {
                    setMemberId(null);
                    setKindChoice(null);
                    setPlanMode("plan");
                    setPlanId(null);
                    setGstChoice(null);
                    setPriceText(null);
                    setCustomExpiry("");
                    setNoExpiry(false);
                    setCustomLabel("");
                  })
                }
              >
                <X />
              </Button>
            </div>
          ) : (
            <Field label="Member" error={tried ? "Select a member" : undefined}>
              <MemberSearch
                label="Select member"
                placeholder="Search name, phone or biometric ID"
                onPick={(picked) =>
                  reset(() => {
                    setMemberId(picked.id);
                    setPlanMode(picked.plan_mode ?? "plan");
                    setPlanId(picked.plan_id);
                    setPriceText(
                      picked.plan_mode === "custom" ? String(picked.plan_price) : null,
                    );
                    setCustomExpiry(picked.expiry_date ?? "");
                    setNoExpiry(!picked.expiry_date);
                    setCustomLabel(picked.custom_label ?? picked.notes ?? "");
                    setKindChoice(null);
                    setGstChoice(null);
                  })
                }
              />
            </Field>
          )}

          {member && due > 0 ? (
            <Segmented
              label="What is this payment for"
              value={kind}
              options={[
                { value: "due", label: `Settle pending due (${formatINR(due)})` },
                { value: "renewal", label: "New renewal bill" },
              ]}
              onChange={(k) => reset(() => setKindChoice(k))}
            />
          ) : null}

          {member && kind === "renewal" ? (
            <div className="space-y-3">
              <Segmented
                label="Renewal billing mode"
                value={planMode}
                options={[
                  { value: "plan", label: "Select Plan" },
                  { value: "custom", label: "Custom Amount (No Plan)" },
                ]}
                onChange={(nextMode) =>
                  reset(() => {
                    setPlanMode(nextMode);
                    setPlanId(nextMode === "plan" ? member.plan_id : null);
                    setPriceText(
                      nextMode === "custom"
                        ? member.plan_mode === "custom"
                          ? String(member.plan_price)
                          : "0"
                        : null,
                    );
                    setGstChoice(null);
                    if (nextMode === "custom") {
                      setCustomExpiry(member.expiry_date ?? "");
                      setNoExpiry(!member.expiry_date);
                      setCustomLabel(member.custom_label ?? member.notes ?? "");
                    }
                  })
                }
              />
              <div className="grid grid-cols-2 gap-3">
                {planMode === "plan" ? (
                  <>
                    <Field label="Plan">
                      <Select
                        value={plan ? String(plan.id) : ""}
                        onValueChange={(value) =>
                          reset(() => {
                            setPlanId(Number(value));
                            setGstChoice(null);
                            setPriceText(null);
                          })
                        }
                      >
                        <SelectTrigger aria-label="Plan">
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
                    <Field label="Plan Price (₹)" htmlFor="p-price">
                      <Input
                        id="p-price"
                        inputMode="numeric"
                        className="tabular-nums"
                        value={priceText ?? String(plan?.price ?? "")}
                        onChange={(event) =>
                          reset(() => setPriceText(digits(event.target.value)))
                        }
                      />
                    </Field>
                    <label className="col-span-2 flex cursor-pointer items-center justify-between gap-3 rounded-lg border px-3 py-2 text-sm">
                      <span>
                        Add 18% GST
                        <span className="block text-xs text-muted-foreground">
                          Split as 9% CGST + 9% SGST on the invoice
                        </span>
                      </span>
                      <Switch
                        aria-label="Add 18% GST"
                        checked={gst}
                        onCheckedChange={(value) => reset(() => setGstChoice(value))}
                      />
                    </label>
                  </>
                ) : (
                  <>
                    <Field label="Total Agreed Amount (₹)" htmlFor="p-price">
                      <Input
                        id="p-price"
                        inputMode="numeric"
                        className="tabular-nums"
                        value={priceText ?? String(member.plan_mode === "custom" ? member.plan_price : 0)}
                        onChange={(event) =>
                          reset(() => setPriceText(digits(event.target.value)))
                        }
                      />
                    </Field>
                    <Field label="Note / Label (optional)" htmlFor="p-custom-label">
                      <Input
                        id="p-custom-label"
                        placeholder="Friend / Family / Custom deal"
                        value={customLabel}
                        onChange={(event) => setCustomLabel(event.target.value)}
                      />
                    </Field>
                    <Field label="Valid Until" htmlFor="p-expiry" className="col-span-2">
                      <Input
                        id="p-expiry"
                        type="date"
                        min={today}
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
                            setCustomExpiry(addDaysISO(renewalBase, 15));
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
                            setCustomExpiry(addMonthsISO(renewalBase, 1));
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
                            setCustomExpiry(addMonthsISO(renewalBase, 3));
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
                  </>
                )}
                <dl className="col-span-2 space-y-1 rounded-lg border bg-muted/50 px-3 py-2 text-sm text-muted-foreground">
                  <Line label="Subtotal" value={formatINR(price)} />
                  {planMode === "plan" && gst ? (
                    <>
                      <Line label="CGST 9%" value={formatINR(bill.cgst)} />
                      <Line label="SGST 9%" value={formatINR(bill.sgst)} />
                    </>
                  ) : null}
                  <Line label="Bill total" value={formatINR(renewalTotal)} strong />
                  <Line
                    label="New expiry date"
                    value={
                      planMode === "custom"
                        ? noExpiry
                          ? "No Expiry"
                          : formatDate(customExpiry || null)
                        : newExpiry
                          ? formatDate(newExpiry)
                          : "—"
                    }
                  />
                </dl>
              </div>
            </div>
          ) : null}

          {member ? (
            <div className="grid grid-cols-2 gap-3">
              <Field
                label="Amount Received (₹)"
                htmlFor="p-amount"
                error={tried ? error : undefined}
                hint={kind === "due" ? "Part payment is fine" : "Less than the total leaves a due"}
              >
                <Input
                  id="p-amount"
                  inputMode="numeric"
                  className="tabular-nums"
                  value={amountText ?? String(payable)}
                  onChange={(e) => setAmountText(digits(e.target.value))}
                />
              </Field>
              <div className="space-y-1.5">
                <p className="text-xs font-medium text-muted-foreground">
                  {kind === "due" ? "Due Left After This" : "Balance Due on This Bill"}
                </p>
                <p
                  data-testid="payment-balance"
                  className={`flex h-9 items-center rounded-md border bg-muted px-3 text-sm font-semibold tabular-nums ${balance > 0 ? "text-destructive" : "text-success"}`}
                >
                  {formatINR(balance)}
                </p>
              </div>
              <div className="space-y-1.5">
                <p className="text-xs font-medium text-muted-foreground">Payment Mode</p>
                <Segmented label="Payment Mode" value={mode} options={MODES} onChange={setMode} />
              </div>
              <Field label="Reference ID" htmlFor="p-ref">
                <Input
                  id="p-ref"
                  placeholder="UPI txn ID / card slip no."
                  value={reference}
                  onChange={(e) => setReference(e.target.value)}
                />
              </Field>
            </div>
          ) : null}

          <p className="flex gap-2 rounded-lg bg-accent px-3 py-2 text-xs text-accent-foreground">
            <Info className="mt-px size-3.5 shrink-0" />
            Saving payment auto-updates dues, unblocks fingerprint on biometric machine, and sends
            WhatsApp receipt.
          </p>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <ActionButton loading={busy.has("payment")} onClick={save}>
            Save Payment
          </ActionButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
