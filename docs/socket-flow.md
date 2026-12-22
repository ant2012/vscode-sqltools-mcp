# How it works: stdio pipe + local socket

The agent starts a small Node script as an ordinary stdio MCP server. The script is only a pipe: it connects its stdin/stdout to a local socket (a socket file on macOS/Linux, a named pipe on Windows) opened by the extension in the running VS Code. The extension is the MCP server, checks every call, and asks the user in VS Code. There is no HTTP server and no TCP port.

## Components

```mermaid
flowchart LR
  user(["User"])
  subgraph agentproc["Agent process"]
    agent["Claude Code<br/>(or another agent)"]
  end
  subgraph scriptproc["Node script: npx sqltools-mcp"]
    pipe["Pipe<br/>stdin/stdout ⇄ socket"]
  end
  subgraph vscode["VS Code window: extension host"]
    subgraph ext["MCP for SQLTools"]
      mcp["MCP server<br/>tools, limits, audit"]
      access["Access control<br/>grants + VS Code prompts"]
    end
    st["SQLTools<br/>language server + drivers"]
  end
  dir[("~/.vscode-sqltools-mcp/<br/>instances/*.json + *.sock<br/>(user-only folder)")]
  db[("Database")]

  agent <-->|"MCP over stdin/stdout"| pipe
  pipe -->|"finds the window"| dir
  ext -->|"writes on startup"| dir
  pipe <-->|"same MCP messages,<br/>unchanged"| mcp
  mcp --> access
  access <-->|"modal dialog"| user
  access <-->|"language client requests"| st
  st <--> db
```

- **The script** knows nothing about MCP tools. It finds the right VS Code window, connects, and copies bytes both ways. It rarely changes, so `@latest` and the installed extension can't drift apart in behaviour.
- **The extension** is the MCP server. Tools, the read-only check, per-connection grants, limits and the audit log all live there, next to SQLTools.
- **Approvals are VS Code dialogs.** The agent can run shell commands, so it could connect to the socket directly and skip anything the script does. The socket folder's permissions don't stop it, because the agent runs as the same user. So the extension treats every caller as untrusted and lets a query through only after the user answers a dialog in VS Code, which the agent can't see or answer.

## Startup

```mermaid
sequenceDiagram
  participant VS as VS Code window<br/>(extension)
  participant Dir as ~/.vscode-sqltools-mcp/
  participant Agent as Claude Code
  participant Script as sqltools-mcp script

  VS->>Dir: listen on instances/<id>.sock
  VS->>Dir: write instances/<id>.json<br/>{folders, socket, pid, protocolVersion}
  Agent->>Script: start "npx -y sqltools-mcp@latest"<br/>(cwd = project folder)
  Script->>Dir: read instances/*.json
  Script->>Script: pick the window with a folder<br/>that contains cwd (deepest match,<br/>symlinks resolved),<br/>check its protocolVersion
  Script->>VS: connect to <id>.sock
  Agent->>Script: MCP initialize, tools/list
  Script->>VS: (piped)
  VS-->>Script: list_connections, run_query, ...
  Script-->>Agent: (piped)
```

A window can have several folders open (a multi-root workspace), so `folders` is a list and any of them can match. The extension rewrites the file when folders are added or removed.

If no window matches, VS Code isn't running, or the protocol versions differ, the script answers the MCP handshake itself and every tool returns a clear error, for example "Open this project in VS Code".

## A query

```mermaid
sequenceDiagram
  actor User
  participant Agent as Claude Code
  participant Script as sqltools-mcp script
  participant VS as Extension<br/>(MCP server)
  participant ST as SQLTools
  participant DB as Database

  Agent->>Script: tools/call run_query {connection, sql}
  Script->>VS: (piped)
  VS->>VS: isReadOnlySql(sql)?

  VS->>VS: look up grant for (connection, read or write,<br/>connection fingerprint)

  opt no matching grant
    VS->>User: VS Code dialog: "Allow agents to write to Local DB?<br/>UPDATE ..."<br/>Deny / Allow / Allow for This Session /<br/>Always Allow \"Local DB\" / Always Allow All
    User-->>VS: This session
    VS->>VS: store grant with the fingerprint
  end

  VS->>ST: ConnectRequest (if not connected)
  VS->>ST: RunCommandRequest "query"
  ST->>DB: SQL
  DB-->>ST: rows
  ST-->>VS: result sets
  VS->>ST: ReleaseResultsRequest
  VS->>VS: truncate to limits, write audit log
  VS-->>Script: tool result
  Script-->>Agent: (piped)
```

- If the user denies, or doesn't answer within 5 minutes, or the agent cancels the call, the tool returns an error and nothing reaches SQLTools.
- See "Permissions" below for how grants are kept and when they reset.
- When VS Code isn't the focused app, a system notification (macOS and Linux) tells a user working in a terminal to switch.

## Permissions

```mermaid
flowchart TD
  schema["list_tables, describe_table or<br/>sample_rows on connection C"] --> need_r
  call["run_query on connection C"] --> kind{"isReadOnlySql?"}
  kind -->|yes| need_r["needs: read"]
  kind -->|no| need_w["needs: write"]
  need_r --> fp
  need_w --> fp
  fp["fingerprint = hash of C's current<br/>SQLTools settings"] --> lookup{"grant for C with that permission<br/>(write also covers read)<br/>and the same fingerprint?"}
  lookup -->|yes| run["run the call"]
  lookup -->|"no grant, or C changed"| ask["VS Code dialog"]
  ask -->|Deny| err["error to the agent"]
  ask -->|Allow| run
  ask -->|"Allow for This Session /<br/>Always Allow / Always Allow All"| store["store grant(s) with<br/>each connection's fingerprint"] --> run
```

- **Two permissions per connection, asked the same way.** Read and write each get the same dialog with the same choices. A write grant also allows reads on that connection. The schema tools always need read; their dialog says what the tool does instead of showing SQL.
- **Choices:** Deny (also Esc), Allow (this call only), Allow for This Session (until VS Code reloads or closes), Always Allow "<connection>" (stored in workspace storage), Always Allow All.
- **"Always Allow All"** stores an always grant for each connection that exists at that moment. It is not a wildcard: a connection added later has no grant, so its first use asks.
- **A changed connection asks again.** Each grant stores a fingerprint: a salted SHA-256 of the connection's SQLTools settings (every field except runtime state such as `isConnected`). If anything changes (server, database, user, driver options, even the name), the fingerprint no longer matches, the old grant is dropped, and the next use asks again. The same applies to session grants.
- **Revoking:** *"SQLTools MCP: Manage Agent Access…"* lists grants per connection and removes them.
- There is no global setting that grants access without asking.

## Copilot agent mode

```mermaid
flowchart LR
  copilot["Copilot agent mode"] -->|"stdio, registered by the extension<br/>(McpStdioServerDefinition)"| script["sqltools-mcp script<br/>(run with VS Code's Node)"]
  script <-->|"socket / pipe"| ext["Extension in the same window"]
```

The extension registers the same script as a stdio MCP server, so Copilot and outside agents use one path and the same checks.
