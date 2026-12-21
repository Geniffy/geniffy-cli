// The commands that work with your memory. Each prints for a person, or the whole answer as JSON with --json, for a
// script or an agent. Each returns the exit code.
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { apiKey, credentials, signIn, signOut } from "./auth.mjs";
import { AGENT_MAX, CLAIM_NAME, KEY_NAME, PROJECT_MAX, clip, dateInWords, defaultProject, detectAgent, hasValue, keepOutOfGit,
         makeInstant, setEnv } from "./instant.mjs";
import { Refused, check, rest, tool } from "./memory.mjs";
import { LOCK_NAME, listSkills, plain, pullSkills, skillOutcome } from "./skills.mjs";

// --name value and --flag, anywhere among the words.
export function parse(args, { flags = [], values = [] } = {}) {
  const out = { words: [], given: {} };
  const known = ["--json", ...flags.map((name) => `--${name}`)];
  const taking = ["--space", ...values.map((name) => `--${name}`)];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--") {
      out.words.push(...args.slice(i + 1));
      break;
    }
    const inline = a.match(/^(--[a-z-]+)=(.*)$/s);
    if (inline && taking.includes(inline[1])) out.given[inline[1].slice(2)] = inline[2];
    else if (taking.includes(a)) {
      if (i + 1 >= args.length) throw new Refused(`${a} needs a value.`);
      out.given[a.slice(2)] = args[++i];
    } else if (known.includes(a) || a === "-y") out.given[a === "-y" ? "yes" : a.slice(2)] = true;
    else if (/^--[a-z]/.test(a)) throw new Refused(`Unknown option ${a}. See geniffy --help.`);
    else out.words.push(a);
  }
  return out;
}

// One of your app's users, which only a key can reach. A browser sign-in is one person's own memory.
function spaceOf(given) {
  if (given.space === undefined) return undefined;
  if (!apiKey()) throw new Refused("--space needs an API key: set GENIFFY_API_KEY. A browser sign-in reaches only your own memory.");
  if (!String(given.space).trim()) throw new Refused("--space got a blank user. Leave it out for your own memory.");
  return String(given.space);
}

function count(value, name) {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new Refused(`${name} is a whole number, 1 or more.`);
  return n;
}

const show = (json, value) => console.log(JSON.stringify(value, null, 2));
const memoryId = (word) => {
  const id = String(word ?? "").trim();
  if (/^\d+$/.test(id)) return `memory:${id}`;
  if (/^(memory|source):\S+$/.test(id)) return id;
  throw new Refused("Name it as memory:123 or source:<id>, as search and memories show them.");
};

function line(m) {
  const when = String(m.said_at || m.learned_at || "").slice(0, 10);
  const from = m.source?.kind || m.source?.title;
  const note = [from, when].filter(Boolean).join(", ");
  return `${String(m.id).padEnd(14)} ${m.text ?? m.title ?? ""}${note ? `  (${note})` : ""}`;
}

async function textFrom(words) {
  const given = words.join(" ");
  if (given && given !== "-") return given;
  if (process.stdin.isTTY && !given) throw new Refused('Say what to keep: geniffy add "Priya signs the renewal". Or pipe it in: geniffy add - < notes.md');
  let text = "";
  for await (const chunk of process.stdin) text += chunk;
  if (!text.trim()) throw new Refused("There was nothing to add.");
  return text;
}

async function sure(question, given) {
  if (given.yes) return true;
  if (!process.stdin.isTTY) throw new Refused("Run it again with --yes to go ahead.");
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await rl.question(`${question} [y/N] `)).trim().toLowerCase();
  rl.close();
  return answer === "y" || answer === "yes";
}

export async function login(args) {
  const { given } = parse(args, { flags: ["no-browser"] });
  if (apiKey()) console.log("GENIFFY_API_KEY is set, and it is used before a browser sign-in. Unset it to use this one.");
  console.log("Opening Geniffy in your browser. Allow it there, and come back here.");
  const result = await signIn({
    browser: given["no-browser"] ? false : undefined,
    onUrl: (url) => console.log(`\nIf nothing opens, go to:\n${url}\n`),
  });
  console.log(result.message);
  return result.ok ? 0 : 1;
}

export async function logout() {
  const out = await signOut();
  console.log(out ? "Signed out, here and at Geniffy." : "This computer wasn't signed in.");
  if (apiKey()) console.log("GENIFFY_API_KEY is still set. Unset it to stop using it.");
  return 0;
}

