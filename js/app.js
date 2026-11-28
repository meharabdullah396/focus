import * as S from "./store.js";
import { icon, GOOGLE_G } from "./icons.js";
import {
  today, addDays, fmtDate, fmtTime, longToday, greeting, esc, parseQuick, REPEATS,
  isoToYmd, isIOS, isStandalone,
} from "./util.js";

const $view = document.getElementById("view");
const $bar = document.getElementById("bottom-bar");
const $sheets = document.getElementById("sheets");
const $toast = document.getElementById("toast");

const SMART = {
  today: { name: "Today", icon: "calToday", color: "var(--c-blue)" },
  upcoming: { name: "Upcoming", icon: "calendar", color: "var(--c-red)" },
  all: { name: "All", icon: "inbox", color: "var(--c-gray)" },
  priority: { name: "Priority", icon: "flag", color: "var(--c-orange)" },
  completed: { name: "Completed", icon: "checkCircle", color: "var(--c-gray)" },
};
const cvar = (c) => `var(--c-${c || "blue"})`;
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;

// ---------------- Routing ----------------
let route = history.state?.route || { name: "home" };
let depth = history.state?.depth || 0;
let animDir = null;
let searchQ = "";
const showDone = {};
history.replaceState({ route, depth }, "");

const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const EASE_IOS = "cubic-bezier(.32,.72,0,1)";
const scrollPos = {};
const stack = { [depth]: route }; // route at each history depth (to draw the page behind)
let edgeBack = false;

// Page change, iOS style: the old page is copied onto a "ghost" layer and the two slide together.
let navAnim = null;
function makeGhost(html, scrollY, cls) {
  const g = document.createElement("div");
  g.className = `ghost ${cls}`;
  g.setAttribute("aria-hidden", "true");
  g.innerHTML = `<div class="view-clone" style="transform:translateY(${-scrollY}px)">${html}</div>`;
  document.body.insertBefore(g, $bar);
  return g;
}
// A plain dark layer for the "dimmed page behind" look. (CSS filters on the whole page
// make iPhone Safari draw nothing — that was the black screen.)
function makeShade(z) {
  const s = document.createElement("div");
  s.className = "shade"; s.style.zIndex = z;
  document.body.insertBefore(s, $bar);
  return s;
}
function clearNav() {
  if (navAnim) { navAnim.anims.forEach((a) => a.cancel()); navAnim.ghost.remove(); navAnim.shade.remove(); navAnim = null; }
  $view.classList.remove("nav-front");
  $view.style.transform = ""; $view.style.transition = "";
}
function transition(dir, update, { sync = false } = {}) {
  if (edgeBack) { edgeBack = false; update(); endEdgeGhost(); return; }
  clearNav();
  if (sync || reduced.matches) { animDir = sync ? "fade" : null; update(); return; }
  const oldHTML = $view.innerHTML, oldY = window.scrollY;
  update();
  const w = window.innerWidth;
  const fwd = dir === "fwd";
  const ghost = makeGhost(oldHTML, oldY, fwd ? "under" : "over");
  const shade = makeShade(fwd ? 2 : 11);
  const opts = { duration: fwd ? 440 : 400, easing: EASE_IOS, fill: "both" };
  let anims;
  if (fwd) {
    // new page slides in from the right over the old one
    $view.classList.add("nav-front");
    anims = [
      $view.animate([{ transform: `translateX(${w}px)` }, { transform: "translateX(0)" }], opts),
      ghost.animate([{ transform: "translateX(0)" }, { transform: `translateX(${-w * 0.28}px)` }], opts),
      shade.animate([{ opacity: 0 }, { opacity: 0.14 }], opts),
    ];
  } else {
    // old page (ghost) slides off to the right; the new page stays put underneath
    anims = [
      ghost.animate([{ transform: "translateX(0)" }, { transform: `translateX(${w}px)` }], opts),
      shade.animate([{ opacity: 0.14 }, { opacity: 0 }], opts),
    ];
  }
  const mine = { ghost, shade, anims };
  navAnim = mine;
  anims[0].finished.then(() => { if (navAnim === mine) clearNav(); }).catch(() => {});
}
function go(r, opts) {
  scrollPos[depth] = window.scrollY;
  depth += 1;
  stack[depth] = r;
  history.pushState({ route: r, depth }, "");
  route = r;
  transition("fwd", () => { render(); window.scrollTo(0, 0); }, opts);
}
function back() {
  if (depth > 0) { history.back(); return; }
  route = { name: "home" };
  history.replaceState({ route, depth: 0 }, "");
  transition("back", () => { render(); window.scrollTo(0, scrollPos[0] || 0); });
}
window.addEventListener("popstate", (e) => {
  const d = e.state?.depth || 0;
  const dir = d < depth ? "back" : "fwd";
  route = e.state?.route || { name: "home" };
  depth = d;
  stack[d] = route;
  closeAllSheets();
  transition(dir, () => { render(); window.scrollTo(0, dir === "back" ? scrollPos[d] || 0 : 0); });
});

// In-place updates: rows glide to their new spot, new rows fade in (FLIP).
function flip(update) {
  if (reduced.matches) { update(); return; }
  const first = new Map();
  $view.querySelectorAll("[data-k]").forEach((el) => first.set(el.dataset.k, el.getBoundingClientRect().top));
  update();
  if (!first.size) return;
  $view.querySelectorAll("[data-k]").forEach((el) => {
    const top = first.get(el.dataset.k);
    if (top === undefined) {
      el.animate([{ opacity: 0, transform: "translateY(-6px) scale(.985)" }, { opacity: 1, transform: "none" }], { duration: 340, easing: EASE_IOS });
      return;
    }
    const dy = top - el.getBoundingClientRect().top;
    if (Math.abs(dy) > 0.5) el.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }], { duration: 420, easing: EASE_IOS });
  });
}

// Light tap on iPhone (iOS 18 Safari gives haptics for switch inputs).
function haptic() {
  if (!isIOS()) return;
  try {
    const l = document.createElement("label");
    const i = document.createElement("input");
    i.type = "checkbox"; i.setAttribute("switch", "");
    l.style.display = "none"; l.append(i); document.body.append(l);
    l.click(); l.remove();
  } catch {}
}

// ---------------- Rendering ----------------
let busy = 0, pendingRender = false;
S.subscribe(() => {
  if (busy) { pendingRender = true; return; }
  softRender();
});
function softRender() {
  pendingRender = false;
  if (route.name === "search" && document.getElementById("results")) {
    flip(() => (document.getElementById("results").innerHTML = resultsHTML()));
  } else flip(render);
  refreshSheets.forEach((fn) => fn());
}
function release() { busy = Math.max(0, busy - 1); if (!busy && pendingRender) softRender(); }

function viewHTML(r) {
  if (r.name === "list" && !SMART[r.id] && !S.getList(r.id)) r = { name: "home" };
  if (r.name === "home") return homeHTML();
  if (r.name === "search") return searchHTML();
  return listHTML(r.id);
}
function render() {
  if (route.name === "list" && !SMART[route.id] && !S.getList(route.id)) route = { name: "home" };
  $view.innerHTML = viewHTML(route);
  if (animDir) {
    $view.classList.remove("view-enter", "view-back", "view-fade");
    void $view.offsetWidth;
    $view.classList.add({ fwd: "view-enter", back: "view-back", fade: "view-fade" }[animDir]);
    animDir = null;
  }
  renderBar();
  openRow = null;
  animateMeters();
}

