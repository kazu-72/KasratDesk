import { CheckCircle2, Fingerprint } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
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
import { useDevices } from "@/hooks/use-gym-data";
import { api } from "@/lib/api";
import type { DeviceUser, Member } from "@/lib/types";

import { useGym } from "./gym-context";
import { ActionButton, Field } from "./ui-bits";

export function EnrollDialog({ member, onClose }: { member: Member; onClose: () => void }) {
  const { run, busy } = useGym();
  const { data: devices = [] } = useDevices();
  const terminals = devices.filter((device) => device.connection === "lan");
  const [deviceId, setDeviceId] = useState<number | null>(null);
  const [verifiedUser, setVerifiedUser] = useState<DeviceUser | null | false>(null);
  const device =
    terminals.find((item) => item.id === deviceId) ??
    terminals.find((item) => item.online) ??
    terminals[0];
  const verifying = busy.has(`verify-user-${member.id}`);

  const verify = async () => {
    if (!device) return;
    const users = await run(
      `verify-user-${member.id}`,
      () => api.getDeviceUsers(device.id),
      {
        loading: `Checking Biometric ID ${member.biometric_uid} on ${device.name}…`,
        success: (items) =>
          items.some((item) => item.uid === member.biometric_uid)
            ? `Biometric ID ${member.biometric_uid} was found on ${device.name}`
            : `Biometric ID ${member.biometric_uid} was not found on ${device.name}`,
      },
    );
    if (users) {
      setVerifiedUser(users.find((item) => item.uid === member.biometric_uid) ?? false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !verifying && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Enroll on Machine</DialogTitle>
          <DialogDescription>
            {member.name} · Biometric ID {member.biometric_uid}
          </DialogDescription>
        </DialogHeader>

        <ol className="list-inside list-decimal space-y-2 rounded-lg border p-4 text-sm">
          <li>On the terminal, open its user enrollment menu.</li>
          <li>Enter Biometric ID {member.biometric_uid} exactly.</li>
          <li>Follow the terminal prompts to scan and save the fingerprint.</li>
        </ol>

        <Field label="Verify on Terminal">
          <Select
            value={device ? String(device.id) : ""}
            onValueChange={(value) => {
              setDeviceId(Number(value));
              setVerifiedUser(null);
            }}
          >
            <SelectTrigger aria-label="Terminal to verify" className="w-full">
              <SelectValue placeholder="Choose a LAN terminal" />
            </SelectTrigger>
            <SelectContent>
              {terminals.map((item) => (
                <SelectItem key={item.id} value={String(item.id)}>
                  {item.name}
                  {item.online === false ? " (offline)" : item.online === null ? " (not checked)" : ""}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>

        {verifiedUser ? (
          <div role="status" className="flex items-start gap-2 rounded-lg border border-success/40 bg-success/10 p-3 text-sm">
            <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" />
            <span>
              ID verified on the machine
              {verifiedUser.name ? ` as ${verifiedUser.name}` : ""}. Access is{" "}
              {verifiedUser.enabled ? "enabled" : "blocked"}. Template backup is a separate action.
            </span>
          </div>
        ) : verifiedUser === false ? (
          <p role="status" className="rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm">
            This ID was not found on the selected terminal. Check the numeric ID and save the enrollment there first.
          </p>
        ) : null}

        <DialogFooter>
          <Button variant="outline" disabled={verifying} onClick={onClose}>
            Close
          </Button>
          <ActionButton
            icon={<Fingerprint />}
            loading={verifying}
            disabled={!device}
            onClick={verify}
          >
            Verify ID on Machine
          </ActionButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
