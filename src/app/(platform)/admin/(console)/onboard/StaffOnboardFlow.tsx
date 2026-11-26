"use client";

import { useEffect, useRef } from "react";
import Image from "next/image";
import { AnimatePresence, motion, MotionConfig } from "framer-motion";
import {
  BedDouble,
  Building2,
  CalendarCheck,
  Check,
  Globe,
  KeyRound,
  Lock,
  Mail,
  MailCheck,
  MapPin,
  MessageSquareQuote,
  Phone,
  User,
} from "lucide-react";
import "react-phone-number-input/style.css";
import { useHotelRegisterStore } from "@/features/hotel-register/store";
import { BILLING_CYCLES } from "@/features/hotel-register/constants";
import StepHotelDetails from "@/features/hotel-register/components/steps/StepHotelDetails";
import StepVerifyEmail from "@/features/hotel-register/components/steps/StepVerifyEmail";
import StepAccountSetup from "@/features/hotel-register/components/steps/StepAccountSetup";
import StepChoosePlan from "@/features/hotel-register/components/steps/StepChoosePlan";
import StepVerifyingPayment from "@/features/hotel-register/components/steps/StepVerifyingPayment";
import StepDone from "@/features/hotel-register/components/steps/StepDone";
import MissingFieldsModal from "@/features/hotel-register/components/MissingFieldsModal";
import { storefrontHost } from "@/lib/store/subdomain";
import { cn } from "@/lib/utils";

const STEPS = [
  {
    label: "Hotel",
    icon: Building2,
    blurb: "Name, address and web address",
    title: "The hotel's details",
    intro: "Who they are and where they are. A code goes to the hotel email next.",
  },
  { label: "Verify", icon: MailCheck, blurb: "Code from the owner's inbox", title: "Verify the owner's email", intro: "" },
  {
    label: "Owner",
    icon: KeyRound,
    blurb: "Their sign-in and password",
    title: "Set up the owner's sign-in",
    intro: "They replace this password the first time they sign in.",
  },
  {
    label: "Plan",
    icon: CalendarCheck,
    blurb: "Billing cycle and free trial",
    title: "Pick the billing cycle",
    intro: "Every cycle has every feature. The 14-day trial needs no card.",
  },
] as const;

/** What to say to the owner at each step: staff usually onboard a hotel on a call. */
const CALL_SCRIPT: Record<number, string[]> = {
  0: [
    "Confirm the hotel's name exactly as guests should see it.",
    "Read the web address back to them letter by letter.",
    "Use an email the owner can open right now: the code goes there next.",
  ],
  1: ["Ask the owner to open the email from XYVOO and read you the 6-digit code.", "The code lasts 10 minutes. You can resend after a minute."],
  2: [
    "Set a temporary password and read it to the owner once.",
    "Never send it by WhatsApp, SMS or email.",
    "They must change it the first time they sign in.",
  ],
  3: ["Every cycle includes every feature; only the commitment changes.", "Nothing is charged during the 14-day trial."],
  5: ["Tell the owner to sign in with their email and the temporary password.", "Their first screen is the HMS setup wizard: rooms, team, then live."],
};

/**
 * Staff onboarding. Runs the same hotel sign-up store, step components and /api/hotel/register
 * routes as the original self sign-up, in a console layout built for a staff member on a call:
 * progress across the top, the form, a live preview of the hotel and what to say next.
 */