// Progress ring and bar glide from their last value instead of jumping.
const meterFrom = {};
function animateMeters() {
  $view.querySelectorAll("[data-meter]").forEach((el) => {
    const k = el.dataset.meter, to = Number(el.dataset.to);
    const from = meterFrom[k] ?? 0;
    meterFrom[k] = to;
    if (from === to) return;
    const set = (v) => (k === "ring" ? el.style.setProperty("--p", v) : (el.style.width = `${v * 100}%`));
    set(from);
    requestAnimationFrame(() => requestAnimationFrame(() => set(to)));
  });
}

function renderBar() {
  if (route.name === "search") { $bar.innerHTML = ""; return; }
  const right = route.name === "home" ? `<button class="text-btn" data-act="new-list">Add List</button>` : "";
  $bar.innerHTML = `<div class="inner">
    <button class="new-btn" data-act="new-task"><span class="plus">${icon("plus")}</span>New Task</button>${right}</div>`;
}

function accountBtn() {
  const s = S.getSession();
  const st = S.syncState.status;
  if (s) {
    const m = s.user.user_metadata || {};
    const name = m.full_name || m.name || s.user.email || "?";
    const ini = name.split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("");
    return `<button class="icon-btn sync-dot" data-state="${st}" data-act="settings" aria-label="Account and settings"><span class="avatar">${esc(ini)}</span></button>`;
  }
  return `<button class="icon-btn" data-act="settings" aria-label="Settings">${icon("user")}</button>`;
}

function homeHTML() {
  const s = S.smart();
  const total = s.today.length + s.doneToday.length;
  const pct = total ? s.doneToday.length / total : 0;
  const big = total === 0 ? "Nothing due today" : s.today.length === 0 ? "All done for today" : `${plural(s.today.length, "task")} left today`;
  const small = total === 0 ? "Plan something, or enjoy the calm." : `${s.doneToday.length} of ${total} completed`;
  const tile = (id, n) => `<button class="tile" data-act="open" data-id="${id}" style="--tc:${SMART[id].color}">
      <span class="ic">${icon(SMART[id].icon)}</span><span class="num">${n}</span><span class="name">${SMART[id].name}</span></button>`;
  const open = S.openTasks();
  const ls = S.lists();
  const listRows = ls.map((l) => `<button class="cell" data-act="open" data-id="${l.id}" style="--lc:${cvar(l.color)}">
      <span class="lic">${icon("list")}</span><span class="grow">${esc(l.name)}</span>
      <span class="val">${open.filter((t) => t.list_id === l.id).length}</span><span class="chev">${icon("chevR", "sm")}</span></button>`).join("");
  return `
  <div class="topbar"><span class="spacer"></span>
    <button class="icon-btn" data-act="search" aria-label="Search">${icon("search")}</button>${accountBtn()}</div>
  <p class="eyebrow">${esc(longToday())}</p>
  <h1 class="large-title">${greeting()}</h1>
  <button class="hero" data-act="open" data-id="today">
    <span class="ring" style="--p:${pct}" data-meter="ring" data-to="${pct}"><svg viewBox="0 0 64 64" aria-hidden="true"><circle class="track" cx="32" cy="32" r="26"/><circle class="bar" cx="32" cy="32" r="26"/></svg>
      <span class="pct">${Math.round(pct * 100)}%</span></span>
    <span class="txt"><span class="big" style="display:block">${big}</span><span class="small" style="display:block">${small}</span></span>
    <span class="chev">${icon("chevR")}</span>
  </button>
  <div class="tiles">${tile("today", s.today.length)}${tile("upcoming", s.upcoming.length)}${tile("all", s.all.length)}${tile("priority", s.priority.length)}</div>
  <h2 class="section-title">My Lists</h2>
  <div class="group">${listRows || `<div class="empty-lists">No lists yet. Tap “Add List”.</div>`}</div>
  <div class="group" style="margin-top:12px">
    <button class="cell" data-act="open" data-id="completed" style="--lc:var(--c-gray)"><span class="lic">${icon("check")}</span>
      <span class="grow">Completed</span><span class="val">${s.completed.length}</span><span class="chev">${icon("chevR", "sm")}</span></button>
  </div>`;
}

function rowHTML(t, o = {}) {
  const l = S.getList(t.list_id);
  const cc = l ? cvar(l.color) : "var(--accent)";
  const T = today();
  const over = !t.completed && t.due_date && t.due_date < T;
  const meta = [];
  if (t.due_date && !o.hideDate && !(o.hideToday && t.due_date === T)) {
    const label = fmtDate(t.due_date) + (t.due_time ? `, ${fmtTime(t.due_time)}` : "");
    meta.push(`<span class="${over ? "over" : ""}">${esc(label)}</span>`);
  } else if (t.due_time) meta.push(`<span>${icon("clock", "xs")}${fmtTime(t.due_time)}</span>`);
  if (t.completed && t.completed_at && o.showDoneDate) meta.push(`<span>Done ${esc(fmtDate(isoToYmd(t.completed_at)))}</span>`);
  if (t.repeat && t.repeat !== "none") meta.push(`<span>${icon("repeat", "xs")}${REPEATS[t.repeat]}</span>`);
  const subs = t.subtasks || [];
  if (subs.length) meta.push(`<span>${icon("subtasks", "xs")}${subs.filter((s) => s.done).length}/${subs.length}</span>`);
  if (o.showList && l) meta.push(`<span style="--lc:${cc}"><i class="ldot"></i>${esc(l.name)}</span>`);
  const p = t.priority || 0;
  const pm = p ? `<span class="pm p${p}" aria-label="${["", "Low", "Medium", "High"][p]} priority">${"!".repeat(p)}</span>` : "";
  const note = t.notes ? `<span class="rnote">${esc(t.notes)}</span>` : "";
  return `<div class="swipe" data-id="${t.id}" data-k="t:${t.id}">
    <div class="act-left" aria-hidden="true"><span class="inner">${icon("check")}<span class="lbl">${t.completed ? "Undo" : "Done"}</span></span></div>
    <div class="act-right">${t.completed ? "" : `<button class="tmr" data-act="tomorrow" data-id="${t.id}">${icon("forward")}<span class="lbl">Tomorrow</span></button>`}
      <button class="del" data-act="delete" data-id="${t.id}">${icon("trash")}<span class="lbl">Delete</span></button></div>
    <div class="row ${t.completed ? "done" : ""} prio-${p}" style="--cc:${cc}">
      <button class="check" data-act="check" data-id="${t.id}" aria-label="${t.completed ? "Mark not done" : "Complete"}: ${esc(t.title)}"><span class="ring2">${icon("check")}</span></button>
      <button class="rbody" data-act="edit" data-id="${t.id}" style="text-align:left">
        <span class="rtitle" style="display:block">${pm}<span class="t">${esc(t.title)}</span></span>${note}
        ${meta.length ? `<span class="meta">${meta.join("")}</span>` : ""}
      </button>
    </div></div>`;
}

