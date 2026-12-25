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
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { usePlans } from "@/hooks/use-gym-data";
import { api } from "@/lib/api";
import { LEAD_SOURCES } from "@/lib/gym-rules";
import type { LeadSource } from "@/lib/types";

import { useGym } from "./gym-context";
import { ActionButton, Field } from "./ui-bits";

export function EnquiryDialog({ onClose }: { onClose: () => void }) {
  const { run, busy } = useGym();
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const { data: plans = [] } = usePlans();
  const [interestChoice, setInterest] = useState<string | null>(null);
  const interest = interestChoice ?? plans[0]?.name ?? "Personal Training";
  const [source, setSource] = useState<LeadSource>("Walk-in");
  const [followUp, setFollowUp] = useState("");
  const [note, setNote] = useState("");
  const [tried, setTried] = useState(false);
  const nameError = name.trim() ? undefined : "Enter the person's name";
  const phoneError = /^[6-9]\d{9}$/.test(phone) ? undefined : "Enter a 10-digit mobile number";

  const save = async () => {
    setTried(true);
    if (nameError || phoneError) return;
    const lead = await run(
      "lead",
      () => api.createLead({
          name: name.trim(),
          phone,
          interest,
          note: note.trim(),
          source,
          follow_up_date: followUp || null,
        }),
      { loading: "Saving enquiry…", success: `Enquiry saved for ${name.trim()}` },
    );
    if (lead) onClose();
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>New Enquiry</DialogTitle>
          <DialogDescription>Save a walk-in or phone enquiry to follow up later.</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Name" htmlFor="lead-name" error={tried ? nameError : undefined} className="col-span-2">
            <Input id="lead-name" value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Phone (+91)" htmlFor="lead-phone" error={tried ? phoneError : undefined}>
            <Input
              id="lead-phone"
              inputMode="numeric"
              maxLength={10}
              value={phone}
              onChange={(e) => setPhone(e.target.value.replace(/\D/g, ""))}
            />
          </Field>
          <Field label="Interested in">
            <Select value={interest} onValueChange={setInterest}>
              <SelectTrigger aria-label="Interested in">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {plans.map((p) => (
                  <SelectItem key={p.id} value={p.name}>
                    {p.name}
                  </SelectItem>
                ))}
                <SelectItem value="Personal Training">Personal Training</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          <Field label="Source">
            <Select
              value={source}
              onValueChange={(v) => setSource(LEAD_SOURCES.find((s) => s === v) ?? "Walk-in")}
            >
              <SelectTrigger aria-label="Source">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {LEAD_SOURCES.map((s) => (
                  <SelectItem key={s} value={s}>
                    {s}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Follow-up Date (optional)" htmlFor="lead-followup">
            <Input
              id="lead-followup"
              type="date"
              value={followUp}
              onChange={(e) => setFollowUp(e.target.value)}
            />
          </Field>
          <Field label="Note" htmlFor="lead-note" className="col-span-2">
            <Textarea id="lead-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
          </Field>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <ActionButton loading={busy.has("lead")} onClick={save}>
            Save Enquiry
          </ActionButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
