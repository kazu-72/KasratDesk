import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle } from "lucide-react";
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { toast } from "sonner";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { GYM_KEY } from "@/hooks/use-gym-data";
import { api } from "@/lib/api";
import type { Bill, DeviceUser, Lead, Member, ReminderType } from "@/lib/types";

import { EnquiryDialog } from "./enquiry-dialog";
import { EnrollDialog } from "./enroll-dialog";
import { InvoiceDialog } from "./invoice-dialog";
import { MemberDialog } from "./member-dialog";
import { MemberDrawer } from "./member-drawer";
import { PaymentDialog } from "./payment-dialog";
import { ActionButton } from "./ui-bits";

interface RunMessages<T> {
  loading: string;
  success: string | ((result: T) => string);
}

interface GymContextValue {
  /** Keys of actions currently running, e.g. "block-12"; drives button spinners. */
  busy: ReadonlySet<string>;
  /** Runs an action with a loading → success/error toast and refreshes all data. */
  run: <T>(key: string, fn: () => Promise<T>, messages: RunMessages<T>) => Promise<T | undefined>;
  openPayment: (memberId?: number, kind?: "renewal" | "due") => void;
  /** No member = add a new one; a member = edit their profile. */
  openMember: (member?: Member) => void;
  requestMemberDeletion: (member: Member) => void;
  openDrawer: (memberId: number) => void;
  openInvoice: (bill: Bill) => void;
  openEnquiry: () => void;
  /** Opens Add Member pre-filled from an enquiry; saving marks the enquiry Joined. */
  convertLead: (lead: Lead) => void;
  /** Opens Add Member pre-filled with a user found on a biometric device. */
  createFromDeviceUser: (user: DeviceUser) => void;
  /** Opens on-terminal enrollment instructions and verifies the member ID. */
  openEnroll: (member: Member) => void;
  remind: (member: Member, type: ReminderType) => void;
  toggleBlock: (member: Member) => void;
  /** Opens a wa.me link returned by the engine; cloud mode returns none. */
  openWhatsApp: (url: string | undefined) => void;
}

const GymContext = createContext<GymContextValue | null>(null);

export function useGym() {
  const value = useContext(GymContext);
  if (!value) throw new Error("useGym must be used inside GymProvider");
  return value;
}

function openWhatsApp(url: string | undefined) {
  if (!url) return;
  const opened = window.open(url, "_blank", "noopener,noreferrer");
  if (!opened) {
    toast("WhatsApp link is ready", {
      action: { label: "Open WhatsApp", onClick: () => window.open(url, "_blank") },
    });
  }
}

