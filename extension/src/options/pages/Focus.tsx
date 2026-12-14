import { useEffect, useState } from "preact/hooks";
import {
  DEFAULT_FOCUS_SESSIONS,
  focusSessionName,
  type FocusSession,
  type FocusSessionsState,
  type FocusTabSnapshot,
} from "../../shared/focusSessions";
import {
  getFocusSessions,
  onFocusSessionsChange,
} from "../../shared/storage";
import { sendCommand } from "../../shared/messages";

const FOCUS_SESSION_DRAG_TYPE = "application/x-scrulk-focus-session";

type FocusSessionDrag = { sourceId: string; targetId: string | null } | null;

export function Focus() {
  const [state, setState] = useState<FocusSessionsState>(DEFAULT_FOCUS_SESSIONS);
  const [drag, setDrag] = useState<FocusSessionDrag>(null);
  const [mergeFailed, setMergeFailed] = useState(false);

  useEffect(() => {
    void getFocusSessions().then(setState);
    return onFocusSessionsChange(setState);
  }, []);

  const canResume = !state.sessions.some((session) => session.status === "active");
  const canMerge = state.sessions.filter((session) => session.closingAction === null).length > 1;

  async function merge(sourceId: string, destinationId: string) {
    setMergeFailed(false);
    const merged = await sendCommand({ type: "focus:merge", sourceId, destinationId }).catch(() => false);
    setMergeFailed(merged !== true);
  }

  return (
    <section>
      <h2 class="scrulk-section-title dashboard-section-title">Focus sessions</h2>
      <p>
        A focus session is a group of browser windows and tabs associated with one particular task you're focused on. You can only open one focus session at a time. Tracked sites are entirely blocked in focus mode, and if you track usage on all sites, focus mode hides the timer and counts your time in a separate category.
      </p>
      {canMerge && <p>Drag a focus session onto another to combine their window groups.</p>}
      {mergeFailed && <p role="alert">Couldn’t merge those focus sessions.</p>}
      {state.sessions.length === 0 ? (
        <p class="focus-empty">Start focus mode from the extension popup to create a focus session.</p>
      ) : (
        <div class="focus-session-list">
          {state.sessions.map((session, index) => (
            <FocusSessionDetails
              key={session.id}
              session={session}
              name={focusSessionName(session, index)}
              canResume={canResume && session.closingAction === null}
              canMerge={canMerge && session.closingAction === null}
              drag={drag}
              setDrag={setDrag}
              merge={merge}
            />
          ))}
        </div>
      )}
    </section>
  );
}

