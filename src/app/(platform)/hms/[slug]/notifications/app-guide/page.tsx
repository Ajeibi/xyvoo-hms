import type { Metadata } from "next";
import Link from "next/link";
import { Monitor, Smartphone } from "lucide-react";
import HMSLayout from "@/components/hms/HMSLayout";
import { HmsCard, HmsPage, HmsPageHeader } from "@/components/hms/hms-ui";
import { getHmsAccessContext } from "@/lib/hms/access";
import { ADMIN_GUIDE, DESKTOP_FRONT_DESK, STAFF_GUIDES } from "@/lib/hms/pwa/guides";

export const metadata: Metadata = { title: "Install your app" };

function Steps({ items }: { items: string[] }) {
  return (
    <ol className="list-decimal space-y-2 pl-5 text-sm text-slate-800">
      {items.map((s) => (
        <li key={s}>{s}</li>
      ))}
    </ol>
  );
}

function Bullets({ items }: { items: string[] }) {
  return (
    <ul className="list-disc space-y-1.5 pl-5 text-sm text-slate-700">
      {items.map((s) => (
        <li key={s}>{s}</li>
      ))}
    </ul>
  );
}

/** In-app help: how to install and use the department apps on each kind of device, and the admin's side of it. */
export default async function AppGuidePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const access = await getHmsAccessContext(slug);

  return (
    <HMSLayout slug={slug} requiredSection="notifications">
      <HmsPage>
        <HmsPageHeader
          eyebrow="Help"
          meaning="neutral"
          title="Install your department app"
          description="Your manager sends you a link. Follow the steps for your device, then sign in with your own username and password."
        />

        <nav aria-label="Guides" className="mb-6 flex flex-wrap gap-2 text-sm">
          {STAFF_GUIDES.map((g) => (
            <a key={g.id} href={`#${g.id}`} className="rounded-full border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-800 hover:bg-slate-50">
              {g.title}
            </a>
          ))}
          <a href="#front-desk" className="rounded-full border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-800 hover:bg-slate-50">
            Front-desk computer
          </a>
          {access.isOwnerOrAdmin ? (
            <a href="#admin" className="rounded-full border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-800 hover:bg-slate-50">
              For admins
            </a>
          ) : null}
        </nav>

        <div className="space-y-6">
          {STAFF_GUIDES.map((g) => (
            <section key={g.id} id={g.id} className="scroll-mt-24">
              <HmsCard title={g.title} icon={g.id === "windows" || g.id === "mac" ? Monitor : Smartphone} meaning="neutral">
                <p className="mb-3 text-sm text-slate-700">{g.before}</p>
                <Steps items={g.steps} />
                <div className="mt-4">
                  <Bullets items={g.notes} />
                </div>
              </HmsCard>
            </section>
          ))}

          <section id="front-desk" className="scroll-mt-24">
            <HmsCard title={DESKTOP_FRONT_DESK.title} icon={Monitor} meaning="neutral">
              <Steps items={DESKTOP_FRONT_DESK.steps} />
              <p className="mb-2 mt-4 text-sm font-semibold text-slate-900">The window</p>
              <Bullets items={DESKTOP_FRONT_DESK.window} />
            </HmsCard>
          </section>

          {access.isOwnerOrAdmin ? (
            <section id="admin" className="scroll-mt-24">
              <HmsCard title={ADMIN_GUIDE.title} icon={Smartphone} meaning="neutral">
                <Steps items={ADMIN_GUIDE.steps} />
                <p className="mb-2 mt-4 text-sm font-semibold text-slate-900">Things to know</p>
                <Bullets items={ADMIN_GUIDE.rules} />
                <p className="mt-4 text-sm">
                  <Link href={`/hms/${slug}/settings/apps`} className="font-semibold text-blue-700 underline">
                    Go to Department apps
                  </Link>
                </p>
              </HmsCard>
            </section>
          ) : null}
        </div>
      </HmsPage>
    </HMSLayout>
  );
}
