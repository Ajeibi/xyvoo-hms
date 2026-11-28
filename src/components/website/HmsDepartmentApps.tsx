import { HMS_APPS } from "@/lib/hms/pwa/apps";

/** Marketing strip for the HMS solution page: the ten department apps. */
export function HmsDepartmentApps() {
  return (
    <section aria-labelledby="dept-apps-title" className="border-b border-white/5 bg-[#00132b] py-20">
      <div className="mx-auto w-full max-w-[1180px] px-6">
        <p className="mb-3 text-center text-eyebrow font-bold uppercase tracking-[0.22em] text-[#90caf9]">Department apps</p>
        <h2 id="dept-apps-title" className="mb-4 text-balance text-center text-h2 font-black text-white">
          Every department gets its own app
        </h2>
        <p className="mx-auto mb-12 max-w-[640px] text-center text-p leading-relaxed text-white/70">
          Reception, housekeeping, the kitchen and the rest each open as their own installable app, in a colour of its own, carrying your hotel&apos;s logo. Staff install it from a link, sign in as themselves, and see only their department&apos;s work.
          Housekeeping, maintenance, kitchen, stores and the front desk keep working through short signal drops; money and room assignment always wait for a connection.
        </p>
        <ul className="grid grid-cols-2 gap-6 sm:grid-cols-3 lg:grid-cols-5">
          {HMS_APPS.map((app) => (
            <li key={app.id} className="flex flex-col items-center gap-3 rounded-2xl border border-white/10 bg-white/5 p-4 text-center">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={`/images/apps/${app.id}/icon-192.png`} alt="" width={64} height={64} className="h-16 w-16 rounded-2xl" loading="lazy" />
              <span className="text-sm font-bold text-white">{app.name}</span>
            </li>
          ))}
        </ul>
        <p className="mt-8 text-center text-sm text-white/50">Installs from the browser on Android, iPhone, Windows and Mac. No app store needed.</p>
      </div>
    </section>
  );
}
