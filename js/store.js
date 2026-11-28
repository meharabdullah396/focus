// Local-first data store with Supabase sync (last-write-wins by updated_at).
import { today, nextOccurrence, remindAt, isoToYmd } from "./util.js";

const KEY = "focus:data:v1";
const SEED_TIME = "2000-01-01T00:00:00.000Z"; // seeds always lose to real edits
const nowIso = () => new Date().toISOString();
const isPast = (iso) => !!iso && new Date(iso).getTime() <= Date.now();
export const uuid = () =>
  crypto.randomUUID ? crypto.randomUUID()
    : "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) => (c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16));

export const COLORS = ["red", "orange", "yellow", "green", "mint", "blue", "indigo", "purple", "pink", "brown", "gray"];

function seed() {
  const t = today();
  const base = { created_at: SEED_TIME, updated_at: SEED_TIME, deleted: false };
  const task = (n, title, notes, extra = {}) => ({
    ...base, id: `00000000-0000-4000-8000-0000000001${n}`, list_id: "00000000-0000-4000-8000-000000000001",
    title, notes, due_date: t, due_time: null, priority: 0, repeat: "none", completed: false, completed_at: null,
    subtasks: [], sort: Number(n), remind_at: null, reminded: false, ...extra,
  });
  return {
    lists: [
      { ...base, id: "00000000-0000-4000-8000-000000000001", name: "Personal", color: "blue", sort: 0 },
      { ...base, id: "00000000-0000-4000-8000-000000000002", name: "Work", color: "orange", sort: 1 },
    ],
    tasks: [
      task("01", "Tap a task to see its details", "Add notes, subtasks, a date, a time and a repeat.", {
        subtasks: [{ id: "s1", title: "Open this task", done: true }, { id: "s2", title: "Add a subtask", done: false }],
      }),
      task("02", "Swipe right to complete, left for more", ""),
      task("03", "Try typing: Call mom tomorrow 7pm", "Focus understands dates, times, \"every day\" and !!! for priority."),
    ],
    pending: { lists: {}, tasks: {} },
    cursor: { lists: null, tasks: null },
    owner: null,
    lastSyncAt: null,
  };
}

let state;
try { state = JSON.parse(localStorage.getItem(KEY)) || seed(); } catch { state = seed(); }
state.pending ||= { lists: {}, tasks: {} };
state.cursor ||= { lists: null, tasks: null };

const listeners = new Set();
let saveTimer;
function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => localStorage.setItem(KEY, JSON.stringify(state)), 60);
}
function flushPersist() { clearTimeout(saveTimer); localStorage.setItem(KEY, JSON.stringify(state)); }
window.addEventListener("pagehide", flushPersist);
document.addEventListener("visibilitychange", () => document.hidden && flushPersist());

function emit() { persist(); listeners.forEach((fn) => fn()); }
export const subscribe = (fn) => (listeners.add(fn), () => listeners.delete(fn));

// ---------- Reads ----------
export const lists = () => state.lists.filter((l) => !l.deleted).sort((a, b) => a.sort - b.sort || a.created_at.localeCompare(b.created_at));
export const getList = (id) => state.lists.find((l) => l.id === id && !l.deleted);
export const getTask = (id) => state.tasks.find((t) => t.id === id);
export const liveTasks = () => state.tasks.filter((t) => !t.deleted && (!t.list_id || getList(t.list_id)));
export const openTasks = () => liveTasks().filter((t) => !t.completed);

export function sortTasks(arr) {
  return arr.slice().sort((a, b) =>
    (a.due_date || "9999").localeCompare(b.due_date || "9999") ||
    (a.due_time || "99").localeCompare(b.due_time || "99") ||
    b.priority - a.priority ||
    a.sort - b.sort ||
    a.created_at.localeCompare(b.created_at));
}
export function smart() {
  const t = today();
  const open = openTasks();
  const todayOpen = open.filter((x) => x.due_date && x.due_date <= t);
  const doneToday = liveTasks().filter((x) => x.completed && isoToYmd(x.completed_at) === t);
  return {
    today: todayOpen,
    doneToday,
    upcoming: open.filter((x) => x.due_date && x.due_date > t),
    all: open,
    priority: open.filter((x) => x.priority >= 2),
    completed: liveTasks().filter((x) => x.completed),
  };
}

// ---------- Writes ----------
function touch(table, obj) {
  obj.updated_at = nowIso();
  state.pending[table][obj.id] = true;
  scheduleSync();
}

export function createTask(fields) {
  const t = {
    id: uuid(), list_id: lists()[0]?.id || null, title: "", notes: "",
    due_date: null, due_time: null, priority: 0, repeat: "none",
    completed: false, completed_at: null, subtasks: [], sort: Date.now() / 1000,
    remind_at: null, reminded: false, created_at: nowIso(), deleted: false, ...fields,
  };
  if (t.repeat !== "none" && !t.due_date) t.due_date = today();
  t.remind_at = remindAt(t);
  t.reminded = isPast(t.remind_at);
  touch("tasks", t);
  state.tasks.push(t);
  emit();
  return t;
}

