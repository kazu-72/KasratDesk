import { Equal, Minus, Plus, Repeat } from "lucide-react";
import { useState } from "react";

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
import { useExpenses, useMonthlyReport } from "@/hooks/use-gym-data";
import { api } from "@/lib/api";
import {
  EXPENSE_CATEGORIES,
  expenseStatus,
  formatDate,
  formatINR,
  monthLabel,
  netProfit,
  todayISO,
} from "@/lib/gym-rules";
import type { ExpenseCategory, PaymentMode } from "@/lib/types";

import { FormDialog, type FormField, type FormValues } from "./form-dialog";
import { useGym } from "./gym-context";
import { EmptyRow, Stat, StatJoin, StatusPill, Tag, type TagTone, type Tone } from "./ui-bits";

const CATEGORY_TONE: Record<ExpenseCategory, TagTone> = {
  Rent: "indigo",
  "Staff Salaries": "emerald",
  Electricity: "amber",
  "Equipment Maintenance": "rose",
  Misc: "slate",
};
const STATUS_TONE = { Paid: "success", "Part-Paid": "warning", Unpaid: "danger" } as const satisfies
  Record<string, Tone>;
const MODES: readonly PaymentMode[] = ["UPI", "Cash", "Card"];

const FIELDS: FormField[] = [
  { key: "date", label: "Date", kind: "date" },
  { key: "category", label: "Category", kind: "select", options: EXPENSE_CATEGORIES },
  { key: "description", label: "Description", kind: "text", wide: true },
  { key: "amount", label: "Bill Amount (₹)", kind: "number" },
  {
    key: "paid",
    label: "Paid So Far (₹)",
    kind: "number",
    min: 0,
    optional: true,
    hint: "Leave blank if paid in full",
  },
  { key: "mode", label: "Paid By", kind: "select", options: MODES, wide: true },
  { key: "recurring", label: "Recurring every month (rent, salaries, bills)", kind: "checkbox" },
];

export function ExpensesView() {
  const { data: expenses, isError } = useExpenses();
  const month = todayISO().slice(0, 7);
  const { data: report } = useMonthlyReport(month, month);
  const { run } = useGym();
  const [adding, setAdding] = useState(false);
  const point = report?.[0];
  const net = point ? netProfit(point.revenue, point.expenses) : 0;
  const rows = expenses ?? [];

  if (isError) return <EmptyRow>Could not load expenses from the local engine.</EmptyRow>;

  const save = (v: FormValues) => {
    const amount = Number(v["amount"]);
    const category = EXPENSE_CATEGORIES.find((c) => c === v["category"]) ?? "Misc";
    return run(
      "expense",
      () =>
        api.createExpense({
          date: v["date"] ?? todayISO(),
          category,
          description: (v["description"] ?? "").trim(),
          amount,
          paid: v["paid"] ? Number(v["paid"]) : amount,
          recurring: v["recurring"] === "true",
          mode: MODES.find((m) => m === v["mode"]) ?? "UPI",
        }),
      { loading: "Saving expense…", success: `${formatINR(amount)} added under ${category}` },
    );
  };

  return (
    <div className="space-y-3">
      <div className="flex gap-2">
        <Stat
          label="This Month's Collections"
          value={point ? formatINR(point.revenue) : "—"}
          hint={`Bills and counter sales received in ${monthLabel(month)}`}
          tone="success"
          testId="month-collections"
        />
        <StatJoin>
          <Minus className="size-4" />
        </StatJoin>
        <Stat
          label="This Month's Expenses"
          value={point ? formatINR(point.expenses) : "—"}
          hint="All expense bills dated this month"
          tone="danger"
          testId="month-expenses"
        />
        <StatJoin>
          <Equal className="size-4" />
        </StatJoin>
        <Stat
          label={net < 0 ? "Net Loss" : "Net Profit"}
          value={point ? formatINR(net) : "—"}
          hint="Collections minus expenses"
          tone={net < 0 ? "danger" : "neutral"}
          testId="month-net"
        />
      </div>

      <div className="flex items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">{rows.length} expense(s) recorded</p>
        <Button onClick={() => setAdding(true)}>
          <Plus /> Add Expense
        </Button>
      </div>

      <section className="rounded-xl border bg-card shadow-xs">
        {expenses && rows.length === 0 ? (
          <EmptyRow>No expenses yet. Add rent, salaries and bills to see your profit.</EmptyRow>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-5">Date</TableHead>
                <TableHead>Category</TableHead>
                <TableHead>Description</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead className="text-right">Paid</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="pr-5">Paid By</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((e) => {
                const status = expenseStatus(e);
                return (
                  <TableRow key={e.id}>
                    <TableCell className="py-2 pl-5 whitespace-nowrap">{formatDate(e.date)}</TableCell>
                    <TableCell className="py-2">
                      <Tag tone={CATEGORY_TONE[e.category]}>{e.category}</Tag>
                    </TableCell>
                    <TableCell className="py-2">
                      <span className="font-medium">{e.description}</span>
                      {e.recurring ? (
                        <span className="ml-2 inline-flex items-center gap-1 rounded border bg-muted px-1.5 py-px text-[10px] font-semibold text-muted-foreground">
                          <Repeat className="size-3" /> Recurring
                        </span>
                      ) : null}
                    </TableCell>
                    <TableCell className="py-2 text-right font-semibold tabular-nums">
                      {formatINR(e.amount)}
                    </TableCell>
                    <TableCell className="py-2 text-right tabular-nums">{formatINR(e.paid)}</TableCell>
                    <TableCell className="py-2">
                      <StatusPill tone={STATUS_TONE[status]}>{status}</StatusPill>
                    </TableCell>
                    <TableCell className="py-2 pr-5 text-muted-foreground">{e.mode}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
            <TableFooter>
              <TableRow>
                <TableCell colSpan={3} className="pl-5 font-medium">
                  Total
                </TableCell>
                <TableCell className="text-right font-semibold tabular-nums">
                  {formatINR(rows.reduce((t, e) => t + e.amount, 0))}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatINR(rows.reduce((t, e) => t + e.paid, 0))}
                </TableCell>
                <TableCell colSpan={2} />
              </TableRow>
            </TableFooter>
          </Table>
        )}
      </section>

      {adding ? (
        <FormDialog
          title="Add Expense"
          description="Record a bill the gym has to pay. It counts in the month of its date."
          fields={FIELDS}
          initial={{ date: todayISO(), category: "Rent", mode: "UPI", recurring: "false" }}
          submitLabel="Save Expense"
          busyKey="expense"
          validate={(v) =>
            v["paid"] && Number(v["paid"]) > Number(v["amount"])
              ? "Paid so far cannot be more than the bill amount"
              : undefined
          }
          onSubmit={save}
          onClose={() => setAdding(false)}
        />
      ) : null}
    </div>
  );
}
