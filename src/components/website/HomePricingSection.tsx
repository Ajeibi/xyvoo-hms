"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { AnimatePresence, motion, useInView } from "framer-motion";
import { ArrowRight, Check, CheckCircle2, Cloud, X, Zap } from "lucide-react";
import { SectionEyebrow } from "@/components/website/SectionEyebrow";
import { DarkSplitHero } from "@/components/website/DarkSplitHero";
import { Button } from "@/components/ui/button";
import { HMS_CLOUD_NOTE, HMS_CYCLES, HMS_FEATURES, STOREFRONT_FEATURE_COMPARISON_ROWS, STOREFRONT_PLANS } from "@/constants/pricing";
import type { HomePricingTab } from "@/types";

/** Same static grid backdrop used on /solution/hms, /support and the business-type pages' hero. */
function FadeIn({
  children,
  delay = 0,
  className,
}: {
  children: React.ReactNode;
  delay?: number;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { once: false, margin: "-80px" });
  return (
    <motion.div
      ref={ref}
      className={className}
      initial={{ opacity: 0, y: 56 }}
      animate={inView ? { opacity: 1, y: 0 } : { opacity: 0, y: 56 }}
      transition={{ duration: 0.7, delay, ease: "easeOut" }}
    >
      {children}
    </motion.div>
  );
}

/** Slides in from a side (or up) as it enters the screen and back out as it leaves. */
function SlideIn({
  children,
  from,
  delay = 0,
  className,
}: {
  children: React.ReactNode;
  from: "left" | "right" | "up";
  delay?: number;
  className?: string;
}) {
  const hidden = { opacity: 0, x: from === "left" ? -72 : from === "right" ? 72 : 0, y: from === "up" ? 56 : 0 };
  return (
    <motion.div
      className={className}
      initial={hidden}
      whileInView={{ opacity: 1, x: 0, y: 0 }}
      viewport={{ once: false, amount: "some", margin: "0px 0px -10% 0px" }}
      transition={{ duration: 0.65, delay, ease: "easeOut" }}
    >
      {children}
    </motion.div>
  );
}

type HomePricingSectionProps = {
  /** Fixed header offset + tighter rhythm on `/pricing` */
  standalonePage?: boolean;
  /** Which tab is selected on first paint */
  defaultTab?: HomePricingTab;
  /** HMS tier carousel auto-advance (usually off on standalone pricing page) */
  animateHmsCycles?: boolean;
};

