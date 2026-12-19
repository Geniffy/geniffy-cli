// What `npx geniffy-cli` installs is whole: the version is the same wherever it is said, the package holds the command
// and everything it loads and nothing of the tests, the command starts and names its version, it talks to Geniffy's
// own servers over HTTPS, and nothing private (a path on someone's computer, a key) is in it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PKG = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const BIN = join(ROOT, PKG.bin.geniffy);
// a fresh terminal's: no address of another Geniffy, no key
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GENIFFY_")));

// What `npm pack` would put in the package, from package.json's own list (npm adds package.json itself).
function packed() {
  const r = spawnSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
    cwd: ROOT, encoding: "utf8", shell: process.platform === "win32", timeout: 120_000,
  });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout.slice(r.stdout.indexOf("[")))[0].files.map((f) => f.path.replace(/\\/g, "/"));
}

test("the version is the same in the package, at the top of the changelog and in what the command says", () => {
  const top = readFileSync(join(ROOT, "CHANGELOG.md"), "utf8").match(/^## (\d+\.\d+\.\d+)/m)?.[1];
  assert.match(PKG.version, /^\d+\.\d+\.\d+$/);
  assert.equal(top, PKG.version);
  const said = spawnSync(process.execPath, [BIN, "--version"], { encoding: "utf8", env, timeout: 30_000 });
  assert.equal(said.status, 0, said.stderr);
  assert.equal(said.stdout.trim(), PKG.version);
});

test("the package holds the command and everything it loads, and nothing of the tests", () => {
  const got = packed();
  for (const f of ["package.json", "README.md", "LICENSE", "CHANGELOG.md", "bin/geniffy.mjs",
    ...readdirSync(join(ROOT, "src")).map((f) => `src/${f}`)]) assert.ok(got.includes(f), `${f} is not in the package`);
  assert.deepEqual(got.filter((f) => f.startsWith("test/") || f.startsWith(".")), []);
  assert.match(readFileSync(BIN, "utf8"), /^#!\/usr\/bin\/env node\r?\n/, "the command runs with node on every system");
  for (const f of got.filter((x) => x.endsWith(".mjs"))) {
    const r = spawnSync(process.execPath, ["--check", join(ROOT, f)], { encoding: "utf8" });
    assert.equal(r.status, 0, `${f}: ${r.stderr}`);
  }
});

test("the command starts, and its help names every command it has", () => {
  const help = spawnSync(process.execPath, [BIN, "help"], { encoding: "utf8", env, timeout: 30_000 });
  assert.equal(help.status, 0, help.stderr);
  for (const c of ["login", "logout", "whoami", "add", "search", "ask", "briefing", "memories", "setup"]) {
    assert.match(help.stdout, new RegExp(`\\bgeniffy ${c}\\b`), `help does not name ${c}`);
  }
});

test("it talks to Geniffy's own servers, over HTTPS", async () => {
  const saved = { api: process.env.GENIFFY_API_URL, mcp: process.env.GENIFFY_MCP_URL };
  delete process.env.GENIFFY_API_URL;
  delete process.env.GENIFFY_MCP_URL;
  try {
    const { API } = await import(`../src/auth.mjs?install`);
    const { MCP_URL } = await import(`../src/apps.mjs?install`);
    assert.equal(API, "https://api.geniffy.com");
    assert.equal(MCP_URL, "https://api.geniffy.com/mcp");
  } finally {
    if (saved.api !== undefined) process.env.GENIFFY_API_URL = saved.api;
    if (saved.mcp !== undefined) process.env.GENIFFY_MCP_URL = saved.mcp;
  }
});

test("nothing private is in the package: no path on someone's computer, no key", () => {
  // a real person's folder; an example's ("C:\Users\you\...") is fine
  const person = String.raw`(?!(?:you|me|name|user|someone)\b)[a-z][\w.-]*`;
  const private_ = [new RegExp(String.raw`[A-Z]:\\{1,2}Users\\{1,2}${person}`, "i"), new RegExp(`/Users/${person}/`),
    new RegExp(`/home/${person}/`),
    /gnf_(live|test)_[A-Za-z0-9_-]{20,}/, /gme_[A-Za-z0-9]{40,}/, /sk-ant-[A-Za-z0-9_-]{20,}/, /AKIA[0-9A-Z]{16}/,
    /-----BEGIN [A-Z ]*PRIVATE KEY-----/];
  for (const f of packed()) {
    const text = readFileSync(join(ROOT, f), "utf8");
    for (const re of private_) assert.doesNotMatch(text, re, `${f} holds ${re}`);
  }
});
