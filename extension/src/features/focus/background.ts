import browser from "webextension-polyfill";
import { hostnameOf, isTracked } from "../../shared/domain";
import {
  focusSessionName, type FocusClosingAction, type FocusSession, type FocusTabSnapshot,
} from "../../shared/focusSessions";
import { getFocusSessions, getSettings, setFocusSessions } from "../../shared/storage";

const FOCUS_BLOCK_RULE_ID = 10_002;
const WINDOW_SESSION_KEY = "scrulkFocusSessionId";
const WINDOW_CLOSE_WAIT_MS = 1_000;
const WINDOW_CLOSE_POLL_MS = 100;

type FirefoxSessions = typeof browser.sessions & {
  setWindowValue?: (windowId: number, key: string, value: unknown) => Promise<void>;
  getWindowValue?: (windowId: number, key: string) => Promise<unknown>;
};

function sessionsApi(): FirefoxSessions {
  return browser.sessions as FirefoxSessions;
}

function tabUrl(tab: browser.Tabs.Tab): string {
  return tab.pendingUrl ?? tab.url ?? "about:blank";
}

function snapshotTab(
  tab: browser.Tabs.Tab,
  prior?: FocusTabSnapshot,
): FocusTabSnapshot {
  const url = tabUrl(tab);
  return {
    id: prior?.id ?? crypto.randomUUID(),
    runtimeTabId: tab.id ?? null,
    url,
    title: tab.title ?? prior?.title ?? url,
    index: tab.index,
    active: tab.active,
    pinned: tab.pinned,
    lastAllowedUrl: url,
  };
}

function sessionForWindow(sessions: FocusSession[], windowId: number): FocusSession | undefined {
  return sessions.find((session) =>
    session.status === "active" && session.runtimeWindowId === windowId
  );
}

function isRegularWindow(window: browser.Windows.Window): boolean {
  return window.type === "normal" && !window.incognito;
}

async function focusExistingSession(sessions: FocusSession[]): Promise<boolean> {
  const existing = sessions.find((session) => session.status === "active");
  if (!existing) return false;
  if (existing.runtimeWindowId !== null) {
    await browser.windows.update(existing.runtimeWindowId, { focused: true }).catch(() => undefined);
  }
  return true;
}

async function persistSession(next: FocusSession): Promise<void> {
  const state = await getFocusSessions();
  await setFocusSessions({
    sessions: state.sessions.map((session) => session.id === next.id ? next : session),
  });
}

async function attachFirefoxWindowValue(windowId: number, sessionId: string): Promise<void> {
  const api = sessionsApi();
  if (!api.setWindowValue) return;
  await api.setWindowValue(windowId, WINDOW_SESSION_KEY, sessionId).catch(() => undefined);
}

export async function syncFocusBlockRule(): Promise<void> {
  const [state, settings] = await Promise.all([getFocusSessions(), getSettings()]);
  const tabIds = state.sessions
    .filter((session) => session.status === "active" && session.closingAction === null)
    .flatMap((session) => session.tabs)
    .map((tab) => tab.runtimeTabId)
    .filter((id): id is number => id !== null);
  const addRules: browser.DeclarativeNetRequest.Rule[] = [];
  if (tabIds.length > 0 && settings.trackedSites.length > 0) {
    addRules.push({
      id: FOCUS_BLOCK_RULE_ID,
      priority: 2,
      action: { type: "block" },
      condition: {
        requestDomains: settings.trackedSites,
        resourceTypes: ["main_frame"],
        tabIds,
      },
    });
  }
  await browser.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [FOCUS_BLOCK_RULE_ID],
    addRules,
  });
}

