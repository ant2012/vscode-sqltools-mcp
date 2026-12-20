# MCP for SQLTools: design

Status: draft · 2026-12-20

## 1. Goal

Give AI agents (Claude Code, Copilot agent mode, others) controlled access to the database connections a user already has in the [SQLTools](https://github.com/mtxr/vscode-sqltools) VS Code extension. The user doesn't configure anything twice: the connections, drivers and passwords stay in SQLTools, and this extension adds an MCP server on top of them.

### Goals
- Every connection SQLTools shows in a VS Code window is available to agents working in that project, with no extra configuration.
- Every database SQLTools has a driver for works, because queries run through the SQLTools drivers.
- The user decides, per connection, whether an agent may read or write, from a prompt in the agent session.
- Agents never see passwords.

### Non-goals
- A database UI. SQLTools already has the connection explorer, query editor and results view.
- Drivers of our own.
- A hosted service. Everything runs on the user's machine.

## 2. Architecture

```mermaid
flowchart LR
  agents["Claude Code,<br/>other agents"]
  copilot["Copilot<br/>agent mode"]
  shim["stdio shim<br/>npx sqltools-mcp"]
  subgraph vscode["VS Code: extension host"]
    subgraph ours["MCP for SQLTools"]
      mcp["MCP server<br/>localhost HTTP"]
      access["Access control<br/>grants, limits, audit"]
      bridge["SQLTools bridge"]
    end
    subgraph st["SQLTools (mtxr.sqltools)"]
      client["Language client"]
      ls["Language server<br/>connection manager, drivers"]
    end
  end
  dbs[("Databases")]
  agents --> shim --> mcp
  copilot --> mcp
  mcp --> access --> bridge --> client --> ls --> dbs
```

The extension declares `mtxr.sqltools` in `extensionDependencies`, so VS Code installs and activates SQLTools first.

### Packages (monorepo)

| Package | Contents |
|---|---|
| `packages/extension` | The VS Code extension: SQLTools bridge, access control, MCP server hosting. |
| `packages/mcp` | Tool names, the shim protocol, and the read-only SQL check. No dependency on VS Code. |
| `packages/mcp-shim` | The stdio shim, published to npm as `sqltools-mcp`. |

## 3. The SQLTools bridge

SQLTools has no public API for running queries. Its `activate()` returns an object (`IExtension`) whose `client` is the language client of the SQLTools language server. The server's connection manager answers these requests, which the bridge sends by method name, so the extension doesn't depend on SQLTools' npm packages:

| Request | Used for |
|---|---|
| `connection/GetConnectionsRequest` | The connections in this window: `sqltools.connections` from user, workspace and folder settings, merged by VS Code. |
| `connection/GetConnectionPasswordRequest` | The password SQLTools has cached for a connection. |
| `connection/ConnectRequest` | Opens a connection, with a password when the connection has `askForPassword`. |
| `connection/RunCommandRequest` with `command: "query"` | Runs SQL with the connection's SQLTools driver and returns its result sets. |
| `connection/RunCommandRequest` with `command: "searchItems"` / `"getChildrenForItem"` / `"describeTable"` | Lists tables and describes them, the same way the SQLTools explorer does. |
| `connection/ReleaseResultsRequest` | Frees the results SQLTools keeps for its results view, after each query. |

Running queries this way doesn't open the SQLTools results view and doesn't change which connection is active in SQLTools.

**Passwords.** When a connection has `askForPassword` and SQLTools has no cached password, the extension asks the user with a VS Code password box, then passes the password to SQLTools in `ConnectRequest`. Passwords never reach the MCP server or the agent.

**Compatibility.** These requests are internal to SQLTools and can change between its versions. The extension checks the SQLTools version on activation, and the CI tests run against the current SQLTools release from the Marketplace. If a request fails, tools return an error that names the SQLTools version.

## 4. Projects and connections

- A connection's ID is the one SQLTools computes (`id`, or `name|driver|server|database`).
- SQLTools reads connections from user settings and from the project's `.vscode/settings.json`. Agents see what SQLTools shows in the VS Code window for their project, nothing else.
- Agent access grants are stored in this extension's per-project workspace storage (`ExtensionContext.storageUri`), outside the project folder, so a repository can't carry them.

## 5. MCP server

### Transport
The extension starts a **Streamable HTTP MCP server on 127.0.0.1** on a random port, protected by a bearer token, while VS Code is running.

- **Copilot agent mode:** registered automatically through VS Code's MCP server definition provider API.
- **Claude Code and other agents** connect through a **stdio shim**, because the port and token change every time VS Code starts:
  - On startup, each VS Code window writes its project path, port and token to a file only the user can read (`~/.vscode-sqltools-mcp/instances/<id>.json`).
  - The shim picks the window whose project folder contains the agent's working directory (the deepest match wins), so an agent sees only the connections of the project it works in.
  - The shim forwards every request to that window. If VS Code isn't running, it returns a clear error.
  - The command *"SQLTools MCP: Connect an Agent…"* shows the setup, for example `claude mcp add sqltools -- npx -y sqltools-mcp@latest`.
  - **Delivery:** the shim is published to npm by GitHub Actions on each release tag. Agents run it with `@latest`, so they pick up a new shim on their next start. The shim stays a thin forwarder, exchanges a protocol version with the extension, and reports a clear error when the two don't match. It requires Node.js.

### Tools

| Tool | Purpose |
|---|---|
| `list_connections` | The SQLTools connections in this project: name, driver, database, and the agent's current access. |
| `list_tables` | Tables and views of a connection, from the SQLTools driver's `searchItems`. |
| `describe_table` | Columns, types and keys of a table, from the driver's `describeTable` and `getChildrenForItem`. |
| `sample_rows` | The first N rows of a table, from the driver's `showRecords`. |
| `run_query` | Runs SQL and returns columns, rows and messages for each statement. |

## 6. Safety

- **Access is requested in the agent session.** Every connection starts at `none`. The first time an agent uses one, the MCP server asks the user through **MCP elicitation**, which the agent client shows as a prompt: *"Allow read-only access to Local Postgres?"* with Deny, Allow once, Allow for this session, and Always allow. Only the user can answer it.
- **Writes ask again.** `run_query` checks the SQL with `isReadOnlySql` (packages/mcp). Anything it can't prove read-only counts as a write and, on a read-only grant, triggers a prompt that shows the statement: *"Allow write access to Local Postgres? `UPDATE …`"*.
- **What the read-only check is.** It works on the SQL text: it strips comments, strings and quoted identifiers, then requires every statement to start with a read keyword (`SELECT`, `WITH`, `SHOW`, `EXPLAIN`, …) and to contain no write keyword (`INSERT`, `INTO`, `SET`, `CALL`, …, and `FOR UPDATE`). It errs toward "write". It can't see side effects inside functions (`SELECT nextval(…)`), and SQLTools drivers have no read-only mode to fall back on, so the extension tells users to give agents a database user with only the rights they need.
- **Remembered grants** ("Always allow") are stored in workspace storage, listed by *"SQLTools MCP: Manage Agent Access…"*, and can be revoked there.
- **Global default.** The user setting `sqltoolsMcp.agentAccess.default` sets the starting access for every connection: `ask` (default), `read-only` (reads without asking; writes prompt), or `read-write` (no prompts). It has `application` scope, so a project's `.vscode/settings.json` can't change it. When it isn't `ask`, the status bar shows a warning.
- **Per-connection override.** The workspace-storage grants can pin any connection to `ask` regardless of the global default, for sensitive databases.
- **Fallback:** if the agent client doesn't support elicitation, the same prompt appears as a VS Code modal dialog.
- **Limits:** maximum rows returned (default 500), maximum result size, and a timeout. Results are truncated with a notice.
- **Audit:** every agent query is written to an "SQLTools MCP: Agent Activity" output channel.

## 7. Milestones

1. **M0, skeleton (done):** monorepo, build, lint and tests in CI; the SQLTools bridge (list connections, connect, query); the read-only SQL check; extension tests in VS Code with SQLTools installed.
2. **M1, MCP server:** HTTP MCP server, `list_connections` and `run_query`, Copilot registration, the stdio shim and the *Connect an Agent* command.
3. **M2, access control:** elicitation prompts, grants, the global default, the modal fallback, limits and the audit channel.
4. **M3, schema tools:** `list_tables`, `describe_table`, `sample_rows` for the drivers SQLTools ships (PostgreSQL, MySQL, MSSQL, SQLite).
5. **Public release:** make the repo public, publish to the Marketplace, Open VSX and npm.
