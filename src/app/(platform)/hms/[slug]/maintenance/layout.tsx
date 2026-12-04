import { redirect } from "next/navigation";
import { getHmsAccessContext, hasSectionAccess } from "@/lib/hms/access";

/**
 * The Maintenance section check, done once here above the section's loading screen. Each page also wraps itself in
 * HMSLayout, but that runs after the page has loaded its data and started streaming, so a login without Maintenance was
 * sent away from inside the stream (served as an error). Here it is turned away before anything is sent.
 */
export default async function MaintenanceAreaLayout({ children, params }: { children: React.ReactNode; params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const access = await getHmsAccessContext(slug);
  if (!access.userId || access.notMember || !hasSectionAccess(access, "maintenance")) redirect(access.homePath);
  return <>{children}</>;
}
