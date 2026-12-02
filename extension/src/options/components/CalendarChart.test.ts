import { describe, expect, it } from "vitest";
import type { DayRecord } from "../../shared/history";
import type { MonthlyUsage } from "./usageTrends";
import {
  calendarChartMaximum,
  displayedUsage,
  maximumDisplayedUsage,
  usageGuideValues,
} from "./CalendarChart";

function day(
  totalMs: number,
  allSitesMs?: number,
  focusMs?: number,
  date = "2026-11-01",
): DayRecord {
  return {
    date,
    totalMs,
    allSitesMs,
    focusMs,
    notes: null,
    createdAt: 0,
    updatedAt: 0,
  };
}

function averages(
  trackedAverageMs: number | null,
  allSitesAverageMs: number | null,
): MonthlyUsage {
  return { trackedAverageMs, allSitesAverageMs, dayCount: 1 };
}

describe("calendarChartMaximum", () => {
  it("scales the full chart from all-sites bars and averages with headroom", () => {
    expect(calendarChartMaximum(
      [day(20, 100, 30)],
      averages(20, 80),
      true,
    )).toBeCloseTo(112);

    expect(calendarChartMaximum(
      [day(20, 100, 30)],
      averages(20, 120),
      true,
    )).toBeCloseTo(134.4);
  });

  it("ignores all-sites values in tracked-only mode", () => {
    expect(calendarChartMaximum(
      [day(20, 100, 30)],
      averages(40, 120),
      false,
    )).toBeCloseTo(44.8);
  });

  it("keeps an empty chart scale finite", () => {
    expect(calendarChartMaximum(
      [],
      averages(null, null),
      true,
    )).toBeCloseTo(1.12);
  });
});

describe("displayedUsage", () => {
  it("switches between normalized total and tracked usage", () => {
    const record = day(20, 100, 30);
    expect(displayedUsage(record, true)).toBe(100);
    expect(displayedUsage(record, false)).toBe(20);
  });

  it("clamps negative tracked usage", () => {
    expect(displayedUsage(day(-1), false)).toBe(0);
  });
});

describe("maximumDisplayedUsage", () => {
  it("chooses the earliest day when maximum totals tie", () => {
    expect(maximumDisplayedUsage([
      day(20, 100, 0, "2026-11-03"),
      day(90, 100, 0, "2026-11-01"),
      day(30, 80, 0, "2026-11-02"),
    ], true)).toEqual({ date: "2026-11-01", valueMs: 100 });
  });

  it("uses tracked values in tracked-only mode", () => {
    expect(maximumDisplayedUsage([
      day(20, 100, 0, "2026-11-01"),
      day(90, 95, 0, "2026-11-02"),
    ], false)).toEqual({ date: "2026-11-02", valueMs: 90 });
  });

  it("omits a maximum when every displayed value is zero", () => {
    expect(maximumDisplayedUsage([day(0, 0)], true)).toBeNull();
  });
});

describe("usageGuideValues", () => {
  const MINUTE = 60_000;
  const guides = (maximumMinutes: number, averages: number[] = [], axisMinutes = maximumMinutes * 1.12) =>
    usageGuideValues(maximumMinutes * MINUTE, axisMinutes * MINUTE, averages.map((minutes) => minutes * MINUTE))
      .map((value) => value / MINUTE);

  it.each([
    { maximum: 0, expected: [] },
    { maximum: 14, expected: [] },
    { maximum: 15, expected: [15] },
    { maximum: 59, expected: [15, 30, 45] },
    { maximum: 60, expected: [30, 60] },
    { maximum: 119, expected: [30, 60, 90] },
    { maximum: 120, expected: [60, 120] },
    { maximum: 180, expected: [60, 120, 180] },
    { maximum: 240, expected: [120, 240] },
    { maximum: 400, expected: [120, 240, 360] },
  ])("chooses sparse guides through a $maximum-minute maximum", ({ maximum, expected }) => {
    expect(guides(maximum)).toEqual(expected);
  });

  it("suppresses guides near either displayed average", () => {
    expect(guides(180, [66, 126])).toEqual([180]);
    expect(guides(180, [66])).toEqual([120, 180]);
  });

  it("measures the clearance relative to the chart height, including the boundary", () => {
    expect(guides(45, [36], 50)).toEqual([15, 30, 45]);
    expect(guides(45, [36], 80)).toEqual([15, 45]);
  });
});
