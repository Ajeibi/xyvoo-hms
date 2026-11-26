"use client";

import { useEffect, useState } from "react";
import { motion } from "framer-motion";
import { CircleAlert, Eye, EyeOff, Info } from "lucide-react";
import { supabaseAuthBrowser } from "@/lib/supabase/auth-browser";
import { formatSignInError } from "@/lib/auth-errors";
import { toastError, toastSuccess } from "@/lib/app-toast";
import HotelAuthLayout from "@/features/hotel-register/components/HotelAuthLayout";
import RegisterHighlights from "@/features/hotel-register/components/RegisterHighlights";
import { INPUT_CLASS } from "@/features/hotel-register/constants";
import { LINK_CLASS, PRIMARY_BUTTON_CLASS } from "@/features/hotel-register/components/fields";
import Link from "next/link";
import { STAFF_VALUES } from "./staff-values";

const VALUE_QUOTES = STAFF_VALUES.map((v) => v.text);
const VALUE_GROUPS = STAFF_VALUES.map((v) => v.group);
const VALUE_INTERVAL_MS = 7000;

/** XYVOO staff sign-in, in the same layout, fields and buttons as the hotel sign-in. */
export default function StaffLoginForm({ notice }: { notice?: string }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [valueIndex, setValueIndex] = useState(0);

  // The side panel walks through what we expect of staff, one line at a time.
  useEffect(() => {
    const id = setInterval(() => setValueIndex((i) => (i + 1) % STAFF_VALUES.length), VALUE_INTERVAL_MS);
    return () => clearInterval(id);
  }, []);

  const clearError = () => {
    if (error) setError("");
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setLoading(true);
    setError("");
    try {
      const { error: signInError } = await supabaseAuthBrowser.auth.signInWithPassword({ email: email.trim(), password });
      if (signInError) {
        const { title, message } = formatSignInError(signInError);
        setError(message);
        toastError(title, message);
        return;
      }
      // The server decides whether this login is staff, and signs it out again if it isn't.
      const res = await fetch("/api/platform/session", { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const message = typeof data.error === "string" ? data.error : "We couldn't open the staff console. Please try again.";
        setError(message);
        toastError("Not signed in", message);
        return;
      }
      toastSuccess("Signed in", "Opening the staff console…");
      // Full page load so the console's server guard sees the fresh session cookies.
      window.location.assign(typeof data.redirectTo === "string" ? data.redirectTo : "/admin");
    } catch {
      const message = "We couldn't reach the sign-in service. Check your internet connection and try again.";
      setError(message);
      toastError("Connection problem", message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <HotelAuthLayout
      imageAlt="XYVOO"
      aside={<RegisterHighlights step={valueIndex} quotes={VALUE_QUOTES} eyebrows={VALUE_GROUPS} />}
    >
      <motion.div className="space-y-2" initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5 }}>
        <p className="text-sm font-bold uppercase tracking-wider text-xyvoo-blue-deep">XYVOO Staff</p>
        <h1 className="text-4xl font-bold leading-tight text-black">Sign in</h1>
        <motion.p
          className="text-base leading-relaxed text-black"
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5, delay: 0.1 }}
        >
          For XYVOO team members only. Use the staff account the XYVOO team gave you.
        </motion.p>
      </motion.div>

      {notice && !error ? (
        <div role="status" className="flex gap-3 rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-900">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-xyvoo-blue-deep" aria-hidden />
          <p>{notice}</p>
        </div>
      ) : null}

      {error ? (
        <motion.div
          role="alert"
          aria-live="polite"
          className="flex gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
          initial={{ opacity: 0, y: -10 }}
          animate={{ opacity: 1, y: 0 }}
        >
          <CircleAlert className="mt-0.5 h-4 w-4 shrink-0 text-red-600" aria-hidden />
          <p>{error}</p>
        </motion.div>
      ) : null}

      <motion.form
        onSubmit={submit}
        className="space-y-4"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.5, delay: 0.2 }}
      >
        <div>
          <label htmlFor="staff-email" className="mb-1.5 block text-sm font-medium text-black">
            Staff email
          </label>
          <input
            id="staff-email"
            name="email"
            className={INPUT_CLASS}
            type="email"
            autoCapitalize="none"
            spellCheck={false}
            placeholder="you@getxyvoo.com"
            autoComplete="username"
            value={email}
            onChange={(e) => {
              clearError();
              setEmail(e.target.value);
            }}
            required
          />
        </div>
        <div>
          <label htmlFor="staff-password" className="mb-1.5 block text-sm font-medium text-black">
            Password
          </label>
          <div className="relative">
            <input
              id="staff-password"
              name="password"
              className={`${INPUT_CLASS} pr-12`}
              type={showPassword ? "text" : "password"}
              placeholder="Enter your password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => {
                clearError();
                setPassword(e.target.value);
              }}
              required
            />
            <button
              type="button"
              aria-label={showPassword ? "Hide password" : "Show password"}
              onClick={() => setShowPassword((v) => !v)}
              className="absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-r-xl text-slate-600 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-xyvoo-blue"
            >
              {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
        </div>
        <button disabled={loading} type="submit" className={PRIMARY_BUTTON_CLASS}>
          {loading ? "Signing in..." : "Sign in"}
        </button>
      </motion.form>

      <motion.p
        className="text-center text-sm font-medium text-black"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.5, delay: 0.3 }}
      >
        Run a hotel?{" "}
        <Link className={LINK_CLASS} href="/auth/login">
          Sign in on the hotel page
        </Link>
      </motion.p>
    </HotelAuthLayout>
  );
}