export async function startFocus(windowId: number): Promise<void> {
  const state = await getFocusSessions();
  if (await focusExistingSession(state.sessions)) return;
  const window = await browser.windows.get(windowId, { populate: true });
  if (!isRegularWindow(window) || !window.tabs) return;
  const settings = await getSettings();
  const now = Date.now();
  const snapshots = window.tabs.map((tab) => snapshotTab(tab));
  const tabs = snapshots.filter((tab) => {
    const host = hostnameOf(tab.url);
    return host === null || !isTracked(host, settings.trackedSites);
  });
  const stashedTabs = snapshots.filter((tab) => {
    const host = hostnameOf(tab.url);
    return host !== null && isTracked(host, settings.trackedSites);
  });
  const session: FocusSession = {
    id: crypto.randomUUID(),
    name: null,
    status: "active",
    runtimeWindowId: windowId,
    browserSessionId: null,
    tabs,
    stashedTabs,
    regularWindows: [],
    createdAt: now,
    updatedAt: now,
    closingAction: null,
  };
  await setFocusSessions({ sessions: [...state.sessions, session] });
  await attachFirefoxWindowValue(windowId, session.id);

  if (tabs.length === 0) {
    const replacement = await browser.tabs.create({ windowId, active: true });
    session.tabs = [snapshotTab(replacement)];
    session.updatedAt = Date.now();
    await persistSession(session);
  }
  const trackedIds = stashedTabs
    .map((tab) => tab.runtimeTabId)
    .filter((id): id is number => id !== null);
  if (trackedIds.length > 0) await browser.tabs.remove(trackedIds).catch(() => undefined);
  await syncFocusWindow(windowId);
  await syncFocusBlockRule();
  await closeRegularWindows(session.id, windowId);
}

export async function stashFocusTab(tabId: number): Promise<void> {
  const tab = await browser.tabs.get(tabId).catch(() => null);
  if (!tab || tab.windowId === undefined) return;
  const state = await getFocusSessions();
  const session = sessionForWindow(state.sessions, tab.windowId);
  if (!session) return;
  const prior = session.tabs.find((entry) => entry.runtimeTabId === tabId);
  const stashed = snapshotTab(tab, prior);
  stashed.runtimeTabId = null;
  stashed.active = false;
  if (session.tabs.length <= 1) {
    const replacement = await browser.tabs.create({ windowId: tab.windowId, active: true });
    session.tabs = [snapshotTab(replacement)];
  } else {
    session.tabs = session.tabs.filter((entry) => entry.runtimeTabId !== tabId);
  }
  session.stashedTabs = [...session.stashedTabs, stashed];
  session.updatedAt = Date.now();
  await persistSession(session);
  await syncFocusBlockRule();
  await browser.tabs.remove(tabId).catch(() => undefined);
}

async function regularWindowTarget(excludingWindowId?: number): Promise<number | null> {
  const [state, windows] = await Promise.all([
    getFocusSessions(),
    browser.windows.getAll(),
  ]);
  const focusedIds = new Set(state.sessions
    .filter((session) => session.status === "active")
    .map((session) => session.runtimeWindowId));
  const candidates = windows.filter((window) =>
    window.id !== undefined && window.id !== excludingWindowId &&
    isRegularWindow(window) && !focusedIds.has(window.id)
  );
  return (candidates.find((window) => window.focused) ?? candidates[0])?.id ?? null;
}

async function restoreTabsOutsideFocus(
  tabs: FocusTabSnapshot[],
  excludingWindowId?: number,
): Promise<void> {
  if (tabs.length === 0) return;
  const target = await regularWindowTarget(excludingWindowId);
  if (target === null) {
    await createWindowFromSnapshots(tabs);
    return;
  }
  for (const tab of tabs) {
    await createTabFromSnapshot(target, tab);
  }
}

function restorableUrl(url: string): string | undefined {
  if (url.startsWith("http://") || url.startsWith("https://")) return url;
  if (url.startsWith(browser.runtime.getURL(""))) return url;
  return undefined;
}

async function createTabFromSnapshot(
  windowId: number,
  snapshot: FocusTabSnapshot,
  { index, preserveUrl = false }: { index?: number; preserveUrl?: boolean } = {},
): Promise<browser.Tabs.Tab> {
  const url = preserveUrl && !isNewTabUrl(snapshot.url) ? snapshot.url : restorableUrl(snapshot.url);
  const options = { windowId, index, active: false, pinned: snapshot.pinned, url };
  // Firefox can create an unloaded tab with its saved title. Chrome can
  // discard a tab once it exists.
  if (url && typeof browser.runtime.getBrowserInfo === "function") {
    const unloaded = await browser.tabs.create({ ...options, discarded: true, title: snapshot.title })
      .catch(() => null);
    if (unloaded) return unloaded;
  }
  const tab = await browser.tabs.create(options).catch((error: unknown) => {
    if (preserveUrl) throw error;
    return browser.tabs.create({ ...options, url: undefined });
  });
  if (url && tab.id !== undefined) await browser.tabs.discard(tab.id).catch(() => undefined);
  return tab;
}

