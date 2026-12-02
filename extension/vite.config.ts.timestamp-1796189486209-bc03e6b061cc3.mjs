// vite.config.ts
import { defineConfig } from "file:///home/pine/code/scrulk/project/node_modules/vite/dist/node/index.js";
import preact from "file:///home/pine/code/scrulk/project/node_modules/@preact/preset-vite/dist/esm/index.mjs";
import { crx } from "file:///home/pine/code/scrulk/project/node_modules/@crxjs/vite-plugin/dist/index.mjs";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

// manifest.config.ts
import { defineManifest } from "file:///home/pine/code/scrulk/project/node_modules/@crxjs/vite-plugin/dist/index.mjs";

// src/shared/extensionPages.ts
var EXTENSION_PAGES = {
  camera: "src/camera/index.html",
  gateway: "src/gateway/index.html",
  survey: "src/survey/index.html"
};

// manifest.config.ts
var manifest_config_default = defineManifest({
  manifest_version: 3,
  name: "Scroll Unlock",
  short_name: "ScrUlk",
  description: "Yet another digital wellness tool, but this is the one that works for me. Get unlocked.",
  version: "0.1.0",
  // webNavigation lets the background intercept top-frame navigations to
  // tracked hosts and route them through the global access page.
  permissions: [
    "storage",
    "tabs",
    "alarms",
    "idle",
    "webNavigation",
    "sessions",
    "declarativeNetRequestWithHostAccess"
  ],
  // The universal content script mounts top-level features on every page and
  // installs only the Peek link lock in explicitly named subframes.
  host_permissions: ["<all_urls>"],
  content_scripts: [
    {
      matches: ["<all_urls>"],
      js: ["src/content/index.tsx"],
      run_at: "document_idle",
      // Subframes bail immediately unless they are a named Peek frame, where
      // the content script installs only the document-navigation link lock.
      all_frames: true
    }
  ],
  action: {
    default_title: "Scroll Unlock",
    default_popup: "src/popup/index.html",
    default_icon: {
      "16": "src/assets/icon-inactive-16.png",
      "32": "src/assets/icon-inactive-32.png",
      "48": "src/assets/icon-inactive-48.png",
      "128": "src/assets/icon-inactive-128.png"
    }
  },
  options_ui: {
    page: "src/options/index.html",
    open_in_tab: true
  },
  // The survey page is opened in a tab via browser.tabs.create + getURL. Listed
  // here so crxjs treats it as an entry HTML and bundles it; web_accessible
  // makes the moz-extension:// URL loadable from a fresh tab.
  web_accessible_resources: [
    {
      resources: [
        EXTENSION_PAGES.survey,
        EXTENSION_PAGES.gateway
      ],
      matches: ["<all_urls>"]
    }
  ],
  icons: {
    "16": "src/assets/icon-inactive-16.png",
    "32": "src/assets/icon-inactive-32.png",
    "48": "src/assets/icon-inactive-48.png",
    "128": "src/assets/icon-inactive-128.png"
  },
  background: {
    // Chrome uses service_worker. Firefox MV3 only honors background.scripts;
    // the `scripts` key is injected by the post-build manifest fixup because
    // crxjs strips unknown keys here.
    service_worker: "src/background/index.ts",
    type: "module"
  },
  browser_specific_settings: {
    gecko: {
      id: "scrulk@local",
      strict_min_version: "115.0",
      data_collection_permissions: {
        required: ["none"],
        optional: ["browsingActivity"]
      }
    }
  }
});

