import { IndianRupee, MessageCircle, Plus } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useBills, useHashView, useMembers } from "@/hooks/use-gym-data";
import { daysLabel, formatDate, formatINR, formatPhone } from "@/lib/gym-rules";
import type { Bill } from "@/lib/types";
import { cn } from "@/lib/utils";

import { useGym } from "./gym-context";
import { ActionButton, EmptyRow, MemberStatusPill, StatusPill } from "./ui-bits";

const TABS = [
  { id: "", label: "All Bills & Payments" },
  { id: "dues", label: "Pending Dues Only" },
  { id: "gst", label: "GST Invoices" },
] as const;

const sum = (bills: Bill[], pick: (b: Bill) => number) => bills.reduce((t, b) => t + pick(b), 0);

export function BillingView() {
  const [, sub, setView] = useHashView();
  const { data: bills, isError } = useBills();
  const { data: members = [] } = useMembers();
  const { openPayment, openInvoice, remind, busy } = useGym();
  const tab = TABS.find((t) => t.id === sub)?.id ?? "";
  const owing = members.filter((m) => m.pending_due > 0);
  const gstBills = (bills ?? []).filter((b) => b.gst_rate > 0);

  if (isError) return <EmptyRow>Could not load bills from the local engine.</EmptyRow>;

  const invoiceCell = (b: Bill) => (
    <TableCell className="py-2 pl-5">
      <button
        type="button"
        aria-label={`Open invoice ${b.invoice_no}`}
        className="cursor-pointer font-mono text-xs font-semibold text-primary hover:underline"
      >
        {b.invoice_no}
      </button>
    </TableCell>
  );

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <div role="tablist" aria-label="Billing" className="inline-flex rounded-lg border bg-card p-0.5">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => setView("billing", t.id)}
              className={cn(
                "cursor-pointer rounded-md px-3.5 py-1.5 text-sm font-medium transition-colors",
                tab === t.id
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {t.label}
              {t.id === "dues" && owing.length > 0 ? (
                <span className="ml-1.5 tabular-nums opacity-80">{owing.length}</span>
              ) : null}
            </button>
          ))}
        </div>
        <Button onClick={() => openPayment()}>
          <Plus /> Collect Payment / Clear Due
        </Button>
      </div>

      <section className="rounded-xl border bg-card shadow-xs">
        {tab === "" ? (
          bills && bills.length === 0 ? (
            <EmptyRow>No bills yet.</EmptyRow>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-5">Invoice #</TableHead>
                  <TableHead>Date</TableHead>
                  <TableHead>Member</TableHead>
                  <TableHead>Bill For</TableHead>
                  <TableHead className="text-right">Total</TableHead>
                  <TableHead className="text-right">Paid</TableHead>
                  <TableHead className="text-right">Balance Due</TableHead>
                  <TableHead className="pr-5">Mode</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(bills ?? []).map((b) => (
                  <TableRow key={b.id} className="cursor-pointer" onClick={() => openInvoice(b)}>
                    {invoiceCell(b)}
                    <TableCell className="py-2 whitespace-nowrap">{formatDate(b.date)}</TableCell>
                    <TableCell className="py-2 font-medium">{b.member_name}</TableCell>
                    <TableCell className="py-2">
                      {b.kind} · {b.plan}
                      {b.gst_rate > 0 ? (
                        <span className="ml-2 rounded border bg-muted px-1.5 py-px text-[10px] font-semibold text-muted-foreground">
                          GST
                        </span>
                      ) : null}
                    </TableCell>
                    <TableCell className="py-2 text-right tabular-nums">{formatINR(b.total)}</TableCell>
                    <TableCell className="py-2 text-right font-semibold tabular-nums">
                      {formatINR(b.paid)}
                    </TableCell>
                    <TableCell
                      className={cn(
                        "py-2 text-right tabular-nums",
                        b.balance > 0 ? "font-semibold text-destructive" : "text-muted-foreground",
                      )}
                    >
                      {b.balance > 0 ? formatINR(b.balance) : "—"}
                    </TableCell>
                    <TableCell className="py-2 pr-5">
                      <StatusPill tone="neutral">{b.mode}</StatusPill>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )
        ) : null}

        {tab === "dues" ? (
          owing.length === 0 ? (
            <EmptyRow>No pending dues. Everyone is paid up.</EmptyRow>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-5">Member</TableHead>
                  <TableHead>Plan &amp; Expiry</TableHead>
                  <TableHead className="text-right">Pending Due</TableHead>
                  <TableHead className="pr-5 text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {owing.map((m) => (
                  <TableRow key={m.id}>
                    <TableCell className="py-2 pl-5">
                      <p className="font-medium">{m.name}</p>
                      <p className="font-mono text-xs text-muted-foreground">{formatPhone(m.phone)}</p>
                    </TableCell>
                    <TableCell className="py-2">
                      <div className="flex items-center gap-2">
                        <span>
                          {m.plan} · {formatDate(m.expiry_date)}
                        </span>
                        <MemberStatusPill member={m} />
                      </div>
                      <p className="text-xs text-muted-foreground">{daysLabel(m.expiry_date)}</p>
                    </TableCell>
                    <TableCell className="py-2 text-right font-semibold text-destructive tabular-nums">
                      {formatINR(m.pending_due)}
                    </TableCell>
                    <TableCell className="py-2 pr-5">
                      <div className="flex justify-end gap-1.5">
                        <ActionButton
                          size="sm"
                          icon={<IndianRupee />}
                          aria-label={`Collect due from ${m.name}`}
                          onClick={() => openPayment(m.id, "due")}
                        >
                          Collect Due
                        </ActionButton>
                        <ActionButton
                          size="sm"
                          variant="outline"
                          icon={<MessageCircle className="text-success" />}
                          loading={busy.has(`wa-${m.id}`)}
                          aria-label={`WhatsApp due alert to ${m.name}`}
                          onClick={() => remind(m, "due")}
                        >
                          Due Alert
                        </ActionButton>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
              <TableFooter>
                <TableRow>
                  <TableCell colSpan={2} className="pl-5 font-medium">
                    Total outstanding from {owing.length} member(s)
                  </TableCell>
                  <TableCell className="text-right font-semibold tabular-nums">
                    {formatINR(owing.reduce((t, m) => t + m.pending_due, 0))}
                  </TableCell>
                  <TableCell />
                </TableRow>
              </TableFooter>
            </Table>
          )
        ) : null}

        {tab === "gst" ? (
          bills && gstBills.length === 0 ? (
            <EmptyRow>No GST invoices yet. Switch on GST while collecting a payment.</EmptyRow>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-5">Invoice #</TableHead>
                  <TableHead>Date</TableHead>
                  <TableHead>Member</TableHead>
                  <TableHead>Plan</TableHead>
                  <TableHead className="text-right">Taxable Value</TableHead>
                  <TableHead className="text-right">CGST 9%</TableHead>
                  <TableHead className="text-right">SGST 9%</TableHead>
                  <TableHead className="pr-5 text-right">Invoice Total</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {gstBills.map((b) => (
                  <TableRow key={b.id} className="cursor-pointer" onClick={() => openInvoice(b)}>
                    {invoiceCell(b)}
                    <TableCell className="py-2 whitespace-nowrap">{formatDate(b.date)}</TableCell>
                    <TableCell className="py-2 font-medium">{b.member_name}</TableCell>
                    <TableCell className="py-2">{b.plan}</TableCell>
                    <TableCell className="py-2 text-right tabular-nums">{formatINR(b.subtotal)}</TableCell>
                    <TableCell className="py-2 text-right tabular-nums">{formatINR(b.cgst)}</TableCell>
                    <TableCell className="py-2 text-right tabular-nums">{formatINR(b.sgst)}</TableCell>
                    <TableCell className="py-2 pr-5 text-right font-semibold tabular-nums">
                      {formatINR(b.total)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
              <TableFooter>
                <TableRow>
                  <TableCell colSpan={4} className="pl-5 font-medium">
                    {gstBills.length} GST invoice(s)
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatINR(sum(gstBills, (b) => b.subtotal))}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatINR(sum(gstBills, (b) => b.cgst))}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatINR(sum(gstBills, (b) => b.sgst))}
                  </TableCell>
                  <TableCell className="pr-5 text-right font-semibold tabular-nums">
                    {formatINR(sum(gstBills, (b) => b.total))}
                  </TableCell>
                </TableRow>
              </TableFooter>
            </Table>
          )
        ) : null}
      </section>
    </div>
  );
}
