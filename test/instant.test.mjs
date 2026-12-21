// geniffy instant, run as a person runs it, in a folder of its own, against a stand-in Geniffy on 127.0.0.1 that answers
// as /v1/instant does. Nothing outside the test's folders is touched, and nothing goes out to the network.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { dateInWords, detectAgent, hasValue, ignores, setEnv } from "../src/instant.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const BIN = path.join(ROOT, "bin", "geniffy.mjs");
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;
const KEY = "gnf_live_" + "k".repeat(43);
const LINK = "https://geniffy.com/claim/tok_abc123";
const ANSWER = {
  key: KEY, claim_url: LINK, expires_at: "2026-12-26T06:31:00Z", limits: { tokens_learned: 100000, answers: 100, requests_per_minute: 60 },
  base_url: "https://api.geniffy.com", next_step: "Use the key as GENIFFY_API_KEY; the memory works the way the docs say.",
  docs: "https://docs.geniffy.com/instant-memory.md",
};

// A stand-in for POST /v1/instant: what it was asked is kept, and what it answers is set by the test.
async function geniffy() {
  const state = { requests: [], reply: { status: 201, body: ANSWER } };
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    state.requests.push({ method: req.method, path: req.url, headers: req.headers, body: raw ? JSON.parse(raw) : null });
    if (req.url !== "/v1/instant") return res.writeHead(404).end("{}");
    const { status, body } = state.reply;
    return res.writeHead(status, { "Content-Type": "application/json" }).end(typeof body === "string" ? body : JSON.stringify(body));
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const close = () => new Promise((ok) => {
    server.close(ok);
    server.closeAllConnections();
  });
  return { state, url: `http://127.0.0.1:${server.address().port}`, close };
}

// A project folder, made fresh. realpath, so the folder is named the way the command sees it.
function folder(files = {}) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "geniffy-instant-")));
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  return { dir, read: (name) => fs.readFileSync(path.join(dir, name), "utf8"), has: (name) => fs.existsSync(path.join(dir, name)) };
}

function run(world, args, { env = {} } = {}) {
  return new Promise((resolve) => {
    const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GENIFFY_") && k !== "CLAUDECODE"));
    const child = spawn(process.execPath, [BIN, "instant", ...args], { cwd: world.dir, env: { ...base, GENIFFY_API_URL: world.url, ...env } });
    let out = "", err = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    child.on("close", (code) => resolve({ code, out, err }));
    child.stdin.end();
  });
}

const EMOJI_OR_DASH = /[\u2014\u2013\p{Extended_Pictographic}]/u;

test("it makes a memory, puts the key in .env, keeps .env out of git, and gives the link to keep it", async () => {
  const g = await geniffy();
  const f = folder({ "package.json": JSON.stringify({ name: "lumen-app" }) });
  const got = await run({ dir: f.dir, url: g.url }, [], { env: { CLAUDECODE: "1" } });
  assert.equal(got.code, 0, got.err);
  assert.equal(f.read(".env"), `GENIFFY_API_KEY=${KEY}\nGENIFFY_CLAIM_URL=${LINK}\n`);
  assert.equal(f.read(".gitignore"), ".env\n");
  // what it said: where the key went, the link, the date in words; never the key
  assert.match(got.out, /\.env, which git ignores/);
  assert.ok(got.out.includes(LINK));
  assert.match(got.out, /Unclaimed, it is deleted on 26 Dec 2026\./);
  assert.ok(!got.out.includes(ANSWER.next_step), "the server's next step is for an agent that called it: the CLI did it");
  assert.ok(!(got.out + got.err).includes(KEY), "the key is on the screen");
  assert.doesNotMatch(got.out, EMOJI_OR_DASH);
  // what it asked
  assert.equal(g.state.requests.length, 1);
  const [req] = g.state.requests;
  assert.equal(req.method, "POST");
  assert.equal(req.path, "/v1/instant");
  assert.equal(req.headers.authorization, undefined);
  assert.equal(req.headers["user-agent"], `geniffy-cli/${VERSION}`);
  assert.deepEqual(req.body, { agent: "claude-code", project: "lumen-app" });
  await g.close();
});

