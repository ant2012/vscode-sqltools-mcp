# Changelog

## Unreleased

- *Manage Agent Access* says so when nothing was revoked, instead of closing silently, and explains that ticked grants are the ones removed.

## 0.4.1

- Security: SQL that databases read differently, such as `SELECT 1 # 1; DELETE FROM t`, could pass as read-only and run a write with only read access. It now needs write access.
- Agents outside VS Code now find the window on Windows, where the drive letter's case differed, and in folders opened through a symlink.
- A write no longer runs after the agent was told it timed out while the password box was open. Typing a password doesn't count toward the 60 seconds.
- Cancelling a call in the agent, or closing the agent, now stops it: its dialog no longer allows anything.
- The access dialog says how much of a long query it leaves out, and *Show Full SQL* opens all of it.
- *Always Allow All* no longer covers a connection added while the dialog was open, or brings back a grant revoked at that moment.
- `describe_table` and `sample_rows` no longer say a table doesn't exist when the database has too many tables to list.
- Closing the password box no longer sends an error report.
- When a query times out, the agent is told that it may still finish, and to check a write before repeating it. The activity log records how it ended.
- Tables with the same schema and name in different databases get names that tell them apart.
- `sample_rows` returns `null` for the total row count when the driver doesn't give one, instead of the size of the sample.
- The result size limit also covers long queries, messages, column lists and errors.

## 0.4.0

- Error reports: when the extension or SQLTools fails unexpectedly, an anonymous report goes to the author's Sentry project. It never holds SQL, results or connection details. It follows VS Code's telemetry setting, and `sqltoolsMcp.errorReports` turns it off.

## 0.2.1

- Releases are published to npm with trusted publishing instead of a token. The extension itself is unchanged.

## 0.2.0

First public release.

- MCP server inside VS Code, on a local socket (a named pipe on Windows). No HTTP server.
- Tools: `list_connections`, `list_tables`, `describe_table`, `sample_rows` and `run_query`, running through SQLTools and its drivers.
- Copilot agent mode is connected automatically. Other agents connect with `npx -y sqltools-mcp@latest`.
- Read and write access per connection, approved in a VS Code dialog: Allow, Allow for This Session, Always Allow "*connection*", Always Allow All, Deny. A connection whose settings change asks again.
- Commands: Connect an Agent, Manage Agent Access, Show Agent Activity, List Connections Available to Agents.
- Limits: 500 rows per statement, about 1 MB per result, 60 seconds per query.
