"use client";

import { useState, useSyncExternalStore } from "react";
import { Check, Copy, ExternalLink, Link2, Loader2, LogOut, QrCode as QrIcon, Smartphone, Trash2 } from "lucide-react";
import { hmsButton } from "@/components/hms/hms-ui";
import { QrCode } from "@/components/hms/pwa/QrCode";
import { toastError, toastSuccess } from "@/lib/app-toast";

type AppCard = { id: string; name: string; shortName: string; description: string; themeColor: string; iconSrc: string };
type LinkRow = {
  id: string;
  app_id: string;
  label: string | null;
  expires_at: string;
  revoked_at: string | null;
  created_by_name: string | null;
  created_at: string;
  last_opened_at: string | null;
  open_count: number;
  status: "active" | "expired" | "revoked";
};

const STATUS_STYLE = { active: "bg-emerald-50 text-emerald-800", expired: "bg-slate-100 text-slate-600", revoked: "bg-red-50 text-red-700" } as const;
const noSubscribe = () => () => {};
/**
 * A date in the device's own locale and time zone. The server can't know either, so it renders nothing and the
 * browser fills it in once loaded; formatting on both sides gave different text and a hydration warning.
 */
function When({ iso }: { iso: string }) {
  const inBrowser = useSyncExternalStore(noSubscribe, () => true, () => false);
  if (!inBrowser) return <time dateTime={iso} />;
  return <time dateTime={iso}>{new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</time>;
}
const fmt = (iso: string) => <When iso={iso} />;

type DeviceItem = {
  id: string;
  app_id: string;
  platform: string | null;
  device_label: string | null;
  installed_at: string;
  last_seen_at: string;
  last_user_name: string | null;
  activity: "active" | "quiet" | "stale";
  offline_pages?: number | null;
  offline_bytes?: number | null;
  offline_oldest_at?: string | null;
  storage_used?: number | null;
  storage_quota?: number | null;
  storage_kept?: boolean | null;
  pending_changes?: number | null;
  pending_oldest_at?: string | null;
  /** Holding unsynced changes over 2 hours while online, or 24 hours in all (OF-11). */
  stuck?: boolean;
  /** A manager signed it out; it hears it on its next contact (OF-11). */
  signout_requested_at?: string | null;
};

const ACTIVITY_STYLE = { active: "bg-emerald-50 text-emerald-800", quiet: "bg-amber-50 text-amber-800", stale: "bg-slate-100 text-slate-600" } as const;
const ACTIVITY_LABEL = { active: "Active", quiet: "Quiet", stale: "Not seen for a month" } as const;

const size = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

/** What the device keeps offline, from its last report: "42 screens, 3.1 MB, oldest 5 Dec, 14:05". */
function OfflineCopy({ d }: { d: DeviceItem }) {
  // Changes made on it that haven't reached the server; the night audit lists these devices (OF-10).
  const pending = d.pending_changes ? (
    <span className="text-xs font-semibold text-red-700" data-testid="device-pending">
      {d.pending_changes} {d.pending_changes === 1 ? "change" : "changes"} not synced{d.pending_oldest_at ? <>, oldest {fmt(d.pending_oldest_at)}</> : null}
      {d.stuck ? (
        <span className="mt-0.5 block font-normal" data-testid="device-stuck">
          Stuck: not sending them. Check its connection, or sign it out to move them to Needs attention.
        </span>
      ) : null}
    </span>
  ) : null;
  if (d.offline_pages == null) {
    return pending ? <span className="flex flex-col gap-0.5">{pending}</span> : <span className="text-slate-400">Not reported yet</span>;
  }
  const lowSpace = d.storage_quota && d.storage_used != null && (d.storage_quota - d.storage_used) / d.storage_quota < 0.15;
  return (
    <span className="flex flex-col gap-0.5">
      <span>
        {d.offline_pages} {d.offline_pages === 1 ? "screen" : "screens"}
        {d.offline_bytes ? `, ${size(d.offline_bytes)}` : ""}
        {d.offline_oldest_at ? <>, oldest {fmt(d.offline_oldest_at)}</> : null}
      </span>
      {d.storage_kept === false ? <span className="text-xs font-medium text-amber-700">The browser may clear it when space is short</span> : null}
      {lowSpace ? <span className="text-xs font-medium text-amber-700">Low on space</span> : null}
      {pending}
    </span>
  );
}

export function AppsClient({
  slug,
  apps,
  initialLinks,
  migrationMissing,
  initialDevices,
  devicesMigrationMissing,
}: {
  slug: string;
  apps: AppCard[];
  initialLinks: LinkRow[];
  migrationMissing: boolean;
  initialDevices: DeviceItem[];
  devicesMigrationMissing: boolean;
}) {
  const [links, setLinks] = useState(initialLinks);
  const [devices, setDevices] = useState(initialDevices);

  async function removeFromList(id: string) {
    setBusy(id);
    try {
      const res = await fetch("/api/hotel/apps/devices", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ slug, id }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toastError("Could not remove the device", data.error ?? "Try again.");
        return;
      }
      setDevices((d) => d.filter((x) => x.id !== id));
      toastSuccess(
        "Device removed",
        data.signsOut
          ? "It signs out the next time it connects. Changes it hasn't sent go to Needs attention first."
          : "It comes back if its app is opened again.",
      );
    } finally {
      setBusy(null);
    }
  }

  /** Signs the device out on its next contact, keeping it on the list (OF-11). */
  async function signOutDevice(id: string) {
    setBusy(id);
    try {
      const res = await fetch("/api/hotel/apps/devices", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ slug, id, action: "signout" }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toastError("Could not sign the device out", data.error ?? "Try again.");
        return;
      }
      setDevices((d) => d.map((x) => (x.id === id ? { ...x, signout_requested_at: new Date().toISOString() } : x)));
      toastSuccess("Signing the device out", "It signs out the next time it connects. Changes it hasn't sent go to Needs attention first.");
    } finally {
      setBusy(null);
    }
  }

  const signOutButton = (d: DeviceItem, extra = "") =>
    d.signout_requested_at ? (
      <span className={`text-xs font-medium text-slate-600 ${extra}`} data-testid="device-signout-pending">
        Signs out when it next connects
      </span>
    ) : (
      <button type="button" disabled={busy === d.id} onClick={() => signOutDevice(d.id)} className={`${hmsButton.secondary} ${extra}`}>
        <LogOut className="h-4 w-4" aria-hidden /> Sign out
      </button>
    );
  const [busy, setBusy] = useState<string | null>(null);
  const [days, setDays] = useState(7);
  // The fresh link is shown once: only its hash is stored.
  const [fresh, setFresh] = useState<{ appId: string; url: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const nameOf = (id: string) => apps.find((a) => a.id === id)?.name ?? id;

  async function createLink(appId: string) {
    setBusy(appId);
    try {
      const res = await fetch("/api/hotel/apps/links", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ slug, appId, days }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toastError("Could not create the link", data.error ?? "Try again.");
        return;
      }
      setFresh({ appId, url: data.url });
      setCopied(false);
      setLinks((l) => [data.link, ...l]);
      toastSuccess("Install link ready", `Works for ${days} day${days === 1 ? "" : "s"} until you revoke it.`);
    } finally {
      setBusy(null);
    }
  }

  async function revoke(id: string) {
    setBusy(id);
    try {
      const res = await fetch("/api/hotel/apps/links", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ slug, id }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toastError("Could not revoke", data.error ?? "Try again.");
        return;
      }
      setLinks((l) => l.map((r) => (r.id === id ? { ...r, revoked_at: new Date().toISOString(), status: "revoked" } : r)));
      toastSuccess("Link revoked", "It no longer works.");
    } finally {
      setBusy(null);
    }
  }

  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      toastError("Could not copy", "Select the link and copy it by hand.");
    }
  }

  return (
    <div className="space-y-8">
      {migrationMissing ? (
        <p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          Install links need a database update that has not been run yet. Installing on this device works; sending links does not until it is.
        </p>
      ) : null}

      <p className="rounded-xl bg-slate-50 p-4 text-sm text-slate-700">
        <b>Shared computers:</b> if you install an app on a front-desk PC while signed in as admin, sign out afterwards so the next person does not open the app as you. For staff phones, send a link instead: they install it on their own device and sign in as themselves.
      </p>

      <p className="text-sm text-slate-700">
        Step-by-step help for Android, iPhone, Windows and Mac, and the front-desk computer setup:{" "}
        <a href={`/hms/${slug}/notifications/app-guide`} className="font-semibold text-blue-700 underline">
          Install guide
        </a>
        .
      </p>

      <label className="flex items-center gap-2 text-sm text-slate-800">
        Links work for
        <select value={days} onChange={(e) => setDays(Number(e.target.value))} className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm">
          {[1, 3, 7, 14, 30].map((d) => (
            <option key={d} value={d}>
              {d} day{d === 1 ? "" : "s"}
            </option>
          ))}
        </select>
      </label>

      <ul className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
        {apps.map((app) => (
          <li key={app.id} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex items-center gap-3">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={app.iconSrc} alt="" width={56} height={56} className="h-14 w-14 rounded-xl" />
              <div>
                <h2 className="font-semibold text-slate-900">{app.name}</h2>
                <p className="text-xs text-slate-500">Shown as “{app.shortName}”</p>
              </div>
            </div>
            <p className="mt-3 text-sm text-slate-600">{app.description}</p>
            <div className="mt-4 flex flex-wrap gap-2">
              <a href={`/hms/${slug}/install/${app.id}`} target="_blank" rel="noopener" className={hmsButton.secondary}>
                <ExternalLink className="h-4 w-4" aria-hidden /> Install on this device
              </a>
              <button type="button" disabled={busy === app.id || migrationMissing} onClick={() => createLink(app.id)} className={hmsButton.primary}>
                {busy === app.id ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <QrIcon className="h-4 w-4" aria-hidden />} Send install link
              </button>
            </div>
            {fresh?.appId === app.id ? (
              <div className="mt-4 space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
                <div className="flex justify-center">
                  <QrCode value={fresh.url} label={`QR code to install ${app.name}`} />
                </div>
                <p className="text-xs text-slate-600">Scan with the phone camera, or copy the link. It is shown once, so send it now.</p>
                <input readOnly value={fresh.url} onFocus={(e) => e.currentTarget.select()} className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs" aria-label="Install link" />
                <button type="button" onClick={() => copy(fresh.url)} className={hmsButton.small}>
                  {copied ? <Check className="h-4 w-4" aria-hidden /> : <Copy className="h-4 w-4" aria-hidden />} {copied ? "Copied" : "Copy link"}
                </button>
              </div>
            ) : null}
          </li>
        ))}
      </ul>

      <section aria-labelledby="links-title" className="space-y-3">
        <h2 id="links-title" className="flex items-center gap-2 text-lg font-semibold text-slate-900">
          <Link2 className="h-5 w-5" aria-hidden /> Install links
        </h2>
        {links.length === 0 ? (
          <p className="text-sm text-slate-600">No links yet.</p>
        ) : (
          <>
          <ul className="space-y-3 md:hidden">
            {links.map((l) => (
              <li key={l.id} className="rounded-2xl border border-slate-200 bg-white p-4">
                <div className="flex items-start justify-between gap-3">
                  <p className="min-w-0 font-semibold text-slate-900">{nameOf(l.app_id)}</p>
                  <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium capitalize ${STATUS_STYLE[l.status]}`}>{l.status}</span>
                </div>
                <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
                  <dt className="text-slate-500">Created</dt>
                  <dd className="text-slate-800">
                    {fmt(l.created_at)}
                    {l.created_by_name ? ` · ${l.created_by_name}` : ""}
                  </dd>
                  <dt className="text-slate-500">Expires</dt>
                  <dd className="text-slate-800">{fmt(l.expires_at)}</dd>
                  <dt className="text-slate-500">Opened</dt>
                  <dd className="text-slate-800">{l.open_count}×</dd>
                </dl>
                {l.status === "active" ? (
                  <button type="button" disabled={busy === l.id} onClick={() => revoke(l.id)} className={`${hmsButton.danger} mt-3 w-full justify-center`}>
                    <Trash2 className="h-4 w-4" aria-hidden /> Revoke
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
          <div data-no-stack className="hidden overflow-x-auto rounded-2xl border border-slate-200 bg-white md:block">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-2">App</th>
                  <th className="px-4 py-2">Created</th>
                  <th className="px-4 py-2">Expires</th>
                  <th className="px-4 py-2">Opened</th>
                  <th className="px-4 py-2">Status</th>
                  <th className="px-4 py-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {links.map((l) => (
                  <tr key={l.id}>
                    <td className="px-4 py-2 font-medium text-slate-900">{nameOf(l.app_id)}</td>
                    <td className="px-4 py-2 text-slate-600">
                      {fmt(l.created_at)}
                      {l.created_by_name ? <span className="block text-xs">by {l.created_by_name}</span> : null}
                    </td>
                    <td className="px-4 py-2 text-slate-600">{fmt(l.expires_at)}</td>
                    <td className="px-4 py-2 text-slate-600">{l.open_count}×</td>
                    <td className="px-4 py-2">
                      <span className={`rounded-full px-2 py-0.5 text-xs font-medium capitalize ${STATUS_STYLE[l.status]}`}>{l.status}</span>
                    </td>
                    <td className="px-4 py-2 text-right">
                      {l.status === "active" ? (
                        <button type="button" disabled={busy === l.id} onClick={() => revoke(l.id)} className={hmsButton.danger}>
                          <Trash2 className="h-4 w-4" aria-hidden /> Revoke
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          </>
        )}
      </section>

      <section aria-labelledby="devices-title" className="space-y-3">
        <h2 id="devices-title" className="flex items-center gap-2 text-lg font-semibold text-slate-900">
          <Smartphone className="h-5 w-5" aria-hidden /> Devices
        </h2>
        <p className="text-sm text-slate-600">
          Phones and computers that have an app installed, and any device holding changes not synced yet. Sign out or remove a device to sign it out the next time it connects: changes it hasn&apos;t sent go to Needs attention first. To lock a person out everywhere, suspend their login in the team list.
        </p>
        {devicesMigrationMissing ? (
          <p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
            The Devices list needs a database update that has not been run yet (20261228100000_hms_pwa_devices.sql).
          </p>
        ) : null}
        {devices.length === 0 ? (
          <p className="text-sm text-slate-600">No devices yet. They appear here once someone installs an app.</p>
        ) : (
          <>
          <ul className="space-y-3 md:hidden">
            {devices.map((d) => (
              <li key={d.id} className={`rounded-2xl border bg-white p-4 ${d.stuck ? "border-red-300 bg-red-50" : "border-slate-200"}`}>
                <div className="flex items-start justify-between gap-3">
                  <p className="min-w-0 font-semibold text-slate-900">{nameOf(d.app_id)}</p>
                  <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${ACTIVITY_STYLE[d.activity]}`}>{ACTIVITY_LABEL[d.activity]}</span>
                </div>
                <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
                  <dt className="text-slate-500">Device</dt>
                  <dd className="text-slate-800">{d.device_label ?? d.platform ?? "Unknown"}</dd>
                  <dt className="text-slate-500">Last person</dt>
                  <dd className="text-slate-800">{d.last_user_name ?? "—"}</dd>
                  <dt className="text-slate-500">Last seen</dt>
                  <dd className="text-slate-800">{fmt(d.last_seen_at)}</dd>
                  <dt className="text-slate-500">Offline copy</dt>
                  <dd className="text-slate-800">
                    <OfflineCopy d={d} />
                  </dd>
                </dl>
                <div className="mt-3 flex flex-col gap-2">
                  {signOutButton(d, "w-full justify-center")}
                  <button type="button" disabled={busy === d.id} onClick={() => removeFromList(d.id)} className={`${hmsButton.danger} w-full justify-center`}>
                    <Trash2 className="h-4 w-4" aria-hidden /> Remove
                  </button>
                </div>
              </li>
            ))}
          </ul>
          <div data-no-stack className="hidden overflow-x-auto rounded-2xl border border-slate-200 bg-white md:block">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-2">App</th>
                  <th className="px-4 py-2">Device</th>
                  <th className="px-4 py-2">Last person</th>
                  <th className="px-4 py-2">Last seen</th>
                  <th className="px-4 py-2">Offline copy</th>
                  <th className="px-4 py-2">Status</th>
                  <th className="px-4 py-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {devices.map((d) => (
                  <tr key={d.id} className={d.stuck ? "bg-red-50" : undefined}>
                    <td className="px-4 py-2 font-medium text-slate-900">{nameOf(d.app_id)}</td>
                    <td className="px-4 py-2 text-slate-600">{d.device_label ?? d.platform ?? "Unknown"}</td>
                    <td className="px-4 py-2 text-slate-600">{d.last_user_name ?? "—"}</td>
                    <td className="px-4 py-2 text-slate-600">{fmt(d.last_seen_at)}</td>
                    <td className="px-4 py-2 text-slate-600">
                      <OfflineCopy d={d} />
                    </td>
                    <td className="px-4 py-2">
                      <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${ACTIVITY_STYLE[d.activity]}`}>{ACTIVITY_LABEL[d.activity]}</span>
                    </td>
                    <td className="px-4 py-2 text-right">
                      <div className="flex items-center justify-end gap-2">
                        {signOutButton(d)}
                        <button type="button" disabled={busy === d.id} onClick={() => removeFromList(d.id)} className={hmsButton.danger}>
                          <Trash2 className="h-4 w-4" aria-hidden /> Remove
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          </>
        )}
      </section>
    </div>
  );
}
