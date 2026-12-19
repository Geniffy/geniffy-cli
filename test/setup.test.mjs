// geniffy setup against a made-up home folder: apps found and not, a config with other servers in it, one
// that is not plain JSON, a geniffy entry of the person's own, the dry run, the second run, and Claude Code's
// own command. Nothing outside the test's folders is touched.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "bin", "geniffy.mjs");
const URL = "https://api.geniffy.com/mcp";

function world() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "geniffy-setup-"));
  const bin = path.join(home, "bin");
  fs.mkdirSync(bin);
  // A file with its text, or (no text) a folder: an app is found by its folder.
  const put = (rel, text) => {
    const full = path.join(home, rel);
    if (text === undefined) return fs.mkdirSync(full, { recursive: true });
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, text);
  };
  const vscode = process.platform === "win32" ? "AppData/Roaming/Code/User"
    : process.platform === "darwin" ? "Library/Application Support/Code/User" : ".config/Code/User";
  return { home, bin, put, vscode, read: (rel) => fs.readFileSync(path.join(home, rel), "utf8") };
}

function geniffy(w, args) {
  const env = { ...process.env, GENIFFY_SETUP_HOME: w.home, PATH: w.bin };
  delete env.Path; // Windows keeps PATH under this name too
  return spawnSync(process.execPath, [BIN, ...args], { env, encoding: "utf8" });
}

// A stand-in for the claude command: it has no geniffy server, and records what it is asked to add.
function fakeClaude(w) {
  const log = path.join(w.home, "claude-calls.txt");
  if (process.platform === "win32") {
    fs.writeFileSync(path.join(w.bin, "claude.cmd"),
      `@echo off\r\necho %*>>"${log}"\r\nif "%1 %2"=="mcp get" exit /b 1\r\nexit /b 0\r\n`);
  } else {
    fs.writeFileSync(path.join(w.bin, "claude"),
      `#!/bin/sh\necho "$*" >> "${log}"\n[ "$1 $2" = "mcp get" ] && exit 1\nexit 0\n`, { mode: 0o755 });
  }
  return () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split(/\r?\n/) : []);
}

