# MCP for SQLTools

Lets AI agents (GitHub Copilot agent mode, Claude Code and any other MCP client) use the database connections you already have in [SQLTools](https://marketplace.visualstudio.com/items?itemName=mtxr.sqltools), and asks you in VS Code before they read or change anything.

- **Your connections, your drivers.** Queries go through SQLTools and the driver you already use, so every database SQLTools supports works. Agents never see passwords.
- **You approve access.** The first time an agent wants to read from or write to a connection, VS Code asks you. You decide whether that's for one query, for this session, or always.
- **Your data stays on your machine.** Agents see only the results you allow. There is no HTTP server and no open port: the extension talks to agents over a local socket that only your user can reach. The one thing sent out is an anonymous [error report](#error-reports) when the extension itself fails.

This is a community extension. It is not made by or affiliated with the SQLTools project.

## Requirements

- VS Code 1.150 or later
- [SQLTools](https://marketplace.visualstudio.com/items?itemName=mtxr.sqltools) and the SQLTools driver for your database, with at least one connection set up
- For agents outside VS Code (Claude Code and others): Node.js 22 or later, for `npx`

## Connect an agent

**Copilot agent mode** is connected automatically. Open the Chat view in agent mode and the *SQLTools* tools are there.

**Claude Code:** in your project's folder, run

```bash
claude mcp add sqltools -- npx -y sqltools-mcp@latest
```

**Other agents:** add a stdio MCP server that runs `npx -y sqltools-mcp@latest`, for example:

```json
{
  "mcpServers": {
    "sqltools": { "command": "npx", "args": ["-y", "sqltools-mcp@latest"] }
  }
}
```

Start the agent in a folder that is open in VS Code. The `sqltools-mcp` script finds the VS Code window that has that folder open and connects to it. VS Code must be running. *SQLTools MCP: Connect an Agent…* copies these settings for you.

## Tools

| Tool | What it does | Access |
|---|---|---|
| `list_connections` | Lists the SQLTools connections in this project, and the access agents have to each one | none |
| `list_tables` | Lists the tables and views of a connection | read |
| `describe_table` | Lists a table's columns: type, nullability, default, primary and foreign keys | read |
| `sample_rows` | Returns the first rows of a table (10 by default, at most 500) and its row count, if the driver gives it | read |
| `run_query` | Runs SQL and returns the rows of each statement (at most 500 each) | read, or write for anything that may change data |

The tools work with any SQLTools driver. The schema tools read what the SQLTools explorer shows for the connection.

## Access control

Access is granted per connection, separately for **read** and **write**. A write grant also allows reads. When an agent needs access it doesn't have yet, VS Code shows a dialog with the connection and the SQL (or what the tool does), and these choices:

- **Allow:** this call only
- **Allow for This Session:** until VS Code reloads or closes
- **Always Allow "*connection*":** remembered for this project
- **Always Allow All:** remembered for every connection the project has now. Connections added later ask again.
- **Deny** (also Esc)

When the SQL is too long for the dialog, it shows the start and the end, and **Show Full SQL** opens all of it before you answer.

Things to know:

- **A changed connection asks again.** Each grant is tied to the connection's settings. If you change the server, database, user or anything else, the grant no longer applies.
- **Grants stay out of your repository.** "Always" grants are kept in VS Code's storage for this project, not in the project folder.
- **Agents can't approve themselves.** The dialog is in VS Code, where the agent can't see or click it. There is no setting that skips it.
- **The read/write check reads the SQL text.** Anything it can't prove read-only needs write access. It can't see what functions do inside a database (for example `SELECT nextval(…)`). So give agents a database user with only the rights they need.
- **Not at the screen?** If VS Code isn't the focused app, a system notification tells you it is asking (macOS and Linux). An unanswered dialog denies the call after 5 minutes.
- **Revoke access** with *SQLTools MCP: Manage Agent Access…*.

## Commands

| Command | |
|---|---|
| *SQLTools MCP: Connect an Agent…* | Copies the setup for Claude Code or other agents |
| *SQLTools MCP: Manage Agent Access…* | Lists the grants and removes the ones you pick |
| *SQLTools MCP: Show Agent Activity* | Opens the log of every agent call, your answers and the outcome |
| *SQLTools MCP: List Connections Available to Agents* | Shows the SQLTools connections in this window |

## Limits

- At most 500 rows per statement and about 1 MB of results per call. Longer results are cut, with a note.
- A query that SQLTools hasn't answered in 60 seconds returns an error. SQLTools can't cancel it, so it may still finish; the error tells the agent to check before repeating a write.

## Error reports

When the extension or SQLTools fails unexpectedly, the extension sends an error report to the author's [Sentry](https://sentry.io) project, so problems get fixed even when nobody files an issue.

- **Sent:** the error type, its message with personal details removed, the stack trace, the tool that failed, the driver, and the versions of the extension, SQLTools, the driver, VS Code and the OS. Like any web service, Sentry sees the address the report comes from: it doesn't store it, but keeps the country and city it looks up from it.
- **Never sent:** SQL, query results, table names, connection settings, user names, passwords, file paths or IP addresses. Every value in the connection's settings is removed from the message, and so are quoted text, emails, URLs, addresses and paths.
- **Not reported:** expected outcomes, such as a denied dialog, an unknown table, a SQL error from the database, a password box you closed, or a query that timed out or was cancelled.
- At most 20 reports per VS Code session, each distinct error once.

Reports follow VS Code's telemetry setting: setting `telemetry.telemetryLevel` to `off` or `crash` turns them off. To turn off only this extension's reports, set `sqltoolsMcp.errorReports` to `false`.

## Feedback

Report problems and ideas on [GitHub](https://github.com/ant2012/vscode-sqltools-mcp/issues). How it works inside: [design](https://github.com/ant2012/vscode-sqltools-mcp/blob/main/docs/design.md).
