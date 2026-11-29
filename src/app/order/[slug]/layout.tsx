import type { CSSProperties } from "react";
import type { Metadata, Viewport } from "next";
import "../../globals.css";
import { platformFontVariables } from "../../fonts";
import { loadOrderPageHotel } from "./_lib";

/*
 * Root layout for in-room ordering (<address>.getxyvoo.com/order/...). Its own root layout, so the
 * guest sees the hotel, not XYVOO: the hotel's name and logo and its website's colours. Phones first.
 */

type LayoutParams = { params: Promise<{ slug: string }> };

/** The hotel website templates' palette (public/template-previews/<template>/styles.css). */
const THEME = {
  "--ro-bg": "#FAF7F2",
  "--ro-surface": "#FFFFFF",
  "--ro-sand": "#F3ECE2",
  "--ro-line": "#E6DDD1",
  "--ro-field": "#8C7B69",
  "--ro-ink": "#2A241E",
  "--ro-muted": "#5E544A",
  "--ro-accent": "#7A4E2D",
  "--ro-accent-hover": "#5F3B20",
} as CSSProperties;

export async function generateMetadata({ params }: LayoutParams): Promise<Metadata> {
  const hotel = await loadOrderPageHotel((await params).slug);
  return {
    title: hotel ? `Room service | ${hotel.name}` : "Room service",
    robots: { index: false, follow: false },
    icons: hotel?.logoUrl ? { icon: hotel.logoUrl } : undefined,
  };
}

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#FAF7F2",
};

export default function OrderLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${platformFontVariables} antialiased font-sans`} style={THEME} suppressHydrationWarning>
      <body className="min-h-dvh bg-[var(--ro-bg)] text-[var(--ro-ink)]" suppressHydrationWarning>
        {children}
      </body>
    </html>
  );
}
