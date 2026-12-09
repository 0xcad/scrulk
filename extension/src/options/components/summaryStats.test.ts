import { describe, expect, it } from "vitest";
import type { DayRecord } from "../../shared/history";
import {
  daysWithScrulk,
  defaultSummaryTimeframe,
  isSummaryTimeframeAvailable,
  summaryUsage,
  trackedDayStats,
} from "./summaryStats";

function day(date: string, totalMs: number, allSitesMs?: number): DayRecord {
  return {
    date,
    totalMs,
    allSitesMs,
    notes: null,
    createdAt: 0,
    updatedAt: 0,
  };
}

describe("summary stats", () => {
  it("counts the inclusive span from the earliest database day", () => {
    const days = [day("2026-11-02", 1), day("2026-10-30", 1)];
    expect(daysWithScrulk(days, "2026-11-03")).toBe(5);
    expect(daysWithScrulk([], "2026-11-03")).toBe(0);
  });

  it.each([
    ["7d", 7],
    ["30d", 30],
    ["90d", 90],
  ] as const)("requires %s of history to select that timeframe", (timeframe, minimumDays) => {
    expect(isSummaryTimeframeAvailable(timeframe, minimumDays - 1)).toBe(false);
    expect(isSummaryTimeframeAvailable(timeframe, minimumDays)).toBe(true);
  });

  it("always allows the 1d and all timeframes", () => {
    expect(isSummaryTimeframeAvailable("1d", 0)).toBe(true);
    expect(isSummaryTimeframeAvailable("all", 0)).toBe(true);
  });

  it("defaults to 30d, 7d, or 1d based on the history span", () => {
    expect(defaultSummaryTimeframe(90)).toBe("30d");
    expect(defaultSummaryTimeframe(30)).toBe("30d");
    expect(defaultSummaryTimeframe(7)).toBe("7d");
    expect(defaultSummaryTimeframe(6)).toBe("1d");
  });

  it("includes zero-use calendar days and compares equal prior periods", () => {
    const result = summaryUsage([
      day("2026-11-01", 60_000),
      day("2026-11-07", 360_000),
      day("2026-11-08", 420_000),
      day("2026-11-14", 420_000),
    ], "2026-11-14", "7d");

    expect(result.tracked.averageMs).toBe(120_000);
    expect(result.tracked.previousAverageMs).toBe(60_000);
    expect(result.tracked.direction).toBe("up");
    expect(result.tracked.percentage).toBe(100);
  });

  it("does not show a trend until a complete previous period exists", () => {
    const result = summaryUsage([
      day("2026-11-10", 300_000),
      day("2026-11-14", 300_000),
    ], "2026-11-14", "7d");

    expect(result.tracked.averageMs).toBe(120_000);
    expect(result.tracked.previousAverageMs).toBeNull();
    expect(result.tracked.direction).toBeNull();
  });

  it("starts all-sites averages when all-sites history becomes available", () => {
    const result = summaryUsage([
      day("2026-11-01", 60_000),
      day("2026-11-10", 60_000, 300_000),
      day("2026-11-14", 60_000, 300_000),
    ], "2026-11-14", "30d");

    expect(result.allSites.averageMs).toBe(120_000);
    expect(result.allSites.previousAverageMs).toBeNull();
  });

  it("averages all available history without inventing a prior period", () => {
    const result = summaryUsage([
      day("2025-12-31", 100),
      day("2026-01-02", 200),
    ], "2026-01-02", "all");

    expect(result.tracked.averageMs).toBe(100);
    expect(result.tracked.previousAverageMs).toBeNull();
    expect(result.tracked.direction).toBeNull();
  });
});

describe("tracked day cards", () => {
  it("uses completed wake-days and includes the threshold in both periods", () => {
    const minute = 60_000;
    const days = [
      day("2026-10-31", 100 * minute),
      day("2026-11-07", 20 * minute),
      day("2026-11-08", 40 * minute),
      day("2026-11-09", 80 * minute),
      day("2026-11-14", 200 * minute),
    ];
    const stats = trackedDayStats(days, "2026-11-14", "7d", 40);
    expect(stats.current).toEqual({
      count: 7, active: 3, median: 40 * minute, heavy: 2, heavyAverage: 60 * minute,
    });
    expect(stats.previous?.heavyAverage).toBe(100 * minute);
    expect(trackedDayStats(days, "2026-11-14", "1d", 40).current).toEqual({
      count: 1, active: 0, median: null, heavy: 0, heavyAverage: null,
    });
    expect(trackedDayStats(days, "2026-11-14", "all", 90).current.median).toBe(60 * minute);
    expect(trackedDayStats(days, "2026-11-14", "all", 90).previous).toBeNull();
    expect(trackedDayStats(days.slice(1), "2026-11-14", "7d", 40).previous).toBeNull();
  });
});
