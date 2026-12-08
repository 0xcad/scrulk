import browser from "webextension-polyfill";
import type { DayState } from "./dayState";
import type { ShareAction } from "../features/share/model";

export type DebugSetDayStateField = {
  [K in keyof DayState]: {
    type: "debug:setDayStateField";
    field: K;
    value: DayState[K];
  };
}[keyof DayState];

/** Typed commands between extension/content pages and the background. */
export type Message =
  | { type: "access:confirmWaiting" }
  | { type: "access:declineWaiting" }
  | { type: "access:questionsComplete" }
  | { type: "access:waitContinue" }
  | { type: "access:setWaitingFocus"; focused: boolean }
  | { type: "access:chooseAllowance"; minutes: number; destUrl?: string }
  | { type: "access:resumeAllowance" }
  | { type: "access:startPostBreakWait" }
  | { type: "access:focusPage" }
  | { type: "breaktime:done" }
  | { type: "breaktime:extend" }
  | { type: "popup:done" }
  | { type: "popup:acknowledgeTabLimitWarning" }
  | { type: "focus:start"; windowId: number }
  | { type: "focus:end"; sessionId: string }
  | { type: "focus:stashTab"; tabId: number }
  | { type: "focus:resume"; sessionId: string }
  | { type: "focus:delete"; sessionId: string }
  | { type: "focus:rename"; sessionId: string; name: string | null }
  | { type: "focus:merge"; sourceId: string; destinationId: string }
  | { type: "focus:openTabOutside"; sessionId: string; tabId: string }
  | { type: "focus:getContext" }
  | { type: "survey:submit"; date: string; notes: string }
  | { type: "survey:continue" }
  | ({ type: "share:update" } & ShareAction)
  | { type: "camera:enable" }
  | { type: "camera:ensure" }
  | { type: "camera:disable" }
  | { type: "debug:resetDay" }
  | DebugSetDayStateField;

export type MessageType = Message["type"];

export function sendCommand(message: Message): Promise<unknown> {
  return browser.runtime.sendMessage(message);
}

export function sendDayStateFieldCommand<K extends keyof DayState>(
  field: K,
  value: DayState[K],
): Promise<unknown> {
  const message = {
    type: "debug:setDayStateField" as const,
    field,
    value,
  } as DebugSetDayStateField;
  return sendCommand(message);
}
