// geniffy login and the memory commands, run as a person runs them, against a stand-in Geniffy on 127.0.0.1 that keeps
// to the real sign-in's rules: one-time codes, PKCE, a refresh token good once. Nothing outside the test's folders is
// touched.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "bin", "geniffy.mjs");
const KEY = "gnf_live_" + "k".repeat(43);

async function geniffy() {
  const state = { calls: [], rest: [], registered: [], tokens: new Set(), refresh: new Set(), used: new Set(), revoked: [],
                  codes: new Map(), toolAnswers: {}, expireNext: false };
  const send = (res, status, body, headers = {}) => {
    res.writeHead(status, { "Content-Type": "application/json", ...headers }).end(JSON.stringify(body));
  };
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const url = new URL(req.url, "http://x");
    const base = `http://127.0.0.1:${server.address().port}`;
    const bearer = (req.headers.authorization || "").replace(/^Bearer /, "");
    if (url.pathname === "/.well-known/oauth-authorization-server") {
      return send(res, 200, { issuer: base, authorization_endpoint: `${base}/oauth/authorize`, token_endpoint: `${base}/oauth/token`,
                              registration_endpoint: `${base}/oauth/register`, revocation_endpoint: `${base}/oauth/revoke` });
    }
    if (url.pathname === "/oauth/register") {
      state.registered.push(JSON.parse(raw));
      return send(res, 201, { client_id: `client-${state.registered.length}` });
    }
    if (url.pathname === "/oauth/authorize") {
      // The person pressed Allow: straight back to the listener on this computer.
      const code = randomBytes(8).toString("hex");
      state.codes.set(code, url.searchParams.get("code_challenge"));
      const back = new URL(url.searchParams.get("redirect_uri"));
      back.searchParams.set("state", url.searchParams.get("state"));
      if (state.deny) back.searchParams.set("error", "access_denied");
      else back.searchParams.set("code", code);
      back.searchParams.set("iss", base);
      res.writeHead(302, { Location: back.toString() }).end();
      return undefined;
    }
    if (url.pathname === "/oauth/token") {
      assert.equal(req.headers["content-type"], "application/x-www-form-urlencoded");
      const q = new URLSearchParams(raw);
      if (q.get("grant_type") === "authorization_code") {
        const challenge = state.codes.get(q.get("code"));
        state.codes.delete(q.get("code"));
        const proof = createHash("sha256").update(q.get("code_verifier") || "").digest("base64url");
        if (!challenge || proof !== challenge) return send(res, 400, { error: "invalid_grant" });
      } else {
        const rt = q.get("refresh_token");
        if (!state.refresh.has(rt) || state.used.has(rt)) return send(res, 400, { error: "invalid_grant" });
        state.used.add(rt);
      }
      const access = `gnf_at_${randomBytes(8).toString("hex")}`;
      const refresh = `gnf_rt_${randomBytes(8).toString("hex")}`;
      state.tokens.add(access);
      state.refresh.add(refresh);
      return send(res, 200, { access_token: access, refresh_token: refresh, expires_in: 3600, scope: state.scope ?? "memory:read memory:write" });
    }
    if (url.pathname === "/oauth/revoke") {
      state.revoked.push(new URLSearchParams(raw).get("token"));
      return send(res, 200, {});
    }
    if (url.pathname === "/mcp") {
      if (state.expireNext) {
        state.expireNext = false;
        state.tokens.clear();
      }
      if (bearer !== KEY && !state.tokens.has(bearer)) return send(res, 401, { error: "no" }, { "WWW-Authenticate": "Bearer" });
      const rpc = JSON.parse(raw);
      state.calls.push({ method: rpc.method, name: rpc.params?.name, args: rpc.params?.arguments, via: bearer === KEY ? "key" : "token",
                         agent: req.headers["user-agent"] });
      if (rpc.method === "tools/list") return send(res, 200, { jsonrpc: "2.0", id: 1, result: { tools: [] } });
      const answer = state.toolAnswers[rpc.params.name];
      if (answer?.isError) return send(res, 200, { jsonrpc: "2.0", id: 1, result: { isError: true, content: [{ type: "text", text: answer.isError }] } });
      return send(res, 200, { jsonrpc: "2.0", id: 1, result: { structuredContent: answer ?? {} } });
    }
    if (bearer !== KEY) return send(res, 401, { error: { code: "bad_key", message: "No." } });
    state.rest.push(url.pathname);
    if (url.pathname === "/v1/me") return send(res, 200, { name: "Priya", memory: "yours", space: null });
    if (url.pathname === "/v1/spaces") return send(res, 200, { spaces: [{ space: "user_1", sources: 3, memories: 9, last_added_at: null }] });
    return send(res, 404, { error: { code: "not_found", message: "no" } });
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const close = () => new Promise((ok) => {
    server.close(ok);
    server.closeAllConnections();
  });
  return { state, url: `http://127.0.0.1:${server.address().port}`, close };
}