async function restoreNativeWindow(sessionId: string | null): Promise<browser.Windows.Window | undefined> {
  if (!sessionId) return undefined;
  const restored = await browser.sessions.restore(sessionId).catch(() => null);
  const window = restored?.window;
  if (window?.id !== undefined) {
    const tabs = window.tabs ?? await browser.tabs.query({ windowId: window.id });
    await Promise.all(tabs.map(async (tab) => {
      if (!tab.active && !tab.discarded && !tab.audible && tab.id !== undefined) {
        await browser.tabs.discard(tab.id).catch(() => undefined);
      }
    }));
  }
  return window;
}

async function createWindowFromSnapshots(
  snapshots: FocusTabSnapshot[],
): Promise<browser.Windows.Window> {
  const selectedIndex = Math.max(0, snapshots.findIndex((snapshot) => snapshot.active));
  const selected = snapshots[selectedIndex];
  const url = selected && restorableUrl(selected.url);
  const window = await browser.windows.create(url ? { url } : {});
  if (window.id === undefined) return window;
  const initialTab = window.tabs?.[0];
  if (selected?.pinned && initialTab?.id !== undefined) {
    await browser.tabs.update(initialTab.id, { pinned: true });
  }
  for (const [index, snapshot] of snapshots.entries()) {
    if (index !== selectedIndex) await createTabFromSnapshot(window.id, snapshot, { index });
  }
  return browser.windows.get(window.id, { populate: true });
}

async function closeRegularWindows(sessionId: string, focusWindowId: number): Promise<void> {
  const session = (await getFocusSessions()).sessions.find((entry) => entry.id === sessionId);
  if (!session) return;
  const windows = await browser.windows.getAll({ populate: true });
  session.regularWindows = windows.flatMap((window) =>
    isRegularWindow(window) && window.id !== undefined && window.id !== focusWindowId && window.tabs
      ? [{
        originalWindowId: window.id,
        browserSessionId: null,
        tabs: window.tabs.map((tab) => ({ ...snapshotTab(tab), runtimeTabId: null })),
      }]
      : []
  );
  if (session.regularWindows.length === 0) return;
  await persistSession(session);
  for (const window of session.regularWindows) {
    const recent = await recentlyClosedWindows();
    if (!await removeWindow(window.originalWindowId)) {
      const openIds = new Set((await browser.windows.getAll()).map((entry) => entry.id));
      session.regularWindows = session.regularWindows.filter((saved) => !openIds.has(saved.originalWindowId));
      await persistSession(session);
      await finishFocus(session, "pausing");
      return;
    }
    window.browserSessionId = await recentlyClosedWindowId(window.tabs, recent);
    await persistSession(session);
  }
}

async function restoreRegularWindows(session: FocusSession): Promise<boolean> {
  let reopened = false;
  for (const saved of [...session.regularWindows]) {
    const original = await browser.windows.get(saved.originalWindowId, { populate: true })
      .catch(() => null);
    // A worker can stop after saving the snapshot and before closing the original.
    if (!original || original.id === session.runtimeWindowId ||
      !isRegularWindow(original) || !original.tabs ||
      windowFingerprint(original.tabs) !== sessionFingerprint(saved)) {
      const window = await restoreNativeWindow(saved.browserSessionId) ?? await createWindowFromSnapshots(saved.tabs);
      if (window.id === undefined) throw new Error("Could not restore a regular window");
      reopened = true;
    }
    session.regularWindows = session.regularWindows.filter((window) => window !== saved);
    await persistSession(session);
  }
  return reopened;
}

async function removeWindow(windowId: number): Promise<boolean> {
  // Chrome can acknowledge the request before the window closes. Firefox can
  // leave the request pending after a close prompt is canceled.
  let rejected = false;
  void browser.windows.remove(windowId).catch(() => { rejected = true; });
  const deadline = Date.now() + WINDOW_CLOSE_WAIT_MS;
  while (true) {
    const windows = await browser.windows.getAll();
    if (!windows.some((window) => window.id === windowId)) return true;
    if (rejected || Date.now() >= deadline) return false;
    await new Promise<void>((resolve) => setTimeout(resolve, WINDOW_CLOSE_POLL_MS));
  }
}