export default function StaffOnboardFlow() {
  const step = useHotelRegisterStore((s) => s.step);
  const otp = useHotelRegisterStore((s) => s.otp);
  const verifyOtp = useHotelRegisterStore((s) => s.verifyOtp);
  const hotel = useHotelRegisterStore((s) => s.hotel);
  const reset = useHotelRegisterStore((s) => s.reset);
  const heading = useRef<HTMLHeadingElement>(null);
  const firstStep = useRef(step);

  // Start clean each time the page opens, so a half-finished hotel never carries into the next one.
  useEffect(() => {
    reset();
  }, [reset]);

  useEffect(() => {
    if (step !== 1) return;
    const iv = setInterval(() => {
      useHotelRegisterStore.setState((s) => {
        const next = s.resendCooldown <= 1 ? 0 : s.resendCooldown - 1;
        return { resendCooldown: next, canResend: next === 0 };
      });
    }, 1000);
    return () => clearInterval(iv);
  }, [step]);

  useEffect(() => {
    if (step === 1 && otp.every((d) => d !== "")) verifyOtp();
  }, [step, otp, verifyOtp]);

  // Each new step moves focus to its heading, so screen readers announce where the user is.
  useEffect(() => {
    if (step === firstStep.current) return;
    firstStep.current = -1;
    heading.current?.focus();
  }, [step]);

  const done = step >= 5;
  const current = STEPS[Math.min(step, STEPS.length - 1)];
  const intro =
    step === 1 ? (
      <>
        A 6-digit code just went to <strong className="font-semibold text-slate-900">{hotel.contact_email}</strong>.
      </>
    ) : (
      current.intro
    );

  return (
    <MotionConfig reducedMotion="user">
      <div className="min-h-full">
        <Hero step={step} />

        <div className="mx-auto grid w-full max-w-[1400px] gap-6 px-4 pb-12 pt-6 sm:px-6 sm:pt-8 lg:px-8 xl:grid-cols-[minmax(0,1fr)_400px] xl:gap-8">
          {/* What to say: above the form on phones and tablets, beside it on wide screens. */}
          <div className="xl:hidden">
            <CallScript step={step} />
          </div>

          {/* The form */}
          <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-xl shadow-slate-900/5 sm:p-8 lg:p-10">
            <div className="mx-auto max-w-2xl space-y-6">
              {!done && step <= 3 ? (
                <AnimatePresence mode="wait" initial={false}>
                  <motion.header
                    key={step}
                    className="space-y-2"
                    initial={{ opacity: 0, x: 24 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: -24 }}
                    transition={{ duration: 0.3, ease: "easeOut" }}
                  >
                    <p className="text-sm font-bold uppercase tracking-wider text-xyvoo-blue-deep">
                      Step {step + 1} of {STEPS.length} · {current.label}
                    </p>
                    <h2 ref={heading} tabIndex={-1} className="text-2xl font-bold leading-tight text-black focus:outline-none sm:text-4xl">
                      {current.title}
                    </h2>
                    {intro ? <p className="text-base leading-relaxed text-slate-700">{intro}</p> : null}
                  </motion.header>
                </AnimatePresence>
              ) : null}

              {step === 0 && <StepHotelDetails />}
              {step === 1 && <StepVerifyEmail />}
              {step === 2 && <StepAccountSetup />}
              {step === 3 && <StepChoosePlan />}
              {step === 4 && <StepVerifyingPayment headingRef={heading} />}
              {done && <StepDone headingRef={heading} staff={{ hotelName: hotel.hotel_name, ownerEmail: hotel.contact_email, onAnother: reset }} />}
            </div>
          </section>

          {/* Live preview and call script */}
          <aside className="space-y-6 xl:sticky xl:top-6 xl:self-start">
            <HotelPreview step={step} />
            <div className="hidden xl:block">
              <CallScript step={step} />
            </div>
          </aside>
        </div>

        <MissingFieldsModal />
      </div>
    </MotionConfig>
  );
}

