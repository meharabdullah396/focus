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

// ---- Smart quick-add parser: "Call mom tomorrow 7pm !!" ----
const WDS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
export function parseQuick(input) {
  let text = " " + input + " ";
  const out = {};
  const take = (re, fn) => {
    const m = text.match(re);
    if (m) { fn(m); text = text.replace(m[0], " "); return true; }
    return false;
  };
  const t = today();
  take(/\s(every\s?day|everyday|daily|har\s+roz|roz)\s/i, () => (out.repeat = "daily"));
  take(/\s(every\s+weekday|weekdays)\s/i, () => (out.repeat = "weekdays"));
  take(/\s(every\s+week|weekly)\s/i, () => (out.repeat = "weekly"));
  take(/\s(every\s+month|monthly)\s/i, () => (out.repeat = "monthly"));
  take(/\s(tonight)\s/i, () => { out.due_date = t; out._tonight = true; });
  take(/\s(today|aaj)\s/i, () => (out.due_date = t));
  take(/\s(tomorrow|tmrw|tmr|kal)\s/i, () => (out.due_date = addDays(t, 1)));
  take(/\s(next\s+week)\s/i, () => (out.due_date = addDays(t, 7)));
  take(/\s(?:on\s+)?(sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat)(?:day|nesday|rsday|urday)?\s/i, (m) => {
    const want = WDS.indexOf(m[1].slice(0, 3).toLowerCase());
    const cur = new Date().getDay();
    out.due_date = addDays(t, (want - cur + 7) % 7);
  });
  take(/\s(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s?(am|pm)\s/i, (m) => {
    let h = Number(m[1]) % 12; if (m[3].toLowerCase() === "pm") h += 12;
    out.due_time = `${pad(h)}:${m[2] || "00"}`;
  }) || take(/\sat\s+(\d{1,2}):(\d{2})\s/i, (m) => {
    if (Number(m[1]) < 24) out.due_time = `${pad(Number(m[1]))}:${m[2]}`;
  });
  take(/\s(!{1,3})\s/, (m) => (out.priority = m[1].length));
  if (out._tonight && !out.due_time) out.due_time = "20:00";
  delete out._tonight;
  if (out.due_time && !out.due_date) out.due_date = t;
  if (out.repeat && !out.due_date) out.due_date = t;
  out.title = text.replace(/\s+/g, " ").trim();
  out.found = Object.keys(out).some((k) => k !== "title");
  return out;
}

export function debounce(fn, ms) {
  let id; return (...a) => { clearTimeout(id); id = setTimeout(() => fn(...a), ms); };
}
export const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
export const isStandalone = () => window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
