"use strict";

const root = document.getElementById("app");
const authCallbackType = new URLSearchParams(location.hash.slice(1)).get("type") || new URLSearchParams(location.search).get("type");
const authCallbackPresent = /(?:^#|&)access_token=/.test(location.hash) || new URLSearchParams(location.search).has("code");
const supaConfig = window.LIEF_SUPABASE || {};
const configured = Boolean(supaConfig.url && supaConfig.publishableKey);
const supa = configured && window.supabase ? window.supabase.createClient(supaConfig.url, supaConfig.publishableKey) : null;
const roleNames = ["Bar", "Runner", "Debras", "Opbouw", "Afbouw", "Productie", "Garderobe", "Hospitality", "Oempa Loempa", "Routing", "Entertainment support", "Anders"];
const documentTypes = ["Draaiboek", "Factsheet", "Plattegrond", "Briefing", "Overig"];
const state = { user: null, profile: null, data: null, busy: false, toast: "", authMode: location.pathname === "/auth/reset-password" ? "reset-loading" : location.pathname === "/auth/confirmed" ? "confirmed-loading" : "login", recoveryReady: false, filter: "alles", draftShift: null, firstRole: "", secondRole: "", available: true, editTask: null, marketplaceOfferOpen: false, roomChannel: null, roomChannelId: null, taskRefreshing: false, taskRefreshId: null, taskRefreshPromise: null, managerAction: "", managerEvent: "", managerShift: "", notificationPreferences: null, notificationError: "", notifications: [], notificationsError: "", notificationRequest: 0, pushRequest: 0, notificationChannel: null, dataChannel: null, dataRefreshTimer: null, refreshing: false, extensionsReady: false, uploadBusy: false, uploadFile: null, uploadForm: null, pushEnabled: false, pushReady: false };
const notificationChoices = [
  ["new_tasks", "Nieuwe taken"], ["new_shifts", "Nieuwe shifts"],
  ["shift_accepted", "Shift geaccepteerd"], ["shift_changed", "Shift gewijzigd"],
  ["event_announcements", "Belangrijke eventmededelingen"], ["document_changed", "Document gewijzigd"],
];
const defaultNotificationPreferences = Object.fromEntries(notificationChoices.map(([key]) => [key, true]));
let authEpoch = 0;
let dataLoadSequence = 0;
let dataAppliedSequence = 0;
let demoOvertimeRequests = [];
let hoursFilterUser = null;
let hoursYear = "";
let hoursMonth = "";
function supportsPush() { return Boolean(supa && window.isSecureContext && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window && window.LIEF_VAPID_PUBLIC_KEY); }
function vapidBytes() { const value = window.LIEF_VAPID_PUBLIC_KEY.replace(/-/g, "+").replace(/_/g, "/"); return Uint8Array.from(atob(value.padEnd(Math.ceil(value.length / 4) * 4, "=")), c => c.charCodeAt(0)); }
function pushDeviceId() {
  const key = "lief-push-device-id";
  try {
    let id = localStorage.getItem(key);
    if (!id) { id = crypto.randomUUID(); localStorage.setItem(key, id); }
    return id;
  } catch { return crypto.randomUUID(); }
}
function pushChoice() {
  if (!state.user?.id) return null;
  try {
    const key = `lief-push-opt-in:${state.user.id}`;
    let choice = localStorage.getItem(key);
    if (choice === null) {
      choice = localStorage.getItem("lief-push-opt-in");
      if (choice !== null) { localStorage.setItem(key, choice); localStorage.removeItem?.("lief-push-opt-in"); }
    }
    return choice;
  } catch { return null; }
}
function pushOptedIn(value) {
  if (value !== undefined && state.user?.id) {
    try { localStorage.setItem(`lief-push-opt-in:${state.user.id}`, value ? "yes" : "no"); }
    catch { /* Browseropslag kan tijdelijk ontbreken. */ }
  }
  return pushChoice() === "yes";
}
function registerPushSubscription(subscription) {
  const userId = state.user?.id;
  return pushAction("subscribe", { subscription: subscription.toJSON(), device_id: pushDeviceId() }).then(result => {
    try { if (userId && state.user?.id === userId) localStorage.setItem("lief-push-subscription-owner", userId); } catch { /* Browseropslag kan ontbreken. */ }
    return result;
  });
}
async function pushRegistration() {
  await navigator.serviceWorker.register("/sw.js");
  return Promise.race([
    navigator.serviceWorker.ready,
    new Promise((_, reject) => setTimeout(() => reject(new Error("Service worker kon niet starten.")), 8000)),
  ]);
}
async function pushAction(action, payload = {}) {
  const result = await supa.functions.invoke("push", { body: { action, ...payload } });
  if (result.error || result.data?.error) throw new Error(result.data?.error || "Pushdienst is nog niet ingericht. Controleer de Edge Function.");
  return result.data;
}
async function loadNotificationSettings() {
  state.notificationError = "";
  state.notificationPreferences = null;
  if (!supa || !state.user) return;
  const userId = state.user.id;
  const request = ++state.pushRequest;
  const result = await supa.from("notification_preferences").select("*").eq("user_id", userId).maybeSingle();
  if (state.user?.id !== userId || request !== state.pushRequest) return;
  if (result.error) state.notificationError = "Meldingen zijn nog niet ingericht. Voer notifications.sql uit in Supabase.";
  else state.notificationPreferences = result.data || { user_id: state.user.id, ...defaultNotificationPreferences };
  if (supportsPush() && Notification.permission === "granted") {
    let subscription = null;
    try {
      const registration = await pushRegistration();
      subscription = await registration.pushManager.getSubscription();
      if (state.user?.id !== userId || request !== state.pushRequest) return;
      let owner = null;
      try { owner = localStorage.getItem("lief-push-subscription-owner"); } catch { /* Browseropslag kan ontbreken. */ }
      if (subscription && owner && owner !== userId) {
        await subscription.unsubscribe();
        subscription = null;
      }
      if (subscription && pushChoice() === null) pushOptedIn(true);
      if (!subscription && pushOptedIn()) {
        subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: vapidBytes() });
      }
      if (state.user?.id !== userId || request !== state.pushRequest) return;
      state.pushEnabled = pushOptedIn();
      if (subscription && state.pushEnabled) {
        await registerPushSubscription(subscription);
        if (state.user?.id !== userId || request !== state.pushRequest) return;
        state.pushReady = true;
      } else {
        state.pushReady = false;
        if (subscription) {
          try { await pushAction("unsubscribe", { endpoint: subscription.endpoint }); } catch (error) { console.error(error); }
          await subscription.unsubscribe();
        }
      }
    } catch (error) {
      if (state.user?.id !== userId || request !== state.pushRequest) return;
      console.error(error);
      state.pushEnabled = pushOptedIn();
      state.pushReady = false;
      state.notificationError ||= "De pushverbinding wordt opnieuw geprobeerd wanneer je de app opent.";
    }
  } else { state.pushEnabled = false; state.pushReady = false; }
}

async function loadNotifications() {
  if (!supa || !state.user) return;
  const userId = state.user.id;
  const request = ++state.notificationRequest;
  const result = await supa.from("notifications").select("id,category,title,body,target_url,created_at,read_at").eq("user_id", userId).order("created_at", { ascending: false });
  if (state.user?.id !== userId || request !== state.notificationRequest) return;
  if (result.error) {
    state.notificationsError = "Meldingen kunnen nog niet worden geladen. Controleer notifications.sql in Supabase.";
    refreshNotificationIndicator();
    return;
  }
  state.notificationsError = "";
  state.notifications = result.data || [];
  refreshNotificationIndicator();
}
function refreshNotificationIndicator() {
  const count = state.notifications.filter(item => !item.read_at).length;
  const bell = document.querySelector(".crew-notification-bell");
  if (bell) {
    bell.setAttribute("aria-label", `Meldingen, ${count} ongelezen`);
    const badge = bell.querySelector(".crew-notification-count");
    if (badge) { badge.textContent = count > 99 ? "99+" : String(count); badge.hidden = !count; }
  }
  if (currentRoute().page === "notifications" && state.profile) render();
}
function startNotificationChannel() {
  if (!supa || !state.user || state.notificationChannel) return;
  state.notificationChannel = supa.channel(`crew-notifications-${state.user.id}`)
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "notifications", filter: `user_id=eq.${state.user.id}` }, () => loadNotifications().catch(console.error))
    .on("postgres_changes", { event: "UPDATE", schema: "public", table: "notifications", filter: `user_id=eq.${state.user.id}` }, () => loadNotifications().catch(console.error))
    .subscribe(status => {
      if (status === "SUBSCRIBED") loadNotifications().catch(console.error);
      if (["CHANNEL_ERROR", "TIMED_OUT", "CLOSED"].includes(status) && state.user) {
        const failed = state.notificationChannel;
        setTimeout(() => {
          if (!state.user || state.notificationChannel !== failed) return;
          supa.removeChannel(failed);
          state.notificationChannel = null;
          startNotificationChannel();
          loadNotifications().catch(console.error);
        }, 3000);
      }
    });
}
function startDataChannel() {
  if (!supa || !state.user || state.dataChannel) return;
  let channel = supa.channel(`crew-data-${state.user.id}`);
  const tables = state.extensionsReady ? ["tasks", "documents", "shifts", "shift_roles", "shift_signups", "shift_swaps", "shift_feedback"] : ["tasks"];
  if (state.data?.overtime_requests) tables.push("overtime_requests");
  for (const table of tables) {
    for (const event of ["INSERT", "UPDATE"]) channel = channel.on("postgres_changes", { event, schema: "public", table }, () => {
      clearTimeout(state.dataRefreshTimer);
      state.dataRefreshTimer = setTimeout(() => refresh(true).catch(console.error), 180);
    });
  }
  state.dataChannel = channel.subscribe();
}
function safeNotificationTarget(value) {
  if (typeof value !== "string" || !value) return "/notifications";
  if (value.startsWith("#")) return `/${value}`;
  try {
    const url = new URL(value, location.origin);
    return url.origin === location.origin && url.pathname.startsWith("/") ? `${url.pathname}${url.search}${url.hash}` : "/notifications";
  } catch { return "/notifications"; }
}

function authRedirect(path) {
  const origin = window.LIEF_APP?.productionUrl;
  if (!origin || new URL(origin).protocol !== "https:") throw new Error("De productie-URL voor e-mail is niet ingesteld.");
  return new URL(path, origin).href;
}
function clearAuthCallback() { history.replaceState(null, "", location.pathname); }
function leaveAuth() { state.authMode = "login"; state.recoveryReady = false; history.replaceState(null, "", "/"); render(); }

