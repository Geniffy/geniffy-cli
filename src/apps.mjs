// The AI apps `geniffy setup` knows: where each keeps its MCP servers, what Geniffy's entry looks like there
// (as each app's own docs and docs.geniffy.com show it), and what the person does next to sign in.
import os from "node:os";
import path from "node:path";

// Overridable for testing against another Geniffy, but only ever a plain https address: on Windows the claude
// command runs through the shell, so nothing that could mean something to a shell is ever passed along.
export const MCP_URL = (() => {
  const url = process.env.GENIFFY_MCP_URL || "https://api.geniffy.com/mcp";
  if (!/^https:\/\/[A-Za-z0-9.-]+(:\d+)?(\/[A-Za-z0-9._~\/-]*)?$/.test(url)) {
    throw new Error(`GENIFFY_MCP_URL must be a plain https address, not ${JSON.stringify(url)}`);
  }
  return url;
})();

export function homeDirs() {
  const home = process.env.GENIFFY_SETUP_HOME || os.homedir();
  const testing = Boolean(process.env.GENIFFY_SETUP_HOME);
  const appData = testing ? path.join(home, "AppData", "Roaming") : process.env.APPDATA || path.join(home, "AppData", "Roaming");
  const xdg = testing ? path.join(home, ".config") : process.env.XDG_CONFIG_HOME || path.join(home, ".config");
  const vscode = process.platform === "win32" ? path.join(appData, "Code", "User")
    : process.platform === "darwin" ? path.join(home, "Library", "Application Support", "Code", "User")
    : path.join(xdg, "Code", "User");
  return { home, xdg, vscode };
}

// kind "json": the entry goes at `at` (a path of keys) in a JSON file, made if missing.
// kind "toml": a [mcp_servers.geniffy] table appended to a TOML file.
// kind "command": the app's own command adds it.
// An app is found by its folder (dir), or, where that folder is shared, by one of its own files (found) or its command
// on PATH (present).
export function apps() {
  const { home, xdg, vscode } = homeDirs();
  return [
    {
      id: "claude-code", name: "Claude Code", kind: "command", present: ["claude"],
      command: ["claude", "mcp", "add", "--transport", "http", "--scope", "user", "geniffy", MCP_URL],
      next: "In Claude Code, run /mcp and sign in to geniffy. For memory in every session, install the plugin, one line " +
        "at a time: /plugin marketplace add Geniffy/geniffy-claude-code, then /plugin install geniffy@geniffy",
    },
    {
      id: "cursor", name: "Cursor", kind: "json", dir: path.join(home, ".cursor"),
      file: path.join(home, ".cursor", "mcp.json"), at: ["mcpServers", "geniffy"], entry: { url: MCP_URL },
      next: "In Cursor, open Settings, MCP, and connect geniffy.",
    },
    {
      id: "vscode", name: "VS Code", kind: "json", dir: vscode,
      file: path.join(vscode, "mcp.json"), at: ["servers", "geniffy"], entry: { type: "http", url: MCP_URL },
      next: "In VS Code, open the MCP servers list, start geniffy and sign in.",
    },
    {
      id: "codex", name: "Codex", kind: "toml", dir: path.join(home, ".codex"),
      file: path.join(home, ".codex", "config.toml"), table: "mcp_servers.geniffy", lines: [`url = "${MCP_URL}"`],
      next: "Run: codex mcp login geniffy",
    },
    {
      id: "opencode", name: "OpenCode", kind: "json", dir: path.join(xdg, "opencode"),
      file: path.join(xdg, "opencode", "opencode.json"), at: ["mcp", "geniffy"],
      entry: { type: "remote", url: MCP_URL, enabled: true }, base: { $schema: "https://opencode.ai/config.json" },
      next: "Run: opencode mcp auth geniffy",
    },
    {
      id: "windsurf", name: "Windsurf", kind: "json", dir: path.join(home, ".codeium", "windsurf"),
      file: path.join(home, ".codeium", "windsurf", "mcp_config.json"), at: ["mcpServers", "geniffy"],
      entry: { serverUrl: MCP_URL },
      next: "In Windsurf, refresh the MCP servers and sign in to geniffy.",
    },
    {
      // Antigravity keeps its own data in ~/.gemini/antigravity (so that folder says it is installed) and reads its MCP
      // servers from ~/.gemini/config/mcp_config.json, a remote one by serverUrl (antigravity.google/docs/mcp)
      id: "antigravity", name: "Antigravity", kind: "json", dir: path.join(home, ".gemini", "antigravity"),
      file: path.join(home, ".gemini", "config", "mcp_config.json"), at: ["mcpServers", "geniffy"],
      entry: { serverUrl: MCP_URL },
      next: "In Antigravity, open the MCP servers (Manage MCP Servers) and choose Authenticate next to geniffy.",
    },
    {
      // ~/.gemini is Antigravity's too, so Gemini CLI is found by its own files or its command, not by the folder
      id: "gemini", name: "Gemini CLI", kind: "json", dir: path.join(home, ".gemini"), present: ["gemini"],
      found: [path.join(home, ".gemini", "settings.json"), path.join(home, ".gemini", "installation_id")],
      file: path.join(home, ".gemini", "settings.json"), at: ["mcpServers", "geniffy"], entry: { httpUrl: MCP_URL },
      next: "In Gemini CLI, run: /mcp auth geniffy",
    },
  ];
}

// Apps connected in the browser, not on this computer: shown so the person knows where to go.
export const IN_THE_BROWSER = [
  ["Claude", "https://docs.geniffy.com/mcp/claude"],
  ["ChatGPT", "https://docs.geniffy.com/mcp/chatgpt"],
];