test("it adds Geniffy where it is missing, keeps everything else, and asks nothing twice", () => {
  const w = world();
  try {
    w.put(".cursor/mcp.json", JSON.stringify({ mcpServers: { github: { url: "https://example.test/github" } } }, null, 2));
    w.put(`${w.vscode}/`, undefined);
    w.put(".codex/config.toml", 'model = "gpt-5"\n');
    w.put(".config/opencode/", undefined);
    w.put(".gemini/settings.json", '{\n  // comments make this JSONC, not JSON\n  "theme": "dark"\n}\n');
    const calls = fakeClaude(w);

    const dry = geniffy(w, ["setup", "--dry-run"]);
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stdout, /Cursor\s+will add/);
    assert.match(dry.stdout, /Gemini CLI\s+couldn't read .*settings\.json as plain JSON: left as is/);
    assert.doesNotMatch(dry.stdout, /Windsurf/, "an app that is not installed is not mentioned");
    assert.match(dry.stdout, /--dry-run: nothing was changed/);
    assert.ok(!fs.existsSync(path.join(w.home, `${w.vscode}/mcp.json`)));

    const asked = geniffy(w, ["setup"]);
    assert.equal(asked.status, 1, "without a terminal to answer in, it asks for --yes and changes nothing");
    assert.match(asked.stdout, /Run it again with --yes/);

    const run = geniffy(w, ["setup", "--yes"]);
    assert.equal(run.status, 0, run.stdout + run.stderr);
    const cursor = JSON.parse(w.read(".cursor/mcp.json"));
    assert.deepEqual(cursor.mcpServers, { github: { url: "https://example.test/github" }, geniffy: { url: URL } });
    assert.ok(fs.existsSync(path.join(w.home, ".cursor/mcp.json.before-geniffy")), "backed up before the first change");
    assert.deepEqual(JSON.parse(w.read(`${w.vscode}/mcp.json`)), { servers: { geniffy: { type: "http", url: URL } } });
    assert.equal(w.read(".codex/config.toml"), `model = "gpt-5"\n\n[mcp_servers.geniffy]\nurl = "${URL}"\n`);
    assert.deepEqual(JSON.parse(w.read(".config/opencode/opencode.json")),
      { $schema: "https://opencode.ai/config.json", mcp: { geniffy: { type: "remote", url: URL, enabled: true } } });
    assert.match(w.read(".gemini/settings.json"), /comments make this JSONC/, "a file it can't read is left alone");
    assert.match(run.stdout, /Add it to Gemini CLI by hand, in .*settings\.json:\n\{\n  "mcpServers": \{\n    "geniffy"/);
    assert.deepEqual(calls(), ["mcp get geniffy", "mcp get geniffy", "mcp get geniffy",
      `mcp add --transport http --scope user geniffy ${URL}`]);
    assert.match(run.stdout, /Codex: Run: codex mcp login geniffy/);
    assert.match(run.stdout, /In the browser: Claude \(https:\/\/docs\.geniffy\.com\/mcp\/claude\)/);

    const again = geniffy(w, ["setup", "--yes", "--only", "cursor,codex,opencode,vscode"]);
    assert.match(again.stdout, /Nothing to change/);
    assert.equal((w.read(".codex/config.toml").match(/\[mcp_servers\.geniffy\]/g) || []).length, 1);
  } finally {
    fs.rmSync(w.home, { recursive: true, force: true });
  }
});

test("Antigravity gets Geniffy by serverUrl in its own config, next to its other servers", () => {
  const w = world();
  try {
    w.put(".gemini/antigravity/", undefined);
    w.put(".gemini/config/mcp_config.json", JSON.stringify({ mcpServers: { github: { serverUrl: "https://example.test/github" } } }));
    const dry = geniffy(w, ["setup", "--dry-run"]);
    assert.match(dry.stdout, /Antigravity\s+will add/);
    assert.doesNotMatch(dry.stdout, /Gemini CLI/, "Gemini CLI is a separate app, not installed here");
    const run = geniffy(w, ["setup", "--yes", "--only", "antigravity"]);
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.deepEqual(JSON.parse(w.read(".gemini/config/mcp_config.json")).mcpServers,
      { github: { serverUrl: "https://example.test/github" }, geniffy: { serverUrl: URL } });
    assert.match(run.stdout, /Antigravity: In Antigravity, open the MCP servers/);
    assert.match(geniffy(w, ["setup", "--yes", "--only", "antigravity"]).stdout, /Nothing to change/);
  } finally {
    fs.rmSync(w.home, { recursive: true, force: true });
  }
});

test("Antigravity's config folder is made when it has none yet", () => {
  const w = world();
  try {
    w.put(".gemini/antigravity/", undefined);
    const run = geniffy(w, ["setup", "--yes"]);
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.deepEqual(JSON.parse(w.read(".gemini/config/mcp_config.json")), { mcpServers: { geniffy: { serverUrl: URL } } });
  } finally {
    fs.rmSync(w.home, { recursive: true, force: true });
  }
});

test("a geniffy entry of the person's own is never replaced", () => {
  const w = world();
  try {
    const mine = { mcpServers: { geniffy: { url: URL, headers: { Authorization: "Bearer from-env" } } } };
    w.put(".cursor/mcp.json", JSON.stringify(mine));
    w.put(".codeium/windsurf/mcp_config.json", JSON.stringify({ mcpServers: { geniffy: { serverUrl: "https://example.test/mcp" } } }));
    const run = geniffy(w, ["setup", "--yes"]);
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /Cursor\s+already set/);
    assert.match(run.stdout, /Windsurf\s+has a geniffy server of its own: left as is/);
    assert.deepEqual(JSON.parse(w.read(".cursor/mcp.json")), mine);
  } finally {
    fs.rmSync(w.home, { recursive: true, force: true });
  }
});

test("nothing found is said plainly, and help and the version answer", () => {
  const w = world();
  try {
    const none = geniffy(w, ["setup"]);
    assert.equal(none.status, 0);
    assert.match(none.stdout, /None of the apps setup knows were found/);
    assert.match(geniffy(w, ["--help"]).stdout, /geniffy setup/);
    assert.match(geniffy(w, ["--version"]).stdout, /^\d+\.\d+\.\d+/);
    assert.equal(geniffy(w, ["nonsense"]).status, 1);
  } finally {
    fs.rmSync(w.home, { recursive: true, force: true });
  }
});
