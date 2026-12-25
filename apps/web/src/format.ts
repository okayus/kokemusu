const dateFmt = new Intl.DateTimeFormat("ja-JP", { dateStyle: "medium", timeStyle: "short" });

/** A moment as the cards and the settings show it. */
export const fmtDate = (ms: number | null) => (ms === null ? "—" : dateFmt.format(new Date(ms)));
