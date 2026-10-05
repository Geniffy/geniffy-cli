<p align="center">
  <a href="https://geniffy.com"><img src="https://geniffy.com/brand/geniffy-lockup-ink.png" alt="Geniffy" height="44"></a>
</p>

# Geniffy CLI

Add your Geniffy memory to every AI app on your computer in one step.

[![CI](https://github.com/Geniffy/geniffy-cli/actions/workflows/ci.yml/badge.svg)](https://github.com/Geniffy/geniffy-cli/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/geniffy-cli)](https://www.npmjs.com/package/geniffy-cli)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

```bash
npx geniffy-cli setup
```

It finds the apps below, shows what it will change, and asks before changing anything. Then sign in once in
each app: Geniffy asks which app is connecting, and you choose **Allow**. There is no key to copy.

| App | Where Geniffy is added | Then |
| --- | --- | --- |
| Claude Code | `claude mcp add` (user scope) | `/mcp`, sign in to geniffy |
| Cursor | `~/.cursor/mcp.json` | Settings, MCP, connect geniffy |
| VS Code | your user `mcp.json` | start geniffy in the MCP servers list |
| Codex | `~/.codex/config.toml` | `codex mcp login geniffy` |
| OpenCode | `~/.config/opencode/opencode.json` | `opencode mcp auth geniffy` |
| Windsurf | `~/.codeium/windsurf/mcp_config.json` | refresh the MCP servers |
| Gemini CLI | `~/.gemini/settings.json` | `/mcp auth geniffy` |

Claude and ChatGPT connect in the browser: see [docs.geniffy.com/mcp](https://docs.geniffy.com/mcp).

## Options

```bash
npx geniffy-cli setup --dry-run              # show what it would change, and change nothing
npx geniffy-cli setup --yes                  # change without asking
npx geniffy-cli setup --only cursor,codex    # only these apps
```

## What it never does

- **Replace your settings.** It adds one entry named `geniffy`. If you already have one, it is left as it is.
- **Guess at a file it can't read.** A config file with comments (JSONC) is left alone, and you get the lines to
  add by hand.
- **Lose your file.** The first time it changes a file, it copies the original next to it as `*.before-geniffy`.
- **Touch a key.** It sets up the sign-in each app does itself; nothing secret is written.

## Develop

```bash
npm test     # node --test, no dependencies
```

## Security

Report a vulnerability to ops@geniffy.com, not in a public issue. See the
[security policy](https://github.com/Geniffy/.github/blob/main/SECURITY.md).
