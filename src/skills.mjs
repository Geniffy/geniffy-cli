// geniffy skills: the skills a project proved, as open Agent Skills folders (a SKILL.md and the files beside it) in
// .agents/skills and .claude/skills, where coding agents look for them. A pull asks Geniffy for them, checks all that
// comes back before anything touches the disk, and writes only where it wrote before and nothing has changed since:
// geniffy-skills.lock.json keeps each file a pull wrote, with its hash. A folder or a file a person made or changed is
// never written over or removed. With GENIFFY_API_KEY it asks the REST API; signed in with the browser instead, it asks
// the MCP server, as the memory commands do. The commands that print for a person are in commands.mjs.
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { apiKey, credentials } from "./auth.mjs";
import { NOT_SIGNED_IN, Refused, rest, tool } from "./memory.mjs";

export const TARGETS = [".agents/skills", ".claude/skills"];
export const LOCK_NAME = "geniffy-skills.lock.json";
const HOME_LOCK = ".agents/.geniffy-skills.lock.json"; // in the home folder, where nobody commits it
const UNKNOWN = "Geniffy answered in a way this version doesn't know. Try: npx geniffy-cli@latest";
const PROJECT_MAX = 200; // what the API takes, and what the Claude Code add-on sends
const SESSION_MAX = 200;
const AGENT_MAX = 60;
const STALE_MS = 10 * 60_000;

// What Geniffy may send. A name becomes a folder and a path a file inside it: nothing it sends reaches outside.
const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const NAME_MAX = 64;
const FILE = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/;
const HEX = /^[0-9a-f]{64}$/;
const DEVICE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i; // names Windows keeps for devices, whatever follows a dot
const LEFTOVER = /^\.[a-z0-9-]+\.geniffy-(tmp|old)-[0-9a-f]{8}$/;

export const isName = (v) => typeof v === "string" && v.length <= NAME_MAX && NAME.test(v);
// A path inside a skill: relative, forward slashes, and no part that is empty, hidden, . or .., or that Windows would
// change (a dot at the end) or take for a device.
export const isFilePath = (p) => typeof p === "string" && FILE.test(p)
  && p.split("/").every((part) => !part.startsWith(".") && !part.endsWith(".") && !DEVICE.test(part));

const lf = (text) => text.replace(/\r\n/g, "\n");
const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");
// A file's hash as the lock keeps it: of its text with \r\n made \n, so a checkout that turned \n into \r\n (git's
// autocrlf on Windows) does not look edited. Geniffy hashes the text it sends the same way.
export const hashOf = (text) => sha256(lf(text));

// Words from Geniffy, safe to print: no control characters (a terminal takes some as commands), and not too long.
export function plain(value, max = 300, { lines = false } = {}) {
  const text = String(value ?? "").replace(lines ? /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g : /[\u0000-\u001f\u007f-\u009f]/g, " ");
  return text.length > max ? `${text.slice(0, max - 3)}...` : text;
}
const quoted = (value) => `"${plain(value, 80)}"`;

const idOf = (v) => {
  const n = typeof v === "string" && /^\d{1,16}$/.test(v) ? Number(v) : v;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};
const isObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);

// ---- where ----

// Where a pull writes. In a git repository, its top folder (a linked worktree's own); else the folder it runs in. With
// home, the home folder, for the skills that are a person's own in every project.
export function placeOf({ home = false, cwd = process.cwd() } = {}) {
  if (home) {
    const root = os.homedir();
    return { root, home: true, git: false, lockFile: path.join(root, ...HOME_LOCK.split("/")), lockName: `~/${HOME_LOCK}`,
             shown: (rel) => `~/${rel}` };
  }
  const git = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd, encoding: "utf8", windowsHide: true });
  const top = git.status === 0 ? git.stdout.trim() : "";
  const root = path.resolve(cwd, top || ".");
  return { root, home: false, git: Boolean(top), lockFile: path.join(root, LOCK_NAME), lockName: LOCK_NAME, shown: (rel) => rel };
}

// The project's name, worked out the way the Claude Code add-on does (projectName in its lib.mjs), so the skills its
// sessions taught are the ones pulled here: the folder's name, and for a git worktree (Claude Code makes its own in
// app/.claude/worktrees/brave-fox) the name of the repository it was made from. Change the two together.
export function projectName(dir) {
  const full = path.resolve(dir || process.cwd()).replace(/[\\/]\.claude[\\/]worktrees[\\/].*$/, "");
  return path.basename(madeFrom(full) || full).slice(0, PROJECT_MAX) || "a project";
}

