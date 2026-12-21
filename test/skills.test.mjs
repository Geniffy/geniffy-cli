// geniffy skills, run as a person runs it, in folders of its own, against a stand-in Geniffy on 127.0.0.1 that answers as
// GET /v1/skills/files and POST /v1/skills/{id}/outcome do. Nothing outside the test's folders is touched, and nothing
// goes out to the network. git, where it is installed, runs with no settings of the person's own.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { geniffyId, hashOf, isFilePath, isName, projectName } from "../src/skills.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const BIN = path.join(ROOT, "bin", "geniffy.mjs");
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;
const KEY = "gnf_live_" + "s".repeat(43);
const TOKEN = "gnf_at_" + "t".repeat(32); // a browser sign-in's access token
const NOT_SIGNED_IN = "Not signed in. Run: geniffy login. On a server or in CI, set GENIFFY_API_KEY instead.\n";
const GIT = spawnSync("git", ["--version"], { encoding: "utf8" }).status === 0;
const NO_GIT = !GIT && "git is not installed";
const NAME = "fix-pnpm-lockfile-mismatch";
const COMMIT = "Commit .agents/skills, .claude/skills and geniffy-skills.lock.json so your team's agents get them too.\n";

const sha = (text) => createHash("sha256").update(text, "utf8").digest("hex");
const halfHour = (d) => `${d.toISOString().slice(0, 14)}${d.getUTCMinutes() < 30 ? "00" : "30"}`;

// A SKILL.md as Geniffy writes one, with its id in the metadata.
const skillMd = (name, id, steps = "Run pnpm install, then commit the lockfile.") =>
  `---\nname: ${name}\ndescription: When ${name} comes up.\nmetadata:\n  geniffy-id: "${id}"\n---\n\n${steps}\n`;

// A skill as GET /v1/skills/files sends it: each file with the sha256 of its text.
function skill(name, { id = 123, version = 1, files } = {}) {
  return { id, name, version, updated_at: "2026-12-01T10:00:00+00:00", approved: true,
           files: Object.entries(files ?? { "SKILL.md": skillMd(name, id) }).map(([p, content]) => ({ path: p, content, sha256: sha(content) })) };
}

// A stand-in for Geniffy's doors: GET /v1/skills/files and POST /v1/skills/{id}/outcome for a key, and the MCP server's
// skills and skill_outcome tools for a key or a browser sign-in's token. What it was asked is kept, and what it answers
// is set by the test. An outcome counts once per skill and session, as Geniffy's does.
async function geniffy() {
  const state = { list: { skills: [], held: [], complete: true, approved_only: false, learns: true, note: null },
                  reply: null, toolError: null, counts: {}, sessions: new Set(), requests: [], calls: [] };
  const count = (id, helped, session) => {
    const counts = state.counts[id];
    if (!counts) return null;
    const counted = !state.sessions.has(`${id}|${session}`);
    if (counted) {
      state.sessions.add(`${id}|${session}`);
      counts[helped ? "helped" : "failed"] += 1;
    }
    return { id, status: counts.status, helped: counts.helped, failed: counts.failed, counted };
  };
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const url = new URL(req.url, "http://x");
    const send = (status, body) => res.writeHead(status, { "Content-Type": "application/json" })
      .end(typeof body === "string" ? body : JSON.stringify(body));
    const bearer = (req.headers.authorization || "").replace(/^Bearer /, "");
    state.requests.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), headers: req.headers,
                          body: raw ? JSON.parse(raw) : null });
    if (url.pathname === "/mcp") {
      if (bearer !== TOKEN && bearer !== KEY) return send(401, { error: "no" });
      const rpc = JSON.parse(raw);
      state.calls.push({ method: rpc.method, name: rpc.params?.name, args: rpc.params?.arguments, via: bearer === KEY ? "key" : "token" });
      const answer = (result) => send(200, { jsonrpc: "2.0", id: rpc.id, result });
      const refuse = (text) => answer({ isError: true, content: [{ type: "text", text }] });
      if (state.toolError) return refuse(state.toolError);
      if (rpc.params?.name === "skills") {
        const { skills, ...rest } = state.list;
        return answer({ structuredContent: state.mcpReply ?? { skills: [], attempts: [], folders: skills, ...rest } });
      }
      if (rpc.params?.name === "skill_outcome") {
        const { id, helped, session } = rpc.params.arguments;
        const out = count(id, helped, session);
        return out ? answer({ structuredContent: out }) : refuse("That wasn't found in your memory.");
      }
      return answer({ tools: [] });
    }
    if (bearer !== KEY) return send(401, { error: { code: "bad_key", message: "No such key." } }); // the REST API takes a key only
    if (req.method === "GET" && url.pathname === "/v1/skills/files") {
      if (state.reply) return send(state.reply.status, state.reply.body);
      return send(200, { project: url.searchParams.get("project"), ...state.list });
    }
    const outcome = /^\/v1\/skills\/(\d+)\/outcome$/.exec(url.pathname);
    if (req.method === "POST" && outcome) {
      const { helped, session } = JSON.parse(raw);
      const out = count(Number(outcome[1]), helped, session);
      return out ? send(200, out) : send(404, { error: { code: "not_found", message: "That wasn't found in your memory." } });
    }
    return send(404, { error: { code: "not_found", message: "No such door." } });
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  server.unref(); // a test that fails before it closes the server doesn't keep the run waiting
  const close = () => new Promise((ok) => {
    server.close(ok);
    server.closeAllConnections();
  });
  const last = (method) => state.requests.filter((r) => r.method === method).at(-1);
  return { state, url: `http://127.0.0.1:${server.address().port}`, close, last };
}

// A project folder named lumen-app and a home folder beside it, in a folder made fresh. realpath, so each is named the
// way the command sees it.
function world(g) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "geniffy-skills-")));
  const w = { dir, url: g.url, root: path.join(dir, "lumen-app"), home: path.join(dir, "home") };
  fs.mkdirSync(w.root);
  fs.mkdirSync(w.home);
  return w;
}

const file = (base, rel) => path.join(base, ...rel.split("/"));
const read = (base, rel) => fs.readFileSync(file(base, rel), "utf8");
const has = (base, rel) => fs.existsSync(file(base, rel));
function put(base, rel, text) {
  fs.mkdirSync(path.dirname(file(base, rel)), { recursive: true });
  fs.writeFileSync(file(base, rel), text);
}
// Every file under a folder, by its path inside it.
function tree(dir, prefix = "") {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? tree(path.join(dir, e.name), `${prefix}${e.name}/`) : [`${prefix}${e.name}`])).sort();
}
const times = (dir) => Object.fromEntries(tree(dir).map((p) => [p, fs.statSync(file(dir, p)).mtimeMs]));
const lockOf = (base, rel = "geniffy-skills.lock.json") => JSON.parse(read(base, rel));

