export const workTimezone = "Asia/Shanghai";
const shanghai = new Intl.DateTimeFormat("en-CA", {
  timeZone: workTimezone,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function todayInShanghai(now = new Date()): string {
  const parts = shanghai.formatToParts(now);
  const value = (part: Intl.DateTimeFormatPartTypes) =>
    parts.find(({ type }) => type === part)?.value;
  return `${value("year")}-${value("month")}-${value("day")}`;
}

export function addDays(day: string, count: number): string {
  const date = new Date(day + "T00:00:00Z");
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().split("T")[0];
}

export function mondayOf(day: string): string {
  const dayNumber = new Date(day + "T00:00:00Z").getUTCDay();
  return addDays(day, -(dayNumber + 6) % 7);
}
