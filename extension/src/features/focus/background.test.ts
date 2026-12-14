import browser from "webextension-polyfill";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_FOCUS_SESSIONS,
  focusWindowGroup,
  type FocusSession,
  type FocusSessionsState,
} from "../../shared/focusSessions";
import {
  endFocus,
  enforceFocusNavigation,
  isFocusWindow,
  openFocusTabOutside,
  stashFocusTab,
  handleFocusTabRemoved,
  handleFocusWindowCreated,
  handleFocusWindowRemoved,
  mergeFocus,
  reconcileFocusWindows,
  renameFocus,
  resumeFocus,
  startFocus,
} from "./background";

vi.mock("webextension-polyfill", () => ({
  default: {
    declarativeNetRequest: { updateSessionRules: vi.fn() },
    runtime: { getURL: () => "chrome-extension://scrulk/" },
    sessions: { getRecentlyClosed: vi.fn(), restore: vi.fn() },
    tabs: { create: vi.fn(), discard: vi.fn(), get: vi.fn(), query: vi.fn(), remove: vi.fn(), update: vi.fn() },
    windows: { create: vi.fn(), get: vi.fn(), getAll: vi.fn(), remove: vi.fn(), update: vi.fn() },
  },
}));

vi.mock("../../shared/storage", () => ({
  getFocusSessions: () => Promise.resolve(structuredClone(state)),
  getSettings: () => Promise.resolve({ trackedSites }),
  setFocusSessions: (next: FocusSessionsState) => {
    state = structuredClone(next);
    return Promise.resolve();
  },
}));

let state: FocusSessionsState;
let trackedSites: string[];
let windows: Map<number, browser.Windows.Window>;
let recentlyClosed: browser.Sessions.Session[];
let nextWindowId: number;
let nextTabId: number;

function addWindow(urls: string[], incognito = false): browser.Windows.Window & { id: number } {
  const id = nextWindowId++;
  const window: browser.Windows.Window & { id: number } = {
    id,
    incognito,
    type: "normal",
    focused: false,
    alwaysOnTop: false,
    tabs: [],
  };
  windows.set(id, window);
  for (const url of urls) addTab(id, url);
  return window;
}

function addTab(windowId: number, url: string): browser.Tabs.Tab {
  const window = windows.get(windowId)!;
  const tab: browser.Tabs.Tab = {
    id: nextTabId++,
    windowId,
    url,
    index: window.tabs!.length,
    active: window.tabs!.length === 0,
    pinned: false,
    highlighted: false,
    incognito: window.incognito,
  };
  window.tabs!.push(tab);
  return tab;
}

function closeWindow(id: number): void {
  const window = windows.get(id);
  if (!window) throw new Error("Unknown window");
  windows.delete(id);
  recentlyClosed.unshift({
    lastModified: Date.now(),
    window: { ...structuredClone(window), sessionId: `closed-${id}` },
  });
}

function openUrls(): Array<Array<string | undefined>> {
  return [...windows.values()].map((window) => window.tabs!.map((tab) => tab.url));
}

async function saveFocus(window: browser.Windows.Window & { id: number }, name?: string): Promise<FocusSession> {
  await startFocus(window.id);
  const session = state.sessions.find((entry) => focusWindowGroup(entry, window.id))!;
  if (name) await renameFocus(session.id, name);
  closeWindow(window.id);
  await handleFocusWindowRemoved(window.id);
  return state.sessions.find((entry) => entry.id === session.id)!;
}

