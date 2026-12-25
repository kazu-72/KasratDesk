import { format } from "date-fns";
import { ArrowRight, CalendarClock, Plus, UserCheck } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
import { useHashView, useLeads } from "@/hooks/use-gym-data";
import { api } from "@/lib/api";
import { LEAD_STAGES, formatDate, formatPhone, leadFunnel, todayISO } from "@/lib/gym-rules";
import type { Lead, LeadSource, LeadStage } from "@/lib/types";
import { cn } from "@/lib/utils";

import { useGym } from "./gym-context";
import { EmptyRow, Stat, StatJoin, Tag, ViewTabs, type TagTone } from "./ui-bits";

const SOURCE_TONE: Record<LeadSource, TagTone> = {
  "Walk-in": "slate",
  Instagram: "rose",
  Referral: "emerald",
  Google: "indigo",
  WhatsApp: "amber",
};

const STAGE_BAR: Record<LeadStage, string> = {
  New: "bg-primary",
  "Follow-up": "bg-warning",
  Trial: "bg-chart-5",
  Joined: "bg-success",
  Lost: "bg-destructive",
};

const LAYOUTS = [
  { id: "", label: "Kanban" },
  { id: "table", label: "Table" },
] as const;

const isOpen = (lead: Lead) => lead.stage !== "Joined" && lead.stage !== "Lost";

function followUpText(lead: Lead) {
  if (!lead.follow_up_date) return null;
  const today = todayISO();
  if (lead.follow_up_date === today) return "Follow up today";
  return `${lead.follow_up_date < today ? "Overdue since" : "Follow up"} ${formatDate(lead.follow_up_date)}`;
}

