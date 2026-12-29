// 行程匯出 .ics（純文字組裝）。時間用「當地時間」（不帶時區），在目的地看到的就是行程上寫的時間。
const esc = (v) => String(v ?? "").replace(/\\/g, "\\\\").replace(/([;,])/g, "\\$1").replace(/\r?\n/g, "\\n");

export function buildIcs(days) {
  const stamp = new Date().toISOString().replace(/[-:]|\.\d{3}/g, "");
  const out = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//trip-planner//TW"];
  for (const day of days) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day.date || "")) continue;
    const date = day.date.replace(/-/g, "");
    for (const spot of day.spots || []) {
      const time = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(spot.time || "");
      out.push("BEGIN:VEVENT", `UID:${day.id}-${spot.id}@trip-planner`, `DTSTAMP:${stamp}`,
        ...(time ? [`DTSTART:${date}T${time[1]}${time[2]}00`, "DURATION:PT1H"] : [`DTSTART;VALUE=DATE:${date}`]),
        `SUMMARY:${esc(spot.title)}`,
        `LOCATION:${esc([spot.placeName, spot.placeAddress].filter(Boolean).join(" "))}`,
        "END:VEVENT");
    }
  }
  return { count: out.filter((l) => l === "BEGIN:VEVENT").length, text: out.concat("END:VCALENDAR", "").join("\r\n") };
}
