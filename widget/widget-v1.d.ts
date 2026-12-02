export type WidgetDays = 7 | 30;
export interface WidgetEntry {
  date: string;
  minutes: number | null;
}
export interface WidgetSnapshot {
  entries: WidgetEntry[];
}
export interface WidgetOptions {
  days: WidgetDays;
  poweredBy: boolean;
}
export function isDay(value: unknown): value is string;
export function shiftDay(day: string, offset: number): string;
export function makeSnapshot(
  currentDay: string,
  days: WidgetDays,
  totals: ReadonlyMap<string, number>,
): WidgetSnapshot;
export function isSnapshot(value: unknown): value is WidgetSnapshot;
export function widgetOptions(fragment: string): WidgetOptions;
export function widgetEntries(snapshot: WidgetSnapshot, days: WidgetDays): WidgetEntry[];
export function renderWidget(mount: HTMLElement, snapshot: WidgetSnapshot, options: WidgetOptions): void;
export const WIDGET_BOOTSTRAP: string;
