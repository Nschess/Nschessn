"use strict";

// Owner-operated, loopback-only frontend for controlled two-account acceptance.
// It never connects to Supabase itself and never reads or exposes a service-role
// key. It accepts only the production project's public origin and a transient
// public publishable/anon key supplied through the process environment.

const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const productionUrl = "https://jfrvoykwowzthlvzwsmi.supabase.co";
const capabilities = [
  "social-legacy-profiles",
  "social-legacy-challenges",
  "social-legacy-connections"
];
const mime = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".wav": "audio/wav",
  ".webmanifest": "application/manifest+json"
};

function requireExactProductionUrl(value) {
  if (String(value || "").trim() !== productionUrl) {
    throw new Error("NSCHESS_ACCEPTANCE_SUPABASE_URL must be exactly the approved production HTTPS origin.");
  }
  return productionUrl;
}

function requirePublicKey(value) {
  const key = String(value || "").trim();
  if (!key) throw new Error("NSCHESS_ACCEPTANCE_SUPABASE_ANON_KEY is required and must be a publishable/anon key.");
  if (/service[_-]?role|secret|sb_secret/i.test(key)) {
    throw new Error("Refusing a value that appears to be a server secret. Supply only the public publishable/anon key.");
  }
  // Legacy Supabase anon keys are JWTs.  Validate their declared role when
  // possible rather than relying only on their opaque text.  New-style
  // sb_publishable keys are intentionally allowed because they are public
  // browser keys and do not carry this JWT payload.
  const jwtParts = key.split(".");
  if (jwtParts.length === 3) {
    try {
      const payload = JSON.parse(Buffer.from(jwtParts[1], "base64url").toString("utf8"));
      if (payload?.role !== "anon") {
        throw new Error("The supplied JWT is not an anon key.");
      }
    } catch (error) {
      if (error.message === "The supplied JWT is not an anon key.") throw error;
      throw new Error("The supplied key looks like a JWT but its public anon role could not be verified.");
    }
  }
  return key;
}

function getPort(value) {
  const port = Number(value || 4173);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error("NSCHESS_ACCEPTANCE_PORT must be an unprivileged TCP port.");
  }
  return port;
}

function safeAssetPath(urlPath) {
  const requested = decodeURIComponent(String(urlPath || "/").split("?", 1)[0]);
  if (requested.startsWith("/api/")) return null;
  const candidate = requested === "/" ? "/index.html" : requested;
  const resolved = path.resolve(root, `.${candidate}`);
  return resolved === root || resolved.startsWith(`${root}${path.sep}`) ? resolved : null;
}

function sendJson(response, status, payload) {
  response.writeHead(status, {
    "cache-control": "no-store",
    "content-type": "application/json; charset=utf-8",
    "x-content-type-options": "nosniff"
  });
  response.end(JSON.stringify(payload));
}

function start() {
  const url = requireExactProductionUrl(process.env.NSCHESS_ACCEPTANCE_SUPABASE_URL);
  const anonKey = requirePublicKey(process.env.NSCHESS_ACCEPTANCE_SUPABASE_ANON_KEY);
  const port = getPort(process.env.NSCHESS_ACCEPTANCE_PORT);
  const origin = `http://127.0.0.1:${port}`;

  const server = http.createServer((request, response) => {
    const pathname = String(request.url || "").split("?", 1)[0];
    if (pathname === "/api/auth-config") {
      sendJson(response, 200, {
        url,
        anonKey,
        authRedirectOrigins: [origin],
        backendCapabilities: capabilities
      });
      return;
    }

    const filePath = safeAssetPath(request.url);
    if (!filePath) {
      response.writeHead(404, { "cache-control": "no-store", "x-content-type-options": "nosniff" });
      response.end("Not found");
      return;
    }
    fs.stat(filePath, (statError, stat) => {
      if (!statError && stat.isDirectory()) {
        response.writeHead(403, { "cache-control": "no-store", "x-content-type-options": "nosniff" });
        response.end("Directory listing disabled");
        return;
      }
      const fallback = statError ? path.join(root, "index.html") : filePath;
      fs.readFile(fallback, (readError, contents) => {
        if (readError) {
          response.writeHead(404, { "cache-control": "no-store", "x-content-type-options": "nosniff" });
          response.end("Not found");
          return;
        }
        response.writeHead(200, {
          "cache-control": "no-store",
          "content-type": mime[path.extname(fallback).toLowerCase()] || "application/octet-stream",
          "service-worker-allowed": "/",
          "x-content-type-options": "nosniff"
        });
        response.end(contents);
      });
    });
  });

  server.listen(port, "127.0.0.1", () => {
    // Never log the key; the public project reference and manifest are enough
    // to identify the configured acceptance boundary.
    console.log(`NsChess controlled acceptance server: ${origin} → ${url} (${capabilities.join(",")})`);
  });
  const stop = () => server.close(() => process.exit(0));
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}

try {
  start();
} catch (error) {
  console.error(`Controlled acceptance server refused to start: ${error.message}`);
  process.exitCode = 2;
}
