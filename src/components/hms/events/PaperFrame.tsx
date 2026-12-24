"use client";

/** An A4 page with Print and Close buttons that never print. */
export function PaperFrame({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-slate-100 py-6 print:bg-white print:py-0">
      <style>{`
        @page { size: A4; margin: 14mm; }
        @media print { html, body { background: #fff !important; } }
      `}</style>
      <div className="mx-auto mb-4 flex justify-center gap-2 print:hidden">
        <button type="button" onClick={() => window.print()} className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500">Print</button>
        <button type="button" onClick={() => window.close()} className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500">Close</button>
      </div>
      <article className="mx-auto max-w-[210mm] bg-white p-10 text-slate-900 shadow-sm print:max-w-none print:p-0 print:shadow-none">{children}</article>
    </div>
  );
}