// a linked worktree's .git is a file that says where the repository is: "gitdir: /work/app/.git/worktrees/brave-fox"
function madeFrom(dir) {
  try {
    const at = /^gitdir:\s*(.+?)[\\/]\.git[\\/]worktrees[\\/]/.exec(fs.readFileSync(path.join(dir, ".git"), "utf8"));
    return at && path.resolve(dir, at[1]);
  } catch {
    return null;
  }
}

function projectFor(given, root) {
  if (given === undefined) return projectName(root);
  const name = String(given).trim();
  if (!name) throw new Refused("--project got a blank name. Leave it out to use this folder's.");
  return name.slice(0, PROJECT_MAX);
}

const at = (dir, rel) => path.join(dir, ...rel.split("/"));

function lstat(p) {
  try {
    return fs.lstatSync(p);
  } catch (err) {
    if (err.code === "ENOENT" || err.code === "ENOTDIR") return null;
    throw err;
  }
}

function fileHash(dir, rel) {
  try {
    return hashOf(fs.readFileSync(at(dir, rel), "utf8"));
  } catch {
    return null;
  }
}

// Everything in a folder, by its path inside it: "dir", "file", or "other" for a link or anything else. Links are
// never followed, so nothing outside the folder is read, written or removed through one.
function walk(dir, prefix = "", out = new Map()) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = `${prefix}${entry.name}`;
    if (entry.isDirectory()) {
      out.set(rel, "dir");
      walk(path.join(dir, entry.name), `${rel}/`, out);
    } else out.set(rel, entry.isFile() ? "file" : "other");
  }
  return out;
}

// The folders to write, each once: where .claude/skills is a link to .agents/skills (or the other way round), the two
// names are one folder.
function basesOf(root) {
  const real = (rel) => {
    try {
      return fs.realpathSync.native(at(root, rel));
    } catch {
      return null;
    }
  };
  const [first, second] = TARGETS.map(real);
  return first && first === second ? TARGETS.slice(0, 1) : TARGETS;
}

// ---- the lock ----

// JSON with 2 spaces and every object's keys in order, as the lock is kept. By hand, because JSON.stringify puts keys
// that look like numbers first, whatever their order.
function json(value, indent = "") {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  const inner = `${indent}  `;
  if (Array.isArray(value)) return value.length ? `[\n${value.map((v) => inner + json(v, inner)).join(",\n")}\n${indent}]` : "[]";
  const keys = Object.keys(value).sort();
  return keys.length ? `{\n${keys.map((k) => `${inner}${JSON.stringify(k)}: ${json(value[k], inner)}`).join(",\n")}\n${indent}}` : "{}";
}
export const lockText = (lock) => `${json(lock)}\n`;

// The lock as it is: what earlier pulls wrote. Only a path a pull could have written is taken from it, so a lock that
// was edited to name some other file never gets that file written over or removed.
export function readLock(place) {
  let text;
  try {
    text = fs.readFileSync(place.lockFile, "utf8");
  } catch (err) {
    if (err.code === "ENOENT" || err.code === "ENOTDIR") return { exists: false, text: null, skills: {}, warnings: [] };
    throw new Refused(`Couldn't read ${place.lockName} (${err.code || "error"}).`);
  }
  let raw = null;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {}
  if (typeof raw?.version === "number" && raw.version > 1) {
    throw new Refused(`${place.lockName} was written by a newer geniffy. Update it: npx geniffy-cli@latest skills pull`);
  }
  if (raw?.version !== 1 || !isObject(raw.skills)) {
    throw new Refused(`${place.lockName} is not a skills lock this can read, so nothing was changed. Restore it from git, or `
      + "delete it and the skill folders it names, and pull again.");
  }
  const skills = {}, warnings = [];
  for (const [name, entry] of Object.entries(raw.skills)) {
    const files = {};
    for (const [rel, hash] of Object.entries(isObject(entry?.files) ? entry.files : {})) {
      if (isName(name) && ownPath(rel, name) && typeof hash === "string" && HEX.test(hash)) files[rel] = hash;
      else warnings.push(`${place.lockName} names ${quoted(rel)}, which a pull never writes, so it is left alone.`);
    }
    if (isName(name)) skills[name] = { files, id: idOf(entry?.id), version: Number.isSafeInteger(entry?.version) ? entry.version : null };
  }
  return { exists: true, text, skills, warnings };
}