function run(w, args, { cwd = w.root, env = {} } = {}) {
  return new Promise((resolve) => {
    const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GENIFFY_") && !k.startsWith("GIT_")));
    const child = spawn(process.execPath, [BIN, "skills", ...args], {
      cwd, env: { ...base, GENIFFY_API_URL: w.url, GENIFFY_API_KEY: KEY, GENIFFY_CLI_HOME: path.join(w.dir, "cli"), HOME: w.home,
                  USERPROFILE: w.home, GIT_CEILING_DIRECTORIES: w.dir, ...env },
    });
    let out = "", err = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    child.on("close", (code) => resolve({ code, out, err }));
    child.stdin.end();
  });
}

function git(w, cwd, ...args) {
  const settings = path.join(w.dir, "gitconfig");
  if (!fs.existsSync(settings)) fs.writeFileSync(settings, "");
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: { ...base, GIT_CONFIG_GLOBAL: settings, GIT_CONFIG_NOSYSTEM: "1",
    GIT_CEILING_DIRECTORIES: w.dir, GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "Test",
    GIT_COMMITTER_EMAIL: "test@example.com" } });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

// A browser sign-in kept on this computer, as geniffy login leaves it, with a token the stand-in takes.
function signIn(w) {
  fs.mkdirSync(path.join(w.dir, "cli"), { recursive: true });
  fs.writeFileSync(path.join(w.dir, "cli", "credentials.json"), JSON.stringify({
    issuer: w.url, client_id: "client-1", access_token: TOKEN, refresh_token: "gnf_rt_test", expires_at: Date.now() + 3_600_000,
    scope: "memory:read memory:write", signed_in_at: new Date().toISOString() }));
}
const SIGNED_IN = { env: { GENIFFY_API_KEY: "" } }; // with the sign-in only, no key

const pulled = async (w, args = []) => {
  const got = await run(w, ["pull", ...args]);
  assert.equal(got.code, 0, got.err);
  return got;
};

test("a first pull writes each skill into .agents/skills and .claude/skills, and the lock beside them", async () => {
  const g = await geniffy();
  const w = world(g);
  const check = "pnpm install --no-frozen-lockfile\n";
  g.state.list.skills = [skill(NAME, { id: 123, version: 3, files: { "SKILL.md": skillMd(NAME, 123), "scripts/check.sh": check } })];
  const got = await pulled(w);
  assert.equal(got.out, "1 skill: 1 written.\n"); // no word about committing: this folder is not a git repository
  assert.equal(got.err, "");
  for (const base of [".agents/skills", ".claude/skills"]) {
    const dir = file(w.root, `${base}/${NAME}`);
    assert.ok(fs.lstatSync(dir).isDirectory() && !fs.lstatSync(dir).isSymbolicLink(), `${base} holds a real copy`);
    assert.equal(read(dir, "SKILL.md"), skillMd(NAME, 123));
    assert.equal(read(dir, "scripts/check.sh"), check);
  }
  const [skillHash, checkHash] = [sha(skillMd(NAME, 123)), sha(check)];
  assert.equal(read(w.root, "geniffy-skills.lock.json"), `{
  "project": "lumen-app",
  "skills": {
    "${NAME}": {
      "files": {
        ".agents/skills/${NAME}/SKILL.md": "${skillHash}",
        ".agents/skills/${NAME}/scripts/check.sh": "${checkHash}",
        ".claude/skills/${NAME}/SKILL.md": "${skillHash}",
        ".claude/skills/${NAME}/scripts/check.sh": "${checkHash}"
      },
      "id": 123,
      "version": 3
    }
  },
  "version": 1
}
`);
  // nothing else: no temporary folder left behind
  assert.deepEqual(tree(w.root), [`.agents/skills/${NAME}/SKILL.md`, `.agents/skills/${NAME}/scripts/check.sh`,
    `.claude/skills/${NAME}/SKILL.md`, `.claude/skills/${NAME}/scripts/check.sh`, "geniffy-skills.lock.json"]);
  const asked = g.last("GET");
  assert.equal(asked.path, "/v1/skills/files");
  assert.deepEqual(asked.query, { project: "lumen-app" });
  assert.equal(asked.headers["user-agent"], `geniffy-cli/${VERSION}`);
  await g.close();
});

test("a second pull with nothing new changes nothing, not even a file's time", async () => {
  const g = await geniffy();
  const w = world(g);
  g.state.list.skills = [skill(NAME, { files: { "SKILL.md": skillMd(NAME, 123), "scripts/check.sh": "pnpm i\n" } })];
  await pulled(w);
  const before = times(w.root);
  const again = await pulled(w);
  assert.equal(again.out, "1 skill: 1 up to date.\n");
  assert.equal(again.err, "");
  assert.deepEqual(times(w.root), before);
  await g.close();
});

test("an update replaces a copy nobody changed, and a file the new version dropped goes", async () => {
  const g = await geniffy();
  const w = world(g);
  g.state.list.skills = [skill(NAME, { version: 1, files: { "SKILL.md": skillMd(NAME, 123, "One."), "scripts/old.sh": "old\n" } })];
  await pulled(w);
  g.state.list.skills = [skill(NAME, { version: 2, files: { "SKILL.md": skillMd(NAME, 123, "Two."), "scripts/new.sh": "new\n" } })];
  const got = await pulled(w);
  assert.equal(got.out, "1 skill: 1 updated.\n");
  for (const base of [".agents/skills", ".claude/skills"]) {
    assert.deepEqual(tree(file(w.root, `${base}/${NAME}`)), ["SKILL.md", "scripts/new.sh"]);
    assert.equal(read(w.root, `${base}/${NAME}/SKILL.md`), skillMd(NAME, 123, "Two."));
    assert.deepEqual(fs.readdirSync(file(w.root, base)), [NAME], "the old folder and the new one's temporary name are gone");
  }
  const lock = lockOf(w.root);
  assert.equal(lock.skills[NAME].version, 2);
  assert.deepEqual(Object.keys(lock.skills[NAME].files).sort(), [`.agents/skills/${NAME}/SKILL.md`, `.agents/skills/${NAME}/scripts/new.sh`,
    `.claude/skills/${NAME}/SKILL.md`, `.claude/skills/${NAME}/scripts/new.sh`]);
  await g.close();
});

