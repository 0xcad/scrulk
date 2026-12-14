import browser from "webextension-polyfill";
import { hostnameOf, isTracked } from "../../shared/domain";
import {
  focusSessionName, focusWindowGroup,
  type FocusClosingAction, type FocusSession, type FocusTabSnapshot, type FocusWindowGroup, type SavedRegularWindow,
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

function focusMembership(sessions: FocusSession[], windowId: number) {
  for (const session of sessions) {
    const group = focusWindowGroup(session, windowId);
    if (group) return { session, group };
  }
  return undefined;
}

function liveWindowIds(session: FocusSession): number[] {
  return session.windows.flatMap(({ runtimeWindowId }) => runtimeWindowId === null ? [] : [runtimeWindowId]);
}

function savedGroup(group: FocusWindowGroup, browserSessionId = group.browserSessionId): FocusWindowGroup {
  return {
    ...group,
    runtimeWindowId: null,
    browserSessionId,
    tabs: group.tabs.map((tab) => ({ ...tab, runtimeTabId: null })),
  };
}

function isRegularWindow(window: browser.Windows.Window): boolean {
  return window.type === "normal" && !window.incognito;
}

async function focusExistingSession(sessions: FocusSession[]): Promise<boolean> {
  const existing = sessions.find((session) => session.status === "active");
  if (!existing) return false;
  const ids = new Set(liveWindowIds(existing));
  const windows = (await browser.windows.getAll()).filter((window) => window.id !== undefined && ids.has(window.id));
  const target = windows.find((window) => window.focused) ?? windows[0];
  if (target?.id !== undefined) {
    await browser.windows.update(target.id, { focused: true }).catch(() => undefined);
  }
  return true;
}

async function persistSession(next: FocusSession): Promise<void> {
  const state = await getFocusSessions();
  await setFocusSessions({
    sessions: state.sessions.map((session) => session.id === next.id ? next : session),
  });
}

async function attachFirefoxWindowValue(windowId: number, groupId: string): Promise<void> {
  const api = sessionsApi();
  if (!api.setWindowValue) return;
  await api.setWindowValue(windowId, WINDOW_SESSION_KEY, groupId).catch(() => undefined);
}

export async function syncFocusBlockRule(): Promise<void> {
  const [state, settings] = await Promise.all([getFocusSessions(), getSettings()]);
  const tabIds = state.sessions
    .filter((session) => session.status === "active" && session.closingAction === null)
    .flatMap((session) => session.windows)
    .filter((group) => group.runtimeWindowId !== null)
    .flatMap((group) => group.tabs)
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
  const regularWindows = await snapshotRegularWindows(windowId);
  const now = Date.now();
  const group = newFocusGroup(windowId, window.tabs);
  const session: FocusSession = {
    id: crypto.randomUUID(),
    name: null,
    status: "active",
    windows: [group],
    stashedTabs: [],
    regularWindows,
    createdAt: now,
    updatedAt: now,
    lastOpenedAt: now,
    closingAction: null,
  };
  await setFocusSessions({ sessions: [...state.sessions, session] });
  await prepareFocusWindow(windowId, group);
  await closeRegularWindows(session.id);
}

function newFocusGroup(windowId: number, tabs: browser.Tabs.Tab[]): FocusWindowGroup {
  return {
    id: crypto.randomUUID(),
    runtimeWindowId: windowId,
    browserSessionId: null,
    tabs: tabs.map((tab) => snapshotTab(tab)),
  };
}

async function prepareFocusWindow(windowId: number, group: FocusWindowGroup): Promise<void> {
  await attachFirefoxWindowValue(windowId, group.id);
  await syncFocusBlockRule();
  const { trackedSites } = await getSettings();
  for (const tab of group.tabs) {
    const host = hostnameOf(tab.url);
    if (tab.runtimeTabId !== null && host !== null && isTracked(host, trackedSites)) {
      await stashFocusTab(tab.runtimeTabId);
    }
  }
}

export async function stashFocusTab(tabId: number): Promise<void> {
  const tab = await browser.tabs.get(tabId).catch(() => null);
  if (!tab || tab.windowId === undefined) return;
  const state = await getFocusSessions();
  const membership = focusMembership(state.sessions, tab.windowId);
  if (!membership || membership.session.closingAction !== null) return;
  const { session, group } = membership;
  const prior = group.tabs.find((entry) => entry.runtimeTabId === tabId);
  const stashed = snapshotTab(tab, prior);
  stashed.runtimeTabId = null;
  stashed.active = false;
  const currentTabs = await browser.tabs.query({ windowId: tab.windowId });
  if (!currentTabs.some((entry) => entry.id !== tabId)) {
    const replacement = await browser.tabs.create({ windowId: tab.windowId, active: true });
    group.tabs.push(snapshotTab(replacement));
  }
  if (!session.stashedTabs.some((entry) => entry.id === stashed.id)) session.stashedTabs.push(stashed);
  session.updatedAt = Date.now();
  await persistSession(session);
  await browser.tabs.remove(tabId).catch(() => undefined);
  await syncFocusWindow(tab.windowId);
  await syncFocusBlockRule();
}

async function regularWindowTarget(): Promise<number | null> {
  const [state, windows] = await Promise.all([
    getFocusSessions(),
    browser.windows.getAll(),
  ]);
  const focusedIds = new Set(state.sessions
    .filter((session) => session.status === "active")
    .flatMap(liveWindowIds));
  const candidates = windows.filter((window) =>
    window.id !== undefined && isRegularWindow(window) && !focusedIds.has(window.id)
  );
  return (candidates.find((window) => window.focused) ?? candidates[0])?.id ?? null;
}

function restorableUrl(url: string): string | undefined {
  if (url.startsWith("http://") || url.startsWith("https://")) return url;
  if (url.startsWith(browser.runtime.getURL(""))) return url;
  return undefined;
}

async function createTabFromSnapshot(
  windowId: number,
  snapshot: FocusTabSnapshot,
  index?: number,
): Promise<browser.Tabs.Tab> {
  const url = restorableUrl(snapshot.url);
  const options = { windowId, index, active: false, pinned: snapshot.pinned, url };
  // Firefox can create an unloaded tab with its saved title. Chrome can
  // discard a tab once it exists.
  if (url && typeof browser.runtime.getBrowserInfo === "function") {
    const unloaded = await browser.tabs.create({ ...options, discarded: true, title: snapshot.title })
      .catch(() => null);
    if (unloaded) return unloaded;
  }
  const tab = await browser.tabs.create(options).catch(() => browser.tabs.create({ ...options, url: undefined }));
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
    return { ...window, tabs };
  }
  return undefined;
}

