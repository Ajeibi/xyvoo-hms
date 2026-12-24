import type { CSSProperties } from "react";
import type { Metadata, Viewport } from "next";
import "../../globals.css";
import { platformFontVariables } from "../../fonts";
import { loadHallsPage } from "./_lib";

/*
 * Root layout for the halls page on a hotel's own website (<address>.getxyvoo.com/halls). Its own
 * root layout, like room ordering, so the visitor sees the hotel and its website's colours.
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
  const hotel = await loadHallsPage((await params).slug);
  return {
    title: hotel ? `Halls and events | ${hotel.name}` : "Halls and events",
    description: hotel ? `Halls for weddings, meetings and parties at ${hotel.name}. Check a date and ask for a quote.` : undefined,
    icons: hotel?.logoUrl ? { icon: hotel.logoUrl } : undefined,
  };
}

export const viewport: Viewport = { width: "device-width", initialScale: 1, viewportFit: "cover", themeColor: "#FAF7F2" };

export default function HallsLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${platformFontVariables} antialiased font-sans`} style={THEME} suppressHydrationWarning>
      <body className="min-h-dvh bg-[var(--ro-bg)] text-[var(--ro-ink)]" suppressHydrationWarning>
        {children}
      </body>
    </html>
  );
}