function Hero({ step }: { step: number }) {
  const done = step >= 5;
  const completed = done ? STEPS.length : Math.min(step, STEPS.length);
  return (
    <div className="relative overflow-hidden border-b border-slate-200 bg-white px-4 pb-8 pt-6 sm:px-6 sm:pb-10 sm:pt-8 lg:px-8">
      {/* The XYVOO shield, oversized and faint, bleeding off the top right. */}
      <div className="pointer-events-none absolute -right-24 -top-28 h-80 w-80 sm:h-[28rem] sm:w-[28rem]" aria-hidden>
        <Image src="/images/XYVOO%20Shield.png" alt="" fill className="object-contain opacity-[0.12]" sizes="28rem" />
      </div>
      <div className="pointer-events-none absolute -left-24 -top-24 h-64 w-64 rounded-full bg-sky-100/70 blur-3xl" aria-hidden />

      <div className="relative mx-auto max-w-[1400px]">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 sm:text-4xl">Onboard a hotel</h1>
            <p className="mt-1 max-w-xl text-sm text-slate-600 sm:text-base">Four steps, about five minutes, best done on a call with the owner.</p>
          </div>
          <p className="rounded-full bg-blue-50 px-3 py-1 text-xs font-semibold text-xyvoo-blue-deep sm:text-sm">
            {done ? "All done" : `${completed} of ${STEPS.length} complete`}
          </p>
        </div>

        <ol className="relative mt-6 grid grid-cols-4 gap-2 sm:mt-8 sm:gap-4" aria-label="Onboarding progress">
          {STEPS.map((s, i) => {
            const complete = done || step > i;
            const active = !done && step === i;
            const Icon = s.icon;
            return (
              <li
                key={s.label}
                aria-current={active ? "step" : undefined}
                className={cn(
                  "relative flex flex-col items-center gap-2 rounded-2xl border p-2.5 text-center transition-colors sm:flex-row sm:items-center sm:gap-3 sm:p-4 sm:text-left",
                  active && "border-xyvoo-blue/40 bg-blue-50/70 shadow-lg shadow-blue-900/5",
                  complete && "border-emerald-200 bg-emerald-50/50",
                  !complete && !active && "border-slate-200 bg-white/80",
                )}
              >
                <span className="relative shrink-0">
                  {active ? (
                    <motion.span
                      className="absolute inset-0 rounded-xl bg-xyvoo-blue/30"
                      animate={{ scale: [1, 1.35], opacity: [0.6, 0] }}
                      transition={{ duration: 1.8, repeat: Infinity, ease: "easeOut" }}
                      aria-hidden
                    />
                  ) : null}
                  <span
                    className={cn(
                      "relative flex h-10 w-10 items-center justify-center rounded-xl sm:h-12 sm:w-12",
                      active && "bg-gradient-to-br from-xyvoo-blue to-xyvoo-blue-deep text-white shadow-md",
                      complete && "bg-emerald-500 text-white shadow-md",
                      !complete && !active && "bg-slate-100 text-slate-400",
                    )}
                  >
                    {complete ? <Check className="h-5 w-5" strokeWidth={3} aria-hidden /> : <Icon className="h-5 w-5" aria-hidden />}
                  </span>
                </span>
                <span className="min-w-0">
                  <span className={cn("block text-[11px] font-semibold uppercase tracking-wider", active ? "text-xyvoo-blue-deep" : complete ? "text-emerald-700" : "text-slate-400")}>
                    Step {i + 1}
                  </span>
                  <span className={cn("block text-sm font-bold sm:text-base", complete || active ? "text-slate-900" : "text-slate-500")}>{s.label}</span>
                  <span className="mt-0.5 hidden text-xs leading-snug text-slate-500 lg:block">{s.blurb}</span>
                </span>
                <span className="sr-only">{complete ? "(done)" : active ? "(current)" : "(to do)"}</span>
              </li>
            );
          })}
        </ol>

        {/* One bar for the whole journey. */}
        <div className="mt-4 h-1.5 overflow-hidden rounded-full bg-slate-100" aria-hidden>
          <motion.div
            className="h-full rounded-full bg-gradient-to-r from-xyvoo-blue to-emerald-500"
            initial={false}
            animate={{ width: `${(completed / STEPS.length) * 100}%` }}
            transition={{ duration: 0.6, ease: "easeOut" }}
          />
        </div>
      </div>
    </div>
  );
}

