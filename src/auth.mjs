// Who this computer is to Geniffy: GENIFFY_API_KEY if it is set, else the browser sign-in kept here. The sign-in is the
// one Claude.ai and ChatGPT use (OAuth with PKCE), answered by a short-lived listener on 127.0.0.1, so there is nothing
// to copy and no key on disk. Node 18 or later, no dependencies.
import { createHash, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

export const API = (process.env.GENIFFY_API_URL || "https://api.geniffy.com").replace(/\/+$/, "");
export const MCP = `${API}/mcp`;
const SCOPES = "memory:read memory:write";
const NAME = "Geniffy CLI";
const WAIT_MS = Number(process.env.GENIFFY_LOGIN_WAIT_MS) || 5 * 60_000; // tests wait less
const FRESH_FOR_MS = 60_000;

// Everything the CLI keeps on this computer, in one folder of its own.
export const HOME = process.env.GENIFFY_CLI_HOME || path.join(os.homedir(), ".geniffy", "cli");
const CREDENTIALS = path.join(HOME, "credentials.json");

export const apiKey = () => (process.env.GENIFFY_API_KEY || "").trim();

export function credentials() {
  try {
    return JSON.parse(fs.readFileSync(CREDENTIALS, "utf8"));
  } catch {
    return null;
  }
}

// Written whole and then renamed into place, so a reader never sees half a file, and readable only by this user
// where the system allows it.
function keep(value) {
  fs.mkdirSync(HOME, { recursive: true, mode: 0o700 });
  const tmp = `${CREDENTIALS}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, CREDENTIALS);
}

export const forget = () => fs.rmSync(CREDENTIALS, { force: true });

export async function fetchWithin(url, init, ms) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: ctl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function discover() {
  const res = await fetchWithin(`${API}/.well-known/oauth-authorization-server`, {}, 8000);
  if (!res.ok) throw new Error(`Geniffy's sign-in is not reachable (HTTP ${res.status}).`);
  return res.json();
}

// A refresh token works once: Geniffy treats a second use as theft and ends the sign-in. Two commands can need a fresh
// token at the same moment, so a refresh happens under a lock, and whoever gets it second finds the token refreshed.
async function withLock(fn) {
  fs.mkdirSync(HOME, { recursive: true, mode: 0o700 });
  const lock = path.join(HOME, "refresh.lock");
  const deadline = Date.now() + 8000;
  for (;;) {
    try {
      fs.mkdirSync(lock);
      break;
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
      try {
        if (Date.now() - fs.statSync(lock).mtimeMs > 20000) fs.rmSync(lock, { recursive: true, force: true });
      } catch {}
      if (Date.now() > deadline) return null;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  try {
    return await fn();
  } finally {
    fs.rmSync(lock, { recursive: true, force: true });
  }
}

// A token that works for at least another minute, refreshed if it needs to be; null when signed out.
export async function accessToken({ force = false } = {}) {
  let creds = credentials();
  if (!creds) return null;
  if (!force && creds.expires_at - Date.now() > FRESH_FOR_MS) return creds.access_token;
  const seen = creds.access_token;
  return withLock(async () => {
    creds = credentials();
    if (!creds) return null;
    if (creds.access_token !== seen || (!force && creds.expires_at - Date.now() > FRESH_FOR_MS)) {
      return creds.access_token; // another command refreshed while this one waited
    }
    const meta = await discover();
    const res = await fetchWithin(meta.token_endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: creds.refresh_token,
                                  client_id: creds.client_id, resource: MCP }),
    }, 8000);
    if (!res.ok) {
      // Only a refusal of the refresh token itself means the sign-in is over; anything else may pass.
      const body = await res.json().catch(() => ({}));
      if (body.error === "invalid_grant" || body.error === "invalid_client") forget();
      return null;
    }
    const t = await res.json();
    keep({ ...creds, access_token: t.access_token, refresh_token: t.refresh_token || creds.refresh_token,
           expires_at: Date.now() + (t.expires_in || 3600) * 1000, scope: t.scope || creds.scope });
    return t.access_token;
  });
}

function openBrowser(url) {
  const [cmd, args] = process.platform === "win32" ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
    : process.platform === "darwin" ? ["open", [url]] : ["xdg-open", [url]];
  try {
    spawn(cmd, args, { detached: true, stdio: "ignore" }).on("error", () => {}).unref();
  } catch {}
}

