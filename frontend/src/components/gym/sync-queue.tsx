import { format } from "date-fns";
import { RotateCw } from "lucide-react";

import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useQueue } from "@/hooks/use-gym-data";
import { api } from "@/lib/api";
import type { QueueStatus } from "@/lib/types";

import { useGym } from "./gym-context";
import { ActionButton, EmptyRow, Panel, Stat, StatusPill, Tag, type Tone } from "./ui-bits";

const STATUS: Record<QueueStatus, { label: string; tone: Tone }> = {
  pending: { label: "Queued", tone: "warning" },
  completed: { label: "Completed", tone: "success" },
  failed: { label: "Failed", tone: "danger" },
};

export function SyncQueue() {
  const { data: queue, isError } = useQueue();
  const { run, busy } = useGym();
  const rows = queue ?? [];
  const count = (s: QueueStatus) => rows.filter((q) => q.status === s).length;
  const open = count("pending") + count("failed");

  if (isError) return <EmptyRow>Could not load the sync queue from the local engine.</EmptyRow>;

  return (
    <div className="space-y-3">
      <div className="flex gap-3">
        <Stat label="Queued" value={String(count("pending"))} hint="Waiting for a device to come back" tone={count("pending") > 0 ? "warning" : "neutral"} testId="queue-pending" />
        <Stat label="Failed" value={String(count("failed"))} hint="The device refused or timed out" tone={count("failed") > 0 ? "danger" : "neutral"} testId="queue-failed" />
        <Stat label="Completed" value={String(count("completed"))} hint="Done on the device" tone="success" testId="queue-completed" />
      </div>
      <Panel
        title="Hardware Sync Queue"
        description="Block, unblock and fingerprint commands sent to each device. Nothing is lost when a device is off."
        action={
          <ActionButton
            size="sm"
            icon={<RotateCw />}
            loading={busy.has("queue-retry")}
            disabled={open === 0}
            onClick={() =>
              run("queue-retry", api.retryQueue, {
                loading: "Retrying queued and failed commands…",
                success: (r) =>
                  `${r.completed} command(s) completed${
                    r.waiting > 0 ? ` · ${r.waiting} still waiting for an offline device` : ""
                  }`,
              })
            }
          >
            Retry Failed
          </ActionButton>
        }
      >
        {queue && rows.length === 0 ? (
          <EmptyRow>No hardware commands yet.</EmptyRow>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-5">Time</TableHead>
                <TableHead>Command</TableHead>
                <TableHead>Member</TableHead>
                <TableHead>Target Device</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="pr-5 text-right">Tries</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((q) => (
                <TableRow key={q.id}>
                  <TableCell className="py-2 pl-5 font-mono text-xs whitespace-nowrap">
                    {format(new Date(q.created_at), "d MMM · hh:mm a")}
                  </TableCell>
                  <TableCell className="py-2">
                    <Tag tone={q.command === "Block" ? "rose" : q.command === "Unblock" ? "emerald" : "indigo"}>
                      {q.command}
                    </Tag>
                  </TableCell>
                  <TableCell className="py-2 font-medium">{q.member_name}</TableCell>
                  <TableCell className="py-2">{q.device_name}</TableCell>
                  <TableCell className="max-w-96 py-2">
                    <StatusPill tone={STATUS[q.status].tone}>{STATUS[q.status].label}</StatusPill>
                    {q.reason ? (
                      <p className="mt-1 text-xs whitespace-normal text-muted-foreground">{q.reason}</p>
                    ) : null}
                  </TableCell>
                  <TableCell className="py-2 pr-5 text-right tabular-nums">{q.attempts}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Panel>
    </div>
  );
}
