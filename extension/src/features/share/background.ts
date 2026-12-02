import browser from "webextension-polyfill";
import { isDay } from "@scrulk/widget";
import { ALARM_NAMES } from "../../background/alarms";
import { runBackgroundTask } from "../../background/taskQueue";
import { dateKey } from "../../shared/history";
import { getDayState, getSettings, getShareState, setShareState } from "../../shared/storage";
import { hasShareConsent } from "./consent";
import {
  DEFAULT_SHARE_SERVER,
  readSnapshot,
  shareServerOrigin,
  sharingDay,
  type ShareCredentials,
  type ShareAction,
  type ShareState,
} from "./model";

type SyncKind = "publish" | "unpublish" | "rotate-token";

interface SyncOperation {
  kind: SyncKind;
  state: ShareState;
  credentials: ShareCredentials;
  day: string;
}

const MINUTE = 60_000;
let activeSync: Promise<void> | null = null;

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function makeToken(): string {
  return toHex(crypto.getRandomValues(new Uint8Array(32)));
}

async function newPublicLink(ownerId: string): Promise<Pick<ShareCredentials, "publicId" | "publicSeed">> {
  const publicSeed = crypto.randomUUID();
  const input = new TextEncoder().encode(ownerId + ":" + publicSeed);
  const publicId = toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", input)));
  return { publicSeed, publicId };
}

async function makeCredentials(): Promise<ShareCredentials> {
  const ownerId = crypto.randomUUID();
  return { ownerId, token: makeToken(), ...await newPublicLink(ownerId) };
}

async function currentSharingDay(): Promise<string> {
  const day = await getDayState();
  if (day.wakeDayStart > 0) return dateKey(day.wakeDayStart);
  return sharingDay(Date.now(), (await getSettings()).wakeUpTime);
}

function nextOperation(state: ShareState, day: string): SyncKind | null {
  if (state.replacementToken) return "rotate-token";
  if (state.pendingUnpublish) return "unpublish";
  if (state.enabled && (state.pendingPublish || state.lastPublishedDay !== day)) return "publish";
  return null;
}

export async function ensureShareSyncAlarm(): Promise<void> {
  const state = await getShareState();
  const day = state.enabled ? await currentSharingDay() : "";
  if (!state.credentials || !nextOperation(state, day)) {
    await browser.alarms.clear(ALARM_NAMES.sharing);
    return;
  }
  const now = Date.now();
  const when = Math.max(now + 500, state.retryAt ?? now);
  const existing = await browser.alarms.get(ALARM_NAMES.sharing);
  if (!existing || Math.abs(existing.scheduledTime - when) > 1_000) {
    await browser.alarms.create(ALARM_NAMES.sharing, { when });
  }
}

function requestSync(state: ShareState): ShareState {
  return { ...state, revision: state.revision + 1, retryAt: null, failures: 0, error: null };
}

function disable(state: ShareState): ShareState {
  return requestSync({
    ...state,
    enabled: false,
    pendingPublish: false,
    pendingUnpublish: state.credentials !== null,
  });
}

export async function handleSharePermissionRemoval(): Promise<void> {
  const state = await getShareState();
  if (state.enabled && !await hasShareConsent()) {
    await setShareState(disable(state));
    await ensureShareSyncAlarm();
  }
}

export async function updateSharing(message: ShareAction): Promise<void> {
  const state = await getShareState();
  let next = state;
  switch (message.action) {
    case "preferences": {
      const { days, poweredBy, css, serverUrl } = message.patch;
      const origin = serverUrl === undefined
        ? state.serverUrl
        : serverUrl.trim() ? shareServerOrigin(serverUrl) : "";
      if (origin !== state.serverUrl && (state.enabled || state.pendingUnpublish || state.replacementToken)) {
        throw new Error("Turn off sharing and finish unpublishing before changing servers.");
      }
      next = {
        ...state,
        serverUrl: origin,
        days: days === 7 || days === 30 ? days : state.days,
        poweredBy: typeof poweredBy === "boolean" ? poweredBy : state.poweredBy,
        css: typeof css === "string" ? css : state.css,
      };
      if (origin !== state.serverUrl) {
        next = requestSync({
          ...next,
          credentials: null,
          lastPublishedAt: null,
          lastPublishedDay: null,
          version: 0,
        });
      }
      if (state.enabled && state.days !== next.days) {
        next = requestSync({ ...next, pendingPublish: true });
      }
      break;
    }
    case "enabled":
      if (message.enabled === state.enabled) return;
      if (!message.enabled) {
        next = disable(state);
        break;
      }
      const serverUrl = shareServerOrigin(state.serverUrl || DEFAULT_SHARE_SERVER);
      if (state.pendingUnpublish) throw new Error("Wait for the previous widget to finish unpublishing.");
      if (!await hasShareConsent()) throw new Error("Allow data sharing in Firefox to publish.");
      next = requestSync({
        ...state,
        enabled: true,
        serverUrl,
        pendingPublish: true,
        credentials: state.credentials ?? await makeCredentials(),
      });
      break;
    case "publish":
      next = requestSync({ ...state, pendingPublish: state.enabled });
      break;
    case "stop-unpublishing":
      if (state.enabled || !state.pendingUnpublish) return;
      next = requestSync({
        ...state,
        credentials: null,
        replacementToken: null,
        pendingUnpublish: false,
        lastPublishedAt: null,
        lastPublishedDay: null,
        version: 0,
      });
      break;
    case "rotate-token":
      if (!state.credentials || state.replacementToken) return;
      next = requestSync({ ...state, replacementToken: makeToken() });
      break;
    case "reset-link":
      if (!state.enabled || !state.credentials) return;
      next = requestSync({
        ...state,
        pendingPublish: true,
        lastPublishedAt: null,
        credentials: { ...state.credentials, ...await newPublicLink(state.credentials.ownerId) },
      });
      break;
  }
  await setShareState(next);
  await ensureShareSyncAlarm();
  void syncSharing().catch(console.error);
}

