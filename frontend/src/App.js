import { useState, useEffect, useLayoutEffect, createContext, useContext, useCallback, useMemo, useRef } from "react";
import { useMoneyFx } from "./moneyFx";
import "@/App.css";
import "@/mobile.css";
import "@/desktop.css";
import "@/sensa-skin.css";
import { BrowserRouter, Link, Routes, Route, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import axios from "axios";
import { Toaster, toast } from "sonner";
import {
  Plus,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Trash2,
  Edit,
  ExternalLink,
  Check,
  Archive,
  X,
  Circle,
  Target,
  Zap,
  Star,
  Clock,
  Bell,
  Send,
  Sparkles,
  Award,
  Settings,
  BarChart3,
  Megaphone,
  Calendar as CalendarIcon,
  MessageCircle,
  Users,
  Camera,
  Share2,
  FileText,
  CheckCircle,
  Palette,
  Video,
  Instagram,
  Gift,
  PlusCircle,
  Coffee,
  Music,
  Heart,
  Bookmark,
  Flag,
  Lightbulb,
  Phone,
  Mail,
  MapPin,
  ArrowLeft,
  Briefcase,
  Headphones,
  RotateCcw,
  RefreshCw,
  Smile,
  Info,
  Maximize2,
  Minimize2,
  ArrowRight,
  AlertTriangle,
  Bird,
  Laptop,
  Pencil,
  Paintbrush,
  Film,
  CircleCheck,
  Ellipsis,
  Wallet
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Calendar } from "@/components/ui/calendar";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { uk } from "date-fns/locale";
import { MoreHorizontal, Search, ArrowUpRight, ArrowUp, Paperclip } from "lucide-react";

// Garden-тема (затверджена 10.11 для головної) — на всьому застосунку, мобайл і десктоп.
// Клас на <html>, щоб тема діставала й до шторок і діалогів, які рендеряться в портал поза маршрутом.
if (typeof document !== 'undefined') document.documentElement.classList.add('sensa-home');

const BACKEND_URL = process.env.REACT_APP_BACKEND_URL;
const API = `${BACKEND_URL}/api`;
const ACTOR_USER_STORAGE_KEY = "poriadok_actor_user";
const ACCESS_CODE_STORAGE_KEY = "poriadok_access_granted";
const ACCESS_TOKEN_STORAGE_KEY = "poriadok_access_token";
const ACCESS_REVOKED_EVENT = "poriadok-access-revoked";
const demoFragment = window.location.hash;
const demoMode = demoFragment.startsWith("#demo=");
const demoEnded = demoFragment === "#demo-ended";
let demoInvite = demoMode ? demoFragment.slice("#demo=".length) : "";
let demoSession = null;
let demoActor = "";

const closeDemo = () => {
  demoSession = null;
  // Reload to clear data held by the live app, including undo and cached views.
  // Navigate without a fragment first when already at the home route.
  window.history.replaceState(null, "", "/#demo-ended");
  window.location.reload();
};

// Global Altegio-warning channel. Create/sync responses may carry an
// `altegio_warning` (service disabled / not in Altegio / push error). Any
// handler can surface it via emitAltegioWarning; <AltegioWarningHost/> renders
// the actionable dialog once, app-wide.
const ALTEGIO_WARNING_EVENT = "poriadok-altegio-warning";
const emitAltegioWarning = (warning) => {
  if (warning) window.dispatchEvent(new CustomEvent(ALTEGIO_WARNING_EVENT, { detail: warning }));
};

// True when any Radix dialog/alert/popover is open. Page-level ESC handlers use
// this so ESC first closes the active overlay (the overlay closes itself) and
// only navigates away when nothing is open.
const anyOverlayOpen = () => {
  try {
    if (document.querySelector('[role="dialog"],[role="alertdialog"]')) return true;
    // Radix modal dialogs lock body scroll + disable body pointer events while open.
    if (document.body.hasAttribute('data-scroll-locked')) return true;
    if (document.body.style.pointerEvents === 'none') return true;
    // Open popovers / dropdowns (calendars etc.)
    if (document.querySelector('[data-radix-popper-content-wrapper]')) return true;
    if (document.querySelector('[data-state="open"][role="menu"]')) return true;
  } catch {}
  return false;
};

const TEAM_USER_OPTIONS = [
  { id: "manager", label: "менеджер" },
  { id: "smm", label: "smm" },
  { id: "fairy", label: "феєчка" },
  { id: "marketer", label: "во" },
];
const ASSIGNEE_OPTIONS = TEAM_USER_OPTIONS;
const ASSIGNEE_LABELS = Object.fromEntries(ASSIGNEE_OPTIONS.map(({ id, label }) => [id, label]));
const normalizeAssignee = (value, fallback = "manager") => {
  const raw = String(value || "").trim().toLowerCase();
  const aliases = {
    manager: "manager",
    management: "manager",
    smm: "smm",
    fairy: "fairy",
    marketer: "marketer",
    marketing: "marketer",
    karolina: "manager",
    kasya: "smm",
    vo: "marketer",
  };
  return aliases[raw] || fallback;
};
const getAssigneeLabel = (value) => ASSIGNEE_LABELS[normalizeAssignee(value)] || ASSIGNEE_LABELS.manager;
const normalizeTeamMembers = (members = [], primary = "manager") => {
  const result = [];
  [primary, ...members].forEach((value) => {
    const id = normalizeAssignee(value, "");
    if (TEAM_USER_OPTIONS.some(user => user.id === id) && !result.includes(id)) result.push(id);
  });
  return result;
};
const toggleTeamMember = (members = [], id) => {
  const normalized = normalizeTeamMembers(members, "").filter(Boolean);
  return normalized.includes(id) ? normalized.filter(member => member !== id) : [...normalized, id];
};
const DEFAULT_TEAMWORK_START = "14:00";
const DEFAULT_TEAMWORK_END = "15:00";
const TEAMWORK_ICON = "users";
const TEAMWORK_COLOR = "blue";

const getTaskTeamworkAssignees = (task, fallback = "manager") => {
  if (!task?.teamwork) return [normalizeAssignee(task?.assignee, fallback)].filter(Boolean);
  return normalizeTeamMembers(task.team_members || [], task.assignee || fallback);
};

const expandStandaloneTaskForAssignees = (task, baseTask, fallback = "manager") => {
  return getTaskTeamworkAssignees(task, fallback).map((assignee) => ({
    ...baseTask,
    assignee,
    teamwork: !!task.teamwork,
    start_time: task.start_time, end_time: task.end_time,
    team_members: task.team_members || [],
    icon: task.teamwork ? TEAMWORK_ICON : baseTask.icon,
    color: task.teamwork ? TEAMWORK_COLOR : baseTask.color,
  }));
};

const TeamworkTaskFields = ({ task, setTask }) => {
  const teamwork = !!task?.teamwork;
  const selectedMembers = normalizeTeamMembers(task?.team_members || [], "").filter(Boolean);
  return (
    <div className={`teamwork-fields ${teamwork ? "active" : ""}`}>
      <label className="teamwork-toggle">
        <Checkbox
          checked={teamwork}
          className="teamwork-checkbox"
          onCheckedChange={(checked) => {
            const next = Boolean(checked);
            setTask({
              ...task,
              teamwork: next,
              team_members: next ? normalizeTeamMembers(task?.team_members || [], task?.assignee || "manager") : [],
              start_time: next ? (task?.start_time || DEFAULT_TEAMWORK_START) : task?.start_time,
              end_time: next ? (task?.end_time || DEFAULT_TEAMWORK_END) : task?.end_time,
              icon: next ? TEAMWORK_ICON : task?.icon,
              color: next ? TEAMWORK_COLOR : task?.color,
            });
          }}
        />
        <span className="teamwork-label">спільне завдання</span>
        <span className="teamwork-hint">додати в Google Calendar</span>
      </label>
      {teamwork && (
        <div className="teamwork-active-fields">
          <div className="teamwork-time-row">
            <label>
              <span>початок</span>
              <input
                type="time"
                value={task?.start_time || DEFAULT_TEAMWORK_START}
                onChange={(event) => setTask({ ...task, start_time: event.target.value })}
              />
            </label>
            <label>
              <span>кінець</span>
              <input
                type="time"
                value={task?.end_time || DEFAULT_TEAMWORK_END}
                onChange={(event) => setTask({ ...task, end_time: event.target.value })}
              />
            </label>
          </div>
          <div className="teamwork-member-grid">
            {TEAM_USER_OPTIONS.map((user) => {
              const checked = selectedMembers.includes(user.id) || normalizeAssignee(task?.assignee, "") === user.id;
              return (
                <label key={user.id} className={`teamwork-member-pill ${checked ? "selected" : ""}`}>
                  <Checkbox
                    checked={checked}
                    className="teamwork-member-checkbox"
                    onCheckedChange={() => setTask({ ...task, team_members: toggleTeamMember(task?.team_members || [], user.id) })}
                  />
                  <span>{user.label}</span>
                </label>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};

const getActorUser = () => {
  if (demoMode) return demoActor;
  try {
    const actor = localStorage.getItem(ACTOR_USER_STORAGE_KEY) || "";
    return actor ? normalizeAssignee(actor, "") : "";
  } catch {
    return "";
  }
};

const getStoredAccessToken = () => {
  if (demoMode || demoEnded) return demoSession?.token || "";
  try {
    return localStorage.getItem(ACCESS_TOKEN_STORAGE_KEY) || "";
  } catch {
    return "";
  }
};

axios.interceptors.request.use((config) => {
  const actor = getActorUser();
  const accessToken = getStoredAccessToken();
  if (accessToken && config.url?.includes("/api")) {
    config.headers = config.headers || {};
    config.headers["X-Access-Token"] = accessToken;
  }
  if (actor) {
    config.headers = config.headers || {};
    config.headers["X-Actor-User"] = actor;
  }
  return config;
});

axios.interceptors.response.use(
  (response) => {
    const url = response?.config?.url || "";
    const method = String(response?.config?.method || "").toLowerCase();
    if (
      url.includes("/tasks/standalone") &&
      ["post", "patch"].includes(method) &&
      response.data?.teamwork &&
      response.data?.google_calendar_last_error
    ) {
      toast.warning("таск створено, але Google Calendar не синхронізувався");
    }
    return response;
  },
  (error) => {
    const url = error?.config?.url || "";
    const isUnlockRequest = url.endsWith("/auth/access-code") || url.endsWith("/auth/demo-unlock");
    if (error?.response?.status === 401 && !isUnlockRequest) {
      if (demoMode) {
        closeDemo();
        return Promise.reject(error);
      }
      try {
        localStorage.removeItem(ACCESS_CODE_STORAGE_KEY);
        localStorage.removeItem(ACCESS_TOKEN_STORAGE_KEY);
      } catch {}
      window.dispatchEvent(new CustomEvent(ACCESS_REVOKED_EVENT));
      if (window.location.pathname !== "/" && !isMoneyEntryPage()) window.location.href = "/";
    }
    return Promise.reject(error);
  }
);

const AppContext = createContext();
export const useApp = () => useContext(AppContext);
const UndoContext = createContext({ pushUndo: () => {}, performUndo: () => false });
export const useUndo = () => useContext(UndoContext);

const TASK_HOTKEYS = [
  { label: "сьогодні", key: "` / 0" },
  { label: "+ день", key: "1-9" },
  { label: "видалити", key: "d / в" },
  { label: "закрити", key: "ESC" },
  { label: "зберегти", key: "⌘↵" },
];

const TaskHotkeysPanel = () => (
  <div
    className="task-key-guide hidden lg:block fixed z-[160] w-36 rounded-2xl px-3 py-3"
    style={{ left: "calc(50vw + 226px)", top: "50%", transform: "translateY(-50%)" }}
    data-testid="task-hotkeys-panel"
  >
    <p className="text-xs font-semibold mb-2">клавіші</p>
    <div className="space-y-1.5 text-xs">
      {TASK_HOTKEYS.map((hotkey) => (
        <div key={hotkey.key} className="flex items-center justify-between gap-2">
          <span>{hotkey.label}</span>
          <kbd className="hotkey-kbd">{hotkey.key}</kbd>
        </div>
      ))}
    </div>
  </div>
);

const TaskHotkeysInline = () => (
  <div className="md:hidden task-hotkeys-inline" data-testid="task-hotkeys-inline">
    <span>хоткеї</span>
    {TASK_HOTKEYS.map((hotkey) => (
      <kbd key={hotkey.key} className="hotkey-kbd">{hotkey.key}</kbd>
    ))}
  </div>
);


const api = {
  getEvents: () => axios.get(`${API}/events`),
  createEvent: (data) => axios.post(`${API}/events`, data),
  updateEvent: (id, data) => axios.put(`${API}/events/${id}`, data),
  deleteEvent: (id, confirmed = false) => axios.delete(`${API}/events/${id}`, { params: confirmed ? { manager_confirmed_cancellation: "true" } : {} }),
  deleteEventSeries: (id, confirmed = false) => axios.delete(`${API}/events/${id}/series`, { params: confirmed ? { manager_confirmed_cancellation: "true" } : {} }),
  cancelEventSeries: (id, confirmed = false) => axios.post(`${API}/events/${id}/cancel-series`, null, { params: confirmed ? { manager_confirmed_cancellation: "true" } : {} }),
  updateEventTask: (eventId, taskId, data) => axios.patch(`${API}/events/${eventId}/tasks/${taskId}`, data),
  deleteEventTask: async (eventId, taskId) => {
    try {
      return await axios.delete(`${API}/events/${eventId}/tasks/${taskId}`);
    } catch (error) {
      if (error?.response?.status === 405) {
        return axios.post(`${API}/events/${eventId}/tasks/${taskId}/delete`);
      }
      throw error;
    }
  },
  editTaskDef:   (taskId, data) => axios.patch(`${API}/task-definitions/${taskId}`, data),
  deleteTaskDef: (taskId) => axios.delete(`${API}/task-definitions/${taskId}`),
  createTaskDef: (data) => axios.post(`${API}/task-definitions`, data),
  revertTaskDef: (taskId) => axios.post(`${API}/task-definitions/${taskId}/revert`),
  listTaskDefOverrides: () => axios.get(`${API}/task-definitions/overrides`),
  createDayOff: (data) => axios.post(`${API}/days-off`, data),
  applyDayOffShifts: (id, plan) => axios.post(`${API}/days-off/${id}/apply`, plan),
  listDaysOff: () => axios.get(`${API}/days-off`),
  deleteDayOff: (id) => axios.delete(`${API}/days-off/${id}`),
  getSettings: () => axios.get(`${API}/settings`),
  updateSettings: (data) => axios.put(`${API}/settings`, data),
  addReminder: (data) => axios.post(`${API}/settings/reminders`, data),
  updateReminder: (id, data) => axios.put(`${API}/settings/reminders/${id}`, data),
  deleteReminder: (id) => axios.delete(`${API}/settings/reminders/${id}`),
  completeTask: (data) => axios.post(`${API}/tasks/complete`, data),
  completeSMMTask: (data) => axios.post(`${API}/tasks/smm/complete`, data),
  completeMarketingTask: (data) => axios.post(`${API}/tasks/marketing/complete`, data),
  getSMMTasksDefinition: () => axios.get(`${API}/smm/tasks-definition`),
  getTaskArchive: () => axios.get(`${API}/tasks/archive`),
  getStatistics: () => axios.get(`${API}/statistics`),
  createStandaloneTask: (data) => axios.post(`${API}/tasks/standalone`, data),
  getStandaloneTasks: () => axios.get(`${API}/tasks/standalone`, {
    params: { include_id: new URLSearchParams(window.location.search).get("task") || undefined },
  }),
  updateStandaloneTask: (id, completed) => axios.put(`${API}/tasks/standalone/${id}?completed=${completed}`),
  updateStandaloneTaskFull: (id, data) => axios.patch(`${API}/tasks/standalone/${id}`, data),
  deleteStandaloneTask: (id) => axios.delete(`${API}/tasks/standalone/${id}`),
  parseEvents: (text, signal) => axios.post(`${API}/events/parse`, { text }, { signal }),
  // Altegio API
  getAltegioStatus: () => axios.get(`${API}/altegio/status`),
  getAltegioEvents: () => axios.get(`${API}/altegio/events`),
  syncFromAltegio: () => axios.post(`${API}/altegio/sync/pull`),
  getEventBookings: (eventId) => axios.get(`${API}/altegio/event/${eventId}/bookings`),
  getEventAltegioUrl: (eventId) => axios.get(`${API}/events/${eventId}/altegio-url`),
  syncEventFromAltegio: (eventId) => axios.post(`${API}/altegio/event/${eventId}/sync`),
  refreshEventInAltegio: (eventId) => axios.post(`${API}/altegio/event/${eventId}/sync`, null, { params: { publish_description: true } }),
  exportEventToCalendar: (eventId) => axios.post(`${API}/calendar/events/${eventId}/export`),
  getTelegramStatus: (userId) => axios.get(`${API}/users/${userId}/telegram/status`),
  updateTelegramPreferences: (userId, data) => axios.patch(`${API}/users/${userId}/telegram/preferences`, data),
  createTelegramLinkCode: (userId) => axios.post(`${API}/users/${userId}/telegram/link-code`),
  getTelegramPreview: (kind, userId) => axios.get(`${API}/admin/telegram/preview/${kind}`, { params: { user_id: userId } }),
  muteTelegram: (userId) => axios.post(`${API}/users/${userId}/telegram/mute`),
  unmuteTelegram: (userId) => axios.post(`${API}/users/${userId}/telegram/unmute`),
  unlinkTelegram: (userId) => axios.post(`${API}/users/${userId}/telegram/unlink`),
  // Фінанси
  getFinanceSummary: (month, signal) => axios.get(`${API}/finance/summary`, { params: { month }, signal }),
  getFinanceEntries: (params, signal) => axios.get(`${API}/finance/entries`, { params, signal }),
  parseFinanceEntry: (text) => axios.post(`${API}/finance/parse`, { text }),
  createFinanceEntry: (data) => axios.post(`${API}/finance/entries`, data),
  updateFinanceEntry: (id, data) => axios.patch(`${API}/finance/entries/${id}`, data),
  deleteFinanceEntry: (id) => axios.delete(`${API}/finance/entries/${id}`),
  syncFinance: () => axios.post(`${API}/finance/sync`),
};

const getCancellationGuardDetail = (error) => {
  const detail = error?.response?.data?.detail;
  return detail?.code === "manager_confirmation_required" ? detail : null;
};

// Promise-based confirm dialogs (замість window.confirm). <ConfirmHost/> слухає
// CONFIRM_EVENT і рендерить AlertDialog (на мобайлі—нижня шторка .m-sheet).
// confirmAsync → true/false; choiceAsync → value обраної опції або null.
const CONFIRM_EVENT = "poriadok-confirm";
const confirmAsync = ({ title, message, confirmLabel = "так", cancelLabel = "ні", danger = false } = {}) => new Promise((resolve) => {
  window.dispatchEvent(new CustomEvent(CONFIRM_EVENT, { detail: {
    title, message, cancelLabel,
    options: [{ value: true, label: confirmLabel, danger }],
    resolve: (v) => resolve(v === true),
  } }));
});
const choiceAsync = ({ title, message, options = [], cancelLabel = "назад" } = {}) => new Promise((resolve) => {
  window.dispatchEvent(new CustomEvent(CONFIRM_EVENT, { detail: {
    title, message, cancelLabel, options,
    resolve: (v) => resolve(v ?? null),
  } }));
});

const confirmCancellationGuard = async (error) => {
  const detail = getCancellationGuardDetail(error);
  if (!detail) return false;
  return confirmAsync({
    title: "менеджер вже говорив з учасниками?",
    message: detail.message,
    confirmLabel: "так, узгоджено",
    cancelLabel: "ще ні",
    danger: true,
  });
};

const showCancellationGuardOrError = (error, fallback = "помилка") => {
  const detail = getCancellationGuardDetail(error);
  toast.error(detail?.message || getApiErrorMessage(error, fallback));
};

const getApiErrorMessage = (error, fallback = "помилка") => {
  const detail = error?.response?.data?.detail;
  if (typeof detail === "string" && detail.trim()) return detail;
  if (detail?.message) return detail.message;
  if (detail?.body) return String(detail.body);
  if (error?.message) return error.message;
  return fallback;
};

const isKadlTitle = (title = "") => /кадл|kadl/i.test(String(title));

const normalizeEventPayload = (event) => {
  const spots = parseInt(event.spots);
  return {
    ...event,
    spots: spots || (!event.from_ai_parse && isKadlTitle(event.title) ? 16 : 10),
  };
};

// Early-bird effective price today: regular `base` unless a still-valid tier
// (until >= today) is in effect; among valid tiers the one closing soonest wins.
// Mirrors backend _effective_price.
const effectivePrice = (base, tiers, todayStr) => {
  const today = todayStr || formatDateLocal(new Date());
  const valid = (tiers || [])
    .filter(t => t && t.price !== "" && t.price != null && t.until && String(t.until).slice(0, 10) >= today)
    .map(t => ({ until: String(t.until).slice(0, 10), price: parseFloat(t.price) }));
  if (valid.length) return valid.reduce((a, b) => (b.until < a.until ? b : a)).price;
  const b = parseFloat(base);
  return Number.isFinite(b) ? b : null;
};

// Flags suspicious early-bird rows (esp. from AI parsing) so the UI can paint
// the offending input red and the card can warn. Returns [{price, until}] of
// booleans per row — true = problematic. Rules: missing/≥regular price, missing
// date, duplicate "діє до" date, date in the past or after the event, and an
// inverted ladder (a later window cheaper than an earlier one).
const earlyBirdTierIssues = (tiers, regularPrice, eventDate) => {
  const rows = tiers || [];
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const eventDay = eventDate ? new Date(eventDate) : null;
  const reg = (regularPrice === "" || regularPrice == null) ? null : parseFloat(regularPrice);
  const untilCounts = {};
  rows.forEach((r) => { if (r.until) untilCounts[r.until] = (untilCounts[r.until] || 0) + 1; });
  // ladder: sorted by date, price should not drop as the date gets later
  const dated = rows.map((r, i) => ({ i, until: r.until, price: (r.price === "" || r.price == null) ? null : parseFloat(r.price) }))
    .filter((x) => x.until && x.price != null && !isNaN(x.price))
    .sort((a, b) => (a.until < b.until ? -1 : 1));
  const orderBad = new Set();
  for (let k = 1; k < dated.length; k++) {
    if (dated[k].price < dated[k - 1].price) { orderBad.add(dated[k].i); orderBad.add(dated[k - 1].i); }
  }
  return rows.map((r, i) => {
    const p = (r.price === "" || r.price == null) ? null : parseFloat(r.price);
    const d = r.until ? new Date(r.until) : null;
    let price = false, until = false;
    if (p == null || isNaN(p) || p <= 0) price = true;
    if (reg != null && p != null && p >= reg) price = true;
    if (orderBad.has(i)) price = true;
    if (!r.until) until = true;
    else {
      if (untilCounts[r.until] > 1) until = true;
      if (d && d < today) until = true;
      if (eventDay && d && d > eventDay) until = true;
    }
    return { price, until };
  });
};

// Early-bird editor: a bird icon; click adds one row [ціна · діє до]; then an
// underlined "+ додати ще одну сходинку" adds more. Uses the exact same field
// styling and date picker as the main form so rows line up pixel-for-pixel.
const EarlyBirdTiers = ({ tiers, onChange, eventDate, regularPrice }) => {
  const rows = tiers || [];
  const [openCal, setOpenCal] = useState(null);
  const update = (i, patch) => onChange(rows.map((r, idx) => idx === i ? { ...r, ...patch } : r));
  const add = () => onChange([...rows, { price: "", until: "" }]);
  const remove = (i) => onChange(rows.filter((_, idx) => idx !== i));
  const fmt = (d) => d ? `${new Date(d).getDate()} ${UK_MONTHS_NOMINATIVE[new Date(d).getMonth()]}` : "обери дату";
  // "діє до" must be within [today, дата події] — an early-bird can't end in the
  // past, nor run past the event itself.
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const eventDay = eventDate ? new Date(eventDate) : null;
  const calDisabled = eventDay ? { before: today, after: eventDay } : { before: today };
  const issues = earlyBirdTierIssues(rows, regularPrice, eventDate);

  if (rows.length === 0) {
    return (
      <button type="button" onClick={add}
        className="inline-flex items-center gap-2 text-sm font-medium text-secondary hover:text-[#1A1717] transition-colors">
        додати ранню пташку <Bird className="w-4 h-4" />
      </button>
    );
  }
  return (
    <div>
      {rows.map((r, i) => (
        <div key={i} className={`grid gap-3 grid-cols-[1fr_1fr_auto] sm:grid-cols-3 items-end ${i > 0 ? "mt-2" : ""}`}>
          <div className="form-field">
            {i === 0 && <Label className="text-sm text-secondary flex items-center gap-1.5"><Bird className="w-3.5 h-3.5" /> рання пташка</Label>}
            <input type="text" inputMode="numeric" placeholder="0" value={r.price}
              onChange={(e) => update(i, { price: e.target.value.replace(/[^0-9]/g, "") })}
              className={`form-input w-full ${issues[i]?.price ? "ring-2 ring-red-400 ring-inset" : ""}`} />
          </div>
          <div className="form-field">
            {i === 0 && <Label className="text-sm text-secondary">діє до</Label>}
            <Popover open={openCal === i} onOpenChange={(o) => setOpenCal(o ? i : null)}>
              <PopoverTrigger asChild>
                <button type="button" className={`form-input w-full text-left cursor-pointer ${r.until ? "" : "text-secondary"} ${issues[i]?.until ? "ring-2 ring-red-400 ring-inset" : ""}`}>{fmt(r.until)}</button>
              </PopoverTrigger>
              <PopoverContent className="w-auto p-2" align="start">
                <GardenDatePicker selected={r.until ? new Date(r.until) : undefined}
                  disabled={calDisabled}
                  onSelect={(d) => { if (d) update(i, { until: formatDateLocal(d) }); setOpenCal(null); }} />
              </PopoverContent>
            </Popover>
          </div>
          <div className="flex items-center h-12">
            <button type="button" onClick={() => remove(i)} title="прибрати"
              className="w-11 h-11 sm:w-9 sm:h-9 flex items-center justify-center rounded-full text-secondary hover:text-red-500 hover:bg-black/5 transition-colors">
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      ))}
      <button type="button" onClick={add} className="mt-3 text-sm panel-action text-secondary hover:text-[#1A1717] transition-colors">+ додати ще одну дату</button>
    </div>
  );
};

function EventParticipants({ eventId }) {
  const [open, setOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState(null);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setResult(null);
    axios.get(`${API}/events/${eventId}/participants`, { signal: controller.signal })
      .then(({ data }) => setResult({ rows: data.participants }))
      .catch(error => {
        if (!controller.signal.aborted) setResult({ error: getApiErrorMessage(error, "Не вдалося отримати список учасників.") });
      });
    return () => controller.abort();
  }, [eventId, open, attempt]);
  return <section className="py-2 text-sm">
    <button type="button" className="underline" aria-expanded={open} onClick={() => setOpen(!open)}>
      {open ? "сховати список учасників" : "показати список учасників"}
    </button>
    {open && <div className="mt-2" role="status">
      {!result ? "завантажую…" : result.error ? <>{result.error} <button type="button" className="underline" onClick={() => setAttempt(n => n + 1)}>повторити</button></>
        : !result.rows.length ? "Записів на подію немає." : <ul>{result.rows.map(person => <li key={person.id} className="py-1">
          {person.name || "Ім’я не вказано"} · місць: {person.seats} · {person.paid ? "оплачено" : "оплату не підтверджено"}
        </li>)}</ul>}
    </div>}
  </section>;
}

const getAltegioActivityUrl = async (eventId) => {
  const response = await api.getEventAltegioUrl(eventId);
  const url = response.data?.activity_url;
  if (!url) throw new Error("Event is not linked to an Altegio activity");
  return url;
};

const ensureAltegioSyncResult = (response) => {
  const data = response?.data || {};
  if (data.sync_status) {
    if (data.sync_status === "action") toast.error(data.sync_message);
    else toast.info("оновлення в черзі");
    return data;
  }
  // Disabled/offline service (or no service) — surface the actionable dialog
  // instead of throwing or claiming success.
  if (data.altegio_warning) {
    emitAltegioWarning(data.altegio_warning);
    return data;
  }
  if (!data.altegio_id) {
    throw new Error(data.message || "Altegio не повернув id події");
  }
  return data;
};

const copyTextToClipboard = async (text) => {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();
  document.execCommand("copy");
  document.body.removeChild(textarea);
};


const getBookedCount = (event) => Number(event?.altegio_booked_count ?? event?.booked_count ?? 0) || 0;
const isRegularSeriesEvent = (event) => Boolean(event?.source_event_id || event?.event_type === "regular");

const cancelEventAndArchive = async (event, { refreshEvents, onDone, confirmed = false } = {}) => {
  if (!event?.id) return false;
  try {
    await axios.patch(`${API}/events/${event.id}`, confirmed ? { cancelled: true, manager_confirmed_cancellation: true } : { cancelled: true });
    toast.success("подію скасовано і залишено в архіві");
    refreshEvents?.();
    onDone?.();
    return true;
  } catch (error) {
    if (await confirmCancellationGuard(error)) {
      return cancelEventAndArchive(event, { refreshEvents, onDone, confirmed: true });
    }
    showCancellationGuardOrError(error);
    return false;
  }
};

const deleteEventPermanentlyFlow = async (event, { refreshEvents, onDeleted, onCancelled } = {}) => {
  if (!event?.id) return false;
  let latest = event;
  let syncWarning = "";
  let deleteScope = "single";

  if (isRegularSeriesEvent(event)) {
    const scope = await choiceAsync({
      title: "що видаляємо?",
      message: `«${event.title || "подія"}»—частина регулярної серії.`,
      options: [
        { value: "single", label: "тільки цю подію" },
        { value: "series", label: "цю й усі наступні", danger: true },
      ],
      cancelLabel: "назад",
    });
    if (!scope) return false;
    deleteScope = scope;
  }

  const runDelete = (confirmed = false) => (
    deleteScope === "series" ? api.deleteEventSeries(latest.id, confirmed) : api.deleteEvent(latest.id, confirmed)
  );
  const deleteToast = (response) => {
    if (response?.data?.sync_status === "pending") return toast.info("видалення в черзі");
    if (deleteScope === "series") {
      toast.success(`серію видалено назавжди — ${response?.data?.deleted_count || 0} подій`);
    } else {
      toast.success("подію видалено назавжди");
    }
  };

  try {
    // A sync can create an activity. Deletion must only read before confirmation.
    if (event.altegio_id || event.altegio_activity_id) await axios.get(`${API}/altegio/event/${event.id}/bookings`);
    const refreshed = await axios.get(`${API}/events/${event.id}`);
    latest = refreshed.data || event;
  } catch (error) {
    syncWarning = getApiErrorMessage(error, "не вдалося оновити дані Altegio перед видаленням");
    latest = event;
  }

  const booked = getBookedCount(latest);
  if (booked > 0) {
    const shouldCancel = await confirmAsync({
      title: "видалити не можна",
      message: `На подію вже ${booked} куплених або заброньованих місць. Її можна лише скасувати: закриємо запис у Google Calendar і Altegio, а сама подія лишиться в архіві.`,
      confirmLabel: "скасувати подію",
      cancelLabel: "назад",
      danger: true,
    });
    if (!shouldCancel) return false;
    return cancelEventAndArchive(latest, { refreshEvents, onDone: onCancelled });
  }

  const scopeText = deleteScope === "series" ? "цю і всі наступні події серії" : "цю подію";
  // Явна кнопка «лише скасувати» = колишня гілка Cancel; закриття шторки—нічого не робить.
  const deleteChoice = await choiceAsync({
    title: `видалити ${scopeText} назавжди?`,
    message: `${syncWarning ? `${syncWarning}\n\nPoriadok ще раз перевірить бронювання перед видаленням.\n\n` : ""}Подія зникне з історії. Якщо не хочеш видаляти—можна лише скасувати її і залишити в архіві.`,
    options: [
      { value: "cancel", label: "лише скасувати" },
      { value: "delete", label: "видалити назавжди", danger: true },
    ],
    cancelLabel: "назад",
  });
  if (!deleteChoice) return false;
  if (deleteChoice === "cancel") {
    return cancelEventAndArchive(latest, { refreshEvents, onDone: onCancelled });
  }

  try {
    const response = await runDelete(false);
    deleteToast(response);
    refreshEvents?.();
    onDeleted?.();
    return true;
  } catch (error) {
    const detail = getCancellationGuardDetail(error);
    if (detail) {
      const shouldDeleteConfirmed = await confirmAsync({
        title: "менеджер усе перевірив?",
        message: `${detail.message}\n\nЯкщо менеджер уже перевірив Altegio й учасників—видалимо ${scopeText} назавжди.`,
        confirmLabel: "так, видалити",
        cancelLabel: "ні",
        danger: true,
      });
      if (shouldDeleteConfirmed) {
        try {
          const response = await runDelete(true);
          deleteToast(response);
          refreshEvents?.();
          onDeleted?.();
          return true;
        } catch (confirmedError) {
          const message = getApiErrorMessage(confirmedError, "не вдалося видалити після підтвердження");
          const shouldCancel = await confirmAsync({
            title: "скасувати подію замість видалення?",
            message: `${message}\n\nМожна скасувати подію і залишити її в архіві.`,
            confirmLabel: "скасувати подію",
            cancelLabel: "нічого не робити",
            danger: true,
          });
          if (shouldCancel) return cancelEventAndArchive(latest, { refreshEvents, onDone: onCancelled, confirmed: true });
          return false;
        }
      }
      const shouldCancel = await confirmAsync({
        title: "скасувати подію?",
        message: "Подія лишиться в архіві.",
        confirmLabel: "скасувати подію",
        cancelLabel: "нічого не робити",
        danger: true,
      });
      if (shouldCancel) return cancelEventAndArchive(latest, { refreshEvents, onDone: onCancelled, confirmed: true });
      return false;
    }
    if (error?.response?.status === 502) {
      const message = getApiErrorMessage(error, "не вдалося видалити подію з Google Calendar або Altegio");
      const shouldCancel = await confirmAsync({
        title: "видалити зараз не вийшло",
        message: `${message}\n\nМожна натомість скасувати подію і залишити її в архіві.`,
        confirmLabel: "скасувати подію",
        cancelLabel: "нічого не робити",
        danger: true,
      });
      if (shouldCancel) return cancelEventAndArchive(latest, { refreshEvents, onDone: onCancelled });
      return false;
    }
    showCancellationGuardOrError(error, "не вдалося видалити");
    return false;
  }
};

// Helper function to get booking status color
const getBookingStatusColor = (event) => {
  if (event.spots === null || event.altegio_booked_count == null) return 'default';

  const eventDate = new Date(event.date);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const daysUntil = Math.ceil((eventDate - today) / (1000 * 60 * 60 * 24));

  const bookedPercent = (event.altegio_booked_count / (event.spots || 10)) * 100;

  // < 4 days logic (higher priority)
  if (daysUntil < 4 && daysUntil >= 0) {
    if (bookedPercent >= 70) return 'green';
    if (bookedPercent >= 50) return 'orange';
    return 'red';
  }

  // < 7 days logic
  if (daysUntil < 7 && daysUntil >= 0) {
    if (bookedPercent >= 50) return 'green';
    if (bookedPercent >= 20) return 'orange';
    return 'red';
  }

  return 'default';
};

const getBookingColorClass = (color) => {
  switch (color) {
    case 'green': return 'text-emerald-600';
    case 'orange': return 'text-orange-500';
    case 'red': return 'text-red-500';
    default: return 'text-secondary';
  }
};


const startOfLocalMonth = (date) => {
  const d = new Date(date);
  d.setDate(1);
  d.setHours(0, 0, 0, 0);
  return d;
};

const isArchiveMonth = (monthDate, todayDate = new Date()) => startOfLocalMonth(monthDate) < startOfLocalMonth(todayDate);
const getEventDateKey = (event) => String(event?.date || '').split('T')[0];

const getEventArchiveStatus = (event, todayDate = new Date()) => {
  if (!event) return 'active';
  if (event.cancelled) return 'cancelled';
  const eventDate = new Date(event.date);
  eventDate.setHours(0, 0, 0, 0);
  const today = new Date(todayDate);
  today.setHours(0, 0, 0, 0);
  return eventDate < today ? 'completed' : 'active';
};

const getVisibleEventsForMonth = (events, currentMonth, todayDate = new Date()) => {
  const archiveMode = isArchiveMonth(currentMonth, todayDate);
  const monthPrefix = `${currentMonth.getFullYear()}-${String(currentMonth.getMonth() + 1).padStart(2, '0')}`;
  const today = new Date(todayDate);
  today.setHours(0, 0, 0, 0);
  return [...events]
    .filter((event) => {
      const dateKey = getEventDateKey(event);
      if (archiveMode) return dateKey.startsWith(monthPrefix);
      return !event.cancelled && !event.archived && new Date(event.date) >= today;
    })
    .sort((a, b) => new Date(a.date) - new Date(b.date));
};

const getDayEventStatus = (events, date, currentMonth, todayDate = new Date()) => {
  const dateKey = formatDateLocal(date);
  const archiveMode = isArchiveMonth(currentMonth, todayDate);
  const dayEvents = events.filter(event => getEventDateKey(event) === dateKey && (archiveMode || (!event.cancelled && !event.archived)));
  if (!dayEvents.length) return '';
  if (!archiveMode) return 'active';
  if (dayEvents.some(event => event.cancelled)) return 'cancelled';
  return 'completed';
};

const getEventArchiveClass = (event, todayDate = new Date()) => {
  const status = getEventArchiveStatus(event, todayDate);
  if (status === 'cancelled') return ' event-archive-cancelled';
  if (status === 'completed') return ' event-archive-completed';
  return '';
};

const EventArchiveIcon = ({ event, today }) => {
  const status = getEventArchiveStatus(event, today);
  if (status === 'cancelled') return <span className="event-archive-icon cancelled" title="скасовано"><X className="w-3.5 h-3.5" /></span>;
  if (status === 'completed') return <span className="event-archive-icon completed" title="відбулося"><Check className="w-3.5 h-3.5" /></span>;
  return null;
};

const GardenCalendar = ({ month, onMonthChange, selected, onSelect, children, ...props }) => (
  <div className="dsk-card dsk-calcard">
    <div className="dsk-calhead">
      <b>{UK_MONTHS_NOMINATIVE[month.getMonth()]} {month.getFullYear()}</b>
      <span className="dsk-calnav">
        <button type="button" className="dsk-mini" onClick={() => onMonthChange(new Date(month.getFullYear(), month.getMonth() - 1))} title="попередній місяць" aria-label="попередній місяць"><ChevronLeft aria-hidden="true" /></button>
        <button type="button" className="dsk-mini" onClick={() => onMonthChange(new Date(month.getFullYear(), month.getMonth() + 1))} title="наступний місяць" aria-label="наступний місяць"><ChevronRight aria-hidden="true" /></button>
        {children}
      </span>
    </div>
    <Calendar mode="single" locale={uk} weekStartsOn={1} month={month} onMonthChange={onMonthChange} selected={selected} onSelect={onSelect} className="dsk-cal"
      classNames={{ months: "dsk-cal-months", month: "dsk-cal-month", caption: "dsk-hidden", table: "dsk-cal-table", head_row: "dsk-cal-row", head_cell: "dsk-cal-w", row: "dsk-cal-row", cell: "dsk-cal-cell", day: "dsk-cal-d", day_today: "is-today", day_outside: "is-outside", day_selected: "is-selected", day_disabled: "is-disabled", day_hidden: "dsk-hidden" }}
      {...props} />
  </div>
);

const dismissInlineCalendar = (open, setOpen) => event => {
  if (!open) return;
  event.preventDefault();
  setOpen(false);
};

const GardenDatePicker = ({ selected, onSelect, disabled }) => {
  const [month, setMonth] = useState(() => selected || new Date());
  return <div className="garden-date-picker">
    <GardenCalendar month={month} onMonthChange={setMonth} selected={selected} onSelect={onSelect} disabled={disabled} />
  </div>;
};

const GardenDateButton = ({ value, onChange, label }) => {
  const [open, setOpen] = useState(false);
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild>
      <button className="garden-date-button" type="button" aria-label={label}>
        <CalendarIcon size={16} />{value ? formatDateUkrainian(value) : "обери дату"}
      </button>
    </PopoverTrigger>
    <PopoverContent align="center">
      <GardenDatePicker selected={value ? parseYmdLocal(value) : undefined} onSelect={date => {
        if (date) { onChange(formatDateLocal(date)); setOpen(false); }
      }} />
    </PopoverContent>
  </Popover>;
};

const renderEventCalendarDay = (date, events, currentMonth, today) => {
  const status = getDayEventStatus(events, date, currentMonth, today);
  return (
    <div className="calendar-day-content">
      <span>{date.getDate()}</span>
      {status === 'active' && <span className="event-dot" />}
      {status === 'cancelled' && <X className="archive-day-icon cancelled" />}
      {status === 'completed' && <Check className="archive-day-icon completed" />}
    </div>
  );
};

const isEditableTarget = (target) => {
  const tag = target?.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || target?.isContentEditable;
};


const getStandaloneTaskPayload = (task, overrides = {}) => {
  const source = { ...(task || {}), ...overrides };
  const assignee = normalizeAssignee(source.assignee, 'manager');
  return {
    title: source.title || '',
    note: source.note?.trim(),
    date: source.date,
    move_date: source.move_date ?? (source._originalDate == null ? undefined : source.date !== source._originalDate),
    icon: source.teamwork ? TEAMWORK_ICON : (source.icon || 'coffee'),
    type: source.type || 'regular',
    color: source.teamwork ? TEAMWORK_COLOR : (source.color || 'manager'),
    assignee,
    event_id: source.event_id || '',
    order: source.order || 0,
    teamwork: !!source.teamwork,
    team_members: source.teamwork ? normalizeTeamMembers(source.team_members, assignee) : [],
    start_time: source.teamwork ? (source.start_time || DEFAULT_TEAMWORK_START) : null,
    end_time: source.teamwork ? (source.end_time || DEFAULT_TEAMWORK_END) : null,
  };
};


// Extended icon mapping
const ICONS = {
  bell: Bell, target: Target, zap: Zap, star: Star, clock: Clock, send: Send,
  sparkles: Sparkles, circle: Circle, megaphone: Megaphone, calendar: CalendarIcon,
  message: MessageCircle, users: Users, camera: Camera, share: Share2,
  file: FileText, check: CheckCircle, palette: Palette, video: Video,
  instagram: Instagram, gift: Gift, coffee: Coffee, music: Music, heart: Heart,
  bookmark: Bookmark, flag: Flag, lightbulb: Lightbulb, phone: Phone, mail: Mail,
  mappin: MapPin, briefcase: Briefcase, headphones: Headphones,
  laptop: Laptop, pencil: Pencil, brush: Paintbrush, film: Film,
};

// Unique icons for custom tasks (not used in standard reminders)
// Unified 14 task icons for all dialogs
const TASK_ICONS = [
  { value: "instagram", label: "інстаграм", Icon: Instagram },
  { value: "send", label: "паперовий літачок", Icon: Send },
  { value: "video", label: "відеокамера", Icon: Video },
  { value: "camera", label: "фотоапарат", Icon: Camera },
  { value: "film", label: "кіноплівка", Icon: Film },
  { value: "laptop", label: "ноутбук", Icon: Laptop },
  { value: "pencil", label: "олівець", Icon: Pencil },
  { value: "brush", label: "пензель", Icon: Paintbrush },
  { value: "users", label: "команда", Icon: Users },
  { value: "message", label: "повідомлення", Icon: MessageCircle },
  { value: "coffee", label: "чашка", Icon: Coffee },
  { value: "mappin", label: "позначка на мапі", Icon: MapPin },
  { value: "briefcase", label: "портфель", Icon: Briefcase },
  { value: "bell", label: "дзвінок", Icon: Bell },
  { value: "target", label: "мішень", Icon: Target },
];


// SMM task icons mapping
const SMM_ICONS = {
  smm_text_announcement: "file", smm_text_video: "file", smm_approve_texts: "file",
  smm_design_announcement: "video", smm_approve_announcement: "check",
  smm_post_insta: "instagram", smm_post_tg: "send", smm_ambassadors: "users",
  smm_influencers: "star", smm_story_reminder: "message", smm_storytelling: "message",
  smm_video_master: "video", smm_past_events: "share", smm_targeting: "target",
  smm_direct: "send", smm_tg_reminder: "bell",
  mgmt_lucky_ticket: "gift",
  smm_shoot_content: "camera", smm_shoot_content_child: "camera",
  smm_post_stories: "instagram", smm_post_stories_child: "instagram",
  smm_upload_google: "share",
  smm_extra_storytelling: "message", smm_extra_reel: "video",
  mktg_check_announce: "circle", mktg_start_targeting: "target",
  mktg_update_target_50: "target", mktg_update_target_60: "target", mktg_update_target_80: "target",
  mktg_stop_targeting: "target",
  smm_video_master_subtitles: "video", smm_video_feedbacks: "video",
};

// Get task color - from SMM definition or standalone task
const getTaskColor = (taskId, smmTasksDefinition, standaloneTask) => {
  if (standaloneTask?.color) return standaloneTask.color;
  const smmTask = smmTasksDefinition?.find(t => t.id === taskId);
  return smmTask?.color || "manager";
};

// Color class mapping (no special-case for SMM/SMM — neutral across all assignees)
const getColorClass = (color) => {
  const normalizedColor = normalizeAssignee(color, color);
  if (normalizedColor === "marketer" || color === "orange") return "orange";
  if (color === "red") return "red";
  if (color === "purple") return "purple";
  if (color === "blue") return "blue";
  if (color === "pink") return "pink";
  if (color === "teal") return "teal";
  return "manager";
};

const eventTaskIcon = (definition, override) => override?.icon || definition.icon || SMM_ICONS[definition.id] || "circle";

const getIconComponent = (iconName) => ICONS[iconName] || Circle;

// Navigation Icons
const TasksIcon = ({ className }) => (
  <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
    <circle cx="6" cy="6" r="4" /><line x1="12" y1="6" x2="22" y2="6" />
    <circle cx="6" cy="18" r="4" /><line x1="12" y1="18" x2="22" y2="18" />
  </svg>
);

const EventsIcon = ({ className }) => (
  <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
    <rect x="3" y="4" width="18" height="18" rx="2" />
    <line x1="3" y1="10" x2="21" y2="10" /><circle cx="8" cy="16" r="2" />
  </svg>
);

const SettingsIcon = ({ className }) => (
  <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
    <circle cx="12" cy="12" r="8" /><circle cx="12" cy="12" r="3" />
  </svg>
);

const StatsIcon = ({ className }) => (
  <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
    <line x1="4" y1="20" x2="4" y2="10" /><line x1="10" y1="20" x2="10" y2="6" />
    <line x1="16" y1="20" x2="16" y2="12" />
  </svg>
);

const SMMIcon = ({ className }) => (
  <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
    <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
  </svg>
);

// Ukrainian formatting
const pluralUa = (n, one, few, many) => { const m10 = n % 10, m100 = n % 100; if (m10 === 1 && m100 !== 11) return one; if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few; return many; };
const UK_MONTHS = ["січня", "лютого", "березня", "квітня", "травня", "червня", "липня", "серпня", "вересня", "жовтня", "листопада", "грудня"];
const UK_MONTHS_SHORT = ["січ", "лют", "бер", "кві", "тра", "чер", "лип", "сер", "вер", "жов", "лис", "гру"];
const UK_MONTHS_NOMINATIVE = ["січень", "лютий", "березень", "квітень", "травень", "червень", "липень", "серпень", "вересень", "жовтень", "листопад", "грудень"];

// Render task condition as a short chip text. Returns null when no condition.
const formatTaskCondition = (cond) => {
  if (!cond || !cond.type) return null;
  if (cond.type === 'booking_below') return `<${cond.threshold}%`;
  if (cond.type === 'booking_above') return `>${cond.threshold}%`;
  return null;
};
const targetingSchedule = (id, date, condition) => {
  if (!/^mktg_(start_targeting|stop_targeting|update_target_)/.test(id) || !date) return null;
  const threshold = formatTaskCondition(condition);
  return [formatDateUkrainian(date), threshold && `заповнення ${threshold}`].filter(Boolean).join(" · ");
};

const eventColumnTasks = (event, definitions, field, completedField) => definitions.flatMap(def => {
  const date = event[field]?.[def.id];
  if (!date) return [];
  const override = event.task_overrides?.[def.id] || {};
  return [{ ...def, name: override.title || def.name, date, icon: eventTaskIcon(def, override),
    assignee: override.assignee, completed: !!event[completedField]?.[def.id] }];
}).sort((a, b) => a.date.localeCompare(b.date));

const EventTaskColumn = ({ title, tasks, panelClass = "panel-sand", colorCls = "", onToggle }) => (
  <div className={`desktop-column work-panel event-task-panel ${panelClass}`}>
    <div className="px-4 py-3 font-semibold">{title}</div>
    <div className="column-content">
      {[true, false].map(done => {
        const group = tasks.filter(task => task.completed === done);
        return <section key={String(done)} aria-label={done ? "виконано" : "відкриті"}>
          <h3 className="text-xs text-secondary py-2">{done ? "виконано" : "відкриті"} · {group.length}</h3>
          {group.map(task => {
            const Icon = getIconComponent(task.icon);
            const schedule = targetingSchedule(task.id, task.date, task.condition);
            return <button type="button" key={task.id} role="checkbox" aria-checked={done}
              className="task-item w-full text-left" onClick={() => onToggle(task.id, !done)} data-testid={`detail-task-${task.id}`}>
              <span className={`task-icon ${colorCls}`}><Icon /></span>
              <span className="flex-1 min-w-0">
                <span className={`block text-sm font-medium ${done ? "line-through" : ""}`}>{task.name}</span>
                <span className="block text-xs text-secondary">{schedule || [formatDateUkrainian(task.date), formatTaskCondition(task.condition)].filter(Boolean).join(" · ")}</span>
              </span>
              <span className={`task-checkbox ${done ? "checked" : ""}`}>{done && <Check />}</span>
            </button>;
          })}
        </section>;
      })}
    </div>
  </div>
);

const UK_WEEKDAYS = ["неділя", "понеділок", "вівторок", "середа", "четвер", "пʼятниця", "субота"];
// Accusative weekday phrases with eufonic preposition (в / у picked to avoid
// awkward consonant stacking like "в вівторок"). Reads as a date prefix:
// "Poriadok у вівторок 19 травня".
const UK_WEEKDAY_PHRASE = [
  "в неділю",
  "в понеділок",
  "у вівторок",
  "в середу",
  "у четвер",
  "в пʼятницю",
  "в суботу",
];

const formatDateUkrainian = (dateStr) => {
  const date = new Date(dateStr);
  return `${date.getDate()} ${UK_MONTHS[date.getMonth()]}`;
};

// «10 лис» — коротка дата для рядків задач на десктопі (рядок YYYY-MM-DD читаємо як локальну дату).
const formatShortDateUk = (value) => {
  const [y, m, d] = String(value || "").split("T")[0].split("-").map(Number);
  if (!y || !m || !d) return "";
  return `${d} ${UK_MONTHS_SHORT[m - 1]}`;
};
// Типографський апостроф для назв днів («пʼятниця»).
const withUaApostrophe = (s) => String(s || "").replace(/'/g, "ʼ");

const formatDateWithWeekday = (date) => {
  const d = date instanceof Date ? date : new Date(date);
  return {
    day: d.getDate(),
    month: UK_MONTHS[d.getMonth()],
    weekday: UK_WEEKDAYS[d.getDay()],
    phrase: UK_WEEKDAY_PHRASE[d.getDay()],
  };
};

// Helper function to format date as YYYY-MM-DD using LOCAL timezone (avoids UTC shift issues)
const formatDateLocal = (date) => {
  const d = date instanceof Date ? date : new Date(date);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const shiftDateLocal = (dateStr, offset) => {
  const d = new Date(dateStr);
  d.setDate(d.getDate() + offset);
  return formatDateLocal(d);
};

const formatMonthShort = (monthStr) => {
  const [year, month] = monthStr.split("-");
  return `${UK_MONTHS_SHORT[parseInt(month) - 1]}. ${year.slice(2)} р.`;
};

// Back with fallback: if the page was opened directly (deep link / new tab),
// there is no in-app history and navigate(-1) would leave the app or do nothing.
const goBackOr = (navigate, fallback) => {
  const idx = window.history.state?.idx;
  if (idx === 0 || (idx == null && window.history.length <= 1)) navigate(fallback, { replace: true });
  else navigate(-1);
};

// Bottom Navigation — 4 розділи (сьогодні / події / контент / ще)
const MORE_NAV_PATHS = ["/more", "/money", "/smm", "/cal", "/stats", "/analytics", "/settings"];
const BottomNav = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const navItems = [
    { path: "/", icon: CircleCheck, label: "сьогодні" },
    { path: "/events", icon: CalendarIcon, label: "події" },
    { path: "/content", icon: FileText, label: "контент" },
    { path: "/more", icon: Ellipsis, label: "ще" },
  ];
  const isActive = (path) => path === "/more" ? MORE_NAV_PATHS.includes(location.pathname) : location.pathname === path;

  const handleNavClick = (path) => {
    navigate(path);
    window.scrollTo(0, 0);
  };

  return (
    <nav className="m-nav" aria-label="розділи">
      {navItems.map((item) => (
        <button key={item.path} type="button" aria-current={isActive(item.path) ? "page" : undefined} onClick={() => handleNavClick(item.path)} data-testid={`nav-${item.path.replace('/', '') || 'today'}`}>
          <item.icon strokeWidth={1.5} aria-hidden="true" />
          <span>{item.label}</span>
        </button>
      ))}
    </nav>
  );
};

// «ще» (Mobile) — розділи, що не влізли в нижню навігацію
const MorePage = () => {
  const navigate = useNavigate();
  const isMobile = useIsMobileLayout();
  useEffect(() => { if (!isMobile) navigate("/", { replace: true }); }, [isMobile, navigate]);
  const items = [
    { path: "/smm", icon: Megaphone, label: "smm", hint: "задачі smm і архів" },
    { path: "/cal", icon: CalendarIcon, label: "календар" },
    { path: "/money", icon: Wallet, label: "гроші", hint: "надходження й витрати" },
    { path: "/stats", icon: BarChart3, label: "аналітика" },
    { path: "/settings", icon: Settings, label: "налаштування" },
    { path: "/?dayoff=1", icon: Coffee, label: "вихідний день" },
    { path: "/money/new", icon: Plus, label: "нова витрата", reload: true },
    { path: "/task/new", icon: Plus, label: "нове завдання" },
    { path: "/event/new", icon: PlusCircle, label: "нова подія" },
  ];
  if (!isMobile) return null;
  return (
    <div className="m-ui">
      <div className="m-page">
        <h1 className="m-d">ще</h1>
        <div className="m-list" style={{ marginTop: 24 }}>
          {items.map(({ path, icon: Icon, label, hint, reload }) => (
            <button key={path} type="button" className="m-row" onClick={() => reload ? window.location.assign(path) : navigate(path)} data-testid={`more-${label}`}>
              <Icon className="m-more-ico" strokeWidth={1.5} aria-hidden="true" />
              <span className="m-b" style={{ flex: 1 }}>{label}</span>
              {hint && <span className="m-c">{hint}</span>}
              <ChevronRight className="m-more-chev" strokeWidth={1.5} aria-hidden="true" />
            </button>
          ))}
        </div>
      </div>
      <BottomNav />
    </div>
  );
};

const DesktopScreenHeader = ({ title, children, onClose, testId }) => {
  const navigate = useNavigate();
  const close = onClose || (() => goBackOr(navigate, "/"));
  const headerRef = useRef(null);
  useEffect(() => {
    const onKey = e => {
      if (e.key !== "Escape" || e.defaultPrevented || e.repeat || anyOverlayOpen() ||
          document.querySelector("dialog[open], .money-screen .menu")) return;
      const headers = document.querySelectorAll(".section-header");
      if (headers[headers.length - 1] !== headerRef.current) return;
      e.preventDefault();
      close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close]);
  return <header ref={headerRef} className="desktop-header section-header">
    <h1>{title}</h1>
    {children && <div className="section-header-tools">{children}</div>}
    <button type="button" className="section-close" aria-label="закрити" aria-keyshortcuts="Escape"
      title="закрити (Esc)" onClick={close} data-testid={testId}><span className="desktop-header-btn" aria-hidden="true"><X size={20} /></span>
      <span className="section-close-hint" aria-hidden="true">або <kbd>ESC</kbd> щоб закрити</span></button>
  </header>;
};

const FullscreenModal = ({ isOpen, onClose, title, children }) => {
  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 bg-[#F6F5F1]">
      <div className="desktop-dashboard">
        <DesktopScreenHeader title={title} onClose={onClose} testId="fullscreen-close-area" />
        <div className="flex-1 overflow-hidden">
          {children}
        </div>
      </div>
    </div>
  );
};

// Task Item Component
const TaskItem = ({ task, onToggle, onEventClick, onStandaloneClick, showDate = false, isOverdue = false }) => {
  const IconComponent = task.icon ? getIconComponent(task.icon) : Circle;
  const [localCompleted, setLocalCompleted] = useState(task.completed);
  const [isExiting, setIsExiting] = useState(false);

  useEffect(() => { setLocalCompleted(task.completed); setIsExiting(false); }, [task.completed, task.event_id, task.reminder_id]);

  const handleToggle = (checked) => {
    setLocalCompleted(checked);
    if (isOverdue && checked) {
      setTimeout(() => setIsExiting(true), 500);
      setTimeout(() => onToggle(task.event_id, task.reminder_id, checked, task.is_standalone), 1000);
    } else {
      onToggle(task.event_id, task.reminder_id, checked, task.is_standalone);
    }
  };

  const handleClick = () => {
    if (task.is_standalone && onStandaloneClick) onStandaloneClick(task);
    else if (!task.is_standalone && onEventClick) onEventClick(task.event_id);
  };

  return (
    <div className={`task-item transition-all duration-500 ${localCompleted ? "opacity-40" : ""} ${isExiting ? "opacity-0 -translate-x-4 h-0 py-0 overflow-hidden" : ""}`}>
      <div className={`task-icon ${task.color || ""}`}><IconComponent /></div>
      <div className="flex-1 min-w-0 cursor-pointer" onClick={handleClick}>
        <p className="text-base font-medium">{task.reminder_name}</p>
        <p className="text-sm text-secondary lowercase">{task.event_title}</p>
        {task.target_month && <p className="text-xs text-gray-400">{UK_MONTHS[parseInt(task.target_month.split('-')[1]) - 1]}</p>}
      </div>
      {showDate && <span className="text-secondary text-sm whitespace-nowrap ml-2">{formatDateUkrainian(task.reminder_date)}</span>}
      <button className={`task-checkbox ${localCompleted ? "checked" : ""}`} onClick={(e) => { e.stopPropagation(); handleToggle(!localCompleted); }}>
        <Check className="w-4 h-4" />
      </button>
    </div>
  );
};

// SMM Task Item
// SMM Task Item with color support
const SMMTaskItem = ({ task, onToggle, onEventClick, onStandaloneClick, onEdit, onTaskEdit, onOverlapClick, showDate = false, smmTasksDefinition = [], mobile = false, isOverdue = false }) => {
  const { pathname } = useLocation();
  const eventTitle = pathname === "/" && task.event_title &&
    String(task.task_name || "").toLocaleLowerCase("uk-UA").includes(String(task.event_title).toLocaleLowerCase("uk-UA"))
    ? "" : task.event_title;

  const teamTime = task.teamwork && task.start_time && task.end_time
    ? `${task.start_time}–${task.end_time}` : "";
  const schedule = targetingSchedule(task.task_id, task.task_date, task.condition);

  // Get task color - directly from task object (set by getSMMTasks)
  const taskColor = task.color || "manager";
  const colorClass = getColorClass(taskColor);

  const [localCompleted, setLocalCompleted] = useState(task.completed);

  useEffect(() => { setLocalCompleted(task.completed); }, [task.completed]);

  const handleToggle = () => {
    const newCompleted = !localCompleted;
    setLocalCompleted(newCompleted);
    onToggle(task.event_id, task.task_id, newCompleted, task.is_standalone, task);
  };

  const handleClick = () => {
    if (onTaskEdit) onTaskEdit(task);
    else if (task.is_standalone && onStandaloneClick) onStandaloneClick(task);
    else if (!task.is_standalone && onEventClick) onEventClick(task.event_id);
  };

  if (mobile) {
    const sub = [teamTime, eventTitle, task.target_month ? UK_MONTHS_NOMINATIVE[parseInt(task.target_month.split('-')[1]) - 1] : ""].filter(Boolean).join(" · ");
    return (
      <div className="m-row m-task-row" role="button" tabIndex={0} onClick={handleClick} onKeyDown={(e) => { if (e.key === 'Enter') handleClick(); }} data-testid={`task-item-${task.task_id || task.event_id}`}>
        <button type="button" role="checkbox" aria-checked={localCompleted} aria-label={localCompleted ? "повернути" : "позначити виконаним"} className={`m-chk ${localCompleted ? "is-done" : ""} ${isOverdue && !localCompleted ? "m-chk--overdue" : ""}`} onClick={(e) => { e.stopPropagation(); handleToggle(); }}>
          {localCompleted && <Check color="#FFFFFF" strokeWidth={3} width={12} height={12} aria-hidden="true" />}
        </button>
        <span style={{ flex: 1, minWidth: 0 }}>
          <span className={`m-b m-ellipsis ${localCompleted ? "m-done" : ""}`} style={{ display: 'block' }}>{task.task_name}</span>
          {schedule && <span className="m-c" style={{ display: "block" }}>{schedule}</span>}
          {sub && <span className="m-c m-ellipsis" style={{ display: 'block' }}>{sub}</span>}
        </span>
        {task.isOverlapping && (
          onOverlapClick ? (
            <button type="button" className="m-txt m-txt--danger m-task-overlap" onClick={(e) => { e.stopPropagation(); onOverlapClick(task); }} title="на цей день є інший анонс — перенести">перетин</button>
          ) : <span className="m-c m-red">перетин</span>
        )}
        {showDate && !schedule && <span className={`m-c ${isOverdue ? "m-red" : ""}`} style={{ whiteSpace: 'nowrap' }}>{formatDateUkrainian(task.task_date)}</span>}
      </div>
    );
  }

  // Десктоп (v3): чекбокс ліворуч, назва 15/500, під нею подія, праворуч коротка дата.
  const deskSub = [teamTime, eventTitle, task.target_month ? UK_MONTHS_NOMINATIVE[parseInt(task.target_month.split('-')[1]) - 1] : ""].filter(Boolean).join(" · ");
  return (
    <div className={`dsk-task ${localCompleted ? "is-done" : ""}`} onClick={handleClick} data-testid={`task-item-${task.task_id || task.event_id}`}>
      <button
        type="button"
        role="checkbox"
        aria-checked={localCompleted}
        aria-label={localCompleted ? "повернути" : "позначити виконаним"}
        className={`dsk-chk ${localCompleted ? "is-done" : ""} ${isOverdue && !localCompleted ? "is-overdue" : ""} ${colorClass}`}
        onClick={(e) => { e.stopPropagation(); handleToggle(); }}
      >
        {localCompleted && <Check color="#FFFFFF" strokeWidth={3.4} width={11} height={11} aria-hidden="true" />}
      </button>
      <button type="button" className="dsk-task-main">
        <span className="dsk-task-title" title={task.task_name}>{task.task_name}</span>
        {schedule && <span className="dsk-task-sub">{schedule}</span>}
        {deskSub && <span className="dsk-task-sub">{deskSub}</span>}
      </button>
      {task.isOverlapping && (
        onOverlapClick ? (
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); onOverlapClick(task); }}
            className="task-overlap-badge dsk-overlap"
            title="на цей день є інший анонс—клікни, щоб перенести"
          >перетин</button>
        ) : (
          <span className="dsk-overlap" title="на цей день є інший анонс">перетин</span>
        )
      )}
      {showDate && !schedule && <span className={`dsk-task-when ${isOverdue && !localCompleted ? "is-overdue" : ""}`}>{formatShortDateUk(task.task_date)}</span>}
    </div>
  );
};

// Dialog that opens when user clicks the "перетин" badge.
// Suggests less-busy nearby dates to move the announcement to.
const OverlapResolverDialog = ({ task, open, onClose, onResolved }) => {
  const { events, standaloneTasks, smmTasksDefinition } = useApp();
  const isMobile = useIsMobileLayout();
  const currentDate = task?.task_date || task?.reminder_date;
  const taskName = task?.task_name || task?.reminder_name || "";
  const eventTitle = task?.event_title || "";

  // Tally tasks scheduled on a given date across all columns.
  const computeLoad = useCallback((dateStr) => {
    let announcements = 0, smm = 0, mgmt = 0, mktg = 0;
    const annIds = new Set((smmTasksDefinition || []).filter(s => s.is_announcement).map(s => s.id));
    (events || []).forEach(e => {
      if (e.cancelled || e.archived) return;
      Object.entries(e.smm_tasks || {}).forEach(([tid, d]) => {
        if (d === dateStr) {
          smm++;
          if (annIds.has(tid)) announcements++;
        }
      });
      Object.values(e.reminders || {}).forEach(d => { if (d === dateStr) mgmt++; });
      Object.values(e.marketing_tasks || {}).forEach(d => { if (d === dateStr) mktg++; });
    });
    (standaloneTasks || []).forEach(t => {
      if (t.date === dateStr && !t.completed) {
        if (t.assignee === 'smm') smm++;
        else if (t.assignee === 'marketer') mktg++;
        else mgmt++;
      }
    });
    return { announcements, smm, mgmt, mktg };
  }, [events, standaloneTasks, smmTasksDefinition]);

  const suggestions = useMemo(() => {
    if (!currentDate) return [];
    const todayD = new Date(); todayD.setHours(0, 0, 0, 0);
    const baseD = new Date(currentDate); baseD.setHours(0, 0, 0, 0);
    const out = [];
    for (let offset = -7; offset <= 14; offset++) {
      const d = new Date(baseD); d.setDate(d.getDate() + offset);
      if (d < todayD) continue;
      const dStr = formatDateLocal(d);
      if (dStr === currentDate) continue;
      const load = computeLoad(dStr);
      // Score: free-of-announcements is the dominant factor; then SMM density;
      // then proximity to original date.
      const score = (load.announcements === 0 ? 1000 : -1000 * load.announcements)
                  - load.smm * 8
                  - load.mgmt * 2
                  - Math.abs(offset) * 3;
      out.push({ date: dStr, dateObj: d, load, score, offset });
    }
    return out.sort((a, b) => b.score - a.score).slice(0, 7);
  }, [currentDate, computeLoad]);

  const currentLoad = currentDate ? computeLoad(currentDate) : null;

  const handleMove = async (newDate) => {
    if (!task) return;
    try {
      if (task.is_standalone) {
        // Standalone PATCH requires the full body — find the source task.
        const src = (standaloneTasks || []).find(t => t.id === (task.task_id || task.event_id));
        if (!src) throw new Error('standalone task not found');
        await axios.patch(`${API}/tasks/standalone/${src.id}`, {
          title: src.title,
          date: newDate,
          icon: src.icon,
          type: src.type,
          color: src.color,
          assignee: src.assignee,
        });
      } else {
        await axios.patch(`${API}/events/${task.event_id}/tasks/${task.task_id}`, { date: newDate });
      }
      toast.success('перенесено!');
      if (onResolved) onResolved();
      onClose();
    } catch (e) {
      console.error(e);
      toast.error('не вдалось перенести');
    }
  };

  const dayShort = (d) => ['нд', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'][d.getDay()];
  const totalOf = (load) => (load?.announcements || 0) + (load?.smm || 0) + (load?.mgmt || 0) + (load?.mktg || 0);

  // Single saturation reference for percentages: the busier of the current
  // date or any candidate, with a floor of 10 tasks so empty days really
  // look empty (otherwise scaling against e.g. max=2 would inflate light days).
  const loadBaseline = useMemo(() => {
    const totals = suggestions.map(s => totalOf(s.load));
    if (currentLoad) totals.push(totalOf(currentLoad));
    return Math.max(10, ...totals);
  }, [suggestions, currentLoad]);

  const loadPct = (load) => Math.min(100, Math.round((totalOf(load) / loadBaseline) * 100));
  // 0–33% calm green, 34–66% amber, 67%+ saturated red.
  const barColor = (pct) => pct >= 67 ? '#FF8370' : pct >= 34 ? '#C4703D' : '#3F8F4F';

  if (isMobile) {
    return (
      <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
        <DialogContent hideClose className="m-sheet m-task-sheet sm:max-w-md">
          <div className="m-sheet-head">
            <DialogTitle className="m-sec">перенести анонс</DialogTitle>
            <button type="button" className="m-ico" style={{ marginRight: -12 }} onClick={onClose} aria-label="закрити"><X strokeWidth={1.5} /></button>
          </div>
          <DialogDescription className="m-b m-overlap-name">«{taskName}»{eventTitle ? <span className="m-muted">—{eventTitle}</span> : null}</DialogDescription>
          {currentLoad && (() => {
            const pct = loadPct(currentLoad);
            return (
              <div className="m-field m-overlap-now">
                <span>зараз</span>
                <div className="m-overlap-line">
                  <span className="m-b">{formatDateUkrainian(currentDate)}</span>
                  <span className="m-c"><span className="m-red">{currentLoad.announcements} анонсів</span> · {pct}%</span>
                </div>
                <div className="m-progress"><span style={{ width: `${pct}%` }} /></div>
              </div>
            );
          })()}
          <div className="m-sec-head"><h3 className="m-sec">рекомендовані дні</h3></div>
          <div className="m-list">
            {suggestions.length === 0 && <div className="m-row m-c">немає вільних днів у найближчі 2 тижні</div>}
            {suggestions.map(s => {
              const free = s.load.announcements === 0;
              const pct = loadPct(s.load);
              return (
                <button key={s.date} type="button" className="m-row" onClick={() => handleMove(s.date)}>
                  <span className="m-overlap-day">
                    <span className="m-n m-n-28">{s.dateObj.getDate()}</span>
                    <span className="m-c">{dayShort(s.dateObj)}, {UK_MONTHS_SHORT[s.dateObj.getMonth()]}</span>
                  </span>
                  <span className="m-overlap-load">
                    <span className="m-overlap-line">
                      <span className={`m-c ${free ? '' : 'm-red'}`}>{free ? 'вільно' : `${s.load.announcements} анонсів`}</span>
                      <span className="m-c">{pct}%</span>
                    </span>
                    <span className="m-progress"><span style={{ width: `${pct}%` }} /></span>
                  </span>
                  <ChevronRight className="m-task-chev" strokeWidth={1.6} />
                </button>
              );
            })}
          </div>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="dialog-content max-w-md">
        <DialogHeader>
          <DialogTitle>перенести анонс</DialogTitle>
          <DialogDescription>
            «{taskName}»{eventTitle ? ` · ${eventTitle}` : ''}
          </DialogDescription>
        </DialogHeader>

        {currentLoad && (() => {
          const pct = loadPct(currentLoad);
          return (
            <div className="mt-3 p-3 rounded-2xl bg-red-50 border border-red-100">
              <div className="flex items-center justify-between gap-3 mb-2">
                <div>
                  <p className="text-[10px] uppercase tracking-wide text-red-600 font-semibold">зараз</p>
                  <p className="text-sm font-medium text-[#1A1717]">{formatDateUkrainian(currentDate)}</p>
                </div>
                <div className="text-right">
                  <p className="text-xs text-red-600 font-medium">{currentLoad.announcements} анонсів цього дня</p>
                  <p className="text-[11px] text-secondary">завантаженість {pct}%</p>
                </div>
              </div>
              <div className="h-1.5 rounded-full bg-black/5 overflow-hidden">
                <div className="h-full rounded-full" style={{ width: `${pct}%`, background: barColor(pct) }} />
              </div>
            </div>
          );
        })()}

        <p className="text-[10px] uppercase tracking-wide text-secondary font-semibold mt-4 mb-1">рекомендовані дні</p>
        <div className="space-y-1 max-h-[50vh] overflow-y-auto -mx-2 px-2">
          {suggestions.length === 0 && (
            <p className="text-sm text-secondary py-4 text-center">немає вільних днів у найближчі 2 тижні</p>
          )}
          {suggestions.map(s => {
            const free = s.load.announcements === 0;
            const pct = loadPct(s.load);
            return (
              <button
                key={s.date}
                onClick={() => handleMove(s.date)}
                className="w-full flex items-center gap-3 p-2.5 rounded-xl hover:bg-black/[0.04] transition-colors text-left"
                title={`${s.load.announcements} анонсів · ${totalOf(s.load)} тасків загалом`}
              >
                <div className="flex-shrink-0 w-11 text-center">
                  <div className="text-[10px] text-secondary uppercase tracking-wide">{dayShort(s.dateObj)}</div>
                  <div className="text-base font-semibold leading-tight">{s.dateObj.getDate()}</div>
                  <div className="text-[9px] text-secondary uppercase">{UK_MONTHS_SHORT[s.dateObj.getMonth()]}</div>
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 mb-1">
                    {free ? (
                      <span className="inline-block text-[10px] bg-green-100 text-green-700 px-1.5 py-0.5 rounded-full">вільно</span>
                    ) : (
                      <span className="inline-block text-[10px] bg-red-100 text-red-600 px-1.5 py-0.5 rounded-full">{s.load.announcements} анонсів</span>
                    )}
                    <span className="text-[11px] text-secondary tabular-nums">{pct}%</span>
                  </div>
                  <div className="h-1.5 rounded-full bg-black/5 overflow-hidden">
                    <div className="h-full rounded-full transition-all" style={{ width: `${pct}%`, background: barColor(pct) }} />
                  </div>
                </div>
                <span className="text-xs text-secondary">→</span>
              </button>
            );
          })}
        </div>
      </DialogContent>
    </Dialog>
  );
};

// Dashboard Page (Mobile)
// The dashboard mounts after access and initial data loading. Consume the link
// once so refreshing tasks cannot reopen a dismissed editor.
function useStandaloneLink(tasks, setTask, setOpen) {
  const [params, setParams] = useSearchParams();
  useEffect(() => {
    const id = params.get("task");
    if (!id) return;
    const task = tasks.find(t => t.id === id);
    if (task) {
      const assignee = normalizeAssignee(task.assignee, task.type === "smm" ? "smm" : "manager");
      setTask({ ...task, assignee, _isStandalone: true, _originalDate: task.date,
        _origAssignee: assignee, _origDate: task.date, _position: null,
        _key: getTaskDragKey({ event_id: id, task_id: "standalone" }) });
      setOpen(true);
    } else {
      toast.error("Не вдалося знайти задачу");
    }
    const next = new URLSearchParams(params);
    next.delete("task");
    setParams(next, { replace: true });
  }, [params, tasks, setTask, setOpen, setParams]);
}

const Dashboard = ({ initialTab, footer = null }) => {
  const { events, settings, standaloneTasks, smmTasksDefinition, refreshEvents, refreshStandaloneTasks } = useApp();
  const { pushUndo } = useUndo();
  const navigate = useNavigate();
  // Явний initialTab має пріоритет; інакше — роль актора («хто я»), за замовчуванням менеджер
  const [activeTab, setActiveTab] = useState(() => initialTab || normalizeAssignee(getActorUser(), "manager"));
  const [overdueExpanded, setOverdueExpanded] = useState(false);
  const [soonExpanded, setSoonExpanded] = useState(false);
  const [showArchive, setShowArchive] = useState(false);
  const [archive, setArchive] = useState([]);
  const [editingTask, setEditingTask] = useState(null);
  const [showEditDialog, setShowEditDialog] = useState(false);
  const [showEditCalendar, setShowEditCalendar] = useState(false);
  const [showNewTask, setShowNewTask] = useState(false);
  const [newTaskData, setNewTaskData] = useState(null);
  const [showNewTaskCalendar, setShowNewTaskCalendar] = useState(false);
  const [currentMonth, setCurrentMonth] = useState(new Date());
  const [showOverdueCleanup, setShowOverdueCleanup] = useState(false);
  const [showDayOffDialog, setShowDayOffDialog] = useState(false);
  const [announcementOverlaps, setAnnouncementOverlaps] = useState({});
  const [overlapResolverTask, setOverlapResolverTask] = useState(null);
  const location = useLocation();

  // Fetch announcement overlaps (same as desktop)
  const refreshAnnouncementOverlaps = useCallback(() => {
    axios.get(`${API}/smm/announcement-overlaps`).then(r => setAnnouncementOverlaps(r.data || {})).catch(() => {});
  }, []);
  useStandaloneLink(standaloneTasks, setEditingTask, setShowEditDialog);

  useEffect(() => { refreshAnnouncementOverlaps(); }, [events, refreshAnnouncementOverlaps]);

  // Deep links (?event=ID, ?overdue_cleanup=1) — desktop opens popups, mobile goes to pages
  useEffect(() => {
    const params = new URLSearchParams(location.search || "");
    const ev = params.get("event");
    if (ev) { navigate(`/event/${ev}/view`, { replace: true }); return; }
    if (params.get("overdue_cleanup") === "1") {
      setActiveTab(normalizeAssignee(getActorUser(), "manager"));
      setOverdueExpanded(true);
      setShowOverdueCleanup(true);
      navigate(location.pathname, { replace: true });
    }
    // ?dayoff=1 — з екрана «ще»
    if (params.get("dayoff") === "1") {
      setShowDayOffDialog(true);
      navigate(location.pathname, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.search]);

  const today = useMemo(() => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; }, []);
  const todayFormatted = formatDateWithWeekday(today);
  const todayStr = formatDateLocal(today);
  const twoWeeksFromNow = new Date(today); twoWeeksFromNow.setDate(twoWeeksFromNow.getDate() + 14);
  const twoWeeksStr = formatDateLocal(twoWeeksFromNow);

  const smmTasksMap = useMemo(() => { const map = {}; smmTasksDefinition.forEach(t => { map[t.id] = t; }); return map; }, [smmTasksDefinition]);

  // Regular tasks (reminders + non-SMM standalone)
  const getTasks = useCallback(() => {
    if (!settings?.reminder_types) return { overdue: [], today: [], soon: [] };
    const overdueTasks = [], todayTasks = [], soonTasks = [];
    const reminderMap = {}; settings.reminder_types.forEach(rt => { reminderMap[rt.id] = rt; });
    events.forEach(event => {
      if (event.cancelled) return;
      const eventDate = new Date(event.date); eventDate.setHours(0, 0, 0, 0);
      if (eventDate < today) return;
      Object.entries(event.reminders || {}).forEach(([reminderId, reminderDateStr]) => {
        const reminderInfo = reminderMap[reminderId]; if (!reminderInfo) return;
        const reminderDate = new Date(reminderDateStr); reminderDate.setHours(0, 0, 0, 0);
        const ov = (event.task_overrides || {})[reminderId] || {};
        const task = { event_id: event.id, event_title: event.title, reminder_id: reminderId, reminder_name: ov.title || reminderInfo.name, reminder_date: reminderDateStr, icon: ov.icon || reminderInfo.icon, completed: !!(event.completed_tasks || {})[reminderId], is_standalone: false, color: ov.color, assignee: normalizeAssignee(ov.assignee, ""), order: ov.order || 0, _kind: "reminder" };
        if (reminderDateStr === todayStr) todayTasks.push(task);
        else if (reminderDate < today && !task.completed) overdueTasks.push(task);
        else if (reminderDate > today && reminderDateStr <= twoWeeksStr) soonTasks.push(task);
      });
    });
    standaloneTasks.filter(t => t.type !== "smm").forEach(task => {
      const taskDate = new Date(task.date); taskDate.setHours(0, 0, 0, 0);
      const linkedEvent = task.event_id ? events.find(event => event.id === task.event_id) : null;
      const baseTask = { event_id: task.id, event_title: linkedEvent?.title || "", reminder_id: "standalone", reminder_name: task.title, reminder_date: task.date, icon: task.icon || "coffee", completed: task.completed, is_standalone: true, color: task.color || "manager", target_month: task.target_month, type: task.type, event_id_link: task.event_id || "", order: task.order || 0, _kind: "standalone" };
      expandStandaloneTaskForAssignees(task, baseTask, "manager").forEach((t) => {
        if (task.date === todayStr) todayTasks.push(t);
        else if (taskDate < today && !task.completed) overdueTasks.push(t);
        else if (taskDate > today && task.date <= twoWeeksStr) soonTasks.push(t);
      });
    });
    soonTasks.sort((a, b) => new Date(a.reminder_date) - new Date(b.reminder_date));
    overdueTasks.sort((a, b) => new Date(a.reminder_date) - new Date(b.reminder_date));
    return { overdue: overdueTasks, today: todayTasks, soon: soonTasks };
  }, [events, settings, standaloneTasks, today, todayStr, twoWeeksStr]);

  // SMM tasks
  const getSMMTasks = useCallback(() => {
    const overdueTasks = [], todayTasks = [], soonTasks = [];
    events.forEach(event => {
      if (event.cancelled) return;
      const eventDate = new Date(event.date); eventDate.setHours(0, 0, 0, 0);
      if (eventDate < today) return;
      [[event.smm_tasks, event.completed_smm_tasks, "smm"], [event.marketing_tasks, event.completed_marketing_tasks, "marketing"]].forEach(([tasksDict, completedDict, kind]) => Object.entries(tasksDict || {}).forEach(([taskId, taskDateStr]) => {
        const taskInfo = smmTasksMap[taskId]; if (!taskInfo) return;
        const taskDate = new Date(taskDateStr); taskDate.setHours(0, 0, 0, 0);
        const ov = (event.task_overrides || {})[taskId] || {};
        const task = { event_id: event.id, event_title: event.title, task_id: taskId, task_name: ov.title || taskInfo.name, condition: taskInfo.condition, task_date: taskDateStr, completed: !!(completedDict || {})[taskId], color: ov.color || taskInfo.color || "standard", icon: ov.icon || taskInfo.icon, assignee: normalizeAssignee(ov.assignee, kind === "marketing" ? "marketer" : "smm"), order: ov.order || 0, _kind: kind };
        if (taskDateStr === todayStr) todayTasks.push(task);
        else if (taskDate < today && !task.completed) overdueTasks.push(task);
        else if (taskDate > today && taskDateStr <= twoWeeksStr) soonTasks.push(task);
      }));
    });
    standaloneTasks.filter(t => t.type === "smm").forEach(task => {
      const taskDate = new Date(task.date); taskDate.setHours(0, 0, 0, 0);
      const linkedEvent = task.event_id ? events.find(event => event.id === task.event_id) : null;
      const baseTask = { event_id: task.id, event_title: linkedEvent?.title || "", task_id: "standalone", task_name: task.title, task_date: task.date, icon: task.icon || "instagram", completed: task.completed, is_standalone: true, color: task.color || "manager", target_month: task.target_month, type: task.type, event_id_link: task.event_id || "", order: task.order || 0, _kind: "standalone" };
      expandStandaloneTaskForAssignees(task, baseTask, "smm").forEach((t) => {
        if (task.date === todayStr) todayTasks.push(t);
        else if (taskDate < today && !task.completed) overdueTasks.push(t);
        else if (taskDate > today && task.date <= twoWeeksStr) soonTasks.push(t);
      });
    });
    soonTasks.sort((a, b) => new Date(a.task_date) - new Date(b.task_date));
    overdueTasks.sort((a, b) => new Date(a.task_date) - new Date(b.task_date));
    return { overdue: overdueTasks, today: todayTasks, soon: soonTasks };
  }, [events, smmTasksMap, standaloneTasks, today, todayStr, twoWeeksStr]);

  const regularTasks = getTasks();
  const allSmmTasks = getSMMTasks();

  // Team-based distribution (same as desktop)
  const tasksByTeam = useMemo(() => {
    const isManager = (t) => normalizeAssignee(t.assignee, "") === "manager";
    const isSMM = (t) => { if (t.assignee) return normalizeAssignee(t.assignee, "") === "smm"; if (t.is_standalone) return false; return normalizeAssignee(t.color, "") === "smm"; };
    const isFairy = (t) => t.assignee === 'fairy';
    const isMarketer = (t) => { if (t.assignee) return normalizeAssignee(t.assignee, "") === "marketer"; if (t.is_standalone) return false; return !isSMM(t) && !isManager(t); };
    const fairyR = { overdue: [], today: [], soon: [] };
    const smmR = { overdue: [], today: [], soon: [] }, managerR = { overdue: [], today: [], soon: [] }, marketerR = { overdue: [], today: [], soon: [] };
    ['overdue', 'today', 'soon'].forEach(k => {
      regularTasks[k].forEach(t => {
        const assignee = normalizeAssignee(t.assignee);
        if (assignee === 'smm') smmR[k].push(t);
        else if (assignee === 'fairy') fairyR[k].push(t);
        else if (assignee === 'marketer') marketerR[k].push(t);
        else managerR[k].push(t);
      });
    });
    return {
      smm: { overdue: [...allSmmTasks.overdue.filter(isSMM), ...smmR.overdue], today: [...allSmmTasks.today.filter(isSMM), ...smmR.today], soon: [...allSmmTasks.soon.filter(isSMM), ...smmR.soon] },
      manager: { overdue: [...allSmmTasks.overdue.filter(isManager), ...managerR.overdue], today: [...allSmmTasks.today.filter(isManager), ...managerR.today], soon: [...allSmmTasks.soon.filter(isManager), ...managerR.soon] },
      fairy: { overdue: [...allSmmTasks.overdue.filter(isFairy), ...fairyR.overdue], today: [...allSmmTasks.today.filter(isFairy), ...fairyR.today], soon: [...allSmmTasks.soon.filter(isFairy), ...fairyR.soon] },
      marketer: { overdue: [...allSmmTasks.overdue.filter(isMarketer), ...marketerR.overdue], today: [...allSmmTasks.today.filter(isMarketer), ...marketerR.today], soon: [...allSmmTasks.soon.filter(isMarketer), ...marketerR.soon] },
    };
  }, [allSmmTasks, regularTasks]);

  const upcomingEvents = getVisibleEventsForMonth(events, currentMonth, today);

  const handleToggleTask = async (eventId, reminderId, completed, isStandalone) => {
    try {
      if (isStandalone) {
        await api.updateStandaloneTask(eventId, completed);
        pushUndo({ label: "таск", toast: completed ? "таск виконано" : "таск повернуто", run: async () => { await api.updateStandaloneTask(eventId, !completed); refreshStandaloneTasks(); } });
        refreshStandaloneTasks();
      } else {
        await api.completeTask({ event_id: eventId, reminder_id: reminderId, completed });
        pushUndo({ label: "таск", toast: completed ? "таск виконано" : "таск повернуто", run: async () => { await api.completeTask({ event_id: eventId, reminder_id: reminderId, completed: !completed }); refreshEvents(); } });
        refreshEvents();
      }
    } catch { toast.error("помилка"); }
  };
  const handleToggleSMMTask = async (eventId, taskId, completed, isStandalone) => {
    try {
      if (isStandalone) {
        await api.updateStandaloneTask(eventId, completed);
        pushUndo({ label: "таск", toast: completed ? "таск виконано" : "таск повернуто", run: async () => { await api.updateStandaloneTask(eventId, !completed); refreshStandaloneTasks(); } });
        refreshStandaloneTasks();
      } else {
        await api.completeSMMTask({ event_id: eventId, task_id: taskId, completed });
        pushUndo({ label: "таск", toast: completed ? "таск виконано" : "таск повернуто", run: async () => { await api.completeSMMTask({ event_id: eventId, task_id: taskId, completed: !completed }); refreshEvents(); } });
        refreshEvents();
      }
    } catch { toast.error("помилка"); }
  };
  const handleToggleMarketingTask = async (eventId, taskId, completed) => {
    try {
      await api.completeMarketingTask({ event_id: eventId, task_id: taskId, completed });
      pushUndo({ label: "таск", toast: completed ? "таск виконано" : "таск повернуто", run: async () => { await api.completeMarketingTask({ event_id: eventId, task_id: taskId, completed: !completed }); refreshEvents(); } });
      refreshEvents();
    } catch { toast.error("помилка"); }
  };
  // Route toggle by task kind (not by column/tab) — reassigned tasks keep their storage
  const handleToggleByKind = (fallback) => (eventId, taskId, completed, isStandalone, task) => {
    const kind = task?._kind || (isStandalone ? "standalone" : null);
    if (kind === "reminder") return handleToggleTask(eventId, taskId, completed, false);
    if (kind === "smm" || kind === "standalone") return handleToggleSMMTask(eventId, taskId, completed, isStandalone);
    if (kind === "marketing") return handleToggleMarketingTask(eventId, taskId, completed);
    return fallback(eventId, taskId, completed, isStandalone);
  };
  const handleEventClick = (eventId) => { navigate(`/event/${eventId}/view`); };

  const handleTaskEdit = (task) => {
    // Placement context for «позиція в дні»: the column/day the task was opened from.
    const placement = { _key: getTaskDragKey(task), _origAssignee: activeTab, _origDate: getTaskDate(task), _position: null };
    if (task.is_standalone) {
      const fullTask = standaloneTasks.find(t => t.id === task.event_id);
      if (fullTask) {
        setEditingTask({...fullTask, _originalDate: fullTask.date, _isStandalone: true, assignee: fullTask.assignee || task.assignee || 'manager', ...placement});
        setShowEditDialog(true);
      }
    } else {
      const currentAssignee = task.assignee || activeTab;
      setEditingTask({ ...placement, _isStandalone: false, _eventId: task.event_id, _taskId: task.task_id || task.reminder_id, assignee: currentAssignee, id: task.event_id, title: task.task_name || task.reminder_name, date: task.task_date || task.reminder_date, icon: task.icon || "circle", color: task.color || "manager", type: "smm", completed: task.completed, eventTitle: task.event_title, order: task.order || 0 });
      setShowEditDialog(true);
    }
  };

  // Tasks of one column on one day, in display order (for «позиція в дні»)
  const getDayTasks = (assignee, date) => Object.values(tasksByTeam[assignee] || {}).flat()
    .filter(t => getTaskDate(t) === date)
    .sort((a, b) => getTaskOrder(a) - getTaskOrder(b));
  const isSamePlacement = (task) => normalizeAssignee(task.assignee, "manager") === task._origAssignee && task.date === task._origDate;

  const handleSaveTask = async () => {
    if (editingTask?._dictatingNote || !editingTask?.title?.trim()) return;
    const beforeStandalone = editingTask._isStandalone === false ? null : standaloneTasks.find(t => t.id === editingTask.id);
    const beforeEventTask = editingTask._isStandalone === false ? { ...editingTask } : null;
    // Reorder the target day like desktop drag&drop: siblings get (index + 1) * 1000
    let siblings = null, newOrder = null;
    const pos = editingTask._position;
    if (pos) {
      const newAssignee = normalizeAssignee(editingTask.assignee, "manager");
      const dayTasks = getDayTasks(newAssignee, editingTask.date).map(t => ({ ...t, task_id: t.task_id || t.reminder_id }));
      const currentIndex = isSamePlacement(editingTask) ? dayTasks.findIndex(t => getTaskDragKey(t) === editingTask._key) : -1;
      siblings = dayTasks.filter(t => getTaskDragKey(t) !== editingTask._key);
      const cur = currentIndex >= 0 ? currentIndex : siblings.length;
      const insertAt = pos === 'top' ? 0 : pos === 'bottom' ? siblings.length : pos === 'up' ? Math.max(0, cur - 1) : Math.min(siblings.length, cur + 1);
      newOrder = (insertAt + 1) * 1000;
      siblings = siblings.map((t, i) => ({ task: t, order: (i < insertAt ? i + 1 : i + 2) * 1000 }));
    }
    try {
      if (editingTask._isStandalone === false) {
        await axios.patch(`${API}/events/${editingTask._eventId}/tasks/${editingTask._taskId}`, { color: editingTask.color, icon: editingTask.icon, title: editingTask.title, assignee: editingTask.assignee, date: editingTask.date, ...(newOrder != null ? { order: newOrder } : {}) });
        pushUndo({ label: "редагування таска", run: async () => { await api.updateEventTask(beforeEventTask._eventId, beforeEventTask._taskId, { color: beforeEventTask.color, icon: beforeEventTask.icon, title: beforeEventTask.title, assignee: beforeEventTask.assignee, date: beforeEventTask.date, order: beforeEventTask.order || 0 }); refreshEvents(); } });
      } else {
        await api.updateStandaloneTaskFull(editingTask.id, getStandaloneTaskPayload(editingTask, newOrder != null ? { order: newOrder } : {}));
        if (beforeStandalone) pushUndo({ label: "редагування таска", run: async () => { await api.updateStandaloneTaskFull(beforeStandalone.id, getStandaloneTaskPayload(beforeStandalone)); refreshStandaloneTasks(); } });
      }
      if (siblings) await Promise.all(siblings.map(({ task, order }) => persistTaskPlacementWith(standaloneTasks, task, normalizeAssignee(editingTask.assignee, "manager"), editingTask.date, order)));
      toast.success(siblings ? "порядок оновлено" : "збережено!");
      if (editingTask._isStandalone === false || siblings) refreshEvents();
      if (editingTask._isStandalone !== false || siblings) refreshStandaloneTasks();
      setShowEditDialog(false); setEditingTask(null);
    } catch { toast.error("помилка"); }
  };

  // Same as desktop handleDeleteEditingTask — event tasks and standalone, undo instead of confirm
  const handleDeleteTask = async () => {
    if (!editingTask) return;
    const before = { ...editingTask };
    try {
      if (editingTask._isStandalone === false) {
        await api.deleteEventTask(editingTask._eventId, editingTask._taskId);
        pushUndo({ label: "видалення таска", run: async () => { await api.updateEventTask(before._eventId, before._taskId, { color: before.color, icon: before.icon, title: before.title, assignee: before.assignee, date: before.date, order: before.order || 0, deleted: false }); refreshEvents(); } });
        refreshEvents();
      } else {
        await api.deleteStandaloneTask(editingTask.id);
        pushUndo({ label: "видалення таска", run: async () => { await api.createStandaloneTask(getStandaloneTaskPayload(before)); refreshStandaloneTasks(); } });
        refreshStandaloneTasks();
      }
      toast.success("видалено!");
      setShowEditDialog(false); setEditingTask(null);
    } catch { toast.error("помилка"); }
  };

  const handleNewTaskOpen = () => {
    const isSMM = activeTab === 'smm' || activeTab === 'fairy' || activeTab === 'marketer';
    setNewTaskData({ title: '', date: todayStr, icon: isSMM ? 'instagram' : 'coffee', color: 'manager', assignee: activeTab, type: isSMM ? 'smm' : 'regular', event_id: '', teamwork: false, team_members: [] });
    setShowNewTaskCalendar(false);
    setShowNewTask(true);
  };
  const handleCreateTask = async () => {
    if (newTaskData?._dictatingNote || !newTaskData?.title?.trim()) return;
    try {
      const r = await api.createStandaloneTask(getStandaloneTaskPayload(newTaskData, { type: newTaskData.type === 'smm' ? 'smm' : 'regular' }));
      if (r.data?.id) pushUndo({ label: "створення таска", run: async () => { await api.deleteStandaloneTask(r.data.id); refreshStandaloneTasks(); } });
      toast.success('створено!'); refreshStandaloneTasks(); setShowNewTask(false); setNewTaskData(null);
    } catch { toast.error('помилка'); }
  };

  const loadArchive = async () => { try { const r = await api.getTaskArchive(); setArchive(r.data); setShowArchive(true); } catch { toast.error("помилка"); } };

  // Render a task section (overdue/today/soon) — мобільні рядки .m-row
  const MobileTaskSection = ({ tasks: sectionTasks, title, isOverdue, isCollapsible, expanded, setExpanded, showCount }) => {
    if (isCollapsible && sectionTasks.length === 0) return null;
    const normalizeTask = (t) => { const d = t.task_date || t.reminder_date; return { ...t, task_id: t.task_id || t.reminder_id, task_name: t.task_name || t.reminder_name, task_date: d, assignee: t.assignee || activeTab, isOverlapping: activeTab === 'smm' && !!(d && announcementOverlaps[d]) }; };
    const doneCount = sectionTasks.filter(t => t.completed).length;
    const open = !isCollapsible || expanded;
    return (
      <section>
        <div className="m-sec-head">
          <h2 className="m-sec">{title}</h2>
          {isCollapsible ? (
            <button type="button" className="m-txt m-dash-toggle" aria-expanded={open} onClick={() => setExpanded(!expanded)}>
              <span className={isOverdue ? "m-red" : "m-muted"}>{sectionTasks.length}</span>
              <ChevronDown strokeWidth={1.5} width={16} height={16} aria-hidden="true" style={{ transform: open ? 'rotate(180deg)' : 'none', transition: 'transform .15s' }} />
            </button>
          ) : (
            <span className="m-c">{showCount ? `${doneCount} з ${sectionTasks.length}` : sectionTasks.length}</span>
          )}
        </div>
        {open && (
          sectionTasks.length > 0 ? (
            <div className="m-list">
              {[...sectionTasks].sort((a, b) => (getTaskDate(a) < getTaskDate(b) ? -1 : getTaskDate(a) > getTaskDate(b) ? 1 : 0) || getTaskOrder(a) - getTaskOrder(b) || (a.completed ? 1 : 0) - (b.completed ? 1 : 0)).map((t, i) => {
                const nt = normalizeTask(t);
                return <SMMTaskItem key={`${nt.event_id}-${nt.task_id}-${i}`} mobile isOverdue={!!isOverdue} task={nt} onToggle={handleToggleByKind(activeTab === 'manager' ? handleToggleTask : handleToggleSMMTask)} onEventClick={handleEventClick} onTaskEdit={handleTaskEdit} onOverlapClick={activeTab === 'smm' ? setOverlapResolverTask : undefined} smmTasksDefinition={smmTasksDefinition} showDate={isOverdue || title === 'незабаром'} />;
              })}
            </div>
          ) : <p className="m-c" style={{ padding: '16px 0', margin: 0, borderTop: '1px solid var(--m-line)' }}>на сьогодні все зроблено</p>
        )}
      </section>
    );
  };

  const currentTasks = activeTab === 'events' ? null : tasksByTeam[activeTab] || { overdue: [], today: [], soon: [] };
  const tabs = [
    ...(initialTab === 'events' ? [{ id: 'events', label: 'події' }] : []),
    ...TEAM_USER_OPTIONS,
  ];

  // Українська множина: 1 задача / 2 задачі / 5 задач
  const pluralUk = (n, one, few, many) => { const m10 = n % 10, m100 = n % 100; if (m10 === 1 && m100 !== 11) return one; if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few; return many; };

  // Найближча подія (сьогодні або пізніше)
  const nextEvent = useMemo(() => [...events]
    .filter(e => !e.cancelled && getEventDateKey(e) >= todayStr)
    .sort((a, b) => getEventDateKey(a).localeCompare(getEventDateKey(b)) || String(a.start_time || '').localeCompare(String(b.start_time || '')))[0] || null, [events, todayStr]);
  const nextEventMeta = (() => {
    if (!nextEvent) return null;
    const key = getEventDateKey(nextEvent);
    const d = new Date(`${key}T00:00:00`);
    const f = formatDateWithWeekday(d);
    const when = key === todayStr ? 'сьогодні' : key === shiftDateLocal(todayStr, 1) ? 'завтра' : `${f.weekday}, ${f.day} ${f.month}`;
    const linked = [regularTasks, allSmmTasks].flatMap(g => [...g.overdue, ...g.today, ...g.soon])
      .filter(t => !t.completed && (t.is_standalone ? t.event_id_link === nextEvent.id : t.event_id === nextEvent.id));
    const open = new Set(linked.map(t => `${t.event_id}-${t.task_id || t.reminder_id}`)).size;
    const parts = [nextEvent.start_time ? `${when} о ${nextEvent.start_time}` : when];
    if (open > 0) parts.push(`${open} ${pluralUk(open, 'задача', 'задачі', 'задач')} до початку`);
    const chip = nextEvent.start_time ? `${when} · ${nextEvent.start_time}` : when;
    const openText = open > 0 ? `ще ${open} ${pluralUk(open, 'задача', 'задачі', 'задач')}` : '';
    const hasBooking = nextEvent.altegio_booked_count != null;
    const booked = getBookedCount(nextEvent);
    const spots = Number(nextEvent.spots) || 10;
    return { text: parts.join(' · '), chip, openText, hasBooking, booked, spots, pct: Math.min(100, Math.round((booked / spots) * 100)) };
  })();

  const actor = getActorUser();
  const ACTOR_INITIALS = { manager: 'М', smm: 'S', fairy: 'ф', marketer: 'во' };
  const ACTOR_NAMES = { manager: 'менеджер', smm: 'smm', fairy: 'феєчка', marketer: 'во' };

  return (
    <div className="animate-fade-in m-page m-dash">
      <header className="m-dash-head">
        <div style={{ minWidth: 0 }}>
          <div className="m-c">{todayFormatted.weekday}, {todayFormatted.day} {todayFormatted.month}</div>
          <h1 className="m-d">сьогодні</h1>
        </div>
        {actor && (
          <button type="button" className="m-avatar" aria-label={`хто я: ${ACTOR_NAMES[actor] || actor}`} title="змінити в налаштуваннях" onClick={() => navigate('/settings')} data-testid="mobile-actor-btn">{ACTOR_INITIALS[actor] || actor.slice(0, 2)}</button>
        )}
      </header>

      <div role="tablist" aria-label="роль" className="m-tabs" style={{ marginTop: 20 }} data-testid="mobile-tabs">
        {tabs.map(tab => {
          const overdueN = tab.id === 'events' ? 0 : (tasksByTeam[tab.id]?.overdue.length || 0);
          return (
            <button key={tab.id} type="button" role="tab" aria-selected={activeTab === tab.id} className="m-tab" onClick={() => { setActiveTab(tab.id); setOverdueExpanded(false); setSoonExpanded(false); }} data-testid={`tab-${tab.id}`}>
              {tab.label}{overdueN > 0 && <sup aria-label={`${overdueN} протермінованих`}>{overdueN}</sup>}
            </button>
          );
        })}
      </div>

      {activeTab === 'events' ? (
        <div className="space-y-3" style={{ paddingTop: 16 }}>
          <div className="calendar-container-desktop mb-2">
            <Calendar mode="single" locale={uk} weekStartsOn={1} month={currentMonth} onMonthChange={setCurrentMonth} className="w-full calendar-minimal !p-1"
              classNames={{ month: "space-y-0 w-full", caption: "flex justify-center items-center py-1", caption_label: "text-sm font-medium", row: "flex w-full", head_row: "flex w-full", table: "w-full border-collapse", nav_button: "w-7 h-7 bg-transparent hover:bg-black/5 rounded-full flex items-center justify-center" }}
              modifiersClassNames={{ today: "calendar-today-visible" }}
              components={{ DayContent: ({ date }) => {
                return renderEventCalendarDay(date, events, currentMonth, today);
              }}}
            />
          </div>
          {upcomingEvents.length > 0 ? upcomingEvents.map(event => (
            <div key={event.id} className={`event-card-desktop cursor-pointer${getEventArchiveClass(event, today)}`} onClick={() => handleEventClick(event.id)} data-testid={`mobile-event-${event.id}`}>
              <div className="flex flex-1 min-w-0 items-center gap-3">
                <div className="date-badge-desktop"><span className="text-[9px] uppercase">{UK_MONTHS_SHORT[new Date(event.date).getMonth()]}</span><span className="text-base font-bold">{new Date(event.date).getDate()}</span></div>
                <div className="flex-1 min-w-0">
                  <h3 className="text-sm font-semibold line-clamp-2">{event.title}</h3>
                  <p className="text-xs text-secondary">{event.start_time && `${event.start_time} • `}{event.price} ₴</p>
                </div>
                <EventArchiveIcon event={event} today={today} />
                {event.altegio_booked_count != null && (
                  <div className="text-right">
                    <span className={`text-base font-bold ${getBookingColorClass(getBookingStatusColor(event))}`}>{event.altegio_booked_count}</span>
                    <span className="text-xs text-secondary">/{event.spots}</span>
                  </div>
                )}
              </div>
            </div>
          )) : <p className="text-secondary text-center py-8 text-sm">поки подій немає</p>}
        </div>
      ) : (
        <>
          {location.pathname !== "/" && nextEvent && nextEventMeta && (
            <button type="button" className="m-hero" onClick={() => handleEventClick(nextEvent.id)} data-testid={`mobile-next-event-${nextEvent.id}`}>
              <div className="m-hero-top">
                <span className="m-hero-chip">{nextEventMeta.chip}</span>
                {nextEventMeta.openText && <span className="m-hero-sub">{nextEventMeta.openText}</span>}
              </div>
              <div className="m-hero-title">{nextEvent.title}</div>
              {nextEventMeta.hasBooking ? (
                <>
                  <div className="m-hero-nums">
                    <div className="m-hero-big"><span className={nextEventMeta.booked === 0 ? 'm-hero-zero' : ''}>{nextEventMeta.booked}</span><span className="m-hero-of">/{nextEventMeta.spots}</span></div>
                    <span className="m-hero-sub" style={{ paddingBottom: 4 }}>записались</span>
                  </div>
                  <div className="m-hero-seg" aria-hidden="true">
                    {Array.from({ length: 10 }, (_, k) => <i key={k} className={k < Math.round(nextEventMeta.pct / 10) ? 'is-on' : ''} />)}
                  </div>
                </>
              ) : null}
            </button>
          )}

          {(() => {
            const todayDone = currentTasks.today.filter(t => t.completed).length;
            const overdueN = currentTasks.overdue.length;
            return (
              <div className="m-tiles">
                <button type="button" className="m-tile" onClick={() => overdueN > 0 && setShowOverdueCleanup(true)} disabled={overdueN === 0} data-testid="mobile-overdue-cleanup-btn">
                  <span className="m-tile-top">
                    <span className={`m-tile-num${overdueN > 0 ? ' m-red' : ''}`}>{overdueN}</span>
                    {overdueN > 0 && <span className="m-tile-arr" aria-hidden="true"><ArrowUpRight strokeWidth={2.2} width={14} height={14} /></span>}
                  </span>
                  <span className="m-tile-label">{overdueN > 0 ? 'протерміновано' : 'протермінованих нема'}</span>
                </button>
                <div className="m-tile">
                  <span className="m-tile-num">{todayDone}<span className="m-faint">/{currentTasks.today.length}</span></span>
                  <span className="m-tile-label">задачі на сьогодні</span>
                </div>
              </div>
            );
          })()}

          <div style={{ marginTop: 4 }}>
            <MobileTaskSection tasks={currentTasks.today} title="задачі" />
            <MobileTaskSection tasks={currentTasks.overdue} title="протерміновані" isOverdue isCollapsible expanded={overdueExpanded} setExpanded={setOverdueExpanded} />
            <MobileTaskSection tasks={currentTasks.soon} title="незабаром" isCollapsible expanded={soonExpanded} setExpanded={setSoonExpanded} />
          </div>
          {activeTab === 'smm' && footer && <div className="m-dash-footer">{footer}</div>}
        </>
      )}

      {/* Overdue cleanup (full-screen) + day-off flow — same components as desktop */}
      <Dialog open={showOverdueCleanup} onOpenChange={setShowOverdueCleanup}>
        <DialogContent className="overdue-cleanup-dialog overdue-cleanup-mobile" onOpenAutoFocus={(e) => e.preventDefault()}>
          <OverdueCleanupBoard tasksByTeam={tasksByTeam} assignee={activeTab === 'events' ? normalizeAssignee(getActorUser(), "manager") : activeTab} todayStr={todayStr} onOpenTask={handleTaskEdit} onClose={() => setShowOverdueCleanup(false)} mobile />
        </DialogContent>
      </Dialog>
      <DayOffDialog open={showDayOffDialog} onOpenChange={setShowDayOffDialog} mobile />

      <button type="button" className="m-fab" onClick={activeTab === 'events' ? () => navigate('/event/new') : handleNewTaskOpen} aria-label={activeTab === 'events' ? 'нова подія' : 'нове завдання'} data-testid="mobile-fab">
        <Plus strokeWidth={1.8} aria-hidden="true" />
      </button>

      {/* Edit task sheet */}
      {showEditDialog && editingTask && (() => {
        const linkedEventTitle = editingTask.eventTitle || (editingTask.event_id ? events.find(e => e.id === editingTask.event_id)?.title : '');
        const linkedEventId = editingTask._isStandalone === false ? editingTask._eventId : editingTask.event_id;
        const hasLinkedEvent = !!linkedEventId && events.some(e => e.id === linkedEventId);
        const samePlacement = isSamePlacement(editingTask);
        const positionChips = [
          { value: 'top', label: 'на початок' },
          { value: 'up', label: 'вище', disabled: !samePlacement },
          { value: 'down', label: 'нижче', disabled: !samePlacement },
          { value: 'bottom', label: 'в кінець' },
        ];
        return (
          <MobileTaskSheet mode="edit" open={showEditDialog} onOpenChange={setShowEditDialog} task={editingTask} setTask={setEditingTask} todayStr={todayStr}
            calendarOpen={showEditCalendar} setCalendarOpen={setShowEditCalendar} onSubmit={handleSaveTask} onDelete={handleDeleteTask}
            positionChips={positionChips} linkedEventTitle={linkedEventTitle}
            onOpenEvent={hasLinkedEvent ? () => { setShowEditDialog(false); navigate(`/event/${linkedEventId}/view`); } : null}
            testPrefix="mobile-edit" />
        );
      })()}

      {/* New task sheet */}
      {showNewTask && newTaskData && (
        <MobileTaskSheet mode="new" open={showNewTask} onOpenChange={setShowNewTask} task={newTaskData} setTask={setNewTaskData} todayStr={todayStr} events={events}
          calendarOpen={showNewTaskCalendar} setCalendarOpen={setShowNewTaskCalendar} onSubmit={handleCreateTask}
          testPrefix="mobile-new" />
      )}

      <OverlapResolverDialog
        task={overlapResolverTask}
        open={!!overlapResolverTask}
        onClose={() => setOverlapResolverTask(null)}
        onResolved={() => { refreshEvents(); refreshStandaloneTasks(); refreshAnnouncementOverlaps(); }}
      />

      <BottomNav />
    </div>
  );
};

// Мобільна форма нового завдання (NewTaskPage / NewSMMTaskPage) — дизайн-система .m-*
function TaskNote({ task, setTask, blockMic = false }) {
  const [expanded, setExpanded] = useState(Boolean(task.note));
  const input = useRef(null);
  const { listening, toggleVoice, voicePhase, voiceHint } = useDictation(
    task.note || "",
    note => setTask(previous => ({ ...previous, note })),
    { serverOnly: true }
  );
  useLayoutEffect(() => {
    setTask(previous => previous && Boolean(previous._dictatingNote) !== listening
      ? { ...previous, _dictatingNote: listening } : previous);
  }, [listening, setTask]);

  return (
    <div className="task-note">
      <button type="button" className="task-note-toggle" aria-expanded={expanded} disabled={listening}
        onClick={() => {
          setExpanded(!expanded);
          if (!expanded) requestAnimationFrame(() => input.current?.focus());
        }}>
        {expanded ? "Згорнути нотатку" : task.note?.trim() ? "Показати нотатку" : "Додати нотатку"}
      </button>
      {expanded && <>
        <div className="task-note-field">
          <textarea ref={input} rows={3} aria-label="Нотатка" placeholder="Деталі завдання"
            value={task.note || ""} readOnly={listening}
            onChange={e => setTask({ ...task, note: e.target.value })} />
          <DictationMic listening={listening} toggleVoice={toggleVoice} disabled={blockMic || voicePhase === "stopping"} />
        </div>
        {voiceHint && <div className="task-note-hint" role="status">{voiceHint}</div>}
      </>}
    </div>
  );
}

const MobileNewTaskForm = ({ heading, task, setTask, loading, onSubmit, onCancel, onPickDate }) => {
  const todayStr = formatDateLocal(new Date());
  const dateChips = [
    { label: 'сьогодні', value: todayStr },
    { label: 'завтра', value: shiftDateLocal(todayStr, 1) },
    { label: '+3 дні', value: shiftDateLocal(todayStr, 3) },
    { label: 'тиждень', value: shiftDateLocal(todayStr, 7) },
  ];
  const isChip = dateChips.some(c => c.value === task.date);
  const assigneeOptions = TEAM_USER_OPTIONS;
  return (
    <div className="m-ui m-ui--no-nav animate-fade-in">
      <div className="m-page">
        <div className="m-topbar">
          <button type="button" className="m-txt" style={{ padding: 0, fontWeight: 400 }} onClick={onCancel}>скасувати</button>
        </div>
        <h1 className="m-d" style={{ marginTop: 12 }}>{heading}</h1>
        <VoiceTasks task={task} setTask={setTask} onDone={onCancel} onSubmit={onSubmit} loading={loading}
          titleId="m-new-task-title" submitId="m-new-task-submit">
        <div className="m-c m-task-label">коли</div>
        <div className="m-chips">
          {dateChips.map(chip => (
            <button key={chip.value} type="button" className="m-ghost" aria-pressed={task.date === chip.value} onClick={() => setTask({ ...task, date: chip.value })}>{chip.label}</button>
          ))}
          <button type="button" className="m-ghost" aria-pressed={!isChip} aria-label="інша дата" style={!isChip ? undefined : { width: 44, padding: 0 }} onClick={onPickDate}>
            <CalendarIcon strokeWidth={1.5} width={18} height={18} aria-hidden="true" />{!isChip && formatDateUkrainian(task.date)}
          </button>
        </div>

        <div className="m-c m-task-label">виконавець</div>
        <div role="radiogroup" aria-label="кому" className="m-chips">
          {assigneeOptions.map(o => (
            <button key={o.id} type="button" role="radio" className="m-ghost" aria-checked={normalizeAssignee(task.assignee, 'manager') === o.id} onClick={() => setTask({ ...task, assignee: o.id })}>{o.label}</button>
          ))}
        </div>

        <div className="m-new-task-teamwork">
          <TeamworkTaskFields task={task} setTask={setTask} />
        </div>
        </VoiceTasks>
      </div>
    </div>
  );
};

// New Task Page (Mobile fullscreen)
const NewTaskPage = () => {
  const navigate = useNavigate();
  const { refreshStandaloneTasks } = useApp();
  const [newTask, setNewTask] = useState({ title: "", date: formatDateLocal(new Date()), icon: "coffee", assignee: "manager", teamwork: false, team_members: [] });
  const [showCalendar, setShowCalendar] = useState(false);
  const [loading, setLoading] = useState(false);

  const handleCreateTask = async () => {
    if (newTask?._dictatingNote || !newTask.title.trim()) return;
    setLoading(true);
    try {
      await api.createStandaloneTask(getStandaloneTaskPayload(newTask));
      toast.success("додано!");
      refreshStandaloneTasks();
      navigate(-1);
    } catch (error) {
      toast.error(getApiErrorMessage(error));
    } finally {
      setLoading(false);
    }
  };

  const isMobile = useIsMobileLayout();
  const dialogClass = isMobile ? "m-sheet" : "dialog-content";

  const pickerDialogs = (
    <>
      <Dialog open={showCalendar} onOpenChange={setShowCalendar}>
        <DialogContent className={dialogClass}>
          <DialogTitle className="picker-heading">обери дату</DialogTitle>
          <GardenDatePicker selected={parseYmdLocal(newTask.date)}
            onSelect={(d) => {
              if (d) setNewTask({ ...newTask, date: formatDateLocal(d) });
              setShowCalendar(false);
            }} />
        </DialogContent>
      </Dialog>

    </>
  );

  if (isMobile) return (
    <>
      <MobileNewTaskForm heading="нове завдання" task={newTask} setTask={setNewTask} loading={loading} onSubmit={handleCreateTask} onCancel={() => goBackOr(navigate, "/")} onPickDate={() => setShowCalendar(true)} />
      {pickerDialogs}
    </>
  );

  return (
    <div className="animate-fade-in min-h-screen bg-[#F6F5F1]">
      <DesktopScreenHeader title="нове завдання" />
      <div className="page-content pt-8">
        <VoiceTasks task={newTask} setTask={setNewTask} onSubmit={handleCreateTask} loading={loading}
          onDone={() => goBackOr(navigate, "/")}>
        <div className="space-y-4">

          <div className="form-field">
            <Label className="text-sm text-secondary">коли</Label>
            <button
              type="button"
              className="form-input w-full text-left flex items-center justify-between"
              onClick={() => setShowCalendar(true)}
            >
              <span>{formatDateUkrainian(newTask.date)}</span>
              <CalendarIcon className="w-5 h-5 text-secondary" />
            </button>
          </div>
          <label className="task-field">виконавець
            <select className="form-input w-full" value={newTask.assignee}
              onChange={e => setNewTask({ ...newTask, assignee: e.target.value })}>
              {ASSIGNEE_OPTIONS.map(role => <option key={role.id} value={role.id}>{role.label}</option>)}
            </select>
          </label>
          <TeamworkTaskFields task={newTask} setTask={setNewTask} />
        </div>

        </VoiceTasks>
      </div>

      {pickerDialogs}
    </div>
  );
};

// New SMM Task Page (Mobile fullscreen)
const NewSMMTaskPage = () => {
  const navigate = useNavigate();
  const { refreshStandaloneTasks } = useApp();
  const [newTask, setNewTask] = useState({ title: "", date: formatDateLocal(new Date()), icon: "instagram", type: "smm", assignee: "smm", teamwork: false, team_members: [] });
  const [showCalendar, setShowCalendar] = useState(false);
  const [loading, setLoading] = useState(false);

  const handleCreateTask = async () => {
    if (newTask?._dictatingNote || !newTask.title.trim()) return;
    setLoading(true);
    try {
      await api.createStandaloneTask(getStandaloneTaskPayload(newTask, { type: "smm", assignee: newTask.assignee || "smm" }));
      toast.success("додано!");
      refreshStandaloneTasks();
      navigate(-1);
    } catch {
      toast.error("помилка");
    } finally {
      setLoading(false);
    }
  };

  const isMobile = useIsMobileLayout();
  const dialogClass = isMobile ? "m-sheet" : "dialog-content";

  const pickerDialogs = (
    <>
      <Dialog open={showCalendar} onOpenChange={setShowCalendar}>
        <DialogContent className={dialogClass}>
          <DialogTitle className="picker-heading">обери дату</DialogTitle>
          <GardenDatePicker selected={parseYmdLocal(newTask.date)}
            onSelect={(d) => {
              if (d) setNewTask({ ...newTask, date: formatDateLocal(d) });
              setShowCalendar(false);
            }} />
        </DialogContent>
      </Dialog>

    </>
  );

  if (isMobile) return (
    <>
      <MobileNewTaskForm heading="нове smm завдання" task={newTask} setTask={setNewTask} loading={loading} onSubmit={handleCreateTask} onCancel={() => goBackOr(navigate, "/")} onPickDate={() => setShowCalendar(true)} />
      {pickerDialogs}
    </>
  );

  return (
    <div className="animate-fade-in min-h-screen bg-[#F6F5F1]">
      <DesktopScreenHeader title="нове smm завдання" />
      <div className="page-content pt-8">
        <VoiceTasks task={newTask} setTask={setNewTask} onSubmit={handleCreateTask} loading={loading}
          onDone={() => goBackOr(navigate, "/")}>
        <div className="space-y-4">
          <div className="form-field">
            <Label className="text-sm text-secondary">коли</Label>
            <button
              type="button"
              className="form-input w-full text-left flex items-center justify-between"
              onClick={() => setShowCalendar(true)}
            >
              <span>{formatDateUkrainian(newTask.date)}</span>
              <CalendarIcon className="w-5 h-5 text-secondary" />
            </button>
          </div>
          <label className="task-field">виконавець
            <select className="form-input w-full" value={newTask.assignee}
              onChange={e => setNewTask({ ...newTask, assignee: e.target.value })}>
              {ASSIGNEE_OPTIONS.map(role => <option key={role.id} value={role.id}>{role.label}</option>)}
            </select>
          </label>
          <TeamworkTaskFields task={newTask} setTask={setNewTask} />
        </div>

        </VoiceTasks>
      </div>

      {pickerDialogs}
    </div>
  );
};

// Events Page
const UK_WEEKDAYS_SHORT = ["нд", "пн", "вт", "ср", "чт", "пт", "сб"];
const parseYmdLocal = (value) => {
  const [y, m, d] = String(value || "").slice(0, 10).split("-").map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
};
// Ціна для списку/картки: активна рання пташка або звичайна.
const getEventActiveTier = (event, todayStr) => (event?.price_tiers || [])
  .filter(t => t?.until && t.price != null && t.price !== "" && String(t.until).slice(0, 10) >= todayStr)
  .sort((a, b) => (String(a.until) < String(b.until) ? -1 : 1))[0] || null;

const EventsPage = () => {
  const { events, refreshEvents } = useApp();
  const { pushUndo } = useUndo();
  const navigate = useNavigate();
  const [showArchive, setShowArchive] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [calOpen, setCalOpen] = useState(false);
  const [calMonth, setCalMonth] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); });
  const [selectedDay, setSelectedDay] = useState(null);
  const [searchParams] = useSearchParams();
  const deepLinkEventId = searchParams.get("event");
  useEffect(() => { if (deepLinkEventId) navigate(`/event/${deepLinkEventId}/view`, { replace: true }); }, [deepLinkEventId, navigate]);

  const today = new Date(); today.setHours(0, 0, 0, 0);
  const todayStr = formatDateLocal(today);
  const upcoming = getVisibleEventsForMonth(events, today, today);
  const q = query.trim().toLowerCase();
  const visible = q ? upcoming.filter(e => String(e.title || "").toLowerCase().includes(q)) : upcoming;

  // Archive: cancelled events + past events + archived events
  const archivedEvents = events.filter(e => {
    const eventDate = new Date(e.date);
    eventDate.setHours(0, 0, 0, 0);
    return e.cancelled || e.archived || eventDate < today;
  }).sort((a, b) => new Date(b.date) - new Date(a.date));

  // Календар: згорнутий—7 днів від сьогодні, розгорнутий—весь місяць з перемиканням.
  // Тап по дню показує події цього дня (зокрема минулі), повторний тап—знову всі.
  const liveByDay = useMemo(() => {
    const m = {};
    events.filter(e => !e.cancelled && !e.archived && e.date).forEach(e => { const k = getEventDateKey(e); (m[k] = m[k] || []).push(e); });
    return m;
  }, [events]);
  const weekDays = Array.from({ length: 7 }, (_, i) => { const d = new Date(today); d.setDate(d.getDate() + i); return d; });
  const cy = calMonth.getFullYear(), cmo = calMonth.getMonth();
  const monthLead = (new Date(cy, cmo, 1).getDay() + 6) % 7;
  const monthCells = [...Array(monthLead).fill(null), ...Array.from({ length: new Date(cy, cmo + 1, 0).getDate() }, (_, i) => new Date(cy, cmo, i + 1))];
  const shiftCalMonth = (n) => setCalMonth(new Date(cy, cmo + n, 1));
  const toggleCal = () => { setCalOpen(o => !o); setCalMonth(new Date(today.getFullYear(), today.getMonth(), 1)); };
  const selectDay = (key) => setSelectedDay(d => (d === key ? null : key));

  // Агенда: цей тиждень (0–6 днів), наступний (7–13), далі—по місяцях.
  const groups = [];
  visible.forEach(event => {
    const d = parseYmdLocal(event.date);
    const diff = Math.round((d - today) / 86400000);
    let key, label;
    if (diff < 7) { key = "w0"; label = "цей тиждень"; }
    else if (diff < 14) { key = "w1"; label = "наступний тиждень"; }
    else {
      key = `${d.getFullYear()}-${d.getMonth()}`;
      label = `${UK_MONTHS_NOMINATIVE[d.getMonth()]}${d.getFullYear() !== today.getFullYear() ? ` ${d.getFullYear()}` : ""}`;
    }
    let g = groups.find(x => x.key === key);
    if (!g) { g = { key, label, items: [] }; groups.push(g); }
    g.items.push(event);
  });

  const selectedEvents = selectedDay ? (liveByDay[selectedDay] || []).slice().sort((a, b) => String(a.start_time || '').localeCompare(String(b.start_time || ''))) : [];
  const selectedLabel = (() => {
    if (!selectedDay) return '';
    if (selectedDay === todayStr) return 'сьогодні';
    const d = parseYmdLocal(selectedDay);
    return `${d.getDate()} ${UK_MONTHS[d.getMonth()]}${d.getFullYear() !== today.getFullYear() ? ` ${d.getFullYear()}` : ''}`;
  })();
  const shownGroups = selectedDay && !q ? [{ key: 'day', label: selectedLabel, items: selectedEvents }] : groups;

  const renderCalDay = (d, { week = false } = {}) => {
    const key = formatDateLocal(d);
    const n = (liveByDay[key] || []).length;
    return (
      <button key={key} type="button" className={`m-ev-day${week ? '' : ' m-ct-day'}${!week && key < todayStr ? ' m-ct-past' : ''}`} aria-pressed={selectedDay === key} onClick={() => selectDay(key)} aria-label={`${d.getDate()} ${UK_MONTHS[d.getMonth()]}${n ? `, ${n} ${pluralUa(n, 'подія', 'події', 'подій')}` : ''}`} data-testid={`events-cal-day-${key}`}>
        {week && <span className="m-c">{UK_WEEKDAYS_SHORT[d.getDay()]}</span>}
        <span className={`m-ev-day-num${key === todayStr ? ' is-today' : ''}${selectedDay === key ? ' is-selected' : ''}`}>{d.getDate()}</span>
        <span className={`m-ev-day-dot${n ? ' is-on' : ''}`} />
      </button>
    );
  };

  const handleRestoreEvent = async (eventId) => {
    try {
      await axios.patch(`${API}/events/${eventId}`, { cancelled: false });
      pushUndo({ label: "відновлення події", run: async () => { await axios.patch(`${API}/events/${eventId}`, { cancelled: true }); refreshEvents(); } });
      toast.success("подію відновлено");
      refreshEvents();
    } catch { toast.error("помилка"); }
  };

  const eventMeta = (event) => {
    const parts = [];
    if (event.start_time) parts.push(event.start_time);
    const tier = getEventActiveTier(event, todayStr);
    if (tier) {
      const u = parseYmdLocal(tier.until);
      parts.push(`${tier.price} ₴ до ${u.getDate()} ${UK_MONTHS[u.getMonth()]}`);
    } else if (event.price != null && event.price !== "") parts.push(`${event.price} ₴`);
    if (isRegularSeriesEvent(event)) parts.push("серія");
    return parts.join(" · ");
  };

  const renderBooked = (event) => {
    const spots = event.spots ?? "—";
    const has = event.altegio_booked_count !== undefined && event.altegio_booked_count !== null;
    const n = has ? Number(event.altegio_booked_count) || 0 : null;
    return (
      <div className="m-b" aria-label={has ? `записались ${n} з ${spots}` : `місць ${spots}`}>
        {n === null ? <span className="m-faint">—</span> : <span className={n === 0 ? "m-red" : ""}>{n}</span>}
        <span className="m-faint">/{spots}</span>
      </div>
    );
  };

  const now = new Date();

  return (
    <div className="m-page" data-testid="events-page">
      <div className="m-ev-head">
        <div>
          <div className="m-c">{UK_MONTHS_NOMINATIVE[now.getMonth()]} {now.getFullYear()}</div>
          <h1 className="m-d">події</h1>
        </div>
        <div className="m-ev-head-actions">
          <button type="button" className="m-ico" aria-label="пошук" aria-pressed={searchOpen} onClick={() => { setSearchOpen(o => !o); if (searchOpen) setQuery(""); }}><Search strokeWidth={1.5} /></button>
          <button type="button" className="m-ico" aria-label="архів подій" onClick={() => setShowArchive(true)}><Archive strokeWidth={1.5} /></button>
        </div>
      </div>

      {searchOpen && (
        <label className="m-field" style={{ marginTop: 12 }}>
          <span>пошук</span>
          <input type="search" autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="назва події" data-testid="events-search" />
        </label>
      )}

      {!q && (
        <div className={`m-ev-cal${calOpen ? ' is-open' : ''}`} data-testid="events-calendar">
          {calOpen && (
            <div className="m-ev-cal-head">
              <button type="button" className="m-ico" aria-label="попередній місяць" onClick={() => shiftCalMonth(-1)} data-testid="events-cal-prev"><ChevronLeft strokeWidth={2} /></button>
              <span className="m-b">{UK_MONTHS_NOMINATIVE[cmo]}{cy !== today.getFullYear() ? ` ${cy}` : ''}</span>
              <button type="button" className="m-ico" aria-label="наступний місяць" onClick={() => shiftCalMonth(1)} data-testid="events-cal-next"><ChevronRight strokeWidth={2} /></button>
            </div>
          )}
          <div className="m-ev-cal-grid" role="group" aria-label={calOpen ? `${UK_MONTHS_NOMINATIVE[cmo]} ${cy}` : 'найближчі 7 днів'}>
            {calOpen
              ? <>{['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'нд'].map(w => <span key={w} className="m-c m-ct-wd">{w}</span>)}{monthCells.map((d, i) => d ? renderCalDay(d) : <span key={`e${i}`} />)}</>
              : weekDays.map(d => renderCalDay(d, { week: true }))}
          </div>
          <button type="button" className="m-ev-cal-toggle" aria-expanded={calOpen} aria-label={calOpen ? 'згорнути календар' : 'розгорнути календар на місяць'} onClick={toggleCal} data-testid="events-cal-toggle">
            <ChevronDown strokeWidth={2} aria-hidden="true" />
          </button>
        </div>
      )}

      {shownGroups.some(g => g.items.length) ? shownGroups.map(g => (
        <section key={g.key}>
          {g.key === 'day' ? (
            <div className="m-sec-head m-ev-sec-row"><h2 className="m-sec">{g.label}</h2><button type="button" className="m-txt" onClick={() => setSelectedDay(null)} data-testid="events-day-reset">усі події</button></div>
          ) : <h2 className="m-sec m-ev-sec">{g.label}</h2>}
          <div className="m-list">
            {g.items.map(event => {
              const d = parseYmdLocal(event.date);
              return (
                <button key={event.id} type="button" className="m-row m-row--tall" onClick={() => navigate(`/event/${event.id}/view`)} data-event-date={getEventDateKey(event)} data-testid={`event-row-${event.id}`}>
                  <div className="m-ev-date">
                    <div className="m-n m-n-28">{d.getDate()}</div>
                    <div className="m-c">{UK_WEEKDAYS_SHORT[d.getDay()]}</div>
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="m-b m-ellipsis">{event.title}</div>
                    <div className="m-c m-ellipsis">{eventMeta(event)}</div>
                  </div>
                  {renderBooked(event)}
                </button>
              );
            })}
          </div>
        </section>
      )) : (
        <>
        {selectedDay && !q ? (
          <div className="m-sec-head m-ev-sec-row"><h2 className="m-sec">{selectedLabel}</h2><button type="button" className="m-txt" onClick={() => setSelectedDay(null)} data-testid="events-day-reset">усі події</button></div>
        ) : null}
        <div className="m-ev-empty">
          <p className="m-c">{q ? "нічого не знайдено" : selectedDay ? "цього дня подій немає" : "поки подій немає"}</p>
          {!q && !selectedDay && <button type="button" className="m-ghost" onClick={() => navigate("/event/new")}><Plus strokeWidth={1.5} className="w-4 h-4" />створити</button>}
        </div>
        </>
      )}

      <button type="button" className="m-fab" aria-label="нова подія" onClick={() => navigate("/event/new")} data-testid="events-fab"><Plus strokeWidth={1.8} /></button>

      <Dialog open={showArchive} onOpenChange={setShowArchive}>
        <DialogContent className="m-sheet m-ev-sheet" hideClose>
          <DialogHeader className="m-ev-sheet-head"><DialogTitle className="m-h">архів подій</DialogTitle><DialogDescription className="sr-only">минулі й скасовані події</DialogDescription></DialogHeader>
          {archivedEvents.length > 0 ? <div className="m-list">{archivedEvents.map(event => {
            const d = parseYmdLocal(event.date);
            return (
              <div key={event.id} className="m-row">
                <button type="button" className="m-ev-archive-main" onClick={() => { setShowArchive(false); navigate(`/event/${event.id}/view`); }}>
                  <div className="m-ev-date"><div className="m-n m-n-28">{d.getDate()}</div><div className="m-c">{UK_MONTHS_SHORT[d.getMonth()]}</div></div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className={`m-b m-ellipsis${event.cancelled ? " m-done" : ""}`}>{event.title}</div>
                    <div className="m-c">{event.cancelled ? "скасовано" : "минула"}{event.price != null ? ` · ${event.price} ₴` : ""}</div>
                    {event.sync_status === "action" && <div className="m-c m-red">потрібна дія</div>}
                  </div>
                </button>
                {event.cancelled && <button type="button" className="m-txt" onClick={() => handleRestoreEvent(event.id)}>відновити</button>}
              </div>
            );
          })}</div> : <p className="m-c" style={{ padding: "24px 0", textAlign: "center" }}>порожньо</p>}
        </DialogContent>
      </Dialog>

      <BottomNav />
    </div>
  );
};

// SMM Page
// /smm on mobile = the Dashboard with the SMM tab preselected (same list, edit dialog, undo, kind-routed toggles)
const SMMPage = () => {
  const { events, smmTasksDefinition, refreshEvents } = useApp();
  const { pushUndo } = useUndo();
  const navigate = useNavigate();
  const [showArchive, setShowArchive] = useState(false);
  const smmTasksMap = useMemo(() => { const map = {}; smmTasksDefinition.forEach(t => { map[t.id] = t; }); return map; }, [smmTasksDefinition]);

  // Completed SMM + marketing tasks, with per-event overrides (title/icon)
  const completedSMMTasks = useMemo(() => {
    const completed = [];
    events.forEach(event => {
      [[event.completed_smm_tasks, "smm"], [event.completed_marketing_tasks, "marketing"]].forEach(([completedDict, kind]) => Object.entries(completedDict || {}).forEach(([taskId, isCompleted]) => {
        const taskInfo = smmTasksMap[taskId]; if (!isCompleted || !taskInfo) return;
        const ov = (event.task_overrides || {})[taskId] || {};
        completed.push({ event_id: event.id, event_title: event.title, task_id: taskId, task_name: ov.title || taskInfo.name, icon: ov.icon || taskInfo.icon || SMM_ICONS[taskId] || "instagram", _kind: kind });
      }));
    });
    return completed;
  }, [events, smmTasksMap]);

  const handleRestoreSMMTask = async (item) => {
    const complete = item._kind === "marketing" ? api.completeMarketingTask : api.completeSMMTask;
    try {
      await complete({ event_id: item.event_id, task_id: item.task_id, completed: false });
      pushUndo({ label: "таск", toast: "таск повернуто", run: async () => { await complete({ event_id: item.event_id, task_id: item.task_id, completed: true }); refreshEvents(); } });
      refreshEvents();
    } catch { toast.error("помилка"); }
  };

  const archiveFooter = (
    <>
      <div className="m-list" style={{ marginTop: 28 }}>
        <button type="button" className="m-row" onClick={() => navigate('/content')} data-testid="smm-content-btn">
          <FileText className="m-more-ico" strokeWidth={1.5} aria-hidden="true" />
          <span className="m-b" style={{ flex: 1 }}>контент-план</span>
          <ChevronRight className="m-more-chev" strokeWidth={1.5} aria-hidden="true" />
        </button>
        <button type="button" className="m-row" onClick={() => setShowArchive(true)} data-testid="smm-archive-btn">
          <Archive className="m-more-ico" strokeWidth={1.5} aria-hidden="true" />
          <span className="m-b" style={{ flex: 1 }}>архів smm</span>
          <span className="m-c">{completedSMMTasks.length}</span>
          <ChevronRight className="m-more-chev" strokeWidth={1.5} aria-hidden="true" />
        </button>
      </div>
      <Dialog open={showArchive} onOpenChange={setShowArchive}>
        <DialogContent className="m-sheet max-w-[calc(100vw-24px)] sm:max-w-sm max-h-[80vh] overflow-y-auto">
          <DialogHeader className="m-topbar" style={{ textAlign: 'left' }}><DialogTitle className="m-sec">архів smm</DialogTitle></DialogHeader>
          {completedSMMTasks.length > 0 ? <div className="m-list">{completedSMMTasks.map((item) => (
            <div key={`${item._kind}-${item.event_id}-${item.task_id}`} className="m-row">
              <span style={{ flex: 1, minWidth: 0 }}>
                <span className="m-b m-ellipsis" style={{ display: 'block' }}>{item.task_name}</span>
                {item.event_title && <span className="m-c m-ellipsis" style={{ display: 'block' }}>{item.event_title}</span>}
              </span>
              <button type="button" className="m-ico" onClick={() => handleRestoreSMMTask(item)} title="відновити" aria-label="відновити">
                <RotateCcw strokeWidth={1.5} aria-hidden="true" />
              </button>
            </div>
          ))}</div> : <p className="m-c" style={{ padding: '24px 0', margin: 0 }}>порожньо</p>}
        </DialogContent>
      </Dialog>
    </>
  );

  return <ResponsiveWrapper><Dashboard initialTab="smm" footer={archiveFooter} /></ResponsiveWrapper>;
};

// Event Detail Page (Mobile) - Full screen view of event details
const EventSyncState = ({ event, refresh }) => {
  const [busy, setBusy] = useState(false);
  const status = event.sync_status;
  const action = status === "action";
  const pending = status === "pending";
  useEffect(() => {
    if (!pending || !refresh) return;
    const timer = setInterval(refresh, 4000);
    return () => clearInterval(timer);
  }, [pending, refresh]);
  const retry = async () => {
    setBusy(true);
    try {
      if (event.sync_confirmation_required) {
        if (!await confirmAsync({ title: event.sync_deleting ? "видалити подію назавжди?" : "підтвердити скасування?", message: event.sync_message,
          confirmLabel: "підтверджую як менеджер", cancelLabel: "назад", danger: true })) return;
        if (event.sync_deleting) await api.deleteEvent(event.id, true);
        else await axios.patch(`${API}/events/${event.id}`, { cancelled: true, manager_confirmed_cancellation: true });
      } else await axios.post(`${API}/events/${event.id}/retry-sync`);
      await refresh();
    } catch (error) { toast.error(getApiErrorMessage(error, "не вдалося повторити звірку")); }
    finally { setBusy(false); }
  };
  if (!status) return null;
  return <div role="status" className="text-sm font-medium space-y-1" style={{ marginTop: 8, overflowWrap: "anywhere" }} data-testid="event-sync-state">
    <div className="flex items-center gap-2">
      <span className={`m-dot${action ? " m-dot--warn" : pending ? " m-dot--idle" : ""}`} />
      {action ? "потрібна дія" : pending ? "оновлюється" : "синхронізовано"}
    </div>
    {action && <><p>{event.sync_message}</p>
      {event.sync_retryable && <button type="button" className="font-semibold underline py-2" onClick={retry} disabled={busy}>
        {event.sync_confirmation_required ? (event.sync_deleting ? "перевірити видалення" : "перевірити скасування") : "повторити звірку"}
      </button>}</>}
  </div>;
};

const exportCalendar = async (id) => {
  const { data } = await api.exportEventToCalendar(id);
  if (data.sync_status) toast.info("експорт у черзі");
  else toast.success("додано до календаря");
};


const EventDetailPage = () => {
  const navigate = useNavigate();
  const { events, settings, refreshEvents, allTaskDefs } = useApp();
  const location = useLocation();
  const pathParts = location.pathname.split("/");
  const eventId = pathParts[pathParts.length - 2]; // /event/{id}/view
  const [event, setEvent] = useState(null);
  const [loading, setLoading] = useState(true);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [isDesktop, setIsDesktop] = useState(window.innerWidth >= 1024);
  const [openSections, setOpenSections] = useState({ description: true });
  const { pushUndo } = useUndo();
  const [altegioIssueOpen, setAltegioIssueOpen] = useState(false);
  const [seriesData, setSeriesData] = useState(null);
  const [cancelSeriesOpen, setCancelSeriesOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [roleTab, setRoleTab] = useState("manager");
  const [showAllTasks, setShowAllTasks] = useState(false);

  useEffect(() => { const h = () => setIsDesktop(window.innerWidth >= 1024); window.addEventListener('resize', h); return () => window.removeEventListener('resize', h); }, []);

  useEffect(() => {
    setSeriesData(null);
    setOpenSections({}); setAltegioIssueOpen(false);
    loadEvent();
  }, [eventId]);

  // Series list is secondary — fail quietly.
  useEffect(() => {
    if (!event || event.id !== eventId) return;
    if (isRegularSeriesEvent(event) && !seriesData) {
      axios.get(`${API}/events/${eventId}/series`).then(r => setSeriesData(r.data)).catch(() => setSeriesData(null));
    }
  }, [event, eventId]);

  const toggleSection = (key) => {
    const willOpen = !openSections[key];
    setOpenSections(prev => ({ ...prev, [key]: willOpen }));
  };

  const loadEvent = async () => {
    try {
      const r = await axios.get(`${API}/events/${eventId}`);
      setEvent(r.data);
    } catch {
      toast.error("помилка");
      goBackOr(navigate, '/events');
    } finally {
      setLoading(false);
    }
  };

  const handleToggleTask = async (reminderId, completed) => {
    try {
      await api.completeTask({ event_id: eventId, reminder_id: reminderId, completed });
      refreshEvents();
      loadEvent();
    } catch { toast.error("помилка"); }
  };

  const handleToggleSMMTask = async (taskId, completed) => {
    try {
      await api.completeSMMTask({ event_id: eventId, task_id: taskId, completed });
      refreshEvents();
      loadEvent();
    } catch { toast.error("помилка"); }
  };

  const handleToggleMarketingTask = async (taskId, completed) => {
    try {
      await api.completeMarketingTask({ event_id: eventId, task_id: taskId, completed });
      refreshEvents();
      loadEvent();
    } catch { toast.error("помилка"); }
  };

  const handleCancel = async () => {
    if (isRegularSeriesEvent(event)) { setCancelSeriesOpen(true); return; }
    const didCancel = await cancelEventAndArchive(event, { refreshEvents, onDone: () => goBackOr(navigate, '/events') });
    if (didCancel) pushUndo({ label: "скасування події", run: async () => { await axios.patch(`${API}/events/${eventId}`, { cancelled: false }); refreshEvents(); } });
  };

  // Same api calls + manager-confirm retry as the desktop cancel-series dialog.
  const cancelSeriesScope = async (scope) => {
    const run = (confirmed) => scope === "series"
      ? api.cancelEventSeries(eventId, confirmed)
      : axios.patch(`${API}/events/${eventId}`, confirmed ? { cancelled: true, manager_confirmed_cancellation: true } : { cancelled: true });
    const done = (r) => {
      toast.success(scope === "series" ? `серію скасовано — ${r?.data?.cancelled_count || 0} подій` : "подію скасовано");
      setCancelSeriesOpen(false); refreshEvents(); goBackOr(navigate, '/events');
    };
    try { done(await run(false)); }
    catch (error) {
      if (await confirmCancellationGuard(error)) {
        try { done(await run(true)); } catch (retryError) { showCancellationGuardOrError(retryError); }
      } else showCancellationGuardOrError(error);
    }
  };

  const handleRestore = async () => {
    try {
      await axios.patch(`${API}/events/${eventId}`, { cancelled: false });
      toast.success("відновлено"); refreshEvents(); loadEvent();
    } catch { toast.error("помилка"); }
  };

  const handleDelete = async () => {
    await deleteEventPermanentlyFlow(event, { refreshEvents, onDeleted: () => goBackOr(navigate, '/events'), onCancelled: () => goBackOr(navigate, '/events') });
  };

  const handleSyncAltegio = async () => {
    setSyncing(true);
    try { const _s = ensureAltegioSyncResult(await api.refreshEventInAltegio(eventId)); if (!_s.sync_status && !_s.altegio_warning) toast.success("синхронізовано"); loadEvent(); refreshEvents(); }
    catch (error) { toast.error(getApiErrorMessage(error, "помилка синхронізації")); }
    finally { setSyncing(false); }
  };

  const handleExportCalendar = async () => {
    setExporting(true);
    try { await exportCalendar(eventId); loadEvent(); }
    catch { toast.error("помилка експорту"); }
    finally { setExporting(false); }
  };

  const handleOpenAltegio = async () => {
    // iOS Safari blocks window.open after an await — open the tab synchronously
    // inside the tap, then point it at the URL once it arrives.
    const win = window.open("", "_blank");
    try {
      const url = await getAltegioActivityUrl(eventId);
      if (win) { win.opener = null; win.location.href = url; }
      else window.location.href = url;
    } catch { if (win) win.close(); toast.error("не вдалося відкрити Altegio"); }
  };

  const handleShareAltegio = async () => {
    try {
      const url = await getAltegioActivityUrl(eventId);
      await copyTextToClipboard(url);
      toast.success("посилання скопійовано");
    } catch { toast.error("немає посилання на подію в Altegio"); }
  };

  // ESC to go back
  useEffect(() => {
    const h = (e) => { if (window.innerWidth < 1024 && e.key === 'Escape' && !anyOverlayOpen()) goBackOr(navigate, '/events'); };
    document.addEventListener('keydown', h);
    return () => document.removeEventListener('keydown', h);
  }, [navigate]);

  if (loading) return <div className="animate-fade-in p-4"><p className="text-secondary text-center py-12">завантажую...</p></div>;
  if (!event) return null;

  const bookingColor = getBookingStatusColor(event);
  const colorClass = getBookingColorClass(bookingColor);

  const managementDefs = allTaskDefs.management?.length ? allTaskDefs.management : settings?.reminder_types || [];
  const managementTasks = eventColumnTasks(event, managementDefs, "reminders", "completed_tasks");
  const smmTasks = eventColumnTasks(event, allTaskDefs.smm || [], "smm_tasks", "completed_smm_tasks");
  const marketingTasks = eventColumnTasks(event, allTaskDefs.marketing || [], "marketing_tasks", "completed_marketing_tasks");

  const cancelSeriesDialog = (
    <AlertDialog open={cancelSeriesOpen} onOpenChange={setCancelSeriesOpen}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>скасувати регулярну подію</AlertDialogTitle>
          <AlertDialogDescription>«{event.title || "подія"}» — частина регулярної серії. що скасовуємо?</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>залишити все</AlertDialogCancel>
          <AlertDialogAction variant="warning" onClick={() => cancelSeriesScope("single")} data-testid="detail-cancel-series-only-this">тільки цю</AlertDialogAction>
          <AlertDialogAction variant="danger" onClick={() => cancelSeriesScope("series")} data-testid="detail-cancel-series-all-future">цю й наступні</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );

  if (!isDesktop) {
    const todayStr = formatDateLocal(new Date());
    const fmtDay = (ymd) => { const d = parseYmdLocal(ymd); return `${d.getDate()} ${UK_MONTHS_SHORT[d.getMonth()]}`; };
    const activeTier = getEventActiveTier(event, todayStr);
    const regularPrice = event.base_price ?? event.price;
    const hasBookings = event.altegio_booked_count !== null && event.altegio_booked_count !== undefined;
    const bookedN = hasBookings ? (Number(event.altegio_booked_count) || 0) : null;
    const spots = event.spots ?? "—";
    const altegioWarningText = {
      no_service: "послугу не знайдено в Altegio—подія не зʼявиться для запису",
      no_staff: "послуга не привʼязана до жодного учасника команди—онлайн-запис не працює",
      service_disabled: "послуга вимкнена або не онлайн—подія прихована в Altegio",
      prepaid_off: "для послуги вимкнена передоплата—записуються без оплати",
    };
    const displayedWarning = event.altegio_warning?.type === "no_service" && event.altegio_service_id && (event.altegio_id || event.altegio_activity_id)
      ? { type: "service_unverified", message: "Не вдалося перевірити стан послуги в Altegio." } : event.altegio_warning;
    const altegioIssue = displayedWarning
      ? (altegioWarningText[displayedWarning.type] || displayedWarning.message || "проблема з Altegio")
      : event.altegio_last_error;
    const seriesEvents = seriesData?.events || [];
    const otherSeriesEvents = seriesEvents.filter(inst => inst.id !== eventId);
    const inCalendar = !!(event.google_calendar_event_id || event.google_calendar_id);

    const ed = parseYmdLocal(event.date);
    const dateLine = `${UK_WEEKDAYS[ed.getDay()].replace("'", "ʼ")}, ${ed.getDate()} ${UK_MONTHS[ed.getMonth()]}${event.start_time ? ` · ${event.start_time}${event.end_time ? `—${event.end_time}` : ""}` : ""}`;

    const fmtAgo = (iso) => {
      const t = new Date(iso).getTime();
      if (!Number.isFinite(t)) return "";
      const min = Math.max(0, Math.round((Date.now() - t) / 60000));
      if (min < 1) return "щойно";
      if (min < 60) return `${min} хв тому`;
      const h = Math.round(min / 60);
      if (h < 24) return `${h} год тому`;
      return new Date(iso).toLocaleDateString('uk-UA', { day: 'numeric', month: 'long' });
    };

    const roles = [
      { key: "manager", label: "менеджер", tasks: managementTasks, onToggle: handleToggleTask },
      { key: "smm", label: "smm", tasks: smmTasks, onToggle: handleToggleSMMTask },
      { key: "marketer", label: "во", tasks: marketingTasks, onToggle: handleToggleMarketingTask },
    ];
    const allTasks = [...managementTasks, ...smmTasks, ...marketingTasks];
    const doneAll = allTasks.filter(t => t.completed).length;
    const role = roles.find(r => r.key === roleTab) || roles[0];
    // Спершу невиконані за датою, потім виконані.
    const roleTasks = [...role.tasks].sort((a, b) => (a.completed === b.completed ? 0 : a.completed ? 1 : -1));
    const TASK_PREVIEW = 4;
    const openTasks = roleTasks.filter(task => !task.completed);
    const completedTasks = roleTasks.filter(task => task.completed);
    const shownTasks = showAllTasks ? openTasks : openTasks.slice(0, TASK_PREVIEW);

    // Шторка «⋯» має закритись до відкриття діалогу підтвердження (Radix не любить два модальні шари одночасно).
    const closeSheet = () => new Promise((r) => { setMoreOpen(false); setTimeout(r, 180); });
    const handleCancelMobile = async () => {
      await closeSheet();
      if (isRegularSeriesEvent(event)) {
        const scope = await choiceAsync({
          title: "скасувати регулярну подію",
          message: `«${event.title || "подія"}»—частина регулярної серії. Що скасовуємо?`,
          options: [
            { value: "single", label: "тільки цю" },
            { value: "series", label: "цю й наступні", danger: true },
          ],
          cancelLabel: "залишити все",
        });
        if (scope) cancelSeriesScope(scope);
        return;
      }
      handleCancel();
    };
    const handleDeleteMobile = async () => {
      await closeSheet();
      const ok = await confirmAsync({
        title: "видалити подію назавжди?",
        message: "Якщо на подію вже купили місця, видалення зупиниться—тоді її можна буде лише скасувати й залишити в архіві.",
        confirmLabel: "видалити назавжди",
        cancelLabel: "назад",
        danger: true,
      });
      if (ok) handleDelete();
    };
    const sheetAction = (fn) => () => { setMoreOpen(false); fn(); };

    return (
      <div className="m-ui" data-testid="event-detail-page">
        <div className="m-page">
          <div className="m-topbar m-ev-topbar">
            <button type="button" className="m-ico" onClick={() => goBackOr(navigate, '/events')} aria-label="назад" data-testid="event-detail-close-area"><ChevronLeft strokeWidth={1.5} /></button>
            <div className="m-ev-head-actions">
              <button type="button" className="m-ico" onClick={() => navigate(`/event/${eventId}`)} aria-label="редагувати"><Pencil strokeWidth={1.5} /></button>
              <button type="button" className="m-ico" onClick={() => setMoreOpen(true)} aria-label="ще дії" data-testid="detail-more"><MoreHorizontal strokeWidth={1.5} /></button>
            </div>
          </div>

          <h1 className="m-d" style={{ marginTop: 16, overflowWrap: "anywhere" }}>{event.title}</h1>
          <div className="m-b m-muted" style={{ marginTop: 4 }}>{dateLine}</div>
            <EventSyncState event={event} refresh={loadEvent} />
          {(event.cancelled || event.cancellation_pending || seriesEvents.length > 1) && (
            <div className="m-c" style={{ marginTop: 4 }}>
              {event.cancelled && <span className="m-red">скасовано</span>}
              {event.cancelled && (event.cancellation_pending || seriesEvents.length > 1) && " · "}
              {event.cancellation_pending && <span className="m-red">скасування чекає підтвердження</span>}
              {event.cancellation_pending && seriesEvents.length > 1 && " · "}
              {seriesEvents.length > 1 && <span>серія з {seriesEvents.length} подій</span>}
            </div>
          )}

          <div className="m-metrics" style={{ marginTop: 24 }} data-testid="detail-metrics">
            <div>
              <div className="m-n m-n-28">{activeTier ? activeTier.price : event.price}<span className="m-ev-unit"> ₴</span></div>
              <div className="m-c" style={{ marginTop: 2 }}>{activeTier ? `до ${fmtDay(activeTier.until)}, далі ${regularPrice}` : "ціна"}</div>
            </div>
            <div>
              <div className="m-n m-n-28"><span className={bookedN === 0 ? "m-red" : ""}>{bookedN ?? "—"}</span><span className="m-faint">/{spots}</span></div>
              <div className="m-c" style={{ marginTop: 2 }}>записались</div>
            </div>
            <div>
              <div className="m-n m-n-28">{doneAll}<span className="m-faint">/{allTasks.length}</span></div>
              <div className="m-c" style={{ marginTop: 2 }}>задач виконано</div>
            </div>
          </div>

          <div role="tablist" aria-label="задачі ролі" className="m-tabs" style={{ marginTop: 24 }}>
            {roles.map(r => (
              <button key={r.key} type="button" role="tab" className="m-tab" aria-selected={roleTab === r.key} onClick={() => { setRoleTab(r.key); setShowAllTasks(false); }} data-testid={`detail-section-${r.key}`}>
                {r.label} <span className="m-tab-count">{r.tasks.filter(t => t.completed).length}/{r.tasks.length}</span>
              </button>
            ))}
          </div>
          <div role="tabpanel">
            {roleTasks.length === 0 && <p className="m-c" style={{ padding: "16px 6px" }}>немає задач</p>}
            {[["виконано", completedTasks, completedTasks.length], ["відкриті", shownTasks, openTasks.length]].map(([label, group, count]) => <section key={label}>
            <h3 className="m-c" style={{ margin: "12px 6px 4px" }}>{label} · {count}</h3>
            <div className="m-list">
            {group.map(task => {
              const overdue = !task.completed && String(task.date).slice(0, 10) < todayStr;
              const meta = [
                overdue ? `протерміновано з ${formatDateUkrainian(task.date)}` : formatDateUkrainian(task.date),
                formatTaskCondition(task.condition) && `заповнення ${formatTaskCondition(task.condition)}`,
                task.assignee ? getAssigneeLabel(task.assignee) : null,
              ].filter(Boolean).join(" · ");
              return (
                <div key={task.id} className="m-row m-task-row" data-testid={`detail-task-${task.id}`}>
                  <button type="button" role="checkbox" aria-checked={task.completed}
                    className={`m-chk${overdue ? " m-chk--overdue" : ""}`}
                    onClick={() => role.onToggle(task.id, !task.completed)}
                    aria-label={task.completed ? "зняти позначку" : "позначити виконаним"}>
                    {task.completed && <Check className="m-ev-chk-icon" strokeWidth={3} />}
                  </button>
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <span className={`m-b${task.completed ? " m-done" : ""}`} style={{ display: "block", overflowWrap: "anywhere" }}>{task.name}</span>
                    <span className={`m-c${overdue ? " m-red" : ""}`}>{meta}</span>
                  </span>
                </div>
              );
            })}
            </div></section>)}
            {openTasks.length > TASK_PREVIEW && (
              <button type="button" className="m-txt" style={{ paddingLeft: 6, marginTop: 4 }} onClick={() => setShowAllTasks(v => !v)}>
                {showAllTasks ? "згорнути" : `усі відкриті (${openTasks.length})`}
              </button>
            )}
          </div>

          {event.host && <p>ведучий · {event.host}</p>}
          {event.venue && <p>місце · {event.venue}</p>}
          {event.description && (
            <>
              <h2 className="m-sec" style={{ marginTop: 20 }}>опис</h2>
              <p className="m-b" style={{ margin: "6px 0 0", color: "var(--m-ink-2)", whiteSpace: "pre-line", overflowWrap: "anywhere" }}>{event.description}</p>
            </>
          )}

          <EventParticipants key={event.id} eventId={event.id} />
          <div className="m-list" style={{ marginTop: 20 }} data-testid="detail-sync">
            <div className="m-row">
              <span className={`m-dot${altegioIssue ? " m-dot--warn" : event.altegio_last_sync ? "" : " m-dot--idle"}`} />
              <span style={{ flex: 1, minWidth: 0 }}>
                <span className="m-b" style={{ display: "block" }}>Altegio</span>
                <span className="m-c">{altegioIssue ? "є проблема" : event.altegio_last_sync ? `синхронізовано ${fmtAgo(event.altegio_last_sync)}` : "ще не синхронізовано"}</span>
                {altegioIssue && <span className="m-c m-red" style={{ display: "block", overflowWrap: "anywhere" }}>{altegioIssue}</span>}
                {event.altegio_warning && <button type="button" className="m-txt" style={{ paddingLeft: 0 }} onClick={() => emitAltegioWarning({ ...displayedWarning, eventId: event.id, linked: Boolean(event.altegio_id || event.altegio_activity_id) })}>як виправити</button>}
              </span>
              <button type="button" className="m-txt" style={{ marginRight: -8 }} onClick={handleSyncAltegio} disabled={syncing}>{syncing ? "оновлюю…" : "оновити"}</button>
            </div>
            <div className="m-row">
              <span className={`m-dot${inCalendar ? "" : " m-dot--warn"}`} />
              <span style={{ flex: 1, minWidth: 0 }}>
                <span className="m-b" style={{ display: "block" }}>Google Calendar</span>
                <span className="m-c">{inCalendar ? "у календарі" : "не додано"}</span>
              </span>
              <button type="button" className="m-txt" style={{ marginRight: -8 }} onClick={handleExportCalendar} disabled={exporting}>{exporting ? "додаю…" : inCalendar ? "оновити" : "додати"}</button>
            </div>
          </div>

          {otherSeriesEvents.length > 0 && (
            <>
              <div className="m-sec-head"><h2 className="m-sec">інші дати серії</h2><span className="m-c">{otherSeriesEvents.length}</span></div>
              <div className="m-list">
                {otherSeriesEvents.map(inst => {
                  const isPast = String(inst.date).slice(0, 10) < todayStr;
                  const d = parseYmdLocal(inst.date);
                  const n = inst.altegio_booked_count;
                  return (
                    <button key={inst.id} type="button" className="m-row" onClick={() => navigate(`/event/${inst.id}/view`)} data-testid={`detail-series-${inst.id}`}>
                      <span style={{ flex: 1, minWidth: 0 }} className={`m-b${inst.cancelled ? " m-done" : isPast ? " m-muted" : ""}`}>
                        {UK_WEEKDAYS_SHORT[d.getDay()]}, {d.getDate()} {UK_MONTHS[d.getMonth()]}{inst.start_time ? <span className="m-c"> · {inst.start_time}</span> : null}
                      </span>
                      <span className="m-b">{n != null ? <span className={Number(n) === 0 && !isPast && !inst.cancelled ? "m-red" : ""}>{n}</span> : <span className="m-faint">—</span>}<span className="m-faint">/{inst.spots ?? "—"}</span></span>
                    </button>
                  );
                })}
              </div>
            </>
          )}
          <div style={{ height: 24 }} />
        </div>

        <Dialog open={moreOpen} onOpenChange={setMoreOpen}>
          <DialogContent className="m-sheet m-ev-sheet" hideClose>
            <DialogHeader className="sr-only"><DialogTitle>дії з подією</DialogTitle><DialogDescription>{event.title}</DialogDescription></DialogHeader>
            <div className="m-list m-ev-sheet-list" data-testid="detail-actions">
              <button type="button" className="m-row" onClick={sheetAction(handleOpenAltegio)}><ExternalLink strokeWidth={1.5} className="m-ev-row-ico" /><span className="m-b">відкрити в Altegio</span></button>
              <button type="button" className="m-row" onClick={sheetAction(handleShareAltegio)}><Share2 strokeWidth={1.5} className="m-ev-row-ico" /><span className="m-b">скопіювати посилання на запис</span></button>
              {!event.cancelled ? (
                <button type="button" className="m-row" onClick={handleCancelMobile}><X strokeWidth={1.5} className="m-ev-row-ico m-red" /><span className="m-b m-red">скасувати подію</span></button>
              ) : (
                <button type="button" className="m-row" onClick={sheetAction(handleRestore)}><RotateCcw strokeWidth={1.5} className="m-ev-row-ico" /><span className="m-b">відновити подію</span></button>
              )}
              <button type="button" className="m-row" onClick={handleDeleteMobile}><Trash2 strokeWidth={1.5} className="m-ev-row-ico m-red" /><span className="m-b m-red">видалити назавжди</span></button>
            </div>
            <button type="button" className="m-txt" style={{ width: "100%", justifyContent: "center", marginTop: 8 }} onClick={() => setMoreOpen(false)}>закрити</button>
          </DialogContent>
        </Dialog>
      </div>
    );
  }

  return (
    <div className="desktop-dashboard" data-testid="event-detail-page">
      <DesktopScreenHeader title={event.title} onClose={() => goBackOr(navigate, "/events")} testId="event-detail-close-area">
          {event.cancelled && <span>скасовано</span>}
          <button className="desktop-header-btn" onClick={() => navigate(`/event/${eventId}`)} title="редагувати"><Edit className="w-4 h-4" /></button>
          {!event.cancelled ? (
            <button className="btn-dark btn-danger-soft h-10 px-4 text-sm" onClick={handleCancel} title="скасувати і залишити в архіві"><X className="w-4 h-4" /><span>скасувати</span></button>
          ) : (
            <button className="desktop-header-btn text-green-500" onClick={handleRestore} title="відновити"><RotateCcw className="w-4 h-4" /></button>
          )}
          <button className="desktop-header-btn text-[#FF8370]" onClick={() => setDeleteDialogOpen(true)} title="видалити назавжди"><Trash2 className="w-4 h-4" /></button>
        </DesktopScreenHeader>

      <div className="desktop-columns-4">
        {/* Column 1: Event info */}
        <div className="desktop-column">
          <div className="px-4 py-3">
            <span className="text-sm font-semibold tracking-wide">ПОДІЯ</span>
          </div>
          <div className="column-content space-y-4 p-4">
            <EventSyncState event={event} refresh={loadEvent} />
            <div>
              <p className="text-sm text-secondary">{formatDateUkrainian(event.date)}</p>
              {event.start_time && <p className="text-sm text-secondary mt-1">{event.start_time}{event.end_time ? ` — ${event.end_time}` : ''}</p>}
            </div>
            {event.host && <p className="text-sm">ведучий · {event.host}</p>}
            {event.venue && <p className="text-sm">місце · {event.venue}</p>}
            {event.description && <p className="text-sm">{event.description}</p>}
            <div className="space-y-2">
              <div className="flex justify-between"><span className="text-sm text-secondary">ціна</span><span className="font-semibold">{event.price} ₴</span></div>
              <div className="flex justify-between items-center">
                <span className="text-sm text-secondary">місць</span>
                {(event.altegio_booked_count !== null && event.altegio_booked_count !== undefined) ? (
                  <span className={`font-bold text-lg ${colorClass}`}>{event.altegio_booked_count}/{event.spots ?? "—"}</span>
                ) : (
                  <span className="font-semibold">{event.spots ?? "—"}</span>
                )}
              </div>
            </div>
            <div className="space-y-2 pt-2 border-t border-[#E8E5DC]">
              <EventParticipants key={event.id} eventId={event.id} />
              <p className="text-xs text-secondary">синхронізація</p>
              <div className="grid grid-cols-2 gap-2">
                <button className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-lg border text-xs hover:bg-gray-50" onClick={handleExportCalendar} disabled={exporting}>
                  <ExternalLink className="w-3.5 h-3.5" />{exporting ? "..." : "Calendar"}
                </button>
                <button className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-lg border text-xs hover:bg-gray-50" onClick={handleSyncAltegio} disabled={syncing}>
                  <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />{syncing ? "..." : "Altegio"}
                </button>
                <button className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-lg border text-xs hover:bg-gray-50" onClick={handleOpenAltegio}>
                  <ExternalLink className="w-3.5 h-3.5" />відкрити
                </button>
                <button className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-lg border text-xs hover:bg-gray-50" onClick={handleShareAltegio}>
                  <Share2 className="w-3.5 h-3.5" />поширити
                </button>
              </div>
              {event.altegio_last_sync && <p className="text-[10px] text-secondary text-center">оновлено: {new Date(event.altegio_last_sync).toLocaleString('uk-UA')}</p>}
            </div>
          </div>
        </div>

        {/* Column 2: MANAGER */}
        <EventTaskColumn title="менеджер" tasks={managementTasks} colorCls="" onToggle={handleToggleTask} />

        {/* Column 3: SMM */}
        <EventTaskColumn title="smm" panelClass="panel-moss" tasks={smmTasks} colorCls="emerald" onToggle={handleToggleSMMTask} />

        {/* Column 4: MARKETER */}
        <EventTaskColumn title="во" tasks={marketingTasks} colorCls="orange" onToggle={handleToggleMarketingTask} />
      </div>

      <AlertDialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <AlertDialogContent className="dialog-content"><AlertDialogHeader><AlertDialogTitle>видалити подію назавжди?</AlertDialogTitle><AlertDialogDescription>Якщо є куплені місця, видалення зупиниться і буде запропоновано лише скасувати подію з архівом.</AlertDialogDescription></AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel>назад</AlertDialogCancel><AlertDialogAction onClick={handleDelete} variant="danger">видалити назавжди</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {cancelSeriesDialog}

    </div>
  );
};

// Edit-form state → PUT payload (same shape for the loaded snapshot and the
// submitted form, so the two can be diffed field by field).
const buildEditPayload = (fd) => {
  const tiers = (fd.price_tiers || []).filter(t => t.price !== "" && t.price != null && t.until).map(t => ({ price: parseFloat(t.price), until: t.until }));
  return {
    title: fd.title,
    date: fd.date,
    price: fd.price === "" ? null : Number(fd.price),
    price_tiers: tiers,
    spots: fd.booking_details_pending ? (fd.spots === "" ? null : Number(fd.spots)) :
      normalizeEventPayload(fd).spots,
    host: fd.host ?? "",
    description: fd.description ?? "",
    start_time: fd.start_time || "",
    end_time: fd.end_time || "",
  };
};

// Мобільна форма події: дата у форматі «неділя, 22 листопада».
const fmtLongDateUk = (ymd) => {
  if (!ymd) return "";
  const d = parseYmdLocal(ymd);
  return `${UK_WEEKDAYS[d.getDay()].replace("'", "ʼ")}, ${d.getDate()} ${UK_MONTHS[d.getMonth()]}`;
};

// Поле дати для мобільної форми: .m-field + Popover з календарем.
const MobileDateField = ({ label, value, onChange, open, onOpenChange, invalid = false, testId }) => (
  <div className={`m-field${invalid ? " m-ev-field--bad" : ""}`}>
    <span>{label}</span>
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <button type="button" className={`m-ev-field-btn${value ? "" : " m-faint"}`} data-testid={testId}>{value ? fmtLongDateUk(value) : "обери дату"}</button>
      </PopoverTrigger>
      <PopoverContent className="w-auto p-2" align="start">
        <GardenDatePicker selected={value ? parseYmdLocal(value) : undefined}
          onSelect={(d) => { if (d) onChange(formatDateLocal(d)); onOpenChange(false); }} />
      </PopoverContent>
    </Popover>
  </div>
);

// Рання пташка для мобайлу: перемикач .m-switch + рядки [ціна до дати · діє до].
// Та сама модель даних і перевірки, що й EarlyBirdTiers.
const MobileEarlyBird = ({ tiers, onChange, eventDate, regularPrice }) => {
  const rows = tiers || [];
  const on = rows.length > 0;
  const [openCal, setOpenCal] = useState(null);
  const update = (i, patch) => onChange(rows.map((r, idx) => idx === i ? { ...r, ...patch } : r));
  const add = () => onChange([...rows, { price: "", until: "" }]);
  const remove = (i) => onChange(rows.filter((_, idx) => idx !== i));
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const eventDay = eventDate ? new Date(eventDate) : null;
  const calDisabled = eventDay ? { before: today, after: eventDay } : { before: today };
  const issues = earlyBirdTierIssues(rows, regularPrice, eventDate);
  const fmt = (d) => { const x = parseYmdLocal(d); return `${x.getDate()} ${UK_MONTHS[x.getMonth()]}`; };
  return (
    <div>
      <div className="m-ev-switch-row">
        <span className="m-b">рання пташка</span>
        <button type="button" role="switch" aria-checked={on} aria-label="рання пташка" className="m-switch"
          onClick={() => onChange(on ? [] : [{ price: "", until: "" }])} data-testid="early-bird-switch" />
      </div>
      {rows.map((r, i) => (
        <div key={i} className="m-grid-2">
          <label className={`m-field${issues[i]?.price ? " m-ev-field--bad" : ""}`}>
            <span>ціна до дати, ₴</span>
            <input type="text" inputMode="numeric" placeholder="0" value={r.price}
              onChange={(e) => update(i, { price: e.target.value.replace(/[^0-9]/g, "") })} />
          </label>
          <div className={`m-field${issues[i]?.until ? " m-ev-field--bad" : ""}`}>
            <span>діє до</span>
            <div className="m-ev-inline">
              <Popover open={openCal === i} onOpenChange={(o) => setOpenCal(o ? i : null)}>
                <PopoverTrigger asChild>
                  <button type="button" className={`m-ev-field-btn${r.until ? "" : " m-faint"}`}>{r.until ? fmt(r.until) : "обери дату"}</button>
                </PopoverTrigger>
                <PopoverContent className="w-auto p-2" align="end">
                  <GardenDatePicker selected={r.until ? parseYmdLocal(r.until) : undefined}
                    disabled={calDisabled}
                    onSelect={(d) => { if (d) update(i, { until: formatDateLocal(d) }); setOpenCal(null); }} />
                </PopoverContent>
              </Popover>
              {rows.length > 1 && <button type="button" className="m-ev-x" onClick={() => remove(i)} aria-label="прибрати дату"><X strokeWidth={1.5} /></button>}
            </div>
          </div>
        </div>
      ))}
      {on && <button type="button" className="m-txt" style={{ paddingLeft: 0 }} onClick={add}>+ ще одна дата</button>}
    </div>
  );
};

function useDictation(text, setText, { isBusy, onStart, onFinal, serverFallback = false, serverOnly = false } = {}) {
  const recognitionRef = useRef(null);
  const [voicePhase, setVoicePhase] = useState("idle");
  const listening = voicePhase !== "idle";
  const [voiceHint, setVoiceHint] = useState("");
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const recordOnServer = async (baseText) => {
    if (!window.MediaRecorder || !navigator.mediaDevices?.getUserMedia) {
      setVoiceHint("цей браузер не підтримує запис. введи опис або скористайся мікрофоном клавіатури");
      return;
    }
    const controller = new AbortController();
    const maximumBytes = 10 * 1024 * 1024;
    let stream;
    let recorder;
    let timer;
    let bytes = 0;
    const chunks = [];
    const current = () => recognitionRef.current === control;
    const release = () => { clearTimeout(timer); stream?.getTracks().forEach(track => track.stop()); };
    const finish = hint => {
      release();
      if (!current()) return;
      recognitionRef.current = null;
      setVoicePhase("idle");
      setVoiceHint(hint);
    };
    const control = {
      stop() {
        if (!recorder) { control.abort(); finish(""); return; }
        if (recorder.state !== "recording") return;
        setVoicePhase("stopping");
        setVoiceHint("розпізнаю запис…");
        clearTimeout(timer);
        recorder.stop();
      },
      abort() {
        controller.abort();
        if (recorder?.state === "recording") recorder.stop();
        release();
      },
    };
    recognitionRef.current = control;
    onStart?.();
    setVoicePhase("starting");
    setVoiceHint("вмикаю мікрофон…");
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!current() || controller.signal.aborted) { release(); return; }
      const mimeType = ["audio/webm;codecs=opus", "audio/mp4"]
        .find(type => MediaRecorder.isTypeSupported(type));
      recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      recorder.ondataavailable = ({ data }) => {
        if (data.size) {
          bytes += data.size;
          if (bytes <= maximumBytes) chunks.push(data);
          else control.stop();
        }
      };
      recorder.onerror = () => { control.abort(); finish("не вдалося записати звук. спробуй ще раз"); };
      recorder.onstop = async () => {
        release();
        if (!current() || controller.signal.aborted) return;
        if (!bytes || bytes > maximumBytes) {
          finish(bytes ? "запис має бути до 10 МБ" : "запис порожній. спробуй ще раз");
          return;
        }
        const type = recorder.mimeType || chunks[0].type;
        const extension = type.includes("mp4") ? "mp4" : "webm";
        const body = new FormData();
        body.set("audio", new Blob(chunks, { type }), `voice.${extension}`);
        try {
          const { data } = await axios.post(`${API}/finance/transcribe`, body, {
            signal: controller.signal, timeout: 45000,
          });
          if (!current()) return;
          const transcript = typeof data?.text === "string" ? data.text.trim() : "";
          if (!transcript) {
            finish("не вдалося розпізнати запис. спробуй ще раз або введи текст");
            return;
          }
          setText(baseText + (baseText && !/\s$/.test(baseText) ? " " : "") + transcript);
          onFinal?.(transcript);
          finish("перевір запис перед збереженням");
        } catch (error) {
          finish(financeError(error, "не вдалося розпізнати запис. спробуй ще раз або введи текст"));
        }
      };
      recorder.start(500);
      timer = setTimeout(control.stop, 59500);
      setVoicePhase("recording");
      setVoiceHint(serverOnly ? "записую до 60 секунд. натисни стоп, щоб отримати текст" : "триває диктування");
    } catch (error) {
      finish(error.name === "NotAllowedError" ? "дозволь доступ до мікрофона в налаштуваннях сайту"
        : "не вдалося ввімкнути мікрофон. перевір, чи його підключено");
    }
  };
  const toggleVoice = () => {
    if (isBusy?.()) return;
    if (recognitionRef.current) {
      recognitionRef.current.stop();
      return;
    }
    // Chrome can end a Ukrainian session without a result or an error.
    // Capture the original note from the start so the user need not repeat it.
    if (serverOnly) { recordOnServer(text); return; }
    if (!Recognition) {
      if (serverFallback) { recordOnServer(text); return; }
      setVoiceHint("цей браузер не підтримує диктування. введи опис або скористайся мікрофоном клавіатури");
      return;
    }
    let session;
    let restartTimer;
    let stopTimer;
    let stopping = false;
    let completed = "";
    let words = "";
    let finalized = "";
    let finalizedRuns = "";
    let emptyRuns = 0;
    const join = (...parts) => parts.filter(Boolean).join(" ");
    const finish = message => {
      if (recognitionRef.current !== control) return;
      clearTimeout(restartTimer);
      clearTimeout(stopTimer);
      recognitionRef.current = null;
      setVoicePhase("idle");
      const transcript = join(completed, words);
      if (!message && transcript && transcript === join(finalizedRuns, finalized)) onFinal?.(transcript);
      setVoiceHint(message || (transcript ? "перевір запис перед збереженням" : "мовлення не виявлено. спробуй ще раз"));
    };
    const control = {
      stop() {
        if (stopping) return;
        stopping = true;
        if (!session) { finish(); return; }
        setVoicePhase("stopping");
        setVoiceHint("завершую диктування…");
        stopTimer = setTimeout(() => { finish(); session?.abort(); }, 1500);
        try { session.stop(); } catch { finish(); }
      },
      abort() {
        clearTimeout(restartTimer);
        clearTimeout(stopTimer);
        session?.abort();
      },
    };
    const start = () => {
      if (recognitionRef.current !== control || stopping) return;
      let run;
      try { run = new Recognition(); } catch {
        if (serverFallback) { finish(); recordOnServer(text); return; }
        finish("не вдалося ввімкнути мікрофон. перевір дозвіл у браузері");
        return;
      }
      session = run;
      run.lang = "uk-UA";
      run.interimResults = true;
      run.continuous = true;
      const current = () => recognitionRef.current === control && session === run;
      run.onstart = () => {
        if (!current() || stopping) return;
        setVoicePhase("recording");
        setVoiceHint("триває диктування");
      };
      run.onresult = event => {
        if (!current()) return;
        const results = Array.from(event.results);
        words = results.map(result => result[0].transcript.trim()).filter(Boolean).join(" ");
        finalized = results.filter(result => result.isFinal).map(result => result[0].transcript.trim()).filter(Boolean).join(" ");
        const transcript = join(completed, words);
        setText(transcript ? text + (text && !/\s$/.test(text) ? " " : "") + transcript : text);
      };
      run.onerror = event => {
        if (!current() || event.error === "no-speech") return;
        if (serverFallback && !stopping) {
          const inherited = join(text, completed, words);
          finish();
          run.abort();
          recordOnServer(inherited);
          return;
        }
        finish(({
          "not-allowed": "дозволь доступ до мікрофона в налаштуваннях сайту",
          "audio-capture": "перевір, чи підключено мікрофон",
          "network": "сервіс диктування недоступний. перевір з’єднання або введи текст",
        })[event.error] || "диктування перервано. можна продовжити з цього місця");
      };
      run.onend = () => {
        if (!current()) return;
        session = null;
        if (stopping) { finish(); return; }
        emptyRuns = words ? 0 : emptyRuns + 1;
        completed = join(completed, words);
        finalizedRuns = join(finalizedRuns, finalized);
        words = "";
        finalized = "";
        // Some browsers end continuous recognition after a pause.
        setVoicePhase("starting");
        setVoiceHint("відновлюю мікрофон…");
        restartTimer = setTimeout(start, Math.min(2000, 150 * (1 + emptyRuns)));
      };
      try { run.start(); } catch {
        finish("не вдалося ввімкнути мікрофон. перевір дозвіл у браузері");
        if (serverFallback) recordOnServer(join(text, completed, words));
      }
    };
    recognitionRef.current = control;
    onStart?.();
    setVoicePhase("starting");
    setVoiceHint("вмикаю мікрофон…");
    start();
  };
  useEffect(() => () => {
    const session = recognitionRef.current;
    recognitionRef.current = null;
    session?.abort();
  }, []);
  return { recognitionRef, voicePhase, listening, voiceHint, toggleVoice };
}

function voiceTaskDraft(task, parsed, id) {
  const suggested = parsed.assignee === "self" ? getActorUser() : parsed.assignee;
  const needsChoice = parsed.assignee === "clarify" || (parsed.assignee === "self" && !suggested);
  const team = parsed.teamwork || (task.teamwork && !parsed.assignee);
  const requested = parsed.teamwork ? parsed.team_members : normalizeTeamMembers(task.team_members, task.assignee);
  const members = team ? normalizeTeamMembers(requested.map(member => member === "self" ? getActorUser() : member), "") : [];
  const assignee = team ? members[0] || "" : needsChoice ? "" : normalizeAssignee(suggested, normalizeAssignee(task.assignee));
  return {
    ...task, id, title: parsed.title, date: parsed.date || "", note: task.note || "",
    assignee, type: assignee === "manager" ? "regular" : "smm",
    icon: task.icon || "coffee", color: task.color || "manager",
    assigneeHint: needsChoice ? parsed.assignee_hint : "",
    teamwork: !!team, team_members: members,
    confirm_members: parsed.confirm_members || (team && requested.includes("self") && !getActorUser()),
    start_time: parsed.teamwork ? parsed.start_time : team ? task.start_time : null,
    end_time: parsed.teamwork ? parsed.end_time : team ? task.end_time : null,
  };
}

function VoiceTeamFields({ row, setRow }) {
  const members = row.team_members;
  const select = next => setRow(previous => ({
    ...previous, team_members: next, confirm_members: false,
    assignee: next[0] || "", type: next[0] === "manager" ? "regular" : "smm",
  }));
  const changeStart = start => {
    const end = start ? String((Number(start.slice(0, 2)) + 1) % 24).padStart(2, "0") + start.slice(2) : "";
    setRow(previous => ({ ...previous, start_time: start, end_time: previous.end_time || end }));
  };
  return <div className="vt-team">
    <div className="vt-team-heading">учасники
      <button type="button" onClick={() => select(TEAM_USER_OPTIONS.map(role => role.id))}>вся команда</button>
    </div>
    <div className="vt-members">
      {TEAM_USER_OPTIONS.map(({ id, label }) =>
        <button key={id} type="button" aria-pressed={members.includes(id)}
          onClick={() => select(toggleTeamMember(members, id))}>{label}</button>)}
    </div>
    {(row.confirm_members || members.length < 2) && <small>Уточни склад команди. Обери щонайменше двох учасників.</small>}
    <div className="vt-team-time">
      <label>початок<input type="time" value={row.start_time || ""} onChange={e => changeStart(e.target.value)} /></label>
      <label>кінець<input type="time" value={row.end_time || ""} onChange={e => {
        const end_time = e.target.value;
        setRow(previous => ({ ...previous, end_time }));
      }} /></label>
    </div>
    <small>{!row.start_time || !row.end_time ? "Вкажи час для всіх учасників." :
      row.start_time === row.end_time ? "Уточни час завершення." :
      row.start_time > row.end_time ? "Завершення наступного дня." : "Один запис у Google Calendar."}</small>
  </div>;
}


function VoiceTaskDetails({ row, index, setRows, saving, recording }) {
  const [open, setOpen] = useState(row.teamwork || !row.assignee);
  const label = row.teamwork
    ? row.team_members.length === TEAM_USER_OPTIONS.length ? "вся команда" : `учасників: ${row.team_members.length}`
    : row.assignee ? getAssigneeLabel(row.assignee) : "обери виконавця";
  const id = row.id;
  const setRow = useCallback(update => {
    setRows(list => {
      const current = list.find(item => item.id === id);
      if (!current) return list;
      const next = typeof update === "function" ? update(current) : update;
      return current === next ? list : list.map(item => item.id === id ? next : item);
    });
  }, [id, setRows]);
  const Icon = getIconComponent(row.teamwork ? TEAMWORK_ICON : row.icon);
  return (
    <section className="vt-details vt-item">
      <button type="button" className="vt-toggle" aria-expanded={open}
        aria-label={`деталі завдання ${index + 1}, ${label}`}
        disabled={saving || row._dictatingNote} onClick={() => setOpen(value => !value)}>
        деталі
        <span className="vt-preview">
          {row.note?.trim() && <Pencil size={14} aria-label="є нотатка" />}
          <i style={{ background: M_TASK_COLOR_MAP[row.teamwork ? TEAMWORK_COLOR : row.color] }} />
          <Icon size={17} aria-hidden="true" />
          {label}
        </span>
        <ChevronDown size={17} aria-hidden="true" />
      </button>
      {open && <fieldset className="vt-fields" disabled={saving}>
        <label className="vt-shared">
          <input type="checkbox" checked={row.teamwork} onChange={e => {
            const teamwork = e.target.checked;
            setRow(previous => ({ ...previous, teamwork,
              team_members: teamwork && !previous.team_members.length && previous.assignee
                ? [previous.assignee] : previous.team_members }));
          }} />спільне завдання
        </label>
        {row.teamwork ? <VoiceTeamFields row={row} setRow={setRow} /> : <>
        <label className="task-field">{!row.assignee && row.assigneeHint
          ? `хто виконує? У записі «${row.assigneeHint}»` : "виконавець"}
          <select value={row.assignee} onChange={e => {
            const assignee = e.target.value;
            setRow(previous => ({ ...previous, assignee, type: assignee === "manager" ? "regular" : "smm" }));
          }}>
            {!row.assignee && <option disabled value="">обери виконавця</option>}
            {ASSIGNEE_OPTIONS.map(role => <option value={role.id} key={role.id}>{role.label}</option>)}
          </select>
        </label>
        <TaskAppearance task={row} setTask={setRow} />
        </>}
        <TaskNote task={row} setTask={setRow} blockMic={recording && !row._dictatingNote} />
      </fieldset>}
    </section>
  );
}

function VoiceTasks({ task, setTask, onDone, onSubmit, loading, titleId, submitId, onSavingChange, children }) {
  const { refreshStandaloneTasks } = useApp();
  const text = task.title || "";
  const [dictated, setDictated] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(true);
  const receivedSpeech = useRef(false);
  const setText = value => {
    setTask(previous => ({ ...previous, title: value }));
    receivedSpeech.current = Boolean(value.trim()) && value.trim() !== text.trim();
  };
  const [rows, setRows] = useState([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const pending = useRef(null);
  const writing = useRef(false);
  const { listening, toggleVoice, voicePhase, voiceHint } = useDictation(text, setText, {
    isBusy: () => !!pending.current || writing.current,
    serverFallback: true,
  });
  useLayoutEffect(() => {
    if (listening || !receivedSpeech.current) return;
    receivedSpeech.current = false;
    setDictated(true);
    setDetailsOpen(false);
  }, [listening, text]);
  useEffect(() => () => pending.current?.abort(), []);

  async function parse() {
    if (pending.current || !text.trim() || listening) return;
    const request = new AbortController();
    pending.current = request;
    setBusy(true);
    setError("");
    try {
      const { data } = await axios.post(`${API}/tasks/parse`, { text: text.trim() }, { signal: request.signal, timeout: 45000 });
      if (request.signal.aborted) return;
      if (!data.tasks.length) setError("не знайшли завдань. уточни, що потрібно зробити");
      setRows(data.tasks.map((parsed, id) => voiceTaskDraft(task, parsed, id)));
    } catch (err) {
      if (!request.signal.aborted) {
        const detail = err.response?.data?.detail;
        setError(typeof detail === "string" ? detail : "Не вдалося отримати список. Текст лишився в полі. Спробуй надіслати ще раз.");
      }
    } finally {
      if (pending.current === request) { pending.current = null; setBusy(false); }
    }
  }

  const valid = rows.length && rows.every(row => row.title.trim() && row.date && row.assignee &&
    (!row.teamwork || (!row.confirm_members && row.team_members.length >= 2 &&
      row.start_time && row.end_time && row.start_time !== row.end_time)));
  const edit = (id, patch) => setRows(list => list.map(row => row.id === id ? { ...row, ...patch } : row));
  async function save() {
    if (!valid || writing.current) return;
    writing.current = true;
    setSaving(true);
    onSavingChange?.(true);
    setError("");
    let saved = 0;
    try {
      for (const row of rows) {
        await api.createStandaloneTask(getStandaloneTaskPayload(row, { title: row.title.trim() }));
        saved++;
      }
    } catch (err) {
      setRows(rows.slice(saved));
      const detail = err.response?.data?.detail;
      const reason = typeof detail === "string" && detail.includes("Google Calendar") ? detail + ". " : "";
      setError(`${reason}Створено ${saved} з ${rows.length}. Для решти немає підтвердження. Перевір список перед повторною спробою.`);
    } finally {
      writing.current = false;
      setSaving(false);
      onSavingChange?.(false);
      if (saved) refreshStandaloneTasks();
    }
    if (saved === rows.length) {
      toast.success(`додано завдань: ${saved}`);
      onDone();
    }
  }

  const recordingNote = rows.some(row => row._dictatingNote);
  const locked = listening || busy || loading || task._dictatingNote || recordingNote;
  const review = rows.length > 0;
  const submit = () => {
    if (locked || saving) return;
    if (review) save();
    else if (text.trim()) (dictated ? parse : onSubmit)();
  };
  return <>
    <div className="vt-scroll" key={review ? "review" : "input"}>
      {error && <p className="vt-error" role="alert">{error}</p>}
      {!review ? <>
        <div className="vt-entry">
          <div className="vt-compose">
            <textarea aria-label="що треба зробити?" placeholder={listening ? "" : "що треба зробити?"} rows={2}
              autoFocus={titleId === "new-task-title"} data-testid={titleId}
              readOnly={listening || busy || loading} value={text} maxLength={6000}
              onChange={e => {
                const title = e.target.value;
                setTask(previous => ({ ...previous, title }));
                if (!title.trim()) {
                  setDictated(false);
                  setDetailsOpen(true);
                }
                setError("");
              }}
              onKeyDown={e => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  if (dictated || e.ctrlKey || e.metaKey) submit();
                  else e.currentTarget.blur();
                }
              }} />
            <div className="vt-tools">
              <button type="button" className="vt-record" onClick={() => { setError(""); toggleVoice(); }}
                aria-pressed={listening} aria-label={listening ? "зупинити диктування" : "почати диктування"}
                disabled={busy || loading || task._dictatingNote || voicePhase === "stopping"}>
                {listening ? <span className="vt-stop" /> : <MoneyIcon name="mic" />}
              </button>
              {text.trim() && !dictated && !listening && <button type="button" className="vt-send" aria-label="розділити на завдання з ШІ"
                title="розділити на завдання з ШІ" disabled={locked} onClick={parse}><ArrowUp size={21} /></button>}
            </div>
          </div>
          {voiceHint && voiceHint !== "перевір запис перед збереженням" && <small role="status">{voiceHint}</small>}
        </div>
        <section className="vt-details">
          <button type="button" className="vt-toggle" aria-expanded={detailsOpen}
            disabled={task._dictatingNote || busy} onClick={() => setDetailsOpen(open => !open)}>
            деталі <ChevronDown size={18} aria-hidden="true" />
          </button>
          <div className="vt-fields" hidden={!detailsOpen}>
            <TaskNote task={task} setTask={setTask} blockMic={listening || busy} />
            {children}
            <TaskAppearance task={task} setTask={setTask} />
          </div>
        </section>
      </> : <section className="vt-panel">
          <button type="button" disabled={saving || recordingNote} className="vt-back" onClick={() => { setRows([]); setError(""); }}>← до тексту</button>
          <p>Перевір завдання, дати й виконавців</p>
          <ol>{rows.map((row, index) => <li key={row.id}>
            <span>{index + 1}</span>
            <textarea rows={2} disabled={saving} aria-label={`назва завдання ${index + 1}`} value={row.title} onChange={e => edit(row.id, { title: e.target.value })} />
            <button type="button" disabled={saving || row._dictatingNote} aria-label={`прибрати завдання ${index + 1}`} onClick={() => setRows(rows.filter(item => item !== row))}><X size={17} /></button>
            <label>{row.date ? "до" : "на коли?"}<input type="date" disabled={saving} value={row.date} onChange={e => edit(row.id, { date: e.target.value })} /></label>
            {row.teamwork && <small className="vt-time-summary">{row.start_time && row.end_time
              ? `${row.start_time}–${row.end_time}` : "вкажи час"}</small>}
            <VoiceTaskDetails row={row} index={index} setRows={setRows} saving={saving}
              recording={recordingNote} />
          </li>)}</ol>
      </section>}
    </div>
    <div className="vt-footer">
      <button type="button" className="vt-submit" data-testid={submitId}
        disabled={locked || saving || (review ? !valid : !text.trim())} onClick={submit}>
        {saving || loading ? "створюю…" : busy ? "розбираю…" : review ? `створити завдання (${rows.length})`
          : dictated ? "розділити на завдання" : "створити завдання"}
      </button>
    </div>
  </>;
}

function DictationMic({ listening, toggleVoice, disabled }) {
  const micLabel = listening ? "завершити диктування" : "надиктувати українською";
  return <button type="button" className={`mic${listening ? " on" : ""}`} disabled={disabled}
    aria-label={micLabel} title={micLabel} aria-pressed={listening} onClick={toggleVoice}>{listening ? <span className="voice-stop-icon" aria-hidden="true" /> : <MoneyIcon name="mic" />}</button>;
}

function DictationStopLabel({ voicePhase }) {
  return <>
          <span className={voicePhase === "recording" ? "voice-bars active" : "voice-bars"} aria-hidden="true"><i /><i /><i /></span>
          {voicePhase === "stopping" ? "завершую…" : "завершити диктування"}
  </>;
}

const voiceEventFields = [
  { key: "title", label: "назва", type: "text" },
  {
    key: "date", label: "дата", type: "date",
    display: value => {
      const { day, month, weekday } = formatDateWithWeekday(parseYmdLocal(value));
      return `${day} ${month}, ${weekday}`;
    },
  },
  { key: "start_time", label: "початок", type: "time" },
  {
    key: "duration_minutes", label: "тривалість", type: "number", min: 1, max: 1439, unit: "хв",
    display: value => [Math.floor(value / 60) && `${Math.floor(value / 60)} год`, value % 60 && `${value % 60} хв`].filter(Boolean).join(" "),
  },
  { key: "price", label: "ціна", type: "number", min: 0, step: "0.01", unit: "₴", display: value => `${formatMoney(value)} ₴` },
  { key: "spots", label: "місць", type: "number", min: 1 },
  { key: "host", label: "ведучий", type: "text" },
];

function canConfirmEvent(event) {
  return !!(event.title.trim() && event.date);
}

function VoiceEventCard({ event, index, busy, onChange, onCreate }) {
  const [editing, setEditing] = useState(null);
  const [draft, setDraft] = useState("");
  const editor = useRef(null);

  const editedEvent = () => {
    if (!editing) return event;
    const field = voiceEventFields.find(({ key }) => key === editing);
    const value = field.type === "number" ? (draft === "" ? null : Number(draft)) : draft.trim();
    if (value === event[editing]) return event;
    return {
      ...event,
      [editing]: value,
      field_sources: { ...event.field_sources, [editing]: null },
    };
  };

  return <section className="voice-event-card" data-testid={`parsed-event-${index}`} aria-label={event.title || "подія"}>
    <div className="voice-event-fields">
      {voiceEventFields.map(({ key, label, type, display, unit, min, max, step }) => {
        const value = event[key];
        const empty = value == null || value === "";
        if (editing === key) {
          return <form key={key} ref={editor} className="voice-event-editor"
            onSubmit={e => {
              e.preventDefault();
              onChange(editedEvent());
              setEditing(null);
            }}>
            <label>
              <span>{label}{unit && `, ${unit}`}</span>
              <input autoFocus type={type} min={min} max={max} step={step}
                inputMode={type === "number" ? (key === "price" ? "decimal" : "numeric") : undefined}
                value={draft} onChange={e => setDraft(e.target.value)}
                onKeyDown={e => {
                  if (e.key !== "Escape") return;
                  e.stopPropagation();
                  setEditing(null);
                }} />
            </label>
            <button type="submit">ок</button>
          </form>;
        }
        return <button key={key} type="button" className="voice-event-row" disabled={busy}
          onClick={() => {
            if (editor.current && !editor.current.reportValidity()) return;
            if (editing) onChange(editedEvent());
            setDraft(value ?? "");
            setEditing(key);
          }}>
          <span>{label}</span>
          <span className={empty ? "voice-event-missing" : event.field_sources?.[key] === "previous_event" ? "voice-event-inherited" : undefined}>
            {empty ? "не вказано" : display ? display(value) : value}
          </span>
        </button>;
      })}
    </div>
    <button type="button" className="voice-event-create" data-testid={`confirm-event-${index}`}
      disabled={busy || !canConfirmEvent(editedEvent())}
      onClick={() => {
        if (editor.current && !editor.current.reportValidity()) return;
        const result = editedEvent();
        if (editing) onChange(result);
        setEditing(null);
        onCreate(result);
      }}>створити</button>
  </section>;
}

function EventAiInput({ mobile, onCreate, onComplete }) {
  const [input, setInput] = useState("");
  const [cards, setCards] = useState(null);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const pending = useRef(null);
  const creating = useRef(false);
  const { listening, toggleVoice, voicePhase, voiceHint } = useDictation(input, setInput, {
    isBusy: () => !!pending.current,
    onFinal: transcript => parse([input.trim(), transcript].filter(Boolean).join(" ")),
  });
  useEffect(() => () => pending.current?.abort(), []);

  const parse = async text => {
    if (!text.trim() || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    try {
      const { data } = await api.parseEvents(text.trim(), controller.signal);
      if (!controller.signal.aborted) setCards(data.events);
    } catch {
      if (!controller.signal.aborted) toast.error("не вдалося розпізнати. спробуй ще раз");
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  };

  const save = async (event, index) => {
    if (creating.current || !canConfirmEvent(event)) return;
    creating.current = true;
    setSaving(true);
    try {
      await onCreate(event);
      if (cards.filter(Boolean).length === 1) {
        onComplete();
      } else {
        setCards(previous => previous.map((card, i) => i === index ? null : card));
      }
    } catch (error) {
      toast.error(getApiErrorMessage(error, "помилка створення"));
    } finally {
      creating.current = false;
      setSaving(false);
    }
  };

  if (cards) {
    return <div className="event-dictation voice-event-review">
      <p className="voice-event-transcript">почув: <span>{input.trim()}</span></p>
      {cards.map((event, index) => event && <VoiceEventCard key={index} index={index} event={event} busy={saving}
        onChange={updated => setCards(previous => previous.map((card, i) => i === index ? updated : card))}
        onCreate={updated => save(updated, index)} />)}
    </div>;
  }

  return <div className="event-dictation voice-event-entry">
    <div className={mobile ? "m-field field" : "field"}>
      <textarea autoFocus rows={4} className={mobile ? "" : "form-input w-full resize-none text-lg"}
        aria-label="опис події" placeholder="надиктуй або впиши подію"
        value={input} readOnly={listening || busy} onChange={e => setInput(e.target.value)} />
      <DictationMic listening={listening} toggleVoice={toggleVoice} disabled={busy || voicePhase === "stopping"} />
    </div>
    {voiceHint && <p role="status" className={mobile ? "m-c" : "text-secondary text-sm"}>{voiceHint}</p>}
    <div>
      <button type="button" className={`voice-event-create${listening ? " voice-stop" : ""}`}
        onClick={listening ? toggleVoice : () => parse(input)} disabled={listening ? voicePhase === "stopping" : busy || !input.trim()}>
        {listening ? <DictationStopLabel voicePhase={voicePhase} /> : busy ? "розпізнаю…" : "розпізнати"}
      </button>
    </div>
  </div>;
}

// Event Form with AI Parsing
const EventForm = () => {
  const navigate = useNavigate();
  const { refreshEvents, settings, events: allEvents } = useApp();
  const location = useLocation();
  const isNew = location.pathname === "/event/new";
  const eventId = !isNew ? location.pathname.split("/").pop() : null;

  // AI parsing state
  const [parsedEvents, setParsedEvents] = useState([{ title: "", date: formatDateLocal(new Date()), price: 0, spots: 10, description: "", start_time: "12:00", end_time: "14:30", event_type: "new", repeat_days: [0] }]);
  // Altegio service matching is now done server-side (see backend
  // _altegio_match_service_by_title) — frontend doesn't need to touch it.
  const [showAiInput, setShowAiInput] = useState(false);

  // Manual form state (for editing)
  const [formData, setFormData] = useState({ title: "", date: "", price: "", description: "", spots: "10", start_time: "", end_time: "", event_type: "new", repeat_days: [0], price_tiers: [] });
  const [loading, setLoading] = useState(false);
  const [showCalendar, setShowCalendar] = useState(false);
  const [selectedDate, setSelectedDate] = useState(null);
  const [showPastEvents, setShowPastEvents] = useState(false);
  const [pastEvents, setPastEvents] = useState([]);
  // Snapshot of the loaded event (as an edit payload) — PUT sends only changed fields.
  const loadedPayloadRef = useRef(null);
  const versionRef = useRef(0);
  const [conflict, setConflict] = useState(null);
  const conflictRef = useRef(null);
  useEffect(() => { if (conflict) conflictRef.current?.focus(); }, [conflict]);

  const isMobile = useIsMobileLayout();
  const [mobileDateOpen, setMobileDateOpen] = useState(null);
  // Phone width: native time pickers instead of the text + dropdown combo.
  const [isNarrow, setIsNarrow] = useState(() => window.innerWidth < 640);
  useEffect(() => { const h = () => setIsNarrow(window.innerWidth < 640); window.addEventListener('resize', h); return () => window.removeEventListener('resize', h); }, []);

  // Back to where the user came from; direct open (no history) → list of events.
  const goBack = () => goBackOr(navigate, "/events");

  // Get recent prices from existing events (ordered by creation date, newest first)
  const recentPrices = useMemo(() => {
    if (!allEvents || allEvents.length === 0) return [];
    const sorted = [...allEvents].sort((a, b) => new Date(b.created_at || b.date) - new Date(a.created_at || a.date));
    const seen = new Set();
    return sorted.map(e => e.price).filter(p => p && p > 0 && !seen.has(p) && seen.add(p));
  }, [allEvents]);

  // Close all dropdowns for a given event index
  const closeAllDropdowns = (index, except) => {
    const fields = ['_showPriceDropdown', '_showSpotsDropdown', '_showStartDropdown', '_showEndDropdown', '_showCalendar', '_showTitleDropdown'];
    fields.forEach(f => { if (f !== except) updateParsedEvent(index, f, false); });
  };

  // Auto-calculate end_time when start_time changes
  const handleStartTimeChange = (time, updateFn) => {
    const duration = formData.duration_minutes || (formData.booking_details_pending ? null : 180);
    if (time && duration) {
      const [hours, minutes] = time.split(":").map(Number);
      const end = (hours * 60 + minutes + duration) % 1440;
      const end_time = `${String(Math.floor(end / 60)).padStart(2, "0")}:${String(end % 60).padStart(2, "0")}`;
      updateFn({ start_time: time, end_time });
    } else {
      updateFn({ start_time: time });
    }
  };

  // ESC to close
  useEffect(() => {
    const handleKey = (e) => { if (window.innerWidth < 1024 && e.key === 'Escape' && isNew && !anyOverlayOpen()) goBack(); };
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [isNew, navigate]);

  // Price focus handler — clear default "0"
  const handlePriceFocus = (e) => { if (e.target.value === "0" || e.target.value === 0) e.target.value = ""; };

  useEffect(() => { if (eventId) loadEvent(); }, [eventId]);

  const loadEvent = async () => {
    try { const r = await axios.get(`${API}/events/${eventId}`); const e = r.data;
      const loaded = {
        title: e.title,
        date: e.date.split("T")[0],
        price: ((e.base_price != null ? e.base_price : e.price) ?? "").toString(),
        description: e.description,
        host: e.host || "",
        spots: e.spots?.toString() ?? "",
        duration_minutes: e.duration_minutes,
        booking_details_pending: e.booking_details_pending,
        start_time: e.start_time || "",
        end_time: e.end_time || "",
        price_tiers: (e.price_tiers || []).map(t => ({ price: t.price?.toString() ?? "", until: t.until || "" })),
      };
      versionRef.current = e.version || 0;
      setConflict(null);
      loadedPayloadRef.current = buildEditPayload(loaded);
      setFormData(loaded);
      setSelectedDate(new Date(e.date));
    } catch { toast.error("помилка"); navigate("/"); }
  };

  const createVoiceEvent = async (event) => {
    const { title, date, start_time, duration_minutes, price, spots, host } = event;
    const { data } = await api.createEvent({ from_ai_parse: true, title, date, start_time, duration_minutes, price, spots, host });
    toast.success(`"${title}" створено!`);
    emitAltegioWarning(data?.altegio_warning);
    await refreshEvents();
  };

  // Confirm and create parsed event
  const handleConfirmEvent = async (event, index) => {
    if (!canConfirmEvent(event)) return;
    try {
      const isRegular = event.event_type === "regular";
      const tiers = (event.price_tiers || []).filter(t => t.price !== "" && t.price != null && t.until).map(t => ({ price: parseFloat(t.price), until: t.until }));
      const data = normalizeEventPayload({
        title: event.title,
        date: event.date || formatDateLocal(new Date()),
        price: parseFloat(event.price) || 0,
        price_tiers: tiers,
        spots: event.spots,
        description: event.description || "",
        start_time: event.start_time || "",
        end_time: event.end_time || "",
        event_type: event.event_type || "new",
        repeat_days: isRegular ? (event.repeat_days?.length ? event.repeat_days : [0]) : [],
      });
      const result = await api.createEvent(data);
      if (isRegular && result?.data?.series_count > 1) {
        toast.success(`серія "${event.title}" — ${result.data.series_count} подій створено!`);
      } else {
        toast.success(`"${event.title}" створено!`);
      }
      emitAltegioWarning(result?.data?.altegio_warning);

      // Remove from list
      setParsedEvents(prev => prev.filter((_, i) => i !== index));
      await refreshEvents();

      // If no more events, go back
      if (parsedEvents.length <= 1) {
        goBack();
      }
    } catch (e) {
      toast.error(getApiErrorMessage(e, "помилка створення"));
    }
  };

  const selectTitle = (index, source) => {
    setParsedEvents(events => events.map((event, i) => {
      if (i !== index) return event;
      const selected = { ...event, title: source.title, _showTitleDropdown: false };
      return {
        ...selected, price: source.price ?? event.price, spots: source.spots ?? event.spots,
        description: source.description ?? event.description, start_time: source.start_time || event.start_time,
        end_time: source.end_time || event.end_time,
      };
    }));
  };

  // Update parsed event field
  const updateParsedEvent = (index, field, value) => {
    setParsedEvents(prev => prev.map((ev, i) => {
      if (i !== index) return ev;
      // Auto-calculate end_time when start_time changes
      if (field === "start_time" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value)) {
        const [hours, minutes] = value.split(":").map(Number);
        const endHours = (hours + 3) % 24;
        const end_time = `${String(endHours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
        return { ...ev, start_time: value, end_time };
      }
      return { ...ev, [field]: value };
    }));
  };

  // Manual submit (for editing). Sends only fields that differ from the loaded
  // event: an unchanged `date` in the PUT would regenerate reminders/smm_tasks
  // and drop manually moved task dates; event_type/repeat_days are never sent.
  const handleSubmit = async (e) => {
    if (conflict) { e.preventDefault(); conflictRef.current?.focus(); return; }
    e.preventDefault(); setLoading(true);
    try {
      const current = buildEditPayload(formData);
      const initial = loadedPayloadRef.current || {};
      const data = Object.fromEntries(Object.entries(current).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(initial[k])));
      if (Object.keys(data).length) { const _r = await api.updateEvent(eventId, { ...data, version: versionRef.current }); toast.success("збережено!"); emitAltegioWarning(_r?.data?.altegio_warning); await refreshEvents(); }
      goBack();
    } catch (error) {
      const detail = error.response?.data?.detail;
      if (error.response?.status === 409 && detail?.current?.id) setConflict(detail.current);
      else toast.error(getApiErrorMessage(error, "помилка збереження"));
    } finally { setLoading(false); }
  };

  const conflictPanel = () => {
    if (!conflict) return null;
    const saved = buildEditPayload({ ...conflict, date: conflict.date.slice(0, 10),
      price: conflict.base_price ?? conflict.price ?? "", spots: conflict.spots ?? "" });
    const mine = buildEditPayload(formData);
    const labels = { title: "назва", date: "дата", start_time: "початок", end_time: "кінець",
      spots: "місця", price: "ціна", price_tiers: "рання ціна", description: "опис", host: "ведучі" };
    const differs = (a, b) => JSON.stringify(a) !== JSON.stringify(b);
    const show = v => (Array.isArray(v) ? v.map(t => `${t.price} ₴ до ${t.until}`).join(", ") : String(v ?? "")) || "—";
    const merge = () => {
      const edits = Object.keys(mine).filter(k => differs(mine[k], loadedPayloadRef.current[k]));
      const next = { ...formData, ...saved, booking_details_pending: conflict.booking_details_pending };
      for (const k of edits) next[k] = formData[k];
      loadedPayloadRef.current = saved;
      versionRef.current = conflict.version || 0;
      setSelectedDate(new Date(next.date));
      setFormData(next);
      setConflict(null);
    };
    return <section ref={conflictRef} tabIndex={-1} className={isMobile ? "m-list space-y-3" : "section-card space-y-3"} role="alert" data-testid="event-conflict"
      style={{ overflowWrap: "anywhere", marginTop: 12, padding: 18 }}>
      <p className="font-bold">подію вже змінили</p>
      <p className="text-sm">твої зміни залишились у формі. Звір значення перед збереженням.</p>
      {Object.keys(labels).filter(k => differs(saved[k], mine[k])).map(k =>
        <div key={k} className="text-sm">
          <strong>{labels[k]}</strong>
          <p>збережено · {show(saved[k])}</p><p>у формі · {show(mine[k])}</p>
        </div>)}
      <div className="flex flex-wrap gap-3">
        <button type="button" className="btn-dark px-4 py-2" onClick={merge}>залишити мої правки</button>
        <button type="button" className="underline py-2" onClick={loadEvent}>завантажити збережене</button>
      </div>
    </section>;
  };

  const blankParsedEvent = () => ({ title: "", date: formatDateLocal(new Date()), price: 0, spots: 10, description: "", start_time: "12:00", end_time: "14:30", event_type: "new", repeat_days: [0] });

  // Mobile: edit existing event (та сама логіка handleSubmit, diff-only PUT)
  if (!isNew && isMobile) {
    const setF = (patch) => setFormData({ ...formData, ...patch });
    return (
      <div className="m-ui m-ui--no-nav" data-testid="event-form-mobile">
        <form onSubmit={handleSubmit} className="m-page">
          <div className="m-topbar">
            <button type="button" className="m-txt m-ev-topbar-txt" onClick={goBack} data-testid="event-form-close">скасувати</button>
          </div>
          <h1 className="m-d" style={{ marginTop: 12 }}>редагування</h1>
          {conflictPanel()}

          <label className="m-field" style={{ marginTop: 8 }}><span>назва</span>
            <input placeholder="як назвемо?" value={formData.title} onChange={(e) => setF({ title: e.target.value })} required />
          </label>
          <MobileDateField label="дата" value={formData.date} open={mobileDateOpen === "edit"} onOpenChange={(o) => setMobileDateOpen(o ? "edit" : null)}
            onChange={(ymd) => { setSelectedDate(parseYmdLocal(ymd)); setF({ date: ymd }); }} />
          <div className="m-grid-2">
            <label className="m-field"><span>початок</span>
              <input type="time" value={formData.start_time} onChange={(e) => handleStartTimeChange(e.target.value, (updates) => setF(updates))} />
            </label>
            <label className="m-field"><span>кінець</span>
              <input type="time" value={formData.end_time} onChange={(e) => setF({ end_time: e.target.value })} />
            </label>
          </div>
          <div className="m-grid-2">
            <label className="m-field"><span>{(formData.price_tiers || []).length ? "звичайна ціна, ₴" : "ціна, ₴"}</span>
              <input type="number" inputMode="decimal" step="0.01" placeholder="0" value={formData.price} onFocus={() => { if (formData.price === "0") setF({ price: "" }); }} onChange={(e) => setF({ price: e.target.value })} required={!formData.booking_details_pending} />
            </label>
            <label className="m-field"><span>місць</span>
              <input type="number" inputMode="numeric" placeholder="10" value={formData.spots} onChange={(e) => setF({ spots: e.target.value })} />
            </label>
          </div>
          <MobileEarlyBird tiers={formData.price_tiers} eventDate={formData.date} regularPrice={formData.price} onChange={(t) => setF({ price_tiers: t })} />
          <label className="m-field"><span>ведучий</span>
            <input value={formData.host || ""} onChange={e => setF({ host: e.target.value })} />
          </label>
          <label className="m-field"><span>опис</span>
            <textarea rows={3} placeholder="що буде, що взяти з собою" value={formData.description || ""} onChange={(e) => setF({ description: e.target.value })} />
          </label>

          <div className="m-sticky-cta">
            <button type="submit" className="m-btn" disabled={loading || !!conflict}>{loading ? "зберігаю…" : "зберегти"}</button>
          </div>
        </form>
      </div>
    );
  }

  // Mobile: new event (ручна форма або «заповнити з тексту»)
  if (isNew && isMobile) {
    const aiView = showAiInput;
    const backToManual = () => { setShowAiInput(false); if (parsedEvents.length === 0) setParsedEvents([blankParsedEvent()]); };
    const single = parsedEvents.length === 1;
    return (
      <div className="m-ui m-ui--no-nav" data-testid="event-form-mobile">
        <div className="m-page">
          <div className="m-topbar">
            <button type="button" className="m-txt m-ev-topbar-txt" onClick={goBack} data-testid="event-form-close">скасувати</button>
            {aiView ? (
              <button type="button" className="m-txt m-ev-topbar-txt" style={{ fontWeight: 500 }} onClick={backToManual}>вручну</button>
            ) : (
              <button type="button" className="m-txt m-ev-topbar-txt" style={{ fontWeight: 500 }} onClick={() => { setShowAiInput(true); }} data-testid="switch-to-ai">
                <Sparkles strokeWidth={1.5} className="w-4 h-4" />заповнити з тексту
              </button>
            )}
          </div>

          {aiView ? (
            <>
              <h1 className="m-d" style={{ marginTop: 12 }}>заповнити з тексту</h1>
              <EventAiInput mobile onCreate={createVoiceEvent} onComplete={goBack} />
            </>
          ) : (
            <>
              <h1 className="m-d" style={{ marginTop: 12 }}>{parsedEvents.length > 1 ? `розпізнано ${parsedEvents.length} подій` : "нова подія"}</h1>

              {parsedEvents.map((event, index) => {
                const hasTierIssue = earlyBirdTierIssues(event.price_tiers, event.price, event.date).some((x) => x.price || x.until);
                const isRegular = event.event_type === "regular";
                const titleQ = (event.title || "").toLowerCase().trim();
                const seenT = new Set();
                const suggestions = event._showTitleDropdown ? [...allEvents]
                  .sort((a, b) => new Date(b.created_at || b.date) - new Date(a.created_at || a.date))
                  .filter(e => { if (!e.title || seenT.has(e.title)) return false; seenT.add(e.title); return true; })
                  .filter(e => !titleQ || e.title.toLowerCase().includes(titleQ))
                  .slice(0, 8) : [];
                const confirmBtn = (
                  <button type="button" className="m-btn" onClick={() => handleConfirmEvent(event, index)} disabled={!canConfirmEvent(event)} data-testid={`confirm-event-${index}`}>створити подію</button>
                );
                return (
                  <section key={index} data-testid={`parsed-event-${index}`} style={{ marginTop: index === 0 ? 16 : 36 }}>
                    {!single && <h2 className="m-sec" style={{ marginBottom: 8 }}>подія {index + 1}</h2>}
                    {hasTierIssue && <p className="m-c m-red" style={{ marginBottom: 8 }} data-testid={`tier-warning-${index}`}>перевір поля ранньої пташки, позначені червоним—можлива помилка розпізнавання</p>}

                    <div role="radiogroup" aria-label="тип події" className="m-tabs">
                      {[{ v: "new", l: "разова" }, { v: "regular", l: "регулярна" }].map(opt => {
                        const active = (event.event_type || "new") === opt.v;
                        return (
                          <button key={opt.v} type="button" role="radio" aria-checked={active} aria-selected={active} className="m-tab"
                            onClick={() => { closeAllDropdowns(index, null); updateParsedEvent(index, "event_type", opt.v); }}
                            data-testid={`event-type-${opt.v}-${index}`}>{opt.l}</button>
                        );
                      })}
                    </div>

                    <div className="m-ev-rel">
                      <label className="m-field" style={{ marginTop: 8 }}><span>назва</span>
                        <span className="m-ev-inline">
                          <input value={event.title} placeholder="назва події" autoComplete="off"
                            onChange={(e) => { updateParsedEvent(index, "title", e.target.value); updateParsedEvent(index, "_showTitleDropdown", true); }}
                            onFocus={() => { closeAllDropdowns(index, '_showTitleDropdown'); updateParsedEvent(index, "_showTitleDropdown", true); }}
                            onBlur={() => setTimeout(() => updateParsedEvent(index, "_showTitleDropdown", false), 200)} />
                          {event.title && <button type="button" className="m-ev-x" onMouseDown={(e) => { e.preventDefault(); updateParsedEvent(index, "title", ""); }} aria-label="очистити назву" data-testid={`clear-title-${index}`}><X strokeWidth={1.5} /></button>}
                        </span>
                      </label>
                      {suggestions.length > 0 && (
                        <div className="m-ev-suggest">
                          {suggestions.map((src, i) => (
                            <button key={i} type="button" className="m-ev-suggest-item m-ellipsis" onMouseDown={() => selectTitle(index, src)}>{src.title}</button>
                          ))}
                        </div>
                      )}
                    </div>

                    {isRegular && (
                      <div className="m-field"><span>дні тижня</span>
                        <div className="m-ev-weekdays">
                          {[{v:0,l:'пн'},{v:1,l:'вт'},{v:2,l:'ср'},{v:3,l:'чт'},{v:4,l:'пт'},{v:5,l:'сб'},{v:6,l:'нд'}].map(day => {
                            const selected = (event.repeat_days || [0]).includes(day.v);
                            return (
                              <button key={day.v} type="button" className="m-ghost" aria-pressed={selected} data-testid={`weekday-${day.v}`}
                                onClick={() => {
                                  const days = event.repeat_days || [0];
                                  const newDays = selected ? days.filter(d => d !== day.v) : [...days, day.v];
                                  updateParsedEvent(index, "repeat_days", newDays.length ? newDays : [day.v]);
                                }}>{day.l}</button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    <MobileDateField label={isRegular ? "початок серії" : "дата"} value={event.date} testId={`date-picker-${index}`}
                      invalid={!!(event._isRepeat && event.date < formatDateLocal(new Date()))}
                      open={mobileDateOpen === index} onOpenChange={(o) => { closeAllDropdowns(index, null); setMobileDateOpen(o ? index : null); }}
                      onChange={(ymd) => updateParsedEvent(index, "date", ymd)} />

                    <div className="m-grid-2">
                      <label className="m-field"><span>початок</span>
                        <input type="time" value={event.start_time ?? ""} onChange={(e) => updateParsedEvent(index, "start_time", e.target.value)} data-testid={`start-time-${index}`} />
                      </label>
                      <label className="m-field"><span>кінець</span>
                        <input type="time" value={event.end_time ?? ""} onChange={(e) => updateParsedEvent(index, "end_time", e.target.value)} data-testid={`end-time-${index}`} />
                      </label>
                    </div>
                    <div className="m-grid-2">
                      <label className="m-field"><span>{(event.price_tiers || []).length ? "звичайна ціна, ₴" : "ціна, ₴"}</span>
                        <input type="text" inputMode="numeric" placeholder="0" value={event.price ?? ""} data-testid={`price-input-${index}`}
                          onFocus={() => { if (String(event.price) === "0") updateParsedEvent(index, "price", ""); closeAllDropdowns(index, '_showPriceDropdown'); updateParsedEvent(index, "_showPriceDropdown", true); }}
                          onChange={(e) => updateParsedEvent(index, "price", e.target.value.replace(/[^0-9]/g, ''))}
                          onBlur={() => setTimeout(() => updateParsedEvent(index, "_showPriceDropdown", false), 200)} />
                      </label>
                      <label className="m-field"><span>місць</span>
                        <input type="text" inputMode="numeric" placeholder="10" value={event.spots ?? ""} data-testid={`spots-picker-${index}`}
                          onChange={(e) => updateParsedEvent(index, "spots", e.target.value.replace(/[^0-9]/g, ''))} />
                      </label>
                    </div>
                    {event._showPriceDropdown && recentPrices.length > 0 && (
                      <div className="m-chips" style={{ marginTop: 10 }} aria-label="нещодавні ціни">
                        {recentPrices.slice(0, 8).map(p => (
                          <button key={p} type="button" className="m-ghost" onMouseDown={(e) => { e.preventDefault(); updateParsedEvent(index, "price", String(p)); updateParsedEvent(index, "_showPriceDropdown", false); }}>{p} ₴</button>
                        ))}
                      </div>
                    )}

                    <MobileEarlyBird tiers={event.price_tiers || []} eventDate={event.date} regularPrice={event.price} onChange={(t) => updateParsedEvent(index, "price_tiers", t)} />

                    <label className="m-field"><span>опис</span>
                      <textarea rows={2} placeholder="що буде, що взяти з собою" value={event.description || ""} onChange={(e) => updateParsedEvent(index, "description", e.target.value)} />
                    </label>

                    {single ? <div className="m-sticky-cta">{confirmBtn}</div> : <div style={{ marginTop: 16 }}>{confirmBtn}</div>}
                  </section>
                );
              })}

              {parsedEvents.length === 0 && (
                <div className="m-ev-empty">
                  <p className="m-c">усі події створено</p>
                  <button type="button" className="m-ghost" onClick={goBack}>повернутися</button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    );
  }

  // For editing existing event - show manual form
  if (!isNew) {
    return (
      <div className="animate-fade-in">
        <DesktopScreenHeader title="редагувати подію" onClose={goBack} />

        <form onSubmit={handleSubmit} className="page-content pt-4 space-y-6">
          {conflictPanel()}
          <div className="form-field"><Label>назва</Label><Input placeholder="як назвемо?" value={formData.title} onChange={(e) => setFormData({ ...formData, title: e.target.value })} required className="form-input" /></div>
          <div className="form-field"><Label>дата</Label><Button type="button" variant="outline" className="form-input justify-start" onClick={() => setShowCalendar(true)}>{formData.date ? `${new Date(formData.date).getDate()} ${UK_MONTHS_NOMINATIVE[new Date(formData.date).getMonth()]}` : "обери дату"}</Button></div>
          <div className="grid grid-cols-2 gap-4">
            <div className="form-field">
              <Label>початок</Label>
              <Input
                type="time"
                value={formData.start_time}
                onChange={(e) => handleStartTimeChange(e.target.value, (updates) => setFormData({ ...formData, ...updates }))}
                className="form-input"
              />
            </div>
            <div className="form-field">
              <Label>кінець</Label>
              <Input
                type="time"
                value={formData.end_time}
                onChange={(e) => setFormData({ ...formData, end_time: e.target.value })}
                className="form-input"
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div className="form-field"><Label>{(formData.price_tiers||[]).length ? "звичайна ціна (₴)" : "ціна (₴)"}</Label><Input type="number" step="0.01" placeholder="0" value={formData.price} onFocus={(e) => { if (e.target.value === "0") setFormData({ ...formData, price: "" }); }} onChange={(e) => setFormData({ ...formData, price: e.target.value })} required={!formData.booking_details_pending} className="form-input" /></div>
            <div className="form-field"><Label>місць</Label><Input type="number" placeholder="10" value={formData.spots} onChange={(e) => setFormData({ ...formData, spots: e.target.value })} className="form-input" /></div>
          </div>
          <div className="form-field"><EarlyBirdTiers tiers={formData.price_tiers} eventDate={formData.date} regularPrice={formData.price} onChange={(t) => setFormData({ ...formData, price_tiers: t })} /></div>
          <label className="form-field"><span>ведучий</span><Input value={formData.host || ""} onChange={e => setFormData({ ...formData, host: e.target.value })} className="form-input" /></label>
          <div className="form-field"><Label>опис</Label><Textarea placeholder="що буде цікавого?" value={formData.description} onChange={(e) => setFormData({ ...formData, description: e.target.value })} className="form-input min-h-24 resize-none py-3" /></div>
          <button type="submit" className="btn-dark w-full" disabled={loading || !!conflict}>{loading ? "зберігаю..." : "зберегти"}</button>
          <div className="h-12" />
        </form>

        <Dialog open={showCalendar} onOpenChange={setShowCalendar}>
          <DialogContent className="dialog-content">
            <DialogTitle className="picker-heading">обери дату</DialogTitle>
            <GardenDatePicker selected={selectedDate}
              onSelect={(d) => { if (d) { setSelectedDate(d); setFormData({ ...formData, date: formatDateLocal(d) }); } setShowCalendar(false); }} />
          </DialogContent>
        </Dialog>
      </div>
    );
  }

  // New event with AI parsing
  return (
    <div className="fixed inset-0 z-50 bg-[#F6F5F1]">
      <div className="desktop-dashboard flex flex-col" style={{ height: '100dvh' }}>
        <DesktopScreenHeader title="нова подія" onClose={goBack} testId="event-form-close" />
        <div className="flex-1 overflow-auto p-4 sm:p-8">
        {!showAiInput ? (
          <div className="max-w-3xl mx-auto space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 mb-4">
              <h2 className="text-xl font-bold">
                {parsedEvents.length > 1 ? `розпізнано ${parsedEvents.length} подій` : "нова подія"}
              </h2>
              <button className="flex items-center gap-1.5 text-sm text-secondary hover:text-primary transition-colors" onClick={() => { setShowAiInput(true); }} data-testid="switch-to-ai">
                <Sparkles className="w-4 h-4" /> заповнити з ШІ
              </button>
            </div>

            {parsedEvents.map((event, index) => {
              const TIME_OPTIONS = [];
              for (let h = 8; h <= 23; h++) {
                TIME_OPTIONS.push(`${String(h).padStart(2,'0')}:00`);
                TIME_OPTIONS.push(`${String(h).padStart(2,'0')}:30`);
              }
              const hasTierIssue = earlyBirdTierIssues(event.price_tiers, event.price, event.date).some((x) => x.price || x.until);

              return (
              <div key={index} className="p-4 sm:p-6 rounded-2xl bg-black/5 space-y-4 work-panel panel-sand" data-testid={`parsed-event-${index}`}>
                {hasTierIssue && (
                  <div className="flex items-start gap-2 p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm" data-testid={`tier-warning-${index}`}>
                    <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
                    <span>Перевір підсвічені червоним поля ранньої пташки — можлива помилка розпізнавання.</span>
                  </div>
                )}
                <div className="flex-1 space-y-4">
                  {/* Title + Type on same row */}
                  <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-start">
                    <div className="form-field flex-1 min-w-0">
                      <div className="relative">
                        <Input
                          value={event.title}
                          onChange={(e) => {
                            updateParsedEvent(index, "title", e.target.value);
                            updateParsedEvent(index, "_showTitleDropdown", true);
                          }}
                          onFocus={() => {
                            closeAllDropdowns(index, '_showTitleDropdown');
                            updateParsedEvent(index, "_showTitleDropdown", true);
                          }}
                          onBlur={() => setTimeout(() => updateParsedEvent(index, "_showTitleDropdown", false), 200)}
                          className="form-input text-lg font-semibold pr-10"
                          placeholder="назва події"
                          autoComplete="off"
                        />
                        {event.title && (
                          <button
                            type="button"
                            onMouseDown={(e) => {
                              e.preventDefault();
                              updateParsedEvent(index, "title", "");
                            }}
                            className="absolute right-1 sm:right-3 top-1/2 -translate-y-1/2 w-10 h-10 sm:w-auto sm:h-auto flex items-center justify-center p-1 rounded-full hover:bg-black/10 transition-colors"
                            aria-label="очистити назву"
                            data-testid={`clear-title-${index}`}
                          >
                            <X className="w-4 h-4 text-secondary" />
                          </button>
                        )}
                        {event._showTitleDropdown && (() => {
                          const q = (event.title || '').toLowerCase().trim();
                          // De-dup by title, keep newest entry per title (carries price/spots/time/desc)
                          const seen = new Set();
                          const recentEvents = [...allEvents]
                            .sort((a, b) => new Date(b.created_at || b.date) - new Date(a.created_at || a.date))
                            .filter(e => {
                              if (!e.title || seen.has(e.title)) return false;
                              seen.add(e.title);
                              return true;
                            })
                            .filter(e => !q || e.title.toLowerCase().includes(q));
                          if (recentEvents.length === 0) return null;
                          return (
                            <div className="absolute z-20 top-full left-0 right-0 mt-1 bg-[#F1EEE7] border rounded-xl shadow-lg max-h-48 overflow-y-auto">
                              {recentEvents.map((src, i) => (
                                <button key={i} className="w-full text-left px-3 py-2 text-sm hover:bg-black/5 transition-colors" onMouseDown={() => selectTitle(index, src)}>{src.title}</button>
                              ))}
                            </div>
                          );
                        })()}
                      </div>
                    </div>
                    <div className="form-field hidden sm:block" style={{width: '170px', flexShrink: 0}}>
                      <select
                        value={event.event_type || "new"}
                        onMouseDown={() => closeAllDropdowns(index, null)}
                        onFocus={() => closeAllDropdowns(index, null)}
                        onChange={(e) => updateParsedEvent(index, "event_type", e.target.value)}
                        className="form-input w-full bg-[#E3DACC] font-medium cursor-pointer text-base sm:text-sm"
                        style={{paddingRight: '36px', backgroundPosition: 'right 14px center'}}
                        data-testid={`event-type-select-${index}`}
                      >
                        <option value="new">подія</option>
                        <option value="regular">регулярна</option>
                      </select>
                    </div>
                    {/* Mobile: type as a segmented control under the full-width title */}
                    <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-[#E3DACC] sm:hidden" role="radiogroup" aria-label="тип події">
                      {[{ v: "new", l: "разова" }, { v: "regular", l: "регулярна" }].map(opt => {
                        const active = (event.event_type || "new") === opt.v;
                        return (
                          <button key={opt.v} type="button" role="radio" aria-checked={active}
                            onClick={() => { closeAllDropdowns(index, null); updateParsedEvent(index, "event_type", opt.v); }}
                            className={`h-11 rounded-md text-base font-medium transition-colors ${active ? 'bg-[#1A1717] text-[#F6F5F1]' : 'text-[#1A1717]'}`}
                            data-testid={`event-type-${opt.v}-${index}`}>
                            {opt.l}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Regular → weekday selector horizontal (replaces date) */}
                  {event.event_type === "regular" && (
                    <div className="form-field">
                      <Label className="text-sm text-secondary">дні тижня</Label>
                      <div className="flex gap-1.5 mt-1">
                        {[{v:0,l:'пн'},{v:1,l:'вт'},{v:2,l:'ср'},{v:3,l:'чт'},{v:4,l:'пт'},{v:5,l:'сб'},{v:6,l:'нд'}].map(day => {
                          const selected = (event.repeat_days || [0]).includes(day.v);
                          return (
                            <button key={day.v}
                              type="button"
                              className={`flex-1 min-h-11 sm:min-h-0 py-2 rounded-lg text-sm font-medium transition-colors ${selected ? 'bg-[#1A1717] text-[#F6F5F1]' : 'bg-[#F1EEE7] hover:bg-black/5'}`}
                              data-testid={`weekday-${day.v}`}
                              onClick={() => {
                                const days = event.repeat_days || [0];
                                const newDays = selected ? days.filter(d => d !== day.v) : [...days, day.v];
                                updateParsedEvent(index, "repeat_days", newDays.length ? newDays : [day.v]);
                              }}>
                              {day.l}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Date + Price + Spots row. For regular series, date = старт серії. */}
                  <div className="grid gap-3 grid-cols-2 sm:grid-cols-3">
                    <div className="form-field col-span-2 sm:col-span-1 order-first sm:order-2">
                      <Label className="text-sm text-secondary">
                        {event.event_type === "regular" ? "початок серії" : "дата"}
                      </Label>
                      <Popover open={event._showCalendar} onOpenChange={(open) => { closeAllDropdowns(index, '_showCalendar'); updateParsedEvent(index, "_showCalendar", open); }}>
                        <PopoverTrigger asChild>
                          <button
                            type="button"
                            className={`form-input w-full text-left cursor-pointer ${event._isRepeat && event.date < formatDateLocal(new Date()) ? 'text-red-500 border-red-300' : ''}`}
                            data-testid={`date-picker-${index}`}
                          >
                            {event.date ? `${new Date(event.date).getDate()} ${UK_MONTHS_NOMINATIVE[new Date(event.date).getMonth()]}` : 'обери дату'}
                          </button>
                        </PopoverTrigger>
                        <PopoverContent className="w-auto p-2" align="start">
                          <GardenDatePicker selected={event.date ? new Date(event.date) : undefined}
                            onSelect={(d) => {
                              if (d) updateParsedEvent(index, "date", formatDateLocal(d));
                              updateParsedEvent(index, "_showCalendar", false);
                            }} />
                        </PopoverContent>
                      </Popover>
                    </div>
                      <div className="form-field relative sm:order-1">
                        <Label className="text-sm text-secondary">ціна (₴)</Label>
                        <div className="relative">
                          <input
                            type="text"
                            inputMode="numeric"
                            value={event.price ?? ""}
                            onFocus={(e) => {
                              if (e.target.value === "0") updateParsedEvent(index, "price", "");
                              closeAllDropdowns(index, '_showPriceDropdown');
                              updateParsedEvent(index, "_showPriceDropdown", true);
                            }}
                            onChange={(e) => {
                              const val = e.target.value.replace(/[^0-9]/g, '');
                              updateParsedEvent(index, "price", val);
                            }}
                            onBlur={() => setTimeout(() => updateParsedEvent(index, "_showPriceDropdown", false), 200)}
                            className="form-input w-full"
                            placeholder="0"
                            data-testid={`price-input-${index}`}
                          />
                          {event._showPriceDropdown && recentPrices.length > 0 && (
                            <div className="absolute z-20 top-full left-0 right-0 mt-1 bg-[#F1EEE7] border rounded-xl shadow-lg max-h-36 overflow-y-auto">
                              {recentPrices.map(p => (
                                <button key={p} className="w-full text-left px-3 py-1.5 text-sm hover:bg-black/5 transition-colors" onMouseDown={() => {
                                  updateParsedEvent(index, "price", String(p));
                                  updateParsedEvent(index, "_showPriceDropdown", false);
                                }}>{p} ₴</button>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                      <div className="form-field relative sm:order-3">
                        <Label className="text-sm text-secondary">місць</Label>
                        <div className="relative">
                          <button
                            type="button"
                            onClick={() => { closeAllDropdowns(index, '_showSpotsDropdown'); updateParsedEvent(index, "_showSpotsDropdown", !event._showSpotsDropdown); }}
                            className="form-input w-full text-left cursor-pointer"
                            data-testid={`spots-picker-${index}`}
                          >
                            {event.spots || 10}
                          </button>
                          {event._showSpotsDropdown && (
                            <div
                              ref={(el) => {
                                if (!el) return;
                                // Scroll the LIST (not the page!) so the selected item
                                // sits in the middle of the visible window. scrollIntoView
                                // would also scroll the page, which is jarring here.
                                const sel = el.querySelector('[data-selected="true"]');
                                if (sel) {
                                  el.scrollTop = sel.offsetTop - el.clientHeight / 2 + sel.offsetHeight / 2;
                                }
                              }}
                              className="absolute z-20 top-full left-0 right-0 mt-1 bg-[#F1EEE7] border rounded-xl shadow-lg max-h-48 overflow-y-auto"
                            >
                              {Array.from({length: 20}, (_, i) => i + 1).map(s => {
                                const selected = String(event.spots) === String(s);
                                return (
                                  <button
                                    key={s}
                                    data-selected={selected}
                                    className={`w-full text-left px-3 py-1.5 text-sm hover:bg-black/5 transition-colors ${selected ? 'bg-black/5 font-medium' : ''}`}
                                    onClick={() => {
                                      updateParsedEvent(index, "spots", String(s));
                                      updateParsedEvent(index, "_showSpotsDropdown", false);
                                    }}
                                  >{s}</button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      </div>
                  </div>

                  <div className="mt-3">
                    <EarlyBirdTiers tiers={event.price_tiers || []} eventDate={event.date} regularPrice={event.price} onChange={(t) => updateParsedEvent(index, "price_tiers", t)} />
                  </div>


                  {/* Time inputs with dropdown */}
                  <div className="grid grid-cols-2 gap-3">
                    <div className="form-field relative">
                      <Label className="text-sm text-secondary">початок</Label>
                      <div className="relative">
                        <input
                          type={isNarrow ? "time" : "text"}
                          value={event.start_time ?? ""}
                          onChange={(e) => {
                            const val = e.target.value;
                            updateParsedEvent(index, "start_time", val);
                            // hide dropdown while typing
                            if (event._showStartDropdown) updateParsedEvent(index, "_showStartDropdown", false);
                          }}
                          onFocus={() => { closeAllDropdowns(index, '_showStartDropdown'); if (!isNarrow) updateParsedEvent(index, "_showStartDropdown", true); }}
                          onBlur={() => setTimeout(() => updateParsedEvent(index, "_showStartDropdown", false), 200)}
                          className="form-input w-full cursor-pointer"
                          placeholder="12:00"
                          data-testid={`start-time-${index}`}
                        />
                        {event._showStartDropdown && (
                          <div
                            ref={(el) => {
                              if (!el) return;
                              const sel = el.querySelector('[data-selected="true"]');
                              if (sel) el.scrollTop = sel.offsetTop - el.clientHeight / 2 + sel.offsetHeight / 2;
                            }}
                            className="absolute z-20 top-full left-0 right-0 mt-1 bg-[#F1EEE7] border rounded-xl shadow-lg max-h-48 overflow-y-auto"
                          >
                            {TIME_OPTIONS.map(t => {
                              const selected = (event.start_time ?? "") === t;
                              return (
                                <button
                                  key={t}
                                  data-selected={selected}
                                  className={`w-full text-left px-3 py-1.5 text-sm hover:bg-black/5 transition-colors tabular-nums ${selected ? 'bg-black/5 font-medium' : ''}`}
                                  onMouseDown={() => {
                                    updateParsedEvent(index, "start_time", t);
                                    updateParsedEvent(index, "_showStartDropdown", false);
                                  }}
                                >{t}</button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </div>
                    <div className="form-field relative">
                      <Label className="text-sm text-secondary">кінець</Label>
                      <div className="relative">
                        <input
                          type={isNarrow ? "time" : "text"}
                          value={event.end_time ?? ""}
                          onChange={(e) => {
                            updateParsedEvent(index, "end_time", e.target.value);
                            if (event._showEndDropdown) updateParsedEvent(index, "_showEndDropdown", false);
                          }}
                          onFocus={() => { closeAllDropdowns(index, '_showEndDropdown'); if (!isNarrow) updateParsedEvent(index, "_showEndDropdown", true); }}
                          onBlur={() => setTimeout(() => updateParsedEvent(index, "_showEndDropdown", false), 200)}
                          className="form-input w-full cursor-pointer"
                          placeholder="14:30"
                          data-testid={`end-time-${index}`}
                        />
                        {event._showEndDropdown && (() => {
                          // Filter end-time options: only times AFTER start_time
                          const start = event.start_time || "00:00";
                          const validOptions = TIME_OPTIONS.filter(t => t > start);
                          const list = validOptions.length ? validOptions : TIME_OPTIONS;
                          return (
                            <div
                              ref={(el) => {
                                if (!el) return;
                                const sel = el.querySelector('[data-selected="true"]');
                                if (sel) el.scrollTop = sel.offsetTop - el.clientHeight / 2 + sel.offsetHeight / 2;
                              }}
                              className="absolute z-20 top-full left-0 right-0 mt-1 bg-[#F1EEE7] border rounded-xl shadow-lg max-h-48 overflow-y-auto"
                            >
                              {list.map(t => {
                                const selected = (event.end_time || "") === t;
                                return (
                                  <button
                                    key={t}
                                    data-selected={selected}
                                    className={`w-full text-left px-3 py-1.5 text-sm hover:bg-black/5 transition-colors tabular-nums ${selected ? 'bg-black/5 font-medium' : ''}`}
                                    onMouseDown={() => {
                                      updateParsedEvent(index, "end_time", t);
                                      updateParsedEvent(index, "_showEndDropdown", false);
                                    }}
                                  >{t}</button>
                                );
                              })}
                            </div>
                          );
                        })()}
                      </div>
                    </div>
                  </div>

                  <div className="form-field">
                    <Label className="text-sm text-secondary">опис</Label>
                    <Textarea
                      value={event.description || ""}
                      onChange={(e) => updateParsedEvent(index, "description", e.target.value)}
                      className="form-input min-h-24 resize-none py-3"
                      placeholder="опис (необовʼязково)"
                    />
                  </div>
                </div>

                <div className="flex gap-3 pt-2">
                  <button
                    className="btn-dark flex-1"
                    onClick={() => handleConfirmEvent(event, index)}
                    disabled={!canConfirmEvent(event)}
                    data-testid={`confirm-event-${index}`}
                  >
                    <Check className="w-4 h-4 mr-2" />
                    створити подію
                  </button>
                </div>
              </div>
              );
            })}

            {parsedEvents.length === 0 && (
              <div className="text-center py-12">
                <p className="text-secondary mb-4">всі події створено!</p>
                <Button onClick={goBack}>повернутися</Button>
              </div>
            )}

            <div className="h-24" />

          </div>
        ) : (
          /* AI input view */
          <div className="max-w-2xl mx-auto space-y-6">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-xl font-bold">заповнити з ШІ</h2>
              <button className="text-sm text-secondary hover:text-primary transition-colors panel-action" onClick={() => { setShowAiInput(false); if (parsedEvents.length === 0) { setParsedEvents([{ title: "", date: formatDateLocal(new Date()), price: 0, spots: 10, description: "", start_time: "12:00", end_time: "14:30", event_type: "new", repeat_days: [0] }]); } }}>← вручну</button>
            </div>
            <EventAiInput onCreate={createVoiceEvent} onComplete={goBack} />
          </div>
        )}
        </div>
      </div>
    </div>
  );
};

// Statistics Page - Mobile with monthly analytics cards

const CASH_STATS_LABELS = { income: "дохід", expense: "витрати", profit: "прибуток" };
const formatCashStat = (value) => value == null ? "—" : `${formatMoney(value)} ₴`;

// Аналітика (Mobile v3)
const MobileStats = ({ stats, loading }) => {
  const monthName = (m) => { const [y, mo] = String(m).split('-').map(Number); return { name: UK_MONTHS_NOMINATIVE[(mo || 1) - 1] || m, year: y }; };
  const nowKey = formatDateLocal(new Date()).slice(0, 7);
  const upToNow = stats.filter(m => String(m.month) <= nowKey);
  const latest = upToNow.length ? upToNow[upToNow.length - 1] : (stats[0] || null);
  const earlier = upToNow.filter(m => m !== latest).reverse();
  const maxRev = Math.max(1, ...stats.map(m => Number(m.income) || 0));
  return (
    <div className="m-ui">
      <div className="animate-fade-in m-page">
        <header className="m-dash-head">
          <div><div className="m-c">по місяцях</div><h1 className="m-d">аналітика</h1></div>
        </header>
        {loading ? <p className="m-c" style={{ padding: '32px 6px' }}>завантажую…</p> : !latest ? <p className="m-c" style={{ padding: '32px 6px' }}>поки немає даних</p> : (
          <>
            <div className="m-hero m-stat-hero" style={{ cursor: 'default' }}>
              <div className="m-hero-top">
                <span className="m-hero-chip">{monthName(latest.month).name} {monthName(latest.month).year}</span>
                {(latest.badges?.includes('perfect') || latest.badges?.includes('excellent')) && <span className="m-hero-sub">{latest.badges.includes('perfect') ? 'усі дедлайни вчасно' : 'дедлайни 90%+'}</span>}
              </div>
              <div className="m-hero-big" style={{ marginTop: 18, fontSize: 40, lineHeight: '44px' }}>{formatCashStat(latest.income)}</div>
              <div className="m-hero-sub" style={{ marginTop: 4 }}>дохід</div>
              <div className="m-stat-trio">
                {["expense", "profit"].map(key => <div key={key}><span>{formatCashStat(latest[key])}</span><small>{CASH_STATS_LABELS[key]}</small></div>)}
              </div>
              <div className="m-stat-trio">
                <div><span>{latest.events_count ?? 0}</span><small>подій</small></div>
                <div><span>{latest.deadlines_percent || 100}%</span><small>дедлайни</small></div>
                <div><span className={(latest.cancelled_percent || 0) > 0 ? 'm-hero-zero' : ''}>{latest.cancelled_percent || 0}%</span><small>скасовано</small></div>
              </div>
            </div>

            {stats.length > 1 && (
              <>
                <div className="m-sec-head"><h2 className="m-sec">дохід</h2><span className="m-c">{stats.length} міс.</span></div>
                <div className="m-stat-bars" aria-label="дохід по місяцях">
                  {stats.map(m => {
                    const h = Math.max(6, Math.round(((Number(m.income) || 0) / maxRev) * 120));
                    const isLast = m === latest;
                    return (
                      <div key={m.month} className="m-stat-bar">
                        <span className="m-stat-bar-val">{m.income == null ? "—" : `${Math.round(Number(m.income) / 1000)}k`}</span>
                        <i style={{ height: h }} className={isLast ? 'is-on' : ''} />
                        <span className="m-stat-bar-lbl">{UK_MONTHS_SHORT[(Number(String(m.month).split('-')[1]) || 1) - 1]}</span>
                      </div>
                    );
                  })}
                </div>
              </>
            )}

            {earlier.length > 0 && (
              <>
                <div className="m-sec-head"><h2 className="m-sec">попередні місяці</h2></div>
                <div className="m-list">
                  {earlier.map(m => (
                    <div key={m.month} className="m-row">
                      <span style={{ flex: 1, minWidth: 0 }}>
                        <span className="m-b" style={{ display: 'block' }}>{monthName(m.month).name} {monthName(m.month).year}</span>
                        <span className="m-c">{m.events_count ?? 0} {pluralUa(m.events_count ?? 0, 'подія', 'події', 'подій')} · дедлайни {m.deadlines_percent || 100}% · скасовано <span className={(m.cancelled_percent || 0) > 0 ? 'm-red' : ''}>{m.cancelled_percent || 0}%</span></span>
                      </span>
                      <span className="m-set-num" style={{ fontWeight: 700 }}>{formatCashStat(m.income)}</span>
                    </div>
                  ))}
                </div>
              </>
            )}
          </>
        )}
      </div>
      <BottomNav />
    </div>
  );
};

const StatsPage = () => {
  const { events } = useApp();
  const [stats, setStats] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api.getStatistics().then(r => {
      const real = r.data
        .map(s => ({ ...s, deadlines_percent: 100 - s.missed_deadlines_percent }))
        .sort((a, b) => String(a.month).localeCompare(String(b.month)));
      setStats(real);
      setLoading(false);
    }).catch(() => setLoading(false));
  }, []);

  const isMobileLayout = useIsMobileLayout();
  if (isMobileLayout) return <MobileStats stats={stats} loading={loading} />;

  return (
    <div className="animate-fade-in">
      <DesktopScreenHeader title="аналітика" />

      <div className="page-content pt-4 space-y-4">
        {loading ? <p className="text-center py-12 text-secondary text-sm">завантажую...</p> : (
          <>
            {stats.map((month) => (
              <div key={month.month} className="analytics-card work-panel panel-sand">
                <div className="analytics-card-header">
                  <span className="analytics-card-month">{formatMonthShort(month.month)}</span>
                  {month.badges?.includes("perfect") && <span className="badge badge-perfect"><Award className="w-4 h-4 mr-1" />100%</span>}
                  {month.badges?.includes("excellent") && <span className="badge badge-excellent"><Star className="w-4 h-4 mr-1" />90%+</span>}
                </div>
                <div className="analytics-card-grid">
                  <div className="analytics-metric">
                    <p className="analytics-metric-value">{month.events_count}</p>
                    <p className="analytics-metric-label">подій</p>
                  </div>
                  <div className="analytics-metric">
                    <p className="analytics-metric-value">{month.planned_revenue?.toLocaleString()} ₴</p>
                    <p className="analytics-metric-label">плановий дохід</p>
                  </div>
                  {Object.entries(CASH_STATS_LABELS).map(([key, label]) => (
                    <div key={key} className="analytics-metric">
                      <p className="analytics-metric-value">{formatCashStat(month[key])}</p>
                      <p className="analytics-metric-label">{label}</p>
                    </div>
                  ))}
                  <div className="analytics-metric">
                    <p className="analytics-metric-value">{month.deadlines_percent || 100}%</p>
                    <p className="analytics-metric-label">дедлайни</p>
                  </div>
                  <div className="analytics-metric">
                    <p className="analytics-metric-value">{month.cancelled_percent || 0}%</p>
                    <p className="analytics-metric-label">скасовано</p>
                  </div>
                </div>
              </div>
            ))}
          </>
        )}
      </div>

      <BottomNav />
    </div>
  );
};

// Altegio Sync Section Component
const AltegioSyncSection = () => {
  const { refreshEvents } = useApp();
  const [events, setEvents] = useState(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);

  const loadEvents = async () => {
    setLoading(true);
    try {
      const { data } = await api.getAltegioEvents();
      setEvents(data.events);
    } catch {
      setEvents(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { loadEvents(); }, []);

  const sync = async () => {
    setSyncing(true);
    try {
      const { data } = await api.syncFromAltegio();
      toast.success(data.message || "синхронізовано");
      refreshEvents();
      await loadEvents();
    } catch {
      toast.error("не вдалося синхронізувати події");
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div className="settings-detail">
      <div className="settings-row">
        <h3>події в Altegio</h3>
        <button type="button" className="btn-subtle" onClick={sync} disabled={syncing || loading}>
          {syncing ? "оновлюю…" : "оновити події"}
        </button>
      </div>
      {loading ? <p role="status">завантажую події…</p> : events === null
        ? <p role="status">не вдалося отримати події з Altegio</p>
        : events.length === 0 ? <p>немає подій</p> : events.slice(0, 5).map(event => (
          <div key={event.id} className="settings-row">
            <div>
              <h4>{event.comment || event.title || event.service?.title}</h4>
              <p>{formatDateUkrainian(event.date)} · {event.capacity} місць</p>
            </div>
            <span>{event.records_count}/{event.capacity}</span>
          </div>
        ))}
    </div>
  );
};

const TelegramSettingsSection = ({ mui = false }) => {
  const [currentUser, setCurrentUser] = useState(getActorUser());
  const [status, setStatus] = useState(null);
  const [linkData, setLinkData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [previewKind, setPreviewKind] = useState("today");
  const [previewData, setPreviewData] = useState(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [prefsSaving, setPrefsSaving] = useState(false);

  const loadStatus = useCallback(async (userId = currentUser) => {
    if (!userId) {
      setStatus(null);
      return;
    }
    setLoading(true);
    try {
      const res = await api.getTelegramStatus(userId);
      setStatus(res.data);
    } catch {
      toast.error("не вдалося отримати статус Telegram");
    } finally {
      setLoading(false);
    }
  }, [currentUser]);

  useEffect(() => {
    loadStatus(currentUser);
  }, [currentUser, loadStatus]);

  useEffect(() => {
    if (!linkData?.expires_at) {
      setSecondsLeft(0);
      return;
    }
    const tick = () => {
      const left = Math.max(0, Math.floor((new Date(linkData.expires_at).getTime() - Date.now()) / 1000));
      setSecondsLeft(left);
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [linkData]);

  const handleUserChange = (userId) => {
    setCurrentUser(userId);
    setLinkData(null);
    setPreviewData(null);
    if (demoMode) {
      demoActor = userId ? normalizeAssignee(userId, "") : "";
      return;
    }
    try {
      if (userId) localStorage.setItem(ACTOR_USER_STORAGE_KEY, userId);
      else localStorage.removeItem(ACTOR_USER_STORAGE_KEY);
    } catch {}
  };

  const handleCreateCode = async () => {
    if (!currentUser) {
      toast.info("спершу обери себе");
      return;
    }
    try {
      const res = await api.createTelegramLinkCode(currentUser);
      setLinkData(res.data);
      toast.success("код створено");
    } catch {
      toast.error("не вдалося створити код");
    }
  };

  const handleToggleMute = async () => {
    if (!currentUser || !status) return;
    try {
      const res = status.muted ? await api.unmuteTelegram(currentUser) : await api.muteTelegram(currentUser);
      setStatus(res.data);
      toast.success(status.muted ? "сповіщення увімкнено" : "сповіщення вимкнено");
    } catch {
      toast.error("не вдалося змінити статус");
    }
  };

  const handleUnlink = async () => {
    if (!currentUser || !status?.linked) return;
    try {
      const res = await api.unlinkTelegram(currentUser);
      setStatus(res.data);
      setLinkData(null);
      setPreviewData(null);
      toast.success("Telegram відвʼязано");
    } catch {
      toast.error("не вдалося відвʼязати Telegram");
    }
  };

  const handleLoadPreview = async (kind = previewKind) => {
    if (!currentUser) {
      toast.info("спершу обери себе");
      return;
    }
    setPreviewKind(kind);
    setPreviewLoading(true);
    try {
      const res = await api.getTelegramPreview(kind, currentUser);
      setPreviewData(res.data);
    } catch {
      toast.error("не вдалося зібрати preview");
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleUpdatePreferences = async (patch) => {
    if (!currentUser) return;
    setPrefsSaving(true);
    try {
      const res = await api.updateTelegramPreferences(currentUser, patch);
      setStatus(res.data);
      toast.success("налаштування збережено");
    } catch {
      toast.error("не вдалося зберегти налаштування");
    } finally {
      setPrefsSaving(false);
    }
  };

  const botUsername = linkData?.bot_username || status?.bot_username;
  const botUrl = botUsername ? `https://t.me/${botUsername.replace("@", "")}` : "";
  const codeText = linkData?.code || "";
  const statusText = !currentUser
    ? "обери себе"
    : loading
      ? "перевіряю..."
      : status?.linked
        ? `привʼязано${status.telegram_username ? ` як @${status.telegram_username}` : ""}${status.muted ? " · mute" : ""}`
        : currentUser === "fairy" ? "надішли код боту з @lebedianska" : "не привʼязано";
  const preview = previewData?.previews?.[0];
  const previewMessage = preview?.message ? preview.message.replace(/<[^>]+>/g, "") : "";

  if (mui) {
    const linked = !!status?.linked;
    const userLabel = TEAM_USER_OPTIONS.find(u => u.id === currentUser)?.label;
    const timerText = secondsLeft > 0 ? `діє ще ${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, "0")}` : "код протерміновано";
    const STYLE_LABELS = { balanced: "balanced", serious: "serious", haha: "хі-ханьки" };
    return (
      <section className="m-set-section settings-telegram">
        <h3 className="m-sec">сповіщення в Telegram</h3>
        <div className="m-list m-set-list">
          <div className="m-row">
            <span className={`m-dot${linked && !status?.muted ? "" : " m-dot--idle"}`} aria-hidden="true" />
            <span className="m-set-main">
              <span className="m-b m-ellipsis">{statusText}</span>
            </span>
          </div>
          <label className="m-row m-task-row">
            <span className="m-b m-task-row-label">хто я</span>
            <span className="m-c m-task-row-value m-ellipsis">{userLabel || "обери"}</span>
            <ChevronRight className="m-task-chev" strokeWidth={1.6} />
            <select className="m-task-row-select" value={currentUser} onChange={(e) => handleUserChange(e.target.value)} aria-label="хто я">
              <option value="">хто я</option>
              {TEAM_USER_OPTIONS.map(user => <option key={user.id} value={user.id}>{user.label}</option>)}
            </select>
          </label>
          {currentUser && status && (
            <>
              <label className="m-row m-task-row">
                <span className="m-b m-task-row-label">ранковий пінг</span>
                <span className="m-c m-task-row-value">{String(status.morning_hour || 9).padStart(2, "0")}:00</span>
                <ChevronRight className="m-task-chev" strokeWidth={1.6} />
                <select className="m-task-row-select" value={status.morning_hour || 9} disabled={prefsSaving} aria-label="ранковий пінг"
                  onChange={(e) => handleUpdatePreferences({ morning_hour: Number(e.target.value) })}>
                  {[7, 8, 9, 10, 11].map(hour => <option key={hour} value={hour}>{String(hour).padStart(2, "0")}:00</option>)}
                </select>
              </label>
              <label className="m-row m-task-row">
                <span className="m-b m-task-row-label">стиль</span>
                <span className="m-c m-task-row-value">{STYLE_LABELS[status.communication_style || "balanced"] || status.communication_style}</span>
                <ChevronRight className="m-task-chev" strokeWidth={1.6} />
                <select className="m-task-row-select" value={status.communication_style || "balanced"} disabled={prefsSaving} aria-label="стиль"
                  onChange={(e) => handleUpdatePreferences({ communication_style: e.target.value })}>
                  <option value="balanced">balanced</option>
                  <option value="serious">serious</option>
                  <option value="haha">хі-ханьки</option>
                </select>
              </label>
            </>
          )}
        </div>
        {currentUser && status && (
          <p className="m-c m-set-note">другий пінг: {String(status.second_ping_hour || 14).padStart(2, "0")}:00, тільки без реакції</p>
        )}

        <div className="m-set-actions">
          <button type="button" className="m-ghost" onClick={handleCreateCode} disabled={!currentUser}>{linked ? "новий код" : "отримати код"}</button>
          {linked && <button type="button" className="m-ghost" onClick={handleToggleMute}>{status?.muted ? "увімкнути" : "mute"}</button>}
          {linked && <button type="button" className="m-txt m-txt--danger" onClick={handleUnlink}>відвʼязати</button>}
        </div>

        {linkData?.code && (
          <div className="m-set-code">
            {botUrl && (
              <img alt="Telegram QR" src={`https://api.qrserver.com/v1/create-qr-code/?size=176x176&data=${encodeURIComponent(botUrl)}`} />
            )}
            <div className="m-set-main">
              <span className="m-c">надішли боту код</span>
              <span className="m-set-code-value m-ellipsis">{codeText}</span>
              <span className="m-c">{timerText}</span>
              {botUrl && <a className="m-txt m-set-link" href={botUrl} target="_blank" rel="noreferrer">відкрити бота</a>}
            </div>
          </div>
        )}

        <div className="m-sec-head">
          <h3 className="m-sec">перегляд без відправки</h3>
        </div>
        <div className="m-chips m-set-chips">
          {[
            ["today", "сьогодні"],
            ["morning", "ранок"],
            ["second-ping", "другий"],
          ].map(([kind, label]) => (
            <button key={kind} type="button" className="m-ghost" aria-pressed={previewKind === kind && !!previewData}
              onClick={() => handleLoadPreview(kind)} disabled={!currentUser || previewLoading}>{label}</button>
          ))}
          <button type="button" className="m-ghost m-ghost--icon" onClick={() => handleLoadPreview(previewKind)} disabled={!currentUser || previewLoading} aria-label="оновити перегляд">
            <RefreshCw className={`w-[18px] h-[18px] ${previewLoading ? "animate-spin" : ""}`} strokeWidth={1.5} />
          </button>
        </div>
        {preview && (
          <>
            <p className="m-c m-set-note">
              {preview.would_send ? "надішле" : "не надішле"}
              {preview.muted ? " · mute" : ""}
              {!preview.linked ? " · не привʼязано" : ""}
            </p>
            <div className="m-set-preview">{previewMessage || "повідомлення немає"}</div>
          </>
        )}
      </section>
    );
  }

  return (
    <div className="space-y-2">
      <div className="reminder-item !py-2">
        <div className="flex items-center gap-3 min-w-0">
          <div className="task-icon"><MessageCircle className="w-4 h-4" /></div>
          <div className="min-w-0">
            <p className="font-medium text-sm">Telegram</p>
            <p className="text-xs text-secondary truncate">{statusText}</p>
          </div>
        </div>
        <select
          aria-label="хто я"
          value={currentUser}
          onChange={(e) => handleUserChange(e.target.value)}
          className="h-8 rounded-full bg-[#F1EEE7] border border-black/10 px-2 text-xs"
        >
          <option value="">хто я</option>
          {TEAM_USER_OPTIONS.map(user => <option key={user.id} value={user.id}>{user.label}</option>)}
        </select>
      </div>

      <div className="grid grid-cols-3 gap-1.5">
        <button className="btn-dark h-9 !px-2 text-[11px] whitespace-nowrap" onClick={handleCreateCode} disabled={!currentUser}>
          {status?.linked ? "новий код" : "код TG"}
        </button>
        <button className="btn-subtle h-9 !px-2 text-[11px] whitespace-nowrap" onClick={handleToggleMute} disabled={!currentUser || !status?.linked}>
          {status?.muted ? "увімкнути" : "mute"}
        </button>
        <button className="btn-subtle h-9 !px-2 text-[11px] whitespace-nowrap" onClick={handleUnlink} disabled={!currentUser || !status?.linked}>
          відвʼязати
        </button>
      </div>

      {currentUser && status && (
        <div className="grid grid-cols-2 gap-1.5 settings-telegram-row">
          <label className="text-[11px] text-secondary space-y-1">
            <span>ранковий пінг</span>
            <select
              value={status.morning_hour || 9}
              onChange={(e) => handleUpdatePreferences({ morning_hour: Number(e.target.value) })}
              disabled={prefsSaving}
              className="w-full h-8 rounded-full bg-[#F1EEE7] border border-black/10 px-2 text-xs text-primary"
            >
              {[7, 8, 9, 10, 11].map(hour => <option key={hour} value={hour}>{String(hour).padStart(2, "0")}:00</option>)}
            </select>
          </label>
          <label className="text-[11px] text-secondary space-y-1">
            <span>стиль</span>
            <select
              value={status.communication_style || "balanced"}
              onChange={(e) => handleUpdatePreferences({ communication_style: e.target.value })}
              disabled={prefsSaving}
              className="w-full h-8 rounded-full bg-[#F1EEE7] border border-black/10 px-2 text-xs text-primary"
            >
              <option value="balanced">balanced</option>
              <option value="serious">serious</option>
              <option value="haha">хі-ханьки</option>
            </select>
          </label>
          <p className="col-span-2 text-[11px] text-secondary">
            другий пінг: {String(status.second_ping_hour || 14).padStart(2, "0")}:00, тільки без реакції
          </p>
        </div>
      )}

      {linkData?.code && (
        <div className="settings-telegram-row flex gap-3 items-center">
          {botUrl && (
            <img
              className="w-20 h-20 rounded-lg bg-[#F1EEE7] p-1"
              alt="Telegram QR"
              src={`https://api.qrserver.com/v1/create-qr-code/?size=160x160&data=${encodeURIComponent(botUrl)}`}
            />
          )}
          <div className="min-w-0">
            <p className="text-xs text-secondary mb-1">надішли боту код</p>
            <p className="font-mono text-sm font-semibold tracking-[0.18em] truncate">{codeText}</p>
            <p className="text-xs text-secondary mt-1">{secondsLeft > 0 ? `діє ще ${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, "0")}` : "код протерміновано"}</p>
            {botUrl && <a className="text-xs underline mt-1 inline-block" href={botUrl} target="_blank" rel="noreferrer">відкрити бота</a>}
          </div>
        </div>
      )}

      <div className="settings-telegram-row space-y-2">
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs font-medium">перегляд без відправки</p>
          <button
            className="btn-subtle h-7 !px-2 text-[11px]"
            onClick={() => handleLoadPreview(previewKind)}
            disabled={!currentUser || previewLoading}
            title="оновити перегляд"
            aria-label="оновити перегляд"
          >
            <RefreshCw className={`w-3 h-3 ${previewLoading ? "animate-spin" : ""}`} />
          </button>
        </div>
        <div className="grid grid-cols-3 gap-1.5">
          {[
            ["today", "сьогодні"],
            ["morning", "ранок"],
            ["second-ping", "другий"],
          ].map(([kind, label]) => (
            <button
              key={kind}
              className={`${previewKind === kind ? "btn-dark" : "btn-subtle"} h-8 !px-2 text-[11px] whitespace-nowrap`}
              onClick={() => handleLoadPreview(kind)}
              disabled={!currentUser || previewLoading}
            >
              {label}
            </button>
          ))}
        </div>
        {preview && (
          <div className="space-y-2">
            <p className="text-xs text-secondary">
              {preview.would_send ? "надішле" : "не надішле"}
              {preview.muted ? " · mute" : ""}
              {!preview.linked ? " · не привʼязано" : ""}
            </p>
            <div className="max-h-44 overflow-auto settings-telegram-row leading-relaxed whitespace-pre-wrap">
              {previewMessage || "повідомлення немає"}
            </div>
          </div>
        )}
      </div>

    </div>
  );
};

// Settings Page with edit capability

// Календар (Mobile v3) — місяць + події обраного дня
const MobileCalendar = () => {
  const { events } = useApp();
  const navigate = useNavigate();
  const todayStr = formatDateLocal(new Date());
  const [month, setMonth] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); });
  const [selected, setSelected] = useState(todayStr);
  const y = month.getFullYear(), mo = month.getMonth();
  const key = (d) => `${y}-${String(mo + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const live = useMemo(() => events.filter(e => !e.cancelled && !e.archived && e.date), [events]);
  const byDay = useMemo(() => { const m = {}; live.forEach(e => { const k = String(e.date).slice(0, 10); (m[k] = m[k] || []).push(e); }); return m; }, [live]);
  const lead = (new Date(y, mo, 1).getDay() + 6) % 7;
  const days = new Date(y, mo + 1, 0).getDate();
  const cells = [...Array(lead).fill(null), ...Array.from({ length: days }, (_, i) => i + 1)];
  const shift = (n) => { const d = new Date(y, mo + n, 1); setMonth(d); setSelected(formatDateLocal(d.getMonth() === new Date().getMonth() && d.getFullYear() === new Date().getFullYear() ? new Date() : d)); };
  const dayEvents = (byDay[selected] || []).slice().sort((a, b) => String(a.start_time || '').localeCompare(String(b.start_time || '')));
  const monthCount = Object.keys(byDay).filter(k => k.startsWith(`${y}-${String(mo + 1).padStart(2, '0')}`)).reduce((n, k) => n + byDay[k].length, 0);
  const sd = new Date(`${selected}T00:00:00`);
  const selLabel = selected === todayStr ? 'сьогодні' : `${sd.getDate()} ${UK_MONTHS[sd.getMonth()]}`;
  return (
    <div className="m-ui">
      <div className="animate-fade-in m-page">
        <header className="m-ev-head">
          <div><div className="m-c">{UK_MONTHS_NOMINATIVE[mo]} {y} · {monthCount} {pluralUa(monthCount, 'подія', 'події', 'подій')}</div><h1 className="m-d">календар</h1></div>
          <div className="m-ev-head-actions">
            <button type="button" className="m-ico" aria-label="попередній місяць" onClick={() => shift(-1)}><ChevronLeft strokeWidth={2} /></button>
            <button type="button" className="m-ico" aria-label="наступний місяць" onClick={() => shift(1)}><ChevronRight strokeWidth={2} /></button>
          </div>
        </header>
        <div className="m-ct-cal m-cal-grid" role="grid" aria-label="місяць">
          {['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'нд'].map(w => <span key={w} className="m-c m-ct-wd">{w}</span>)}
          {cells.map((d, i) => d === null ? <span key={`e${i}`} /> : (
            <button key={d} type="button" className={`m-ev-day m-ct-day${key(d) < todayStr ? ' m-ct-past' : ''}`} aria-pressed={key(d) === selected} aria-label={`${d} ${UK_MONTHS[mo]}${byDay[key(d)] ? `, ${byDay[key(d)].length} ${pluralUa(byDay[key(d)].length, 'подія', 'події', 'подій')}` : ''}`} onClick={() => setSelected(key(d))}>
              <span className={`m-ev-day-num${key(d) === todayStr ? ' is-today' : ''}${key(d) === selected ? ' is-selected' : ''}`}>{d}</span>
              <span className={`m-ev-day-dot${byDay[key(d)] ? ' is-on' : ''}`} />
            </button>
          ))}
        </div>
        <div className="m-sec-head"><h2 className="m-sec">{selLabel}</h2><span className="m-c">{dayEvents.length ? `${dayEvents.length} ${pluralUa(dayEvents.length, 'подія', 'події', 'подій')}` : ''}</span></div>
        {dayEvents.length ? (
          <div className="m-list">
            {dayEvents.map(e => {
              const booked = getBookedCount(e); const spots = Number(e.spots) || 0; const hasB = e.altegio_booked_count != null;
              return (
                <button key={e.id} type="button" className="m-row" onClick={() => navigate(`/event/${e.id}/view`)}>
                  <span className="m-cal-time">{e.start_time || '—'}</span>
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <span className="m-b m-ellipsis" style={{ display: 'block' }}>{e.title}</span>
                    <span className="m-c">{[e.end_time ? `до ${e.end_time}` : null, e.price ? `${e.price} ₴` : null].filter(Boolean).join(' · ')}</span>
                  </span>
                  <span className="m-set-num" style={{ fontWeight: 700 }}>{hasB ? <><span className={booked === 0 ? 'm-red' : ''}>{booked}</span><span className="m-faint">/{spots}</span></> : <span className="m-faint">—/{spots}</span>}</span>
                </button>
              );
            })}
          </div>
        ) : <p className="m-c" style={{ padding: '4px 6px' }}>цього дня подій немає</p>}
      </div>
      <BottomNav />
    </div>
  );
};

// ==================== CALENDAR PAGE (/cal) ====================
const CalendarFullPage = () => {
  const { events } = useApp();
  const [currentMonth, setCurrentMonth] = useState(new Date());
  const isMobileLayout = useIsMobileLayout();
  if (isMobileLayout) return <MobileCalendar />;

  return (
    <>
      <DesktopScreenHeader title="календар" />
    <div style={{ background: '#0A0A0A', minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '40px' }}>
      <div style={{ maxWidth: 420, width: '100%' }}>
        <Calendar mode="single" locale={uk} weekStartsOn={1} month={currentMonth} onMonthChange={setCurrentMonth} className="w-full calendar-dark"
          classNames={{ month: "space-y-1 w-full", caption: "flex justify-center items-center py-2", caption_label: "text-base font-medium text-[#F6F5F1]", row: "flex w-full", head_row: "flex w-full", head_cell: "text-gray-500 text-xs font-normal w-full text-center", table: "w-full border-collapse", cell: "text-center p-0", day: "w-full h-10 text-sm text-[#F6F5F1] hover:bg-[#F1EEE7]/10 rounded-lg transition-colors", nav_button: "w-8 h-8 bg-transparent hover:bg-[#F1EEE7]/10 rounded-full flex items-center justify-center text-[#F6F5F1]", day_selected: "bg-[#F1EEE7]/20" }}
          modifiersClassNames={{ today: "calendar-today-hidden" }}
          components={{ DayContent: ({ date }) => {
            const checkDate = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
            const hasEvent = events.some(e => !e.cancelled && e.date.startsWith(checkDate));
            return <div className="flex flex-col items-center"><span>{date.getDate()}</span>{hasEvent && <span className="w-1 h-1 rounded-full bg-[#F1EEE7] mt-0.5" />}</div>;
          }}}
        />
      </div>
    </div>
    </>
  );
};

// ==================== CONTENT PAGE ====================
const ContentPlanRow = ({ title, detail, date, done, onOpen, onToggle, testId, toggleId }) => {
  const label = <>
    <span className="dsk-task-title">{title}</span>
    {detail && <span className="dsk-task-sub">{detail}</span>}
  </>;
  return (
    <div className={`dsk-task plan-row${done ? " is-done" : ""}`} data-testid={testId}
      onClick={onOpen ? event => { if (!event.target.closest("button")) onOpen(); } : undefined}>
      <button type="button" className={`dsk-chk${done ? " is-done" : ""}`}
        role="checkbox" aria-checked={Boolean(done)} aria-label={`${done ? "повернути" : "позначити виконаним"}: ${title}`}
        onClick={onToggle} data-testid={toggleId}>
        {done && <Check aria-hidden="true" strokeWidth={3} />}
      </button>
      {onOpen ? <button type="button" className="dsk-task-main" onClick={onOpen}>{label}</button>
        : <div className="dsk-task-main">{label}</div>}
      <time className="dsk-task-when" dateTime={date}>{formatShortDateUk(date)}</time>
    </div>
  );
};

const ContentPage = () => {
  const { events, smmTasksDefinition, refreshEvents } = useApp();
  const navigate = useNavigate();
  const [posts, setPosts] = useState([]);
  const [currentMonth, setCurrentMonth] = useState(new Date());
  const [editingPost, setEditingPost] = useState(null);
  const [showPostDialog, setShowPostDialog] = useState(false);
  const [newPost, setNewPost] = useState({ title: '', date: formatDateLocal(new Date()), notes: '', post_type: 'info' });
  const [showNewPostDialog, setShowNewPostDialog] = useState(false);
  const [showNewPostCalendar, setShowNewPostCalendar] = useState(false);
  const [showEditPostCalendar, setShowEditPostCalendar] = useState(false);
  // Story creation
  const [newStory, setNewStory] = useState({ title: '', date: formatDateLocal(new Date()), notes: '' });
  const [showNewStoryDialog, setShowNewStoryDialog] = useState(false);
  const [showNewStoryCalendar, setShowNewStoryCalendar] = useState(false);
  // Task date editing
  const [editingTask, setEditingTask] = useState(null);
  const [showTaskEditDialog, setShowTaskEditDialog] = useState(false);
  const [showTaskEditCalendar, setShowTaskEditCalendar] = useState(false);
  // Month selector
  const [showMonthPicker, setShowMonthPicker] = useState(false);
  // Completed accordion
  const [completedAnnouncementsOpen, setCompletedAnnouncementsOpen] = useState(false);
  const [completedStoriesOpen, setCompletedStoriesOpen] = useState(false);
  const [completedPostsOpen, setCompletedPostsOpen] = useState(false);
  // Calendar legend filters
  const [showCalAnnouncements, setShowCalAnnouncements] = useState(true);
  const isMobile = useIsMobileLayout();
  // На мобайлі календар і список — одне ціле, тож сторіс видно одразу
  const [showCalStories, setShowCalStories] = useState(() => window.innerWidth < 1024);
  const [mCompletedOpen, setMCompletedOpen] = useState(false);
  const [showCalInfoPosts, setShowCalInfoPosts] = useState(true);
  const [showCalMemes, setShowCalMemes] = useState(true);

  const today = useMemo(() => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; }, []);
  const todayStr = formatDateLocal(today);

  // Story-related SMM task IDs
  const STORY_TASK_IDS = new Set([
    'smm_storytelling_prep', 'smm_storytelling', 'smm_master_story',
    'smm_storytelling_60', 'smm_remind_story', 'smm_post_stories', 'smm_past_events_50', 'smm_past_events_80'
  ]);

  // ESC to close
  useEffect(() => {
    const h = (e) => { if (window.innerWidth < 1024 && e.key === 'Escape' && !anyOverlayOpen()) navigate('/'); };
    document.addEventListener('keydown', h);
    return () => document.removeEventListener('keydown', h);
  }, [navigate]);

  useEffect(() => {
    axios.get(`${API}/posts`).then(r => setPosts(r.data)).catch(() => {});
  }, []);

  const refreshPosts = () => axios.get(`${API}/posts`).then(r => setPosts(r.data));

  // Announcement tasks from events (is_announcement flag) — grouped by event
  const announcements = useMemo(() => {
    const smmMap = {};
    smmTasksDefinition.forEach(t => { smmMap[t.id] = t; });
    const eventGroups = {};
    events.forEach(event => {
      if (event.cancelled || event.archived) return;
      const tasks = [];
      let earliestDate = null;
      Object.entries(event.smm_tasks || {}).forEach(([taskId, taskDate]) => {
        const taskInfo = smmMap[taskId];
        if (!taskInfo || !taskInfo.is_announcement) return;
        tasks.push({ task_id: taskId, task_name: taskInfo.name, date: taskDate, completed: !!(event.completed_smm_tasks || {})[taskId] });
        if (!earliestDate || taskDate < earliestDate) earliestDate = taskDate;
      });
      if (tasks.length > 0) {
        const allCompleted = tasks.every(t => t.completed);
        eventGroups[event.id] = { id: event.id, event_id: event.id, event_title: event.title, date: earliestDate, type: 'announcement', tasks, completed: allCompleted };
      }
    });
    return Object.values(eventGroups).sort((a, b) => new Date(a.date) - new Date(b.date));
  }, [events, smmTasksDefinition]);

  // Story tasks from events — individual tasks
  const stories = useMemo(() => {
    const items = [];
    const smmMap = {};
    smmTasksDefinition.forEach(t => { smmMap[t.id] = t; });
    events.forEach(event => {
      if (event.cancelled || event.archived) return;
      Object.entries(event.smm_tasks || {}).forEach(([taskId, taskDate]) => {
        const taskInfo = smmMap[taskId];
        if (!taskInfo || !STORY_TASK_IDS.has(taskId) || taskInfo.is_announcement) return;
        items.push({ id: `${event.id}-${taskId}`, event_id: event.id, task_id: taskId, task_name: taskInfo.name, event_title: event.title, date: taskDate, type: 'story', completed: !!(event.completed_smm_tasks || {})[taskId] });
      });
    });
    items.sort((a, b) => new Date(a.date) - new Date(b.date));
    return items;
  }, [events, smmTasksDefinition]);

  // Info-posts (user-created)
  const infoPosts = useMemo(() => [...posts].sort((a, b) => new Date(a.date) - new Date(b.date)), [posts]);

  // Calendar dots: only announcements & info-posts (NO stories)
  const announcementDates = useMemo(() => new Set(announcements.map(a => a.date)), [announcements]);
  const storyDates = useMemo(() => new Set(stories.map(s => s.date)), [stories]);
  const postDates = useMemo(() => {
    const map = { info: new Set(), meme: new Set() };
    posts.forEach(p => { const t = p.post_type || 'info'; if (map[t]) map[t].add(p.date); });
    return map;
  }, [posts]);

  const handleCreatePost = async () => {
    if (!newPost.title.trim()) return;
    try {
      await axios.post(`${API}/posts`, newPost);
      toast.success('створено!'); refreshPosts(); setShowNewPostDialog(false); setNewPost({ title: '', date: formatDateLocal(new Date()), notes: '', post_type: 'info' });
    } catch { toast.error('помилка'); }
  };

  const handleSavePost = async () => {
    if (!editingPost) return;
    try {
      await axios.patch(`${API}/posts/${editingPost.id}`, { title: editingPost.title, date: editingPost.date, notes: editingPost.notes, post_type: editingPost.post_type });
      toast.success('збережено!'); refreshPosts(); setShowPostDialog(false);
    } catch { toast.error('помилка'); }
  };

  const handleDeletePost = async () => {
    if (!editingPost) return;
    try {
      await axios.delete(`${API}/posts/${editingPost.id}`);
      toast.success('видалено!'); refreshPosts(); setShowPostDialog(false);
    } catch { toast.error('помилка'); }
  };

  const handleEventClick = (eventId) => navigate(`/event/${eventId}/view`);

  // Toggle completion for announcement/story (all SMM tasks for that event group)
  const handleToggleSmmCompletion = async (eventId, taskIds, currentlyCompleted) => {
    try {
      for (const taskId of (Array.isArray(taskIds) ? taskIds : [taskIds])) {
        await axios.post(`${API}/tasks/smm/complete`, { event_id: eventId, task_id: taskId, completed: !currentlyCompleted });
      }
      refreshEvents();
    } catch { toast.error('помилка'); }
  };

  // Toggle completion for user-created post
  const handleTogglePostCompletion = async (postId, currentlyCompleted) => {
    try {
      await axios.patch(`${API}/posts/${postId}`, { completed: !currentlyCompleted });
      refreshPosts();
    } catch { toast.error('помилка'); }
  };

  // Delete a post inline
  const handleDeletePostInline = async (postId, e) => {
    e.stopPropagation();
    try {
      await axios.delete(`${API}/posts/${postId}`);
      toast.success('видалено!');
      refreshPosts();
    } catch { toast.error('помилка'); }
  };

  // Create a standalone story post
  const handleCreateStory = async () => {
    if (!newStory.title.trim()) return;
    try {
      await axios.post(`${API}/posts`, { ...newStory, post_type: 'story' });
      toast.success('створено!'); refreshPosts(); setShowNewStoryDialog(false); setNewStory({ title: '', date: formatDateLocal(new Date()), notes: '' });
    } catch { toast.error('помилка'); }
  };

  // Update task date (for announcement/story SMM tasks)
  const handleUpdateTaskDate = async () => {
    if (!editingTask) return;
    try {
      if (editingTask.type === 'post') {
        // It's a user-created post — update via posts endpoint
        await axios.patch(`${API}/posts/${editingTask.post_id}`, { date: editingTask.date });
      } else {
        // Event SMM task — move only this task's date (same endpoint as desktop drag-and-drop);
        // a full-event PUT would resend price/title and could clobber base_price or re-sync Altegio
        if (editingTask.type === 'announcement') {
          // Grouped card shows the earliest task date — shift the whole group by the same delta
          const delta = Math.round((new Date(editingTask.date) - new Date(editingTask.tasks?.length ? editingTask.tasks.reduce((m, t) => (t.date < m ? t.date : m), editingTask.tasks[0].date) : editingTask.date)) / 86400000);
          if (delta) await Promise.all((editingTask.tasks || []).map(t => api.updateEventTask(editingTask.event_id, t.task_id, { date: shiftDateLocal(t.date, delta) })));
        } else {
          await api.updateEventTask(editingTask.event_id, editingTask.task_id, { date: editingTask.date });
        }
        refreshEvents();
      }
      toast.success('дату оновлено!');
      refreshPosts();
      setShowTaskEditDialog(false);
    } catch { toast.error('помилка'); }
  };

  const PostTypeSelector = ({ value, onChange }) => (
    <div className="post-type-options">
      {[[Info, "info", "інфо"], [Smile, "meme", "мем"]].map(([Icon, type, label]) => (
        <button key={type} type="button" aria-pressed={value === type} onClick={() => onChange(type)}>
          <Icon size={15} />{label}
        </button>
      ))}
    </div>
  );

  // Filter by current month + split completed
  const monthStr = `${currentMonth.getFullYear()}-${String(currentMonth.getMonth() + 1).padStart(2, '0')}`;
  const monthAnnouncements = announcements.filter(a => a.date.startsWith(monthStr));
  const monthStories = stories.filter(s => s.date.startsWith(monthStr));
  const monthPosts = infoPosts.filter(p => p.date.startsWith(monthStr));


  // ==================== MOBILE ====================
  if (isMobile) {
    const M_TYPE_LABEL = { announcement: 'анонс', story: 'сторіс', info: 'інфо-пост', meme: 'мем' };
    const M_FILTERS = [
      { type: 'announcement', label: 'анонси', on: showCalAnnouncements, set: setShowCalAnnouncements },
      { type: 'story', label: 'сторіс', on: showCalStories, set: setShowCalStories },
      { type: 'info', label: 'інфо', on: showCalInfoPosts, set: setShowCalInfoPosts },
      { type: 'meme', label: 'меми', on: showCalMemes, set: setShowCalMemes },
    ];
    const M_POST_TYPES = [['info', 'інфо-пост'], ['meme', 'мем'], ['story', 'сторіс']];
    const typeOn = { announcement: showCalAnnouncements, story: showCalStories, info: showCalInfoPosts, meme: showCalMemes };
    const dayKey = (v) => String(v || '').slice(0, 10);

    const allItems = [
      ...monthAnnouncements.map(a => {
        const done = a.tasks.filter(t => t.completed).length;
        return { key: `a-${a.id}`, kind: 'announcement', type: 'announcement', date: dayKey(a.date), title: a.event_title, sub: a.tasks.length > 1 ? `анонс · ${done}/${a.tasks.length}` : 'анонс', completed: a.completed, src: a };
      }),
      ...monthStories.map(s => ({ key: `s-${s.id}`, kind: 'story', type: 'story', date: dayKey(s.date), title: s.task_name, sub: `сторіс · ${s.event_title}`, completed: s.completed, src: s })),
      ...monthPosts.map(p => {
        const t = p.post_type || 'info';
        const label = t === 'story' ? 'сторіс · вручну' : (M_TYPE_LABEL[t] || 'пост');
        return { key: `p-${p.id}`, kind: 'post', type: t, date: dayKey(p.date), title: p.title, sub: [label, p.notes].filter(Boolean).join(' · '), completed: !!p.completed, src: p };
      }),
    ].filter(i => typeOn[i.type] !== false).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    const activeItems = allItems.filter(i => !i.completed);
    const doneItems = allItems.filter(i => i.completed);
    const dotDates = new Set(allItems.map(i => i.date));
    const groups = [];
    activeItems.forEach(i => {
      let g = groups.find(x => x.date === i.date);
      if (!g) { g = { date: i.date, items: [] }; groups.push(g); }
      g.items.push(i);
    });

    const y = currentMonth.getFullYear();
    const mo = currentMonth.getMonth();
    const lead = (new Date(y, mo, 1).getDay() + 6) % 7;
    const daysIn = new Date(y, mo + 1, 0).getDate();
    const cells = [...Array(lead).fill(null), ...Array.from({ length: daysIn }, (_, i) => i + 1)];
    const shiftMonth = (n) => setCurrentMonth(new Date(y, mo + n));

    const openNew = (date = todayStr) => {
      setNewPost({ title: '', date, notes: '', post_type: 'info' });
      setShowNewPostCalendar(false);
      setShowNewPostDialog(true);
    };
    const openItem = (item) => {
      if (item.kind === 'post') {
        setEditingPost({ ...item.src });
        setShowEditPostCalendar(false);
        setShowPostDialog(true);
      } else {
        setEditingTask(item.kind === 'announcement' ? { ...item.src, type: 'announcement', task_name: item.src.event_title } : { ...item.src, type: 'story' });
        setShowTaskEditCalendar(false);
        setShowTaskEditDialog(true);
      }
    };
    const toggleItem = (item) => {
      if (item.kind === 'announcement') handleToggleSmmCompletion(item.src.event_id, item.src.tasks.map(t => t.task_id), item.completed);
      else if (item.kind === 'story') handleToggleSmmCompletion(item.src.event_id, item.src.task_id, item.completed);
      else handleTogglePostCompletion(item.src.id, item.completed);
    };
    const handleDayTap = (dateStr) => {
      const el = document.querySelector(`[data-content-date="${dateStr}"]`);
      if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); el.classList.add('event-highlight'); setTimeout(() => el.classList.remove('event-highlight'), 2000); }
      else openNew(dateStr);
    };

    const renderRow = (item) => {
      const overdue = !item.completed && item.date < todayStr;
      return (
        <div key={item.key} className="m-row m-task-row" role="button" tabIndex={0} onClick={() => openItem(item)} onKeyDown={(e) => { if (e.key === 'Enter') openItem(item); }} data-testid={`content-item-${item.key}`}>
          <button type="button" role="checkbox" aria-checked={item.completed} aria-label={item.completed ? 'повернути' : 'позначити виконаним'}
            className={`m-chk${overdue ? ' m-chk--overdue' : ''}`} onClick={(e) => { e.stopPropagation(); toggleItem(item); }} data-testid={`content-toggle-${item.key}`}>
            {item.completed && <Check className="m-ev-chk-icon" strokeWidth={3} aria-hidden="true" />}
          </button>
          <span style={{ flex: 1, minWidth: 0 }}>
            <span className={`m-b plan-mobile-title${item.completed ? ' m-done' : ''}`} style={{ display: 'block' }}>{item.title}</span>
            <span className="m-c m-ellipsis" style={{ display: 'block' }}>{item.sub}</span>
          </span>
          {item.completed && <span className="m-c" style={{ whiteSpace: 'nowrap' }}>{formatDateUkrainian(parseYmdLocal(item.date))}</span>}
        </div>
      );
    };

    const sheetHead = (title, onClose) => (
      <div className="m-sheet-head">
        <DialogTitle className="m-sec">{title}</DialogTitle>
        <button type="button" className="m-ico" style={{ marginRight: -12 }} onClick={onClose} aria-label="закрити"><X strokeWidth={1.5} /></button>
      </div>
    );
    const dateField = (value, open, setOpen, onPick, testId) => (
      <>
        <div className="m-field">
          <span>дата</span>
          <button type="button" className="m-ev-field-btn" aria-expanded={open} onClick={() => setOpen(!open)} data-testid={testId}>{formatDateUkrainian(parseYmdLocal(value))}</button>
        </div>
        {open && <GardenDatePicker selected={parseYmdLocal(value)}
                   onSelect={(d) => { if (d) onPick(formatDateLocal(d)); setOpen(false); }} />}
      </>
    );
    const typeChips = (value, onChange) => (
      <div className="m-chips m-ct-types" role="group" aria-label="тип">
        {M_POST_TYPES.map(([v, l]) => (
          <button key={v} type="button" className="m-ghost" aria-pressed={(value || 'info') === v} onClick={() => onChange(v)}>{l}</button>
        ))}
      </div>
    );
    const isMonthToday = y === today.getFullYear() && mo === today.getMonth();

    return (
      <div className="m-ui" data-testid="content-page">
        <div className="m-page">
          <div className="m-ev-head">
            <div>
              <button type="button" className="m-ct-month" onClick={() => setShowMonthPicker(true)} aria-haspopup="dialog" data-testid="content-month-btn">
                {UK_MONTHS_NOMINATIVE[mo]} {y}<ChevronDown strokeWidth={1.5} aria-hidden="true" />
              </button>
              <h1 className="m-d">контент</h1>
            </div>
            <div className="m-ev-head-actions">
              <button type="button" className="m-ico" aria-label="попередній місяць" onClick={() => shiftMonth(-1)} data-testid="content-prev-month"><ChevronLeft strokeWidth={1.5} /></button>
              <button type="button" className="m-ico" aria-label="наступний місяць" onClick={() => shiftMonth(1)} data-testid="content-next-month"><ChevronRight strokeWidth={1.5} /></button>
            </div>
          </div>

          <div className="m-ct-cal" role="grid" aria-label={`${UK_MONTHS_NOMINATIVE[mo]} ${y}`}>
            {['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'нд'].map(w => <span key={w} className="m-c m-ct-wd">{w}</span>)}
            {cells.map((d, i) => {
              if (!d) return <span key={`e${i}`} />;
              const key = `${y}-${String(mo + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
              const has = dotDates.has(key);
              return (
                <button key={key} type="button" className="m-ev-day m-ct-day" onClick={() => handleDayTap(key)} aria-label={`${d} ${UK_MONTHS[mo]}${has ? ', є контент' : ''}`} data-testid={`content-day-${key}`}>
                  <span className={`m-ev-day-num${key === todayStr ? ' is-today' : ''}${key < todayStr ? ' m-ct-past' : ''}`}>{d}</span>
                  <span className={`m-ev-day-dot${has ? ' is-on' : ''}`} />
                </button>
              );
            })}
          </div>

          <div className="m-chips m-ct-filters" role="group" aria-label="що показувати">
            {M_FILTERS.map(f => (
              <button key={f.type} type="button" className="m-ghost" aria-pressed={f.on} onClick={() => f.set(!f.on)} data-testid={`content-filter-${f.type}`}>{f.label}</button>
            ))}
          </div>

          {groups.length > 0 ? groups.map(g => {
            const d = parseYmdLocal(g.date);
            const rel = g.date === todayStr ? 'сьогодні' : g.date === shiftDateLocal(todayStr, 1) ? 'завтра' : UK_WEEKDAYS_SHORT[d.getDay()];
            const past = g.date < todayStr;
            return (
              <section key={g.date} data-content-date={g.date}>
                <div className="m-sec-head">
                  <h2 className="m-sec">{d.getDate()} {UK_MONTHS[d.getMonth()]}</h2>
                  <span className={`m-c${past ? ' m-red' : ''}`}>{past ? 'протерміновано' : rel}</span>
                </div>
                <div className="m-list">
                  {g.items.map(item => renderRow(item))}
                </div>
              </section>
            );
          }) : (
            <div className="m-ev-empty">
              <p className="m-c">{allItems.length ? 'усе виконано' : 'у цьому місяці порожньо'}</p>
              {!allItems.length && <button type="button" className="m-ghost" onClick={() => openNew(isMonthToday ? todayStr : `${y}-${String(mo + 1).padStart(2, '0')}-01`)}><Plus strokeWidth={1.5} className="w-4 h-4" />створити</button>}
            </div>
          )}

          {doneItems.length > 0 && (
            <section>
              <button type="button" className="m-row m-ct-acc" aria-expanded={mCompletedOpen} onClick={() => setMCompletedOpen(o => !o)} data-testid="content-completed-toggle">
                <span className="m-sec" style={{ flex: 1 }}>виконані</span>
                <span className="m-c">{doneItems.length}</span>
                <ChevronDown className="m-task-chev" strokeWidth={1.6} style={{ transform: mCompletedOpen ? 'rotate(180deg)' : 'none' }} />
              </button>
              {mCompletedOpen && <div>{doneItems.map(item => renderRow(item))}</div>}
            </section>
          )}
        </div>

        <button type="button" className="m-fab" aria-label="новий пост" onClick={() => openNew(isMonthToday ? todayStr : `${y}-${String(mo + 1).padStart(2, '0')}-01`)} data-testid="content-fab"><Plus strokeWidth={1.8} /></button>

        {/* Вибір місяця */}
        <Dialog open={showMonthPicker} onOpenChange={setShowMonthPicker}>
          <DialogContent hideClose className="m-sheet sm:max-w-md" onOpenAutoFocus={(e) => e.preventDefault()}>
            {sheetHead('місяць', () => setShowMonthPicker(false))}
            <DialogDescription className="sr-only">вибір місяця контент-плану</DialogDescription>
            <div className="m-ct-year">
              <button type="button" className="m-ico" aria-label="попередній рік" onClick={() => setCurrentMonth(new Date(y - 1, mo))}><ChevronLeft strokeWidth={1.5} /></button>
              <span className="m-n m-n-28">{y}</span>
              <button type="button" className="m-ico" aria-label="наступний рік" onClick={() => setCurrentMonth(new Date(y + 1, mo))}><ChevronRight strokeWidth={1.5} /></button>
            </div>
            <div className="m-ct-months">
              {UK_MONTHS_NOMINATIVE.map((m, i) => (
                <button key={m} type="button" className="m-ghost" aria-pressed={i === mo} onClick={() => { setCurrentMonth(new Date(y, i)); setShowMonthPicker(false); }}>{m}</button>
              ))}
            </div>
            <button type="button" className="m-txt m-ct-now" onClick={() => { setCurrentMonth(new Date()); setShowMonthPicker(false); }}>поточний місяць</button>
          </DialogContent>
        </Dialog>

        {/* Новий пост / сторіс */}
        <Dialog open={showNewPostDialog} onOpenChange={setShowNewPostDialog}>
          <DialogContent onEscapeKeyDown={dismissInlineCalendar(showNewPostCalendar, setShowNewPostCalendar)} hideClose className="m-sheet sm:max-w-md" onOpenAutoFocus={(e) => e.preventDefault()}>
            {sheetHead(newPost.post_type === 'story' ? 'нова сторіс' : 'новий пост', () => setShowNewPostDialog(false))}
            <DialogDescription className="sr-only">створення поста або сторіс</DialogDescription>
            <textarea className="m-task-title" rows={2} autoFocus aria-label="назва" placeholder="про що?" value={newPost.title}
              onChange={(e) => setNewPost({ ...newPost, title: e.target.value.replace(/\n/g, ' ') })}
              onKeyDown={(e) => { if (e.key !== 'Enter') return; e.preventDefault(); if (e.ctrlKey || e.metaKey) handleCreatePost(); else e.currentTarget.blur(); }}
              data-testid="content-new-title" />
            <div className="m-c m-task-label">тип</div>
            {typeChips(newPost.post_type, (t) => setNewPost({ ...newPost, post_type: t }))}
            <div className="m-ct-fields">
              {dateField(newPost.date, showNewPostCalendar, setShowNewPostCalendar, (v) => setNewPost({ ...newPost, date: v }), 'content-new-date')}
              <label className="m-field">
                <span>нотатки</span>
                <textarea rows={3} value={newPost.notes} onChange={(e) => setNewPost({ ...newPost, notes: e.target.value })} placeholder="необовʼязково" />
              </label>
            </div>
            <button type="button" className="m-btn m-task-submit" onClick={handleCreatePost} disabled={!newPost.title.trim()} data-testid="content-new-save">створити</button>
          </DialogContent>
        </Dialog>

        {/* Редагування поста / сторіс вручну */}
        {editingPost && (
          <Dialog open={showPostDialog} onOpenChange={setShowPostDialog}>
            <DialogContent onEscapeKeyDown={dismissInlineCalendar(showEditPostCalendar, setShowEditPostCalendar)} hideClose className="m-sheet sm:max-w-md" onOpenAutoFocus={(e) => e.preventDefault()}>
              {sheetHead(M_TYPE_LABEL[editingPost.post_type || 'info'] || 'пост', () => setShowPostDialog(false))}
              <DialogDescription className="sr-only">редагування поста</DialogDescription>
              <textarea className="m-task-title" rows={2} aria-label="назва" value={editingPost.title}
                onChange={(e) => setEditingPost({ ...editingPost, title: e.target.value.replace(/\n/g, ' ') })}
                onKeyDown={(e) => { if (e.key !== 'Enter') return; e.preventDefault(); if (e.ctrlKey || e.metaKey) handleSavePost(); else e.currentTarget.blur(); }}
                data-testid="content-edit-title" />
              <div className="m-c m-task-label">тип</div>
              {typeChips(editingPost.post_type, (t) => setEditingPost({ ...editingPost, post_type: t }))}
              <div className="m-ct-fields">
                {dateField(editingPost.date, showEditPostCalendar, setShowEditPostCalendar, (v) => setEditingPost({ ...editingPost, date: v }), 'content-edit-date')}
                <label className="m-field">
                  <span>нотатки</span>
                  <textarea rows={3} value={editingPost.notes || ''} onChange={(e) => setEditingPost({ ...editingPost, notes: e.target.value })} placeholder="необовʼязково" />
                </label>
              </div>
              <button type="button" className="m-btn m-task-submit" onClick={handleSavePost} disabled={!String(editingPost.title || '').trim()} data-testid="content-edit-save">зберегти</button>
              <button type="button" className="m-btn m-btn--danger m-ct-delete" onClick={handleDeletePost} data-testid="content-edit-delete"><Trash2 className="w-[18px] h-[18px]" strokeWidth={1.5} />видалити</button>
            </DialogContent>
          </Dialog>
        )}

        {/* Анонс / сторіс з події: дата, подія, видалення */}
        {editingTask && (
          <Dialog open={showTaskEditDialog} onOpenChange={setShowTaskEditDialog}>
            <DialogContent onEscapeKeyDown={dismissInlineCalendar(showTaskEditCalendar, setShowTaskEditCalendar)} hideClose className="m-sheet sm:max-w-md" onOpenAutoFocus={(e) => e.preventDefault()}>
              {sheetHead(editingTask.type === 'announcement' ? 'анонс' : 'сторіс', () => setShowTaskEditDialog(false))}
              <DialogDescription className="sr-only">дата публікації</DialogDescription>
              <h2 className="m-h m-ct-title">{editingTask.type === 'announcement' ? editingTask.event_title : editingTask.task_name}</h2>
              {editingTask.type === 'announcement' && editingTask.tasks?.length > 1 && (
                <p className="m-c">{editingTask.tasks.map(t => t.task_name).join(' · ')}</p>
              )}
              <div className="m-ct-fields">
                {dateField(editingTask.date, showTaskEditCalendar, setShowTaskEditCalendar, (v) => setEditingTask({ ...editingTask, date: v }), 'content-task-date')}
                {editingTask.type === 'announcement' && (
                  <label className="m-field">
                    <span>деталі анонсу</span>
                    <textarea rows={3} value={editingTask.notes || ''} onChange={(e) => setEditingTask({ ...editingTask, notes: e.target.value })} placeholder="необовʼязково" />
                  </label>
                )}
                {editingTask.event_id && (
                  <button type="button" className="m-row m-task-row" onClick={() => { setShowTaskEditDialog(false); handleEventClick(editingTask.event_id); }} data-testid="content-task-open-event">
                    <span className="m-b m-task-row-label">подія</span>
                    <span className="m-c m-task-row-value m-ellipsis">{editingTask.event_title}</span>
                    <ChevronRight className="m-task-chev" strokeWidth={1.6} />
                  </button>
                )}
              </div>
              <button type="button" className="m-btn m-task-submit" onClick={handleUpdateTaskDate} data-testid="content-task-save">зберегти</button>
              <button type="button" className="m-btn m-btn--danger m-ct-delete" onClick={async () => {
                try {
                  if (editingTask.type === 'announcement') await Promise.all((editingTask.tasks || []).map(t => api.deleteEventTask(editingTask.event_id, t.task_id)));
                  else await api.deleteEventTask(editingTask.event_id, editingTask.task_id);
                  refreshEvents(); toast.success('видалено!'); setShowTaskEditDialog(false);
                } catch { toast.error('помилка'); }
              }} data-testid="content-task-delete"><Trash2 className="w-[18px] h-[18px]" strokeWidth={1.5} />видалити</button>
            </DialogContent>
          </Dialog>
        )}

        <BottomNav />
      </div>
    );
  }

  const planColumn = (rows, expanded, setExpanded, emptyLabel) => {
    const finished = rows.filter(row => row.done);
    const active = rows.filter(row => !row.done);
    const renderRow = row => <ContentPlanRow key={row.testId} {...row} />;
    return <div className="column-content plan-list">
      {finished.length > 0 && <>
        <button type="button" className="section-header-mini w-full" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          виконані ({finished.length}) <ChevronDown size={16} className={expanded ? "ml-auto rotate-180" : "ml-auto"} />
        </button>
        {expanded && finished.map(renderRow)}
      </>}
      {active.map(renderRow)}
      {!active.length && <p className="text-secondary text-center py-8 text-sm">{emptyLabel}</p>}
    </div>;
  };
  const openPlanTask = task => {
    setEditingTask(task);
    setShowTaskEditCalendar(false);
    setShowTaskEditDialog(true);
  };
  const announcementRows = monthAnnouncements.map(item => ({
    title: item.event_title, date: item.date, done: item.completed,
    testId: `${item.completed ? "completed-" : ""}announcement-${item.id}`,
    toggleId: `complete-announcement-${item.id}`,
    onOpen: !item.completed && (() => openPlanTask({...item, type: "announcement", task_name: item.event_title})),
    onToggle: () => handleToggleSmmCompletion(item.event_id, item.tasks.map(task => task.task_id), item.completed),
  }));
  const storyRows = monthStories.map(item => ({
    title: item.task_name, detail: item.event_title, date: item.date, done: item.completed,
    testId: `${item.completed ? "completed-" : ""}story-${item.id}`, toggleId: `complete-story-${item.id}`,
    onOpen: !item.completed && (() => openPlanTask({...item, type: "story"})),
    onToggle: () => handleToggleSmmCompletion(item.event_id, item.task_id, item.completed),
  }));
  const postRows = [];
  for (const post of monthPosts) {
    const story = post.post_type === "story";
    const detail = story ? "вручну" : post.post_type === "meme" ? "мем" : "інфо";
    const open = () => {
      if (story) {
        setEditingPost({...post}); setShowEditPostCalendar(false); setShowPostDialog(true);
      } else {
        openPlanTask({id: post.id, post_id: post.id, task_name: post.title, date: post.date, event_title: detail, type: "post"});
      }
    };
    const prefix = story ? (post.completed ? "completed-story" : "story-post") : (post.completed ? "completed-post" : "post");
    (story ? storyRows : postRows).push({
      title: post.title, detail, date: post.date, done: post.completed, onOpen: !post.completed && open,
      testId: `${prefix}-${post.id}`, toggleId: `${post.completed ? "undo" : "complete"}-${story ? "story" : "post"}-${post.id}`,
      onToggle: () => handleTogglePostCompletion(post.id, Boolean(post.completed)),
    });
  }
  storyRows.sort((a,b) => a.date.localeCompare(b.date));

  return (
    <div className="desktop-dashboard content-page" data-testid="content-page">
      <DesktopScreenHeader title="контент-план" onClose={() => navigate("/")} testId="content-close-area" />

      <div className="desktop-columns-4">
        {/* КАЛЕНДАР */}
        <div className="desktop-column work-panel panel-sand">
          <div className="plan-column-head flex items-center justify-between px-4 py-3">
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold tracking-wide" style={{color:'#1A1717'}}>КАЛЕНДАР</span>
              <div className="flex items-center gap-1 relative">
                <button className="p-0.5 hover:bg-black/5 rounded-full transition-colors" onClick={() => { setCurrentMonth(new Date(currentMonth.getFullYear(), currentMonth.getMonth() - 1)); setShowMonthPicker(false); }}><ChevronLeft className="w-3.5 h-3.5 text-secondary" /></button>
                <button className="text-xs font-medium text-secondary min-w-[60px] text-center hover:bg-black/5 rounded px-1 py-0.5" onClick={() => setShowMonthPicker(!showMonthPicker)}>{UK_MONTHS_NOMINATIVE[currentMonth.getMonth()]}</button>
                <button className="p-0.5 hover:bg-black/5 rounded-full transition-colors" onClick={() => { setCurrentMonth(new Date(currentMonth.getFullYear(), currentMonth.getMonth() + 1)); setShowMonthPicker(false); }}><ChevronRight className="w-3.5 h-3.5 text-secondary" /></button>
                {showMonthPicker && (
                  <div className="absolute top-full left-0 mt-1 bg-[#F1EEE7] rounded-xl shadow-lg border p-3 z-50" style={{minWidth: '200px'}}>
                    <div className="flex items-center justify-between mb-2">
                      <button className="p-1 hover:bg-black/5 rounded-full" onClick={() => setCurrentMonth(new Date(currentMonth.getFullYear() - 1, currentMonth.getMonth()))}><ChevronLeft className="w-3.5 h-3.5" /></button>
                      <span className="text-xs font-semibold">{currentMonth.getFullYear()}</span>
                      <button className="p-1 hover:bg-black/5 rounded-full" onClick={() => setCurrentMonth(new Date(currentMonth.getFullYear() + 1, currentMonth.getMonth()))}><ChevronRight className="w-3.5 h-3.5" /></button>
                    </div>
                    <div className="grid grid-cols-3 gap-1">
                      {UK_MONTHS_NOMINATIVE.map((m, i) => (
                        <button key={i} className={`text-xs py-1.5 px-1 rounded-lg transition-colors ${i === currentMonth.getMonth() ? 'bg-[#1A1717] text-[#F6F5F1]' : 'hover:bg-black/5'}`}
                          onClick={() => { setCurrentMonth(new Date(currentMonth.getFullYear(), i)); setShowMonthPicker(false); }}>{m.slice(0, 3)}</button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
          <div className="column-content">
            <div className="calendar-container-desktop">
              <Calendar mode="single" locale={uk} weekStartsOn={1} month={currentMonth} onMonthChange={setCurrentMonth} className="w-full calendar-minimal calendar-wide !p-1"
                classNames={{ month: "space-y-0 w-full", caption: "hidden", row: "flex w-full", head_row: "flex w-full", table: "w-full border-collapse" }}
                modifiersClassNames={{ today: "calendar-today-visible" }}
                components={{ DayContent: ({ date }) => {
                  const checkDate = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
                  const hasAnnouncement = showCalAnnouncements && announcementDates.has(checkDate);
                  const hasStory = showCalStories && storyDates.has(checkDate);
                  const hasInfo = showCalInfoPosts && postDates.info.has(checkDate);
                  const hasMeme = showCalMemes && postDates.meme.has(checkDate);
                  return (
                    <div className="calendar-day-content">
                      <span>{date.getDate()}</span>
                      <div style={{display:'flex', gap:'2px', justifyContent:'center', marginTop:'1px'}}>
                        {hasAnnouncement && <span style={{width:'5px', height:'5px', borderRadius:'50%', background:'var(--garden-coal)', display:'block'}} />}
                        {hasStory && <span style={{width:'5px', height:'5px', borderRadius:'50%', background:'var(--garden-moss)', display:'block'}} />}
                        {hasInfo && <span style={{width:'5px', height:'5px', borderRadius:'50%', background:'#605440', display:'block'}} />}
                        {hasMeme && <span style={{width:'5px', height:'5px', borderRadius:'50%', background:'#804d36', display:'block'}} />}
                      </div>
                    </div>
                  );
                }}}
              />
            </div>
            <div className="px-3 pt-2 space-y-2">
              <label className="flex items-center gap-2 text-xs text-secondary cursor-pointer">
                <span onClick={() => setShowCalAnnouncements(!showCalAnnouncements)} className="flex items-center justify-center rounded-full shrink-0" style={{width:'16px', height:'16px', background: showCalAnnouncements ? 'var(--garden-coal)' : 'transparent', border: '2px solid var(--garden-coal)'}}>{showCalAnnouncements && <Check className="w-2.5 h-2.5 content-filter-check" />}</span>
                анонси
              </label>
              <label className="flex items-center gap-2 text-xs text-secondary cursor-pointer">
                <span onClick={() => setShowCalStories(!showCalStories)} className="flex items-center justify-center rounded-full shrink-0" style={{width:'16px', height:'16px', background: showCalStories ? 'var(--garden-moss)' : 'transparent', border: '2px solid var(--garden-moss)'}}>{showCalStories && <Check className="w-2.5 h-2.5 content-filter-check" />}</span>
                історії
              </label>
              <label className="flex items-center gap-2 text-xs text-secondary cursor-pointer">
                <span onClick={() => setShowCalInfoPosts(!showCalInfoPosts)} className="flex items-center justify-center rounded-full shrink-0" style={{width:'16px', height:'16px', background: showCalInfoPosts ? '#605440' : 'transparent', border: '2px solid #605440'}}>{showCalInfoPosts && <Check className="w-2.5 h-2.5 content-filter-check" />}</span>
                інфо-пости
              </label>
              <label className="flex items-center gap-2 text-xs text-secondary cursor-pointer">
                <span onClick={() => setShowCalMemes(!showCalMemes)} className="flex items-center justify-center rounded-full shrink-0" style={{width:'16px', height:'16px', background: showCalMemes ? '#804d36' : 'transparent', border: '2px solid #804d36'}}>{showCalMemes && <Check className="w-2.5 h-2.5 content-filter-check" />}</span>
                меми
              </label>
            </div>
          </div>
        </div>

        <div className="desktop-column work-panel panel-moss">
          <div className="plan-column-head px-4 py-3">
            <span className="text-sm font-semibold tracking-wide" style={{color:'#1A1717'}}>АНОНСИ</span>
          </div>
          {planColumn(announcementRows, completedAnnouncementsOpen, setCompletedAnnouncementsOpen, "немає анонсів")}
        </div>
        <div className="desktop-column work-panel panel-moss">
          <div className="plan-column-head flex items-center justify-between px-4 py-3">
            <span className="text-sm font-semibold tracking-wide" style={{color:'#1A1717'}}>ІСТОРІЇ</span>
            <button className="add-btn" onClick={() => { setNewStory({ title: '', date: todayStr, notes: '' }); setShowNewStoryCalendar(false); setShowNewStoryDialog(true); }} aria-label="додати історію" data-testid="add-story-btn"><Plus className="w-4 h-4" /></button>
          </div>
          {planColumn(storyRows, completedStoriesOpen, setCompletedStoriesOpen, "немає історій")}
        </div>
        <div className="desktop-column work-panel panel-moss">
          <div className="plan-column-head flex items-center justify-between px-4 py-3">
            <span className="text-sm font-semibold tracking-wide" style={{color:'#1A1717'}}>ІНФО-ПОСТИ</span>
            <button className="add-btn" onClick={() => { setNewPost({ title: '', date: todayStr, notes: '', post_type: 'info' }); setShowNewPostCalendar(false); setShowNewPostDialog(true); }} aria-label="додати пост" data-testid="add-post-btn"><Plus className="w-4 h-4" /></button>
          </div>
          {planColumn(postRows, completedPostsOpen, setCompletedPostsOpen, "немає постів")}
        </div>
      </div>

      {/* New Post Dialog */}
      <Dialog open={showNewPostDialog} onOpenChange={setShowNewPostDialog}>
        <DialogContent onEscapeKeyDown={dismissInlineCalendar(showNewPostCalendar, setShowNewPostCalendar)} className="dialog-content" onOpenAutoFocus={(e) => e.preventDefault()}>
          <DialogHeader><DialogTitle>новий пост</DialogTitle></DialogHeader>
          <div className="space-y-4 pt-2">
            <Input autoFocus placeholder="назва посту" value={newPost.title} onChange={(e) => setNewPost({...newPost, title: e.target.value})} onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') handleCreatePost(); }} className="form-input" />
            <div className="flex items-center gap-3">
              <button className="text-sm px-4 py-2 rounded-full bg-[rgba(0,0,0,0.05)]" onClick={() => setShowNewPostCalendar(!showNewPostCalendar)}>{formatDateUkrainian(newPost.date)}</button>
              <PostTypeSelector value={newPost.post_type} onChange={(t) => setNewPost({...newPost, post_type: t})} />
            </div>
            {showNewPostCalendar && <GardenDatePicker selected={parseYmdLocal(newPost.date)}
                                      onSelect={(d) => { if (d) { setNewPost({...newPost, date: formatDateLocal(d)}); } setShowNewPostCalendar(false); }} />}
            <textarea placeholder="нотатки..." value={newPost.notes} onChange={(e) => setNewPost({...newPost, notes: e.target.value})} className="form-input w-full min-h-[80px] resize-none text-sm p-3 rounded-xl border" />
            <button className="btn-dark w-full" onClick={handleCreatePost}>створити</button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Edit Post Dialog */}
      {editingPost && (
        <Dialog open={showPostDialog} onOpenChange={setShowPostDialog}>
          <DialogContent onEscapeKeyDown={dismissInlineCalendar(showEditPostCalendar, setShowEditPostCalendar)} className="dialog-content" onOpenAutoFocus={(e) => e.preventDefault()}>
            <DialogHeader><DialogTitle>редагування</DialogTitle></DialogHeader>
            <div className="space-y-4 pt-2">
              <Input autoFocus value={editingPost.title} onChange={(e) => setEditingPost({...editingPost, title: e.target.value})} onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') handleSavePost(); }} className="form-input" />
              <div className="flex items-center gap-3">
                <button className="text-sm px-4 py-2 rounded-full bg-[rgba(0,0,0,0.05)]" onClick={() => setShowEditPostCalendar(!showEditPostCalendar)}>{formatDateUkrainian(editingPost.date)}</button>
                <PostTypeSelector value={editingPost.post_type || 'info'} onChange={(t) => setEditingPost({...editingPost, post_type: t})} />
              </div>
              {showEditPostCalendar && <GardenDatePicker selected={parseYmdLocal(editingPost.date)}
                                         onSelect={(d) => { if (d) { setEditingPost({...editingPost, date: formatDateLocal(d)}); } setShowEditPostCalendar(false); }} />}
              <textarea value={editingPost.notes || ''} onChange={(e) => setEditingPost({...editingPost, notes: e.target.value})} placeholder="нотатки..." className="form-input w-full min-h-[100px] resize-none text-sm p-3 rounded-xl border" />
              <div className="flex gap-2">
                <button className="flex-1 py-2.5 text-sm rounded-full border border-red-200 text-red-600" onClick={handleDeletePost}><Trash2 className="w-3.5 h-3.5 inline mr-1" />видалити</button>
                <button className="btn-dark flex-1" onClick={handleSavePost}>зберегти</button>
              </div>
            </div>
          </DialogContent>
        </Dialog>
      )}

      {/* New Story Dialog */}
      <Dialog open={showNewStoryDialog} onOpenChange={setShowNewStoryDialog}>
        <DialogContent onEscapeKeyDown={dismissInlineCalendar(showNewStoryCalendar, setShowNewStoryCalendar)} className="dialog-content" onOpenAutoFocus={(e) => e.preventDefault()}>
          <DialogHeader><DialogTitle>нова історія</DialogTitle></DialogHeader>
          <div className="space-y-4 pt-2">
            <Input autoFocus placeholder="назва історії" value={newStory.title} onChange={(e) => setNewStory({...newStory, title: e.target.value})} onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') handleCreateStory(); }} className="form-input" />
            <button className="text-sm px-4 py-2 rounded-full bg-[rgba(0,0,0,0.05)]" onClick={() => setShowNewStoryCalendar(!showNewStoryCalendar)}>{formatDateUkrainian(newStory.date)}</button>
            {showNewStoryCalendar && <GardenDatePicker selected={parseYmdLocal(newStory.date)}
                                       onSelect={(d) => { if (d) setNewStory({...newStory, date: formatDateLocal(d)}); setShowNewStoryCalendar(false); }} />}
            <textarea placeholder="нотатки..." value={newStory.notes} onChange={(e) => setNewStory({...newStory, notes: e.target.value})} className="form-input w-full min-h-[80px] resize-none text-sm p-3 rounded-xl border" />
            <button className="btn-dark w-full" onClick={handleCreateStory}>створити</button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Task Edit Dialog */}
      {editingTask && (
        <Dialog open={showTaskEditDialog} onOpenChange={setShowTaskEditDialog}>
          <DialogContent onEscapeKeyDown={dismissInlineCalendar(showTaskEditCalendar, setShowTaskEditCalendar)} className="dialog-content" onOpenAutoFocus={(e) => e.preventDefault()}>
            <DialogHeader><DialogTitle>{editingTask.type === 'announcement' ? editingTask.event_title : editingTask.task_name}</DialogTitle></DialogHeader>
            <div className="space-y-4 pt-2">
              {editingTask.type === 'announcement' && (
                <>
                  <p className="text-xs text-secondary">{editingTask.event_title}</p>
                  <textarea placeholder="деталі анонсу..." value={editingTask.notes || ''} onChange={(e) => setEditingTask({...editingTask, notes: e.target.value})} className="form-input w-full min-h-[80px] resize-none text-sm p-3 rounded-xl border" />
                </>
              )}
              {editingTask.type === 'story' && (
                <p className="text-xs text-secondary">{editingTask.event_title}</p>
              )}
              {editingTask.type !== 'announcement' && editingTask.event_title && editingTask.type !== 'story' && (
                <div className="p-3 rounded-xl bg-black/5">
                  <p className="font-medium text-sm">{editingTask.task_name}</p>
                  <p className="text-xs text-secondary mt-0.5">{editingTask.event_title}</p>
                </div>
              )}
              <div>
                <button className="text-sm px-4 py-2 rounded-full bg-[rgba(0,0,0,0.05)] w-full text-left" onClick={() => setShowTaskEditCalendar(!showTaskEditCalendar)}>{formatDateUkrainian(editingTask.date)}</button>
                {showTaskEditCalendar && <GardenDatePicker selected={parseYmdLocal(editingTask.date)}
                                           onSelect={(d) => { if (d) setEditingTask({...editingTask, date: formatDateLocal(d)}); setShowTaskEditCalendar(false); }} />}
              </div>
              <div className="flex gap-2">
                {(editingTask.type === 'post' || editingTask.type === 'user-story') && (
                  <button className="flex-1 py-2.5 text-sm rounded-full border border-red-200 text-red-600" onClick={async () => { try { await axios.delete(`${API}/posts/${editingTask.post_id}`); toast.success('видалено!'); refreshPosts(); setShowTaskEditDialog(false); } catch { toast.error('помилка'); } }} data-testid="task-dialog-delete-btn"><Trash2 className="w-3.5 h-3.5 inline mr-1" />видалити</button>
                )}
                {editingTask.type === 'announcement' && (
                  <button className="flex-1 py-2.5 text-sm rounded-full border border-red-200 text-red-600" onClick={async () => { try { await Promise.all((editingTask.tasks || []).map(t => api.deleteEventTask(editingTask.event_id, t.task_id))); refreshEvents(); toast.success('видалено!'); setShowTaskEditDialog(false); } catch { toast.error('помилка'); } }} data-testid="task-dialog-delete-btn"><Trash2 className="w-3.5 h-3.5 inline mr-1" />видалити</button>
                )}
                {editingTask.type === 'story' && (
                  <button className="flex-1 py-2.5 text-sm rounded-full border border-red-200 text-red-600" onClick={async () => { try { await api.deleteEventTask(editingTask.event_id, editingTask.task_id); refreshEvents(); toast.success('видалено!'); setShowTaskEditDialog(false); } catch { toast.error('помилка'); } }} data-testid="task-dialog-delete-btn"><Trash2 className="w-3.5 h-3.5 inline mr-1" />видалити</button>
                )}
                <button className="btn-dark flex-1" onClick={handleUpdateTaskDate}>зберегти</button>
              </div>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
};


// Two-step delete for an auto-task definition: first click arms the button,
// second click deletes. Lives inside the edit dialog on purpose — the old flow
// closed the edit dialog and opened a separate confirm dialog in the same tick,
// which left the confirm unreachable. Deletion is undoable (⌘Z / undo action):
// hardcoded tasks are restored via revert, custom tasks are re-created.
const DeleteTaskDefButton = ({ task, afterChange, onDeleted, mui = false }) => {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const { pushUndo } = useUndo();
  useEffect(() => { setArmed(false); }, [task?.id]);
  if (!task) return null;
  const handleClick = async () => {
    if (!armed) { setArmed(true); return; }
    setBusy(true);
    const snapshot = { ...task };
    try {
      await api.deleteTaskDef(snapshot.id);
      pushUndo({ label: "видалення таска", run: async () => {
        if (snapshot.is_custom) {
          await api.createTaskDef({
            id: snapshot.id, name: snapshot.name, days_before: snapshot.days_before || 0,
            column: snapshot.column, frequency: snapshot.frequency || "event",
            condition: snapshot.condition || null, is_announcement: !!snapshot.is_announcement,
            is_teamwork: !!snapshot.is_teamwork, series_master_only: !!snapshot.series_master_only,
            weight: snapshot.weight, shift_kind: snapshot.shift_kind,
          });
        } else {
          await api.revertTaskDef(snapshot.id);
        }
        afterChange?.();
      } });
      toast.success("видалено!");
      afterChange?.();
      onDeleted?.();
    } catch (e) {
      toast.error(e?.response?.data?.detail || "не вдалося видалити");
      setArmed(false);
    } finally { setBusy(false); }
  };
  if (mui) {
    return (
      <button type="button" disabled={busy} data-testid="task-def-delete" onClick={handleClick}
        className={`m-btn m-btn--danger m-set-del${armed ? " is-armed" : ""}`}>
        <Trash2 className="w-[18px] h-[18px]" strokeWidth={1.5} />{armed ? "точно видалити?" : "видалити"}
      </button>
    );
  }
  return (
    <button type="button" disabled={busy} data-testid="task-def-delete" onClick={handleClick}
      className={`flex-1 h-11 rounded-full border transition-colors flex items-center justify-center gap-1.5 text-sm font-medium ${armed ? "bg-red-600 border-red-600 text-white hover:bg-red-700" : "border-red-200 text-red-600 hover:bg-red-50"}`}>
      <Trash2 className="w-4 h-4" />{armed ? "точно видалити?" : "видалити"}
    </button>
  );
};

// Reusable editor block for a task definition.
// Two task types: "event" (tied to event date) and "regular" (monthly/daily).
const TaskDefEditor = ({ draft, setDraft, mui = false }) => {
  const [showDetails, setShowDetails] = useState(false);
  if (!draft) return null;
  const COLS = [
    { v: "management", l: "менеджер" },
    { v: "smm",        l: "SMM" },
    { v: "marketing",  l: "во" },
  ];
  // Backwards-compat: treat missing frequency as "event" (legacy hardcoded tasks)
  const freq = draft.frequency || "event";
  const setFreq = (f) => {
    const upd = { ...draft, frequency: f };
    if (f === "daily") upd.days_before = 0;
    if (f !== "event") {
      // Strip event-specific fields for regular tasks
      upd.condition = null;
      upd.is_announcement = false;
      upd.series_master_only = false;
    }
    setDraft(upd);
  };
  const cond = draft.condition || null;
  const condType = cond ? cond.type : "none";
  const condThreshold = cond ? cond.threshold : 70;
  const setCondition = (type, threshold) => {
    if (type === "none") setDraft({ ...draft, condition: null });
    else setDraft({ ...draft, condition: { type, threshold: parseInt(threshold) || 70 } });
  };

  const FREQS = [
    { v: "event",   l: "на подію",  hint: "за N днів до кожної події" },
    { v: "monthly", l: "щомісяця", hint: "за N днів від початку місяця" },
    { v: "daily",   l: "щоденно",  hint: "автоматично кожен день" },
  ];

  if (mui) {
    const M_COLS = [
      { v: "management", l: "менеджер" },
      { v: "smm",        l: "smm" },
      { v: "marketing",  l: "во" },
    ];
    const flags = freq === "event" ? [
      { f: "is_announcement",    l: "анонс",              hint: "зсув на постинговий день" },
      { f: "is_teamwork",        l: "тімворк",            hint: "тільки студійні дні" },
      { f: "series_master_only", l: "серія",                  hint: "лише на батьківській події серії" },
    ] : [
      { f: "is_teamwork",        l: "тімворк",            hint: "тільки студійні дні" },
    ];
    const curFreq = FREQS.find(f => f.v === freq);
    return (
      <div className="m-set-editor">
        <label className="m-field">
          <span>назва</span>
          <input value={draft.name || ""} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="що треба зробити" />
        </label>

        <div className="m-c m-task-label">тип</div>
        <div className="m-chips" role="radiogroup" aria-label="тип">
          {FREQS.map(f => (
            <button key={f.v} type="button" role="radio" className="m-ghost" aria-checked={freq === f.v} onClick={() => setFreq(f.v)}>{f.l}</button>
          ))}
        </div>
        {curFreq && <div className="m-c m-set-hint">{curFreq.hint}</div>}

        <div className="m-c m-task-label">виконавець</div>
        <div className="m-chips" role="radiogroup" aria-label="виконавець">
          {M_COLS.map(c => (
            <button key={c.v} type="button" role="radio" className="m-ghost" aria-checked={draft.column === c.v} onClick={() => setDraft({ ...draft, column: c.v })}>{c.l}</button>
          ))}
        </div>

        {freq !== "daily" && (
          <label className="m-field m-set-days">
            <span>{freq === "event" ? "за скільки днів до події" : "за скільки днів від початку місяця"}</span>
            <input type="number" inputMode="numeric" value={draft.days_before ?? 0}
              onChange={(e) => setDraft({ ...draft, days_before: parseInt(e.target.value) || 0 })} />
          </label>
        )}

        <div className="m-list m-set-details-list">
          <button type="button" className="m-row m-task-row" aria-expanded={showDetails} onClick={() => setShowDetails(s => !s)}>
            <span className="m-b m-task-row-label">деталі</span>
            <span className="m-c m-task-row-value m-ellipsis">{freq === "event" ? "умови, прапорці" : "тімворк"}</span>
            <ChevronDown className="m-task-chev" strokeWidth={1.6} style={{ transform: showDetails ? "rotate(180deg)" : "none" }} />
          </button>
          {showDetails && (
            <div className="m-set-details">
              {freq === "event" && (
                <div className="m-set-cond">
                  <div className="m-c m-task-label">умова показу</div>
                  <div className="m-chips" role="radiogroup" aria-label="умова показу">
                    {[
                      { v: "none", l: "завжди" },
                      { v: "booking_below", l: "бронювань <" },
                      { v: "booking_above", l: "бронювань >" },
                    ].map(o => (
                      <button key={o.v} type="button" role="radio" className="m-ghost" aria-checked={condType === o.v} onClick={() => setCondition(o.v, condThreshold)}>{o.l}</button>
                    ))}
                  </div>
                  {condType !== "none" && (
                    <label className="m-field m-set-days">
                      <span>поріг, %</span>
                      <input type="number" inputMode="numeric" value={condThreshold} onChange={(e) => setCondition(condType, e.target.value)} />
                    </label>
                  )}
                </div>
              )}
              {flags.map(({ f, l, hint }) => (
                <div key={f} className="m-ev-switch-row">
                  <span className="m-set-main">
                    <span className="m-b">{l}</span>
                    <span className="m-c">{hint}</span>
                  </span>
                  <button type="button" role="switch" className="m-switch" aria-checked={!!draft[f]} aria-label={l}
                    onClick={() => setDraft({ ...draft, [f]: !draft[f] })} />
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="mt-4 space-y-4">
      {/* Type selector */}
      <div className="grid grid-cols-3 gap-1.5 p-1 rounded-full bg-black/5">
        {FREQS.map(f => (
          <button
            key={f.v}
            type="button"
            onClick={() => setFreq(f.v)}
            className={`h-9 rounded-full text-[12.5px] font-medium transition-all ${freq === f.v ? 'bg-[#F1EEE7] text-[#1A1717] shadow-sm' : 'text-[#1A1717]/55 hover:text-[#1A1717]'}`}
          >{f.l}</button>
        ))}
      </div>

      <Input
        value={draft.name || ""}
        onChange={(e) => setDraft({ ...draft, name: e.target.value })}
        placeholder="назва"
        className="form-input"
      />

      <div>
        <div className="text-[11px] font-medium uppercase tracking-wider text-[#1A1717]/50 mb-1.5">виконавець</div>
        <div className="grid grid-cols-3 gap-2">
          {COLS.map(c => (
            <button key={c.v} type="button"
              onClick={() => setDraft({ ...draft, column: c.v })}
              className={`h-10 rounded-full text-sm font-medium transition-colors ${draft.column === c.v ? 'bg-[#1A1717] text-[#F6F5F1]' : 'bg-[#F1EEE7] ring-1 ring-transparent hover:bg-black/5'}`}
            >{c.l}</button>
          ))}
        </div>
      </div>

      {freq !== "daily" && (
        <div>
          <div className="text-[11px] font-medium uppercase tracking-wider text-[#1A1717]/50 mb-1.5">
            {freq === "event" ? "за скільки днів до події" : "за скільки днів від початку місяця"}
          </div>
          <Input type="number" value={draft.days_before ?? 0}
            onChange={(e) => setDraft({ ...draft, days_before: parseInt(e.target.value) || 0 })}
            className="form-input" />
        </div>
      )}

      {/* Collapsible details */}
      <button type="button"
        onClick={() => setShowDetails(s => !s)}
        className="w-full flex items-center justify-between px-3 py-2 rounded-lg hover:bg-black/[0.03] text-[12.5px] font-medium text-[#1A1717]/65 transition-colors"
      >
        <span>деталі (умови, прапорці)</span>
        <ChevronDown className={`w-3.5 h-3.5 transition-transform ${showDetails ? 'rotate-180' : ''}`} />
      </button>

      {showDetails && (
        <div className="pl-3 space-y-3 border-l-2 border-black/10">
          {freq === "event" && (
            <div>
              <div className="text-[11px] font-medium uppercase tracking-wider text-[#1A1717]/50 mb-1.5">умова показу</div>
              <div className="grid grid-cols-3 gap-1.5 mb-2">
                {[
                  { v: "none", l: "завжди" },
                  { v: "booking_below", l: "бронювань <" },
                  { v: "booking_above", l: "бронювань >" },
                ].map(o => (
                  <button key={o.v} type="button"
                    onClick={() => setCondition(o.v, condThreshold)}
                    className={`h-9 rounded-full text-[12px] font-medium transition-colors ${condType === o.v ? 'bg-[#1A1717] text-[#F6F5F1]' : 'bg-[#F1EEE7] ring-1 ring-transparent hover:bg-black/5'}`}
                  >{o.l}</button>
                ))}
              </div>
              {condType !== "none" && (
                <div className="flex items-center gap-2">
                  <Input type="number" value={condThreshold}
                    onChange={(e) => setCondition(condType, e.target.value)}
                    className="form-input" />
                  <span className="text-sm text-secondary">%</span>
                </div>
              )}
            </div>
          )}
          {freq === "event" && [
            { f: "is_announcement",    l: "анонс — зсув на постинговий день" },
            { f: "is_teamwork",        l: "тімворк — тільки студійні дні" },
            { f: "series_master_only", l: "лише на батьківській події серії" },
          ].map(({f,l}) => (
            <label key={f} className="flex items-center gap-2.5 px-2 py-1.5 rounded-lg hover:bg-black/[0.03] cursor-pointer">
              <input type="checkbox" checked={!!draft[f]}
                onChange={(e) => setDraft({ ...draft, [f]: e.target.checked })}
                className="w-4 h-4 accent-[#1A1717]" />
              <span className="text-[13px]">{l}</span>
            </label>
          ))}
          {freq !== "event" && (
            <label className="flex items-center gap-2.5 px-2 py-1.5 rounded-lg hover:bg-black/[0.03] cursor-pointer">
              <input type="checkbox" checked={!!draft.is_teamwork}
                onChange={(e) => setDraft({ ...draft, is_teamwork: e.target.checked })}
                className="w-4 h-4 accent-[#1A1717]" />
              <span className="text-[13px]">тімворк — тільки студійні дні</span>
            </label>
          )}
        </div>
      )}
    </div>
  );
};

const SettingsPage = () => {
  const { refreshSMMTasksDefinition, refreshEvents, allTaskDefs } = useApp();
  const [activeTab, setActiveTab] = useState("management");
  const [section, setSection] = useState("connections");
  const [showAddDialog, setShowAddDialog] = useState(false);
  const [showEditDialog, setShowEditDialog] = useState(false);
  const [editingReminder, setEditingReminder] = useState(null);
  const [newReminder, setNewReminder] = useState({ name: "", days_before: 7, icon: "bell" });
  const [editingSMM, setEditingSMM] = useState(null);
  const [showEditSMMDialog, setShowEditSMMDialog] = useState(false);
  const isMobile = useIsMobileLayout();

  const handleSaveTaskDef = async () => {
    if (!editingReminder?.name?.trim()) return;
    const freq = editingReminder.frequency || "event";
    const payload = {
      name: editingReminder.name,
      days_before: parseInt(editingReminder.days_before) || 0,
      column: editingReminder.column,
      frequency: freq,
      is_teamwork: !!editingReminder.is_teamwork,
    };
    if (freq === "event") {
      payload.is_announcement = !!editingReminder.is_announcement;
      payload.series_master_only = !!editingReminder.series_master_only;
      payload.condition = editingReminder.condition || null;
    }
    try { await api.editTaskDef(editingReminder.id, payload); toast.success("збережено!"); refreshSMMTasksDefinition(); refreshEvents(); setShowEditDialog(false); }
    catch { toast.error("помилка"); }
  };
  const afterTaskDefChange = () => { refreshSMMTasksDefinition(); refreshEvents(); };

  if (!isMobile) {
    return (
      <div className="desktop-dashboard">
        <DesktopScreenHeader title="налаштування" />
        <SettingsContent />
      </div>
    );
  }

  const M_TABS = [
    { v: "management", l: "менеджмент" },
    { v: "smm",        l: "smm" },
    { v: "marketing",  l: "во" },
  ];
  const LEADS = {
    management: "завдання менеджменту для кожної події",
    smm: "автоматичні завдання для smm команди",
    marketing: "завдання во для кожної події",
  };
  const freqLabel = (task) => {
    const f = task.frequency || "event";
    if (f === "daily") return "щоденно";
    if (f === "monthly") return `щомісяця · за ${task.days_before} ${pluralUa(Number(task.days_before) || 0, "день", "дні", "днів")}`;
    return `за ${task.days_before} ${pluralUa(Number(task.days_before) || 0, "день", "дні", "днів")}`;
  };
  const openEdit = (task) => {
    if (activeTab === "management") { setEditingReminder({ ...task, column: task.column || "management" }); setShowEditDialog(true); }
    else if (activeTab === "smm") { setEditingSMM({ ...task, column: task.column || "smm", icon: task.icon || SMM_ICONS[task.id] || "instagram" }); setShowEditSMMDialog(true); }
    else { setEditingSMM({ ...task, column: task.column || "marketing", icon: task.icon || "circle" }); setShowEditSMMDialog(true); }
  };
  const openAdd = () => { setNewReminder({ name: "", days_before: 7, column: activeTab, frequency: "event", is_announcement: false, is_teamwork: false, series_master_only: false, condition: null }); setShowAddDialog(true); };
  const buildPayload = (d) => {
    const freq = d.frequency || "event";
    const payload = { name: d.name, days_before: parseInt(d.days_before) || 0, column: d.column || activeTab, frequency: freq, is_teamwork: !!d.is_teamwork };
    if (freq === "event") {
      payload.is_announcement = !!d.is_announcement;
      payload.series_master_only = !!d.series_master_only;
      payload.condition = d.condition || null;
    }
    return payload;
  };
  const handleCreateMobile = async () => {
    if (!newReminder.name?.trim()) return;
    try {
      await api.createTaskDef(buildPayload(newReminder));
      toast.success("додано!");
      refreshSMMTasksDefinition();
      refreshEvents();
      setShowAddDialog(false);
      setNewReminder({ name: "", days_before: 7, column: activeTab, frequency: "event", is_announcement: false, is_teamwork: false, series_master_only: false, condition: null });
    } catch { toast.error("помилка"); }
  };
  const handleSaveSMMMobile = async () => {
    if (!editingSMM) return;
    try { await api.editTaskDef(editingSMM.id, buildPayload(editingSMM)); toast.success("збережено!"); refreshSMMTasksDefinition(); refreshEvents(); setShowEditSMMDialog(false); }
    catch { toast.error("помилка"); }
  };
  const tasks = [...(allTaskDefs[activeTab] || [])].sort((a, b) => b.days_before - a.days_before);
  const renderSheet = ({ open, onOpenChange, title, desc, draft, setDraft, submitLabel, onSubmit, deleteTask }) => (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent hideClose className="m-sheet m-set-sheet sm:max-w-md" onOpenAutoFocus={(e) => e.preventDefault()}>
        <div className="m-sheet-head">
          <DialogTitle className="m-sec">{title}</DialogTitle>
          <button type="button" className="m-ico" style={{ marginRight: -12 }} onClick={() => onOpenChange(false)} aria-label="закрити"><X strokeWidth={1.5} /></button>
        </div>
        <DialogDescription className="m-c">{desc}</DialogDescription>
        {draft && <TaskDefEditor mui draft={draft} setDraft={setDraft} />}
        <div className="m-set-footer">
          <button type="button" className="m-btn" onClick={onSubmit} disabled={!draft?.name?.trim()}>{submitLabel}</button>
          {deleteTask && <DeleteTaskDefButton mui task={deleteTask} afterChange={afterTaskDefChange} onDeleted={() => onOpenChange(false)} />}
        </div>
      </DialogContent>
    </Dialog>
  );

  return (
    <div className="m-ui" data-testid="settings-mobile">
      <div className="m-page">
        <h1 className="m-d">налаштування</h1>
        <SettingsSections value={section} onChange={setSection} mobile />
        {section === "connections" && <SettingsConnections mobile />}
        {section === "unpaid" && <UnpaidBookingsSection />}
        {section === "tasks" && (
          <>
            <div className="m-tabs m-set-tabs" role="group" aria-label="команди">
              {M_TABS.map(t => (
                <button key={t.v} type="button" className={`m-tab${activeTab === t.v ? " is-active" : ""}`} aria-pressed={activeTab === t.v} onClick={() => setActiveTab(t.v)}>{t.l}</button>
              ))}
            </div>
            <p className="m-c m-set-lead">{LEADS[activeTab]}</p>
            <div className="m-list m-set-list">
              {tasks.map(task => (
                <button key={task.id} type="button" className="m-row m-set-row" onClick={() => openEdit(task)}>
                  <span className="m-set-main">
                    <span className="m-b">{task.name}</span>
                    <span className="m-c">
                      {freqLabel(task)}
                      {task.is_announcement ? " · анонс" : ""}
                      {task.is_teamwork ? " · тімворк" : ""}
                    </span>
                  </span>
                  <ChevronRight className="m-more-chev" strokeWidth={1.5} aria-hidden="true" />
                </button>
              ))}
            </div>
            {tasks.length === 0 && <p className="m-c m-set-empty">немає завдань</p>}
            <button type="button" className="m-txt m-set-add" onClick={openAdd}>
              <Plus strokeWidth={1.5} aria-hidden="true" />новий таск
            </button>
          </>
        )}

      </div>

      {renderSheet({ open: showAddDialog, onOpenChange: setShowAddDialog, title: "новий таск", desc: "система створюватиме його автоматично для кожної події", draft: newReminder, setDraft: setNewReminder, submitLabel: "створити", onSubmit: handleCreateMobile })}
      {renderSheet({ open: showEditDialog, onOpenChange: setShowEditDialog, title: "редагувати таск", desc: "зміни записуються в історію—можна відкотити", draft: editingReminder, setDraft: setEditingReminder, submitLabel: "зберегти", onSubmit: handleSaveTaskDef, deleteTask: editingReminder })}
      {renderSheet({ open: showEditSMMDialog, onOpenChange: setShowEditSMMDialog, title: "редагувати таск", desc: "зміни записуються в історію—можна відкотити", draft: editingSMM, setDraft: setEditingSMM, submitLabel: "зберегти", onSubmit: handleSaveSMMMobile, deleteTask: editingSMM })}

      <BottomNav />
    </div>
  );
};

// Archive Content Component - 4 columns with week/month accordions
const ArchiveContent = ({ archive, completedSMMTasksDesktop, archivedEvents, standaloneTasks, handleRestoreTask, handleRestoreEvent, refreshEvents }) => {
  const [expandedWeeks, setExpandedWeeks] = useState({});

  // Helper to get week key from date
  const getWeekKey = (dateStr) => {
    const date = new Date(dateStr);
    const startOfWeek = new Date(date);
    startOfWeek.setDate(date.getDate() - date.getDay() + 1); // Monday
    return startOfWeek.toISOString().split('T')[0];
  };

  // Helper to get current week key
  const currentWeekKey = getWeekKey(new Date().toISOString());

  // Group items by week
  const groupByWeek = (items, dateField) => {
    const groups = {};
    items.forEach(item => {
      const dateStr = item[dateField] || item.completed_at || item.date;
      if (!dateStr) return;
      const weekKey = getWeekKey(dateStr);
      if (!groups[weekKey]) groups[weekKey] = [];
      groups[weekKey].push(item);
    });
    return Object.entries(groups).sort((a, b) => b[0].localeCompare(a[0]));
  };

  // Format week range
  const formatWeekRange = (weekKey) => {
    const start = new Date(weekKey);
    const end = new Date(start);
    end.setDate(start.getDate() + 6);
    const startDay = start.getDate();
    const endDay = end.getDate();
    const month = UK_MONTHS_SHORT[start.getMonth()];
    const endMonth = UK_MONTHS_SHORT[end.getMonth()];
    if (start.getMonth() === end.getMonth()) {
      return `${startDay}—${endDay} ${month}`;
    }
    return `${startDay} ${month} — ${endDay} ${endMonth}`;
  };

  const toggleWeek = (columnKey, weekKey) => {
    const key = `${columnKey}-${weekKey}`;
    setExpandedWeeks(prev => ({ ...prev, [key]: !prev[key] }));
  };

  const isExpanded = (columnKey, weekKey) => {
    const key = `${columnKey}-${weekKey}`;
    return expandedWeeks[key] ?? (weekKey === currentWeekKey);
  };

  // Filter by team role
  const smmTasks = completedSMMTasksDesktop.filter(t => normalizeAssignee(t.assignee || t.color, "") === 'smm');
  const managerTasks = [...archive.filter(item => !item.is_standalone || standaloneTasks.find(t => t.id === item.event_id)?.type !== "smm"),
    ...completedSMMTasksDesktop.filter(t => normalizeAssignee(t.assignee || t.color, "manager") === 'manager' || t.color === 'standard')];
  const marketerTasks = completedSMMTasksDesktop.filter(t => normalizeAssignee(t.assignee || t.color, "") === 'marketer' || t.color === 'orange');

  const smmByWeek = groupByWeek(smmTasks, 'completed_at');
  const managerByWeek = groupByWeek(managerTasks, 'completed_at');
  const marketerByWeek = groupByWeek(marketerTasks, 'completed_at');
  const eventsByWeek = groupByWeek(archivedEvents, 'date');

  const renderArchiveColumn = (title, colorHex, weekGroups, columnKey, renderItem) => (
    <div className="desktop-column">
      <div className="flex items-center justify-between px-4 py-3">
        <span className="text-sm font-semibold tracking-wide" style={colorHex ? {color: colorHex} : {}}>{title}</span>
      </div>
      <div className="column-content">
        {weekGroups.length === 0 ? (
          <p className="text-secondary text-sm py-4 text-center">порожньо</p>
        ) : (
          weekGroups.map(([weekKey, items]) => (
            <div key={weekKey} className="mb-3">
              <button
                className="flex items-center justify-between w-full text-left py-2 text-sm font-medium text-secondary hover:text-primary"
                onClick={() => toggleWeek(columnKey, weekKey)}
              >
                <span>{formatWeekRange(weekKey)}</span>
                <div className="flex items-center gap-2">
                  <span className="text-xs bg-gray-100 px-2 py-0.5 rounded">{items.length}</span>
                  <ChevronDown className={`w-4 h-4 transition-transform ${isExpanded(columnKey, weekKey) ? "rotate-180" : ""}`} />
                </div>
              </button>
              {isExpanded(columnKey, weekKey) && (
                <div className="space-y-1 pt-2">
                  {items.map((item, idx) => renderItem(item, idx))}
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );

  return (
    <div className="desktop-columns-4">
      {/* ПОДІЇ */}
      {renderArchiveColumn("ПОДІЇ", null, eventsByWeek, "events", (event, idx) => (
        <div key={event.id || idx} className="event-card-desktop">
          <div className="date-badge-desktop">
            <span className="date-badge-month">{UK_MONTHS_SHORT[new Date(event.date).getMonth()]}</span>
            <span className="date-badge-day">{new Date(event.date).getDate()}</span>
          </div>
          <div className="flex-1 min-w-0">
            <p className="font-semibold text-sm">{event.title}</p>
            <p className="text-xs text-secondary">{event.price} ₴</p>
            {event.sync_status === "action" && <EventSyncState event={event} refresh={refreshEvents} />}
          </div>
          {event.cancelled ? (
            <button className="restore-btn cancelled" onClick={() => handleRestoreEvent(event.id)} title="відновити">
              <RotateCcw className="w-4 h-4" />
            </button>
          ) : (
            <span className="text-xs text-secondary">минула</span>
          )}
        </div>
      ))}

      {/* MANAGER */}
      {renderArchiveColumn("менеджер", null, managerByWeek, "manager", (item, idx) => {
        const IconComponent = getIconComponent(item.icon || "check");
        return (
          <div key={idx} className="task-item">
            <div className="task-icon"><IconComponent /></div>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium">{item.task_name || item.reminder_name}</p>
              <p className="text-xs text-secondary">{item.event_title}</p>
            </div>
            <button className="restore-btn" onClick={() => handleRestoreTask(item)} title="відновити">
              <RotateCcw className="w-4 h-4" />
            </button>
          </div>
        );
      })}

      {/* SMM */}
      {renderArchiveColumn("smm", null, smmByWeek, "smm", (item, idx) => {
        const IconComponent = getIconComponent(item.icon || "instagram");
        return (
          <div key={idx} className="task-item">
            <div className="task-icon emerald"><IconComponent /></div>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium">{item.task_name || item.reminder_name}</p>
              <p className="text-xs text-secondary">{item.event_title}</p>
            </div>
            <button className="restore-btn" onClick={async () => {
              try {
                await api.completeSMMTask({ event_id: item.event_id, task_id: item.task_id, completed: false });
                refreshEvents();
                toast.success("відновлено");
              } catch { toast.error("помилка"); }
            }} title="відновити">
              <RotateCcw className="w-4 h-4" />
            </button>
          </div>
        );
      })}

      {/* Marketer */}
      {renderArchiveColumn("во", null, marketerByWeek, "marketer", (item, idx) => {
        const IconComponent = getIconComponent(item.icon || "instagram");
        return (
          <div key={idx} className="task-item">
            <div className="task-icon orange"><IconComponent /></div>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium">{item.task_name || item.reminder_name}</p>
              <p className="text-xs text-secondary">{item.event_title}</p>
            </div>
            <button className="restore-btn" onClick={async () => {
              try {
                await api.completeSMMTask({ event_id: item.event_id, task_id: item.task_id, completed: false });
                refreshEvents();
                toast.success("відновлено");
              } catch { toast.error("помилка"); }
            }} title="відновити">
              <RotateCcw className="w-4 h-4" />
            </button>
          </div>
        );
      })}
    </div>
  );
};

// Desktop Dashboard
const getTaskDragKey = (task) => `${task.event_id}::${task.task_id || task.reminder_id}`;
const getTaskDate = (task) => task.task_date || task.reminder_date || task.date || "";
const getTaskOrder = (task) => Number(task.order || 0);

// Wraps a task render in a draggable handle.
const DraggableTask = ({ task, children, onDragStart, onDragMove, onDragEnd, onDropAtPointer }) => {
  const dragStateRef = useRef(null);
  const suppressClickRef = useRef(false);

  const cleanupPointerDrag = () => {
    window.removeEventListener("pointermove", handlePointerMove);
    window.removeEventListener("pointerup", handlePointerUp);
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
  };

  const buildDropData = (clientX, clientY) => {
    const dropEl = document.elementFromPoint(clientX, clientY)?.closest("[data-task-drop-type]");
    if (!dropEl) return null;
    const type = dropEl.dataset.taskDropType;
    if (type === "task") return { type, taskKey: dropEl.dataset.taskKey };
    if (type === "date") return { type, assignee: dropEl.dataset.assignee, date: dropEl.dataset.date };
    if (type === "column") return { type, assignee: dropEl.dataset.assignee };
    return null;
  };

  const handlePointerMove = (e) => {
    const state = dragStateRef.current;
    if (!state) return;
    const distance = Math.hypot(e.clientX - state.startX, e.clientY - state.startY);
    if (!state.dragging && distance >= 6) {
      state.dragging = true;
      suppressClickRef.current = true;
      document.body.style.cursor = "grabbing";
      document.body.style.userSelect = "none";
      onDragStart(task, { x: e.clientX, y: e.clientY });
    }
    if (state.dragging) onDragMove({ x: e.clientX, y: e.clientY, over: buildDropData(e.clientX, e.clientY) });
  };

  const handlePointerUp = (e) => {
    const state = dragStateRef.current;
    cleanupPointerDrag();
    dragStateRef.current = null;
    if (state?.dragging) {
      const dropData = buildDropData(e.clientX, e.clientY);
      if (dropData) onDropAtPointer(dropData, task);
      onDragEnd();
      setTimeout(() => { suppressClickRef.current = false; }, 0);
    }
  };

  return (
    <div
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        if (e.target.closest("button:not(.dsk-task-main),a,input,textarea,select,[role='button']")) return;
        dragStateRef.current = { startX: e.clientX, startY: e.clientY, dragging: false };
        window.addEventListener("pointermove", handlePointerMove);
        window.addEventListener("pointerup", handlePointerUp);
      }}
      onClickCapture={(e) => {
        if (!suppressClickRef.current) return;
        e.preventDefault();
        e.stopPropagation();
      }}
      style={{
        opacity: 1,
        cursor: 'grab',
        touchAction: 'none',
      }}
    >
      {children}
    </div>
  );
};

const DroppableTaskTarget = ({ task, children, isOver }) => {
  return (
    <div
      data-task-drop-type="task"
      data-task-key={getTaskDragKey(task)}
      className={isOver ? "is-drop-over" : ""}
    >
      {children}
    </div>
  );
};

const DroppableDateSection = ({ assignee, date, children, isOver, className = "" }) => {
  return (
    <div
      data-task-drop-type="date"
      data-assignee={assignee}
      data-date={date}
      className={`${className} ${isOver ? "is-drop-over" : ""}`.trim()}
    >
      {children}
    </div>
  );
};

// Team Column Component - reusable for SMM, Manager, Marketer
const TeamColumn = ({ name, tasks, colorClass, colorHex, onToggle, onEventClick, onStandaloneClick, onTaskEdit, onAddClick, onCleanupClick, overdueExpanded, setOverdueExpanded, soonExpanded, setSoonExpanded, smmTasksDefinition, columnAssignee, announcementOverlaps = {}, onOverlapClick, todayStr, onTaskDragStart, onTaskDragMove, onTaskDragEnd, onTaskDrop, dragOver }) => {
  const TaskRenderer = ({ task, showDate = false, isOverdue = false }) => {
    const colAssignee = columnAssignee || (colorClass === 'emerald' ? 'smm' : colorClass === 'orange' ? 'marketer' : 'manager');
    const taskDate = task.task_date || task.reminder_date;
    const isOverlapping = !!(taskDate && announcementOverlaps[taskDate]);
    const normalizedTask = {
      ...task,
      task_id: task.task_id || task.reminder_id,
      task_name: task.task_name || task.reminder_name,
      task_date: task.task_date || task.reminder_date,
      color: task.color || (colorClass === 'emerald' ? 'smm' : colorClass === 'orange' ? 'marketer' : 'manager'),
      assignee: normalizeAssignee(task.assignee, colAssignee),
      order: getTaskOrder(task),
      isOverlapping
    };
    return (
      <DroppableTaskTarget task={normalizedTask} isOver={dragOver?.type === "task" && dragOver.taskKey === getTaskDragKey(normalizedTask)}>
        <DraggableTask task={normalizedTask} onDragStart={onTaskDragStart} onDragMove={onTaskDragMove} onDragEnd={onTaskDragEnd} onDropAtPointer={onTaskDrop}>
          <SMMTaskItem
            key={`${normalizedTask.event_id}-${normalizedTask.task_id}`}
            task={normalizedTask}
            onToggle={onToggle}
            onEventClick={onEventClick}
            onStandaloneClick={onStandaloneClick}
            onTaskEdit={onTaskEdit}
            onOverlapClick={onOverlapClick}
            smmTasksDefinition={smmTasksDefinition}
            showDate={showDate}
            isOverdue={isOverdue}
          />
        </DraggableTask>
      </DroppableTaskTarget>
    );
  };

  const todayDone = tasks.today.filter(t => t.completed).length;
  const soonGroups = Object.entries(tasks.soon.reduce((groups, task) => {
    const dateKey = task.task_date || task.reminder_date;
    if (!groups[dateKey]) groups[dateKey] = [];
    groups[dateKey].push(task);
    return groups;
  }, {}));

  return (
    <div
      className={`desktop-column dsk-col ${dragOver?.type === "column" && dragOver.assignee === columnAssignee ? "is-drop-over" : ""}`}
      data-task-drop-type="column"
      data-assignee={columnAssignee}
    >
      <div className="dsk-colhead">
        <h2>{name}</h2>
        <button type="button" className="dsk-plus" onClick={onAddClick} title="нова задача" aria-label={`нова задача: ${name}`}><Plus aria-hidden="true" /></button>
      </div>
      <div className="column-content dsk-col-body">
        {tasks.overdue.length > 0 && (
          <div className="dsk-od">
            <button type="button" className="dsk-od-toggle" onClick={() => setOverdueExpanded(!overdueExpanded)} aria-expanded={overdueExpanded} title={overdueExpanded ? "згорнути протерміновані" : "показати протерміновані"}>
              <span className="dsk-od-n">{tasks.overdue.length}</span>
              <span className="dsk-od-t">протерміновано</span>
              <ChevronDown className={`dsk-od-chev ${overdueExpanded ? "is-open" : ""}`} aria-hidden="true" />
            </button>
            {onCleanupClick && (
              <button type="button" className="dsk-pill" onClick={onCleanupClick} title="почистити протерміновані таски">розібрати</button>
            )}
          </div>
        )}
        {tasks.overdue.length > 0 && overdueExpanded && (
          <div className="dsk-list">
            {tasks.overdue.map((t, i) => <TaskRenderer key={i} task={t} showDate isOverdue />)}
          </div>
        )}

        <div className="dsk-cap"><span>сьогодні</span><span>{todayDone} з {tasks.today.length}</span></div>
        <DroppableDateSection className="dsk-drop" assignee={columnAssignee} date={todayStr} isOver={dragOver?.type === "date" && dragOver.assignee === columnAssignee && dragOver.date === todayStr}>
          <div className="dsk-list">
            {tasks.today.length > 0 ? [...tasks.today].sort((a, b) => getTaskOrder(a) - getTaskOrder(b) || (a.completed ? 1 : 0) - (b.completed ? 1 : 0)).map((t) => (
              <TaskRenderer key={getTaskDragKey({ ...t, task_id: t.task_id || t.reminder_id })} task={t} />
            )) : <p className="dsk-empty">все зроблено</p>}
          </div>
        </DroppableDateSection>

        {tasks.soon.length > 0 && (
          <button type="button" className="dsk-cap dsk-cap-btn" onClick={() => setSoonExpanded(!soonExpanded)} aria-expanded={soonExpanded}>
            <span>незабаром</span>
            <span>{tasks.soon.length}<ChevronDown className={`dsk-cap-chev ${soonExpanded ? "is-open" : ""}`} aria-hidden="true" /></span>
          </button>
        )}
        {tasks.soon.length > 0 && soonExpanded && (
          <div className="dsk-list">
            {soonGroups.map(([date, dateTasks]) => (
              <DroppableDateSection key={date} className="dsk-drop-group" assignee={columnAssignee} date={date} isOver={dragOver?.type === "date" && dragOver.assignee === columnAssignee && dragOver.date === date}>
                {dateTasks.map((t) => (
                  <TaskRenderer key={getTaskDragKey({ ...t, task_id: t.task_id || t.reminder_id })} task={t} showDate />
                ))}
              </DroppableDateSection>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

// Persist task date/assignee/order — shared by desktop drag-n-drop and the overdue cleanup board
const persistTaskPlacementWith = async (standaloneTasks, task, assignee, date, order) => {
  if (task.is_standalone) {
    const full = standaloneTasks.find(t => t.id === task.event_id);
    if (!full) return;
    await api.updateStandaloneTaskFull(full.id, getStandaloneTaskPayload(full, {
      date,
      icon: full.icon || task.icon || "coffee",
      type: full.type || task.type || "regular",
      color: full.color || task.color || "standard",
      assignee,
      event_id: full.event_id || task.event_id_link || "",
      order,
    }));
    return;
  }
  const taskId = task.task_id || task.reminder_id;
  if (!taskId || taskId === "standalone") return;
  await api.updateEventTask(task.event_id, taskId, { date, assignee, order });
};

const getCleanupQuickActions = (task, todayStr) => {
  const date = getTaskDate(task);
  const tomorrow = shiftDateLocal(todayStr, 1);
  const plusTwo = shiftDateLocal(todayStr, 2);
  if (date === todayStr) {
    return [
      { label: "завтра", date: tomorrow },
      { label: "+2д", date: plusTwo },
    ];
  }
  if (date === tomorrow) {
    return [
      { label: "сьогодні", date: todayStr },
      { label: "+2д", date: plusTwo },
    ];
  }
  return [
    { label: "сьогодні", date: todayStr },
    { label: "завтра", date: tomorrow },
  ];
};

// Mobile task bottom sheet (new + edit) — used only by mobile Dashboard
const M_TASK_COLOR_MAP = {'manager':'#1A1717','red':'#FF8370','purple':'#9333EA','blue':'#3B82F6','orange':'#C4703D','emerald':'#059669','teal':'#14B8A6','smm':'#059669','pink':'#FF8370'};
const M_ASSIGNEE_CHIPS = TEAM_USER_OPTIONS.map(({ id, label }) => ({ v: id, l: label }));
const MobileTaskSheet = ({ mode, open, onOpenChange, task, setTask, todayStr, events = [], calendarOpen, setCalendarOpen, onSubmit, onDelete, positionChips = null, linkedEventTitle = '', onOpenEvent = null, testPrefix }) => {
  const [moreOpen, setMoreOpen] = useState(false);
  const [savingList, setSavingList] = useState(false);
  const isNew = mode === 'new';

  const dateChips = [
    { label: 'сьогодні', value: todayStr },
    { label: 'завтра', value: shiftDateLocal(todayStr, 1) },
    { label: '+3 дні', value: shiftDateLocal(todayStr, 3) },
    { label: 'тиждень', value: shiftDateLocal(todayStr, 7) },
  ];
  const isCustomDate = !dateChips.some(c => c.value === task.date);
  const sortedEvents = isNew ? [...events].filter(e => !e.cancelled).sort((a, b) => new Date(a.date) - new Date(b.date)) : [];
  const selectedEvent = isNew && task.event_id ? events.find(e => e.id === task.event_id) : null;
  const eventLabel = isNew
    ? (selectedEvent ? `${selectedEvent.title}, ${formatDateUkrainian(selectedEvent.date)}` : 'без події')
    : (linkedEventTitle || 'без події');
  const moreHint = 'колір, іконка, позиція';
  const options = <>
        <div className="m-c m-task-label">коли</div>
        <div className="m-chips">
          {dateChips.map(chip => (
            <button key={chip.label} type="button" className="m-ghost" aria-pressed={task.date === chip.value} onClick={() => { setTask({ ...task, date: chip.value }); setCalendarOpen(false); }}>{chip.label}</button>
          ))}
          <button type="button" className={`m-ghost ${isCustomDate ? '' : 'm-ghost--icon'}`} aria-pressed={isCustomDate} aria-label="інша дата" aria-expanded={calendarOpen} onClick={() => setCalendarOpen(!calendarOpen)}>
            <CalendarIcon className="w-[18px] h-[18px]" strokeWidth={1.5} />
            {isCustomDate && formatDateUkrainian(task.date)}
          </button>
        </div>
        {calendarOpen && <GardenDatePicker selected={parseYmdLocal(task.date)}
                           onSelect={(d) => { if (d) { setTask({ ...task, date: formatDateLocal(d) }); } setCalendarOpen(false); }} />}

        <div className="m-c m-task-label">{isNew ? "виконавець" : "кому"}</div>
        <div className="m-chips" role="radiogroup" aria-label="кому">
          {M_ASSIGNEE_CHIPS.map(opt => (
            <button key={opt.v} type="button" role="radio" className="m-ghost" aria-checked={normalizeAssignee(task.assignee, 'manager') === opt.v} onClick={() => setTask({ ...task, assignee: opt.v })}>{opt.l}</button>
          ))}
        </div>

        <div className="m-list m-task-more">
          {isNew ? (
            <label className="m-row m-task-row">
              <span className="m-b m-task-row-label">подія</span>
              <span className="m-c m-task-row-value m-ellipsis">{eventLabel}</span>
              <ChevronRight className="m-task-chev" strokeWidth={1.6} />
              <select className="m-task-row-select" value={task.event_id || ''} onChange={(e) => setTask({ ...task, event_id: e.target.value })} aria-label="подія" data-testid={`${testPrefix}-event`}>
                <option value="">без події</option>
                {sortedEvents.map(ev => {
                  const d = new Date(ev.date);
                  return <option key={ev.id} value={ev.id}>{`${d.getDate()} ${UK_MONTHS_NOMINATIVE[d.getMonth()]}—${ev.title}`}</option>;
                })}
              </select>
            </label>
          ) : onOpenEvent ? (
            <button type="button" className="m-row m-task-row" onClick={onOpenEvent} data-testid={`${testPrefix}-open-event`}>
              <span className="m-b m-task-row-label">подія</span>
              <span className="m-c m-task-row-value m-ellipsis">{eventLabel}</span>
              <ChevronRight className="m-task-chev" strokeWidth={1.6} />
            </button>
          ) : (
            <div className="m-row m-task-row">
              <span className="m-b m-task-row-label">подія</span>
              <span className="m-c m-task-row-value m-ellipsis">{eventLabel}</span>
            </div>
          )}
          {!isNew && <button type="button" className="m-row m-task-row" aria-expanded={moreOpen} onClick={() => setMoreOpen(!moreOpen)}>
            <span className="m-b m-task-row-label">ще налаштування</span>
            <span className="m-c m-task-row-value m-ellipsis">{moreHint}</span>
            <ChevronDown className="m-task-chev" strokeWidth={1.6} style={{ transform: moreOpen ? 'rotate(180deg)' : 'none' }} />
          </button>}
          {!isNew && moreOpen && (
            <div className="m-task-settings">
              <div className="m-c m-task-label">колір</div>
              <div className="m-task-swatches">
                {["manager", "red", "purple", "blue", "orange", "emerald", "teal"].map(c => (
                  <button key={c} type="button" className="m-task-swatch" aria-pressed={task.color === c} onClick={() => setTask({ ...task, color: c })} aria-label={c}><span style={{ background: M_TASK_COLOR_MAP[c] }} /></button>
                ))}
              </div>
              <div className="m-c m-task-label">іконка</div>
              <div className="m-task-icons">
                {TASK_ICONS.map(opt => { const IC = getIconComponent(opt.value); return (
                  <button key={opt.value} type="button" className="m-task-icon" aria-pressed={task.icon === opt.value} onClick={() => setTask({ ...task, icon: opt.value })} aria-label={opt.label}><IC /></button>
                ); })}
              </div>
              {positionChips && (
                <div data-testid={`${testPrefix}-position`}>
                  <div className="m-c m-task-label">позиція в дні</div>
                  <div className="m-grid-2 m-task-grid">
                    {positionChips.map(chip => (
                      <button key={chip.value} type="button" className="m-ghost" disabled={chip.disabled} aria-pressed={task._position === chip.value} style={chip.disabled ? { opacity: 0.4 } : undefined} onClick={() => setTask({ ...task, _position: task._position === chip.value ? null : chip.value })}>{chip.label}</button>
                    ))}
                  </div>
                </div>
              )}
              {onDelete && (
                <button type="button" className="m-btn m-btn--danger m-task-delete" onClick={onDelete} data-testid={`${testPrefix}-delete`}><Trash2 className="w-[18px] h-[18px]" strokeWidth={1.5} />видалити задачу</button>
              )}
            </div>
          )}
        </div>
        {isNew && <TeamworkTaskFields task={task} setTask={setTask} />}
  </>;
  return (
    <Dialog open={open} onOpenChange={value => { if (!savingList) onOpenChange(value); }}>
      <DialogContent onEscapeKeyDown={dismissInlineCalendar(calendarOpen, setCalendarOpen)} hideClose className={`m-sheet m-task-sheet sm:max-w-md ${isNew ? "vt-sheet" : ""}`} onOpenAutoFocus={(e) => e.preventDefault()}>
        <div className="m-sheet-head">
          <DialogTitle className="m-sec">{isNew ? 'нове завдання' : 'завдання'}</DialogTitle>
          <button type="button" className="m-ico" style={{ marginRight: -12 }} disabled={savingList} onClick={() => onOpenChange(false)} aria-label="закрити"><X strokeWidth={1.5} /></button>
        </div>
        <DialogDescription className="sr-only">{isNew ? 'створення завдання' : 'редагування завдання'}</DialogDescription>
        {isNew ? (
          <VoiceTasks onSavingChange={setSavingList} task={task} setTask={setTask} onDone={() => onOpenChange(false)} onSubmit={onSubmit}
            titleId={`${testPrefix}-input`} submitId={`${testPrefix}-save`}>
            {options}
          </VoiceTasks>
        ) : <>
        <textarea
          className="m-task-title"
          rows={2}
          autoFocus={isNew}
          aria-label="що треба зробити"
          placeholder="що треба зробити?"
          value={task.title}
          onChange={(e) => setTask({ ...task, title: e.target.value.replace(/\n/g, ' ') })}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return;
            e.preventDefault();
            if (e.ctrlKey || e.metaKey) onSubmit(); else e.currentTarget.blur();
          }}
          data-testid={`${testPrefix}-input`}
        />

        {task._isStandalone && <TaskNote task={task} setTask={setTask} />}
        {options}
        <button type="button" className="m-btn m-task-submit" onClick={onSubmit} disabled={task._dictatingNote || !task.title?.trim()} data-testid={`${testPrefix}-save`}>зберегти</button>
        </>}
      </DialogContent>
    </Dialog>
  );
};

// Overdue cleanup board («навести порядок в тасках») — shared by desktop dialog and mobile full-screen view
const OverdueCleanupBoard = ({ tasksByTeam, assignee, todayStr, onOpenTask, mobile = false, onClose }) => {
  const { standaloneTasks, refreshEvents, refreshStandaloneTasks } = useApp();
  const { pushUndo } = useUndo();
  const [cleanupDragTask, setCleanupDragTask] = useState(null);

  const cleanupColumns = useMemo(() => {
    const normalizeTask = (task, fallbackAssignee) => ({
      ...task,
      assignee: task.assignee || fallbackAssignee,
      task_id: task.task_id || task.reminder_id,
      task_name: task.task_name || task.reminder_name || task.title || "таск",
      task_date: getTaskDate(task),
      reminder_date: getTaskDate(task),
    });
    const activeGroups = tasksByTeam[assignee] || { overdue: [], today: [], soon: [] };
    const allTasks = [activeGroups.overdue, activeGroups.today, activeGroups.soon]
      .flat()
      .map(task => normalizeTask(task, assignee));
    const unique = new Map();
    allTasks.forEach(task => {
      const key = getTaskDragKey(task);
      if (!unique.has(key)) unique.set(key, task);
    });
    const dates = {
      backlog: [],
      yesterday: [],
      today: [],
      tomorrow: [],
    };
    const yesterday = shiftDateLocal(todayStr, -1);
    const tomorrow = shiftDateLocal(todayStr, 1);
    unique.forEach(task => {
      const date = getTaskDate(task);
      if (!date) return;
      if (date < yesterday) dates.backlog.push(task);
      else if (date === yesterday) dates.yesterday.push(task);
      else if (date === todayStr) dates.today.push(task);
      else if (date === tomorrow) dates.tomorrow.push(task);
    });
    const sortTasks = (items) => items.sort((a, b) => {
      const orderDiff = getTaskOrder(a) - getTaskOrder(b);
      if (orderDiff !== 0) return orderDiff;
      return (a.task_name || "").localeCompare(b.task_name || "");
    });
    return [
      { id: "backlog", label: "раніше", date: shiftDateLocal(todayStr, -2), items: sortTasks(dates.backlog), accent: "danger" },
      { id: "yesterday", label: "вчора", date: yesterday, items: sortTasks(dates.yesterday), accent: "warn" },
      { id: "today", label: "сьогодні", date: todayStr, items: sortTasks(dates.today), accent: "neutral" },
      { id: "tomorrow", label: "завтра", date: tomorrow, items: sortTasks(dates.tomorrow), accent: "neutral" },
    ];
  }, [assignee, tasksByTeam, todayStr]);

  const cleanupTotal = cleanupColumns.reduce((sum, col) => sum + col.items.length, 0);

  const handleCleanupReschedule = async (task, date) => {
    if (!task || !date) return;
    const previousDate = getTaskDate(task);
    const previousOrder = getTaskOrder(task);
    try {
      await persistTaskPlacementWith(standaloneTasks, task, task.assignee || "manager", date, previousOrder || 1000);
      pushUndo({ label: "перенесення таска", run: async () => { await persistTaskPlacementWith(standaloneTasks, task, task.assignee || "manager", previousDate, previousOrder); refreshStandaloneTasks(); refreshEvents(); } });
      toast.success("перенесено");
      refreshStandaloneTasks();
      refreshEvents();
    } catch {
      toast.error("не вдалось перенести");
    }
  };

  const handleCleanupDelete = async (task) => {
    if (!task) return;
    try {
      if (task.is_standalone) {
        const full = standaloneTasks.find(t => t.id === task.event_id);
        if (!full) return;
        await api.deleteStandaloneTask(full.id);
        pushUndo({ label: "видалення таска", run: async () => { await api.createStandaloneTask(getStandaloneTaskPayload(full)); refreshStandaloneTasks(); } });
        refreshStandaloneTasks();
      } else {
        const taskId = task.task_id || task.reminder_id;
        if (!task.event_id || !taskId || taskId === "standalone") return;
        await api.deleteEventTask(task.event_id, taskId);
        pushUndo({ label: "видалення таска", run: async () => { await api.updateEventTask(task.event_id, taskId, { color: task.color, icon: task.icon, title: task.task_name, assignee: task.assignee, date: getTaskDate(task), order: getTaskOrder(task), deleted: false }); refreshEvents(); } });
        refreshEvents();
      }
      toast.success("видалено");
    } catch {
      toast.error("не вдалось видалити");
    }
  };

  const handleCleanupDrop = async (column, event) => {
    event.preventDefault();
    const key = event.dataTransfer.getData("text/plain");
    const task = cleanupDragTask || cleanupColumns.flatMap(col => col.items).find(item => getTaskDragKey(item) === key);
    setCleanupDragTask(null);
    if (!task) return;
    await handleCleanupReschedule(task, column.date);
  };

  // ---- Mobile: list of overdue tasks («протерміновані») ----
  const [mHiddenKeys, setMHiddenKeys] = useState([]);
  useEffect(() => { setMHiddenKeys([]); }, [tasksByTeam]);
  const mSwipeRef = useRef(null);
  const [mSwipe, setMSwipe] = useState({ key: null, dx: 0 });

  if (mobile) {
    const deleteOneSilently = async (task) => {
      if (task.is_standalone) {
        const full = standaloneTasks.find(t => t.id === task.event_id);
        if (!full) return null;
        await api.deleteStandaloneTask(full.id);
        return async () => { await api.createStandaloneTask(getStandaloneTaskPayload(full)); };
      }
      const taskId = task.task_id || task.reminder_id;
      if (!task.event_id || !taskId || taskId === "standalone") return null;
      await api.deleteEventTask(task.event_id, taskId);
      return async () => { await api.updateEventTask(task.event_id, taskId, { color: task.color, icon: task.icon, title: task.task_name, assignee: task.assignee, date: getTaskDate(task), order: getTaskOrder(task), deleted: false }); };
    };
    const deleteMany = async (items) => {
      const keys = items.map(getTaskDragKey);
      setMHiddenKeys(prev => [...prev, ...keys]);
      try {
        const undos = (await Promise.all(items.map(deleteOneSilently))).filter(Boolean);
        if (undos.length) pushUndo({ label: "видалення таска", run: async () => { await Promise.all(undos.map(u => u())); refreshStandaloneTasks(); refreshEvents(); } });
        toast.success(items.length > 1 ? `видалено ${items.length}` : "видалено");
        refreshStandaloneTasks();
        refreshEvents();
      } catch {
        setMHiddenKeys(prev => prev.filter(k => !keys.includes(k)));
        toast.error("не вдалось видалити");
      }
    };
    const rescheduleMany = async (items, date) => {
      if (!items.length) return;
      const before = items.map(task => ({ task, date: getTaskDate(task), order: getTaskOrder(task) }));
      try {
        await Promise.all(before.map(({ task, order }) => persistTaskPlacementWith(standaloneTasks, task, task.assignee || "manager", date, order || 1000)));
        pushUndo({ label: "перенесення таска", run: async () => { await Promise.all(before.map(b => persistTaskPlacementWith(standaloneTasks, b.task, b.task.assignee || "manager", b.date, b.order))); refreshStandaloneTasks(); refreshEvents(); } });
        toast.success(items.length > 1 ? `перенесено ${items.length}` : "перенесено");
        refreshStandaloneTasks();
        refreshEvents();
      } catch {
        toast.error("не вдалось перенести");
      }
    };

    const tomorrowStr = shiftDateLocal(todayStr, 1);
    const groupRows = (items) => {
      const map = new Map();
      items.filter(t => !mHiddenKeys.includes(getTaskDragKey(t))).forEach(task => {
        const k = (task.task_name || "").trim().toLowerCase();
        if (!map.has(k)) map.set(k, []);
        map.get(k).push(task);
      });
      return [...map.values()].map(tasks => {
        const titles = [...new Set(tasks.map(t => t.event_title).filter(Boolean))];
        const dates = [...new Set(tasks.map(getTaskDate))].sort();
        let meta;
        if (titles.length > 2) meta = `${titles.slice(0, 2).join(", ")} і ще ${titles.length - 2}`;
        else if (titles.length) meta = titles.join(", ");
        else meta = dates.map(formatDateUkrainian).join(", ");
        return { key: tasks.map(getTaskDragKey).join("|"), tasks, meta };
      });
    };
    const overdueCols = cleanupColumns.filter(c => c.id === "backlog" || c.id === "yesterday");
    const groups = overdueCols
      .map(col => ({ id: col.id, label: col.id === "backlog" ? "раніше" : "вчора", rows: groupRows(col.items) }))
      .filter(g => g.rows.length);
    const allOverdue = groups.flatMap(g => g.rows.flatMap(r => r.tasks));
    const oldest = allOverdue.map(getTaskDate).sort()[0];
    const n = allOverdue.length;
    const word = n % 10 === 1 && n % 100 !== 11 ? "задача" : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? "задачі" : "задач";
    const roleGen = { manager: "менеджера", smm: "smm", fairy: "феєчки", marketer: "во" }[normalizeAssignee(assignee)] || "";

    const onTouchStart = (key) => (e) => { const t = e.touches[0]; mSwipeRef.current = { key, x: t.clientX, y: t.clientY, locked: null }; };
    const onTouchMove = (e) => {
      const s = mSwipeRef.current; if (!s) return;
      const t = e.touches[0]; const dx = t.clientX - s.x; const dy = t.clientY - s.y;
      if (s.locked === null && (Math.abs(dx) > 8 || Math.abs(dy) > 8)) s.locked = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
      if (s.locked === "x") setMSwipe({ key: s.key, dx: Math.min(0, dx) });
    };
    const onTouchEnd = (row) => () => {
      const s = mSwipeRef.current; mSwipeRef.current = null;
      if (s?.locked === "x" && mSwipe.key === row.key && mSwipe.dx < -96) deleteMany(row.tasks);
      setMSwipe({ key: null, dx: 0 });
    };

    return (
      <div className="m-cleanup">
        <div className="m-topbar m-cleanup-top">
          <button type="button" className="m-ico" onClick={onClose} aria-label="назад"><ChevronLeft strokeWidth={1.5} /></button>
        </div>
        <DialogTitle className="m-d m-cleanup-title">протерміновані</DialogTitle>
        <DialogDescription className="m-c m-cleanup-sub">
          {n ? `${n} ${word} ${roleGen}, найстаріша з ${formatDateUkrainian(oldest)}` : `протермінованих задач ${roleGen} немає`}
        </DialogDescription>
        {n > 0 && (
          <div className="m-grid-2 m-cleanup-bulk">
            <button type="button" className="m-ghost" onClick={() => rescheduleMany(allOverdue, todayStr)}>усі на сьогодні</button>
            <button type="button" className="m-ghost" onClick={() => rescheduleMany(allOverdue, tomorrowStr)}>усі на завтра</button>
          </div>
        )}
        {groups.map(group => (
          <section key={group.id}>
            <div className="m-sec-head">
              <h2 className="m-sec">{group.label}</h2>
              <span className="m-c">{group.rows.reduce((s, r) => s + r.tasks.length, 0)}</span>
            </div>
            <div className="m-list">
              {group.rows.map(row => {
                const first = row.tasks[0];
                const dx = mSwipe.key === row.key ? mSwipe.dx : 0;
                return (
                  <div key={row.key} className="m-cleanup-swipe" onTouchStart={onTouchStart(row.key)} onTouchMove={onTouchMove} onTouchEnd={onTouchEnd(row)} onTouchCancel={() => { mSwipeRef.current = null; setMSwipe({ key: null, dx: 0 }); }}>
                    <span className="m-cleanup-swipe-bg" aria-hidden="true" style={{ opacity: dx < -24 ? 1 : 0 }}>видалити</span>
                    <div className="m-row m-cleanup-row" style={{ transform: dx ? `translateX(${dx}px)` : undefined, transition: dx ? 'none' : 'transform .2s' }}>
                      <button type="button" className="m-cleanup-main" onClick={() => onOpenTask(first)}>
                        <div className="m-b">{first.task_name}{row.tasks.length > 1 && <span className="m-muted"> ×{row.tasks.length}</span>}</div>
                        <div className="m-c m-ellipsis">{row.meta}</div>
                      </button>
                      <button type="button" className="m-txt" onClick={() => rescheduleMany(row.tasks, todayStr)}>сьогодні</button>
                      <button type="button" className="m-txt" style={{ marginRight: -8 }} onClick={() => rescheduleMany(row.tasks, tomorrowStr)}>завтра</button>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        ))}
        {n > 0 && <div className="m-c m-cleanup-hint">свайп вліво видаляє задачу, її можна повернути</div>}
      </div>
    );
  }

  return (
    <div className="overdue-cleanup-page">
      <div className="overdue-cleanup-header">
        <div>
          <DialogTitle className="sr-only">протерміновані завдання</DialogTitle>
          <DialogDescription>Перетягни завдання на потрібний день або вибери «сьогодні» чи «завтра» на картці.</DialogDescription>
        </div>
        <div className={`overdue-cleanup-total ${cleanupTotal > 12 ? 'danger' : cleanupTotal > 7 ? 'warn' : ''}`}>
          {cleanupTotal > 12 ? 'багацько тасків' : `${cleanupTotal} тасків`}
        </div>
      </div>
      <div className="overdue-cleanup-board">
        {cleanupColumns.map((column) => {
          const overloaded = column.items.length > 5;
          return (
            <div
              key={column.id}
              className={`overdue-cleanup-column ${column.accent} ${overloaded ? 'overloaded' : ''}`}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => handleCleanupDrop(column, e)}
            >
              <div className="overdue-cleanup-column-head">
                <div>
                  <p>{column.label}</p>
                  <span>{column.id === "backlog" ? "до " : ""}{formatDateUkrainian(column.date)}{column.id === "backlog" ? " включно" : ""}</span>
                </div>
                <strong>{overloaded ? 'багацько тасків' : column.items.length}</strong>
              </div>
              <div className="overdue-cleanup-list">
                {column.items.length === 0 ? (
                  <div className="overdue-cleanup-empty">чисто</div>
                ) : column.items.map(task => {
                  const IconComponent = getIconComponent(task.icon);
                  return (
                    <div
                      key={getTaskDragKey(task)}
                      className="overdue-cleanup-card-shell"
                      draggable={!mobile}
                      onDragStart={(e) => { setCleanupDragTask(task); e.dataTransfer.setData('text/plain', getTaskDragKey(task)); }}
                      onDragEnd={() => setCleanupDragTask(null)}
                    >
                      <div className="overdue-cleanup-card">
                        <div className="overdue-cleanup-card-main">
                          <div className={`task-icon ${task.color || 'manager'}`}><IconComponent /></div>
                          <button type="button" onClick={() => onOpenTask(task)}>{task.task_name}</button>
                        </div>
                        {task.event_title && <p className="overdue-cleanup-card-event">{task.event_title}</p>}
                      </div>
                      <div className="overdue-cleanup-actions">
                        {getCleanupQuickActions(task, todayStr).map(action => (
                          <button key={action.label} type="button" onClick={() => handleCleanupReschedule(task, action.date)}><ArrowRight className="w-3.5 h-3.5" />{action.label}</button>
                        ))}
                        <button type="button" className="danger" onClick={() => handleCleanupDelete(task)} title="видалити таск" aria-label="видалити таск"><Trash2 className="w-3.5 h-3.5" /></button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};

// Day-off creation flow (shared by desktop header and mobile dashboard header)
const DayOffDialog = ({ open, onOpenChange, mobile = false }) => {
  const { refreshEvents } = useApp();
  const [dayOffForm, setDayOffForm] = useState({ assignee: "manager", date: formatDateLocal(new Date()) });
  const [dayOffPlan, setDayOffPlan] = useState(null); // {day_off, auto_shifts, needs_review}
  const [reviewChoices, setReviewChoices] = useState({}); // task_id -> chosen new_date or null=skip
  const [dayOffSubmitting, setDayOffSubmitting] = useState(false);
  const [dayOffAutoOpen, setDayOffAutoOpen] = useState(false);
  const chipSize = mobile ? "text-sm px-3.5 min-h-[44px]" : "text-xs px-2.5 py-1";
  const computeDayOffPlan = async () => {
    setDayOffSubmitting(true);
    try {
      const r = await api.createDayOff(dayOffForm);
      setDayOffPlan(r.data);
      // Pre-fill review choices with first suggested date for each chain item
      const choices = {};
      (r.data.needs_review || []).forEach(item => {
        choices[`${item.event_id}::${item.task_id}`] = item.suggested_dates?.[0] || null;
      });
      setReviewChoices(choices);
    } catch { toast.error("помилка створення вихідного"); }
    finally { setDayOffSubmitting(false); }
  };
  const applyDayOffPlan = async () => {
    setDayOffSubmitting(true);
    try {
      const shifts = [
        ...((dayOffPlan.auto_shifts || []).map(s => ({event_id: s.event_id, task_id: s.task_id, new_date: s.new_date, column: s.column}))),
        ...((dayOffPlan.needs_review || [])
          .filter(item => item.kind !== "fixed")
          .map(item => {
            const key = `${item.event_id}::${item.task_id}`;
            const chosen = reviewChoices[key];
            if (!chosen) return null;
            return {event_id: item.event_id, task_id: item.task_id, new_date: chosen, column: item.column};
          }).filter(Boolean)),
      ];
      const r = await api.applyDayOffShifts(dayOffPlan.day_off.id, {shifts});
      toast.success(`перенесено ${r.data.count} задач`);
      onOpenChange(false);
      setDayOffPlan(null);
      setReviewChoices({});
      refreshEvents();
    } catch { toast.error("помилка"); }
    finally { setDayOffSubmitting(false); }
  };
  const handleDayOffOpenChange = (o) => { onOpenChange(o); if (!o) { setDayOffPlan(null); setReviewChoices({}); setDayOffAutoOpen(false); } };

  if (mobile) {
    const roleLabel = { manager: "менеджер", smm: "smm", fairy: "феєчка", marketer: "во" };
    const autoShifts = dayOffPlan?.auto_shifts || [];
    const needsReview = dayOffPlan?.needs_review || [];
    return (
      <Dialog open={open} onOpenChange={handleDayOffOpenChange}>
        <DialogContent hideClose className="m-sheet m-task-sheet sm:max-w-md" onOpenAutoFocus={(e) => e.preventDefault()}>
          <div className="m-sheet-head">
            <DialogTitle className="m-sec">{dayOffPlan ? "перерозподіл задач" : "додати вихідний"}</DialogTitle>
            <button type="button" className="m-ico" style={{ marginRight: -12 }} onClick={() => handleDayOffOpenChange(false)} aria-label="закрити"><X strokeWidth={1.5} /></button>
          </div>
          {!dayOffPlan ? (
            <>
              <DialogDescription className="m-c">система запропонує перерозподіл задач цього дня</DialogDescription>
              <div className="m-c m-task-label">хто</div>
              <div className="m-chips" role="radiogroup" aria-label="хто">
                {Object.entries(roleLabel).map(([v, l]) => (
                  <button key={v} type="button" role="radio" className="m-ghost" aria-checked={dayOffForm.assignee === v} onClick={() => setDayOffForm({...dayOffForm, assignee: v})}>{l}</button>
                ))}
              </div>
              <label className="m-field m-dayoff-date">
                <span>коли</span>
                <GardenDateButton label="дата вихідного" value={dayOffForm.date} onChange={date => setDayOffForm({...dayOffForm, date})} />
              </label>
              <button type="button" className="m-btn m-task-submit" onClick={computeDayOffPlan} disabled={dayOffSubmitting}>
                {dayOffSubmitting ? "рахуємо..." : "далі—побачити перерозподіл"}
              </button>
            </>
          ) : (
            <>
              <DialogDescription className="m-c">
                вихідний {formatDateUkrainian(dayOffPlan.day_off.date)}, {roleLabel[dayOffPlan.day_off.assignee] || roleLabel.manager}
              </DialogDescription>
              {autoShifts.length > 0 && (
                <div className="m-list m-task-more">
                  <button type="button" className="m-row m-task-row" aria-expanded={dayOffAutoOpen} onClick={() => setDayOffAutoOpen(!dayOffAutoOpen)}>
                    <span className="m-b m-task-row-label">перенесено автоматично</span>
                    <span className="m-c m-task-row-value">{autoShifts.length}</span>
                    <ChevronDown className="m-task-chev" strokeWidth={1.6} style={{ transform: dayOffAutoOpen ? 'rotate(180deg)' : 'none' }} />
                  </button>
                  {dayOffAutoOpen && autoShifts.map(s => (
                    <div key={`${s.event_id}::${s.task_id}`} className="m-row">
                      <div className="m-cleanup-main">
                        <div className="m-b">{s.name}</div>
                        <div className="m-c m-ellipsis">{s.event_title}</div>
                      </div>
                      <span className="m-c">→ {formatDateUkrainian(s.new_date)}</span>
                    </div>
                  ))}
                </div>
              )}
              {needsReview.length > 0 && (
                <>
                  <div className="m-sec-head"><h3 className="m-sec">потребують твого рішення</h3><span className="m-c">{needsReview.length}</span></div>
                  <div className="m-list">
                    {needsReview.map(item => {
                      const key = `${item.event_id}::${item.task_id}`;
                      const choice = reviewChoices[key];
                      return (
                        <div key={key} className="m-dayoff-item">
                          <div className="m-b">{item.name}</div>
                          <div className="m-c">{item.event_title}</div>
                          {item.reason && <div className="m-c">{item.reason}</div>}
                          {item.kind === "fixed" ? (
                            <div className="m-c m-dayoff-fixed">залишається на {formatDateUkrainian(item.original_date)}—делегувати або зробити вручну</div>
                          ) : (
                            <div className="m-chips m-dayoff-chips">
                              {item.suggested_dates.map(d => (
                                <button key={d} type="button" className="m-ghost" aria-pressed={choice === d} onClick={() => setReviewChoices({...reviewChoices, [key]: d})}>{formatDateUkrainian(d)}</button>
                              ))}
                              <button type="button" className="m-ghost" aria-pressed={choice === null} onClick={() => setReviewChoices({...reviewChoices, [key]: null})}>не зміщати</button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </>
              )}
              {autoShifts.length === 0 && needsReview.length === 0 && (
                <div className="m-c m-dayoff-empty">на цей день не було активних задач—зміщувати нічого</div>
              )}
              <button type="button" className="m-btn m-task-submit" onClick={applyDayOffPlan} disabled={dayOffSubmitting}>
                {dayOffSubmitting ? "застосовуємо..." : "застосувати перерозподіл"}
              </button>
            </>
          )}
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Dialog open={open} onOpenChange={(o) => { onOpenChange(o); if (!o) { setDayOffPlan(null); setReviewChoices({}); } }}>
      <DialogContent className={mobile ? "max-w-[calc(100vw-24px)] !p-5" : "sm:max-w-md"} onOpenAutoFocus={mobile ? (e) => e.preventDefault() : undefined}>
        {!dayOffPlan ? (
          <>
            <DialogHeader>
              <DialogTitle>додати вихідний</DialogTitle>
              <DialogDescription>система запропонує перерозподіл задач цього дня</DialogDescription>
            </DialogHeader>
            <div className="mt-6 space-y-5">
              <div>
                <div className="text-[11px] font-medium uppercase tracking-wider text-[#1A1717]/50 mb-2">хто</div>
                <div className="grid grid-cols-3 gap-2">
                  {M_ASSIGNEE_CHIPS.map(opt => (
                    <button
                      key={opt.v}
                      type="button"
                      onClick={() => setDayOffForm({...dayOffForm, assignee: opt.v})}
                      className={`h-11 rounded-full text-sm font-medium transition-colors ${dayOffForm.assignee === opt.v ? 'bg-[#1A1717] text-[#F6F5F1]' : 'bg-[#F1EEE7] ring-1 ring-transparent hover:bg-black/5'}`}
                    >{opt.l}</button>
                  ))}
                </div>
              </div>
              <div>
                <div className="text-[11px] font-medium uppercase tracking-wider text-[#1A1717]/50 mb-2">коли</div>
                <Popover>
                  <PopoverTrigger asChild>
                    <button type="button" className="w-full h-12 px-4 rounded-xl bg-[#F1EEE7] border border-black/10 hover:border-[#1A1717]/30 transition-colors flex items-center gap-3 text-left">
                      <CalendarIcon className="w-4 h-4 text-[#1A1717]/60" />
                      <span className="text-sm">{formatDateUkrainian(dayOffForm.date)}</span>
                    </button>
                  </PopoverTrigger>
                  <PopoverContent className="w-auto p-2 z-[200]" align="start">
                    <GardenDatePicker selected={parseYmdLocal(dayOffForm.date)}
                      onSelect={(d) => { if (d) setDayOffForm({...dayOffForm, date: formatDateLocal(d)}); }} />
                  </PopoverContent>
                </Popover>
              </div>
            </div>
            <button
              onClick={async () => {
                setDayOffSubmitting(true);
                try {
                  const r = await api.createDayOff(dayOffForm);
                  setDayOffPlan(r.data);
                  // Pre-fill review choices with first suggested date for each chain item
                  const choices = {};
                  (r.data.needs_review || []).forEach(item => {
                    choices[`${item.event_id}::${item.task_id}`] = item.suggested_dates?.[0] || null;
                  });
                  setReviewChoices(choices);
                } catch { toast.error("помилка створення вихідного"); }
                finally { setDayOffSubmitting(false); }
              }}
              disabled={dayOffSubmitting}
              className="mt-7 w-full h-12 rounded-full bg-[#1A1717] text-[#F6F5F1] font-medium text-sm hover:bg-[#333333] disabled:opacity-50 transition-colors inline-flex items-center justify-center gap-2"
            >
              {dayOffSubmitting ? "рахуємо..." : "далі — побачити перерозподіл"}
            </button>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>перерозподіл задач</DialogTitle>
              <DialogDescription>
                вихідний {formatDateUkrainian(dayOffPlan.day_off.date)} • {getAssigneeLabel(dayOffPlan.day_off.assignee)}
              </DialogDescription>
            </DialogHeader>
            <div className="mt-5 space-y-4 max-h-[60vh] overflow-y-auto pr-1">
              {/* Auto-shifts (collapsed) */}
              {dayOffPlan.auto_shifts && dayOffPlan.auto_shifts.length > 0 && (
                <details className="rounded-xl bg-emerald-50 ring-1 ring-emerald-200 p-3">
                  <summary className="cursor-pointer text-sm font-medium text-emerald-900 select-none">
                    ✓ автоматично перенесено {dayOffPlan.auto_shifts.length} {dayOffPlan.auto_shifts.length === 1 ? "задачу" : "задач"}
                  </summary>
                  <div className="mt-3 space-y-1.5">
                    {dayOffPlan.auto_shifts.map(s => (
                      <div key={`${s.event_id}::${s.task_id}`} className="text-xs text-emerald-900/80 flex items-center gap-2">
                        <span>•</span>
                        <span className="flex-1 truncate"><b>{s.name}</b> — {s.event_title}</span>
                        <span className="tabular-nums opacity-70">→ {formatDateUkrainian(s.new_date)}</span>
                      </div>
                    ))}
                  </div>
                </details>
              )}
              {/* Needs review (expanded, highlighted) */}
              {dayOffPlan.needs_review && dayOffPlan.needs_review.length > 0 && (
                <div className="rounded-xl bg-amber-50 ring-1 ring-amber-300 p-4">
                  <div className="text-sm font-semibold text-amber-900 mb-3">⚠ потребують твого рішення ({dayOffPlan.needs_review.length})</div>
                  <div className="space-y-3">
                    {dayOffPlan.needs_review.map(item => {
                      const key = `${item.event_id}::${item.task_id}`;
                      const choice = reviewChoices[key];
                      return (
                        <div key={key} className="p-3 rounded-lg bg-[#F1EEE7]">
                          <div className="text-sm font-medium">{item.name}</div>
                          <div className="text-xs text-secondary mt-0.5">{item.event_title}</div>
                          <div className="text-xs text-amber-900/80 mt-1.5 italic">{item.reason}</div>
                          {item.kind === "fixed" ? (
                            <div className="mt-2 text-xs text-secondary">залишається на {formatDateUkrainian(item.original_date)} — делегувати або зробити вручну.</div>
                          ) : (
                            <div className="mt-2.5 flex flex-wrap gap-1.5">
                              {item.suggested_dates.map(d => (
                                <button key={d} type="button"
                                  onClick={() => setReviewChoices({...reviewChoices, [key]: d})}
                                  className={`${chipSize} rounded-full font-medium transition-colors ${choice === d ? 'bg-[#1A1717] text-[#F6F5F1]' : 'bg-black/5 hover:bg-black/10'}`}
                                >{formatDateUkrainian(d)}</button>
                              ))}
                              <button type="button"
                                onClick={() => setReviewChoices({...reviewChoices, [key]: null})}
                                className={`${chipSize} rounded-full font-medium transition-colors ${choice === null ? 'bg-[#1A1717] text-[#F6F5F1]' : 'bg-black/5 hover:bg-black/10'}`}
                              >не зміщати</button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
              {(!dayOffPlan.auto_shifts || dayOffPlan.auto_shifts.length === 0) &&
               (!dayOffPlan.needs_review || dayOffPlan.needs_review.length === 0) && (
                <div className="text-sm text-secondary text-center py-6">на цей день не було активних задач — зміщувати нічого</div>
              )}
            </div>
            <button
              onClick={async () => {
                setDayOffSubmitting(true);
                try {
                  const shifts = [
                    ...((dayOffPlan.auto_shifts || []).map(s => ({event_id: s.event_id, task_id: s.task_id, new_date: s.new_date, column: s.column}))),
                    ...((dayOffPlan.needs_review || [])
                      .filter(item => item.kind !== "fixed")
                      .map(item => {
                        const key = `${item.event_id}::${item.task_id}`;
                        const chosen = reviewChoices[key];
                        if (!chosen) return null;
                        return {event_id: item.event_id, task_id: item.task_id, new_date: chosen, column: item.column};
                      }).filter(Boolean)),
                  ];
                  const r = await api.applyDayOffShifts(dayOffPlan.day_off.id, {shifts});
                  toast.success(`перенесено ${r.data.count} задач`);
                  onOpenChange(false);
                  setDayOffPlan(null);
                  setReviewChoices({});
                  refreshEvents();
                } catch { toast.error("помилка"); }
                finally { setDayOffSubmitting(false); }
              }}
              disabled={dayOffSubmitting}
              className="mt-6 w-full h-12 rounded-full bg-[#1A1717] text-[#F6F5F1] font-medium text-sm hover:bg-[#333333] disabled:opacity-50 transition-colors"
            >
              {dayOffSubmitting ? "застосовуємо..." : "застосувати перерозподіл"}
            </button>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
};

const TASK_COLOR_LABELS = {
  manager: "вугільний", red: "кораловий", purple: "фіолетовий", smm: "зелений",
  blue: "синій", orange: "помаранчевий", pink: "рожевий", teal: "бірюзовий",
};

function TaskAppearance({ task, setTask }) {
  const update = (field, value) => setTask(previous => ({ ...previous, [field]: value }));
  return <>
    <fieldset className="vt-choices">
      <legend>іконка</legend>
      <div className="vt-icons">{TASK_ICONS.map(({ value, label, Icon }) =>
        <button type="button" key={value} aria-label={label} title={label} aria-pressed={task.icon === value}
          onClick={() => update("icon", value)} data-testid={`new-task-icon-${value}`}><Icon size={18} /></button>)}</div>
    </fieldset>
    <fieldset className="vt-choices">
      <legend>колір</legend>
      <div className="vt-colors">{Object.entries(TASK_COLOR_LABELS).map(([color, label]) =>
        <button type="button" key={color} aria-label={label} title={label} aria-pressed={(task.color || "manager") === color}
          onClick={() => update("color", color)} data-testid={`new-task-color-${color}`}><i style={{ background: M_TASK_COLOR_MAP[color] }} /></button>)}</div>
    </fieldset>
  </>;
}

const DesktopNewTaskFields = ({ task, setTask, events, onCalendar, onSave, onDone, onSavingChange }) => {
  const today = formatDateLocal(new Date());
  const days = [["сьогодні", 0], ["завтра", 1], ["+3д", 3], ["+1 тиж", 7]];
  const otherDate = !days.some(([, offset]) => shiftDateLocal(today, offset) === task.date);
  const update = (field, value) => setTask(previous => ({ ...previous, [field]: value }));
  return (
    <div className="dsk-new-task">
      <DialogTitle>нове завдання</DialogTitle>
      <VoiceTasks onSavingChange={onSavingChange} task={task} setTask={setTask} onDone={onDone} onSubmit={onSave}
        titleId="new-task-title" submitId="new-task-create">
      <fieldset><legend>коли</legend>
        <div className="task-days">
          {days.map(([label, offset]) => {
            const date = shiftDateLocal(today, offset);
            return <button key={offset} type="button" aria-pressed={task.date === date} onClick={() => update("date", date)}
              data-testid={`new-task-date-${label}`}>{label}</button>;
          })}
          <button type="button" aria-pressed={otherDate} onClick={onCalendar} data-testid="new-task-date-custom"><CalendarIcon size={16} />{otherDate ? formatDateUkrainian(task.date) : "інша"}</button>
        </div>
      </fieldset>
      <div className="task-assignment">
        <label className="task-field">виконавець
          <select value={task.assignee} onChange={e => update("assignee", e.target.value)}>
            {ASSIGNEE_OPTIONS.map(role => <option key={role.id} value={role.id}>{role.label}</option>)}
          </select>
        </label>
        <label className="task-field">подія
          <select value={task.event_id || ""} onChange={e => update("event_id", e.target.value)}>
            <option value="">без події</option>
            {events.filter(e => !e.cancelled).sort((a, b) => new Date(a.date) - new Date(b.date)).map(e =>
              <option key={e.id} value={e.id}>{formatDateUkrainian(e.date)} — {e.title}</option>)}
          </select>
        </label>
      </div>
      <TeamworkTaskFields task={task} setTask={setTask} />

      </VoiceTasks>
    </div>
  );
};

const DesktopDashboard = () => {
  const { events, settings, standaloneTasks, smmTasksDefinition, allTaskDefs, refreshEvents, refreshStandaloneTasks } = useApp();
  const { pushUndo } = useUndo();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const [showSettings, setShowSettings] = useState(false);
  const [showStats, setShowStats] = useState(false);
  const [showMoney, setShowMoney] = useState(false);
  const [showArchive, setShowArchive] = useState(false);
  const [archive, setArchive] = useState([]);
  const [overdueExpanded, setOverdueExpanded] = useState(false);
  const [soonExpanded, setSoonExpanded] = useState(false);
  const [smmOverdueExpanded, setSmmOverdueExpanded] = useState(false);
  const [smmSoonExpanded, setSmmSoonExpanded] = useState(false);
  const [selectedEvent, setSelectedEvent] = useState(null);
  const [showEventDetail, setShowEventDetail] = useState(false);
  const [cancelSeriesDialogFor, setCancelSeriesDialogFor] = useState(null); // event when series-cancel choice is needed
  // Series instances list — populated when an event detail opens that's part of a regular series
  const [seriesData, setSeriesData] = useState(null);
  const [seriesPickerOpen, setSeriesPickerOpen] = useState(false);
  // Day-off creation flow
  const [showDayOffDialog, setShowDayOffDialog] = useState(false);
  const [currentMonth, setCurrentMonth] = useState(new Date());
  const [savingList, setSavingList] = useState(false);
  const [showTaskDialog, setShowTaskDialog] = useState(false);
  const [showSMMTaskDialog, setShowSMMTaskDialog] = useState(false);
  const [dialogColumnName, setDialogColumnName] = useState("");
  const [showTaskCalendar, setShowTaskCalendar] = useState(false);
  const [showSMMCalendar, setShowSMMCalendar] = useState(false);
  const [newTask, setNewTask] = useState(() => ({ title: "", date: formatDateLocal(new Date()), icon: "coffee", color: "manager" }));
  const [newSMMTask, setNewSMMTask] = useState(() => ({ title: "", date: formatDateLocal(new Date()), icon: "instagram", color: "manager" }));
  const [selectedStandaloneTask, setSelectedStandaloneTask] = useState(null);
  const [showStandaloneTaskPopup, setShowStandaloneTaskPopup] = useState(false);
  const [editingStandaloneTask, setEditingStandaloneTask] = useState(null);
  const [showEditStandaloneDialog, setShowEditStandaloneDialog] = useState(false);
  const [showEditCalendar, setShowEditCalendar] = useState(false);
  const [reschedulingTaskDate, setReschedulingTaskDate] = useState(null);
  const [activeTab, setActiveTab] = useState('team'); // 'team' or 'events'
  const [announcementOverlaps, setAnnouncementOverlaps] = useState({});
  const [overlapResolverTask, setOverlapResolverTask] = useState(null);
  const [showOverdueCleanup, setShowOverdueCleanup] = useState(false);
  const [cleanupAssignee, setCleanupAssignee] = useState(() => normalizeAssignee(getActorUser(), "manager"));

  useStandaloneLink(standaloneTasks, setEditingStandaloneTask, setShowEditStandaloneDialog);

  useEffect(() => {
    const params = new URLSearchParams(location.search || "");
    if (params.get("overdue_cleanup") === "1") {
      setCleanupAssignee(normalizeAssignee(getActorUser(), "manager"));
      setShowOverdueCleanup(true);
    }
  }, [location.search]);

  // Fetch announcement overlaps
  useEffect(() => {
    axios.get(`${API}/smm/announcement-overlaps`).then(r => setAnnouncementOverlaps(r.data || {})).catch(() => {});
  }, [events]);

  // Expand states for each team column
  const [smmOverdue, setSMMOverdue] = useState(false);
  const [smmSoon, setSMMSoon] = useState(true);
  const [managerOverdue, setManagerOverdue] = useState(false);
  const [managerSoon, setManagerSoon] = useState(true);
  const [fairyOverdue, setFairyOverdue] = useState(false);
  const [fairySoon, setFairySoon] = useState(true);
  const [marketerOverdue, setVoOverdue] = useState(false);
  const [marketerSoon, setVoSoon] = useState(true);

  const today = useMemo(() => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; }, []);
  const todayFormatted = formatDateWithWeekday(today);
  const todayStr = formatDateLocal(today);
  const twoWeeksFromNow = new Date(today); twoWeeksFromNow.setDate(twoWeeksFromNow.getDate() + 14);
  const twoWeeksStr = formatDateLocal(twoWeeksFromNow);

  // Archived events: cancelled OR past
  const archivedEvents = useMemo(() => {
    return events.filter(e => {
      const eventDate = new Date(e.date);
      eventDate.setHours(0, 0, 0, 0);
      return e.cancelled || eventDate < today;
    }).sort((a, b) => new Date(b.date) - new Date(a.date));
  }, [events, today]);

  // Completed SMM tasks from events
  const completedSMMTasksDesktop = useMemo(() => {
    const completed = [];
    events.forEach(event => {
      Object.entries(event.completed_smm_tasks || {}).forEach(([taskId, isCompleted]) => {
        if (isCompleted && smmTasksDefinition.find(t => t.id === taskId)) {
          const taskInfo = smmTasksDefinition.find(t => t.id === taskId);
          completed.push({
            event_id: event.id,
            event_title: event.title,
            task_id: taskId,
            task_name: taskInfo.name,
            icon: SMM_ICONS[taskId] || "instagram"
          });
        }
      });
    });
    return completed;
  }, [events, smmTasksDefinition]);

  // Tasks
  const getTasks = useCallback(() => {
    if (!settings?.reminder_types) return { overdue: [], today: [], soon: [] };
    const overdueTasks = [], todayTasks = [], soonTasks = [];
    const reminderMap = {}; settings.reminder_types.forEach(rt => { reminderMap[rt.id] = rt; });

    events.forEach(event => {
      if (event.cancelled) return;
      const eventDate = new Date(event.date); eventDate.setHours(0, 0, 0, 0);
      if (eventDate < today) return;

      Object.entries(event.reminders || {}).forEach(([reminderId, reminderDateStr]) => {
        const reminderInfo = reminderMap[reminderId]; if (!reminderInfo) return;
        const reminderDate = new Date(reminderDateStr); reminderDate.setHours(0, 0, 0, 0);
        const ov = (event.task_overrides || {})[reminderId] || {};
        const task = { event_id: event.id, event_title: event.title, reminder_id: reminderId, reminder_name: ov.title || reminderInfo.name, reminder_date: reminderDateStr, icon: ov.icon || reminderInfo.icon, completed: !!(event.completed_tasks || {})[reminderId], is_standalone: false, color: ov.color, assignee: normalizeAssignee(ov.assignee, ""), order: ov.order || 0, _kind: "reminder" };

        if (reminderDateStr === todayStr) todayTasks.push(task);
        else if (reminderDate < today && !task.completed) overdueTasks.push(task);
        else if (reminderDate > today && reminderDateStr <= twoWeeksStr) soonTasks.push(task);
      });
    });

    standaloneTasks.filter(t => t.type !== "smm").forEach(task => {
      const taskDate = new Date(task.date); taskDate.setHours(0, 0, 0, 0);
      const linkedEvent = task.event_id ? events.find(event => event.id === task.event_id) : null;
      const baseTask = { event_id: task.id, event_title: linkedEvent?.title || "", reminder_id: "standalone", reminder_name: task.title, reminder_date: task.date, icon: task.icon || "coffee", completed: task.completed, is_standalone: true, color: task.color || "manager", type: task.type, event_id_link: task.event_id || "", order: task.order || 0, _kind: "standalone" };
      expandStandaloneTaskForAssignees(task, baseTask, "manager").forEach((t) => {
        if (task.date === todayStr) todayTasks.push(t);
        else if (taskDate < today && !task.completed) overdueTasks.push(t);
        else if (taskDate > today && task.date <= twoWeeksStr) soonTasks.push(t);
      });
    });

    soonTasks.sort((a, b) => new Date(a.reminder_date) - new Date(b.reminder_date));
    overdueTasks.sort((a, b) => new Date(a.reminder_date) - new Date(b.reminder_date));
    return { overdue: overdueTasks, today: todayTasks, soon: soonTasks };
  }, [events, settings, standaloneTasks, today, todayStr, twoWeeksStr]);

  // SMM Tasks
  const smmTasksMap = useMemo(() => { const map = {}; smmTasksDefinition.forEach(t => { map[t.id] = t; }); return map; }, [smmTasksDefinition]);

  const getSMMTasks = useCallback(() => {
    const overdueTasks = [], todayTasks = [], soonTasks = [];
    const processTasksDict = (event, tasksDict, completedDict, kind) => {
      Object.entries(tasksDict || {}).forEach(([taskId, taskDateStr]) => {
        const taskInfo = smmTasksMap[taskId]; if (!taskInfo) return;
        const taskDate = new Date(taskDateStr); taskDate.setHours(0, 0, 0, 0);
        const ov2 = (event.task_overrides || {})[taskId] || {};
        const task = { event_id: event.id, event_title: event.title, task_id: taskId, task_name: ov2.title || taskInfo.name, condition: taskInfo.condition, task_date: taskDateStr, completed: !!(completedDict || {})[taskId], color: ov2.color || taskInfo.color || "standard", icon: ov2.icon || taskInfo.icon, assignee: normalizeAssignee(ov2.assignee, kind === "marketing" ? "marketer" : "smm"), order: ov2.order || 0, _kind: kind };
        if (taskDateStr === todayStr) todayTasks.push(task);
        else if (taskDate < today && !task.completed) overdueTasks.push(task);
        else if (taskDate > today && taskDateStr <= twoWeeksStr) soonTasks.push(task);
      });
    };
    events.forEach(event => {
      if (event.cancelled) return;
      const eventDate = new Date(event.date); eventDate.setHours(0, 0, 0, 0);
      if (eventDate < today) return;
      processTasksDict(event, event.smm_tasks, event.completed_smm_tasks, "smm");
      processTasksDict(event, event.marketing_tasks, event.completed_marketing_tasks, "marketing");
    });

    // Add standalone tasks
    standaloneTasks.filter(t => t.type === "smm").forEach(task => {
      const taskDate = new Date(task.date); taskDate.setHours(0, 0, 0, 0);
      const linkedEvent = task.event_id ? events.find(event => event.id === task.event_id) : null;
      const baseTask = { event_id: task.id, event_title: linkedEvent?.title || "", task_id: "standalone", task_name: task.title, task_date: task.date, icon: task.icon || "instagram", completed: task.completed, is_standalone: true, color: task.color || "manager", type: task.type, event_id_link: task.event_id || "", order: task.order || 0, _kind: "standalone" };
      expandStandaloneTaskForAssignees(task, baseTask, "smm").forEach((t) => {
        if (task.date === todayStr) todayTasks.push(t);
        else if (taskDate < today && !task.completed) overdueTasks.push(t);
        else if (taskDate > today && task.date <= twoWeeksStr) soonTasks.push(t);
      });
    });

    soonTasks.sort((a, b) => new Date(a.task_date) - new Date(b.task_date));
    overdueTasks.sort((a, b) => new Date(a.task_date) - new Date(b.task_date));
    return { overdue: overdueTasks, today: todayTasks, soon: soonTasks };
  }, [events, smmTasksMap, standaloneTasks, today, todayStr, twoWeeksStr]);

  const regularTasks = getTasks();
  const allSmmTasks = getSMMTasks();

  // Split tasks by team member
  const tasksByTeam = useMemo(() => {
    // Task column assignment by ID prefix or explicit assignee
    const getColumn = (t) => {
      const assignee = normalizeAssignee(t.assignee, "");
      if (assignee === 'fairy') return 'fairy';
      if (assignee) return assignee === 'smm' ? 'smm' : assignee === 'marketer' ? 'marketing' : 'management';
      const id = t.task_id || '';
      if (id.startsWith('mgmt_')) return 'management';
      if (id.startsWith('smm_')) return 'smm';
      if (id.startsWith('mktg_')) return 'marketing';
      // Fallback to old color-based logic
      if (normalizeAssignee(t.color, "") === 'smm') return 'smm';
      return 'management';
    };
    const isSMM = (t) => getColumn(t) === 'smm';
    const isManager = (t) => getColumn(t) === 'management';
    const isFairy = (t) => getColumn(t) === 'fairy';
    const isMarketer = (t) => getColumn(t) === 'marketing';

    // Regular tasks: split by assignee
    const smmRegular = { overdue: [], today: [], soon: [] };
    const managerRegular = { overdue: [], today: [], soon: [] };
    const fairyRegular = { overdue: [], today: [], soon: [] };
    const marketerRegular = { overdue: [], today: [], soon: [] };
    ['overdue', 'today', 'soon'].forEach(k => {
      regularTasks[k].forEach(t => {
        const assignee = normalizeAssignee(t.assignee);
        if (assignee === 'smm') smmRegular[k].push(t);
        else if (assignee === 'fairy') fairyRegular[k].push(t);
        else if (assignee === 'marketer') marketerRegular[k].push(t);
        else managerRegular[k].push(t);
      });
    });

    // Sort tasks: daily first, then event-based, then monthly
    const sortByType = (tasks) => {
      return tasks.sort((a, b) => {
        const da = getTaskDate(a);
        const db = getTaskDate(b);
        if (da !== db) return new Date(da) - new Date(db);
        const orderDiff = getTaskOrder(a) - getTaskOrder(b);
        if (orderDiff !== 0) return orderDiff;
        const typeOrder = (t) => {
          const id = t.task_id || t.reminder_id || t.event_id || '';
          if (id.startsWith('daily_') || (t.is_standalone && t.type !== 'monthly')) return 0; // daily/standalone
          if (typeof id === 'string' && id.startsWith('monthly-')) return 2; // monthly
          return 1; // event-based
        };
        const oa = typeOrder(a), ob = typeOrder(b);
        if (oa !== ob) return oa - ob;
        return (a.task_name || a.reminder_name || "").localeCompare(b.task_name || b.reminder_name || "");
      });
    };

    return {
      smm: {
        overdue: sortByType([...allSmmTasks.overdue.filter(t => isSMM(t)), ...smmRegular.overdue]),
        today: sortByType([...allSmmTasks.today.filter(t => isSMM(t)), ...smmRegular.today]),
        soon: sortByType([...allSmmTasks.soon.filter(t => isSMM(t)), ...smmRegular.soon]),
      },
      manager: {
        overdue: sortByType([...allSmmTasks.overdue.filter(t => isManager(t)), ...managerRegular.overdue]),
        today: sortByType([...allSmmTasks.today.filter(t => isManager(t)), ...managerRegular.today]),
        soon: sortByType([...allSmmTasks.soon.filter(t => isManager(t)), ...managerRegular.soon]),
      },
      fairy: {
        overdue: sortByType([...allSmmTasks.overdue.filter(t => isFairy(t)), ...fairyRegular.overdue]),
        today: sortByType([...allSmmTasks.today.filter(t => isFairy(t)), ...fairyRegular.today]),
        soon: sortByType([...allSmmTasks.soon.filter(t => isFairy(t)), ...fairyRegular.soon]),
      },
      marketer: {
        overdue: sortByType([...allSmmTasks.overdue.filter(t => isMarketer(t)), ...marketerRegular.overdue]),
        today: sortByType([...allSmmTasks.today.filter(t => isMarketer(t)), ...marketerRegular.today]),
        soon: sortByType([...allSmmTasks.soon.filter(t => isMarketer(t)), ...marketerRegular.soon]),
      }
    };
  }, [allSmmTasks, regularTasks]);

  const allEvents = getVisibleEventsForMonth(events, currentMonth, today);

  // Темна картка найближчої події (та сама логіка, що й у мобільному «сьогодні»).
  const nextEvent = [...events]
    .filter(e => !e.cancelled && getEventDateKey(e) >= todayStr)
    .sort((a, b) => getEventDateKey(a).localeCompare(getEventDateKey(b)) || String(a.start_time || '').localeCompare(String(b.start_time || '')))[0] || null;
  const nextEventMeta = (() => {
    if (!nextEvent) return null;
    const key = getEventDateKey(nextEvent);
    const d = new Date(`${key}T00:00:00`);
    const f = formatDateWithWeekday(d);
    const when = key === todayStr ? 'сьогодні' : key === shiftDateLocal(todayStr, 1) ? 'завтра' : `${withUaApostrophe(f.weekday)}, ${f.day} ${f.month}`;
    const linked = [regularTasks, allSmmTasks].flatMap(g => [...g.overdue, ...g.today, ...g.soon])
      .filter(t => !t.completed && (t.is_standalone ? t.event_id_link === nextEvent.id : t.event_id === nextEvent.id));
    const open = new Set(linked.map(t => `${t.event_id}-${t.task_id || t.reminder_id}`)).size;
    const chip = nextEvent.start_time ? `${when} · ${nextEvent.start_time}` : when;
    const openText = open > 0 ? `ще ${open} ${pluralUa(open, 'задача', 'задачі', 'задач')}` : '';
    const hasBooking = nextEvent.altegio_booked_count != null;
    const booked = getBookedCount(nextEvent);
    const spots = Number(nextEvent.spots) || 10;
    return { chip, openText, hasBooking, booked, spots, pct: Math.min(100, Math.round((booked / spots) * 100)) };
  })();
  const handleToggleTask = async (eventId, reminderId, completed, isStandalone) => {
    try {
      if (isStandalone) {
        await api.updateStandaloneTask(eventId, completed);
        pushUndo({ label: "таск", toast: completed ? "таск виконано" : "таск повернуто", run: async () => { await api.updateStandaloneTask(eventId, !completed); refreshStandaloneTasks(); } });
        refreshStandaloneTasks();
      } else {
        await api.completeTask({ event_id: eventId, reminder_id: reminderId, completed });
        pushUndo({ label: "таск", toast: completed ? "таск виконано" : "таск повернуто", run: async () => { await api.completeTask({ event_id: eventId, reminder_id: reminderId, completed: !completed }); refreshEvents(); } });
        refreshEvents();
      }
    } catch { toast.error("помилка"); }
  };

  const handleToggleSMMTask = async (eventId, taskId, completed, isStandalone) => {
    try {
      if (isStandalone) {
        await api.updateStandaloneTask(eventId, completed);
        pushUndo({ label: "таск", toast: completed ? "таск виконано" : "таск повернуто", run: async () => { await api.updateStandaloneTask(eventId, !completed); refreshStandaloneTasks(); } });
        refreshStandaloneTasks();
      } else {
        await api.completeSMMTask({ event_id: eventId, task_id: taskId, completed });
        pushUndo({ label: "таск", toast: completed ? "таск виконано" : "таск повернуто", run: async () => { await api.completeSMMTask({ event_id: eventId, task_id: taskId, completed: !completed }); refreshEvents(); } });
        refreshEvents();
      }
    } catch { toast.error("помилка"); }
  };
  const handleToggleMarketingTask = async (eventId, taskId, completed) => {
    try {
      await api.completeMarketingTask({ event_id: eventId, task_id: taskId, completed });
      pushUndo({ label: "таск", toast: completed ? "таск виконано" : "таск повернуто", run: async () => { await api.completeMarketingTask({ event_id: eventId, task_id: taskId, completed: !completed }); refreshEvents(); } });
      refreshEvents();
    } catch { toast.error("помилка"); }
  };
  // Route toggle by task kind (not by column/tab) — reassigned tasks keep their storage
  const handleToggleByKind = (fallback) => (eventId, taskId, completed, isStandalone, task) => {
    const kind = task?._kind || (isStandalone ? "standalone" : null);
    if (kind === "reminder") return handleToggleTask(eventId, taskId, completed, false);
    if (kind === "smm" || kind === "standalone") return handleToggleSMMTask(eventId, taskId, completed, isStandalone);
    if (kind === "marketing") return handleToggleMarketingTask(eventId, taskId, completed);
    return fallback(eventId, taskId, completed, isStandalone);
  };
  const loadArchive = async () => { try { const r = await api.getTaskArchive(); setArchive(r.data); openView("archive"); } catch { toast.error("помилка"); } };
  const handleRestoreTask = async (item) => {
    try {
      if (item.is_standalone) { await api.updateStandaloneTask(item.event_id, false); refreshStandaloneTasks(); }
      else { await api.completeTask({ event_id: item.event_id, reminder_id: item.reminder_id, completed: false }); refreshEvents(); }
      const r = await api.getTaskArchive(); setArchive(r.data);
    } catch { toast.error("помилка"); }
  };

  const [calendarDay, setCalendarDay] = useState(null);
  const dateKey = calendarDay && formatDateLocal(calendarDay);
  const calendarEvents = dateKey
    ? events.filter(event => getEventDateKey(event) === dateKey && (isArchiveMonth(currentMonth, today) || (!event.cancelled && !event.archived)))
        .sort((a, b) => (a.start_time || "").localeCompare(b.start_time || ""))
    : allEvents;
  const changeCalendarMonth = month => {
    setCalendarDay(null);
    setCurrentMonth(month);
  };
  const homeHeading = useRef(null);
  const closeMoney = () => {
    closeView();
    requestAnimationFrame(() => homeHeading.current?.focus({ preventScroll: true }));
  };

  // URL is the source of truth for which overlay is open, so every event and
  // screen has a shareable, auto-updating link (e.g. /?event=ID, /?view=settings).
  const openEventDetail = async (eventId) => {
    try {
      const r = await axios.get(`${API}/events/${eventId}`);
      setSelectedEvent(r.data);
      setShowEventDetail(true);
      const isSeries = !!r.data?.source_event_id || r.data?.event_type === "regular";
      if (isSeries) {
        try {
          const s = await axios.get(`${API}/events/${eventId}/series`);
          setSeriesData(s.data);
        } catch { setSeriesData(null); }
      } else {
        setSeriesData(null);
      }
    } catch { toast.error("помилка"); }
  };
  // Click handlers only mutate the URL; the effect below reconciles UI to it.
  const handleEventClick = (eventId) => setSearchParams(p => { const n = new URLSearchParams(p); n.set("event", eventId); n.delete("view"); return n; });
  const closeEventDetail = () => setSearchParams(p => { const n = new URLSearchParams(p); n.delete("event"); return n; });
  const openView = (view) => setSearchParams(p => { const n = new URLSearchParams(p); n.set("view", view); n.delete("event"); return n; });
  const closeView = () => setSearchParams(p => { const n = new URLSearchParams(p); n.delete("view"); return n; });

  // Reconcile overlays to the URL (handles clicks, direct links, back/forward).
  useEffect(() => {
    const ev = searchParams.get("event");
    const view = searchParams.get("view");
    if (ev) {
      if (!showEventDetail || selectedEvent?.id !== ev) openEventDetail(ev);
    } else if (showEventDetail) {
      setShowEventDetail(false); setSelectedEvent(null); setSeriesData(null);
    }
    setShowSettings(view === "settings");
    setShowStats(view === "stats");
    setShowMoney(view === "money");
    setShowArchive(view === "archive");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);
  const handleToggleTaskInPopup = async (reminderId, completed) => { try { await api.completeTask({ event_id: selectedEvent.id, reminder_id: reminderId, completed }); refreshEvents(); const r = await axios.get(`${API}/events/${selectedEvent.id}`); setSelectedEvent(r.data); } catch { toast.error("помилка"); } };
  const handleToggleSMMTaskInPopup = async (taskId, completed) => { try { await api.completeSMMTask({ event_id: selectedEvent.id, task_id: taskId, completed }); refreshEvents(); const r = await axios.get(`${API}/events/${selectedEvent.id}`); setSelectedEvent(r.data); } catch { toast.error("помилка"); } };

  const [syncingEvent, setSyncingEvent] = useState(false);
  const [exportingEvent, setExportingEvent] = useState(false);

  const handleSyncAltegioInPopup = async () => {
    if (!selectedEvent) return;
    setSyncingEvent(true);
    try {
      const _s = ensureAltegioSyncResult(await api.refreshEventInAltegio(selectedEvent.id));
      if (!_s.sync_status && !_s.altegio_warning) toast.success("синхронізовано");
      const r = await axios.get(`${API}/events/${selectedEvent.id}`);
      setSelectedEvent(r.data);
      refreshEvents();
    } catch (error) { toast.error(getApiErrorMessage(error, "помилка синхронізації")); }
    finally { setSyncingEvent(false); }
  };

  const handleExportCalendarInPopup = async () => {
    if (!selectedEvent) return;
    setExportingEvent(true);
    try {
      await exportCalendar(selectedEvent.id);

      const r = await axios.get(`${API}/events/${selectedEvent.id}`);
      setSelectedEvent(r.data);
    } catch { toast.error("помилка експорту"); }
    finally { setExportingEvent(false); }
  };

  const handleOpenAltegioInPopup = async () => {
    if (!selectedEvent) return;
    try {
      const url = await getAltegioActivityUrl(selectedEvent.id);
      window.open(url, "_blank", "noopener,noreferrer");
    } catch { toast.error("не вдалося відкрити Altegio"); }
  };

  const handleShareAltegioInPopup = async () => {
    if (!selectedEvent) return;
    try {
      const url = await getAltegioActivityUrl(selectedEvent.id);
      await copyTextToClipboard(url);
      toast.success("посилання скопійовано");
    } catch { toast.error("немає посилання на подію в Altegio"); }
  };

  const handleStandaloneTaskClick = (task) => {
    const fullTask = standaloneTasks.find(t => t.id === task.event_id);
    if (fullTask) { setSelectedStandaloneTask(fullTask); setShowStandaloneTaskPopup(true); }
  };

  const [activeDragTask, setActiveDragTask] = useState(null);
  const [dragPosition, setDragPosition] = useState(null);
  const [dragOver, setDragOver] = useState(null);
  const handleTaskDragStart = (task, point) => {
    setActiveDragTask(task);
    setDragPosition(point || null);
  };
  const handleTaskDragMove = ({ x, y, over }) => {
    setDragPosition({ x, y });
    setDragOver(over || null);
  };

  const persistTaskPlacement = (task, assignee, date, order) => persistTaskPlacementWith(standaloneTasks, task, assignee, date, order);

  const handleTaskDrop = async (overData, draggedTask = null) => {
    const task = draggedTask || activeDragTask;
    if (!task) return;
    const findTaskByKey = (taskKey) => {
      if (!taskKey) return null;
      return Object.values(tasksByTeam).flatMap(group => Object.values(group).flat())
        .find(t => getTaskDragKey({ ...t, task_id: t.task_id || t.reminder_id }) === taskKey) || null;
    };
    const targetTask = overData.type === "task" ? (overData.task || findTaskByKey(overData.taskKey)) : null;
    const newAssignee = targetTask?.assignee || overData.assignee; // "manager" | "smm" | "marketer"
    const newDate = targetTask ? getTaskDate(targetTask) : (overData.date || getTaskDate(task));
    if (!ASSIGNEE_OPTIONS.some(({ id }) => id === newAssignee)) return;
    if (overData.type === "task" || overData.type === "date") {
      const activeKey = getTaskDragKey(task);
      const targetKey = targetTask ? getTaskDragKey(targetTask) : null;
      if (targetKey && activeKey === targetKey && task.assignee === newAssignee && getTaskDate(task) === newDate) return;
      const targetColumnTasks = Object.values(tasksByTeam[newAssignee] || {}).flat();
      const targetDateTasks = targetColumnTasks
        .filter(t => getTaskDate(t) === newDate)
        .filter(t => getTaskDragKey({ ...t, task_id: t.task_id || t.reminder_id }) !== activeKey);
      const movedTask = {
        ...task,
        assignee: newAssignee,
        task_date: newDate,
        reminder_date: newDate,
      };
      const targetIndex = targetKey
        ? targetDateTasks.findIndex(t => getTaskDragKey({ ...t, task_id: t.task_id || t.reminder_id }) === targetKey)
        : -1;
      const insertAt = targetKey && targetIndex >= 0 ? targetIndex : targetDateTasks.length;
      targetDateTasks.splice(insertAt, 0, movedTask);
      try {
        const previousAssignee = task.assignee;
        const previousDate = getTaskDate(task);
        const previousOrder = getTaskOrder(task);
        await Promise.all(targetDateTasks.map((item, index) => persistTaskPlacement(item, newAssignee, newDate, (index + 1) * 1000)));
        pushUndo({ label: "перенесення таска", run: async () => { await persistTaskPlacement(task, previousAssignee, previousDate, previousOrder); refreshStandaloneTasks(); refreshEvents(); } });
        toast.success("порядок оновлено");
        refreshStandaloneTasks();
        refreshEvents();
      } catch {
        toast.error("не вдалось перенести");
      }
      return;
    }
    const labels = { manager: "менеджер", smm: "smm", fairy: "феєчка", marketer: "во" };
    if (task.assignee === newAssignee) return;
    try {
      if (task.is_standalone) {
        // Find full standalone task and PATCH with new assignee
        const full = standaloneTasks.find(t => t.id === task.event_id);
        if (!full) return;
        await api.updateStandaloneTaskFull(full.id, getStandaloneTaskPayload(full, { assignee: newAssignee, move_date: false }));
        pushUndo({ label: "перенесення таска", run: async () => { await api.updateStandaloneTaskFull(full.id, getStandaloneTaskPayload(full)); refreshStandaloneTasks(); } });
        toast.success(`перенесено на ${labels[newAssignee] || newAssignee}`);
        refreshStandaloneTasks();
      } else {
        const taskId = task.task_id || task.reminder_id;
        if (!taskId || taskId === "standalone") return;
        const previousAssignee = task.assignee;
        await api.updateEventTask(task.event_id, taskId, { assignee: newAssignee });
        pushUndo({ label: "перенесення таска", run: async () => { await api.updateEventTask(task.event_id, taskId, { assignee: previousAssignee }); refreshEvents(); } });
        toast.success(`перенесено на ${labels[newAssignee] || newAssignee}`);
        refreshEvents();
      }
    } catch { toast.error("не вдалось перенести"); }
  };

  const handleTaskDragEnd = () => {
    setActiveDragTask(null);
    setDragPosition(null);
    setDragOver(null);
  };

  const handleTaskEdit = (task) => {
    if (task.is_standalone) {
      const fullTask = standaloneTasks.find(t => t.id === task.event_id);
      if (fullTask) {
        setEditingStandaloneTask({...fullTask, _originalDate: fullTask.date, _isStandalone: true, assignee: fullTask.assignee || task.assignee || 'manager'});
        setShowEditStandaloneDialog(true);
      }
    } else {
      // Event-based task
      const taskColor = task.color || "manager";
      const currentAssignee = task.assignee || 'manager';
      setEditingStandaloneTask({
        _isStandalone: false,
        _eventId: task.event_id,
        _taskId: task.task_id,
        assignee: currentAssignee,
        id: task.event_id,
        title: task.task_name,
        date: task.task_date,
        icon: task.icon || "circle",
        color: taskColor,
        type: "smm",
        completed: task.completed,
        eventTitle: task.event_title,
        order: task.order || 0,
      });
      setShowEditStandaloneDialog(true);
    }
  };

  const handleDeleteStandaloneTask = async () => {
    if (!selectedStandaloneTask) return;
    const before = { ...selectedStandaloneTask };
    try {
      await api.deleteStandaloneTask(selectedStandaloneTask.id);
      pushUndo({ label: "видалення таска", run: async () => { await api.createStandaloneTask(getStandaloneTaskPayload(before)); refreshStandaloneTasks(); } });
      toast.success("видалено!"); refreshStandaloneTasks(); setShowStandaloneTaskPopup(false);
    }
    catch { toast.error("помилка"); }
  };

  const handleCancelEvent = async (eventId) => {
    const ev = selectedEvent;
    const isSeries = !!ev?.source_event_id || ev?.event_type === "regular";
    if (isSeries) {
      // Defer to dialog — user picks "тільки цю" or "цю + наступні"
      setCancelSeriesDialogFor(ev);
      return;
    }
    const didCancel = await cancelEventAndArchive(ev || { id: eventId }, { refreshEvents, onDone: () => closeEventDetail() });
    if (didCancel) pushUndo({ label: "скасування події", run: async () => { await axios.patch(`${API}/events/${eventId}`, { cancelled: false }); refreshEvents(); } });
  };

  const cancelSeriesOnlyThis = async () => {
    const id = cancelSeriesDialogFor?.id;
    if (!id) return;
    try {
      await axios.patch(`${API}/events/${id}`, { cancelled: true });
      toast.success("подію скасовано");
      setCancelSeriesDialogFor(null);
      closeEventDetail();
      refreshEvents();
    } catch (error) {
      if (await confirmCancellationGuard(error)) {
        try {
          await axios.patch(`${API}/events/${id}`, { cancelled: true, manager_confirmed_cancellation: true });
          toast.success("подію скасовано");
          setCancelSeriesDialogFor(null);
          setShowEventDetail(false);
          refreshEvents();
        } catch (retryError) { showCancellationGuardOrError(retryError); }
      } else showCancellationGuardOrError(error);
    }
  };

  const cancelSeriesAllFuture = async () => {
    const id = cancelSeriesDialogFor?.id;
    if (!id) return;
    try {
      const r = await api.cancelEventSeries(id);
      toast.success(`серію скасовано — ${r.data.cancelled_count} подій`);
      setCancelSeriesDialogFor(null);
      closeEventDetail();
      refreshEvents();
    } catch (error) {
      if (await confirmCancellationGuard(error)) {
        try {
          const r = await api.cancelEventSeries(id, true);
          toast.success(`серію скасовано — ${r.data.cancelled_count} подій`);
          setCancelSeriesDialogFor(null);
          setShowEventDetail(false);
          refreshEvents();
        } catch (retryError) { showCancellationGuardOrError(retryError); }
      } else showCancellationGuardOrError(error);
    }
  };

  const handleRestoreEvent = async (eventId) => {
    try {
      await axios.patch(`${API}/events/${eventId}`, { cancelled: false });
      toast.success("подію відновлено");
      refreshEvents();
      const r = await axios.get(`${API}/events/${eventId}`);
      setSelectedEvent(r.data);
    } catch { toast.error("помилка"); }
  };

  const handleCreateTask = async () => {
    if (newTask?._dictatingNote || !newTask.title.trim()) return;
    const assignee = newTask.assignee || (dialogColumnName === "SMM" ? "smm" : dialogColumnName === "Fairy" ? "fairy" : dialogColumnName === "Marketer" ? "marketer" : "manager");
    try { const r = await api.createStandaloneTask(getStandaloneTaskPayload(newTask, { type: "regular", assignee })); if (r.data?.id) pushUndo({ label: "створення таска", run: async () => { await api.deleteStandaloneTask(r.data.id); refreshStandaloneTasks(); } }); toast.success("додано!"); refreshStandaloneTasks(); setShowTaskDialog(false); setNewTask({ title: "", date: todayStr, icon: "coffee", color: "manager", event_id: "", assignee: "manager", teamwork: false, team_members: [] }); }
    catch (error) { toast.error(getApiErrorMessage(error)); }
  };

  const handleCreateSMMTask = async () => {
    if (newSMMTask?._dictatingNote || !newSMMTask.title.trim()) return;
    try {
      const r = await api.createStandaloneTask(getStandaloneTaskPayload(newSMMTask, {
        type: "smm",
        assignee: newSMMTask.assignee || (dialogColumnName === "SMM" ? "smm" : dialogColumnName === "Fairy" ? "fairy" : dialogColumnName === "Marketer" ? "marketer" : "manager"),
      }));
      if (r.data?.id) pushUndo({ label: "створення таска", run: async () => { await api.deleteStandaloneTask(r.data.id); refreshStandaloneTasks(); } });
      toast.success("додано!");
      refreshStandaloneTasks();
      setShowSMMTaskDialog(false);
      setNewSMMTask({ title: "", date: todayStr, icon: "instagram", color: "manager", event_id: "", assignee: "smm", teamwork: false, team_members: [] });
    }
    catch (error) { toast.error(getApiErrorMessage(error)); }
  };

  const handleSaveStandaloneTask = async () => {
    if (editingStandaloneTask?._dictatingNote || !editingStandaloneTask?.title?.trim()) return;
    const beforeStandalone = editingStandaloneTask._isStandalone === false ? null : standaloneTasks.find(t => t.id === editingStandaloneTask.id);
    const beforeEventTask = editingStandaloneTask._isStandalone === false ? { ...editingStandaloneTask } : null;
    try {
      if (editingStandaloneTask._isStandalone === false) {
        await axios.patch(`${API}/events/${editingStandaloneTask._eventId}/tasks/${editingStandaloneTask._taskId}`, {
          color: editingStandaloneTask.color,
          icon: editingStandaloneTask.icon,
          title: editingStandaloneTask.title,
          assignee: editingStandaloneTask.assignee,
          date: editingStandaloneTask.date,
          order: editingStandaloneTask.order || 0,
        });
        pushUndo({ label: "редагування таска", run: async () => { await api.updateEventTask(beforeEventTask._eventId, beforeEventTask._taskId, { color: beforeEventTask.color, icon: beforeEventTask.icon, title: beforeEventTask.title, assignee: beforeEventTask.assignee, date: beforeEventTask.date, order: beforeEventTask.order || 0 }); refreshEvents(); } });
        toast.success("збережено!");
        refreshEvents();
      } else {
        await api.updateStandaloneTaskFull(editingStandaloneTask.id, getStandaloneTaskPayload(editingStandaloneTask));
        if (beforeStandalone) pushUndo({ label: "редагування таска", run: async () => { await api.updateStandaloneTaskFull(beforeStandalone.id, getStandaloneTaskPayload(beforeStandalone)); refreshStandaloneTasks(); } });
        toast.success("збережено!");
        refreshStandaloneTasks();
      }
      setShowEditStandaloneDialog(false);
      setEditingStandaloneTask(null);
    } catch (error) { toast.error(getApiErrorMessage(error)); }
  };

  const handleRescheduleStandaloneTask = async (nextDate) => {
    if (editingStandaloneTask?._dictatingNote || !editingStandaloneTask?.title?.trim() || !nextDate) return;
    const beforeStandalone = editingStandaloneTask._isStandalone === false ? null : standaloneTasks.find(t => t.id === editingStandaloneTask.id);
    const beforeEventTask = editingStandaloneTask._isStandalone === false ? { ...editingStandaloneTask } : null;
    const task = { ...editingStandaloneTask, date: nextDate };
    setReschedulingTaskDate(nextDate);
    try {
      if (task._isStandalone === false) {
        await axios.patch(`${API}/events/${task._eventId}/tasks/${task._taskId}`, {
          color: task.color,
          icon: task.icon,
          title: task.title,
          assignee: task.assignee,
          date: task.date,
          order: task.order || 0,
        });
        pushUndo({ label: "перенесення таска", run: async () => { await api.updateEventTask(beforeEventTask._eventId, beforeEventTask._taskId, { color: beforeEventTask.color, icon: beforeEventTask.icon, title: beforeEventTask.title, assignee: beforeEventTask.assignee, date: beforeEventTask.date, order: beforeEventTask.order || 0 }); refreshEvents(); } });
        refreshEvents();
      } else {
        await api.updateStandaloneTaskFull(task.id, getStandaloneTaskPayload(task, { move_date: true }));
        if (beforeStandalone) pushUndo({ label: "перенесення таска", run: async () => { await api.updateStandaloneTaskFull(beforeStandalone.id, getStandaloneTaskPayload(beforeStandalone)); refreshStandaloneTasks(); } });
        refreshStandaloneTasks();
      }
      toast.success("перенесено!");
      setShowEditCalendar(false);
      setShowEditStandaloneDialog(false);
      setEditingStandaloneTask(null);
    } catch {
      toast.error("помилка");
    } finally {
      setReschedulingTaskDate(null);
    }
  };

  const handleDeleteEditingTask = useCallback(async () => {
    if (!editingStandaloneTask) return;
    const before = { ...editingStandaloneTask };
    try {
      if (editingStandaloneTask._isStandalone === false) {
        await api.deleteEventTask(editingStandaloneTask._eventId, editingStandaloneTask._taskId);
        pushUndo({ label: "видалення таска", run: async () => { await api.updateEventTask(before._eventId, before._taskId, { color: before.color, icon: before.icon, title: before.title, assignee: before.assignee, date: before.date, order: before.order || 0, deleted: false }); refreshEvents(); } });
        refreshEvents();
      } else {
        await api.deleteStandaloneTask(editingStandaloneTask.id);
        pushUndo({ label: "видалення таска", run: async () => { await api.createStandaloneTask(getStandaloneTaskPayload(before)); refreshStandaloneTasks(); } });
        refreshStandaloneTasks();
      }
      toast.success("видалено!");
      setShowEditStandaloneDialog(false);
      setEditingStandaloneTask(null);
    } catch {
      toast.error("помилка");
    }
  }, [editingStandaloneTask, refreshEvents, refreshStandaloneTasks, pushUndo]);

  // Keyboard shortcut for save (Ctrl/Cmd + Enter)
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.defaultPrevented || showEditCalendar || showTaskCalendar || showSMMCalendar) return;
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        if (showTaskDialog || showSMMTaskDialog) {
          e.preventDefault();
          document.querySelector(".dsk-create-dialog .vt-submit")?.click();
        } else if (showEditStandaloneDialog && editingStandaloneTask?.title?.trim()) {
          e.preventDefault();
          handleSaveStandaloneTask();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [showEditCalendar, showTaskCalendar, showSMMCalendar, showTaskDialog, showSMMTaskDialog, showEditStandaloneDialog, newTask, newSMMTask, editingStandaloneTask]);

  // Delete shortcut in the edit dialog: d (latin) / в (Ukrainian).
  useEffect(() => {
    if (!showEditStandaloneDialog || showEditCalendar) return;
    const handleDeleteKey = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      const tag = e.target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || e.target?.isContentEditable) return;
      const key = String(e.key || '').toLowerCase();
      if (key !== 'd' && key !== 'в') return;
      e.preventDefault();
      handleDeleteEditingTask();
    };
    window.addEventListener('keydown', handleDeleteKey);
    return () => window.removeEventListener('keydown', handleDeleteKey);
  }, [showEditStandaloneDialog, showEditCalendar, editingStandaloneTask, handleDeleteEditingTask]);

  // Digit shortcuts in the edit dialog: 0 = today, 1 = tomorrow, … 9 = +9d.
  // Calls the same reschedule handler the chips use, so the popup closes on
  // success. Skipped while focused on input/textarea so title editing isn't
  // hijacked, and skipped if any modifier is held (those are for save etc.).
  useEffect(() => {
    if (!showEditStandaloneDialog || showEditCalendar) return;
    const handleDigit = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      const tag = e.target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || e.target?.isContentEditable) return;
      const isTodayShortcut = e.code === 'Backquote' || e.key === '`' || e.key === 'ʼ' || e.key === '0';
      if (isTodayShortcut) {
        if (editingStandaloneTask?._dictatingNote || !editingStandaloneTask?.title?.trim()) return;
        e.preventDefault();
        handleRescheduleStandaloneTask(todayStr);
        return;
      }
      const d = parseInt(e.key, 10);
      if (Number.isNaN(d) || d < 0 || d > 9) return;
      if (editingStandaloneTask?._dictatingNote || !editingStandaloneTask?.title?.trim()) return;
      e.preventDefault();
      handleRescheduleStandaloneTask(shiftDateLocal(todayStr, d));
    };
    window.addEventListener('keydown', handleDigit);
    return () => window.removeEventListener('keydown', handleDigit);
  }, [showEditStandaloneDialog, showEditCalendar, editingStandaloneTask, todayStr]);

  return (
    <div className="desktop-dashboard dsk-home">
      {location.pathname === "/smm" ? <DesktopScreenHeader title="smm" onClose={() => navigate("/")} /> : <header className="desktop-header dsk-top">
        <div className="desktop-header-left dsk-top-title">
          <h1 ref={homeHeading} tabIndex={-1} className="dsk-h1">сьогодні</h1>
          <div className="dsk-date">{withUaApostrophe(todayFormatted.weekday)}, {todayFormatted.day} {todayFormatted.month}</div>
        </div>
        <div className="desktop-header-right">
          <button className="desktop-header-btn dsk-section-link" onClick={() => navigate("/content")} data-testid="content-btn"><FileText aria-hidden="true" />контент-план</button>
          <button className="desktop-header-btn dsk-section-link" onClick={() => openView("money")} data-testid="money-btn"><Wallet aria-hidden="true" />гроші</button>
          <button className="btn-dark" onClick={() => navigate("/event/new")}><Plus className="w-4 h-4" /><span>подія</span></button>
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild><button type="button" className="desktop-header-btn" aria-label="меню" title="меню"><Settings className="w-5 h-5" /></button></DropdownMenuTrigger>
            <DropdownMenuContent align="end" sideOffset={8} className="dsk-secondary-menu">
              <DropdownMenuItem onSelect={() => setShowDayOffDialog(true)} data-testid="dayoff-btn"><Coffee />додати вихідний</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => openView("stats")} data-testid="analytics-btn"><BarChart3 />аналітика</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => openView("settings")}><Settings />налаштування</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>}

      {/* Events and four task columns */}
      <div className="desktop-columns-4 dsk-grid">
          {/* Events Column */}
          <div className="desktop-column dsk-col dsk-col-events">
            <div className="column-content dsk-col-body">
              {location.pathname !== "/" && nextEvent && nextEventMeta && (
                <button type="button" className="dsk-hero" onClick={() => handleEventClick(nextEvent.id)} data-testid={`desktop-next-event-${nextEvent.id}`}>
                  <div className="dsk-hero-top">
                    <span className="dsk-hero-chip">{nextEventMeta.chip}</span>
                    {nextEventMeta.openText && <span className="dsk-hero-sub">{nextEventMeta.openText}</span>}
                  </div>
                  <div className="dsk-hero-title">{nextEvent.title}</div>
                  {nextEventMeta.hasBooking && (
                    <>
                      <div className="dsk-hero-nums">
                        <div className="dsk-hero-big"><span className={nextEventMeta.booked === 0 ? "is-zero" : ""}>{nextEventMeta.booked}</span><span className="dsk-hero-of">/{nextEventMeta.spots}</span></div>
                        <span className="dsk-hero-sub">записались</span>
                      </div>
                      <div className="dsk-hero-seg" aria-hidden="true">
                        {Array.from({ length: 10 }, (_, k) => <i key={k} className={k < Math.round(nextEventMeta.pct / 10) ? "is-on" : ""} />)}
                      </div>
                    </>
                  )}
                </button>
              )}

              <GardenCalendar month={currentMonth} onMonthChange={changeCalendarMonth} selected={calendarDay || undefined} onSelect={setCalendarDay}
                  modifiers={{ past: (d) => d < today }}
                  modifiersClassNames={{ past: "is-past" }}
                  components={{ DayContent: ({ date }) => {
                    return renderEventCalendarDay(date, events, currentMonth, today);
                  }}}
              >
                <button type="button" className="dsk-mini" onClick={() => navigate("/events")} title="розгорнути на весь екран" aria-label="розгорнути події на весь екран" data-testid="events-expand-btn"><Maximize2 aria-hidden="true" /></button>
              </GardenCalendar>

              <div className="dsk-cap"><span>{dateKey ? formatDateUkrainian(dateKey) : isArchiveMonth(currentMonth, today) ? `події · ${UK_MONTHS_NOMINATIVE[currentMonth.getMonth()]}` : "найближчі події"}</span>{dateKey && <button type="button" className="dsk-date-clear" onClick={() => setCalendarDay(null)}>усі події</button>}<span>{calendarEvents.length}</span></div>
              <div className="dsk-list dsk-evlist">
                {calendarEvents.length === 0 && <p className="dsk-empty">подій немає</p>}
                {(dateKey ? calendarEvents : calendarEvents.slice(0, 10)).map(event => {
                  const key = getEventDateKey(event);
                  const [ey, em, ed] = key.split('-').map(Number);
                  const evDate = new Date(ey, (em || 1) - 1, ed || 1);
                  const booked = event.altegio_booked_count != null ? Number(event.altegio_booked_count) || 0 : null;
                  const spots = event.spots ?? "—";
                  return (
                    <button type="button" key={event.id} className={`dsk-ev${getEventArchiveClass(event, today)}`} onClick={() => handleEventClick(event.id)} data-event-date={key} data-testid={`desktop-event-${event.id}`}>
                      <span className="dsk-ev-main">
                        <span className="dsk-ev-title" title={event.title}>{event.title}</span>
                        <span className="dsk-ev-sub">{UK_WEEKDAYS_SHORT[evDate.getDay()]}, {evDate.getDate()} {UK_MONTHS[evDate.getMonth()]}{event.start_time ? ` · ${event.start_time}` : ""}</span>
                      </span>
                      <EventArchiveIcon event={event} today={today} />
                      <span className="dsk-ev-cnt"><span className={booked === 0 ? "is-zero" : ""}>{booked ?? "—"}</span><span className="dsk-ev-of">/{spots}</span></span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* MANAGER + SMM + FAIRY + во — drag between days/columns */}
          <TeamColumn
            name="менеджер"
            tasks={tasksByTeam.manager}
            colorClass=""
            colorHex={null}
            onToggle={handleToggleByKind((eventId, taskId, completed, isStandalone) => {
              if (isStandalone || taskId === "standalone") {
                handleToggleSMMTask(eventId, taskId, completed, isStandalone);
              } else {
                handleToggleTask(eventId, taskId, completed, isStandalone);
              }
            })}
            onEventClick={handleEventClick}
            onStandaloneClick={handleStandaloneTaskClick}
            onTaskEdit={handleTaskEdit}
            onAddClick={() => { setNewTask({ title: "", date: todayStr, icon: "coffee", color: "manager", event_id: "", assignee: "manager", teamwork: false, team_members: [] }); setDialogColumnName("Manager"); setShowTaskDialog(true); }}
            onCleanupClick={() => { setCleanupAssignee("manager"); setShowOverdueCleanup(true); }}
            overdueExpanded={managerOverdue}
            setOverdueExpanded={setManagerOverdue}
            soonExpanded={managerSoon}
            setSoonExpanded={setManagerSoon}
            smmTasksDefinition={smmTasksDefinition}
            columnAssignee="manager"
            todayStr={todayStr}
            onTaskDragStart={handleTaskDragStart}
            onTaskDragMove={handleTaskDragMove}
            onTaskDragEnd={handleTaskDragEnd}
            onTaskDrop={handleTaskDrop}
            dragOver={dragOver}
          />

          {/* SMM Column - Second */}
          <TeamColumn
            name="smm"
            tasks={tasksByTeam.smm}
            colorClass=""
            colorHex={null}
            onToggle={handleToggleByKind(handleToggleSMMTask)}
            onEventClick={handleEventClick}
            onStandaloneClick={handleStandaloneTaskClick}
            onTaskEdit={handleTaskEdit}
            onAddClick={() => { setNewSMMTask({ title: "", date: todayStr, icon: "instagram", color: "manager", event_id: "", assignee: "smm", teamwork: false, team_members: [] }); setDialogColumnName("SMM"); setShowSMMTaskDialog(true); }}
            onCleanupClick={() => { setCleanupAssignee("smm"); setShowOverdueCleanup(true); }}
            overdueExpanded={smmOverdue}
            setOverdueExpanded={setSMMOverdue}
            soonExpanded={smmSoon}
            setSoonExpanded={setSMMSoon}
            smmTasksDefinition={smmTasksDefinition}
            columnAssignee="smm"
            todayStr={todayStr}
            announcementOverlaps={announcementOverlaps}
            onOverlapClick={setOverlapResolverTask}
            onTaskDragStart={handleTaskDragStart}
            onTaskDragMove={handleTaskDragMove}
            onTaskDragEnd={handleTaskDragEnd}
            onTaskDrop={handleTaskDrop}
            dragOver={dragOver}
          />

          <TeamColumn
            name="феєчка"
            tasks={tasksByTeam.fairy}
            colorClass=""
            colorHex={null}
            onToggle={handleToggleByKind(handleToggleSMMTask)}
            onEventClick={handleEventClick}
            onStandaloneClick={handleStandaloneTaskClick}
            onTaskEdit={handleTaskEdit}
            onAddClick={() => { setNewSMMTask({ title: "", date: todayStr, icon: "instagram", color: "manager", event_id: "", assignee: "fairy", teamwork: false, team_members: [] }); setDialogColumnName("Fairy"); setShowSMMTaskDialog(true); }}
            onCleanupClick={() => { setCleanupAssignee("fairy"); setShowOverdueCleanup(true); }}
            overdueExpanded={fairyOverdue}
            setOverdueExpanded={setFairyOverdue}
            soonExpanded={fairySoon}
            setSoonExpanded={setFairySoon}
            smmTasksDefinition={smmTasksDefinition}
            columnAssignee="fairy"
            todayStr={todayStr}
            onTaskDragStart={handleTaskDragStart}
            onTaskDragMove={handleTaskDragMove}
            onTaskDragEnd={handleTaskDragEnd}
            onTaskDrop={handleTaskDrop}
            dragOver={dragOver}
          />

          <TeamColumn
            name="во"
            tasks={tasksByTeam.marketer}
            colorClass="orange"
            colorHex="#C4703D"
            onToggle={handleToggleByKind(handleToggleSMMTask)}
            onEventClick={handleEventClick}
            onStandaloneClick={handleStandaloneTaskClick}
            onTaskEdit={handleTaskEdit}
            onAddClick={() => { setNewSMMTask({ title: "", date: todayStr, icon: "instagram", color: "manager", event_id: "", assignee: "marketer", teamwork: false, team_members: [] }); setDialogColumnName("Marketer"); setShowSMMTaskDialog(true); }}
            onCleanupClick={() => { setCleanupAssignee("marketer"); setShowOverdueCleanup(true); }}
            overdueExpanded={marketerOverdue}
            setOverdueExpanded={setVoOverdue}
            soonExpanded={marketerSoon}
            setSoonExpanded={setVoSoon}
            smmTasksDefinition={smmTasksDefinition}
            columnAssignee="marketer"
            todayStr={todayStr}
            onTaskDragStart={handleTaskDragStart}
            onTaskDragMove={handleTaskDragMove}
            onTaskDragEnd={handleTaskDragEnd}
            onTaskDrop={handleTaskDrop}
            dragOver={dragOver}
          />
          {activeDragTask && dragPosition && (
            <div
              className="dsk-drag-ghost fixed z-[9999] pointer-events-none select-none max-w-xs"
              style={{ left: dragPosition.x + 12, top: dragPosition.y + 12, transform: "rotate(-2deg)" }}
            >
              <p className="text-sm font-medium truncate">{activeDragTask.task_name || activeDragTask.reminder_name || "задача"}</p>
              {activeDragTask.event_title && (
                <p className="text-xs text-secondary truncate mt-0.5">{activeDragTask.event_title}</p>
              )}
            </div>
          )}
        </div>

      <Dialog open={showOverdueCleanup} onOpenChange={setShowOverdueCleanup}>
        <DialogContent className="overdue-cleanup-dialog" hideClose onOpenAutoFocus={(e) => e.preventDefault()}>
          <DesktopScreenHeader title="протерміновані завдання" onClose={() => setShowOverdueCleanup(false)} />
          <OverdueCleanupBoard tasksByTeam={tasksByTeam} assignee={cleanupAssignee} todayStr={todayStr} onOpenTask={handleTaskEdit} />
        </DialogContent>
      </Dialog>

      {/* Dialogs */}
      <Dialog open={showTaskDialog} onOpenChange={value => { if (!savingList) setShowTaskDialog(value); }}>
        <DialogContent hideClose={savingList} className="dsk-task-dialog dsk-create-dialog">
          <DesktopNewTaskFields onSavingChange={setSavingList} onDone={() => setShowTaskDialog(false)} task={newTask} setTask={setNewTask} events={events}
            onCalendar={() => setShowTaskCalendar(true)} onSave={handleCreateTask} />
        </DialogContent>
      </Dialog>

      <Dialog open={showTaskCalendar} onOpenChange={setShowTaskCalendar}>
        <DialogContent className="dialog-content">
          <DialogTitle className="picker-heading">обери дату</DialogTitle>
          <GardenDatePicker selected={parseYmdLocal(newTask.date)}
            onSelect={(d) => { if (d) { setNewTask({ ...newTask, date: formatDateLocal(d) }); } setShowTaskCalendar(false); }} />
        </DialogContent>
      </Dialog>


      {/* Event Detail Fullscreen */}
      <FullscreenModal isOpen={showEventDetail} onClose={() => closeEventDetail()} title={selectedEvent?.title || "подія"}>
        {selectedEvent && (
          <div className="desktop-columns-4">
            {/* Column 1 - Event Info */}
            <div className="desktop-column">
              <div className="px-4 py-3 flex items-center justify-between gap-2 relative">
                {seriesData && seriesData.events && seriesData.events.length > 1 ? (
                  <>
                    <span className="text-sm font-semibold tracking-wide">РЕГУЛЯРНА ПОДІЯ</span>
                    <Popover open={seriesPickerOpen} onOpenChange={setSeriesPickerOpen}>
                    <PopoverTrigger asChild><button
                      type="button"
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-black/5 hover:bg-black/10 text-xs font-medium transition-colors"
                      data-testid="series-picker-toggle"
                    >
                      <span className="tabular-nums">{seriesData.events.length} подій</span>
                      <ChevronDown className={`w-3.5 h-3.5 transition-transform ${seriesPickerOpen ? 'rotate-180' : ''}`} />
                    </button></PopoverTrigger>
                      <PopoverContent align="end" className="series-options rounded-2xl p-1.5" aria-label="дати серії">
                        {seriesData.events.map((inst) => {
                          const d = new Date(inst.date);
                          const dayLabel = `${d.getDate()} ${UK_MONTHS[d.getMonth()]}`;
                          const wd = ['нд','пн','вт','ср','чт','пт','сб'][d.getDay()];
                          const isPast = d < today;
                          const isCancelled = inst.cancelled;
                          const isCurrent = inst.is_current;
                          const isMaster = inst.is_master;
                          const bookings = inst.altegio_booked_count;
                          const cap = inst.spots ?? "—";
                          return (
                            <button
                              key={inst.id}
                              onClick={() => { setSeriesPickerOpen(false); if (!isCurrent) handleEventClick(inst.id); }}
                              disabled={isCurrent}
                              className={`w-full flex items-center gap-3 px-3 py-2 rounded-xl text-left text-sm transition-colors ${
                                isCurrent
                                  ? 'bg-[#1A1717] text-[#F6F5F1] cursor-default'
                                  : isCancelled
                                    ? 'text-[#1A1717]/35 line-through hover:bg-black/5'
                                    : isPast
                                      ? 'text-[#1A1717]/55 hover:bg-black/5'
                                      : 'hover:bg-black/5'
                              }`}
                              data-testid={`series-instance-${inst.id}`}
                            >
                              <span className="font-medium tabular-nums w-20">{dayLabel}</span>
                              <span className={`text-[11px] uppercase ${isCurrent ? 'text-[#F6F5F1]/70' : 'text-secondary'}`}>{wd}</span>
                              {isMaster && <span className="text-[10px] uppercase tracking-wider opacity-60">батько</span>}
                              <span className="ml-auto text-xs tabular-nums">
                                {bookings != null ? `${bookings}/${cap}` : `–/${cap}`}
                              </span>
                            </button>
                          );
                        })}
                      </PopoverContent>
                    </Popover>
                  </>
                ) : (
                  <span className="text-sm font-semibold tracking-wide">ПОДІЯ</span>
                )}
              </div>
              <div className="column-content">
                <div className="section-card">
                  <div className="space-y-3">
                    <EventSyncState event={selectedEvent} refresh={refreshEvents} />
                    <div className="flex justify-between items-center py-2 border-b border-[#E8E5DC]">
                      <span className="text-secondary text-sm">дата</span>
                      <span className="font-medium">{formatDateUkrainian(selectedEvent.date)}</span>
                    </div>
                    {selectedEvent.start_time && (
                      <div className="flex justify-between items-center py-2 border-b border-[#E8E5DC]">
                        <span className="text-secondary text-sm">час</span>
                        <span className="font-medium">{selectedEvent.start_time}{selectedEvent.end_time ? ` — ${selectedEvent.end_time}` : ''}</span>
                      </div>
                    )}
                    <div className="flex justify-between items-center py-2 border-b border-[#E8E5DC]">
                      <span className="text-secondary text-sm">ціна</span>
                      <span className="font-medium">{selectedEvent.price} ₴</span>
                    </div>
                    <div className="flex justify-between items-center py-2 border-b border-[#E8E5DC]">
                      <span className="text-secondary text-sm">учасники</span>
                      {(selectedEvent.altegio_booked_count !== null && selectedEvent.altegio_booked_count !== undefined) ? (
                        <span className={`font-bold ${getBookingColorClass(getBookingStatusColor(selectedEvent))}`}>
                          {selectedEvent.altegio_booked_count}/{selectedEvent.spots ?? "—"}
                        </span>
                      ) : (
                        <span className="font-medium">—</span>
                      )}
                    </div>
                    <EventParticipants key={selectedEvent.id} eventId={selectedEvent.id} />
                    <TaskDraftsSection eventId={selectedEvent.id} />
                    {selectedEvent.description && (
                      <div className="py-2">
                        <span className="text-secondary text-sm block mb-1">опис</span>
                        <p className="text-sm whitespace-pre-line">{selectedEvent.description}</p>
                      </div>
                    )}
                  </div>
                  {selectedEvent.cancelled && (
                    <div className="mt-4 p-3 bg-red-50 rounded-lg text-center">
                      <p className="text-red-600 font-medium">подію скасовано</p>
                    </div>
                  )}
                </div>

                {/* Compact series picker — replaces the column header for series events */}

                <div className="section-card mt-4">
                  <p className="text-xs text-secondary mb-3">синхронізація</p>
                  <div className="grid grid-cols-2 gap-2">
                    <button className="flex-1 flex items-center justify-center gap-2 py-2.5 px-3 rounded-lg border border-gray-200 text-sm hover:bg-gray-50 transition-colors" onClick={handleExportCalendarInPopup} disabled={exportingEvent}>
                      <ExternalLink className="w-4 h-4" /><span>{exportingEvent ? "..." : "Calendar"}</span>
                    </button>
                    <button className="flex-1 flex items-center justify-center gap-2 py-2.5 px-3 rounded-lg border border-gray-200 text-sm hover:bg-gray-50 transition-colors" onClick={handleSyncAltegioInPopup} disabled={syncingEvent}>
                      <RefreshCw className={`w-4 h-4 ${syncingEvent ? 'animate-spin' : ''}`} /><span>{syncingEvent ? "..." : "Altegio"}</span>
                    </button>
                    <button className="flex-1 flex items-center justify-center gap-2 py-2.5 px-3 rounded-lg border border-gray-200 text-sm hover:bg-gray-50 transition-colors" onClick={handleOpenAltegioInPopup}>
                      <ExternalLink className="w-4 h-4" /><span>відкрити</span>
                    </button>
                    <button className="flex-1 flex items-center justify-center gap-2 py-2.5 px-3 rounded-lg border border-gray-200 text-sm hover:bg-gray-50 transition-colors" onClick={handleShareAltegioInPopup}>
                      <Share2 className="w-4 h-4" /><span>поширити</span>
                    </button>
                  </div>
                  {selectedEvent.altegio_last_sync && (
                    <p className="text-xs text-secondary mt-2 text-center">оновлено: {new Date(selectedEvent.altegio_last_sync).toLocaleString('uk-UA')}</p>
                  )}
                </div>
                <div className="flex gap-2 mt-4">
                  <Button variant="outline" className="flex-1" onClick={() => { closeEventDetail(); navigate(`/event/${selectedEvent.id}`); }}>
                    <Edit className="w-4 h-4 mr-2" />редагувати
                  </Button>
                  {!selectedEvent.cancelled ? (
                    <Button variant="outline" className="flex-1 text-orange-600 border-orange-200 hover:bg-orange-50" onClick={() => handleCancelEvent(selectedEvent.id)}>
                      <X className="w-4 h-4 mr-2" />скасувати
                    </Button>
                  ) : (
                    <Button variant="outline" className="flex-1 text-green-600 border-green-200 hover:bg-green-50" onClick={() => handleRestoreEvent(selectedEvent.id)}>
                      <RotateCcw className="w-4 h-4 mr-2" />відновити
                    </Button>
                  )}
                </div>
              </div>
            </div>

            <EventTaskColumn title="менеджер" tasks={eventColumnTasks(selectedEvent, allTaskDefs.management || [], "reminders", "completed_tasks")} onToggle={handleToggleTaskInPopup} />
            <EventTaskColumn title="smm" panelClass="panel-moss" tasks={eventColumnTasks(selectedEvent, allTaskDefs.smm || [], "smm_tasks", "completed_smm_tasks")} onToggle={handleToggleSMMTaskInPopup} />
            <EventTaskColumn title="во" tasks={eventColumnTasks(selectedEvent, allTaskDefs.marketing || [], "marketing_tasks", "completed_marketing_tasks")}
              onToggle={async (taskId, completed) => {
                try {
                  await api.completeMarketingTask({ event_id: selectedEvent.id, task_id: taskId, completed });
                  refreshEvents();
                  const r = await axios.get(`${API}/events/${selectedEvent.id}`);
                  setSelectedEvent(r.data);
                } catch { toast.error("помилка"); }
              }} />
          </div>
        )}
      </FullscreenModal>

      <Dialog open={showSMMTaskDialog} onOpenChange={value => { if (!savingList) setShowSMMTaskDialog(value); }}>
        <DialogContent hideClose={savingList} className="dsk-task-dialog dsk-create-dialog">
          <DesktopNewTaskFields onSavingChange={setSavingList} onDone={() => setShowSMMTaskDialog(false)} task={{ ...newSMMTask, type: "smm" }} setTask={setNewSMMTask} events={events}
            onCalendar={() => setShowSMMCalendar(true)} onSave={handleCreateSMMTask} />
        </DialogContent>
      </Dialog>

      <Dialog open={showSMMCalendar} onOpenChange={setShowSMMCalendar}>
        <DialogContent className="dialog-content">
          <DialogTitle className="picker-heading">обери дату</DialogTitle>
          <GardenDatePicker selected={parseYmdLocal(newSMMTask.date)}
            onSelect={(d) => { if (d) { setNewSMMTask({ ...newSMMTask, date: formatDateLocal(d) }); } setShowSMMCalendar(false); }} />
        </DialogContent>
      </Dialog>

      <FullscreenModal isOpen={showSettings} onClose={() => closeView()} title="налаштування">
        <SettingsContent />
      </FullscreenModal>

      {/* Analytics Modal - no animation, custom header */}
      {showStats && (
        <div className="fixed inset-0 z-50 bg-[#F6F5F1]">
          <StatsContent onClose={() => closeView()} settings={settings} />
        </div>
      )}

      {showMoney && <MoneyContent onClose={closeMoney} />}

      <Dialog open={showStandaloneTaskPopup} onOpenChange={setShowStandaloneTaskPopup}>
        <DialogContent className="dialog-content">
          {selectedStandaloneTask && (
            <>
              <button
                type="button"
                className="absolute right-16 top-5 z-[2] w-9 h-9 rounded-full text-red-500 hover:bg-red-50 transition-colors inline-flex items-center justify-center"
                onClick={handleDeleteStandaloneTask}
                title="видалити таск"
                data-testid="task-popup-delete-icon"
              >
                <Trash2 className="w-4 h-4" />
              </button>
              <DialogHeader className="pr-24">
                <DialogTitle>{selectedStandaloneTask.title}</DialogTitle>
                <DialogDescription>{formatDateUkrainian(selectedStandaloneTask.date)} — {UK_WEEKDAYS[new Date(selectedStandaloneTask.date).getDay()]}</DialogDescription>
              </DialogHeader>
              <div className="flex items-center gap-3 py-4">
                {(() => { const IconComp = getIconComponent(selectedStandaloneTask.icon || "circle"); return <div className="task-icon"><IconComp /></div>; })()}
                <div>
                  <p className="text-sm font-medium">{selectedStandaloneTask.type === "smm" ? "SMM завдання" : "Завдання"}</p>
                  <p className="text-xs text-secondary">{selectedStandaloneTask.completed ? "виконано" : "не виконано"}</p>
                </div>
              </div>
              <DialogFooter>
                <Button variant="destructive" onClick={handleDeleteStandaloneTask}><Trash2 className="w-4 h-4 mr-1" />ВИДАЛИТИ</Button>
                <button className="btn-dark" onClick={() => { setEditingStandaloneTask({...selectedStandaloneTask, _originalDate: selectedStandaloneTask.date}); setShowStandaloneTaskPopup(false); setShowEditStandaloneDialog(true); }}>РЕДАГУВАТИ</button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* Edit Task Dialog (both standalone and event-based) */}
      {/* Hotkeys panel rendered OUTSIDE the dialog (a transformed+overflow box
          would clip a fixed child) so it sits to the right of the popup. */}
      {showEditStandaloneDialog && editingStandaloneTask && !showEditCalendar && <TaskHotkeysPanel />}
      <Dialog open={showEditStandaloneDialog} onOpenChange={setShowEditStandaloneDialog}>
        <DialogContent className="dsk-task-dialog sm:max-w-[420px] !p-5 sm:!p-6" onOpenAutoFocus={(e) => e.preventDefault()}>
          {editingStandaloneTask && (() => {
            const getAssigneeName = () => {
              const a = editingStandaloneTask.assignee;
              if (a === 'smm') return 'SMM';
              if (a === 'fairy') return 'феєчка';
              if (a === 'marketer') return 'во';
              return 'Manager';
            };
            const assigneeName = getAssigneeName();
            const isStandalone = editingStandaloneTask._isStandalone !== false;
            const iconSet = TASK_ICONS;
            const PALETTE = [
              {c:'manager',bg:'#1A1717'}, {c:'red',bg:'#FF8370'}, {c:'purple',bg:'#9333EA'},
              {c:'smm',bg:'#059669'}, {c:'blue',bg:'#3B82F6'}, {c:'orange',bg:'#C4703D'},
              {c:'pink',bg:'#FF8370'}, {c:'teal',bg:'#14B8A6'},
            ];
            const COLOR_MAP = Object.fromEntries(PALETTE.map(p => [p.c, p.bg]));
            const selectedHex = COLOR_MAP[editingStandaloneTask.color] || '#1A1717';
            const today = new Date();
            const dt = (offset) => { const d = new Date(today); d.setDate(d.getDate() + offset); return formatDateLocal(d); };
            const dateChips = [
              { label: "сьогодні", value: dt(0) },
              { label: "завтра",  value: dt(1) },
              { label: "+2д",     value: dt(2) },
              { label: "+3д",     value: dt(3) },
              { label: "+1 тиж",  value: dt(7) },
            ];
            return (
              <>
                {/* Header inline: title + assignee chip + event chip */}
                <div className="flex items-baseline gap-2 mb-4 pr-24 flex-wrap">
                  <DialogTitle className="text-[20px] font-semibold tracking-tight" data-testid="edit-task-title">завдання</DialogTitle>
                  <span className="relative inline-flex items-center text-[11px] font-medium text-[#1A1717]/55">
                    <span className="w-1.5 h-1.5 rounded-full mr-1.5" style={{ background: selectedHex }} />
                    <select data-testid="assignee-dropdown" value={editingStandaloneTask.assignee || "manager"}
                      onChange={(e) => setEditingStandaloneTask({...editingStandaloneTask, assignee: e.target.value})}
                      className="appearance-none bg-transparent cursor-pointer outline-none border-none pr-3.5 text-[11px] uppercase tracking-wider"
                    >
                      <option value="manager">менеджер</option>
                      <option value="smm">SMM</option>
                      <option value="fairy">феєчка</option>
                      <option value="marketer">во</option>
                    </select>
                    <ChevronDown className="w-3 h-3 absolute right-0 top-1/2 -translate-y-1/2 pointer-events-none" />
                  </span>
                  {/* Event chip: editable for standalone, read-only label for event-bound */}
                  {isStandalone ? (
                    <span className="relative inline-flex items-center text-[11px] font-medium text-[#1A1717]/55 max-w-[200px]">
                      <span className="mr-1 opacity-50">·</span>
                      <select
                        value={editingStandaloneTask.event_id || ""}
                        onChange={(e) => setEditingStandaloneTask({...editingStandaloneTask, event_id: e.target.value})}
                        className="appearance-none bg-transparent cursor-pointer outline-none border-none pr-3.5 text-[11px] uppercase tracking-wider truncate"
                      >
                        <option value="">— без події</option>
                        {[...events]
                          .filter(e => !e.cancelled)
                          .sort((a, b) => new Date(a.date) - new Date(b.date))
                          .map(ev => {
                            const d = new Date(ev.date);
                            return <option key={ev.id} value={ev.id}>{`${d.getDate()} ${UK_MONTHS_NOMINATIVE[d.getMonth()]} — ${ev.title}`}</option>;
                          })}
                      </select>
                      <ChevronDown className="w-3 h-3 absolute right-0 top-1/2 -translate-y-1/2 pointer-events-none" />
                    </span>
                  ) : (editingStandaloneTask.eventTitle && (
                    <span className="inline-flex items-center text-[11px] font-medium text-[#1A1717]/55 uppercase tracking-wider max-w-[220px] truncate">
                      <span className="mr-1 opacity-50">·</span>
                      {editingStandaloneTask.eventTitle}
                    </span>
                  ))}
                </div>

                <Input
                  placeholder="що треба зробити?"
                  value={editingStandaloneTask.title}
                  onChange={(e) => setEditingStandaloneTask({ ...editingStandaloneTask, title: e.target.value })}
                  className="mt-3 w-full h-12 px-4 rounded-xl bg-[#F1EEE7] border-2 border-transparent text-[15px] placeholder:text-[#1A1717]/35 focus:outline-none focus:border-[#1A1717] transition-colors"
                  data-testid="edit-task-input"
                />

                {editingStandaloneTask._isStandalone !== false && <TaskNote task={editingStandaloneTask} setTask={setEditingStandaloneTask} />}
                <div className="mt-3 grid grid-cols-5 gap-1.5">
                  {dateChips.map(chip => {
                    const sel = editingStandaloneTask.date === chip.value;
                    const isSavingThisDate = reschedulingTaskDate === chip.value;
                    return (
                      <button key={chip.value} type="button"
                        onClick={() => handleRescheduleStandaloneTask(chip.value)}
                        disabled={!!reschedulingTaskDate}
                        className={`h-9 rounded-full text-[12.5px] font-medium transition-colors disabled:opacity-50 ${
                          sel ? 'bg-[#1A1717] text-[#F6F5F1]' : 'bg-[#F1EEE7] text-[#1A1717] ring-1 ring-transparent hover:ring-black/10'
                        }`}
                        data-testid={`edit-task-date-${chip.label}`}
                      >{isSavingThisDate ? "..." : chip.label}</button>
                    );
                  })}
                </div>

                <div className="mt-2 grid grid-cols-[40px_1fr_40px] gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleRescheduleStandaloneTask(shiftDateLocal(editingStandaloneTask.date, -1))}
                    disabled={!!reschedulingTaskDate}
                    className="h-9 rounded-full bg-[#F1EEE7] text-[#1A1717] ring-1 ring-transparent hover:ring-black/10 transition-colors disabled:opacity-50 inline-flex items-center justify-center"
                    aria-label="перенести на день назад"
                    data-testid="edit-task-date-prev"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <button type="button" className="h-9 rounded-full bg-[#F1EEE7] inline-flex items-center justify-center gap-2"
                    onClick={() => setShowEditCalendar(true)} aria-label={`обрати дату, ${formatDateUkrainian(editingStandaloneTask.date)}`}
                    data-testid="edit-task-date-calendar">
                    <CalendarIcon className="w-3.5 h-3.5" />
                    <span className="text-[12.5px] font-medium tabular-nums">{formatDateUkrainian(editingStandaloneTask.date)}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleRescheduleStandaloneTask(shiftDateLocal(editingStandaloneTask.date, 1))}
                    disabled={!!reschedulingTaskDate}
                    className="h-9 rounded-full bg-[#F1EEE7] text-[#1A1717] ring-1 ring-transparent hover:ring-black/10 transition-colors disabled:opacity-50 inline-flex items-center justify-center"
                    aria-label="перенести на день вперед"
                    data-testid="edit-task-date-next"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>

                <div className="mt-4 p-3 rounded-2xl bg-[#F1EEE7] ring-1 ring-black/[0.06] flex gap-3">
                  <div className="flex-1 grid grid-cols-7 gap-1.5">
                    {iconSet.map(opt => {
                      const sel = editingStandaloneTask.icon === opt.value;
                      return (
                        <button key={opt.value} type="button"
                          onClick={() => setEditingStandaloneTask({ ...editingStandaloneTask, icon: opt.value })}
                          className="aspect-square rounded-xl flex items-center justify-center transition-colors active:scale-95"
                          style={{
                            background: sel ? selectedHex : 'transparent',
                            color: sel && selectedHex === '#1A1717' ? '#FFFFFF' : '#0e0d0b',
                            boxShadow: sel ? `0 4px 10px ${selectedHex}40` : 'none',
                          }}
                        ><opt.Icon className="w-4 h-4" /></button>
                      );
                    })}
                  </div>
                  <div className="grid grid-cols-2 gap-1.5 self-center pl-3 border-l border-black/[0.06]">
                    {PALETTE.map(({c,bg}) => {
                      const sel = editingStandaloneTask.color === c || (c === 'manager' && (!editingStandaloneTask.color || editingStandaloneTask.color === 'standard'));
                      return (
                        <button key={c} type="button"
                          onClick={() => setEditingStandaloneTask({...editingStandaloneTask, color: c})}
                          className="rounded-full transition-colors active:scale-95 flex items-center justify-center"
                          style={{ width: 18, height: 18 }}
                          aria-label={c}
                        >
                          <span className="rounded-full block"
                            style={{
                              width: sel ? 12 : 14, height: sel ? 12 : 14, background: bg,
                              boxShadow: sel ? `0 0 0 2px #FFFFFF, 0 0 0 3.5px ${bg}` : 'none',
                            }} />
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="mt-4 flex gap-2">
                  <button
                    type="button"
                    className="w-12 h-12 rounded-full border border-red-200 text-red-600 hover:bg-red-50 transition-colors inline-flex items-center justify-center"
                    data-testid="edit-task-delete-icon"
                    title="видалити таск"
                    aria-label="видалити таск"
                    onClick={handleDeleteEditingTask}
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                  <button className="flex-1 h-12 rounded-full bg-[#1A1717] text-[#F6F5F1] font-medium text-[14px] transition-colors hover:bg-[#2a2424] active:scale-[0.98]" disabled={editingStandaloneTask._dictatingNote} data-testid="edit-task-save" onClick={handleSaveStandaloneTask}>зберегти</button>
                </div>
              </>
            );
          })()}
        </DialogContent>
      </Dialog>

      {/* Edit Calendar for standalone task */}
      <Dialog open={showEditCalendar} onOpenChange={setShowEditCalendar}>
        <DialogContent className="dialog-content">
          <DialogTitle className="picker-heading">обери дату</DialogTitle>
          <GardenDatePicker selected={editingStandaloneTask ? parseYmdLocal(editingStandaloneTask.date) : new Date()}
            onSelect={(d) => {
              if (d && editingStandaloneTask) {
                handleRescheduleStandaloneTask(formatDateLocal(d));
              } else {
                setShowEditCalendar(false);
              }
            }} />
        </DialogContent>
      </Dialog>

      {/* Day-off creation dialog */}
      <DayOffDialog open={showDayOffDialog} onOpenChange={setShowDayOffDialog} />

      {/* Cancel-series choice dialog (regular events only) */}
      <AlertDialog open={!!cancelSeriesDialogFor} onOpenChange={(open) => { if (!open) setCancelSeriesDialogFor(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>скасувати регулярну подію</AlertDialogTitle>
            <AlertDialogDescription>
              {cancelSeriesDialogFor?.title
                ? <>«{cancelSeriesDialogFor.title}» — частина регулярної серії. що скасовуємо?</>
                : "ця подія — частина регулярної серії. що скасовуємо?"}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="cancel-series-keep-all">залишити все</AlertDialogCancel>
            <AlertDialogAction
              variant="warning"
              onClick={cancelSeriesOnlyThis}
              data-testid="cancel-series-only-this"
            >
              тільки цю
            </AlertDialogAction>
            <AlertDialogAction
              variant="danger"
              onClick={cancelSeriesAllFuture}
              data-testid="cancel-series-all-future"
            >
              цю + всі наступні
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <OverlapResolverDialog
        task={overlapResolverTask}
        open={!!overlapResolverTask}
        onClose={() => setOverlapResolverTask(null)}
        onResolved={() => {
          refreshEvents();
          refreshStandaloneTasks();
          // Refresh overlap map so the badge disappears immediately if resolved
          axios.get(`${API}/smm/announcement-overlaps`).then(r => setAnnouncementOverlaps(r.data || {})).catch(() => {});
        }}
      />
    </div>
  );
};

// Settings Content for modals - with 4 columns layout
const SETTINGS_SECTIONS = [
  ["connections", "підключення"],
  ["unpaid", "записи без оплати"],
  ["tasks", "автоматичні завдання"],
];

const SettingsSections = ({ value, onChange, mobile = false }) => (
  <nav className={mobile ? "m-tabs m-set-tabs settings-sections" : "settings-tabs settings-sections"} aria-label="розділи налаштувань">
    {SETTINGS_SECTIONS.map(([key, label]) => (
      <button key={key} type="button" className={mobile ? `m-tab${value === key ? " is-active" : ""}` : `settings-tab${value === key ? " active" : ""}`}
        aria-pressed={value === key} onClick={() => onChange(key)}>{label}</button>
    ))}
  </nav>
);

const accessState = (check) => {
  if (check?.status === "ok") return "ok";
  if (check?.reason === "missing_config") return "offline";
  return "error";
};

const ACCESS_STATUS_LABELS = {
  ok: "підключено",
  offline: "не підключено",
  error: "не вдалося перевірити",
  pending: "ще не перевірено",
};

const ACCESS_CHECK_TIME = new Intl.DateTimeFormat("uk-UA", {
  dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Kyiv",
});

const AccessRow = ({ name, state, checkedAt, note }) => (
  <div className="settings-access-row" data-service={name}>
    <div className="settings-access-title">
      <h3>{name}</h3>
      <span className="settings-state" data-state={state}>{ACCESS_STATUS_LABELS[state]}</span>
    </div>
    <p>остання перевірка{checkedAt && Number.isFinite(Date.parse(checkedAt))
      ? <> · <time dateTime={checkedAt}>{ACCESS_CHECK_TIME.format(new Date(checkedAt))} (Київ)</time></>
      : " · час недоступний"}</p>
    {note && <p className="settings-action-note">{note}</p>}
  </div>
);

const SettingsConnections = ({ mobile = false }) => {
  const { googleCalendarStatus: calendar, refreshGoogleStatus } = useApp();
  const [snapshot, setSnapshot] = useState(undefined);
  const [altegio, setAltegio] = useState(null);
  const [calendarAction, setCalendarAction] = useState(null);

  useEffect(() => {
    const controller = new AbortController();
    const config = { signal: controller.signal };
    axios.get(`${API}/health/access`, config)
      .then(({ data }) => setSnapshot(data))
      .catch(() => { if (!controller.signal.aborted) setSnapshot(null); });
    axios.get(`${API}/altegio/status`, config)
      .then(({ data }) => setAltegio(data))
      .catch(() => {});
    return () => controller.abort();
  }, []);

  const updateCalendar = async (action) => {
    setCalendarAction(action);
    try {
      if (action === "connect") {
        const { data } = await axios.get(`${API}/oauth/calendar/login`);
        window.location.href = data.authorization_url;
      } else if (action === "disconnect") {
        await axios.post(`${API}/oauth/calendar/disconnect`);
        await refreshGoogleStatus();
        toast.success("google календар відключено");
      } else {
        const { data } = await axios.post(`${API}/calendar/export-all`);
        if (data.queued_count) toast.info(`подій у черзі на експорт: ${data.queued_count}`);
        else
        if (data.exported_count > 0) toast.success(`експортовано подій: ${data.exported_count}`);
        else toast.info("немає нових подій для експорту");
      }
    } catch {
      toast.error({
        connect: "не вдалося підключити календар",
        disconnect: "не вдалося відключити календар",
        export: "не вдалося експортувати події",
      }[action]);
    } finally {
      setCalendarAction(null);
    }
  };

  const checks = snapshot?.checks || {};
  const defaultState = snapshot === undefined || snapshot?.status === "pending" ? "pending" : "error";
  const stateFor = (key) => checks[key] ? accessState(checks[key]) : defaultState;
  const checkedAt = (key) => checks[key] ? snapshot?.checked_at : null;
  const calendarState = calendar === null ? "pending" : calendar.error ? "error" : calendar.connected ? "ok" : "offline";
  const altegioUnconfigured = altegio?.connected === false || altegio?.push_enabled === false;
  const altegioState = altegioUnconfigured ? "offline" : stateFor("altegio");
  const models = [
    ["anthropic", "Claude", "перевір ключ і доступ до моделі в кабінеті Anthropic."],
    ["openai", "OpenAI", "перевір ключ і доступ до моделі в кабінеті OpenAI."],
  ].filter(([key]) => checks[key]);

  return (
    <section className="settings-workspace" aria-label="підключення">
      <div className="settings-panel">
        <AccessRow name="google календар" state={calendarState} note={{
          ok: [calendar?.email, "нові події синхронізуються автоматично."].filter(Boolean).join(" · "),
          offline: "підключи обліковий запис Google, щоб синхронізувати події.",
          error: calendar?.error === "token_expired"
            ? "підключи обліковий запис Google повторно."
            : "перевір доступ до облікового запису Google й повтори підключення.",
        }[calendarState]} />
        {calendarState !== "pending" && (
          <div className="settings-buttons">
            {calendar?.connected ? (
              <>
                <button type="button" className="btn-subtle" disabled={!!calendarAction} onClick={() => updateCalendar("export")}>
                  {calendarAction === "export" ? "експортую…" : "експортувати всі події"}
                </button>
                <button type="button" className="btn-subtle" disabled={!!calendarAction} onClick={() => updateCalendar("disconnect")}>відключити</button>
              </>
            ) : (
              <button type="button" className="btn-subtle" disabled={!!calendarAction} onClick={() => updateCalendar("connect")}>
                {calendarState === "error" ? "підключити повторно" : "підключити"}
              </button>
            )}
          </div>
        )}

        <AccessRow name="Altegio" state={altegioState} checkedAt={checkedAt("altegio")}
          note={altegioState === "offline" ? "попроси адміністратора налаштувати ключі Altegio."
            : altegioState === "error" ? "перевір доступ до записів у Altegio та повідом адміністратора, якщо потрібен новий ключ." : null} />
        {checks.altegio_push && (
          <AccessRow name="Altegio · доступ для запису" state={stateFor("altegio_push")} checkedAt={checkedAt("altegio_push")}
            note={stateFor("altegio_push") !== "ok" ? "перевір права цього облікового запису та його ключ у Altegio." : null} />
        )}
        {altegio?.connected === true && (
          <details className="settings-detail">
            <summary>синхронізація та послуги Altegio</summary>
            <AltegioSyncSection />
            <AltegioHealthSection />
          </details>
        )}

        <AccessRow name="Telegram" state={stateFor("telegram")} checkedAt={checkedAt("telegram")}
          note={stateFor("telegram") === "offline" ? "попроси адміністратора додати ключ бота з BotFather."
            : stateFor("telegram") === "error" ? "перевір ключ основного бота в BotFather." : null} />
        <details className="settings-detail settings-telegram">
          <summary>налаштувати сповіщення в Telegram</summary>
          <TelegramSettingsSection mui={mobile} />
        </details>

        <AccessRow name="Meta" state={stateFor("meta")} checkedAt={checkedAt("meta")}
          note={stateFor("meta") === "offline" ? "попроси адміністратора налаштувати доступ до рекламного кабінету."
            : stateFor("meta") === "error" ? (checks.meta?.reason === "billing"
              ? "перевір стан оплати в Ads Manager."
              : "перевір доступ і стан рекламного кабінету в Ads Manager.") : null} />

        {models.length ? models.map(([key, name, note]) => (
          <AccessRow key={key} name={`моделі · ${name}`} state={stateFor(key)} checkedAt={checkedAt(key)}
            note={stateFor(key) === "ok" ? null : note} />
        )) : (
          <AccessRow name="моделі" state={stateFor("llm")} checkedAt={checkedAt("llm")}
            note={stateFor("llm") === "offline" ? "попроси адміністратора додати ключ сервісу мовної моделі."
              : stateFor("llm") === "error" ? "перевір ключ і доступ до моделі в кабінеті сервісу." : null} />
        )}
      </div>
    </section>
  );
};

const AltegioHealthSection = () => {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  const load = async () => {
    setLoading(true);
    setFailed(false);
    try {
      const response = await axios.get(`${API}/altegio/services-health`);
      setData(response.data);
    } catch {
      setData(null);
      setFailed(true);
    } finally {
      setLoading(false);
    }
  };

  const issueLabels = {
    online_off: "онлайн-запис вимкнено",
    no_staff: "не призначена учаснику команди",
    not_group: "немає групового запису або місць",
    prepaid_off: "без передоплати",
  };

  return (
    <div className="settings-detail">
      <div className="settings-row">
        <h3>стан послуг</h3>
        <button type="button" className="btn-subtle" onClick={load} disabled={loading}>
          {loading ? "перевіряю…" : data ? "оновити стан послуг" : "перевірити послуги"}
        </button>
      </div>
      {failed && <p role="status">не вдалося перевірити послуги. перевір доступ в Altegio й повтори.</p>}
      {data && (
        <>
          {data.services.length === 0 && <p>Altegio не повернуло активних послуг.</p>}
          {data.services.map(service => (
            <div key={service.id} className="settings-row">
              <div>
                <h4>{service.title}</h4>
                <p>{service.ok ? "працює" : service.issues.map(issue => issueLabels[issue] || issue).join(" · ")}</p>
              </div>
              <span>{service.price > 0 ? `${service.price} ₴` : "безкоштовно"}</span>
            </div>
          ))}
          <a className="btn-subtle" href={data.altegio_services_url} target="_blank" rel="noopener noreferrer">відкрити Altegio <ExternalLink size={16} /></a>
        </>
      )}
    </div>
  );
};

const TaskDraftsSection = ({ eventId }) => {
  const [runs, setRuns] = useState(null);
  const [busy, setBusy] = useState(null);
  const { refreshEvents } = useApp();

  const load = useCallback(async () => {
    if (!eventId) return;
    try {
      const r = await axios.get(`${API}/task-runs`, { params: { event_id: eventId, status: "draft" } });
      setRuns(r.data.runs || []);
    } catch { setRuns([]); }
  }, [eventId]);

  useEffect(() => { load(); }, [load]);

  const decide = async (run, decision) => {
    setBusy(run.id);
    try {
      const r = await axios.post(`${API}/task-runs/${run.id}/decide`, { decision });
      toast.success(r.data.message || "готово");
      await load();
      if (decision === "ok") refreshEvents?.();
    } catch (e) { toast.error(e?.response?.data?.detail || "не вдалося"); }
    finally { setBusy(null); }
  };

  if (!runs || runs.length === 0) return null;

  return (
    <div className="py-2 border-b border-[#E8E5DC]">
      <span className="text-secondary text-sm block mb-2">чернетки від AI</span>
      <div className="space-y-2">
        {runs.map(run => (
          <div key={run.id} className="rounded-lg border border-[#E8E5DC] p-3">
            <p className="text-xs text-secondary mb-1">{run.task_name}</p>
            <p className="text-sm whitespace-pre-line">{run.output}</p>
            <div className="flex gap-3 mt-2">
              <button className="text-xs panel-action" disabled={busy === run.id} onClick={() => decide(run, "ok")}>ок, беру</button>
              <button className="text-xs panel-action text-secondary" disabled={busy === run.id} onClick={() => decide(run, "redo")}>переробити</button>
              <button className="text-xs panel-action text-secondary" disabled={busy === run.id} onClick={() => decide(run, "mine")}>зроблю сам</button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

const UnpaidBookingsSection = () => {
  const [result, setResult] = useState({ state: "loading" });
  const [busy, setBusy] = useState(null);

  const load = async (signal) => {
    setResult({ state: "loading" });
    try {
      const { data: config } = await axios.get(`${API}/altegio/status`, { signal });
      if (config.connected === false || config.push_enabled === false) {
        setResult({ state: "offline" });
        return;
      }
      const { data } = await axios.get(`${API}/altegio/unpaid`, { signal });
      setResult({ state: "ready", data });
    } catch {
      if (!signal?.aborted) setResult({ state: "error" });
    }
  };

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, []);

  const release = async (record) => {
    setBusy(record.record_id);
    try {
      await axios.post(`${API}/altegio/records/${record.record_id}/release`);
      toast.success(`бронь знято: ${record.client || "без імені"}`);
      await load();
    } catch {
      toast.error("Altegio не дав зняти бронь");
    } finally {
      setBusy(null);
    }
  };

  const { state, data } = result;
  const messages = {
    loading: "перевіряю записи…",
    offline: "Altegio не підключено. звернися до адміністратора, щоб налаштувати доступ.",
    error: "не вдалося перевірити записи. перевір доступ до Altegio й онови список.",
    ready: data?.records.length === 0 ? "немає записів без оплати за цей період." : null,
  };

  return (
    <section className="settings-workspace" aria-label="записи без оплати">
      <div className="settings-panel settings-unpaid">
        <h2>записи без оплати</h2>
        <p>тут онлайн-бронювання на платні події від сьогодні до дати через 120 днів, якщо оплата у візиті не відображена. Ручні й видалені записи сюди не потрапляють.</p>
        <p>перед зняттям броні перевір в Altegio статус оплати у візиті й депозит клієнта: гроші могли надійти на депозит.</p>
        {messages[state] && <p className="settings-action-note" role="status">{messages[state]}</p>}
        {data?.records.map(record => (
          <div key={record.record_id} className="settings-row">
            <div>
              <h3>{record.client || "без імені"} · {record.title}</h3>
              <p>{record.seats} місць · {Math.round(record.amount)} ₴{record.age_minutes != null && ` · бронь ${record.age_minutes} хв`}</p>
              {record.covered_by_deposit && <p className="settings-action-note">депозит покриває суму · перевір оплату перед зняттям</p>}
            </div>
            <button type="button" className="btn-subtle" disabled={busy !== null} onClick={() => release(record)}>зняти бронь</button>
          </div>
        ))}
        <div className="settings-row">
          <button type="button" className="btn-subtle" disabled={state === "loading" || busy !== null} onClick={() => load()}>оновити список</button>
          {data && <p>{data.hold_minutes > 0 ? `автозняття через ${data.hold_minutes} хв` : "автозняття вимкнено"}</p>}
        </div>
      </div>
    </section>
  );
};

const SettingsContent = () => {
  const { refreshSMMTasksDefinition, refreshEvents, allTaskDefs } = useApp();
  const [section, setSection] = useState("connections");
  const [editTask, setEditTask] = useState(null); // full draft of task being edited
  const [showAddTaskDialog, setShowAddTaskDialog] = useState(false);
  const [newTaskDraft, setNewTaskDraft] = useState({ name: "", days_before: 7, column: "management", is_announcement: false, is_teamwork: false, series_master_only: false });

  const handleSaveTask = async () => {
    if (!editTask?.name?.trim()) return;
    try {
      const freq = editTask.frequency || "event";
      const payload = {
        name: editTask.name,
        days_before: parseInt(editTask.days_before) || 0,
        column: editTask.column,
        frequency: freq,
        is_teamwork: !!editTask.is_teamwork,
      };
      if (freq === "event") {
        payload.is_announcement = !!editTask.is_announcement;
        payload.series_master_only = !!editTask.series_master_only;
        payload.condition = editTask.condition || null;
      }
      await api.editTaskDef(editTask.id, payload);
      toast.success("збережено!");
      refreshSMMTasksDefinition();
      refreshEvents();
      setEditTask(null);
    } catch { toast.error("помилка"); }
  };

  const afterTaskDefChange = () => { refreshSMMTasksDefinition(); refreshEvents(); };

  const handleAddTask = async () => {
    if (!newTaskDraft?.name?.trim()) return;
    try {
      const freq = newTaskDraft.frequency || "event";
      const payload = {
        name: newTaskDraft.name,
        days_before: parseInt(newTaskDraft.days_before) || 0,
        column: newTaskDraft.column,
        frequency: freq,
        is_teamwork: !!newTaskDraft.is_teamwork,
      };
      if (freq === "event") {
        payload.is_announcement = !!newTaskDraft.is_announcement;
        payload.series_master_only = !!newTaskDraft.series_master_only;
        payload.condition = newTaskDraft.condition || null;
      }
      await api.createTaskDef(payload);
      toast.success("додано!");
      refreshSMMTasksDefinition();
      refreshEvents();
      setShowAddTaskDialog(false);
      setNewTaskDraft({ name: "", days_before: 7, column: "management", frequency: "event", is_announcement: false, is_teamwork: false, series_master_only: false, condition: null });
    } catch { toast.error("помилка"); }
  };

  const allTasks = useMemo(() => {
    const mgmt = (allTaskDefs.management || []).map(t => ({ ...t, _col: 'менеджмент' }));
    const smm = (allTaskDefs.smm || []).map(t => ({ ...t, _col: 'smm' }));
    const mktg = (allTaskDefs.marketing || []).map(t => ({ ...t, _col: 'во' }));
    const monthly = (allTaskDefs.monthly || []).map(t => ({ ...t, _col: 'щомісяця', _colTarget: t.column === 'smm' ? 'smm' : t.column === 'marketing' ? 'во' : 'менеджмент' }));
    const daily = (allTaskDefs.daily || []).map(t => ({ ...t, _col: 'щоденно' }));
    // Split monthly by target column
    const monthlyMgmt = monthly.filter(t => t._colTarget === 'менеджмент');
    const monthlySMM = monthly.filter(t => t._colTarget === 'smm');
    const monthlyMktg = monthly.filter(t => t._colTarget === 'во');
    // Split daily by column
    const dailyMgmt = daily.filter(t => t.column === 'management');
    const dailySMM = daily.filter(t => t.column === 'smm');
    const dailyMktg = daily.filter(t => t.column === 'marketing');
    return { mgmt, smm, mktg, monthly, daily, monthlyMgmt, monthlySMM, monthlyMktg, dailyMgmt, dailySMM, dailyMktg };
  }, [allTaskDefs]);

  const TaskRow = ({ task }) => {
    const IconComponent = getIconComponent(task.icon || SMM_ICONS[task.id] || "circle");
    const badges = [];
    if (task.is_teamwork) badges.push("тімворк");
    if (task.is_announcement) badges.push("анонс");
    if (task.condition) badges.push(task.condition.type === "booking_below" ? `<${task.condition.threshold}%` : `>${task.condition.threshold}%`);
    if (task._colTarget && task._col !== 'щомісяця') badges.push(task._colTarget);
    return (
      <div className="reminder-item cursor-pointer hover:bg-black/3 transition-colors" data-testid={`settings-task-${task.id}`} onClick={() => setEditTask({
        ...task,
        column: task.column || (task._col === 'smm' ? 'smm' : task._col === 'во' ? 'marketing' : 'management'),
      })}>
        <div className="flex items-center gap-3 flex-1 min-w-0">
          <div className="task-icon"><IconComponent /></div>
          <div className="flex-1 min-w-0">
            <p className="font-medium text-sm truncate">{task.name}</p>
            <div className="flex items-center gap-2">
              <span className="text-xs text-secondary">за {task.days_before} дн.</span>
              {badges.map((b, i) => <span key={i} className="text-[10px] px-1.5 py-0.5 rounded-full bg-black/5 text-secondary">{b}</span>)}
            </div>
          </div>
        </div>
        <ChevronRight className="w-4 h-4 text-secondary" />
      </div>
    );
  };

  return (
    <div className="settings-desktop">
      <SettingsSections value={section} onChange={setSection} />
      {section === "connections" && <SettingsConnections />}
      {section === "unpaid" && <UnpaidBookingsSection />}
      {section === "tasks" && (
    <div className="desktop-columns-4 settings-task-columns" data-testid="settings-list">
      {/* Column 2: MANAGER + daily + monthly */}
      <div className="desktop-column work-panel panel-sand">
        <div className="px-4 py-3 flex items-center justify-between">
          <div>
            <span className="text-sm font-semibold tracking-wide">менеджер</span>
            <span className="text-xs text-secondary ml-2">({allTasks.mgmt.length})</span>
          </div>
          <button className="add-btn" title="новий таск" onClick={() => { setNewTaskDraft({ name: "", days_before: 7, column: "management", is_announcement: false, is_teamwork: false, series_master_only: false }); setShowAddTaskDialog(true); }}>
            <Plus className="w-4 h-4" />
          </button>
        </div>
        <div className="column-content space-y-4">
          {allTasks.dailyMgmt.length > 0 && (
            <div>
              <p className="text-xs text-secondary font-medium mb-2 uppercase tracking-wider">щоденно</p>
              <div className="space-y-0.5">{allTasks.dailyMgmt.map(t => <TaskRow key={t.id} task={t} />)}</div>
            </div>
          )}
          <div>
            <p className="text-xs text-secondary font-medium mb-2 uppercase tracking-wider">на подію</p>
            <div className="space-y-0.5">{allTasks.mgmt.sort((a, b) => b.days_before - a.days_before).map(t => <TaskRow key={t.id} task={t} />)}</div>
          </div>
          {allTasks.monthlyMgmt.length > 0 && (
            <div>
              <p className="text-xs text-secondary font-medium mb-2 uppercase tracking-wider">щомісяця ({allTasks.monthlyMgmt.length})</p>
              <div className="space-y-0.5">{allTasks.monthlyMgmt.sort((a, b) => b.days_before - a.days_before).map(t => <TaskRow key={t.id} task={t} />)}</div>
            </div>
          )}
        </div>
      </div>

      {/* Column 3: SMM + daily + monthly */}
      <div className="desktop-column work-panel panel-sand">
        <div className="px-4 py-3 flex items-center justify-between">
          <div>
            <span className="text-sm font-semibold tracking-wide">smm</span>
            <span className="text-xs text-secondary ml-2">({allTasks.smm.length})</span>
          </div>
          <button className="add-btn" title="новий таск" onClick={() => { setNewTaskDraft({ name: "", days_before: 7, column: "smm", is_announcement: false, is_teamwork: false, series_master_only: false }); setShowAddTaskDialog(true); }}>
            <Plus className="w-4 h-4" />
          </button>
        </div>
        <div className="column-content space-y-4">
          {allTasks.dailySMM.length > 0 && (
            <div>
              <p className="text-xs text-secondary font-medium mb-2 uppercase tracking-wider">щоденно</p>
              <div className="space-y-0.5">{allTasks.dailySMM.map(t => <TaskRow key={t.id} task={t} />)}</div>
            </div>
          )}
          <div>
            <p className="text-xs text-secondary font-medium mb-2 uppercase tracking-wider">на подію</p>
            <div className="space-y-0.5">{allTasks.smm.sort((a, b) => b.days_before - a.days_before).map(t => <TaskRow key={t.id} task={t} />)}</div>
          </div>
          {allTasks.monthlySMM.length > 0 && (
            <div>
              <p className="text-xs text-secondary font-medium mb-2 uppercase tracking-wider">щомісяця ({allTasks.monthlySMM.length})</p>
              <div className="space-y-0.5">{allTasks.monthlySMM.sort((a, b) => b.days_before - a.days_before).map(t => <TaskRow key={t.id} task={t} />)}</div>
            </div>
          )}
        </div>
      </div>

      {/* Column 4: MARKETER + daily + monthly */}
      <div className="desktop-column work-panel panel-sand">
        <div className="px-4 py-3 flex items-center justify-between">
          <div>
            <span className="text-sm font-semibold tracking-wide">во</span>
            <span className="text-xs text-secondary ml-2">({allTasks.mktg.length})</span>
          </div>
          <button className="add-btn" title="новий таск" onClick={() => { setNewTaskDraft({ name: "", days_before: 7, column: "marketing", is_announcement: false, is_teamwork: false, series_master_only: false }); setShowAddTaskDialog(true); }}>
            <Plus className="w-4 h-4" />
          </button>
        </div>
        <div className="column-content space-y-4">
          {allTasks.dailyMktg.length > 0 && (
            <div>
              <p className="text-xs text-secondary font-medium mb-2 uppercase tracking-wider">щоденно</p>
              <div className="space-y-0.5">{allTasks.dailyMktg.map(t => <TaskRow key={t.id} task={t} />)}</div>
            </div>
          )}
          <div>
            <p className="text-xs text-secondary font-medium mb-2 uppercase tracking-wider">на подію</p>
            <div className="space-y-0.5">{allTasks.mktg.sort((a, b) => b.days_before - a.days_before).map(t => <TaskRow key={t.id} task={t} />)}</div>
            {allTasks.mktg.length === 0 && <p className="text-secondary text-center py-4 text-sm">немає завдань</p>}
          </div>
          {allTasks.monthlyMktg.length > 0 && (
            <div>
              <p className="text-xs text-secondary font-medium mb-2 uppercase tracking-wider">щомісяця ({allTasks.monthlyMktg.length})</p>
              <div className="space-y-0.5">{allTasks.monthlyMktg.sort((a, b) => b.days_before - a.days_before).map(t => <TaskRow key={t.id} task={t} />)}</div>
            </div>
          )}
        </div>
      </div>
    </div>
      )}
    {editTask && (
      <Dialog open={!!editTask} onOpenChange={() => setEditTask(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>редагувати таск</DialogTitle>
            <DialogDescription>зміни записуються в історію — можна відкотити</DialogDescription>
          </DialogHeader>
          <TaskDefEditor draft={editTask} setDraft={setEditTask} />
          <DialogFooter className="mt-6 flex gap-2">
            <DeleteTaskDefButton task={editTask} afterChange={afterTaskDefChange} onDeleted={() => setEditTask(null)} />
            <button className="btn-dark flex-1 h-11" onClick={handleSaveTask}>зберегти</button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    )}

    <Dialog open={showAddTaskDialog} onOpenChange={setShowAddTaskDialog}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>новий таск</DialogTitle>
          <DialogDescription>система буде створювати його автоматично для кожної події</DialogDescription>
        </DialogHeader>
        <TaskDefEditor draft={newTaskDraft} setDraft={setNewTaskDraft} />
        <DialogFooter className="mt-6">
          <button className="btn-dark w-full h-11" onClick={handleAddTask}>створити</button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    </div>
  );
};
// ==================== ГРОШІ ====================

const MONEY_STYLES = `

.money-screen, .money-entry-editor{
  --canvas:var(--garden-coal); --paper:var(--garden-sand); --field:var(--garden-sand-field); --field-hover:#cbb99a;
  --ink:var(--garden-coal); --muted:var(--garden-sand-muted); --faint:#685c49; --divider:#c8b99d;
  --income:var(--garden-moss,#2f3a22); --on-income:var(--garden-sand); --income-detail:var(--garden-moss-dim);
  --lime:var(--garden-lime,#d4e040); --expense:#824220;
}
.money-screen *{box-sizing:border-box}
.money-screen{margin:0;background:var(--canvas);color:var(--paper);
     font:500 16px/1.37 Geist,Arial,sans-serif;-webkit-font-smoothing:antialiased}
.money-screen button{font:inherit;border:0;background:none;color:inherit;cursor:pointer}
.money-screen input,.money-screen textarea{font:inherit}
.money-screen h1,.money-screen h2,.money-screen h3,.money-screen p{margin:0}
.money-screen svg{display:block}
.money-screen .n{font-variant-numeric:tabular-nums;font-weight:700;letter-spacing:-.04em}
.money-screen .page{max-width:1180px;margin:0 auto;padding:28px 24px 80px}

/* шапка */
.money-screen .top{display:flex;align-items:center;justify-content:space-between;gap:20px;margin-bottom:26px}
.money-screen .head{display:flex;align-items:center}
.money-screen h1{font-size:32px;line-height:38px;letter-spacing:-.035em;font-weight:700}
.money-screen .acts{display:flex;align-items:center;gap:8px}
.money-screen .btn{height:48px;padding:0 22px;border-radius:24px;font-size:16px;font-weight:600}
.money-screen .btn-lime{background:var(--lime);color:var(--ink)}
.money-screen .btn-soft{background:var(--paper)}

/* Гроші: праворуч дії журналу й окрема кнопка закриття. */
.money-screen .section-header { flex-wrap:nowrap; padding-right:28px; }
.money-screen .section-header-tools { flex:1; min-width:0; }
.money-screen .section-header .acts { margin-left:auto; }
.money-screen .section-header .section-close { position:static; flex:none; padding:0; }
.money-screen .act-in { background:var(--garden-moss); color:var(--garden-sand); }
.money-screen .act-out { background:var(--garden-sand); color:var(--garden-coal); }
.money-screen .act-in:hover { background:#405033; }
.money-screen .act-out:hover { background:var(--garden-sand-field); }

/* період */
.money-screen .pick{display:flex;align-items:center;gap:4px;margin:0 0 0 18px}
.money-screen .chip{height:40px;padding:0 14px;border-radius:20px;background:var(--paper);
  font-size:15px;font-weight:600;display:inline-flex;align-items:center;gap:8px}
.money-screen .drop .chip{background:#3b3a37;color:#f1efea}
.money-screen .drop .chip:is(:hover,[aria-expanded=true]){background:#4a4945}
.money-screen .chip svg{opacity:.55}
.money-screen .arw{width:40px;height:40px;border-radius:20px;color:var(--muted);display:grid;place-items:center}
.money-screen .arw:hover{background:var(--paper);color:var(--ink)}
.money-screen .arw[disabled]{opacity:.28;pointer-events:none}
.money-screen .drop{position:relative}
.money-screen .menu{position:absolute;top:46px;left:0;z-index:30;background:var(--paper);border-radius:24px;
  padding:8px;min-width:208px;box-shadow:0 10px 36px #211f1926,0 0 0 1px var(--divider)}
.money-screen .menu[hidden]{display:none}
.money-screen .menu > button{display:flex;align-items:center;gap:14px;width:100%;height:44px;padding:0 14px;
  border-radius:16px;font-size:15px;font-weight:600;color:var(--muted)}
.money-screen .menu > button:hover,.money-screen .menu > button[aria-pressed=true]{background:var(--field);color:var(--ink)}
.money-screen .menu .nm{flex:1;text-align:left}
.money-screen .menu .pr{font-variant-numeric:tabular-nums;font-weight:700;letter-spacing:-.03em;color:var(--ink)}
.money-screen .menu .pr.minus{color:var(--expense)}

/* числа */
.money-screen .totals{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:28px}
.money-screen .tot{background:var(--paper);border-radius:32px;padding:22px 24px 24px}
.money-screen .tot .lb{font-size:14px;color:var(--muted);margin-bottom:10px}
.money-screen .tot .v{font-size:40px;line-height:42px}
.money-screen .tot .v.out{color:var(--expense)}
.money-screen .tot .sub{font-size:14px;color:var(--faint);margin-top:8px}
.money-screen .tot.hero{background:var(--paper)}
.money-screen .tot:first-child,.money-screen .book-in .list{
  --ink:var(--on-income); --muted:var(--income-detail); --faint:var(--income-detail); --row-line:rgb(230 218 196 / 7%);
  background:var(--income);color:var(--ink)
}

/* колонки */
.money-screen .books{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.money-screen .sec{display:flex;align-items:center;gap:10px;padding:0 6px 10px}
.money-screen .sec h2{font-size:18px;line-height:24px;letter-spacing:-.015em;font-weight:600}
.money-screen .ledger-order{position:relative;display:inline-flex;align-items:center;margin-left:auto;color:var(--garden-muted)}
.money-screen .ledger-order select{appearance:none;border:0;border-radius:8px;min-height:34px;padding:0 20px 0 6px;background:transparent;color:inherit;color-scheme:dark;font:500 13px/1.3 Geist,Arial,sans-serif;cursor:pointer}
.money-screen .ledger-order svg{position:absolute;right:4px;pointer-events:none}
.money-screen .ledger-order:hover{color:var(--garden-sand)}
.money-screen .ledger-order select:focus-visible{outline:2px solid currentColor;outline-offset:1px}
.money-screen .list{background:var(--paper);border-radius:32px;padding:0 20px}
.money-screen .row{display:flex;align-items:center;gap:14px;min-height:62px;padding:12px 0;
     box-shadow:inset 0 -1px 0 var(--row-line, rgb(14 13 11 / 8%))}
.money-screen .row:last-child{box-shadow:none}
.money-screen .row .d{width:46px;font-size:14px;color:var(--faint);font-variant-numeric:tabular-nums}
.money-screen .row .w{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.money-screen .row .w i{font-style:normal;color:var(--muted)}
.money-screen .row .a{font-size:17px;white-space:nowrap}
.money-screen .row .a.out{color:var(--expense)}
.money-screen .foot{padding:14px 6px 0;font-size:14px;color:var(--faint)}

/* Текст на вугільному тлі та на робочих плашках. */
.money-screen :is(.list,.tot,.chip,.btn-soft,.menu,.mobile-profit,.ledger-switch){color:var(--ink)}
.money-screen :is(.arw,.foot){color:var(--garden-muted)}
.money-screen .load-error{color:var(--garden-clay)}
.money-screen button:focus-visible{outline-color:currentColor}

.money-screen .entry-calendar{width:min(100%,334px);margin:12px auto}
.money-screen .entry-calendar .dsk-calcard{border-radius:24px;overflow:hidden}
.money-screen .entry-calendar .is-selected{background:var(--garden-coal);color:var(--garden-sand)}
.money-screen .phone-entry .entry-date{display:flex;align-items:center;justify-content:space-between;gap:4px;background:var(--field);color:var(--ink);width:100%;min-height:48px;padding:0 12px;border-radius:16px;margin-top:4px;font:500 16px Geist,Arial,sans-serif}
.money-screen .dates .cal[aria-expanded=true]{background:var(--field-hover)}
/* попап запису */
.money-screen .scrim{position:fixed;inset:0;background:rgba(5,5,4,.66);display:flex;align-items:center;
       justify-content:center;padding:24px;z-index:40}
.money-screen .scrim[hidden]{display:none}
.money-screen .modal{width:min(540px,100%);background:var(--paper);border-radius:28px;padding:18px}
.money-screen .mtop{display:flex;align-items:center;gap:8px;margin-bottom:14px}
.money-screen .seg{display:flex;gap:4px;padding:4px;background:var(--field);border-radius:22px}
.money-screen .seg button{height:36px;padding:0 16px;border-radius:18px;font-size:15px;font-weight:600;color:var(--muted)}
.money-screen .seg button[aria-pressed=true]{background:var(--ink);color:var(--paper)}
.money-screen .x{width:36px;height:36px;border-radius:18px;color:var(--muted);display:grid;place-items:center}
.money-screen .x:hover{background:var(--field)}
.money-screen .ml{margin-left:auto}

.money-screen .field{position:relative;background:var(--field);border-radius:20px;padding:16px 16px 12px}
.money-screen .field textarea{display:block;width:100%;background:none;border:0;outline:none;resize:none;
  color:var(--ink);font:500 18px/1.45 Geist,Arial,sans-serif;min-height:104px;
  padding:0 56px 12px 0}
.money-screen .field textarea::placeholder{color:var(--faint)}
.money-screen .dates{display:flex;align-items:center;gap:4px}
.money-screen .dates button{height:36px;padding:0 13px;border-radius:18px;font-size:14px;font-weight:600;color:var(--muted)}
.money-screen .dates button:hover{background:var(--field-hover);color:var(--ink)}
.money-screen .dates button[aria-pressed=true]{background:var(--ink);color:var(--paper)}
.money-screen .dates .cal{width:36px;padding:0;display:grid;place-items:center}

/* теги */
.money-screen .tags{display:flex;gap:4px;margin-top:12px;align-items:center}
.money-screen .tags.open{flex-wrap:wrap}
.money-screen .tags button{height:40px;padding:0 15px;border-radius:20px;font-size:15px;font-weight:600;
  background:var(--field);color:var(--muted);white-space:nowrap;flex:none}
.money-screen .tags button:hover{background:var(--field-hover);color:var(--ink)}
.money-screen .tags button[aria-pressed=true]{background:var(--ink);color:var(--paper)}
.money-screen .tags .ico{width:40px;padding:0;display:grid;place-items:center;color:var(--muted)}
.money-screen .tags .star{color:#386228;margin-right:-4px}
.money-screen .save{width:100%;height:54px;margin-top:14px;border-radius:27px;background:var(--lime);
  color:var(--ink);font-size:16px;font-weight:600}


.money-screen{position:fixed;inset:0;z-index:50;overflow:auto;overscroll-behavior:contain;color-scheme:light}
.money-screen:has(dialog[open]){overflow:hidden}
.money-screen .scrim{margin:0;border:0;width:100%;height:100%;max-width:none;max-height:none;color:var(--ink)}
.money-screen .scrim:not([open]){display:none}
.money-screen .scrim::backdrop{background:transparent}
.money-screen .modal{max-height:100%;overflow:auto}
.money-screen :is(input,select,textarea){color-scheme:light}
.money-screen .mic-hint{position:absolute;right:5px;top:59px;font-size:10px;color:var(--muted)}
.money-screen .field textarea{padding-right:78px}
.money-screen .bar{display:flex;align-items:center;justify-content:space-between}
.money-screen .receipt-clip{width:36px;height:36px;display:grid;place-items:center;border-radius:18px;color:var(--muted)}
.money-screen .receipt-clip:hover{color:var(--ink);background:var(--field-hover)}
.money-screen .receipt-total{display:grid;gap:4px;margin:0 78px 12px 0;font-size:14px;color:var(--muted)}
.money-screen .receipt-total input{max-width:180px;width:100%;padding:6px 10px;border-radius:10px;background:var(--paper);color:var(--ink);font-weight:600}
.money-screen .receipt-status,.money-screen .form-error,.money-screen .load-error{margin:12px 2px 0;font-size:14px;color:var(--muted)}
.money-screen .form-error{color:var(--expense)}
.money-screen button:focus-visible{outline:2px solid currentColor;outline-offset:2px}
.money-screen .grab{display:none}
.money-screen .foot a{color:inherit}
.money-screen .foot a:hover{text-decoration:underline}
.money-screen .w{text-align:left}
.money-screen .btn:disabled,.money-screen .save:disabled{cursor:default}
.money-screen .save:disabled{background:var(--field-hover);color:var(--muted)}
.money-screen .tags{flex-wrap:wrap}
.money-screen .tag-sizing{position:relative;height:0;overflow:hidden;visibility:hidden}
.money-screen .tag-sizing .tags{margin:0;flex-wrap:nowrap}
.money-screen .screen-nav{display:flex;justify-content:space-between;gap:8px;margin-top:26px}
.money-screen .menu{max-height:55vh;overflow:auto}
@media(max-width:540px){.money-screen .drop:nth-last-child(2) .menu{left:auto;right:0}}
@media(max-width:760px){
 .money-screen .page{padding:20px 16px 40px}
 .money-screen .top,.money-screen .head{flex-wrap:wrap;gap:12px}
 .money-screen .pick{margin:0;gap:2px}
 .money-screen .top{align-items:flex-start}
 .money-screen .totals{gap:4px;margin-bottom:20px}
 .money-screen .tot{padding:14px 10px;border-radius:18px;min-width:0}
 .money-screen .tot .v{font-size:clamp(15px,4.4vw,30px);line-height:1.12;overflow-wrap:anywhere}
 .money-screen .tot .sub{font-size:12px}
 .money-screen .books{grid-template-columns:minmax(0,1fr);gap:24px}
 .money-screen .scrim{align-items:flex-end;padding:0}
 .money-screen .modal{border-radius:28px 28px 0 0;padding:12px 16px max(20px,env(safe-area-inset-bottom))}
 .money-screen .grab{display:block;width:40px;height:4px;border-radius:2px;background:var(--field-hover);margin:0 auto 14px}
 .money-screen .modal .seg{flex:1}
 .money-screen .modal .seg button{flex:1;padding:0 8px}
 .money-screen .modal .mtop{gap:0}
 .money-screen .modal .x{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
 .money-screen .modal .x:focus-visible{position:static;width:36px;height:36px;clip-path:none}
 .money-screen .field textarea{min-height:88px;font-size:17px}
}
.money-screen .ledger-switch{display:none}
@media(max-width:760px){
 .money-screen.money-phone{--nav-space:calc(74px + env(safe-area-inset-bottom))}
 .money-screen.money-phone .page{max-width:520px;padding:20px 16px calc(100px + var(--nav-space))}
 .money-screen.money-phone .top{margin-bottom:16px}
 .money-screen.money-phone .head{width:100%;justify-content:space-between;align-items:center;flex-wrap:nowrap;gap:8px}
 .money-screen.money-phone .chip{min-height:44px;height:auto;line-height:1.2;padding:8px 14px}
 .money-screen.money-phone .mobile-period .menu{left:auto;right:0;width:min(265px,calc(100vw - 40px));max-height:65dvh}
 .money-screen.money-phone .scale-label input{width:8.5em;max-width:60%;min-height:44px;background:var(--paper);color:var(--ink)}
 .money-screen.money-phone .scale-label{padding:0 10px 6px;display:flex;align-items:center;justify-content:space-between;color:var(--muted)}
 .money-screen.money-phone select{background:var(--paper);color:var(--ink);min-height:44px;padding:0 6px;font:inherit}
 .money-screen.money-phone .acts{position:fixed;left:0;right:0;bottom:var(--nav-space);
   z-index:39;padding:12px 16px;background:var(--canvas);justify-content:center}
 .money-screen.money-phone .acts::after{content:"";position:absolute;inset:100% 0 auto;height:var(--nav-space);background:var(--canvas)}
 .money-screen.money-phone .mobile-add{width:min(488px,100%);height:52px;border-radius:26px;display:flex;align-items:center;justify-content:center;gap:8px}
 .money-screen.money-phone .mobile-profit{padding:16px 18px 18px;background:var(--paper);border-radius:24px}
 .money-screen.money-phone .mobile-profit>span{color:var(--muted);font-size:14px}
 .money-screen.money-phone .mobile-profit strong{display:block;margin-top:2px;font-size:40px;line-height:1.15}
 .money-screen.money-phone .cur{font-size:.6em;font-weight:500;letter-spacing:0;color:var(--muted);margin-right:.22em;vertical-align:.12em}
 .money-screen.money-phone strong.n{white-space:nowrap}
 .money-screen.money-phone .ledger-switch{display:grid;grid-template-columns:1fr 1fr;gap:4px;padding:4px;margin-top:8px;
   border-radius:24px;background:var(--garden-inner)}
 .money-screen.money-phone .ledger-switch button{min-width:0;padding:10px 14px 11px;text-align:left;border-radius:20px;color:var(--garden-muted)}
 .money-screen.money-phone .ledger-switch button>span{display:block;font-size:13px}
 .money-screen.money-phone .ledger-switch strong{font-size:18px;color:var(--garden-sand)}
 .money-screen.money-phone .ledger-switch button[aria-pressed=false] .cur{color:var(--garden-muted)}
 .money-screen.money-phone .ledger-switch button[aria-pressed=true]{background:var(--paper);color:var(--muted)}
 .money-screen.money-phone .ledger-switch button[aria-pressed=true] strong{color:var(--ink)}
 .money-screen.money-phone .mobile-book-head{display:flex;align-items:center;justify-content:space-between;margin:16px 2px 6px;min-height:32px}
 .money-screen.money-phone .mobile-book-head h2{font-size:18px;font-weight:600}
 .money-screen.money-phone .ledger-order select{font:500 13px/1.3 Geist,Arial,sans-serif;min-height:44px;background:transparent;color:inherit;padding:0 20px 0 6px}
 .money-screen.money-phone .books[data-direction=in] .book-out,
 .money-screen.money-phone .books[data-direction=out] .book-in{display:none}
 .money-screen.money-phone .sec{padding:4px 0;justify-content:flex-end}
 .money-screen.money-phone .sec h2,.money-screen.money-phone .sec .sp{display:none}
 .money-screen.money-phone .list{padding:0 14px;border-radius:22px}
 .money-screen.money-phone .row{gap:10px;width:100%;text-align:left}
 .money-screen.money-phone .row .w{white-space:normal;overflow-wrap:anywhere;line-height:1.3}
 .money-screen.money-phone .row .w i{display:block;font-size:14px;margin-top:1px}
 .money-screen.money-phone .row .d{width:36px;flex-shrink:0}
 .money-screen.money-phone .modal .x{position:static;width:44px;height:44px;clip-path:none;margin-left:6px}
 .money-screen.money-phone .modal{max-height:92dvh}
 .money-screen.money-phone .receipt-clip{width:44px;height:44px}
 .money-screen.money-phone .dates button{height:44px}
 .money-screen.money-phone .receipt-total input{font-size:18px}
 .money-screen .phone-entry{overscroll-behavior:contain;scroll-padding:12px}
 .money-screen .phone-entry .mtop{margin-bottom:16px;padding:2px 4px 0;box-shadow:inset 0 -1px 0 rgb(14 13 11 / 10%)}
 .money-screen .phone-entry .seg{gap:20px;padding:0;background:none}
 .money-screen.money-phone .phone-entry .seg button{flex:none;min-height:44px;padding:0 0 8px;border-radius:0;font-size:16px;color:var(--faint)}
 .money-screen .phone-entry .seg button[aria-pressed=true]{background:none;color:var(--ink);box-shadow:inset 0 -2px var(--ink)}
 .money-screen .phone-entry .entry-ways{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:16px}
 .money-screen .phone-entry .entry-ways button{display:flex;min-width:0;letter-spacing:-.02em;align-items:center;justify-content:center;gap:8px;
   height:52px;border-radius:26px;font-size:16px;font-weight:600;background:var(--field);color:var(--ink)}
 .money-screen .phone-entry .entry-ways .entry-voice{background:var(--ink);color:var(--paper)}
 .money-screen .phone-entry .entry-voice[aria-pressed=true]{background:var(--garden-moss)}
 .money-screen .phone-entry .entry-voice svg{flex:none;width:18px;height:18px}
 .money-screen .phone-entry .entry-stop{width:12px;height:12px;border-radius:3px;background:var(--garden-lime)}
 .money-screen .phone-entry .entry-ways button:disabled{opacity:.4;cursor:default}
 .money-screen .phone-entry .save{margin-top:16px}
 .money-screen .phone-entry .entry-amount-row{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:12px 16px;background:var(--field);border-radius:20px}
 .money-screen .phone-entry label{display:block;font-size:13px;font-weight:500;color:var(--muted)}
 .money-screen .phone-entry .entry-amount{min-width:0;flex:1}
 .money-screen .phone-entry .entry-amount input{display:block;width:100%;min-height:44px;border:0;background:none;color:var(--ink);font:600 32px/1.2 Geist,Arial,sans-serif;letter-spacing:-.045em}
 .money-screen .phone-entry .entry-amount input::placeholder{color:var(--faint)}
 .money-screen .phone-entry .entry-note{margin-top:8px;padding:12px 16px}
 .money-screen .phone-entry .entry-note textarea{min-height:48px;padding:6px 0 0;font-size:17px;line-height:1.35}
 .money-screen .phone-entry .entry-details{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin:8px 0 0}
 .money-screen .phone-entry .entry-details label{min-width:0;padding:0}
 .money-screen .phone-entry .entry-details :is(input,select){display:block;appearance:none;border:0;border-radius:16px;background:var(--field);color:var(--ink);width:100%;min-width:0;min-height:48px;margin:4px 0 0;padding:0 28px 0 12px;text-overflow:ellipsis;font:500 16px Geist,Arial,sans-serif}
 .money-screen .phone-entry .entry-select{position:relative;display:block}
 .money-screen .phone-entry .entry-select svg{position:absolute;right:12px;top:calc(50% + 2px);transform:translateY(-50%);pointer-events:none;color:var(--ink)}
 .money-screen .phone-entry .save:disabled{background:var(--field-hover);color:var(--muted)}
 .money-screen.money-phone .foot.screen-nav{flex-wrap:wrap}
}

/* окрема сторінка запису */
.money-screen.money-entry-page .entry-amount input:focus-visible{outline:none;box-shadow:none}
.money-screen.money-entry-page .entry-amount-row:has(input:focus-visible){outline:2px solid var(--ink);outline-offset:-2px}
.money-screen.money-entry-page .entry-note:has(textarea:focus-visible){outline:2px solid var(--ink);outline-offset:-2px}
.money-screen.money-entry-page main{width:min(540px,100%);margin:0 auto;
  padding:max(24px,env(safe-area-inset-top)) 16px max(24px,env(safe-area-inset-bottom))}
.money-screen .entry-head{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:0 4px;margin-bottom:16px;color:var(--garden-sand)}
.money-screen .entry-head h1{font-size:28px;line-height:34px}
.money-screen .entry-head a{display:inline-flex;align-items:center;min-height:44px;font-size:16px;font-weight:500;color:var(--garden-muted)}
.money-screen .entry-head a:hover{color:var(--garden-sand)}
.money-screen .entry-head a:focus-visible{outline:2px solid currentColor;outline-offset:2px;border-radius:8px}
.money-screen.money-entry-page .modal{max-height:none;overflow:visible;padding:16px;border-radius:28px}
.money-screen.money-entry-page .seg{flex:1}
.money-screen.money-entry-page .seg button{flex:1;height:44px}

/* Редагування запису відкривається через портал поза журналом. */
.sensa-home .money-entry-editor[role=dialog]{
  color-scheme:light;background:var(--paper)!important;color:var(--ink);border:0;box-shadow:0 12px 44px #211f1929
}
.sensa-home .money-entry-editor[role=dialog] h2{color:var(--ink)}
.sensa-home .money-entry-editor[role=dialog] p{color:var(--muted)}
.sensa-home .money-entry-editor[role=dialog]::before{display:none}
.sensa-home .money-entry-editor[role=dialog] :is(input,select){
  background:var(--field);color:var(--ink);border:1px solid var(--divider);color-scheme:light
}
.sensa-home .money-entry-editor[role=dialog] button[type=submit]{background:var(--lime);color:var(--ink)}
.sensa-home .money-entry-editor[role=dialog] button[type=button].bg-destructive{background:var(--field);color:var(--expense)}
`;

const MONEY_CATEGORY_API = `${API}/finance/categories`;
const MONEY_OTHER = "інше";
const MONEY_CATEGORY_ADD = "__add_category";
const MONEY_CATEGORY_EDIT = "__edit_categories";

function financeError(error, fallback) {
  const detail = error.response?.data?.detail;
  return typeof detail === "string" ? detail : fallback;
}

function useMoneyCategories() {
  const [categories, setCategories] = useState([]);
  const [categoryError, setCategoryError] = useState("");
  const [categoryLoading, setCategoryLoading] = useState(true);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setCategoryLoading(true);
    setCategoryError("");
    axios.get(MONEY_CATEGORY_API, { signal: controller.signal })
      .then(({ data }) => { if (!controller.signal.aborted) setCategories(data.categories); })
      .catch(error => {
        if (!controller.signal.aborted) setCategoryError(financeError(error, "не вдалося завантажити категорії"));
      })
      .finally(() => { if (!controller.signal.aborted) setCategoryLoading(false); });
    return () => controller.abort();
  }, [retry]);
  const changeCategory = async (method, fields, row) => {
    const url = row ? `${MONEY_CATEGORY_API}/${encodeURIComponent(row.id)}` : MONEY_CATEGORY_API;
    const { data } = await axios({ method, url, data: fields });
    setCategories(previous => {
      const remaining = previous.filter(item => item.id !== data.id && item.id !== data.deleted);
      if (method !== "delete") remaining.push(data);
      return remaining.sort((a, b) => a.order - b.order || a.name.localeCompare(b.name, "uk"));
    });
    return method === "delete" ? null : data;
  };
  return { categories, categoryError, categoryLoading, changeCategory, retryCategories: () => setRetry(value => value + 1) };
}

function MoneyCategoryDialog({ rows, adding, onClose, onChange }) {
  const dialog = useRef(null);
  const [editing, setEditing] = useState(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const element = dialog.current;
    const opener = document.activeElement;
    element.showModal();
    return () => {
      element.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  const change = async (method, fields, row) => {
    setBusy(true);
    setError("");
    try {
      await onChange(method, fields, row);
      if (method === "post" || (editing && row?.id === editing.id && !("starred" in (fields || {})))) {
        setEditing(null);
        setName("");
      }
    } catch (requestError) {
      setError(financeError(requestError, "не вдалося оновити категорії. спробуй ще раз"));
    } finally {
      setBusy(false);
    }
  };
  return <dialog ref={dialog} className="money-category-dialog" aria-label="редагування категорій"
    onCancel={event => { event.preventDefault(); event.stopPropagation(); if (!busy) onClose(); }}
    onClick={event => { if (event.target === event.currentTarget && !busy) onClose(); }}>
    <section className="money-category-panel">
      <header><h2>категорії</h2>
        <button type="button" className="money-category-icon" aria-label="закрити категорії" disabled={busy} onClick={onClose}><X size={20} /></button>
      </header>
      <form onSubmit={event => {
        event.preventDefault();
        if (!busy && name.trim()) change(editing ? "patch" : "post", { name }, editing);
      }}>
        <input aria-label={editing ? "нова назва категорії" : "назва категорії"} autoFocus={adding}
          placeholder={editing ? "нова назва" : "нова категорія"} maxLength={64}
          value={name} disabled={busy} onChange={event => setName(event.target.value)} />
        <button type="submit" className="money-category-primary" disabled={busy || !name.trim()}>
          {editing ? "зберегти" : "додати"}
        </button>
        {editing && <button type="button" className="money-category-icon" aria-label="скасувати перейменування"
          disabled={busy} onClick={() => { setEditing(null); setName(""); }}><X size={17} /></button>}
      </form>
      {error && <p className="form-error" role="alert">{error}</p>}
      <ul>
        {rows.map(row => <li key={row.id}>
          <span>{row.name}</span>
          <button type="button" className="money-category-icon" aria-pressed={row.starred}
            aria-label={`зірочка для категорії «${row.name}»`} disabled={busy}
            onClick={() => change("patch", { starred: !row.starred }, row)}>
            <Star size={18} fill={row.starred ? "currentColor" : "none"} />
          </button>
          {row.name !== MONEY_OTHER && <>
            <button type="button" className="money-category-icon" aria-label={`перейменувати «${row.name}»`} disabled={busy}
              onClick={() => { setEditing(row); setName(row.name); dialog.current.querySelector("input").focus(); }}><Pencil size={17} /></button>
            <button type="button" className="money-category-icon is-danger" aria-label={`видалити «${row.name}»`} disabled={busy}
              onClick={() => change("delete", null, row)}><Trash2 size={17} /></button>
          </>}
        </li>)}
      </ul>
    </section>
  </dialog>;
}

const MONEY_DIRECTIONS = { out: "витратили", in: "заробили" };
const MONEY_PERIODS = { week: "тиждень", month: "місяць", quarter: "квартал", year: "рік", all: "весь час" };
const MONEY_SORT_LABELS = { date: ["новіші", "старіші"], amount: ["більші", "менші"] };
const MONEY_DATE_FORMAT = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Kyiv" });
const MONEY_UPDATE_FORMAT = new Intl.DateTimeFormat("uk-UA", {
  timeZone: "Europe/Kyiv", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit",
});
const MONEY_NUMBER_FORMAT = new Intl.NumberFormat("uk-UA", {
  minimumFractionDigits: 0, maximumFractionDigits: 2,
});
const MONEY_ENTRY_LIMIT = 5000;
const formatMoney = (value) => value == null ? "—" : MONEY_NUMBER_FORMAT.format(value);
const moneyToday = () => MONEY_DATE_FORMAT.format(new Date());
const moneyLocalDate = (date) => new Date(`${date}T12:00:00`);
const shiftMoneyDay = (date, days) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days, 12);
const moneyDateLabel = (date) => `${date.getDate()} ${UK_MONTHS[date.getMonth()]}`;

const getMoneyPeriod = (period, anchor) => {
  const year = anchor.getFullYear();
  const month = anchor.getMonth();
  if (period === "all") return { title: "весь час", label: "за весь час" };

  let start = new Date(year, month, 1);
  let end = new Date(year, month + 1, 0);
  let title = UK_MONTHS_NOMINATIVE[month] + (year === Number(moneyToday().slice(0,4)) ? "" : ` ${year}`);
  if (period === "week") {
    start = shiftMoneyDay(anchor, -((anchor.getDay() + 6) % 7));
    end = shiftMoneyDay(start, 6);
  } else if (period === "year") {
    start = new Date(year, 0, 1);
    end = new Date(year, 11, 31);
    title = String(year);
  } else if (period === "quarter") {
    const firstMonth = month - month % 3;
    start = new Date(year, firstMonth, 1);
    end = new Date(year, firstMonth + 3, 0);
    title = `${firstMonth / 3 + 1} квартал ${year}`;
  }
  const label = start.getMonth() === end.getMonth()
    ? `${start.getDate()}—${moneyDateLabel(end)}`
    : `${moneyDateLabel(start)} — ${moneyDateLabel(end)}`;
  if (period === "week") title = label;
  return {
    title, label,
    from: formatDateLocal(start), to: formatDateLocal(end),
    month: period === "month" ? formatDateLocal(start).slice(0, 7) : undefined,
  };
};

const getMoneyEntries = async (from, to, signal) => {
  const fetchEntries = async (date_from, date_to) => {
    const { data } = await api.getFinanceEntries({ date_from, date_to, limit: MONEY_ENTRY_LIMIT }, signal);
    return data.entries;
  };
  const entries = await fetchEntries(from, to);
  if (entries.length < MONEY_ENTRY_LIMIT) return entries;

  // The API sorts by date, so fetch the boundary day separately to keep every row on that day.
  const boundary = entries[entries.length - 1].date;
  const boundaryDate = moneyLocalDate(boundary);
  if (!Number.isFinite(boundaryDate.getTime())) throw new Error("не вдалося завантажити всі записи");
  const previous = formatDateLocal(shiftMoneyDay(boundaryDate, -1));
  const dayEntries = await fetchEntries(boundary, boundary);
  if (dayEntries.length === MONEY_ENTRY_LIMIT) throw new Error("забагато записів за один день");
  const older = from && previous < from ? [] : await getMoneyEntries(from, previous, signal);
  return [...entries.filter(entry => entry.date > boundary), ...dayEntries, ...older];
};

const sumMoneyEntries = (entries) => {
  let income = 0;
  let expense = 0;
  entries.forEach(({ status, direction, amount }) => {
    if (status !== "confirmed") return;
    const cents = Math.round(Number(amount) * 100);
    if (direction === "in") income += cents;
    if (direction === "out") expense += cents;
  });
  return { income: income / 100, expense: expense / 100 };
};

const getMoneyData = async ({ from, to, month }, signal) => {
  const previousMonth = month && formatDateLocal(new Date(Number(month.slice(0, 4)), Number(month.slice(5)) - 2, 1, 12)).slice(0,7);
  const [entries, monthly, previous] = await Promise.all([
    getMoneyEntries(from, to, signal),
    month ? api.getFinanceSummary(month, signal) : null,
    previousMonth ? api.getFinanceSummary(previousMonth, signal).catch(() => null) : null,
  ]);
  const { income, expense } = monthly?.data ?? sumMoneyEntries(entries);
  return { entries, income, expense, previousIncome: previous?.data?.income,
    previousLabel: previousMonth && UK_MONTHS_NOMINATIVE[Number(previousMonth.slice(5)) - 1], profit: (Math.round(income * 100) - Math.round(expense * 100)) / 100 };
};

const getMoneyEntryText = (entry, eventTitles) => {
  const category = entry.category || "інше";
  if (entry.direction === "out") return [category, entry.comment];
  const event = eventTitles[entry.event_id];
  return entry.counterparty ? [entry.counterparty, event || entry.comment] : [event || entry.comment || category];
};

const MoneyBook = ({ compact, direction, entries, eventTitles, onEdit, onSync, syncing, loading }) => {
  const [sort, setSort] = useState({ key: "date", date: 0, amount: 0 });
  const sorted = useMemo(() => entries.filter(entry => entry.direction === direction).sort((a, b) => {
    const difference = sort.key === "date" ? b.date.localeCompare(a.date) : b.amount - a.amount;
    return sort[sort.key] ? -difference : difference;
  }), [direction, entries, sort]);

  return (
    <section className={`book book-${direction}`} aria-label={direction === "in" ? "дохід" : "витрати"}>
      <div className={compact ? "mobile-book-head" : "sec"}>
        <h2>{direction === "out" ? "витрати" : compact ? "надходження" : "дохід"}</h2>
        {sorted.length > 1 && <label className="ledger-order">
          <select aria-label="сортування операцій" value={sort.key + sort[sort.key]}
            onChange={event => {
              const value = event.target.value;
              const key = value.slice(0, -1);
              setSort(previous => ({ ...previous, key, [key]: Number(value.slice(-1)) }));
            }}>
            {Object.entries(MONEY_SORT_LABELS).flatMap(([key, labels]) => labels.map((label, index) =>
              <option key={key + index} value={key + index}>{label}</option>))}
          </select>
          <ChevronDown size={12} aria-hidden="true" />
        </label>}
      </div>
      <div className="list">
        {sorted.map(entry => {
          if (compact) {
            const category = entry.category || "інше";
            const comment = entry.comment?.trim();
            const event = eventTitles[entry.event_id];
            const parts = direction === "in" ? [entry.counterparty, event, comment, category] : [comment, category];
            const [title, detail] = [...new Set(parts.filter(Boolean))];
            const subtitle = [detail, entry.status === "pending" && "очікує підтвердження"].filter(Boolean).join(", ");
            const amount = formatMoney(entry.amount);
            const row = <>
              <time className="d" dateTime={entry.date}>{entry.date.slice(5).split("-").reverse().join(".")}</time>
              <span className="w">{title}{subtitle && <i>{subtitle}</i>}</span>
              <span className={`a n ${direction}`}>{amount}</span>
            </>;
            return entry.source === "altegio" ? <div className="row" key={entry.id}>{row}</div> :
              <button type="button" className="row" key={entry.id} aria-label={`редагувати: ${title}, ${amount} грн`}
                onClick={() => onEdit(entry)}>{row}</button>;
          }
          const [title, detail] = getMoneyEntryText(entry, eventTitles);
          const description = [detail, entry.status === "pending" ? "очікує підтвердження" : ""].filter(Boolean).join(" · ");
          const content = <>{title}{description && <i> · {description}</i>}</>;
          return <div className="row" key={entry.id}>
            <time className="d" dateTime={entry.date}>{entry.date.slice(5).split("-").reverse().join(".")}</time>
            {entry.source === "altegio" ? <span className="w">{content}</span> :
              <button type="button" className="w" onClick={() => onEdit(entry)}>{content}</button>}
            <span className={`a n ${direction}`}>{entry.source === "manual" ? <button type="button" onClick={() => onEdit(entry)} aria-label={`Редагувати або видалити запис на ${entry.amount} грн`}>{formatMoney(entry.amount)} <Edit size={13} className="inline" /></button> : formatMoney(entry.amount)}</span>
          </div>;
        })}
        {!sorted.length && <p className="row foot">{loading ? "завантажую…" : "за цей період записів немає"}</p>}
      </div>
      {direction === "in"
        ? <button type="button" className="foot" aria-label="оновити оплати з Altegio" onClick={onSync} disabled={syncing}>{syncing ? "оновлюю оплати…" : "оплати через Altegio підтягуються самі"}</button>
        : !compact && <p className="foot">вносяться голосом або кнопкою «витратили»</p>}
    </section>
  );
};

const MoneyIcon = ({ name }) => {
  if (name === "mic") return (
    <svg className="g" width="13" height="16" viewBox="0 0 13 16" fill="none" aria-hidden="true">
      <rect x="4" y="1" width="5" height="8" rx="2.5" fill="currentColor" />
      <path d="M1.5 7.2a5 5 0 0 0 10 0M6.5 12.2V15" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
  if (name === "date") return (
    <svg className="g" width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
      <rect x="1" y="2.5" width="12" height="10.5" rx="2.5" stroke="currentColor" strokeWidth="1.3" />
      <path d="M1 6h12M4.3 1v2.4M9.7 1v2.4" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
  return (
    <svg width="13" height="13" viewBox="0 0 13 13" fill="none" aria-hidden="true">
      <path d="M6.5 11.5V2M2.5 6l4-4 4 4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
};

const matchMoneyCategory = (text, tags) => {
  const phrase = ` ${text.toLocaleLowerCase("uk-UA").replace(/[^\p{L}]+/gu, " ")} `;
  return tags.find(tag => phrase.includes(` ${tag} `));
};

const receiptLibrary = "https://cdn.jsdelivr.net/npm/tesseract.js@6.0.1/dist";
let receiptLibraryLoad;
function loadReceiptLibrary() {
  if (!receiptLibraryLoad) {
    receiptLibraryLoad = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = receiptLibrary + "/tesseract.min.js";
      script.integrity = "sha384-r1ru3tcf6FhnCFR4B7pIFG+BhFF9LlFtz/P1y4pblWn3AGs9y3lBx5SKLNf4+rED";
      script.crossOrigin = "anonymous";
      script.onload = () => resolve(window.Tesseract);
      script.onerror = () => {
        script.remove();
        receiptLibraryLoad = undefined;
        reject(new Error("не вдалося завантажити розпізнавання"));
      };
      document.head.appendChild(script);
    });
  }
  return receiptLibraryLoad;
}

function parseReceiptLines(rawText) {
  const lines = rawText.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const totalLabel = /^(загальна сума|сума до сплати|разом до сплати|до сплати|grand total|разом|всього|усього|total|сума)(?=[\s:=₴]|$)[\s:=₴]*/iu;
  const moneyValue = /^(\d{1,3}(?:[.,\s]\d{3})+|\d+)(?:[.,](\d{2}))?(?:\s*(?:грн\.?|₴|uah))?$/iu;
  const totals = [];
  lines.forEach((line, index) => {
    const label = line.match(totalLabel);
    if (!label) return;
    const value = (line.slice(label[0].length) || lines[index + 1] || "").match(moneyValue);
    if (value) totals.push({ index, amount: value[1].replace(/\D/g, "") + "." + (value[2] || "00"),
      priority: /до сплати|grand total/iu.test(label[1]) ? 1 : 0 });
  });
  totals.sort((a, b) => b.priority - a.priority || b.index - a.index);
  const total = totals[0];
  const conflicting = totals.some(candidate => candidate.priority === total.priority && candidate.amount !== total.amount);
  const items = (total ? lines.slice(0, total.index) : lines)
    .filter(line => !/^(?:(?:товарний|фіскальний|касовий) чек(?:\s*№.*)?|(?:сума знижки|пдв|знижка|підсумок|решта|картка|готівка|оплата|subtotal|tax)(?:\s|:).*)$/iu.test(line));
  return { amount: conflicting ? "" : total?.amount || "", items: items.join("\n") };
}

function suggestReceiptCategory(text, direction, tags) {
  const matched = matchMoneyCategory(text, tags);
  if (matched) return matched;
  if (direction === "out" && tags.includes("матеріали") && /папір|папер|фарб|клей|скотч|картон|серветк|тканин|олівц/iu.test(text)) return "матеріали";
  if (direction === "in" && tags.includes("квитки") && /квит(ок|к[аиів])/iu.test(text)) return "квитки";
  return "інше";
}

const MONEY_PENDING_KEY = "poriadok.money.pending.v1";

const MoneyComposer = ({ compact, page = false, initialDirection, onClose, onSaved, onCategoryRename }) => {
  const [direction, setDirection] = useState(initialDirection);
  const [text, setText] = useState("");
  const [expanded, setExpanded] = useState(false);
  const [categoryDialog, setCategoryDialog] = useState(null);
  const { categories, categoryError, categoryLoading, changeCategory, retryCategories } = useMoneyCategories();
  const rows = useMemo(() => categories.filter(row => row.direction === direction), [categories, direction]);
  const pinned = useMemo(() => rows.filter(row => row.starred).map(row => row.name), [rows]);
  const regular = useMemo(() => rows.filter(row => !row.starred && row.name !== MONEY_OTHER).map(row => row.name), [rows]);
  const tags = useMemo(() => rows.map(row => row.name), [rows]);
  const [limit, setLimit] = useState(4);
  const tagMeasure = useRef(null);
  const [category, setCategory] = useState(null);
  const [date, setDate] = useState(moneyToday);
  const [calendarMonth, setCalendarMonth] = useState(null);
  const dateTrigger = useRef(null);
  const toggleCalendar = () => setCalendarMonth(month => month ? null : moneyLocalDate(date));
  const dismissCalendar = () => {
    setCalendarMonth(null);
    dateTrigger.current?.focus({ preventScroll: true });
  };
  const [dateChoice, setDateChoice] = useState("default");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [manualAmount, setManualAmount] = useState(null);
  const [receiptAmount, setReceiptAmount] = useState(null);
  const [reading, setReading] = useState(false);
  const { recognitionRef, voicePhase, listening, voiceHint, toggleVoice } = useDictation(text, setText, {
    serverFallback: true,
    isBusy: () => receiptJob.current || saveInProgress.current,
    onStart: () => {
      setError("");
      setManualAmount(previous => previous || null);
    },
  });
  const receiptJob = useRef(null);
  const fileInput = useRef(null);
  const receiptMode = receiptAmount !== null;
  const fx = useMoneyFx(compact && !receiptMode && !listening ? text : "", date, manualAmount);
  const amountText = receiptAmount ?? fx.amount;
  const hasAmount = receiptMode || compact;
  const numericAmount = /^\d+(?:[.,]\d{1,2})?$/.test(amountText.trim()) ? Number(amountText.trim().replace(",", ".")) : 0;
  const canSave = hasAmount ? numericAmount > 0 : Boolean(text.trim());
  const dialogRef = useRef(null);
  const textareaRef = useRef(null);
  const amountRef = useRef(null);
  const saveInProgress = useRef(false);
  const [restored] = useState(() => {
    if (demoMode) return null;
    try { return JSON.parse(sessionStorage.getItem(MONEY_PENDING_KEY)); }
    catch { return null; }
  });
  const pendingRequest = useRef(restored);
  const finishSave = entry => {
    if (!demoMode) sessionStorage.removeItem(MONEY_PENDING_KEY);
    pendingRequest.current = null;
    onSaved(entry);
  };
  useEffect(() => {
    if (!restored) return;
    const controller = new AbortController();
    axios.get(`${API}/finance/requests/${restored.request_id}`, { signal: controller.signal })
      .then(({ data }) => { if (!controller.signal.aborted && pendingRequest.current) finishSave(data); })
      .catch(() => {});
    return () => controller.abort();
    // Only restore the request that was pending when this form opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restored]);
  useEffect(() => {
    const field = textareaRef.current;
    if (listening && field) field.scrollTop = field.scrollHeight;
  }, [listening, text]);


  useEffect(() => {
    if (page) {
      (amountRef.current || textareaRef.current).focus({ preventScroll: true });
      return () => receiptJob.current?.abort();
    }
    const dialog = dialogRef.current;
    const opener = document.activeElement;
    dialog.showModal();
    if (window.matchMedia("(min-width: 761px)").matches) textareaRef.current.focus();
    return () => {
      receiptJob.current?.abort();
      dialog.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, [page]);

  // Застосунок із головного екрана може висіти відкритим до наступного дня.
  useEffect(() => {
    if (!page || dateChoice !== "default") return;
    const updateDate = () => { if (!document.hidden) setDate(moneyToday()); };
    document.addEventListener("visibilitychange", updateDate);
    return () => document.removeEventListener("visibilitychange", updateDate);
  }, [page, dateChoice]);

  const selectedCategory = tags.includes(category) ? category : matchMoneyCategory(text, tags);
  const selectedExtra = regular.includes(selectedCategory) ? selectedCategory : null;
  const collapsedRegular = useMemo(() => selectedExtra
    ? [selectedExtra, ...regular.filter(tag => tag !== selectedExtra)]
    : regular, [regular, selectedExtra]);
  const measuredTags = useMemo(() => [...pinned, ...collapsedRegular], [pinned, collapsedRegular]);

  useEffect(() => {
    const row = tagMeasure.current;
    if (!row) return;
    const measure = () => {
      const widths = Array.from(row.children, el => el.getBoundingClientRect().width);
      let count = Math.min(widths.length, Math.max(pinned.length + Number(Boolean(selectedExtra)), 4));
      const minimum = pinned.length + Number(Boolean(selectedExtra));
      while (count > minimum && widths.slice(0, count).reduce((sum, width) => sum + width + 4, 44) > row.clientWidth) count--;
      setLimit(count);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    Array.from(row.children).forEach(el => observer.observe(el));
    measure();
    return () => observer.disconnect();
  }, [measuredTags, pinned.length, selectedExtra, compact]);
  const visibleTags = expanded
    ? [...pinned.filter(tag => tag !== MONEY_OTHER), ...regular, ...tags.filter(tag => tag === MONEY_OTHER)]
    : [...pinned, ...collapsedRegular.slice(0, Math.max(0, limit - pinned.length)),
      ...(selectedCategory === MONEY_OTHER && !pinned.includes(MONEY_OTHER) ? [MONEY_OTHER] : [])];
  const selectedCategoryId = rows.find(row => row.name === selectedCategory)?.id || "";
  const categoryEditor = categoryDialog && <MoneyCategoryDialog rows={rows} adding={categoryDialog === "add"}
    onClose={() => setCategoryDialog(null)} onChange={async (method, fields, row) => {
      const saved = await changeCategory(method, method === "post" ? { ...fields, direction } : fields, row);
      if (method === "post") setCategory(saved.name);
      else if (row) {
        setCategory(previous => previous === row.name ? saved?.name || MONEY_OTHER : previous);
        if (saved?.name && saved.name !== row.name) onCategoryRename?.();
      }
    }} />;

  const close = () => { if (!saveInProgress.current) onClose(); };

  const readReceipt = async event => {
    const file = event.target.files[0];
    event.target.value = "";
    if (!file || recognitionRef.current || receiptJob.current || saveInProgress.current) return;
    if (file.size > 15 * 1024 * 1024) {
      setError("обери фото до 15 МБ");
      return;
    }
    const job = new AbortController();
    receiptJob.current = job;
    setReading(true);
    setError("");
    let worker;
    let timer;
    let failRecognition;
    try {
      const failure = new Promise((_, reject) => {
        failRecognition = reject;
        job.signal.addEventListener("abort", () => reject(new Error("скасовано")), { once: true });
        timer = setTimeout(() => reject(new Error("час вичерпано")), 120000);
      });
      const recognize = async () => {
        const library = await loadReceiptLibrary();
        if (job.signal.aborted) return;
        worker = await library.createWorker("ukr", 1, {
          workerPath: receiptLibrary + "/worker.min.js",
          corePath: "https://cdn.jsdelivr.net/npm/tesseract.js-core@6.0.0",
          langPath: "https://cdn.jsdelivr.net/npm/@tesseract.js-data/ukr@1.0.0/4.0.0_best_int",
          errorHandler: failRecognition,
        });
        if (job.signal.aborted) { worker.terminate(); return; }
        const result = await worker.recognize(file);
        return result.data.text.trim();
      };
      const raw = await Promise.race([recognize(), failure]);
      if (!raw) throw new Error("фото без читабельного тексту");
      const draft = parseReceiptLines(raw);
      setReceiptAmount(compact ? draft.amount.replace(".", ",") : draft.amount);
      setText(previous => receiptMode ? draft.items : [previous.trim(), draft.items].filter(Boolean).join("\n"));
      setCategory(previous => (!receiptMode && previous) || suggestReceiptCategory(draft.items, direction, tags));
    } catch {
      if (!job.signal.aborted) setError("не вдалося прочитати чек. спробуй чіткіше фото або введи запис вручну");
    } finally {
      clearTimeout(timer);
      worker?.terminate();
      if (!job.signal.aborted) setReading(false);
      job.abort();
      receiptJob.current = null;
    }
  };

  const save = async (event) => {
    event.preventDefault();
    if (recognitionRef.current || reading || saveInProgress.current ||
      (!pendingRequest.current && (!canSave || categoryLoading || categoryError))) return;
    saveInProgress.current = true;
    setSaving(true);
    setError("");
    try {
      if (!pendingRequest.current) {
        const data = hasAmount ? {
          amount: numericAmount,
          category: selectedCategory || suggestReceiptCategory(text, direction, tags),
          comment: [fx.detail, text.trim()].filter(Boolean).join("\n"),
        } : (await api.parseFinanceEntry(text.trim())).data;
        if (!Number.isFinite(data.amount) || data.amount <= 0) {
          setError(receiptMode ? "перевір суму чека" : "вкажи суму в тексті");
          return;
        }
        const categoryFromApi = tags.includes(data.category) ? data.category : "інше";
        pendingRequest.current = {
          request_id: crypto.randomUUID(),
          direction,
          amount: data.amount,
          date,
          category: selectedCategory || categoryFromApi,
          counterparty: data.counterparty || null,
          event_id: data.event_id || null,
          comment: data.comment || "",
          raw_text: compact && hasAmount ? [text.trim(), amountText.trim()].filter(Boolean).join(" · ") : text.trim(),
          confidence: data.confidence,
          source: "manual",
          status: "confirmed",
        };
      }
      if (!demoMode) sessionStorage.setItem(MONEY_PENDING_KEY, JSON.stringify(pendingRequest.current));
      const requestUrl = `${API}/finance/requests/${pendingRequest.current.request_id}`;
      let result;
      try {
        result = await axios.put(requestUrl, pendingRequest.current);
      } catch (firstError) {
        if (firstError.response && firstError.response.status < 500) throw firstError;
        result = await axios.put(requestUrl, pendingRequest.current);
      }
      if (pendingRequest.current) finishSave(result.data);
    } catch (error) {
      if ([400, 422].includes(error.response?.status)) {
        if (!demoMode) sessionStorage.removeItem(MONEY_PENDING_KEY);
        pendingRequest.current = null;
      }
      setError(getApiErrorMessage(error, "Немає підтвердження. Повтори збереження цього запису."));
    } finally {
      saveInProgress.current = false;
      setSaving(false);
    }
  };

  const entryPrompt = "напиши, продиктуй або додай фото чека";
  const microphone = <DictationMic listening={listening} toggleVoice={toggleVoice} disabled={saving || reading} />;
  const calendar = calendarMonth && (
    <div className="entry-calendar">
      <GardenCalendar month={calendarMonth} onMonthChange={setCalendarMonth} selected={moneyLocalDate(date)}
        onSelect={day => {
          if (day) { setDate(formatDateLocal(day)); setDateChoice("calendar"); }
          dismissCalendar();
        }} />
    </div>
  );
  const form = (
      <form className={compact ? "modal phone-entry" : "modal"} onSubmit={save} aria-busy={saving}>
        <fieldset disabled={saving || Boolean(pendingRequest.current)} style={{ display: "contents" }}>
        {!page && <div className="grab" aria-hidden="true" />}
        <div className="modal-top mtop">
          <div className="switch seg" aria-label="напрямок">
            {Object.entries(MONEY_DIRECTIONS).map(([value, label]) => (
              <button type="button" key={value} aria-pressed={direction === value} disabled={saving || reading}
                onClick={() => { setExpanded(false); setDirection(value); setCategory(receiptMode ? suggestReceiptCategory(text, value, categories.filter(row => row.direction === value).map(row => row.name)) : null); setError(""); }}>{compact ? (value === "out" ? "витрата" : "надходження") : label}</button>
            ))}
          </div>
          {!page && <button className="x ml" type="button" aria-label="закрити" onClick={close} disabled={saving}>✕</button>}
        </div>
        <input ref={fileInput} type="file" hidden accept="image/png,image/jpeg,image/webp" onChange={readReceipt} />
        {compact ? <>
          <div className="entry-ways">
            <button className="entry-voice" type="button" aria-pressed={listening} onClick={toggleVoice}
              disabled={saving || reading || voicePhase === "stopping"}>
              {listening ? <span className="entry-stop" aria-hidden="true" /> : <MoneyIcon name="mic" />}
              {voicePhase === "stopping" ? "зупиняю…" : listening ? "зупинити" : "продиктувати"}
            </button>
            <button className="entry-photo" type="button" disabled={reading || saving || listening}
              onClick={() => fileInput.current.click()}><Camera size={18} aria-hidden="true" />
              {reading ? "читаю чек…" : receiptMode ? "інший чек" : "чек"}
            </button>
          </div>
          <div className="entry-amount-row">
            <label className="entry-amount">сума, ₴
              <input ref={amountRef} aria-label="сума, гривні" required inputMode="decimal" autoComplete="off" placeholder="0,00"
                value={amountText} disabled={saving || reading}
                onChange={event => { (receiptMode ? setReceiptAmount : setManualAmount)(event.target.value); setError(""); }} />
            </label>
          </div>
          <div className="entry-note field">
            <label htmlFor="phone-entry-note">{receiptMode ? "позиції чека" : direction === "out" ? "на що витратили" : "за що отримали"}</label>
            <textarea id="phone-entry-note" ref={textareaRef} rows={receiptMode ? 3 : 2} value={text}
              readOnly={saving || reading || listening}
              placeholder={listening ? "говори…" : direction === "out" ? "наприклад, кава для ведучих" : "наприклад, передоплата за подію"}
              onChange={event => { setText(event.target.value); setError(""); }} />
          </div>
          <div className="entry-details">
            <label>категорія<span className="entry-select"><select value={selectedCategoryId} disabled={saving || reading || listening}
              onChange={event => {
                const value = event.target.value;
                if (value === MONEY_CATEGORY_ADD || value === MONEY_CATEGORY_EDIT) {
                  event.target.value = selectedCategoryId;
                  setCategoryDialog(value === MONEY_CATEGORY_ADD ? "add" : "edit");
                } else setCategory(rows.find(row => row.id === value)?.name || null);
              }}>
              <option value="">автоматично</option>
              {rows.map(row => <option value={row.id} key={row.id}>{row.starred ? "★ " : ""}{row.name}</option>)}
              {!categoryLoading && !categoryError && <>
                <option value={MONEY_CATEGORY_ADD}>додати категорію</option>
                <option value={MONEY_CATEGORY_EDIT}>редагувати категорії</option>
              </>}
            </select><ChevronDown size={16} aria-hidden="true" /></span></label>
            <label>дата<button ref={dateTrigger} type="button" className="entry-date" aria-label="дата запису"
              aria-expanded={Boolean(calendarMonth)} disabled={saving || reading} onClick={toggleCalendar}>
              {moneyDateLabel(moneyLocalDate(date))}<MoneyIcon name="date" /></button></label>
          </div>
          {pinned.length > 0 && <div className="tags money-phone-pinned" aria-label="категорії із зірочкою">
            {pinned.map(tag => <button key={tag} type="button" aria-pressed={selectedCategory === tag}
              disabled={saving || reading || listening} onClick={() => setCategory(tag)}>
              <Star size={14} className="star" aria-hidden="true" fill="currentColor" /><span>{tag}</span>
            </button>)}
          </div>}
          {calendar}
        </> : <>
        <div className="composer field">
          {receiptMode && <label className="receipt-total">сума чека, ₴
            <input aria-label="сума чека" inputMode="decimal" value={receiptAmount} required
              disabled={saving || reading} onChange={event => setReceiptAmount(event.target.value)} />
          </label>}
          <textarea ref={textareaRef} rows={receiptMode ? 4 : 2} aria-label={receiptMode ? "позиції чека" : "запис про гроші"} placeholder={listening ? "говори…" : entryPrompt}
            value={text} readOnly={saving || reading || listening} onChange={event => { setText(event.target.value); setError(""); }} />
          {microphone}
          <div className="bar">
            <span className="dates">
              <button type="button" className="ctl" aria-pressed={dateChoice === "yesterday"} disabled={saving}
                onClick={() => {
                  setDate(formatDateLocal(shiftMoneyDay(moneyLocalDate(moneyToday()), -1)));
                  setCalendarMonth(null); setDateChoice("yesterday");
                }}>вчора</button>
              <button type="button" aria-pressed={dateChoice !== "yesterday"} disabled={saving}
                onClick={() => { setCalendarMonth(null); setDate(moneyToday()); setDateChoice("default"); }}>
                {dateChoice === "calendar" && date !== moneyToday() ? moneyDateLabel(moneyLocalDate(date)) : "сьогодні"}
              </button>
              <button type="button" className="cal" ref={dateTrigger} aria-label="обрати дату"
                aria-expanded={Boolean(calendarMonth)} disabled={saving} onClick={toggleCalendar}><MoneyIcon name="date" /></button>
            </span>
            <span className="sp" />
            <button type="button" className="receipt-clip" aria-label="додати фото чека"
              title="додати фото чека" disabled={saving || reading || listening}
              onClick={() => fileInput.current.click()}><Paperclip size={19} /></button>
          </div>
        </div>
        {calendar}
        <div className="tag-sizing" aria-hidden="true"><div className="tags" ref={tagMeasure}>
          {measuredTags.map(tag => <button key={tag} type="button" tabIndex={-1} disabled>{pinned.includes(tag) && <Star size={14} className="star" fill="currentColor" />}<span>{tag}</span></button>)}
        </div></div>
        <div className={`tags ${expanded ? "open" : ""}`} aria-label="категорії">
            {visibleTags.map(tag => (
              <button type="button" key={tag} aria-pressed={selectedCategory === tag} disabled={saving || reading}
                onClick={() => { setCategory(tag); setError(""); }}>{pinned.includes(tag) && <Star size={14} className="star" aria-hidden="true" fill="currentColor" />}<span>{tag}</span></button>
            ))}
            {expanded && <button className="ico money-category-settings" type="button" aria-label="редагувати категорії"
              onClick={() => setCategoryDialog("edit")}><Settings size={18} /></button>}
            {tags.length > 0 && <button className="ico" type="button" aria-expanded={expanded}
              aria-label={expanded ? "згорнути категорії" : "усі категорії"} onClick={() => setExpanded(value => !value)}>
              <ChevronDown size={16} style={{transform: expanded ? "rotate(180deg)" : undefined}} />
            </button>}
        </div>
        </>}
        {categoryError && <p className="form-error" role="alert">{categoryError} <button type="button" onClick={retryCategories}>повторити</button></p>}
        {(fx.hint || voiceHint) && <p className="receipt-status" role="status">{fx.hint || voiceHint}</p>}
        {(reading || receiptMode) && <p className="receipt-status" role="status">
          {reading ? "читаю чек…" : "перевір суму, позиції та категорію перед збереженням"}
        </p>}
        </fieldset>
        {pendingRequest.current && !saving && <p role="status">Перевірка попереднього запису · {formatMoney(pendingRequest.current.amount)} ₴ · {pendingRequest.current.date}</p>}
        {error && <p role="alert" className="form-error">{error}</p>}
        {!compact && listening ? <button key="stop" type="button" className="send save voice-stop" onClick={toggleVoice} disabled={voicePhase === "stopping"}>
          <DictationStopLabel voicePhase={voicePhase} />
        </button> : <button key="save" type="submit" className="send save" data-testid="money-save-btn" disabled={saving || reading || listening || (!pendingRequest.current && (!canSave || categoryLoading || Boolean(categoryError)))}>
          {saving ? "зберігаю…" : pendingRequest.current ? "повторити збереження" : compact ? (direction === "out" ? "зберегти витрату" : "зберегти надходження") : "зберегти"}
        </button>}
      </form>
  );
  if (page) return <>{form}{categoryEditor}</>;
  return (
    <dialog ref={dialogRef} className="scrim" aria-label="запис про гроші"
      onCancel={event => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        if (calendarMonth) dismissCalendar();
        else if (recognitionRef.current) recognitionRef.current.stop();
        else close();
      }}
      onClick={event => { if (event.target === event.currentTarget) close(); }}>
      {form}
      {categoryEditor}
    </dialog>
  );
};

const MoneyEntryEditor = ({ entry, events, onClose, onSaved }) => {
  const [draft, setDraft] = useState(() => ({ ...entry, category: entry.category || MONEY_OTHER }));
  const { categories } = useMoneyCategories();
  const options = direction => categories.filter(row => row.direction === direction).map(row => row.name);
  const [saving, setSaving] = useState(false);
  const isMobile = useIsMobileLayout();
  const saveInProgress = useRef(false);
  const patch = (fields) => setDraft(previous => ({ ...previous, ...fields }));
  const save = async (event) => {
    event.preventDefault();
    if (saveInProgress.current) return;
    const amount = Number(String(draft.amount).replace(",", "."));
    if (!Number.isFinite(amount) || amount <= 0 || !draft.date) {
      toast.error("вкажи суму й дату");
      return;
    }
    saveInProgress.current = true;
    setSaving(true);
    try {
      const { data } = await api.updateFinanceEntry(entry.id, {
        direction: draft.direction, amount, date: draft.date, category: draft.category,
        counterparty: draft.counterparty?.trim() || "",
        event_id: draft.event_id || "", comment: draft.comment?.trim() || "",
        status: "confirmed",
      });
      onSaved(data);
    } catch (error) {
      toast.error(getApiErrorMessage(error, "не вдалося зберегти"));
    } finally {
      saveInProgress.current = false;
      setSaving(false);
    }
  };
  const remove = async () => {
    if (saveInProgress.current) return;
    saveInProgress.current = true;
    setSaving(true);
    try {
      await api.deleteFinanceEntry(entry.id);
      onSaved();
    } catch (error) {
      toast.error(getApiErrorMessage(error, "не вдалося видалити"));
    } finally {
      saveInProgress.current = false;
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={open => { if (!open && !saveInProgress.current) onClose(); }}>
      <DialogContent className={`money-entry-editor ${isMobile ? "m-sheet" : "dialog-content sm:max-w-[420px]"}`}
        aria-describedby={entry.status === "pending" ? "money-pending-note" : undefined}>
        <DialogHeader>
          <DialogTitle>запис</DialogTitle>
          {entry.status === "pending" && <DialogDescription id="money-pending-note">збереження підтвердить запис і додасть його до підсумків</DialogDescription>}
        </DialogHeader>
        <form className="space-y-3" onSubmit={save}>
          <label className="block">напрямок
            <select className="w-full rounded-md p-2" value={draft.direction} onChange={event => {
              const direction = event.target.value;
              patch({ direction, category: options(direction).includes(draft.category) ? draft.category : MONEY_OTHER });
            }}>
              <option value="in">надходження</option><option value="out">витрата</option>
            </select>
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label>сума, ₴<Input required inputMode="decimal" value={draft.amount} onChange={event => patch({ amount: event.target.value })} /></label>
            <label>дата<GardenDateButton label="дата запису" value={draft.date} onChange={date => patch({ date })} /></label>
          </div>
          <label className="block">категорія
            <select className="w-full rounded-md p-2" value={draft.category} onChange={event => patch({ category: event.target.value })}>
              {[...new Set([draft.category, ...options(draft.direction)])].map(tag => <option key={tag}>{tag}</option>)}
            </select>
          </label>
          <label className="block">кому / від кого<Input value={draft.counterparty || ""} onChange={event => patch({ counterparty: event.target.value })} /></label>
          <label className="block">подія
            <select className="w-full rounded-md p-2" value={draft.event_id || ""} onChange={event => patch({ event_id: event.target.value })}>
              <option value="">без події</option>
              {draft.event_id && !events.some(event => event.id === draft.event_id) && <option value={draft.event_id}>прив’язана подія</option>}
              {events.map(event => <option key={event.id} value={event.id}>{event.title}</option>)}
            </select>
          </label>
          <label className="block">коментар<Input value={draft.comment || ""} onChange={event => patch({ comment: event.target.value })} /></label>
          <DialogFooter>
            <Button type="button" variant="destructive" onClick={remove} disabled={saving}>видалити</Button>
            <Button type="submit" disabled={saving}>{saving ? "зберігаю…" : "зберегти"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};

function MoneyPeriodPicker({ compact, period, range, options, onScale, onChoose, onShift }) {
  const [menu, setMenu] = useState(null);
  const [profits, setProfits] = useState({});
  const picker = useRef(null);
  const trigger = useRef(null);
  useEffect(() => {
    if (!menu) return;
    const outside = event => { if (!picker.current?.contains(event.target)) setMenu(null); };
    const escape = event => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      if (menu === "date") {
        setMenu("period");
        requestAnimationFrame(() => picker.current?.querySelector(".other-date")?.focus());
      } else { setMenu(null); trigger.current?.focus(); }
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [menu]);
  useEffect(() => {
    if (menu !== "period" || period === "all") return;
    const controller = new AbortController();
    setProfits({});
    Promise.all(options.map(async ({ from, to, month }) => {
      try {
        const totals = month ? (await api.getFinanceSummary(month, controller.signal)).data
          : sumMoneyEntries(await getMoneyEntries(from, to, controller.signal));
        return [from, totals.income - totals.expense];
      } catch { return [from, null]; }
    })).then(rows => { if (!controller.signal.aborted) setProfits(Object.fromEntries(rows)); });
    return () => controller.abort();
  }, [menu, options, period]);
  const dropdown = (key, label, description, values, active, choose) => (
    <div className="drop">
      <button type="button" className="chip" aria-label={description} aria-expanded={menu === key}
        onClick={event => { trigger.current = event.currentTarget; setMenu(menu === key ? null : key); }}>
        <span className="period-label">{label}</span><ChevronDown size={12} />
      </button>
      {menu === key && <div className="menu">
        {values.map(([id, title]) => <button type="button" key={id} aria-pressed={id === active}
          onClick={() => { choose(id); setMenu(null); trigger.current?.focus(); }}>
          <span className="nm">{title}</span>
          {key === "period" && <span className={`pr ${profits[id] < 0 ? "minus" : ""}`}>{formatMoney(profits[id])}</span>}
        </button>)}
      </div>}
    </div>
  );
  if (compact) return <div className="mobile-period drop" ref={picker}>
    <button type="button" className="chip" aria-label={`період: ${range.title}`} aria-expanded={Boolean(menu)}
      onClick={event => { trigger.current = event.currentTarget; setMenu(menu ? null : "period"); }}>
      {range.title}<ChevronDown size={14} />
    </button>
    {menu === "date" && <div className="menu period-calendar">
      <GardenDatePicker selected={moneyLocalDate(range.from)} disabled={{ after: moneyLocalDate(moneyToday()) }} onSelect={date => {
        if (date) { onChoose(formatDateLocal(date)); setMenu(null); trigger.current?.focus(); }
      }} />
    </div>}
    {menu === "period" && <div className="menu">
      <label className="scale-label">показати за
        <select value={period} onChange={event => onScale(event.target.value)}>
          {Object.entries(MONEY_PERIODS).map(([id,label]) => <option value={id} key={id}>{label}</option>)}
        </select>
      </label>
      {period !== "all" && options.map(item => <button type="button" key={item.from} aria-pressed={range.from === item.from}
        onClick={() => { onChoose(item.from); setMenu(null); trigger.current?.focus(); }}>
        <span className="nm">{item.title}</span><span className={`pr ${profits[item.from] < 0 ? "minus" : ""}`}>{formatMoney(profits[item.from])}</span>
      </button>)}
      {period !== "all" && <button className="other-date" type="button" onClick={() => setMenu("date")}>інша дата <CalendarIcon size={15} /></button>}
    </div>}
  </div>;
  return <div className="pick" ref={picker}>
    {dropdown("scale", MONEY_PERIODS[period], "масштаб періоду", Object.entries(MONEY_PERIODS), period, onScale)}
    {period !== "all" && <>
      <button className="arw" aria-label="попередній період" onClick={() => { setMenu(null); onShift(-1); }}>‹</button>
      {dropdown("period", range.title, "обраний період", options.map(option => [option.from, option.title]), range.from, onChoose)}
      <button className="arw" aria-label="наступний період" disabled={range.from >= options[0].from}
        onClick={() => { setMenu(null); onShift(1); }}>›</button>
    </>}
  </div>;
}

const offsetMoneyAnchor = (period, date, steps) => period === "week" ? shiftMoneyDay(date, steps * 7)
  : new Date(date.getFullYear(), date.getMonth() + steps * ({ quarter: 3, year: 12 }[period] || 1), 1, 12);

const moneyProfitNote = "Надходження разом із поповненнями депозитів мінус витрати.";

const MoneyContent = ({ onClose }) => {
  const { events } = useApp();
  const [period, setPeriod] = useState("month");
  const [anchor, setAnchor] = useState(() => moneyLocalDate(moneyToday()));
  const [version, setVersion] = useState(0);
  const [result, setResult] = useState(null);

  const isPhone = useIsMobileLayout(761);
  const [ledger, setLedger] = useState("out");
  const [composer, setComposer] = useState(null);
  const [editing, setEditing] = useState(null);
  const [syncing, setSyncing] = useState(false);

  const range = useMemo(() => getMoneyPeriod(period, anchor), [period, anchor]);
  const current = result?.range === range ? result : null;
  const loading = !current;
  const entries = current?.entries || [];
  const eventTitles = useMemo(() => Object.fromEntries(events.map(event => [event.id, event.title])), [events]);

  useEffect(() => {
    const controller = new AbortController();
    getMoneyData(range, controller.signal).then(data => {
      if (!controller.signal.aborted) setResult({ ...data, range, updatedAt: new Date() });
    }).catch(error => {
      if (!controller.signal.aborted) {
        setResult(previous => ({
          ...(previous?.range === range ? previous : {}),
          range, error: getApiErrorMessage(error, error.message || "не вдалося завантажити записи"),
        }));
      }
    });
    return () => controller.abort();
  }, [range, version]);

  useEffect(() => {
    const handleKeyDown = event => {
      if (isPhone && event.key === "Escape" && !event.defaultPrevented && !composer && !editing) onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isPhone, composer, editing, onClose]);

  const refresh = () => setVersion(value => value + 1);
  const todayKey = moneyToday();
  const today = moneyLocalDate(todayKey);
  const options = useMemo(() => {
    const choices = Array.from({ length: 8 }, (_, index) =>
      getMoneyPeriod(period, offsetMoneyAnchor(period, moneyLocalDate(todayKey), -index)));
    if (range.from && !choices.some(choice => choice.from === range.from)) choices.push(range);
    return choices;
  }, [period, range, todayKey]);
  const leadingExpense = entries.filter(entry => entry.direction === "out" && entry.status === "confirmed")
    .reduce((largest, entry) => !largest || entry.amount > largest.amount ? entry : largest, null);
  const onSaved = (entry) => {
    if (entry?.direction) setLedger(entry.direction);
    setComposer(null);
    setEditing(null);
    if (entry && (entry.date < range.from || entry.date > range.to)) setAnchor(moneyLocalDate(entry.date));
    refresh();
    toast.success(entry ? `Збережено · ${formatMoney(entry.amount)} ₴` : "Запис видалено");
  };
  const sync = async () => {
    setSyncing(true);
    try {
      const { data } = await api.syncFinance();
      if (!data.ok) throw new Error(data.error || "не вдалося оновити оплати");
      toast.success(data.created ? `нових надходжень: ${data.created}` : "нових надходжень немає");
      refresh();
    } catch (error) {
      toast.error(getApiErrorMessage(error, error.message));
    } finally {
      setSyncing(false);
    }
  };

  const periodPicker = <MoneyPeriodPicker compact={isPhone} period={period} range={range} options={options}
                onScale={value => { setPeriod(value); setAnchor(today); }}
                onChoose={value => setAnchor(moneyLocalDate(value))}
                onShift={steps => setAnchor(offsetMoneyAnchor(period, anchor, steps))} />;
  const phoneUpdated = date => {
    const day = MONEY_DATE_FORMAT.format(date);
    const time = date.toLocaleTimeString("uk-UA", { timeZone: "Europe/Kyiv", hour: "2-digit", minute: "2-digit" });
    return day === moneyToday() ? `оновлено о ${time}` : `оновлено ${day.slice(5).split("-").reverse().join(".")} о ${time}`;
  };
  const entryActions = <div className="acts">
              {isPhone ? <button type="button" className="btn btn-lime mobile-add" aria-haspopup="dialog"
                onClick={() => setComposer("out")}><Plus size={18} />додати запис</button> : Object.entries(MONEY_DIRECTIONS).map(([direction,label]) =>
                <button type="button" key={direction} className={`btn act-${direction}`}
                  aria-haspopup="dialog" onClick={() => setComposer(direction)}>{label}</button>)}
            </div>;

  return (
    <div className={`money-screen${isPhone ? " money-phone" : ""}`} data-testid="money-screen">
      <style>{MONEY_STYLES}</style>
      <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600;700&display=swap" />
      <div className="page">
        <main aria-busy={loading}>
          {isPhone ? <header className="top">
            <div className="head"><h1>гроші</h1>{periodPicker}</div>
          </header> : <DesktopScreenHeader title="гроші" onClose={onClose} testId="money-close">
            {periodPicker}{entryActions}
          </DesktopScreenHeader>}
          {isPhone ? <div className="mobile-profit">
            <span>прибуток</span><strong className="n"><span className="cur">₴</span>{formatMoney(current?.profit)}</strong>
          </div> : <dl className="score-strip totals">
            {[
              ["надходження", current?.income, "", current?.previousIncome != null && `${current.previousLabel}: ${formatMoney(current.previousIncome)}`],
              ["витрати", current?.expense, "out", leadingExpense && `з них ${formatMoney(leadingExpense.amount)} ${leadingExpense.category}`],
              ["прибуток", current?.profit, "hero", moneyProfitNote],
            ].map(([label, value, color, note]) => (
              <div className={`tot ${color}`} key={label}><dt className="lb">{label}</dt><dd className={`v n ${color}`}>{formatMoney(value)}</dd>
                {note && <div className="sub">{note}</div>}</div>
            ))}
          </dl>}
          {current?.error && <p role="alert" className="load-error">{current.error} <button type="button" onClick={refresh}>спробувати ще раз</button></p>}

          {isPhone && <div className="ledger-switch" role="group" aria-label="операції">
            {Object.entries({out:"витрати", in:"надходження"}).map(([direction,label]) =>
              <button type="button" key={direction} className={`ledger-${direction}`} aria-pressed={ledger === direction}
                onClick={() => setLedger(direction)}>
                <span>{label}</span><strong className="n"><span className="cur">₴</span>{formatMoney(direction === "in" ? current?.income : current?.expense)}</strong>
              </button>)}
          </div>}
          {(!current?.error || current.entries) && <div className="books" data-direction={ledger}>
            <MoneyBook compact={isPhone} direction="in" entries={entries} eventTitles={eventTitles}
              onEdit={setEditing} onSync={sync} syncing={syncing} loading={loading} />
            <MoneyBook compact={isPhone} direction="out" entries={entries} eventTitles={eventTitles}
              onEdit={setEditing} loading={loading} />
          </div>}
        </main>

        {current?.updatedAt && <footer className="foot">{isPhone ? phoneUpdated(current.updatedAt) : `дані оновлено ${MONEY_UPDATE_FORMAT.format(current.updatedAt)}`}</footer>}
      </div>
      {isPhone && !composer && !editing && <>{entryActions}<BottomNav /></>}
      {composer && <MoneyComposer compact={isPhone} initialDirection={composer}
        onClose={() => setComposer(null)} onSaved={onSaved} onCategoryRename={refresh} />}
      {editing && <MoneyEntryEditor entry={editing} events={events.filter(event => !event.cancelled)}
        onClose={() => setEditing(null)} onSaved={onSaved} />}
    </div>
  );
};

const MoneyPage = () => {
  const navigate = useNavigate();
  return <MoneyContent onClose={() => navigate("/")} />;
};

// Окрема сторінка запису для іконки на головному екрані телефона.
// Назву, іконку й маніфест підставляє public/index.html до завантаження застосунку,
// тому сюди й звідси переходимо повним завантаженням сторінки.
const MONEY_ENTRY_PATH = "/money/new";
const isMoneyEntryPage = () => window.location.pathname.replace(/\/+$/, "") === MONEY_ENTRY_PATH;

const MoneyEntryPage = () => {
  const isPhone = useIsMobileLayout(761);
  const [entryNumber, setEntryNumber] = useState(0);
  return (
    <div className={`money-screen money-entry-page${isPhone ? " money-phone" : ""}`} data-testid="money-entry-page">
      <style>{MONEY_STYLES}</style>
      <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600;700&display=swap" />
      <main>
        <header className="entry-head">
          <h1>новий запис</h1>
          <a href="/money">усі записи</a>
        </header>
        <MoneyComposer key={entryNumber} page compact={isPhone} initialDirection="out"
          onSaved={entry => {
            toast.success(`${entry.direction === "out" ? "Витрату" : "Надходження"} збережено · ${formatMoney(entry.amount)} ₴`);
            setEntryNumber(number => number + 1);
          }} />
      </main>
    </div>
  );
};

const StatsContent = ({ onClose, settings }) => {
  const { events, standaloneTasks, smmTasksDefinition, refreshEvents, allTaskDefs } = useApp();
  // Назва автозадачі менеджера: спершу з налаштувань, далі з дефолтних визначень, і лише тоді id.
  const managerTaskName = (id) => settings?.reminder_types?.find(r => r.id === id)?.name
    || [...(allTaskDefs?.management || []), ...(allTaskDefs?.monthly || []), ...(allTaskDefs?.daily || [])].find(d => d.id === id)?.name
    || id;
  const [periodType, setPeriodType] = useState('week'); // 'week' or 'month'
  const [currentPeriod, setCurrentPeriod] = useState(new Date());
  const [selectedTask, setSelectedTask] = useState(null);

  // SMM task name lookup
  const getSMMTaskName = (taskId) => {
    const task = smmTasksDefinition?.find(t => t.id === taskId);
    return task?.name || taskId;
  };

  // Get week boundaries
  const getWeekStart = (date) => {
    const d = new Date(date);
    const day = d.getDay();
    const diff = d.getDate() - day + (day === 0 ? -6 : 1);
    d.setDate(diff);
    d.setHours(0, 0, 0, 0);
    return d;
  };

  const getWeekEnd = (date) => {
    const start = getWeekStart(date);
    const end = new Date(start);
    end.setDate(start.getDate() + 6);
    end.setHours(23, 59, 59, 999);
    return end;
  };

  // Get month boundaries
  const getMonthStart = (date) => {
    const d = new Date(date);
    d.setDate(1);
    d.setHours(0, 0, 0, 0);
    return d;
  };

  const getMonthEnd = (date) => {
    const d = new Date(date);
    d.setMonth(d.getMonth() + 1);
    d.setDate(0);
    d.setHours(23, 59, 59, 999);
    return d;
  };

  // Navigate periods
  const goToPrevPeriod = () => {
    const newDate = new Date(currentPeriod);
    if (periodType === 'week') {
      newDate.setDate(newDate.getDate() - 7);
    } else {
      newDate.setMonth(newDate.getMonth() - 1);
    }
    setCurrentPeriod(newDate);
  };

  const goToNextPeriod = () => {
    const newDate = new Date(currentPeriod);
    if (periodType === 'week') {
      newDate.setDate(newDate.getDate() + 7);
    } else {
      newDate.setMonth(newDate.getMonth() + 1);
    }
    setCurrentPeriod(newDate);
  };

  // Format period label
  const getPeriodLabel = () => {
    if (periodType === 'week') {
      const start = getWeekStart(currentPeriod);
      const end = getWeekEnd(currentPeriod);
      const startDay = start.getDate();
      const endDay = end.getDate();
      const startMonth = UK_MONTHS_SHORT[start.getMonth()];
      const endMonth = UK_MONTHS_SHORT[end.getMonth()];
      if (start.getMonth() === end.getMonth()) {
        return `${startDay}—${endDay} ${startMonth}`;
      }
      return `${startDay} ${startMonth} — ${endDay} ${endMonth}`;
    } else {
      return `${UK_MONTHS[currentPeriod.getMonth()]} ${currentPeriod.getFullYear()}`;
    }
  };

  // Get period boundaries
  const periodStart = periodType === 'week' ? getWeekStart(currentPeriod) : getMonthStart(currentPeriod);
  const periodEnd = periodType === 'week' ? getWeekEnd(currentPeriod) : getMonthEnd(currentPeriod);

  // Get completed tasks with full info - split into on-time and late
  const getCompletedOnTime = (color) => {
    const results = [];

    events.forEach(event => {
      if (!event.completed_smm_tasks) return;
      Object.entries(event.completed_smm_tasks).forEach(([taskId, completedAt]) => {
        if (!completedAt) return;
        const taskDate = event.smm_tasks?.[taskId];
        if (!taskDate) return;
        const date = new Date(taskDate);
        if (date >= periodStart && date <= periodEnd) {
          const taskDef = smmTasksDefinition?.find(t => t.id === taskId);
          const taskColor = taskDef?.color || 'standard';
          const isSMMTask = taskColor === 'smm';
          const isMatch = (color === 'smm' && isSMMTask) ||
                          (color === 'marketer' && !isSMMTask);
          if (isMatch) {
            const completedDate = new Date(typeof completedAt === 'string' ? completedAt : taskDate);
            const dueDate = new Date(taskDate);
            dueDate.setHours(23, 59, 59, 999);
            const isLate = completedDate > dueDate;
            if (!isLate) {
              results.push({
                id: `${event.id}-${taskId}`, taskId, eventId: event.id,
                date: taskDate, completedAt: typeof completedAt === 'string' ? completedAt : taskDate,
                name: getSMMTaskName(taskId), event: event.title, type: 'smm', color: taskColor
              });
            }
          }
        }
      });
    });

    standaloneTasks.filter(t => t.completed).forEach(task => {
      const date = new Date(task.date);
      if (date >= periodStart && date <= periodEnd) {
        const taskColor = task.color || 'standard';
        const isSMMTask = taskColor === 'smm';
        const isMatch = task.type === 'smm' && normalizeAssignee(task.assignee, isSMMTask ? 'smm' : 'marketer') === color;
        if (isMatch) {
          const completedDate = new Date(task.completed_at || task.date);
          const dueDate = new Date(task.date);
          dueDate.setHours(23, 59, 59, 999);
          const isLate = completedDate > dueDate;
          if (!isLate) {
            results.push({
              id: task.id, date: task.date, completedAt: task.completed_at || task.date,
              name: task.title, event: task.title, type: 'standalone', color: taskColor
            });
          }
        }
      }
    });

    return results;
  };

  const getCompletedLate = (color) => {
    const results = [];

    events.forEach(event => {
      if (!event.completed_smm_tasks) return;
      Object.entries(event.completed_smm_tasks).forEach(([taskId, completedAt]) => {
        if (!completedAt) return;
        const taskDate = event.smm_tasks?.[taskId];
        if (!taskDate) return;
        const date = new Date(taskDate);
        if (date >= periodStart && date <= periodEnd) {
          const taskDef = smmTasksDefinition?.find(t => t.id === taskId);
          const taskColor = taskDef?.color || 'standard';
          const isSMMTask = taskColor === 'smm';
          const isMatch = (color === 'smm' && isSMMTask) ||
                          (color === 'marketer' && !isSMMTask);
          if (isMatch) {
            const completedDate = new Date(typeof completedAt === 'string' ? completedAt : taskDate);
            const dueDate = new Date(taskDate);
            dueDate.setHours(23, 59, 59, 999);
            const isLate = completedDate > dueDate;
            if (isLate) {
              results.push({
                id: `${event.id}-${taskId}`, taskId, eventId: event.id,
                date: taskDate, completedAt: typeof completedAt === 'string' ? completedAt : taskDate,
                name: getSMMTaskName(taskId), event: event.title, type: 'smm', color: taskColor
              });
            }
          }
        }
      });
    });

    standaloneTasks.filter(t => t.completed).forEach(task => {
      const date = new Date(task.date);
      if (date >= periodStart && date <= periodEnd) {
        const taskColor = task.color || 'standard';
        const isSMMTask = taskColor === 'smm';
        const isMatch = task.type === 'smm' && normalizeAssignee(task.assignee, isSMMTask ? 'smm' : 'marketer') === color;
        if (isMatch) {
          const completedDate = new Date(task.completed_at || task.date);
          const dueDate = new Date(task.date);
          dueDate.setHours(23, 59, 59, 999);
          const isLate = completedDate > dueDate;
          if (isLate) {
            results.push({
              id: task.id, date: task.date, completedAt: task.completed_at || task.date,
              name: task.title, event: task.title, type: 'standalone', color: taskColor
            });
          }
        }
      }
    });

    return results;
  };

  // Get uncompleted tasks
  const getUncompleted = (color) => {
    const uncompleted = [];
    const today = new Date();

    events.forEach(event => {
      if (event.cancelled) return;
      Object.entries(event.smm_tasks || {}).forEach(([taskId, taskDate]) => {
        const date = new Date(taskDate);
        if (date >= periodStart && date <= periodEnd && date < today) {
          const isCompleted = event.completed_smm_tasks?.[taskId];
          if (!isCompleted) {
            const taskDef = smmTasksDefinition?.find(t => t.id === taskId);
            const taskColor = taskDef?.color || 'standard';
            const isSMMTask = taskColor === 'smm';
            const isMatch = (color === 'smm' && isSMMTask) ||
                            (color === 'marketer' && !isSMMTask);
            if (isMatch) {
              uncompleted.push({
                id: `${event.id}-${taskId}`,
                taskId,
                eventId: event.id,
                date: taskDate,
                name: getSMMTaskName(taskId),
                event: event.title,
                type: 'smm',
                color: taskColor
              });
            }
          }
        }
      });
    });

    return uncompleted;
  };

  // Get MANAGER tasks from event reminders
  const getManagerOnTime = () => {
    const results = [];
    events.forEach(event => {
      if (event.cancelled) return;
      Object.entries(event.reminders || {}).forEach(([reminderId, reminderDate]) => {
        const date = new Date(reminderDate);
        if (date >= periodStart && date <= periodEnd) {
          const isCompleted = event.completed_tasks?.[reminderId];
          if (isCompleted) {
            const completedDate = new Date(typeof isCompleted === 'string' ? isCompleted : reminderDate);
            const dueDate = new Date(reminderDate);
            dueDate.setHours(23, 59, 59, 999);
            if (completedDate <= dueDate) {
              results.push({ id: `${event.id}-${reminderId}`, date: reminderDate, completedAt: typeof isCompleted === 'string' ? isCompleted : reminderDate, name: managerTaskName(reminderId), event: event.title, type: 'reminder' });
            }
          }
        }
      });
    });
    standaloneTasks.filter(t => t.completed && t.type === 'regular').forEach(task => {
      const date = new Date(task.date);
      if (date >= periodStart && date <= periodEnd) {
        const completedDate = new Date(task.completed_at || task.date);
        const dueDate = new Date(task.date); dueDate.setHours(23, 59, 59, 999);
        if (completedDate <= dueDate) {
          results.push({ id: task.id, date: task.date, completedAt: task.completed_at || task.date, name: task.title, event: task.title, type: 'standalone' });
        }
      }
    });
    return results;
  };

  const getManagerLate = () => {
    const results = [];
    events.forEach(event => {
      if (event.cancelled) return;
      Object.entries(event.reminders || {}).forEach(([reminderId, reminderDate]) => {
        const date = new Date(reminderDate);
        if (date >= periodStart && date <= periodEnd) {
          const isCompleted = event.completed_tasks?.[reminderId];
          if (isCompleted) {
            const completedDate = new Date(typeof isCompleted === 'string' ? isCompleted : reminderDate);
            const dueDate = new Date(reminderDate);
            dueDate.setHours(23, 59, 59, 999);
            if (completedDate > dueDate) {
              results.push({ id: `${event.id}-${reminderId}`, date: reminderDate, completedAt: typeof isCompleted === 'string' ? isCompleted : reminderDate, name: managerTaskName(reminderId), event: event.title, type: 'reminder' });
            }
          }
        }
      });
    });
    standaloneTasks.filter(t => t.completed && t.type === 'regular').forEach(task => {
      const date = new Date(task.date);
      if (date >= periodStart && date <= periodEnd) {
        const completedDate = new Date(task.completed_at || task.date);
        const dueDate = new Date(task.date); dueDate.setHours(23, 59, 59, 999);
        if (completedDate > dueDate) {
          results.push({ id: task.id, date: task.date, completedAt: task.completed_at || task.date, name: task.title, event: task.title, type: 'standalone' });
        }
      }
    });
    return results;
  };

  const getManagerUncompleted = () => {
    const uncompleted = [];
    const today = new Date();
    events.forEach(event => {
      if (event.cancelled) return;
      Object.entries(event.reminders || {}).forEach(([reminderId, reminderDate]) => {
        const date = new Date(reminderDate);
        if (date >= periodStart && date <= periodEnd && date < today) {
          const isCompleted = event.completed_tasks?.[reminderId];
          if (!isCompleted) {
            uncompleted.push({ id: `${event.id}-${reminderId}`, date: reminderDate, name: managerTaskName(reminderId), event: event.title, type: 'reminder' });
          }
        }
      });
    });
    return uncompleted;
  };
  const handleRestoreTask = async (task) => {
    try {
      if (task.type === 'smm') {
        await api.completeSMMTask({ event_id: task.eventId, task_id: task.taskId, completed: false });
      } else if (task.type === 'standalone') {
        await api.updateStandaloneTask(task.id, false);
      }
      refreshEvents();
      toast.success("відновлено");
      setSelectedTask(null);
    } catch {
      toast.error("помилка");
    }
  };

  // Get events in period - all (not just non-cancelled)
  const getEventsInPeriod = () => {
    return events.filter(event => {
      const date = new Date(event.date);
      return date >= periodStart && date <= periodEnd && !event.cancelled;
    });
  };

  const getCancelledEventsInPeriod = () => {
    return events.filter(event => {
      const date = new Date(event.date);
      return date >= periodStart && date <= periodEnd && event.cancelled;
    });
  };

  const periodEvents = getEventsInPeriod();
  const cancelledEvents = getCancelledEventsInPeriod();
  const plannedRevenue = periodEvents.reduce((sum, e) => sum + (parseFloat(e.price) || 0) * (e.spots === null ? 0 : parseInt(e.spots) || 10), 0);
  const cashFrom = formatDateLocal(periodStart);
  const cashTo = formatDateLocal(periodEnd);
  const [cash, setCash] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const totals = periodType === 'month'
      ? api.getFinanceSummary(cashFrom.slice(0, 7), signal).then(({ data }) => data)
      : getMoneyEntries(cashFrom, cashTo, signal).then(sumMoneyEntries);
    totals.then(({ income, expense }) => {
      if (!signal.aborted) setCash({ from: cashFrom, to: cashTo, income, expense, profit: income - expense });
    }).catch(() => {
      if (!signal.aborted) setCash(null);
    });
    return () => controller.abort();
  }, [periodType, cashFrom, cashTo]);
  const periodCash = cash?.from === cashFrom && cash.to === cashTo ? cash : null;

  const smmOnTime = getCompletedOnTime('smm');
  const smmLate = getCompletedLate('smm');
  const smmUncompleted = getUncompleted('smm');
  const managerOnTime = getManagerOnTime();
  const managerLate = getManagerLate();
  const managerUncompleted = getManagerUncompleted();
  const marketerOnTime = getCompletedOnTime('marketer');
  const marketerLate = getCompletedLate('marketer');
  const marketerUncompleted = getUncompleted('marketer');

  const renderStatsColumn = (title, onTime, late, uncompleted) => {
    const total = onTime.length + late.length + uncompleted.length;
    const allOnTime = total > 0 && late.length === 0 && uncompleted.length === 0;
    return (
    <div className="desktop-column work-panel panel-sand">
      <div className="flex items-center justify-between px-4 py-3">
        <div className="flex items-center gap-2">
          <span className="text-sm font-semibold tracking-wide">{title}</span>
          {allOnTime && <span className="text-base" title="всі вчасно">🏆</span>}
        </div>
        <span className="text-xs text-secondary">{total} тасків</span>
      </div>
      <div className="column-content">
        <div className="mb-4 p-3 bg-gray-50 rounded-lg">
          <div className="grid grid-cols-3 gap-2 text-center">
            <div>
              <p className="text-lg font-bold text-emerald-600">{onTime.length}</p>
              <p className="text-xs text-secondary">збс</p>
            </div>
            <div>
              <p className="text-lg font-bold text-orange-500">{late.length}</p>
              <p className="text-xs text-secondary">опіздали</p>
            </div>
            <div>
              <p className="text-lg font-bold text-red-500">{uncompleted.length}</p>
              <p className="text-xs text-secondary">пупупу</p>
            </div>
          </div>
        </div>

        {onTime.length > 0 && (
          <div className="mb-3">
            <p className="text-xs font-medium text-emerald-600 mb-2">збс</p>
            <div className="space-y-1">
              {onTime.map((task) => (
                <div key={task.id} className="flex items-center gap-2 py-2 px-2 bg-emerald-50 rounded cursor-pointer hover:bg-emerald-100 transition-colors" onClick={() => setSelectedTask(task)}>
                  <div className="w-5 h-5 rounded-full bg-emerald-600 flex items-center justify-center flex-shrink-0"><Check className="w-3 h-3 text-[#F6F5F1]" /></div>
                  <span className="flex-1 text-sm truncate text-emerald-800">{task.name}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {late.length > 0 && (
          <div className="mb-3">
            <p className="text-xs font-medium text-orange-500 mb-2">опіздали</p>
            <div className="space-y-1">
              {late.map((task) => (
                <div key={task.id} className="flex items-center gap-2 py-2 px-2 bg-orange-50 rounded cursor-pointer hover:bg-orange-100 transition-colors" onClick={() => setSelectedTask(task)}>
                  <div className="w-5 h-5 rounded-full bg-orange-500 flex items-center justify-center flex-shrink-0"><Check className="w-3 h-3 text-[#F6F5F1]" /></div>
                  <span className="flex-1 text-sm truncate text-orange-800">{task.name}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {uncompleted.length > 0 && (
          <div>
            <p className="text-xs font-medium text-red-500 mb-2">пупупу</p>
            <div className="space-y-1">
              {uncompleted.map((task) => (
                <div key={task.id} className="flex items-center gap-2 py-2 px-2 bg-red-50 rounded cursor-pointer hover:bg-red-100 transition-colors" onClick={() => setSelectedTask(task)}>
                  <div className="w-5 h-5 rounded-full bg-red-500 flex items-center justify-center flex-shrink-0"><X className="w-3 h-3 text-[#F6F5F1]" /></div>
                  <span className="flex-1 text-sm truncate text-red-800">{task.name}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {total === 0 && (
          <p className="text-secondary text-sm text-center py-4">немає даних</p>
        )}
      </div>
    </div>
  )};

  return (
    <div className="desktop-dashboard">
      <DesktopScreenHeader title="аналітика" onClose={onClose} testId="analytics-close-area">
          <button
            className={`px-4 py-1.5 rounded-full text-sm font-medium transition-colors ${periodType === 'week' ? 'bg-[#1A1717] text-[#F6F5F1]' : 'bg-black/5 text-[#1A1717] hover:bg-black/10'}`}
            onClick={() => setPeriodType('week')}
          >
            тиждень
          </button>
          <button
            className={`px-4 py-1.5 rounded-full text-sm font-medium transition-colors ${periodType === 'month' ? 'bg-[#1A1717] text-[#F6F5F1]' : 'bg-black/5 text-[#1A1717] hover:bg-black/10'}`}
            onClick={() => setPeriodType('month')}
          >
            місяць
          </button>
          <div className="flex items-center gap-1 ml-1">
            <button onClick={goToPrevPeriod} className="p-1.5 hover:bg-black/5 rounded-full transition-colors">
              <ChevronLeft className="w-4 h-4" />
            </button>
            <span className="text-sm font-medium min-w-[110px] text-center">{getPeriodLabel()}</span>
            <button onClick={goToNextPeriod} className="p-1.5 hover:bg-black/5 rounded-full transition-colors">
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
                </DesktopScreenHeader>
      <div className="desktop-columns-4">
        {/* ПОДІЇ */}
        <div className="desktop-column work-panel panel-moss">
          <div className="px-4 py-3">
            <span className="text-sm font-semibold tracking-wide">ПОДІЇ</span>
          </div>
          <div className="column-content">
            <div className="space-y-3">
              <div className="p-3 bg-gray-50 rounded-lg">
                <div className="grid grid-cols-3 gap-2 text-center">
                  <div>
                    <p className="text-lg font-bold">{periodEvents.length + cancelledEvents.length}</p>
                    <p className="text-xs text-secondary">заплановано</p>
                  </div>
                  <div>
                    <p className="text-lg font-bold text-emerald-600">{periodEvents.length}</p>
                    <p className="text-xs text-secondary">відбулося</p>
                  </div>
                  <div>
                    <p className="text-lg font-bold text-red-500">{cancelledEvents.length}</p>
                    <p className="text-xs text-secondary">скасовано</p>
                  </div>
                </div>
              </div>
              <div className="p-3 bg-gray-50 rounded-lg space-y-2">
                <div className="flex justify-between items-center">
                  <span className="text-xs text-secondary">плановий дохід</span>
                  <span className="text-sm font-bold">{plannedRevenue.toLocaleString()} ₴</span>
                </div>
                {Object.entries(CASH_STATS_LABELS).map(([key, label]) => (
                  <div className="flex justify-between items-center" key={key}>
                    <span className="text-xs text-secondary">{label}</span>
                    <span className="text-sm font-bold">{formatCashStat(periodCash?.[key])}</span>
                  </div>
                ))}
              </div>
              {periodEvents.length > 0 && (
                <div className="space-y-1.5">
                  {periodEvents.map(event => (
                    <div key={event.id} className="p-2 bg-[#F1EEE7] border border-[#E8E5DC] rounded-lg">
                      <p className="font-medium text-sm">{event.title}</p>
                      <p className="text-xs text-secondary">{formatDateUkrainian(event.date)} • {event.price} ₴ {event.altegio_booked_count != null ? `• ${event.altegio_booked_count}/${event.spots}` : ''}</p>
                    </div>
                  ))}
                </div>
              )}
              {cancelledEvents.length > 0 && (
                <div>
                  <p className="text-xs font-medium text-red-500 mb-2">скасовані</p>
                  <div className="space-y-1.5">
                    {cancelledEvents.map(event => (
                      <div key={event.id} className="p-2 bg-red-50 border border-red-100 rounded-lg">
                        <p className="font-medium text-sm text-red-700">{event.title}</p>
                        <p className="text-xs text-red-500">{formatDateUkrainian(event.date)} • {event.price} ₴</p>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* MANAGER */}
        {renderStatsColumn("менеджер", managerOnTime, managerLate, managerUncompleted)}

        {/* SMM */}
        {renderStatsColumn("smm", smmOnTime, smmLate, smmUncompleted)}

        {/* MARKETER */}
        {renderStatsColumn("во", marketerOnTime, marketerLate, marketerUncompleted)}
      </div>

      {/* Task Detail Dialog */}
      <Dialog open={!!selectedTask} onOpenChange={(open) => !open && setSelectedTask(null)}>
        <DialogContent className="dialog-content sm:max-w-[340px]">
          {selectedTask && (
            <>
              <DialogHeader className="pb-1">
                <DialogTitle className="text-xs font-medium">{selectedTask.name}</DialogTitle>
                <DialogDescription className="text-xs text-secondary">{selectedTask.event}</DialogDescription>
              </DialogHeader>
              <div className="py-3 space-y-2">
                <div className="flex items-center gap-2 text-xs">
                  <Clock className="w-3.5 h-3.5 text-secondary" />
                  <span className="text-secondary">дедлайн:</span>
                  <span>{formatDateUkrainian(selectedTask.date)}</span>
                </div>
                {selectedTask.completedAt && (
                  <div className="flex items-center gap-2 text-xs">
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                    <span className="text-secondary">виконано:</span>
                    <span>{new Date(selectedTask.completedAt).toLocaleString('uk-UA', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}</span>
                  </div>
                )}
              </div>
              <DialogFooter className="mt-2">
                <button className="btn-dark w-full h-8 text-xs" onClick={() => handleRestoreTask(selectedTask)}>відновити</button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
};

// Responsive wrapper
// Expanded desktop events workspace. Reached by clicking the Maximize2
// button on the dashboard ПОДІЇ column. Four columns:
//   1) Calendar (with month nav, sticky in its own column)
//   2) Scrollable list of future events
//   3) Selected event metadata + Altegio bookings
//   4) Today + overdue tasks for that event, accordion by role
const EventsDesktopExpanded = () => {
  const { events, smmTasksDefinition, allTaskDefs, settings, refreshEvents } = useApp();
  const navigate = useNavigate();
  // Selected event lives in the URL (?event=ID) so /events?event=ID is a
  // shareable, auto-updating link and back/forward works.
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const selectedEventId = searchParams.get("event");
  const setSelectedEventId = (id) => setSearchParams(p => {
    const n = new URLSearchParams(p);
    if (id) n.set("event", id); else n.delete("event");
    return n;
  }, { replace: true, state: location.state });
  const [currentMonth, setCurrentMonth] = useState(new Date());
  const [openRoles, setOpenRoles] = useState({ management: false, smm: false, marketing: false });
  const [exportingEvent, setExportingEvent] = useState(false);
  const [syncingEvent, setSyncingEvent] = useState(false);
  const listRef = useRef(null);

  const today = useMemo(() => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; }, []);
  const todayStr = formatDateLocal(today);

  const allEvents = useMemo(() => getVisibleEventsForMonth(events, currentMonth, today), [events, currentMonth, today]);

  // Auto-select the closest visible event when month/list changes.
  useEffect(() => {
    if (allEvents.length === 0) {
      setSelectedEventId(null);
      return;
    }
    if (!selectedEventId || !allEvents.some(event => event.id === selectedEventId)) {
      setSelectedEventId(allEvents[0].id);
    }
  }, [allEvents, selectedEventId]);

  const selectedEvent = useMemo(() =>
    events.find(e => e.id === selectedEventId), [events, selectedEventId]);

  // When the selected event changes (e.g. via calendar click), pull the
  // matching card into view inside the list column. rAF gives React a tick
  // to commit the new selected styling before we scroll.
  useEffect(() => {
    if (!selectedEvent || !listRef.current) return;
    const datePart = (selectedEvent.date || '').split('T')[0];
    const card = listRef.current.querySelector(`[data-event-date="${datePart}"]`);
    if (card) {
      requestAnimationFrame(() => {
        card.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    }
  }, [selectedEvent]);

  // Detail-card actions (same behaviour as the popup version in DesktopDashboard).
  const handleExportCalendar = async () => {
    if (!selectedEvent) return;
    setExportingEvent(true);
    try { await exportCalendar(selectedEvent.id); refreshEvents(); }
    catch { toast.error("помилка експорту"); }
    finally { setExportingEvent(false); }
  };
  const handleSyncAltegio = async () => {
    if (!selectedEvent) return;
    setSyncingEvent(true);
    try { const _s = ensureAltegioSyncResult(await api.refreshEventInAltegio(selectedEvent.id)); if (!_s.sync_status && !_s.altegio_warning) toast.success("синхронізовано"); refreshEvents(); }
    catch (error) { toast.error(getApiErrorMessage(error, "помилка синхронізації")); }
    finally { setSyncingEvent(false); }
  };
  const handleOpenAltegio = async () => {
    if (!selectedEvent) return;
    try {
      const url = await getAltegioActivityUrl(selectedEvent.id);
      window.open(url, "_blank", "noopener,noreferrer");
    } catch { toast.error("не вдалося відкрити Altegio"); }
  };
  const handleShareAltegio = async () => {
    if (!selectedEvent) return;
    try {
      const url = await getAltegioActivityUrl(selectedEvent.id);
      await copyTextToClipboard(url);
      toast.success("посилання скопійовано");
    } catch { toast.error("немає посилання на подію в Altegio"); }
  };
  const handleCancelSelected = async () => {
    if (!selectedEvent) return;
    await cancelEventAndArchive(selectedEvent, { refreshEvents });
  };
  const handleDeleteSelected = async () => {
    if (!selectedEvent) return;
    await deleteEventPermanentlyFlow(selectedEvent, {
      refreshEvents,
      onDeleted: () => setSelectedEventId(null),
      onCancelled: () => setSelectedEventId(selectedEvent.id),
    });
  };
  const handleRestoreSelected = async () => {
    if (!selectedEvent) return;
    try { await axios.patch(`${API}/events/${selectedEvent.id}`, { cancelled: false }); toast.success("відновлено"); refreshEvents(); }
    catch { toast.error("помилка"); }
  };

  // Tasks for the selected event: overdue (uncompleted) + today, per role.
  const tasksByRole = useMemo(() => {
    const empty = { management: [], smm: [], marketing: [] };
    if (!selectedEvent) return empty;
    const result = { management: [], smm: [], marketing: [] };

    const push = (key, defs, completedMap, taskMap) => {
      Object.entries(taskMap || {}).forEach(([id, dateStr]) => {
        const completed = !!(completedMap || {})[id];
        const isOverdue = dateStr < todayStr;
        const isToday = dateStr === todayStr;
        if ((isOverdue && !completed) || isToday) {
          const def = (defs || []).find(t => t.id === id);
          result[key].push({ id, date: dateStr, name: def?.name || id, completed, isOverdue, isToday });
        }
      });
    };

    push('management', allTaskDefs.management || settings?.reminder_types, selectedEvent.completed_tasks, selectedEvent.reminders);
    push('smm', smmTasksDefinition.length ? smmTasksDefinition : (allTaskDefs.smm || []), selectedEvent.completed_smm_tasks, selectedEvent.smm_tasks);
    push('marketing', allTaskDefs.marketing || [], selectedEvent.completed_marketing_tasks, selectedEvent.marketing_tasks);

    // Sort: overdue first (oldest first), then today.
    Object.keys(result).forEach(k => {
      result[k].sort((a, b) => a.date.localeCompare(b.date));
    });
    return result;
  }, [selectedEvent, allTaskDefs, smmTasksDefinition, settings, todayStr]);


  return (
    <div className="desktop-dashboard" data-testid="events-desktop-expanded">
      <DesktopScreenHeader title="події" onClose={() => navigate("/")} testId="events-expand-close-btn">
          <button className="btn-dark" onClick={() => navigate("/event/new")} data-testid="events-expand-new-btn"><Plus className="w-4 h-4" /><span>подія</span></button>
      </DesktopScreenHeader>

      <div className="desktop-columns-4">
        {/* Col 1: Calendar — has its own scroll so it stays put as list scrolls. */}
        <div className="desktop-column">
          <div className="flex items-center justify-between px-4 py-3">
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold tracking-wide" style={{ color: '#1A1717' }}>КАЛЕНДАР</span>
              <div className="flex items-center gap-1">
                <button className="p-0.5 hover:bg-black/5 rounded-full transition-colors" onClick={() => setCurrentMonth(new Date(currentMonth.getFullYear(), currentMonth.getMonth() - 1))}><ChevronLeft className="w-3.5 h-3.5 text-secondary" /></button>
                <span className="text-xs font-medium text-secondary min-w-[60px] text-center">{UK_MONTHS_NOMINATIVE[currentMonth.getMonth()]}</span>
                <button className="p-0.5 hover:bg-black/5 rounded-full transition-colors" onClick={() => setCurrentMonth(new Date(currentMonth.getFullYear(), currentMonth.getMonth() + 1))}><ChevronRight className="w-3.5 h-3.5 text-secondary" /></button>
              </div>
            </div>
            <button
              className="p-1.5 rounded-full hover:bg-black/5 transition-colors text-secondary"
              onClick={() => navigate("/")}
              title="згорнути календар"
              data-testid="events-collapse-btn"
            ><Minimize2 className="w-4 h-4" /></button>
          </div>
          <div className="column-content">
            <div className="calendar-container-desktop">
              <Calendar
                mode="single"
                locale={uk}
                weekStartsOn={1}
                month={currentMonth}
                onMonthChange={setCurrentMonth}
                selected={selectedEvent ? new Date(selectedEvent.date) : undefined}
                onSelect={(date) => {
                  if (!date) return;
                  const dStr = formatDateLocal(date);
                  const ev = allEvents.find(e => e.date.startsWith(dStr));
                  if (ev) setSelectedEventId(ev.id);
                }}
                className="w-full calendar-minimal calendar-wide !p-1"
                classNames={{ month: "space-y-0 w-full", caption: "hidden", row: "flex w-full", head_row: "flex w-full", table: "w-full border-collapse" }}
                modifiersClassNames={{ today: "calendar-today-visible" }}
                components={{
                  DayContent: ({ date }) => {
                    return renderEventCalendarDay(date, events, currentMonth, today);
                  }
                }}
              />
            </div>
          </div>
        </div>

        {/* Col 2: Events list — scrollable, calendar stays put in col 1 */}
        <div className="desktop-column">
          <div className="flex items-center justify-between px-4 py-3">
            <span className="text-sm font-semibold tracking-wide" style={{ color: '#1A1717' }}>СПИСОК</span>
            <span className="text-xs text-secondary">{allEvents.length}</span>
          </div>
          <div className="column-content" ref={listRef}>
            <div className="events-list space-y-1">
              {allEvents.length === 0 && <p className="text-center text-secondary text-sm py-8">немає активних подій</p>}
              {allEvents.map(event => {
                const eventDate = new Date(event.date);
                const isSelected = event.id === selectedEventId;
                return (
                  <div
                    key={event.id}
                    className={`event-card-desktop cursor-pointer transition-all${getEventArchiveClass(event, today)} ${isSelected ? 'ring-2 ring-[#1A1717]/20 bg-black/[0.04]' : 'hover:bg-black/[0.02]'}`}
                    onClick={() => setSelectedEventId(event.id)}
                    data-event-date={event.date.split('T')[0]}
                  >
                    <div className="date-badge-desktop">
                      <span className="date-badge-month">{['нд', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'][eventDate.getDay()]}</span>
                      <span className="date-badge-day">{eventDate.getDate()}</span>
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-semibold truncate">{event.title}</p>
                      <p className="text-xs text-secondary">{UK_MONTHS_SHORT[eventDate.getMonth()]} · {event.price} ₴</p>
                    </div>
                    <EventArchiveIcon event={event} today={today} />
                    {event.altegio_booked_count != null && (
                      <div className="text-right">
                        <span className={`text-sm font-bold ${getBookingColorClass(getBookingStatusColor(event))}`}>
                          {event.altegio_booked_count}/{event.spots ?? "—"}
                        </span>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Col 3: Event card — same layout as the dashboard's event-detail popup. */}
        <div className="desktop-column">
          <div className="flex items-center justify-between px-4 py-3">
            <span className="text-sm font-semibold tracking-wide" style={{ color: '#1A1717' }}>ПОДІЯ</span>
            {selectedEvent?.title && <span className="text-xs text-secondary truncate ml-2">{selectedEvent.title}</span>}
          </div>
          <div className="column-content">
            {!selectedEvent ? (
              <p className="text-center text-secondary text-sm py-8">обери подію зі списку</p>
            ) : (
              <>
                <div className="section-card">
                  <div className="space-y-3">
                    <EventSyncState event={selectedEvent} refresh={refreshEvents} />
                    <div className="flex justify-between items-center py-2 border-b border-[#E8E5DC]">
                      <span className="text-secondary text-sm">дата</span>
                      <span className="font-medium">{formatDateUkrainian(selectedEvent.date)}</span>
                    </div>
                    {selectedEvent.start_time && (
                      <div className="flex justify-between items-center py-2 border-b border-[#E8E5DC]">
                        <span className="text-secondary text-sm">час</span>
                        <span className="font-medium">{selectedEvent.start_time}{selectedEvent.end_time ? ` — ${selectedEvent.end_time}` : ''}</span>
                      </div>
                    )}
                    <div className="flex justify-between items-center py-2 border-b border-[#E8E5DC]">
                      <span className="text-secondary text-sm">ціна</span>
                      <span className="font-medium">{selectedEvent.price} ₴</span>
                    </div>
                    <div className="flex justify-between items-center py-2 border-b border-[#E8E5DC]">
                      <span className="text-secondary text-sm">учасники</span>
                      {(selectedEvent.altegio_booked_count !== null && selectedEvent.altegio_booked_count !== undefined) ? (
                        <span className={`font-bold ${getBookingColorClass(getBookingStatusColor(selectedEvent))}`}>
                          {selectedEvent.altegio_booked_count}/{selectedEvent.spots ?? "—"}
                        </span>
                      ) : (
                        <span className="font-medium">—</span>
                      )}
                    </div>
                    <EventParticipants key={selectedEvent.id} eventId={selectedEvent.id} />
                    <TaskDraftsSection eventId={selectedEvent.id} />
                    {selectedEvent.description && (
                      <div className="py-2">
                        <span className="text-secondary text-sm block mb-1">опис</span>
                        <p className="text-sm whitespace-pre-line">{selectedEvent.description}</p>
                      </div>
                    )}
                  </div>
                  {selectedEvent.cancelled && (
                    <div className="mt-4 p-3 bg-red-50 rounded-lg text-center">
                      <p className="text-red-600 font-medium">подію скасовано</p>
                    </div>
                  )}
                </div>

                <div className="section-card mt-4">
                  <p className="text-xs text-secondary mb-3">синхронізація</p>
                  <div className="grid grid-cols-2 gap-2">
                    <button className="flex-1 flex items-center justify-center gap-2 py-2.5 px-3 rounded-lg border border-gray-200 text-sm hover:bg-gray-50 transition-colors" onClick={handleExportCalendar} disabled={exportingEvent}>
                      <ExternalLink className="w-4 h-4" /><span>{exportingEvent ? "..." : "Calendar"}</span>
                    </button>
                    <button className="flex-1 flex items-center justify-center gap-2 py-2.5 px-3 rounded-lg border border-gray-200 text-sm hover:bg-gray-50 transition-colors" onClick={handleSyncAltegio} disabled={syncingEvent}>
                      <RefreshCw className={`w-4 h-4 ${syncingEvent ? 'animate-spin' : ''}`} /><span>{syncingEvent ? "..." : "Altegio"}</span>
                    </button>
                    <button className="flex-1 flex items-center justify-center gap-2 py-2.5 px-3 rounded-lg border border-gray-200 text-sm hover:bg-gray-50 transition-colors" onClick={handleOpenAltegio}>
                      <ExternalLink className="w-4 h-4" /><span>відкрити</span>
                    </button>
                    <button className="flex-1 flex items-center justify-center gap-2 py-2.5 px-3 rounded-lg border border-gray-200 text-sm hover:bg-gray-50 transition-colors" onClick={handleShareAltegio}>
                      <Share2 className="w-4 h-4" /><span>поширити</span>
                    </button>
                  </div>
                  {selectedEvent.altegio_last_sync && (
                    <p className="text-xs text-secondary mt-2 text-center">оновлено: {new Date(selectedEvent.altegio_last_sync).toLocaleString('uk-UA')}</p>
                  )}
                </div>

                <div className="flex gap-2 mt-4">
                  <Button variant="outline" className="flex-1" onClick={() => navigate(`/event/${selectedEvent.id}`)}>
                    <Edit className="w-4 h-4 mr-2" />редагувати
                  </Button>
                  {!selectedEvent.cancelled ? (
                    <Button variant="outline" className="flex-1 text-orange-600 border-orange-200 hover:bg-orange-50" onClick={handleCancelSelected}>
                      <X className="w-4 h-4 mr-2" />скасувати
                    </Button>
                  ) : (
                    <Button variant="outline" className="flex-1 text-green-600 border-green-200 hover:bg-green-50" onClick={handleRestoreSelected}>
                      <RotateCcw className="w-4 h-4 mr-2" />відновити
                    </Button>
                  )}
                  <button className="w-11 h-11 rounded-full border border-[#FF8370]/35 text-[#FF8370] hover:bg-[#FF8370]/10 flex items-center justify-center" onClick={handleDeleteSelected} title="видалити назавжди">
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </>
            )}
          </div>
        </div>

        {/* Col 4: Tasks accordion (overdue + today only) */}
        <div className="desktop-column">
          <div className="flex items-center justify-between px-4 py-3">
            <span className="text-sm font-semibold tracking-wide" style={{ color: '#1A1717' }}>ЗАДАЧІ</span>
            <span className="text-xs text-secondary">протерміновано + сьогодні</span>
          </div>
          <div className="column-content">
            {!selectedEvent ? (
              <p className="text-center text-secondary text-sm py-8">обери подію</p>
            ) : (
              <div className="space-y-2">
                {[
                  { key: 'management', label: 'MANAGER' },
                  { key: 'smm', label: 'SMM' },
                  { key: 'marketing', label: 'во' },
                ].map(({ key, label }) => {
                  const list = tasksByRole[key];
                  const isOpen = openRoles[key];
                  const overdueCount = list.filter(t => t.isOverdue).length;
                  const hasUrgent = overdueCount > 0;
                  return (
                    <div key={key} className="rounded-xl border border-black/5 overflow-hidden">
                      <button
                        className="w-full flex items-center justify-between p-3 hover:bg-black/[0.02] transition-colors"
                        onClick={() => setOpenRoles(r => ({ ...r, [key]: !r[key] }))}
                      >
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-semibold tracking-wide" style={{ color: '#1A1717' }}>{label}</span>
                          <span className={`text-[10px] px-1.5 py-0.5 rounded-full tabular-nums ${hasUrgent ? 'bg-red-100 text-red-600' : list.length === 0 ? 'bg-green-50 text-green-700' : 'bg-black/5 text-secondary'}`}>
                            {list.length === 0 ? '0' : hasUrgent ? `${list.length} · ${overdueCount} протерм` : `${list.length}`}
                          </span>
                        </div>
                        <ChevronDown className={`w-4 h-4 text-secondary transition-transform ${isOpen ? 'rotate-180' : ''}`} />
                      </button>
                      {isOpen && (
                        <div className="border-t border-black/5">
                          {list.length === 0 ? (
                            <p className="text-xs text-secondary p-3 text-center">все в порядку</p>
                          ) : (
                            <ul className="p-2 space-y-1">
                              {list.map(t => (
                                <li key={t.id} className={`text-sm p-2 rounded-lg flex items-center justify-between ${t.isOverdue ? 'bg-red-50/60' : ''}`}>
                                  <span className="truncate pr-2">{t.name}</span>
                                  <span className={`text-xs whitespace-nowrap ${t.isOverdue ? 'text-red-600 font-medium' : 'text-secondary'}`}>
                                    {formatDateUkrainian(t.date)}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

// Renders the mobile `children` below 1024px; on desktop renders the
// optional `desktop` prop or falls back to DesktopDashboard. Letting routes
// supply their own desktop element keeps us from hard-coding one page.

const AccessGate = ({ onUnlock }) => {
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (event) => {
    event.preventDefault();
    setSubmitting(true);
    try {
      const response = demoMode
        ? await axios.post(`${API}/auth/demo-unlock`, { code: code.trim(), invite: demoInvite })
        : await axios.post(`${API}/auth/access-code`, { code: code.trim() });
      const token = response.data?.access_token;
      if (!token) throw new Error("No access token");
      if (demoMode) {
        demoSession = { token, endsAt: Date.now() + response.data.ttl_seconds * 1000 };
        demoInvite = "";
        window.history.replaceState(window.history.state, "", "/");
      } else {
        localStorage.setItem(ACCESS_TOKEN_STORAGE_KEY, token);
        localStorage.setItem(ACCESS_CODE_STORAGE_KEY, "true");
      }
      setError("");
      onUnlock();
      return;
    } catch (err) {
      setError(getApiErrorMessage(err, "невірний код"));
      setCode("");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="app-container min-h-screen flex items-center justify-center px-6">
      <Toaster position="top-center" richColors />
      <form onSubmit={handleSubmit} className="access-gate w-full max-w-sm rounded-[32px] p-8">
        <h1 className="logo mb-8 text-center">{isMoneyEntryPage() ? "Витрати" : "Poriadok"}</h1>
        <label htmlFor="access-code" className="block text-sm font-semibold mb-2">{demoMode ? "код демодоступу" : "код доступу"}</label>
        <input
          autoFocus
          autoComplete={demoMode ? "off" : "current-password"}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          inputMode="text"
          value={code}
          onChange={(event) => { setCode(event.target.value); setError(""); }}
          className="w-full h-14 rounded-2xl px-5 text-center text-2xl font-semibold outline-none border border-black/10 bg-white/45 focus:border-black"
          type="password"
          id="access-code"
          aria-invalid={Boolean(error)}
          aria-describedby={error ? "access-code-error" : undefined}
        />
        <button type="submit" className="btn-dark w-full h-12 mt-5" disabled={submitting}>{submitting ? "перевіряю" : "увійти"}</button>
        {error && <p id="access-code-error" role="alert" className="access-error text-center text-sm mt-4">{error}</p>}
      </form>
    </div>
  );
};

const DemoSessionButton = () => {
  const [ending, setEnding] = useState(false);
  const end = async () => {
    setEnding(true);
    try {
      await axios.post(`${API}/auth/demo-end`, null, { timeout: 5000 });
      closeDemo();
    } catch {
      setEnding(false);
      toast.error("не вдалося завершити демосеанс. Спробуй ще раз");
    }
  };
  return (
    <button type="button" className="btn-dark fixed bottom-20 right-4 z-50 px-4 py-2" onClick={end} disabled={ending}>
      {ending ? "завершую…" : "Завершити демо"}
    </button>
  );
};

// true на телефоні/планшеті (<1024px) — для сторінок поза ResponsiveWrapper,
// які мають самі ставити клас .m-ui і мобільну розмітку.
const useIsMobileLayout = (breakpoint = 1024) => {
  const [m, setM] = useState(() => window.innerWidth < breakpoint);
  useEffect(() => { const h = () => setM(window.innerWidth < breakpoint); window.addEventListener('resize', h); return () => window.removeEventListener('resize', h); }, [breakpoint]);
  return m;
};

const ResponsiveWrapper = ({ children, desktop }) => {
  const [isDesktop, setIsDesktop] = useState(window.innerWidth >= 1024);
  useEffect(() => { const h = () => setIsDesktop(window.innerWidth >= 1024); window.addEventListener('resize', h); return () => window.removeEventListener('resize', h); }, []);

  if (isDesktop) return desktop || <DesktopDashboard />;
  return <div className="m-ui">{children}</div>;
};

// Toggle visual used inside the Altegio warning — an OFF pill with an arrow to
// an ON pill, so the manager sees exactly what to flip.
const ToggleHint = ({ label }) => (
  <div className="flex items-center justify-between gap-3 py-2">
    <span className="text-sm text-[#1A1717]">{label}</span>
    <div className="flex items-center gap-2 flex-shrink-0">
      <span className="inline-flex items-center w-9 h-5 rounded-full bg-black/15 px-0.5">
        <span className="w-4 h-4 rounded-full bg-white shadow" />
      </span>
      <ChevronRight className="w-4 h-4 text-secondary" />
      <span className="inline-flex items-center justify-end w-9 h-5 rounded-full bg-[#3F8F4F] px-0.5">
        <span className="w-4 h-4 rounded-full bg-white shadow" />
      </span>
    </div>
  </div>
);

// App-wide dialog that renders the actionable Altegio warning. Listens for the
// ALTEGIO_WARNING_EVENT and shows what to enable, where, with a deep link.
const AltegioWarningHost = () => {
  const [warning, setWarning] = useState(null);
  useEffect(() => {
    const h = (e) => setWarning(e.detail || null);
    window.addEventListener(ALTEGIO_WARNING_EVENT, h);
    return () => window.removeEventListener(ALTEGIO_WARNING_EVENT, h);
  }, []);

  const open = !!warning;
  const onClose = () => setWarning(null);
  const w = warning || {};
  const svc = w.service_title || "послуга";
  const url = w.type === "service_unverified" && w.linked && w.eventId ? undefined : w.altegio_url || "https://app.alteg.io/";

  const unverified = w.type === "service_unverified";
  const headline = unverified ? "Стан послуги не вдалося перевірити" : w.type === "no_service"
    ? "Подію створено, але в Altegio її немає"
    : w.type === "push_error"
      ? "Подію створено, але Altegio не оновився"
      : w.type === "no_staff"
        ? "Подію створено, але запис на неї не працює"
        : w.type === "prepaid_off"
          ? "Подію створено, але запис без оплати"
          : "Подію створено, але вона прихована в Altegio";

  const lead = unverified ? "Перевір доступ Poriadok до Altegio та онови подію." : w.type === "no_service"
    ? `Для «${svc}» в Altegio немає активної послуги, тож подія не зʼявиться в записі, поки ти її не створиш і не увімкнеш.`
    : w.type === "push_error"
      ? `Подію збережено в Poriadok, але синхронізація з Altegio не пройшла${w.detail ? `: ${w.detail}` : "."}`
      : w.type === "no_staff"
        ? `Послуга «${svc}» не призначена жодному учаснику команди — Altegio відхиляє запис з помилкою «Учасник команди не надає обрану послугу». Відкрий Altegio → Команда → sensa → Послуги й увімкни «${svc}» для онлайн-запису.`
        : w.type === "prepaid_off"
          ? `У послуги «${svc}» вимкнена онлайн-передоплата — люди записуються без оплати. Altegio не дає ввімкнути її через API, тож це один клік вручну, один раз на послугу.`
          : `Послуга «${svc}» в Altegio вимкнена, тому подія створилась, але прихована й недоступна для запису. Увімкни її — і ця подія (та всі майбутні цього типу) одразу запрацюють.`;

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="dialog-content max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <AlertTriangle className="w-5 h-5 text-[#C4703D]" /> {headline}
          </DialogTitle>
          <DialogDescription>{lead}</DialogDescription>
        </DialogHeader>

        {!unverified && <div className="mt-3 rounded-2xl border border-black/10 overflow-hidden">
          <div className="px-4 py-2.5 bg-black/[0.03] text-[10px] uppercase tracking-wide text-secondary font-semibold">
            Altegio → Послуги → «{svc}»
          </div>
          <div className="px-4 py-2 divide-y divide-black/5">
            {(w.type !== "no_service" && w.type !== "no_staff" && w.type !== "prepaid_off") ? (
              <>
                {(w.needs_active !== false) && <ToggleHint label="Активна послуга" />}
                {(w.needs_online !== false) && <ToggleHint label="Онлайн-запис" />}
              </>
            ) : w.type === "no_staff" ? (
              <div className="py-2 text-sm text-[#1A1717]">
                Команда → <b>sensa</b> → вкладка <b>Послуги</b> → знайди «{svc}» → тумблер <b>Онлайн-запис</b> увімкнено.
              </div>
            ) : w.type === "prepaid_off" ? (
              <div className="py-2 text-sm text-[#1A1717]">
                Послуги → <b>«{svc}»</b> → <b>Онлайн-передоплата</b> → увімкнути, <b>100%</b> → Зберегти.
              </div>
            ) : (
              <div className="py-2 text-sm text-[#1A1717]">
                Створи послугу «{svc}» → увімкни <b>Активна</b> + <b>Онлайн-запис</b> → збережи.
              </div>
            )}
          </div>
        </div>}

        <DialogFooter className="mt-5">
          <button
            onClick={onClose}
            className="h-11 px-5 rounded-full text-sm font-medium text-[#1A1717]/60 hover:bg-black/5 transition-colors"
          >пізніше</button>
          <a
            href={url || "#"} target="_blank" rel="noopener noreferrer"
            onClick={async event => {
              if (!url) {
                event.preventDefault();
                const tab = window.open("", "_blank");
                if (tab) tab.opener = null;
                try {
                  const link = await getAltegioActivityUrl(w.eventId);
                  if (tab) tab.location.href = link;
                  else window.location.href = link;
                } catch { tab?.close(); toast.error("Не вдалося відкрити подію в Altegio."); return; }
              }
              onClose();
            }}
            className="h-11 px-5 rounded-full text-sm font-medium bg-[#1A1717] text-[#F5F5F0] hover:bg-[#333] transition-colors inline-flex items-center gap-2"
          >
            <ExternalLink className="w-4 h-4" /> відкрити Altegio
          </a>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

// App-wide host для confirmAsync/choiceAsync. На мобайлі—нижня шторка .m-sheet
// з кнопками .m-btn; на десктопі—звичайний AlertDialog.
const ConfirmHost = () => {
  const [req, setReq] = useState(null);
  const resolverRef = useRef(null);
  const isMobile = useIsMobileLayout();
  const settle = (value) => {
    const r = resolverRef.current;
    resolverRef.current = null;
    setReq(null);
    if (r) r(value);
  };
  useEffect(() => {
    const h = (e) => {
      if (resolverRef.current) resolverRef.current(null);
      resolverRef.current = e.detail?.resolve || null;
      setReq(e.detail || null);
    };
    window.addEventListener(CONFIRM_EVENT, h);
    return () => window.removeEventListener(CONFIRM_EVENT, h);
  }, []);

  const open = !!req;
  const r = req || {};
  const options = r.options || [];
  return (
    <AlertDialog open={open} onOpenChange={(o) => { if (!o) settle(null); }}>
      <AlertDialogContent className={isMobile ? "m-sheet m-confirm" : ""} data-testid="confirm-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle className={isMobile ? "m-confirm-title" : ""}>{r.title}</AlertDialogTitle>
          {r.message ? (
            <AlertDialogDescription className={isMobile ? "m-confirm-text" : "whitespace-pre-line"}>{r.message}</AlertDialogDescription>
          ) : <AlertDialogDescription className="sr-only">{r.title}</AlertDialogDescription>}
        </AlertDialogHeader>
        {isMobile ? (
          <div className="m-confirm-actions">
            {options.map((opt, i) => (
              <button key={String(opt.value)} type="button"
                className={opt.danger ? "m-btn m-btn--danger" : (i === options.length - 1 ? "m-btn" : "m-btn m-btn--plain")}
                onClick={() => settle(opt.value)} data-testid={`confirm-option-${opt.value}`}>{opt.label}</button>
            ))}
            <button type="button" className="m-txt m-confirm-cancel" onClick={() => settle(null)} data-testid="confirm-cancel">{r.cancelLabel || "назад"}</button>
          </div>
        ) : (
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => settle(null)} data-testid="confirm-cancel">{r.cancelLabel || "назад"}</AlertDialogCancel>
            {options.map((opt) => (
              <AlertDialogAction key={String(opt.value)} variant={opt.danger ? "danger" : "primary"}
                onClick={() => settle(opt.value)} data-testid={`confirm-option-${opt.value}`}>{opt.label}</AlertDialogAction>
            ))}
          </AlertDialogFooter>
        )}
      </AlertDialogContent>
    </AlertDialog>
  );
};

// Theme Context
// Main App
function App() {
  const [events, setEvents] = useState([]);
  const [settings, setSettings] = useState(null);
  const [standaloneTasks, setStandaloneTasks] = useState([]);
  const [smmTasksDefinition, setSmmTasksDefinition] = useState([]);
  const [allTaskDefs, setAllTaskDefs] = useState({ management: [], smm: [], marketing: [], monthly: [], daily: [] });
  const [googleCalendarStatus, setGoogleCalendarStatus] = useState(null);
  const [moneyEntryOnly] = useState(isMoneyEntryPage);
  const [loading, setLoading] = useState(!moneyEntryOnly);
  const [accessGranted, setAccessGranted] = useState(() => Boolean(getStoredAccessToken()));
  const undoStackRef = useRef([]);
  const performUndoRef = useRef(null);

  const pushUndo = useCallback((entry) => {
    if (!entry?.run) return;
    undoStackRef.current = [entry, ...undoStackRef.current].slice(0, 20);
    // Touch: no ⌘Z — show a toast with «відмінити». Reuse the success toast fired right after pushUndo, if any.
    if (window.innerWidth >= 1024) return;
    const seenIds = new Set(toast.getToasts().map(t => t.id));
    setTimeout(() => {
      const action = {
        label: "відмінити",
        onClick: () => {
          const i = undoStackRef.current.indexOf(entry);
          if (i < 0) return;
          undoStackRef.current.splice(i, 1);
          undoStackRef.current.unshift(entry);
          performUndoRef.current?.();
        },
      };
      const fresh = toast.getToasts().filter(t => !seenIds.has(t.id) && t.type === "success");
      const last = fresh[fresh.length - 1];
      if (last) toast.success(last.title, { id: last.id, action, duration: 8000 });
      else toast(entry.toast || entry.label || "готово", { action, duration: 8000 });
    }, 0);
  }, []);

  const performUndo = useCallback(async ({ silentEmpty = false } = {}) => {
    const entry = undoStackRef.current.shift();
    if (!entry) {
      if (!silentEmpty) toast.message("немає що відміняти");
      return false;
    }
    try {
      await entry.run();
      toast.success(`відмінено: ${entry.label || "остання дія"}`);
      return true;
    } catch (error) {
      console.error(error);
      toast.error("не вдалося відмінити");
      return false;
    }
  }, []);
  performUndoRef.current = performUndo;

  const refreshEvents = async () => { try { const r = await api.getEvents(); setEvents(r.data); } catch (e) { console.error(e); } };
  const refreshSettings = async () => { try { const r = await api.getSettings(); setSettings(r.data); } catch (e) { console.error(e); } };
  const refreshStandaloneTasks = async () => { try { const r = await api.getStandaloneTasks(); setStandaloneTasks(r.data); } catch (e) { console.error(e); } };
  const refreshSMMTasksDefinition = async () => { try { const r = await api.getSMMTasksDefinition(); const data = r.data; if (data.smm) { setAllTaskDefs(data); setSmmTasksDefinition([...data.management, ...data.smm, ...data.marketing]); } else { setSmmTasksDefinition(Array.isArray(data) ? data : []); } } catch (e) { console.error(e); } };
  const refreshGoogleStatus = async () => {
    try {
      const r = await axios.get(`${API}/oauth/calendar/status`);
      setGoogleCalendarStatus(r.data);
    } catch {
      setGoogleCalendarStatus({ error: "unavailable" });
    }
  };

  // Check for Google OAuth callback on mount
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("google_connected") === "true") {
      toast.success("Google Calendar підключено! Нові події будуть автоматично синхронізуватися.");
      refreshGoogleStatus();
      window.history.replaceState({}, '', window.location.pathname);
    }
    if (params.get("error")) {
      toast.error("Помилка підключення Google Calendar");
      window.history.replaceState({}, '', window.location.pathname);
    }
  }, []);

  useEffect(() => {
    if (!accessGranted) return;
    const handleAccessRevoked = () => {
      setAccessGranted(false);
      setLoading(false);
      toast.error("сесія доступу завершилась — введи код ще раз");
    };
    window.addEventListener(ACCESS_REVOKED_EVENT, handleAccessRevoked);
    return () => window.removeEventListener(ACCESS_REVOKED_EVENT, handleAccessRevoked);
  }, [accessGranted]);

  useEffect(() => {
    if (!accessGranted || !demoSession) return;
    const timer = window.setTimeout(closeDemo, Math.max(0, demoSession.endsAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [accessGranted]);

  useEffect(() => {
    if (!accessGranted || moneyEntryOnly) return;
    Promise.all([
      refreshEvents(),
      refreshSettings(),
      refreshStandaloneTasks(),
      refreshSMMTasksDefinition(),
      refreshGoogleStatus()
    ]).then(() => setLoading(false));
  }, [accessGranted, moneyEntryOnly]);

  useEffect(() => {
    if (!accessGranted) return;
    const handleUndoKey = (event) => {
      if (!(event.metaKey || event.ctrlKey) || event.shiftKey || String(event.key).toLowerCase() !== 'z') return;
      if (isEditableTarget(event.target)) return;
      event.preventDefault();
      performUndo();
    };
    window.addEventListener('keydown', handleUndoKey);
    return () => window.removeEventListener('keydown', handleUndoKey);
  }, [accessGranted, performUndo]);

  useEffect(() => {
    if (!accessGranted || moneyEntryOnly) return;
    let lastShakeAt = 0;
    let permissionAsked = false;
    const handleMotion = (event) => {
      const a = event.accelerationIncludingGravity;
      if (!a) return;
      const force = Math.abs(a.x || 0) + Math.abs(a.y || 0) + Math.abs(a.z || 0);
      const now = Date.now();
      if (force > 45 && now - lastShakeAt > 1400) {
        lastShakeAt = now;
        performUndo({ silentEmpty: true });
      }
    };
    const enableMotion = async () => {
      if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function' && !permissionAsked) {
        permissionAsked = true;
        try {
          const result = await DeviceMotionEvent.requestPermission();
          if (result !== 'granted') return;
        } catch { return; }
      }
      window.addEventListener('devicemotion', handleMotion);
    };
    window.addEventListener('devicemotion', handleMotion);
    window.addEventListener('pointerdown', enableMotion, { once: true });
    return () => {
      window.removeEventListener('devicemotion', handleMotion);
      window.removeEventListener('pointerdown', enableMotion);
    };
  }, [accessGranted, moneyEntryOnly, performUndo]);

  if (demoEnded) return (
    <div className="app-container min-h-screen flex items-center justify-center px-6">
      <p role="status">Демосеанс завершено. Можна закрити вкладку.</p>
    </div>
  );
  if (!accessGranted) return <AccessGate onUnlock={() => { setAccessGranted(true); setLoading(!moneyEntryOnly); }} />;

  if (loading) return <div className="app-container flex items-center justify-center min-h-screen"><div className="text-center"><h1 className="logo mb-2" style={{ textTransform: 'none' }}>Poriadok</h1><p className="text-secondary text-sm">завантажую...</p></div></div>;

  return (
      <UndoContext.Provider value={{ pushUndo, performUndo }}>
      <AppContext.Provider value={{ events, settings, standaloneTasks, smmTasksDefinition, allTaskDefs, googleCalendarStatus, refreshEvents, refreshSettings, refreshStandaloneTasks, refreshGoogleStatus, refreshSMMTasksDefinition }}>
        <BrowserRouter>
          <div className="app-container">
            <Toaster position="top-center" richColors />
            {demoMode && <DemoSessionButton />}
            <AltegioWarningHost />
            <ConfirmHost />
            <Routes>
              <Route path="/" element={<div className="sensa-home"><ResponsiveWrapper><Dashboard /></ResponsiveWrapper></div>} />
              <Route path="/events" element={<ResponsiveWrapper desktop={<EventsDesktopExpanded />}><EventsPage /></ResponsiveWrapper>} />
              <Route path="/smm" element={<SMMPage />} />
              <Route path="/task/new" element={<NewTaskPage />} />
              <Route path="/smm/task/new" element={<NewSMMTaskPage />} />
              <Route path="/event/new" element={<EventForm />} />
              <Route path="/event/:id" element={<EventForm />} />
              <Route path="/event/:id/view" element={<EventDetailPage />} />
              <Route path="/money" element={<MoneyPage />} />
              <Route path={MONEY_ENTRY_PATH} element={<MoneyEntryPage />} />
              <Route path="/stats" element={<StatsPage />} />
              <Route path="/analytics" element={<StatsPage />} />
              <Route path="/settings" element={<SettingsPage />} />
              <Route path="/cal" element={<CalendarFullPage />} />
              <Route path="/content" element={<ContentPage />} />
              <Route path="/more" element={<MorePage />} />
            </Routes>
          </div>
        </BrowserRouter>
      </AppContext.Provider>
      </UndoContext.Provider>
  );
}

export default App;