export async function endFocus(sessionId: string): Promise<void> {
  const state = await getFocusSessions();
  const session = state.sessions.find((candidate) => candidate.id === sessionId);
  if (session?.status === "active") await finishFocus(session, "ending");
}

async function finishFocus(
  session: FocusSession,
  action: NonNullable<FocusClosingAction>,
  alreadyClosed = false,
): Promise<boolean> {
  const windowId = session.runtimeWindowId;
  if (windowId !== null && !alreadyClosed && session.closingAction === null) {
    await syncFocusWindow(windowId);
    session = (await getFocusSessions()).sessions.find((entry) => entry.id === session.id) ?? session;
  }
  session.closingAction = action;
  if (alreadyClosed) {
    session.browserSessionId = await recentlyClosedWindowId(session.tabs);
    session.status = "inactive";
    session.runtimeWindowId = null;
    session.tabs = session.tabs.map((tab) => ({ ...tab, runtimeTabId: null }));
  }
  await persistSession(session);
  await syncFocusBlockRule();
  // Restore first, since closing the last browser window can shut down the worker.
  const reopened = await restoreRegularWindows(session);
  if (session.closingAction === "ending" && session.stashedTabs.length &&
    await regularWindowTarget(windowId ?? undefined) === null) {
    await createWindowFromSnapshots(session.stashedTabs);
    session.stashedTabs = [];
    await persistSession(session);
  }
  let closed = alreadyClosed || windowId === null;
  if (windowId !== null && !alreadyClosed) {
    const recent = await recentlyClosedWindows();
    closed = await removeWindow(windowId);
    session.browserSessionId = closed ? await recentlyClosedWindowId(session.tabs, recent) : null;
  }
  if (session.closingAction === "ending" && session.stashedTabs.length) {
    const excluded = windowId ?? undefined;
    session.status = "inactive";
    session.runtimeWindowId = null;
    await persistSession(session);
    await restoreTabsOutsideFocus(session.stashedTabs, excluded);
    session.stashedTabs = [];
  }
  if (session.closingAction === "deleting") {
    const state = await getFocusSessions();
    await setFocusSessions({ sessions: state.sessions.filter((entry) => entry.id !== session.id) });
  } else {
    await persistSession({
      ...session,
      status: "inactive",
      runtimeWindowId: null,
      tabs: session.tabs.map((tab) => ({ ...tab, runtimeTabId: null })),
      closingAction: null,
      updatedAt: Date.now(),
    });
  }
  await syncFocusBlockRule();
  return reopened && closed;
}

export async function resumeFocus(sessionId: string): Promise<void> {
  const state = await getFocusSessions();
  if (await focusExistingSession(state.sessions)) return;
  const session = state.sessions.find((candidate) => candidate.id === sessionId);
  if (!session || session.status !== "inactive" || session.closingAction !== null) return;
  const window = await restoreNativeWindow(session.browserSessionId) ??
    await createWindowFromSnapshots(session.tabs);
  if (window.id === undefined || !window.tabs) return;
  const tabs = window.tabs.map((tab, index) => snapshotTab(tab, session.tabs[index]));
  for (const [index, tab] of window.tabs.entries()) {
    const saved = session.tabs[index];
    if (tab.id !== undefined && saved?.pinned) {
      await browser.tabs.update(tab.id, { pinned: true });
    }
  }
  const activeIndex = Math.max(0, session.tabs.findIndex((tab) => tab.active));
  const activeId = window.tabs[activeIndex]?.id;
  if (activeId !== undefined) await browser.tabs.update(activeId, { active: true });
  const next: FocusSession = {
    ...session,
    status: "active",
    runtimeWindowId: window.id,
    browserSessionId: null,
    tabs,
    closingAction: null,
    updatedAt: Date.now(),
  };
  await persistSession(next);
  await attachFirefoxWindowValue(window.id, session.id);
  await syncFocusBlockRule();
  await closeRegularWindows(session.id, window.id);
}

export async function deleteFocus(sessionId: string): Promise<void> {
  const state = await getFocusSessions();
  const session = state.sessions.find((candidate) => candidate.id === sessionId);
  if (!session) return;
  if (session.status === "active") {
    await finishFocus(session, "deleting");
    return;
  }
  await setFocusSessions({ sessions: state.sessions.filter((candidate) => candidate.id !== sessionId) });
}

