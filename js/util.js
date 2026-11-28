// Date helpers, formatting and the smart "quick add" parser.
export const pad = (n) => String(n).padStart(2, "0");
export const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const today = () => ymd(new Date());
export const parseYmd = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
export const addDays = (s, n) => { const d = parseYmd(s); d.setDate(d.getDate() + n); return ymd(d); };
export const addMonths = (s, n) => {
  const d = parseYmd(s); const day = d.getDate();
  d.setDate(1); d.setMonth(d.getMonth() + n);
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  d.setDate(Math.min(day, last)); return ymd(d);
};
export const isoToYmd = (iso) => (iso ? ymd(new Date(iso)) : null);

export const REPEATS = {
  none: "Never",
  daily: "Every Day",
  weekdays: "Weekdays",
  weekly: "Every Week",
  monthly: "Every Month",
};

function step(s, repeat) {
  switch (repeat) {
    case "daily": return addDays(s, 1);
    case "weekly": return addDays(s, 7);
    case "monthly": return addMonths(s, 1);
    case "weekdays": {
      let n = addDays(s, 1);
      while ([0, 6].includes(parseYmd(n).getDay())) n = addDays(n, 1);
      return n;
    }
    default: return null;
  }
}
// Next due date after completing a repeating task (always in the future).
export function nextOccurrence(task) {
  const t = today();
  let n = step(task.due_date || t, task.repeat);
  if (!n) return null;
  let guard = 0;
  while (n <= t && guard++ < 1000) n = step(n, task.repeat);
  return n;
}

export function remindAt(task) {
  if (!task.due_date || !task.due_time) return null;
  const d = new Date(`${task.due_date}T${task.due_time}:00`);
  return isNaN(d) ? null : d.toISOString();
}

const WD = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export function fmtDate(s, { long = false } = {}) {
  if (!s) return "";
  const t = today();
  if (s === t) return "Today";
  if (s === addDays(t, 1)) return "Tomorrow";
  if (s === addDays(t, -1)) return "Yesterday";
  const d = parseYmd(s);
  if (s > t && s <= addDays(t, 6)) return WD[d.getDay()];
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString(undefined, {
    weekday: long ? "long" : "short", month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }),
  });
}
export function fmtTime(hm) {
  if (!hm) return "";
  const [h, m] = hm.split(":").map(Number);
  const d = new Date(); d.setHours(h, m, 0, 0);
  return d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}
export function longToday() {
  return new Date().toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
}
export function greeting() {
  const h = new Date().getHours();
  if (h < 5) return "Good night";
  if (h < 12) return "Good morning";
  if (h < 17) return "Good afternoon";
  return "Good evening";
}

export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// ---- Smart quick-add parser (English + Roman Urdu) ----
// "Call mom tomorrow 7pm !!", "kal subah 11 bjy doctor", "dawai 30 min baad", "gym roz shaam 6 baje"
const RX = (src) => new RegExp(`(?:^|\\s)(?:${src})(?=[\\s,.;!?]|$)`, "i");
const WEEKDAYS = [
  ["sun(?:day)?|itwa+r|itva+r", 0], ["mon(?:day)?|pir|somwa+r", 1], ["tue(?:s|sday)?|mangal", 2],
  ["wed(?:nesday)?|budh(?:wa+r)?", 3], ["thu(?:r|rs|rsday)?|jume?ra+t|jumai?ra+t", 4],
  ["fri(?:day)?|jum+a+h?", 5], ["sat(?:urday)?|sanichar", 6],
];
const PARTS = {
  morning: "subah|subha|subh|sobah|sawere|savere|morning",
  noon: "dopahar|dopehar|dupahar|dupehar|dophar|afternoon",
  evening: "shaam|sham|evening",
  night: "raat|rat|night",
};
const BAJE = "baje|bajay|bajey|bajy|baji|bje|bjy|bjay|bj|o'?\\s?clock|oclock";
const UNITS = "minutes|minute|mins|min|mint|mnt|hours|hour|hrs|hr|ghante|ghanta|ghanty|ghantay|ghantey";

