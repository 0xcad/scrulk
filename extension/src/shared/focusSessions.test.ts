import { describe, expect, it } from "vitest";
import { normalizeFocusSessions } from "./focusSessions";

describe("normalizeFocusSessions", () => {
  it("rejects malformed storage", () => {
    expect(normalizeFocusSessions(undefined)).toEqual({ sessions: [] });
    expect(normalizeFocusSessions({ sessions: "nope" })).toEqual({ sessions: [] });
  });

  it("migrates legacy sessions and preserves the marker for a live window", () => {
    const legacy = {
      id: "focus-1",
      name: null,
      status: "inactive",
      runtimeWindowId: null,
      tabs: [{ id: "tab-1", url: "https://example.com", index: 0 }],
      stashedTabs: [],
      createdAt: 1,
      updatedAt: 2,
    };
    const state = normalizeFocusSessions({
      sessions: [legacy, {
        ...legacy, id: "focus-2", status: "active", runtimeWindowId: 7, browserSessionId: "native", lastOpenedAt: 1,
      }],
    });
    expect(state.sessions.map((session) => session.lastOpenedAt)).toEqual([2, 1]);
    expect(state.sessions[0]?.windows).toMatchObject([{ id: "focus-1", browserSessionId: null }]);
    expect(state.sessions[0]?.regularWindows).toEqual([]);
    expect(state.sessions[1]?.windows).toMatchObject([{ id: "focus-2", runtimeWindowId: 7, browserSessionId: "native" }]);
    expect(normalizeFocusSessions(state)).toEqual(state);
    expect(state.sessions[0]?.windows[0]?.tabs[0]).toMatchObject({
      id: "tab-1",
      runtimeTabId: null,
      url: "https://example.com",
      pinned: false,
      lastAllowedUrl: null,
    });
  });
});
