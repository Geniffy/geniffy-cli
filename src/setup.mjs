// geniffy setup: find the AI apps on this computer and add Geniffy's MCP server to each. Nothing is written
// that the person has not seen: the plan comes first. A file is backed up before its first change, an entry
// named geniffy that is already there is never replaced, and a file that is not plain JSON is left alone.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { MCP_URL, apps } from "./apps.mjs";

const isObject = (v) => v && typeof v === "object" && !Array.isArray(v);

// A command on PATH, found the way the system shell would find it.
export function onPath(cmd) {
  const exts = process.platform === "win32" ? (process.env.PATHEXT || ".EXE;.CMD;.BAT").split(";") : [""];
  return (process.env.PATH || "").split(path.delimiter).filter(Boolean).some((dir) =>
    exts.some((ext) => fs.existsSync(path.join(dir, cmd + ext.toLowerCase())) || fs.existsSync(path.join(dir, cmd + ext))));
}

function readJson(file) {
  if (!fs.existsSync(file)) return {};
  const text = fs.readFileSync(file, "utf8").replace(/^﻿/, "");
  if (!text.trim()) return {};
  const value = JSON.parse(text);
  if (!isObject(value)) throw new Error("not a JSON object");
  return value;
}

const dig = (obj, keys) => keys.reduce((o, k) => (isObject(o) ? o[k] : undefined), obj);
const pointsHere = (entry) => isObject(entry) && [entry.url, entry.serverUrl, entry.httpUrl].includes(MCP_URL);

// What setup would do for one app: add, already (Geniffy is there), different (a geniffy entry of the
// person's own, left alone), unreadable (left alone, with what to add by hand), or absent (not installed).
export function check(app) {
  if (app.kind === "command") {
    if (!onPath(app.present[0])) return { app, state: "absent" };
    const got = spawnSync(app.command[0], ["mcp", "get", "geniffy"], { encoding: "utf8", shell: process.platform === "win32" });
    return { app, state: got.status === 0 ? "already" : "add" };
  }
  const found = app.found ? app.found.some((f) => fs.existsSync(f)) || (app.present || []).some(onPath) : fs.existsSync(app.dir);
  if (!found) return { app, state: "absent" };
  if (app.kind === "toml") {
    const text = fs.existsSync(app.file) ? fs.readFileSync(app.file, "utf8") : "";
    return { app, state: new RegExp(`^\\s*\\[${app.table.replace(".", "\\.")}\\]\\s*$`, "m").test(text) ? "already" : "add" };
  }
  let config;
  try {
    config = readJson(app.file);
  } catch {
    return { app, state: "unreadable" };
  }
  const entry = dig(config, app.at);
  if (entry === undefined) return { app, state: "add" };
  return { app, state: pointsHere(entry) ? "already" : "different" };
}

export const plan = (only = []) => apps().filter((a) => !only.length || only.includes(a.id)).map(check);

function backup(file) {
  const copy = `${file}.before-geniffy`;
  if (fs.existsSync(file) && !fs.existsSync(copy)) fs.copyFileSync(file, copy);
}

// Makes one planned change. Resolves to a line saying what happened.
export function apply({ app, state }) {
  if (state !== "add") return describe({ app, state });
  if (app.kind === "command") {
    const run = spawnSync(app.command[0], app.command.slice(1), { encoding: "utf8", shell: process.platform === "win32" });
    return run.status === 0 ? "added" : `not added: ${(run.stderr || run.stdout || "").trim().split("\n")[0] || `exit ${run.status}`}`;
  }
  fs.mkdirSync(path.dirname(app.file), { recursive: true });
  backup(app.file);
  if (app.kind === "toml") {
    const text = fs.existsSync(app.file) ? fs.readFileSync(app.file, "utf8") : "";
    const gap = !text ? "" : text.endsWith("\n\n") ? "" : text.endsWith("\n") ? "\n" : "\n\n";
    fs.writeFileSync(app.file, `${text}${gap}[${app.table}]\n${app.lines.join("\n")}\n`);
    return "added";
  }
  const config = { ...(fs.existsSync(app.file) ? {} : app.base || {}), ...readJson(app.file) };
  let node = config;
  for (const key of app.at.slice(0, -1)) {
    if (!isObject(node[key])) node[key] = {};
    node = node[key];
  }
  node[app.at.at(-1)] = { ...app.entry };
  fs.writeFileSync(app.file, `${JSON.stringify(config, null, 2)}\n`);
  return "added";
}

export function describe({ app, state }) {
  return {
    add: "will add",
    already: "already set",
    different: "has a geniffy server of its own: left as is",
    unreadable: `couldn't read ${app.file} as plain JSON: left as is`,
    absent: "not found",
  }[state];
}

// What to add by hand where setup could not.
export function byHand(app) {
  if (app.kind === "json") {
    const snippet = app.at.reduceRight((inner, key) => ({ [key]: inner }), app.entry);
    return `${app.file}:\n${JSON.stringify(snippet, null, 2)}`;
  }
  if (app.kind === "toml") return `${app.file}:\n[${app.table}]\n${app.lines.join("\n")}`;
  return app.command.join(" ");
}
