import { DownloadCloud, Link2, Lock, LockOpen, UserPlus } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useDevices, useMembers } from "@/hooks/use-gym-data";
import { api } from "@/lib/api";
import { deviceMismatch } from "@/lib/gym-rules";
import type { DeviceUser, Member } from "@/lib/types";

import { useGym } from "./gym-context";
import { MemberSearch } from "./member-search";
import { ActionButton, EmptyRow, MemberStatusPill, Panel, Stat, StatusPill } from "./ui-bits";

export function DeviceUsers() {
  const { data: devices = [] } = useDevices();
  const { data: members = [] } = useMembers();
  const { run, busy, createFromDeviceUser } = useGym();
  const terminals = devices.filter((d) => d.connection === "lan");
  const [deviceId, setDeviceId] = useState<number | null>(null);
  const [users, setUsers] = useState<DeviceUser[] | null>(null);
  const [linking, setLinking] = useState<DeviceUser | null>(null);
  const device = terminals.find((d) => d.id === deviceId) ?? terminals.find((d) => d.online) ?? terminals[0];

  const byUid = new Map(members.map((m) => [m.biometric_uid, m]));
  const rows = (users ?? []).map((u) => ({ u, member: byUid.get(u.uid) }));
  const unmapped = rows.filter((r) => !r.member).map((r) => r.u);
  const mismatches = rows.flatMap((r) => {
    const fix = r.member ? deviceMismatch(r.member, r.u.enabled) : null;
    return r.member && fix ? [{ u: r.u, member: r.member, fix }] : [];
  });

  const fetchUsers = async () => {
    if (!device) return;
    const result = await run("fetch-users", () => api.getDeviceUsers(device.id), {
      loading: `Fetching every user stored on ${device.name}…`,
      success: (r) => `${r.length} user(s) found on ${device.name}`,
    });
    if (result) setUsers(result);
  };

  const setEnabled = (uid: number, enabled: boolean) =>
    setUsers((prev) => prev?.map((u) => (u.uid === uid ? { ...u, enabled } : u)) ?? null);

  const fix = async (member: Member, u: DeviceUser, action: "block" | "unblock") => {
    const done = await run(
      `fix-${member.id}`,
      () => (action === "block" ? api.blockMember(member.id) : api.unblockMember(member.id)),
      {
        loading: `${action === "block" ? "Blocking" : "Unblocking"} ${member.name} on the devices…`,
        success: `${member.name} is now ${action === "block" ? "blocked" : "allowed"} on the devices`,
      },
    );
    if (done) setEnabled(u.uid, action === "unblock");
  };

  const link = async (member: Member, u: DeviceUser) => {
    const saved = await run(
      "link-user",
      () =>
        api.updateMember(member.id, {
          name: member.name,
          phone: member.phone,
          biometric_uid: u.uid,
          finger_slot: member.finger_slot,
          rfid_card: member.rfid_card,
          backup_pin: member.backup_pin,
        }),
      {
        loading: `Linking device user ${u.uid} to ${member.name}…`,
        success: `Device user ${u.uid} is now ${member.name}`,
      },
    );
    if (saved) setLinking(null);
  };

  return (
    <div className="space-y-3">
      <Panel
        title="Fetch Users Already on a Device"
        description="Reads enrolled user IDs and names from the physical machine and compares them with your member list."
      >
        <div className="flex items-center gap-2 p-4">
          <Select
            value={device ? String(device.id) : ""}
            onValueChange={(v) => {
              setDeviceId(Number(v));
              setUsers(null);
            }}
          >
            <SelectTrigger aria-label="Device to read" className="w-80">
              <SelectValue placeholder="Choose a device" />
            </SelectTrigger>
            <SelectContent>
              {terminals.map((d) => (
                <SelectItem key={d.id} value={String(d.id)}>
                  {d.name} {d.online === false ? "(offline)" : d.online === null ? "(not checked)" : ""}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <ActionButton
            icon={<DownloadCloud />}
            loading={busy.has("fetch-users")}
            disabled={!device}
            onClick={fetchUsers}
          >
            Fetch All Users from Device
          </ActionButton>
        </div>
      </Panel>

      {users ? (
        <>
          <div className="flex gap-3">
            <Stat label="Users on Device" value={String(users.length)} testId="du-total" />
            <Stat
              label="Linked to Members"
              value={String(users.length - unmapped.length)}
              tone="success"
              testId="du-linked"
            />
            <Stat
              label="Unmapped Device Users"
              value={String(unmapped.length)}
              tone={unmapped.length > 0 ? "warning" : "neutral"}
              testId="du-unmapped"
            />
            <Stat
              label="Sync Mismatches"
              value={String(mismatches.length)}
              tone={mismatches.length > 0 ? "danger" : "neutral"}
              testId="du-mismatches"
            />
          </div>

          <Panel
            title="Unmapped Device Users"
            description="Fingerprints on the machine that are not linked to any gym member in KasratDesk."
          >
            {unmapped.length === 0 ? (
              <EmptyRow>Every user on this device is linked to a member.</EmptyRow>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="pl-5">Device UID</TableHead>
                    <TableHead>Name on Device</TableHead>
                    <TableHead className="text-right">Templates</TableHead>
                    <TableHead>On Device</TableHead>
                    <TableHead className="pr-5 text-right">Action</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {unmapped.map((u) => (
                    <TableRow key={u.uid}>
                      <TableCell className="py-2 pl-5 font-mono text-xs font-semibold">{u.uid}</TableCell>
                      <TableCell className="py-2 font-medium">
                        {u.name || <span className="text-muted-foreground">No name saved</span>}
                      </TableCell>
                      <TableCell className="py-2 text-right tabular-nums">
                        {u.fingerprints ?? "Not reported by terminal"}
                      </TableCell>
                      <TableCell className="py-2">
                        <StatusPill tone={u.enabled ? "warning" : "neutral"}>
                          {u.enabled ? "Can enter" : "Blocked"}
                        </StatusPill>
                      </TableCell>
                      <TableCell className="py-2 pr-5">
                        <div className="flex justify-end gap-1.5">
                          <Button
                            size="sm"
                            variant="outline"
                            aria-label={`Link device user ${u.uid} to an existing member`}
                            onClick={() => setLinking(u)}
                          >
                            <Link2 /> Link to Existing Member
                          </Button>
                          <Button
                            size="sm"
                            aria-label={`Create member profile for device user ${u.uid}`}
                            onClick={() => createFromDeviceUser(u)}
                          >
                            <UserPlus /> Create Member Profile
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </Panel>

          <Panel
            title="Sync Mismatches"
            description="Members whose status in KasratDesk does not match what the machine allows."
          >
            {mismatches.length === 0 ? (
              <EmptyRow>The device and KasratDesk agree on everyone.</EmptyRow>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="pl-5">Member</TableHead>
                    <TableHead>In KasratDesk</TableHead>
                    <TableHead>On Device</TableHead>
                    <TableHead className="pr-5 text-right">Action</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {mismatches.map(({ u, member, fix: action }) => (
                    <TableRow key={u.uid}>
                      <TableCell className="py-2 pl-5">
                        <p className="font-medium">{member.name}</p>
                        <p className="font-mono text-xs text-muted-foreground">Device UID {u.uid}</p>
                      </TableCell>
                      <TableCell className="py-2">
                        <MemberStatusPill member={member} />
                      </TableCell>
                      <TableCell className="py-2">
                        <StatusPill tone={u.enabled ? "success" : "danger"}>
                          {u.enabled ? "Still Active" : "Blocked"}
                        </StatusPill>
                      </TableCell>
                      <TableCell className="py-2 pr-5 text-right">
                        <ActionButton
                          size="sm"
                          variant={action === "block" ? "destructive" : "outline"}
                          icon={action === "block" ? <Lock /> : <LockOpen />}
                          loading={busy.has(`fix-${member.id}`)}
                          aria-label={`Fix ${member.name}`}
                          onClick={() => fix(member, u, action)}
                        >
                          {action === "block" ? "Fix & Block Now" : "Fix & Unblock Now"}
                        </ActionButton>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </Panel>
        </>
      ) : (
        <EmptyRow>
          Choose a device and fetch its users to find fingerprints that are not linked to a member.
        </EmptyRow>
      )}

      {linking ? (
        <Dialog open onOpenChange={(open) => !open && setLinking(null)}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>Link Device User {linking.uid}</DialogTitle>
              <DialogDescription>
                Pick the member this fingerprint belongs to. Their Biometric ID changes to {linking.uid}; if
                they had another user on the machine, it shows up here as unmapped.
              </DialogDescription>
            </DialogHeader>
            <MemberSearch
              label="Member to link"
              placeholder="Search name, phone or biometric ID"
              onPick={(m) => void link(m, linking)}
            />
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}
