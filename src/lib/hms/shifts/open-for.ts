/** How long a shift has been open, in words: "45 min", "6 h 20 min", "157 days". */
export function openFor(startedAt: string, now = Date.now()): string {
  const mins = Math.max(0, Math.round((now - Date.parse(startedAt)) / 60_000));
  if (mins < 60) return `${mins} min`;
  if (mins < 48 * 60) return `${Math.floor(mins / 60)} h ${mins % 60} min`;
  return `${Math.floor(mins / 1440)} days`;
}

/** Open longer than the hotel's limit. Duty shifts end by themselves then; a drawer or till stays open until it is counted. */
export function openTooLong(startedAt: string, limitHours: number, now = Date.now()): boolean {
  return now - Date.parse(startedAt) > limitHours * 3_600_000;
}