function e(value) { return String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]); }
function icon(name, size = 20) {
  const p = {
    home: '<path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/><path d="M9 21v-7h6v7"/>',
    calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4M17 3v4M3 10h18"/>',
    ticket: '<path d="M3 7a2 2 0 0 0 2-2h14a2 2 0 0 0 2 2v3a2 2 0 0 0 0 4v3a2 2 0 0 0-2 2H5a2 2 0 0 0-2-2v-3a2 2 0 0 0 0-4V7Z"/>',
    room: '<rect x="3" y="4" width="18" height="17" rx="2"/><path d="M7 21v-9h10v9M8 8h8"/>',
    user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
    grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
    arrow: '<path d="M4 12h16m-6-6 6 6-6 6"/>',
    back: '<path d="M20 12H4m6-6-6 6 6 6"/>',
    check: '<path d="m5 12 4 4L19 6"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    users: '<path d="M16 20v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 20v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
    file: '<path d="M5 3h9l5 5v13H5z"/><path d="M14 3v6h5M8 14h8M8 18h6"/>',
    alert: '<path d="M12 3 2 21h20L12 3Z"/><path d="M12 9v5m0 3h.01"/>',
    refresh: '<path d="M20 11a8 8 0 1 0-2.3 6.1M20 4v7h-7"/>',
    bell: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9ZM10 21h4"/>',
  };
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p[name] || p.ticket}</svg>`;
}
function dateText(value, options = { weekday: "long", day: "numeric", month: "long", year: "numeric" }) { return new Intl.DateTimeFormat("nl-NL", options).format(new Date(`${value}T12:00:00`)); }
function dateTimeText(value) { return value ? new Intl.DateTimeFormat("nl-NL", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(value)) : ""; }
function todayIso() { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; }
function dayNumber(value) { return dateText(value, { day: "2-digit" }); }
function monthShort(value) { return dateText(value, { month: "short" }).replace(".", "").toUpperCase(); }
function timeText(value) { return String(value || "").slice(0, 5); }
function shiftTime(s) { return `${timeText(s.start_time)} — ${timeText(s.end_time)}`; }
const amsterdamFormatter = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Amsterdam", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
function amsterdamTime(date, time, preferLate = false) {
  const [year, month, day] = date.split("-").map(Number);
  const [hour, minute] = timeText(time).split(":").map(Number);
  const local = Date.UTC(year, month - 1, day, hour, minute);
  const candidates = [60, 120].map(offset => {
    const instant = local - offset * 60000;
    const parts = Object.fromEntries(amsterdamFormatter.formatToParts(instant).map(part => [part.type, Number(part.value)]));
    const wallTime = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
    return { instant, difference: wallTime - local };
  });
  const exact = candidates.filter(candidate => candidate.difference === 0);
  if (exact.length) return preferLate ? Math.max(...exact.map(candidate => candidate.instant)) : Math.min(...exact.map(candidate => candidate.instant));
  return candidates.filter(candidate => candidate.difference > 0).sort((a, b) => a.difference - b.difference)[0]?.instant ?? candidates[0].instant;
}
function shiftStart(shift) { return amsterdamTime(shift.date, shift.start_time); }
function shiftEnd(shift) {
  const date = new Date(`${shift.date}T12:00:00Z`);
  if (timeText(shift.end_time) <= timeText(shift.start_time)) date.setUTCDate(date.getUTCDate() + 1);
  return new Date(amsterdamTime(date.toISOString().slice(0, 10), shift.end_time, true));
}
function isCompleted(shift) { return shiftEnd(shift).getTime() < Date.now(); }
function plannedMinutes(shift) { return Math.round((shiftEnd(shift).getTime() - shiftStart(shift)) / 60000); }
function amsterdamIsoMinute(value) {
  const { year, month, day, hour, minute } = Object.fromEntries(amsterdamFormatter.formatToParts(value).map(part => [part.type, part.value]));
  return `${year}-${month}-${day}T${hour}:${minute}`;
}
function plannedTimes(shift) { return { start: shiftStart(shift), end: shiftEnd(shift).getTime() }; }
function requestTimes(request) { return { start: Date.parse(request.actual_start_at), end: Date.parse(request.actual_end_at) }; }
function overtimeOf(signup) { return state.data.overtime_by_signup?.get(signup.id); }
function workedTimes(signup, shift) {
  const request = overtimeOf(signup);
  return request?.status === "approved" ? requestTimes(request) : plannedTimes(shift);
}
function minutesBetween(start, end) { return Math.round((end - start) / 60000); }
function workedMinutes(signup, shift) {
  const request = overtimeOf(signup);
  if (request?.status === "approved") {
    const { start, end } = requestTimes(request);
    return minutesBetween(start, end);
  }
  return Number.isFinite(Number(signup.worked_minutes)) && signup.worked_minutes != null ? Number(signup.worked_minutes) : plannedMinutes(shift);
}
function hoursText(minutes) {
  const hours = Math.floor(minutes / 60), remainder = minutes % 60;
  return remainder ? `${hours ? `${hours} uur ` : ""}${remainder} min` : `${hours} uur`;
}
function hoursDate(date) { return dateText(date, { weekday: "short", day: "numeric", month: "short", year: "numeric" }); }
function hoursRange({ start, end }) {
  const [startDate, startTime] = amsterdamIsoMinute(start).split("T");
  const [endDate, endTime] = amsterdamIsoMinute(end).split("T");
  return `${startTime}–${endTime}${startDate === endDate ? "" : ` · eindigt ${hoursDate(endDate)}`}`;
}
function datedHoursRange(times) { return `${hoursDate(amsterdamIsoMinute(times.start).slice(0, 10))} · ${hoursRange(times)}`; }
function setOvertimeRequests(data, requests) {
  data.overtime_requests = requests;
  data.overtime_by_signup = new Map();
  for (const request of requests || []) {
    const previous = data.overtime_by_signup.get(request.signup_id);
    if (!previous || previous.status === "rejected" && (request.status !== "rejected" || request.created_at > previous.created_at)) {
      data.overtime_by_signup.set(request.signup_id, request);
    }
  }
}
function workedSignups(shift) { return signupsOf(shift.id); }
function feedbackOf(shiftId, userId) { return state.data.shift_feedback?.find(item => item.shift_id === shiftId && item.user_id === userId); }
function ratingOf(item) { return Number.isInteger(item?.rating) && item.rating >= 1 && item.rating <= 5 ? item.rating : null; }
function hearts(score) { return score ? `<span class="crew-rating-display" aria-label="${score} van 5 hartjes">${"♥".repeat(score)}<span>${"♡".repeat(5 - score)}</span></span>` : "—"; }
function isManager() { return state.profile?.role === "manager"; }
function firstName() { return state.profile?.full_name?.trim().split(/\s+/)[0] || "collega"; }
function profile(id) { return state.data?.profiles.find(p => p.id === id); }
function nameOf(id) { return profile(id)?.full_name || "Crewlid"; }
function eventOf(shift) { return state.data?.events.find(event => event.id === shift.event_id); }
function shiftOf(id) { return state.data?.shifts.find(shift => shift.id === id); }
function rolesOf(id) { return state.data?.shift_roles.filter(role => role.shift_id === id) || []; }
function signupsOf(id) { return state.data?.shift_signups.filter(item => item.shift_id === id && item.available) || []; }
function mySignup(id) { return state.data?.shift_signups.find(item => item.shift_id === id && item.user_id === state.user?.id); }
function tasksOf(id) { return state.data?.tasks.filter(task => task.shift_id === id) || []; }
function docsOf(id) { return state.data?.documents.filter(doc => doc.shift_id === id) || []; }
function occupancyOf(id) { return state.data?.occupancy.find(item => item.shift_id === id)?.signup_count || 0; }
function assignedOf(id) { return state.data?.occupancy.find(item => item.shift_id === id)?.assigned_count || 0; }
function roleAssigned(id, name) { return state.data?.role_occupancy.find(item => item.shift_id === id && item.role_name === name)?.assigned_count || 0; }
function openOf(shift) { return Math.max(0, shift.required_people - assignedOf(shift.id)); }
function shiftStatus(shift) {
  if (isCompleted(shift)) return ["Afgerond", "soft"];
  if (shift.published === false) return ["Concept", "pending"];
  const count = occupancyOf(shift.id);
  if (shift.required_people === 0) return ["Rollen ontbreken", "closed"];
  if (count >= shift.required_people && shift.required_people > 0) return ["Vol", "closed"];
  if (count >= shift.required_people * .8 && count > 0) return ["Bijna vol", "pending"];
  return ["Beschikbaar", "confirmed"];
}
function canRoom(shiftId) { return isManager() || Boolean(mySignup(shiftId)?.available); }
function orderedShifts() { return [...(state.data?.shifts || [])].sort((a, b) => `${a.date}T${a.start_time}`.localeCompare(`${b.date}T${b.start_time}`)); }
function upcomingShifts() { const today = todayIso(); return orderedShifts().filter(shift => shift.date >= today && (isManager() || shift.published !== false)); }
function badge(text, tone = "soft") { return `<span class="crew-badge ${tone}">${e(text)}</span>`; }
function button(label, action, id = "", tone = "primary", extra = "") { return `<button type="button" class="crew-button ${tone}" data-action="${action}" ${id ? `data-id="${e(id)}"` : ""} ${extra}><span>${e(label)}</span><span class="crew-button-icon">${icon("arrow", 17)}</span></button>`; }
function go(path) { const target = `#${path}`; if (location.pathname.startsWith("/auth/")) history.replaceState(null, "", "/"); if (location.hash === target) render(); else location.hash = target; window.scrollTo({ top: 0, behavior: "instant" }); }
function goPath(path) { history.pushState(null, "", path); render(); window.scrollTo({ top: 0, behavior: "instant" }); }
function openSignup(id) {
  const signup = mySignup(id);
  state.draftShift = id;
  state.firstRole = signup?.preferred_role || "";
  state.secondRole = signup?.second_preference || "";
  state.available = signup?.available ?? true;
  go(`signup/${id}`);
}
function currentRoute() {
  if (location.hash && !location.hash.includes("=")) {
    const [page = "home", id, tab, itemId] = location.hash.replace(/^#\/?/, "").split("/");
    return { page: page || "home", id, tab, itemId };
  }
  const parts = location.pathname.split("/").filter(Boolean);
  const query = new URLSearchParams(location.search);
  if (parts[0] === "events" && parts[2] === "shifts" && parts[3]) return { page: "room", id: parts[3], eventId: parts[1], tab: ({ tasks: "taken", crew: "crew", documents: "documenten" })[query.get("tab")] || "overzicht", itemId: query.get("task") };
  if (parts[0] === "my-shifts" && parts[1]) return { page: "room", id: parts[1], tab: "overzicht" };
  if (parts[0] === "planning" && query.get("shift")) return { page: "signup", id: query.get("shift") };
  if (parts[0] === "notifications") return { page: "notifications" };
  if (parts[0] === "planning") return { page: "planning" };
  return { page: "home" };
}
function toast(message) {
  state.toast = message;
  render();
  if (!state.profile) requestAnimationFrame(() => root.querySelector(".crew-auth-notice")?.scrollIntoView({ block: "nearest" }));
}
function getError(error) {
  if (error?.code === "23505") return "Dit onderdeel bestaat al.";
  if (["42P01", "42703", "PGRST204", "PGRST205"].includes(error?.code)) return "De nieuwe database-onderdelen ontbreken nog. Voer de nieuwste Supabase-migraties uit.";
  if (/invalid login credentials/i.test(error?.message || "")) return "E-mailadres of wachtwoord klopt niet.";
  if (/email not confirmed/i.test(error?.message || "")) return "Bevestig eerst je e-mailadres.";
  if (/email_address_not_authorized|email address not authorized/i.test(`${error?.code || ""} ${error?.message || ""}`)) return "Dit e-mailadres kan nog geen mail ontvangen. Vraag de beheerder om de e-mailinstellingen te controleren.";
  if (/password should be at least|weak password/i.test(error?.message || "")) return "Kies een sterker wachtwoord van minimaal 8 tekens.";
  if (/user already registered/i.test(error?.message || "")) return "Dit e-mailadres heeft al een account. Log in of herstel je wachtwoord.";
  if (/rate limit|too many requests|over_email_send_rate_limit/i.test(`${error?.code || ""} ${error?.message || ""}`)) return "Er zijn te veel pogingen. Probeer het later opnieuw.";
  if (/failed to fetch|networkerror|network request failed/i.test(error?.message || "")) return "Geen verbinding met Supabase. Controleer je internetverbinding en probeer opnieuw.";
  if (error?.name === "Error" && error.message) return error.message;
  return "Er is iets misgegaan. Probeer opnieuw.";
}
async function run(work) {
  if (state.busy) return;
  state.busy = true;
  try { await work(); } catch (error) { console.error(error); toast(getError(error)); }
  finally { state.busy = false; }
}
function runAuthSubmit(form, pendingLabel, work) {
  const button = form.querySelector('button[type="submit"]');
  const label = button.querySelector("span");
  const originalLabel = label.textContent;
  button.disabled = true;
  label.textContent = pendingLabel;
  return run(work).finally(() => {
    if (button.isConnected) { button.disabled = false; label.textContent = originalLabel; }
  });
}

async function loadAllRows(table, columns, client = supa) {
  const rows = [];
  while (true) {
    const result = await client.from(table).select(columns, { count: "exact" }).order("id").range(rows.length, rows.length + 499);
    if (result.error) throw result.error;
    const page = result.data || [];
    rows.push(...page);
    if (!page.length || result.count != null && rows.length >= result.count || result.count == null && page.length < 500) return { data: rows, error: null };
  }
}
async function loadData() {
  if (!supa) {
    const d = state.data;
    d.occupancy = d.shifts.map(shift => ({ shift_id: shift.id, signup_count: d.shift_signups.filter(x => x.shift_id === shift.id && x.available).length, assigned_count: d.shift_signups.filter(x => x.shift_id === shift.id && x.available && x.assigned_role).length }));
    d.role_occupancy = d.shift_roles.map(role => ({ shift_id: role.shift_id, role_name: role.name, assigned_count: d.shift_signups.filter(x => x.shift_id === role.shift_id && x.available && x.assigned_role === role.name).length }));
    const ownSignups = new Set(d.shift_signups.filter(signup => signup.user_id === state.user.id).map(signup => signup.id));
    setOvertimeRequests(d, isManager() ? demoOvertimeRequests : demoOvertimeRequests.filter(request => ownSignups.has(request.signup_id)));
    return;
  }
  const tables = ["profiles", "events", "shifts", "shift_roles", "shift_signups", "tasks", "documents"];
  const queries = tables.map(table => {
    const columns = table === "profiles" ? "id,full_name,role,avatar_url" : "*";
    return ["events", "shifts", "shift_signups"].includes(table) || table === "profiles" && isManager()
      ? loadAllRows(table, columns) : supa.from(table).select(columns);
  });
  const userId = state.user.id, sequence = ++dataLoadSequence;
  const [results, extra, overtime] = await Promise.all([
    Promise.all([...queries, supa.rpc("shift_occupancy"), supa.rpc("shift_role_occupancy")]),
    Promise.all([supa.from("shift_swaps").select("*"), supa.from("shift_feedback").select("*")]),
    loadAllRows("overtime_requests", "*").catch(error => {
      if (!["42P01", "PGRST205"].includes(error.code)) throw error;
      return { data: null };
    }),
  ]);
  if (state.user?.id !== userId || sequence < dataAppliedSequence) return;
  results.forEach(result => { if (result.error) throw result.error; });
  const data = Object.fromEntries(tables.map((table, index) => [table, results[index].data || []]));
  data.occupancy = results[tables.length].data || [];
  data.role_occupancy = results[tables.length + 1].data || [];
  data.shift_swaps = extra[0].error ? [] : extra[0].data || [];
  data.shift_feedback = extra[1].error ? [] : extra[1].data || [];
  setOvertimeRequests(data, overtime.data);
  const extensionsReady = extra.every(result => !result.error);
  const subscriptionsChanged = extensionsReady !== state.extensionsReady || Boolean(overtime.data) !== Boolean(state.data?.overtime_requests);
  dataAppliedSequence = sequence;
  state.data = data;
  state.extensionsReady = extensionsReady;
  if (state.dataChannel && subscriptionsChanged) { await supa.removeChannel(state.dataChannel); state.dataChannel = null; startDataChannel(); }
}
async function refresh(preserveOvertimeForm = false) {
  await loadData();
  if (!preserveOvertimeForm || !root.querySelector('[data-form="overtime"]')) render();
}
async function refreshCurrent() {
  if (state.refreshing) return;
  state.refreshing = true;
  const button = document.querySelector('[data-action="refresh-page"]');
  if (button) { button.disabled = true; button.querySelector("span").textContent = "Verversen…"; }
  try { await Promise.all([loadData(), loadNotifications()]); render(); }
  catch (error) { console.error(error); toast(`Verversen mislukt: ${getError(error)}`); }
  finally { state.refreshing = false; }
}
function refreshButton() { return `<button type="button" class="crew-refresh-button" data-action="refresh-page" aria-label="Gegevens verversen" ${state.refreshing ? "disabled" : ""}>${icon("refresh", 18)}<span>${state.refreshing ? "Verversen…" : "Ververs"}</span></button>`; }
function orderedTasks(shiftId) {
  return tasksOf(shiftId).sort((a, b) => ({ urgent: 0, belangrijk: 1, normaal: 2 }[a.priority] - { urgent: 0, belangrijk: 1, normaal: 2 }[b.priority]) || ({ "te doen": 0, bezig: 1, klaar: 2 }[a.status] - { "te doen": 0, bezig: 1, klaar: 2 }[b.status]));
}
function paintTaskRegion(shiftId) {
  const route = currentRoute();
  if (route.page !== "room" || route.id !== shiftId || route.tab !== "taken") return;
  const tasks = orderedTasks(shiftId);
  const list = document.getElementById("task-list");
  const count = document.getElementById("task-open-count");
  if (list) list.innerHTML = tasks.length ? tasks.map(task => taskCard(task)).join("") : empty("Geen taken", "Voor deze shift staan nog geen taken klaar.");
  if (count) count.textContent = `${tasks.filter(task => task.status !== "klaar").length} open`;
  if (route.itemId) document.getElementById(`task-${route.itemId}`)?.scrollIntoView({ block: "center" });
}
function paintTaskRefreshState(message = "") {
  const button = document.getElementById("task-refresh");
  const status = document.getElementById("task-refresh-status");
  if (button) { button.disabled = state.taskRefreshing; button.setAttribute("aria-busy", String(state.taskRefreshing)); }
  if (status) status.textContent = message || (state.taskRefreshing ? "Taken verversen…" : "");
}
async function refreshTasks(shiftId) {
  if (!state.data) return;
  if (state.taskRefreshPromise && state.taskRefreshId === shiftId) return state.taskRefreshPromise;
  state.taskRefreshId = shiftId;
  state.taskRefreshing = true;
  paintTaskRefreshState();
  const work = (async () => {
    try {
      if (supa) {
        const result = await supa.from("tasks").select("*").eq("shift_id", shiftId);
        if (result.error) throw result.error;
        state.data.tasks = state.data.tasks.filter(task => task.shift_id !== shiftId).concat(result.data || []);
      }
      paintTaskRegion(shiftId);
      if (state.taskRefreshId === shiftId) paintTaskRefreshState("Taken bijgewerkt");
    } catch (error) {
      console.error(error);
      if (state.taskRefreshId === shiftId) paintTaskRefreshState("Verversen mislukt. Probeer opnieuw.");
    } finally {
      if (state.taskRefreshId === shiftId) {
        state.taskRefreshing = false;
        state.taskRefreshPromise = null;
        const button = document.getElementById("task-refresh");
        if (button) { button.disabled = false; button.setAttribute("aria-busy", "false"); }
      }
    }
  })();
  state.taskRefreshPromise = work;
  return work;
}
async function bootstrap() {
  if (configured && !supa) { root.innerHTML = `<div class="crew-gateway"><h1>Verbinding niet beschikbaar</h1><p>De Supabase-bibliotheek kon niet geladen worden. Controleer je internetverbinding.</p></div>`; return; }
  if (!configured) { render(); return; }
  const sessionResult = await supa.auth.getSession();
  if (sessionResult.error) {
    if (location.pathname === "/auth/reset-password" || location.pathname === "/auth/confirmed") {
      state.authMode = location.pathname === "/auth/reset-password" ? "reset-invalid" : "confirmed-error";
      render(); return;
    }
    root.innerHTML = `<div class="crew-gateway"><h1>Verbinding mislukt</h1><p>${e(getError(sessionResult.error))}</p></div>`; return;
  }
  if (location.pathname === "/auth/confirmed") {
    const callbackError = new URLSearchParams(location.search).get("error") || new URLSearchParams(location.hash.slice(1)).get("error");
    const verified = !callbackError && authCallbackPresent && sessionResult.data.session ? await supa.auth.getUser() : null;
    state.authMode = verified?.data?.user?.email_confirmed_at ? "confirmed" : "confirmed-error";
    if (state.authMode === "confirmed") clearAuthCallback();
    render();
    return;
  }
  if (location.pathname === "/auth/reset-password") {
    state.recoveryReady = Boolean(sessionResult.data.session && (state.recoveryReady || authCallbackPresent && authCallbackType === "recovery"));
    state.authMode = state.recoveryReady ? "reset" : "reset-invalid";
    if (state.recoveryReady) clearAuthCallback();
    render();
    return;
  }
  if (!sessionResult.data.session) { state.user = null; state.profile = null; state.data = null; render(); return; }
  const { data, error } = await supa.auth.getUser();
  if (error || !data?.user) { root.innerHTML = `<div class="crew-gateway"><h1>Sessie verlopen</h1><p>Log opnieuw in om verder te gaan.</p><button class="crew-button secondary" data-action="logout" type="button">Uitloggen</button></div>`; return; }
  state.user = data.user;
  const result = await supa.from("profiles").select("id,full_name,role,avatar_url").eq("id", state.user.id).single();
  if (result.error) { root.innerHTML = `<div class="crew-gateway"><h1>Profiel ontbreekt</h1><p>Voer eerst schema.sql uit in Supabase en meld je opnieuw aan.</p><button class="crew-button secondary" data-action="logout" type="button">Uitloggen</button></div>`; return; }
  state.profile = result.data;
  await loadData();
  await loadNotificationSettings();
  await loadNotifications();
  startNotificationChannel();
  startDataChannel();
  if (location.pathname === "/" && !location.hash && isManager()) go("manager");
  else render();
}

function logo() { return `<img class="crew-logo" src="/design-references/image copy Lief Logo 2.png" alt="LIEF Amsterdam" />`; }
function navItems() { return [["home", "Home", "home"], ["planning", "Planning", "calendar"], ["shifts", "Mijn shifts", "ticket"], ["rooms", "Eventruimte", "room"], ["profile", "Profiel", "user"], ...(isManager() ? [["manager", "Manager", "grid"]] : [])]; }
function nav(active, mobile = false) {
  return `<nav class="${mobile ? "crew-bottom-nav" : "crew-desktop-nav"}" aria-label="Hoofdnavigatie">${navItems().map(([path, label, symbol]) => `<a href="#${path}" class="${active === path ? "active" : ""}" aria-current="${active === path ? "page" : "false"}">${icon(symbol, mobile ? 18 : 17)}<span>${e(label)}</span></a>`).join("")}</nav>`;
}
function shell(content, active = "home") {
  const demo = !configured ? `<span class="crew-demo-label">DEMO · voorbeeldgegevens</span>` : "";
  const unread = state.notifications.filter(item => !item.read_at).length;
  return `<div class="crew-shell"><header class="crew-header"><a href="#home" class="crew-brand" aria-label="LIEF Amsterdam, naar home">${logo()}<span class="crew-brand-copy"><strong>CREW APP</strong><small>LIEF AMSTERDAM</small></span></a>${nav(active)}<div class="crew-header-end">${demo}<a class="crew-notification-bell ${active === "notifications" ? "active" : ""}" href="#notifications" aria-label="Meldingen, ${unread} ongelezen">${icon("bell", 22)}<span class="crew-notification-count" ${unread ? "" : "hidden"}>${unread > 99 ? "99+" : unread}</span></a><span class="crew-avatar" aria-label="${e(state.profile?.full_name)}">${e(firstName().slice(0, 1).toUpperCase())}</span></div></header><main class="crew-main" id="main-content">${content}</main>${nav(active, true)}${state.toast ? `<div class="toast" role="status">${e(state.toast)}</div>` : ""}</div>`;
}
function heading(eyebrow, title, description = "") { return `<div class="crew-heading"><span class="eyebrow">${e(eyebrow)}</span><h1>${e(title)}</h1>${description ? `<p>${e(description)}</p>` : ""}</div>`; }
function empty(title, description, action = "", label = "") { return `<div class="crew-empty"><span class="crew-empty-icon">✦</span><h2>${e(title)}</h2><p>${e(description)}</p>${action ? button(label, "go", action) : ""}</div>`; }

function gateway() {
  const mode = state.authMode;
  const titles = { login: "Welkom bij de crew.", signup: "Maak je account.", resend: "Bevestigingsmail opnieuw sturen.", forgot: "Wachtwoord vergeten?", reset: "Kies een nieuw wachtwoord.", "reset-loading": "Herstellink controleren.", "reset-invalid": "Herstellink verlopen.", "reset-success": "Wachtwoord aangepast", "confirmed-loading": "Bevestiging controleren.", confirmed: "E-mailadres bevestigd", "confirmed-error": "Bevestigingslink ongeldig." };
  const descriptions = { login: "Planning, taken en alle informatie voor jouw event op één plek.", signup: "Meld je aan met je eigen e-mailadres. Je begint als medewerker.", resend: "Vul je e-mailadres in om een nieuwe bevestigingsmail aan te vragen.", forgot: "Vul je e-mailadres in. Als er een account bestaat, ontvang je een herstelmail.", reset: "Vul een nieuw wachtwoord in voor je account.", "reset-loading": "Even geduld terwijl we je herstellink controleren.", "reset-invalid": "Vraag een nieuwe herstellink aan via Wachtwoord vergeten.", "reset-success": "Je kunt nu opnieuw inloggen.", "confirmed-loading": "Even geduld terwijl we je e-mailadres controleren.", confirmed: "Je account is klaar voor gebruik.", "confirmed-error": "Ga terug naar inloggen of neem contact op met LIEF." };
  const emailInput = `<label>E-mailadres<input name="email" type="email" autocomplete="email" required /></label>`;
  const passwordInput = `<label>Wachtwoord<input name="password" type="password" autocomplete="current-password" required /></label>`;
  const newPasswordInputs = `<label>Nieuw wachtwoord<input name="password" type="password" autocomplete="new-password" minlength="8" required /></label><label>Herhaal wachtwoord<input name="password_confirm" type="password" autocomplete="new-password" minlength="8" required /></label>`;
  const submit = label => `<button type="submit" class="crew-button primary"><span>${label}</span><span class="crew-button-icon">${icon("arrow", 17)}</span></button>`;
  const link = (label, target) => `<button type="button" class="crew-auth-link" data-action="auth-mode" data-id="${target}">${label}</button>`;
  const forms = {
    login: `<form data-form="login" class="crew-form">${emailInput}${passwordInput}${submit("Inloggen")}</form><div class="crew-auth-links">${link("Account aanmaken", "signup")}${link("Wachtwoord vergeten?", "forgot")}${link("Bevestigingsmail opnieuw", "resend")}</div>`,
    signup: `<form data-form="signup" class="crew-form"><label>Volledige naam<input name="full_name" type="text" autocomplete="name" maxlength="100" required /></label>${emailInput}${newPasswordInputs}${submit("Account aanmaken")}</form><div class="crew-auth-links">${link("Ik heb al een account", "login")}${link("Bevestigingsmail opnieuw", "resend")}</div>`,
    resend: `<form data-form="resend" class="crew-form">${emailInput}${submit("Mail opnieuw sturen")}</form><div class="crew-auth-links">${link("Terug naar inloggen", "login")}</div>`,
    forgot: `<form data-form="forgot" class="crew-form">${emailInput}${submit("Stuur herstelmail")}</form><div class="crew-auth-links">${link("Terug naar inloggen", "login")}</div>`,
    reset: `<form data-form="reset" class="crew-form">${newPasswordInputs}${submit("Wachtwoord opslaan")}</form><div class="crew-auth-links">${link("Terug naar inloggen", "login")}</div>`,
    "reset-loading": "",
    "confirmed-loading": "",
    "reset-invalid": `${button("Naar inloggen", "auth-login")}`,
    "confirmed-error": `${button("Naar inloggen", "auth-login")}`,
    "reset-success": `${button("Naar inloggen", "auth-login")}`,
    confirmed: `${button("Naar inloggen", "auth-login")}`,
  };
  const managerNote = ["login", "signup"].includes(mode) ? '<p class="crew-gateway-note">Managerrechten worden door LIEF toegekend.</p>' : "";
  const notice = state.toast ? `<p class="crew-auth-notice" role="status">${e(state.toast)}</p>` : "";
  return `<div class="crew-gateway"><div class="crew-gateway-card">${logo()}<span class="eyebrow">LIEF AMSTERDAM · INTERNE CREW APP</span><h1>${configured ? titles[mode] : titles.login}</h1><p>${configured ? descriptions[mode] : descriptions.login}</p>${configured ? `${forms[mode] || ""}${notice}${managerNote}` : `<div class="crew-demo-options">${button("Bekijk als medewerker", "demo-employee")}${button("Bekijk als manager", "demo-manager", "", "secondary")}</div>${notice}<p class="crew-gateway-note">Demomodus met fictieve gegevens. Vul config.js in om Supabase te gebruiken.</p>`}</div></div>`;
}

function shiftCard(shift, options = {}) {
  const event = eventOf(shift), count = occupancyOf(shift.id), need = shift.required_people;
  const [status, tone] = shiftStatus(shift);
  const signup = mySignup(shift.id);
  const personal = signup?.available ? signup.assigned_role ? badge("Bevestigd", "confirmed") : badge("Aangemeld", "pending") : signup && !signup.available ? badge("Niet beschikbaar", "soft") : "";
  const title = event?.title || "Event";
  const themed = event?.subtitle?.includes("Willy Wonka");
  return `<article class="crew-shift-card ${themed ? "is-themed" : ""}"><div class="crew-date-block"><strong>${dayNumber(shift.date)}</strong><span>${monthShort(shift.date)}</span></div><div class="crew-shift-body"><div class="crew-card-top"><span class="eyebrow">${e(event?.type || "Event")} · ${e(shift.title)}</span>${badge(status, tone)}</div><h2>${e(title)}</h2>${event?.subtitle ? `<p class="crew-subtitle">${e(event.subtitle)}</p>` : ""}${personal ? `<div class="crew-personal-status">${personal}</div>` : ""}<div class="crew-shift-meta"><span>${icon("clock", 15)}${e(shiftTime(shift))}</span><span>${icon("users", 15)}${count} / ${need} aangemeld</span></div>${button(options.room ? "Open eventruimte" : options.manage ? "Shift beheren" : signup?.available ? "Bekijk aanmelding" : "Bekijk shift", options.room ? "room" : options.manage ? "manage-shift" : "signup", shift.id, options.room ? "secondary" : "primary")}</div></article>`;
}

function homePage() {
  const own = upcomingShifts().filter(shift => mySignup(shift.id)?.available);
  const next = own[0];
  const urgent = state.data.tasks.filter(task => task.priority === "urgent" && task.status !== "klaar" && canRoom(task.shift_id));
  const availableCount = upcomingShifts().filter(shift => !mySignup(shift.id)?.available && occupancyOf(shift.id) < shift.required_people).length;
  return shell(`<div class="crew-home-hero"><span class="eyebrow">GOED OM JE TE ZIEN, ${e(firstName().toUpperCase())}</span><h1>Jouw volgende<br><em>event.</em></h1><div class="crew-home-actions">${button("Bekijk planning", "go", "planning")}${refreshButton()}</div></div><div class="crew-home-shortcuts"><a href="#planning">${availableCount} beschikbare shifts ${icon("arrow",15)}</a><a href="#${next ? `room/${next.id}/documenten` : "rooms"}">${next ? `${docsOf(next.id).length} documenten` : "Documenten"} ${icon("arrow",15)}</a></div><div class="crew-home-grid"><section><div class="crew-section-head"><h2>Jouw volgende shift</h2><a href="#shifts">Alle shifts ${icon("arrow", 15)}</a></div>${next ? shiftCard(next, { room: true }) : empty("Nog geen shift gepland", "Bekijk de planning en meld je aan voor een shift.", "planning", "Bekijk planning")}</section><section><div class="crew-section-head"><h2>Nu belangrijk</h2><a href="#rooms">Eventruimtes ${icon("arrow", 15)}</a></div>${urgent.length ? urgent.slice(0, 3).map(task => taskCard(task, true)).join("") : `<div class="crew-info-card"><h3>Geen urgente taken.</h3><p>Nieuwe taken voor jouw shifts verschijnen hier.</p></div>`}</section></div>`, "home");
}

function planningPage() {
  const list = upcomingShifts().filter(shift => state.filter === "alles" || state.filter === "mijn" && mySignup(shift.id)?.available || state.filter === "vrij" && occupancyOf(shift.id) < shift.required_people);
  return shell(`${heading("CREWPLANNING", "Kies jouw shift.", "Alle aankomende events en diensten op één plek.")}<div class="crew-section-head">${refreshButton()}<a href="#marketplace">Dienstenmarktplaats ${icon("arrow", 15)}</a></div><div class="crew-filter-row">${[["alles", "Alle shifts"], ["vrij", "Beschikbaar"], ["mijn", "Mijn aanmeldingen"]].map(([id, label]) => `<button type="button" class="crew-filter ${state.filter === id ? "active" : ""}" data-action="filter" data-id="${id}">${label}</button>`).join("")}</div><div class="crew-shift-grid">${list.length ? list.map(shift => shiftCard(shift)).join("") : empty("Geen shifts gevonden", "Kies een ander filter om meer shifts te zien.")}</div>`, "planning");
}

function signupPage(shift) {
  const event = eventOf(shift), signup = mySignup(shift.id), roles = rolesOf(shift.id), full = occupancyOf(shift.id) >= shift.required_people;
  const first = state.firstRole;
  const second = state.secondRole;
  const available = state.available;
  return shell(`<a class="crew-back" href="#planning">${icon("back", 16)} Terug naar planning</a><div class="crew-detail-grid"><section><div class="crew-detail-hero ${event.subtitle?.includes("Willy Wonka") ? "is-themed" : ""}"><div class="crew-detail-date"><strong>${dayNumber(shift.date)}</strong><span>${monthShort(shift.date)}</span></div><span class="eyebrow">${e(event.type)} · ${e(shift.title)}</span><h1>${e(event.title)}</h1>${event.subtitle ? `<h2>${e(event.subtitle)}</h2>` : ""}<p>${e(event.description)}</p></div><div class="crew-facts"><div><span>Datum</span><strong>${e(dateText(shift.date))}</strong></div><div><span>Werktijd</span><strong>${e(shiftTime(shift))}</strong></div><div><span>Locatie</span><strong>${e(event.location)}</strong></div><div><span>Bezetting</span><strong>${occupancyOf(shift.id)} / ${shift.required_people} aangemeld</strong></div></div></section><section class="crew-white-panel"><div class="crew-section-head"><h2>Inschrijven</h2>${signup ? badge(signup.assigned_role ? "Bevestigd" : signup.available ? "Aangemeld" : "Niet beschikbaar", signup.assigned_role ? "confirmed" : "pending") : badge(shiftStatus(shift)[0], shiftStatus(shift)[1])}</div><p>Geef je beschikbaarheid en voorkeursrollen door. De manager maakt de indeling.</p><div class="crew-choice-row"><button type="button" class="crew-choice ${available ? "active" : ""}" data-action="available" data-id="yes" aria-pressed="${available}">Beschikbaar</button><button type="button" class="crew-choice ${!available ? "active" : ""}" data-action="available" data-id="no" aria-pressed="${!available}">Niet beschikbaar</button></div>${available ? `<div class="crew-form"><label>Eerste voorkeur<select id="first-role" data-action="first-role"><option value="">Kies een rol</option>${roles.map(role => `<option value="${e(role.name)}" ${first === role.name ? "selected" : ""}>${e(role.name)} · ${Math.max(0, role.required_count - roleAssigned(shift.id, role.name))} open</option>`).join("")}</select></label><label>Tweede voorkeur <small>(optioneel)</small><select id="second-role" data-action="second-role"><option value="">Geen tweede voorkeur</option>${roles.filter(role => role.name !== first).map(role => `<option value="${e(role.name)}" ${second === role.name ? "selected" : ""}>${e(role.name)}</option>`).join("")}</select></label></div>` : ""}<div class="crew-role-availability"><strong>Rollen en bezetting</strong>${roles.map(role => `<div><span>${e(role.name)}</span><span>${roleAssigned(shift.id, role.name)} / ${role.required_count} ingedeeld</span></div>`).join("")}</div>${full && !signup?.available ? `<p class="crew-alert">Deze shift is vol. Aanmelden is momenteel niet mogelijk.</p>` : ""}${button(signup ? "Aanmelding bijwerken" : "Inschrijven", "save-signup", shift.id, "primary", full && !signup?.available && available ? "disabled" : "")}${signup?.available ? `<a class="crew-text-link" href="#room/${shift.id}/overzicht">Open eventruimte ${icon("arrow", 16)}</a>` : ""}</section></div>`, "planning");
}

function myShiftsPage() {
  const own = orderedShifts().filter(shift => mySignup(shift.id)?.available);
  const future = own.filter(shift => !isCompleted(shift));
  const past = own.filter(isCompleted).reverse();
  return shell(`${heading("PERSOONLIJK ROOSTER", "Mijn shifts", "Alle diensten waarvoor jij je hebt aangemeld.")}<div class="crew-overview-link">${button("Mijn uren", "go", "hours")}</div><div class="crew-section-head"><h2>Aankomend</h2>${refreshButton()}</div><p><a class="crew-text-link" href="#marketplace">Bekijk dienstenmarktplaats ${icon("arrow", 15)}</a></p><div class="crew-shift-grid">${future.length ? future.map(shift => shiftCard(shift, { room: true })).join("") : empty("Nog geen aankomende shifts", "Bekijk de planning voor beschikbare diensten.", "planning", "Bekijk planning")}</div><div class="crew-section-head crew-past-title"><h2>Afgerond</h2></div><div class="crew-compact-list">${past.length ? past.map(shift => `<details class="crew-completed-item"><summary><span>${e(dateText(shift.date, { day: "numeric", month: "short" }))}</span><strong>${e(eventOf(shift)?.title || shift.title)}</strong><span>${e(shiftTime(shift))}</span><span>${feedbackOf(shift.id, state.user.id) ? "Feedback aanpassen" : "Feedback geven"}</span></summary><div class="crew-completed-body">${overtimeLink(shift, mySignup(shift.id))}${feedbackForm(shift)}</div></details>`).join("") : empty("Nog geen afgeronde shifts", "Na je eerste dienst kun je hier kort feedback geven.")}</div>`, "shifts");
}
function myHoursPage() {
  if (hoursFilterUser !== state.user.id) {
    hoursFilterUser = state.user.id;
    hoursYear = "";
    hoursMonth = "";
  }
  const shifts = new Map(state.data.shifts.map(shift => [shift.id, shift]));
  const allEntries = state.data.shift_signups.filter(signup => signup.user_id === state.user.id && signup.available).flatMap(signup => {
    const shift = shifts.get(signup.shift_id);
    if (!shift || !isCompleted(shift)) return [];
    const times = workedTimes(signup, shift);
    return [{ shift, signup, times, date: amsterdamIsoMinute(times.start).slice(0, 10) }];
  }).sort((a, b) => b.times.start - a.times.start);
  const years = [...new Set([amsterdamIsoMinute(Date.now()).slice(0, 4), ...allEntries.map(entry => entry.date.slice(0, 4))])].sort().reverse();
  const year = years.includes(hoursYear) ? hoursYear : "";
  const month = year ? hoursMonth : "";
  const period = month ? `${year}-${month}` : year;
  const entries = allEntries.filter(entry => entry.date.startsWith(period));
  const total = entries.reduce((sum, { signup, shift }) => sum + workedMinutes(signup, shift), 0);
  const option = (value, label, selected) => `<option value="${value}" ${value === selected ? "selected" : ""}>${e(label)}</option>`;
  const months = Array.from({ length: 12 }, (_, index) => String(index + 1).padStart(2, "0"));
  const filters = `<div class="crew-form crew-hours-filters">
    <label>Jaar<select data-action="hours-year">${option("", "Alle jaren", year)}${years.map(value => option(value, value, year)).join("")}</select></label>
    <label>Maand<select data-action="hours-month" ${year ? "" : "disabled"}>${option("", "Alle maanden", month)}${months.map(value => option(value, dateText(`2000-${value}-01`, { month: "long" }), month)).join("")}</select></label>
    ${refreshButton()}
  </div>`;
  const table = entries.length ? `<div class="crew-data-table crew-hours-table">
    <div class="crew-data-head"><span>Startdatum</span><span>Event · shift</span><span>Rol</span><span>Werktijd</span><span>Uren</span><span>Overuren</span></div>
    ${entries.map(({ shift, signup, times, date }) => `<div class="crew-data-row">
      <span data-label="Startdatum">${e(hoursDate(date))}</span>
      <strong data-label="Event">${e(eventOf(shift)?.title || shift.title)}${eventOf(shift) && eventOf(shift).title !== shift.title ? ` <small>· ${e(shift.title)}</small>` : ""}</strong>
      <span data-label="Rol">${e(signup.assigned_role || "Niet ingedeeld")}</span>
      <span data-label="Werktijd">${e(hoursRange(times))}</span>
      <strong data-label="Uren">${hoursText(workedMinutes(signup, shift))}</strong>
      <span class="crew-hours-action">${overtimeLink(shift, signup)}</span>
    </div>`).join("")}
  </div>` : empty("Geen gewerkte uren in deze periode", "Kies een andere periode of bekijk alle jaren.");
  return shell(`<a class="crew-back" href="#shifts">${icon("back", 16)} Terug naar mijn shifts</a>
    ${heading("PERSOONLIJK ROOSTER", "Mijn uren", "Een nachtdienst telt mee op de startdatum. Overuren tellen mee zodra je manager ze goedkeurt.")}
    ${filters}<div class="crew-hours-total"><span>Totaal gewerkt</span><strong>${hoursText(total)}</strong><small>${entries.length} ${entries.length === 1 ? "shift" : "shifts"}</small></div>
    ${configured && !state.data.overtime_requests ? `<p class="crew-alert">Overuren doorgeven is nog niet beschikbaar.</p>` : ""}${table}`, "shifts");
}
const overtimeStatuses = {
  pending: ["Wacht op goedkeuring", "pending"],
  approved: ["Goedgekeurd", "confirmed"],
  rejected: ["Afgewezen", "open"],
};
function overtimeLink(shift, signup) {
  if (!state.data.overtime_requests || shift.published === false) return "";
  const request = overtimeOf(signup);
  return `<a class="crew-overtime-link" href="#hours/${e(shift.id)}">${request ? badge(...overtimeStatuses[request.status]) : "Overuren doorgeven"}${icon("arrow", 15)}</a>`;
}
function myOvertimePage(shift) {
  const signup = shift && mySignup(shift.id);
  const back = `<a class="crew-back" href="#hours">${icon("back", 16)} Terug naar mijn uren</a>`;
  if (!signup?.available || shift.published === false || !isCompleted(shift) || !state.data.overtime_requests) {
    return shell(back + empty("Geen overuren beschikbaar", "Overuren doorgeven kan bij je eigen afgeronde shifts."), "shifts");
  }
  const planned = plannedTimes(shift);
  const request = overtimeOf(signup);
  const entered = request ? requestTimes(request) : planned;
  const summary = request ? `<div class="crew-overtime-status">${badge(...overtimeStatuses[request.status])}
    <p>Doorgegeven: <strong>${e(datedHoursRange(entered))}</strong> · ${hoursText(request.extra_minutes)} extra</p>
  </div>` : "";
  const form = !request || request.status === "rejected" ? `<form class="crew-form" data-form="overtime" data-id="${e(shift.id)}">
      <div class="crew-overtime-fields">
        <label>Werkelijke start<input type="datetime-local" name="actual_start" value="${amsterdamIsoMinute(entered.start)}" required></label>
        <label>Werkelijk einde<input type="datetime-local" name="actual_end" value="${amsterdamIsoMinute(entered.end)}" required></label>
      </div>
      <label>Toelichting <small>(optioneel)</small><textarea name="note" maxlength="300">${e(request?.note || "")}</textarea></label>
      <p class="crew-alert" data-overtime-error role="alert" hidden></p>
      <button type="submit" class="crew-button primary"><span>${request ? "Opnieuw indienen" : "Overuren indienen"}</span><span class="crew-button-icon">${icon("arrow", 17)}</span></button>
    </form>` : "";
  const eventTitle = eventOf(shift)?.title || shift.title;
  return shell(`${back}${heading("MIJN UREN", "Overuren", eventTitle === shift.title ? shift.title : `${eventTitle} · ${shift.title}`)}
    <section class="crew-white-panel crew-overtime-panel">
      <h2>Geplande shift</h2><p>${e(datedHoursRange(planned))} · ${hoursText(plannedMinutes(shift))}</p>
      ${summary}${form}
    </section>`, "shifts");
}
function swapForShift(shiftId) { return state.data.shift_swaps?.find(x => x.shift_id === shiftId && x.from_user === state.user?.id && !["approved", "rejected", "withdrawn"].includes(x.status)); }
function offerableShifts() {
  return orderedShifts().filter(shift => !isCompleted(shift) && shift.published !== false && mySignup(shift.id)?.available && !swapForShift(shift.id));
}
function marketplacePage() {
  const offers = (state.data.shift_swaps || []).filter(x => ["offered", "interested", "pending"].includes(x.status) && shiftOf(x.shift_id) && !isCompleted(shiftOf(x.shift_id)));
  const own = isManager() ? [] : offerableShifts();
  const offerForm = !isManager() && state.marketplaceOfferOpen && own.length ? `<form class="crew-white-panel crew-form crew-market-offer" data-form="offer-swap"><div class="crew-section-head"><h2>Welke shift wil je aanbieden?</h2><button type="button" class="crew-small-button" data-action="toggle-market-offer">Sluiten</button></div><label>Mijn aangemelde shift<select name="shift_id" required>${own.map(shift => { const signup = mySignup(shift.id); return `<option value="${e(shift.id)}">${e(eventOf(shift)?.title || "Event")} · ${e(shift.title)} · ${e(dateText(shift.date, { day: "numeric", month: "short" }))} · ${e(shiftTime(shift))}${signup.assigned_role ? ` · ${e(signup.assigned_role)}` : " · nog niet ingedeeld"}</option>`; }).join("")}</select></label><label>Opmerking <small>(optioneel)</small><textarea name="note" maxlength="300" placeholder="Wat moet je collega weten?"></textarea></label><p>Een collega kan interesse tonen. De manager moet de overname eerst goedkeuren.</p><button type="submit" class="crew-button primary"><span>Shift aanbieden</span><span class="crew-button-icon">${icon("arrow", 17)}</span></button></form>` : "";
  return shell(`<a class="crew-back" href="#planning">${icon("back", 16)} Terug naar planning</a>${heading("CREW", "Dienstenmarktplaats", "Een dienst overnemen kan pas na goedkeuring van de manager.")}${configured && !state.extensionsReady ? `<p class="crew-alert">De dienstenmarktplaats is nog niet geactiveerd in Supabase.</p>` : ""}${!isManager() ? `<div class="crew-market-action">${button("Shift opgeven om te ruilen", "toggle-market-offer", "", "primary", own.length && (!configured || state.extensionsReady) ? "" : "disabled")}${!own.length ? `<p>Je hebt geen andere aankomende shifts om aan te bieden.</p>` : ""}</div>${offerForm}` : ""}<div class="crew-section-head"><h2>${offers.length} aangeboden</h2>${refreshButton()}</div><div class="crew-shift-grid">${offers.length ? offers.map(x => { const shift = shiftOf(x.shift_id), event = eventOf(shift); return `<article class="crew-white-panel crew-market-card"><span class="eyebrow">${e(dateText(shift.date))} · ${e(shiftTime(shift))}</span><h2>${e(event?.title || "Event")}</h2><p>Rol of voorkeur: <strong>${e(x.role)}</strong></p>${x.note ? `<p>${e(x.note)}</p>` : ""}${isManager() ? `<p>${e(nameOf(x.from_user))} → ${e(x.to_user ? nameOf(x.to_user) : "Nog geen vervanger")}</p>${x.to_user ? `${button("Ruil goedkeuren", "approve-swap", x.id)}${button("Afwijzen", "reject-swap", x.id, "secondary")}` : badge("Aangeboden", "pending")}` : x.from_user === state.user.id ? `${badge("Jouw aanbod", "soft")}${button("Aanbod intrekken", "withdraw-swap", x.id, "secondary")}` : x.to_user === state.user.id ? badge("Wacht op manager", "pending") : !x.to_user && !mySignup(shift.id)?.available ? button("Ik kan deze dienst overnemen", "interest-swap", x.id) : ""}</article>`; }).join("") : empty("Geen aangeboden diensten", "Nieuwe diensten verschijnen hier zodra een collega er een aanbiedt.")}</div>`, "planning");
}
function feedbackForm(shift) {
  const item = state.data.shift_feedback?.find(x => x.shift_id === shift.id && x.user_id === state.user.id);
  const rating = ratingOf(item) || 0;
  return `<form data-form="feedback" data-id="${e(shift.id)}" class="crew-form crew-feedback"><h3>Hoe was je shift?</h3><fieldset class="crew-heart-field"><legend>Beoordeling</legend><div class="crew-heart-options">${[1, 2, 3, 4, 5].map(score => `<button type="button" class="crew-heart ${score <= rating ? "active" : ""}" data-action="select-heart" data-score="${score}" aria-label="${score} ${score === 1 ? "hartje" : "hartjes"}" aria-pressed="${score === rating}"><span aria-hidden="true">${score <= rating ? "♥" : "♡"}</span></button>`).join("")}</div></fieldset><input type="hidden" name="rating" value="${rating}"/><label>Wil je nog iets meegeven?<textarea name="feedback_text" maxlength="1000" placeholder="Schrijf hier je feedback">${e(item?.feedback_text ?? item?.text ?? "")}</textarea></label><button class="crew-button primary" type="submit"><span>Feedback versturen</span><span class="crew-button-icon">${icon("check", 17)}</span></button></form>`;
}

function roomsPage() {
  const accessible = upcomingShifts().filter(shift => canRoom(shift.id));
  return shell(`${heading("OPERATIE", "Eventruimte", "Briefing, taken, crew en documenten per shift.")}<div class="crew-shift-grid">${accessible.length ? accessible.map(shift => shiftCard(shift, { room: true })).join("") : empty("Nog geen eventruimte", "Meld je aan voor een shift om toegang te krijgen.", "planning", "Bekijk planning")}</div>`, "rooms");
}

function profilePage() {
  const status = state.pushEnabled && window.Notification?.permission === "granted" ? state.pushReady ? "Meldingen staan aan" : "Meldingen worden hersteld" : "Meldingen staan uit";
  const pushSupport = supportsPush();
  const settings = configured ? `<section class="crew-white-panel crew-notifications"><div class="crew-section-head"><h2>Meldingen</h2>${badge(status, state.pushReady ? "confirmed" : "soft")}</div><p>Ontvang bericht over je shifts, taken en belangrijke eventinformatie. De keuzes hieronder regelen push; meldingen in de app blijven zichtbaar.</p>${state.notificationError ? `<p class="crew-alert">${e(state.notificationError)}</p>` : ""}${pushSupport ? `${state.pushEnabled ? button("Meldingen uitschakelen", "disable-push", "", "secondary") : button("Meldingen inschakelen", "enable-push")}${state.pushReady ? button("Stuur testmelding", "test-push", "", "secondary") : ""}` : `<p class="crew-form-hint">Pushmeldingen worden op deze browser of dit apparaat niet ondersteund. Op iPhone werkt dit na toevoegen aan het beginscherm.</p>`}<div class="crew-notification-options">${notificationChoices.map(([key, label]) => `<label class="crew-notification-option"><span>${e(label)}</span><input type="checkbox" data-action="notification-preference" data-id="${key}" ${state.notificationPreferences?.[key] !== false ? "checked" : ""} ${!state.notificationPreferences ? "disabled" : ""} aria-label="${e(label)}" /></label>`).join("")}</div></section>` : `<section class="crew-white-panel crew-notifications"><h2>Meldingen</h2><p>Meldingen zijn beschikbaar zodra Supabase is aangesloten.</p></section>`;
  return shell(`${heading("JOUW GEGEVENS", "Profiel")}<div class="crew-profile-card"><div class="crew-profile-avatar">${e(firstName().slice(0, 1).toUpperCase())}</div><div><h2>${e(state.profile.full_name)}</h2>${badge(isManager() ? "Manager" : "Medewerker", isManager() ? "lime" : "soft")}</div></div><div class="crew-white-panel crew-profile-details"><div class="crew-facts"><div><span>E-mailadres</span><strong>${e(state.user.email || "Demo-account")}</strong></div></div>${configured ? `<form class="crew-form" data-form="profile"><label>Volledige naam<input name="full_name" maxlength="100" value="${e(state.profile.full_name)}" required /></label><button class="crew-button primary" type="submit"><span>Naam opslaan</span><span class="crew-button-icon">${icon("check", 17)}</span></button></form>` : ""}${button(configured ? "Uitloggen" : "Terug naar demo-keuze", "logout", "", "secondary")}</div>${settings}`, "profile");
}

function notificationContext(notice) {
  const match = String(notice.target_url || "").match(/(?:\/shifts\/|#room\/|#signup\/|\?shift=)([0-9a-f-]{36})/i);
  const shift = match ? shiftOf(match[1]) : null;
  const event = shift ? eventOf(shift) : null;
  return event ? `${event.title} · ${dateText(shift.date, { day: "numeric", month: "short" })}` : "";
}
function notificationsPage() {
  const unread = state.notifications.filter(item => !item.read_at).length;
  const items = state.notifications.map(item => {
    const type = notificationChoices.find(([key]) => key === item.category)?.[1] || "Melding";
    const context = notificationContext(item);
    return `<article class="crew-notification-card ${item.read_at ? "" : "unread"}">
      <div class="crew-notification-card-head"><span class="eyebrow">${e(type)}</span>${!item.read_at ? badge("Nieuw", "lime") : badge("Gelezen", "soft")}</div>
      <h2>${e(item.title)}</h2><p>${e(item.body)}</p>
      ${context ? `<span class="crew-notification-context">${e(context)}</span>` : ""}
      <time datetime="${e(item.created_at)}">${e(dateTimeText(item.created_at))}</time>
      <div class="crew-notification-actions">${button("Open melding", "open-notification", item.id)}${!item.read_at ? `<button type="button" class="crew-small-button" data-action="read-notification" data-id="${e(item.id)}">Markeer als gelezen</button>` : ""}</div>
    </article>`;
  }).join("");
  return shell(`${heading("JOUW UPDATES", "Meldingen", "Alles over je shifts, taken en events op één plek.")}<div class="crew-section-head"><h2>${unread} ongelezen</h2><button type="button" class="crew-small-button" data-action="read-all-notifications" ${unread ? "" : "disabled"}>Alles als gelezen markeren</button></div>${state.notificationsError ? `<p class="crew-alert">${e(state.notificationsError)}</p>` : ""}<div class="crew-notification-grid">${items || empty("Nog geen meldingen", "Nieuwe updates verschijnen hier zodra ze voor jou klaarstaan.")}</div>`, "notifications");
}

function taskCard(task, compact = false) {
  const mine = task.assigned_to === state.user?.id;
  const detail = compact ? `<a class="crew-text-link" href="#room/${e(task.shift_id)}/taken">Bekijk taak ${icon("arrow", 15)}</a>` : `<div class="crew-task-actions">${!isManager() && !task.assigned_to && task.status !== "klaar" ? button("Claim taak", "claim-task", task.id) : ""}${!isManager() && mine && task.status === "te doen" ? button("Start taak", "start-task", task.id, "secondary") : ""}${!isManager() && mine && task.status !== "klaar" ? button("Afronden", "finish-task", task.id) : ""}${isManager() ? `<button type="button" class="crew-small-button" data-action="edit-task" data-id="${e(task.id)}">Wijzig</button><button type="button" class="crew-small-button danger" data-action="delete-task" data-id="${e(task.id)}">Verwijder</button>` : ""}</div>`;
  return `<article id="task-${e(task.id)}" class="crew-task-card priority-${e(task.priority)}"><div class="crew-task-top">${badge(task.priority === "urgent" ? "Urgent" : task.priority === "belangrijk" ? "Belangrijk" : "Normaal", task.priority)}${badge(task.status === "klaar" ? "Klaar" : task.status === "bezig" ? "Bezig" : "Te doen", task.status === "klaar" ? "confirmed" : "soft")}</div><h3>${e(task.title)}</h3>${!compact && task.description ? `<p>${e(task.description)}</p>` : ""}<div class="crew-task-assignee">${icon("user", 15)}${task.assigned_to ? `Toegewezen aan: <strong>${e(nameOf(task.assigned_to))}</strong>` : "Nog niet toegewezen"}</div>${!compact ? `<div class="crew-task-meta">Aangemaakt door ${e(nameOf(task.created_by))} · ${e(dateTimeText(task.created_at))}${task.completed_at ? ` · Afgerond ${e(dateTimeText(task.completed_at))}` : ""}${task.deadline_at ? ` · Deadline ${e(dateTimeText(task.deadline_at))}` : ""}</div>` : ""}${detail}</article>`;
}

function taskForm(shiftId) {
  const task = state.editTask ? state.data.tasks.find(item => item.id === state.editTask) : null;
  const people = signupsOf(shiftId);
  return `<form class="crew-task-form crew-white-panel" data-form="task" data-id="${e(shiftId)}" ${task ? `data-task="${e(task.id)}"` : ""}><div class="crew-section-head"><h2>${task ? "Taak wijzigen" : "Nieuwe taak"}</h2>${task ? `<button type="button" class="crew-small-button" data-action="cancel-edit">Annuleren</button>` : ""}</div><div class="crew-form"><label>Titel<input name="title" required maxlength="120" value="${e(task?.title || "")}" placeholder="Wat moet er gebeuren?" /></label><label>Omschrijving<textarea name="description" rows="3" maxlength="1000" placeholder="Praktische details">${e(task?.description || "")}</textarea></label><div class="crew-form-pair"><label>Prioriteit<select name="priority">${["normaal", "belangrijk", "urgent"].map(x => `<option value="${x}" ${task?.priority === x ? "selected" : ""}>${x[0].toUpperCase() + x.slice(1)}</option>`).join("")}</select></label><label>Status<select name="status">${["te doen", "bezig", "klaar"].map(x => `<option value="${x}" ${task?.status === x ? "selected" : ""}>${x[0].toUpperCase() + x.slice(1)}</option>`).join("")}</select></label></div><label>Toewijzen aan<select name="assigned_to"><option value="">Nog niet toegewezen</option>${people.map(x => `<option value="${e(x.user_id)}" ${task?.assigned_to === x.user_id ? "selected" : ""}>${e(nameOf(x.user_id))}</option>`).join("")}</select></label><label>Deadline <small>(optioneel)</small><input name="deadline_at" type="datetime-local" value="${task?.deadline_at ? e(new Date(task.deadline_at).toISOString().slice(0,16)) : ""}" /></label><label class="crew-broadcast-option"><input type="checkbox" name="notify_all" ${task?.notify_all ? "checked" : ""} /> Meld urgente taak aan alle crewleden van deze shift</label><button type="submit" class="crew-button primary"><span>${task ? "Wijzigingen opslaan" : "Taak toevoegen"}</span><span class="crew-button-icon">${icon("plus", 17)}</span></button></div></form>`;
}

function overviewTab(shift) {
  const event = eventOf(shift);
  return `<div class="crew-room-grid"><section class="crew-white-panel"><h2>Briefing</h2><p class="crew-long-text">${e(shift.briefing || event.description || "De briefing volgt binnenkort.")}</p></section><aside><div class="crew-info-card accent"><span class="eyebrow">BELANGRIJKE MEDEDELING</span><h3>${shift.announcement ? "Goed om te weten" : "Nog geen mededelingen"}</h3><p>${e(shift.announcement || "Nieuwe informatie verschijnt hier zodra de manager die deelt.")}</p></div><div class="crew-info-card"><span class="eyebrow">EVENTMANAGER</span><h3>${e(event.manager_id ? nameOf(event.manager_id) : "LIEF eventteam")}</h3></div></aside></div>`;
}
function tasksTab(shift) {
  const tasks = orderedTasks(shift.id);
  return `<div class="crew-room-grid"><section><div class="crew-section-head"><h2>Taken</h2><div class="crew-task-tools"><span id="task-open-count" class="crew-badge open">${tasks.filter(t => t.status !== "klaar").length} open</span><button id="task-refresh" type="button" class="crew-refresh-button" data-action="refresh-tasks" data-id="${e(shift.id)}" aria-label="Taken verversen" ${state.taskRefreshing ? "disabled" : ""}>${icon("refresh", 20)}<span>Ververs</span></button></div></div><p id="task-refresh-status" class="crew-refresh-status" role="status">${state.taskRefreshing ? "Taken verversen…" : ""}</p><div id="task-list" class="crew-task-list">${tasks.length ? tasks.map(task => taskCard(task)).join("") : empty("Geen taken", "Voor deze shift staan nog geen taken klaar.")}</div></section>${isManager() ? `<aside>${taskForm(shift.id)}</aside>` : `<aside><div class="crew-info-card"><span class="eyebrow">SNEL AAN DE SLAG</span><h3>Pak een taak op.</h3><p>Claim een vrije taak, zet hem op Bezig en rond hem af zodra het werk klaar is.</p></div></aside>`}</div>`;
}
function crewTab(shift) {
  const members = signupsOf(shift.id);
  return `<div class="crew-section-head"><h2>Crew voor deze shift</h2>${badge(`${members.length} aangemeld`, "soft")}</div><div class="crew-member-grid">${members.length ? members.map(item => `<article class="crew-member-card"><div class="crew-member-avatar">${e(nameOf(item.user_id).slice(0, 1))}</div><div class="crew-member-details"><h3>${e(nameOf(item.user_id))}</h3><span>Voorkeur: ${e(item.preferred_role || "—")}${item.second_preference ? ` · ${e(item.second_preference)}` : ""}</span><div>${badge(item.assigned_role ? "Bevestigd" : "Aangemeld", item.assigned_role ? "confirmed" : "pending")}</div></div>${isManager() ? `<label class="crew-assign">Rol<select data-action="assign-role" data-id="${e(item.id)}"><option value="">Nog niet ingedeeld</option>${rolesOf(shift.id).map(role => `<option value="${e(role.name)}" ${item.assigned_role === role.name ? "selected" : ""} ${roleAssigned(shift.id, role.name) >= role.required_count && item.assigned_role !== role.name ? "disabled" : ""}>${e(role.name)}</option>`).join("")}</select></label>` : `<strong class="crew-member-role">${e(item.assigned_role || "Nog niet ingedeeld")}</strong>`}</article>`).join("") : empty("Nog geen crew", "Er zijn nog geen medewerkers aangemeld.")}</div>`;
}
function documentsTab(shift) {
  const docs = docsOf(shift.id);
  return `<div class="crew-room-grid"><section><div class="crew-section-head"><h2>Documenten</h2><div class="crew-task-tools">${badge(`${docs.length} bestanden`, "soft")}${refreshButton()}</div></div><div class="crew-doc-grid">${docs.length ? docs.map(doc => `<article class="crew-doc-card"><div class="crew-doc-icon">${icon("file", 28)}</div><span class="eyebrow">${e(doc.file_type)}</span><h3>${e(doc.title)}</h3><p>${e(doc.mime_type?.split("/").pop().toUpperCase() || "BESTAND")}</p>${button("Open document", "open-doc", doc.id, "secondary")}<button type="button" class="crew-text-link" data-action="download-doc" data-id="${e(doc.id)}">Download bestand</button>${isManager() ? `<button type="button" class="crew-text-link" data-action="delete-doc" data-id="${e(doc.id)}">Document verwijderen</button>` : ""}</article>`).join("") : empty("Nog geen documenten", "Het draaiboek en andere bestanden verschijnen hier zodra ze zijn toegevoegd.")}</div></section>${isManager() ? `<aside><form class="crew-white-panel crew-form" data-form="document" data-id="${e(shift.id)}"><h2>Document toevoegen</h2><label>Titel<input name="title" maxlength="120" required placeholder="Bijvoorbeeld: draaiboek" /></label><label>Type<select name="file_type">${documentTypes.map(type => `<option>${e(type)}</option>`).join("")}</select></label><div class="crew-file-drop" data-dropzone><strong>Sleep bestand hierheen</strong><span>PDF, Word of afbeelding · maximaal 20 MB</span><button type="button" class="crew-small-button lime" data-action="pick-file">Bestand kiezen</button><input id="document-file" name="file" type="file" accept=".pdf,.doc,.docx,.png,.jpg,.jpeg,.webp,image/*,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document" tabindex="-1" aria-label="Bestand kiezen" /></div><p class="crew-file-name" id="file-name">Nog geen bestand gekozen</p><p class="crew-refresh-status" id="upload-status" role="status"></p><button type="submit" class="crew-button primary"><span>Upload document</span><span class="crew-button-icon">${icon("plus", 17)}</span></button></form></aside>` : ""}</div>`;
}
function roomPage(shift, tab) {
  const event = eventOf(shift);
  const tabs = [["overzicht", "Overzicht"], ["taken", "Taken"], ["crew", "Crew"], ["documenten", "Documenten"]];
  const selected = tabs.some(([id]) => id === tab) ? tab : "overzicht";
  const body = selected === "taken" ? tasksTab(shift) : selected === "crew" ? crewTab(shift) : selected === "documenten" ? documentsTab(shift) : overviewTab(shift);
  return shell(`<a class="crew-back" href="#${isManager() ? `manage/${event.id}` : "shifts"}">${icon("back", 16)} Terug naar ${isManager() ? "event" : "mijn shifts"}</a><div class="crew-room-hero"><span class="eyebrow">EVENTRUIMTE · ${e(shift.title.toUpperCase())}</span><h1>${e(event.title)}</h1>${event.subtitle ? `<p class="crew-hero-subtitle">${e(event.subtitle)}</p>` : ""}<div><span>${icon("calendar", 16)}${e(dateText(shift.date))}</span><span>${icon("clock", 16)}${e(shiftTime(shift))}</span><span>${icon("users", 16)}${occupancyOf(shift.id)} crewleden</span><span>${icon("room", 16)}${e(shift.location || event.location)}</span></div></div><div class="crew-section-head">${refreshButton()}</div><div class="crew-tab-bar" role="tablist" aria-label="Eventruimte onderdelen">${tabs.map(([id, label]) => `<a role="tab" aria-selected="${selected === id}" href="#room/${e(shift.id)}/${id}" class="${selected === id ? "active" : ""}">${label}</a>`).join("")}</div><div class="crew-room-content">${body}</div>`, "rooms");
}

function eventCardManager(event) {
  const shifts = state.data.shifts.filter(s => s.event_id === event.id);
  const need = shifts.reduce((sum, s) => sum + s.required_people, 0);
  const assigned = shifts.reduce((sum, s) => sum + assignedOf(s.id), 0);
  const openRoles = shifts.flatMap(s => rolesOf(s.id).filter(role => roleAssigned(s.id, role.name) < role.required_count).map(role => role.name));
  return `<article class="crew-manager-event"><div class="crew-manager-event-head"><div class="crew-date-block"><strong>${dayNumber(event.start_date)}</strong><span>${monthShort(event.start_date)}</span></div><div><span class="eyebrow">${e(event.type)} · ${shifts.length} shift${shifts.length === 1 ? "" : "s"}</span><h2>${e(event.title)}</h2>${event.subtitle ? `<p>${e(event.subtitle)}</p>` : ""}</div>${badge(!need ? "Rollen ontbreken" : need - assigned > 0 ? `${need - assigned} posities open` : "Volledig ingepland", !need || need - assigned > 0 ? "open" : "confirmed")}</div><div class="crew-manager-event-stats"><div><span>Benodigd</span><strong>${need}</strong></div><div><span>Ingepland</span><strong>${assigned}</strong></div></div><div class="crew-manager-event-roles"><span>Open rollen:</span> ${openRoles.length ? [...new Set(openRoles)].map(x => badge(x, "peach")).join("") : badge(need ? "Geen" : "Nog toevoegen", need ? "confirmed" : "open")}</div>${button("Event beheren", "manage-event", event.id)}</article>`;
}
function eventForm() {
  return `<form id="new-event-form" class="crew-white-panel crew-form crew-create-form" data-form="event"><div class="crew-section-head"><h2>Nieuw event</h2><button type="button" class="crew-small-button" data-action="close-manager-action">Sluiten</button></div><p>Maak eerst het event aan. Daarna stel je de eerste shift met werktijden en rollen in.</p><label>Eventnaam<input name="title" required maxlength="120" /></label><label>Thema of subtitel <small>(optioneel)</small><input name="subtitle" maxlength="120" /></label><div class="crew-form-pair"><label>Type<input name="type" required maxlength="80" value="Event" /></label><label>Locatie<input name="location" required value="LIEF Amsterdam" /></label></div><div class="crew-form-pair"><label>Startdatum<input name="start_date" type="date" min="${todayIso()}" required /></label><label>Einddatum<input name="end_date" type="date" min="${todayIso()}" required /></label></div><label>Omschrijving<textarea name="description" rows="3"></textarea></label><button type="submit" class="crew-button primary"><span>Event aanmaken en shift instellen</span><span class="crew-button-icon">${icon("plus", 17)}</span></button></form>`;
}
function editEventForm(event) {
  return `<details class="crew-edit-details"><summary>Eventinformatie bewerken</summary><form class="crew-form" data-form="event-edit" data-id="${e(event.id)}"><label>Eventnaam<input name="title" required maxlength="120" value="${e(event.title)}" /></label><label>Thema of subtitel <small>(optioneel)</small><input name="subtitle" maxlength="120" value="${e(event.subtitle || "")}" /></label><div class="crew-form-pair"><label>Type<input name="type" required maxlength="80" value="${e(event.type)}" /></label><label>Locatie<input name="location" required value="${e(event.location)}" /></label></div><div class="crew-form-pair"><label>Startdatum<input name="start_date" type="date" required value="${e(event.start_date)}" /></label><label>Einddatum<input name="end_date" type="date" required value="${e(event.end_date)}" /></label></div><label>Eventmanager<select name="manager_id"><option value="">LIEF eventteam</option>${state.data.profiles.filter(person => person.role === "manager").map(person => `<option value="${e(person.id)}" ${event.manager_id === person.id ? "selected" : ""}>${e(person.full_name)}</option>`).join("")}</select></label><label>Omschrijving<textarea name="description" rows="5">${e(event.description)}</textarea></label><button type="submit" class="crew-button primary"><span>Event opslaan</span><span class="crew-button-icon">${icon("check", 17)}</span></button></form></details>`;
}
function managerShiftForm(eventId = "") {
  const events = state.data.events.filter(x => x.end_date >= todayIso());
  const selected = events.find(x => x.id === (eventId || state.managerEvent))?.id || events[0]?.id || "";
  const event = state.data.events.find(x => x.id === selected);
  return `<form class="crew-white-panel crew-form crew-create-form" data-form="shift" data-id="${e(selected)}"><div class="crew-section-head"><h2>Shift toevoegen</h2><button type="button" class="crew-small-button" data-action="close-manager-action">Sluiten</button></div><label>Event<select name="event_id" data-action="manager-event" required>${events.length ? events.map(x => `<option value="${e(x.id)}" ${x.id === selected ? "selected" : ""}>${e(x.title)} · ${e(dateText(x.start_date, { day: "numeric", month: "short" }))}</option>`).join("") : '<option value="">Maak eerst een event aan</option>'}</select></label><button type="button" class="crew-small-button" data-action="new-event">${icon("plus", 16)} Nieuw event met eigen naam en datum</button><label>Titel shift<input name="title" required maxlength="80" placeholder="Bijvoorbeeld middagshift" /></label><label>Datum<input name="date" type="date" min="${e(event?.start_date || "")}" max="${e(event?.end_date || "")}" value="${e(event?.start_date || "")}" required /></label><div class="crew-form-pair"><label>Begintijd<input name="start_time" type="time" required /></label><label>Eindtijd<input name="end_time" type="time" required /></label></div><label>Locatie<input name="location" value="${e(event?.location || "LIEF Amsterdam")}" required /></label><label>Briefing<textarea name="briefing" rows="3"></textarea></label><div class="crew-section-head"><h3>Rollen en aantallen</h3></div><div id="new-shift-roles" class="crew-new-role-list">${["Bar", "Runner", "Debras", "Hospitality"].map((name, index) => `<div class="crew-new-role-row"><label>Rol<input name="role_name_${index}" list="role-suggestions" value="${name}" required /></label><label>Aantal<input name="role_count_${index}" type="number" min="1" max="99" value="1" required /></label></div>`).join("")}</div><button type="button" class="crew-small-button" data-action="add-shift-role">${icon("plus", 16)} Rol toevoegen</button><strong id="shift-total">Totaal benodigd: 4 medewerkers</strong><label class="crew-broadcast-option"><input type="checkbox" name="published" checked /> Direct publiceren</label><button type="submit" class="crew-button primary" ${events.length ? "" : "disabled"}><span>Shift opslaan</span><span class="crew-button-icon">${icon("plus", 17)}</span></button></form><datalist id="role-suggestions">${roleNames.map(name => `<option value="${e(name)}"></option>`).join("")}</datalist>`;
}
function managerTaskForm() {
  const eventId = state.managerEvent || state.data.events.find(x => x.end_date >= todayIso())?.id;
  const shifts = orderedShifts().filter(x => x.event_id === eventId);
  const shiftId = state.managerShift && shifts.some(x => x.id === state.managerShift) ? state.managerShift : shifts[0]?.id;
  return `<form class="crew-white-panel crew-form crew-create-form" data-form="manager-task"><div class="crew-section-head"><h2>Taak toevoegen</h2><button type="button" class="crew-small-button" data-action="close-manager-action">Sluiten</button></div><label>Event<select data-action="manager-event" name="event_id">${state.data.events.filter(x => x.end_date >= todayIso()).map(x => `<option value="${e(x.id)}" ${x.id === eventId ? "selected" : ""}>${e(x.title)} · ${e(dateText(x.start_date, { day: "numeric", month: "short" }))}</option>`).join("")}</select></label><label>Shift<select data-action="manager-shift" name="shift_id" required>${shifts.map(x => `<option value="${e(x.id)}" ${x.id === shiftId ? "selected" : ""}>${e(x.title)} · ${e(dateText(x.date, { day: "numeric", month: "short" }))}</option>`).join("")}</select></label><label>Titel<input name="title" maxlength="120" required /></label><label>Omschrijving<textarea name="description" maxlength="1000"></textarea></label><div class="crew-form-pair"><label>Prioriteit<select name="priority"><option value="normaal">Normaal</option><option value="belangrijk">Belangrijk</option><option value="urgent">Urgent</option></select></label><label>Deadline <small>(optioneel)</small><input name="deadline_at" type="datetime-local" /></label></div><label>Toewijzen aan<select name="assigned_to"><option value="">Hele shift / vrije taak</option>${shiftId ? signupsOf(shiftId).map(x => `<option value="${e(x.user_id)}">${e(nameOf(x.user_id))}</option>`).join("") : ""}</select></label><label class="crew-broadcast-option"><input type="checkbox" name="notify_all" /> Urgente melding aan de hele shift sturen</label><button type="submit" class="crew-button primary"><span>Taak toevoegen</span><span class="crew-button-icon">${icon("plus", 17)}</span></button></form>`;
}
function managerQuickAction() {
  if (state.managerAction === "event") return eventForm();
  if (state.managerAction === "shift") return managerShiftForm();
  if (state.managerAction === "task") return managerTaskForm();
  if (["document", "announcement"].includes(state.managerAction)) {
    const eventId = state.managerEvent || state.data.events.find(x => x.end_date >= todayIso())?.id;
    const shifts = orderedShifts().filter(x => x.event_id === eventId);
    const choices = `<label>Event<select data-action="manager-event" name="event_id">${state.data.events.filter(x => x.end_date >= todayIso()).map(x => `<option value="${e(x.id)}" ${x.id === eventId ? "selected" : ""}>${e(x.title)}</option>`).join("")}</select></label><label>Shift<select data-action="manager-shift" name="shift_id" required>${shifts.map(x => `<option value="${e(x.id)}">${e(x.title)} · ${e(dateText(x.date, { day: "numeric", month: "short" }))}</option>`).join("")}</select></label>`;
    const body = state.managerAction === "document" ? `<label>Titel<input name="title" maxlength="120" required /></label><label>Type<select name="file_type">${documentTypes.map(type => `<option>${e(type)}</option>`).join("")}</select></label><div class="crew-file-drop" data-dropzone><strong>Sleep bestand hierheen</strong><span>PDF, Word of afbeelding · maximaal 20 MB</span><button type="button" class="crew-small-button lime" data-action="pick-file">Bestand kiezen</button><input id="document-file" name="file" type="file" accept=".pdf,.doc,.docx,.png,.jpg,.jpeg,.webp,image/*" tabindex="-1" aria-label="Bestand kiezen" /></div><p class="crew-file-name" id="file-name">Nog geen bestand gekozen</p><p class="crew-refresh-status" id="upload-status" role="status"></p>` : `<label>Belangrijke mededeling<textarea name="announcement" rows="4" required maxlength="2000"></textarea></label>`;
    return `<form class="crew-white-panel crew-form crew-create-form" data-form="${state.managerAction === "document" ? "document" : "announcement"}" data-id="${e(shifts[0]?.id || "")}"><div class="crew-section-head"><h2>${state.managerAction === "document" ? "Document toevoegen" : "Nieuwe mededeling"}</h2><button type="button" class="crew-small-button" data-action="close-manager-action">Sluiten</button></div>${choices}${body}<button type="submit" class="crew-button primary" ${shifts.length ? "" : "disabled"}><span>${state.managerAction === "document" ? "Upload document" : "Mededeling plaatsen"}</span><span class="crew-button-icon">${icon("plus", 17)}</span></button></form>`;
  }
  return "";
}
function managerOverviewActions() {
  const pending = state.data.overtime_requests?.filter(request => request.status === "pending").length || 0;
  return `<div class="crew-manager-overviews">
    <div class="crew-overview-link">${button("Afgeronde shifts", "go", "completed-shifts")}</div>
    <div class="crew-overview-link">${button(pending ? `Overuren (${pending})` : "Overuren", "go", "overtime", pending ? "primary" : "secondary")}</div>
    <div class="crew-overview-link">${button("Feedback & afgeronde events", "go", "completed", "secondary")}</div>
  </div>`;
}
function managerOvertimePage() {
  const requests = state.data.overtime_requests || [];
  const signupById = new Map(state.data.shift_signups.map(signup => [signup.id, signup]));
  const shiftById = new Map(state.data.shifts.map(shift => [shift.id, shift]));
  const sorted = [...requests].sort((a, b) => b.created_at.localeCompare(a.created_at));
  const pending = sorted.filter(request => request.status === "pending");
  const reviewed = sorted.filter(request => request.status !== "pending");
  function requestCard(request) {
    const signup = signupById.get(request.signup_id);
    const shift = shiftById.get(signup?.shift_id);
    const title = shift ? eventOf(shift)?.title || shift.title : "Shift";
    const planned = { start: Date.parse(request.planned_start_at), end: Date.parse(request.planned_end_at) };
    return `<article class="crew-white-panel crew-overtime-card">
      <div class="crew-section-head"><h3>${e(nameOf(signup?.user_id))}</h3>${badge(...overtimeStatuses[request.status])}</div>
      <p>${e(title)}${shift && title !== shift.title ? ` · ${e(shift.title)}` : ""}</p>
      <dl class="crew-overtime-times">
        <div><dt>Gepland</dt><dd>${e(datedHoursRange(planned))}</dd></div>
        <div><dt>Doorgegeven</dt><dd>${e(datedHoursRange(requestTimes(request)))}</dd></div>
        <div><dt>Overuren</dt><dd>+${hoursText(request.extra_minutes)}</dd></div>
      </dl>
      ${request.note ? `<p class="crew-overtime-note">${e(request.note)}</p>` : ""}
      ${request.status !== "pending" ? "" : signup?.user_id === state.user.id
        ? `<p>Een andere manager beoordeelt je aanvraag.</p>`
        : `<div class="crew-overtime-actions">${button("Goedkeuren", "approve-overtime", request.id)}${button("Afwijzen", "reject-overtime", request.id, "secondary")}</div>`}
    </article>`;
  }
  return shell(`<a class="crew-back" href="#manager">${icon("back", 16)} Terug naar dashboard</a>
    ${heading("MANAGER · UREN", "Overuren", "Beoordeel de gewerkte tijden die medewerkers hebben doorgegeven.")}
    <div class="crew-section-head"><h2>Te beoordelen (${pending.length})</h2>${refreshButton()}</div>
    ${!state.data.overtime_requests ? `<p class="crew-alert">Overuren zijn nog niet beschikbaar.</p>` : pending.length
      ? `<div class="crew-overtime-grid">${pending.map(requestCard).join("")}</div>`
      : `<p class="crew-compact-empty">Geen aanvragen om te beoordelen.</p>`}
    ${reviewed.length ? `<section class="crew-completed-section"><h2>Beoordeeld</h2><div class="crew-overtime-grid">${reviewed.map(requestCard).join("")}</div></section>` : ""}`, "manager");
}
function managerPage() {
  const upcoming = state.data.events.filter(event => event.end_date >= todayIso()).sort((a, b) => a.start_date.localeCompare(b.start_date));
  const openShifts = upcomingShifts().filter(shift => shift.required_people === 0 || occupancyOf(shift.id) < shift.required_people).length;
  const openTasks = state.data.tasks.filter(task => task.status !== "klaar");
  const openPlaces = upcomingShifts().reduce((sum, shift) => sum + openOf(shift), 0);
  const stats = [[upcoming.length, "Aankomende events"], [openShifts, "Open shifts"], [openPlaces, "Open plekken"], [openTasks.length, "Open taken"], [openTasks.filter(t => t.priority === "urgent").length, "Urgente taken"]];
  return shell(`<div class="crew-manager-title">${heading("MANAGER · LIEF AMSTERDAM", "Crew en events.", "De belangrijkste acties en bezetting direct in beeld.")}${refreshButton()}</div>${managerOverviewActions()}<div class="crew-manager-actions">${[["staff", "Personeel inplannen"], ["event", "Nieuw event"], ["shift", "Shift toevoegen"], ["task", "Taak toevoegen"], ["document", "Document toevoegen"], ["announcement", "Nieuwe mededeling"]].map(([key, label]) => button(label, "manager-action", key, key === "staff" ? "primary" : "secondary")).join("")}</div>${managerQuickAction()}${managerSwaps()}<div class="crew-manager-stats">${stats.map(([value, label], index) => `<div class="${index === 4 ? "accent" : ""}"><strong>${value}</strong><span>${label}</span></div>`).join("")}</div><div class="crew-section-head" id="manager-events"><h2>Aankomende events</h2><button type="button" class="crew-small-button" data-action="new-event">${icon("plus", 16)} Nieuw event</button></div><div class="crew-manager-event-grid">${upcoming.length ? upcoming.map(eventCardManager).join("") : empty("Nog geen events", "Maak het eerste event aan om shifts te plannen.")}</div>${managerFeedback()}`, "manager");
}
function managerSwaps() {
  const items = [...(state.data.shift_swaps || [])].sort((a,b) => String(b.created_at).localeCompare(String(a.created_at))).slice(0,20);
  if (!items.length) return "";
  const names = { offered: "Aangeboden", interested: "Interesse", pending: "Wacht op manager", approved: "Goedgekeurd", rejected: "Afgewezen", withdrawn: "Ingetrokken" };
  return `<section class="crew-manager-feedback"><div class="crew-section-head"><h2>Dienstenmarktplaats</h2>${badge(`${items.filter(x => x.status === "pending").length} ter goedkeuring`, "open")}</div><div class="crew-member-grid">${items.map(x => `<article class="crew-white-panel"><strong>${e(eventOf(shiftOf(x.shift_id))?.title || "Event")} · ${e(x.role)}</strong><p>${e(nameOf(x.from_user))} → ${e(x.to_user ? nameOf(x.to_user) : "Nog geen vervanger")}</p>${badge(names[x.status] || x.status, x.status === "pending" ? "open" : "soft")}${x.status === "pending" ? `${button("Goedkeuren", "approve-swap", x.id)}${button("Afwijzen", "reject-swap", x.id, "secondary")}` : ""}</article>`).join("")}</div></section>`;
}
function managerFeedback() {
  const items = [...(state.data.shift_feedback || [])].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).slice(0, 10);
  if (!items.length) return "";
  return `<section class="crew-manager-feedback"><div class="crew-section-head"><h2>Recente feedback</h2><a href="#completed">Alle feedback ${icon("arrow", 15)}</a></div><div class="crew-feedback-list">${items.map(item => `<div class="crew-feedback-row"><strong>${e(nameOf(item.user_id))} · ${e(eventOf(shiftOf(item.shift_id))?.title || "Event")}</strong><span>${hearts(ratingOf(item))}</span><p>${e(item.feedback_text ?? item.text ?? "") || "Geen geschreven feedback"}</p><time>${e(dateTimeText(item.created_at))}</time></div>`).join("")}</div></section>`;
}
function completedShifts() { return orderedShifts().filter(isCompleted).reverse(); }
function completedShiftsPage() {
  const shifts = completedShifts();
  return shell(`<a class="crew-back" href="#manager">${icon("back", 16)} Terug naar dashboard</a>${heading("MANAGER · UREN", "Afgeronde shifts", "Alle afgelopen diensten en hun gewerkte uren.")}<div class="crew-section-head"><h2>${shifts.length} afgeronde shifts</h2>${refreshButton()}</div>${shifts.length ? `<div class="crew-data-table crew-finished-table"><div class="crew-data-head"><span>Datum</span><span>Event · shift</span><span>Start</span><span>Eind</span><span>Medewerkers</span><span>Totaal uren</span></div>${shifts.map(shift => { const members = workedSignups(shift); return `<a class="crew-data-row" href="#completed-shifts/${e(shift.id)}"><span data-label="Datum">${e(dateText(shift.date, { day: "numeric", month: "short", year: "numeric" }))}</span><strong data-label="Event">${e(eventOf(shift)?.title || "Event")} <small>· ${e(shift.title)}</small></strong><span data-label="Start">${e(timeText(shift.start_time))}</span><span data-label="Eind">${e(timeText(shift.end_time))}</span><span data-label="Medewerkers">${members.length}</span><strong data-label="Totaal uren">${hoursText(members.reduce((sum, signup) => sum + workedMinutes(signup, shift), 0))}</strong></a>`; }).join("")}</div>` : empty("Nog geen afgeronde shifts", "Afgelopen shifts verschijnen hier vanzelf.")}`, "manager");
}
function completedShiftDetailPage(shift) {
  const members = workedSignups(shift);
  const total = members.reduce((sum, signup) => sum + workedMinutes(signup, shift), 0);
  return shell(`<a class="crew-back" href="#completed-shifts">${icon("back", 16)} Terug naar afgeronde shifts</a>${heading("MANAGER · AFGERONDE SHIFT", eventOf(shift)?.title || shift.title, `${shift.title} · ${dateText(shift.date)} · ${shiftTime(shift)}`)}<div class="crew-section-head"><h2>Medewerkers</h2>${badge(`${members.length} gekoppeld`, "soft")}</div>${members.length ? `<div class="crew-data-table crew-finished-members-table"><div class="crew-data-head"><span>Naam</span><span>Rol</span><span>Werktijd</span><span>Gewerkte uren</span></div>${members.map(signup => `<div class="crew-data-row"><strong data-label="Naam">${e(nameOf(signup.user_id))}</strong><span data-label="Rol">${e(signup.assigned_role || "Niet ingedeeld")}</span><span data-label="Werktijd">${e(datedHoursRange(workedTimes(signup, shift)))}</span><strong data-label="Gewerkte uren">${hoursText(workedMinutes(signup, shift))}</strong></div>`).join("")}</div>` : `<p class="crew-compact-empty">Geen aangemelde medewerkers voor deze shift.</p>`}<div class="crew-hours-total crew-hours-footer"><span>Totaal gewerkte uren</span><strong>${hoursText(total)}</strong></div>`, "manager");
}
function completedPage() {
  const shifts = completedShifts();
  return shell(`<a class="crew-back" href="#manager">${icon("back", 16)} Terug naar dashboard</a>${heading("MANAGER · OVERZICHT", "Feedback & afgeronde events", "Gewerkte uren en feedback per afgeronde shift.")}${refreshButton()}${shifts.length ? `<div class="crew-data-table crew-completed-table"><div class="crew-data-head"><span>Datum</span><span>Event · shift</span><span>Start</span><span>Eind</span><span>Medewerkers</span><span>Totaal uren</span><span>Gem. beoordeling</span></div>${shifts.map(shift => { const members = workedSignups(shift), ratings = (state.data.shift_feedback || []).filter(item => item.shift_id === shift.id).map(ratingOf).filter(Boolean); const average = ratings.length ? (ratings.reduce((sum, score) => sum + score, 0) / ratings.length).toFixed(1).replace(".", ",") + " / 5" : "—"; return `<a class="crew-data-row" href="#completed/${e(shift.id)}"><span data-label="Datum">${e(dateText(shift.date, { day: "numeric", month: "short", year: "numeric" }))}</span><strong data-label="Event">${e(eventOf(shift)?.title || "Event")} <small>· ${e(shift.title)}</small></strong><span data-label="Start">${e(timeText(shift.start_time))}</span><span data-label="Eind">${e(timeText(shift.end_time))}</span><span data-label="Medewerkers">${members.length}</span><span data-label="Totaal uren">${hoursText(members.reduce((sum, signup) => sum + workedMinutes(signup, shift), 0))}</span><strong data-label="Gem. beoordeling">${average}</strong></a>`; }).join("")}</div>` : empty("Nog geen afgeronde shifts", "Afgeronde diensten verschijnen hier automatisch.")}`, "manager");
}
function completedDetailPage(shift) {
  const members = workedSignups(shift);
  const feedback = (state.data.shift_feedback || []).filter(item => item.shift_id === shift.id).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  const total = members.reduce((sum, signup) => sum + workedMinutes(signup, shift), 0);
  const eventTotal = completedShifts().filter(item => item.event_id === shift.event_id).reduce((sum, item) => sum + workedSignups(item).reduce((subtotal, signup) => subtotal + workedMinutes(signup, item), 0), 0);
  return shell(`<a class="crew-back" href="#completed">${icon("back", 16)} Terug naar afgeronde events</a>${heading("AFGERONDE SHIFT", eventOf(shift)?.title || shift.title, `${shift.title} · ${dateText(shift.date)} · ${shiftTime(shift)}`)}<div class="crew-hours-total"><span>Totaal uren shift</span><strong>${hoursText(total)}</strong><small>${members.length} gewerkte medewerkers · Totaal uren event: ${hoursText(eventTotal)}</small></div><section class="crew-completed-section"><h2>Medewerkers</h2>${members.length ? `<div class="crew-data-table crew-member-hours-table"><div class="crew-data-head"><span>Naam</span><span>Rol</span><span>Werktijd</span><span>Gewerkte uren</span><span>Beoordeling</span></div>${members.map(signup => `<div class="crew-data-row"><strong data-label="Naam">${e(nameOf(signup.user_id))}</strong><span data-label="Rol">${e(signup.assigned_role || "Niet ingedeeld")}</span><span data-label="Werktijd">${e(datedHoursRange(workedTimes(signup, shift)))}</span><strong data-label="Gewerkte uren">${hoursText(workedMinutes(signup, shift))}</strong><span data-label="Beoordeling">${hearts(ratingOf(feedbackOf(shift.id, signup.user_id)))}</span></div>`).join("")}</div>` : `<p class="crew-compact-empty">Geen aangemelde medewerkers voor deze shift.</p>`}</section><section class="crew-completed-section"><h2>Feedback</h2>${feedback.length ? `<div class="crew-feedback-list">${feedback.map(item => `<div class="crew-feedback-row"><strong>${e(nameOf(item.user_id))}</strong><span>${hearts(ratingOf(item))}</span><p>${e(item.feedback_text ?? item.text ?? "") || "Geen geschreven feedback"}</p><time>${e(dateTimeText(item.created_at))}</time></div>`).join("")}</div>` : `<p class="crew-compact-empty">Nog geen feedback ontvangen.</p>`}</section>`, "manager");
}
function shiftManagePanel(shift) {
  const members = signupsOf(shift.id);
  const event = eventOf(shift);
  return `<article class="crew-white-panel crew-manage-shift" id="shift-${e(shift.id)}"><div class="crew-section-head"><div><span class="eyebrow">${e(dateText(shift.date))} · ${e(shiftTime(shift))}</span><h2>${e(shift.title)}</h2></div>${shift.published === false ? badge("Concept", "pending") : badge(`${assignedOf(shift.id)} / ${shift.required_people} ingepland`, openOf(shift) ? "open" : "confirmed")}</div><div class="crew-manage-metrics"><span>${occupancyOf(shift.id)} aangemeld</span><span>${openOf(shift)} posities open</span><span>${tasksOf(shift.id).filter(t => t.status !== "klaar").length} taken open</span><span>${docsOf(shift.id).length} documenten</span></div>${shift.published === false ? `<div class="crew-publish"><p>Deze shift is nog niet zichtbaar voor medewerkers. Voeg eerst rollen toe en publiceer daarna.</p>${button("Publiceer shift", "publish-shift", shift.id, "primary", rolesOf(shift.id).length ? "" : "disabled")}</div>` : ""}<details class="crew-edit-details"><summary>Shift en briefing bewerken</summary><form class="crew-form" data-form="shift-edit" data-id="${e(shift.id)}"><label>Shiftnaam<input name="title" required maxlength="80" value="${e(shift.title)}" /></label><label>Datum<input name="date" type="date" min="${e(event.start_date)}" max="${e(event.end_date)}" required value="${e(shift.date)}" /></label><div class="crew-form-pair"><label>Begintijd<input name="start_time" type="time" required value="${e(timeText(shift.start_time))}" /></label><label>Eindtijd<input name="end_time" type="time" required value="${e(timeText(shift.end_time))}" /></label></div><label>Locatie<input name="location" value="${e(shift.location || event.location)}" required /></label><label>Briefing<textarea name="briefing" rows="3">${e(shift.briefing)}</textarea></label><label>Belangrijke mededeling<textarea name="announcement" rows="2">${e(shift.announcement)}</textarea></label><button type="submit" class="crew-button primary"><span>Shift opslaan</span><span class="crew-button-icon">${icon("check", 17)}</span></button></form></details><div class="crew-role-table"><div class="crew-role-header"><strong>Rol</strong><strong>Bezet</strong><strong>Benodigd</strong></div>${rolesOf(shift.id).map(role => `<div class="crew-role-row"><span>${e(role.name)}</span><strong>${roleAssigned(shift.id, role.name)} / ${role.required_count}</strong><input type="number" min="${Math.max(1, roleAssigned(shift.id, role.name))}" max="99" value="${role.required_count}" data-action="role-need" data-id="${e(role.id)}" aria-label="Benodigd aantal ${e(role.name)}" /></div>`).join("")}</div><form class="crew-add-role" data-form="role" data-id="${e(shift.id)}"><label>Rol toevoegen<input name="name" list="role-suggestions" required maxlength="80" placeholder="Bijvoorbeeld Bar" /></label><label>Aantal<input name="required_count" type="number" min="1" max="99" value="1" required /></label><button type="submit" class="crew-small-button lime">${icon("plus", 17)} Toevoegen</button></form><div class="crew-manage-crew"><strong>Aangemelde crew</strong>${members.length ? members.map(x => `<div><span>${e(nameOf(x.user_id))} <small>· ${e(x.preferred_role || "geen voorkeur")}</small></span><select data-action="assign-role" data-id="${e(x.id)}" aria-label="Rol van ${e(nameOf(x.user_id))}"><option value="">Nog niet ingedeeld</option>${rolesOf(shift.id).map(role => `<option value="${e(role.name)}" ${x.assigned_role === role.name ? "selected" : ""} ${roleAssigned(shift.id, role.name) >= role.required_count && x.assigned_role !== role.name ? "disabled" : ""}>${e(role.name)}</option>`).join("")}</select></div>`).join("") : "<p>Nog geen aanmeldingen.</p>"}</div><a class="crew-button secondary" href="#room/${e(shift.id)}/overzicht"><span>Open eventruimte</span><span class="crew-button-icon">${icon("arrow", 17)}</span></a></article>`;
}
function manageEventPage(event) {
  const shifts = orderedShifts().filter(shift => shift.event_id === event.id);
  return shell(`<a class="crew-back" href="#manager">${icon("back", 16)} Terug naar overzicht</a><div class="crew-manage-hero"><span class="eyebrow">EVENT BEHEREN · ${e(event.type.toUpperCase())}</span><h1>${e(event.title)}</h1>${event.subtitle ? `<p class="crew-hero-subtitle">${e(event.subtitle)}</p>` : ""}<p>${e(event.description)}</p><div><span>${icon("calendar", 16)}${e(dateText(event.start_date))}</span><span>${icon("room", 16)}${e(event.location)}</span><span>${icon("ticket", 16)}${shifts.length} shift${shifts.length === 1 ? "" : "s"}</span></div></div>${editEventForm(event)}<div class="crew-section-head"><h2>Shifts en bezetting</h2>${badge(`${shifts.reduce((sum, shift) => sum + openOf(shift), 0)} posities open`, "open")}</div><div class="crew-manage-grid"><section>${shifts.length ? shifts.map(shiftManagePanel).join("") : empty("Nog geen shifts", "Voeg hieronder de eerste shift toe.")}</section><aside>${managerShiftForm(event.id)}</aside></div>`, "manager");
}

function render() {
  if (configured && location.pathname.startsWith("/auth/")) { root.innerHTML = gateway(); return; }
  if (!state.profile || !state.data) { root.innerHTML = gateway(); return; }
  const { page, id, tab, itemId, eventId } = currentRoute();
  const shift = shiftOf(id), event = state.data.events.find(item => item.id === id);
  if (page === "signup" && shift && state.draftShift !== id) {
    const signup = mySignup(id);
    state.draftShift = id;
    state.firstRole = signup?.preferred_role || "";
    state.secondRole = signup?.second_preference || "";
    state.available = signup?.available ?? true;
  }
  const allowed = page === "room" && shift && (!eventId || shift.event_id === eventId) && canRoom(id);
  if (page === "room" && !allowed) root.innerHTML = shell(empty("Geen toegang", "Meld je aan voor deze shift om de eventruimte te openen.", "planning", "Bekijk planning"), "rooms");
  else if (page === "room") root.innerHTML = roomPage(shift, tab);
  else if (page === "signup" && shift) root.innerHTML = signupPage(shift);
  else if (page === "shifts") root.innerHTML = myShiftsPage();
  else if (page === "hours") root.innerHTML = id ? myOvertimePage(shift) : myHoursPage();
  else if (page === "rooms") root.innerHTML = roomsPage();
  else if (page === "planning") root.innerHTML = planningPage();
  else if (page === "marketplace") root.innerHTML = marketplacePage();
  else if (page === "notifications") root.innerHTML = notificationsPage();
  else if (page === "profile") root.innerHTML = profilePage();
  else if (page === "manager" && isManager()) root.innerHTML = managerPage();
  else if (page === "overtime") root.innerHTML = isManager() ? managerOvertimePage() : shell(empty("Geen toegang", "Dit overzicht is alleen voor managers."), "home");
  else if (page === "completed-shifts") root.innerHTML = isManager() ? shift && isCompleted(shift) ? completedShiftDetailPage(shift) : completedShiftsPage() : shell(empty("Geen toegang", "Dit overzicht is alleen voor managers."), "home");
  else if (page === "completed" && isManager()) root.innerHTML = shift && isCompleted(shift) ? completedDetailPage(shift) : completedPage();
  else if (page === "manage" && event && isManager()) root.innerHTML = manageEventPage(event);
  else root.innerHTML = homePage();
  document.title = `${page === "room" ? "Eventruimte" : page === "manager" ? "Manager" : page === "completed-shifts" ? "Afgeronde shifts" : page === "notifications" ? "Meldingen" : page === "hours" ? "Mijn uren" : page === "overtime" ? "Overuren" : "Crew"} · LIEF Amsterdam`;
  if (allowed && tab === "taken" && itemId) requestAnimationFrame(() => document.getElementById(`task-${itemId}`)?.scrollIntoView({ block: "center" }));
  state.toast = "";
  const roomId = allowed ? id : null;
  if (supa && state.roomChannelId !== roomId) {
    state.roomChannelId = roomId;
    if (roomId) refreshTasks(roomId).catch(console.error);
  }
}

async function insertRow(table, row) {
  if (supa) { const { error } = await supa.from(table).insert(row); if (error) throw error; }
  else state.data[table].push({ id: crypto.randomUUID(), ...row });
  await refresh();
}
async function updateRow(table, id, changes) {
  if (supa) { const { data, error } = await supa.from(table).update(changes).eq("id", id).select("id"); if (error) throw error; if (!data?.length) throw new Error("Geen toegang of onderdeel bestaat niet meer."); }
  else Object.assign(state.data[table].find(row => row.id === id), changes);
  await refresh();
}
async function deleteRow(table, id) {
  if (supa) { const { data, error } = await supa.from(table).delete().eq("id", id).select("id"); if (error) throw error; if (!data?.length) throw new Error("Geen toegang of onderdeel bestaat niet meer."); }
  else state.data[table] = state.data[table].filter(row => row.id !== id);
  await refresh();
}
async function markNotificationRead(id) {
  const notice = state.notifications.find(item => item.id === id);
  if (!notice || notice.read_at) return;
  const readAt = new Date().toISOString();
  if (supa) {
    const result = await supa.from("notifications").update({ read_at: readAt }).eq("id", id).eq("user_id", state.user.id).select("id");
    if (result.error) throw result.error;
    if (!result.data?.length) throw new Error("Melding kon niet worden bijgewerkt.");
  }
  notice.read_at = readAt;
}

function overtimeInput(value, preferLate) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) throw new Error("Vul beide datums en tijden in.");
  const [date, time] = value.split("T");
  const instant = amsterdamTime(date, time, preferLate);
  if (amsterdamIsoMinute(instant) !== value) throw new Error("Kies een geldige Nederlandse datum en tijd.");
  return instant;
}
async function overtimeRpc(name, params) {
  const { error } = await supa.rpc(name, params);
  if (error?.code === "P0001") throw new Error(error.message);
  if (error) throw error;
}
async function submitOvertime(shiftId, values) {
  const shift = shiftOf(shiftId), signup = mySignup(shiftId);
  if (!shift || !signup?.available || shift.published === false || !isCompleted(shift) || !state.data.overtime_requests) {
    throw new Error("Je kunt alleen overuren doorgeven voor je eigen afgeronde shift.");
  }
  const existing = overtimeOf(signup);
  if (existing && existing.status !== "rejected") throw new Error("Er is al een openstaande of goedgekeurde aanvraag voor deze shift.");
  const planned = plannedTimes(shift);
  const start = overtimeInput(values.actual_start, false), end = overtimeInput(values.actual_end, true);
  const extra = minutesBetween(start, end) - plannedMinutes(shift);
  if (end <= start) throw new Error("Het einde moet na de start vallen.");
  if (end > Date.now()) throw new Error("Het einde mag niet in de toekomst liggen.");
  if (start >= planned.end || end <= planned.start) throw new Error("De ingevulde tijden moeten overlappen met je geplande shift.");
  if (extra <= 0) throw new Error("Vul tijden in waarmee je langer hebt gewerkt dan gepland.");
  const note = String(values.note || "").trim();
  if (note.length > 300) throw new Error("Gebruik maximaal 300 tekens voor je toelichting.");
  const actualStart = new Date(start).toISOString(), actualEnd = new Date(end).toISOString();
  if (supa) {
    await overtimeRpc("submit_overtime_request", { p_signup: signup.id, p_actual_start: actualStart, p_actual_end: actualEnd, p_note: note });
  } else {
    demoOvertimeRequests.push({
      id: crypto.randomUUID(), signup_id: signup.id, status: "pending",
      planned_start_at: new Date(planned.start).toISOString(), planned_end_at: new Date(planned.end).toISOString(),
      actual_start_at: actualStart, actual_end_at: actualEnd, extra_minutes: extra, note, created_at: new Date().toISOString(),
    });
  }
}
async function reviewOvertime(id, approved) {
  const request = state.data.overtime_requests?.find(item => item.id === id);
  if (!request || request.status !== "pending") throw new Error("Deze aanvraag is al beoordeeld.");
  const signup = state.data.shift_signups.find(item => item.id === request.signup_id);
  if (signup?.user_id === state.user.id) throw new Error("Een andere manager moet je aanvraag beoordelen.");
  if (supa) await overtimeRpc("review_overtime_request", { p_request: id, p_approve: approved });
  else {
    if (approved && !signup?.available) throw new Error("De medewerker staat niet meer op deze shift.");
    request.status = approved ? "approved" : "rejected";
  }
}

