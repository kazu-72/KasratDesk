import { useQuery } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";

import { api, getApiMode, subscribeApiMode, type ApiMode } from "@/lib/api";

// Every query lives under ["gym"] so one invalidation refreshes the whole desk after an action.
export const GYM_KEY = ["gym"] as const;

export const useDashboard = () =>
  useQuery({
    queryKey: [...GYM_KEY, "dashboard"],
    queryFn: api.getDashboard,
    refetchInterval: 10_000,
    retry: 1,
  });
export const useMembers = () =>
  useQuery({ queryKey: [...GYM_KEY, "members"], queryFn: api.getMembers, retry: 1 });
export const useMemberDetails = (id: number | null) =>
  useQuery({
    queryKey: [...GYM_KEY, "member-details", id],
    queryFn: () => {
      if (id === null) throw new Error("Member details require a member ID");
      return api.getMemberDetails(id);
    },
    enabled: id !== null,
    retry: 1,
  });
export const useBills = () =>
  useQuery({ queryKey: [...GYM_KEY, "bills"], queryFn: api.getBills, retry: 1 });
export const useAttendance = () =>
  useQuery({
    queryKey: [...GYM_KEY, "attendance"],
    queryFn: api.getAttendance,
    refetchInterval: 10_000,
    retry: 1,
  });
export const useRecentAttendance = () =>
  useQuery({
    queryKey: [...GYM_KEY, "attendance-recent"],
    queryFn: api.getRecentAttendance,
    refetchInterval: 2_500,
    retry: 1,
  });
export const useMemberHistory = (id: number) =>
  useQuery({
    queryKey: [...GYM_KEY, "history", id],
    queryFn: () => api.getMemberHistory(id),
    retry: 1,
  });
export const useLeads = () =>
  useQuery({ queryKey: [...GYM_KEY, "leads"], queryFn: api.getLeads, retry: 1 });
export const useExpenses = () =>
  useQuery({ queryKey: [...GYM_KEY, "expenses"], queryFn: api.getExpenses, retry: 1 });
export const usePlans = () =>
  useQuery({ queryKey: [...GYM_KEY, "plans"], queryFn: api.getPlans, retry: 1 });
export const usePtPackages = () =>
  useQuery({ queryKey: [...GYM_KEY, "pt-packages"], queryFn: api.getPtPackages, retry: 1 });
export const useProducts = () =>
  useQuery({ queryKey: [...GYM_KEY, "products"], queryFn: api.getProducts, retry: 1 });
export const useSalesToday = () =>
  useQuery({ queryKey: [...GYM_KEY, "sales-today"], queryFn: api.getSalesToday, retry: 1 });
export const useTrainers = () =>
  useQuery({ queryKey: [...GYM_KEY, "trainers"], queryFn: api.getTrainers, retry: 1 });
/** from / to are calendar months, "yyyy-MM". */
export const useMonthlyReport = (from: string, to: string) =>
  useQuery({
    queryKey: [...GYM_KEY, "report-monthly", from, to],
    queryFn: () => api.getMonthlyReport(from, to),
    retry: 1,
  });
export const useMemberTrend = (from: string, to: string) =>
  useQuery({
    queryKey: [...GYM_KEY, "report-trend", from, to],
    queryFn: () => api.getMemberTrend(from, to),
    retry: 1,
  });
export const useDevices = () =>
  useQuery({
    queryKey: [...GYM_KEY, "devices"],
    queryFn: api.getDevices,
    refetchInterval: 10_000,
    retry: 1,
  });
/** Polls every 2 seconds, and only while the front-desk monitor is switched on. */
export const useLiveFeed = (enabled: boolean) =>
  useQuery({
    queryKey: [...GYM_KEY, "live-feed"],
    queryFn: api.getLiveFeed,
    enabled,
    refetchInterval: 2_000,
    retry: 1,
  });
export const useQueue = () =>
  useQuery({ queryKey: [...GYM_KEY, "queue"], queryFn: api.getQueue, retry: 1 });
export const useSettings = () =>
  useQuery({ queryKey: [...GYM_KEY, "settings"], queryFn: api.getSettings, retry: 1 });

export const useApiMode = () =>
  useSyncExternalStore<ApiMode>(subscribeApiMode, getApiMode, () => "unknown");

export const VIEWS = [
  "dashboard",
  "members",
  "attendance",
  "leads",
  "billing",
  "expenses",
  "plans",
  "trainers",
  "reports",
  "settings",
] as const;
export type View = (typeof VIEWS)[number];

function subscribeHash(listener: () => void) {
  window.addEventListener("hashchange", listener);
  return () => window.removeEventListener("hashchange", listener);
}

/**
 * Hash-based view (#/members, #/billing/gst) so navigation survives being served as static
 * files. The optional second segment is a filter or tab inside the view.
 */
export function useHashView(): [View, string, (view: View, sub?: string) => void] {
  const hash = useSyncExternalStore(
    subscribeHash,
    () => window.location.hash,
    () => "",
  );
  const [segment = "", sub = ""] = hash.replace(/^#\/?/, "").split("/");
  const view = VIEWS.find((v) => v === segment) ?? "dashboard";
  const setView = (next: View, nextSub?: string) => {
    const path = next === "dashboard" ? "" : next;
    window.location.hash = nextSub ? `/${path}/${nextSub}` : `/${path}`;
  };
  return [view, sub, setView];
}