beforeEach(() => {
  vi.resetAllMocks();
  state = structuredClone(DEFAULT_FOCUS_SESSIONS);
  trackedSites = ["tracked.example"];
  windows = new Map();
  recentlyClosed = [];
  nextWindowId = 1;
  nextTabId = 1;

  vi.mocked(browser.windows.getAll).mockImplementation(async () => [...windows.values()]);
  vi.mocked(browser.windows.get).mockImplementation(async (id) => {
    const window = windows.get(id);
    if (!window) throw new Error("Unknown window");
    return window;
  });
  vi.mocked(browser.windows.create).mockImplementation(async (options) => {
    const url = options?.url ?? "about:newtab";
    return addWindow(Array.isArray(url) ? url : [url]);
  });
  vi.mocked(browser.windows.update).mockImplementation(async (id, update) => {
    const window = windows.get(id)!;
    window.focused = update.focused ?? window.focused;
    return window;
  });
  vi.mocked(browser.windows.remove).mockImplementation(async (id) => closeWindow(id));
  vi.mocked(browser.tabs.create).mockImplementation(async (options) => {
    const tab = addTab(options.windowId!, options.url ?? "about:newtab");
    tab.pinned = options.pinned ?? false;
    tab.discarded = options.discarded ?? false;
    const tabs = windows.get(options.windowId!)!.tabs!;
    if (options.index !== undefined) {
      tabs.pop();
      tabs.splice(options.index, 0, tab);
      tabs.forEach((entry, index) => { entry.index = index; });
    }
    return tab;
  });
  vi.mocked(browser.tabs.discard).mockImplementation(async (id) => {
    const tab = [...windows.values()].flatMap((window) => window.tabs!).find((entry) => entry.id === id)!;
    tab.discarded = true;
  });
  vi.mocked(browser.tabs.get).mockImplementation(async (id) => {
    const tab = [...windows.values()].flatMap((window) => window.tabs!).find((entry) => entry.id === id);
    if (!tab) throw new Error("Unknown tab");
    return tab;
  });
  vi.mocked(browser.tabs.query).mockImplementation(async ({ windowId }) =>
    windows.get(windowId!)?.tabs ?? []
  );
  vi.mocked(browser.tabs.remove).mockImplementation(async (ids) => {
    const removed = new Set(Array.isArray(ids) ? ids : [ids]);
    for (const window of windows.values()) {
      window.tabs = window.tabs!.filter((tab) => !removed.has(tab.id!));
    }
  });
  vi.mocked(browser.tabs.update).mockImplementation(async (
    id: number | browser.Tabs.UpdateUpdatePropertiesType | undefined,
    update?: browser.Tabs.UpdateUpdatePropertiesType,
  ) => {
    const window = [...windows.values()].find((entry) => entry.tabs!.some((tab) => tab.id === id));
    const tab = window!.tabs!.find((entry) => entry.id === id)!;
    if (update?.active) {
      for (const entry of window!.tabs!) entry.active = entry.id === id;
    }
    return Object.assign(tab, update);
  });
  vi.mocked(browser.sessions.getRecentlyClosed).mockImplementation(async () => [...recentlyClosed]);
  vi.mocked(browser.sessions.restore).mockImplementation(async (id) => {
    const index = recentlyClosed.findIndex((entry) => entry.window?.sessionId === id);
    if (index < 0) throw new Error("Unknown session");
    const [entry] = recentlyClosed.splice(index, 1);
    const restored = addWindow(entry!.window!.tabs!.map((tab) => tab.url!));
    return { ...entry!, window: restored };
  });
});

afterEach(() => vi.restoreAllMocks());