export async function renameFocus(sessionId: string, name: string | null): Promise<void> {
  const state = await getFocusSessions();
  const cleanName = name?.trim() || null;
  await setFocusSessions({
    sessions: state.sessions.map((session) => session.id === sessionId
      ? { ...session, name: cleanName, updatedAt: Date.now() }
      : session),
  });
}

export async function mergeFocus(sourceId: string, destinationId: string): Promise<boolean> {
  if (sourceId === destinationId) return false;
  const { sessions } = await getFocusSessions();
  const source = sessions.find((session) => session.id === sourceId);
  const destinationIndex = sessions.findIndex((session) => session.id === destinationId);
  const destination = sessions[destinationIndex];
  if (!source || !destination || source.closingAction !== null || destination.closingAction !== null) {
    return false;
  }
  if (source.status === "active" && destination.status === "active") return false;

  const live = source.status === "active" ? source : destination;
  const windowId = live.status === "active" ? live.runtimeWindowId : null;
  if (live.status === "active" && windowId === null) return false;

  const tabs = [...destination.tabs, ...source.tabs];
  const selected = tabs.find((tab) => tab.active) ?? tabs[0];
  const merged: FocusSession = {
    ...destination,
    name: focusSessionName(destination, destinationIndex),
    status: live.status,
    runtimeWindowId: windowId,
    // A native closed-window entry only contains the tabs from before the merge.
    browserSessionId: null,
    tabs: tabs.sort((a, b) => Number(b.pinned) - Number(a.pinned))
      .map((tab, index) => ({ ...tab, index, active: tab === selected, runtimeTabId: null })),
    stashedTabs: [...destination.stashedTabs, ...source.stashedTabs],
    regularWindows: live.regularWindows,
    updatedAt: Date.now(),
  };

  const addedTabIds: number[] = [];
  try {
    if (windowId !== null) {
      const saved = live === source ? destination : source;
      const { trackedSites } = await getSettings();
      const currentTabs = await browser.tabs.query({ windowId });
      if (currentTabs.length === 0) return false;
      let tabCount = currentTabs.length;
      let pinnedCount = currentTabs.filter((tab) => tab.pinned).length;
      const priorById = new Map(live.tabs.map((tab) => [tab.runtimeTabId, tab]));
      for (const tab of saved.tabs) {
        const host = hostnameOf(tab.url);
        if (host !== null && isTracked(host, trackedSites)) {
          merged.stashedTabs.push({ ...tab, active: false, runtimeTabId: null });
          continue;
        }
        const index = tab.pinned ? pinnedCount : tabCount;
        const added = await createTabFromSnapshot(windowId, tab, { index, preserveUrl: true });
        if (added.id === undefined) throw new Error("The browser did not return a tab ID");
        addedTabIds.push(added.id);
        priorById.set(added.id, tab);
        tabCount++;
        if (tab.pinned) pinnedCount++;
      }
      const mergedTabs = await browser.tabs.query({ windowId });
      const mergedTabIds = new Set(mergedTabs.map((tab) => tab.id));
      if (mergedTabs.length === 0 || addedTabIds.some((id) => !mergedTabIds.has(id))) {
        throw new Error("Tabs closed while merging focus windows");
      }
      merged.tabs = mergedTabs.sort((a, b) => a.index - b.index)
        .map((tab) => snapshotTab(tab, priorById.get(tab.id ?? null)));
    }
    await setFocusSessions({
      sessions: sessions.filter((session) => session.id !== sourceId)
        .map((session) => session.id === destinationId ? merged : session),
    });
  } catch (error) {
    if (addedTabIds.length > 0) await browser.tabs.remove(addedTabIds).catch(() => undefined);
    throw error;
  }

  if (windowId !== null) {
    if (live === source) await attachFirefoxWindowValue(windowId, destinationId);
    await syncFocusBlockRule();
  }
  return true;
}

