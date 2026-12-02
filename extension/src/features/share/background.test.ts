import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_DAY_STATE } from "../../shared/dayState";
import { getDayState, getShareState, setShareState } from "../../shared/storage";
import { syncSharing, updateSharing } from "./background";
import { DEFAULT_SHARE_STATE, type ShareState } from "./model";

vi.mock("webextension-polyfill", () => ({
  default: { alarms: { clear: vi.fn(), create: vi.fn(), get: vi.fn() } },
}));
vi.mock("../../shared/storage", () => ({
  getDayState: vi.fn(),
  getSettings: vi.fn(),
  getShareState: vi.fn(),
  setShareState: vi.fn(),
}));

vi.mock("./consent", () => ({ hasShareConsent: async () => true }));
vi.mock("../../shared/history", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../shared/history")>(),
  getDaysBetween: async () => [],
}));

afterEach(() => vi.unstubAllGlobals());

describe("changing sharing servers", () => {
  it("can abandon an unreachable unpublish while keeping the local widget preferences", async () => {
    let state: ShareState = {
      ...DEFAULT_SHARE_STATE,
      serverUrl: "https://old.example",
      days: 30,
      css: ".scroll-unlock-widget { color: purple; }",
      pendingUnpublish: true,
      retryAt: Date.now() + 60_000,
      credentials: { ownerId: "owner", publicId: "public", publicSeed: "seed", token: "private" },
    };
    vi.mocked(getShareState).mockImplementation(async () => state);
    vi.mocked(setShareState).mockImplementation(async (next) => { state = next; });
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);

    const changeServer = () => updateSharing({ action: "preferences", patch: { serverUrl: "https://new.example" } });
    await expect(changeServer()).rejects.toThrow("finish unpublishing");
    await updateSharing({ action: "stop-unpublishing" });
    await syncSharing();
    await changeServer();
    await syncSharing();

    expect(state).toMatchObject({
      serverUrl: "https://new.example",
      days: 30,
      css: ".scroll-unlock-widget { color: purple; }",
      enabled: false,
      pendingUnpublish: false,
      retryAt: null,
      credentials: null,
    });
    expect(fetch).not.toHaveBeenCalled();
  });
});


describe("turning off sharing", () => {
  it("remembers a successful publish that finishes while unpublishing is pending", async () => {
    let state: ShareState = {
      ...DEFAULT_SHARE_STATE,
      enabled: true,
      pendingPublish: true,
      serverUrl: "https://share.example",
      credentials: { ownerId: "owner", publicId: "public", publicSeed: "seed", token: "private" },
    };
    vi.mocked(getDayState).mockResolvedValue({
      ...DEFAULT_DAY_STATE,
      wakeDayStart: new Date(2026, 11, 1, 7).getTime(),
    });
    vi.mocked(getShareState).mockImplementation(async () => state);
    vi.mocked(setShareState).mockImplementation(async (next) => { state = next; });
    const fetch = vi.fn<() => Promise<Response>>();
    let finishPublish!: (response: Response) => void;
    fetch.mockReturnValueOnce(new Promise((resolve) => { finishPublish = resolve; }));
    vi.stubGlobal("fetch", fetch);

    const publish = syncSharing();
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    await updateSharing({ action: "enabled", enabled: false });
    expect(state.lastPublishedDay).toBeNull();

    finishPublish(new Response(null, { status: 204 }));
    await publish;

    expect(state).toMatchObject({
      enabled: false,
      pendingPublish: false,
      pendingUnpublish: true,
      lastPublishedDay: "2026-12-01",
    });
  });
});