describe("merging focus sessions", () => {
  it("keeps the destination label and resumes both sets of saved tabs", async () => {
    const sourceWindow = addWindow(["https://source.example", "https://tracked.example/source"]);
    sourceWindow.tabs![0]!.pinned = true;
    vi.spyOn(Date, "now").mockReturnValue(2_000);
    const source = await saveFocus(sourceWindow, "Source");
    vi.mocked(Date.now).mockReturnValue(1_000);
    const destination = await saveFocus(addWindow([
      "https://destination.example", "https://tracked.example/destination",
    ]));
    expect(destination.windows[0]?.browserSessionId).not.toBeNull();

    vi.mocked(Date.now).mockReturnValue(3_000);
    await expect(mergeFocus(source.id, destination.id)).resolves.toBe(true);
    expect(state.sessions).toEqual([expect.objectContaining({
      id: destination.id,
      name: "Focus session 2",
      status: "inactive",
      lastOpenedAt: 2_000,
      windows: [...destination.windows, ...source.windows],
      stashedTabs: [...destination.stashedTabs, ...source.stashedTabs],
    })]);
    expect(openUrls()).toEqual([]);

    await resumeFocus(destination.id);
    expect(openUrls()).toEqual([["https://destination.example"], ["https://source.example"]]);
    expect(state.sessions[0]?.windows.map((group) => group.tabs[0]?.pinned)).toEqual([false, true]);
  });

  it.each(["source", "destination"] as const)(
    "keeps the live window when the %s is open",
    async (activeSide) => {
      const saved = await saveFocus(addWindow([
        "https://saved.example", "https://newly-tracked.example", "https://tracked.example",
      ]), "Saved");
      const focus = addWindow(["https://live.example"]);
      const regular = addWindow(["https://regular.example"]);
      await startFocus(focus.id);
      const live = state.sessions.find((entry) => focusWindowGroup(entry, focus.id))!;
      await renameFocus(live.id, "Live");
      trackedSites.push("newly-tracked.example");
      const [source, destination] = activeSide === "source" ? [live, saved] : [saved, live];
      const liveTabId = focus.tabs![0]!.id;

      await expect(mergeFocus(source.id, destination.id)).resolves.toBe(true);
      expect(openUrls()).toEqual([["https://live.example"], ["https://saved.example"]]);
      expect(state.sessions).toEqual([expect.objectContaining({
        id: destination.id,
        name: activeSide === "source" ? "Saved" : "Live",
        status: "active",
        windows: expect.arrayContaining([
          expect.objectContaining({ runtimeWindowId: focus.id, tabs: [
            expect.objectContaining({ id: live.windows[0]!.tabs[0]!.id, runtimeTabId: liveTabId, active: true }),
          ] }),
          expect.objectContaining({ tabs: [
            expect.objectContaining({ id: saved.windows[0]!.tabs[0]!.id, active: true }),
          ] }),
        ]),
        stashedTabs: [
          expect.objectContaining({ url: "https://tracked.example" }),
          expect.objectContaining({ url: "https://newly-tracked.example", runtimeTabId: null }),
        ],
        regularWindows: [expect.objectContaining({ originalWindowId: regular.id })],
      })]);
      expect(browser.declarativeNetRequest.updateSessionRules).toHaveBeenLastCalledWith(
        expect.objectContaining({ addRules: [expect.objectContaining({
          condition: expect.objectContaining({ tabIds: expect.arrayContaining([...windows.values()].flatMap((window) => window.tabs!.map((tab) => tab.id))) }),
        })] }),
      );

      await endFocus(destination.id);
      expect(openUrls()).toEqual([["https://regular.example", "https://tracked.example", "https://newly-tracked.example"]]);
      expect(state.sessions[0]).toMatchObject({ id: destination.id, status: "inactive" });
      expect(state.sessions[0]?.windows).toHaveLength(2);
    },
  );

  it("keeps a merged window saved if the browser cannot open it", async () => {
    const saved = await saveFocus(addWindow(["https://first.example", "https://second.example"]));
    const focus = addWindow(["https://live.example"]);
    await startFocus(focus.id);
    const live = state.sessions.find((entry) => focusWindowGroup(entry, focus.id))!;
    vi.mocked(browser.sessions.restore).mockRejectedValueOnce(new Error("No native window"));
    vi.mocked(browser.tabs.create)
      .mockRejectedValueOnce(new Error("Could not open tab"))
      .mockRejectedValueOnce(new Error("Could not open fallback tab"));

    await expect(mergeFocus(saved.id, live.id)).resolves.toBe(true);
    expect(state.sessions).toHaveLength(1);
    expect(state.sessions[0]?.windows[1]).toEqual(saved.windows[0]);
    expect(openUrls()).toEqual([["https://live.example"]]);

    await endFocus(live.id);
    await resumeFocus(live.id);
    expect(openUrls()).toEqual([["https://live.example"], ["https://first.example", "https://second.example"]]);
  });

});