root.addEventListener("click", event => {
  const target = event.target.closest("[data-action]");
  if (!target) return;
  const action = target.dataset.action, id = target.dataset.id;
  if (action === "auth-login") run(async () => {
    if (supa) { const result = await supa.auth.signOut(); if (result.error) throw result.error; }
    leaveAuth();
  });
  if (action === "auth-mode") {
    if (state.authMode === "reset" && id !== "reset") run(async () => {
      const { error } = await supa.auth.signOut();
      if (error) throw error;
      leaveAuth();
    });
    else { state.authMode = id; state.toast = ""; render(); }
  }
  if (action === "refresh-tasks") refreshTasks(id);
  if ((action === "approve-overtime" || action === "reject-overtime") && isManager()) run(async () => {
    const approved = action === "approve-overtime";
    await reviewOvertime(id, approved);
    await refresh();
    toast(approved ? "Overuren goedgekeurd en verwerkt." : "Aanvraag voor overuren afgewezen.");
  });
  if (action === "refresh-page") refreshCurrent();
  if (action === "pick-file") target.closest("form")?.querySelector('input[type="file"]')?.click();
  if (action === "manager-action" && isManager()) { state.managerAction = id; state.managerEvent = ""; state.managerShift = ""; render(); document.querySelector(id === "staff" ? "#manager-events" : ".crew-create-form")?.scrollIntoView({ block: "start" }); }
  if (action === "new-event" && isManager()) { state.managerAction = "event"; state.managerEvent = ""; go("manager"); requestAnimationFrame(() => document.getElementById("new-event-form")?.scrollIntoView({ block: "start" })); }
  if (action === "close-manager-action") { state.managerAction = ""; render(); }
  if (action === "add-shift-role" && isManager()) {
    const list = document.getElementById("new-shift-roles"), index = list ? Math.max(-1, ...[...list.querySelectorAll('input[name^="role_name_"]')].map(x => Number(x.name.split("_").pop()))) + 1 : 0;
    if (list && list.children.length < 20) { list.insertAdjacentHTML("beforeend", `<div class="crew-new-role-row"><label>Rol<input name="role_name_${index}" list="role-suggestions" required maxlength="80" /></label><label>Aantal<input name="role_count_${index}" type="number" min="1" max="99" value="1" required /></label><button type="button" class="crew-small-button" data-action="remove-shift-role">Verwijder</button></div>`); updateShiftTotal(); }
  }
  if (action === "remove-shift-role") { target.closest(".crew-new-role-row")?.remove(); updateShiftTotal(); }
  if (action === "toggle-market-offer" && !isManager()) { state.marketplaceOfferOpen = !state.marketplaceOfferOpen; render(); if (state.marketplaceOfferOpen) document.querySelector(".crew-market-offer")?.scrollIntoView({ block: "start" }); }
  if (action === "select-heart") {
    const form = target.closest("form"), input = form?.querySelector('[name="rating"]');
    const score = Number(target.dataset.score);
    if (input && score >= 1 && score <= 5) {
      input.value = String(score);
      form.querySelectorAll(".crew-heart").forEach(button => {
        const selected = Number(button.dataset.score) <= score;
        button.classList.toggle("active", selected);
        button.classList.remove("just-selected");
        button.querySelector("span").textContent = selected ? "♥" : "♡";
        button.setAttribute("aria-pressed", String(Number(button.dataset.score) === score));
      });
      void target.offsetWidth;
      target.classList.add("just-selected");
    }
  }
  if (["interest-swap", "withdraw-swap", "approve-swap", "reject-swap"].includes(action)) run(async () => {
    if (!supa) {
      const item = state.data.shift_swaps.find(x => x.id === id);
      if (action === "interest-swap") { item.to_user = state.user.id; item.status = "pending"; }
      if (action === "withdraw-swap") item.status = "withdrawn";
      if (action === "reject-swap") item.status = "rejected";
      if (action === "approve-swap") {
        const old = state.data.shift_signups.find(x => x.shift_id === item.shift_id && x.user_id === item.from_user);
        if (!old?.available || !item.to_user) throw new Error("Deze ruil kan niet meer worden goedgekeurd.");
        const replacement = state.data.shift_signups.find(x => x.shift_id === item.shift_id && x.user_id === item.to_user);
        const next = { preferred_role: old.preferred_role, second_preference: old.second_preference, assigned_role: old.assigned_role, available: true, status: old.assigned_role ? "bevestigd" : "aangemeld" };
        old.available = false; old.assigned_role = null;
        if (replacement) Object.assign(replacement, next);
        else state.data.shift_signups.push({ id: crypto.randomUUID(), shift_id: item.shift_id, user_id: item.to_user, ...next });
        item.status = "approved";
      }
      await refresh();
    } else {
      const functionName = { "interest-swap": "interest_shift_swap", "withdraw-swap": "withdraw_shift_swap", "approve-swap": "approve_shift_swap", "reject-swap": "reject_shift_swap" }[action];
      const result = await supa.rpc(functionName, { p_swap: id });
      if (result.error) throw result.error;
      await refresh();
    }
    toast(action === "approve-swap" ? "Dienst overgedragen. Beide medewerkers krijgen bericht." : action === "interest-swap" ? "Je interesse is doorgegeven. De manager beslist over de ruil." : "Dienstaanbod bijgewerkt.");
  });
  if (action === "read-notification") run(async () => { await markNotificationRead(id); render(); });
  if (action === "read-all-notifications") run(async () => {
    const unread = state.notifications.filter(item => !item.read_at);
    if (!unread.length) return;
    const readAt = new Date().toISOString();
    if (supa) {
      const result = await supa.from("notifications").update({ read_at: readAt }).eq("user_id", state.user.id).is("read_at", null).select("id");
      if (result.error) throw result.error;
      if (!result.data?.length) throw new Error("Meldingen konden niet worden bijgewerkt.");
    }
    unread.forEach(item => { item.read_at = readAt; });
    render();
  });
  if (action === "open-notification") run(async () => {
    const notice = state.notifications.find(item => item.id === id);
    if (!notice) return;
    await markNotificationRead(id);
    goPath(safeNotificationTarget(notice.target_url));
    const route = currentRoute();
    if (route.page === "room" && route.id) await refreshTasks(route.id);
  });
  if (action === "demo-employee" || action === "demo-manager") {
    state.data = makeDemoData();
    state.user = { id: action === "demo-manager" ? "demo-manager" : "demo-employee", email: "" };
    state.profile = profile(state.user.id);
    loadData().then(() => go(isManager() ? "manager" : "home"));
  }
  if (action === "go") go(id);
  if (action === "filter") { state.filter = id; render(); }
  if (action === "available") { state.available = id === "yes"; render(); }
  if (action === "signup") openSignup(id);
  if (action === "room") go(`room/${id}/overzicht`);
  if (action === "manage-event") { state.managerEvent = id; go(`manage/${id}`); }
  if (action === "manage-shift") { const s = shiftOf(id); go(`manage/${s.event_id}`); setTimeout(() => document.getElementById(`shift-${id}`)?.scrollIntoView({ behavior: "smooth" }), 50); }
  if (action === "publish-shift" && isManager()) run(async () => {
    if (!rolesOf(id).length) throw new Error("Voeg eerst minimaal één rol toe.");
    await updateRow("shifts", id, { published: true });
    toast("Shift gepubliceerd. Medewerkers met Nieuwe shifts ingeschakeld krijgen een melding.");
  });
  if (action === "enable-push") run(async () => {
    state.pushRequest++;
    if (!supportsPush()) throw new Error("Meldingen worden op dit apparaat niet ondersteund.");
    if (!state.notificationPreferences) throw new Error("Voer eerst notifications.sql uit in Supabase.");
    const permission = await Notification.requestPermission();
    if (permission !== "granted") { toast("Meldingen staan uit. Je kunt toestemming geven via je browserinstellingen."); return; }
    pushOptedIn(true);
    state.pushEnabled = true;
    state.pushReady = false;
    const registration = await pushRegistration();
    let subscription = await registration.pushManager.getSubscription();
    if (!subscription) subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: vapidBytes() });
    await registerPushSubscription(subscription);
    state.pushReady = true;
    toast("Meldingen staan aan.");
  });
  if (action === "disable-push") run(async () => {
    state.pushRequest++;
    pushOptedIn(false);
    state.pushEnabled = false;
    state.pushReady = false;
    const subscription = await (await pushRegistration()).pushManager.getSubscription();
    if (subscription) {
      try { await pushAction("unsubscribe", { endpoint: subscription.endpoint }); }
      catch (error) { console.error(error); }
      await subscription.unsubscribe();
    }
    toast("Meldingen staan uit.");
  });
  if (action === "test-push") run(async () => {
    const subscription = await (await pushRegistration()).pushManager.getSubscription();
    if (!subscription) throw new Error("Schakel eerst meldingen in op dit apparaat.");
    await pushAction("test", { endpoint: subscription.endpoint });
    toast("Testmelding verstuurd.");
  });
  if (action === "cancel-edit") { state.editTask = null; render(); }
  if (action === "edit-task" && isManager()) { state.editTask = id; render(); document.querySelector(".crew-task-form")?.scrollIntoView({ behavior: "smooth" }); }
  if (action === "save-signup") run(async () => {
    const shift = shiftOf(id), existing = mySignup(id);
    const first = state.firstRole || null;
    const second = state.secondRole || null;
    if (state.available && !first) throw new Error("Kies eerst een voorkeursrol.");
    if (first && second && first === second) throw new Error("Kies twee verschillende rollen.");
    if (state.available && !existing?.available && occupancyOf(id) >= shift.required_people) throw new Error("Deze shift is vol.");
    const changes = { available: state.available, preferred_role: state.available ? first : null, second_preference: state.available ? second : null };
    if (existing) await updateRow("shift_signups", existing.id, changes);
    else await insertRow("shift_signups", { shift_id: id, user_id: state.user.id, ...changes, status: state.available ? "aangemeld" : "niet beschikbaar" });
    state.draftShift = null;
    toast(state.available ? "Je aanmelding is opgeslagen. De eventruimte staat voor je klaar." : "Je beschikbaarheid is opgeslagen.");
  });
  if (action === "claim-task" || action === "start-task" || action === "finish-task") run(async () => {
    const task = state.data.tasks.find(x => x.id === id);
    if (!task || !canRoom(task.shift_id)) throw new Error("Geen toegang tot deze taak.");
    if (action === "claim-task") {
      if (task.assigned_to) throw new Error("Deze taak is al geclaimd.");
      if (supa) {
        const { data, error } = await supa.from("tasks").update({ assigned_to: state.user.id, status: "bezig" }).eq("id", id).is("assigned_to", null).select("id");
        if (error) throw error;
        if (!data.length) throw new Error("Deze taak is inmiddels geclaimd.");
        await refresh();
      } else await updateRow("tasks", id, { assigned_to: state.user.id, status: "bezig" });
    } else {
      if (task.assigned_to !== state.user.id && !isManager()) throw new Error("Deze taak is niet aan jou toegewezen.");
      await updateRow("tasks", id, { status: action === "finish-task" ? "klaar" : "bezig", completed_at: action === "finish-task" ? new Date().toISOString() : null });
    }
    toast(action === "finish-task" ? "Taak afgerond." : action === "claim-task" ? "Taak geclaimd." : "Taak gestart.");
  });
  if (action === "delete-task" && isManager() && confirm("Deze taak verwijderen?")) run(async () => { await deleteRow("tasks", id); toast("Taak verwijderd."); });
  if (action === "open-doc") run(async () => {
    const doc = state.data.documents.find(x => x.id === id);
    if (!doc || !canRoom(doc.shift_id)) throw new Error("Geen toegang tot dit document.");
    const tab = window.open("", "_blank");
    if (!tab) throw new Error("Sta pop-ups toe om het document te openen.");
    if (supa) {
      const { data, error } = await supa.storage.from("crew-documents").createSignedUrl(doc.file_url, 60);
      if (error) { tab.close(); throw error; }
      tab.location.href = data.signedUrl;
    } else {
      const url = doc.demo_url || URL.createObjectURL(new Blob([doc.demo_text || doc.title], { type: doc.mime_type || "text/plain" }));
      tab.location.href = url;
    }
  });
  if (action === "download-doc") run(async () => {
    const doc = state.data.documents.find(x => x.id === id);
    if (!doc || !canRoom(doc.shift_id)) throw new Error("Geen toegang tot dit document.");
    let blob;
    if (supa) {
      const result = await supa.storage.from("crew-documents").download(doc.file_url);
      if (result.error) throw result.error;
      blob = result.data;
    } else blob = doc.demo_url ? await (await fetch(doc.demo_url)).blob() : new Blob([doc.demo_text || doc.title], { type: doc.mime_type || "text/plain" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = doc.file_url?.split("/").pop()?.replace(/^[0-9a-f-]{37}/i, "") || `${doc.title}.txt`;
    document.body.appendChild(link);
    link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  });
  if (action === "delete-doc" && isManager() && confirm("Dit document verwijderen?")) run(async () => {
    const doc = state.data.documents.find(x => x.id === id);
    await deleteRow("documents", id);
    if (supa) { const { error } = await supa.storage.from("crew-documents").remove([doc.file_url]); if (error) throw error; }
    toast("Document verwijderd.");
  });
  if (action === "logout") run(async () => {
    state.pushRequest++;
    if (supportsPush() && Notification.permission === "granted") {
      const subscription = await (await pushRegistration()).pushManager.getSubscription();
      if (subscription) {
        try { await pushAction("unsubscribe", { endpoint: subscription.endpoint }); } catch (error) { console.error(error); }
        await subscription.unsubscribe();
      }
    }
    if (supa) { const { error } = await supa.auth.signOut(); if (error) throw error; }
    if (state.roomChannel && supa) supa.removeChannel(state.roomChannel);
    if (state.notificationChannel && supa) supa.removeChannel(state.notificationChannel);
    if (state.dataChannel && supa) supa.removeChannel(state.dataChannel);
    clearTimeout(state.dataRefreshTimer);
    state.roomChannel = null; state.roomChannelId = null; state.user = null; state.profile = null; state.data = null; state.notificationPreferences = null; state.pushEnabled = false; state.pushReady = false; state.authMode = "login";
    state.notificationChannel = null; state.dataChannel = null; state.notifications = [];
    history.replaceState(null, "", "/"); render();
  });
});

