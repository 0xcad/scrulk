import browser from "webextension-polyfill";
import {
  getSettings,
  onDayStateChange,
  onFocusSessionsChange,
  onSettingsChange,
  setSettings,
} from "../shared/storage";
import { ensureShareSyncAlarm, handleSharePermissionRemoval, syncSharing } from "../features/share/background";
import { refreshAllTabIcons, updateIconForTab } from "./icon";
import {
  ensureDayResetAlarm,
  handleDayResetAlarm,
  recompute,
} from "../features/tracking/background/tracker";
import {
  endBreaktimeExtension,
  enforceExtensionNavigation,
  handleExtensionTabRemoved,
} from "../features/access-flow/background/breaktime";
import { enforceTabLimit } from "../features/access-flow/background/tabLimit";
import {
  handleBeforeNavigate,
  syncTrackedTabPresence,
} from "../features/access-flow/background/gateway";
import {
  closeCameraHub,
  syncCameraHubForActiveTab,
} from "../features/camera/background";
import { syncPeekFrameRule } from "../features/peek/background";
import { ALARM_NAMES, isAlarmName, type AlarmName } from "./alarms";
import { dispatchCommand } from "./commandHandlers";
import { runBackgroundTask } from "./taskQueue";
import { syncDelayedSettingsRemovals } from "./delayedSettingsRemovals";
import {
  enforceFocusNavigation,
  handleFocusTabRemoved,
  handleFocusWindowCreated,
  handleFocusWindowRemoved,
  reconcileFocusWindows,
  stashTrackedFocusTabs,
  syncFocusBlockRule,
  syncFocusWindow,
} from "../features/focus/background";

// MV3 service worker: ephemeral. Durable behavior cannot rely on module state.
// All listeners must be registered synchronously at top level so the worker
// can be revived to handle events.

browser.runtime.onInstalled.addListener(({ reason }) =>
  runBackgroundTask(async () => {
    const current = await getSettings();
    if (reason === "install") {
      await setSettings({ installedAt: Date.now() });
    }
    if (current.firstInstalledAt === 0) {
      await setSettings({ firstInstalledAt: Date.now() });
    }
    await syncPeekFrameRule(current);
    await reconcileFocusWindows(true);
    await refreshAllTabIcons(current.trackedSites);
    await ensureDayResetAlarm(current.wakeUpTime);
    await syncDelayedSettingsRemovals();
    await recompute();
    await syncTrackedTabPresence();
    await recompute();
    await syncCameraHubForActiveTab();
    await ensureShareSyncAlarm();
  })
);

browser.runtime.onStartup.addListener(() =>
  runBackgroundTask(async () => {
    const settings = await getSettings();
    await syncPeekFrameRule(settings);
    await reconcileFocusWindows(false);
    await refreshAllTabIcons(settings.trackedSites);
    await ensureDayResetAlarm(settings.wakeUpTime);
    await syncDelayedSettingsRemovals();
    await recompute();
    await syncTrackedTabPresence();
    await recompute();
    await syncCameraHubForActiveTab();
    await ensureShareSyncAlarm();
  })
);

browser.tabs.onActivated.addListener(({ tabId }) =>
  runBackgroundTask(async () => {
    const tab = await browser.tabs.get(tabId).catch(() => null);
    if (tab) {
      const { trackedSites } = await getSettings();
      await updateIconForTab(tabId, tab.url, trackedSites);
      if (tab.windowId !== undefined) await syncFocusWindow(tab.windowId);
    }
    await recompute();
    await syncCameraHubForActiveTab();
  })
);

browser.tabs.onUpdated.addListener((tabId, changeInfo, tab) =>
  runBackgroundTask(async () => {
    if (
      !changeInfo.url && changeInfo.status !== "loading" &&
      changeInfo.title === undefined && changeInfo.pinned === undefined
    ) return;
    const { trackedSites } = await getSettings();
    if (
      changeInfo.url && tab.windowId !== undefined &&
      await enforceFocusNavigation(tabId, tab.windowId, changeInfo.url)
    ) {
      await recompute();
      return;
    }
    if (tab.windowId !== undefined) await syncFocusWindow(tab.windowId);
    await syncFocusBlockRule();
    await updateIconForTab(tabId, tab.url, trackedSites);
    if (changeInfo.url) {
      if (await enforceExtensionNavigation(tabId, changeInfo.url)) {
        await recompute();
        await syncTrackedTabPresence();
        await recompute();
        await syncCameraHubForActiveTab();
        return;
      }
      // A tab just navigated to a (possibly) tracked URL — only moment a fresh
      // tracked tab can push us over the limit.
      await enforceTabLimit(tabId, changeInfo.url);
      await recompute();
      await syncTrackedTabPresence();
      await recompute();
    } else if (changeInfo.status === "complete") {
      await recompute();
    }
    await syncCameraHubForActiveTab();
  })
);

browser.tabs.onRemoved.addListener((tabId, removeInfo) =>
  runBackgroundTask(async () => {
    await handleFocusTabRemoved(tabId, removeInfo);
    await handleExtensionTabRemoved(tabId);
    await recompute();
    await syncTrackedTabPresence(tabId);
    await recompute();
    await syncCameraHubForActiveTab();
  })
);