function groupHTML(label, tasks, o = {}) {
  if (!tasks.length) return "";
  const lab = label ? `<div class="group-label ${o.red ? "red" : ""}" data-k="g:${esc(label)}" ${o.lc ? `style="--lc:${o.lc}"` : ""}>${o.lc ? '<i class="dot"></i>' : ""}${esc(label)}<span class="count">${tasks.length}</span></div>` : `<div style="height:8px"></div>`;
  return `${lab}<div class="tasks">${tasks.map((t) => rowHTML(t, o)).join("")}</div>`;
}

function emptyHTML(title, text, ic = "checkCircle") {
  return `<div class="empty" data-k="empty:${esc(title)}"><div class="bubble">${icon(ic)}</div><h3>${title}</h3><p>${text}</p></div>`;
}

function listHTML(id) {
  const sm = SMART[id];
  const list = sm ? null : S.getList(id);
  const color = sm ? (id === "today" ? "var(--accent)" : sm.color) : cvar(list.color);
  const name = sm ? sm.name : list.name;
  const s = S.smart();
  const T = today();
  let right = "", eyebrow = "", body = "";

  if (id === "today") {
    eyebrow = longToday();
    const over = S.sortTasks(s.today.filter((t) => t.due_date < T));
    const now = S.sortTasks(s.today.filter((t) => t.due_date === T));
    body = groupHTML("Overdue", over, { red: true, showList: true }) +
      groupHTML(over.length ? "Today" : "", now, { showList: true, hideToday: true });
    if (!s.today.length) body = s.doneToday.length ? emptyHTML("All done!", "You finished everything due today. Nice work.", "sun") : emptyHTML("Nothing due today", "Tap “New Task” to plan your day.", "calToday");
    if (s.doneToday.length) body += doneToggle(id, s.doneToday, { showList: true, hideToday: true });
  } else if (id === "upcoming") {
    const byDay = {};
    S.sortTasks(s.upcoming).forEach((t) => (byDay[t.due_date] ||= []).push(t));
    body = Object.keys(byDay).sort().map((d) => groupHTML(fmtDate(d, { long: true }), byDay[d], { showList: true, hideDate: true })).join("") ||
      emptyHTML("Nothing upcoming", "Tasks with a future date show up here.", "calendar");
  } else if (id === "all") {
    body = S.lists().map((l) => groupHTML(l.name, S.sortTasks(s.all.filter((t) => t.list_id === l.id)), { lc: cvar(l.color) })).join("") ||
      emptyHTML("No tasks", "Everything you add shows up here.", "inbox");
    if (!s.all.length) body = emptyHTML("No open tasks", "Everything you add shows up here.", "inbox");
  } else if (id === "priority") {
    const arr = s.priority.slice().sort((a, b) => b.priority - a.priority || (a.due_date || "9").localeCompare(b.due_date || "9"));
    body = groupHTML("", arr, { showList: true }) || emptyHTML("No priority tasks", "Mark a task Medium or High priority to see it here.", "flag");
  } else if (id === "completed") {
    if (s.completed.length) right = `<button class="text-btn" data-act="clear-completed">Clear</button>`;
    const byDay = {};
    s.completed.slice().sort((a, b) => (b.completed_at || "").localeCompare(a.completed_at || ""))
      .forEach((t) => (byDay[isoToYmd(t.completed_at) || "Earlier"] ||= []).push(t));
    body = Object.keys(byDay).map((d) => groupHTML(d === "Earlier" ? d : fmtDate(d, { long: true }), byDay[d], { showList: true })).join("") ||
      emptyHTML("No completed tasks", "Finished tasks are kept here.", "checkCircle");
  } else {
    right = `<button class="text-btn" data-act="edit-list">Edit</button>`;
    const open = S.sortTasks(S.openTasks().filter((t) => t.list_id === id));
    const done = S.liveTasks().filter((t) => t.completed && t.list_id === id)
      .sort((a, b) => (b.completed_at || "").localeCompare(a.completed_at || ""));
    body = groupHTML("", open) || emptyHTML("No tasks", `Add your first task to ${esc(list.name)}.`, "list");
    if (done.length) body += doneToggle(id, done, {});
  }

  return `
  <div class="topbar">
    <button class="back-btn" data-act="back">${icon("chevL")}Lists</button><span class="spacer"></span>
    ${id !== "completed" ? `<button class="icon-btn" data-act="search" aria-label="Search">${icon("search")}</button>` : ""}${right}
  </div>
  ${eyebrow ? `<p class="eyebrow">${esc(eyebrow)}</p>` : ""}
  <h1 class="large-title" style="color:${color}">${esc(name)}</h1>
  ${id === "today" && (s.today.length + s.doneToday.length) ? progressLine(s) : ""}
  ${body}`;
}

function progressLine(s) {
  const total = s.today.length + s.doneToday.length;
  const pct = Math.round((s.doneToday.length / total) * 100);
  return `<div style="display:flex;align-items:center;gap:10px;margin:-6px 4px 4px;color:var(--label-2);font-size:15px">
    <span style="flex:1;height:6px;border-radius:3px;background:var(--fill);overflow:hidden"><span data-meter="bar" data-to="${pct / 100}" style="display:block;height:100%;width:${pct}%;background:var(--accent);border-radius:3px;transition:width .6s var(--ease-out)"></span></span>
    <span>${s.doneToday.length}/${total} done</span></div>`;
}

function doneToggle(id, done, o) {
  const open = showDone[id];
  return `<button class="show-more" data-act="toggle-done" data-k="more">${open ? "Hide" : "Show"} Completed (${done.length})</button>` +
    (open ? groupHTML("", done, o) : "");
}

// ---------------- Search ----------------
function searchHTML() {
  return `<div class="search-bar"><label class="search-field">${icon("search", "sm")}
      <input id="q" type="search" placeholder="Search tasks" value="${esc(searchQ)}" autocomplete="off" autocapitalize="off" enterkeyhint="search" aria-label="Search tasks"></label>
    <button class="text-btn" data-act="back">Cancel</button></div>
  <div id="results">${resultsHTML()}</div>`;
}
function resultsHTML() {
  const q = searchQ.trim().toLowerCase();
  if (!q) return emptyHTML("Search your tasks", "Find tasks by title, notes or subtasks.", "search");
  const hit = (t) => t.title.toLowerCase().includes(q) || (t.notes || "").toLowerCase().includes(q) ||
    (t.subtasks || []).some((s) => s.title.toLowerCase().includes(q));
  const all = S.liveTasks().filter(hit);
  const open = S.sortTasks(all.filter((t) => !t.completed));
  const done = all.filter((t) => t.completed);
  if (!all.length) return emptyHTML("No results", `Nothing matches “${esc(searchQ.trim())}”.`, "search");
  return groupHTML("Tasks", open, { showList: true }) + groupHTML("Completed", done, { showList: true });
}
$view.addEventListener("input", (e) => {
  if (e.target.id === "q") { searchQ = e.target.value; document.getElementById("results").innerHTML = resultsHTML(); }
});