root.addEventListener("change", event => {
  const target = event.target, action = target.dataset.action;
  if (action === "hours-year" || action === "hours-month") {
    if (action === "hours-year") { hoursYear = target.value; hoursMonth = ""; }
    else hoursMonth = target.value;
    render();
    root.querySelector(`[data-action="${action}"]`)?.focus();
  }
  if (action === "notification-preference" && supa) run(async () => {
    const key = target.dataset.id;
    if (!notificationChoices.some(([name]) => name === key)) return;
    const update = { user_id: state.user.id, [key]: target.checked };
    const result = await supa.from("notification_preferences").upsert(update, { onConflict: "user_id" });
    if (result.error) { target.checked = !target.checked; throw result.error; }
    state.notificationPreferences = { ...(state.notificationPreferences || defaultNotificationPreferences), ...update };
    toast("Meldingsvoorkeur opgeslagen.");
  });
  if (action === "first-role") { state.firstRole = target.value; if (state.secondRole === target.value) state.secondRole = ""; render(); }
  if (action === "second-role") { state.secondRole = target.value; }
  if (action === "manager-event") { state.managerEvent = target.value; state.managerShift = ""; render(); }
  if (action === "manager-shift") { state.managerShift = target.value; if (state.managerAction === "task") render(); }
  if (target.name === "file") {
    state.uploadFile = target.files?.[0] || null;
    state.uploadForm = target.closest("form");
    const label = document.getElementById("file-name");
    if (label) label.textContent = state.uploadFile?.name || "Nog geen bestand gekozen";
  }
  if (action === "assign-role" && isManager()) run(async () => {
    const signup = state.data.shift_signups.find(x => x.id === target.dataset.id), role = target.value;
    if (role) {
      const required = rolesOf(signup.shift_id).find(x => x.name === role)?.required_count || 0;
      if (roleAssigned(signup.shift_id, role) >= required && signup.assigned_role !== role) throw new Error("Deze rol is al vol.");
    }
    await updateRow("shift_signups", signup.id, { assigned_role: role || null, status: role ? "bevestigd" : "aangemeld" });
    toast(role ? `${nameOf(signup.user_id)} is ingedeeld bij ${role}.` : `${nameOf(signup.user_id)} is nog niet ingedeeld.`);
  });
  if (action === "role-need" && isManager()) run(async () => {
    const role = state.data.shift_roles.find(x => x.id === target.dataset.id), value = Number(target.value);
    if (!Number.isInteger(value) || value < Math.max(1, roleAssigned(role.shift_id, role.name)) || value > 99) throw new Error("Kies een geldig benodigd aantal.");
    await updateRow("shift_roles", role.id, { required_count: value });
    if (!supa) { shiftOf(role.shift_id).required_people = rolesOf(role.shift_id).reduce((sum, x) => sum + x.required_count, 0); await refresh(); }
    toast(`Benodigd aantal voor ${role.name} bijgewerkt.`);
  });
});
function updateShiftTotal() {
  const counts = [...document.querySelectorAll('#new-shift-roles input[type="number"]')];
  const total = counts.reduce((sum, input) => sum + (Number(input.value) || 0), 0);
  const label = document.getElementById("shift-total");
  if (label) label.textContent = `Totaal benodigd: ${total} medewerkers`;
}
root.addEventListener("input", event => { if (event.target.closest("#new-shift-roles")) updateShiftTotal(); });
root.addEventListener("dragover", event => { const zone = event.target.closest("[data-dropzone]"); if (zone) { event.preventDefault(); zone.classList.add("dragging"); } });
root.addEventListener("dragleave", event => { event.target.closest("[data-dropzone]")?.classList.remove("dragging"); });
root.addEventListener("drop", event => {
  const zone = event.target.closest("[data-dropzone]"); if (!zone) return;
  event.preventDefault(); zone.classList.remove("dragging");
  state.uploadFile = event.dataTransfer?.files?.[0] || null;
  state.uploadForm = zone.closest("form");
  const label = document.getElementById("file-name"); if (label) label.textContent = state.uploadFile?.name || "Nog geen bestand gekozen";
});

