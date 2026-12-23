// Pricing hidden for now: /pricing answers 404. To bring it back, delete the live code here and
// uncomment the block below, then search the project for "Pricing hidden for now".
import { notFound } from "next/navigation";

export default function PricingPage() {
  notFound();
}

// "use client";
//
// import { HomePricingSection } from "@/components/website/HomePricingSection";
// import { HomePricingFaqSection } from "@/components/website/HomePricingFaqSection";
//
// export default function PricingPage() {
//   return (
//     <>
//       <HomePricingSection standalonePage defaultTab="hms" animateHmsCycles />
//       <HomePricingFaqSection />
//     </>
//   );
// }