async function createWindowFromSnapshots(
  snapshots: FocusTabSnapshot[],
): Promise<browser.Windows.Window> {
  const selectedIndex = Math.max(0, snapshots.findIndex((snapshot) => snapshot.active));
  const selected = snapshots[selectedIndex];
  const url = selected && restorableUrl(selected.url);
  const window = await browser.windows.create(url ? { url } : {});
  if (window.id === undefined) return window;
  const windowId = window.id;
  try {
    const initialTab = window.tabs?.[0] ?? (await browser.tabs.query({ windowId }))[0];
    if (selected?.pinned && initialTab?.id !== undefined) {
      await browser.tabs.update(initialTab.id, { pinned: true });
    }
    for (const [index, snapshot] of snapshots.entries()) {
      if (index !== selectedIndex) await createTabFromSnapshot(windowId, snapshot, index);
    }
    return await browser.windows.get(windowId, { populate: true });
  } catch (error) {
    await removeWindow(windowId);
    throw error;
  }
}

async function snapshotRegularWindows(excludingWindowId?: number): Promise<SavedRegularWindow[]> {
  const windows = await browser.windows.getAll({ populate: true });
  return windows.flatMap((window) =>
    isRegularWindow(window) && window.id !== undefined && window.id !== excludingWindowId && window.tabs
      ? [{
        originalWindowId: window.id,
        browserSessionId: null,
        tabs: window.tabs.map((tab) => ({ ...snapshotTab(tab), runtimeTabId: null })),
      }]
      : []
  );
}

