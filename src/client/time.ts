/** Find the next date boundary in the configured zone, including 23/25-hour DST days. */
export function nextLocalDay(now: number, timeZone: string): number {
  const formatter = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const today = formatter.format(now);
  let low = Math.floor(now), high = low + 36 * 60 * 60 * 1000;
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (formatter.format(middle) === today) low = middle; else high = middle;
  }
  return high;
}
