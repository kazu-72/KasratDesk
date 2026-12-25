import { format } from "date-fns";
import {
  Fingerprint,
  IndianRupee,
  Lock,
  LockOpen,
  MessageCircle,
  Pencil,
  Snowflake,
  Sun,
  Trash2,
} from "lucide-react";
import type { ReactNode } from "react";

import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { useMemberDetails } from "@/hooks/use-gym-data";
import { API_BASE, api } from "@/lib/api";
import {
  checkinBadge,
  daysLabel,
  formatDate,
  formatINR,
  formatPhone,
  memberStatus,
} from "@/lib/gym-rules";
import type { MemberDetails } from "@/lib/types";

import { useGym } from "./gym-context";
import { ActionButton, Initials, MemberStatusPill, StatusPill } from "./ui-bits";

export function MemberDrawer({
  memberId,
  onClose,
}: {
  memberId: number | null;
  onClose: () => void;
}) {
  const { data: member, isLoading, isError } = useMemberDetails(memberId);

  return (
    <Sheet open={memberId !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent side="right" className="w-[480px] gap-0 overflow-y-auto p-0 sm:max-w-[480px]">
        {member ? (
          <DrawerBody member={member} />
        ) : isError ? (
          <p role="alert" className="p-5 text-sm text-destructive">
            Could not load this member profile.
          </p>
        ) : isLoading ? (
          <p className="p-5 text-sm text-muted-foreground">Loading member profile…</p>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-t px-5 py-4">
      <h3 className="mb-2 text-xs font-semibold tracking-wider text-muted-foreground uppercase">
        {title}
      </h3>
      {children}
    </section>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm font-medium tabular-nums">{children}</dd>
    </div>
  );
}

function DrawerBody({ member: m }: { member: MemberDetails }) {
  const {
    run,
    busy,
    openPayment,
    openMember,
    openInvoice,
    openEnroll,
    remind,
    toggleBlock,
    requestMemberDeletion,
  } = useGym();
  const status = memberStatus(m);
  const photoSrc = m.photo_url
    ? m.photo_url.startsWith("data:")
      ? m.photo_url
      : `${API_BASE.replace(/\/api$/, "")}${m.photo_url}`
    : null;

  return (
    <>
      <SheetHeader className="space-y-0 px-5 pt-5 pb-4 text-left">
        <div className="flex items-center gap-3 pr-8">
          <div className="aspect-[3/4] w-16 shrink-0 overflow-hidden rounded-md border bg-muted">
            {photoSrc ? (
              <img src={photoSrc} alt={`${m.name} passport portrait`} className="size-full object-cover" />
            ) : (
              <Initials name={m.name} className="size-full rounded-none text-sm" />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <SheetTitle className="truncate text-base">{m.name}</SheetTitle>
            <SheetDescription className="font-mono text-xs">
              Member #{m.id} · {formatPhone(m.phone)} · Biometric ID {m.biometric_uid}
            </SheetDescription>
            {m.email ? <p className="truncate text-xs text-muted-foreground">{m.email}</p> : null}
          </div>
          <MemberStatusPill member={m} />
        </div>
        <div className="flex flex-wrap gap-2 pt-4">
          <ActionButton size="sm" icon={<IndianRupee />} onClick={() => openPayment(m.id)}>
            Collect Payment
          </ActionButton>
          <ActionButton
            size="sm"
            variant="outline"
            onClick={() => openPayment(m.id, "renewal")}
          >
            Renew Plan
          </ActionButton>
          <ActionButton
            size="sm"
            variant="outline"
            icon={<MessageCircle className="text-success" />}
            loading={busy.has(`wa-${m.id}`)}
            onClick={() => remind(m, m.pending_due > 0 && status === "active" ? "due" : "renewal")}
          >
            WhatsApp Reminder
          </ActionButton>
          <ActionButton size="sm" variant="outline" icon={<Pencil />} onClick={() => openMember(m)}>
            Edit / Update Photo
          </ActionButton>
          <ActionButton
            size="sm"
            variant="destructive"
            icon={<Trash2 />}
            onClick={() => requestMemberDeletion(m)}
          >
            Delete Member
          </ActionButton>
        </div>
      </SheetHeader>

      <Section title="Plan Validity">
        <dl className="grid grid-cols-3 gap-x-4 gap-y-3">
          <Fact label="Plan">
            <span className="flex flex-wrap items-center gap-2">
              {m.plan}
              {m.plan_mode === "custom" ? (
                <StatusPill tone="neutral">Custom / No Plan</StatusPill>
              ) : null}
            </span>
          </Fact>
          <Fact label="Started">{formatDate(m.start_date)}</Fact>
          <Fact label="Expires">{formatDate(m.expiry_date)}</Fact>
          <Fact label="Validity">
            {m.frozen && m.frozen_on ? `Paused since ${formatDate(m.frozen_on)}` : daysLabel(m.expiry_date)}
          </Fact>
          <Fact label="Plan Price">{formatINR(m.plan_price)}</Fact>
          <Fact label="Total Paid">{formatINR(m.total_paid)}</Fact>
          <Fact label="Pending Due">
            <span className={m.pending_due > 0 ? "text-destructive" : undefined}>
              {formatINR(m.pending_due)}
            </span>
          </Fact>
        </dl>
        <div className="mt-3 flex items-center gap-3 rounded-lg border bg-muted/50 p-3">
          <p className="min-w-0 flex-1 text-xs text-muted-foreground">
            {m.frozen
              ? "Unfreezing adds the paused days back to the expiry date and restores fingerprint access."
              : "Freezing pauses the remaining days and blocks the fingerprint on the biometric machine."}
          </p>
          <ActionButton
            size="sm"
            variant="outline"
            icon={m.frozen ? <Sun /> : <Snowflake />}
            loading={busy.has(`freeze-${m.id}`)}
            onClick={() =>
              run(
                `freeze-${m.id}`,
                async () => {
                  if (m.frozen) await api.unfreezeMember(m.id);
                  else await api.freezeMember(m.id);
                },
                m.frozen
                  ? {
                      loading: `Resuming ${m.name}'s membership…`,
                      success: `${m.name}'s membership is running again`,
                    }
                  : {
                      loading: `Freezing ${m.name} and blocking the fingerprint…`,
                      success: `${m.name}'s membership is frozen and blocked on the machine`,
                    },
              )
            }
          >
            {m.frozen ? "Unfreeze Membership" : "Freeze Membership"}
          </ActionButton>
        </div>
      </Section>

      {m.address ? (
        <Section title="Address">
          <p className="text-sm">{m.address}</p>
        </Section>
      ) : null}

      <Section title="Biometric">
        <div className="flex flex-wrap items-center gap-2">
          <StatusPill tone={m.fingerprint_backed_up ? "success" : "warning"}>
            Fingerprint {m.fingerprint_backed_up ? "Backed Up in Local Vault" : "Missing"}
          </StatusPill>
          <StatusPill tone={m.access_blocked ? "danger" : "success"}>
            Access {m.access_blocked ? "Blocked" : "Allowed"}
          </StatusPill>
          <dl className="grid basis-full grid-cols-4 gap-x-4 py-1">
            <Fact label="Device UID">
              <span className="font-mono">{m.biometric_uid}</span>
            </Fact>
            <Fact label="Finger Slot">{m.finger_slot}</Fact>
            <Fact label="RFID Card">
              {m.rfid_card ? <span className="font-mono">{m.rfid_card}</span> : "Not set"}
            </Fact>
            <Fact label="Backup PIN">
              {m.backup_pin ? <span className="font-mono">{m.backup_pin}</span> : "Not set"}
            </Fact>
          </dl>
          <p className="basis-full text-xs text-muted-foreground">
            Enroll the member on the terminal using this Biometric ID, then verify the ID here. Blocking access does not erase the terminal template.
          </p>
          <ActionButton size="sm" icon={<Fingerprint />} onClick={() => openEnroll(m)}>
            Enroll on Machine
          </ActionButton>
          <ActionButton
            size="sm"
            variant="outline"
            icon={<Fingerprint />}
            loading={busy.has(`backup-${m.id}`)}
            onClick={() =>
              run(`backup-${m.id}`, () => api.backupFingerprint(m.id), {
                loading: `Copying ${m.name}'s fingerprint template from the machine…`,
                success: `Fingerprint backup saved for ${m.name}`,
              })
            }
          >
            Backup Fingerprint
          </ActionButton>
          <ActionButton
            size="sm"
            variant="outline"
            icon={m.access_blocked ? <LockOpen /> : <Lock />}
            loading={busy.has(`block-${m.id}`)}
            disabled={m.frozen}
            onClick={() => toggleBlock(m)}
          >
            {m.access_blocked ? "Unblock" : "Block"}
          </ActionButton>
        </div>
      </Section>

      <Section title="Payment & Due History">
        {m.recent_payments.length === 0 ? (
          <p className="text-sm text-muted-foreground">No payments recorded.</p>
        ) : (
          <ul className="divide-y rounded-lg border">
            {m.recent_payments.map((b) => (
              <li key={b.id}>
                <button
                  type="button"
                  onClick={() => openInvoice(b)}
                  className="flex w-full cursor-pointer items-center gap-3 px-3 py-2 text-left text-sm hover:bg-muted/60"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">
                      {b.kind} · {b.plan}
                    </span>
                    <span className="block font-mono text-xs text-muted-foreground">
                      {b.invoice_no} · {formatDate(b.date)} · {b.mode}
                    </span>
                  </span>
                  <span className="text-right tabular-nums">
                    <span className="block font-semibold">{formatINR(b.paid)}</span>
                    {b.balance > 0 ? (
                      <span className="block text-xs text-destructive">
                        Due {formatINR(b.balance)}
                      </span>
                    ) : null}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Attendance Log">
        {m.recent_attendance.length === 0 ? (
          <p className="text-sm text-muted-foreground">No check-ins recorded.</p>
        ) : (
          <ul className="divide-y rounded-lg border">
            {m.recent_attendance.map((c) => {
              const badge = checkinBadge(c);
              return (
                <li key={c.id} className="flex items-center gap-3 px-3 py-1.5 text-sm">
                  <span className="flex-1 font-mono text-xs">
                    {format(new Date(c.punch_time), "EEE, d MMM · hh:mm a")}
                  </span>
                  <span className="text-xs text-muted-foreground">{c.method}</span>
                  <StatusPill tone={badge.tone}>{badge.label}</StatusPill>
                </li>
              );
            })}
          </ul>
        )}
      </Section>
    </>
  );
}
