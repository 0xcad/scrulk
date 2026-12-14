import { useEffect, useRef, useState } from "preact/hooks";
import browser from "webextension-polyfill";
import {
  domainsOverlap,
  hostnameOf,
  isTracked,
  withoutOverlappingDomains,
} from "../shared/domain";
import {
  getDayState,
  getSettings,
  onDayStateChange,
  getFocusSessions,
  onFocusSessionsChange,
  onSettingsChange,
  setSettings,
} from "../shared/storage";
import { sendCommand } from "../shared/messages";
import { DEFAULT_DAY_STATE, effectiveAllSitesMs, effectiveFocusMs, effectiveMs, liveUsageStreakCount, type DayState } from "../shared/dayState";
import type { Settings } from "../shared/settings";
import {
  DEFAULT_FOCUS_SESSIONS,
  focusSessionName,
  focusWindowGroup,
  type FocusSession,
  type FocusSessionsState,
} from "../shared/focusSessions";
import { formatDuration } from "../shared/wakeDay";

function formatWakeTime(t: string): string {
  const [h, m] = t.split(":").map(Number);
  if (h === undefined || m === undefined || isNaN(h) || isNaN(m)) return t;
  const ampm = h < 12 ? "AM" : "PM";
  const h12 = h % 12 || 12;
  return `${h12}:${String(m).padStart(2, "0")} ${ampm}`;
}

function WakeUpRow({ value }: { value: string }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);

  const save = (v: string) => {
    if (/^\d{2}:\d{2}$/.test(v)) {
      void setSettings({ wakeUpTime: v });
    }
    setEditing(false);
  };

  if (editing) {
    return (
      <p class="setting-row">
        <span class="setting-label">Wake up</span>
        <input
          type="time"
          class="wake-time-input"
          value={draft}
          autoFocus
          onInput={(e) => setDraft((e.target as HTMLInputElement).value)}
          onBlur={(e) => save((e.target as HTMLInputElement).value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") save((e.target as HTMLInputElement).value);
            if (e.key === "Escape") setEditing(false);
          }}
        />
      </p>
    );
  }

  return (
    <p class="setting-row">
      <span class="setting-label">Wake up</span>
      <time
        class="wake-time"
        dateTime={value}
        title="Click to edit"
        onClick={() => { setDraft(value); setEditing(true); }}
      >
        {formatWakeTime(value)}
      </time>
    </p>
  );
}

function FocusResume({ sessions }: { sessions: FocusSession[] }) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [resuming, setResuming] = useState(false);
  const [failed, setFailed] = useState(false);
  const select = useRef<HTMLSelectElement>(null);
  const selection = useRef<{ initial: string; changed?: string } | null>(null);
  const resumeInProgress = useRef(false);

  const options = sessions
    .map((session, index) => ({ session, name: focusSessionName(session, index) }))
    .filter(({ session }) => session.status === "inactive" && session.closingAction === null)
    .sort((a, b) => b.session.lastOpenedAt - a.session.lastOpenedAt);
  const selected = options.find(({ session }) => session.id === selectedId) ?? options[0];
  if (!selected) return null;

  async function resume(sessionId: string) {
    if (resumeInProgress.current || !options.some(({ session }) => session.id === sessionId)) return;
    resumeInProgress.current = true;
    setResuming(true);
    setFailed(false);
    try {
      await sendCommand({ type: "focus:resume", sessionId });
    } catch {
      setFailed(true);
    } finally {
      resumeInProgress.current = false;
      setResuming(false);
    }
  }

  return (
    <>
      <div class="focus-resume">
        <button
          type="button"
          class="focus-resume-link"
          disabled={resuming}
          onMouseDown={(event) => {
            // The click commits the selection when the dropdown has focus.
            if (event.button === 0 && document.activeElement === select.current) event.preventDefault();
          }}
          onClick={() => void resume(select.current?.value ?? selected.session.id)}
        >
          Resume
        </button>
        <select
          ref={select}
          class="focus-resume-select"
          aria-label="Focus session to resume"
          title={selected.name}
          value={selected.session.id}
          disabled={resuming || options.length === 1}
          onFocus={(event) => { selection.current = { initial: event.currentTarget.value }; }}
          onChange={(event) => {
            const value = event.currentTarget.value;
            if (selection.current) selection.current.changed = value;
            setSelectedId(value);
          }}
          onBlur={(event) => {
            const value = event.currentTarget.value;
            const current = selection.current;
            selection.current = null;
            if (current?.changed === value && current.initial !== value) void resume(value);
          }}
        >
          {options.map(({ session, name }) => (
            <option key={session.id} value={session.id}>{name}</option>
          ))}
        </select>
      </div>
      {failed && <p class="warning" role="alert">Couldn’t resume the focus session.</p>}
    </>
  );
}

