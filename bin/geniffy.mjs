#!/usr/bin/env node
// geniffy: Geniffy from the terminal.
//   npx geniffy-cli setup             add Geniffy to the AI apps on this computer (asks first)
//   npx geniffy-cli setup --dry-run   show what it would change, and change nothing
//   npx geniffy-cli setup --yes       change without asking
//   npx geniffy-cli setup --only cursor,codex
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { IN_THE_BROWSER, MCP_URL } from "../src/apps.mjs";
import { apply, byHand, describe, plan } from "../src/setup.mjs";

const VERSION = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "package.json"), "utf8")).version;
const args = process.argv.slice(2);
const flag = (...names) => names.some((n) => args.includes(n));
const value = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] || "" : null;
};

const HELP = `geniffy ${VERSION}: Geniffy from the terminal

  geniffy setup              add Geniffy's memory to the AI apps on this computer (asks first)
    --dry-run                show what would change, and change nothing
    --yes, -y                change without asking
    --only cursor,codex      only these: ${["claude-code", "cursor", "vscode", "codex", "opencode", "windsurf", "gemini"].join(", ")}

  geniffy --version          this version

Docs: https://docs.geniffy.com/mcp`;

async function setup() {
  const only = (value("--only") || "").split(",").map((s) => s.trim()).filter(Boolean);
  const items = plan(only);
  const found = items.filter((i) => i.state !== "absent");
  console.log(`Geniffy's memory server: ${MCP_URL}\n`);
  if (!found.length) {
    console.log("None of the apps setup knows were found on this computer.");
    console.log("See https://docs.geniffy.com/mcp for every app, and how to add Geniffy by hand.");
    return 0;
  }
  const width = Math.max(...found.map((i) => i.app.name.length));
  for (const i of found) console.log(`  ${i.app.name.padEnd(width)}  ${describe(i)}`);
  const todo = found.filter((i) => i.state === "add");
  if (!todo.length) {
    console.log("\nNothing to change.");
    return finish(found);
  }
  if (flag("--dry-run")) {
    console.log("\n--dry-run: nothing was changed.");
    return 0;
  }
  if (!flag("--yes", "-y")) {
    if (!process.stdin.isTTY) {
      console.log("\nRun it again with --yes to make these changes (or --dry-run to see them only).");
      return 1;
    }
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const answer = (await rl.question(`\nAdd Geniffy to ${todo.map((i) => i.app.name).join(", ")}? [Y/n] `)).trim().toLowerCase();
    rl.close();
    if (answer && !["y", "yes"].includes(answer)) {
      console.log("Nothing was changed.");
      return 0;
    }
  }
  console.log("");
  for (const i of todo) {
    const result = apply(i);
    console.log(`  ${i.app.name.padEnd(width)}  ${result}`);
    i.state = result === "added" ? "already" : "failed";
  }
  return finish(found);
}

function finish(found) {
  const ready = found.filter((i) => i.state === "already");
  if (ready.length) {
    console.log("\nSign in once in each, and your memory is there:");
    for (const i of ready) console.log(`  ${i.app.name}: ${i.app.next}`);
  }
  const left = found.filter((i) => ["unreadable", "different", "failed"].includes(i.state));
  for (const i of left.filter((i) => i.state !== "different")) console.log(`\nAdd it to ${i.app.name} by hand, in ${byHand(i.app)}`);
  console.log(`\nIn the browser: ${IN_THE_BROWSER.map(([n, u]) => `${n} (${u})`).join(", ")}.`);
  return left.some((i) => i.state === "failed") ? 1 : 0;
}

let code = 0;
if (flag("--version", "-v")) console.log(VERSION);
else if (args[0] === "setup") code = await setup();
else {
  console.log(HELP);
  code = args.length && !flag("--help", "-h", "help") ? 1 : 0;
}
process.exitCode = code;