test("a file changed by hand is left as it is and said, its old hash kept, and deleting it takes Geniffy's version", async () => {
  const g = await geniffy();
  const w = world(g);
  g.state.list.skills = [skill(NAME, { version: 1, files: { "SKILL.md": skillMd(NAME, 123, "One.") } })];
  await pulled(w);
  put(w.root, `.claude/skills/${NAME}/SKILL.md`, "My own steps.\n");
  g.state.list.skills = [skill(NAME, { version: 2, files: { "SKILL.md": skillMd(NAME, 123, "Two.") } })];
  const got = await pulled(w);
  assert.equal(got.err, `.claude/skills/${NAME}/SKILL.md was changed by hand, so it is left as is; delete it to take Geniffy's version\n`);
  assert.equal(got.out, "1 skill: 1 updated, 1 left as is.\n");
  assert.equal(read(w.root, `.claude/skills/${NAME}/SKILL.md`), "My own steps.\n");
  assert.equal(read(w.root, `.agents/skills/${NAME}/SKILL.md`), skillMd(NAME, 123, "Two."));
  const { files } = lockOf(w.root).skills[NAME];
  assert.equal(files[`.agents/skills/${NAME}/SKILL.md`], sha(skillMd(NAME, 123, "Two.")));
  assert.equal(files[`.claude/skills/${NAME}/SKILL.md`], sha(skillMd(NAME, 123, "One.")));
  assert.equal((await pulled(w)).err.includes("changed by hand"), true, "still said, on every pull");

  fs.rmSync(file(w.root, `.claude/skills/${NAME}/SKILL.md`));
  const back = await pulled(w);
  assert.equal(back.out, "1 skill: 1 updated.\n");
  assert.equal(back.err, "");
  assert.equal(read(w.root, `.claude/skills/${NAME}/SKILL.md`), skillMd(NAME, 123, "Two."));
  await g.close();
});

test("a folder Geniffy didn't write is left as it is, and a person's file in one it did write stays", async () => {
  const g = await geniffy();
  const w = world(g);
  put(w.root, `.claude/skills/${NAME}/SKILL.md`, "A skill of my own.\n");
  g.state.list.skills = [skill(NAME, { version: 1, files: { "SKILL.md": skillMd(NAME, 123, "One.") } })];
  const got = await pulled(w);
  assert.equal(got.err, `.claude/skills/${NAME} was not written by Geniffy, so it is left as is\n`);
  assert.equal(got.out, "1 skill: 1 written, 1 left as is.\n");
  assert.equal(read(w.root, `.claude/skills/${NAME}/SKILL.md`), "A skill of my own.\n");
  assert.deepEqual(Object.keys(lockOf(w.root).skills[NAME].files), [`.agents/skills/${NAME}/SKILL.md`]);

  // notes of their own beside Geniffy's: Geniffy's file is updated where it is, and theirs stays
  put(w.root, `.agents/skills/${NAME}/NOTES.md`, "Mine.\n");
  g.state.list.skills = [skill(NAME, { version: 2, files: { "SKILL.md": skillMd(NAME, 123, "Two.") } })];
  const update = await pulled(w);
  assert.equal(update.out, "1 skill: 1 updated, 1 left as is.\n");
  assert.equal(read(w.root, `.agents/skills/${NAME}/SKILL.md`), skillMd(NAME, 123, "Two."));
  assert.equal(read(w.root, `.agents/skills/${NAME}/NOTES.md`), "Mine.\n");
  assert.deepEqual(Object.keys(lockOf(w.root).skills[NAME].files), [`.agents/skills/${NAME}/SKILL.md`]);

  // and when the new version has a file where theirs is, the folder is left whole
  g.state.list.skills = [skill(NAME, { version: 3, files: { "SKILL.md": skillMd(NAME, 123, "Three."), "NOTES.md": "Geniffy's.\n" } })];
  const blocked = await pulled(w);
  assert.match(blocked.err, new RegExp(`^\\.agents/skills/${NAME}/NOTES\\.md was not written by Geniffy, so it is left as is$`, "m"));
  assert.equal(blocked.out, "1 skill: 1 left as is.\n");
  assert.equal(read(w.root, `.agents/skills/${NAME}/NOTES.md`), "Mine.\n");
  assert.equal(read(w.root, `.agents/skills/${NAME}/SKILL.md`), skillMd(NAME, 123, "Two."));
  await g.close();
});

test("where .claude/skills is a link to .agents/skills, the one folder is written once, and nothing is said", async (t) => {
  const g = await geniffy();
  const w = world(g);
  fs.mkdirSync(file(w.root, ".agents/skills"), { recursive: true });
  fs.mkdirSync(file(w.root, ".claude"));
  try {
    fs.symlinkSync(file(w.root, ".agents/skills"), file(w.root, ".claude/skills"), process.platform === "win32" ? "junction" : "dir");
  } catch (err) {
    await g.close();
    t.skip(`this system makes no links here (${err.code})`);
    return;
  }
  g.state.list.skills = [skill(NAME)];
  const got = await pulled(w);
  assert.equal(got.err, "");
  assert.equal(got.out, "1 skill: 1 written.\n");
  assert.equal(read(w.root, `.claude/skills/${NAME}/SKILL.md`), skillMd(NAME, 123));
  assert.deepEqual(Object.keys(lockOf(w.root).skills[NAME].files), [`.agents/skills/${NAME}/SKILL.md`]);
  const again = await pulled(w);
  assert.equal(again.out, "1 skill: 1 up to date.\n");
  assert.equal(again.err, "");
  await g.close();
});