export async function whoami(args) {
  const { given } = parse(args);
  if (apiKey()) {
    const me = await rest("/v1/me", "whoami");
    if (given.json) show(given, { via: "api_key", ...me });
    else console.log(`${me.name || "Your account"}, through GENIFFY_API_KEY.${me.space ? ` This key reaches one user: ${me.space}.` : ""}`);
    return 0;
  }
  const creds = credentials();
  await check();
  const signedIn = credentials() ?? creds;
  const access = String(signedIn?.scope || "").includes("memory:write") ? "read and write" : "read only";
  if (given.json) show(given, { via: "browser", scope: signedIn?.scope, signed_in_at: signedIn?.signed_in_at });
  else console.log(`Signed in through the browser since ${String(signedIn?.signed_in_at).slice(0, 10)}, ${access}. Your own memory.`);
  return 0;
}

export async function add(args) {
  const { words, given } = parse(args, { values: ["title", "project"] });
  const space = spaceOf(given);
  const text = await textFrom(words);
  const out = await tool("remember", { text, title: given.title, project: given.project, space });
  if (given.json) show(given, out);
  else console.log(`${out.message} ${out.source?.id ?? ""}`.trim());
  return 0;
}

export async function search(args) {
  const { words, given } = parse(args, { values: ["limit"] });
  const query = words.join(" ");
  if (!query) throw new Refused('Say what to look for: geniffy search "the Lumen renewal"');
  const out = await tool("search", { query, limit: count(given.limit, "--limit"), space: spaceOf(given) });
  if (given.json) show(given, out);
  else if (!out.results?.length) console.log("Nothing found.");
  else for (const m of out.results) console.log(line(m));
  return 0;
}

export async function ask(args) {
  const { words, given } = parse(args);
  const question = words.join(" ");
  if (!question) throw new Refused('Say what to ask: geniffy ask "Who signs the renewal?"');
  const out = await tool("ask", { question, space: spaceOf(given) }, { timeoutMs: 120_000 });
  if (given.json) show(given, out);
  else {
    console.log(out.answer ?? out.message ?? "Nothing you added supports an answer.");
    if (out.clash) console.log("\nYour memories disagree on this.");
  }
  return 0;
}

export async function briefing(args) {
  const { given } = parse(args, { values: ["project", "cue", "budget"] });
  const out = await tool("briefing", { project: given.project, cue: given.cue, budget_chars: count(given.budget, "--budget"),
                                       space: spaceOf(given) });
  if (given.json) show(given, out);
  else console.log(out.briefing || "Nothing is remembered yet.");
  return 0;
}

export async function memories(args) {
  const { given } = parse(args, { values: ["limit", "kind", "cursor"] });
  const out = await tool("list_memories", { kind: given.kind, limit: count(given.limit, "--limit"),
                                            cursor: given.cursor === undefined ? undefined : Number(given.cursor), space: spaceOf(given) });
  if (given.json) show(given, out);
  else {
    if (!out.memories?.length) console.log("No memories yet.");
    for (const m of out.memories ?? []) console.log(line(m));
    if (out.next != null) console.log(`\n${out.total} in all. Next page: --cursor ${out.next}`);
  }
  return 0;
}

export async function showOne(args) {
  const { words, given } = parse(args, { values: ["offset"] });
  const out = await tool("fetch", { id: memoryId(words[0]), offset: given.offset === undefined ? undefined : Number(given.offset),
                                    space: spaceOf(given) });
  if (given.json) show(given, out);
  else console.log(out.text);
  return 0;
}

export async function profile(args) {
  const { words, given } = parse(args);
  const out = await tool("profile", { subject: words.join(" ") || undefined, space: spaceOf(given) });
  if (given.json) show(given, out);
  else {
    const lines = (title, items) => {
      if (!items?.length) return;
      console.log(title);
      for (const item of items) console.log(`  ${typeof item === "string" ? item : item.text ?? item.value ?? JSON.stringify(item)}`);
    };
    lines("Lasting", out.lasting);
    lines("Right now", out.current);
    if (!out.lasting?.length && !out.current?.length) console.log("Nothing is known yet.");
  }
  return 0;
}

export async function correct(args) {
  const { words, given } = parse(args);
  const [id, ...right] = words;
  if (!id || !right.length) throw new Refused('Say which memory and what is right: geniffy correct memory:123 "It moved to June"');
  const out = await tool("correct", { id: memoryId(id), text: right.join(" "), space: spaceOf(given) });
  if (given.json) show(given, out);
  else console.log(out.message);
  return 0;
}