export function updateTask(id, patch) {
  const t = getTask(id); if (!t) return;
  const before = { due_date: t.due_date, due_time: t.due_time };
  Object.assign(t, patch);
  if (t.repeat !== "none" && !t.due_date) t.due_date = today();
  const r = remindAt(t);
  if (r !== t.remind_at || before.due_date !== t.due_date || before.due_time !== t.due_time) {
    t.remind_at = r; t.reminded = false;
  }
  if (isPast(t.remind_at)) t.reminded = true; // never notify for a time that already passed
  touch("tasks", t);
  emit();
}

export function deleteTask(id) {
  const t = getTask(id); if (!t) return () => {};
  const snap = structuredClone(t);
  t.deleted = true; touch("tasks", t); emit();
  return () => { Object.assign(t, snap); touch("tasks", t); emit(); };
}

// Completing a repeating task logs a completed copy and moves the task to its next date.
export function completeTask(id) {
  const t = getTask(id); if (!t || t.completed) return () => {};
  const snap = structuredClone(t);
  if (t.repeat && t.repeat !== "none") {
    const copy = { ...structuredClone(t), id: uuid(), repeat: "none", completed: true, completed_at: nowIso(), remind_at: null, created_at: nowIso() };
    touch("tasks", copy); state.tasks.push(copy);
    t.due_date = nextOccurrence(t);
    t.subtasks = (t.subtasks || []).map((s) => ({ ...s, done: false }));
    t.remind_at = remindAt(t); t.reminded = false;
    touch("tasks", t); emit();
    return () => {
      copy.deleted = true; touch("tasks", copy);
      Object.assign(t, snap); touch("tasks", t); emit();
    };
  }
  t.completed = true; t.completed_at = nowIso(); touch("tasks", t); emit();
  return () => { Object.assign(t, snap); touch("tasks", t); emit(); };
}
export function uncompleteTask(id) {
  const t = getTask(id); if (!t) return;
  t.completed = false; t.completed_at = null; touch("tasks", t); emit();
}
export function clearCompleted() {
  const done = liveTasks().filter((t) => t.completed);
  done.forEach((t) => { t.deleted = true; touch("tasks", t); });
  emit();
  return () => { done.forEach((t) => { t.deleted = false; touch("tasks", t); }); emit(); };
}

export function createList(name, color) {
  const l = { id: uuid(), name, color, sort: (Math.max(-1, ...lists().map((x) => x.sort)) + 1), created_at: nowIso(), deleted: false };
  touch("lists", l); state.lists.push(l); emit(); return l;
}
export function updateList(id, patch) {
  const l = getList(id); if (!l) return;
  Object.assign(l, patch); touch("lists", l); emit();
}
export function deleteList(id) {
  const l = getList(id); if (!l) return;
  l.deleted = true; touch("lists", l);
  state.tasks.filter((t) => t.list_id === id && !t.deleted).forEach((t) => { t.deleted = true; touch("tasks", t); });
  emit();
}

export function exportData() {
  return JSON.stringify({ app: "focus", version: 1, exported_at: nowIso(), lists: state.lists, tasks: state.tasks }, null, 2);
}
export function importData(json) {
  const d = JSON.parse(json);
  if (d.app !== "focus" || !Array.isArray(d.tasks)) throw new Error("This is not a Focus backup file.");
  const merge = (table, rows) => rows.forEach((r) => {
    const cur = state[table].find((x) => x.id === r.id);
    if (cur) Object.assign(cur, r); else state[table].push(r);
    touch(table, cur || r);
  });
  merge("lists", d.lists || []); merge("tasks", d.tasks);
  emit();
}

// ---------- Sync (Supabase) ----------
const cfg = window.FOCUS_CONFIG || {};
export const syncConfigured = !!(cfg.supabaseUrl && cfg.supabaseAnonKey && window.supabase);
export let sb = null;
let session = null;
let syncing = false, again = false, channel = null, timer = null;
export const syncState = { status: "off", error: null };
export const getSession = () => session;
export const getLastSync = () => state.lastSyncAt;

function setStatus(s, err = null) { syncState.status = s; syncState.error = err; listeners.forEach((fn) => fn()); }

export function scheduleSync(ms = 800) {
  if (!session) return;
  clearTimeout(timer); timer = setTimeout(sync, ms);
}

function toRow(table, r, uid) {
  const { synced_at, ...rest } = r;
  return { ...rest, user_id: uid };
}
function mergeRemote(table, row) {
  if (!row || !row.id) return false;
  const { user_id, ...r } = row;
  for (const k of ["updated_at", "created_at", "completed_at", "remind_at"]) {
    if (r[k]) r[k] = new Date(r[k]).toISOString();
  }
  const arr = state[table];
  const i = arr.findIndex((x) => x.id === r.id);
  if (i === -1) { arr.push(r); return true; }
  const cur = arr[i];
  if (state.pending[table][r.id] && cur.updated_at > r.updated_at) return false;
  arr[i] = r;
  if (cur.updated_at <= r.updated_at) delete state.pending[table][r.id];
  return true;
}

