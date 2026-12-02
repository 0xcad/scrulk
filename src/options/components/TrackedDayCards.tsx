import { useMemo } from "preact/hooks";
import type { DayRecord } from "../../shared/history";
import { formatDuration } from "../../shared/wakeDay";
import { AverageArrow } from "./AverageArrow";
import { trackedDayStats, type SummaryTimeframe } from "./summaryStats";
import { percentageDifference } from "./usageTrends";

interface Props {
  days: DayRecord[];
  currentDate: string;
  timeframe: SummaryTimeframe;
  thresholdMinutes: number;
}

export function TrackedDayCards({ days, currentDate, timeframe, thresholdMinutes }: Props) {
  const { current, previous } = useMemo(
    () => trackedDayStats(days, currentDate, timeframe, thresholdMinutes),
    [days, currentDate, timeframe, thresholdMinutes],
  );

  function metric(label: string, key: "active" | "median" | "heavy" | "heavyAverage") {
    const value = current[key];
    const prior = previous?.[key];
    function format(amount: number, count: number) {
      if (key === "active") return `${amount} of ${count}`;
      return key === "heavy" ? String(amount) : formatDuration(amount);
    }
    const percentage = value != null && prior != null ? percentageDifference(value, prior) : null;
    return (
      <div>
        <small>{label}</small>
        <strong>
          {value == null || !current.count ? "—" : format(value, current.count)}
          {previous && prior != null && value != null && value !== prior && (
            <small class="trend">
              {percentage === null
                ? <span class="avg-arrow up" aria-label="Higher">↗</span>
                : <AverageArrow direction={value > prior ? "up" : "down"} percentage={percentage}
                    alwaysShowPercentage />}
              {" from "}{format(prior, previous.count)}
            </small>
          )}
        </strong>
      </div>
    );
  }

  return (
    <div class="summary-cards tracked-day-cards">
      <article class="summary-card">
        <h3>Tracked use</h3>
        {metric("Completed days with tracked use", "active")}
        {metric("Median tracked time on active days", "median")}
      </article>
      <article class="summary-card">
        <h3>Heavy days</h3>
        {metric(`Completed days with ${thresholdMinutes}+ min tracked`, "heavy")}
        {metric("Avg. tracked time on heavy days", "heavyAverage")}
      </article>
    </div>
  );
}