// ---------------- Toast ----------------
let toastTimer;
function toast(msg, undo) {
  $toast.innerHTML = `<span>${esc(msg)}</span>${undo ? `<button type="button">Undo</button>` : ""}`;
  if (undo) $toast.querySelector("button").onclick = () => { undo(); hideToast(); };
  $toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, undo ? 5000 : 2600);
}
function hideToast() { $toast.classList.remove("show"); }

// ---------------- Actions ----------------
function collapse(wrap) {
  if (!wrap) return;
  wrap.style.height = wrap.offsetHeight + "px";
  requestAnimationFrame(() => { wrap.classList.add("collapsing"); wrap.style.height = "0px"; });
}

function onCheck(id, row) {
  const t = S.getTask(id); if (!t) return;
  if (t.completed) { S.uncompleteTask(id); toast("Marked as not done"); return; }
  busy++;
  haptic();
  row?.classList.add("completing");
  const wrap = row?.closest(".swipe");
  setTimeout(() => collapse(wrap), 420);
  setTimeout(() => {
    const repeating = t.repeat && t.repeat !== "none";
    const undo = S.completeTask(id);
    release();
    toast(repeating ? `Done · next ${fmtDate(t.due_date)}` : "Completed", undo);
  }, 760);
}

function doDelete(id, wrap) {
  busy++;
  haptic();
  collapse(wrap);
  setTimeout(() => { const undo = S.deleteTask(id); release(); toast("Task deleted", undo); }, 340);
}

function moveTomorrow(id, wrap) {
  const t = S.getTask(id); if (!t) return;
  const prev = t.due_date;
  busy++;
  if (route.id === "today") collapse(wrap); else closeSwipe(wrap);
  setTimeout(() => {
    S.updateTask(id, { due_date: addDays(today(), 1) });
    release();
    toast("Moved to Tomorrow", () => S.updateTask(id, { due_date: prev }));
  }, 300);
}

function newTaskDefaults() {
  if (route.name !== "list") return {};
  if (route.id === "today") return { due_date: today() };
  if (route.id === "upcoming") return { due_date: addDays(today(), 1) };
  if (route.id === "priority") return { priority: 3 };
  if (S.getList(route.id)) return { list_id: route.id };
  return {};
}

let suppressClickUntil = 0;
document.addEventListener("click", (e) => {
  if (Date.now() < suppressClickUntil && $view.contains(e.target)) { e.preventDefault(); e.stopPropagation(); return; }
  const el = e.target.closest("[data-act]");
  if (openRow && !(el && el.closest(".act-right"))) {
    if ($view.contains(e.target)) { closeSwipe(openRow); e.preventDefault(); return; }
  }
  if (!el || !($view.contains(el) || $bar.contains(el))) return;
  const { act, id } = el.dataset;
  switch (act) {
    case "open": go({ name: "list", id }); break;
    case "back": back(); break;
    case "search":
      go({ name: "search" }, { sync: true }); // sync so the keyboard can open in the same tap
      document.getElementById("q")?.focus();
      break;
    case "settings": openSettings(); break;
    case "check": onCheck(id, el.closest(".row")); break;
    case "edit": openTaskEditor(id); break;
    case "tomorrow": moveTomorrow(id, el.closest(".swipe")); break;
    case "delete": doDelete(id, el.closest(".swipe")); break;
    case "new-task": openTaskEditor(null, newTaskDefaults()); break;
    case "new-list": openListEditor(null); break;
    case "edit-list": openListEditor(route.id); break;
    case "toggle-done": showDone[route.id] = !showDone[route.id]; flip(render); break;
    case "clear-completed": {
      const undo = S.clearCompleted(); toast("Completed tasks cleared", undo); break;
    }
  }
});

// ---------------- Swipe gestures ----------------
let sw = null, openRow = null;
const actW = (wrap) => wrap.querySelector(".act-right").offsetWidth;
function closeSwipe(wrap) {
  if (!wrap) return;
  const row = wrap.querySelector(".row");
  row.style.transform = "translateX(0)";
  wrap.classList.remove("armed-del", "armed");
  setTimeout(() => { if (wrap !== openRow) delete wrap.dataset.dir; }, 300);
  if (openRow === wrap) openRow = null;
}
$view.addEventListener("pointerdown", (e) => {
  const row = e.target.closest(".row");
  if (!row || e.button > 0 || e.target.closest(".check")) return;
  if (e.clientX < EDGE && route.name !== "home") return; // edge swipe = go back
  const wrap = row.parentElement;
  if (openRow && openRow !== wrap) closeSwipe(openRow);
  sw = { wrap, row, id: wrap.dataset.id, x0: e.clientX, y0: e.clientY, base: wrap === openRow ? -actW(wrap) : 0, lock: null, x: 0, pid: e.pointerId };
});
$view.addEventListener("pointermove", (e) => {
  if (!sw || e.pointerId !== sw.pid) return;
  const dx = e.clientX - sw.x0, dy = e.clientY - sw.y0;
  if (!sw.lock) {
    if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.3) {
      sw.lock = "x"; busy++;
      sw.wrap.classList.add("dragging");
      try { sw.row.setPointerCapture(e.pointerId); } catch {}
    } else if (Math.abs(dy) > 10) { sw = null; return; } else return;
  }
  e.preventDefault();
  const w = sw.wrap.offsetWidth;
  let x = sw.base + dx;
  if (x > w * 0.45) x = w * 0.45 + (x - w * 0.45) * 0.25;
  sw.x = x;
  sw.row.style.transform = `translateX(${x}px)`;
  sw.wrap.dataset.dir = x > 0 ? "right" : x < 0 ? "left" : "";
  sw.wrap.classList.toggle("armed", x > 90);
  sw.wrap.classList.toggle("armed-del", x < -w * 0.62);
});
function endSwipe(e) {
  if (!sw || (e && e.pointerId !== sw.pid)) return;
  const s = sw; sw = null;
  if (s.lock !== "x") return;
  release();
  suppressClickUntil = Date.now() + 350;
  s.wrap.classList.remove("dragging");
  const w = s.wrap.offsetWidth;
  if (s.x > 90) {
    s.wrap.classList.remove("armed");
    s.row.style.transform = "translateX(0)";
    setTimeout(() => delete s.wrap.dataset.dir, 300);
    onCheck(s.id, s.row);
  } else if (s.x < -w * 0.62) {
    s.row.style.transform = `translateX(${-w}px)`;
    doDelete(s.id, s.wrap);
  } else if (s.x < -50) {
    s.row.style.transform = `translateX(${-actW(s.wrap)}px)`;
    openRow = s.wrap;
  } else closeSwipe(s.wrap);
}
$view.addEventListener("pointerup", endSwipe);
$view.addEventListener("pointercancel", endSwipe);