export function LeadsView() {
  const [, sub, setView] = useHashView();
  const { data: leads, isError } = useLeads();
  const { run, busy, openEnquiry, convertLead } = useGym();
  const [dragOver, setDragOver] = useState<LeadStage | null>(null);
  const layout = sub === "table" ? "table" : "";
  const all = leads ?? [];
  const funnel = leadFunnel(all);
  const today = todayISO();

  if (isError) return <EmptyRow>Could not load enquiries from the local engine.</EmptyRow>;

  const update = (lead: Lead, stage: LeadStage, followUp: string | null) => {
    if (stage === lead.stage && followUp === lead.follow_up_date) return;
    void run(`lead-${lead.id}`, () => api.updateLead(lead.id, { stage, follow_up_date: followUp }), {
      loading: `Updating ${lead.name}…`,
      success:
        stage === lead.stage
          ? `Follow-up date saved for ${lead.name}`
          : `${lead.name} moved to ${stage}`,
    });
  };

  const stageSelect = (lead: Lead) => (
    <Select
      value={lead.stage}
      disabled={busy.has(`lead-${lead.id}`)}
      onValueChange={(v) => {
        const stage = LEAD_STAGES.find((s) => s === v);
        if (stage) update(lead, stage, lead.follow_up_date);
      }}
    >
      <SelectTrigger aria-label={`Stage for ${lead.name}`} className="h-7 w-28 text-xs">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {LEAD_STAGES.map((s) => (
          <SelectItem key={s} value={s}>
            {s}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );

  const convertButton = (lead: Lead) =>
    isOpen(lead) ? (
      <Button
        size="sm"
        className="h-7 px-2 text-xs"
        aria-label={`Convert ${lead.name} to member`}
        onClick={() => convertLead(lead)}
      >
        <UserCheck /> Convert to Member
      </Button>
    ) : null;

  return (
    <div className="space-y-3">
      <div className="flex gap-2">
        <Stat label="Enquiries" value={String(funnel.enquiries)} hint="All captured leads" testId="funnel-enquiries" />
        <StatJoin>
          <ArrowRight className="size-4" />
        </StatJoin>
        <Stat
          label="Follow-ups Today"
          value={String(funnel.followups_today)}
          hint="Due today or overdue"
          tone={funnel.followups_today > 0 ? "warning" : "neutral"}
          testId="funnel-followups"
        />
        <StatJoin>
          <ArrowRight className="size-4" />
        </StatJoin>
        <Stat label="Trials Booked" value={String(funnel.trials)} hint="In the Trial stage" testId="funnel-trials" />
        <StatJoin>
          <ArrowRight className="size-4" />
        </StatJoin>
        <Stat
          label="Converted"
          value={String(funnel.converted)}
          hint={
            funnel.enquiries > 0
              ? `${Math.round((funnel.converted / funnel.enquiries) * 100)}% of enquiries joined`
              : "No enquiries yet"
          }
          tone="success"
          testId="funnel-converted"
        />
      </div>

      <div className="flex items-center justify-between gap-3">
        <ViewTabs
          label="Leads layout"
          tabs={LAYOUTS}
          value={layout}
          onChange={(id) => setView("leads", id)}
        />
        <Button onClick={openEnquiry}>
          <Plus /> New Enquiry
        </Button>
      </div>

      {layout === "" ? (
        <div className="grid grid-cols-5 gap-3">
          {LEAD_STAGES.map((stage) => {
            const cards = all.filter((l) => l.stage === stage);
            return (
              <section
                key={stage}
                aria-label={`${stage} leads`}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOver(stage);
                }}
                onDragLeave={() => setDragOver((s) => (s === stage ? null : s))}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOver(null);
                  const lead = all.find((l) => l.id === Number(e.dataTransfer.getData("text/plain")));
                  if (lead) update(lead, stage, lead.follow_up_date);
                }}
                className={cn(
                  "flex min-h-72 min-w-0 flex-col rounded-xl border bg-muted/50 transition-colors",
                  dragOver === stage && "border-primary bg-accent",
                )}
              >
                <header className="flex items-center gap-2 px-3 py-2.5">
                  <span className={cn("size-2 rounded-full", STAGE_BAR[stage])} />
                  <h2 className="text-xs font-semibold tracking-wide uppercase">{stage}</h2>
                  <span className="ml-auto rounded-full bg-card px-2 py-px text-xs font-semibold tabular-nums ring-1 ring-border">
                    {cards.length}
                  </span>
                </header>
                <ul className="flex-1 space-y-2 px-2 pb-2">
                  {cards.map((lead) => {
                    const followUp = isOpen(lead) ? followUpText(lead) : null;
                    const dueNow = lead.follow_up_date !== null && lead.follow_up_date <= today;
                    return (
                      <li
                        key={lead.id}
                        draggable
                        onDragStart={(e) => e.dataTransfer.setData("text/plain", String(lead.id))}
                        className="cursor-grab space-y-1.5 rounded-lg border bg-card p-2.5 shadow-xs active:cursor-grabbing"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <p className="min-w-0 truncate text-sm font-semibold">{lead.name}</p>
                          <Tag tone={SOURCE_TONE[lead.source]}>{lead.source}</Tag>
                        </div>
                        <p className="font-mono text-xs text-muted-foreground">
                          {formatPhone(lead.phone)}
                        </p>
                        <p className="text-xs">
                          <span className="font-medium">{lead.interest}</span>
                          {lead.note ? (
                            <span className="text-muted-foreground"> · {lead.note}</span>
                          ) : null}
                        </p>
                        {followUp ? (
                          <p
                            className={cn(
                              "flex items-center gap-1 text-xs font-medium",
                              dueNow ? "text-warning" : "text-muted-foreground",
                            )}
                          >
                            <CalendarClock className="size-3.5" /> {followUp}
                          </p>
                        ) : null}
                        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                          {stageSelect(lead)}
                          {convertButton(lead)}
                        </div>
                      </li>
                    );
                  })}
                  {cards.length === 0 ? (
                    <li className="px-2 py-6 text-center text-xs text-muted-foreground">
                      No leads here
                    </li>
                  ) : null}
                </ul>
              </section>
            );
          })}
        </div>
      ) : (
        <section className="rounded-xl border bg-card shadow-xs">
          {all.length === 0 ? (
            <EmptyRow>No enquiries yet. Add one with New Enquiry.</EmptyRow>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-5">Lead</TableHead>
                  <TableHead>Source</TableHead>
                  <TableHead>Interested In</TableHead>
                  <TableHead>Enquired</TableHead>
                  <TableHead>Follow-up</TableHead>
                  <TableHead>Stage</TableHead>
                  <TableHead className="pr-5 text-right">Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {all.map((lead) => (
                  <TableRow key={lead.id}>
                    <TableCell className="py-2 pl-5">
                      <p className="font-medium">{lead.name}</p>
                      <p className="font-mono text-xs text-muted-foreground">
                        {formatPhone(lead.phone)}
                      </p>
                    </TableCell>
                    <TableCell className="py-2">
                      <Tag tone={SOURCE_TONE[lead.source]}>{lead.source}</Tag>
                    </TableCell>
                    <TableCell className="max-w-64 py-2">
                      <p>{lead.interest}</p>
                      <p className="truncate text-xs text-muted-foreground">{lead.note || "—"}</p>
                    </TableCell>
                    <TableCell className="py-2 whitespace-nowrap">
                      {format(new Date(lead.created_at), "d MMM yyyy")}
                    </TableCell>
                    <TableCell className="py-2">
                      {isOpen(lead) ? (
                        <Input
                          type="date"
                          aria-label={`Follow-up date for ${lead.name}`}
                          className="h-7 w-36 text-xs"
                          value={lead.follow_up_date ?? ""}
                          onChange={(e) => update(lead, lead.stage, e.target.value || null)}
                        />
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </TableCell>
                    <TableCell className="py-2">{stageSelect(lead)}</TableCell>
                    <TableCell className="py-2 pr-5">
                      <div className="flex justify-end">{convertButton(lead)}</div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </section>
      )}
    </div>
  );
}