test("a skill that left Geniffy is removed when the list is whole, and kept when it was cut short", async () => {
  const g = await geniffy();
  const w = world(g);
  const [a, b, c] = [skill("skill-a", { id: 1 }), skill("skill-b", { id: 2 }),
                     skill("skill-c", { id: 3, files: { "SKILL.md": skillMd("skill-c", 3), "notes/how.md": "How.\n" } })];
  g.state.list.skills = [a, b, c];
  await pulled(w);

  g.state.list = { ...g.state.list, skills: [a], complete: false };
  const cut = await pulled(w);
  assert.equal(cut.out, "1 skill: 1 up to date.\n");
  assert.ok(has(w.root, ".agents/skills/skill-b/SKILL.md") && has(w.root, ".claude/skills/skill-c/notes/how.md"));
  assert.deepEqual(Object.keys(lockOf(w.root).skills).sort(), ["skill-a", "skill-b", "skill-c"]);

  // skill-c was changed in one copy and has a person's file in the other
  put(w.root, ".agents/skills/skill-c/notes/how.md", "How, as I do it.\n");
  put(w.root, ".claude/skills/skill-c/mine.md", "Mine.\n");
  g.state.list.complete = true;
  const whole = await pulled(w);
  assert.equal(whole.out, "1 skill: 1 up to date, 2 removed, 1 left as is.\n");
  assert.equal(whole.err, ".agents/skills/skill-c/notes/how.md was changed by hand, so it is left as is, though Geniffy no longer has this skill\n");
  assert.equal(has(w.root, ".agents/skills/skill-b"), false);
  assert.equal(has(w.root, ".claude/skills/skill-b"), false);
  assert.deepEqual(tree(file(w.root, ".agents/skills/skill-c")), ["notes/how.md"]);
  assert.deepEqual(tree(file(w.root, ".claude/skills/skill-c")), ["mine.md"]);
  assert.deepEqual(Object.keys(lockOf(w.root).skills), ["skill-a"]);
  await g.close();
});

test("\\r\\n from a checkout is not an edit: the copy is still Geniffy's, and the lock keeps its line endings", async () => {
  const g = await geniffy();
  const w = world(g);
  const files = { "SKILL.md": skillMd(NAME, 123, "One.\nTwo."), "scripts/check.sh": "pnpm i\npnpm test\n" };
  g.state.list.skills = [skill(NAME, { version: 1, files })];
  await pulled(w);
  for (const p of tree(w.root)) put(w.root, p, read(w.root, p).replace(/\n/g, "\r\n")); // git's autocrlf, lock included
  const lockBefore = read(w.root, "geniffy-skills.lock.json");
  const before = times(w.root);
  const again = await pulled(w);
  assert.equal(again.out, "1 skill: 1 up to date.\n");
  assert.equal(again.err, "");
  assert.deepEqual(times(w.root), before);
  assert.equal((await run(w, ["pull", "--check"])).code, 0);

  g.state.list.skills = [skill(NAME, { version: 2, files: { ...files, "SKILL.md": skillMd(NAME, 123, "Three.") } })];
  const update = await pulled(w);
  assert.equal(update.out, "1 skill: 1 updated.\n");
  assert.equal(update.err, "");
  assert.equal(read(w.root, `.claude/skills/${NAME}/SKILL.md`), skillMd(NAME, 123, "Three."));
  const lock = read(w.root, "geniffy-skills.lock.json");
  assert.notEqual(lock, lockBefore);
  assert.ok(lock.includes("\r\n") && !/[^\r]\n/.test(lock), "the lock is still \\r\\n throughout");
  assert.equal(JSON.parse(lock).skills[NAME].version, 2);
  await g.close();
});

test("what can't be written safely is skipped and said, and nothing lands outside the skill folders", async () => {
  const g = await geniffy();
  const w = world(g);
  const files = (extra) => ({ "SKILL.md": "---\nname: x\n---\n", ...extra });
  const bad = [
    skill("../escape", { id: 2 }), skill("Bad-Name", { id: 3 }), skill("a--b", { id: 4 }), skill("x".repeat(65), { id: 5 }),
    skill("", { id: 6 }),
    skill("traversal", { id: 7, files: files({ "../../outside.md": "out" }) }),
    skill("absolute", { id: 8, files: files({ "/etc/outside.md": "out" }) }),
    skill("drive", { id: 9, files: files({ "C:/outside.md": "out" }) }),
    skill("backslash", { id: 10, files: files({ "scripts\\..\\..\\outside.md": "out" }) }),
    skill("hidden", { id: 11, files: files({ ".git/config": "out" }) }),
    skill("dot-part", { id: 12, files: files({ "a/./b.md": "out" }) }),
    skill("device", { id: 13, files: files({ "nul.md": "out" }) }),
    { ...skill("bad-sha", { id: 14 }), files: [{ path: "SKILL.md", content: "Real.", sha256: sha("Something else.") }] },
    { ...skill("no-text", { id: 15 }), files: [{ path: "SKILL.md", content: 42, sha256: sha("42") }] },
    skill("no-skill-md", { id: 16, files: { "README.md": "out" } }),
    skill("good-skill", { id: 17 }),
    skill("one-file-twice", { id: 18, files: files({ "skill.md": "out" }) }),
    { ...skill("no-id"), id: "abc" },
  ];
  g.state.list.skills = [skill("good-skill", { id: 1 }), ...bad];
  const got = await pulled(w);
  assert.equal(got.out, `${bad.length + 1} skills: 1 written, ${bad.length} skipped.\n`);
  for (const [name, why] of [["../escape", "its name can't be a folder's"], ["x".repeat(65), "its name can't be a folder's"],
    ["traversal", 'its file "../../outside.md" is not a plain path inside the skill'], ["hidden", 'its file ".git/config" is not'],
    ["backslash", 'its file "scripts\\..\\..\\outside.md" is not a plain path'], ["device", 'its file "nul.md" is not'], ["bad-sha", "its file SKILL.md does not match its sha256"],
    ["no-text", "its file SKILL.md has no text"], ["no-skill-md", "it has no SKILL.md"], ["good-skill", "it came twice"],
    ["one-file-twice", "its files SKILL.md and skill.md would be one file"], ["no-id", "it has no id"]]) {
    assert.ok(got.err.includes(`Skipped "${name}": ${why}`), `${name}: ${got.err}`);
  }
  // in the whole test folder, only the good skill and the lock
  assert.deepEqual(tree(w.dir), ["lumen-app/.agents/skills/good-skill/SKILL.md", "lumen-app/.claude/skills/good-skill/SKILL.md",
    "lumen-app/geniffy-skills.lock.json"]);
  assert.deepEqual(Object.keys(lockOf(w.root).skills), ["good-skill"]);
  await g.close();
});

