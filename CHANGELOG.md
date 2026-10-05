# Changelog

## 0.1.0

The first release.

- `geniffy setup`: finds Claude Code, Cursor, VS Code, Codex, OpenCode, Windsurf and Gemini CLI on this computer
  and adds Geniffy's MCP server to each, after showing what it will change.
- `--dry-run`, `--yes` and `--only`.
- A file is backed up before its first change; a geniffy entry already there, or a file that isn't plain JSON,
  is left as it is, with what to add by hand.
