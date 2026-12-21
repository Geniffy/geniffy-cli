// geniffy instant: a working memory with no sign-up. Geniffy makes one and gives back a key and a link to claim it. This
// file asks for it, puts the key in the project's .env, keeps that file out of git, and works out the names to send. The
// command that prints for a person is in commands.mjs.
import fs from "node:fs";
import path from "node:path";
import { API, fetchWithin } from "./auth.mjs";
import { AGENT, Refused, unreachable } from "./memory.mjs";

export const KEY_NAME = "GENIFFY_API_KEY";
export const CLAIM_NAME = "GENIFFY_CLAIM_URL";
export const AGENT_MAX = 40; // what the API takes
export const PROJECT_MAX = 80;

// A coding tool that marks the shells it runs, by a variable and the value it sets. Only names that are certain are
// here; add the others when each one is checked against the tool.
const TOOLS = [["CLAUDECODE", "1", "claude-code"]];

export function detectAgent(env = process.env) {
  for (const [name, value, label] of TOOLS) if (env[name] === value) return label;
  return "cli";
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// "26 Dec 2026", in UTC so it reads the same wherever it is run; null when it is not a date.
export function dateInWords(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

// The name in pyproject.toml's [project] table, if that is where it is.
function pyprojectName(text) {
  let inProject = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("[")) inProject = /^\[\s*project\s*\]\s*(#.*)?$/.test(line);
    else if (inProject) {
      const name = line.match(/^name\s*=\s*(["'])(.+?)\1/)?.[2];
      if (name) return name;
    }
  }
  return null;
}

const read = (file) => {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
};

// What the app is called: package.json, else pyproject.toml, else the folder.
export function defaultProject(dir) {
  try {
    const name = JSON.parse(read(path.join(dir, "package.json")) ?? "null")?.name;
    if (typeof name === "string" && name.trim()) return name.trim();
  } catch {}
  const py = pyprojectName(read(path.join(dir, "pyproject.toml")) ?? "");
  return py?.trim() || path.basename(path.resolve(dir)) || "project";
}

// A name as the API takes it: trimmed, cut to the length it allows, and the default when nothing is left.
export const clip = (value, max, fallback) => String(value ?? "").trim().slice(0, max).trim() || fallback;

// ---- the .env file ----

// NAME=value, with `export ` allowed in front, as dotenv files are written.
const ENV_LINE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/;

// A line that gives a name a value that is not empty: KEY=, KEY="" and KEY='  ' do not count.
export function hasValue(text, name) {
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(ENV_LINE);
    if (!m || m[1] !== name) continue;
    const rest = m[2].trim();
    const quoted = rest.match(/^(["'])(.*?)\1/);
    const value = quoted ? quoted[2] : rest.split(/(?:^|\s)#/)[0];
    if (value.trim()) return true;
  }
  return false;
}

// The text with each name set to its value: a line already there is replaced where it stands, any second line for the
// same name goes (it would win over the first), a name not there is added at the end, and every other line stays as
// it was. A file that uses Windows line endings keeps them; any other gets \n.
export function setEnv(text, values) {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text === "" ? [] : text.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop(); // the newline that ended the file
  const waiting = new Set(Object.keys(values));
  const out = [];
  for (const line of lines) {
    const name = line.match(ENV_LINE)?.[1];
    if (name === undefined || !Object.hasOwn(values, name)) out.push(line);
    else if (waiting.delete(name)) out.push(`${name}=${values[name]}`);
  }
  for (const name of waiting) out.push(`${name}=${values[name]}`);
  return out.join(eol) + eol;
}

// ---- .gitignore ----

const globOf = (pattern) => new RegExp(`^${pattern.replace(/[.+^${}()|\\[\]]/g, "\\$&").replace(/\*+/g, "[^/]*").replace(/\?/g, "[^/]")}$`);

// Does this .gitignore leave a file of this name, in the same folder, out of git? The lines are read in order, as git
// does, so a later `!.env` undoes an earlier `.env*`. A line about a folder, or about a path, is not about this file.
export function ignores(text, name) {
  let ignored = false;
  for (const raw of text.split(/\r?\n/)) {
    let pattern = raw.trim();
    if (!pattern || pattern.startsWith("#")) continue;
    const undo = pattern.startsWith("!");
    if (undo) pattern = pattern.slice(1);
    pattern = pattern.replace(/^\*\*\//, "").replace(/^\//, "");
    if (!pattern || pattern.includes("/")) continue; // a folder (trailing /) or a path
    if (globOf(pattern).test(name)) ignored = !undo;
  }
  return ignored;
}

// Makes sure the .gitignore beside the env file covers it: made if it is missing, and a line added if it is not
// covered. Returns whether it covers it now.
export function keepOutOfGit(envFile) {
  const file = path.join(path.dirname(envFile), ".gitignore");
  const name = path.basename(envFile);
  const text = read(file) ?? "";
  if (ignores(text, name)) return true;
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  fs.appendFileSync(file, `${text && !text.endsWith("\n") ? eol : ""}${name}${eol}`);
  return true;
}

// ---- the call ----

// What Geniffy says when it refuses, if it gave no words of its own.
const REFUSED = {
  instant_off: "Instant memory is switched off at Geniffy right now. Try again later.",
  instant_limit: "Too many instant memories have been made from here. Try again later.",
  invalid_request: "Geniffy did not accept that request.",
};

// What the answer has to hold. The key and the link go into a file as they are, so a value with a space, a quote or a
// line break in it is not written.
const KEY_FORM = /^[A-Za-z0-9_.-]{8,}$/;
const LINK_FORM = /^https?:\/\/[^\s"'`$#\\]+$/;

export async function makeInstant({ agent, project }) {
  const body = {};
  if (agent) body.agent = agent;
  if (project) body.project = project;
  let res;
  try {
    res = await fetchWithin(`${API}/v1/instant`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", "User-Agent": AGENT },
      body: JSON.stringify(body),
    }, 30_000);
  } catch (err) {
    throw unreachable(err);
  }
  const answer = await res.json().catch(() => null);
  if (!res.ok) throw new Refused(answer?.error?.message || REFUSED[answer?.error?.code] || `Geniffy answered HTTP ${res.status}.`);
  if (!KEY_FORM.test(answer?.key ?? "") || !LINK_FORM.test(answer?.claim_url ?? "")) {
    throw new Refused("Geniffy answered in a way this version doesn't know. Try: npx geniffy-cli@latest instant");
  }
  return answer;
}