export async function recordConfirmedZeroDay(date: string): Promise<void> {
  if (!isDay(date)) return;
  const state = await getShareState();
  if (state.zeroDays.includes(date)) return;
  await setShareState({ ...state, zeroDays: [...state.zeroDays, date].sort().slice(-30) });
}

async function prepare(): Promise<SyncOperation | null> {
  let state = await getShareState();
  if (state.enabled && !await hasShareConsent()) {
    state = disable(state);
    await setShareState(state);
  }
  if (!state.credentials || (state.retryAt ?? 0) > Date.now()) {
    await ensureShareSyncAlarm();
    return null;
  }
  const day = state.enabled ? await currentSharingDay() : "";
  const kind = nextOperation(state, day);
  if (!kind) return null;

  // Persist the next attempt before sending, in case the service worker exits before acknowledgement.
  const attempted = { ...state, version: state.version + 1, retryAt: Date.now() + MINUTE };
  await setShareState(attempted);
  await ensureShareSyncAlarm();
  return { kind, day, state: attempted, credentials: state.credentials };
}

async function send({ kind, day, state, credentials }: SyncOperation): Promise<void> {
  const url = shareServerOrigin(state.serverUrl) + "/api/v1/owners/" + credentials.ownerId;
  const body = kind === "publish"
    ? { version: state.version, publicSeed: credentials.publicSeed, snapshot: await readSnapshot(day, state) }
    : kind === "unpublish" ? { version: state.version } : { token: state.replacementToken };
  const response = await fetch(kind === "rotate-token" ? url + "/token" : url, {
    method: kind === "unpublish" ? "DELETE" : "PUT",
    headers: { Authorization: "Bearer " + credentials.token, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.timeout(8_000),
  });
  if (response.status !== 204) throw new Error("Sharing server returned HTTP " + response.status + ".");
}

async function finish(operation: SyncOperation, error: string | null): Promise<void> {
  const { state: attempted, kind, day } = operation;
  const current = await getShareState();
  if (current.credentials?.ownerId !== operation.credentials.ownerId) return;
  let next = current;
  if (current.revision === attempted.revision) {
    const delay = Math.min(60, 2 ** current.failures) * MINUTE;
    next = error
      ? { ...current, error, failures: current.failures + 1, retryAt: Date.now() + delay }
      : { ...current, error: null, failures: 0, retryAt: null };
    if (!error && kind === "publish") {
      next = { ...next, pendingPublish: false, lastPublishedAt: Date.now(), lastPublishedDay: day };
    }
    if (!error && kind === "unpublish") {
      next = { ...next, pendingUnpublish: false, lastPublishedAt: null, lastPublishedDay: null };
    }
  } else if (!error && kind === "publish" && current.pendingUnpublish) {
    // A publish already in flight can succeed after sharing is turned off.
    next = { ...current, lastPublishedDay: day };
  }
  // Rotation may finish while a local edit or disable command advances the revision.
  if (!error && kind === "rotate-token" && current.replacementToken === attempted.replacementToken &&
    attempted.replacementToken && current.credentials) {
    next = { ...next, replacementToken: null, credentials: { ...current.credentials, token: attempted.replacementToken } };
  }
  if (next !== current) await setShareState(next);
  await ensureShareSyncAlarm();
}

async function publishUsage(): Promise<void> {
  const operation = await runBackgroundTask(prepare);
  if (!operation) return;
  let error: string | null = null;
  try {
    await send(operation);
  } catch (failure) {
    error = failure instanceof Error && failure.message.startsWith("Sharing server returned HTTP")
      ? failure.message
      : "Could not sync with the sharing server.";
  }
  await runBackgroundTask(() => finish(operation, error));
}

export function syncSharing(): Promise<void> {
  activeSync ??= publishUsage().finally(() => {
    activeSync = null;
  });
  return activeSync;
}