test("a lock edited to name a file outside the skill folders never gets that file removed", async () => {
  const g = await geniffy();
  const w = world(g);
  put(w.dir, "keep.txt", "Keep me.\n");
  put(w.root, "README.md", "The app.\n");
  const hash = sha("Keep me.\n");
  put(w.root, "geniffy-skills.lock.json", JSON.stringify({ version: 1, project: "lumen-app", skills: {
    "gone-skill": { id: 4, version: 1, files: { ".agents/skills/gone-skill/../../../keep.txt": hash, "README.md": sha("The app.\n") } },
    "..": { id: 5, version: 1, files: { ".agents/skills/../../keep.txt": hash } },
  } }));
  g.state.list = { ...g.state.list, skills: [], complete: true };
  const got = await pulled(w);
  assert.equal(read(w.dir, "keep.txt"), "Keep me.\n");
  assert.equal(read(w.root, "README.md"), "The app.\n");
  assert.match(got.err, /geniffy-skills\.lock\.json names "\.agents\/skills\/gone-skill\/\.\.\/\.\.\/\.\.\/keep\.txt", which a pull never writes, so it is left alone\./);
  assert.match(got.err, /names "README\.md", which a pull never writes/);
  assert.deepEqual(lockOf(w.root).skills, {});
  await g.close();
});

test("--check changes nothing, and exits 1 while the skills here are behind and 0 once they are not", async () => {
  const g = await geniffy();
  const w = world(g);
  g.state.list.skills = [skill(NAME, { version: 1 })];
  const fresh = await run(w, ["pull", "--check"]);
  assert.equal(fresh.code, 1);
  assert.equal(fresh.out, `The skills here are behind Geniffy's:\n  write   .agents/skills/${NAME}\n  write   .claude/skills/${NAME}\n`
    + "  lock    geniffy-skills.lock.json\nRun geniffy skills pull, and commit what it changes.\n");
  assert.deepEqual(tree(w.root), []);

  await pulled(w);
  const current = await run(w, ["pull", "--check"]);
  assert.equal(current.code, 0, current.err);
  assert.equal(current.out, "The skills here are up to date.\n");

  g.state.list.skills = [skill(NAME, { version: 2, files: { "SKILL.md": skillMd(NAME, 123, "Two.") } })];
  const before = times(w.root);
  const behind = await run(w, ["pull", "--check", "--json"]);
  assert.equal(behind.code, 1);
  const facts = JSON.parse(behind.out);
  assert.equal(facts.behind, true);
  assert.deepEqual(facts.updated, [NAME]);
  assert.deepEqual(times(w.root), before);

  g.state.list.skills = [];
  const retired = await run(w, ["pull", "--check"]);
  assert.equal(retired.code, 1);
  assert.match(retired.out, new RegExp(`^  remove  \\.agents/skills/${NAME}$`, "m"));
  assert.deepEqual(times(w.root), before);
  await g.close();
});

test("--dry-run shows what would change and changes nothing, and --project names the project", async () => {
  const g = await geniffy();
  const w = world(g);
  g.state.list.skills = [skill(NAME)];
  const got = await run(w, ["pull", "--dry-run", "--project", "billing-api"]);
  assert.equal(got.code, 0, got.err);
  assert.equal(got.out, `Would write   .agents/skills/${NAME}\nWould write   .claude/skills/${NAME}\n1 skill: 1 to write.\n`
    + "--dry-run: nothing was changed.\n");
  assert.deepEqual(g.last("GET").query, { project: "billing-api" });
  assert.deepEqual(tree(w.root), []);
  assert.match((await run(w, ["pull", "--project", " "])).err, /--project got a blank name/);
  assert.match((await run(w, ["pull", "--home", "--project", "x"])).err, /--home .* takes no --project/);
  assert.match((await run(w, ["pull", "extra"])).err, /takes no words/);
  assert.match((await run(w, ["pull", "--nope"])).err, /Unknown option --nope/);
  assert.deepEqual(tree(w.root), []);
  await g.close();
});

test("held skills are named with why, and Geniffy's note is said once, with nothing a terminal would run", async () => {
  const g = await geniffy();
  const w = world(g);
  const note = "The Free plan keeps the skills you have, and doesn't learn new ones by itself.";
  g.state.list = { ...g.state.list, skills: [skill(NAME)], note: `${note}\u001b]0;title\u0007`,
                   held: [{ id: 9, name: "deploy-with-token", why: "It holds what looks like a secret, so it is not written." }] };
  const got = await pulled(w);
  assert.equal(got.out, "Not written: deploy-with-token: It holds what looks like a secret, so it is not written.\n"
    + `1 skill: 1 written.\n${note} ]0;title\n`);
  assert.equal(has(w.root, ".agents/skills/deploy-with-token"), false);
  const json = JSON.parse((await run(w, ["pull", "--json"])).out);
  assert.deepEqual(json.held, [{ name: "deploy-with-token", why: "It holds what looks like a secret, so it is not written." }]);
  assert.equal(json.note, `${note} ]0;title`);
  assert.deepEqual(json.up_to_date, [NAME]);
  await g.close();
});

test("--json says what a pull did, and nothing else", async () => {
  const g = await geniffy();
  const w = world(g);
  g.state.list.skills = [skill(NAME, { version: 2 })];
  const got = await run(w, ["pull", "--json"]);
  assert.equal(got.code, 0, got.err);
  assert.equal(got.err, "");
  const out = JSON.parse(got.out);
  assert.equal(out.project, "lumen-app");
  assert.equal(out.root, w.root);
  assert.equal(out.skills, 1);
  assert.deepEqual([out.written, out.updated, out.up_to_date, out.removed, out.left], [[NAME], [], [], [], []]);
  assert.deepEqual(out.folders, [{ path: `.agents/skills/${NAME}`, skill: NAME, action: "write" },
                                 { path: `.claude/skills/${NAME}`, skill: NAME, action: "write" }]);
  assert.equal(out.lock_written, true);
  assert.equal(out.first_lock, true);
  assert.equal(out.complete, true);
  await g.close();
});

test("--home writes the skills that are yours into the home folder, with a lock of their own there", async () => {
  const g = await geniffy();
  const w = world(g);
  g.state.list.skills = [skill("my-own-way", { id: 5 })];
  const got = await run(w, ["pull", "--home"]);
  assert.equal(got.code, 0, got.err);
  assert.equal(got.out, "1 skill: 1 written.\n");
  assert.deepEqual(g.last("GET").query, { home: "true" });
  assert.deepEqual(tree(w.home), [".agents/.geniffy-skills.lock.json", ".agents/skills/my-own-way/SKILL.md", ".claude/skills/my-own-way/SKILL.md"]);
  assert.deepEqual(tree(w.root), []);
  const lock = lockOf(w.home, ".agents/.geniffy-skills.lock.json");
  assert.equal(lock.project, null);
  assert.deepEqual(Object.keys(lock.skills["my-own-way"].files), [".agents/skills/my-own-way/SKILL.md", ".claude/skills/my-own-way/SKILL.md"]);
  assert.equal((await run(w, ["pull", "--home", "--check"])).code, 0);
  await g.close();
});

