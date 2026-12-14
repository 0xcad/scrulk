export type AverageDirection = "up" | "down";

interface Props {
  direction: AverageDirection;
  percentage: number;
  alwaysShowPercentage?: boolean;
  title?: string;
  ariaLabel?: string;
}

export function shouldShowAveragePercentage(
  direction: AverageDirection,
  percentage: number,
  alwaysShowPercentage = false,
): boolean {
  return percentage <= 1000 && (alwaysShowPercentage || direction === "up" || percentage < 90);
}

export function AverageArrow({ direction, percentage, alwaysShowPercentage, title, ariaLabel }: Props) {
  const percentageLabel = `${percentage.toFixed(1)}%`;
  const showPercentage = shouldShowAveragePercentage(direction, percentage, alwaysShowPercentage);
  const directionLabel = direction === "up" ? "higher" : "lower";
  const defaultAriaLabel = showPercentage ? `${percentageLabel} ${directionLabel}` : directionLabel;
  return (
    <span
      class={`avg-arrow ${direction}`}
      title={title}
      aria-label={ariaLabel ?? defaultAriaLabel}
    >
      {direction === "up" ? "↗" : "↘"}
      {showPercentage && (
        <small class="avg-arrow-percentage">{percentageLabel}</small>
      )}
    </span>
  );
}
