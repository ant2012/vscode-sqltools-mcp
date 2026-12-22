# MCP for SQLTools: design

Status: draft · 2026-12-20

## 1. Goal

Give AI agents (Claude Code, Copilot agent mode, others) controlled access to the database connections a user already has in the [SQLTools](https://github.com/mtxr/vscode-sqltools) VS Code extension. The user doesn't configure anything twice: the connections, drivers and passwords stay in SQLTools, and this extension adds an MCP server on top of them.

### Goals
- Every connection SQLTools shows in a VS Code window is available to agents working in that project, with no extra configuration.
- Every database SQLTools has a driver for works, because queries run through the SQLTools drivers.
- The user decides, per connection, whether agents may read and whether they may write, in a VS Code dialog that agents can't answer. A changed or new connection always asks again.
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
  shim["stdio pipe<br/>npx sqltools-mcp"]
  user(["User"])
  subgraph vscode["VS Code: extension host"]
    subgraph ours["MCP for SQLTools"]
      mcp["MCP server<br/>on a local socket"]
      access["Access control<br/>grants, dialogs, limits, audit"]
      bridge["SQLTools bridge"]
    end
    subgraph st["SQLTools (mtxr.sqltools)"]
      client["Language client"]
      ls["Language server<br/>connection manager, drivers"]
    end
  end
  dbs[("Databases")]
  agents --> shim
  copilot --> shim
  shim -->|"socket / named pipe"| mcp
  mcp --> access --> bridge --> client --> ls --> dbs
  access <-->|"VS Code dialog"| user
```

The detailed flow, with sequence diagrams, is in [socket-flow.md](socket-flow.md).

The extension declares `mtxr.sqltools` in `extensionDependencies`, so VS Code installs and activates SQLTools first.

### Packages (monorepo)

| Package | Contents |
|---|---|
| `packages/extension` | The VS Code extension: the MCP server, access control, and the SQLTools bridge. |
| `packages/mcp` | Tool names, the pipe protocol, the read-only SQL check, and connection fingerprints. No dependency on VS Code. |
| `packages/mcp-shim` | The stdio pipe script, published to npm as `sqltools-mcp`. |

## 3. The SQLTools bridge

SQLTools has no public API for running queries. Its `activate()` returns an object (`IExtension`) whose `client` is the language client of the SQLTools language server. The server's connection manager answers these requests, which the bridge sends by method name, so the extension doesn't depend on SQLTools' npm packages:

| Request | Used for |
|---|---|
| `connection/GetConnectionsRequest` | The connections in this window: `sqltools.connections` from user, workspace and folder settings, merged by VS Code. |
| `connection/GetConnectionPasswordRequest` | The password SQLTools has cached for a connection. |
| `connection/ConnectRequest` | Opens a connection, with a password when the connection has `askForPassword`. |
| `connection/RunCommandRequest` with `command: "query"` | Runs SQL with the connection's SQLTools driver and returns its result sets. |
| `connection/GetChildrenForTreeItemRequest` | The items of the SQLTools explorer tree: databases, schemas, tables, views and their columns. |
| `connection/RunCommandRequest` with `command: "showRecords"` | The first rows of a table and its row count, with the driver's own query (SQLTools' *Show Table Records*). |
| `connection/ReleaseResultsRequest` | Frees the results SQLTools keeps for its results view, after each query. |

Running queries this way doesn't open the SQLTools results view and doesn't change which connection is active in SQLTools.

**Passwords.** When a connection has `askForPassword` and SQLTools has no cached password, the extension asks the user with a VS Code password box, then passes the password to SQLTools in `ConnectRequest`. Passwords never reach the agent.

**Compatibility.** These requests are internal to SQLTools and can change between its versions. The CI tests run against the current SQLTools release from the Marketplace. If a request fails, the tool returns SQLTools' error, and the error report (§7) carries the SQLTools version.

## 4. Projects and connections

- A connection's ID is the one SQLTools computes (`id`, or `name|driver|server|database`).
- SQLTools reads connections from user settings and from the project's `.vscode/settings.json`. Agents see what SQLTools shows in the VS Code window for their project, nothing else.
- Agent access grants are kept per connection, together with the connection's fingerprint (§6). "Always" grants are stored in this extension's per-project workspace storage (`ExtensionContext.workspaceState`), outside the project folder, so a repository can't carry them.

## 5. MCP server

### Transport
There is no HTTP server and no TCP port. The extension runs the MCP server on a **local socket**: a Unix socket file on macOS and Linux, a named pipe on Windows. Agents reach it through a small stdio script.

- **The socket.** On startup, each VS Code window listens on `~/.vscode-sqltools-mcp/instances/<id>.sock` (on Windows, a named pipe) and writes `instances/<id>.json` with its folders (one, or several in a multi-root workspace), socket path, process ID and protocol version, and rewrites it when folders are added to or removed from the window. The folder is readable only by the user.
- **The script** (`npx -y sqltools-mcp@latest`) is what agents run as an ordinary stdio MCP server. It picks the window that has a folder containing the agent's working directory (any folder of a multi-root workspace counts; the deepest match wins; symlinks are resolved, and case is ignored on Windows), checks the protocol version in its instance file, connects to its socket, and then copies MCP messages both ways unchanged. It knows nothing about tools or permissions. If no window matches, VS Code isn't running or the versions differ, it answers the MCP handshake itself and every tool returns a clear error.
- **Copilot agent mode** uses the same script: the extension registers it as a stdio MCP server (`McpStdioServerDefinition`), run with VS Code's own Node.
- **Setup for other agents:** the command *"SQLTools MCP: Connect an Agent…"* shows it, for example `claude mcp add sqltools -- npx -y sqltools-mcp@latest`.
- **Delivery:** the script is published to npm by GitHub Actions on each release tag. Because it only pipes bytes, it rarely changes, and `@latest` can't drift from the installed extension in behaviour. It requires Node.js.

### Tools

| Tool | Purpose |
|---|---|
| `list_connections` | The SQLTools connections in this project: name, driver, database, and the agent's current access. |
| `list_tables` | Tables, views and materialized views of a connection, with their schema and database. |
| `describe_table` | A table's columns: data type, nullability, default, and whether each is in a primary or foreign key. |
| `sample_rows` | The first rows of a table (10 by default, at most 500) and its total row count, or `null` when the driver doesn't give one. |
| `run_query` | Runs SQL and returns columns, rows (at most 500 per statement) and messages for each statement. |

**How the schema tools work.** They walk the tree the SQLTools explorer shows, through the driver: from the connection to its databases, schemas, and their *Tables*, *Views* and *Materialized Views* groups, then a table's *Columns* group. So they work with any driver that fills the explorer, whatever its tree looks like (some drivers have databases and tables, others add schemas). The walk stops at 1,000 tables or 300 requests to the driver and says so. A column that is in both a primary and a foreign key may come from a driver twice; the bridge merges it. A table is named by its name or `schema.name` (the database stands in for the schema when the driver has no schemas); a bare name that several schemas have is taken from the connection's database, or else the tool asks for a qualified name. When two databases have the same `schema.name`, the names the tools return and suggest start with the database (`database.schema.name`).

## 6. Safety

- **Every caller is untrusted.** An agent that can run shell commands could connect to the socket directly and skip the script, and the socket folder's permissions don't stop it, because the agent runs as the same user. So the extension checks every call itself, and only a dialog in VS Code, which the agent can't see or answer, grants access. MCP elicitation is not used.
- **Two permissions per connection: read and write.** `run_query` checks the SQL with `isReadOnlySql` (packages/mcp): anything it can't prove read-only needs write. Both are asked the same way, with the statement shown: *"Allow agents to write to Local DB? `UPDATE …`"*. A write grant also allows reads on that connection.
- **Choices:** *Deny* (also Esc or closing the dialog), *Allow* (this call only), *Allow for This Session* (until VS Code reloads or closes), *Always Allow "<connection>"* (stored in VS Code's workspace storage for this project), and *Always Allow All*.
- **"Always Allow All"** stores an always grant for each connection the project has at that moment. It is not a wildcard: a connection added later has no grant, so its first use asks.
- **A changed connection asks again.** Each grant stores the connection's fingerprint: a salted SHA-256 of its SQLTools settings, every field except runtime state such as `isConnected`. If anything changes (server, database, user, driver options, even the name), the fingerprint no longer matches, the grant is dropped, and the next use asks again. Grants are dropped as soon as SQLTools' connection settings change, and whenever the connections are listed or a query asks for access, so undoing a change doesn't bring an old grant back. Session grants work the same way. The salt is random per project and kept in workspace storage.
- **No global bypass.** There is no setting that grants access without asking.
- **Schema tools need read.** `list_tables`, `describe_table` and `sample_rows` ask for read access with the same dialog, which says what the tool does instead of showing SQL. The table an agent names is looked up in the driver's own list, and only that list item goes to the driver, never the agent's text: drivers put table names into SQL without escaping them.
- **What the read-only check is.** It works on the SQL text: it strips comments, strings and quoted identifiers, then requires every statement to start with a read keyword (`SELECT`, `WITH`, `SHOW`, `EXPLAIN`, …) and to contain no write keyword (`INSERT`, `INTO`, `SET`, `CALL`, …, and `FOR UPDATE`). It errs toward "write". Databases disagree about where some comments and quoted text end (`#`, backslashes, `[…]`, nested comments, dollar quotes, `--` without a space). SQL that uses one of these could hide a statement from the check, so it counts as read-only only if it is a single statement with no write keyword anywhere, strings and comments included. Comments that MySQL runs (`/*! … */`) always need write. It can't see side effects inside functions (`SELECT nextval(…)`), and SQLTools drivers have no read-only mode to fall back on, so the extension tells users to give agents a database user with only the rights they need.
- **One dialog at a time.** Concurrent calls wait for the dialog that is open, so one answer covers them when it grants access for the session or longer.
- **Revoking:** *"SQLTools MCP: Manage Agent Access…"* lists grants per connection and removes the ones picked.
- **Getting the user's attention.** When VS Code isn't the focused app, the extension also shows a system notification (`osascript` on macOS, `notify-send` on Linux; none on Windows). A dialog left unanswered for 5 minutes denies the call; answering it later grants nothing, and says so.
- **Long SQL.** The dialog shortens runs of blank lines and spaces, and shows SQL of up to 2,000 characters whole. Of longer SQL it shows the start and the end, says how much is missing, and adds *Show Full SQL*, which opens it in a read-only editor and asks again there.
- **Cancelling.** When the agent cancels a call or disconnects, its dialog grants nothing any more, a password box closes, and nothing further is sent to SQLTools.
- **Limits:** at most 500 rows per statement and 1,000,000 characters of JSON per result; rows beyond that are cut, with a notice, and so is long text such as the query, messages and errors. A query that SQLTools hasn't answered in 60 seconds returns an error; SQLTools can't cancel it, so it may still finish: the error says so, asks the agent to check a write before repeating it, and the audit log records how the query ended. Connecting has its own 60 seconds, and the time the user takes to type a password doesn't count; nothing is sent to SQLTools after the agent was told the call failed.
- **Audit:** every agent query, its access level, the user's answer to each dialog and the outcome are written to the "SQLTools MCP: Agent Activity" output channel (*"SQLTools MCP: Show Agent Activity"*).

## 7. Error reports

Agents often work around a failing tool instead of telling anyone, so the extension reports its own failures to Sentry.

- **What is reported:** an exception thrown by a tool handler, by the SQLTools bridge, or by activation. Expected outcomes are not: denials, unknown connections or tables, SQL errors that the database returned, queries SQLTools didn't answer within the timeout, cancelled calls, and a password box the user closed.
- **What a report holds:** error type, scrubbed message, stack frames (file base names only), the tool (`where`), driver and its version, and the extension, SQLTools, VS Code and OS versions. `user.ip_address` is `null`, and there is no server name or user id. The project stores no IP addresses ("Prevent Storing of IP Addresses" and the data scrubber are on), but Sentry still records the country and city it looks up from the sender's address; a client can't turn that off.
- **Scrubbing** (`scrub` in `error-reports.ts`): every string and number in the connection's SQLTools settings is replaced with `<conn>`, longest first; then quoted text, emails, URLs, IPv4 and IPv6 addresses and file paths are replaced. SQL and results are never put in a report.
- **When it sends:** only in the Marketplace build (`ExtensionMode.Production`), only while VS Code's `isErrorsEnabled` is true (`telemetry.telemetryLevel` is `all` or `error`), and while `sqltoolsMcp.errorReports` is `true` (the default). Each distinct error (place, type, message, top frame) is sent once per session, at most 20 per session.
- **How:** a POST of a Sentry envelope to the project's DSN with `fetch`, fire and forget. No Sentry SDK: it would hook into the extension host that all extensions share. The bundle isn't minified, so stack frames name real functions.

## 8. Milestones

1. **M0, skeleton (done):** monorepo, build, lint and tests in CI; the SQLTools bridge (list connections, connect, query); the read-only SQL check; extension tests in VS Code with SQLTools and a driver installed, running real queries against a test database.
2. **M1, MCP server (done):** MCP server on the local socket, `list_connections` and `run_query`, the stdio pipe script, Copilot registration and the *Connect an Agent* command.
3. **M2, access control (done):** read and write grants with VS Code dialogs, connection fingerprints, *Manage Agent Access*, limits and the audit channel.
4. **M3, schema tools (done):** `list_tables`, `describe_table` and `sample_rows`, from the SQLTools explorer tree; extension tests against the test database.
5. **Public release (done):** 0.2.0 on the VS Code Marketplace, Open VSX and npm; the repository is public.
