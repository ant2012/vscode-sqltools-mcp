# vscode-sqltools-mcp

## What this project is
An open-source VS Code extension that gives AI agents (Claude Code, Copilot agent mode, others) controlled access to the database connections configured in the SQLTools extension (`mtxr.sqltools`), through an MCP server. Design: `docs/design.md`.

It grew out of `vscode-datasources` (github.com/ant2012/vscode-datasources), which built its own database UI and drivers. This project drops both and relies on SQLTools instead.

## Decisions made so far
- **SQLTools does the database work.** Connections, drivers and passwords stay in SQLTools. The extension talks to the SQLTools language server through the `client` that SQLTools' `activate()` returns (see `packages/extension/src/sqltools.ts` and design §3). No drivers of our own, no database UI.
- **Name:** Marketplace display name "MCP for SQLTools", extension ID `ant2012.vscode-sqltools-mcp`, npm shim `sqltools-mcp`, settings and commands under `sqltoolsMcp.*`. Don't brand it as an official SQLTools product, and don't start names with "VS" or "Visual Studio" (Microsoft trademark guidelines).
- **Agent access** is requested in the agent session through MCP elicitation the first time a connection is used, and asked again when a query isn't provably read-only. Grants are stored in workspace storage (`storageUri`), never in the project folder.
- **Pull requests** are squash-merged only, and merged branches are deleted automatically (repo settings). See `docs/releasing.md`.
- **Repo:** github.com/ant2012/vscode-sqltools-mcp, private for now and to be made public at release. License: MIT.

## Structure
A TypeScript monorepo (npm workspaces, TypeScript 6.0, esbuild, ESLint, Vitest). Commands: `npm run build`, `npm run lint`, `npm test`, `npm run test:extension` (loads the extension in a real VS Code with SQLTools installed from the Marketplace), `npm run package` (.vsix into `dist/`). CI: `.github/workflows/ci.yml`. Each package keeps code in `src/` and tests in `test/` (never mixed): Vitest unit tests in `test/**/*.test.ts`, and the extension's in-VS Code tests in `packages/extension/test/vscode/`.
- `packages/extension`: the VS Code extension (SQLTools bridge, MCP server hosting, access control)
- `packages/mcp`: tool names, shim protocol, read-only SQL check; no VS Code dependency
- `packages/mcp-shim`: stdio shim published to npm as `sqltools-mcp`; agents run it with `npx -y sqltools-mcp@latest`, and it forwards requests to the running extension

## Working with the owner
- Keep answers short. Say yes or no when that's enough, without long explanations.
- Install every tool through Homebrew (see the global `~/AGENTS.md`).
