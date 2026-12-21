#!/usr/bin/env node
// geniffy: Geniffy from the terminal.
//   npx geniffy-cli setup             add Geniffy to the AI apps on this computer (asks first)
//   npx geniffy-cli login             sign in with your browser; GENIFFY_API_KEY works instead, with no sign-in
//   npx geniffy-cli add "..."         keep something; search, ask, briefing and the rest read it back
//   npx geniffy-cli instant           a working memory with no sign-up: its key goes into .env, with a link to keep it
//   npx geniffy-cli skills pull       the project's proven skills, written where coding agents look, and kept current
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { IN_THE_BROWSER, MCP_URL } from "../src/apps.mjs";
import * as memory from "../src/commands.mjs";
import { Refused } from "../src/memory.mjs";
import { apply, byHand, describe, plan } from "../src/setup.mjs";

const VERSION = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "package.json"), "utf8")).version;
const args = process.argv.slice(2);
const flag = (...names) => names.some((n) => args.includes(n));
const value = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] || "" : null;
};

const HELP = `geniffy ${VERSION}: Geniffy from the terminal

  geniffy login              sign in with your browser; on a server, set GENIFFY_API_KEY instead
  geniffy logout             sign out, here and at Geniffy
  geniffy whoami             who this computer is to Geniffy

  geniffy add "text"         keep something; geniffy add - reads it from a pipe
    --title, --project       a name for it, and the project it belongs to
  geniffy search "words"     find memories; --limit 5
  geniffy ask "question"     an answer from your memory only, or none
  geniffy briefing           what a session opens with; --project, --cue "what you're doing"
  geniffy memories           the newest memories; --limit, --kind, --cursor
  geniffy show memory:123    one memory, or a source (source:<id>) word for word
  geniffy profile [who]      what stays true about someone
  geniffy correct memory:123 "what is right"
  geniffy forget memory:123  --yes to skip the question
  geniffy spaces             your app's users (needs GENIFFY_API_KEY)

  Every memory command takes --json. With GENIFFY_API_KEY, each takes --space user_1 for one of your app's users.

  geniffy instant            a memory now, no sign-up: the key goes in ./.env (git-ignored), with a link to keep it
                             Not claimed by the date it prints, it is deleted.
    --agent, --project       the coding tool and the app's name; found for you when left out
    --env PATH               write the key there instead of ./.env (--env-file too, for a file that exists)
    --force                  make a new one even if the file already has a key
    --json                   the whole answer as JSON, key included

  geniffy skills pull        this project's skills, as folders in .agents/skills and .claude/skills
                             Never writes over or removes a file a person made or changed.
    --check                  change nothing; exit 1 when the skills here are behind (for CI)
    --dry-run                show what would change, and change nothing
    --home                   your own skills, in ~/.agents/skills and ~/.claude/skills
    --project NAME           another name than the one worked out from the folder
  geniffy skills list        each skill and its state here: up to date, behind, changed by hand, not pulled
  geniffy skills outcome NAME --helped | --failed
                             say whether a skill helped (NAME or its id); --session, --agent

  geniffy setup              add Geniffy's memory to the AI apps on this computer (asks first)
    --dry-run                show what would change, and change nothing
    --yes, -y                change without asking
    --only cursor,codex      only these: ${["claude-code", "cursor", "vscode", "codex", "opencode", "windsurf", "gemini"].join(", ")}

  geniffy --version          this version

Docs: https://docs.geniffy.com/cli`;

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

const COMMANDS = {
  login: memory.login, logout: memory.logout, whoami: memory.whoami, add: memory.add, search: memory.search, ask: memory.ask,
  briefing: memory.briefing, memories: memory.memories, show: memory.showOne, profile: memory.profile,
  correct: memory.correct, forget: memory.forgetOne, spaces: memory.spaces, instant: memory.instant, skills: memory.skills,
};

let code = 0;
const [command, ...rest] = args;
if (flag("--version", "-v")) console.log(VERSION);
else if (flag("--help", "-h") || command === "help") console.log(HELP);
else if (command === "setup") code = await setup();
else if (Object.hasOwn(COMMANDS, command ?? "")) {
  try {
    code = await COMMANDS[command](rest);
  } catch (err) {
    if (!(err instanceof Refused)) throw err;
    console.error(err.message);
    code = 1;
  }
} else {
  console.log(HELP);
  code = args.length ? 1 : 0;
}
process.exitCode = code;