// One of a pull's own paths for this skill: .agents/skills/<name>/<file> or .claude/skills/<name>/<file>.
function ownPath(rel, name) {
  const base = TARGETS.find((t) => rel.startsWith(`${t}/${name}/`));
  return Boolean(base) && isFilePath(rel.slice(base.length + name.length + 2));
}

// The lock's files for one folder, by their paths inside it.
function within(entry, rel) {
  const pre = `${rel}/`;
  return Object.fromEntries(Object.entries(entry?.files ?? {}).filter(([p]) => p.startsWith(pre)).map(([p, h]) => [p.slice(pre.length), h]));
}

function writeLock(place, text, before) {
  const body = before?.includes("\r\n") ? text.replace(/\n/g, "\r\n") : text; // a checkout with \r\n keeps them
  fs.mkdirSync(path.dirname(place.lockFile), { recursive: true });
  const tmp = `${place.lockFile}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, body);
  if (!moved(tmp, place.lockFile)) {
    discard(tmp);
    fs.writeFileSync(place.lockFile, body);
  }
}

// ---- what Geniffy sent ----

// Someone to ask as: a key, or a browser sign-in kept here. Said before anything else is done.
function mustBeSignedIn() {
  if (!apiKey() && !credentials()) throw new Refused(NOT_SIGNED_IN);
}

// The skills as folders. The REST API sends them as `skills`; the MCP server's skills tool, asked for skill_md, sends the
// same folders as `folders`. Everything else in the answer is the same.
async function fetchSkills(project) {
  if (apiKey()) {
    const query = new URLSearchParams(project === null ? { home: "true" } : { project });
    const answer = await rest(`/v1/skills/files?${query}`, "geniffy skills", { timeoutMs: 60_000 });
    if (!isObject(answer) || !Array.isArray(answer.skills)) throw new Refused(UNKNOWN);
    return answer;
  }
  const args = project === null ? { format: "skill_md", home: true } : { project, format: "skill_md" };
  const out = await tool("skills", args, { timeoutMs: 60_000 });
  if (!isObject(out) || !Array.isArray(out.folders)) throw new Refused(UNKNOWN);
  return { skills: out.folders, held: out.held, complete: out.complete, note: out.note };
}

// The skills that can be written, and for each one that can't, why. All of it is checked before anything is written.
export function checkSkills(list) {
  const good = [], skipped = [], seen = new Set();
  for (const s of list) {
    const why = refusal(s, seen);
    if (why) {
      skipped.push({ name: plain(s?.name, 80), why });
      continue;
    }
    seen.add(s.name);
    good.push({ id: idOf(s.id), name: s.name, version: Number.isSafeInteger(s.version) ? s.version : null,
                files: s.files.map((f) => ({ path: f.path, content: f.content, hash: hashOf(f.content) }))
                  .sort((a, b) => (a.path < b.path ? -1 : 1)) });
  }
  return { good, skipped };
}

function refusal(s, seen) {
  if (!isObject(s)) return "it is not a skill";
  if (!isName(s.name)) return "its name can't be a folder's (a-z, 0-9 and single dashes, at most 64)";
  if (seen.has(s.name)) return "it came twice";
  if (idOf(s.id) === null) return "it has no id";
  if (!Array.isArray(s.files) || !s.files.length) return "it has no files";
  const paths = new Map(); // in lower case, as Windows and macOS see them, to what was sent
  for (const f of s.files) {
    if (!isObject(f) || !isFilePath(f.path)) return `its file ${quoted(f?.path)} is not a plain path inside the skill`;
    if (typeof f.content !== "string") return `its file ${f.path} has no text`;
    const given = String(f.sha256 ?? "").toLowerCase();
    if (given !== sha256(f.content) && given !== hashOf(f.content)) return `its file ${f.path} does not match its sha256`;
    const key = f.path.toLowerCase();
    if (paths.has(key)) return `its files ${paths.get(key)} and ${f.path} would be one file`;
    paths.set(key, f.path);
  }
  for (const key of paths.keys()) {
    const parts = key.split("/");
    for (let i = 1; i < parts.length; i++) {
      const folder = parts.slice(0, i).join("/");
      if (paths.has(folder)) return `its file ${paths.get(folder)} is also a folder`;
    }
  }
  if (paths.get("skill.md") !== "SKILL.md") return "it has no SKILL.md";
  return null;
}

const heldOf = (answer) => (Array.isArray(answer.held) ? answer.held : []).filter(isObject)
  .map((h) => ({ name: plain(h.name, 80), why: plain(h.why) }));
const noteOf = (answer) => (typeof answer.note === "string" && answer.note.trim() ? plain(answer.note, 2000, { lines: true }).trim() : null);

// ---- the plan ----

// What a pull would do in each folder, worked out without changing anything:
//   write   the folder is not there                    update  Geniffy's copy, unchanged since, is behind
//   same    up to date                                 leave   a person's folder, or a file changed by hand
//   remove  the skill left Geniffy; its files are as written, so they go
export function plan(place, answer, lock) {
  const { good, skipped } = checkSkills(answer.skills);
  const bases = basesOf(place.root);
  const steps = good.flatMap((s) => bases.map((base) => folderPlan(place, s, base, lock.skills[s.name])));
  const listed = new Set(answer.skills.map((s) => s?.name));
  // Only a whole list says a skill left: from one that was cut short, nothing is removed.
  const gone = answer.complete === true ? Object.keys(lock.skills).filter((name) => !listed.has(name)) : [];
  for (const name of gone) {
    for (const base of TARGETS) {
      const step = removalPlan(place, name, base, lock.skills[name]);
      if (step) steps.push(step);
    }
  }
  return { good, skipped, gone, steps };
}

function folderPlan(place, skill, base, entry) {
  const rel = `${base}/${skill.name}`;
  const locked = within(entry, rel);
  const step = { kind: "folder", skill: skill.name, rel, dir: at(place.root, rel), files: skill.files, locked, drop: [], warnings: [] };
  const leave = (why, warnings) => Object.assign(step, { action: "leave", why, warnings });
  const notOurs = (p) => leave("not_geniffy", [`${place.shown(p)} was not written by Geniffy, so it is left as is`]);
  try {
    const st = lstat(step.dir);
    if (!st) return Object.assign(step, { action: "write" });
    if (!st.isDirectory() || !Object.keys(locked).length) return notOurs(rel);
    const disk = walk(step.dir);
    const changed = Object.keys(locked).filter((p) => disk.has(p) && (disk.get(p) !== "file" || fileHash(step.dir, p) !== locked[p]));
    if (changed.length) {
      return leave("changed", changed.map((p) => `${place.shown(`${rel}/${p}`)} was changed by hand, so it is left as is; `
        + "delete it to take Geniffy's version"));
    }
    // Files a person added beside Geniffy's stay. Geniffy's own are then written where they are, not swapped whole,
    // unless something of theirs is where one of Geniffy's would go.
    const theirs = [...disk].filter(([p, kind]) => kind !== "dir" && !Object.hasOwn(locked, p));
    const obstacle = theirs.length ? skill.files.map((f) => obstacleTo(f.path, disk, locked)).find(Boolean) : null;
    if (obstacle) return notOurs(`${rel}/${obstacle}`);
    const wanted = new Set(skill.files.map((f) => f.path));
    step.drop = Object.keys(locked).filter((p) => !wanted.has(p) && disk.get(p) === "file");
    const behind = step.drop.length > 0 || skill.files.some((f) => disk.get(f.path) !== "file" || fileHash(step.dir, f.path) !== f.hash);
    if (!behind) return Object.assign(step, { action: "same" });
    return Object.assign(step, { action: "update", mode: theirs.length ? "in-place" : "swap" });
  } catch (err) {
    return leave("unreadable", [`Couldn't read ${place.shown(rel)} (${err.code || "error"}), so it is left as is`]);
  }
}

