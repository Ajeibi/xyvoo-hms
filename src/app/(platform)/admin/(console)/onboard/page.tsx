import type { Metadata } from "next";
import { requireStaffPage } from "@/lib/platform/staff";
import StaffOnboardFlow from "./StaffOnboardFlow";

export const metadata: Metadata = {
  title: "Onboard Hotel",
};

export default async function OnboardPage() {
  await requireStaffPage("onboarding");
  return <StaffOnboardFlow />;
}