export function GymProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [payment, setPayment] = useState<{
    nonce: number;
    memberId: number | null;
    kind: "renewal" | "due" | null;
  } | null>(null);
  const [memberForm, setMemberForm] = useState<{
    nonce: number;
    member: Member | null;
    lead: Lead | null;
    deviceUser: DeviceUser | null;
  } | null>(
    null,
  );
  const [drawerId, setDrawerId] = useState<number | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Member | null>(null);
  const [removeDeleteTargetFromDevice, setRemoveDeleteTargetFromDevice] = useState(false);
  const [invoice, setInvoice] = useState<Bill | null>(null);
  const [enquiry, setEnquiry] = useState<number | null>(null);
  const [enroll, setEnroll] = useState<Member | null>(null);

  const run = useCallback(
    async <T,>(key: string, fn: () => Promise<T>, messages: RunMessages<T>) => {
      setBusy((prev) => new Set(prev).add(key));
      const id = toast.loading(messages.loading);
      try {
        const result = await fn();
        const text =
          typeof messages.success === "function" ? messages.success(result) : messages.success;
        toast.success(text, { id });
        await queryClient.invalidateQueries({ queryKey: GYM_KEY });
        return result;
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "Something went wrong", { id });
        return undefined;
      } finally {
        setBusy((prev) => {
          const next = new Set(prev);
          next.delete(key);
          return next;
        });
      }
    },
    [queryClient],
  );

  const remind = useCallback(
    (member: Member, type: ReminderType) => {
      const what = type === "due" ? "due alert" : "renewal reminder";
      void run(`wa-${member.id}`, () => api.remindWhatsApp(member.id, type), {
        loading: `Preparing WhatsApp ${what} for ${member.name}…`,
        success: (r) =>
          r.wa_url ? `WhatsApp opened for ${member.name}` : `WhatsApp ${what} sent`,
      }).then((result) => openWhatsApp(result?.wa_url));
    },
    [run],
  );

  const toggleBlock = useCallback(
    (member: Member) => {
      const blocked = member.access_blocked;
      void run(
        `block-${member.id}`,
        () => (blocked ? api.unblockMember(member.id) : api.blockMember(member.id)),
        {
          loading: `${blocked ? "Unblocking" : "Blocking"} ${member.name} on the biometric machine…`,
          success: `${member.name} is now ${blocked ? "allowed" : "blocked"} on the biometric machine`,
        },
      );
    },
    [run],
  );

  const confirmMemberDeletion = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    const removeFromDevice = removeDeleteTargetFromDevice && target.biometric_uid > 0;
    const result = await run(
      `member-delete-${target.id}`,
      () => api.deleteMember(target.id, removeFromDevice),
      {
        loading: removeFromDevice
          ? `Deleting ${target.name} and removing their RS9n enrollments…`
          : `Deleting ${target.name} and their records…`,
        success: (response) => {
          const warnings = [
            response.photo_cleanup_warning,
            removeFromDevice && !response.device_removal_confirmed
              ? "RS9n removal was not confirmed."
              : response.device_removal_message,
          ].filter((message): message is string => Boolean(message));
          const status = removeFromDevice
            ? `${target.name} was permanently deleted from KasratDesk.`
            : target.biometric_uid > 0
              ? `${target.name} was permanently deleted from KasratDesk only; the RS9n entry was retained.`
              : `${target.name} was permanently deleted`;
          return [status, ...warnings].join(" · ");
        },
      },
    );
    if (result?.deleted) {
      setDeleteTarget(null);
      setDrawerId((current) => (current === target.id ? null : current));
      setMemberForm((current) => (current?.member?.id === target.id ? null : current));
    }
  };

  const value = useMemo<GymContextValue>(
    () => ({
      busy,
      run,
      remind,
      toggleBlock,
      openWhatsApp,
      openPayment: (memberId, kind) =>
        setPayment({ nonce: Date.now(), memberId: memberId ?? null, kind: kind ?? null }),
      openMember: (member) =>
        setMemberForm({ nonce: Date.now(), member: member ?? null, lead: null, deviceUser: null }),
      requestMemberDeletion: (member) => {
        setRemoveDeleteTargetFromDevice(false);
        setDeleteTarget(member);
      },
      convertLead: (lead) =>
        setMemberForm({ nonce: Date.now(), member: null, lead, deviceUser: null }),
      createFromDeviceUser: (deviceUser) =>
        setMemberForm({ nonce: Date.now(), member: null, lead: null, deviceUser }),
      openEnroll: setEnroll,
      openDrawer: setDrawerId,
      openInvoice: setInvoice,
      openEnquiry: () => setEnquiry(Date.now()),
    }),
    [busy, run, remind, toggleBlock],
  );

  return (
    <GymContext.Provider value={value}>
      {children}
      <MemberDrawer memberId={drawerId} onClose={() => setDrawerId(null)} />
      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open && (!deleteTarget || !busy.has(`member-delete-${deleteTarget.id}`))) {
            setDeleteTarget(null);
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2 text-destructive">
              <AlertTriangle className="size-5" />
              Permanently delete {deleteTarget?.name}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              This will permanently erase {deleteTarget?.name} (member #{deleteTarget?.id}), their
              profile photo, payment and dues history, attendance records, and linked PT records.
              This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {deleteTarget && deleteTarget.biometric_uid > 0 ? (
            <fieldset className="space-y-3 rounded-md border p-3 text-left">
              <legend className="px-1 text-sm font-medium">
                Device UID: {deleteTarget.biometric_uid}
              </legend>
              <label className="flex cursor-pointer items-start gap-2 text-sm">
                <input
                  type="radio"
                  name="member-device-removal"
                  className="mt-1 accent-primary"
                  checked={!removeDeleteTargetFromDevice}
                  onChange={() => setRemoveDeleteTargetFromDevice(false)}
                />
                <span>
                  <span className="block font-medium">Delete from KasratDesk only</span>
                  <span className="text-muted-foreground">
                    The RS9n entry will be kept. This is the safe default.
                  </span>
                </span>
              </label>
              <label className="flex cursor-pointer items-start gap-2 text-sm">
                <input
                  type="radio"
                  name="member-device-removal"
                  className="mt-1 accent-primary"
                  checked={removeDeleteTargetFromDevice}
                  onChange={() => setRemoveDeleteTargetFromDevice(true)}
                />
                <span>
                  <span className="block font-medium">
                    Delete from KasratDesk AND remove fingerprints/card/PIN from the RS9n
                  </span>
                  <span className="text-muted-foreground">
                    The RS9n must be reachable. Existing punch logs on the RS9n remain for audit and
                    are not deleted individually.
                  </span>
                </span>
              </label>
            </fieldset>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogCancel
              disabled={
                deleteTarget !== null && busy.has(`member-delete-${deleteTarget.id}`)
              }
            >
              Cancel
            </AlertDialogCancel>
            <ActionButton
              type="button"
              size="sm"
              variant="destructive"
              loading={deleteTarget !== null && busy.has(`member-delete-${deleteTarget.id}`)}
              disabled={deleteTarget === null}
              onClick={() => void confirmMemberDeletion()}
            >
              Delete Permanently
            </ActionButton>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {payment ? (
        <PaymentDialog
          key={payment.nonce}
          initialMemberId={payment.memberId}
          initialKind={payment.kind}
          onClose={() => setPayment(null)}
        />
      ) : null}
      {memberForm ? (
        <MemberDialog
          key={memberForm.nonce}
          member={memberForm.member}
          lead={memberForm.lead}
          deviceUser={memberForm.deviceUser}
          onClose={() => setMemberForm(null)}
        />
      ) : null}
      {invoice ? <InvoiceDialog bill={invoice} onClose={() => setInvoice(null)} /> : null}
      {enroll ? (
        <EnrollDialog key={enroll.id} member={enroll} onClose={() => setEnroll(null)} />
      ) : null}
      {enquiry ? <EnquiryDialog key={enquiry} onClose={() => setEnquiry(null)} /> : null}
    </GymContext.Provider>
  );
}
