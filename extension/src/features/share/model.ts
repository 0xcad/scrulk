import { makeSnapshot, shiftDay, type WidgetDays } from "@scrulk/widget";
import { dateKey, getDaysBetween } from "../../shared/history";
import { currentWakeDayStart } from "../../shared/wakeDay";

export const SHARE_STATE_KEY = "share" as const;
export const DEFAULT_SHARE_SERVER = __SCRULK_SHARE_SERVER__;
const DEFAULT_WIDGET_ASSETS = __SCRULK_WIDGET_ASSETS__;
export const SHARE_DATA_CATEGORY = "browsingActivity";

export interface SharePreferences {
  serverUrl: string;
  days: WidgetDays;
  poweredBy: boolean;
  css: string;
}

export type ShareAction =
  | { action: "preferences"; patch: Partial<SharePreferences> }
  | { action: "enabled"; enabled: boolean }
  | { action: "publish" | "rotate-token" | "reset-link" | "stop-unpublishing" };

export interface ShareCredentials {
  ownerId: string;
  publicSeed: string;
  publicId: string;
  token: string;
}

export interface ShareState extends SharePreferences {
  enabled: boolean;
  credentials: ShareCredentials | null;
  replacementToken: string | null;
  pendingUnpublish: boolean;
  pendingPublish: boolean;
  lastPublishedDay: string | null;
  lastPublishedAt: number | null;
  retryAt: number | null;
  failures: number;
  error: string | null;
  version: number;
  revision: number;
  zeroDays: string[];
}

export const DEFAULT_SHARE_STATE: ShareState = {
  serverUrl: "",
  days: 7,
  poweredBy: true,
  css: "",
  enabled: false,
  credentials: null,
  replacementToken: null,
  pendingUnpublish: false,
  pendingPublish: false,
  lastPublishedDay: null,
  lastPublishedAt: null,
  retryAt: null,
  failures: 0,
  error: null,
  version: 0,
  revision: 0,
  zeroDays: [],
};

export function shareServerOrigin(value: string): string {
  const message = "Enter an HTTPS server origin, or a loopback HTTP origin for local testing.";
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new Error(message);
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    (url.protocol !== "https:" && !(url.protocol === "http:" && local)) ||
    url.username || url.password || url.pathname !== "/" || url.search || url.hash
  ) {
    throw new Error(message);
  }
  return url.origin;
}

export function sharingDay(now: number, wakeUpTime: string): string {
  return dateKey(currentWakeDayStart(now, wakeUpTime));
}

export async function readSnapshot(
  currentDay: string,
  { days, zeroDays }: Pick<ShareState, "days" | "zeroDays">,
) {
  const first = shiftDay(currentDay, -days);
  const last = shiftDay(currentDay, -1);
  const history = await getDaysBetween(first, last);
  const totals = new Map(zeroDays.map((date) => [date, 0]));
  for (const day of history) totals.set(day.date, day.totalMs);
  return makeSnapshot(currentDay, days, totals);
}

export function publicWidgetUrl(serverUrl: string, publicId: string): string {
  return serverUrl + "/api/v1/widgets/" + publicId;
}

function htmlAttribute(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export function widgetEmbed(
  serverUrl: string,
  publicId: string,
  { css, days, poweredBy }: Pick<SharePreferences, "css" | "days" | "poweredBy">,
  assets = DEFAULT_WIDGET_ASSETS || serverUrl + "/widget",
): string {
  const assetBase = htmlAttribute(assets);
  const options = new URLSearchParams();
  if (days !== 7) options.set("period", `${days}d`);
  if (!poweredBy) options.set("show_attribution", "false");
  const config = options.toString();
  const url = htmlAttribute(publicWidgetUrl(serverUrl, publicId) + (config ? "#" + config : ""));
  const lines = [`<link rel="stylesheet" href="${assetBase}/v1.css">`];
  if (css.trim()) {
    // HTML raw text treats a closing style tag inside a CSS string as markup.
    lines.push(`<style>\n${css.replace(/<(?=\/style)/gi, "\\3c ")}\n</style>`);
  }
  lines.push(
    `<div data-scroll-unlock-url="${url}"></div>`,
    `<script type="module" src="${assetBase}/v1.js"></script>`,
  );
  return lines.join("\n");
}