test("other lines in .env stay as they are, and the two names are replaced where they stand", async () => {
  const g = await geniffy();
  const before = "# the app\nDATABASE_URL=postgres://localhost/app\n\nGENIFFY_API_KEY=\nexport PORT=3000\nGENIFFY_CLAIM_URL=https://old.example/claim/x\nLAST=1";
  const f = folder({ ".env": before, ".gitignore": "node_modules\n" });
  const got = await run({ dir: f.dir, url: g.url }, []);
  assert.equal(got.code, 0, got.err); // an empty GENIFFY_API_KEY is not a key
  assert.equal(f.read(".env"),
    `# the app\nDATABASE_URL=postgres://localhost/app\n\nGENIFFY_API_KEY=${KEY}\nexport PORT=3000\nGENIFFY_CLAIM_URL=${LINK}\nLAST=1\n`);
  assert.equal(f.read(".gitignore"), "node_modules\n.env\n");
  await g.close();
});

test("a .gitignore with no newline at its end gets the new line on a line of its own", async () => {
  const g = await geniffy();
  const f = folder({ ".gitignore": "dist" });
  await run({ dir: f.dir, url: g.url }, []);
  assert.equal(f.read(".gitignore"), "dist\n.env\n");
  await g.close();
});

test("a .gitignore that already covers .env is left alone, byte for byte", async () => {
  const g = await geniffy();
  const text = "node_modules\r\n.env*\r\n!.env.example";
  const f = folder({ ".gitignore": text });
  const got = await run({ dir: f.dir, url: g.url }, []);
  assert.equal(got.code, 0, got.err);
  assert.equal(f.read(".gitignore"), text);
  assert.match(got.out, /which git ignores/);
  await g.close();
});

test("which .gitignore lines cover a file: the plain name, a slash, the globs, and a later ! that undoes one", () => {
  for (const line of [".env", "/.env", ".env*", "*.env", "*", "**/.env", ".en?", " .env  "]) assert.ok(ignores(`${line}\n`, ".env"), line);
  for (const line of [".env.*", ".envrc", ".env/", "config/.env", "# .env", "", "src/*"]) assert.ok(!ignores(`${line}\n`, ".env"), line);
  assert.ok(ignores(".env*\n", ".env.local"));
  assert.ok(ignores(".env.*\n", ".env.local"));
  assert.ok(!ignores(".env*\n!.env\n", ".env"));
  assert.ok(ignores(".env*\n!.env\n.env\n", ".env"));
});

test("a key already in .env means no request at all, said plainly, and as JSON", async () => {
  const g = await geniffy();
  const text = "GENIFFY_API_KEY=gnf_live_already\nOTHER=1\n";
  const f = folder({ ".env": text });
  const world = { dir: f.dir, url: g.url };
  const got = await run(world, []);
  assert.equal(got.code, 0, got.err);
  assert.match(got.out, /\.env already has a GENIFFY_API_KEY, so nothing was made or changed/);
  assert.match(got.out, /--force/);
  const json = await run(world, ["--json"]);
  assert.equal(json.code, 0, json.err);
  assert.deepEqual(JSON.parse(json.out), { status: "exists", env_file: path.join(f.dir, ".env") });
  assert.equal(g.state.requests.length, 0);
  assert.equal(f.read(".env"), text);
  assert.equal(f.has(".gitignore"), false);
  await g.close();
});

test("a quoted or exported key counts as a key, and a blank one does not", () => {
  for (const line of ["GENIFFY_API_KEY=abc", 'GENIFFY_API_KEY="abc"', "export GENIFFY_API_KEY='abc'", "  GENIFFY_API_KEY = abc  # mine"]) {
    assert.ok(hasValue(`${line}\n`, "GENIFFY_API_KEY"), line);
  }
  for (const line of ["GENIFFY_API_KEY=", 'GENIFFY_API_KEY=""', "GENIFFY_API_KEY='  '", "# GENIFFY_API_KEY=abc", "GENIFFY_API_KEY_OLD=abc", "GENIFFY_API_KEY= # none"]) {
    assert.ok(!hasValue(`${line}\n`, "GENIFFY_API_KEY"), line);
  }
});