/** A live card of the hotel being created, filling in as staff type. */
function HotelPreview({ step }: { step: number }) {
  const hotel = useHotelRegisterStore((s) => s.hotel);
  const contactName = useHotelRegisterStore((s) => s.account.contact_name);
  const billingCycle = useHotelRegisterStore((s) => s.billingCycle);
  const done = step >= 5;
  const plan = BILLING_CYCLES.find((c) => c.id === billingCycle);
  const location = [hotel.city, hotel.country].filter(Boolean).join(", ");

  const checks = [
    { label: "Hotel details saved", ok: step > 0 },
    { label: "Owner email verified", ok: step > 1 },
    { label: "Owner sign-in created", ok: step > 2 },
    { label: "14-day trial started", ok: done },
  ];

  return (
    <div className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-xl shadow-slate-900/5">
      {/* A browser bar showing the hotel's own address. */}
      <div className="flex items-center gap-2 border-b border-slate-100 bg-slate-50 px-4 py-3">
        <span className="flex gap-1.5" aria-hidden>
          <span className="h-2.5 w-2.5 rounded-full bg-rose-300" />
          <span className="h-2.5 w-2.5 rounded-full bg-amber-300" />
          <span className="h-2.5 w-2.5 rounded-full bg-emerald-300" />
        </span>
        <span className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg bg-white px-3 py-1.5 text-xs text-slate-600 ring-1 ring-slate-200">
          <Lock className="h-3 w-3 shrink-0 text-emerald-600" aria-hidden />
          <span className="truncate font-mono">{hotel.subdomain ? storefrontHost(hotel.subdomain) : "your-hotel.getxyvoo.com"}</span>
        </span>
      </div>

      <div className="relative p-6">
        <div className="pointer-events-none absolute -right-10 -top-6 h-40 w-40 opacity-[0.07]" aria-hidden>
          <Image src="/images/XYVOO%20Shield.png" alt="" fill className="object-contain" sizes="10rem" />
        </div>

        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-xyvoo-blue to-xyvoo-blue-deep text-lg font-bold text-white shadow-md">
              {hotel.hotel_name.trim().charAt(0).toUpperCase() || <Building2 className="h-5 w-5" aria-hidden />}
            </span>
            <div className="min-w-0">
              <p className={cn("truncate text-lg font-bold", hotel.hotel_name ? "text-slate-900" : "text-slate-300")}>
                {hotel.hotel_name || "Hotel name"}
              </p>
              <p className="truncate text-sm text-slate-500">{hotel.hotel_type || "Hotel type"}</p>
            </div>
          </div>
          <span
            className={cn(
              "shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold",
              done ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-700",
            )}
          >
            {done ? "Live" : "Draft"}
          </span>
        </div>

        <dl className="mt-5 space-y-2.5 text-sm">
          <PreviewRow icon={MapPin} label="Location" value={hotel.address || location} placeholder="Address" />
          <PreviewRow icon={BedDouble} label="Rooms" value={hotel.room_count ? `${hotel.room_count} rooms` : ""} placeholder="Rooms" />
          <PreviewRow icon={Mail} label="Hotel email" value={hotel.contact_email} placeholder="Hotel email" verified={step > 1} />
          <PreviewRow icon={Phone} label="Phone" value={hotel.contact_phone} placeholder="Phone" />
          <PreviewRow icon={User} label="Owner" value={contactName} placeholder="Owner name" />
          <PreviewRow icon={Globe} label="Plan" value={step >= 3 && plan ? `${plan.label} · ${plan.price}${plan.period}` : ""} placeholder="Billing cycle" />
        </dl>

        <ul className="mt-6 space-y-2 border-t border-slate-100 pt-5">
          {checks.map((c) => (
            <li key={c.label} className="flex items-center gap-2.5 text-sm">
              <motion.span
                className={cn(
                  "flex h-5 w-5 shrink-0 items-center justify-center rounded-full",
                  c.ok ? "bg-emerald-500 text-white" : "border border-slate-200 bg-white",
                )}
                initial={false}
                animate={{ scale: c.ok ? [0.6, 1.15, 1] : 1 }}
                transition={{ duration: 0.35 }}
              >
                {c.ok ? <Check className="h-3 w-3" strokeWidth={3} aria-hidden /> : null}
              </motion.span>
              <span className={c.ok ? "font-medium text-slate-900" : "text-slate-400"}>{c.label}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function PreviewRow({
  icon: Icon,
  label,
  value,
  placeholder,
  verified,
}: {
  icon: typeof MapPin;
  label: string;
  value: string;
  placeholder: string;
  verified?: boolean;
}) {
  return (
    <div className="flex items-center gap-3">
      <dt className="sr-only">{label}</dt>
      <Icon className={cn("h-4 w-4 shrink-0", value ? "text-xyvoo-blue-deep" : "text-slate-300")} aria-hidden />
      <dd className={cn("min-w-0 flex-1 truncate", value ? "text-slate-700" : "text-slate-300")}>{value || placeholder}</dd>
      {verified ? <span className="shrink-0 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">Verified</span> : null}
    </div>
  );
}

function CallScript({ step }: { step: number }) {
  const lines = CALL_SCRIPT[step >= 5 ? 5 : step] ?? [];
  if (lines.length === 0) return null;
  return (
    <div className="rounded-3xl border border-sky-100 bg-gradient-to-br from-sky-50 to-white p-6">
      <p className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-xyvoo-blue-deep">
        <MessageSquareQuote className="h-4 w-4" aria-hidden /> On the call
      </p>
      <AnimatePresence mode="wait" initial={false}>
        <motion.ul
          key={step}
          className="mt-3 space-y-2.5"
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -8 }}
          transition={{ duration: 0.25 }}
        >
          {lines.map((line) => (
            <li key={line} className="flex gap-2.5 text-sm leading-relaxed text-slate-700">
              <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-xyvoo-blue" aria-hidden />
              {line}
            </li>
          ))}
        </motion.ul>
      </AnimatePresence>
    </div>
  );
}
