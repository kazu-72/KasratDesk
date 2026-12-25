import { format } from "date-fns";
import { IndianRupee, Radio, Volume2, Zap } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useApiMode, useLiveFeed } from "@/hooks/use-gym-data";
import { api } from "@/lib/api";
import { punchVerdict } from "@/lib/gym-rules";
import type { LivePunch } from "@/lib/types";
import { cn } from "@/lib/utils";

import { useGym } from "./gym-context";
import { ActionButton, Initials, StatusPill } from "./ui-bits";

const BANNER = {
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-destructive",
} as const;

/** Remembers a front-desk switch on this PC between visits to the screen. */
function useStoredSwitch(key: string, fallback: boolean) {
  const [on, setOn] = useState(() => (localStorage.getItem(key) ?? String(fallback)) === "true");
  return [
    on,
    (next: boolean) => {
      localStorage.setItem(key, String(next));
      setOn(next);
    },
  ] as const;
}

function beep() {
  try {
    const ctx = new AudioContext();
    [0, 0.28].forEach((at) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = 880;
      gain.gain.value = 0.2;
      osc.connect(gain).connect(ctx.destination);
      osc.start(ctx.currentTime + at);
      osc.stop(ctx.currentTime + at + 0.18);
    });
    setTimeout(() => void ctx.close(), 1200);
  } catch {
    // No audio device on this PC: the banner still shows the alert.
  }
}

function announce(punch: LivePunch) {
  beep();
  if (!("speechSynthesis" in window)) return;
  const v = punchVerdict(punch);
  const text = `${v.title === "ACCESS DENIED" ? "Access denied" : "Attention"}. ${punch.member_name}. ${v.detail.replace("₹", "rupees ").replace("|", ".")}`;
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = "en-IN";
  window.speechSynthesis.cancel();
  window.speechSynthesis.speak(utterance);
}

export function LiveMonitor() {
  const mode = useApiMode();
  const { run, busy, openPayment, openDrawer } = useGym();
  const [on, setOn] = useStoredSwitch("kd-live-monitor", true);
  const [voice, setVoice] = useStoredSwitch("kd-voice-alert", false);
  const { data: feed, isError } = useLiveFeed(on);
  const latest = feed?.[0];
  const lastSeen = useRef<number | null>(null);

  // Alert once per new punch; the punches already there when the screen opens stay silent.
  useEffect(() => {
    if (!feed) return;
    const id = latest?.id ?? 0;
    const isNew = lastSeen.current !== null && id !== lastSeen.current;
    lastSeen.current = id;
    if (isNew && latest && voice && punchVerdict(latest).alert) announce(latest);
  }, [feed, latest, voice]);

  const verdict = latest ? punchVerdict(latest) : null;

  return (
    <section className="rounded-xl border bg-card shadow-xs">
      <header className="flex items-center gap-4 border-b px-5 py-3">
        <label className="flex cursor-pointer items-center gap-2.5 text-sm font-semibold tracking-tight">
          <Switch
            aria-label="Live Front-Desk Check-in Monitor"
            checked={on}
            onCheckedChange={setOn}
          />
          Live Front-Desk Check-in Monitor
        </label>
        {on ? (
          <span className="flex items-center gap-1.5 text-xs font-medium text-success">
            <Radio className="size-3.5 animate-pulse" /> Checking every 2 seconds
          </span>
        ) : null}
        <label className="ml-auto flex cursor-pointer items-center gap-2 text-sm">
          <Volume2 className="size-4 text-muted-foreground" />
          Front-Desk Voice / Beep Alert
          <Switch
            aria-label="Front-Desk Voice / Beep Alert"
            checked={voice}
            onCheckedChange={(next) => {
              setVoice(next);
              // Played from the click so the browser allows sound for later alerts.
              if (next) beep();
            }}
          />
        </label>
        {mode === "demo" ? (
          <ActionButton
            size="sm"
            variant="outline"
            icon={<Zap />}
            loading={busy.has("simulate-punch")}
            disabled={!on}
            onClick={() =>
              run("simulate-punch", api.simulatePunch, {
                loading: "Simulating a punch…",
                success: (p) => `Demo punch: ${p.member_name} on ${p.device_name}`,
              })
            }
          >
            Simulate Punch
          </ActionButton>
        ) : null}
      </header>

      {!on ? (
        <p className="px-5 py-6 text-center text-sm text-muted-foreground">
          The monitor is off. Switch it on to see each punch the moment it happens.
        </p>
      ) : isError ? (
        <p className="px-5 py-6 text-center text-sm text-muted-foreground">
          Could not read the live feed from the local engine.
        </p>
      ) : !latest || !verdict ? (
        <p className="px-5 py-6 text-center text-sm text-muted-foreground">
          Waiting for the next punch…
        </p>
      ) : (
        <div className="grid grid-cols-[minmax(0,1fr)_19rem]">
          <div
            role="status"
            aria-label="Latest punch"
            className={cn("m-4 rounded-xl p-5 text-primary-foreground", BANNER[verdict.tone])}
          >
            <div className="flex items-center gap-4">
              <Initials
                name={latest.member_name}
                className="size-14 bg-primary-foreground/20 text-lg text-primary-foreground"
              />
              <div className="min-w-0 flex-1">
                <p className="truncate text-2xl font-semibold tracking-tight">{latest.member_name}</p>
                <p className="text-sm opacity-90">
                  Biometric ID <span className="font-mono font-semibold">{latest.biometric_uid}</span> ·{" "}
                  {latest.device_name} · {latest.method} ·{" "}
                  {format(new Date(latest.punch_time), "hh:mm:ss a")}
                </p>
              </div>
              <div className="flex shrink-0 gap-2">
                {latest.pending_due > 0 ? (
                  <Button
                    variant="secondary"
                    aria-label={`Collect due from ${latest.member_name}`}
                    onClick={() => openPayment(latest.member_id, "due")}
                  >
                    <IndianRupee /> Collect Due
                  </Button>
                ) : null}
                {latest.result === "expired" ? (
                  <Button variant="secondary" onClick={() => openPayment(latest.member_id, "renewal")}>
                    <IndianRupee /> Renew Now
                  </Button>
                ) : null}
                <Button
                  variant="secondary"
                  className="bg-primary-foreground/15 text-primary-foreground hover:bg-primary-foreground/25"
                  onClick={() => openDrawer(latest.member_id)}
                >
                  Open Member
                </Button>
              </div>
            </div>
            <p
              data-testid="punch-verdict"
              className="mt-4 rounded-lg bg-primary-foreground/15 px-4 py-2.5 text-xl font-bold tracking-wide"
            >
              {verdict.title} — {verdict.detail}
            </p>
          </div>
          <ul aria-label="Recent punches" className="divide-y border-l">
            {(feed ?? []).slice(1, 6).map((p) => {
              const v = punchVerdict(p);
              return (
                <li key={p.id} className="flex items-center gap-2 px-4 py-2 text-sm">
                  <span className="w-16 shrink-0 font-mono text-xs text-muted-foreground">
                    {format(new Date(p.punch_time), "hh:mm a")}
                  </span>
                  <span className="min-w-0 flex-1 truncate font-medium">{p.member_name}</span>
                  <StatusPill tone={v.tone}>
                    {v.tone === "success" ? "Granted" : v.tone === "warning" ? "Warning" : "Denied"}
                  </StatusPill>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </section>
  );
}
