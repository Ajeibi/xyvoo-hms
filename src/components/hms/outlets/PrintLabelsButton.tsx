"use client";

import { Printer } from "lucide-react";
import { hmsButton } from "@/components/hms/hms-ui";

export function PrintLabelsButton() {
  return (
    <button type="button" className={hmsButton.primary} onClick={() => window.print()}>
      <Printer className="h-4 w-4" aria-hidden /> Print
    </button>
  );
}
