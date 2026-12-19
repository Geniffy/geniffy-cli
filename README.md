<p align="center">
  <a href="https://geniffy.com"><img src="https://geniffy.com/brand/geniffy-lockup-ink.png" alt="Geniffy" height="44"></a>
</p>

# Geniffy CLI

Your Geniffy memory from the terminal: add, search and ask it, and add it to every AI app on your computer.

[![CI](https://github.com/Geniffy/geniffy-cli/actions/workflows/ci.yml/badge.svg)](https://github.com/Geniffy/geniffy-cli/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/geniffy-cli)](https://www.npmjs.com/package/geniffy-cli)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

```bash
npx geniffy-cli login
npx geniffy-cli add "Priya Nair signs the Lumen renewal, and it comes up in March."
npx geniffy-cli ask "Who signs the Lumen renewal?"
```

`npm install -g geniffy-cli` gives you `geniffy` on its own.

## Sign in

```bash
geniffy login      # opens your browser: sign in, choose Allow. There is no key to copy.
geniffy whoami
geniffy logout     # signs out here and at Geniffy
```

On a server or in CI, set `GENIFFY_API_KEY` instead, with a key from **API keys** in the Geniffy app. It needs no
sign-in, and it is used first when both are there.

|  | Browser sign-in | `GENIFFY_API_KEY` |
| --- | --- | --- |
| Where | Your own computer | Servers, CI, scripts |
| Reaches | Your own memory | Your own memory, and each of your app's users with `--space` |
| Kept | A token in `~/.geniffy/cli`, readable only by you | Wherever you set it |
| Read-only | Your choice on the Allow screen | No |

## Your memory

```bash
geniffy add "Prefers WhatsApp, never email." --title "Contact" --project billing
cat notes.md | geniffy add -
geniffy search "how to reach them" --limit 5
geniffy ask "How should we reach them?"
geniffy briefing --project billing --cue "refund for order 7"
geniffy memories --limit 20
geniffy show memory:123
geniffy profile "Priya Nair"
geniffy correct memory:123 "It moved to June."
geniffy forget memory:123
```

`ask` answers from your memory only, and says so when nothing supports an answer. `show source:<id>` gives a saved
prompt or document back word for word.

Every command takes `--json`, for a script or an agent. With `GENIFFY_API_KEY`, each takes `--space user_1` for one of
your app's users, and `geniffy spaces` lists them.

## Add Geniffy to your AI apps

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
| Antigravity | `~/.gemini/config/mcp_config.json` | Manage MCP Servers, Authenticate geniffy |
| Gemini CLI | `~/.gemini/settings.json` | `/mcp auth geniffy` |

Claude and ChatGPT connect in the browser: see [docs.geniffy.com/mcp](https://docs.geniffy.com/mcp).

```bash
npx geniffy-cli setup --dry-run              # show what it would change, and change nothing
npx geniffy-cli setup --yes                  # change without asking
npx geniffy-cli setup --only cursor,codex    # only these apps
```

`setup` never does these:

- **Replace your settings.** It adds one entry named `geniffy`. If you already have one, it is left as it is.
- **Guess at a file it can't read.** A config file with comments (JSONC) is left alone, and you get the lines to
  add by hand.
- **Lose your file.** The first time it changes a file, it copies the original next to it as `*.before-geniffy`.
- **Touch a key.** It sets up the sign-in each app does itself; nothing secret is written.

## Develop

```bash
npm test     # node --test, no dependencies
```

How to try a change and send it is in [CONTRIBUTING.md](CONTRIBUTING.md).

## Security

Report a vulnerability to ops@geniffy.com, not in a public issue. See the
[security policy](https://github.com/Geniffy/.github/blob/main/SECURITY.md).
