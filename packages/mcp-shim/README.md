# sqltools-mcp

Connects AI agents to the database connections in [SQLTools](https://marketplace.visualstudio.com/items?itemName=mtxr.sqltools), through the [MCP for SQLTools](https://marketplace.visualstudio.com/items?itemName=ant2012.vscode-sqltools-mcp) VS Code extension.

This package is a small stdio MCP server for agents such as Claude Code. It finds the running VS Code window that has the agent's working folder open, and passes MCP messages to the extension in that window. The extension runs the tools and asks you in VS Code before an agent reads or changes data.

## Use

Install the [MCP for SQLTools](https://marketplace.visualstudio.com/items?itemName=ant2012.vscode-sqltools-mcp) extension, then in your project's folder:

```bash
claude mcp add sqltools -- npx -y sqltools-mcp@latest
```

For other agents, add a stdio MCP server with the command `npx -y sqltools-mcp@latest`.

Requires Node.js 22 or later, and VS Code running with the project open. If no window has the folder open, the tools return an error that says so.

## Environment

- `SQLTOOLS_MCP_SOCKET`: connect to this socket and skip the window lookup
- `SQLTOOLS_MCP_HOME`: where VS Code windows register (default `~/.vscode-sqltools-mcp`)

License: MIT. Source: [github.com/ant2012/vscode-sqltools-mcp](https://github.com/ant2012/vscode-sqltools-mcp).
