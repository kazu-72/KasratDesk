import { Loader2 } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { daysLeft, initials, memberStatus } from "@/lib/gym-rules";
import type { Member } from "@/lib/types";
import { cn } from "@/lib/utils";

export type Tone = "success" | "warning" | "danger" | "neutral";

const TONES: Record<Tone, string> = {
  success: "bg-success/12 text-success ring-success/30",
  warning: "bg-warning/15 text-warning ring-warning/35",
  danger: "bg-destructive/10 text-destructive ring-destructive/30",
  neutral: "bg-muted text-muted-foreground ring-border",
};

export function StatusPill({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold whitespace-nowrap ring-1 ring-inset",
        TONES[tone],
      )}
    >
      <span className="size-1.5 rounded-full bg-current" />
      {children}
    </span>
  );
}

/** Button that swaps its icon for a spinner while a hardware call is running. */
export function ActionButton({
  loading = false,
  icon,
  children,
  disabled,
  ...props
}: ComponentProps<typeof Button> & { loading?: boolean; icon?: ReactNode }) {
  return (
    <Button disabled={loading || disabled === true} {...props}>
      {loading ? <Loader2 className="animate-spin" /> : icon}
      {children}
    </Button>
  );
}

export function Panel({
  title,
  description,
  action,
  children,
  className,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("rounded-xl border bg-card shadow-xs", className)}>
      <header className="flex items-center justify-between gap-4 border-b px-5 py-3.5">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold tracking-tight">{title}</h2>
          {description ? <p className="text-xs text-muted-foreground">{description}</p> : null}
        </div>
        {action}
      </header>
      {children}
    </section>
  );
}

export function EmptyRow({ children }: { children: ReactNode }) {
  return <p className="px-5 py-10 text-center text-sm text-muted-foreground">{children}</p>;
}

export function MemberStatusPill({ member }: { member: Member }) {
  const status = memberStatus(member);
  if (status === "frozen") return <StatusPill tone="neutral">Frozen</StatusPill>;
  if (status === "expired") {
    return (
      <StatusPill tone="danger">
        {daysLeft(member.expiry_date) < 0 ? "Expired" : "Blocked"}
      </StatusPill>
    );
  }
  return status === "expiring" ? (
    <StatusPill tone="warning">Expiring</StatusPill>
  ) : (
    <StatusPill tone="success">Active</StatusPill>
  );
}

export function Initials({ name, className }: { name: string; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "grid size-8 shrink-0 place-items-center rounded-full bg-accent text-xs font-semibold text-accent-foreground",
        className,
      )}
    >
      {initials(name)}
    </span>
  );
}

export function Field({
  label,
  htmlFor,
  hint,
  error,
  className,
  children,
}: {
  label: string;
  htmlFor?: string;
  hint?: string | undefined;
  error?: string | undefined;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn("space-y-1.5", className)}>
      <Label htmlFor={htmlFor} className="text-xs font-medium text-muted-foreground">
        {label}
      </Label>
      {children}
      {error ? (
        <p className="text-xs font-medium text-destructive">{error}</p>
      ) : hint ? (
        <p className="text-xs text-muted-foreground">{hint}</p>
      ) : null}
    </div>
  );
}

/** Small set of mutually exclusive choices, e.g. UPI / Cash / Card. */
export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-lg border bg-muted p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn(
            "cursor-pointer rounded-md px-3 py-1.5 text-xs font-semibold whitespace-nowrap transition-colors",
            value === o.value
              ? "bg-card text-primary shadow-xs"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden="true">
      <rect width="32" height="32" rx="8" className="fill-sidebar-primary" />
      <path
        d="M5 17h5l3-8 5 14 3-9 1.5 3H27"
        fill="none"
        className="stroke-sidebar-primary-foreground"
        strokeWidth="2.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/** Tab strip used at the top of a screen; the selected tab usually lives in the URL hash. */
export function ViewTabs<T extends string>({
  label,
  tabs,
  value,
  onChange,
}: {
  label: string;
  tabs: readonly { id: T; label: string; count?: number }[];
  value: T;
  onChange: (id: T) => void;
}) {
  return (
    <div role="tablist" aria-label={label} className="inline-flex rounded-lg border bg-card p-0.5">
      {tabs.map((t) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          aria-selected={value === t.id}
          onClick={() => onChange(t.id)}
          className={cn(
            "cursor-pointer rounded-md px-3.5 py-1.5 text-sm font-medium whitespace-nowrap transition-colors",
            value === t.id
              ? "bg-primary text-primary-foreground"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {t.label}
          {t.count !== undefined && t.count > 0 ? (
            <span className="ml-1.5 tabular-nums opacity-80">{t.count}</span>
          ) : null}
        </button>
      ))}
    </div>
  );
}

const STAT_TEXT: Record<Tone, string> = {
  success: "text-success",
  warning: "text-warning",
  danger: "text-destructive",
  neutral: "text-foreground",
};

/** One figure in a summary strip. */
export function Stat({
  label,
  value,
  hint,
  tone = "neutral",
  testId,
}: {
  label: string;
  value: string;
  hint?: string;
  tone?: Tone;
  testId?: string;
}) {
  return (
    <div className="min-w-0 flex-1 rounded-xl border bg-card px-4 py-3 shadow-xs">
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      <p
        data-testid={testId}
        className={cn("mt-0.5 text-2xl font-semibold tracking-tight tabular-nums", STAT_TEXT[tone])}
      >
        {value}
      </p>
      {hint ? <p className="mt-0.5 truncate text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

/** Symbol between two figures of a strip: an arrow in a funnel, − and = in a sum. */
export function StatJoin({ children }: { children: ReactNode }) {
  return (
    <span aria-hidden="true" className="grid shrink-0 place-items-center text-lg text-muted-foreground">
      {children}
    </span>
  );
}

const TAG_TONES = {
  indigo: "bg-primary/10 text-primary",
  emerald: "bg-success/12 text-success",
  amber: "bg-warning/15 text-warning",
  rose: "bg-destructive/10 text-destructive",
  slate: "bg-muted text-muted-foreground",
} as const;
export type TagTone = keyof typeof TAG_TONES;

export function Tag({ tone = "slate", children }: { tone?: TagTone; children: ReactNode }) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-semibold whitespace-nowrap",
        TAG_TONES[tone],
      )}
    >
      {children}
    </span>
  );
}

export function downloadCsv(csv: string, filename: string) {
  downloadBlob(new Blob([csv], { type: "text/csv;charset=utf-8" }), filename);
}
