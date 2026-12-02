import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { dateKey, type DayRecord } from "../../shared/history";
import { adjacentRecordedDay, monthKey } from "./calendarNavigation";
import { CalendarChart } from "./CalendarChart";
import { DayDrawer } from "./DayDrawer";
import { MonthStats } from "./MonthStats";

interface Props {
  days: DayRecord[];
  selectedDate: string | null;
  onSelect: (date: string) => void;
  installedAt: number;
  showAllSitesTime: boolean;
}

function focusDay(panel: HTMLDivElement | null, date: string) {
  panel?.querySelector<HTMLButtonElement>(
    `button[data-calendar-date="${CSS.escape(date)}"]`,
  )?.focus({ preventScroll: true });
}

export function CalendarPanel({ days, selectedDate, onSelect, installedAt, showAllSitesTime }: Props) {
  const today = new Date();
  const [viewMonth, setViewMonth] = useState({
    year: today.getFullYear(),
    month: today.getMonth(),
  });
  const panelRef = useRef<HTMLDivElement>(null);
  const keyboardDate = useRef<string | null>(null);

  useEffect(() => {
    if (!selectedDate) return;
    const [y, m] = selectedDate.split("-").map(Number);
    if (!y || !m) return;
    setViewMonth((prev) => {
      if (prev.year === y && prev.month === m - 1) return prev;
      return { year: y, month: m - 1 };
    });
  }, [selectedDate]);

  useLayoutEffect(() => {
    if (keyboardDate.current === null) return;
    focusDay(panelRef.current, keyboardDate.current);
    keyboardDate.current = null;
  }, [viewMonth]);

  const onDayKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.altKey ||
      event.ctrlKey || event.metaKey || event.shiftKey ||
      !(event.target instanceof HTMLElement) ||
      event.target.closest("input, textarea, select, [contenteditable]")) return;

    const direction = event.key === "ArrowLeft" || event.key === "h" ? -1
      : event.key === "ArrowRight" || event.key === "l" ? 1
      : null;
    if (direction === null) return;
    event.preventDefault();

    const firstDate = installedAt > 0 ? dateKey(installedAt) : "";
    const todayDate = dateKey(Date.now());
    const recordedDays = days.filter(({ date }) => date >= firstDate && date <= todayDate);
    const viewPrefix = `${monthKey(viewMonth)}-`;
    const focusedDate = event.target.closest<HTMLElement>("[data-calendar-date]")?.dataset.calendarDate;
    const activeDate = focusedDate ?? selectedDate;
    const visibleDays = recordedDays.filter(({ date }) => date.startsWith(viewPrefix));
    const next = activeDate?.startsWith(viewPrefix)
      ? adjacentRecordedDay(recordedDays, activeDate, direction)
      : direction === 1 ? visibleDays[0] : visibleDays.at(-1);
    if (!next) return;

    if (next.date.startsWith(viewPrefix)) {
      focusDay(panelRef.current, next.date);
    } else {
      const [year, month] = next.date.split("-").map(Number);
      if (!year || !month) return;
      keyboardDate.current = next.date;
      setViewMonth({ year, month: month - 1 });
    }
    onSelect(next.date);
  };

  return (
    <div
      ref={panelRef}
      class="calendar-panel"
      role="region"
      aria-label="Calendar"
      aria-keyshortcuts="ArrowLeft ArrowRight H L"
      tabIndex={0}
      onKeyDown={onDayKeyDown}
    >
      <CalendarChart
        days={days}
        selectedDate={selectedDate}
        onSelect={onSelect}
        viewMonth={viewMonth}
        onViewMonthChange={setViewMonth}
        installedAt={installedAt}
        showAllSitesTime={showAllSitesTime}
      />
      <div class="cal-bottom">
        <DayDrawer days={days} selectedDate={selectedDate} onSelect={onSelect} showAllSitesTime={showAllSitesTime} />
        <MonthStats
          days={days}
          viewMonth={viewMonth}
          onViewMonthChange={setViewMonth}
          installedAt={installedAt}
          showAllSitesTime={showAllSitesTime}
        />
      </div>
    </div>
  );
}
