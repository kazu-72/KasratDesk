import {
  ArrowDown,
  ArrowUp,
  IndianRupee,
  Lock,
  LockOpen,
  MessageCircle,
  Trash2,
  Upload,
} from "lucide-react";
import { useState } from "react";

import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useBills, useHashView, useMembers } from "@/hooks/use-gym-data";
import {
  daysLabel,
  daysLeft,
  formatDate,
  formatINR,
  formatPhone,
  memberStatus,
  riskLevel,
} from "@/lib/gym-rules";
import type { Member } from "@/lib/types";
import { cn } from "@/lib/utils";

import { ExportExcelButton, MemberExcelImportDialog } from "./excel-actions";
import { useGym } from "./gym-context";
import { ActionButton, EmptyRow, MemberStatusPill, StatusPill } from "./ui-bits";

const FILTERS: { id: string; label: string; test: (m: Member) => boolean }[] = [
  { id: "", label: "All", test: () => true },
  { id: "active", label: "Active", test: (m) => memberStatus(m) === "active" },
  { id: "expiring", label: "Expiring (≤5 days)", test: (m) => memberStatus(m) === "expiring" },
  { id: "frozen", label: "Frozen", test: (m) => memberStatus(m) === "frozen" },
  { id: "expired", label: "Expired/Blocked", test: (m) => memberStatus(m) === "expired" },
  { id: "dues", label: "Has Pending Dues", test: (m) => m.pending_due > 0 },
  { id: "risk", label: "At Risk (7+ days away)", test: (m) => riskLevel(m) !== "none" },
];

