import browser from "webextension-polyfill";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_FOCUS_SESSIONS,
  type FocusSessionsState,
} from "../../shared/focusSessions";
import {
  endFocus,
  handleFocusTabRemoved,
  handleFocusWindowCreated,
  handleFocusWindowRemoved,
  reconcileFocusWindows,
  resumeFocus,
  startFocus,
} from "./background";

vi.mock("webextension-polyfill", () => ({
  default: {
    declarativeNetRequest: { updateSessionRules: vi.fn() },
    runtime: { getURL: () => "chrome-extension://scrulk/" },
    sessions: { getRecentlyClosed: vi.fn(), restore: vi.fn() },
    tabs: { create: vi.fn(), discard: vi.fn(), query: vi.fn(), remove: vi.fn(), update: vi.fn() },
    windows: { create: vi.fn(), get: vi.fn(), getAll: vi.fn(), remove: vi.fn(), update: vi.fn() },
  },
}));

vi.mock("../../shared/storage", () => ({
  getFocusSessions: () => Promise.resolve(structuredClone(state)),
  getSettings: () => Promise.resolve({ trackedSites: ["tracked.example"] }),
  setFocusSessions: (next: FocusSessionsState) => {
    state = structuredClone(next);
    return Promise.resolve();
  },
}));

let state: FocusSessionsState;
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

beforeEach(() => {
  vi.resetAllMocks();
  state = structuredClone(DEFAULT_FOCUS_SESSIONS);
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
    await startFocus(focus.id);

    closeWindow(focus.id);
    await handleFocusTabRemoved(focus.tabs![0]!.id!, {
      windowId: focus.id, isWindowClosing: true,
    });
    await handleFocusWindowRemoved(focus.id);
    expect(openUrls()).toEqual([["https://regular.example"]]);
    const [saved] = state.sessions;
    expect(saved).toMatchObject({
      status: "inactive",
      tabs: [{ url: "https://focus.example", runtimeTabId: null }],
    });

    await resumeFocus(saved!.id);
    expect(openUrls()).toEqual([["https://focus.example"]]);
    expect(state.sessions[0]?.status).toBe("active");
  });

  it("pauses for a new regular window and discards its unchanged new-tab placeholder after restoration", async () => {
    const focus = addWindow(["https://focus.example", "https://tracked.example"]);
    addWindow(["https://regular.example"]);
    await startFocus(focus.id);

    addTab(focus.id, "about:newtab");
    await handleFocusWindowCreated(focus.id);
    expect(state.sessions[0]?.status).toBe("active");

    const placeholder = addWindow(["about:newtab"]);
    await handleFocusWindowCreated(placeholder.id);
    expect(openUrls()).toEqual([["https://regular.example"]]);
    expect(state.sessions[0]).toMatchObject({
      status: "inactive",
      tabs: [{ url: "https://focus.example" }, { url: "about:newtab" }],
      stashedTabs: [{ url: "https://tracked.example" }],
    });
  });

  it("keeps the incoming window if its initial tab navigates while restoration runs", async () => {
    const focus = addWindow(["https://focus.example"]);
    addWindow(["https://regular.example"]);
    await startFocus(focus.id);

    const incoming = addWindow(["about:newtab"]);
    vi.mocked(browser.sessions.restore).mockImplementationOnce(async () => {
      incoming.tabs![0]!.pendingUrl = "https://incoming.example";
      return { window: addWindow(["https://regular.example"]), lastModified: Date.now() };
    });
    await handleFocusWindowCreated(incoming.id);
    expect(windows.has(incoming.id)).toBe(true);
    expect(state.sessions[0]?.status).toBe("inactive");
  });

  it("keeps the new window when there are no regular windows to restore", async () => {
    const focus = addWindow(["https://focus.example"]);
    await startFocus(focus.id);

    const incoming = addWindow(["about:newtab"]);
    await startFocus(incoming.id);
    expect(state.sessions).toHaveLength(1);
    expect(state.sessions[0]?.runtimeWindowId).toBe(focus.id);

    await handleFocusWindowCreated(incoming.id);
    expect([...windows.keys()]).toEqual([incoming.id]);
    expect(state.sessions[0]?.status).toBe("inactive");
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
          status: "inactive", runtimeWindowId: null, regularWindows: [], closingAction: null,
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
        status: "inactive", runtimeWindowId: null, stashedTabs: [], closingAction: null,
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