function folder() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "geniffy-cli-"));
}

// Runs the command. With browser: the person's browser follows the address the command printed, as a click on Allow.
function run(world, args, { env = {}, input, browser = false } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args], {
      env: { ...process.env, GENIFFY_API_KEY: "", GENIFFY_API_URL: world.url, GENIFFY_CLI_HOME: world.home, GENIFFY_NO_BROWSER: "1",
             GENIFFY_LOGIN_WAIT_MS: "8000", ...env },
    });
    let out = "", err = "", followed = false;
    child.stdout.on("data", (d) => {
      out += d;
      const url = out.match(/https?:\/\/\S+\/oauth\/authorize\S+/);
      if (browser && url && !followed) {
        followed = true;
        fetch(url[0]).catch(() => {});
      }
    });
    child.stderr.on("data", (d) => { err += d; });
    child.on("close", (code) => resolve({ code, out, err }));
    if (input === undefined) child.stdin.end();
    else child.stdin.end(input);
  });
}

const signedIn = async (world) => {
  const got = await run(world, ["login"], { browser: true });
  assert.equal(got.code, 0, got.out + got.err);
  return got;
};

test("login signs in through the browser and keeps the token readable only here", async () => {
  const g = await geniffy();
  const world = { url: g.url, home: folder() };
  const got = await signedIn(world);
  assert.match(got.out, /Signed in to Geniffy\./);
  assert.equal(g.state.registered[0].client_name, "Geniffy CLI");
  assert.equal(g.state.registered[0].token_endpoint_auth_method, "none");
  const file = path.join(world.home, "credentials.json");
  const creds = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.match(creds.access_token, /^gnf_at_/);
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.match((await run(world, ["whoami"])).out, /Signed in through the browser since .*read and write\. Your own memory\./);
  await g.close();
});

test("saying no at the browser signs nobody in", async () => {
  const g = await geniffy();
  g.state.deny = true;
  const world = { url: g.url, home: folder() };
  const got = await run(world, ["login"], { browser: true });
  assert.equal(got.code, 1);
  assert.match(got.out, /chose not to connect/);
  assert.equal(fs.existsSync(path.join(world.home, "credentials.json")), false);
  await g.close();
});

test("logout ends the sign-in at Geniffy too", async () => {
  const g = await geniffy();
  const world = { url: g.url, home: folder() };
  await signedIn(world);
  const { refresh_token: refresh } = JSON.parse(fs.readFileSync(path.join(world.home, "credentials.json"), "utf8"));
  assert.match((await run(world, ["logout"])).out, /Signed out, here and at Geniffy/);
  assert.deepEqual(g.state.revoked, [refresh]);
  const after = await run(world, ["search", "anything"]);
  assert.equal(after.code, 1);
  assert.match(after.err, /Not signed in\. Run: geniffy login/);
  await g.close();
});

test("a token that stopped working is refreshed once, and the command goes on", async () => {
  const g = await geniffy();
  const world = { url: g.url, home: folder() };
  await signedIn(world);
  g.state.expireNext = true;
  g.state.toolAnswers.search = { results: [] };
  const got = await run(world, ["search", "renewal"]);
  assert.equal(got.code, 0, got.err);
  assert.equal(g.state.used.size, 1);
  assert.match(got.out, /Nothing found/);
  await g.close();
});