describe("focus window lifecycle", () => {
  it("closes other regular windows, restores them on End, and leaves private windows alone", async () => {
    const focus = addWindow(["https://focus.example", "https://tracked.example"]);
    const first = addWindow(["https://first.example"]);
    const second = addWindow(["https://second.example"]);
    const privateWindow = addWindow(["https://private.example"], true);

    await startFocus(focus.id);
    expect([...windows.keys()]).toEqual([focus.id, privateWindow.id]);
    const [session] = state.sessions;
    expect(session!.regularWindows.map((window) => window.originalWindowId)).toEqual([first.id, second.id]);

    await endFocus(session!.id);
    expect(openUrls()).toEqual([
      ["https://private.example"],
      ["https://first.example", "https://tracked.example"],
      ["https://second.example"],
    ]);
    expect(state.sessions[0]).toMatchObject({
      status: "inactive", regularWindows: [], stashedTabs: [], closingAction: null,
    });
  });

  it("keeps a single-tab focus session saved when its window is closed", async () => {
    const focus = addWindow(["https://focus.example"]);
    addWindow(["https://regular.example"]);
    vi.spyOn(Date, "now").mockReturnValue(1_000);
    await startFocus(focus.id);
    const [session] = state.sessions;
    expect(session?.lastOpenedAt).toBe(1_000);
    vi.mocked(Date.now).mockReturnValue(2_000);
    await renameFocus(session!.id, "Reading");
    expect(state.sessions[0]).toMatchObject({ lastOpenedAt: 1_000, updatedAt: 2_000 });

    vi.mocked(Date.now).mockReturnValue(3_000);
    closeWindow(focus.id);
    await handleFocusTabRemoved(focus.tabs![0]!.id!, {
      windowId: focus.id, isWindowClosing: true,
    });
    await handleFocusWindowRemoved(focus.id);
    expect(openUrls()).toEqual([["https://regular.example"]]);
    const [saved] = state.sessions;
    expect(saved).toMatchObject({
      status: "inactive",
      lastOpenedAt: 1_000,
      windows: [{ tabs: [{ url: "https://focus.example", runtimeTabId: null }] }],
    });

    vi.mocked(Date.now).mockReturnValue(4_000);
    await resumeFocus(saved!.id);
    expect(openUrls()).toEqual([["https://focus.example"]]);
    expect(state.sessions[0]).toMatchObject({ status: "active", lastOpenedAt: 4_000 });
  });

  it("admits new regular windows to the same session and applies focus behavior to all of them", async () => {
    const saved = await saveFocus(addWindow(["https://saved.example"]));
    const focus = addWindow(["https://focus.example"]);
    const regular = addWindow(["https://regular.example"]);
    await startFocus(focus.id);
    const [originalGroup] = state.sessions[1]!.windows;
    const incoming = addWindow(["https://incoming.example", "https://tracked.example"]);
    const privateWindow = addWindow(["https://private.example"], true);
    await handleFocusWindowCreated(incoming.id);
    await handleFocusWindowCreated(privateWindow.id);
    await handleFocusWindowCreated(incoming.id);

    const session = state.sessions[1]!;
    expect(session.status).toBe("active");
    expect(session.windows.map((group) => group.runtimeWindowId)).toEqual([focus.id, incoming.id]);
    expect(session.windows[0]).toEqual(originalGroup);
    expect(session.stashedTabs.map((tab) => tab.url)).toEqual(["https://tracked.example"]);
    expect(openUrls()).toEqual([["https://focus.example"], ["https://incoming.example"], ["https://private.example"]]);
    expect(windows.has(regular.id)).toBe(false);
    expect(await isFocusWindow(incoming.id)).toBe(true);
    expect(await isFocusWindow(privateWindow.id)).toBe(false);
    expect(browser.declarativeNetRequest.updateSessionRules).toHaveBeenLastCalledWith(
      expect.objectContaining({ addRules: [expect.objectContaining({
        condition: expect.objectContaining({ tabIds: [focus.tabs![0]!.id, incoming.tabs![0]!.id] }),
      })] }),
    );

    const [secondTab] = session.windows[1]!.tabs;
    await openFocusTabOutside(session.id, secondTab!.id);
    expect(browser.windows.update).toHaveBeenLastCalledWith(incoming.id, { focused: true });
    await resumeFocus(saved.id);
    await startFocus(incoming.id);
    expect(state.sessions.filter((entry) => entry.status === "active").map((entry) => entry.id)).toEqual([session.id]);
    expect(state.sessions[0]?.status).toBe("inactive");
    await expect(enforceFocusNavigation(secondTab!.runtimeTabId!, incoming.id, "https://tracked.example")).resolves.toBe(true);
    expect(browser.tabs.update).toHaveBeenLastCalledWith(secondTab!.runtimeTabId, { url: "https://incoming.example" });
    await stashFocusTab(secondTab!.runtimeTabId!);
    expect(windows.get(focus.id)?.tabs?.[0]?.url).toBe("https://focus.example");
    expect(windows.get(incoming.id)?.tabs?.[0]?.url).toBe("about:newtab");

    const active = state.sessions[1]!;
    await endFocus(active.id);
    expect(openUrls()).toEqual([["https://private.example"], ["https://regular.example", "https://tracked.example", "https://incoming.example"]]);
    expect(state.sessions[1]?.windows.map((group) => group.runtimeWindowId)).toEqual([null, null]);
    await resumeFocus(active.id);
    expect(openUrls()).toEqual([["https://private.example"], ["https://focus.example"], ["about:newtab"]]);
  });

  it("removes a closed member group, then pauses and restores regular windows when the last member closes", async () => {
    const focus = addWindow(["https://focus.example"]);
    addWindow(["https://regular.example"]);
    await startFocus(focus.id);
    const incoming = addWindow(["https://incoming.example"]);
    await handleFocusWindowCreated(incoming.id);

    closeWindow(focus.id);
    await handleFocusWindowRemoved(focus.id);
    expect(openUrls()).toEqual([["https://incoming.example"]]);
    expect(state.sessions[0]).toMatchObject({ status: "active", windows: [{ runtimeWindowId: incoming.id }] });

    closeWindow(incoming.id);
    await handleFocusWindowRemoved(incoming.id);
    expect(openUrls()).toEqual([["https://regular.example"]]);
    expect(state.sessions[0]).toMatchObject({
      status: "inactive", windows: [{ runtimeWindowId: null, tabs: [{ url: "https://incoming.example" }] }],
    });
  });

  it("pauses when an outside tab needs its own regular window", async () => {
    const focus = addWindow(["https://focus.example", "https://tracked.example"]);
    await startFocus(focus.id);
    const session = state.sessions[0]!;
    await openFocusTabOutside(session.id, session.stashedTabs[0]!.id);
    const [outsideId] = windows.keys();
    await handleFocusWindowCreated(outsideId!);
    expect(openUrls()).toEqual([["https://tracked.example"]]);
    expect(await isFocusWindow(outsideId)).toBe(false);
    expect(state.sessions[0]?.status).toBe("inactive");
  });

  it("preserves all remaining groups when both windows close before the events are handled", async () => {
    const first = addWindow(["https://first.example"]);
    addWindow(["https://regular.example"]);
    await startFocus(first.id);
    const second = addWindow(["https://second.example"]);
    await handleFocusWindowCreated(second.id);

    closeWindow(first.id);
    closeWindow(second.id);
    await handleFocusWindowRemoved(first.id);
    await handleFocusWindowRemoved(second.id);
    expect(openUrls()).toEqual([["https://regular.example"]]);
    const [session] = state.sessions;
    expect(session).toMatchObject({ status: "inactive", windows: [
      { runtimeWindowId: null, tabs: [{ url: "https://first.example" }] },
      { runtimeWindowId: null, tabs: [{ url: "https://second.example" }] },
    ] });
  });

  it("reconnects multiple groups with new runtime IDs and saves unmatched snapshots on restart", async () => {
    const first = addWindow(["https://first.example"]);
    await startFocus(first.id);
    const second = addWindow(["https://second.example"]);
    const third = addWindow(["https://third.example"]);
    await handleFocusWindowCreated(second.id);
    await handleFocusWindowCreated(third.id);
    const [session] = state.sessions;

    windows.clear();
    const restoredSecond = addWindow(["https://second.example"]);
    const restoredFirst = addWindow(["https://first.example"]);
    await reconcileFocusWindows();
    expect(state.sessions[0]).toMatchObject({ id: session!.id, status: "active", windows: [
      { id: session!.windows[0]!.id, runtimeWindowId: restoredFirst.id },
      { id: session!.windows[1]!.id, runtimeWindowId: restoredSecond.id },
      { id: session!.windows[2]!.id, runtimeWindowId: null, tabs: [{ url: "https://third.example" }] },
    ] });
  });

  it("does not guess which group owns a browser window when unmarked snapshots match", async () => {
    const first = addWindow(["about:newtab"]);
    await startFocus(first.id);
    const second = addWindow(["about:newtab"]);
    await handleFocusWindowCreated(second.id);

    windows.clear();
    const normal = addWindow(["about:newtab"]);
    await reconcileFocusWindows();
    expect(await isFocusWindow(normal.id)).toBe(false);
    expect(state.sessions[0]).toMatchObject({
      status: "inactive", windows: [{ runtimeWindowId: null }, { runtimeWindowId: null }],
    });
  });

  it("preserves a group whose resume fails and retries it on the next resume", async () => {
    const first = addWindow(["https://first.example"]);
    await startFocus(first.id);
    const second = addWindow(["https://second.example"]);
    await handleFocusWindowCreated(second.id);
    const sessionId = state.sessions[0]!.id;
    await endFocus(sessionId);
    addWindow(["https://regular.example"]);

    recentlyClosed = [];
    vi.mocked(browser.windows.create)
      .mockImplementationOnce(async () => addWindow(["https://first.example"]))
      .mockRejectedValueOnce(new Error("Cannot reopen window"));
    await expect(resumeFocus(sessionId)).rejects.toThrow("Could not open all focus session windows");
    expect(openUrls()).toEqual([["https://first.example"]]);
    expect(state.sessions[0]).toMatchObject({ status: "active", windows: [
      { tabs: [{ url: "https://first.example" }] },
      { runtimeWindowId: null, tabs: [{ url: "https://second.example" }] },
    ] });
    await endFocus(sessionId);
    expect(openUrls()).toEqual([["https://regular.example"]]);
    await resumeFocus(sessionId);
    expect(openUrls()).toEqual([["https://first.example"], ["https://second.example"]]);
  });

  it("keeps the original regular window if closing it fails", async () => {
    const focus = addWindow(["https://focus.example"]);
    const regular = addWindow(["https://regular.example"]);
    vi.mocked(browser.windows.remove).mockRejectedValueOnce(new Error("Window could not close"));

    await startFocus(focus.id);
    expect([...windows.keys()]).toEqual([regular.id]);
    expect(state.sessions[0]).toMatchObject({ status: "inactive", regularWindows: [] });
    expect(browser.windows.create).not.toHaveBeenCalled();
  });

  it.each(["acknowledged", "pending"])(
    "rolls back focus when a regular window stays open and its close request is %s",
    async (outcome) => {
      vi.useFakeTimers();
      try {
        const focus = addWindow(["https://focus.example"]);
        const closed = addWindow(["https://closed.example"]);
        const kept = addWindow(["https://kept.example"]);
        vi.mocked(browser.windows.remove)
          .mockImplementationOnce(async (id) => closeWindow(id))
          .mockImplementationOnce(() => outcome === "acknowledged"
            ? Promise.resolve()
            : new Promise<void>(() => {}));

        const start = startFocus(focus.id);
        await vi.advanceTimersByTimeAsync(1_100);
        await start;

        expect(windows.has(kept.id)).toBe(true);
        expect(windows.has(closed.id)).toBe(false);
        expect(openUrls()).toEqual([["https://kept.example"], ["https://closed.example"]]);
        expect(state.sessions[0]).toMatchObject({
          status: "inactive", windows: [{ runtimeWindowId: null }], regularWindows: [], closingAction: null,
        });
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("ends a previously interrupted pause even when the focus window stays open", async () => {
    vi.useFakeTimers();
    try {
      const focus = addWindow(["https://focus.example", "https://tracked.example"]);
      addWindow(["https://regular.example"]);
      await startFocus(focus.id);
      const [session] = state.sessions;
      session!.closingAction = "pausing";
      vi.mocked(browser.windows.remove).mockImplementationOnce(() => new Promise<void>(() => {}));

      const end = endFocus(session!.id);
      await vi.advanceTimersByTimeAsync(1_100);
      await end;

      expect(openUrls()).toEqual([
        ["https://focus.example"], ["https://regular.example", "https://tracked.example"],
      ]);
      expect(state.sessions[0]).toMatchObject({
        status: "inactive", windows: [{ runtimeWindowId: null }], stashedTabs: [], closingAction: null,
      });
      expect(browser.declarativeNetRequest.updateSessionRules).toHaveBeenLastCalledWith(
        expect.objectContaining({ addRules: [] }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("creates stashed Firefox tabs unloaded when ending focus", async () => {
    Object.assign(browser.runtime, { getBrowserInfo: vi.fn() });
    try {
      const focus = addWindow(["https://focus.example", "https://tracked.example"]);
      addWindow(["https://regular.example"]);
      await startFocus(focus.id);
      await endFocus(state.sessions[0]!.id);
      expect(browser.tabs.create).toHaveBeenCalledWith(expect.objectContaining({
        url: "https://tracked.example", active: false, discarded: true,
      }));
    } finally {
      Reflect.deleteProperty(browser.runtime, "getBrowserInfo");
    }
  });

  it("retries only the remaining stashed tabs when ending a session was interrupted", async () => {
    const first = addWindow(["https://first.example", "https://tracked.example/first"]);
    addWindow(["https://regular.example"]);
    await startFocus(first.id);
    const second = addWindow(["https://second.example", "https://tracked.example/second"]);
    await handleFocusWindowCreated(second.id);
    const sessionId = state.sessions[0]!.id;
    const createTab = vi.mocked(browser.tabs.create).getMockImplementation()!;
    vi.mocked(browser.tabs.create)
      .mockImplementationOnce(createTab)
      .mockRejectedValueOnce(new Error("Could not return tab"))
      .mockRejectedValueOnce(new Error("Could not open fallback tab"));

    await expect(endFocus(sessionId)).rejects.toThrow();
    expect(state.sessions[0]).toMatchObject({
      status: "active", closingAction: "ending", stashedTabs: [{ url: "https://tracked.example/second" }],
    });
    await endFocus(sessionId);
    expect(openUrls()).toEqual([["https://regular.example", "https://tracked.example/first", "https://tracked.example/second"]]);
    expect(state.sessions[0]).toMatchObject({ status: "inactive", closingAction: null, stashedTabs: [] });
  });

  it("restores snapshots after browser restart when native closed-window entries are gone", async () => {
    const focus = addWindow(["https://focus.example"]);
    const regular = addWindow(["https://first.example", "https://second.example"]);
    regular.tabs![0]!.pinned = true;
    regular.tabs![0]!.active = false;
    regular.tabs![1]!.active = true;
    await startFocus(focus.id);

    windows.clear();
    recentlyClosed = [];
    await reconcileFocusWindows();
    const [restored] = windows.values();
    expect(restored?.tabs).toMatchObject([
      { url: "https://first.example", pinned: true, active: false, discarded: true },
      { url: "https://second.example", active: true },
    ]);
    expect(state.sessions[0]).toMatchObject({ status: "inactive", regularWindows: [] });
  });
});
