import { describe, expect, it, vi } from "vitest";
import { makeSnapshot, widgetEntries, widgetOptions } from "@scrulk/widget";
import { getDaysBetween } from "../../shared/history";
import { readSnapshot, shareServerOrigin, sharingDay, widgetEmbed } from "./model";

vi.mock("../../shared/history", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../shared/history")>(),
  getDaysBetween: vi.fn(),
}));

describe("share snapshots", () => {
  it("starts at the wake-day boundary and distinguishes zero usage from missing history", async () => {
    const today = sharingDay(new Date(2026, 11, 2, 5).getTime(), "07:00");
    expect(today).toBe("2026-12-01");
    vi.mocked(getDaysBetween).mockResolvedValue([{
      date: "2026-11-30", totalMs: 900_000, allSitesMs: 3_600_000, notes: "private", createdAt: 0, updatedAt: 0,
    }]);

    const snapshot = await readSnapshot(today, { days: 7, zeroDays: ["2026-11-29"] });
    expect(getDaysBetween).toHaveBeenCalledWith("2026-11-24", "2026-11-30");
    expect(snapshot.entries.slice(-3)).toEqual([
      { date: "2026-11-28", minutes: null },
      { date: "2026-11-29", minutes: 0 },
      { date: "2026-11-30", minutes: 15 },
    ]);
    expect(Object.keys(snapshot)).toEqual(["entries"]);
  });
});

describe("embed settings", () => {
  it("exports website assets and keeps custom CSS inside the style block", () => {
    const embed = widgetEmbed(
      "https://share.example", "public-id",
      { css: '.label::before { content: "</style>"; }', days: 7, poweredBy: true },
      "https://cdn.example/widget",
    );
    expect(embed).toContain('data-scroll-unlock-url="https://share.example/api/v1/widgets/public-id"');
    expect(embed).toContain('<script type="module" src="https://cdn.example/widget/v1.js"></script>');
    expect(embed.match(/<\/style>/g)).toHaveLength(1);
  });

  it("writes only non-default embed settings into the URL fragment", () => {
    const embed = widgetEmbed(
      "https://share.example", "public-id", { css: "", days: 30, poweredBy: false },
    );
    expect(embed).toContain('data-scroll-unlock-url="https://share.example/api/v1/widgets/public-id#period=30d&amp;show_attribution=false"');
    expect(widgetOptions("")).toEqual({ days: 7, poweredBy: true });
    expect(widgetOptions("#period=7d")).toEqual({ days: 7, poweredBy: true });
    expect(widgetOptions("#period=30d&show_attribution=false")).toEqual({ days: 30, poweredBy: false });
  });

  it("uses the embed period and preserves the distinction between zero and unpublished days", () => {
    const totals = new Map([["2026-11-24", 3_600_000], ["2026-12-01", 0]]);
    const short = makeSnapshot("2026-12-02", 7, totals);
    const long = makeSnapshot("2026-12-02", 30, totals);
    expect(widgetEntries(long, 7)).toEqual(short.entries);
    const expanded = widgetEntries(short, 30);
    expect(expanded).toHaveLength(30);
    expect(expanded[22]).toEqual({ date: "2026-11-24", minutes: null });
    expect(expanded.slice(23)).toEqual(short.entries);
    expect(expanded.at(-1)).toEqual({ date: "2026-12-01", minutes: 0 });
  });

  it("allows HTTPS and loopback HTTP and rejects credentials, paths, and remote HTTP", () => {
    expect(shareServerOrigin("https://share.example/")).toBe("https://share.example");
    expect(shareServerOrigin("http://127.0.0.1:8787")).toBe("http://127.0.0.1:8787");
    for (const origin of ["http://share.example", "https://secret@share.example", "https://share.example/subdir"]) {
      expect(() => shareServerOrigin(origin)).toThrow();
    }
  });
});
