import type { Metadata } from "next";
import Link from "next/link";
import { BedDouble, ClipboardCheck, Clock, ConciergeBell, Wallet } from "lucide-react";
import HMSLayout from "@/components/hms/HMSLayout";
import { HmsCard, HmsEmptyState, HmsIconBadge, HmsPage, HmsPageHeader, HmsPill, HmsStatStrip, HmsStatTile, hmsButton } from "@/components/hms/hms-ui";
import { getHmsAccessContext } from "@/lib/hms/access";
import { getHotelTenantBySlug } from "@/lib/hms/data";
import { getHotelTimeZone } from "@/lib/hms/business-date";
import { listMyWork } from "@/lib/hms/my-work";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "My work" };

/** Past its due time (read once per request on the server). */
const isLate = (iso: string) => new Date(iso).getTime() < Date.now();

const label = (s: string) => s.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

/** What has been given to the person at the keys right now (housekeeping tasks and guest requests). */
export default async function MyWorkPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const [tenant, access] = await Promise.all([getHotelTenantBySlug(slug), getHmsAccessContext(slug)]);
  const timeZone = tenant ? await getHotelTimeZone(createServerSupabaseClient(), tenant.id) : undefined;
  const items = tenant && access.userId ? await listMyWork(createServerSupabaseClient(), tenant.id, slug, access.userId) : [];

  const overdue = items.filter((i) => i.dueAt && isLate(i.dueAt)).length;
  const urgent = items.filter((i) => i.priority && ["high", "urgent"].includes(i.priority)).length;
  const kindLabel = { housekeeping: "Housekeeping", cashier: "Cashier", guest_request: "Guest request" } as const;
  const kindIcon = { housekeeping: BedDouble, cashier: Wallet, guest_request: ConciergeBell } as const;
  const kindMeaning = { housekeeping: "care", cashier: "money", guest_request: "guests" } as const;
  const due = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone });

  return (
    <HMSLayout slug={slug} requiredSection="my-work">
      <HmsPage>
        <HmsPageHeader
          eyebrow={access.roleLabel}
          meaning="team"
          title="My work"
          description={`What has been given to ${access.currentUserName || "you"}. Your head of department assigns it.`}
        />
        <HmsStatStrip label="My work at a glance">
          <HmsStatTile label="Open" value={items.length} hint="Everything given to you" icon={ClipboardCheck} meaning="team" />
          <HmsStatTile label="Rooms" value={items.filter((i) => i.kind === "housekeeping").length} hint="Housekeeping tasks" icon={BedDouble} meaning="care" />
          <HmsStatTile label="Guest requests" value={items.filter((i) => i.kind === "guest_request").length} hint="Asked for by guests" icon={ConciergeBell} meaning="guests" />
          <HmsStatTile
            label="Overdue"
            value={overdue}
            hint={urgent > 0 ? `${urgent} marked high priority` : "Past the time they were due"}
            icon={Clock}
            meaning="attention"
            status={overdue > 0 ? "warning" : undefined}
            statusText={overdue > 0 ? "Do these first" : undefined}
          />
        </HmsStatStrip>
        {items.length === 0 ? (
          <HmsEmptyState icon={ClipboardCheck} meaning="team" title="Nothing assigned to you" description="When a task or guest request is given to you it shows up here." />
        ) : (
          <HmsCard flush title="Open items" description={`${items.length} ${items.length === 1 ? "item" : "items"}, oldest first.`} icon={ClipboardCheck} meaning="team">
            <ul className="divide-y divide-slate-100">
              {items.map((item) => {
                const late = item.dueAt ? isLate(item.dueAt) : false;
                return (
                  <li key={`${item.kind}:${item.id}`} className="flex flex-wrap items-center justify-between gap-3 px-3 py-3 sm:px-6">
                    <div className="flex min-w-0 items-center gap-3">
                      <HmsIconBadge icon={kindIcon[item.kind]} meaning={kindMeaning[item.kind]} />
                      <div className="min-w-0">
                        <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-slate-900">
                          <span className="truncate">{item.title}</span>
                          <HmsPill tone="slate">{label(item.status)}</HmsPill>
                          {item.priority && item.priority !== "normal" ? <HmsPill tone={["high", "urgent"].includes(item.priority) ? "amber" : "slate"}>{label(item.priority)}</HmsPill> : null}
                        </p>
                        <p className="mt-0.5 text-sm text-slate-600">
                          {kindLabel[item.kind]}
                          {item.detail ? ` · ${item.detail}` : ""}
                          {item.dueAt ? <span className={late ? "font-medium text-red-700" : ""}>{` · ${late ? "was due" : "due"} ${due(item.dueAt)}`}</span> : null}
                        </p>
                      </div>
                    </div>
                    <Link href={item.href} className={hmsButton.small}>
                      Open
                    </Link>
                  </li>
                );
              })}
            </ul>
          </HmsCard>
        )}
      </HmsPage>
    </HMSLayout>
  );
}
