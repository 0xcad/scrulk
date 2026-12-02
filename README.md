# Scroll Unlock (ScrUlk)

Scroll Unlock is a cross-browser extension that helps you notice and reduce time
spent on websites you flag. It adds a usage clock, breaktime alerts, a tab limit,
a regret survey, and a sleep-time countdown. You can optionally publish your
tracked usage as a widget for your website.

## Develop

The npm workspaces share the root lockfile. The browser extension lives in
`extension/`, the HTTP and SQLite service in `server/`, and the shared widget
renderer in `widget/`. Use Node.js 22 (22.13 or newer).

```sh
npm ci
npm run dev           # Vite + crxjs HMR
npm run dev:all       # Local share API and Firefox build watcher in mprocs
npm run build         # Chrome build in extension/dist/
npm run check         # Extension lint, tests and builds, plus share server tests
```

**Firefox 115 or later**

1. Run `npm run build:watch` while editing, or `npm run build:firefox` for a complete build.
2. Open `about:debugging#/runtime/this-firefox`.
3. Choose **Load Temporary Add-on** and select `extension/dist/manifest.json`.

After a rebuild, use **Reload** in `about:debugging` and refresh the page
if you changed the content script.

**Chrome or Chromium**

1. Run `npm run build`.
2. Open `chrome://extensions` and enable **Developer mode**.
3. Choose **Load unpacked** and select `extension/dist/`.

## Test the widget locally

1. Start the service with `npm run dev:server` or with
   `docker compose up -d --build --wait`. Check it at
   `http://127.0.0.1:8787/healthz`.
2. In the extension dashboard, open **Share → Advanced customization**, set the sharing
   server to `http://127.0.0.1:8787`, and save. You can also set
   `SCRULK_SHARE_SERVER=http://127.0.0.1:8787` when building the extension to
   make it the default.
3. Choose a period and select **Turn on sharing**. After the first publish, click the
   block under **Embed code** to copy it into an HTML page. To test a separate
   origin, serve that page with `python3 -m http.server 8788 --bind 127.0.0.1`.
4. Enter custom CSS under **Advanced customization**. The preview shows the draft,
   and the copied snippet includes the saved CSS in a style block. The widget adapts
   to light and dark color schemes.

The widget counts only completed wake-days. Days with unknown usage show
“No data” and are excluded from the average. The extension sends dates and tracked
minutes rounded to the nearest minute for the selected window. The public URL
is readable by anyone who has it. The snippet keeps its period and attribution
settings in the URL fragment. It defaults to 7 days with attribution. A 30-day
embed can show only the rows you have published, with unpublished days shown as
“No data.”

The private write token stays in the extension and is sent only to the configured
sharing server.
Turning sharing off schedules removal on the server. If the old server is
permanently unreachable, **Stop trying to unpublish** under Advanced customization clears that
widget's local credentials so you can switch servers. The old widget may remain
visible until its server expires it.

## Host the share server

The container serves HTTP and stores SQLite in the named `share-data` volume.
It expects one service replica per database. Compose binds port 8787 to loopback
for a proxy running on the same host. Set `SCRULK_SERVER_PORT` to choose a
different loopback port. Point Caddy, nginx, or another reverse proxy at that
port and serve the site over HTTPS on its own origin. A proxy in another container
can instead use the Compose network and the address `share:8787`.

A new publish replaces the previous snapshot. Stale snapshots stop being
served after 45 days and the application clears them during periodic cleanup.
Token hashes and the identity needed to reuse an embed stay in SQLite. If needed,
set the container's `WIDGET_TTL_DAYS` to override the 45-day period. Before making
a service public, configure your proxy's rate limits for
`/api/v1/owners/` and avoid logging authorization headers or request bodies.

To run a published image, use these Compose commands with
`SCRULK_SERVER_IMAGE` set to the image tag or digest.

```sh
docker compose pull share
docker compose up -d --no-build --wait share
```

The built-in sharing server is `https://scrulk.0xc.ad`. Deploy the app there
before publishing with that default. Set the GitHub Actions repository variable
`SCRULK_SHARE_SERVER` to override it in Firefox packages. People can still choose a
different server in **Advanced customization**.

## Host widget assets separately

The embed loads `v1.js` and `v1.css` from the sharing server by default.
To host the files elsewhere, copy the contents of the running server's
`/widget/v1.js` and `/widget/v1.css` endpoints to your site,
[GitHub Pages](https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages),
or a CDN. Point the snippet's `script` and `link` at those files and keep
`data-scroll-unlock-url` pointed at the sharing API.

Set `SCRULK_WIDGET_ASSETS` to the directory containing `v1.js` and `v1.css` to bake
that asset host into new snippets. The Firefox workflow reads the GitHub Actions
repository variable of the same name. A cross-origin asset host needs to allow
the JavaScript module through CORS and serve it with a JavaScript MIME type.
GitHub repository file-view URLs serve HTML. GitHub Pages publishes the files
as web assets.

## GitHub Actions

**Check** and **Publish share server** are paused. To enable either workflow,
remove the `.disabled` suffix from its file in `.github/workflows/`.

- **Check** runs the workspace checks and smoke-tests the Compose service.
- **Publish share server** publishes GHCR images on default-branch changes to
  server or widget files. It writes a commit tag and a `latest` tag. Set the GHCR
  package to public to let self-hosters pull without credentials.
- **Build Firefox extension** produces an unsigned ZIP artifact on
  `extension-v*` tags or manual runs. Submit it to AMO for review and signing.
  The manifest declares optional browsing-activity transmission for Share.
  Confirm the classification for rounded, domain-free totals during AMO review.

The server workflow can also deploy over SSH. Install `compose.yml` on the host
and make sure the deployment account can run Compose and pull from GHCR. Set the
repository variable `SCRULK_AUTO_DEPLOY` to `true`. In the GitHub `production`
environment, set the variables `SCRULK_DEPLOY_HOST`, `SCRULK_DEPLOY_USER`, and
`SCRULK_DEPLOY_DIR`, and the secrets `SCRULK_DEPLOY_SSH_KEY` and
`SCRULK_DEPLOY_KNOWN_HOSTS`. Each deployment pulls the exact digest the workflow
published and waits for the health check. To roll back, run the same Compose
commands with the previous digest.

## License

Scroll Unlock is licensed under the GNU General Public License, version 3.
