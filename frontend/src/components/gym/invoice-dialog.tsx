import { MessageCircle, Printer } from "lucide-react";

import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { useSettings } from "@/hooks/use-gym-data";
import { api } from "@/lib/api";
import { formatDate, formatINR, formatPhone } from "@/lib/gym-rules";
import type { Bill } from "@/lib/types";

import { useGym } from "./gym-context";
import { ActionButton } from "./ui-bits";

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={`flex justify-between py-1 ${strong ? "border-t text-base font-semibold" : ""}`}>
      <dt className={strong ? "" : "text-muted-foreground"}>{label}</dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  );
}

export function InvoiceDialog({ bill, onClose }: { bill: Bill; onClose: () => void }) {
  const { data: settings } = useSettings();
  const { run, busy, openWhatsApp } = useGym();
  const half = bill.gst_rate / 2;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-2xl gap-0 p-0">
        <div id="invoice-print" className="bg-card p-7 text-sm text-foreground">
          <div className="flex items-start justify-between gap-6 border-b pb-4">
            <div>
              <DialogTitle className="text-lg">{settings?.gym_name ?? "—"}</DialogTitle>
              <p className="mt-1 max-w-xs text-xs text-muted-foreground">{settings?.gym_address}</p>
              <p className="text-xs text-muted-foreground">
                {settings ? formatPhone(settings.gym_phone) : ""}
              </p>
              <p className="mt-1 font-mono text-xs">GSTIN: {settings?.gstin || "—"}</p>
            </div>
            <div className="text-right">
              <DialogDescription className="text-xs font-semibold tracking-wider uppercase">
                {bill.gst_rate > 0 ? "Tax Invoice" : "Receipt"}
              </DialogDescription>
              <p className="mt-1 font-mono text-base font-semibold">{bill.invoice_no}</p>
              <p className="text-xs text-muted-foreground">Date: {formatDate(bill.date)}</p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-6 border-b py-4">
            <div>
              <p className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                Billed To
              </p>
              <p className="mt-1 font-medium">{bill.member_name}</p>
              <p className="font-mono text-xs text-muted-foreground">
                {formatPhone(bill.member_phone)}
              </p>
            </div>
            <div>
              <p className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                Payment
              </p>
              <p className="mt-1 font-medium">{bill.mode}</p>
              <p className="font-mono text-xs text-muted-foreground">
                {bill.reference ? `Ref: ${bill.reference}` : "No reference"}
              </p>
            </div>
          </div>

          <table className="mt-4 w-full text-left">
            <thead>
              <tr className="border-b text-xs text-muted-foreground">
                <th className="py-1.5 font-medium">Description</th>
                <th className="py-1.5 text-right font-medium">Amount</th>
              </tr>
            </thead>
            <tbody>
              <tr className="border-b">
                <td className="py-2">
                  <p className="font-medium">
                    {bill.kind === "Due Settlement"
                      ? `Payment towards pending due — ${bill.plan} plan`
                      : `${bill.plan} gym membership`}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {bill.kind} · SAC 999723
                  </p>
                </td>
                <td className="py-2 text-right tabular-nums">{formatINR(bill.subtotal)}</td>
              </tr>
            </tbody>
          </table>

          <dl className="mt-3 ml-auto w-64">
            <Row label="Subtotal" value={formatINR(bill.subtotal)} />
            <Row label={`CGST ${half}%`} value={formatINR(bill.cgst)} />
            <Row label={`SGST ${half}%`} value={formatINR(bill.sgst)} />
            <Row label="Total" value={formatINR(bill.total)} strong />
            <Row label="Total Paid" value={formatINR(bill.paid)} />
            <Row label="Balance Due" value={formatINR(bill.balance)} />
          </dl>

          <p className="mt-6 text-center text-xs text-muted-foreground">
            Thank you for training with us. This is a computer-generated invoice.
          </p>
        </div>

        <div className="print-hidden flex justify-end gap-2 border-t bg-muted/50 px-7 py-3">
          <ActionButton
            variant="outline"
            icon={<MessageCircle className="text-success" />}
            loading={busy.has(`wa-inv-${bill.id}`)}
            onClick={() =>
              run(`wa-inv-${bill.id}`, () => api.sendInvoiceWhatsApp(bill.id), {
                loading: `Sending ${bill.invoice_no} on WhatsApp…`,
                success: (r) =>
                  r.wa_url ? `WhatsApp opened for ${bill.member_name}` : "Invoice sent on WhatsApp",
              }).then((r) => openWhatsApp(r?.wa_url))
            }
          >
            Send on WhatsApp
          </ActionButton>
          <ActionButton icon={<Printer />} onClick={() => window.print()}>
            Print / Save PDF
          </ActionButton>
        </div>
      </DialogContent>
    </Dialog>
  );
}