function FocusSessionDetails({
  session,
  name,
  canResume,
  canMerge,
  drag,
  setDrag,
  merge,
}: {
  session: FocusSession;
  name: string;
  canResume: boolean;
  canMerge: boolean;
  drag: FocusSessionDrag;
  setDrag: (next: FocusSessionDrag) => void;
  merge: (sourceId: string, destinationId: string) => Promise<void>;
}) {
  const [ending, setEnding] = useState(false);
  const [endFailed, setEndFailed] = useState(false);
  const canDrop = canMerge && drag !== null && drag.sourceId !== session.id;
  const isDropTarget = canDrop && drag.targetId === session.id;
  const tabCount = session.windows.reduce((count, group) => count + group.tabs.length, 0);
  const action = (event: Event, operation: () => void) => {
    event.preventDefault();
    event.stopPropagation();
    operation();
  };
  const rename = () => {
    const next = window.prompt("Name this focus session", session.name ?? "");
    if (next === null) return;
    void sendCommand({ type: "focus:rename", sessionId: session.id, name: next });
  };
  const remove = () => {
    if (!window.confirm("Delete this focus session and all of its saved and stashed tabs?")) return;
    void sendCommand({ type: "focus:delete", sessionId: session.id });
  };

  async function end() {
    setEnding(true);
    setEndFailed(false);
    try {
      await sendCommand({ type: "focus:end", sessionId: session.id });
    } catch {
      setEndFailed(true);
    } finally {
      setEnding(false);
    }
  }

  return (
    <details
      class={isDropTarget ? "focus-session focus-session-drop-target" : "focus-session"}
      onDragOver={(event) => {
        if (!canDrop || !event.dataTransfer?.types.includes(FOCUS_SESSION_DRAG_TYPE)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        if (!isDropTarget) setDrag({ ...drag, targetId: session.id });
      }}
      onDragLeave={(event) => {
        if (!isDropTarget) return;
        if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
        setDrag({ ...drag, targetId: null });
      }}
      onDrop={(event) => {
        if (!canDrop || event.dataTransfer?.getData(FOCUS_SESSION_DRAG_TYPE) !== drag.sourceId) return;
        event.preventDefault();
        setDrag(null);
        void merge(drag.sourceId, session.id);
      }}
    >
      <summary
        draggable={canMerge}
        onDragStart={(event) => {
          if (!canMerge || !event.dataTransfer) return;
          event.dataTransfer.setData(FOCUS_SESSION_DRAG_TYPE, session.id);
          event.dataTransfer.effectAllowed = "move";
          setDrag({ sourceId: session.id, targetId: null });
        }}
        onDragEnd={() => setDrag(null)}
      >
        <button
          type="button"
          class="focus-session-name"
          title="Rename focus session"
          onClick={(event) => action(event, rename)}
        >
          {name}
        </button>
        <span class={`focus-session-status ${session.status}`}>{session.status === "active" ? "open" : "saved"}</span>
        <span class="focus-session-counts">
          {tabCount} {tabCount === 1 ? "tab" : "tabs"}
          {session.stashedTabs.length > 0 && ` · ${session.stashedTabs.length} stashed`}
        </span>
        <span class="focus-session-actions">
          {session.status === "active" ? (
            <button
              type="button"
              disabled={ending || session.closingAction === "deleting"}
              onClick={(event) => action(event, () => void end())}
            >{ending ? "ending…" : "end"}</button>
          ) : (
            <button
              type="button"
              disabled={!canResume}
              onClick={(event) => action(event, () => {
                void sendCommand({ type: "focus:resume", sessionId: session.id });
              })}
            >resume</button>
          )}
          <button
            type="button"
            aria-label="Delete focus session"
            title="Delete focus session"
            onClick={(event) => action(event, remove)}
          >🗑️</button>
        </span>
      </summary>
      {endFailed && <p role="alert">Couldn’t end the focus session.</p>}
      {session.windows.map((group, index) => (
        <FocusTabList
          key={group.id}
          label={session.windows.length === 1 ? "Tabs" : `Window ${index + 1}`}
          tabs={group.tabs}
          sessionId={session.id}
          divider={index > 0}
          saved={session.status === "active" && group.runtimeWindowId === null}
        />
      ))}
      {session.stashedTabs.length > 0 && (
        <FocusTabList label="Stashed tabs" tabs={session.stashedTabs} sessionId={session.id} />
      )}
    </details>
  );
}

function FocusTabList({
  label,
  tabs,
  sessionId,
  divider = false,
  saved = false,
}: {
  label: string;
  tabs: FocusTabSnapshot[];
  sessionId: string;
  divider?: boolean;
  saved?: boolean;
}) {
  return (
    <div class="focus-tabs">
      {divider && <hr class="focus-window-divider" />}
      <h3>{label}{saved && " · saved"}</h3>
      <ul>
        {tabs.map((tab) => (
          <li key={tab.id}>
            <a
              href={tab.url}
              title={tab.url}
              onClick={(event) => {
                event.preventDefault();
                void sendCommand({ type: "focus:openTabOutside", sessionId, tabId: tab.id });
              }}
            >
              {tab.title || tab.url}
            </a>
            {tab.pinned && <small>pinned</small>}
          </li>
        ))}
      </ul>
    </div>
  );
}
