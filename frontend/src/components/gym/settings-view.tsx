import { DatabaseBackup, Download, Save } from "lucide-react";
import { useState } from "react";

import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useSettings } from "@/hooks/use-gym-data";
import { api } from "@/lib/api";
import type { Settings } from "@/lib/types";

import { DeviceManager } from "./device-manager";
import { useGym } from "./gym-context";
import { ActionButton, EmptyRow, Field, Panel, Segmented, downloadBlob } from "./ui-bits";

export function SettingsView() {
  const { data, isError } = useSettings();
  if (isError) return <EmptyRow>Could not load settings from the local engine.</EmptyRow>;
  if (!data) return <EmptyRow>Loading settings…</EmptyRow>;
  return <SettingsForm initial={data} />;
}

const WA_MODES = [
  { value: "free", label: "Free 1-Click wa.me Links" },
  { value: "cloud", label: "Meta Official WhatsApp Cloud API" },
] as const;
const TEMPLATES = [
  ["tpl_renewal", "Renewal Reminder", "{name} {gym_name} {expiry_date}"],
  ["tpl_due", "Due Alert", "{name} {gym_name} {due_amount}"],
  ["tpl_receipt", "Payment Receipt", "{name} {gym_name} {amount} {invoice_no} {due_amount}"],
] as const;

