import { readFileSync } from "node:fs";
import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { isSnapshot, WIDGET_BOOTSTRAP } from "../widget/widget-v1.js";

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const TOKEN = /^[a-f0-9]{64}$/;
const MAX_BODY = 8 * 1024;
const ASSETS = new Map([
  ["/widget/v1.js", [readFileSync(new URL("../widget/widget-v1.js", import.meta.url), "utf8") + WIDGET_BOOTSTRAP, "text/javascript"]],
  ["/widget/v1.css", [readFileSync(new URL("../widget/widget-v1.css", import.meta.url)), "text/css"]],
]);

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function sendJson(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

function hash(token) {
  return createHash("sha256").update(token).digest();
}

function matches(stored, candidate) {
  return timingSafeEqual(stored, hash(candidate));
}

async function readJson(request) {
  if (request.headers["content-type"]?.split(";")[0].trim() !== "application/json") {
    throw new RequestError(415, "Expected JSON");
  }
  let bytes = 0;
  const chunks = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > MAX_BODY) throw new RequestError(413, "Request too large");
    chunks.push(chunk);
  }
  try {
    const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (payload && typeof payload === "object" && !Array.isArray(payload)) return payload;
  } catch {
    // A malformed body receives the same response as an unexpected JSON value.
  }
  throw new RequestError(400, "Invalid JSON body");
}

function serializeSnapshot({ entries }) {
  return JSON.stringify({ entries: entries.map(({ date, minutes }) => ({ date, minutes })) });
}

export function createShareServer({
  databasePath,
  now = Date.now,
  ttlMs = 45 * 86_400_000,
}) {
  const db = new DatabaseSync(databasePath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA secure_delete = ON;
    CREATE TABLE IF NOT EXISTS widgets (
      owner_id TEXT PRIMARY KEY,
      token_hash BLOB NOT NULL,
      public_id TEXT UNIQUE,
      version INTEGER NOT NULL DEFAULT 0,
      snapshot TEXT,
      published_at INTEGER
    ) STRICT;
  `);
  const readOwner = db.prepare("SELECT token_hash, version FROM widgets WHERE owner_id = ?");
  const claimOwner = db.prepare("INSERT INTO widgets (owner_id, token_hash) VALUES (?, ?)");
  const getPublic = db.prepare("SELECT snapshot FROM widgets WHERE public_id = ? AND published_at > ?");
  const updateToken = db.prepare("UPDATE widgets SET token_hash = ? WHERE owner_id = ?");
  const publish = db.prepare(`
    UPDATE widgets SET public_id = ?, version = ?, snapshot = ?, published_at = ? WHERE owner_id = ?
  `);
  const unpublish = db.prepare(`
    UPDATE widgets SET version = ?, snapshot = NULL, published_at = NULL WHERE owner_id = ?
  `);
  const expire = db.prepare("UPDATE widgets SET snapshot = NULL, published_at = NULL WHERE published_at <= ?");
  const prune = () => expire.run(now() - ttlMs);
  prune();
  const cleanup = setInterval(prune, 60 * 60_000).unref();

  async function mutate(request, response, ownerId, rotating) {
    const token = request.headers.authorization?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
    if (!token) throw new RequestError(401, "Write token required");
    const body = await readJson(request);
    const owner = readOwner.get(ownerId);
    if (rotating) {
      if (typeof body.token !== "string" || !TOKEN.test(body.token)) {
        throw new RequestError(400, "Invalid replacement token");
      }
      if (owner && !matches(owner.token_hash, token) && !matches(owner.token_hash, body.token)) {
        throw new RequestError(401, "Invalid write token");
      }
      if (owner) updateToken.run(hash(body.token), ownerId);
      else claimOwner.run(ownerId, hash(body.token));
    } else {
      if (!Number.isSafeInteger(body.version) || body.version <= 0) {
        throw new RequestError(400, "Invalid snapshot version");
      }
      if (owner && !matches(owner.token_hash, token)) {
        throw new RequestError(401, "Invalid write token");
      }
      if (owner && body.version < owner.version) {
        throw new RequestError(409, "A newer snapshot was received");
      }
      if (request.method === "PUT") {
        if (typeof body.publicSeed !== "string" || !UUID.test(body.publicSeed) || !isSnapshot(body.snapshot)) {
          throw new RequestError(400, "Invalid widget snapshot");
        }
      }
      if (!owner) claimOwner.run(ownerId, hash(token));
      if (request.method === "PUT") {
        const publicId = hash(ownerId + ":" + body.publicSeed).toString("hex");
        publish.run(publicId, body.version, serializeSnapshot(body.snapshot), now(), ownerId);
      } else {
        unpublish.run(body.version, ownerId);
      }
    }
    response.writeHead(204).end();
  }

  const server = createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    try {
      const path = request.url?.split("?")[0] ?? "";
      const reading = request.method === "GET" || request.method === "HEAD";
      if (reading && path === "/healthz") {
        db.prepare("SELECT 1 FROM widgets LIMIT 1").get();
        sendJson(response, 200, { ok: true });
        return;
      }
      const asset = reading && ASSETS.get(path);
      if (asset) {
        const [body, type] = asset;
        response.writeHead(200, {
          "Content-Type": type + "; charset=utf-8",
          "Cache-Control": "public, max-age=3600",
          "Access-Control-Allow-Origin": "*",
        });
        response.end(body);
        return;
      }
      const publicMatch = /^\/api\/v1\/widgets\/([^/]+)$/.exec(path);
      if (reading && publicMatch) {
        response.setHeader("Access-Control-Allow-Origin", "*");
        const [, publicId] = publicMatch;
        const row = TOKEN.test(publicId) && getPublic.get(publicId, now() - ttlMs);
        if (!row) throw new RequestError(404, "Widget unavailable");
        const { entries } = JSON.parse(row.snapshot);
        sendJson(response, 200, { entries });
        return;
      }
      const ownerMatch = /^\/api\/v1\/owners\/([^/]+)(\/token)?$/.exec(path);
      if (ownerMatch && UUID.test(ownerMatch[1])) {
        const rotating = Boolean(ownerMatch[2]);
        if (rotating ? request.method === "PUT" : ["PUT", "DELETE"].includes(request.method)) {
          await mutate(request, response, ownerMatch[1], rotating);
          return;
        }
      }
      throw new RequestError(404, "Not found");
    } catch (error) {
      if (error instanceof RequestError) {
        if (error.status === 413) response.setHeader("Connection", "close");
        sendJson(response, error.status, { error: error.message });
        return;
      }
      console.error("Share service request failed", error);
      sendJson(response, 500, { error: "Could not process request" });
    }
  });
  server.once("close", () => {
    clearInterval(cleanup);
    db.close();
  });
  return server;
}
