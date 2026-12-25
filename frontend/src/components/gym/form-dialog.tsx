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

import { useGym } from "./gym-context";
import { ActionButton, Field } from "./ui-bits";

export interface FormField {
  key: string;
  label: string;
  kind: "text" | "number" | "phone" | "date" | "select" | "checkbox";
  options?: readonly string[];
  /** Lowest allowed number; defaults to 1. */
  min?: number;
  max?: number;
  optional?: boolean;
  hint?: string;
  /** Takes the full width of the two-column form. */
  wide?: boolean;
  /** Hides the field (and skips its checks) unless this returns true. */
  showIf?: (values: FormValues) => boolean;
}

export type FormValues = Record<string, string>;

function fieldError(f: FormField, value: string) {
  if (f.kind === "checkbox" || f.kind === "select") return undefined;
  if (!value.trim()) return f.optional ? undefined : `Enter ${f.label.toLowerCase()}`;
  if (f.kind === "phone" && !/^[6-9]\d{9}$/.test(value)) return "Enter a 10-digit mobile number";
  if (f.kind === "number") {
    const n = Number(value);
    const min = f.min ?? 1;
    if (n < min) return `Must be ${min} or more`;
    if (f.max !== undefined && n > f.max) return `Must be ${f.max} or less`;
  }
  return undefined;
}

/**
 * Small add/edit form built from a field list. Numbers and checkboxes travel as strings
 * ("1500", "true"); the caller converts them when it builds the API input.
 */
export function FormDialog({
  title,
  description,
  fields,
  initial,
  submitLabel,
  busyKey,
  validate,
  onSubmit,
  onClose,
}: {
  title: string;
  description: string;
  fields: FormField[];
  initial: FormValues;
  submitLabel: string;
  busyKey: string;
  /** Cross-field check; return a message to block saving. */
  validate?: (values: FormValues) => string | undefined;
  /** Resolves to something truthy when saved, which closes the dialog. */
  onSubmit: (values: FormValues) => Promise<unknown>;
  onClose: () => void;
}) {
  const { busy } = useGym();
  const [values, setValues] = useState(initial);
  const [tried, setTried] = useState(false);
  const get = (key: string) => values[key] ?? "";
  const set = (key: string, value: string) => setValues((prev) => ({ ...prev, [key]: value }));
  const shown = (f: FormField) => f.showIf?.(values) ?? true;
  const errors = fields.map((f) => (shown(f) ? fieldError(f, get(f.key)) : undefined));
  const formError = errors.some(Boolean) ? undefined : validate?.(values);

  const save = async () => {
    setTried(true);
    if (errors.some(Boolean) || formError) return;
    if (await onSubmit(values)) onClose();
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-3">
          {fields.map((f, i) => {
            if (!shown(f)) return null;
            const id = `f-${f.key}`;
            const span = f.wide ? "col-span-2" : "";
            if (f.kind === "checkbox") {
              return (
                <label
                  key={f.key}
                  className="col-span-2 flex cursor-pointer items-center gap-2.5 rounded-lg border bg-muted/50 px-3 py-2.5 text-sm"
                >
                  <Checkbox
                    checked={get(f.key) === "true"}
                    onCheckedChange={(v) => set(f.key, String(v === true))}
                  />
                  {f.label}
                </label>
              );
            }
            if (f.kind === "select") {
              return (
                <Field key={f.key} label={f.label} hint={f.hint} className={span}>
                  <Select value={get(f.key)} onValueChange={(v) => set(f.key, v)}>
                    <SelectTrigger aria-label={f.label} className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {(f.options ?? []).map((o) => (
                        <SelectItem key={o} value={o}>
                          {o}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
              );
            }
            const numeric = f.kind === "number" || f.kind === "phone";
            return (
              <Field
                key={f.key}
                label={f.label}
                htmlFor={id}
                hint={f.hint}
                error={tried ? errors[i] : undefined}
                className={span}
              >
                <Input
                  id={id}
                  type={f.kind === "date" ? "date" : "text"}
                  {...(numeric ? { inputMode: "numeric" as const } : {})}
                  {...(f.kind === "phone" ? { maxLength: 10 } : {})}
                  className={numeric ? "tabular-nums" : undefined}
                  value={get(f.key)}
                  onChange={(e) =>
                    set(f.key, numeric ? e.target.value.replace(/\D/g, "") : e.target.value)
                  }
                />
              </Field>
            );
          })}
        </div>
        {tried && formError ? (
          <p role="alert" className="text-xs font-medium text-destructive">
            {formError}
          </p>
        ) : null}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <ActionButton loading={busy.has(busyKey)} onClick={save}>
            {submitLabel}
          </ActionButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