function SettingsForm({ initial }: { initial: Settings }) {
  const { run, busy } = useGym();
  const [form, setForm] = useState<Settings>(initial);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const set = <K extends keyof Settings>(key: K, value: Settings[K]) =>
    setForm((prev) => ({ ...prev, [key]: value }));
  const dirty = JSON.stringify(form) !== JSON.stringify(initial);

  return (
    <div className="space-y-4">
      <Panel
        title="Biometric Devices"
        description="Every fingerprint terminal and USB scanner in the gym"
      >
        <div className="p-4">
          <DeviceManager />
        </div>
      </Panel>
      <div className="grid grid-cols-2 items-start gap-4">
        <div className="space-y-4">
          <Panel title="Gym Profile & GSTIN" description="Printed on every GST invoice">
            <div className="grid grid-cols-2 gap-3 p-4">
              <Field label="Gym Name" htmlFor="s-gym" className="col-span-2">
                <Input id="s-gym" value={form.gym_name} onChange={(e) => set("gym_name", e.target.value)} />
              </Field>
              <Field label="Address" htmlFor="s-address" className="col-span-2">
                <Textarea
                  id="s-address"
                  rows={2}
                  value={form.gym_address}
                  onChange={(e) => set("gym_address", e.target.value)}
                />
              </Field>
              <Field label="Phone (+91)" htmlFor="s-phone">
                <Input
                  id="s-phone"
                  inputMode="numeric"
                  maxLength={10}
                  className="font-mono"
                  value={form.gym_phone}
                  onChange={(e) => set("gym_phone", e.target.value.replace(/\D/g, ""))}
                />
              </Field>
              <Field label="GSTIN" htmlFor="s-gstin" hint="15 characters, e.g. 27ABCDE1234F1Z5">
                <Input
                  id="s-gstin"
                  maxLength={15}
                  className="font-mono uppercase"
                  value={form.gstin}
                  onChange={(e) => set("gstin", e.target.value.toUpperCase().trim())}
                />
              </Field>
            </div>
          </Panel>

          <Panel
            title="Daily Auto-Block"
            description="When KasratDesk blocks expired and frozen members on every device"
          >
            <div className="grid grid-cols-4 gap-3 p-4">
              <Field label="Daily Auto-Block Time" htmlFor="s-time" className="col-span-2">
                <Input
                  id="s-time"
                  type="time"
                  value={form.auto_block_time}
                  onChange={(e) => set("auto_block_time", e.target.value)}
                />
              </Field>
              <label className="col-span-4 flex cursor-pointer items-center justify-between gap-3 rounded-lg border px-3 py-2.5 text-sm">
                Automatically block expired &amp; frozen members on biometric machine
                <Switch
                  aria-label="Automatically block expired and frozen members on biometric machine"
                  checked={form.auto_block_enabled}
                  onCheckedChange={(v) => set("auto_block_enabled", v)}
                />
              </label>
            </div>
          </Panel>

          <Panel
            title="Attendance Auto-Sync"
            description="Read fingerprint check-ins without marking logs as processed"
          >
            <div className="p-4">
              <label className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border px-3 py-2.5 text-sm">
                Auto-Sync (every 5s)
                <Switch
                  aria-label="Auto-Sync attendance every 5 seconds"
                  checked={form.biometric_auto_sync_enabled}
                  onCheckedChange={(v) => set("biometric_auto_sync_enabled", v)}
                />
              </label>
            </div>
          </Panel>
        </div>

        <div className="space-y-4">
          <Panel title="WhatsApp Config" description="How reminders, due alerts and receipts go out">
            <div className="space-y-3 p-4">
              <Segmented
                label="WhatsApp mode"
                value={form.whatsapp_mode}
                options={WA_MODES}
                onChange={(v) => set("whatsapp_mode", v)}
              />
              <p className="text-xs text-muted-foreground">
                {form.whatsapp_mode === "free"
                  ? "Opens WhatsApp with the message filled in; the front desk presses send. No Meta account needed."
                  : "Messages are sent automatically through your Meta WhatsApp Business account."}
              </p>
              {form.whatsapp_mode === "cloud" ? (
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Phone Number ID" htmlFor="s-wa-id">
                    <Input
                      id="s-wa-id"
                      className="font-mono"
                      value={form.wa_phone_number_id}
                      onChange={(e) => set("wa_phone_number_id", e.target.value.trim())}
                    />
                  </Field>
                  <Field label="Access Token" htmlFor="s-wa-token">
                    <Input
                      id="s-wa-token"
                      type="password"
                      autoComplete="off"
                      className="font-mono"
                      value={form.wa_access_token}
                      onChange={(e) => set("wa_access_token", e.target.value.trim())}
                    />
                  </Field>
                </div>
              ) : null}
              {TEMPLATES.map(([key, label, vars]) => (
                <Field key={key} label={`${label} message`} htmlFor={`s-${key}`} hint={`You can use ${vars}`}>
                  <Textarea
                    id={`s-${key}`}
                    rows={3}
                    value={form[key]}
                    onChange={(e) => set(key, e.target.value)}
                  />
                </Field>
              ))}
            </div>
          </Panel>

          <Panel title="Backup & Export" description="Keep a copy of the gym's data">
            <div className="space-y-3 p-4">
              <div className="flex items-end gap-3">
                <Field label="Payments from" htmlFor="s-from">
                  <Input id="s-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
                </Field>
                <Field label="to" htmlFor="s-to">
                  <Input id="s-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
                </Field>
                <ActionButton
                  variant="outline"
                  icon={<Download />}
                  loading={busy.has("export")}
                  onClick={() =>
                    run("export", () => api.exportPayments(from, to), {
                      loading: "Preparing payments CSV…",
                      success: "Payments CSV downloaded",
                    }).then((blob) => blob && downloadBlob(blob, "kasratdesk-payments.csv"))
                  }
                >
                  CSV Export
                </ActionButton>
              </div>
              <ActionButton
                variant="outline"
                icon={<DatabaseBackup />}
                loading={busy.has("backup-db")}
                onClick={() =>
                  run("backup-db", api.backupDb, {
                    loading: "Backing up the local database…",
                    success: (r) => (r.path ? `Backup saved to ${r.path}` : "Database backup saved"),
                  })
                }
              >
                Local Database Backup
              </ActionButton>
            </div>
          </Panel>
        </div>
      </div>

      <div className="sticky bottom-0 flex items-center justify-end gap-3 rounded-xl border bg-card px-4 py-2.5 shadow-xs">
        <p className="text-xs text-muted-foreground">
          {dirty ? "You have unsaved changes." : "All settings are saved."}
        </p>
        <ActionButton
          icon={<Save />}
          loading={busy.has("save-settings")}
          disabled={!dirty}
          onClick={() =>
            run("save-settings", () => api.saveSettings(form), {
              loading: "Saving settings…",
              success: "Settings saved",
            })
          }
        >
          Save Settings
        </ActionButton>
      </div>
    </div>
  );
}