// ---------------- Edge swipe back (the Home Screen app has no browser back gesture) ----------------
const EDGE = 24;
let edge = null;
document.addEventListener("touchstart", (e) => {
  if (route.name === "home" || openSheets.length || e.touches.length !== 1) return;
  const p = e.touches[0];
  if (p.clientX > EDGE) return;
  edge = { x0: p.clientX, y0: p.clientY, dx: 0, lock: false, lx: p.clientX, lt: performance.now(), v: 0 };
}, { passive: true });
document.addEventListener("touchmove", (e) => {
  if (!edge) return;
  const p = e.touches[0];
  const dx = p.clientX - edge.x0, dy = p.clientY - edge.y0;
  if (!edge.lock) {
    if (dx > 8 && dx > Math.abs(dy)) {
      edge.lock = true;
      clearNav();
      // draw the page we're going back to underneath
      edgeGhost?.remove(); edgeShade?.remove();
      edgeGhost = makeGhost(viewHTML(stack[depth - 1] || { name: "home" }), scrollPos[depth - 1] || 0, "under");
      edgeShade = makeShade(2);
      $view.classList.add("nav-front");
    } else if (Math.abs(dy) > 8 || dx < -8) { edge = null; return; }
    else return;
  }
  e.preventDefault();
  const now = performance.now();
  edge.v = (p.clientX - edge.lx) / Math.max(1, now - edge.lt);
  edge.lx = p.clientX; edge.lt = now;
  edge.dx = Math.max(0, dx);
  setEdge(edge.dx);
}, { passive: false });
let edgeGhost = null, edgeShade = null;
function setEdge(x) {
  const w = window.innerWidth, p = Math.min(1, x / w);
  $view.style.transform = `translateX(${x}px)`;
  if (edgeGhost) edgeGhost.style.transform = `translateX(${-w * 0.28 * (1 - p)}px)`;
  if (edgeShade) edgeShade.style.opacity = String(0.14 * (1 - p));
}
function endEdgeGhost() {
  edgeGhost?.remove(); edgeGhost = null;
  edgeShade?.remove(); edgeShade = null;
  $view.classList.remove("nav-front");
  $view.style.transform = ""; $view.style.transition = "";
}
function endEdge() {
  if (!edge) return;
  const g = edge; edge = null;
  if (!g.lock) return;
  const w = window.innerWidth;
  const commit = g.dx > w * 0.33 || (g.v > 0.45 && g.dx > 30);
  const tr = `transform 280ms ${EASE_IOS}, opacity 280ms ${EASE_IOS}`;
  $view.style.transition = tr;
  if (edgeGhost) edgeGhost.style.transition = tr;
  if (edgeShade) edgeShade.style.transition = tr;
  setEdge(commit ? w : 0);
  setTimeout(() => {
    if (commit) {
      edgeBack = true; back();
      setTimeout(() => { if (edgeGhost) { edgeBack = false; endEdgeGhost(); } }, 800); // safety net
    } else endEdgeGhost();
  }, 290);
}
document.addEventListener("touchend", endEdge);
document.addEventListener("touchcancel", endEdge);

// ---------------- Sheets ----------------
const refreshSheets = new Set();
const openSheets = [];
function openSheet({ title, left = "Cancel", right, body, tall = false, onRight, onClose, mount, refresh }) {
  const scrim = document.createElement("div"); scrim.className = "scrim";
  const sheet = document.createElement("div");
  sheet.className = "sheet" + (tall ? " tall" : "");
  sheet.setAttribute("role", "dialog"); sheet.setAttribute("aria-modal", "true"); sheet.setAttribute("aria-label", title);
  sheet.innerHTML = `<div class="grabber" aria-hidden="true"></div>
    <div class="sheet-head"><div class="l"><button type="button" class="text-btn" data-s="left">${left}</button></div>
      <h2>${esc(title)}</h2><div class="r">${right ? `<button type="button" class="text-btn strong" data-s="right">${right}</button>` : ""}</div></div>
    <div class="sheet-body">${body}</div>`;
  $sheets.append(scrim, sheet);
  const api = {
    sheet, body: sheet.querySelector(".sheet-body"),
    setRight(enabled) { const b = sheet.querySelector('[data-s="right"]'); if (b) b.disabled = !enabled; },
    close,
  };
  let closed = false;
  function close() {
    if (closed) return; closed = true;
    document.activeElement?.blur?.();
    sheet.classList.remove("in"); scrim.classList.remove("in");
    if (refresh) refreshSheets.delete(refresh);
    openSheets.splice(openSheets.indexOf(api), 1);
    setTimeout(() => { scrim.remove(); sheet.remove(); }, 430);
    if (!openSheets.length) document.body.style.overflow = "";
    onClose?.();
  }
  openSheets.push(api);
  document.body.style.overflow = "hidden";
  scrim.addEventListener("click", close);
  sheet.querySelector('[data-s="left"]').addEventListener("click", close);
  sheet.querySelector('[data-s="right"]')?.addEventListener("click", () => onRight?.(api));
  if (refresh) refreshSheets.add(refresh);

  // drag down to dismiss
  const head = sheet.querySelector(".sheet-head"), grab = sheet.querySelector(".grabber");
  let d = null;
  const down = (e) => { if (e.target.closest("button")) return; d = { y0: e.clientY, dy: 0, pid: e.pointerId, ly: e.clientY, lt: performance.now(), v: 0 }; sheet.classList.add("dragging"); scrim.style.transition = "none"; e.currentTarget.setPointerCapture(e.pointerId); };
  const move = (e) => {
    if (!d || e.pointerId !== d.pid) return;
    const raw = e.clientY - d.y0;
    d.dy = raw > 0 ? raw : -Math.sqrt(-raw) * 2; // a little rubber-band when pulled up
    const now = performance.now();
    d.v = (e.clientY - d.ly) / Math.max(1, now - d.lt); d.ly = e.clientY; d.lt = now;
    sheet.style.transform = `translateY(${d.dy}px)`;
    scrim.style.opacity = String(Math.max(0, 1 - Math.max(0, d.dy) / (sheet.offsetHeight || 1)));
  };
  const up = () => {
    if (!d) return;
    sheet.classList.remove("dragging"); sheet.style.transform = ""; scrim.style.transition = ""; scrim.style.opacity = "";
    if (d.dy > 110 || (d.v > 0.5 && d.dy > 20)) close();
    d = null;
  };
  [head, grab].forEach((h) => { h.addEventListener("pointerdown", down); h.addEventListener("pointermove", move); h.addEventListener("pointerup", up); h.addEventListener("pointercancel", up); });

  mount?.(api);
  requestAnimationFrame(() => requestAnimationFrame(() => { scrim.classList.add("in"); sheet.classList.add("in"); }));
  return api;
}
function closeAllSheets() { [...openSheets].forEach((s) => s.close()); }
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && openSheets.length) openSheets[openSheets.length - 1].close(); });

function autoGrow(el) { el.style.height = "auto"; el.style.height = el.scrollHeight + "px"; }

