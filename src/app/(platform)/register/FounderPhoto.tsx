"use client";

import Image from "next/image";

/** Small round photo that shows a large popup version on hover or keyboard focus. */
export default function FounderPhoto({ src, alt }: { src: string; alt: string }) {
  return (
    <span className="group relative inline-block shrink-0" tabIndex={0} aria-label={`${alt} — enlarge photo`}>
      <span className="relative block size-14 cursor-zoom-in overflow-hidden rounded-full shadow-md ring-2 ring-white">
        <Image src={src} alt={alt} fill sizes="56px" className="object-cover object-top" />
      </span>
      <span
        aria-hidden
        className="pointer-events-none invisible absolute bottom-full left-0 z-50 mb-3 block size-64 origin-bottom-left scale-75 overflow-hidden rounded-2xl opacity-0 shadow-2xl ring-4 ring-white transition duration-200 group-hover:visible group-hover:scale-100 group-hover:opacity-100 group-focus:visible group-focus:scale-100 group-focus:opacity-100 sm:size-72"
      >
        <Image src={src} alt="" fill sizes="288px" className="object-cover object-top" />
      </span>
    </span>
  );
}