browser.webNavigation.onBeforeNavigate.addListener((details) => {
  void runBackgroundTask(async () => {
    const tab = await browser.tabs.get(details.tabId).catch(() => null);
    if (
      details.frameId === 0 && tab?.windowId !== undefined &&
      await enforceFocusNavigation(details.tabId, tab.windowId, details.url)
    ) {
      await recompute();
      return;
    }
    await handleBeforeNavigate(details);
  });
});

browser.windows.onFocusChanged.addListener(() =>
  runBackgroundTask(async () => {
    await recompute();
    await syncCameraHubForActiveTab();
  })
);

browser.windows.onCreated.addListener(({ id }) => {
  if (id === undefined) return;
  void runBackgroundTask(async () => {
    await handleFocusWindowCreated(id);
    await recompute();
    await syncCameraHubForActiveTab();
  });
});

browser.windows.onRemoved.addListener((windowId) =>
  runBackgroundTask(async () => {
    await handleFocusWindowRemoved(windowId);
    await recompute();
  })
);

browser.tabs.onCreated.addListener((tab) => {
  void runBackgroundTask(async () => {
    if (tab.windowId === undefined) return;
    await syncFocusWindow(tab.windowId);
    await syncFocusBlockRule();
    if (tab.id !== undefined && tab.pendingUrl) {
      await enforceFocusNavigation(tab.id, tab.windowId, tab.pendingUrl);
    }
    await recompute();
  });
});

browser.tabs.onMoved.addListener((_tabId, moveInfo) => {
  void runBackgroundTask(() => syncFocusWindow(moveInfo.windowId));
});

browser.tabs.onAttached.addListener((_tabId, attachInfo) => {
  void runBackgroundTask(async () => {
    await syncFocusWindow(attachInfo.newWindowId);
    await stashTrackedFocusTabs();
    await syncFocusBlockRule();
  });
});

browser.tabs.onDetached.addListener((_tabId, detachInfo) => {
  void runBackgroundTask(async () => {
    await syncFocusWindow(detachInfo.oldWindowId);
    await syncFocusBlockRule();
  });
});

browser.tabs.onReplaced.addListener((addedTabId) => {
  void runBackgroundTask(async () => {
    const tab = await browser.tabs.get(addedTabId).catch(() => null);
    if (tab?.windowId === undefined) return;
    await syncFocusWindow(tab.windowId);
    await stashTrackedFocusTabs();
    await syncFocusBlockRule();
  });
});

// 60s idle threshold matches the user spec ("AFK with focused tab shouldn't
// count as usage"). Set once per service-worker lifecycle.
browser.idle.setDetectionInterval(60);
browser.idle.onStateChanged.addListener(() => runBackgroundTask(recompute));

const ALARM_HANDLERS = {
  [ALARM_NAMES.activityCheck]: recompute,
  [ALARM_NAMES.allowance]: recompute,
  [ALARM_NAMES.breaktimeExtension]: async () => {
    await endBreaktimeExtension();
    await recompute();
  },
  [ALARM_NAMES.dayReset]: async () => {
    await handleDayResetAlarm();
    await recompute();
  },
  [ALARM_NAMES.delayedSettingsRemoval]: syncDelayedSettingsRemovals,
  [ALARM_NAMES.sharing]: syncSharing,
  [ALARM_NAMES.waiting]: recompute,
} satisfies Record<AlarmName, () => Promise<void>>;

browser.alarms.onAlarm.addListener((alarm) => {
  if (isAlarmName(alarm.name)) {
    const handler = ALARM_HANDLERS[alarm.name];
    // The sharing handler serializes its state changes and releases the queue during network I/O.
    return alarm.name === ALARM_NAMES.sharing ? handler() : runBackgroundTask(handler);
  }
});

browser.runtime.onMessage.addListener((
  message: unknown,
  sender: browser.Runtime.MessageSender,
) =>
  runBackgroundTask(() => dispatchCommand(message, sender))
);

onSettingsChange((next) => {
  void runBackgroundTask(async () => {
    if (!next.cameraOverlayEnabled) {
      await closeCameraHub();
    }
    await refreshAllTabIcons(next.trackedSites);
    await syncPeekFrameRule(next);
    await stashTrackedFocusTabs();
    await syncFocusBlockRule();
    await ensureDayResetAlarm(next.wakeUpTime);
    await syncDelayedSettingsRemovals();
    await recompute();
    await syncTrackedTabPresence();
    await recompute();
    await syncCameraHubForActiveTab();
  });
});

onDayStateChange((next, previous) => {
  void runBackgroundTask(syncCameraHubForActiveTab);
  if (next.wakeDayStart !== previous.wakeDayStart) void runBackgroundTask(ensureShareSyncAlarm);
});

browser.permissions.onRemoved.addListener(() => runBackgroundTask(handleSharePermissionRemoval));

onFocusSessionsChange((next, previous) => {
  const activeWindowIds = (state: typeof next) => state.sessions
    .filter((session) => session.status === "active" && session.closingAction === null)
    .flatMap((session) => session.windows)
    .flatMap(({ runtimeWindowId }) => runtimeWindowId === null ? [] : [runtimeWindowId]);
  const before = new Set(activeWindowIds(previous));
  const after = activeWindowIds(next);
  if (before.size === after.length && after.every((id) => before.has(id))) return;
  void runBackgroundTask(async () => {
    const settings = await getSettings();
    await refreshAllTabIcons(settings.trackedSites);
    await recompute();
  });
});
