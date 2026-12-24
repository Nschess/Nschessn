"use strict";

const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const http = require("node:http");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const port = 4187;
const expectedCapabilities = [
  "social-legacy-profiles",
  "social-legacy-challenges",
  "social-legacy-connections"
];

function request(pathname) {
  return new Promise((resolve, reject) => {
    const request = http.get({ hostname: "127.0.0.1", port, path: pathname }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => { body += chunk; });
      response.on("end", () => resolve({ status: response.statusCode, headers: response.headers, body }));
    });
    request.once("error", reject);
  });
}

async function main() {
  const server = spawn(process.execPath, [path.join(root, "scripts", "production-acceptance-server.cjs")], {
    cwd: root,
    env: {
      ...process.env,
      NSCHESS_ACCEPTANCE_PORT: String(port),
      NSCHESS_ACCEPTANCE_SUPABASE_URL: "https://jfrvoykwowzthlvzwsmi.supabase.co",
      NSCHESS_ACCEPTANCE_SUPABASE_ANON_KEY: "public-regression-fixture-key"
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  try {
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("controlled acceptance server did not start")), 5000);
      server.stdout.on("data", (chunk) => {
        if (String(chunk).includes("NsChess controlled acceptance server")) {
          clearTimeout(timeout);
          resolve();
        }
      });
      server.once("error", reject);
      server.stderr.on("data", (chunk) => reject(new Error(String(chunk))));
      server.once("exit", (code) => reject(new Error(`controlled acceptance server exited early (${code})`)));
    });

    const config = await request("/api/auth-config");
    assert.equal(config.status, 200);
    assert.equal(config.headers["cache-control"], "no-store");
    assert.deepEqual(JSON.parse(config.body), {
      url: "https://jfrvoykwowzthlvzwsmi.supabase.co",
      anonKey: "public-regression-fixture-key",
      authRedirectOrigins: [`http://127.0.0.1:${port}`],
      backendCapabilities: expectedCapabilities
    });

    const apiMiss = await request("/api/not-a-route");
    assert.equal(apiMiss.status, 404, "the loopback server must not emulate other API routes");
    assert.doesNotMatch(apiMiss.body, /public-regression-fixture-key/, "a missing route must never expose the public key");

    const app = await request("/#friends");
    assert.equal(app.status, 200);
    assert.match(app.body, /NsChess/i);
  } finally {
    server.kill("SIGTERM");
    await new Promise((resolve) => server.once("exit", resolve));
  }
  console.log("production-acceptance-server-regression: loopback-only manifest is exact and no other API route is emulated");
}

main().catch((error) => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
