import { useEffect, useRef, useState } from "preact/hooks";
import { renderWidget, type WidgetOptions, type WidgetSnapshot } from "@scrulk/widget";
import widgetCss from "@scrulk/widget/widget-v1.css?inline";
import { hasNativeShareConsent, requestShareConsent } from "../../features/share/consent";
import {
  DEFAULT_SHARE_SERVER,
  readSnapshot,
  sharingDay,
  widgetEmbed,
  type ShareAction,
  type ShareState,
} from "../../features/share/model";
import { sendCommand } from "../../shared/messages";
import {
  getSettings,
  getShareState,
  onDayStateChange,
  onSettingsChange,
  onShareStateChange,
} from "../../shared/storage";

export function Share() {
  const [state, setState] = useState<ShareState | null>(null);
  const [serverDraft, setServerDraft] = useState("");
  const [cssDraft, setCssDraft] = useState("");
  const [wakeTime, setWakeTime] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now);
  const [nativeConsent, setNativeConsent] = useState<boolean | null>(null);
  const [snapshot, setSnapshot] = useState<WidgetSnapshot | null>(null);
  const [previewError, setPreviewError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [showToken, setShowToken] = useState(false);

  useEffect(() => {
    void getShareState().then((initial) => {
      setState(initial);
      setServerDraft(initial.serverUrl);
      setCssDraft(initial.css);
    });
    void getSettings().then((settings) => setWakeTime(settings.wakeUpTime));
    void hasNativeShareConsent().then(setNativeConsent).catch(() => setFeedback("Could not check publishing permissions."));
    const offShare = onShareStateChange(setState);
    const offSettings = onSettingsChange((settings) => {
      setWakeTime(settings.wakeUpTime);
      setNow(Date.now());
    });
    const offDay = onDayStateChange((next, previous) => {
      if (next.wakeDayStart !== previous.wakeDayStart) setNow(Date.now());
    });
    return () => {
      offShare();
      offSettings();
      offDay();
    };
  }, []);

  const day = wakeTime === null ? null : sharingDay(now, wakeTime);
  const days = state?.days;
  const zeroDays = state?.zeroDays;

  useEffect(() => {
    if (!day || days === undefined || !zeroDays) return;
    let cancelled = false;
    void readSnapshot(day, { days, zeroDays }).then((result) => {
      if (cancelled) return;
      setSnapshot(result);
      setPreviewError(false);
    }).catch(() => {
      if (!cancelled) setPreviewError(true);
    });
    return () => { cancelled = true; };
  }, [day, days, zeroDays]);

  async function update(action: ShareAction, success = "") {
    setBusy(true);
    setFeedback("");
    try {
      await sendCommand({ type: "share:update", ...action });
      setFeedback(success);
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : "Could not save sharing settings.");
    } finally {
      setBusy(false);
    }
  }

  async function enable(serverUrl: string) {
    if (!nativeConsent && !window.confirm(
      `Publish your dates and daily tracked minutes publicly through ${serverUrl}?`,
    )) return;
    setBusy(true);
    setFeedback("");
    try {
      if (nativeConsent && !await requestShareConsent()) {
        setFeedback("Allow data sharing in Firefox to publish your widget.");
        return;
      }
      await update({ action: "enabled", enabled: true });
    } catch {
      setFeedback("Could not request Firefox's publishing permission.");
    } finally {
      setBusy(false);
    }
  }

  if (!state) return <section><p>Loading sharing settings…</p></section>;

  const server = state.serverUrl || DEFAULT_SHARE_SERVER;
  const canChangeServer = !state.enabled && !state.pendingUnpublish && !state.replacementToken;
  const publishedId = state.enabled && state.lastPublishedAt !== null ? state.credentials?.publicId : undefined;
  const embed = widgetEmbed(server, publishedId ?? "PUBLIC_WIDGET_ID", state);
  const dirty = state.css !== cssDraft || (canChangeServer && state.serverUrl !== serverDraft);
  const publishLabel = state.lastPublishedAt === null
    ? "Publish pending."
    : `Last published ${new Date(state.lastPublishedAt).toLocaleString()}.`;
  const syncStatus = state.pendingUnpublish
    ? (state.lastPublishedDay === null ? null : "Unpublish pending. The widget may remain visible until the server is reached.")
    : state.enabled
    ? publishLabel
    : state.replacementToken
    ? "Write token rotation pending."
    : null;

  return (
    <section class="share-page">
      <h2 class="scrulk-section-title dashboard-section-title">Share</h2>
      <p>
        You can publicly share your most recent tracked site usage as a widget. This only publishes
        your average usage and daily usage for the past {state.days} days.
      </p>

      <div class="share-controls">
        <div class="share-actions">
          <button
            type="button"
            disabled={busy || (!state.enabled && (state.pendingUnpublish || nativeConsent === null))}
            onClick={() => state.enabled
              ? void update({ action: "enabled", enabled: false })
              : void enable(server)}
          >
            {state.enabled ? "Turn off sharing" : "Turn on sharing"}
          </button>
        </div>
        {syncStatus && (
          <p id="share-publish-status">
            <span role="status">{syncStatus}</span>
            {" "}
            <a
              href="#share-publish-status"
              class="share-sync-link"
              aria-disabled={busy || undefined}
              onClick={(event) => {
                event.preventDefault();
                if (!busy) void update({ action: "publish" });
              }}
            >
              Sync now
            </a>
          </p>
        )}
        {syncStatus && state.error && <p role="status">{state.error}</p>}
      </div>

      <div class="share-preview">
        <h3>Preview widget</h3>
        {previewError ? <p>Could not read usage history.</p>
          : snapshot ? <WidgetPreview snapshot={snapshot} css={cssDraft} days={state.days} poweredBy={state.poweredBy} />
          : <p>Loading completed wake-days…</p>}
      </div>

      <div class="share-controls">
        <h3>Customize widget</h3>
        <div class="share-choice" role="group" aria-label="Widget period">
          {([7, 30] as const).map((period) => (
            <button
              key={period}
              type="button"
              aria-pressed={state.days === period}
              disabled={busy}
              onClick={() => void update({ action: "preferences", patch: { days: period } })}
            >
              {period} days
            </button>
          ))}
        </div>
        <label class="share-check">
          <input
            type="checkbox"
            checked={state.poweredBy}
            disabled={busy}
            onChange={(event) => void update({ action: "preferences", patch: { poweredBy: event.currentTarget.checked } })}
          />
          Show “Scroll Unlock” link
        </label>
      </div>

      <div class="share-controls">
        <h3>Embed code</h3>
        {!publishedId && (
          <p>{state.enabled
            ? "The embed code is available after the first successful publish."
            : "Turn on sharing to copy the embed code."}</p>
        )}
        <button
          type="button"
          class="share-embed-code"
          disabled={!publishedId}
          aria-label="Copy widget embed code"
          title={publishedId ? "Click to copy the widget embed code" : undefined}
          onClick={() => void navigator.clipboard.writeText(embed)
            .then(() => setFeedback("Embed code copied."))
            .catch(() => setFeedback("Clipboard unavailable. Select and copy the embed code."))}
        >
          <code>{embed}</code>
        </button>
      </div>
      <p class="share-feedback" role="status">{feedback}</p>

      <details class="share-advanced">
        <summary>Advanced customization</summary>
        <form
          class="share-controls"
          onSubmit={(event) => {
            event.preventDefault();
            void update({
              action: "preferences",
              patch: { css: cssDraft, ...(canChangeServer ? { serverUrl: serverDraft } : {}) },
            }, "Advanced settings saved.");
          }}
        >
          <label class="share-field">
            <span>Custom CSS</span>
            <textarea
              rows={5}
              spellcheck={false}
              value={cssDraft}
              placeholder={".scroll-unlock-widget {\n  --scroll-unlock-heat-4: #3455b5;\n}"}
              onInput={(event) => setCssDraft(event.currentTarget.value)}
            />
            <small>Included in the copied embed. Replace the embed on your site after changing your CSS.</small>
          </label>
          <label class="share-field">
            <span>Sharing server</span>
            <input
              type="text"
              inputMode="url"
              value={canChangeServer ? serverDraft : server}
              placeholder={DEFAULT_SHARE_SERVER}
              disabled={!canChangeServer}
              onInput={(event) => setServerDraft(event.currentTarget.value)}
            />
            {!canChangeServer && <small>Turn off sharing and finish unpublishing to change servers.</small>}
          </label>
          <div class="share-actions">
            <button type="submit" disabled={busy || !dirty}>Save advanced settings</button>
            {state.pendingUnpublish && (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  if (window.confirm("The old widget may remain visible until its server expires it. Stop trying to unpublish and clear this widget’s credentials?")) {
                    void update({ action: "stop-unpublishing" });
                  }
                }}
              >
                Stop trying to unpublish
              </button>
            )}
          </div>
        </form>
        {state.credentials && (
          <div class="share-controls share-credentials">
            <div class="share-field">
              <label for="share-write-token">Private write token</label>
              <input
                id="share-write-token"
                aria-describedby="share-write-token-help"
                type={showToken ? "text" : "password"}
                readOnly
                value={state.credentials.token}
              />
              <small id="share-write-token-help">
                Scroll Unlock uses this secret to publish, update, or remove your widget. Keep it private.
              </small>
            </div>
            <div class="share-actions">
              <button type="button" onClick={() => setShowToken((shown) => !shown)}>
                {showToken ? "Hide token" : "Show token"}
              </button>
              <button
                type="button"
                disabled={busy || Boolean(state.replacementToken)}
                onClick={() => void update({ action: "rotate-token" })}
              >
                {state.replacementToken ? "Rotating token…" : "Rotate write token"}
              </button>
              <button
                type="button"
                disabled={busy || !state.enabled}
                onClick={() => {
                  if (window.confirm("Resetting the link will remove the old widget. Replace the embed code on each site afterward.")) {
                    void update({ action: "reset-link" });
                  }
                }}
              >
                Reset embed link
              </button>
            </div>
          </div>
        )}
      </details>
    </section>
  );
}

function WidgetPreview(
  { snapshot, css, days, poweredBy }: WidgetOptions & { snapshot: WidgetSnapshot; css: string },
) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const host = ref.current;
    if (!host) return;
    const shadow = host.shadowRoot ?? host.attachShadow({ mode: "open" });
    const styles = document.createElement("style");
    styles.textContent = widgetCss;
    const overrides = document.createElement("style");
    overrides.textContent = css;
    const mount = document.createElement("div");
    renderWidget(mount, snapshot, { days, poweredBy });
    shadow.replaceChildren(styles, overrides, mount);
  }, [snapshot, css, days, poweredBy]);
  return <div class="share-preview-widget" ref={ref} />;
}