export function MembersView() {
  const [importOpen, setImportOpen] = useState(false);
  const [bioIdSortOrder, setBioIdSortOrder] = useState<"ascending" | "descending">("ascending");
  const { data: members, isError } = useMembers();
  const { data: bills = [] } = useBills();
  const [, sub, setView] = useHashView();
  const { openDrawer, openPayment, remind, toggleBlock, requestMemberDeletion, busy } = useGym();
  const filter = FILTERS.find((f) => f.id === sub) ?? FILTERS[0];
  const nextBioIdSortOrder = bioIdSortOrder === "ascending" ? "descending" : "ascending";
  const rows = (members ?? [])
    .filter((m) => filter?.test(m) ?? true)
    .sort((a, b) =>
      bioIdSortOrder === "ascending"
        ? a.biometric_uid - b.biometric_uid
        : b.biometric_uid - a.biometric_uid,
    );

  if (isError) return <EmptyRow>Could not load members from the local engine.</EmptyRow>;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div role="tablist" aria-label="Member filters" className="flex flex-wrap gap-1.5">
          {FILTERS.map((f) => {
            const count = (members ?? []).filter(f.test).length;
            const selected = f === filter;
            return (
              <button
                key={f.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => setView("members", f.id)}
                className={cn(
                  "cursor-pointer rounded-full border px-3 py-1 text-xs font-semibold transition-colors",
                  selected
                    ? "border-primary bg-primary text-primary-foreground"
                    : "bg-card text-muted-foreground hover:border-primary/40 hover:text-foreground",
                )}
              >
                {f.label}
                <span className="ml-1.5 tabular-nums opacity-75">{members ? count : ""}</span>
              </button>
            );
          })}
        </div>
        <div className="flex gap-2">
          <ExportExcelButton />
          <ActionButton
            size="sm"
            variant="outline"
            icon={<Upload />}
            onClick={() => setImportOpen(true)}
          >
            Import Excel
          </ActionButton>
        </div>
      </div>

      <section className="rounded-xl border bg-card shadow-xs">
        {members && rows.length === 0 ? (
          <EmptyRow>No members match this filter.</EmptyRow>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-5" aria-sort={bioIdSortOrder}>
                  <button
                    type="button"
                    className="inline-flex cursor-pointer items-center gap-1 hover:text-foreground"
                    aria-label={`Sort Biometric IDs ${nextBioIdSortOrder}`}
                    onClick={() =>
                      setBioIdSortOrder((current) =>
                        current === "ascending" ? "descending" : "ascending",
                      )
                    }
                  >
                    Bio ID
                    {bioIdSortOrder === "ascending" ? (
                      <ArrowUp aria-hidden="true" className="size-3" />
                    ) : (
                      <ArrowDown aria-hidden="true" className="size-3" />
                    )}
                  </button>
                </TableHead>
                <TableHead>Member</TableHead>
                <TableHead>Current Plan &amp; Expiry</TableHead>
                <TableHead className="text-right">Paid / Due</TableHead>
                <TableHead>Fingerprint Backup</TableHead>
                <TableHead>Biometric Access</TableHead>
                <TableHead className="pr-5 text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((m) => {
                const overdue = daysLeft(m.expiry_date) < 0;
                const status = memberStatus(m);
                return (
                  <TableRow
                    key={m.id}
                    className="cursor-pointer"
                    onClick={() => openDrawer(m.id)}
                  >
                    <TableCell className="py-2 pl-5 font-mono text-xs">{m.biometric_uid}</TableCell>
                    <TableCell className="py-2">
                      <button
                        type="button"
                        className="cursor-pointer text-left font-medium hover:text-primary hover:underline"
                        aria-label={`Open ${m.name}`}
                      >
                        {m.name}
                      </button>
                      <p className="font-mono text-xs text-muted-foreground">{formatPhone(m.phone)}</p>
                    </TableCell>
                    <TableCell className="py-2">
                      <div className="flex items-center gap-2">
                        <span className="whitespace-nowrap">
                          {m.plan} · {formatDate(m.expiry_date)}
                        </span>
                        {m.plan_mode === "custom" ? (
                          <StatusPill tone="neutral">Custom / No Plan</StatusPill>
                        ) : null}
                        <MemberStatusPill member={m} />
                      </div>
                      <p
                        className={cn(
                          "text-xs",
                          overdue
                            ? "font-semibold text-destructive"
                            : status === "expiring"
                              ? "font-semibold text-warning"
                              : "text-muted-foreground",
                        )}
                      >
                        {status === "frozen" && m.frozen_on
                          ? `Paused since ${formatDate(m.frozen_on)}`
                          : daysLabel(m.expiry_date)}
                      </p>
                    </TableCell>
                    <TableCell className="py-2 text-right tabular-nums">
                      <p className="text-xs text-muted-foreground">
                        Paid{" "}
                        {formatINR(
                          Math.max(
                            m.imported_amount_paid ?? 0,
                            bills
                              .filter((bill) => bill.member_id === m.id)
                              .reduce((total, bill) => total + bill.paid, 0),
                          ),
                        )}
                      </p>
                      <p className={cn("text-xs font-semibold", m.pending_due > 0 ? "text-destructive" : "text-muted-foreground")}>
                        Due {formatINR(m.pending_due)}
                      </p>
                    </TableCell>
                    <TableCell className="py-2">
                      <StatusPill tone={m.fingerprint_backed_up ? "success" : "warning"}>
                        {m.fingerprint_backed_up ? "Saved" : "Missing"}
                      </StatusPill>
                    </TableCell>
                    <TableCell className="py-2">
                      <StatusPill tone={m.access_blocked ? "danger" : "success"}>
                        {m.access_blocked ? "Blocked" : "Allowed"}
                      </StatusPill>
                    </TableCell>
                    <TableCell className="py-2 pr-5" onClick={(e) => e.stopPropagation()}>
                      <div className="flex justify-end gap-1.5">
                        <ActionButton
                          size="sm"
                          variant="outline"
                          icon={<IndianRupee />}
                          aria-label={`Collect payment from ${m.name}`}
                          onClick={() => openPayment(m.id)}
                        >
                          Collect
                        </ActionButton>
                        <ActionButton
                          size="icon"
                          variant="outline"
                          className="size-8"
                          icon={<MessageCircle className="text-success" />}
                          loading={busy.has(`wa-${m.id}`)}
                          aria-label={`WhatsApp reminder to ${m.name}`}
                          title="WhatsApp Reminder"
                          onClick={() =>
                            remind(m, m.pending_due > 0 && status === "active" ? "due" : "renewal")
                          }
                        />
                        <ActionButton
                          size="icon"
                          variant="outline"
                          className="size-8"
                          icon={m.access_blocked ? <LockOpen /> : <Lock />}
                          loading={busy.has(`block-${m.id}`)}
                          aria-label={`${m.access_blocked ? "Unblock" : "Block"} ${m.name}`}
                          title={m.access_blocked ? "Unblock on biometric" : "Block on biometric"}
                          onClick={() => toggleBlock(m)}
                        />
                        <ActionButton
                          size="icon"
                          variant="destructive"
                          className="size-8"
                          icon={<Trash2 />}
                          aria-label={`Delete ${m.name}`}
                          title="Delete Member"
                          onClick={() => requestMemberDeletion(m)}
                        />
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </section>
      <MemberExcelImportDialog open={importOpen} onOpenChange={setImportOpen} />
    </div>
  );
}