test("--force makes a new memory and replaces the key, keeping the other lines", async () => {
  const g = await geniffy();
  const f = folder({ ".env": "A=1\nGENIFFY_API_KEY=old\nB=2\nGENIFFY_API_KEY=older\n", ".gitignore": ".env\n" });
  const got = await run({ dir: f.dir, url: g.url }, ["--force"]);
  assert.equal(got.code, 0, got.err);
  assert.equal(g.state.requests.length, 1);
  assert.equal(f.read(".env"), `A=1\nGENIFFY_API_KEY=${KEY}\nB=2\nGENIFFY_CLAIM_URL=${LINK}\n`);
  assert.equal(f.read(".gitignore"), ".env\n");
  await g.close();
});

test("an .env with Windows line endings keeps them", async () => {
  const g = await geniffy();
  const f = folder({ ".env": "A=1\r\nB=2\r\n" });
  await run({ dir: f.dir, url: g.url }, []);
  assert.equal(f.read(".env"), `A=1\r\nB=2\r\nGENIFFY_API_KEY=${KEY}\r\nGENIFFY_CLAIM_URL=${LINK}\r\n`);
  await g.close();
});

test("--json prints the answer with env_file and gitignore, and nothing else", async () => {
  const g = await geniffy();
  const f = folder();
  const got = await run({ dir: f.dir, url: g.url }, ["--json"]);
  assert.equal(got.code, 0, got.err);
  assert.deepEqual(JSON.parse(got.out), { ...ANSWER, env_file: path.join(f.dir, ".env"), gitignore: true });
  assert.equal(got.err, "");
  assert.equal(f.read(".gitignore"), ".env\n");
  await g.close();
});

test("the tool and the app are named from the machine and the folder, and --agent and --project override", async () => {
  const g = await geniffy();
  const world = (f) => ({ dir: f.dir, url: g.url });
  const body = () => g.state.requests.at(-1).body;

  const py = folder({ "pyproject.toml": '[build-system]\nname = "not-this"\n\n[project]\nversion = "1"\nname = "py-app"\n\n[project.urls]\nname = "nor-this"\n' });
  await run(world(py), []);
  assert.deepEqual(body(), { agent: "cli", project: "py-app" });

  const bare = folder();
  await run(world(bare), []);
  assert.deepEqual(body(), { agent: "cli", project: path.basename(bare.dir) });

  const broken = folder({ "package.json": "{ not json", "pyproject.toml": "[project]\nname = 'from-py'\n" });
  await run(world(broken), []);
  assert.equal(body().project, "from-py");

  const named = folder({ "package.json": JSON.stringify({ name: "from-package" }) });
  await run(world(named), ["--agent", "  cursor ", "--project=billing"], { env: { CLAUDECODE: "1" } });
  assert.deepEqual(body(), { agent: "cursor", project: "billing" });

  const long = folder();
  await run(world(long), ["--agent", "a".repeat(60), "--project", "p".repeat(120)]);
  assert.deepEqual(body(), { agent: "a".repeat(40), project: "p".repeat(80) });
  await g.close();
});

test("--env writes there, and the .gitignore beside it covers that name", async () => {
  const g = await geniffy();
  const f = folder({ "config/.gitignore": "*.log\n" });
  const got = await run({ dir: f.dir, url: g.url }, ["--env", path.join("config", ".env.local")]);
  assert.equal(got.code, 0, got.err);
  assert.match(got.out, /config[\\/]\.env\.local, which git ignores/);
  assert.equal(f.read("config/.env.local"), `GENIFFY_API_KEY=${KEY}\nGENIFFY_CLAIM_URL=${LINK}\n`);
  assert.equal(f.read("config/.gitignore"), "*.log\n.env.local\n");
  assert.equal(f.has(".env"), false);
  assert.equal(f.has(".gitignore"), false);
  await g.close();
});

test("--env-file does the same for a file that is there (Node reads that name itself, so a missing file needs --env)", async () => {
  const g = await geniffy();
  const f = folder({ "app.env": "A=1\n" });
  const got = await run({ dir: f.dir, url: g.url }, [`--env-file=app.env`]);
  assert.equal(got.code, 0, got.err);
  assert.equal(f.read("app.env"), `A=1\nGENIFFY_API_KEY=${KEY}\nGENIFFY_CLAIM_URL=${LINK}\n`);
  assert.equal(f.read(".gitignore"), "app.env\n");
  await g.close();
});

