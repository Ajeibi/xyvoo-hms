"use client";

import { useState } from "react";
import Link from "next/link";
import { AnimatePresence, motion, MotionConfig } from "framer-motion";
import { ArrowRight, CheckCircle2, CircleAlert, X } from "lucide-react";
import { INPUT_CLASS } from "@/features/hotel-register/constants";

const PRIMARY =
  "inline-flex min-h-12 cursor-pointer items-center justify-center gap-2 rounded-xl bg-xyvoo-blue px-6 text-[14.5px] font-semibold text-white transition-colors hover:bg-xyvoo-blue-deep focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-xyvoo-blue focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60";
const SECONDARY =
  "inline-flex min-h-12 items-center justify-center rounded-xl border border-slate-300 bg-white px-6 text-[14.5px] font-semibold text-xyvoo-navy transition-colors hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-xyvoo-blue focus-visible:ring-offset-2";

type Form = { name: string; hotel: string; email: string; phone: string; website: string };
const EMPTY: Form = { name: "", hotel: "", email: "", phone: "", website: "" };

/**
 * "Contact us to get started" opens a short form in place. It goes through the site's contact
 * route to the support inbox, marked as an HMS set-up request.
 */
export default function SetupEnquiry() {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<Form>(EMPTY);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState(false);

  const set = (key: keyof Form) => (e: React.ChangeEvent<HTMLInputElement>) => {
    setError("");
    setForm((f) => ({ ...f, [key]: e.target.value }));
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim() || !form.hotel.trim() || !form.email.trim() || !form.phone.trim()) {
      setError("Please fill in all four fields so we can reach you.");
      return;
    }
    setSending(true);
    setError("");
    try {
      const res = await fetch("/api/public/contact", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "support",
          source: "hms-setup",
          name: form.name.trim(),
          company: form.hotel.trim(),
          email: form.email.trim(),
          phone: form.phone.trim(),
          message: `Please set up XYVOO HMS for ${form.hotel.trim()}. Call me on ${form.phone.trim()}.`,
          website: form.website,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(typeof data.error === "string" ? data.error : "We couldn't send that. Please try again.");
        return;
      }
      setSent(true);
    } catch {
      setError("We couldn't reach our server. Check your connection and try again.");
    } finally {
      setSending(false);
    }
  };

  return (
    <MotionConfig reducedMotion="user">
      <AnimatePresence mode="wait" initial={false}>
        {sent ? (
          <motion.div
            key="sent"
            role="status"
            className="mt-8 flex gap-4 rounded-2xl border border-emerald-200 bg-emerald-50 p-5"
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
          >
            <CheckCircle2 className="mt-0.5 size-6 shrink-0 text-emerald-600" aria-hidden />
            <div>
              <p className="font-bold text-xyvoo-navy">Thanks, {form.name.split(/\s+/)[0]}. We&apos;ve got it.</p>
              <p className="mt-1 text-sm leading-relaxed text-slate-600">
                Someone from our team will call you on {form.phone} to book {form.hotel}&apos;s set-up.
              </p>
            </div>
          </motion.div>
        ) : !open ? (
          <motion.div key="buttons" className="mt-8 flex flex-wrap items-center gap-3" exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.15 }}>
            <button type="button" onClick={() => setOpen(true)} className={PRIMARY} aria-expanded={false} aria-controls="setup-form">
              Contact us to get started
            </button>
            <Link href="/auth/login" className={SECONDARY}>
              Already have an account? Sign in
            </Link>
          </motion.div>
        ) : (
          <motion.form
            key="form"
            id="setup-form"
            onSubmit={submit}
            noValidate
            className="mt-8 overflow-hidden rounded-2xl border border-slate-200 bg-white p-5 shadow-xl shadow-slate-900/5 sm:p-6"
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            transition={{ duration: 0.3, ease: "easeOut" }}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="font-bold text-xyvoo-navy">Tell us who to call</p>
                <p className="mt-0.5 text-sm text-slate-600">Four details, and we&apos;ll take it from there.</p>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Close the form"
                className="flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
              >
                <X className="size-4" />
              </button>
            </div>

            <div className="mt-5 grid gap-4 sm:grid-cols-2">
              <Field id="setup-name" label="Your name">
                <input id="setup-name" autoComplete="name" value={form.name} onChange={set("name")} className={INPUT_CLASS} placeholder="e.g. Amaka Obi" autoFocus />
              </Field>
              <Field id="setup-hotel" label="Hotel name">
                <input id="setup-hotel" autoComplete="organization" value={form.hotel} onChange={set("hotel")} className={INPUT_CLASS} placeholder="e.g. Grand Palace Hotel" />
              </Field>
              <Field id="setup-email" label="Email">
                <input
                  id="setup-email"
                  type="email"
                  autoComplete="email"
                  value={form.email}
                  onChange={set("email")}
                  className={INPUT_CLASS}
                  placeholder="you@yourhotel.com"
                />
              </Field>
              <Field id="setup-phone" label="Phone number">
                <input id="setup-phone" type="tel" autoComplete="tel" value={form.phone} onChange={set("phone")} className={INPUT_CLASS} placeholder="+234 801 234 5678" />
              </Field>
            </div>

            {/* Honeypot: hidden from people, filled in by bots. */}
            <input
              type="text"
              name="website"
              value={form.website}
              onChange={set("website")}
              tabIndex={-1}
              autoComplete="off"
              className="absolute -left-[9999px] h-0 w-0 opacity-0"
              aria-hidden
            />

            {error ? (
              <p role="alert" className="mt-4 flex gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-800">
                <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
                {error}
              </p>
            ) : null}

            <button type="submit" disabled={sending} className={`${PRIMARY} mt-5 w-full sm:w-auto`}>
              {sending ? "Sending…" : "Send"}
              {!sending ? <ArrowRight className="size-4" aria-hidden /> : null}
            </button>
          </motion.form>
        )}
      </AnimatePresence>
    </MotionConfig>
  );
}

function Field({ id, label, children }: { id: string; label: string; children: React.ReactNode }) {
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-sm font-medium text-black">
        {label}
      </label>
      {children}
    </div>
  );
}
