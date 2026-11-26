import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: "Get XYVOO HMS for your hotel",
  description: "Our team sets up your hotel's XYVOO HMS account for you. Get in touch to get started.",
  alternates: { canonical: "/register" },
};

export default function RegisterLayout({ children }: { children: ReactNode }) {
  return children;
}