// What stands where one of Geniffy's files is to go and is not Geniffy's: something at its path, or a file or a link
// where one of its folders would be.
function obstacleTo(p, disk, locked) {
  if (disk.has(p) && !(Object.hasOwn(locked, p) && disk.get(p) === "file")) return p;
  const parts = p.split("/");
  for (let i = 1; i < parts.length; i++) {
    const q = parts.slice(0, i).join("/");
    if (disk.has(q) && disk.get(q) !== "dir" && !Object.hasOwn(locked, q)) return q;
  }
  return null;
}

function removalPlan(place, name, base, entry) {
  const rel = `${base}/${name}`;
  const locked = within(entry, rel);
  if (!Object.keys(locked).length) return null;
  const step = { kind: "removal", skill: name, rel, dir: at(place.root, rel), locked, remove: [], warnings: [] };
  try {
    if (lstat(step.dir)?.isDirectory()) {
      const disk = walk(step.dir);
      for (const [p, h] of Object.entries(locked)) {
        if (!disk.has(p)) continue;
        if (disk.get(p) === "file" && fileHash(step.dir, p) === h) step.remove.push(p);
        else step.warnings.push(`${place.shown(`${rel}/${p}`)} was changed by hand, so it is left as is, though Geniffy no longer has this skill`);
      }
    }
  } catch (err) {
    step.warnings.push(`Couldn't read ${place.shown(rel)} (${err.code || "error"}), so it is left as is`);
  }
  // forget: nothing of it is on the disk any more, and only the lock changes
  step.action = step.remove.length ? "remove" : step.warnings.length ? "leave" : "forget";
  return step;
}

