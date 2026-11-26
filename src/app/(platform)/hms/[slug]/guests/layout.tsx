import { ReceptionOfflineArea } from "@/components/hms/frontdesk/ReceptionOfflineArea";

/**
 * Reception works offline for look-ups and request logging only (PWA plan, section 7). While the connection is down
 * every control on these screens is switched off with the reason, and the Offline desk takes over. Online this adds nothing
 * but a quiet refresh of the saved copy.
 */
export default async function ReceptionAreaLayout({ children, params }: { children: React.ReactNode; params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return <ReceptionOfflineArea slug={slug}>{children}</ReceptionOfflineArea>;
}
