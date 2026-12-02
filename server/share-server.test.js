import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { makeSnapshot } from "../widget/widget-v1.js";
import { createShareServer } from "./share-server.js";

const DAY = 86_400_000;
const publicId = (owner, seed) => createHash("sha256").update(owner + ":" + seed).digest("hex");
const newToken = () => randomBytes(32).toString("hex");

test("publishes only public totals, preserves embeds across token rotation, and expires snapshots", async () => {
  const directory = await mkdtemp(join(tmpdir(), "scrulk-share-test-"));
  const databasePath = join(directory, "test.sqlite");
  let now = Date.UTC(2026, 11, 2);
  let server;

  const start = async () => {
    server = createShareServer({ databasePath, now: () => now });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const base = "http://127.0.0.1:" + server.address().port;
    return {
      base,
      write: (owner, token, body, method = "PUT", route = "") => fetch(base + "/api/v1/owners/" + owner + route, {
        method,
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
        body: JSON.stringify(body),
      }),
      read: (id) => fetch(base + "/api/v1/widgets/" + id, {
        headers: { Origin: "https://example.net" },
      }),
    };
  };

  try {
    let { base, write, read } = await start();
    const owner = randomUUID();
    const token = newToken();
    const seed = randomUUID();
    const id = publicId(owner, seed);
    const snapshot = makeSnapshot("2026-12-02", 7, new Map([["2026-12-01", 900_000]]));
    assert.equal((await fetch(base + "/healthz")).status, 200);
    const script = await fetch(base + "/widget/v1.js");
    assert.match(script.headers.get("content-type"), /javascript/);
    assert.equal(script.headers.get("access-control-allow-origin"), "*");
    assert.match(await script.text(), /loadWidgets\(\);\s*$/);
    const css = await fetch(base + "/widget/v1.css");
    assert.equal(css.status, 200);
    assert.match(await css.text(), /prefers-color-scheme: dark/);
    assert.equal((await read(id)).status, 404);
    assert.equal((await write(owner, token, { version: 1, publicSeed: seed, snapshot: { entries: snapshot.entries.slice(1) } })).status, 400);
    assert.equal((await write(owner, token, {
      version: 1, publicSeed: seed, css: "private", snapshot: {
        days: 7, poweredBy: false, notes: "private",
        entries: snapshot.entries.map((entry) => ({ ...entry, domain: "private.test" })),
      },
    })).status, 204);
    const visible = await read(id);
    assert.equal(visible.headers.get("access-control-allow-origin"), "*");
    assert.equal(visible.headers.get("cache-control"), "no-store");
    assert.deepEqual(await visible.json(), snapshot);
    assert.equal((await write(owner, newToken(), { version: 2 }, "DELETE")).status, 401);

    const replacement = newToken();
    assert.equal((await write(owner, token, { token: replacement }, "PUT", "/token")).status, 204);
    assert.equal((await write(owner, token, { token: replacement }, "PUT", "/token")).status, 204);
    assert.equal((await read(id)).status, 200);
    assert.equal((await write(owner, token, { version: 2 }, "DELETE")).status, 401);

    const newSeed = randomUUID();
    const newId = publicId(owner, newSeed);
    assert.equal((await write(owner, replacement, { version: 2, publicSeed: newSeed, snapshot })).status, 204);
    assert.equal((await read(id)).status, 404);
    assert.equal((await read(newId)).status, 200);
    assert.equal((await write(owner, replacement, { version: 3 }, "DELETE")).status, 204);
    assert.equal((await read(newId)).status, 404);
    assert.equal((await write(owner, replacement, { version: 2, publicSeed: newSeed, snapshot })).status, 409);
    assert.equal((await write(owner, replacement, { version: 4, publicSeed: newSeed, snapshot })).status, 204);

    server.close();
    await once(server, "close");
    const db = new DatabaseSync(databasePath, { readOnly: true });
    try {
      const row = db.prepare("SELECT snapshot FROM widgets WHERE public_id = ?").get(newId);
      assert.deepEqual(JSON.parse(row.snapshot), snapshot);
    } finally {
      db.close();
    }
    ({ write, read } = await start());
    assert.deepEqual(await (await read(newId)).json(), snapshot);
    now += 45 * DAY;
    assert.equal((await read(newId)).status, 404);
    assert.equal((await write(owner, replacement, { version: 5, publicSeed: newSeed, snapshot })).status, 204);
    assert.equal((await read(newId)).status, 200);
  } finally {
    if (server?.listening) {
      server.close();
      await once(server, "close");
    }
    await rm(directory, { recursive: true, force: true });
  }
});

test("unpublish fences off a delayed first upload", async () => {
  const server = createShareServer({ databasePath: ":memory:" });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const owner = randomUUID();
    const token = newToken();
    const seed = randomUUID();
    const base = "http://127.0.0.1:" + server.address().port;
    const url = base + "/api/v1/owners/" + owner;
    const headers = { "Content-Type": "application/json", Authorization: "Bearer " + token };
    const stop = await fetch(url, { method: "DELETE", headers, body: JSON.stringify({ version: 2 }) });
    assert.equal(stop.status, 204);
    const delayed = await fetch(url, { method: "PUT", headers, body: JSON.stringify({
      version: 1, publicSeed: seed, snapshot: makeSnapshot("2026-12-02", 7, new Map()),
    }) });
    assert.equal(delayed.status, 409);
    assert.equal((await fetch(base + "/api/v1/widgets/" + publicId(owner, seed))).status, 404);
  } finally {
    server.close();
    await once(server, "close");
  }
});