// The lock after the pull: each skill's files as Geniffy wrote them and they still are.
function nextLock(project, lock, answer, planned) {
  const skills = {};
  const made = new Set(planned.good.map((s) => s.name));
  const listed = new Set(answer.skills.map((s) => s?.name));
  const retry = new Set(planned.steps.filter((s) => s.kind === "removal" && s.failed).map((s) => s.skill));
  for (const [name, entry] of Object.entries(lock.skills)) {
    // One that came back but couldn't be written, wasn't in a list cut short, or couldn't be removed: as it was.
    if (!made.has(name) && (answer.complete !== true || listed.has(name) || retry.has(name))) skills[name] = entry;
  }
  for (const s of planned.good) {
    const steps = planned.steps.filter((f) => f.kind === "folder" && f.skill === s.name);
    const files = Object.assign({}, ...steps.map(filesOf));
    const current = steps.some((f) => f.action !== "leave");
    skills[s.name] = { files, id: s.id, version: current ? s.version : lock.skills[s.name]?.version ?? s.version };
  }
  for (const [name, entry] of Object.entries(skills)) if (!Object.keys(entry.files).length) delete skills[name];
  return { project, skills, version: 1 };
}

// One folder's files in the lock after the pull: Geniffy's new ones once written, the old ones where it was left.
function filesOf(step) {
  const pre = `${step.rel}/`;
  const keyed = (pairs) => Object.fromEntries(pairs.map(([p, h]) => [pre + p, h]));
  if (step.action === "leave") return keyed(Object.entries(step.locked));
  if (!step.failed) return keyed(step.files.map((f) => [f.path, f.hash]));
  // it stopped part way: each file as it is now, when that is Geniffy's new text or the text it wrote before
  let disk = new Map();
  try {
    disk = walk(step.dir);
  } catch {}
  const now = (p, h) => disk.get(p) === "file" && fileHash(step.dir, p) === h;
  const pairs = step.files.filter((f) => now(f.path, f.hash)).map((f) => [f.path, f.hash]);
  for (const [p, h] of Object.entries(step.locked)) if (!pairs.some(([q]) => q === p) && now(p, h)) pairs.push([p, h]);
  return keyed(pairs);
}

// ---- writing ----

const moved = (from, to) => {
  try {
    fs.renameSync(from, to);
    return true;
  } catch {
    return false;
  }
};
const discard = (p) => {
  try {
    fs.rmSync(p, { recursive: true, force: true, maxRetries: 3 });
    return true;
  } catch {
    return false;
  }
};
const beside = (step, kind) => path.join(path.dirname(step.dir), `.${step.skill}.geniffy-${kind}-${randomBytes(4).toString("hex")}`);

function fill(dir, files) {
  fs.mkdirSync(dir);
  for (const f of files) {
    const file = at(dir, f.path);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, f.content);
  }
}

// A file of Geniffy's goes only while it is still as Geniffy wrote it.
function unlinkIf(dir, rel, hash) {
  if (lstat(at(dir, rel))?.isFile() && fileHash(dir, rel) === hash) fs.unlinkSync(at(dir, rel));
}

