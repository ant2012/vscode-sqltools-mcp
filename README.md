# MCP for SQLTools

A VS Code extension that gives Claude Code, Copilot agent mode and other AI agents controlled access to the connections you already have in [SQLTools](https://marketplace.visualstudio.com/items?itemName=mtxr.sqltools). It runs an MCP server inside VS Code and sends every query through SQLTools and its drivers, so any database SQLTools supports works, and agents never see passwords.

Install it from the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=ant2012.vscode-sqltools-mcp) or [Open VSX](https://open-vsx.org/extension/ant2012/vscode-sqltools-mcp). How to use it: [extension README](packages/extension/README.md). How it works: [design](docs/design.md).

## Repository layout

| Path | What it is |
|---|---|
| `packages/extension` | The VS Code extension, published as `ant2012.vscode-sqltools-mcp` |
| `packages/mcp` | Shared code: tool names, pipe protocol, read-only SQL check |
| `packages/mcp-shim` | stdio pipe script, published to npm as `sqltools-mcp` (bundled into `bin/`) |
| `scripts/bundle.mjs` | esbuild bundles: the extension, and the pipe script for the extension and for npm |
| `dev/` | Test MySQL and PostgreSQL in Docker |

## Development

Requires Node.js 22 or later.

```bash
npm ci                    # install
npm run build             # compile all packages and bundle the extension
npm run lint
npm test                  # unit tests
npm run test:extension    # extension tests in a real VS Code with SQLTools installed
npm run db:up             # start the test MySQL and PostgreSQL (Docker)
DB_TESTS=1 npm run test:extension   # also run queries through SQLTools against it
npm run package           # build a .vsix into dist/
```

To try the extension, install SQLTools, open this folder in VS Code and press F5. In the window that opens, open a project with SQLTools connections and run *SQLTools MCP: Connect an Agent…* for the agent setup. Until `sqltools-mcp` is on npm, pick the option that uses the script bundled in the extension.

## License

MIT
