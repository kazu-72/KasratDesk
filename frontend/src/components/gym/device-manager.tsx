import { formatDistanceToNow } from "date-fns";
import {
  Clock,
  DoorOpen,
  DownloadCloud,
  PlugZap,
  Plus,
  Power,
  Radar,
  Trash2,
  UploadCloud,
  Usb,
  Wifi,
} from "lucide-react";
import { useState } from "react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { useDevices } from "@/hooks/use-gym-data";
import { api } from "@/lib/api";
import { CONNECTION_LABEL, DEVICE_ROLES, isIpv4, usagePercent } from "@/lib/gym-rules";
import type { BioDevice, DeviceInput, DiscoveredDevice } from "@/lib/types";
import { cn } from "@/lib/utils";

import { FormDialog, type FormField, type FormValues } from "./form-dialog";
import { useGym } from "./gym-context";
import { ActionButton, EmptyRow, Panel, StatusPill, Tag } from "./ui-bits";

const isLan = (v: FormValues) => v["connection"] === CONNECTION_LABEL.lan;

const DEVICE_FIELDS: FormField[] = [
  { key: "name", label: "Device Name", kind: "text" },
  { key: "location", label: "Location", kind: "text" },
  {
    key: "connection",
    label: "Connection Type",
    kind: "select",
    options: [CONNECTION_LABEL.lan, CONNECTION_LABEL.usb],
    wide: true,
  },
  { key: "role", label: "Device Role", kind: "select", options: DEVICE_ROLES, wide: true },
  { key: "ip", label: "Static IP Address", kind: "text", optional: true, wide: true, showIf: isLan },
  { key: "port", label: "Port", kind: "number", max: 65535, showIf: isLan },
  { key: "comm_key", label: "Comm Key", kind: "number", min: 0, showIf: isLan },
  { key: "has_relay", label: "Relay / door lock attached (enables remote door unlock)", kind: "checkbox" },
];

const nf = new Intl.NumberFormat("en-IN");

function CapacityBar({ label, used, capacity }: { label: string; used: number; capacity: number }) {
  const pct = usagePercent(used, capacity);
  return (
    <div>
      <div className="flex justify-between text-xs">
        <span className="text-muted-foreground">{label}</span>
        <span className="font-medium tabular-nums">
          {nf.format(used)} / {nf.format(capacity)}
        </span>
      </div>
      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted">
        <div
          className={cn(
            "h-full rounded-full",
            pct >= 90 ? "bg-destructive" : pct >= 70 ? "bg-warning" : "bg-primary",
          )}
          style={{ width: `${Math.max(pct, 2)}%` }}
        />
      </div>
    </div>
  );
}