async function closeRegularWindows(sessionId: string): Promise<void> {
  const session = (await getFocusSessions()).sessions.find((entry) => entry.id === sessionId);
  if (!session) return;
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

async function restoreRegularWindows(session: FocusSession): Promise<void> {
  for (const saved of [...session.regularWindows]) {
    const original = await browser.windows.get(saved.originalWindowId, { populate: true })
      .catch(() => null);
    // A worker can stop after saving the snapshot and before closing the original.
    if (!original || original.id === undefined || focusWindowGroup(session, original.id) ||
      !isRegularWindow(original) || !original.tabs ||
      windowFingerprint(original.tabs) !== snapshotFingerprint(saved.tabs)) {
      const window = await restoreNativeWindow(saved.browserSessionId) ?? await createWindowFromSnapshots(saved.tabs);
      if (window.id === undefined) throw new Error("Could not restore a regular window");
    }
    session.regularWindows = session.regularWindows.filter((window) => window !== saved);
    await persistSession(session);
  }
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
): Promise<void> {
  if (session.closingAction === null) {
    for (const windowId of liveWindowIds(session)) await syncFocusWindow(windowId);
    session = (await getFocusSessions()).sessions.find((entry) => entry.id === session.id) ?? session;
  }
  session.closingAction = action;
  await persistSession(session);
  await syncFocusBlockRule();
  // Restore first, since closing the last browser window can shut down the worker.
  await restoreRegularWindows(session);
  if (action === "ending") await returnStashedTabs(session);

  let closedAll = true;
  for (const [index, group] of session.windows.entries()) {
    if (group.runtimeWindowId === null) continue;
    const recent = await recentlyClosedWindows();
    const closed = await removeWindow(group.runtimeWindowId);
    closedAll &&= closed;
    session.windows[index] = savedGroup(group, closed ? await recentlyClosedWindowId(group.tabs, recent) : null);
    await persistSession(session);
  }
  if (action === "deleting" && closedAll) {
    const state = await getFocusSessions();
    await setFocusSessions({ sessions: state.sessions.filter((entry) => entry.id !== session.id) });
  } else {
    await persistSession({
      ...session,
      status: "inactive",
      closingAction: null,
      updatedAt: Date.now(),
    });
  }
  await syncFocusBlockRule();
}

async function returnStashedTabs(session: FocusSession): Promise<void> {
  let target = await regularWindowTarget();
  for (const tab of [...session.stashedTabs]) {
    if (target === null) {
      const window = await createWindowFromSnapshots([tab]);
      if (window.id === undefined) throw new Error("Could not open a window for stashed tabs");
      target = window.id;
    } else {
      await createTabFromSnapshot(target, tab);
    }
    session.stashedTabs = session.stashedTabs.filter((entry) => entry.id !== tab.id);
    await persistSession(session);
  }
}

async function reopenFocusGroups(session: FocusSession, groupIds: Set<string>): Promise<boolean> {
  const { trackedSites } = await getSettings();
  let openedAll = true;
  for (const [index, group] of session.windows.entries()) {
    if (!groupIds.has(group.id)) continue;
    const blockedTabs = group.tabs.filter((tab) => {
      const host = hostnameOf(tab.url);
      return host !== null && isTracked(host, trackedSites);
    });
    const blockedIds = new Set(blockedTabs.map((tab) => tab.id));
    const allowed = group.tabs.filter((tab) => !blockedIds.has(tab.id));
    const native = blockedTabs.length === 0 ? await restoreNativeWindow(group.browserSessionId) : undefined;
    const window = native ?? await createWindowFromSnapshots(allowed).catch(() => null);
    if (window?.id === undefined || !window.tabs?.length) {
      // Leave failed groups saved so a later resume can retry them.
      if (window?.id !== undefined) await removeWindow(window.id);
      openedAll = false;
      continue;
    }
    const sortedTabs = [...window.tabs].sort((a, b) => a.index - b.index);
    const tabs = sortedTabs.map((tab, index) => snapshotTab(tab, allowed[index]));
    const opened = { ...group, tabs, runtimeWindowId: window.id, browserSessionId: null };
    session.windows[index] = opened;
    session.stashedTabs.push(...blockedTabs.map((tab) => ({ ...tab, active: false, runtimeTabId: null })));
    await persistSession(session);
    await attachFirefoxWindowValue(window.id, group.id);
    await syncFocusBlockRule();
    for (const [tabIndex, tab] of sortedTabs.entries()) {
      const saved = allowed[tabIndex];
      if (tab.id === undefined || !saved) continue;
      if (saved.pinned !== tab.pinned) await browser.tabs.update(tab.id, { pinned: saved.pinned }).catch(() => undefined);
      if (saved.active && !tab.active) await browser.tabs.update(tab.id, { active: true }).catch(() => undefined);
    }
    const liveTabs = await browser.tabs.query({ windowId: window.id }).catch(() => []);
    if (liveTabs.length) {
      const priorById = new Map(tabs.map((tab) => [tab.runtimeTabId, tab]));
      opened.tabs = liveTabs.map((tab) => snapshotTab(tab, priorById.get(tab.id ?? null)));
      await persistSession(session);
    }
  }
  return openedAll;
}

export async function resumeFocus(sessionId: string): Promise<void> {
  const state = await getFocusSessions();
  if (await focusExistingSession(state.sessions)) return;
  const session = state.sessions.find((candidate) => candidate.id === sessionId);
  if (!session || session.status !== "inactive" || session.closingAction !== null) return;
  const previousLastOpenedAt = session.lastOpenedAt;
  session.regularWindows = await snapshotRegularWindows();
  session.status = "active";
  session.updatedAt = session.lastOpenedAt = Date.now();
  await persistSession(session);
  try {
    const openedAll = await reopenFocusGroups(session, new Set(session.windows.map(({ id }) => id)));
    if (!openedAll) throw new Error("Could not open all focus session windows");
  } finally {
    if (liveWindowIds(session).length > 0) {
      await closeRegularWindows(session.id);
    } else {
      await persistSession({ ...session, status: "inactive", regularWindows: [], lastOpenedAt: previousLastOpenedAt });
    }
  }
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
  const incoming = live === source ? destination : source;
  const merged: FocusSession = {
    ...destination,
    name: focusSessionName(destination, destinationIndex),
    status: live.status,
    windows: [...destination.windows, ...source.windows],
    stashedTabs: [...destination.stashedTabs, ...source.stashedTabs],
    regularWindows: live.regularWindows,
    updatedAt: Date.now(),
    lastOpenedAt: Math.max(source.lastOpenedAt, destination.lastOpenedAt),
  };
  // Commit the groups before opening any windows. A group that fails to open
  // is still available in the merged session.
  await setFocusSessions({
    sessions: sessions.filter((session) => session.id !== sourceId)
      .map((session) => session.id === destinationId ? merged : session),
  });
  if (merged.status === "active") {
    await reopenFocusGroups(merged, new Set(incoming.windows.map(({ id }) => id)));
  }
  return true;
}

export async function openFocusTabOutside(sessionId: string, tabId: string): Promise<void> {
  const state = await getFocusSessions();
  const session = state.sessions.find((candidate) => candidate.id === sessionId);
  if (!session) return;
  const group = session.windows.find((entry) => entry.tabs.some((tab) => tab.id === tabId));
  const saved = group?.tabs.find((tab) => tab.id === tabId) ??
    session.stashedTabs.find((tab) => tab.id === tabId);
  if (!saved) return;
  if (session.status === "active" && group && group.runtimeWindowId !== null && saved.runtimeTabId !== null) {
    await browser.windows.update(group.runtimeWindowId, { focused: true }).catch(() => undefined);
    await browser.tabs.update(saved.runtimeTabId, { active: true }).catch(() => undefined);
    return;
  }
  const target = await regularWindowTarget();
  if (target !== null) {
    await createTabFromSnapshot(target, saved);
    return;
  }
  // Open the requested regular window before pausing, so closing the last
  // focus window cannot shut down the browser. The queued creation event
  // runs after this transition.
  const window = await createWindowFromSnapshots([saved]);
  if (window.id === undefined) throw new Error("Could not open tab outside focus");
  const active = state.sessions.find((entry) => entry.status === "active");
  if (active) await finishFocus(active, "pausing");
}

export async function syncFocusWindow(windowId: number): Promise<void> {
  const state = await getFocusSessions();
  const membership = focusMembership(state.sessions, windowId);
  if (!membership || membership.session.closingAction !== null) return;
  const { session, group } = membership;
  const tabs = await browser.tabs.query({ windowId }).catch(() => null);
  if (!tabs?.length) return;
  const priorByRuntimeId = new Map(group.tabs.map((tab) => [tab.runtimeTabId, tab]));
  group.tabs = tabs.map((tab) => snapshotTab(tab, priorByRuntimeId.get(tab.id ?? null)));
  session.updatedAt = Date.now();
  await persistSession(session);
}

export async function enforceFocusNavigation(
  tabId: number,
  windowId: number,
  url: string,
): Promise<boolean> {
  const host = hostnameOf(url);
  if (!host) return false;
  const [state, settings] = await Promise.all([getFocusSessions(), getSettings()]);
  const membership = focusMembership(state.sessions, windowId);
  if (!membership || membership.session.closingAction !== null || !isTracked(host, settings.trackedSites)) {
    return false;
  }
  const saved = membership.group.tabs.find((tab) => tab.runtimeTabId === tabId);
  if (saved?.lastAllowedUrl && saved.lastAllowedUrl !== url &&
    !isTracked(hostnameOf(saved.lastAllowedUrl) ?? "", settings.trackedSites)) {
    await browser.tabs.update(tabId, { url: saved.lastAllowedUrl }).catch(() => undefined);
  } else if (saved?.lastAllowedUrl === url) {
    await stashFocusTab(tabId);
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
  const membership = focusMembership(state.sessions, removeInfo.windowId);
  if (!membership || membership.session.closingAction !== null) return;
  const { session, group } = membership;
  group.tabs = group.tabs.filter((tab) => tab.runtimeTabId !== tabId);
  session.updatedAt = Date.now();
  await persistSession(session);
  await syncFocusBlockRule();
}

export async function handleFocusWindowRemoved(windowId: number): Promise<void> {
  const state = await getFocusSessions();
  const membership = focusMembership(state.sessions, windowId);
  if (!membership) return;
  const { session, group } = membership;
  const openIds = new Set((await browser.windows.getAll()).map((window) => window.id));
  const otherWindowsOpen = liveWindowIds(session).some((id) => id !== windowId && openIds.has(id));
  if (session.closingAction === null && otherWindowsOpen) {
    session.windows = session.windows.filter((entry) => entry.id !== group.id);
    session.updatedAt = Date.now();
    await persistSession(session);
    await syncFocusBlockRule();
    return;
  }
  // More than one window can disappear before the first removal event is handled.
  // Preserve all remaining snapshots when the session has no live window.
  session.windows = await Promise.all(session.windows.map(async (entry) =>
    entry.runtimeWindowId !== null && !openIds.has(entry.runtimeWindowId)
      ? savedGroup(entry, await recentlyClosedWindowId(entry.tabs))
      : entry
  ));
  await persistSession(session);
  await finishFocus(session, session.closingAction ?? "pausing");
}

export async function handleFocusWindowCreated(windowId: number): Promise<void> {
  const state = await getFocusSessions();
  if (focusMembership(state.sessions, windowId)) return;
  const session = state.sessions.find((entry) => entry.status === "active");
  if (!session || session.closingAction !== null) return;
  const window = await browser.windows.get(windowId, { populate: true }).catch(() => null);
  if (!window || !isRegularWindow(window)) return;
  const group = newFocusGroup(windowId, window.tabs ?? []);
  session.windows.push(group);
  session.updatedAt = Date.now();
  await persistSession(session);
  await prepareFocusWindow(windowId, group);
}

function windowFingerprint(tabs: browser.Tabs.Tab[]): string {
  return [...tabs].sort((a, b) => a.index - b.index).map(tabUrl).join("\n");
}

function snapshotFingerprint(tabs: FocusTabSnapshot[]): string {
  return [...tabs].sort((a, b) => a.index - b.index).map((tab) => tab.url).join("\n");
}

export async function reconcileFocusWindows(trustRuntimeIds = false): Promise<void> {
  const [state, allWindows] = await Promise.all([
    getFocusSessions(),
    browser.windows.getAll({ populate: true }),
  ]);
  const windows = allWindows.flatMap((window) =>
    window.id !== undefined && window.tabs && isRegularWindow(window)
      ? [{ ...window, id: window.id, tabs: window.tabs }]
      : []
  );
  const active = state.sessions.filter((session) => session.status === "active");
  const groups = active.flatMap((session) => session.windows);
  const matches = new Map<string, typeof windows[number]>();
  const claimed = new Set<number>();
  const claim = (groupId: string, window: typeof windows[number]) => {
    matches.set(groupId, window);
    claimed.add(window.id);
  };

  const api = sessionsApi();
  for (const window of windows) {
    const marker = await api.getWindowValue?.(window.id, WINDOW_SESSION_KEY).catch(() => null);
    const group = groups.find((entry) => entry.id === marker) ??
      (trustRuntimeIds ? groups.find((entry) => entry.runtimeWindowId === window.id) : undefined);
    if (group && !matches.has(group.id)) claim(group.id, window);
  }

  // Runtime IDs change across browser restarts. On Chrome, only match a
  // fingerprint when neither side could belong to another focus window.
  const unmatched = groups.filter((group) => !matches.has(group.id) && group.runtimeWindowId !== null);
  for (const group of unmatched) {
    const fingerprint = snapshotFingerprint(group.tabs);
    if (unmatched.some((other) => other !== group && snapshotFingerprint(other.tabs) === fingerprint)) continue;
    const candidates = windows.filter((window) => !claimed.has(window.id) &&
      windowFingerprint(window.tabs) === fingerprint);
    if (candidates.length === 1) claim(group.id, candidates[0]!);
  }

  for (const session of active) {
    session.windows = session.windows.map((group) => {
      const window = matches.get(group.id);
      return window ? {
        ...group,
        runtimeWindowId: window.id,
        browserSessionId: null,
        tabs: window.tabs.map((tab, index) => snapshotTab(tab, group.tabs[index])),
      } : savedGroup(group);
    });
    if (liveWindowIds(session).length === 0) session.closingAction ??= "pausing";
  }
  await setFocusSessions(state);
  for (const [id, window] of matches) await attachFirefoxWindowValue(window.id, id);
  for (const session of state.sessions) {
    if (session.closingAction !== null) await finishFocus(session, session.closingAction);
  }

  const remaining = (await getFocusSessions()).sessions.filter((session) => session.status === "active");
  const foregroundId = windows.find((window) => window.focused)?.id;
  const keep = remaining.find((session) => foregroundId !== undefined && focusWindowGroup(session, foregroundId)) ??
    remaining.sort((a, b) => b.updatedAt - a.updatedAt)[0];
  for (const session of remaining) {
    if (session !== keep) await finishFocus(session, "pausing");
  }
  if (keep && await regularWindowTarget() !== null) await finishFocus(keep, "pausing");
  await stashTrackedFocusTabs();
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
  const fingerprint = snapshotFingerprint(tabs);
  const matches = recent.filter((entry) =>
    entry.window?.sessionId && entry.window.tabs &&
    windowFingerprint(entry.window.tabs) === fingerprint &&
    !before.some((prior) => prior.window?.sessionId === entry.window?.sessionId)
  );
  return matches.length === 1 ? matches[0]?.window?.sessionId ?? null : null;
}

export async function stashTrackedFocusTabs(): Promise<void> {
  const [state, settings] = await Promise.all([getFocusSessions(), getSettings()]);
  for (const session of state.sessions) {
    if (session.status !== "active") continue;
    for (const tab of session.windows.flatMap((group) => group.tabs)) {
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
  return focusMembership(state.sessions, windowId)?.session.closingAction === null;
}
