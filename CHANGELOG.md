# Changelog

## 0.5.0

- `skills pull`: the skills a project proved, written as Agent Skills folders into `.agents/skills` and
  `.claude/skills` at the top of the repository, with `geniffy-skills.lock.json` beside them, and kept current on each
  pull. A folder or a file a person made or changed is never written over or removed; a skill that left Geniffy is
  removed only while its files are as the pull wrote them. `--check` exits 1 when the skills are behind, for CI;
  `--dry-run` shows what would change; `--home` writes your own skills into your home folder; `--project` names
  another project.
- `skills list`: each skill and its state here: up to date, behind, changed by hand or not pulled.
- `skills outcome NAME --helped` (or `--failed`): says whether a skill helped, by its name or its id.
- The skills commands work with a browser sign-in or with `GENIFFY_API_KEY`.

## 0.4.0

- `instant` (not switched on at Geniffy yet: until it is, the command says so and makes nothing): a working memory
  with no sign-up, for a coding agent. `npx geniffy-cli instant` asks Geniffy for one,
  writes `GENIFFY_API_KEY` and `GENIFFY_CLAIM_URL` into `.env` in the current folder, makes sure `.env` is in
  `.gitignore`, and prints a link a person opens to keep the memory. A memory nobody claims is deleted on the date
  it prints. If `.env` already has a key, nothing is made and nothing changes.
- Options: `--agent` and `--project` (found for you when left out), `--env PATH` for another file, `--force` to replace
  a key that is there, and `--json` for the whole answer.

## 0.3.0

- `setup` adds Geniffy to Antigravity: its MCP servers in `~/.gemini/config/mcp_config.json`, found when Antigravity
  is installed. Then open Manage MCP Servers and choose Authenticate next to geniffy.
- Gemini CLI is found by its own files (`~/.gemini/settings.json`) or the `gemini` command, since Antigravity keeps its
  data in `~/.gemini` too.

## 0.2.1

- `setup`: for Claude Code, the plugin's two lines, one at a time (Claude Code runs one `/plugin` command per
  message): `/plugin marketplace add Geniffy/geniffy-claude-code`, then `/plugin install geniffy@geniffy`. Before, only
  the first was named.

## 0.2.0

Your memory from the terminal.

- `geniffy login`, `logout` and `whoami`: sign in with your browser, the same sign-in Claude and ChatGPT use. On a
  server or in CI, `GENIFFY_API_KEY` works instead, with no sign-in.
- `geniffy add`, `search`, `ask`, `briefing`, `memories`, `show`, `profile`, `correct` and `forget`. Each takes `--json`.
- With a key, `--space user_1` works in one of your app's users, and `geniffy spaces` lists them.

## 0.1.0

The first release.

- `geniffy setup`: finds Claude Code, Cursor, VS Code, Codex, OpenCode, Windsurf and Gemini CLI on this computer
  and adds Geniffy's MCP server to each, after showing what it will change.
- `--dry-run`, `--yes` and `--only`.
- A file is backed up before its first change; a geniffy entry already there, or a file that isn't plain JSON,
  is left as it is, with what to add by hand.
