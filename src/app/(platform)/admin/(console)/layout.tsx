import type { Metadata } from "next";
import AdminShell from "@/components/admin/AdminShell";
import { requireStaffPage } from "@/lib/platform/staff";

export const metadata: Metadata = {
  title: { default: "XYVOO Staff", template: "%s · XYVOO Staff" },
  robots: { index: false, follow: false },
};

/**
 * The XYVOO staff console. Everything under /admin except /admin/login sits in this group.
 * Each page also calls requireStaffPage() itself, because this layout does not re-run when
 * moving between pages inside it.
 */
export default async function AdminConsoleLayout({ children }: { children: React.ReactNode }) {
  const staff = await requireStaffPage();
  return <AdminShell staff={{ email: staff.email, fullName: staff.fullName, role: staff.role }}>{children}</AdminShell>;
}