export async function sync() {
  if (!sb || !session) return;
  if (syncing) { again = true; return; }
  if (!navigator.onLine) { setStatus("offline"); return; }
  syncing = true; setStatus("syncing");
  try {
    const uid = session.user.id;
    for (const table of ["lists", "tasks"]) {
      const ids = Object.keys(state.pending[table]);
      if (ids.length) {
        const rows = ids.map((id) => state[table].find((x) => x.id === id)).filter(Boolean);
        const snap = new Map(rows.map((r) => [r.id, r.updated_at]));
        for (let i = 0; i < rows.length; i += 200) {
          const chunk = rows.slice(i, i + 200).map((r) => toRow(table, r, uid));
          const { error } = await sb.from(table).upsert(chunk, { onConflict: "user_id,id" });
          if (error) throw error;
        }
        ids.forEach((id) => {
          const cur = state[table].find((x) => x.id === id);
          if (!cur || cur.updated_at === snap.get(id)) delete state.pending[table][id];
        });
      }
      let since = state.cursor[table] || "1970-01-01T00:00:00Z";
      for (;;) {
        const { data, error } = await sb.from(table).select("*").gte("synced_at", since).order("synced_at").limit(1000);
        if (error) throw error;
        data.forEach((row) => mergeRemote(table, row));
        if (data.length) since = data[data.length - 1].synced_at;
        if (data.length < 1000) break;
      }
      state.cursor[table] = since;
    }
    state.lastSyncAt = nowIso();
    persist();
    setStatus("synced");
  } catch (e) {
    console.warn("sync failed", e);
    setStatus(navigator.onLine ? "error" : "offline", e.message || String(e));
  } finally {
    syncing = false;
    if (again) { again = false; scheduleSync(300); }
  }
}

function subscribeRealtime(uid) {
  if (channel) { sb.removeChannel(channel); channel = null; }
  channel = sb.channel("focus-" + uid);
  for (const table of ["lists", "tasks"]) {
    channel.on("postgres_changes", { event: "*", schema: "public", table, filter: `user_id=eq.${uid}` }, (p) => {
      if (mergeRemote(table, p.new)) emit();
    });
  }
  channel.subscribe();
}

function resetLocal() {
  const fresh = seed();
  Object.keys(state).forEach((k) => delete state[k]);
  Object.assign(state, fresh);
}

export function initSync() {
  if (!syncConfigured) return;
  sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
    auth: { flowType: "implicit", persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  });
  sb.auth.onAuthStateChange((event, s) => {
    const prevUid = session?.user?.id;
    session = s;
    if (s) {
      const uid = s.user.id;
      if (state.owner && state.owner !== uid) resetLocal();
      if (!state.owner) {
        state.owner = uid;
        state.lists.forEach((l) => (state.pending.lists[l.id] = true));
        state.tasks.forEach((t) => (state.pending.tasks[t.id] = true));
        state.cursor = { lists: null, tasks: null };
      }
      if (prevUid !== uid) { subscribeRealtime(uid); setTimeout(sync, 0); }
      emit();
    } else if (event === "SIGNED_OUT") {
      if (channel) { sb.removeChannel(channel); channel = null; }
      resetLocal(); setStatus("off"); emit();
    }
  });
  window.addEventListener("online", () => scheduleSync(100));
  document.addEventListener("visibilitychange", () => { if (!document.hidden) scheduleSync(100); });
  setInterval(() => !document.hidden && scheduleSync(0), 60_000);
}

export async function signInWithGoogle() {
  const redirectTo = location.origin + location.pathname;
  const { error } = await sb.auth.signInWithOAuth({ provider: "google", options: { redirectTo } });
  if (error) throw error;
}
export async function sendEmailCode(email) {
  const { error } = await sb.auth.signInWithOtp({ email, options: { shouldCreateUser: true } });
  if (error) throw error;
}
export async function verifyEmailCode(email, token) {
  const { error } = await sb.auth.verifyOtp({ email, token, type: "email" });
  if (error) throw error;
}
export async function signOut() { await sb.auth.signOut(); }

// ---------- Push notifications ----------
function b64ToUint8(b64) {
  const pad = "=".repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}
export const pushSupported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
export async function pushStatus() {
  if (!pushSupported()) return "unsupported";
  if (Notification.permission === "denied") return "denied";
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = reg && (await reg.pushManager.getSubscription());
  return sub && Notification.permission === "granted" ? "on" : "off";
}
export async function enablePush() {
  if (!session) throw new Error("Sign in first so reminders can reach all your devices.");
  if (!cfg.vapidPublicKey) throw new Error("Notifications are not set up yet.");
  const perm = await Notification.requestPermission();
  if (perm !== "granted") throw new Error("Notifications were not allowed. You can turn them on in iPhone Settings > Notifications > Focus.");
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToUint8(cfg.vapidPublicKey) });
  const j = sub.toJSON();
  const { error } = await sb.from("push_subscriptions").upsert(
    { user_id: session.user.id, endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth, user_agent: navigator.userAgent.slice(0, 200) },
    { onConflict: "endpoint" });
  if (error) throw error;
}
export async function sendTestPush() {
  const { error } = await sb.functions.invoke("send-reminders", { body: { test: true } });
  if (error) throw error;
}