// ---------------- Task editor ----------------
async function openTaskEditor(id, defaults = {}) {
  const existing = id ? S.getTask(id) : null;
  if (id && !existing) return;
  const base = { title: "", notes: "", due_date: null, due_time: null, priority: 0, repeat: "none", list_id: S.lists()[0]?.id || null, subtasks: [], ...defaults };
  const d = existing ? structuredClone(existing) : structuredClone(base);
  if (!S.getList(d.list_id)) d.list_id = S.lists()[0]?.id || null;
  d.subtasks ||= [];
  const manual = new Set(); // fields the user picked by hand win over typed words
  let parsed = null;
  const pushOn = S.syncConfigured ? await S.pushStatus().catch(() => "off") : "off";

  const T = today();
  const whenHTML = () => {
    const chip = (label, val) => `<button type="button" class="chip" data-date="${val}" aria-pressed="${(d.due_date || "") === val}">${label}</button>`;
    return `<div class="chips" style="padding-top:14px">${chip("Today", T)}${chip("Tomorrow", addDays(T, 1))}${chip("Next Week", addDays(T, 7))}${chip("No Date", "")}</div>
      <label class="cell picker-cell"><span class="sic" style="--sc:var(--c-red)">${icon("calendar")}</span><span class="grow">Date</span>
        <span class="val ${d.due_date ? "set" : ""}">${d.due_date ? esc(fmtDate(d.due_date, { long: true })) : "None"}</span>
        <input type="date" id="f-date" value="${d.due_date || ""}" aria-label="Date"></label>
      <div class="cell picker-cell"><span class="sic" style="--sc:var(--c-blue)">${icon("clock")}</span><span class="grow">Time</span>
        <span class="val ${d.due_time ? "set" : ""}">${d.due_time ? fmtTime(d.due_time) : "None"}</span>
        <input type="time" id="f-time" value="${d.due_time || ""}" aria-label="Time">
        ${d.due_time ? `<button type="button" class="clear" id="f-time-clear" aria-label="Remove time">${icon("x", "sm")}</button>` : ""}</div>
      <label class="cell picker-cell"><span class="sic" style="--sc:var(--c-gray)">${icon("repeat")}</span><span class="grow">Repeat</span>
        <span class="val ${d.repeat !== "none" ? "set" : ""}">${REPEATS[d.repeat || "none"]}</span>
        <select id="f-repeat" aria-label="Repeat">${Object.entries(REPEATS).map(([k, v]) => `<option value="${k}" ${k === d.repeat ? "selected" : ""}>${v}</option>`).join("")}</select></label>`;
  };
  const hintText = () => {
    if (!d.due_time) return d.repeat !== "none" ? `Comes back ${REPEATS[d.repeat].toLowerCase()} after you complete it.` : "";
    if (pushOn === "on") return `You'll get a notification at ${fmtTime(d.due_time)}.`;
    return `Turn on notifications in Settings to get reminded at ${fmtTime(d.due_time)}.`;
  };
  const prioHTML = () => ["None", "Low", "Medium", "High"].map((n, i) => `<button type="button" data-p="${i}" aria-pressed="${(d.priority || 0) === i}">${n}</button>`).join("");
  const listsHTML = () => S.lists().map((l) => `<button type="button" class="chip" data-lid="${l.id}" style="--lc:${cvar(l.color)}" aria-pressed="${d.list_id === l.id}"><i class="ldot"></i>${esc(l.name)}</button>`).join("");
  const subsHTML = () => `<div class="sub-label">Subtasks</div>` + d.subtasks.map((s) => `
      <div class="subtask ${s.done ? "done" : ""}" data-sid="${s.id}">
        <button type="button" class="check" data-sact="toggle" aria-label="${s.done ? "Mark not done" : "Complete"}: ${esc(s.title)}"><span class="ring2">${icon("check")}</span></button>
        <input value="${esc(s.title)}" data-sact="edit" aria-label="Subtask" enterkeyhint="done">
        <button type="button" class="rm" data-sact="rm" aria-label="Remove subtask">${icon("x", "sm")}</button></div>`).join("") +
    `<label class="subtask-add"><span style="width:26px;display:grid;place-items:center">${icon("plus", "sm")}</span><input id="f-sub-new" placeholder="Add Subtask" enterkeyhint="done" aria-label="Add subtask"></label>`;

  const body = `
    <div class="form-group">
      <textarea class="title-input" id="f-title" rows="1" placeholder="${existing ? "Title" : "What do you need to do?"}" enterkeyhint="done" aria-label="Title">${esc(d.title)}</textarea>
      <div class="smart-hint" id="f-smart"></div>
      <textarea class="notes-input" id="f-notes" rows="1" placeholder="Notes" aria-label="Notes">${esc(d.notes || "")}</textarea>
    </div>
    <div class="form-group" id="f-when">${whenHTML()}</div>
    <p class="field-hint" id="f-hint">${hintText()}</p>
    <div class="form-group"><div class="sub-label">Priority</div><div class="segmented" id="f-prio" role="group" aria-label="Priority">${prioHTML()}</div>
      <div class="sub-label" style="padding-top:2px">List</div><div class="chips" id="f-lists">${listsHTML()}</div></div>
    <div class="form-group" id="f-subs">${subsHTML()}</div>
    ${existing ? `<div class="form-group"><button type="button" class="cell danger" id="f-del">Delete Task</button></div>` : ""}`;

  openSheet({
    title: existing ? "Details" : "New Task",
    right: existing ? "Done" : "Add",
    body, tall: !!existing,
    onRight: (api) => save(api),
    mount(api) {
      const $ = (s) => api.body.querySelector(s);
      const title = $("#f-title"), notes = $("#f-notes");
      autoGrow(title); autoGrow(notes);
      const refreshWhen = () => { $("#f-when").innerHTML = whenHTML(); $("#f-hint").textContent = hintText(); };
      const refreshPrio = () => { $("#f-prio").innerHTML = prioHTML(); };
      const refreshSubs = () => { $("#f-subs").innerHTML = subsHTML(); };
      const validate = () => api.setRight(!!finalTitle().trim());
      const finalTitle = () => (parsed?.found && parsed.title ? parsed.title : title.value);

      title.addEventListener("input", () => {
        autoGrow(title);
        if (!existing) {
          parsed = parseQuick(title.value, { baseDate: manual.has("due_date") ? d.due_date : base.due_date });
          for (const f of ["due_date", "due_time", "repeat", "priority"]) {
            if (manual.has(f)) continue;
            d[f] = f in parsed ? parsed[f] : base[f];
          }
          const pills = [];
          if (parsed.due_date) pills.push(fmtDate(parsed.due_date));
          if (parsed.due_time) pills.push(fmtTime(parsed.due_time));
          if (parsed.repeat) pills.push(REPEATS[parsed.repeat]);
          if (parsed.priority) pills.push(["", "Low", "Medium", "High"][parsed.priority] + " priority");
          $("#f-smart").innerHTML = pills.map((p) => `<span class="pill">${icon("sparkle", "xs")}${esc(p)}</span>`).join("");
          refreshWhen(); refreshPrio();
        }
        validate();
      });
      title.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); if (!existing) save(api); else title.blur(); } });
      notes.addEventListener("input", () => autoGrow(notes));

      api.body.addEventListener("click", (e) => {
        const chip = e.target.closest("[data-date]");
        if (chip) { d.due_date = chip.dataset.date || null; if (!d.due_date) { d.due_time = null; d.repeat = "none"; } manual.add("due_date"); refreshWhen(); return; }
        if (e.target.closest("#f-time-clear")) { e.preventDefault(); d.due_time = null; manual.add("due_time"); refreshWhen(); return; }
        const p = e.target.closest("[data-p]");
        if (p) { d.priority = Number(p.dataset.p); manual.add("priority"); refreshPrio(); return; }
        const lc = e.target.closest("[data-lid]");
        if (lc) { d.list_id = lc.dataset.lid; $("#f-lists").innerHTML = listsHTML(); return; }
        const sa = e.target.closest("[data-sact]");
        if (sa && sa.dataset.sact !== "edit") {
          const sid = sa.closest("[data-sid]").dataset.sid;
          if (sa.dataset.sact === "toggle") { const s = d.subtasks.find((x) => x.id === sid); s.done = !s.done; }
          else d.subtasks = d.subtasks.filter((x) => x.id !== sid);
          refreshSubs(); return;
        }
        if (e.target.closest("#f-del")) {
          api.close();
          const wrap = $view.querySelector(`.swipe[data-id="${id}"]`);
          doDelete(id, wrap);
        }
        const picker = e.target.closest(".picker-cell");
        if (picker && !e.target.closest("button")) {
          const inp = picker.querySelector("input,select");
          if (inp && inp !== e.target && inp.showPicker) { try { inp.showPicker(); } catch {} }
        }
      });
      api.body.addEventListener("change", (e) => {
        if (e.target.id === "f-date") { d.due_date = e.target.value || null; manual.add("due_date"); refreshWhen(); }
        if (e.target.id === "f-time") { d.due_time = e.target.value || null; if (d.due_time && !d.due_date) d.due_date = today(); manual.add("due_time"); manual.add("due_date"); refreshWhen(); }
        if (e.target.id === "f-repeat") { d.repeat = e.target.value; if (d.repeat !== "none" && !d.due_date) d.due_date = today(); manual.add("repeat"); refreshWhen(); }
      });
      api.body.addEventListener("input", (e) => {
        if (e.target.dataset.sact === "edit") {
          const s = d.subtasks.find((x) => x.id === e.target.closest("[data-sid]").dataset.sid);
          if (s) s.title = e.target.value;
        }
      });
      api.body.addEventListener("keydown", (e) => {
        if (e.target.id === "f-sub-new" && e.key === "Enter") {
          e.preventDefault();
          const v = e.target.value.trim(); if (!v) return;
          d.subtasks.push({ id: S.uuid().slice(0, 8), title: v, done: false });
          refreshSubs(); api.body.querySelector("#f-sub-new").focus();
        }
      });
      api.finalTitle = finalTitle;
      validate();
      if (!existing) title.focus();
    },
  });

  function save(api) {
    const titleText = api.finalTitle().trim();
    if (!titleText) return;
    const extra = api.body.querySelector("#f-sub-new")?.value.trim();
    if (extra) d.subtasks.push({ id: S.uuid().slice(0, 8), title: extra, done: false });
    const fields = {
      title: titleText, notes: api.body.querySelector("#f-notes").value.trim(),
      due_date: d.due_date, due_time: d.due_time, priority: d.priority || 0, repeat: d.repeat || "none",
      list_id: d.list_id, subtasks: d.subtasks.filter((s) => s.title.trim()),
    };
    api.close();
    if (existing) S.updateTask(id, fields);
    else {
      S.createTask(fields);
      const where = fields.due_date === today() ? "Today" : fields.due_date ? fmtDate(fields.due_date) : S.getList(fields.list_id)?.name || "your list";
      toast(`Added to ${where}`);
    }
  }
}

