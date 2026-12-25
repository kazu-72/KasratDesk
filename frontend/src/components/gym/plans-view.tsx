import { format } from "date-fns";
import { Minus, Pencil, Plus } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  useHashView,
  usePlans,
  useProducts,
  usePtPackages,
  useSalesToday,
} from "@/hooks/use-gym-data";
import { api } from "@/lib/api";
import {
  PRODUCT_CATEGORIES,
  formatINR,
  gstBreakup,
  isLowStock,
  ptSessionCommission,
} from "@/lib/gym-rules";
import type { CounterMode, Plan, Product, PtPackage } from "@/lib/types";

import { FormDialog, type FormField, type FormValues } from "./form-dialog";
import { useGym } from "./gym-context";
import { ActionButton, EmptyRow, Panel, StatusPill, Tag, ViewTabs } from "./ui-bits";

const TABS = [
  { id: "", label: "Membership Plans" },
  { id: "pt", label: "PT Packages" },
  { id: "pos", label: "Counter Sale" },
] as const;

const PLAN_FIELDS: FormField[] = [
  { key: "name", label: "Plan Name", kind: "text", wide: true },
  { key: "duration_days", label: "Duration (days)", kind: "number", max: 1100 },
  { key: "price", label: "Price (₹)", kind: "number" },
  { key: "gst", label: "GST %", kind: "select", options: ["0", "18"], wide: true, hint: "18% is added on top of the price, split as CGST + SGST" },
];
const PT_FIELDS: FormField[] = [
  { key: "name", label: "Package Name", kind: "text", wide: true },
  { key: "sessions", label: "Session Count", kind: "number", max: 500 },
  { key: "price", label: "Price (₹)", kind: "number" },
  { key: "commission_pct", label: "Trainer Commission %", kind: "number", min: 0, max: 100, wide: true },
];
const PRODUCT_FIELDS: FormField[] = [
  { key: "name", label: "Product Name", kind: "text", wide: true },
  { key: "category", label: "Category", kind: "select", options: PRODUCT_CATEGORIES },
  { key: "price", label: "Selling Price (₹)", kind: "number" },
  { key: "stock", label: "Stock Count", kind: "number", min: 0 },
  { key: "low_stock_at", label: "Low-Stock Alert At", kind: "number", min: 0 },
];

type Editing<T> = { row: T | null } | null;
const num = (v: FormValues, key: string) => Number(v[key] ?? 0);
const text = (v: FormValues, key: string) => (v[key] ?? "").trim();

export function PlansView() {
  const [, sub, setView] = useHashView();
  const tab = TABS.find((t) => t.id === sub)?.id ?? "";
  return (
    <div className="space-y-3">
      <ViewTabs label="Catalog" tabs={TABS} value={tab} onChange={(id) => setView("plans", id)} />
      {tab === "" ? <MembershipPlans /> : null}
      {tab === "pt" ? <PtPackages /> : null}
      {tab === "pos" ? <CounterSale /> : null}
    </div>
  );
}