export async function forgetOne(args) {
  const { words, given } = parse(args, { flags: ["yes"] });
  const id = memoryId(words[0]);
  if (!(await sure(`Forget ${id} for good?`, given))) {
    console.log("Nothing was forgotten.");
    return 0;
  }
  const out = await tool("forget", { id, space: spaceOf(given) });
  if (given.json) show(given, out);
  else console.log(out.message);
  return 0;
}

export async function spaces(args) {
  const { given } = parse(args);
  const out = await rest("/v1/spaces", "Listing your app's users");
  if (given.json) show(given, out);
  else if (!out.spaces?.length) console.log("None of your app's users have memory yet.");
  else for (const s of out.spaces) console.log(`${s.space}  ${s.memories} memories from ${s.sources} sources`);
  return 0;
}

// A working memory with no sign-up: Geniffy makes one, and its key goes into the project's .env, which is kept out of
// git. Only the key's place is said, never the key, unless --json asks for the whole answer.
export async function instant(args) {
  const { words, given } = parse(args, { flags: ["force"], values: ["agent", "project", "env", "env-file"] });
  if (words.length) throw new Refused(`instant takes no words, only options (got "${words[0]}"). See geniffy --help.`);
  // Node reads --env-file itself, before this command starts, and stops if that file isn't there yet. --env is the same
  // option under a name Node leaves alone, so a file that is still to be made can be named.
  const named = given.env ?? given["env-file"];
  if (named !== undefined && !String(named).trim()) throw new Refused("--env got a blank path. Leave it out to use .env here.");

  const cwd = process.cwd();
  const file = path.resolve(cwd, named || ".env");
  const here = path.relative(cwd, file);
  const shown = here && !here.startsWith("..") && !path.isAbsolute(here) ? here : file;
  let before = "";
  try {
    before = fs.readFileSync(file, "utf8");
  } catch (err) {
    if (err.code !== "ENOENT") throw new Refused(`Couldn't read ${shown} (${err.code || "error"}).`);
    if (!fs.existsSync(path.dirname(file))) throw new Refused(`There is no folder for ${shown}. Make it first, or name another file with --env.`);
  }

  if (hasValue(before, KEY_NAME) && !given.force) {
    if (given.json) show(given, { status: "exists", env_file: file });
    else console.log(`${shown} already has a ${KEY_NAME}, so nothing was made or changed. To make a new memory and replace it: geniffy instant --force`);
    return 0;
  }

  const answer = await makeInstant({ agent: clip(given.agent, AGENT_MAX, detectAgent()), project: clip(given.project, PROJECT_MAX, defaultProject(cwd)) });
  try {
    fs.writeFileSync(file, setEnv(before, { [KEY_NAME]: answer.key, [CLAIM_NAME]: answer.claim_url }), { mode: 0o600 });
  } catch (err) {
    throw new Refused(`Couldn't write ${shown} (${err.code || "error"}). The memory that was just made is lost: run it again once the file can be written.`);
  }
  let ignored = false;
  try {
    ignored = keepOutOfGit(file);
  } catch (err) {
    console.error(`Couldn't update .gitignore (${err.code || "error"}). Add ${path.basename(file)} to it yourself: it now holds a key.`);
  }

  if (given.json) {
    show(given, { ...answer, env_file: file, gitignore: ignored });
    return 0;
  }
  const expires = answer.expires_at && dateInWords(answer.expires_at);
  console.log("Your Geniffy memory is ready.");
  console.log(`The key is in ${shown}${ignored ? ", which git ignores" : ""}. It is not shown here.`);
  console.log(`To keep this memory, open: ${answer.claim_url}`);
  if (expires) console.log(`Unclaimed, it is deleted on ${expires}.`);
  return 0;
}

// ---- geniffy skills: pull, list and outcome. The work is in skills.mjs; here is what a person reads. ----

export async function skills(args) {
  const [what, ...more] = args;
  const commands = { pull: skillsPull, list: skillsList, outcome: skillsOutcome };
  if (!Object.hasOwn(commands, what ?? "")) {
    throw new Refused(what ? `geniffy skills has no "${what}": it is pull, list or outcome. See geniffy --help.`
      : "Say which: geniffy skills pull, list or outcome. See geniffy --help.");
  }
  return commands[what](more);
}

function onlyOptions(command, words, given) {
  if (words.length) throw new Refused(`geniffy skills ${command} takes no words, only options (got "${words[0]}"). See geniffy --help.`);
  if (given.space !== undefined) throw new Refused("geniffy skills takes no --space.");
}

const asArg = (text) => (/^[\w.@-]+$/.test(text) ? text : JSON.stringify(text));
const counted = (n) => (Number.isSafeInteger(n) && n >= 0 ? n : 0);