// ---------------- List editor ----------------
function openListEditor(id) {
  const l = id ? S.getList(id) : null;
  let color = l?.color || "blue";
  const body = `
    <div class="form-group" id="le" style="--lc:${cvar(color)}">
      <div class="list-preview"><span class="lic">${icon("list")}</span></div>
      <input class="list-name-input" id="le-name" value="${esc(l?.name || "")}" placeholder="List Name" maxlength="40" aria-label="List name" enterkeyhint="done">
      <div class="swatches" role="group" aria-label="Color">${S.COLORS.map((c) => `<button type="button" class="swatch" data-c="${c}" style="--lc:${cvar(c)}" aria-label="${c}" aria-pressed="${c === color}"></button>`).join("")}</div>
    </div>
    ${l ? `<div class="form-group"><button type="button" class="cell danger" id="le-del">Delete List</button></div>` : ""}`;
  openSheet({
    title: l ? "Edit List" : "New List", right: "Done", body,
    onRight(api) { save(api); },
    mount(api) {
      const name = api.body.querySelector("#le-name");
      const validate = () => api.setRight(!!name.value.trim());
      name.addEventListener("input", validate);
      name.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); save(api); } });
      api.body.addEventListener("click", (e) => {
        const sw = e.target.closest("[data-c]");
        if (sw) {
          color = sw.dataset.c;
          api.body.querySelector("#le").style.setProperty("--lc", cvar(color));
          api.body.querySelectorAll("[data-c]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.c === color));
        }
        if (e.target.closest("#le-del")) {
          const n = S.openTasks().filter((t) => t.list_id === id).length;
          if (confirm(`Delete “${l.name}”${n ? ` and its ${plural(n, "task")}` : ""}? This can't be undone.`)) {
            api.close(); S.deleteList(id);
            if (route.id === id) back();
            toast("List deleted");
          }
        }
      });
      validate();
      if (!l) name.focus();
    },
  });
  function save(api) {
    const n = api.body.querySelector("#le-name").value.trim();
    if (!n) return;
    api.close();
    if (l) S.updateList(id, { name: n, color });
    else { const nl = S.createList(n, color); go({ name: "list", id: nl.id }); }
  }
}

