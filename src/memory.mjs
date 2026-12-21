// Calls to Geniffy's memory. Both ways of signing in work on the MCP server, so every memory command goes through it, and
// a command works the same on a laptop signed in with a browser and on a server with GENIFFY_API_KEY. Only what the MCP
// server has no tool for (listing your app's users) goes to the REST API, which takes a key.
import { readFileSync } from "node:fs";
import { API, MCP, accessToken, apiKey, fetchWithin } from "./auth.mjs";

const PROTOCOL = "2025-11-25";
const VERSION = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
export const AGENT = `geniffy-cli/${VERSION}`;

export const NOT_SIGNED_IN = "Not signed in. Run: geniffy login. On a server or in CI, set GENIFFY_API_KEY instead.";

export class Refused extends Error {}

const rpc = (token, method, params, ms) => fetchWithin(MCP, {
  method: "POST",
  headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "User-Agent": AGENT,
             "MCP-Protocol-Version": PROTOCOL, Authorization: `Bearer ${token}` },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
}, ms);

export const unreachable = (err) => new Refused(err?.name === "AbortError" ? "Geniffy took too long to answer. Try again."
  : "Couldn't reach Geniffy. Check your connection and try again.");

async function call(method, params, { timeoutMs = 60_000 } = {}) {
  const key = apiKey();
  let res;
  try {
    let token = key || await accessToken();
    if (!token) throw new Refused(NOT_SIGNED_IN);
    res = await rpc(token, method, params, timeoutMs);
    if (res.status === 401 && key) throw new Refused("GENIFFY_API_KEY was refused. Check it, or make a new one in the Geniffy app.");
    if (res.status === 401) {
      token = await accessToken({ force: true });
      if (!token) throw new Refused(NOT_SIGNED_IN);
      res = await rpc(token, method, params, timeoutMs);
      if (res.status === 401) throw new Refused(NOT_SIGNED_IN);
    }
  } catch (err) {
    throw err instanceof Refused ? err : unreachable(err);
  }
  const body = await res.json().catch(() => null);
  if (!res.ok || !body) throw new Refused(`Geniffy answered HTTP ${res.status}.`);
  if (body.error) throw new Refused(body.error.message || "Geniffy refused the call.");
  return body.result;
}

export const check = () => call("tools/list", {}, { timeoutMs: 15_000 });

export async function tool(name, args = {}, opts) {
  const given = Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined));
  const result = await call("tools/call", { name, arguments: given }, opts);
  if (result.isError) throw new Refused(result.content?.[0]?.text || `${name} failed.`);
  return result.structuredContent ?? JSON.parse(result.content?.[0]?.text || "{}");
}

// A call only an API key can make. A browser sign-in reaches your own memory and nothing else. body, when given, goes
// as JSON.
export async function rest(path, why, { method = "GET", body, timeoutMs = 30_000 } = {}) {
  const key = apiKey();
  if (!key) throw new Refused(`${why} needs an API key: set GENIFFY_API_KEY. A browser sign-in reaches only your own memory.`);
  const headers = { Authorization: `Bearer ${key}`, Accept: "application/json", "User-Agent": AGENT };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  let res;
  try {
    res = await fetchWithin(`${API}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }, timeoutMs);
  } catch (err) {
    throw unreachable(err);
  }
  const answer = await res.json().catch(() => ({}));
  if (res.status === 401) throw new Refused("GENIFFY_API_KEY was refused. Check it, or make a new one in the Geniffy app.");
  if (!res.ok) throw new Refused(answer?.error?.message || `Geniffy answered HTTP ${res.status}.`);
  return answer;
}