test("list says each skill's state here, and the ones that left Geniffy, and changes nothing", async () => {
  const g = await geniffy();
  const w = world(g);
  const [a, b, c, e] = ["skill-a", "skill-b", "skill-c", "skill-e"].map((name, i) => skill(name, { id: i + 1 }));
  g.state.list.skills = [a, b, c, e];
  await pulled(w);
  put(w.root, ".claude/skills/skill-c/SKILL.md", "Mine now.\n");
  g.state.list.skills = [a, skill("skill-b", { id: 2, version: 2, files: { "SKILL.md": "Newer.\n" } }), c, skill("skill-d", { id: 4 })];
  const before = times(w.root);
  const got = await run(w, ["list"]);
  assert.equal(got.code, 0, got.err);
  assert.equal(got.out, "skill-a  up to date\nskill-b  behind\nskill-c  changed by hand\nskill-d  not pulled\n"
    + "skill-e  no longer at Geniffy: a pull removes it\n");
  const json = JSON.parse((await run(w, ["list", "--json"])).out);
  assert.deepEqual(json.skills.map((s) => [s.name, s.state]), [["skill-a", "up to date"], ["skill-b", "behind"],
    ["skill-c", "changed by hand"], ["skill-d", "not pulled"]]);
  assert.deepEqual(json.left, ["skill-e"]);
  assert.deepEqual(times(w.root), before);
  g.state.list.skills = [];
  g.state.list.complete = false;
  assert.equal((await run(w, ["list"])).out, "No skills for lumen-app yet.\n");
  await g.close();
});

test("outcome finds a skill by the lock, by its SKILL.md here or at home, or by its id, and says what was counted", async () => {
  const g = await geniffy();
  const w = world(g);
  g.state.counts = { 123: { helped: 3, failed: 1, status: "current" }, 456: { helped: 0, failed: 0, status: "current" },
                     789: { helped: 0, failed: 2, status: "current" } };
  g.state.list.skills = [skill(NAME, { id: 123 })];
  await pulled(w);
  put(w.root, `.agents/skills/${NAME}/SKILL.md`, skillMd(NAME, 999)); // the lock is read first

  const byLock = await run(w, ["outcome", NAME, "--helped"]);
  assert.equal(byLock.code, 0, byLock.err);
  assert.equal(byLock.out, `Counted on ${NAME}: helped 4, failed 1.\n`);
  const post = g.last("POST");
  assert.equal(post.path, "/v1/skills/123/outcome");
  assert.equal(post.body.helped, true);
  assert.equal(post.body.agent, "cli");
  assert.match(post.body.session, /^cli:[0-9a-f]{24}$/);

  const byId = await run(w, ["outcome", "123", "--failed", "--session", "s-2"]);
  assert.equal(byId.out, `Counted on ${NAME}: helped 4, failed 2.\n`);

  fs.rmSync(file(w.root, "geniffy-skills.lock.json"));
  put(w.root, ".claude/skills/review-sql/SKILL.md", skillMd("review-sql", 456));
  const byFile = await run(w, ["outcome", "review-sql", "--failed", "--session", "s-3", "--agent", "cursor"]);
  assert.equal(byFile.out, "Counted on review-sql: helped 0, failed 1.\n");
  assert.equal(g.last("POST").path, "/v1/skills/456/outcome");
  assert.deepEqual(g.last("POST").body, { helped: false, session: "s-3", agent: "cursor" });

  put(w.home, ".agents/skills/my-own-way/SKILL.md", skillMd("my-own-way", 789));
  g.state.counts[789].status = "ended";
  const atHome = await run(w, ["outcome", "my-own-way", "--failed", "--session", "s-4"]);
  assert.equal(atHome.out, "Counted on my-own-way: helped 0, failed 3. It has retired, so agents are no longer given it.\n");
  assert.equal(g.last("POST").path, "/v1/skills/789/outcome");

  const again = await run(w, ["outcome", "my-own-way", "--failed", "--session", "s-4"]);
  assert.equal(again.out, "Already counted for this session. It has retired, so agents are no longer given it.\n");
  await g.close();
});