test("a folder that is not there is said before anything is asked of Geniffy", async () => {
  const g = await geniffy();
  const f = folder();
  const got = await run({ dir: f.dir, url: g.url }, ["--env", path.join("nope", ".env")]);
  assert.equal(got.code, 1);
  assert.match(got.err, /no folder for/);
  assert.equal(g.state.requests.length, 0);
  assert.match((await run({ dir: f.dir, url: g.url }, ["--env", " "])).err, /blank path/);
  assert.match((await run({ dir: f.dir, url: g.url }, ["extra"])).err, /takes no words/);
  assert.match((await run({ dir: f.dir, url: g.url }, ["--nope"])).err, /Unknown option --nope/);
  await g.close();
});

test("a refusal from Geniffy is shown in its own words, with exit 1 and nothing written", async () => {
  const g = await geniffy();
  const f = folder();
  const world = { dir: f.dir, url: g.url };
  const cases = [
    [503, "instant_off", "Instant memory is paused while we upgrade it."],
    [429, "instant_limit", "Too many memories from this address today. Try again tomorrow."],
    [422, "invalid_request", "agent may not hold a line break."],
    [500, "something_new", "Something we have no name for yet."],
  ];
  for (const [status, code, message] of cases) {
    g.state.reply = { status, body: { error: { code, message } } };
    const got = await run(world, []);
    assert.equal(got.code, 1, code);
    assert.equal(got.err.trim(), message);
    assert.equal(got.out, "");
  }
  g.state.reply = { status: 503, body: { error: { code: "instant_off" } } };
  assert.match((await run(world, [])).err, /switched off/);
  g.state.reply = { status: 502, body: "<html>Bad gateway</html>" };
  assert.match((await run(world, [])).err, /Geniffy answered HTTP 502\./);
  assert.equal(f.has(".env"), false);
  assert.equal(f.has(".gitignore"), false);
  await g.close();
});

test("an answer that is not what was promised is not written to a file", async () => {
  const g = await geniffy();
  const f = folder();
  const world = { dir: f.dir, url: g.url };
  for (const bad of [{ ...ANSWER, key: "gnf_live_x\nEVIL=1" }, { ...ANSWER, claim_url: "javascript:alert(1)" }, { ...ANSWER, key: undefined }]) {
    g.state.reply = { status: 201, body: bad };
    const got = await run(world, []);
    assert.equal(got.code, 1);
    assert.match(got.err, /doesn't know/);
  }
  assert.equal(f.has(".env"), false);
  await g.close();
});

test("when Geniffy can't be reached it says so, and writes nothing", async () => {
  const g = await geniffy();
  const url = g.url;
  await g.close(); // nothing is listening there now
  const f = folder();
  const got = await run({ dir: f.dir, url }, []);
  assert.equal(got.code, 1);
  assert.match(got.err, /Couldn't reach Geniffy/);
  assert.equal(got.out, "");
  assert.equal(f.has(".env"), false);
  assert.equal(f.has(".gitignore"), false);
});

test("the helpers: a tool is found by its own variable, a date is said in words, a file is edited whole", () => {
  assert.equal(detectAgent({ CLAUDECODE: "1" }), "claude-code");
  assert.equal(detectAgent({ CLAUDECODE: "0" }), "cli");
  assert.equal(detectAgent({}), "cli");
  assert.equal(dateInWords("2026-12-26T06:31:00Z"), "26 Dec 2026");
  assert.equal(dateInWords("2027-01-02T23:59:00Z"), "2 Jan 2027");
  assert.equal(dateInWords("soon"), null);
  assert.equal(setEnv("", { A: "1" }), "A=1\n");
  assert.equal(setEnv("X=1", { A: "1", B: "2" }), "X=1\nA=1\nB=2\n");
  assert.equal(setEnv("A=old\nX=1\nA=older\n", { A: "new" }), "A=new\nX=1\n");
  assert.equal(setEnv("# A=old\nAB=1\n", { A: "new" }), "# A=old\nAB=1\nA=new\n");
});
