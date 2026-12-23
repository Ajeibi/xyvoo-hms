"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";

/** Words that read better than a plain capitalised path segment. */
const WORDS: Record<string, string> = {
  frontdesk: "Front Desk",
  "restaurant-bar": "Restaurant & Bar",
  "ap-aging": "AP aging",
  "ar-aging": "AR aging",
  "department-pnl": "Department P&L",
  "check-in": "Check-in",
  checkout: "Check-out",
  folio: "Guest bill",
  wip: "Front Desk",
  "needs-attention": "Needs attention",
  "cash-up": "Cash-up",
  "department-report": "Daily report",
};

/** The singular of a list's name, for a detail page ("reservations/<id>" is a Reservation). */
const ONE_OF: Record<string, string> = {
  reservations: "Reservation",
  guests: "Guest",
  agents: "Agent",
  companies: "Company",
  ledger: "Ledger",
  "bank-reconciliation": "Bank reconciliation",
};

function isId(segment: string) {
  return /^[0-9a-f-]{16,}$/i.test(segment) || /^\d+$/.test(segment);
}

function words(segment: string) {
  if (WORDS[segment]) return WORDS[segment];
  const text = segment.replace(/-/g, " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** "Reservation", "AP aging · Accounts", "Dashboard" for the page at this path. */
export function screenNameFor(pathname: string, slug: string) {
  const prefix = `/hms/${slug}`;
  if (!pathname.startsWith(prefix)) return null;
  const segments = pathname.slice(prefix.length).split("/").filter(Boolean);
  if (segments.length === 0) return "Dashboard";

  const names: string[] = [];
  segments.forEach((segment, i) => {
    if (isId(segment)) {
      const parent = segments[i - 1];
      if (parent && ONE_OF[parent]) names[names.length - 1] = ONE_OF[parent];
      return;
    }
    names.push(words(segment));
  });
  if (names.length === 0) return null;
  const [section, ...rest] = names;
  const page = rest[rest.length - 1];
  return page && page !== section ? `${page} · ${section}` : section;
}

/**
 * Many screens set no title of their own, so the tab read only "<hotel> | XYVOO HMS".
 * This adds the screen's name in front when the page did not give one (a page's own title
 * has " · " in it from the HMS title template, and is left alone).
 */
export function ScreenTitle({ slug, hotelName }: { slug: string; hotelName: string }) {
  const pathname = usePathname();

  useEffect(() => {
    const name = screenNameFor(pathname ?? "", slug);
    if (!name) return;
    const apply = () => {
      const current = document.title;
      if (current.includes(" · ")) return;
      const wanted = `${name} · ${current || `${hotelName} | XYVOO HMS`}`;
      if (current !== wanted) document.title = wanted;
    };
    apply();
    // The page's metadata can land after this runs; put the name back if it is replaced.
    const head = document.querySelector("head");
    if (!head) return;
    const observer = new MutationObserver(apply);
    observer.observe(head, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, [pathname, slug, hotelName]);

  return null;
}
