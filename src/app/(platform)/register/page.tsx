import Image from "next/image";
import { CalendarCheck, Mail, Quote, UserCheck } from "lucide-react";
import WebsiteLayout from "@/components/website/WebsiteLayout";
import { HeroWatermark } from "@/components/website/HeroWatermark";
import SetupEnquiry from "./SetupEnquiry";

const STEPS = [
  { icon: Mail, title: "Tell us about your hotel", text: "Send us your name, your hotel's name and how to reach you." },
  { icon: UserCheck, title: "We set up your account", text: "Our team creates your hotel and your owner login, so you don't have to fill in a long form." },
  { icon: CalendarCheck, title: "You start using it", text: "We send you your sign-in details. Log in and your hotel is ready to configure." },
] as const;

/** Hotel accounts are created by XYVOO staff (from /admin/onboard), so this page explains why and takes a request. */
export default function RegisterPage() {
  return (
    <WebsiteLayout>
      <section
        className="relative isolate overflow-hidden border-b border-slate-100 bg-white px-4 pt-32 pb-20 sm:px-6 md:pt-36 md:pb-28"
        style={{
          backgroundImage:
            "linear-gradient(to right, rgba(7, 22, 44, 0.04) 1px, transparent 1px), linear-gradient(to bottom, rgba(7, 22, 44, 0.04) 1px, transparent 1px)",
          backgroundSize: "40px 40px",
        }}
      >
        <HeroWatermark text="hms" />
        <div className="relative z-10 mx-auto grid max-w-[1200px] items-start gap-12 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)] lg:gap-16">
          {/* Left: what happens and the request form */}
          <div>
            <p className="mb-5 inline-flex rounded-full border border-xyvoo-blue/20 bg-white/80 px-3 py-1 text-xs font-bold uppercase tracking-[0.18em] text-xyvoo-blue-deep">
              XYVOO HMS
            </p>
            <h1 className="text-balance text-[2.25rem] font-black leading-[1.08] tracking-tight text-xyvoo-navy sm:text-h1">
              We&apos;ll set up your hotel <span className="text-xyvoo-blue">for you</span>.
            </h1>
            <p className="mt-6 max-w-xl text-p leading-relaxed text-slate-600">
              XYVOO HMS accounts are created by our team, so your hotel starts out configured properly. Get in touch and we&apos;ll have you up and running.
            </p>

            <SetupEnquiry />

            <ul className="mt-12 grid gap-6" role="list">
              {STEPS.map(({ icon: Icon, title, text }) => (
                <li key={title} className="flex gap-4">
                  <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-xyvoo-blue/10 text-xyvoo-blue">
                    <Icon className="size-5" aria-hidden />
                  </span>
                  <span>
                    <span className="block font-bold text-xyvoo-navy">{title}</span>
                    <span className="mt-1 block max-w-md text-sm leading-relaxed text-slate-600">{text}</span>
                  </span>
                </li>
              ))}
            </ul>
          </div>

          {/* Right: a note from Oche on why we do it this way */}
          <FounderNote />
        </div>
      </section>
    </WebsiteLayout>
  );
}

function FounderNote() {
  return (
    <figure className="relative overflow-hidden rounded-3xl border border-slate-200 bg-white p-7 shadow-xl shadow-slate-900/5 sm:p-9 lg:sticky lg:top-28">
      <Quote className="absolute -right-2 -top-2 size-28 rotate-180 text-xyvoo-blue/10" fill="currentColor" strokeWidth={0} aria-hidden />
      <p className="relative text-sm font-bold uppercase tracking-wider text-xyvoo-blue-deep">Why we set you up ourselves</p>
      <blockquote className="relative mt-5 space-y-4 text-[15.5px] leading-relaxed text-slate-700">
        <p>
          We could let you sign up and leave you with a blank screen. A lot of software does. But a hotel system that&apos;s set up wrong costs you
          every night: rooms in the wrong category, rates that don&apos;t add up, staff seeing what they shouldn&apos;t.
        </p>
        <p>
          So for now, every hotel on XYVOO is set up with one of us on the call. We learn how your property actually runs, then we build your rooms,
          rates, departments and logins to match it.
        </p>
        <p className="font-semibold text-xyvoo-navy">You start on day one with a system that already fits your hotel. That&apos;s the whole point.</p>
      </blockquote>
      <figcaption className="relative mt-7 flex items-center gap-4 border-t border-slate-100 pt-6">
        <span className="relative size-14 shrink-0 overflow-hidden rounded-full ring-2 ring-white shadow-md">
          <Image src="/onboarding/oche-ajeibi.webp" alt="Oche Ajeibi" fill sizes="56px" className="object-cover object-top" />
        </span>
        <span>
          <span className="block font-bold text-xyvoo-navy">Oche Ajeibi</span>
          <span className="block text-sm text-slate-500">XYVOO</span>
        </span>
      </figcaption>
    </figure>
  );
}
