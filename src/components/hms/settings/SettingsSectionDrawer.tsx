"use client";

import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Menu, X } from "lucide-react";

export type SettingsDrawerItem = { id: string; label: string; dot: string };

/** Scrolls the nearest scrollable ancestor (the HMS <main>) so the section sits under the header. */
function scrollToSection(id: string) {
  const el = document.getElementById(id);
  if (!el) return;
  let parent: HTMLElement | null = el.parentElement;
  while (parent) {
    const { overflowY } = getComputedStyle(parent);
    if (overflowY === "auto" || overflowY === "scroll") break;
    parent = parent.parentElement;
  }
  const target = parent ?? document.documentElement;
  const base = target === document.documentElement ? window.scrollY : target.scrollTop;
  const containerTop = parent ? parent.getBoundingClientRect().top : 0;
  const top = el.getBoundingClientRect().top - containerTop + base - 16;
  target.scrollTo({ top, behavior: "smooth" });
}

/**
 * A hamburger on the right edge that opens a sidebar listing every settings section,
 * so a long settings page can be jumped around without scrolling.
 */
export function SettingsSectionDrawer({ items }: { items: SettingsDrawerItem[] }) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(items[0]?.id ?? "");
  const [mounted, setMounted] = useState(false);

  useEffect(() => setMounted(true), []);

  // Highlight the section currently in view.
  useEffect(() => {
    const els = items.map((i) => document.getElementById(i.id)).filter(Boolean) as HTMLElement[];
    if (!els.length) return;
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible[0]) setActive(visible[0].target.id);
      },
      { rootMargin: "-20% 0px -65% 0px" },
    );
    els.forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, [items]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const go = useCallback((id: string) => {
    setOpen(false);
    setActive(id);
    window.setTimeout(() => scrollToSection(id), 150);
  }, []);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Open settings sections"
        aria-expanded={open}
        className="fixed right-4 top-24 z-40 inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 shadow-sm transition-colors hover:border-slate-300 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
      >
        <Menu className="h-4 w-4" aria-hidden />
        Sections
      </button>

      {mounted
        ? createPortal(
            <>
              <button
                type="button"
                aria-label="Close settings sections"
                tabIndex={-1}
                onClick={() => setOpen(false)}
                className={`fixed inset-0 z-60 bg-slate-900/30 transition-opacity duration-200 ${open ? "opacity-100" : "pointer-events-none opacity-0"}`}
              />
              <aside
                aria-label="Settings sections"
                aria-hidden={!open}
                className={`fixed inset-y-0 right-0 z-61 flex w-72 max-w-[85vw] flex-col border-l border-slate-200 bg-white shadow-2xl transition-transform duration-200 ${open ? "translate-x-0" : "translate-x-full"}`}
              >
                <div className="flex items-center justify-between border-b border-slate-200 px-4 py-4">
                  <p className="text-sm font-semibold text-slate-900">Settings sections</p>
                  <button
                    type="button"
                    onClick={() => setOpen(false)}
                    aria-label="Close"
                    className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                  >
                    <X className="h-5 w-5" aria-hidden />
                  </button>
                </div>
                <nav className="flex-1 space-y-1 overflow-y-auto p-3">
                  {items.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => go(item.id)}
                      tabIndex={open ? 0 : -1}
                      aria-current={active === item.id ? "true" : undefined}
                      className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
                        active === item.id ? "bg-blue-50 text-blue-700" : "text-slate-700 hover:bg-slate-50"
                      }`}
                    >
                      <span aria-hidden className={`h-2 w-2 shrink-0 rounded-full ${item.dot}`} />
                      {item.label}
                    </button>
                  ))}
                </nav>
              </aside>
            </>,
            document.body,
          )
        : null}
    </>
  );
}