export function DeviceManager() {
  const { data: devices, isError } = useDevices();
  const { run, busy } = useGym();
  const [adding, setAdding] = useState(false);
  const [found, setFound] = useState<DiscoveredDevice[] | null>(null);
  const [removing, setRemoving] = useState<BioDevice | null>(null);
  const list = devices ?? [];
  const addedIps = new Set(list.map((d) => d.ip));
  const unchecked = list.filter((d) => d.online === null).length;

  const create = (input: DeviceInput, key = `device-add-${input.ip}`) =>
    run(key, () => api.createDevice(input), {
      loading: `Adding ${input.name}…`,
      success: `${input.name} added`,
    });

  const save = (v: FormValues) =>
    create(
      {
      name: (v["name"] ?? "").trim(),
      location: (v["location"] ?? "").trim(),
      connection: isLan(v) ? "lan" : "usb",
      role: DEVICE_ROLES.find((r) => r === v["role"]) ?? "Entry & Access Control",
      ip: isLan(v) ? (v["ip"] ?? "").trim() : "",
      port: Number(v["port"] || 5005),
      comm_key: Number(v["comm_key"] || 0),
      has_relay: v["has_relay"] === "true",
      },
      "device-add",
    );

  const act = <T,>(
    d: BioDevice,
    action: string,
    fn: (id: number) => Promise<T>,
    loading: string,
    success: string | ((r: T) => string),
  ) => run(`dev-${d.id}-${action}`, () => fn(d.id), { loading, success });

  if (isError) return <EmptyRow>Could not load biometric devices from the local engine.</EmptyRow>;

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          {list.filter((d) => d.online).length} of {list.length} device(s) online
          {unchecked > 0 ? ` · ${unchecked} not checked` : ""}
        </p>
        <div className="flex gap-2">
          <ActionButton
            variant="outline"
            icon={<Radar />}
            loading={busy.has("discover")}
            onClick={() =>
              run("discover", api.discoverDevices, {
                loading: "Scanning the gym's network for biometric terminals on port 4370…",
                success: (r) => `${r.length} terminal(s) found on the network`,
              }).then((r) => r && setFound(r))
            }
          >
            Scan Local Network
          </ActionButton>
          <Button onClick={() => setAdding(true)}>
            <Plus /> Add Local Device
          </Button>
        </div>
      </div>

      {found ? (
        <Panel
          title="Terminals Found on the Network"
          description="Devices answering on port 4370 in the gym's subnet"
          action={
            <Button size="sm" variant="ghost" onClick={() => setFound(null)}>
              Close
            </Button>
          }
        >
          {found.length === 0 ? (
            <EmptyRow>No terminal answered. Check that the machines are on the same network.</EmptyRow>
          ) : (
            <ul aria-label="Terminals found" className="divide-y">
              {found.map((f) => {
                const added = f.already_added || addedIps.has(f.ip);
                return (
                  <li key={f.ip} className="flex items-center gap-4 px-5 py-2.5 text-sm">
                    <p className="w-36 font-mono text-xs">
                      {f.ip}:{f.port}
                    </p>
                    <p className="min-w-0 flex-1 font-medium">{f.model}</p>
                    <p className="font-mono text-xs text-muted-foreground">S/N {f.serial}</p>
                    {added ? (
                      <StatusPill tone="success">Already added</StatusPill>
                    ) : (
                      <ActionButton
                        size="sm"
                        icon={<Plus />}
                        loading={busy.has(`device-add-${f.ip}`)}
                        aria-label={`Add ${f.model} at ${f.ip}`}
                        onClick={() =>
                          create({
                            name: f.model,
                            location: "Location not set",
                            connection: "lan",
                            role: "Entry & Access Control",
                            ip: f.ip,
                            port: f.port,
                            comm_key: 0,
                            has_relay: false,
                          })
                        }
                      >
                        Add Device
                      </ActionButton>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>
      ) : null}

      {devices && list.length === 0 ? (
        <EmptyRow>No biometric device yet. Scan the network or add one by hand.</EmptyRow>
      ) : null}

      <div className="grid grid-cols-2 items-start gap-3 2xl:grid-cols-3">
        {list.map((d) => {
          const lan = d.connection === "lan";
          const key = (action: string) => busy.has(`dev-${d.id}-${action}`);
          return (
            <section key={d.id} aria-label={d.name} className="rounded-xl border bg-card shadow-xs">
              <header className="flex items-start gap-3 border-b px-4 py-3">
                <span className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-lg bg-accent text-primary">
                  {lan ? <Wifi className="size-4" /> : <Usb className="size-4" />}
                </span>
                <div className="min-w-0 flex-1">
                  <h3 className="truncate text-sm font-semibold tracking-tight">{d.name}</h3>
                  <p className="truncate text-xs text-muted-foreground">
                    {d.location}
                    {lan ? (
                      <span className="font-mono">
                        {" "}
                        · {d.ip}:{d.port}
                      </span>
                    ) : (
                      " · USB"
                    )}
                  </p>
                </div>
                <StatusPill
                  tone={d.online === null ? "neutral" : d.online ? "success" : "danger"}
                >
                  {d.online === null ? "Not checked" : d.online ? "Online" : "Offline"}
                </StatusPill>
              </header>

              <div className="space-y-3 px-4 py-3">
                <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                  <Tag tone="indigo">{d.role}</Tag>
                  {lan ? <Tag tone="indigo">Comm Key {d.comm_key}</Tag> : null}
                  {d.has_relay ? <Tag tone="emerald">Door lock attached</Tag> : null}
                  <span className="ml-auto">
                    {d.online === false
                      ? "Not connected"
                      : d.online === null
                        ? "Not checked"
                        : `Firmware ${d.firmware === "Realtime SDK unavailable" ? "Realtime" : d.firmware}`}
                  </span>
                </div>
                {!d.online && d.last_seen ? (
                  <p className="rounded-md bg-destructive/10 px-2.5 py-1.5 text-xs font-medium text-destructive">
                    Last seen {formatDistanceToNow(new Date(d.last_seen), { addSuffix: true })}. Commands
                    for this device wait in the Hardware Sync Queue.
                  </p>
                ) : null}
                {d.storage ? (
                  <div className="space-y-2">
                    <CapacityBar label="Users" used={d.storage.users} capacity={d.storage.users_capacity} />
                    <CapacityBar
                      label="Fingerprints"
                      used={d.storage.fingerprints}
                      capacity={d.storage.fingerprints_capacity}
                    />
                    <CapacityBar
                      label="Attendance Logs"
                      used={d.storage.logs}
                      capacity={d.storage.logs_capacity}
                    />
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    Desktop scanner — used to enroll fingerprints at the front desk. It stores no users
                    or logs.
                  </p>
                )}
                <div className="flex flex-wrap gap-1.5">
                  <ActionButton
                    size="sm"
                    variant="outline"
                    icon={<PlugZap />}
                    loading={key("test")}
                    onClick={() =>
                      act(
                        d,
                        "test",
                        async (id) => {
                          const r = await api.testDevice(id);
                          if (!r.connected) throw new Error(r.message ?? `${d.name} did not respond`);
                          return r;
                        },
                        `Testing ${d.name}… If the reader is busy, the test will run next.`,
                        `${d.name} responded`,
                      )
                    }
                  >
                    Test Connection
                  </ActionButton>
                  {d.has_relay ? (
                    <ActionButton
                      size="sm"
                      variant="outline"
                      icon={<DoorOpen />}
                      loading={key("unlock")}
                      onClick={() =>
                        act(d, "unlock", api.unlockDoor, `Unlocking the door at ${d.name}…`, "Door unlocked for 3 seconds")
                      }
                    >
                      Unlock Door (3s)
                    </ActionButton>
                  ) : null}
                  {lan ? (
                    <>
                      <ActionButton
                        size="sm"
                        variant="outline"
                        icon={<Clock />}
                        loading={key("sync-time")}
                        onClick={() =>
                          act(d, "sync-time", api.syncDeviceTime, `Setting the clock on ${d.name}…`, `Clock on ${d.name} matches this PC`)
                        }
                      >
                        Sync Clock
                      </ActionButton>
                      <ActionButton
                        size="sm"
                        variant="outline"
                        icon={<DownloadCloud />}
                        loading={key("pull-logs")}
                        onClick={() =>
                          act(d, "pull-logs", api.pullDeviceLogs, `Pulling punches from ${d.name}…`, (r) => `${r.imported} new punch(es) pulled from ${d.name}`)
                        }
                      >
                        Pull Logs
                      </ActionButton>
                      <ActionButton
                        size="sm"
                        variant="outline"
                        icon={<Power />}
                        loading={key("restart")}
                        onClick={() =>
                          act(d, "restart", api.restartDevice, `Restarting ${d.name}…`, `${d.name} restarted`)
                        }
                      >
                        Restart Device
                      </ActionButton>
                    </>
                  ) : null}
                </div>
              </div>

              <footer className="flex items-center justify-between gap-2 border-t px-4 py-2">
                {lan ? (
                  <ActionButton
                    size="sm"
                    variant="ghost"
                    className="-ml-2 text-primary"
                    icon={<UploadCloud />}
                    loading={key("push-all")}
                    onClick={() =>
                      act(
                        d,
                        "push-all",
                        api.pushAllActive,
                        `Sending every active member's saved fingerprint to ${d.name}…`,
                        (r) =>
                          `${r.pushed} active member(s) restored on ${d.name}${
                            r.skipped > 0 ? ` · ${r.skipped} skipped (no saved fingerprint)` : ""
                          }`,
                      )
                    }
                  >
                    Sync All Templates to New Device
                  </ActionButton>
                ) : (
                  <span />
                )}
                <Button
                  size="icon"
                  variant="ghost"
                  className="size-7 text-muted-foreground hover:text-destructive"
                  aria-label={`Remove ${d.name}`}
                  onClick={() => setRemoving(d)}
                >
                  <Trash2 />
                </Button>
              </footer>
            </section>
          );
        })}
      </div>

      {adding ? (
        <FormDialog
          title="Add Local Device"
          description="A fingerprint terminal on the gym's network or a USB scanner on this PC."
          fields={DEVICE_FIELDS}
          initial={{
            connection: CONNECTION_LABEL.lan,
            role: "Entry & Access Control",
            port: "5005",
            comm_key: "0",
            has_relay: "false",
          }}
          submitLabel="Add Device"
          busyKey="device-add"
          validate={(v) =>
            isLan(v) && !isIpv4((v["ip"] ?? "").trim())
              ? "Enter the device's static IP address, e.g. 192.168.1.201"
              : undefined
          }
          onSubmit={save}
          onClose={() => setAdding(false)}
        />
      ) : null}

      <AlertDialog open={removing !== null} onOpenChange={(open) => !open && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {removing?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              KasratDesk will stop syncing with this device. Members and fingerprints saved on this PC
              are kept.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep Device</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const d = removing;
                if (!d) return;
                void run(`dev-${d.id}-remove`, () => api.deleteDevice(d.id), {
                  loading: `Removing ${d.name}…`,
                  success: `${d.name} removed`,
                });
              }}
            >
              Remove Device
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