function MembershipPlans() {
  const { data: plans } = usePlans();
  const { run } = useGym();
  const [editing, setEditing] = useState<Editing<Plan>>(null);
  const row = editing?.row ?? null;

  const save = (v: FormValues) => {
    const input = {
      name: text(v, "name"),
      duration_days: num(v, "duration_days"),
      price: num(v, "price"),
      gst_rate: v["gst"] === "18" ? (18 as const) : (0 as const),
    };
    return run("plan", () => (row ? api.updatePlan(row.id, input) : api.createPlan(input)), {
      loading: "Saving plan…",
      success: `${input.name} plan ${row ? "updated" : "added"}`,
    });
  };

  return (
    <Panel
      title="Membership Plans"
      description="These plans appear in Add Member and Collect Payment. Changes apply to new bills only."
      action={
        <Button size="sm" onClick={() => setEditing({ row: null })}>
          <Plus /> Add Plan
        </Button>
      }
    >
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="pl-5">Plan</TableHead>
            <TableHead className="text-right">Duration</TableHead>
            <TableHead className="text-right">Price</TableHead>
            <TableHead className="text-right">GST %</TableHead>
            <TableHead className="text-right">Member Pays</TableHead>
            <TableHead className="pr-5 text-right">Action</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {(plans ?? []).map((p) => (
            <TableRow key={p.id}>
              <TableCell className="py-2 pl-5 font-medium">{p.name}</TableCell>
              <TableCell className="py-2 text-right tabular-nums">{p.duration_days} days</TableCell>
              <TableCell className="py-2 text-right tabular-nums">{formatINR(p.price)}</TableCell>
              <TableCell className="py-2 text-right tabular-nums">{p.gst_rate}%</TableCell>
              <TableCell className="py-2 text-right font-semibold tabular-nums">
                {formatINR(gstBreakup(p.price, p.gst_rate).total)}
              </TableCell>
              <TableCell className="py-2 pr-5 text-right">
                <Button
                  size="sm"
                  variant="outline"
                  aria-label={`Edit ${p.name} plan`}
                  onClick={() => setEditing({ row: p })}
                >
                  <Pencil /> Edit
                </Button>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {editing ? (
        <FormDialog
          title={row ? "Edit Plan" : "Add Plan"}
          description="Set how long the plan runs and what it costs."
          fields={PLAN_FIELDS}
          initial={
            row
              ? {
                  name: row.name,
                  duration_days: String(row.duration_days),
                  price: String(row.price),
                  gst: String(row.gst_rate),
                }
              : { gst: "0" }
          }
          submitLabel={row ? "Save Plan" : "Add Plan"}
          busyKey="plan"
          onSubmit={save}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </Panel>
  );
}

function PtPackages() {
  const { data: packages } = usePtPackages();
  const { run } = useGym();
  const [editing, setEditing] = useState<Editing<PtPackage>>(null);
  const row = editing?.row ?? null;

  const save = (v: FormValues) => {
    const input = {
      name: text(v, "name"),
      sessions: num(v, "sessions"),
      price: num(v, "price"),
      commission_pct: num(v, "commission_pct"),
    };
    return run(
      "pt-package",
      () => (row ? api.updatePtPackage(row.id, input) : api.createPtPackage(input)),
      { loading: "Saving PT package…", success: `${input.name} ${row ? "updated" : "added"}` },
    );
  };

  return (
    <Panel
      title="Personal Training Packages"
      description="The trainer earns the commission % of each session as it is logged."
      action={
        <Button size="sm" onClick={() => setEditing({ row: null })}>
          <Plus /> Add PT Package
        </Button>
      }
    >
      {packages && packages.length === 0 ? (
        <EmptyRow>No PT packages yet.</EmptyRow>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="pl-5">Package</TableHead>
              <TableHead className="text-right">Sessions</TableHead>
              <TableHead className="text-right">Price</TableHead>
              <TableHead className="text-right">Per Session</TableHead>
              <TableHead className="text-right">Trainer Commission</TableHead>
              <TableHead className="text-right">Trainer Earns / Session</TableHead>
              <TableHead className="pr-5 text-right">Action</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {(packages ?? []).map((p) => (
              <TableRow key={p.id}>
                <TableCell className="py-2 pl-5 font-medium">{p.name}</TableCell>
                <TableCell className="py-2 text-right tabular-nums">{p.sessions}</TableCell>
                <TableCell className="py-2 text-right tabular-nums">{formatINR(p.price)}</TableCell>
                <TableCell className="py-2 text-right tabular-nums">
                  {formatINR(Math.round(p.price / p.sessions))}
                </TableCell>
                <TableCell className="py-2 text-right tabular-nums">{p.commission_pct}%</TableCell>
                <TableCell className="py-2 text-right font-semibold tabular-nums">
                  {formatINR(ptSessionCommission(p))}
                </TableCell>
                <TableCell className="py-2 pr-5 text-right">
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={`Edit ${p.name}`}
                    onClick={() => setEditing({ row: p })}
                  >
                    <Pencil /> Edit
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {editing ? (
        <FormDialog
          title={row ? "Edit PT Package" : "Add PT Package"}
          description="Sessions, price and the trainer's share."
          fields={PT_FIELDS}
          initial={
            row
              ? {
                  name: row.name,
                  sessions: String(row.sessions),
                  price: String(row.price),
                  commission_pct: String(row.commission_pct),
                }
              : { commission_pct: "40" }
          }
          submitLabel={row ? "Save Package" : "Add Package"}
          busyKey="pt-package"
          onSubmit={save}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </Panel>
  );
}

function CounterSale() {
  const { data: products } = useProducts();
  const { data: sales = [] } = useSalesToday();
  const { run, busy } = useGym();
  const [qty, setQty] = useState<Record<number, number>>({});
  const [editing, setEditing] = useState<Editing<Product>>(null);
  const row = editing?.row ?? null;
  const soldToday = sales.reduce((t, s) => t + s.total, 0);
  const byMode = (mode: CounterMode) =>
    sales.filter((s) => s.mode === mode).reduce((t, s) => t + s.total, 0);

  const sell = async (p: Product, count: number, mode: CounterMode) => {
    const sale = await run(
      `sale-${p.id}`,
      () => api.createSale({ product_id: p.id, qty: count, mode }),
      {
        loading: `Billing ${count} × ${p.name}…`,
        success: (s) => `${formatINR(s.total)} ${mode} sale added to today's collection`,
      },
    );
    if (sale) setQty((prev) => ({ ...prev, [p.id]: 1 }));
  };

  const save = (v: FormValues) => {
    const input = {
      name: text(v, "name"),
      category: PRODUCT_CATEGORIES.find((c) => c === v["category"]) ?? "Supplement",
      price: num(v, "price"),
      stock: num(v, "stock"),
      low_stock_at: num(v, "low_stock_at"),
    };
    return run(
      "product",
      () => (row ? api.updateProduct(row.id, input) : api.createProduct(input)),
      { loading: "Saving product…", success: `${input.name} ${row ? "updated" : "added"}` },
    );
  };

  return (
    <div className="grid grid-cols-[minmax(0,1fr)_20rem] items-start gap-3">
      <Panel
        title="Products at the Counter"
        description="Pick a quantity and tap Cash or UPI to bill it."
        action={
          <Button size="sm" onClick={() => setEditing({ row: null })}>
            <Plus /> Add Product
          </Button>
        }
      >
        {products && products.length === 0 ? (
          <EmptyRow>No products yet. Add supplements, shakers or merchandise.</EmptyRow>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-5">Product</TableHead>
                <TableHead className="text-right">Price</TableHead>
                <TableHead>Stock</TableHead>
                <TableHead className="text-center">Qty</TableHead>
                <TableHead className="pr-5 text-right">Quick Sale</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(products ?? []).map((p) => {
                const count = Math.min(qty[p.id] ?? 1, Math.max(p.stock, 1));
                const out = p.stock === 0;
                const selling = busy.has(`sale-${p.id}`);
                const step = (by: number) =>
                  setQty((prev) => ({
                    ...prev,
                    [p.id]: Math.min(Math.max(count + by, 1), Math.max(p.stock, 1)),
                  }));
                return (
                  <TableRow key={p.id}>
                    <TableCell className="py-2 pl-5">
                      <button
                        type="button"
                        aria-label={`Edit ${p.name}`}
                        onClick={() => setEditing({ row: p })}
                        className="cursor-pointer text-left font-medium hover:text-primary hover:underline"
                      >
                        {p.name}
                      </button>
                      <div className="mt-0.5">
                        <Tag>{p.category}</Tag>
                      </div>
                    </TableCell>
                    <TableCell className="py-2 text-right tabular-nums">{formatINR(p.price)}</TableCell>
                    <TableCell className="py-2">
                      <div className="flex items-center gap-2">
                        <span className="w-6 text-right font-semibold tabular-nums">{p.stock}</span>
                        {out ? (
                          <StatusPill tone="danger">Out of stock</StatusPill>
                        ) : isLowStock(p) ? (
                          <StatusPill tone="warning">Low stock</StatusPill>
                        ) : null}
                      </div>
                    </TableCell>
                    <TableCell className="py-2">
                      <div className="flex items-center justify-center gap-1">
                        <Button
                          size="icon"
                          variant="outline"
                          className="size-7"
                          aria-label={`Fewer ${p.name}`}
                          disabled={count <= 1}
                          onClick={() => step(-1)}
                        >
                          <Minus />
                        </Button>
                        <span
                          aria-label={`Quantity of ${p.name}`}
                          className="w-7 text-center text-sm font-semibold tabular-nums"
                        >
                          {count}
                        </span>
                        <Button
                          size="icon"
                          variant="outline"
                          className="size-7"
                          aria-label={`More ${p.name}`}
                          disabled={out || count >= p.stock}
                          onClick={() => step(1)}
                        >
                          <Plus />
                        </Button>
                      </div>
                    </TableCell>
                    <TableCell className="py-2 pr-5">
                      <div className="flex items-center justify-end gap-1.5">
                        <span className="mr-1 text-sm font-semibold tabular-nums">
                          {formatINR(p.price * count)}
                        </span>
                        <ActionButton
                          size="sm"
                          variant="outline"
                          loading={selling}
                          disabled={out}
                          aria-label={`Sell ${p.name} for cash`}
                          onClick={() => sell(p, count, "Cash")}
                        >
                          Cash
                        </ActionButton>
                        <ActionButton
                          size="sm"
                          loading={selling}
                          disabled={out}
                          aria-label={`Sell ${p.name} by UPI`}
                          onClick={() => sell(p, count, "UPI")}
                        >
                          UPI
                        </ActionButton>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </Panel>

      <Panel title="Today's Counter Sales" description={`${sales.length} sale(s)`}>
        <div className="border-b px-5 py-3">
          <p data-testid="counter-total" className="text-2xl font-semibold tracking-tight tabular-nums">
            {formatINR(soldToday)}
          </p>
          <p className="text-xs text-muted-foreground tabular-nums">
            Cash {formatINR(byMode("Cash"))} · UPI {formatINR(byMode("UPI"))} · counted in Collected
            Today
          </p>
        </div>
        {sales.length === 0 ? (
          <EmptyRow>No counter sales yet today.</EmptyRow>
        ) : (
          <ul aria-label="Today's counter sales" className="divide-y">
            {sales.map((s) => (
              <li key={s.id} className="flex items-center gap-3 px-5 py-2 text-sm">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">
                    {s.qty} × {s.product_name}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {format(new Date(s.sold_at), "hh:mm a")} · {s.mode}
                  </p>
                </div>
                <p className="font-semibold tabular-nums">{formatINR(s.total)}</p>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      {editing ? (
        <FormDialog
          title={row ? "Edit Product" : "Add Product"}
          description="Update the price or the stock count after a delivery."
          fields={PRODUCT_FIELDS}
          initial={
            row
              ? {
                  name: row.name,
                  category: row.category,
                  price: String(row.price),
                  stock: String(row.stock),
                  low_stock_at: String(row.low_stock_at),
                }
              : { category: "Supplement", low_stock_at: "3" }
          }
          submitLabel={row ? "Save Product" : "Add Product"}
          busyKey="product"
          onSubmit={save}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </div>
  );
}