// Folders inside a skill's folder left empty by files that went, deepest first.
function prune(dir, rels) {
  const folders = new Set();
  for (const rel of rels) {
    const parts = rel.split("/");
    for (let i = parts.length - 1; i > 0; i--) folders.add(parts.slice(0, i).join("/"));
  }
  for (const rel of [...folders].sort((a, b) => b.split("/").length - a.split("/").length)) {
    try {
      fs.rmdirSync(at(dir, rel));
    } catch {}
  }
}

// The files written where they are. Geniffy's old files the new version doesn't have go first (one may stand where a
// new folder goes); then each file that differs is written.
function inPlace(step) {
  fs.mkdirSync(step.dir, { recursive: true });
  for (const p of step.drop) unlinkIf(step.dir, p, step.locked[p]);
  prune(step.dir, step.drop);
  for (const f of step.files) {
    const file = at(step.dir, f.path);
    if (lstat(file)?.isFile() && fileHash(step.dir, f.path) === f.hash) continue;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, f.content);
  }
}

// A folder is made whole under a name of its own beside the real one, and renamed into place: an agent that reloads
// its skills while this runs never reads half of one. The old folder is renamed aside first, then removed. Where a
// rename is refused (on Windows, while a file in the folder is open), the files are written where they are instead.
function writeFolder(step, place, warnings) {
  fs.mkdirSync(path.dirname(step.dir), { recursive: true });
  if (step.mode === "in-place") return inPlace(step);
  const tmp = beside(step, "tmp");
  try {
    fill(tmp, step.files);
  } catch (err) {
    discard(tmp);
    throw err;
  }
  if (step.action === "write") {
    if (!moved(tmp, step.dir)) {
      inPlace(step);
      discard(tmp);
    }
    return undefined;
  }
  const old = beside(step, "old");
  if (!moved(step.dir, old)) {
    discard(tmp);
    return inPlace(step);
  }
  if (!moved(tmp, step.dir)) {
    moved(old, step.dir); // the old one back, and the files written into it (into a new one, if it can't come back)
    inPlace(step);
    discard(tmp);
  }
  if (!discard(old)) warnings.push(`Couldn't remove ${place.shown(`${path.posix.dirname(step.rel)}/${path.basename(old)}`)}: delete it.`);
  return undefined;
}

function removeFiles(step) {
  for (const p of step.remove) unlinkIf(step.dir, p, step.locked[p]);
  prune(step.dir, step.remove);
  try {
    fs.rmdirSync(step.dir); // the folder goes only when nothing else is left in it
  } catch {}
}

// A pull that stopped part way can leave its own temporary folders behind (.name.geniffy-tmp-1a2b3c4d). The next one
// clears them, once they are too old to be another pull's still at work.
function clearLeftovers(place) {
  for (const base of TARGETS) {
    let names = [];
    try {
      names = fs.readdirSync(at(place.root, base));
    } catch {
      continue;
    }
    for (const name of names.filter((n) => LEFTOVER.test(n))) {
      const p = at(place.root, `${base}/${name}`);
      try {
        if (Date.now() - fs.lstatSync(p).mtimeMs > STALE_MS) discard(p);
      } catch {}
    }
  }
}

// Does what the plan says, one folder at a time. A folder that fails is said, and the others go on.
function apply(place, steps) {
  const warnings = [];
  clearLeftovers(place);
  for (const step of steps) {
    try {
      if (step.kind === "removal") removeFiles(step);
      else writeFolder(step, place, warnings);
    } catch (err) {
      step.failed = true;
      warnings.push(`Couldn't ${step.kind === "removal" ? "remove" : "write"} ${place.shown(step.rel)} (${err.code || "error"}). `
        + "Pull again to try once more.");
    }
  }
  return warnings;
}

// ---- the commands' work ----

async function gather({ home, project, cwd }) {
  mustBeSignedIn();
  if (home && project !== undefined) throw new Refused("--home is for the skills that are yours in every project, so it takes no --project.");
  const place = placeOf({ home, cwd });
  const name = home ? null : projectFor(project, place.root);
  const lock = readLock(place); // before the call: a lock that can't be read stops everything
  const answer = await fetchSkills(name);
  return { place, name, lock, answer };
}

