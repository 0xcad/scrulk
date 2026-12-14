const DAY_MS = 86_400_000;

export function isDay(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + "T00:00:00Z");
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function shiftDay(day, offset) {
  const date = new Date(day + "T00:00:00Z");
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

export function makeSnapshot(currentDay, days, totals) {
  const entries = Array.from({ length: days }, (_, index) => {
    const date = shiftDay(currentDay, index - days);
    const total = totals.get(date);
    return { date, minutes: total === undefined ? null : Math.min(1_560, Math.round(total / 60_000)) };
  });
  return { entries };
}

export function isSnapshot(value) {
  const entries = value?.entries;
  if (!Array.isArray(entries) || (entries.length !== 7 && entries.length !== 30)) return false;
  return entries.every((entry, index) =>
    entry && isDay(entry.date) &&
    (entry.minutes === null || (Number.isInteger(entry.minutes) && entry.minutes >= 0 && entry.minutes <= 1_560)) &&
    (index === 0 || Date.parse(entry.date) - Date.parse(entries[index - 1].date) === DAY_MS)
  );
}

export function widgetOptions(fragment) {
  const options = new URLSearchParams(fragment.replace(/^#/, ""));
  return {
    days: options.get("period") === "30d" ? 30 : 7,
    poweredBy: options.get("show_attribution") !== "false",
  };
}

export function widgetEntries(snapshot, days) {
  const entries = snapshot.entries.slice(-days);
  const missing = days - entries.length;
  if (!missing || !entries.length) return entries;
  const firstDate = entries[0].date;
  return [
    ...Array.from({ length: missing }, (_, index) => ({
      date: shiftDay(firstDate, index - missing),
      minutes: null,
    })),
    ...entries,
  ];
}

function heat(minutes) {
  if (minutes === null) return "missing";
  if (minutes <= 0) return "0";
  if (minutes < 30) return "1";
  if (minutes < 60) return "2";
  if (minutes < 120) return "3";
  return "4";
}

function duration(minutes) {
  const hours = Math.floor(minutes / 60);
  if (!hours) return `${minutes} min`;
  const remaining = minutes % 60;
  return remaining ? `${hours} h ${remaining} min` : `${hours} h`;
}

const dayLabel = new Intl.DateTimeFormat(undefined, {
  month: "long",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});

function element(parent, tag, className, label) {
  const node = parent.ownerDocument.createElement(tag);
  node.className = className;
  if (label !== undefined) node.textContent = label;
  parent.append(node);
  return node;
}

export function renderWidget(mount, snapshot, { days, poweredBy }) {
  mount.replaceChildren();
  const card = element(mount, "section", "scroll-unlock-widget");
  card.dataset.days = String(days);
  card.setAttribute("aria-label", `Tracked site usage over ${days} days`);
  element(card, "h2", "scroll-unlock-title", `My tracked screentime usage over the past ${days}d`);
  const body = element(card, "div", "scroll-unlock-body");
  const grid = element(body, "ul", "scroll-unlock-grid");
  grid.setAttribute("role", "list");
  grid.setAttribute("aria-label", "Daily tracked time");
  let sum = 0;
  let count = 0;
  for (const { date, minutes } of widgetEntries(snapshot, days)) {
    const label = `${minutes === null ? "No data" : duration(minutes)} on ${dayLabel.format(new Date(date))}`;
    const tile = element(grid, "li", "scroll-unlock-tile");
    tile.dataset.heat = heat(minutes);
    tile.title = label;
    tile.setAttribute("aria-label", label);
    if (minutes !== null) {
      sum += minutes;
      count += 1;
    }
  }
  const average = element(body, "div", "scroll-unlock-average");
  const number = element(average, "strong", "scroll-unlock-value", count ? duration(Math.round(sum / count)) : "—");
  if (!count) number.setAttribute("aria-label", "No data");
  element(average, "small", "scroll-unlock-label", "Avg. daily time");
  if (poweredBy) {
    const footer = element(card, "footer", "scroll-unlock-footer");
    const link = element(footer, "a", "scroll-unlock-link", "Scroll Unlock");
    link.href = "https://github.com/0xcad/scrulk";
    link.target = "_blank";
    link.rel = "noopener noreferrer";
  }
}

async function loadWidget(mount) {
  try {
    const url = new URL(mount.dataset.scrollUnlockUrl, mount.baseURI);
    const options = widgetOptions(url.hash);
    url.hash = "";
    const response = await fetch(url, {
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
    if (!response.ok) throw new Error("Widget unavailable");
    const snapshot = await response.json();
    if (!isSnapshot(snapshot)) throw new Error("Invalid widget data");
    renderWidget(mount, snapshot, options);
  } catch {
    mount.replaceChildren();
    const status = element(mount, "p", "scroll-unlock-widget", "Tracked usage is currently unavailable.");
    status.setAttribute("role", "status");
  }
}

export function loadWidgets(root = document) {
  for (const mount of root.querySelectorAll("[data-scroll-unlock-url]")) {
    void loadWidget(mount);
  }
}

export const WIDGET_BOOTSTRAP = "\nloadWidgets();\n";
