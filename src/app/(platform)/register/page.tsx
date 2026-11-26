import Link from "next/link";
import { CalendarCheck, Mail, UserCheck } from "lucide-react";
import { HeroWatermark } from "@/components/website/HeroWatermark";

const STEPS = [
  { icon: Mail, title: "Tell us about your hotel", text: "Send us a short message with your hotel's name, where it is and roughly how many rooms you run." },
  { icon: UserCheck, title: "We set up your account", text: "Our team creates your hotel and your owner login, so you don't have to fill in a long form." },
  { icon: CalendarCheck, title: "You start using it", text: "We send you your sign-in details. Log in and your hotel is ready to configure." },
] as const;

/** Hotel accounts are created by XYVOO staff (from /onboard), so this page explains how to get one. */
export default function RegisterPage() {
  return (
    <section
      className="relative isolate overflow-hidden border-b border-slate-100 bg-white px-4 pt-32 pb-20 sm:px-6 md:pt-36 md:pb-28"
      style={{
        backgroundImage:
          "linear-gradient(to right, rgba(7, 22, 44, 0.04) 1px, transparent 1px), linear-gradient(to bottom, rgba(7, 22, 44, 0.04) 1px, transparent 1px)",
        backgroundSize: "40px 40px",
      }}
    >
      <HeroWatermark text="hms" />
      <div className="relative z-10 mx-auto max-w-[760px]">
        <p className="mb-5 inline-flex rounded-full border border-xyvoo-blue/20 bg-white/80 px-3 py-1 text-xs font-bold uppercase tracking-[0.18em] text-xyvoo-blue-deep">
          XYVOO HMS
        </p>
        <h1 className="text-balance text-[2.25rem] font-black leading-[1.08] tracking-tight text-xyvoo-navy sm:text-h1">
          We&apos;ll set up your hotel <span className="text-xyvoo-blue">for you</span>.
        </h1>
        <p className="mt-6 max-w-xl text-p leading-relaxed text-slate-600">
          XYVOO HMS accounts are created by our team, so your hotel starts out configured properly. Get in touch and we&apos;ll have you up and running.
        </p>

        <div className="mt-8 flex flex-wrap items-center gap-3">
          <Link
            href="/contact"
            className="inline-flex min-h-12 items-center justify-center rounded-xl bg-xyvoo-blue px-6 text-[14.5px] font-semibold text-white transition-colors hover:bg-xyvoo-blue-deep focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-xyvoo-blue focus-visible:ring-offset-2"
          >
            Contact us to get started
          </Link>
          <Link
            href="/auth/login"
            className="inline-flex min-h-12 items-center justify-center rounded-xl border border-slate-300 bg-white px-6 text-[14.5px] font-semibold text-xyvoo-navy transition-colors hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-xyvoo-blue focus-visible:ring-offset-2"
          >
            Already have an account? Sign in
          </Link>
        </div>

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
    </section>
  );
}