export function HomePricingSection({
  standalonePage = false,
  defaultTab = "storefront",
  animateHmsCycles,
}: HomePricingSectionProps = {}) {
  const shouldAnimateHms = animateHmsCycles ?? !standalonePage;
  const [activeTab, setActiveTab] = useState<HomePricingTab>(defaultTab);
  const [showStorefrontComparison, setShowStorefrontComparison] = useState(false);
  const hmsInitialIndex =
    HMS_CYCLES.findIndex((cycle) => cycle.featured) >= 0
      ? HMS_CYCLES.findIndex((cycle) => cycle.featured)
      : HMS_CYCLES.length - 1;
  const [hmsIndex, setHmsIndex] = useState<number>(hmsInitialIndex);
  const [hmsDirection, setHmsDirection] = useState<1 | -1>(-1); // start by moving away from yearly
  const shouldPinTabs = activeTab === "storefront" && showStorefrontComparison;

  const selectedHmsCycle =
    HMS_CYCLES[hmsIndex] ?? HMS_CYCLES[HMS_CYCLES.length - 1];
  const formatNaira = (value: string) => value.replace(/^N/, "₦");

  useEffect(() => {
    if (!shouldAnimateHms || activeTab !== "hms") return;

    const interval = window.setInterval(() => {
      setHmsIndex((prev) => {
        const last = HMS_CYCLES.length - 1;
        const dir = hmsDirection;
        let next = prev + dir;

        // Ping-pong: when hitting either end, reverse direction and step inward.
        if (next > last) {
          setHmsDirection(-1);
          next = Math.max(0, last - 1);
        } else if (next < 0) {
          setHmsDirection(1);
          next = Math.min(1, last);
        }

        return next;
      });
    }, 5000);

    return () => window.clearInterval(interval);
  }, [activeTab, hmsDirection, shouldAnimateHms]);

  return (
    <>
      {standalonePage && (
        <DarkSplitHero
          eyebrow="Pricing"
          watermark="plans"
          title={
            <>
              Plans That Grow <span className="text-[#90caf9]">With You</span>
            </>
          }
          titleId="home-pricing-heading"
          subtitle="Start free and scale when you're ready. Upgrade when you need more, with no hidden lock-ins."
          links={[
            { title: "XYVOO HMS", description: "Front desk, housekeeping, F&B, billing and reporting in one system, fully under your brand.", actionLabel: "Explore HMS", href: "/solution/hms" },
            { title: "XYVOO Storefront", description: "Catalogue, checkout and fulfilment, live in minutes and fully under your brand.", actionLabel: "Explore Storefront", href: "/solution/storefront" },
            { title: "Talk to sales", description: "Running several properties or need something bespoke? Let's talk it through.", actionLabel: "Contact us", href: "/contact" },
          ]}
        />
      )}

      <section
        aria-labelledby={standalonePage ? undefined : "home-pricing-heading"}
        className={standalonePage ? "overflow-x-clip bg-white pt-16 pb-24" : "overflow-x-clip py-24"}
        style={{ background: "var(--xyvoo-white)" }}
      >
      <div className="mx-auto max-w-[1200px] px-6">
        {!standalonePage && (
          <FadeIn>
            <div className="mx-auto max-w-[1200px] text-center">
              <SectionEyebrow
                eyebrow="Pricing"
                title="Plans That Grow With You"
                titleId="home-pricing-heading"
                titleClassName="text-h3 font-extrabold leading-[1.12]"
                className="[&>h3]:[color:var(--xyvoo-products-navy-alt)] [&>p]:[color:var(--xyvoo-blue)]"
              />
              <p
                className="mx-auto mt-5 max-w-[720px] text-[16px] leading-[1.75]"
                style={{ color: "var(--xyvoo-navy-muted-text)" }}
              >
                Start free and scale when you&apos;re ready. Upgrade when you need
                more, with no hidden lock-ins.
              </p>
            </div>
          </FadeIn>
        )}

        <div
          className={`flex justify-center ${
            shouldPinTabs ? "sticky top-[64px] z-30 py-0 mt-0" : "mt-8"
          }`}
          style={
            shouldPinTabs
              ? {
                  background: "var(--xyvoo-white)",
                }
              : undefined
          }
        >
          <FadeIn delay={shouldPinTabs ? 0 : 0.1}>
            <div className="inline-flex rounded-2xl border p-1.5" style={{ borderColor: "rgb(var(--xyvoo-blue-rgb) / 0.18)", background: "rgb(var(--xyvoo-blue-rgb) / 0.04)" }}>
              <button
                type="button"
                onClick={() => setActiveTab("storefront")}
                className="cursor-pointer rounded-xl px-5 py-2.5 text-sm font-semibold transition"
                style={{
                  background: activeTab === "storefront" ? "var(--xyvoo-white)" : "transparent",
                  color: "var(--xyvoo-products-navy-alt)",
                  boxShadow: activeTab === "storefront" ? "0 2px 10px rgb(var(--xyvoo-navy-rgb) / 0.08)" : "none",
                }}
              >
                Storefront Pricing
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("hms")}
                className="cursor-pointer rounded-xl px-5 py-2.5 text-sm font-semibold transition"
                style={{
                  background: activeTab === "hms" ? "var(--xyvoo-white)" : "transparent",
                  color: "var(--xyvoo-products-navy-alt)",
                  boxShadow: activeTab === "hms" ? "0 2px 10px rgb(var(--xyvoo-navy-rgb) / 0.08)" : "none",
                }}
              >
                HMS Pricing
              </button>
            </div>
          </FadeIn>
        </div>

        {activeTab === "storefront" ? (
          <div className="mt-10">
            {!showStorefrontComparison ? (
              <div className="grid grid-cols-1 gap-5 md:grid-cols-3">
                {STOREFRONT_PLANS.map((plan, planIndex) => (
                  <SlideIn key={plan.name} from={planIndex === 0 ? "left" : planIndex === 2 ? "right" : "up"} delay={planIndex * 0.08}>
                  <article
                    className="flex h-full flex-col rounded-2xl border p-6"
                    style={{
                      background: plan.featured
                        ? "linear-gradient(145deg, rgb(var(--xyvoo-blue-rgb) / 0.08), rgb(var(--xyvoo-blue-rgb) / 0.03))"
                        : "var(--xyvoo-white)",
                      borderColor: plan.featured
                        ? "rgb(var(--xyvoo-blue-rgb) / 0.28)"
                        : "rgb(var(--xyvoo-blue-rgb) / 0.14)",
                      boxShadow: "0 10px 28px rgb(var(--xyvoo-navy-rgb) / 0.06)",
                    }}
                  >
                    <div className="mb-5">
                      <h3
                        className="text-xl font-extrabold"
                        style={{ color: "var(--xyvoo-products-navy-alt)" }}
                      >
                        {plan.name}
                      </h3>
                      <p
                        className="mt-1 text-sm"
                        style={{ color: "var(--xyvoo-navy-muted-text)" }}
                      >
                        {plan.description}
                      </p>
                    </div>

                    <div className="mb-5">
                      <p
                        className="text-3xl font-extrabold"
                        style={{ color: "var(--xyvoo-products-navy-alt)" }}
                      >
                        {formatNaira(plan.priceDisplay)}
                      </p>
                      <p
                        className="mt-1 text-sm"
                        style={{ color: "var(--xyvoo-navy-muted-text)" }}
                      >
                        {plan.feeDisplay}
                      </p>
                    </div>

                    <ul className="mb-6 flex-1 space-y-2.5">
                      {plan.features.map((feature, featureIndex) => (
                        <motion.li
                          initial={{ opacity: 0, x: featureIndex % 2 ? 28 : -28 }}
                          whileInView={{ opacity: 1, x: 0 }}
                          viewport={{ once: false, margin: "0px 0px -8% 0px" }}
                          transition={{ duration: 0.4, ease: "easeOut" }}
                          key={feature}
                          className="flex items-start gap-2.5 text-sm leading-relaxed"
                          style={{
                            color: feature.startsWith("Everything in ")
                              ? "var(--xyvoo-blue)"
                              : "var(--xyvoo-products-navy-alt)",
                            fontWeight: feature.startsWith("Everything in ") ? 700 : 500,
                          }}
                        >
                          <Check
                            className="mt-0.5 h-4 w-4 shrink-0"
                            style={{
                              color: feature.startsWith("Everything in ")
                                ? "var(--xyvoo-blue)"
                                : "var(--xyvoo-blue)",
                            }}
                          />
                          <span>{feature}</span>
                        </motion.li>
                      ))}
                    </ul>

                    <Button
                      asChild
                      variant={plan.featured ? "default" : "outline"}
                      className="w-full"
                    >
                      <Link href={plan.ctaHref}>{plan.ctaLabel}</Link>
                    </Button>
                  </article>
                  </SlideIn>
                ))}
              </div>
            ) : (
              <div className="mt-8 rounded-2xl border bg-white p-5 md:p-6" style={{ borderColor: "rgb(var(--xyvoo-blue-rgb) / 0.16)" }}>
                <div className="mb-4 text-center">
                  <h3 className="text-2xl font-bold" style={{ color: "var(--xyvoo-blue)" }}>
                    Feature Comparison
                  </h3>
                  <p className="mt-1 text-sm" style={{ color: "var(--xyvoo-navy-muted-text)" }}>
                    See what&apos;s included in each storefront plan
                  </p>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="sticky top-0 z-10 bg-white border-b">
                      <tr>
                        <th className="px-4 py-3 text-left font-semibold" style={{ color: "var(--xyvoo-blue)" }}>Feature</th>
                        <th className="w-20 px-3 py-3 text-center font-semibold" style={{ color: "var(--xyvoo-blue)" }}>Free</th>
                        <th className="w-20 px-3 py-3 text-center font-semibold" style={{ color: "var(--xyvoo-blue)" }}>Standard</th>
                        <th className="w-20 px-3 py-3 text-center font-semibold" style={{ color: "var(--xyvoo-blue)" }}>Enterprise</th>
                      </tr>
                    </thead>
                    <tbody>
                      {STOREFRONT_FEATURE_COMPARISON_ROWS.map((row, index) =>
                        "section" in row ? (
                          <tr key={`section-${index}`} style={{ background: "rgb(var(--xyvoo-blue-rgb) / 0.04)" }}>
                            <td colSpan={4} className="px-4 py-2.5 font-semibold" style={{ color: "var(--xyvoo-products-navy-alt)" }}>
                              {row.section}
                            </td>
                          </tr>
                        ) : (
                          <tr key={`${row.feature}-${index}`} className="border-b" style={{ borderColor: "rgb(var(--xyvoo-blue-rgb) / 0.08)" }}>
                            <td className="px-4 py-2.5" style={{ color: "var(--xyvoo-products-navy-alt)" }}>{row.feature}</td>
                            <td className="px-3 py-2.5 text-center">
                              {row.free ? (
                                <Check className="mx-auto h-4 w-4" style={{ color: "var(--xyvoo-blue)" }} />
                              ) : (
                                <X className="mx-auto h-4 w-4" style={{ color: "rgb(var(--xyvoo-navy-rgb) / 0.26)" }} />
                              )}
                            </td>
                            <td className="px-3 py-2.5 text-center">
                              {row.standard ? (
                                <Check className="mx-auto h-4 w-4" style={{ color: "var(--xyvoo-blue)" }} />
                              ) : (
                                <X className="mx-auto h-4 w-4" style={{ color: "rgb(var(--xyvoo-navy-rgb) / 0.26)" }} />
                              )}
                            </td>
                            <td className="px-3 py-2.5 text-center">
                              {row.enterprise ? (
                                <Check className="mx-auto h-4 w-4" style={{ color: "var(--xyvoo-blue)" }} />
                              ) : (
                                <X className="mx-auto h-4 w-4" style={{ color: "rgb(var(--xyvoo-navy-rgb) / 0.26)" }} />
                              )}
                            </td>
                          </tr>
                        ),
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="mt-10">
            <motion.div
              className="relative mb-8 overflow-hidden rounded-3xl p-6 text-white shadow-2xl sm:p-8 md:p-10"
              style={{ background: "var(--xyvoo-hms-pricing-hero-gradient)" }}
              initial={{ opacity: 0, x: -110 }}
              whileInView={{ opacity: 1, x: 0 }}
              viewport={{ once: false, margin: "-80px" }}
              transition={{ duration: 0.7, ease: "easeOut" }}
            >
              <div
                className="absolute -right-20 -top-20 h-64 w-64 rounded-full blur-3xl"
                style={{ background: "var(--xyvoo-hms-pricing-hero-glow-a)" }}
              />
              <div
                className="absolute -bottom-20 -left-20 h-64 w-64 rounded-full blur-3xl"
                style={{ background: "var(--xyvoo-hms-pricing-hero-glow-b)" }}
              />

              <div className="relative grid items-center gap-10 md:grid-cols-2">
                <div className="min-w-0">
                  <AnimatePresence mode="wait">
                    <motion.div
                      key={selectedHmsCycle.id}
                      initial={{ opacity: 0, scale: 1.15 }}
                      animate={{ opacity: 1, scale: 1 }}
                      exit={{ opacity: 0, scale: 0.85 }}
                      transition={{ duration: 0.4, ease: "easeOut" }}
                    >
                      {selectedHmsCycle.badge && (
                        <div className="mb-5 inline-flex items-center gap-1.5 rounded-full border border-amber-400/30 bg-amber-400/20 px-3 py-1.5 text-xs font-bold text-amber-300">
                          <Zap className="h-3 w-3" /> {selectedHmsCycle.badge}
                        </div>
                      )}
                      <div className="mb-2 flex flex-wrap items-end gap-2">
                        <span className="text-4xl font-black sm:text-5xl md:text-6xl">
                          {formatNaira(selectedHmsCycle.priceDisplay)}
                        </span>
                        <span className="pb-2 text-lg" style={{ color: "var(--xyvoo-hms-pricing-hero-accent)" }}>
                          {selectedHmsCycle.period}
                        </span>
                      </div>
                      <p className="mb-1 text-sm" style={{ color: "var(--xyvoo-hms-pricing-hero-accent)" }}>
                        {selectedHmsCycle.feeDisplay}
                      </p>
                      <p className="text-xs" style={{ color: "var(--xyvoo-hms-pricing-hero-accent-soft)" }}>
                        Effective rate: {selectedHmsCycle.total ? formatNaira(selectedHmsCycle.total) : ""}
                      </p>
                    </motion.div>
                  </AnimatePresence>
                  <div className="mt-8 flex flex-col gap-3">
                    <Link
                      href="/register"
                      className="flex items-center justify-center gap-2 rounded-xl px-8 py-4 text-base font-bold shadow-lg transition-opacity hover:opacity-90"
                      style={{
                        background: "var(--xyvoo-blue)",
                        color: "var(--xyvoo-white)",
                      }}
                    >
                      {selectedHmsCycle.ctaLabel} <ArrowRight className="h-4 w-4" />
                    </Link>
                    <p className="text-center text-xs" style={{ color: "var(--xyvoo-hms-pricing-hero-accent-soft)" }}>
                      No credit card required
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-2">
                  {HMS_FEATURES.slice(0, 9).map((feature, featureIndex) => (
                    <motion.div
                      initial={{ opacity: 0, x: featureIndex % 2 ? 28 : -28 }}
                      whileInView={{ opacity: 1, x: 0 }}
                      viewport={{ once: false, margin: "0px 0px -8% 0px" }}
                      transition={{ duration: 0.4, ease: "easeOut" }}
                      key={feature}
                      className="flex items-center gap-2.5 text-sm"
                      style={{ color: "var(--xyvoo-feature-card-navy-title)" }}
                    >
                      <CheckCircle2 className="h-4 w-4 shrink-0" style={{ color: "var(--xyvoo-blue)" }} />{" "}
                      {feature}
                    </motion.div>
                  ))}
                </div>
              </div>
            </motion.div>

            <motion.div
              className="mb-8 flex items-start gap-4 rounded-2xl border border-slate-200 bg-white p-6 sm:p-7"
              initial={{ opacity: 0, y: 24 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: false, margin: "-80px" }}
              transition={{ duration: 0.6, ease: "easeOut" }}
            >
              <span
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl"
                style={{ background: "rgb(var(--xyvoo-navy-rgb) / 0.06)", color: "var(--xyvoo-blue)" }}
              >
                <Cloud className="h-5 w-5" />
              </span>
              <div className="min-w-0">
                <p className="mb-1 text-base font-bold text-xyvoo-navy">{HMS_CLOUD_NOTE.title}</p>
                <p className="text-sm leading-relaxed text-slate-600">{HMS_CLOUD_NOTE.body}</p>
              </div>
            </motion.div>

            <motion.div
              className="rounded-2xl border border-slate-200 bg-slate-50 p-8"
              initial={{ opacity: 0, x: 110 }}
              whileInView={{ opacity: 1, x: 0 }}
              viewport={{ once: false, margin: "-80px" }}
              transition={{ duration: 0.7, delay: 0.1, ease: "easeOut" }}
            >
              <p className="mb-5 text-eyebrow font-semibold uppercase tracking-widest text-slate-400">
                All Features Included
              </p>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {HMS_FEATURES.map((feature, featureIndex) => (
                  <motion.div
                    initial={{ opacity: 0, x: featureIndex % 2 ? 28 : -28 }}
                    whileInView={{ opacity: 1, x: 0 }}
                    viewport={{ once: false, margin: "0px 0px -8% 0px" }}
                    transition={{ duration: 0.4, ease: "easeOut" }}
                    key={feature}
                    className="flex items-center gap-2.5 text-sm text-slate-700"
                  >
                    <CheckCircle2 className="h-4 w-4 shrink-0" style={{ color: "var(--xyvoo-blue)" }} />{" "}
                    {feature}
                  </motion.div>
                ))}
              </div>
            </motion.div>
          </div>
        )}

        {activeTab === "storefront" && (
          <div className="mt-8 text-center">
            <button
              type="button"
              onClick={() => setShowStorefrontComparison((prev) => !prev)}
              className="cursor-pointer text-sm font-semibold"
              style={{ color: "var(--xyvoo-blue)" }}
            >
              {showStorefrontComparison
                ? "Hide full pricing comparison"
                : "View full pricing comparison"}
            </button>
          </div>
        )}
      </div>
      </section>
    </>
  );
}