const page = (title, line) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>${title}</title><body style="font:16px/1.5 system-ui,sans-serif;background:#fafaf8;color:#1a1814;display:grid;place-items:center;min-height:90vh;margin:0">
<main style="max-width:26rem;padding:2rem"><h1 style="font-size:1.4rem;margin:0 0 .5rem">${title}</h1><p style="margin:0;color:#5e574c">${line}</p></main>`;

// Resolves to { ok, message }: never throws, so the command can say what happened as it is. `onUrl` hears the address
// to open, for a computer with no browser of its own.
export async function signIn({ onUrl = () => {}, browser = !process.env.GENIFFY_NO_BROWSER } = {}) {
  let meta;
  try {
    meta = await discover();
  } catch (err) {
    return { ok: false, message: err.message };
  }

  const server = http.createServer();
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const redirectUri = `http://127.0.0.1:${server.address().port}/callback`;
  // A browser keeps its connection open after the page, so the listener closes those too, or the command would sit
  // there after it had finished.
  const finish = (result) => {
    server.close();
    server.closeAllConnections?.();
    return result;
  };

  const registered = await fetchWithin(meta.registration_endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_name: NAME, redirect_uris: [redirectUri],
                           grant_types: ["authorization_code", "refresh_token"], response_types: ["code"],
                           token_endpoint_auth_method: "none", scope: SCOPES }),
  }, 10000).catch(() => null);
  if (!registered?.ok) return finish({ ok: false, message: "Couldn't start the sign-in with Geniffy. Try again in a moment." });
  const { client_id: clientId } = await registered.json();

  const verifier = randomBytes(48).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const expected = randomBytes(16).toString("base64url");
  const url = `${meta.authorization_endpoint}?${new URLSearchParams({
    response_type: "code", client_id: clientId, redirect_uri: redirectUri, scope: SCOPES, state: expected,
    code_challenge: challenge, code_challenge_method: "S256", resource: MCP,
  })}`;
  onUrl(url);
  if (browser) openBrowser(url);

  const answer = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), WAIT_MS);
    server.on("request", (req, res) => {
      const q = new URL(req.url, redirectUri).searchParams;
      if (!req.url.startsWith("/callback") || q.get("state") !== expected) {
        res.writeHead(404).end();
        return;
      }
      const ok = q.get("code") && !q.get("error");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(ok
        ? page("Connected", "Your Geniffy memory is connected to this computer. You can close this tab.")
        : page("Not connected", "Nothing was shared. You can close this tab."));
      clearTimeout(timer);
      resolve(q);
    });
  });

  if (!answer) return finish({ ok: false, message: "The sign-in timed out. Try again." });
  if (answer.get("error")) {
    return finish({ ok: false, message: answer.get("error") === "access_denied" ? "You chose not to connect, so nothing was shared."
      : `Geniffy didn't connect: ${answer.get("error_description") || answer.get("error")}.` });
  }
  if (answer.get("iss") && answer.get("iss") !== meta.issuer) {
    return finish({ ok: false, message: "The sign-in answer came from the wrong place, so it was ignored." });
  }

  const exchanged = await fetchWithin(meta.token_endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code: answer.get("code"), redirect_uri: redirectUri,
                                client_id: clientId, code_verifier: verifier, resource: MCP }),
  }, 10000).catch(() => null);
  const tokens = exchanged ? await exchanged.json().catch(() => ({})) : {};
  if (!exchanged?.ok || !tokens.access_token) return finish({ ok: false, message: "Geniffy didn't finish the sign-in. Try again." });

  const scope = tokens.scope || SCOPES;
  keep({ issuer: meta.issuer, client_id: clientId, access_token: tokens.access_token, refresh_token: tokens.refresh_token,
         expires_at: Date.now() + (tokens.expires_in || 3600) * 1000, scope, signed_in_at: new Date().toISOString() });
  return finish({ ok: true, message: scope.includes("memory:write") ? "Signed in to Geniffy."
    : "Signed in to Geniffy, reading only: add, correct and forget won't work from here." });
}

// Ends the sign-in at Geniffy as well as here. A Geniffy that can't be reached still leaves this computer signed out.
export async function signOut() {
  const creds = credentials();
  if (!creds) return false;
  try {
    const meta = await discover();
    await fetchWithin(meta.revocation_endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: creds.refresh_token, token_type_hint: "refresh_token", client_id: creds.client_id }),
    }, 8000);
  } catch {}
  forget();
  return true;
}
