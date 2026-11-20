"use client";

import { useMemo } from "react";
import qrcode from "qrcode-generator";

/** A QR code drawn as an SVG in the browser: the link never leaves the page. */
export function QrCode({ value, size = 176, label }: { value: string; size?: number; label: string }) {
  const { path, count } = useMemo(() => {
    const qr = qrcode(0, "M");
    qr.addData(value);
    qr.make();
    const n = qr.getModuleCount();
    let d = "";
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c} ${r}h1v1h-1z`;
    }
    return { path: d, count: n };
  }, [value]);
  const quiet = 4;
  return (
    <svg role="img" aria-label={label} width={size} height={size} viewBox={`${-quiet} ${-quiet} ${count + quiet * 2} ${count + quiet * 2}`} shapeRendering="crispEdges" className="rounded-lg bg-white">
      <path d={path} fill="#000" />
    </svg>
  );
}