root.addEventListener("invalid", event => {
  const form = event.target.closest(".crew-gateway-card form[data-form]");
  if (!form) return;
  let notice = form.querySelector(".crew-auth-notice");
  if (!notice) {
    notice = document.createElement("p");
    notice.className = "crew-auth-notice";
    notice.setAttribute("role", "alert");
    form.querySelector('button[type="submit"]').before(notice);
  }
  notice.textContent = event.target.validity.typeMismatch ? "Vul een geldig e-mailadres in." : event.target.validity.tooShort ? "Gebruik minimaal 8 tekens voor je wachtwoord." : "Vul alle verplichte velden in.";
}, true);

root.addEventListener("submit", event => {
  const form = event.target.closest("form[data-form]");
  if (!form) return;
  event.preventDefault();
  const values = Object.fromEntries(new FormData(form).entries());
  if (form.dataset.form === "overtime") run(async () => {
    const button = form.querySelector('button[type="submit"]');
    const notice = form.querySelector("[data-overtime-error]");
    button.disabled = true;
    notice.hidden = true;
    try { await submitOvertime(form.dataset.id, values); }
    catch (error) {
      notice.textContent = getError(error);
      notice.hidden = false;
      button.disabled = false;
      return;
    }
    await refresh();
    toast("Overuren ingediend. Je manager beoordeelt je aanvraag.");
  });
  if (form.dataset.form === "login") run(async () => {
    const { error } = await supa.auth.signInWithPassword({ email: String(values.email).trim(), password: String(values.password) });
    if (error) throw error;
    await bootstrap();
  });
  if (form.dataset.form === "signup") runAuthSubmit(form, "Account aanmaken…", async () => {
      const full_name = String(values.full_name).trim();
      const password = String(values.password);
      if (!full_name) throw new Error("Vul je naam in.");
      if (password.length < 8) throw new Error("Gebruik minimaal 8 tekens voor je wachtwoord.");
      if (password !== String(values.password_confirm)) throw new Error("De wachtwoorden zijn niet gelijk.");
      const { data, error } = await supa.auth.signUp({
        email: String(values.email).trim(), password,
        options: { data: { full_name }, emailRedirectTo: authRedirect("/auth/confirmed") },
      });
      if (error) throw error;
      state.authMode = "login";
      if (data.session) await bootstrap();
      else toast("Controleer je e-mail, ook de spammap, om je account te bevestigen. Ontvang je niets? Neem contact op met LIEF.");
  });
  if (form.dataset.form === "resend") runAuthSubmit(form, "Mail versturen…", async () => {
    const { error } = await supa.auth.resend({
      type: "signup",
      email: String(values.email).trim(),
      options: { emailRedirectTo: authRedirect("/auth/confirmed") },
    });
    if (error) throw error;
    toast("Als dit e-mailadres op bevestiging wacht, ontvang je een nieuwe mail. Controleer ook de spammap.");
  });
  if (form.dataset.form === "forgot") run(async () => {
    const { error } = await supa.auth.resetPasswordForEmail(String(values.email).trim(), { redirectTo: authRedirect("/auth/reset-password") });
    if (error) throw error;
    toast("Als dit e-mailadres een account heeft, ontvang je een mail met een herstel-link.");
  });
  if (form.dataset.form === "reset") run(async () => {
    if (!state.recoveryReady) throw new Error("Open de geldige herstellink uit je e-mail opnieuw.");
    const password = String(values.password);
    if (password.length < 8) throw new Error("Gebruik minimaal 8 tekens voor je wachtwoord.");
    if (password !== String(values.password_confirm)) throw new Error("De wachtwoorden zijn niet gelijk.");
    const session = await supa.auth.getSession();
    if (session.error) throw session.error;
    if (!session.data.session) throw new Error("Open de geldige herstel-link uit je e-mail opnieuw.");
    const { error } = await supa.auth.updateUser({ password });
    if (error) throw error;
    state.authMode = "reset-success";
    const signOut = await supa.auth.signOut();
    if (signOut.error) throw signOut.error;
    state.user = null; state.profile = null; state.data = null; state.recoveryReady = false;
    clearAuthCallback();
    render();
  });
  if (form.dataset.form === "profile") run(async () => {
    const full_name = String(values.full_name).trim();
    if (!full_name) throw new Error("Vul je naam in.");
    const { error } = await supa.from("profiles").update({ full_name }).eq("id", state.user.id);
    if (error) throw error;
    state.profile.full_name = full_name;
    toast("Je naam is opgeslagen.");
  });
  if (form.dataset.form === "event" && isManager()) run(async () => {
    if (values.end_date < values.start_date) throw new Error("De einddatum moet op of na de startdatum liggen.");
    const row = { title: String(values.title).trim(), subtitle: String(values.subtitle).trim(), type: String(values.type).trim(), description: String(values.description).trim(), location: String(values.location).trim(), start_date: values.start_date, end_date: values.end_date, manager_id: state.user.id };
    let eventId;
    if (supa) {
      const result = await supa.from("events").insert(row).select("id").single();
      if (result.error) throw result.error;
      eventId = result.data.id;
    } else {
      eventId = crypto.randomUUID();
      state.data.events.push({ id: eventId, ...row });
    }
    state.managerAction = "";
    state.managerEvent = eventId;
    await refresh();
    go(`manage/${eventId}`);
    toast("Event aangemaakt. Stel nu de eerste shift met tijden en rollen in.");
  });
  if (form.dataset.form === "event-edit" && isManager()) run(async () => {
    if (values.end_date < values.start_date) throw new Error("De einddatum moet op of na de startdatum liggen.");
    const shifts = state.data.shifts.filter(shift => shift.event_id === form.dataset.id);
    if (shifts.some(shift => shift.date < values.start_date || shift.date > values.end_date)) throw new Error("Een bestaande shift valt buiten deze datums.");
    await updateRow("events", form.dataset.id, { title: String(values.title).trim(), subtitle: String(values.subtitle).trim(), type: String(values.type).trim(), location: String(values.location).trim(), description: String(values.description).trim(), start_date: values.start_date, end_date: values.end_date, manager_id: values.manager_id || null });
    toast("Eventinformatie opgeslagen.");
  });
  if (form.dataset.form === "shift" && isManager()) run(async () => {
    const eventId = String(values.event_id || form.dataset.id), event = state.data.events.find(x => x.id === eventId);
    if (!event || values.date < event.start_date || values.date > event.end_date) throw new Error("Kies een datum binnen het event.");
    const roles = [...form.querySelectorAll(".crew-new-role-row")].map(row => ({ name: row.querySelector('input[name^="role_name_"]').value.trim(), required_count: Number(row.querySelector('input[name^="role_count_"]').value) }));
    if (!roles.length || roles.some(x => !x.name || !Number.isInteger(x.required_count) || x.required_count < 1 || x.required_count > 99) || new Set(roles.map(x => x.name.toLowerCase())).size !== roles.length) throw new Error("Vul unieke rollen en geldige aantallen in.");
    const row = { event_id: eventId, title: String(values.title).trim(), date: values.date, start_time: values.start_time, end_time: values.end_time, location: String(values.location).trim(), briefing: String(values.briefing).trim(), announcement: "", required_people: 0, published: false };
    let shiftId;
    if (supa) {
      const result = await supa.from("shifts").insert(row).select("id").single();
      if (result.error) throw result.error;
      shiftId = result.data.id;
      try {
        const roleResult = await supa.from("shift_roles").insert(roles.map(x => ({ shift_id: shiftId, ...x })));
        if (roleResult.error) throw roleResult.error;
        if (values.published === "on") {
          const published = await supa.from("shifts").update({ published: true }).eq("id", shiftId);
          if (published.error) throw published.error;
        }
      } catch (error) { await supa.from("shifts").delete().eq("id", shiftId); throw error; }
    } else {
      shiftId = crypto.randomUUID();
      state.data.shifts.push({ id: shiftId, ...row, required_people: roles.reduce((sum, x) => sum + x.required_count, 0), published: values.published === "on" });
      state.data.shift_roles.push(...roles.map(x => ({ id: crypto.randomUUID(), shift_id: shiftId, ...x })));
    }
    state.managerAction = ""; await refresh(); toast(values.published === "on" ? "Shift met rollen gepubliceerd." : "Conceptshift met rollen opgeslagen.");
  });
  if (form.dataset.form === "shift-edit" && isManager()) run(async () => {
    await updateRow("shifts", form.dataset.id, { title: String(values.title).trim(), date: values.date, start_time: values.start_time, end_time: values.end_time, location: String(values.location || "").trim(), briefing: String(values.briefing).trim(), announcement: String(values.announcement).trim() });
    toast("Shift en briefing opgeslagen.");
  });
  if (form.dataset.form === "role" && isManager()) run(async () => {
    const name = String(values.name).trim(), required_count = Number(values.required_count);
    if (!name || !Number.isInteger(required_count) || required_count < 1 || required_count > 99) throw new Error("Vul een rol en een geldig aantal in.");
    if (rolesOf(form.dataset.id).some(role => role.name.toLowerCase() === name.toLowerCase())) throw new Error("Deze rol bestaat al voor deze shift.");
    await insertRow("shift_roles", { shift_id: form.dataset.id, name, required_count });
    if (!supa) { shiftOf(form.dataset.id).required_people = rolesOf(form.dataset.id).reduce((sum, x) => sum + x.required_count, 0); await refresh(); }
    toast(`${name} toegevoegd.`);
  });
  if (form.dataset.form === "task" && isManager()) run(async () => {
    const row = { title: String(values.title).trim(), description: String(values.description).trim(), priority: values.priority, status: values.status, assigned_to: values.assigned_to || null, notify_all: values.notify_all === "on", deadline_at: values.deadline_at ? new Date(String(values.deadline_at)).toISOString() : null };
    if (!row.title) throw new Error("Geef de taak een titel.");
    if (row.notify_all && row.priority !== "urgent") throw new Error("Kies prioriteit Urgent voor een melding aan de hele shift.");
    if (!supa) row.completed_at = row.status === "klaar" ? new Date().toISOString() : null;
    if (form.dataset.task) await updateRow("tasks", form.dataset.task, row);
    else await insertRow("tasks", { shift_id: form.dataset.id, ...row, created_by: state.user.id, created_at: new Date().toISOString(), completed_at: null });
    state.editTask = null; toast("Taak opgeslagen.");
  });
  if (form.dataset.form === "manager-task" && isManager()) run(async () => {
    const shiftId = String(values.shift_id || "");
    if (!shiftOf(shiftId)) throw new Error("Kies eerst een shift.");
    const notifyAll = values.notify_all === "on";
    if (notifyAll && values.priority !== "urgent") throw new Error("Een melding aan de hele shift vereist prioriteit Urgent.");
    const row = { shift_id: shiftId, title: String(values.title).trim(), description: String(values.description).trim(), priority: values.priority, status: "te doen", assigned_to: values.assigned_to || null, notify_all: notifyAll, deadline_at: values.deadline_at ? new Date(String(values.deadline_at)).toISOString() : null, created_by: state.user.id };
    if (!row.title) throw new Error("Geef de taak een titel.");
    await insertRow("tasks", row);
    state.managerAction = ""; toast("Taak toegevoegd. De eventruimte is bijgewerkt.");
  });
  if (form.dataset.form === "offer-swap") run(async () => {
    const shiftId = String(values.shift_id || "");
    if (isManager() || !offerableShifts().some(shift => shift.id === shiftId)) throw new Error("Kies een aangemelde toekomstige shift die nog niet wordt aangeboden.");
    const signup = mySignup(shiftId);
    if (supa) { const result = await supa.rpc("offer_shift_swap", { p_shift: shiftId, p_note: String(values.note || "").trim() }); if (result.error) throw result.error; }
    else state.data.shift_swaps.push({ id: crypto.randomUUID(), shift_id: shiftId, from_user: state.user.id, to_user: null, role: signup.assigned_role || signup.preferred_role || "Nog niet ingedeeld", note: String(values.note || "").trim(), status: "offered", created_at: new Date().toISOString() });
    state.marketplaceOfferOpen = false; await refresh(); toast("Je dienst staat op de marktplaats. De manager moet een overname goedkeuren.");
  });
  if (form.dataset.form === "feedback") run(async () => {
    const shiftId = form.dataset.id;
    if (!isCompleted(shiftOf(shiftId)) || !mySignup(shiftId)?.available) throw new Error("Feedback kan na je eigen shift worden gegeven.");
    const rating = Number(values.rating);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw new Error("Kies eerst 1 tot 5 hartjes.");
    const now = new Date().toISOString();
    const row = { user_id: state.user.id, shift_id: shiftId, rating, feedback_text: String(values.feedback_text || "").trim() };
    if (supa) { const result = await supa.from("shift_feedback").upsert(row, { onConflict: "user_id,shift_id" }); if (result.error) throw result.error; }
    else { const old = state.data.shift_feedback.find(x => x.user_id === row.user_id && x.shift_id === shiftId); if (old) Object.assign(old, row, { updated_at: now }); else state.data.shift_feedback.push({ id: crypto.randomUUID(), created_at: now, updated_at: now, ...row }); }
    await refresh(); toast("Feedback opgeslagen.");
  });
  if (form.dataset.form === "document" && isManager()) run(async () => {
    const shiftId = String(values.shift_id || form.dataset.id);
    const file = state.uploadForm === form ? state.uploadFile : values.file;
    if (!(file instanceof File) || !file.name) throw new Error("Kies eerst een bestand.");
    if (file.size > 20 * 1024 * 1024) throw new Error("Bestand mag maximaal 20 MB zijn.");
    if (!/\.(pdf|doc|docx|png|jpe?g|webp)$/i.test(file.name)) throw new Error("Gebruik PDF, Word of een afbeelding.");
    if (state.uploadBusy) return;
    const duplicate = docsOf(shiftId).some(doc => doc.file_name?.toLowerCase() === file.name.toLowerCase() && doc.file_size === file.size);
    if (duplicate) throw new Error("Dit bestand staat al bij deze shift.");
    state.uploadBusy = true;
    const status = form.querySelector("#upload-status"), submit = form.querySelector('button[type="submit"]');
    if (status) status.textContent = "Bestand uploaden…";
    if (submit) submit.disabled = true;
    const shift = shiftOf(shiftId);
    if (!shift) throw new Error("Kies eerst een shift.");
    const path = `${shift.id}/${crypto.randomUUID()}-${file.name.replace(/[^a-zA-Z0-9._-]/g, "-")}`;
    try {
      const row = { shift_id: shift.id, event_id: shift.event_id, title: String(values.title).trim(), file_url: path, file_type: values.file_type, mime_type: file.type || "application/octet-stream", file_name: file.name, file_size: file.size, uploaded_by: state.user.id };
      if (supa) {
        const upload = await supa.storage.from("crew-documents").upload(path, file, { contentType: file.type || "application/octet-stream", upsert: false });
        if (upload.error) throw upload.error;
        try { const inserted = await supa.from("documents").insert(row); if (inserted.error) throw inserted.error; }
        catch (error) { await supa.storage.from("crew-documents").remove([path]); throw error; }
      } else state.data.documents.push({ id: crypto.randomUUID(), created_at: new Date().toISOString(), demo_url: URL.createObjectURL(file), ...row });
      state.uploadFile = null; state.uploadForm = null;
      await refresh(); toast("Document toegevoegd.");
    } finally { state.uploadBusy = false; if (submit?.isConnected) submit.disabled = false; }
  });
  if (form.dataset.form === "announcement" && isManager()) run(async () => {
    const shiftId = String(values.shift_id || "");
    if (!shiftOf(shiftId)) throw new Error("Kies eerst een shift.");
    await updateRow("shifts", shiftId, { announcement: String(values.announcement).trim() });
    state.managerAction = ""; toast("Mededeling geplaatst. De crew krijgt een melding.");
  });
});

