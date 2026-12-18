import { DateTime } from "luxon";

export const FORMULA_VERSION = "iron-1";
export const GRAMS_PER_LB = 453.59237;
export const MM_PER_MILE = 1609344;
export const toGrams = (load: number, units: string) => load * (units === "metric" ? 1000 : GRAMS_PER_LB);
export const fromGrams = (grams: number, units: string) => grams / (units === "metric" ? 1000 : GRAMS_PER_LB);
export const toMillimeters = (distance: number, units: string) => Math.round(distance * (units === "metric" ? 1000000 : MM_PER_MILE));
export const fromMillimeters = (distance: number, units: string) => distance / (units === "metric" ? 1000000 : MM_PER_MILE);
export const estMax = (load: number, reps: number) => reps === 1 ? load : reps >= 2 && reps <= 10 ? load * (1 + reps / 30) : null;
export const roundLoad = (max: number, fraction: number, increment = 5) => Math.floor(max * fraction / increment + 0.5) * increment;
export const intervalSeconds = (referenceSeconds: number, referenceMeters: number, targetMeters: number, fraction: number) => targetMeters * referenceSeconds / (referenceMeters * fraction);
export const goalProgress = (baseline: number | null, current: number | null, target: number) =>
  baseline === null || current === null || baseline === target ? null : Math.max(0, Math.min(1, (current - baseline) / (target - baseline)));
export const competitionRanks = (values: number[]) => values.map((value) => 1 + values.filter((other) => other > value).length);
export function weekBounds(instant: string, zone: string) {
  const start = DateTime.fromISO(instant, { zone }).startOf("week");
  return { start: start.toUTC().toISO()!, end: start.plus({ weeks: 1 }).toUTC().toISO()!, date: start.toISODate()! };
}
export function datesForPlan(start: string, weeks: number, weekdays: number[]) {
  const first = DateTime.fromISO(start, { zone: "UTC" });
  return Array.from({ length: weeks * 7 }, (_, i) => first.plus({ days: i }))
    .filter((date) => weekdays.includes(date.weekday)).map((date) => date.toISODate()!);
}
export function formatTime(seconds: number) {
  const rounded = Math.round(seconds);
  return `${Math.floor(rounded / 60)}:${String(rounded % 60).padStart(2,"0")}`;
}
export const localDate = (zone: string, instant = new Date().toISOString()) => DateTime.fromISO(instant,{zone}).toISODate()!;
