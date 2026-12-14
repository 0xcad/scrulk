export const FOCUS_SESSIONS_KEY = "focusSessions" as const;

export interface FocusTabSnapshot {
  id: string;
  runtimeTabId: number | null;
  url: string;
  title: string;
  index: number;
  active: boolean;
  pinned: boolean;
  lastAllowedUrl: string | null;
}

export type FocusSessionStatus = "active" | "inactive";
export interface FocusWindowGroup {
  id: string;
  runtimeWindowId: number | null;
  browserSessionId: string | null;
  tabs: FocusTabSnapshot[];
}

export interface SavedRegularWindow {
  originalWindowId: number;
  browserSessionId: string | null;
  tabs: FocusTabSnapshot[];
}

export type FocusClosingAction = "pausing" | "ending" | "deleting" | null;

export interface FocusSession {
  id: string;
  name: string | null;
  status: FocusSessionStatus;
  windows: FocusWindowGroup[];
  stashedTabs: FocusTabSnapshot[];
  regularWindows: SavedRegularWindow[];
  createdAt: number;
  updatedAt: number;
  lastOpenedAt: number;
  closingAction: FocusClosingAction;
}

export interface FocusSessionsState {
  sessions: FocusSession[];
}

export const DEFAULT_FOCUS_SESSIONS: FocusSessionsState = { sessions: [] };

export function focusSessionName(session: FocusSession, index: number): string {
  return session.name ?? `Focus session ${index + 1}`;
}

export function focusWindowGroup(session: FocusSession, windowId: number): FocusWindowGroup | undefined {
  if (session.status !== "active") return undefined;
  return session.windows.find((group) => group.runtimeWindowId === windowId);
}

export function normalizeFocusSessions(raw: unknown): FocusSessionsState {
  if (raw === null || typeof raw !== "object") return DEFAULT_FOCUS_SESSIONS;
  const sessions = (raw as { sessions?: unknown }).sessions;
  if (!Array.isArray(sessions)) return DEFAULT_FOCUS_SESSIONS;
  return {
    sessions: sessions.filter(isStoredFocusSession).map(normalizeSession),
  };
}

type StoredFocusSession = Pick<FocusSession, "id" | "name" | "status" | "createdAt" | "updatedAt"> & {
  stashedTabs: unknown[];
  windows?: unknown;
  runtimeWindowId?: unknown;
  browserSessionId?: unknown;
  tabs?: unknown;
  regularWindows?: unknown;
  closingAction?: unknown;
  lastOpenedAt?: unknown;
};

function normalizeSession(session: StoredFocusSession): FocusSession {
  const { id, name, status, createdAt, updatedAt, closingAction, lastOpenedAt } = session;
  // The old Firefox window marker was the session ID. Use it for the migrated group.
  const groups = Array.isArray(session.windows) ? session.windows : [{
    id,
    tabs: session.tabs,
    runtimeWindowId: session.runtimeWindowId,
    browserSessionId: session.browserSessionId,
  }];
  return {
    id, name, status, createdAt, updatedAt,
    lastOpenedAt: typeof lastOpenedAt === "number" && Number.isFinite(lastOpenedAt) ? lastOpenedAt : updatedAt,
    windows: groups.filter(isStoredFocusWindow).map((group) => ({
      id: group.id,
      runtimeWindowId: status === "active" && typeof group.runtimeWindowId === "number" ? group.runtimeWindowId : null,
      browserSessionId: typeof group.browserSessionId === "string" ? group.browserSessionId : null,
      tabs: group.tabs.map(normalizeTab),
    })),
    stashedTabs: session.stashedTabs.map(normalizeTab),
    regularWindows: Array.isArray(session.regularWindows)
      ? session.regularWindows.filter(isSavedRegularWindow).map((window) => ({
        originalWindowId: window.originalWindowId,
        tabs: window.tabs.map(normalizeTab),
        browserSessionId: typeof window.browserSessionId === "string" ? window.browserSessionId : null,
      }))
      : [],
    closingAction: closingAction === "pausing" || closingAction === "ending" || closingAction === "deleting"
      ? closingAction
      : null,
  };
}

function isStoredFocusWindow(value: unknown): value is {
  id: string; tabs: unknown[]; runtimeWindowId?: unknown; browserSessionId?: unknown;
} {
  if (value === null || typeof value !== "object") return false;
  const group = value as Partial<FocusWindowGroup>;
  return typeof group.id === "string" && Array.isArray(group.tabs);
}

function isSavedRegularWindow(value: unknown): value is SavedRegularWindow {
  if (value === null || typeof value !== "object") return false;
  const window = value as Partial<SavedRegularWindow>;
  return typeof window.originalWindowId === "number" && Array.isArray(window.tabs);
}

function isStoredFocusSession(value: unknown): value is StoredFocusSession {
  if (value === null || typeof value !== "object") return false;
  const candidate = value as Partial<StoredFocusSession>;
  return typeof candidate.id === "string" &&
    (candidate.name === null || typeof candidate.name === "string") &&
    (candidate.status === "active" || candidate.status === "inactive") &&
    (Array.isArray(candidate.windows) || Array.isArray(candidate.tabs)) &&
    Array.isArray(candidate.stashedTabs) &&
    typeof candidate.createdAt === "number" && typeof candidate.updatedAt === "number";
}

function normalizeTab(value: unknown): FocusTabSnapshot {
  const tab = value && typeof value === "object" ? value as Partial<FocusTabSnapshot> : {};
  return {
    id: typeof tab.id === "string" ? tab.id : crypto.randomUUID(),
    runtimeTabId: typeof tab.runtimeTabId === "number" ? tab.runtimeTabId : null,
    url: typeof tab.url === "string" ? tab.url : "about:blank",
    title: typeof tab.title === "string" ? tab.title : "",
    index: typeof tab.index === "number" ? tab.index : 0,
    active: tab.active === true,
    pinned: tab.pinned === true,
    lastAllowedUrl: typeof tab.lastAllowedUrl === "string" ? tab.lastAllowedUrl : null,
  };
}