// "4 skills: 2 written, 1 updated, 1 up to date, 1 removed, 1 left as is." Each skill counts once, by the most its
// folders needed, and as left as is too when one of its folders was.
function skillsSummary(out, ahead) {
  const parts = [[out.written, "written", "to write"], [out.updated, "updated", "to update"], [out.up_to_date, "up to date", "up to date"],
                 [out.removed, "removed", "to remove"], [out.left, "left as is", "to leave as is"], [out.failed, "failed", "failed"],
                 [out.skipped, "skipped", "skipped"]]
    .filter(([names]) => names.length).map(([names, done, todo]) => `${names.length} ${ahead ? todo : done}`);
  const where = out.home ? "your home folder" : plain(out.project);
  if (!out.skills) return parts.length ? `No skills for ${where} now: ${parts.join(", ")}.` : `No skills for ${where} yet.`;
  return `${out.skills} skill${out.skills === 1 ? "" : "s"}: ${parts.join(", ")}.`;
}

async function skillsPull(args) {
  const { words, given } = parse(args, { flags: ["check", "dry-run", "home"], values: ["project"] });
  onlyOptions("pull", words, given);
  const out = await pullSkills({ home: Boolean(given.home), project: given.project, check: Boolean(given.check),
                                 dryRun: Boolean(given["dry-run"]) });
  const code = given.check && out.behind ? 1 : 0;
  if (given.json) {
    show(given, out);
    return code;
  }
  for (const warning of out.warnings) console.error(warning);
  for (const h of out.held) console.log(`Not written: ${h.name}: ${h.why}`);
  if (given.check) {
    if (out.behind) {
      console.log("The skills here are behind Geniffy's:");
      for (const f of out.folders) if (["write", "update", "remove"].includes(f.action)) console.log(`  ${f.action.padEnd(6)}  ${f.path}`);
      if (out.lock_changes) console.log(`  ${"lock".padEnd(6)}  ${out.lock_name}`);
      const again = `geniffy skills pull${out.home ? " --home" : ""}${given.project === undefined ? "" : ` --project ${asArg(out.project)}`}`;
      console.log(out.home ? `Run ${again} to bring them up to date.` : `Run ${again}, and commit what it changes.`);
    } else console.log("The skills here are up to date.");
  } else if (given["dry-run"]) {
    for (const f of out.folders) if (f.action !== "same") console.log(`Would ${f.action.padEnd(6)}  ${f.path}`);
    console.log(skillsSummary(out, true));
    console.log("--dry-run: nothing was changed.");
  } else {
    console.log(skillsSummary(out, false));
    if (out.first_lock && out.git) console.log(`Commit .agents/skills, .claude/skills and ${LOCK_NAME} so your team's agents get them too.`);
  }
  if (out.note) console.log(out.note);
  return code;
}

async function skillsList(args) {
  const { words, given } = parse(args, { flags: ["home"], values: ["project"] });
  onlyOptions("list", words, given);
  const out = await listSkills({ home: Boolean(given.home), project: given.project });
  if (given.json) {
    show(given, out);
    return 0;
  }
  for (const warning of out.warnings) console.error(warning);
  const rows = [...out.skills.map((s) => [s.name, s.state]), ...out.left.map((name) => [name, "no longer at Geniffy: a pull removes it"])];
  if (!out.skills.length) console.log(`No skills for ${out.home ? "your home folder" : plain(out.project)} yet.`);
  const width = Math.max(0, ...rows.map(([name]) => name.length));
  for (const [name, state] of rows) console.log(`${name.padEnd(width)}  ${state}`);
  for (const h of out.held) console.log(`Not written: ${h.name}: ${h.why}`);
  if (out.note) console.log(out.note);
  return 0;
}

async function skillsOutcome(args) {
  const { words, given } = parse(args, { flags: ["helped", "failed"], values: ["session", "agent"] });
  if (given.space !== undefined) throw new Refused("geniffy skills takes no --space.");
  if (words.length !== 1) throw new Refused("Say which skill, and whether it helped: geniffy skills outcome fix-pnpm-lockfile-mismatch --helped");
  if (Boolean(given.helped) === Boolean(given.failed)) throw new Refused("Say --helped or --failed: one of the two.");
  const out = await skillOutcome({ which: words[0], helped: Boolean(given.helped), session: given.session, agent: given.agent });
  if (given.json) show(given, out);
  else {
    const said = out.counted ? `Counted on ${out.name}: helped ${counted(out.helped)}, failed ${counted(out.failed)}.` : "Already counted for this session.";
    console.log(out.status === "ended" ? `${said} It has retired, so agents are no longer given it.` : said);
  }
  return 0;
}