// ---------------- Settings ----------------
function openSettings() {
  let emailStep = null, email = "", msg = "", err = "";
  let push = "off";
  const refreshPush = async () => { push = S.syncConfigured ? await S.pushStatus().catch(() => "off") : "off"; draw(); };

  const accountHTML = () => {
    if (!S.syncConfigured) return `<div class="group-label">Account</div>
      <div class="note-box"><b>Your tasks are saved on this device.</b><br>Sign-in and sync between iPhone and computer will appear here once it's switched on.</div>`;
    const s = S.getSession();
    if (!s) {
      let form = "";
      if (emailStep === "email") form = `<input class="input-box" type="email" id="s-email" placeholder="you@example.com" autocomplete="email" value="${esc(email)}" aria-label="Email">
        <button type="button" class="btn-primary" id="s-send">Send Code</button>`;
      if (emailStep === "code") form = `<p class="note-box" style="margin-bottom:10px">We sent a 6-digit code to <b>${esc(email)}</b>.</p>
        <input class="input-box" id="s-code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="6-digit code" aria-label="Code">
        <button type="button" class="btn-primary" id="s-verify">Sign In</button>`;
      return `<div class="group-label">Account</div>
        <div class="note-box"><b>Sync across iPhone and computer.</b><br>Sign in to back up your tasks and keep them the same everywhere.</div>
        <button type="button" class="btn-secondary" id="s-google">${GOOGLE_G}Continue with Google</button>
        ${emailStep ? `<div style="margin-top:12px">${form}</div>` : ""}
        ${err ? `<p class="err" style="margin-top:10px">${esc(err)}</p>` : ""}`;
    }
    const m = s.user.user_metadata || {};
    const st = S.syncState.status;
    const last = S.getLastSync();
    const ago = last ? relTime(last) : "never";
    const stText = st === "syncing" ? "Syncing…" : st === "offline" ? "Offline, will sync later" : st === "error" ? "Sync problem, retrying" : `Up to date · ${ago}`;
    return `<div class="group-label">Account</div>
      <div class="group">
        <div class="cell" style="--inset:62px"><span class="avatar" style="width:38px;height:38px;font-size:15px">${esc(((m.full_name || s.user.email || "?")[0] || "?").toUpperCase())}</span>
          <span class="grow">${esc(m.full_name || m.name || "Signed in")}<span class="sub">${esc(s.user.email || "")}</span></span></div>
        <button type="button" class="cell" id="s-sync" style="--inset:62px"><span class="sic" style="--sc:var(--c-green);margin-left:4px">${icon("cloud")}</span>
          <span class="grow">Sync<span class="sub">${esc(stText)}</span></span><span class="val" style="color:var(--accent-text)">Sync Now</span></button>
      </div>`;
  };

  const notifHTML = () => {
    let action = "";
    if (isIOS() && !isStandalone()) action = `<div class="note-box">Notifications work after Focus is on your Home Screen. See “Install on iPhone” below.</div>`;
    else if (!S.syncConfigured || !S.getSession()) action = `<div class="note-box">Sign in first so reminders reach your iPhone even when the app is closed.</div>`;
    else if (push === "unsupported") action = `<div class="note-box">This browser can't show notifications. On iPhone, open Focus from the Home Screen icon.</div>`;
    else if (push === "denied") action = `<div class="note-box">Notifications are blocked. Turn them on in <b>Settings › Notifications › Focus</b>.</div>`;
    else if (push === "on") action = `<button type="button" class="btn-secondary" id="s-test">${icon("bell")}Send Test Notification</button>`;
    else action = `<button type="button" class="btn-primary" id="s-push">${icon("bell")}Turn On Notifications</button>`;
    return `<div class="group-label">Reminders</div>
      <div class="group" style="margin-bottom:12px"><div class="cell"><span class="sic" style="--sc:var(--c-red)">${icon("bell")}</span><span class="grow">Notifications</span>
        <span class="val">${push === "on" ? "On" : "Off"}</span></div></div>${action}`;
  };

  const installHTML = () => isStandalone() ? "" : `<div class="group-label">Install on iPhone</div>
    <div class="note-box"><ol class="steps">
      <li>Open this page in <b>Safari</b>.</li>
      <li>Tap the <b>Share</b> button <span class="inline-ic">${icon("share", "sm")}</span>.</li>
      <li>Tap <b>Add to Home Screen</b> <span class="inline-ic">${icon("plusSquare", "sm")}</span>, then <b>Add</b>.</li>
    </ol><div style="margin-top:8px">On a computer, use the install icon in Chrome or Edge's address bar.</div></div>`;

  const dataHTML = () => `<div class="group-label">Data</div>
    <div class="group">
      <button type="button" class="cell" id="s-export"><span class="sic" style="--sc:var(--c-blue)">${icon("download")}</span><span class="grow">Export Backup</span></button>
      <button type="button" class="cell" id="s-import"><span class="sic" style="--sc:var(--c-indigo)">${icon("upload")}</span><span class="grow">Import Backup</span></button>
    </div><input type="file" id="s-file" accept="application/json,.json" hidden>`;

  const footHTML = () => (S.getSession() ? `<div class="group" style="margin-top:24px"><button type="button" class="cell danger" id="s-out">Sign Out</button></div>` : "") +
    `<p style="text-align:center;color:var(--label-2);font-size:13px;margin:22px 0 0">Focus 1.3${msg ? ` · <span class="ok">${esc(msg)}</span>` : ""}</p>`;

  let api;
  const draw = () => { if (api) api.body.innerHTML = accountHTML() + notifHTML() + installHTML() + dataHTML() + footHTML(); };

  api = openSheet({
    title: "Settings", left: "Close", body: "", tall: true, refresh: () => draw(),
    mount(a) {
      api = a; draw(); refreshPush();
      a.body.addEventListener("click", async (e) => {
        const t = e.target.closest("button"); if (!t) return;
        err = ""; msg = "";
        try {
          switch (t.id) {
            case "s-google": t.disabled = true; await S.signInWithGoogle(); break;
            case "s-email-start": emailStep = "email"; draw(); a.body.querySelector("#s-email")?.focus(); return;
            case "s-send":
              email = a.body.querySelector("#s-email").value.trim();
              if (!/^\S+@\S+\.\S+$/.test(email)) { err = "Please enter a valid email."; break; }
              t.disabled = true; await S.sendEmailCode(email); emailStep = "code"; draw(); a.body.querySelector("#s-code")?.focus(); return;
            case "s-verify": {
              const code = a.body.querySelector("#s-code").value.trim();
              t.disabled = true; await S.verifyEmailCode(email, code); emailStep = null; msg = "Signed in"; break;
            }
            case "s-sync": await S.sync(); break;
            case "s-push": t.disabled = true; await S.enablePush(); await refreshPush(); msg = "Notifications on"; break;
            case "s-test": t.disabled = true; await S.sendTestPush(); msg = "Test sent"; break;
            case "s-export": await exportBackup(); msg = "Backup ready"; break;
            case "s-import": a.body.querySelector("#s-file").click(); return;
            case "s-out":
              if (confirm("Sign out? Your tasks stay safe in your account and will come back when you sign in again.")) { await S.signOut(); msg = "Signed out"; }
              break;
          }
        } catch (ex) { err = ex.message || String(ex); if (t.id === "s-push" || t.id === "s-test") msg = ""; toast(err); }
        draw();
      });
      a.body.addEventListener("change", async (e) => {
        if (e.target.id !== "s-file" || !e.target.files[0]) return;
        try { S.importData(await e.target.files[0].text()); toast("Backup imported"); }
        catch (ex) { toast(ex.message || "Could not read that file"); }
      });
    },
  });
}

function relTime(iso) {
  const s = Math.round((Date.now() - new Date(iso)) / 1000);
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return fmtDate(isoToYmd(iso));
}

async function exportBackup() {
  const json = S.exportData();
  const name = `focus-backup-${today()}.json`;
  const file = new File([json], name, { type: "application/json" });
  if (navigator.canShare?.({ files: [file] })) { await navigator.share({ files: [file], title: "Focus backup" }); return; }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(file); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// ---------------- Boot ----------------
let lastDay = today();
function dayCheck() { if (today() !== lastDay) { lastDay = today(); softRender(); } }
document.addEventListener("visibilitychange", () => { if (!document.hidden) dayCheck(); });
setInterval(dayCheck, 30_000);

if ("serviceWorker" in navigator && location.protocol !== "file:") {
  navigator.serviceWorker.register("sw.js").catch((e) => console.warn("SW failed", e));
  navigator.serviceWorker.addEventListener("message", (e) => { if (e.data?.type === "open-task") openTaskEditor(e.data.id); });
}
navigator.storage?.persist?.();

render();
S.initSync();

const openParam = new URLSearchParams(location.search).get("task");
if (openParam) setTimeout(() => openTaskEditor(openParam), 300);
