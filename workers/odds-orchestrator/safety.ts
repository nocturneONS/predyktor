export function isWritesEnabled(value?: string): boolean {
  return value === "true";
}

/** Wspólna partia kursów dla wszystkich dyscyplin: co 2 godziny, w nieparzyste godziny czasu warszawskiego (01:23, 03:23 … 23:23). */
export const RUN_MINUTE = 23;
export const RUN_HOURS = [1, 3, 5, 7, 9, 11, 13, 15, 17, 19, 21, 23];
export const isRunSlot = (hour: number, minute: number): boolean => minute === RUN_MINUTE && RUN_HOURS.includes(hour);