test("a key needs no sign-in, and is used before one", async () => {
  const g = await geniffy();
  const world = { url: g.url, home: folder() };
  await signedIn(world);
  g.state.toolAnswers.search = { results: [{ id: "memory:12", text: "Priya signs the renewal.", said_at: "2026-10-05T09:00:00Z", source: { kind: "note" } }] };
  const got = await run(world, ["search", "renewal", "--limit", "5"], { env: { GENIFFY_API_KEY: KEY } });
  assert.equal(got.code, 0, got.err);
  assert.match(got.out, /memory:12\s+Priya signs the renewal\.\s+\(note, 2026-10-05\)/);
  const call = g.state.calls.at(-1);
  assert.equal(call.via, "key");
  assert.deepEqual(call.args, { query: "renewal", limit: 5 });
  assert.match(call.agent, /^geniffy-cli\/\d/);
  assert.match((await run(world, ["whoami"], { env: { GENIFFY_API_KEY: KEY } })).out, /Priya, through GENIFFY_API_KEY/);
  await g.close();
});

test("a refused key says so, and never prints it", async () => {
  const g = await geniffy();
  const bad = "gnf_live_" + "x".repeat(43);
  const got = await run({ url: g.url, home: folder() }, ["search", "x"], { env: { GENIFFY_API_KEY: bad } });
  assert.equal(got.code, 1);
  assert.match(got.err, /GENIFFY_API_KEY was refused/);
  assert.ok(!(got.out + got.err).includes(bad));
  await g.close();
});

test("add keeps words, a pipe, a title and a project", async () => {
  const g = await geniffy();
  const world = { url: g.url, home: folder() };
  g.state.toolAnswers.remember = { source: { id: "source:abc", status: "reading" }, message: "Saved." };
  const env = { GENIFFY_API_KEY: KEY };
  const got = await run(world, ["add", "Prefers", "WhatsApp", "--title", "Contact", "--project=billing"], { env });
  assert.equal(got.code, 0, got.err);
  assert.match(got.out, /Saved\. source:abc/);
  assert.deepEqual(g.state.calls.at(-1).args, { text: "Prefers WhatsApp", title: "Contact", project: "billing" });
  await run(world, ["add", "-"], { env, input: "From a pipe\n" });
  assert.deepEqual(g.state.calls.at(-1).args, { text: "From a pipe\n" });
  const empty = await run(world, ["add", "-"], { env, input: "   " });
  assert.equal(empty.code, 1);
  assert.match(empty.err, /nothing to add/);
  await g.close();
});

test("ask, briefing, memories, show, profile and correct, as a person reads them and as JSON", async () => {
  const g = await geniffy();
  const world = { url: g.url, home: folder() };
  const env = { GENIFFY_API_KEY: KEY };
  Object.assign(g.state.toolAnswers, {
    ask: { question: "q", answer: "Priya signs it.", memories: [], clash: false },
    briefing: { briefing: "Where things stand: renewal." },
    list_memories: { memories: [{ id: "memory:1", text: "One" }], total: 40, next: 20 },
    fetch: { id: "memory:7", title: "t", text: "The whole text", url: "u", metadata: {} },
    profile: { subject: null, lasting: ["Prefers WhatsApp"], current: [{ fact_id: 4552, topic: "move", value: "Moving to Pune" }], memories: 2 },
    correct: { id: "memory:7", corrected: true, message: "Marked as wrong." },
  });
  assert.equal((await run(world, ["ask", "Who", "signs?"], { env })).out.trim(), "Priya signs it.");
  assert.equal(JSON.parse((await run(world, ["ask", "Who?", "--json"], { env })).out).answer, "Priya signs it.");
  assert.match((await run(world, ["briefing", "--project", "x", "--cue", "y", "--budget", "2000"], { env })).out, /Where things stand/);
  assert.deepEqual(g.state.calls.at(-1).args, { project: "x", cue: "y", budget_chars: 2000 });
  assert.match((await run(world, ["memories", "--limit", "20"], { env })).out, /40 in all\. Next page: --cursor 20/);
  assert.equal((await run(world, ["show", "7"], { env })).out.trim(), "The whole text");
  assert.equal(g.state.calls.at(-1).args.id, "memory:7");
  const shown = (await run(world, ["profile"], { env })).out;
  assert.match(shown, /Lasting\n {2}Prefers WhatsApp/);
  assert.match(shown, /Right now\n {2}Moving to Pune/);
  assert.match((await run(world, ["correct", "memory:7", "It", "moved"], { env })).out, /Marked as wrong/);
  assert.deepEqual(g.state.calls.at(-1).args, { id: "memory:7", text: "It moved" });
  await g.close();
});