export async function openFocusTabOutside(sessionId: string, tabId: string): Promise<void> {
  const state = await getFocusSessions();
  const session = state.sessions.find((candidate) => candidate.id === sessionId);
  const saved = session?.tabs.find((tab) => tab.id === tabId) ??
    session?.stashedTabs.find((tab) => tab.id === tabId);
  if (!session || !saved) return;
  if (session.status === "active" && saved.runtimeTabId !== null) {
    await browser.windows.update(session.runtimeWindowId!, { focused: true }).catch(() => undefined);
    await browser.tabs.update(saved.runtimeTabId, { active: true }).catch(() => undefined);
    return;
  }
  await restoreTabsOutsideFocus([saved], session.runtimeWindowId ?? undefined);
}

export async function syncFocusWindow(windowId: number): Promise<void> {
  const state = await getFocusSessions();
  const session = sessionForWindow(state.sessions, windowId);
  if (!session || session.closingAction !== null) return;
  const tabs = await browser.tabs.query({ windowId }).catch(() => null);
  if (!tabs?.length) return;
  const priorByRuntimeId = new Map(session.tabs.map((tab) => [tab.runtimeTabId, tab]));
  const next = tabs.map((tab) => snapshotTab(tab, priorByRuntimeId.get(tab.id ?? null)));
  await persistSession({ ...session, tabs: next, updatedAt: Date.now() });
}

export async function enforceFocusNavigation(
  tabId: number,
  windowId: number,
  url: string,
): Promise<boolean> {
  const host = hostnameOf(url);
  if (!host) return false;
  const [state, settings] = await Promise.all([getFocusSessions(), getSettings()]);
  const session = sessionForWindow(state.sessions, windowId);
  if (!session || !isTracked(host, settings.trackedSites)) return false;
  const saved = session.tabs.find((tab) => tab.runtimeTabId === tabId);
  if (saved?.lastAllowedUrl && saved.lastAllowedUrl !== url) {
    await browser.tabs.update(tabId, { url: saved.lastAllowedUrl }).catch(() => undefined);
  } else {
    await browser.tabs.remove(tabId).catch(() => undefined);
  }
  return true;
}

export async function handleFocusTabRemoved(
  tabId: number,
  removeInfo: browser.Tabs.OnRemovedRemoveInfoType,
): Promise<void> {
  if (removeInfo.isWindowClosing) return;
  const state = await getFocusSessions();
  const session = sessionForWindow(state.sessions, removeInfo.windowId);
  if (!session || session.closingAction !== null) return;
  await persistSession({
    ...session,
    tabs: session.tabs.filter((tab) => tab.runtimeTabId !== tabId),
    updatedAt: Date.now(),
  });
  await syncFocusBlockRule();
}

export async function handleFocusWindowRemoved(windowId: number): Promise<void> {
  const state = await getFocusSessions();
  const session = sessionForWindow(state.sessions, windowId);
  if (session) await finishFocus(session, session.closingAction ?? "pausing", true);
}

function isNewTabUrl(url: string | undefined): boolean {
  return url === "about:newtab" || url === "about:home" ||
    url === "chrome://newtab/" || url === "chrome://new-tab-page/";
}

function newTabPlaceholderId(window: browser.Windows.Window): number | undefined {
  const tab = window.tabs?.[0];
  if (window.tabs?.length !== 1 || !tab || tab.pinned) return undefined;
  const url = tab.pendingUrl ?? tab.url;
  return url === "about:blank" || isNewTabUrl(url) ? tab.id : undefined;
}

export async function handleFocusWindowCreated(windowId: number): Promise<void> {
  const state = await getFocusSessions();
  if (sessionForWindow(state.sessions, windowId)) return;
  const session = state.sessions.find((entry) => entry.status === "active");
  if (!session) return;
  const window = await browser.windows.get(windowId, { populate: true }).catch(() => null);
  if (!window || !isRegularWindow(window)) return;
  const placeholderId = newTabPlaceholderId(window);
  const reopened = await finishFocus(session, "pausing");
  if (!reopened || placeholderId === undefined) return;
  if (await regularWindowTarget(windowId) === null) return;
  const current = await browser.windows.get(windowId, { populate: true }).catch(() => null);
  if (current && newTabPlaceholderId(current) === placeholderId) {
    await removeWindow(windowId);
  }
}

function windowFingerprint(tabs: browser.Tabs.Tab[]): string {
  return [...tabs].sort((a, b) => a.index - b.index).map(tabUrl).join("\n");
}

