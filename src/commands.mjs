// The commands that work with your memory. Each prints for a person, or the whole answer as JSON with --json, for a
// script or an agent. Each returns the exit code.
import readline from "node:readline/promises";
import { apiKey, credentials, signIn, signOut } from "./auth.mjs";
import { Refused, check, rest, tool } from "./memory.mjs";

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