test("ask with nothing behind it says so, and a tool's refusal reaches the person", async () => {
  const g = await geniffy();
  const world = { url: g.url, home: folder() };
  const env = { GENIFFY_API_KEY: KEY };
  g.state.toolAnswers.ask = { answer: null, message: "Nothing you added supports an answer." };
  assert.match((await run(world, ["ask", "What?"], { env })).out, /Nothing you added supports/);
  g.state.toolAnswers.search = { isError: "This month's learning is used up." };
  const got = await run(world, ["search", "x"], { env });
  assert.equal(got.code, 1);
  assert.match(got.err, /used up/);
  await g.close();
});

test("forget asks first, and --yes goes ahead", async () => {
  const g = await geniffy();
  const world = { url: g.url, home: folder() };
  const env = { GENIFFY_API_KEY: KEY };
  g.state.toolAnswers.forget = { forgotten: true, message: "Forgotten." };
  const held = await run(world, ["forget", "memory:9"], { env });
  assert.equal(held.code, 1);
  assert.match(held.err, /--yes/);
  assert.equal(g.state.calls.length, 0);
  assert.match((await run(world, ["forget", "memory:9", "--yes"], { env })).out, /Forgotten/);
  assert.deepEqual(g.state.calls.at(-1).args, { id: "memory:9" });
  await g.close();
});

test("an app's users take a key: a browser sign-in is one person's own memory", async () => {
  const g = await geniffy();
  const world = { url: g.url, home: folder() };
  await signedIn(world);
  const refused = await run(world, ["search", "x", "--space", "user_1"]);
  assert.equal(refused.code, 1);
  assert.match(refused.err, /--space needs an API key/);
  assert.match((await run(world, ["spaces"])).err, /needs an API key/);
  const env = { GENIFFY_API_KEY: KEY };
  g.state.toolAnswers.search = { results: [] };
  await run(world, ["search", "x", "--space", "user_1"], { env });
  assert.equal(g.state.calls.at(-1).args.space, "user_1");
  assert.match((await run(world, ["spaces"], { env })).out, /user_1 {2}9 memories from 3 sources/);
  await g.close();
});

test("what a person gets wrong is said in words", async () => {
  const g = await geniffy();
  const world = { url: g.url, home: folder() };
  const env = { GENIFFY_API_KEY: KEY };
  assert.match((await run(world, ["search"], { env })).err, /Say what to look for/);
  assert.match((await run(world, ["search", "x", "--limit", "many"], { env })).err, /whole number/);
  assert.match((await run(world, ["search", "x", "--nope"], { env })).err, /Unknown option --nope/);
  assert.match((await run(world, ["show", "banana"], { env })).err, /memory:123/);
  assert.match((await run(world, ["search", "x", "--space", " "], { env })).err, /blank user/);
  assert.equal((await run(world, ["nonsense"])).code, 1);
  await g.close();
});

test("help names every command and --version the version", async () => {
  const g = await geniffy();
  const world = { url: g.url, home: folder() };
  const help = (await run(world, ["--help"])).out;
  for (const word of ["login", "logout", "whoami", "add", "search", "ask", "briefing", "memories", "show", "profile", "correct", "forget", "spaces", "instant", "skills", "setup"]) {
    assert.ok(help.includes(`geniffy ${word}`), word);
  }
  assert.match((await run(world, ["--version"])).out, /^\d+\.\d+\.\d+/);
  await g.close();
});