function sessionFingerprint(session: Pick<FocusSession, "tabs">): string {
  return [...session.tabs].sort((a, b) => a.index - b.index).map((tab) => tab.url).join("\n");
}

export async function reconcileFocusWindows(trustRuntimeIds = false): Promise<void> {
  const [state, windows] = await Promise.all([
    getFocusSessions(),
    browser.windows.getAll({ populate: true }),
  ]);
  const claimed = new Set<number>();
  const nextSessions: FocusSession[] = [];
  for (const session of state.sessions) {
    if (session.status !== "active") {
      nextSessions.push(session);
      continue;
    }
    let matched = trustRuntimeIds
      ? windows.find((window) => window.id === session.runtimeWindowId && !claimed.has(window.id))
      : undefined;
    if (!matched) {
      const api = sessionsApi();
      if (api.getWindowValue) {
        for (const window of windows) {
          if (window.id === undefined || claimed.has(window.id) || !isRegularWindow(window)) continue;
          const marker = await api.getWindowValue(window.id, WINDOW_SESSION_KEY).catch(() => null);
          if (marker === session.id) {
            matched = window;
            break;
          }
        }
      }
    }
    if (!matched) {
      const candidates = windows.filter((window) =>
        window.id !== undefined && !claimed.has(window.id) && isRegularWindow(window) && window.tabs &&
        windowFingerprint(window.tabs) === sessionFingerprint(session)
      );
      if (candidates.length === 1) matched = candidates[0];
    }
    if (!matched?.tabs || matched.id === undefined) {
      nextSessions.push({
        ...session,
        status: "inactive",
        runtimeWindowId: null,
        tabs: session.tabs.map((tab) => ({ ...tab, runtimeTabId: null })),
        closingAction: session.closingAction ?? "pausing",
      });
      continue;
    }
    claimed.add(matched.id);
    nextSessions.push({
      ...session,
      runtimeWindowId: matched.id,
      tabs: matched.tabs.map((tab, index) => snapshotTab(tab, session.tabs[index])),
    });
    await attachFirefoxWindowValue(matched.id, session.id);
  }
  await setFocusSessions({ sessions: nextSessions });
  for (const session of nextSessions) {
    if (session.closingAction !== null) await finishFocus(session, session.closingAction);
  }
  const { sessions } = await getFocusSessions();
  const active = sessions.filter((session) => session.status === "active");
  const foreground = windows.find((window) => window.focused);
  const keep = active.find((session) => session.runtimeWindowId === foreground?.id) ??
    active.sort((a, b) => b.updatedAt - a.updatedAt)[0];
  for (const session of active) {
    if (session !== keep) await finishFocus(session, "pausing");
  }
  if (keep) {
    const regular = await regularWindowTarget(keep.runtimeWindowId ?? undefined);
    if (regular !== null) await finishFocus(keep, "pausing");
  }
  await syncFocusBlockRule();
}

function recentlyClosedWindows(): Promise<browser.Sessions.Session[]> {
  return browser.sessions.getRecentlyClosed().catch(() => []);
}

async function recentlyClosedWindowId(
  tabs: FocusTabSnapshot[],
  before: browser.Sessions.Session[] = [],
): Promise<string | null> {
  const recent = await recentlyClosedWindows();
  const fingerprint = sessionFingerprint({ tabs });
  const match = recent.find((entry) =>
    entry.window?.sessionId && entry.window.tabs &&
    windowFingerprint(entry.window.tabs) === fingerprint &&
    !before.some((prior) => prior.window?.sessionId === entry.window?.sessionId)
  );
  return match?.window?.sessionId ?? null;
}

export async function stashTrackedFocusTabs(): Promise<void> {
  const [state, settings] = await Promise.all([getFocusSessions(), getSettings()]);
  for (const session of state.sessions) {
    if (session.status !== "active") continue;
    for (const tab of [...session.tabs]) {
      const host = hostnameOf(tab.url);
      if (host !== null && isTracked(host, settings.trackedSites) && tab.runtimeTabId !== null) {
        await stashFocusTab(tab.runtimeTabId);
      }
    }
  }
}

export async function isFocusWindow(windowId: number | undefined): Promise<boolean> {
  if (windowId === undefined) return false;
  const state = await getFocusSessions();
  return sessionForWindow(state.sessions, windowId)?.closingAction === null;
}