export function parseQuick(input, { baseDate = null, now = new Date() } = {}) {
  let text = " " + input + " ";
  const out = {};
  const take = (src, fn) => {
    const m = text.match(RX(src));
    if (!m) return false;
    fn(m); text = text.replace(m[0], " ");
    return true;
  };
  const t = ymd(now);

  // Repeats
  take("every\\s?day|everyday|daily|har\\s+roz|har\\s+din|rozana|rozaana|roz", () => (out.repeat = "daily"));
  take("every\\s+weekday|weekdays", () => (out.repeat = "weekdays"));
  take("every\\s+week|weekly|har\\s+haft[aey]+|har\\s+hafty", () => (out.repeat = "weekly"));
  take("every\\s+month|monthly|har\\s+mahin[aey]+|har\\s+mahiny", () => (out.repeat = "monthly"));

  // "in 10 min", "30 min baad", "2 ghante baad"
  take(`in\\s+(\\d{1,3})\\s*(${UNITS})|(\\d{1,3})\\s*(${UNITS})\\s+(?:baad|bad|later|mein|men|main|me)`, (m) => {
    const n = Number(m[1] || m[3]);
    const hours = /^(h|g)/i.test(m[2] || m[4]);
    const d = new Date(now.getTime() + n * (hours ? 3600000 : 60000));
    out.due_date = ymd(d);
    out.due_time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    out._rel = true;
  });

  let part = null;
  if (!out._rel) {
    // Dates
    take("tonight|aa?j\\s+raa?t", () => { out.due_date = t; part = "night"; out._tonight = true; });
    take("today|aaj|aj", () => (out.due_date = t));
    take("day\\s+after\\s+tomorrow|parson|parso|parsun|parsoon|parsoo", () => (out.due_date = addDays(t, 2)));
    take("tomorrow|tmrw|tmr|kal|kl", () => (out.due_date = addDays(t, 1)));
    take("next\\s+week|agl[aey]+\\s+haft[aey]+|agly\\s+hafty", () => (out.due_date = addDays(t, 7)));
    for (const [names, want] of WEEKDAYS) {
      if (take(`(?:on\\s+)?(?:${names})(?:\\s+ko)?`, () => (out.due_date = addDays(t, (want - now.getDay() + 7) % 7)))) break;
    }

    // Part of day (only removed from the title when a time goes with it)
    let partMatch = null;
    for (const [k, src] of Object.entries(PARTS)) {
      const m = text.match(RX(`(?:${src})(?:\\s+(?:ko|k|ke|ky|kay|ki|me|mein))?`));
      if (m) { part ||= k; partMatch = m[0]; break; }
    }

    // Times
    let clock = null; // { h, mi, mer, fuzzy }
    const num = (s) => Number(s);
    take("(?:at\\s+|@\\s*)?(\\d{1,2})(?:[:.](\\d{2}))?\\s*([ap])\\.?\\s?m\\.?", (m) => {
      clock = { h: num(m[1]), mi: num(m[2] || 0), mer: m[3].toLowerCase() };
    }) ||
    take(`(?:(sa+r?d?h?[ae]+y?|sa+r[aey]+|sady|sadhy|sarhy|sawa+|swa|pa?o?u?ne?y?|paune|pony)\\s+)?(\\d{1,2})(?:[:.](\\d{2}))?\\s*(?:${BAJE})`, (m) => {
      let h = num(m[2]), mi = num(m[3] || 0);
      const f = (m[1] || "").toLowerCase();
      if (/^saw|^swa/.test(f)) mi = 15;
      else if (/^p/.test(f)) { mi = 45; h = h - 1 || 12; }
      else if (f) mi = 30;
      clock = { h, mi, fuzzy: true };
    }) ||
    take(`(dedh|dairh|derh|dhai|dhaai|dhae|dhaee)\\s*(?:${BAJE})`, (m) => {
      clock = { h: /^d(e|ai)/i.test(m[1]) ? 1 : 2, mi: 30, fuzzy: true };
    }) ||
    take("(?:at|@)\\s*(\\d{1,2})(?:[:.](\\d{2}))?", (m) => {
      clock = { h: num(m[1]), mi: num(m[2] || 0), fuzzy: !/^0/.test(m[1]) };
    }) ||
    take("(\\d{1,2}):(\\d{2})", (m) => {
      clock = { h: num(m[1]), mi: num(m[2]), fuzzy: !/^0/.test(m[1]) };
    });

    if (clock && clock.h <= 24 && clock.mi < 60) {
      if (partMatch) text = text.replace(partMatch, " ");
      const date = out.due_date || baseDate || t;
      let h = toHour24(clock, part);
      const at = (hh, dd) => new Date(`${dd}T${pad(hh)}:${pad(clock.mi)}:00`);
      let day = date;
      if (day === t && at(h, day) <= now) {
        // "11 bjy" said at 3 PM means 11 PM; otherwise a time that already passed means tomorrow
        if (clock.fuzzy && !part && h < 12 && at(h + 12, day) > now) h += 12;
        else if (!out.due_date) day = addDays(t, 1);
      }
      out.due_date = day;
      out.due_time = `${pad(h % 24)}:${pad(clock.mi)}`;
    }
  }

  // Priority: "!!!" or "urgent / zaroori"
  take("(!{1,3})", (m) => (out.priority = m[1].length));
  if (!out.priority) {
    const m = text.match(/(\S)(!{1,3})\s*$/);
    if (m) { out.priority = m[2].length; text = text.replace(/!{1,3}\s*$/, " "); }
  }
  take("urgent|zaroori|zaruri|zarori|zaroorii", () => (out.priority = 3));

  if (out._tonight && !out.due_time) out.due_time = "20:00";
  delete out._tonight; delete out._rel;
  if (out.repeat && !out.due_date) out.due_date = baseDate || t;
  out.title = text.replace(/\s+/g, " ").trim();
  out.found = Object.keys(out).some((k) => k !== "title");
  return out;
}

function toHour24({ h, mer, fuzzy }, part) {
  if (mer) return (h % 12) + (mer === "p" ? 12 : 0);
  if (h >= 13 || h === 0 || !fuzzy) return h;
  switch (part) {
    case "morning": return h % 12;
    case "noon": return h === 12 ? 12 : h <= 6 ? h + 12 : h;
    case "evening": return h === 12 ? 12 : h + 12;
    case "night": return h === 12 ? 0 : h >= 5 ? h + 12 : h;
  }
  if (h === 12) return 12;
  return h >= 7 ? h : h + 12; // 7–11 → morning, 1–6 → afternoon/evening
}

export function debounce(fn, ms) {
  let id; return (...a) => { clearTimeout(id); id = setTimeout(() => fn(...a), ms); };
}
export const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
export const isStandalone = () => window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
