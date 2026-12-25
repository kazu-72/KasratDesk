import { ClientOnly, createFileRoute } from "@tanstack/react-router";

import { KasratDeskApp } from "@/components/gym/app-shell";

// The whole desk app lives on this one page and switches views on the URL hash, so the
// static build keeps working when Flask/pywebview serves it without server-side routes.
export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "KasratDesk — Gym Management, Billing & Biometric Access" },
      {
        name: "description",
        content:
          "Front-desk app for Indian gyms: members, dues, GST invoices, attendance and fingerprint access control.",
      },
      { property: "og:title", content: "KasratDesk — Gym Management, Billing & Biometric Access" },
      {
        property: "og:description",
        content:
          "Front-desk app for Indian gyms: members, dues, GST invoices, attendance and fingerprint access control.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Index,
});

function Index() {
  // Client-only: data comes from the local engine and dates are relative to "today".
  return (
    <ClientOnly
      fallback={
        <div className="flex h-screen items-center justify-center bg-background text-sm text-muted-foreground">
          Starting KasratDesk…
        </div>
      }
    >
      <KasratDeskApp />
    </ClientOnly>
  );
}
