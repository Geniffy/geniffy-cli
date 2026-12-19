# Changelog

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
