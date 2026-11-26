import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getSignedInStaff } from "@/lib/platform/staff";
import StaffLoginForm from "./StaffLoginForm";

export const metadata: Metadata = {
  title: "Staff sign in",
  robots: { index: false, follow: false },
};

const NOTICES: Record<string, string> = {
  "use-staff-sign-in": "That is a XYVOO staff account. Staff sign in here, not on the hotel sign-in page.",
};

/** XYVOO staff sign-in. Outside the (console) group so its guard doesn't send it back to itself. */
export default async function StaffLoginPage({ searchParams }: { searchParams: Promise<{ notice?: string }> }) {
  if (await getSignedInStaff()) redirect("/admin");
  const { notice } = await searchParams;
  return <StaffLoginForm notice={notice ? NOTICES[notice] : undefined} />;
}
