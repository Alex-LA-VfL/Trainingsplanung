// Saison: Terminarten, Termin-Zeilen zerlegen, mehrtägige Einträge zusammenfassen

/** Vorgabe, falls die Excel kein Blatt „Terminarten“ hat. Reihenfolge zählt: erste passende Zeile gewinnt. */
export const DEFAULT_ARTEN = [
  { art: "Wettkampf", words: ["DM", "Deutsche"], icon: "DLV", visible: true, level: "Deutsche Meisterschaften" },
  { art: "Wettkampf", words: ["BW", "Baden-Württembergische"], icon: "BW-Flagge", visible: true, level: "Baden-Württembergische Meisterschaften" },
  { art: "Wettkampf", words: ["WM", "Württembergische", "WLV"], icon: "WLV", visible: true, level: "Württembergische Meisterschaften" },
  { art: "Wettkampf", words: ["SDM", "Süddeutsche"], icon: "Medaille", visible: true, level: "Süddeutsche Meisterschaften" },
  { art: "Wettkampf", words: ["Sindelfingen", "VfL", "Heimwettkampf"], icon: "VfL", visible: true, level: "Heimwettkampf" },
  { art: "Wettkampf", words: ["WK", "Wettkampf", "Meisterschaft", "Sportfest", "Werfertag"], icon: "Medaille", visible: true, level: "Wettkampf" },
  { art: "Trainingslager", words: ["Trainingslager", "TL"], icon: "Zelt", visible: true },
  { art: "Test", words: ["Test", "1RM", "Leistungsdiagnostik"], icon: "Hantel", visible: true },
  { art: "Lehrgang", words: ["Lehrgang"], icon: "Stern", visible: true },
  { art: "Kader", words: ["Kader"], icon: "Stern", visible: true },
  { art: "frei", words: ["frei"], icon: "Mond", visible: true },
  { art: "Merker", words: ["KJOM"], icon: "", visible: false },
];

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Art eines Termins nach Stichwort (ganzes Wort, Groß/klein egal) */
export function classify(title, arten = DEFAULT_ARTEN) {
  for (const a of arten) if (a.words.some((w) => new RegExp(`(^|[^\\p{L}\\d])${esc(w)}($|[^\\p{L}\\d])`, "iu").test(title))) return a;
  return { art: "Termin", icon: "Medaille", visible: true };
}

/** „BW Halle, Karlsruhe [Alena, Maja] https://ladv.de/…“ → {title, place, starters, url} */
export function parseTermin(text) {
  let t = String(text || "").trim();
  const url = (t.match(/https?:\/\/\S+/) || [])[0] || null; if (url) t = t.replace(url, " ");
  let starters = null; const m = t.match(/\[([^\]]+)\]/);
  if (m) { starters = m[1].split(/\s*,\s*/).map((x) => x.trim()).filter(Boolean); t = t.replace(m[0], " "); }
  t = t.replace(/\s+/g, " ").trim();
  const i = t.indexOf(",");
  const title = (i > 0 ? t.slice(0, i) : t).trim(), place = i > 0 ? t.slice(i + 1).trim() || null : null;
  return { title, place, starters, url };
}

/** Tage mit gleichem Text zu Zeiträumen zusammenfassen (Lücke bis maxGap Tage, z. B. Feiertage in den Ferien) */
export function mergeRuns(rows, maxGap = 1) {
  const out = [];
  for (const r of [...rows].sort((a, b) => a.key.localeCompare(b.key) || a.date.localeCompare(b.date))) {
    const l = out[out.length - 1];
    if (l && l.key === r.key && (new Date(r.date) - new Date(l.to)) / 864e5 <= maxGap) l.to = r.date;
    else out.push({ ...r, from: r.date, to: r.date });
  }
  return out.sort((a, b) => a.from.localeCompare(b.from));
}
