import { Search } from "lucide-react";
import { useState } from "react";

import { Input } from "@/components/ui/input";
import { useMembers } from "@/hooks/use-gym-data";
import { formatPhone, matchesMember } from "@/lib/gym-rules";
import type { Member } from "@/lib/types";
import { cn } from "@/lib/utils";

import { Initials, MemberStatusPill } from "./ui-bits";

/** Type-ahead over all members by name, phone or biometric ID. */
export function MemberSearch({
  label,
  placeholder,
  onPick,
  className,
}: {
  label: string;
  placeholder: string;
  onPick: (member: Member) => void;
  className?: string;
}) {
  const { data: members = [] } = useMembers();
  const [query, setQuery] = useState("");
  const [focused, setFocused] = useState(false);
  const matches = members.filter((m) => matchesMember(m, query)).slice(0, 6);
  const open = focused && query.trim().length > 0;

  const pick = (m: Member) => {
    setQuery("");
    onPick(m);
  };

  return (
    <div className={cn("relative", className)}>
      <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        type="search"
        aria-label={label}
        placeholder={placeholder}
        value={query}
        className="h-9 bg-card pl-8"
        onChange={(e) => setQuery(e.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onKeyDown={(e) => {
          const first = matches[0];
          if (e.key === "Enter" && first) {
            e.preventDefault();
            pick(first);
          }
          if (e.key === "Escape") setQuery("");
        }}
      />
      {open ? (
        <ul
          aria-label={`${label} results`}
          className="absolute top-full left-0 z-50 mt-1 w-full min-w-80 overflow-hidden rounded-lg border bg-popover shadow-lg"
        >
          {matches.length === 0 ? (
            <li className="px-3 py-3 text-sm text-muted-foreground">No member matches “{query}”.</li>
          ) : (
            matches.map((m) => (
              <li key={m.id}>
                <button
                  type="button"
                  // Keep focus in the input so the list does not close before the click lands.
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => pick(m)}
                  className="flex w-full cursor-pointer items-center gap-2.5 px-3 py-2 text-left hover:bg-accent"
                >
                  <Initials name={m.name} className="size-7" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{m.name}</span>
                    <span className="block font-mono text-xs text-muted-foreground">
                      {formatPhone(m.phone)} · ID {m.biometric_uid}
                    </span>
                  </span>
                  <MemberStatusPill member={m} />
                </button>
              </li>
            ))
          )}
        </ul>
      ) : null}
    </div>
  );
}
