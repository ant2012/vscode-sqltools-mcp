# Changelog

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