async function getActiveTabHost(): Promise<string | null> {
  const [tab] = await browser.tabs.query({
    active: true,
    currentWindow: true,
  });
  return hostnameOf(tab?.url);
}

interface PopupTabContext {
  id: number | null;
  windowId: number | null;
  incognito: boolean;
}

async function getPopupTabContext(): Promise<PopupTabContext> {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  return {
    id: tab?.id ?? null,
    windowId: tab?.windowId ?? null,
    incognito: tab?.incognito ?? false,
  };
}

export function Popup() {
  const [settings, setLocal] = useState<Settings | null>(null);
  const [host, setHost] = useState<string | null>(null);
  const [state, setState] = useState<DayState>(DEFAULT_DAY_STATE);
  const [now, setNow] = useState(Date.now());
  const [focusSessions, setFocusSessions] = useState<FocusSessionsState>(DEFAULT_FOCUS_SESSIONS);
  const [tabContext, setTabContext] = useState<PopupTabContext | null>(null);
  const [siteError, setSiteError] = useState<string | null>(null);
  const [endingFocus, setEndingFocus] = useState(false);
  const [endFocusFailed, setEndFocusFailed] = useState(false);

  useEffect(() => {
    void getSettings().then(setLocal);
    void getActiveTabHost().then(setHost);
    void getPopupTabContext().then(setTabContext);
    void getFocusSessions().then(setFocusSessions);
    void getDayState().then((s) => {
      setState(s);
      // Acknowledge the warning the moment the user opens the popup; we
      // keep showing it for this popup-mount via local React state.
      if (s.tabLimitWarning) {
        void sendCommand({ type: "popup:acknowledgeTabLimitWarning" });
      }
    });
    const offSettings = onSettingsChange(setLocal);
    const offState = onDayStateChange(setState);
    const offFocus = onFocusSessionsChange(setFocusSessions);
    return () => {
      offSettings();
      offState();
      offFocus();
    };
  }, []);

  const [warnSeen, setWarnSeen] = useState(false);
  useEffect(() => {
    if (state.tabLimitWarning) setWarnSeen(true);
  }, [state.tabLimitWarning]);

  useEffect(() => {
    if (
      state.activeSince === null && state.allSitesActiveSince === null &&
      state.focusActiveSince === null
    ) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [state.activeSince, state.totalMs, state.allSitesActiveSince, state.allSitesMs, state.focusActiveSince, state.focusMs]);

  if (!settings) {
    return (
      <main class="popup-shell">
        <h1 class="scrulk-kicker popup-title">Scroll Unlock</h1>
        <p>Loading…</p>
      </main>
    );
  }

  const tracked = host ? isTracked(host, settings.trackedSites) : false;
  const ignored = host ? isTracked(host, settings.ignoredSites) : false;
  const displayHost = host ? host.replace(/^www\./, "") : null;
  const trackedMs = effectiveMs(state, now);
  const allSitesMs = effectiveAllSitesMs(state, now);
  const focusMs = effectiveFocusMs(state, now);
  const windowId = tabContext?.windowId;
  const focusSession = windowId === null || windowId === undefined
    ? undefined
    : focusSessions.sessions.find((session) => focusWindowGroup(session, windowId));
  const todayMs = settings.alwaysShowTimer ? allSitesMs : trackedMs;
  const display = formatDuration(todayMs);
  const usageStreak = liveUsageStreakCount(settings.usageStreak, state, now);
  const cameraAccessWarning =
    settings.cameraOverlayEnabled &&
    settings.cameraOverlayPermission === "denied";

  const onAdd = async () => {
    if (!displayHost) return;
    setSiteError(null);
    await setSettings({
      trackedSites: [...settings.trackedSites, displayHost].sort(),
      ignoredSites: withoutOverlappingDomains(settings.ignoredSites, displayHost),
    });
  };

  const onIgnore = async () => {
    if (!displayHost) return;
    setSiteError(null);
    if (settings.trackedSites.some((trackedSite) => domainsOverlap(trackedSite, displayHost))) {
      setSiteError("Remove the overlapping tracked site in the dashboard first.");
      return;
    }
    await setSettings({
      ignoredSites: [...settings.ignoredSites, displayHost].sort(),
    });
  };

  const onDone = async () => {
    await sendCommand({ type: "popup:done" });
  };

  async function endFocusSession(sessionId: string) {
    setEndingFocus(true);
    setEndFocusFailed(false);
    try {
      await sendCommand({ type: "focus:end", sessionId });
    } catch {
      setEndFocusFailed(true);
    } finally {
      setEndingFocus(false);
    }
  }

  return (
    <main class="popup-shell">
      <h1 class="scrulk-kicker popup-title">Scroll Unlock</h1>

      {(warnSeen || cameraAccessWarning) && (
        <div class="warning" role="alert">
          {warnSeen && (
            <p>
              You can't open more than {settings.tabLimit} tracked tabs at once.
            </p>
          )}
          {cameraAccessWarning && (
            <p>
              Camera access is unavailable. Open the dashboard to retry camera access.
            </p>
          )}
        </div>
      )}

      {settings.alwaysShowTimer ? (
        <>
          <section class="usage usage-total">
            <span class="usage-time">{display}</span>
            {usageStreak > 1 && <small>{usageStreak} 🔒</small>}
          </section>
          <p class="tracked-usage">Tracked sites: {formatDuration(trackedMs)}</p>
        </>
      ) : (
        <section class="usage">
          <span class="scrulk-label usage-label">Today</span>
          <span class="usage-time">{display}</span>
          <small>
            {usageStreak > 1
              ? `${usageStreak} 🔒`
              : state.activeSince !== null
                ? "tracking…"
                : "paused"}
          </small>
        </section>
      )}

      {focusSession && (
        <p class="focus-usage">Focus time: {formatDuration(focusMs)}</p>
      )}

      {displayHost ? (
        <>
          <p class="flex">
            <span class="host">{displayHost}</span>{" "}
            <span class={`status ${tracked ? "tracked" : ignored ? "ignored" : "untracked"}`}>
              {tracked ? "tracked" : ignored ? "ignored" : "not tracked"}
            </span>
            {!tracked && !ignored && (
              <span class="site-actions float-right">
                <button type="button" onClick={onAdd} title="add to tracked sites">+</button>
                <button type="button" onClick={onIgnore} title="add to ignored sites">−</button>
              </span>
            )}
          </p>
          {siteError && <p class="warning">{siteError}</p>}
        </>
      ) : (
        <p>This page can't be tracked.</p>
      )}

      {!state.popupDoneToday && (
        <button type="button" class="tracked-action" onClick={onDone}>
          i'm done with tracked sites 🔓
        </button>
      )}

      <section class="settings-section">
        <h2 class="scrulk-section-title popup-section-title">Settings</h2>
        <WakeUpRow value={settings.wakeUpTime} />
      </section>

      <nav>
        {tabContext && !tabContext.incognito && (
          focusSession ? (
            <>
              <button
                type="button"
                disabled={endingFocus || focusSession.closingAction === "deleting"}
                onClick={() => void endFocusSession(focusSession.id)}
              >
                {endingFocus ? "ending focus…" : "end focus"}
              </button>
              <button
                type="button"
                disabled={tabContext.id === null}
                onClick={() => {
                  if (tabContext.id !== null) {
                    void sendCommand({ type: "focus:stashTab", tabId: tabContext.id });
                  }
                }}
              >
                stash tab for later
              </button>
              {endFocusFailed && <p class="warning" role="alert">Couldn’t end the focus session.</p>}
            </>
          ) : (
            <>
              {tabContext.windowId !== null && !focusSessions.sessions.some((session) => session.status === "active") && (
                <FocusResume sessions={focusSessions.sessions} />
              )}
              <button
                type="button"
                disabled={tabContext.windowId === null}
                onClick={() => {
                  if (tabContext.windowId !== null) {
                    void sendCommand({ type: "focus:start", windowId: tabContext.windowId });
                  }
                }}
              >
                start focus
              </button>
            </>
          )
        )}
        {tabContext?.incognito && (
          <small class="focus-private-note">Focus mode is unavailable in private windows.</small>
        )}
        <button
          type="button"
          onClick={() => browser.runtime.openOptionsPage()}
        >
          open dashboard ↗
        </button>
      </nav>
    </main>
  );
}