const skippedWarnings = (planned) => planned.skipped.map((s) => `Skipped ${quoted(s.name)}: ${s.why}.`);

// What a pull did, or would do, skill by skill: each skill counts once, by the most its folders needed, and as left
// as is too when one of its folders was.
function facts(place, project, answer, planned) {
  const act = (step) => (step.failed ? "failed" : step.action);
  const written = [], updated = [], same = [], left = [], failed = [];
  for (const s of planned.good) {
    const acts = planned.steps.filter((f) => f.kind === "folder" && f.skill === s.name).map(act);
    if (acts.includes("write")) written.push(s.name);
    else if (acts.includes("update")) updated.push(s.name);
    else if (acts.includes("same")) same.push(s.name);
    if (acts.includes("leave")) left.push(s.name);
    if (acts.includes("failed")) failed.push(s.name);
  }
  const removals = planned.steps.filter((f) => f.kind === "removal");
  const removed = [...new Set(removals.filter((f) => act(f) === "remove").map((f) => f.skill))];
  for (const f of removals) if (f.warnings.length && !left.includes(f.skill)) left.push(f.skill); // a file changed by hand stays
  for (const f of removals) if (act(f) === "failed" && !failed.includes(f.skill)) failed.push(f.skill);
  return {
    project, home: place.home, root: place.root, git: place.git, lock_file: place.lockFile, lock_name: place.lockName,
    skills: answer.skills.length, written, updated, up_to_date: same, removed, left, failed, skipped: planned.skipped,
    held: heldOf(answer), complete: answer.complete === true, note: noteOf(answer),
    folders: planned.steps.filter((f) => f.action !== "forget").map((f) => ({ path: place.shown(f.rel), skill: f.skill, action: act(f) })),
  };
}

// geniffy skills pull: the skills written into this root, and kept current. check and dryRun change nothing.
export async function pullSkills({ home = false, project, check = false, dryRun = false, cwd = process.cwd() } = {}) {
  const { place, name, lock, answer } = await gather({ home, project, cwd });
  const planned = plan(place, answer, lock);
  const warnings = [...lock.warnings, ...skippedWarnings(planned), ...planned.steps.flatMap((s) => s.warnings)];
  const changing = planned.steps.filter((s) => ["write", "update", "remove"].includes(s.action));
  const lockFor = () => {
    const next = nextLock(name, lock, answer, planned);
    const text = lockText(next);
    // a lock that is there is written when it would say something else; a new one only when it has skills to name
    return { text, changes: lock.exists ? lf(lock.text) !== text : Object.keys(next.skills).length > 0 };
  };
  if (check || dryRun) {
    const { changes } = lockFor();
    return { ...facts(place, name, answer, planned), warnings, behind: changing.length > 0 || changes, lock_changes: changes };
  }
  warnings.push(...apply(place, changing));
  const { text, changes } = lockFor();
  if (changes) {
    try {
      writeLock(place, text, lock.text);
    } catch (err) {
      throw new Refused(`The skills were written, but ${place.lockName} couldn't be (${err.code || "error"}). Pull again once it can be.`);
    }
  }
  return { ...facts(place, name, answer, planned), warnings, lock_written: changes, first_lock: changes && !lock.exists };
}

// A skill's state here, from what a pull would do in its folders.
function stateOf(steps) {
  if (steps.some((f) => f.why === "changed")) return "changed by hand";
  const acts = steps.map((f) => f.action);
  if (acts.every((a) => a === "write" || a === "leave")) return "not pulled";
  if (acts.every((a) => a === "same" || a === "leave")) return "up to date";
  return "behind";
}

// geniffy skills list: each skill Geniffy has for this root, and its state here.
export async function listSkills({ home = false, project, cwd = process.cwd() } = {}) {
  const { place, name, lock, answer } = await gather({ home, project, cwd });
  const planned = plan(place, answer, lock);
  const skills = planned.good.map((s) => {
    const steps = planned.steps.filter((f) => f.kind === "folder" && f.skill === s.name);
    return { name: s.name, id: s.id, version: s.version, state: stateOf(steps),
             folders: Object.fromEntries(steps.map((f) => [place.shown(f.rel), f.action])) };
  });
  return { project: name, home: place.home, root: place.root, skills, left: planned.gone, held: heldOf(answer),
           skipped: planned.skipped, complete: answer.complete === true, note: noteOf(answer),
           warnings: [...lock.warnings, ...skippedWarnings(planned), ...planned.steps.flatMap((s) => s.warnings)] };
}