if (supa) supa.auth.onAuthStateChange((event) => {
  if (event === "PASSWORD_RECOVERY") { state.recoveryReady = true; state.authMode = "reset"; setTimeout(() => bootstrap().catch(console.error), 0); }
  if (event === "SIGNED_OUT") {
    const epoch = ++authEpoch;
    state.pushRequest++;
    if (supportsPush()) pushRegistration().then(registration => registration.pushManager.getSubscription())
      .then(subscription => authEpoch === epoch && !state.user ? subscription?.unsubscribe() : undefined).catch(console.error);
    if (state.roomChannel) supa.removeChannel(state.roomChannel);
    if (state.notificationChannel) supa.removeChannel(state.notificationChannel);
    if (state.dataChannel) supa.removeChannel(state.dataChannel);
    clearTimeout(state.dataRefreshTimer);
    state.roomChannel = null; state.roomChannelId = null; state.notificationChannel = null; state.dataChannel = null;
    state.user = null; state.profile = null; state.data = null; state.notifications = []; state.notificationPreferences = null; state.pushEnabled = false; state.pushReady = false;
    if (state.authMode !== "reset") setTimeout(render, 0);
  }
  if (event === "SIGNED_IN" && !state.user && state.authMode !== "reset" && state.authMode !== "reset-success") {
    authEpoch++;
    setTimeout(() => bootstrap().catch(console.error), 0);
  }
});
window.addEventListener("hashchange", render);
window.addEventListener("popstate", render);
navigator.serviceWorker?.addEventListener("message", event => {
  if (event.data?.type === "LIEF_PUSH_REFRESH") {
    if (state.user) loadNotificationSettings().catch(console.error);
    return;
  }
  if (event.data?.type !== "LIEF_NAVIGATE" || typeof event.data.url !== "string") return;
  try {
    goPath(safeNotificationTarget(event.data.url));
    event.ports?.[0]?.postMessage({ ok: true });
    const route = currentRoute();
    if (route.page === "room" && route.id) refreshTasks(route.id).catch(console.error);
    else refreshCurrent().catch(console.error);
  } catch (error) {
    console.error(error);
    event.ports?.[0]?.postMessage({ ok: false });
  }
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible" || !state.user) return;
  if (!root.querySelector('[data-form="overtime"]')) refreshCurrent().catch(console.error);
  loadNotificationSettings().catch(console.error);
  const route = currentRoute();
  if (route.page === "room" && route.id) refreshTasks(route.id).catch(console.error);
});
window.addEventListener("focus", () => {
  if (!state.user) return;
  loadNotifications().catch(console.error);
  if (pushOptedIn() && !state.pushReady) loadNotificationSettings().catch(console.error);
});
setInterval(() => {
  if (state.user && document.visibilityState === "visible") loadNotifications().catch(console.error);
}, 30000);
setInterval(() => {
  if (state.user && document.visibilityState === "visible" && pushOptedIn() && !state.pushReady)
    loadNotificationSettings().catch(console.error);
}, 120000);
setInterval(() => {
  if (!state.user || document.visibilityState !== "visible") return;
  if (!["shifts", "hours", "completed", "completed-shifts", "manager"].includes(currentRoute().page)) return;
  if (document.activeElement?.closest("form")) return;
  render();
}, 60000);
if ("serviceWorker" in navigator && window.isSecureContext) navigator.serviceWorker.register("/sw.js").catch(console.error);
bootstrap().catch(error => { console.error(error); root.innerHTML = `<div class="crew-gateway"><h1>App kon niet starten</h1><p>${e(getError(error))}</p></div>`; });