// vite.config.ts
var __vite_injected_original_dirname = "/home/pine/code/scrulk/project/extension";
function manifestFixups() {
  const isFirefox = process.env["BROWSER"] === "firefox";
  return {
    name: "scrulk:manifest-fixups",
    apply: "build",
    closeBundle() {
      const manifestPath = resolve("dist", "manifest.json");
      const m = JSON.parse(readFileSync(manifestPath, "utf8"));
      let changed = false;
      if (isFirefox) {
        const sw = m.background?.service_worker;
        if (sw && !m.background.scripts) {
          m.background.scripts = [sw];
          delete m.background.service_worker;
          changed = true;
        }
      }
      if (Array.isArray(m.web_accessible_resources)) {
        for (const entry of m.web_accessible_resources) {
          if (entry && typeof entry === "object" && "use_dynamic_url" in entry) {
            delete entry.use_dynamic_url;
            changed = true;
          }
        }
      }
      if (changed) {
        writeFileSync(manifestPath, JSON.stringify(m, null, 2));
      }
    }
  };
}
var vite_config_default = defineConfig({
  define: {
    __SCRULK_DEBUG__: JSON.stringify(process.env["SCRULK_DEBUG"] === "1"),
    __SCRULK_SHARE_SERVER__: JSON.stringify(process.env["SCRULK_SHARE_SERVER"] || "https://scrulk.0xc.ad"),
    __SCRULK_WIDGET_ASSETS__: JSON.stringify(process.env["SCRULK_WIDGET_ASSETS"]?.trim().replace(/\/+$/, "") || "")
  },
  plugins: [preact(), crx({ manifest: manifest_config_default }), manifestFixups()],
  build: {
    target: "es2022",
    sourcemap: true,
    // setIcon needs real file paths in MV3, not data URLs — keep PNGs as files.
    assetsInlineLimit: 0,
    // The survey page isn't referenced by manifest entry points (popup,
    // options, background); it's opened via tabs.create + getURL. Register
    // it as an extra HTML input so Vite/crxjs bundles its scripts and CSS.
    rollupOptions: {
      input: {
        survey: resolve(__vite_injected_original_dirname, EXTENSION_PAGES.survey),
        gateway: resolve(__vite_injected_original_dirname, EXTENSION_PAGES.gateway),
        camera: resolve(__vite_injected_original_dirname, EXTENSION_PAGES.camera)
      }
    }
  },
  server: {
    port: 5173,
    strictPort: true,
    hmr: { port: 5173 }
  }
});
export {
  vite_config_default as default
};
//# sourceMappingURL=data:application/json;base64,ewogICJ2ZXJzaW9uIjogMywKICAic291cmNlcyI6IFsidml0ZS5jb25maWcudHMiLCAibWFuaWZlc3QuY29uZmlnLnRzIiwgInNyYy9zaGFyZWQvZXh0ZW5zaW9uUGFnZXMudHMiXSwKICAic291cmNlc0NvbnRlbnQiOiBbImNvbnN0IF9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9kaXJuYW1lID0gXCIvaG9tZS9waW5lL2NvZGUvc2NydWxrL3Byb2plY3QvZXh0ZW5zaW9uXCI7Y29uc3QgX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ZpbGVuYW1lID0gXCIvaG9tZS9waW5lL2NvZGUvc2NydWxrL3Byb2plY3QvZXh0ZW5zaW9uL3ZpdGUuY29uZmlnLnRzXCI7Y29uc3QgX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ltcG9ydF9tZXRhX3VybCA9IFwiZmlsZTovLy9ob21lL3BpbmUvY29kZS9zY3J1bGsvcHJvamVjdC9leHRlbnNpb24vdml0ZS5jb25maWcudHNcIjtpbXBvcnQgeyBkZWZpbmVDb25maWcsIHR5cGUgUGx1Z2luIH0gZnJvbSBcInZpdGVcIjtcbmltcG9ydCBwcmVhY3QgZnJvbSBcIkBwcmVhY3QvcHJlc2V0LXZpdGVcIjtcbmltcG9ydCB7IGNyeCB9IGZyb20gXCJAY3J4anMvdml0ZS1wbHVnaW5cIjtcbmltcG9ydCB7IHJlYWRGaWxlU3luYywgd3JpdGVGaWxlU3luYyB9IGZyb20gXCJub2RlOmZzXCI7XG5pbXBvcnQgeyByZXNvbHZlIH0gZnJvbSBcIm5vZGU6cGF0aFwiO1xuaW1wb3J0IG1hbmlmZXN0IGZyb20gXCIuL21hbmlmZXN0LmNvbmZpZ1wiO1xuaW1wb3J0IHsgRVhURU5TSU9OX1BBR0VTIH0gZnJvbSBcIi4vc3JjL3NoYXJlZC9leHRlbnNpb25QYWdlc1wiO1xuXG4vKipcbiAqIFBvc3QtYnVpbGQgbWFuaWZlc3QgZml4dXBzOlxuICpcbiAqIEZpcmVmb3g6IGNyeGpzIG9ubHkgZW1pdHMgYGJhY2tncm91bmQuc2VydmljZV93b3JrZXJgOyBGaXJlZm94IHJlcXVpcmVzXG4gKiBgYmFja2dyb3VuZC5zY3JpcHRzYCBpbnN0ZWFkIChzZXJ2aWNlIHdvcmtlcnMgYXJlIGJlaGluZCBhIGZsYWcpLiBBZGQgaXRcbiAqIHdoZW4gQlJPV1NFUj1maXJlZm94LlxuICpcbiAqIEZpcmVmb3g6IGNyeGpzIGluamVjdHMgYHVzZV9keW5hbWljX3VybGAgaW50byBldmVyeVxuICogYHdlYl9hY2Nlc3NpYmxlX3Jlc291cmNlc2AgZW50cnkuIFRoYXQga2V5IGlzIENocm9tZS1vbmx5OyBGaXJlZm94IGxvZ3NcbiAqIGFuIFwidW5leHBlY3RlZCBwcm9wZXJ0eVwiIHdhcm5pbmcgcGVyIGVudHJ5LiBTdHJpcCBpdCBcdTIwMTQgQ2hyb21lIHRyZWF0cyBpdHNcbiAqIGFic2VuY2UgYXMgYGZhbHNlYCwgbWF0Y2hpbmcgcHJpb3IgYmVoYXZpb3IuXG4gKi9cbmZ1bmN0aW9uIG1hbmlmZXN0Rml4dXBzKCk6IFBsdWdpbiB7XG4gIGNvbnN0IGlzRmlyZWZveCA9IHByb2Nlc3MuZW52W1wiQlJPV1NFUlwiXSA9PT0gXCJmaXJlZm94XCI7XG4gIHJldHVybiB7XG4gICAgbmFtZTogXCJzY3J1bGs6bWFuaWZlc3QtZml4dXBzXCIsXG4gICAgYXBwbHk6IFwiYnVpbGRcIixcbiAgICBjbG9zZUJ1bmRsZSgpIHtcbiAgICAgIGNvbnN0IG1hbmlmZXN0UGF0aCA9IHJlc29sdmUoXCJkaXN0XCIsIFwibWFuaWZlc3QuanNvblwiKTtcbiAgICAgIGNvbnN0IG0gPSBKU09OLnBhcnNlKHJlYWRGaWxlU3luYyhtYW5pZmVzdFBhdGgsIFwidXRmOFwiKSk7XG4gICAgICBsZXQgY2hhbmdlZCA9IGZhbHNlO1xuICAgICAgaWYgKGlzRmlyZWZveCkge1xuICAgICAgICBjb25zdCBzdyA9IG0uYmFja2dyb3VuZD8uc2VydmljZV93b3JrZXI7XG4gICAgICAgIGlmIChzdyAmJiAhbS5iYWNrZ3JvdW5kLnNjcmlwdHMpIHtcbiAgICAgICAgICBtLmJhY2tncm91bmQuc2NyaXB0cyA9IFtzd107XG4gICAgICAgICAgZGVsZXRlIG0uYmFja2dyb3VuZC5zZXJ2aWNlX3dvcmtlcjtcbiAgICAgICAgICBjaGFuZ2VkID0gdHJ1ZTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgaWYgKEFycmF5LmlzQXJyYXkobS53ZWJfYWNjZXNzaWJsZV9yZXNvdXJjZXMpKSB7XG4gICAgICAgIGZvciAoY29uc3QgZW50cnkgb2YgbS53ZWJfYWNjZXNzaWJsZV9yZXNvdXJjZXMpIHtcbiAgICAgICAgICBpZiAoZW50cnkgJiYgdHlwZW9mIGVudHJ5ID09PSBcIm9iamVjdFwiICYmIFwidXNlX2R5bmFtaWNfdXJsXCIgaW4gZW50cnkpIHtcbiAgICAgICAgICAgIGRlbGV0ZSBlbnRyeS51c2VfZHluYW1pY191cmw7XG4gICAgICAgICAgICBjaGFuZ2VkID0gdHJ1ZTtcbiAgICAgICAgICB9XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICAgIGlmIChjaGFuZ2VkKSB7XG4gICAgICAgIHdyaXRlRmlsZVN5bmMobWFuaWZlc3RQYXRoLCBKU09OLnN0cmluZ2lmeShtLCBudWxsLCAyKSk7XG4gICAgICB9XG4gICAgfSxcbiAgfTtcbn1cblxuZXhwb3J0IGRlZmF1bHQgZGVmaW5lQ29uZmlnKHtcbiAgZGVmaW5lOiB7XG4gICAgX19TQ1JVTEtfREVCVUdfXzogSlNPTi5zdHJpbmdpZnkocHJvY2Vzcy5lbnZbXCJTQ1JVTEtfREVCVUdcIl0gPT09IFwiMVwiKSxcbiAgICBfX1NDUlVMS19TSEFSRV9TRVJWRVJfXzogSlNPTi5zdHJpbmdpZnkocHJvY2Vzcy5lbnZbXCJTQ1JVTEtfU0hBUkVfU0VSVkVSXCJdIHx8IFwiaHR0cHM6Ly9zY3J1bGsuMHhjLmFkXCIpLFxuICAgIF9fU0NSVUxLX1dJREdFVF9BU1NFVFNfXzogSlNPTi5zdHJpbmdpZnkocHJvY2Vzcy5lbnZbXCJTQ1JVTEtfV0lER0VUX0FTU0VUU1wiXT8udHJpbSgpLnJlcGxhY2UoL1xcLyskLywgXCJcIikgfHwgXCJcIiksXG4gIH0sXG4gIHBsdWdpbnM6IFtwcmVhY3QoKSwgY3J4KHsgbWFuaWZlc3QgfSksIG1hbmlmZXN0Rml4dXBzKCldLFxuICBidWlsZDoge1xuICAgIHRhcmdldDogXCJlczIwMjJcIixcbiAgICBzb3VyY2VtYXA6IHRydWUsXG4gICAgLy8gc2V0SWNvbiBuZWVkcyByZWFsIGZpbGUgcGF0aHMgaW4gTVYzLCBub3QgZGF0YSBVUkxzIFx1MjAxNCBrZWVwIFBOR3MgYXMgZmlsZXMuXG4gICAgYXNzZXRzSW5saW5lTGltaXQ6IDAsXG4gICAgLy8gVGhlIHN1cnZleSBwYWdlIGlzbid0IHJlZmVyZW5jZWQgYnkgbWFuaWZlc3QgZW50cnkgcG9pbnRzIChwb3B1cCxcbiAgICAvLyBvcHRpb25zLCBiYWNrZ3JvdW5kKTsgaXQncyBvcGVuZWQgdmlhIHRhYnMuY3JlYXRlICsgZ2V0VVJMLiBSZWdpc3RlclxuICAgIC8vIGl0IGFzIGFuIGV4dHJhIEhUTUwgaW5wdXQgc28gVml0ZS9jcnhqcyBidW5kbGVzIGl0cyBzY3JpcHRzIGFuZCBDU1MuXG4gICAgcm9sbHVwT3B0aW9uczoge1xuICAgICAgaW5wdXQ6IHtcbiAgICAgICAgc3VydmV5OiByZXNvbHZlKF9fZGlybmFtZSwgRVhURU5TSU9OX1BBR0VTLnN1cnZleSksXG4gICAgICAgIGdhdGV3YXk6IHJlc29sdmUoX19kaXJuYW1lLCBFWFRFTlNJT05fUEFHRVMuZ2F0ZXdheSksXG4gICAgICAgIGNhbWVyYTogcmVzb2x2ZShfX2Rpcm5hbWUsIEVYVEVOU0lPTl9QQUdFUy5jYW1lcmEpLFxuICAgICAgfSxcbiAgICB9LFxuICB9LFxuICBzZXJ2ZXI6IHtcbiAgICBwb3J0OiA1MTczLFxuICAgIHN0cmljdFBvcnQ6IHRydWUsXG4gICAgaG1yOiB7IHBvcnQ6IDUxNzMgfSxcbiAgfSxcbn0pO1xuIiwgImNvbnN0IF9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9kaXJuYW1lID0gXCIvaG9tZS9waW5lL2NvZGUvc2NydWxrL3Byb2plY3QvZXh0ZW5zaW9uXCI7Y29uc3QgX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ZpbGVuYW1lID0gXCIvaG9tZS9waW5lL2NvZGUvc2NydWxrL3Byb2plY3QvZXh0ZW5zaW9uL21hbmlmZXN0LmNvbmZpZy50c1wiO2NvbnN0IF9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9pbXBvcnRfbWV0YV91cmwgPSBcImZpbGU6Ly8vaG9tZS9waW5lL2NvZGUvc2NydWxrL3Byb2plY3QvZXh0ZW5zaW9uL21hbmlmZXN0LmNvbmZpZy50c1wiO2ltcG9ydCB7IGRlZmluZU1hbmlmZXN0IH0gZnJvbSBcIkBjcnhqcy92aXRlLXBsdWdpblwiO1xuaW1wb3J0IHsgRVhURU5TSU9OX1BBR0VTIH0gZnJvbSBcIi4vc3JjL3NoYXJlZC9leHRlbnNpb25QYWdlc1wiO1xuXG5leHBvcnQgZGVmYXVsdCBkZWZpbmVNYW5pZmVzdCh7XG4gIG1hbmlmZXN0X3ZlcnNpb246IDMsXG4gIG5hbWU6IFwiU2Nyb2xsIFVubG9ja1wiLFxuICBzaG9ydF9uYW1lOiBcIlNjclVsa1wiLFxuICBkZXNjcmlwdGlvbjpcbiAgICBcIllldCBhbm90aGVyIGRpZ2l0YWwgd2VsbG5lc3MgdG9vbCwgYnV0IHRoaXMgaXMgdGhlIG9uZSB0aGF0IHdvcmtzIGZvciBtZS4gR2V0IHVubG9ja2VkLlwiLFxuICB2ZXJzaW9uOiBcIjAuMS4wXCIsXG5cbiAgLy8gd2ViTmF2aWdhdGlvbiBsZXRzIHRoZSBiYWNrZ3JvdW5kIGludGVyY2VwdCB0b3AtZnJhbWUgbmF2aWdhdGlvbnMgdG9cbiAgLy8gdHJhY2tlZCBob3N0cyBhbmQgcm91dGUgdGhlbSB0aHJvdWdoIHRoZSBnbG9iYWwgYWNjZXNzIHBhZ2UuXG4gIHBlcm1pc3Npb25zOiBbXG4gICAgXCJzdG9yYWdlXCIsXG4gICAgXCJ0YWJzXCIsXG4gICAgXCJhbGFybXNcIixcbiAgICBcImlkbGVcIixcbiAgICBcIndlYk5hdmlnYXRpb25cIixcbiAgICBcInNlc3Npb25zXCIsXG4gICAgXCJkZWNsYXJhdGl2ZU5ldFJlcXVlc3RXaXRoSG9zdEFjY2Vzc1wiLFxuICBdLFxuXG4gIC8vIFRoZSB1bml2ZXJzYWwgY29udGVudCBzY3JpcHQgbW91bnRzIHRvcC1sZXZlbCBmZWF0dXJlcyBvbiBldmVyeSBwYWdlIGFuZFxuICAvLyBpbnN0YWxscyBvbmx5IHRoZSBQZWVrIGxpbmsgbG9jayBpbiBleHBsaWNpdGx5IG5hbWVkIHN1YmZyYW1lcy5cbiAgaG9zdF9wZXJtaXNzaW9uczogW1wiPGFsbF91cmxzPlwiXSxcblxuICBjb250ZW50X3NjcmlwdHM6IFtcbiAgICB7XG4gICAgICBtYXRjaGVzOiBbXCI8YWxsX3VybHM+XCJdLFxuICAgICAganM6IFtcInNyYy9jb250ZW50L2luZGV4LnRzeFwiXSxcbiAgICAgIHJ1bl9hdDogXCJkb2N1bWVudF9pZGxlXCIsXG4gICAgICAvLyBTdWJmcmFtZXMgYmFpbCBpbW1lZGlhdGVseSB1bmxlc3MgdGhleSBhcmUgYSBuYW1lZCBQZWVrIGZyYW1lLCB3aGVyZVxuICAgICAgLy8gdGhlIGNvbnRlbnQgc2NyaXB0IGluc3RhbGxzIG9ubHkgdGhlIGRvY3VtZW50LW5hdmlnYXRpb24gbGluayBsb2NrLlxuICAgICAgYWxsX2ZyYW1lczogdHJ1ZSxcbiAgICB9LFxuICBdLFxuXG4gIGFjdGlvbjoge1xuICAgIGRlZmF1bHRfdGl0bGU6IFwiU2Nyb2xsIFVubG9ja1wiLFxuICAgIGRlZmF1bHRfcG9wdXA6IFwic3JjL3BvcHVwL2luZGV4Lmh0bWxcIixcbiAgICBkZWZhdWx0X2ljb246IHtcbiAgICAgIFwiMTZcIjogXCJzcmMvYXNzZXRzL2ljb24taW5hY3RpdmUtMTYucG5nXCIsXG4gICAgICBcIjMyXCI6IFwic3JjL2Fzc2V0cy9pY29uLWluYWN0aXZlLTMyLnBuZ1wiLFxuICAgICAgXCI0OFwiOiBcInNyYy9hc3NldHMvaWNvbi1pbmFjdGl2ZS00OC5wbmdcIixcbiAgICAgIFwiMTI4XCI6IFwic3JjL2Fzc2V0cy9pY29uLWluYWN0aXZlLTEyOC5wbmdcIixcbiAgICB9LFxuICB9LFxuXG4gIG9wdGlvbnNfdWk6IHtcbiAgICBwYWdlOiBcInNyYy9vcHRpb25zL2luZGV4Lmh0bWxcIixcbiAgICBvcGVuX2luX3RhYjogdHJ1ZSxcbiAgfSxcblxuICAvLyBUaGUgc3VydmV5IHBhZ2UgaXMgb3BlbmVkIGluIGEgdGFiIHZpYSBicm93c2VyLnRhYnMuY3JlYXRlICsgZ2V0VVJMLiBMaXN0ZWRcbiAgLy8gaGVyZSBzbyBjcnhqcyB0cmVhdHMgaXQgYXMgYW4gZW50cnkgSFRNTCBhbmQgYnVuZGxlcyBpdDsgd2ViX2FjY2Vzc2libGVcbiAgLy8gbWFrZXMgdGhlIG1vei1leHRlbnNpb246Ly8gVVJMIGxvYWRhYmxlIGZyb20gYSBmcmVzaCB0YWIuXG4gIHdlYl9hY2Nlc3NpYmxlX3Jlc291cmNlczogW1xuICAgIHtcbiAgICAgIHJlc291cmNlczogW1xuICAgICAgICBFWFRFTlNJT05fUEFHRVMuc3VydmV5LFxuICAgICAgICBFWFRFTlNJT05fUEFHRVMuZ2F0ZXdheSxcbiAgICAgIF0sXG4gICAgICBtYXRjaGVzOiBbXCI8YWxsX3VybHM+XCJdLFxuICAgIH0sXG4gIF0sXG5cbiAgaWNvbnM6IHtcbiAgICBcIjE2XCI6IFwic3JjL2Fzc2V0cy9pY29uLWluYWN0aXZlLTE2LnBuZ1wiLFxuICAgIFwiMzJcIjogXCJzcmMvYXNzZXRzL2ljb24taW5hY3RpdmUtMzIucG5nXCIsXG4gICAgXCI0OFwiOiBcInNyYy9hc3NldHMvaWNvbi1pbmFjdGl2ZS00OC5wbmdcIixcbiAgICBcIjEyOFwiOiBcInNyYy9hc3NldHMvaWNvbi1pbmFjdGl2ZS0xMjgucG5nXCIsXG4gIH0sXG5cbiAgYmFja2dyb3VuZDoge1xuICAgIC8vIENocm9tZSB1c2VzIHNlcnZpY2Vfd29ya2VyLiBGaXJlZm94IE1WMyBvbmx5IGhvbm9ycyBiYWNrZ3JvdW5kLnNjcmlwdHM7XG4gICAgLy8gdGhlIGBzY3JpcHRzYCBrZXkgaXMgaW5qZWN0ZWQgYnkgdGhlIHBvc3QtYnVpbGQgbWFuaWZlc3QgZml4dXAgYmVjYXVzZVxuICAgIC8vIGNyeGpzIHN0cmlwcyB1bmtub3duIGtleXMgaGVyZS5cbiAgICBzZXJ2aWNlX3dvcmtlcjogXCJzcmMvYmFja2dyb3VuZC9pbmRleC50c1wiLFxuICAgIHR5cGU6IFwibW9kdWxlXCIsXG4gIH0sXG5cbiAgYnJvd3Nlcl9zcGVjaWZpY19zZXR0aW5nczoge1xuICAgIGdlY2tvOiB7XG4gICAgICBpZDogXCJzY3J1bGtAbG9jYWxcIixcbiAgICAgIHN0cmljdF9taW5fdmVyc2lvbjogXCIxMTUuMFwiLFxuICAgICAgZGF0YV9jb2xsZWN0aW9uX3Blcm1pc3Npb25zOiB7XG4gICAgICAgIHJlcXVpcmVkOiBbXCJub25lXCJdLFxuICAgICAgICBvcHRpb25hbDogW1wiYnJvd3NpbmdBY3Rpdml0eVwiXSxcbiAgICAgIH0sXG4gICAgfSxcbiAgfSxcbn0pO1xuIiwgImNvbnN0IF9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9kaXJuYW1lID0gXCIvaG9tZS9waW5lL2NvZGUvc2NydWxrL3Byb2plY3QvZXh0ZW5zaW9uL3NyYy9zaGFyZWRcIjtjb25zdCBfX3ZpdGVfaW5qZWN0ZWRfb3JpZ2luYWxfZmlsZW5hbWUgPSBcIi9ob21lL3BpbmUvY29kZS9zY3J1bGsvcHJvamVjdC9leHRlbnNpb24vc3JjL3NoYXJlZC9leHRlbnNpb25QYWdlcy50c1wiO2NvbnN0IF9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9pbXBvcnRfbWV0YV91cmwgPSBcImZpbGU6Ly8vaG9tZS9waW5lL2NvZGUvc2NydWxrL3Byb2plY3QvZXh0ZW5zaW9uL3NyYy9zaGFyZWQvZXh0ZW5zaW9uUGFnZXMudHNcIjtleHBvcnQgY29uc3QgRVhURU5TSU9OX1BBR0VTID0ge1xuICBjYW1lcmE6IFwic3JjL2NhbWVyYS9pbmRleC5odG1sXCIsXG4gIGdhdGV3YXk6IFwic3JjL2dhdGV3YXkvaW5kZXguaHRtbFwiLFxuICBzdXJ2ZXk6IFwic3JjL3N1cnZleS9pbmRleC5odG1sXCIsXG59IGFzIGNvbnN0O1xuXG5leHBvcnQgdHlwZSBFeHRlbnNpb25QYWdlID0gKHR5cGVvZiBFWFRFTlNJT05fUEFHRVMpW2tleW9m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