// ---- outcome ----

// The id in a SKILL.md's front matter, from its metadata block:
//   metadata:
//     geniffy-id: "123"
export function geniffyId(text) {
  const lines = String(text).replace(/^\uFEFF/, "").split(/\r?\n/);
  if (lines[0].trim() !== "---") return null;
  let inMetadata = false;
  for (const line of lines.slice(1)) {
    if (/^(---|\.\.\.)\s*$/.test(line)) break;
    if (!line.trim() || /^\s*#/.test(line)) continue;
    if (!/^\s/.test(line)) {
      inMetadata = /^metadata:\s*(#.*)?$/.test(line);
      continue;
    }
    const id = inMetadata && /^\s+geniffy-id:\s*(?:"(\d+)"|'(\d+)'|(\d+))\s*(#.*)?$/.exec(line);
    if (id) return idOf(id[1] ?? id[2] ?? id[3]);
  }
  return null;
}

function lockOrNothing(place) {
  try {
    return readLock(place).skills;
  } catch {
    return {};
  }
}

function idInSkillFile(root, name) {
  for (const base of TARGETS) {
    try {
      const id = geniffyId(fs.readFileSync(at(root, `${base}/${name}/SKILL.md`), "utf8"));
      if (id) return id;
    } catch {}
  }
  return null;
}

// A skill by its id, or by its name: in this root's lock, then in a SKILL.md here, then the same in the home folder.
export function findSkill(which, here = placeOf()) {
  const word = String(which ?? "").trim();
  const places = () => [here, placeOf({ home: true })];
  if (/^\d+$/.test(word)) {
    const id = idOf(word);
    if (!id) throw new Refused(`${word} is not a skill's id.`);
    const named = places().flatMap((p) => Object.entries(lockOrNothing(p))).find(([, e]) => e.id === id);
    return { id, name: named?.[0] ?? `skill ${id}` };
  }
  if (!isName(word)) throw new Refused(`${quoted(word)} is not a skill's name. Name it as pull writes it (fix-pnpm-lockfile-mismatch), or by its id.`);
  for (const place of places()) {
    const id = lockOrNothing(place)[word]?.id ?? idInSkillFile(place.root, word);
    if (id) return { id, name: word };
  }
  throw new Refused(`No skill named ${word} here or in your home folder. Run geniffy skills pull, or name it by its id.`);
}

// The session an outcome counts for when none is given: this computer, this root and the half hour it is (UTC). An
// agent a SKILL.md tells to report back then counts the same work once, however often it reports.
export function sessionOf(root, now = new Date()) {
  const half = `${now.toISOString().slice(0, 14)}${now.getUTCMinutes() < 30 ? "00" : "30"}`; // 2026-12-19T14:30
  return `cli:${sha256(`${os.hostname()}|${root}|${half}`).slice(0, 24)}`;
}

// geniffy skills outcome: whether a skill helped, counted on it at Geniffy. Through the MCP server, the agent goes as
// the skill_outcome tool's `tool`.
export async function skillOutcome({ which, helped, session, agent, cwd = process.cwd() }) {
  mustBeSignedIn();
  if (session !== undefined && !String(session).trim()) throw new Refused("--session got a blank id. Leave it out to have one made.");
  if (session !== undefined && String(session).length > SESSION_MAX) throw new Refused(`--session is at most ${SESSION_MAX} characters.`);
  const here = placeOf({ cwd });
  const skill = findSkill(which, here);
  const said = { helped: Boolean(helped), session: session === undefined ? sessionOf(here.root) : String(session),
                 agent: String(agent ?? "").trim().slice(0, AGENT_MAX).trim() || "cli" };
  const out = apiKey()
    ? await rest(`/v1/skills/${skill.id}/outcome`, "geniffy skills", { method: "POST", body: said })
    : await tool("skill_outcome", { id: skill.id, helped: said.helped, tool: said.agent, session: said.session });
  if (!isObject(out) || typeof out.counted !== "boolean") throw new Refused(UNKNOWN);
  return { ...out, name: skill.name };
}
