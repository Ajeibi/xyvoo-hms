"use client";

import { createContext, useContext, type ReactNode } from "react";
import { DEFAULT_FB_TIME_ZONE } from "@/lib/hms/fb-price-rules";

/*
 * The hotel's time zone for client screens, so a real moment (a payment, a check-in, an order) shows at the hotel's
 * clock on the server and in the browser alike. Booked arrival and departure times are not moments: they are kept as
 * the hotel's clock time already and stay shown in UTC.
 */
const HotelTimeZoneContext = createContext(DEFAULT_FB_TIME_ZONE);

export function HotelTimeZoneProvider({ timeZone, children }: { timeZone: string; children: ReactNode }) {
  return <HotelTimeZoneContext.Provider value={timeZone}>{children}</HotelTimeZoneContext.Provider>;
}

export const useHotelTimeZone = () => useContext(HotelTimeZoneContext);
