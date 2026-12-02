import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createShareServer } from "./share-server.js";

const dataDirectory = resolve(process.env.DATA_DIR || fileURLToPath(new URL("./data", import.meta.url)));
const host = process.env.HOST || "127.0.0.1";
const port = Number(process.env.PORT || 8787);
const expiryDays = Number(process.env.WIDGET_TTL_DAYS || 45);
if (!Number.isInteger(expiryDays) || expiryDays < 1 || expiryDays > 365) {
  throw new Error("WIDGET_TTL_DAYS must be an integer between 1 and 365");
}
mkdirSync(dataDirectory, { recursive: true });
const server = createShareServer({
  databasePath: resolve(dataDirectory, "widgets.sqlite"),
  ttlMs: expiryDays * 86_400_000,
});
server.listen(port, host, () => console.log(`Scroll Unlock share service listening on ${host}:${port}`));
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => server.close());
