// Day-key arithmetic for the specs — civil math on the UTC carrier, the app's
// own trick (worker/core/day.ts, src/period.ts): a `YYYY-MM-DD` key never
// meets a zone here, so "yesterday" is yesterday whatever the runner's clock.

/** A `YYYY-MM-DD` key moved by whole days. */
export const shiftDay = (day: string, days: number): string =>
  new Date(Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10) + days))
    .toISOString()
    .slice(0, 10);

/** `YYYY-MM-DD` → `YYYY/MM/DD`, the spelling the cards and chips use. */
export const slashed = (day: string): string => day.replaceAll("-", "/");

/** A 年表 row's 時代 in words for the days it spans: 「2026/08 〜 2026/09」, one month named once. */
export const eraOf = (first: string, last: string): string => {
  const a = slashed(first).slice(0, 7);
  const b = slashed(last).slice(0, 7);
  return a === b ? a : `${a} 〜 ${b}`;
};

/**
 * The day in a card's 「M/D に積む」: the one the 苔片 was written on, with its
 * year — 「2027/1/1」 — when the last day the 苔片 is on falls in another.
 */
export const postedOn = (written: string, last: string): string => {
  const day = `${+written.slice(5, 7)}/${+written.slice(8, 10)}`;
  return written.slice(0, 4) === last.slice(0, 4) ? day : `${written.slice(0, 4)}/${day}`;
};