test("outcome refuses what it can't send, and says Geniffy's refusal in its words", async () => {
  const g = await geniffy();
  const w = world(g);
  const posts = () => g.state.requests.filter((r) => r.method === "POST").length;
  const missing = await run(w, ["outcome", "nope", "--helped"]);
  assert.equal(missing.code, 1);
  assert.match(missing.err, /No skill named nope here or in your home folder/);
  assert.match((await run(w, ["outcome", "../etc", "--helped"])).err, /is not a skill's name/);
  assert.match((await run(w, ["outcome", "123"])).err, /--helped or --failed/);
  assert.match((await run(w, ["outcome", "123", "--helped", "--failed"])).err, /--helped or --failed/);
  assert.match((await run(w, ["outcome", "--helped"])).err, /Say which skill/);
  assert.match((await run(w, ["outcome", "123", "--helped", "--session", " "])).err, /blank/);
  assert.match((await run(w, ["outcome", "123", "--helped", "--session", "s".repeat(201)])).err, /at most 200/);
  assert.equal(posts(), 0);
  const gone = await run(w, ["outcome", "999", "--helped"]);
  assert.equal(gone.code, 1);
  assert.equal(gone.err, "That wasn't found in your memory.\n");
  await g.close();
});

test("with no --session, reports from here in the same half hour are one session, and --session is sent as is", async () => {
  const g = await geniffy();
  const w = world(g);
  g.state.counts = { 123: { helped: 0, failed: 0, status: "current" } };
  put(w.root, `.agents/skills/${NAME}/SKILL.md`, skillMd(NAME, 123));
  let first, second, half;
  for (let tries = 0; tries < 3; tries++) { // a half hour can turn between the two: then once more
    const start = halfHour(new Date());
    first = await run(w, ["outcome", NAME, "--helped"]);
    second = await run(w, ["outcome", NAME, "--helped"]);
    half = halfHour(new Date());
    if (start === half) break;
  }
  const [one, two] = g.state.requests.filter((r) => r.method === "POST").slice(-2).map((r) => r.body.session);
  assert.equal(one, two);
  assert.equal(one, `cli:${sha(`${os.hostname()}|${w.root}|${half}`).slice(0, 24)}`);
  assert.match(first.out, /^Counted on /);
  assert.equal(second.out, "Already counted for this session.\n");
  const own = await run(w, ["outcome", NAME, "--helped", "--session", "claude-7f3a"]);
  assert.equal(own.code, 0, own.err);
  assert.equal(g.last("POST").body.session, "claude-7f3a");
  assert.match(own.out, /^Counted on /);
  await g.close();
});

test("with neither a key nor a sign-in it says how to sign in, and a refusal is said in Geniffy's words, with nothing written", async () => {
  const g = await geniffy();
  const w = world(g);
  g.state.list.skills = [skill(NAME)];
  for (const args of [["pull"], ["pull", "--check"], ["list"], ["outcome", NAME, "--helped"], ["outcome", "123", "--failed"]]) {
    const got = await run(w, args, SIGNED_IN); // no credentials were kept: nobody is signed in
    assert.equal(got.code, 1, args.join(" "));
    assert.equal(got.err, NOT_SIGNED_IN);
    assert.equal(got.out, "");
  }
  assert.equal(g.state.requests.length, 0);
  assert.match((await run(w, ["pull"], { env: { GENIFFY_API_KEY: "gnf_live_" + "x".repeat(43) } })).err, /GENIFFY_API_KEY was refused/);
  g.state.reply = { status: 422, body: { error: { code: "invalid_request", message: "project is longer than 200." } } };
  assert.equal((await run(w, ["pull"])).err, "project is longer than 200.\n");
  g.state.reply = { status: 200, body: "<html>not json</html>" };
  assert.match((await run(w, ["list"])).err, /answered in a way this version doesn't know/);
  g.state.reply = null;
  put(w.root, "geniffy-skills.lock.json", "{ not json");
  const asked = g.state.requests.length;
  const badLock = await run(w, ["pull"]);
  assert.equal(badLock.code, 1);
  assert.match(badLock.err, /geniffy-skills\.lock\.json is not a skills lock this can read, so nothing was changed/);
  assert.equal(g.state.requests.length, asked, "a lock that can't be read stops the pull before Geniffy is asked");
  assert.deepEqual(tree(w.root), ["geniffy-skills.lock.json"]);
  await g.close();
});

test("signed in with the browser and no key, a pull asks the MCP server's skills tool and writes the same folders", async () => {
  const g = await geniffy();
  const w = world(g);
  signIn(w);
  const check = "pnpm install --no-frozen-lockfile\n";
  const note = "The Free plan keeps the skills you have, and doesn't learn new ones by itself.";
  g.state.list = { ...g.state.list, note, skills: [skill(NAME, { id: 123, version: 3, files: { "SKILL.md": skillMd(NAME, 123), "scripts/check.sh": check } })],
                   held: [{ id: 9, name: "deploy-with-token", why: "It holds what looks like a secret, so it is not written." }] };
  const got = await run(w, ["pull"], SIGNED_IN);
  assert.equal(got.code, 0, got.err);
  assert.equal(got.out, `Not written: deploy-with-token: It holds what looks like a secret, so it is not written.\n1 skill: 1 written.\n${note}\n`);
  assert.deepEqual(g.state.calls.map((c) => [c.method, c.name, c.args, c.via]),
    [["tools/call", "skills", { project: "lumen-app", format: "skill_md" }, "token"]]);
  assert.equal(g.state.requests.some((r) => r.path.startsWith("/v1/")), false, "the REST API takes a key only, so it isn't asked");
  for (const base of [".agents/skills", ".claude/skills"]) assert.equal(read(w.root, `${base}/${NAME}/scripts/check.sh`), check);
  assert.equal(lockOf(w.root).skills[NAME].id, 123);
  assert.equal((await run(w, ["pull", "--check"], SIGNED_IN)).code, 0);

  // a key, when there is one, goes first, and the REST API's folders are the same: nothing to do
  const withKey = await pulled(w);
  assert.match(withKey.out, /^1 skill: 1 up to date\.$/m);
  assert.equal(g.last("GET").path, "/v1/skills/files");
  assert.equal(g.state.calls.length, 2);

  const home = await run(w, ["pull", "--home"], SIGNED_IN);
  assert.equal(home.code, 0, home.err);
  assert.deepEqual(g.state.calls.at(-1).args, { format: "skill_md", home: true });
  assert.ok(has(w.home, `.claude/skills/${NAME}/SKILL.md`));

  g.state.list.skills = [];
  const retired = await run(w, ["pull"], SIGNED_IN);
  assert.match(retired.out, /^No skills for lumen-app now: 1 removed\.$/m);
  assert.equal(has(w.root, `.agents/skills/${NAME}`), false);
  await g.close();
});

test("signed in with the browser, outcome goes through skill_outcome, with the agent as its tool and the session", async () => {
  const g = await geniffy();
  const w = world(g);
  signIn(w);
  g.state.counts = { 123: { helped: 3, failed: 1, status: "current" } };
  put(w.root, `.agents/skills/${NAME}/SKILL.md`, skillMd(NAME, 123));
  const got = await run(w, ["outcome", NAME, "--helped"], SIGNED_IN);
  assert.equal(got.code, 0, got.err);
  assert.equal(got.out, `Counted on ${NAME}: helped 4, failed 1.\n`);
  const call = g.state.calls.at(-1);
  assert.deepEqual([call.name, call.via], ["skill_outcome", "token"]);
  const { session, ...rest } = call.args;
  assert.deepEqual(rest, { id: 123, helped: true, tool: "cli" });
  assert.match(session, /^cli:[0-9a-f]{24}$/);
  const own = await run(w, ["outcome", "123", "--failed", "--agent", "cursor", "--session", "s-9"], SIGNED_IN);
  assert.equal(own.out, "Counted on skill 123: helped 4, failed 2.\n");
  assert.deepEqual(g.state.calls.at(-1).args, { id: 123, helped: false, tool: "cursor", session: "s-9" });
  const missing = await run(w, ["outcome", "999", "--helped"], SIGNED_IN);
  assert.equal(missing.code, 1);
  assert.equal(missing.err, "That wasn't found in your memory.\n");
  assert.equal(g.state.requests.some((r) => r.path.startsWith("/v1/")), false);
  await g.close();
});

test("signed in, the MCP server's refusal is said in its words, and an answer with no folders is not taken for none", async () => {
  const g = await geniffy();
  const w = world(g);
  signIn(w);
  g.state.list.skills = [skill(NAME)];
  g.state.toolError = "This month's learning is used up.";
  const refused = await run(w, ["pull"], SIGNED_IN);
  assert.equal(refused.code, 1);
  assert.equal(refused.err, "This month's learning is used up.\n");
  g.state.toolError = null;
  g.state.mcpReply = { skills: [], attempts: [] }; // a server from before skill_md: no folders
  const older = await run(w, ["pull"], SIGNED_IN);
  assert.equal(older.code, 1);
  assert.match(older.err, /answered in a way this version doesn't know/);
  assert.deepEqual(tree(w.root), []);
  await g.close();
});

test("in a git repository the skills go to its top folder from any folder in it, and the first pull says to commit them", { skip: NO_GIT }, async () => {
  const g = await geniffy();
  const w = world(g);
  git(w, w.root, "init", "-q");
  const deep = path.join(w.root, "src", "deep");
  fs.mkdirSync(deep, { recursive: true });
  g.state.list.skills = [skill(NAME)];
  const got = await run(w, ["pull"], { cwd: deep });
  assert.equal(got.code, 0, got.err);
  assert.equal(got.out, `1 skill: 1 written.\n${COMMIT}`);
  assert.deepEqual(g.last("GET").query, { project: "lumen-app" });
  assert.ok(has(w.root, `.agents/skills/${NAME}/SKILL.md`) && has(w.root, "geniffy-skills.lock.json"));
  assert.deepEqual(tree(deep), []);
  assert.equal((await run(w, ["pull"], { cwd: deep })).out, "1 skill: 1 up to date.\n", "said the first time only");
  await g.close();
});

test("a linked worktree is a root of its own, and the same project as the repository it was made from", { skip: NO_GIT }, async () => {
  const g = await geniffy();
  const w = world(g);
  git(w, w.root, "init", "-q");
  git(w, w.root, "commit", "-q", "--allow-empty", "-m", "start");
  const wt = path.join(w.dir, "lumen-wt");
  git(w, w.root, "worktree", "add", "-q", wt);
  assert.ok(fs.statSync(path.join(wt, ".git")).isFile(), "a linked worktree's .git is a file");
  g.state.list.skills = [skill(NAME)];
  const got = await run(w, ["pull"], { cwd: wt });
  assert.equal(got.code, 0, got.err);
  assert.deepEqual(g.last("GET").query, { project: "lumen-app" });
  assert.ok(has(wt, `.agents/skills/${NAME}/SKILL.md`) && has(wt, `.claude/skills/${NAME}/SKILL.md`));
  assert.equal(lockOf(wt).project, "lumen-app");
  assert.equal(has(w.root, ".agents"), false);
  await g.close();
});

test("where a folder can't be renamed (on Windows, with a file in it open), the update is written in place", { skip: process.platform !== "win32" && "only Windows refuses the rename" }, async () => {
  const g = await geniffy();
  const w = world(g);
  const run_ = "pnpm i\n";
  g.state.list.skills = [skill(NAME, { version: 1, files: { "SKILL.md": skillMd(NAME, 123, "One."), "scripts/run.sh": run_ } })];
  await pulled(w);
  g.state.list.skills = [skill(NAME, { version: 2, files: { "SKILL.md": skillMd(NAME, 123, "Two."), "scripts/run.sh": run_ } })];
  const open = fs.openSync(file(w.root, `.agents/skills/${NAME}/scripts/run.sh`), "r");
  let got;
  try {
    got = await pulled(w);
  } finally {
    fs.closeSync(open);
  }
  assert.equal(got.out, "1 skill: 1 updated.\n");
  assert.equal(got.err, "");
  for (const base of [".agents/skills", ".claude/skills"]) {
    assert.equal(read(w.root, `${base}/${NAME}/SKILL.md`), skillMd(NAME, 123, "Two."));
    assert.deepEqual(fs.readdirSync(file(w.root, base)), [NAME]);
  }
  assert.equal(lockOf(w.root).skills[NAME].version, 2);
  assert.equal((await run(w, ["pull", "--check"])).code, 0);
  await g.close();
});

test("the helpers: names and paths a skill may have, the id in a SKILL.md, a hash that ignores \\r\\n, the project's name", () => {
  for (const ok of ["a", "fix-pnpm-lockfile-mismatch", "a1-b2", "x".repeat(64)]) assert.ok(isName(ok), ok);
  for (const no of ["", "A", "a--b", "-a", "a-", "a_b", "a.b", "../a", "x".repeat(65), 7]) assert.ok(!isName(no), String(no));
  for (const ok of ["SKILL.md", "scripts/run.sh", "a/b/c.txt", "v1.2.md"]) assert.ok(isFilePath(ok), ok);
  for (const no of ["", "/a", "a/", "a//b", "./a", "../a", "a/../b", ".env", "a/.git/x", "a\\b", "C:/a", "a b", "con", "Aux.txt", "a.", 1]) {
    assert.ok(!isFilePath(no), String(no));
  }
  assert.equal(geniffyId(skillMd("x", 123)), 123);
  assert.equal(geniffyId("---\r\nname: x\r\nmetadata:\r\n\r\n  # ours\r\n  geniffy-id: 77\r\n---\r\n"), 77);
  assert.equal(geniffyId("---\nname: x\nmetadata:\n  other: 1\ngeniffy-id: \"5\"\n---\n"), null, "only in the metadata block");
  assert.equal(geniffyId("---\nmetadata:\n  geniffy-id: \"5\"\n"), 5);
  assert.equal(geniffyId("name: x\nmetadata:\n  geniffy-id: \"5\"\n"), null, "only in front matter");
  assert.equal(geniffyId("---\nmetadata:\n  geniffy-id: \"abc\"\n---\n"), null);
  assert.equal(hashOf("a\r\nb\r\n"), sha("a\nb\n"));
  assert.equal(hashOf("a\nb\n"), sha("a\nb\n"));
  const at = path.join(os.tmpdir(), "work", "lumen-app");
  assert.equal(projectName(at), "lumen-app");
  assert.equal(projectName(path.join(at, ".claude", "worktrees", "brave-fox")), "lumen-app");
  assert.equal(projectName(path.join(at, "x".repeat(250))), "x".repeat(200));
});

test("help names the skills commands", async () => {
  const g = await geniffy();
  const w = world(g);
  const help = spawnSync(process.execPath, [BIN, "--help"], { encoding: "utf8" }).stdout;
  for (const line of ["geniffy skills pull", "geniffy skills list", "geniffy skills outcome", "--check", "--dry-run", "--home"]) {
    assert.ok(help.includes(line), line);
  }
  const none = await run(w, []);
  assert.equal(none.code, 1);
  assert.match(none.err, /Say which: geniffy skills pull, list or outcome/);
  assert.match((await run(w, ["push"])).err, /geniffy skills has no "push"/);
  await g.close();
});
