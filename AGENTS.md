# vscode-sqltools-mcp

## What this project is
An open-source VS Code extension that gives AI agents (Claude Code, Copilot agent mode, others) controlled access to the database connections configured in the SQLTools extension (`mtxr.sqltools`), through an MCP server. Design: `docs/design.md`.

## Decisions made so far
- **SQLTools does the database work.** Connections, drivers and passwords stay in SQLTools. The extension talks to the SQLTools language server through the `client` that SQLTools' `activate()` returns (see `packages/extension/src/sqltools.ts` and design §3). No drivers of our own, no database UI.
- **Name:** Marketplace display name "MCP for SQLTools", extension ID `ant2012.vscode-sqltools-mcp`, npm shim `sqltools-mcp`, settings and commands under `sqltoolsMcp.*`. Don't brand it as an official SQLTools product, and don't start names with "VS" or "Visual Studio" (Microsoft trademark guidelines).
- **Agent access** is granted per connection, separately for read and write, only through VS Code dialogs (never MCP elicitation, since the agent could reach the socket directly and skip anything outside the extension). Grants carry a fingerprint of the connection's settings: a changed or new connection asks again. Dialog buttons: Deny, Allow, Allow for This Session, Always Allow "<connection>", Always Allow All (grants the connections that exist then; later ones ask). No setting bypasses the ask. "Always" grants are stored in workspace storage (`storageUri`), never in the project folder. Details: `docs/design.md` §6 and `docs/socket-flow.md`.
- **No HTTP server.** The extension is the MCP server on a local socket (named pipe on Windows); `sqltools-mcp` only pipes stdio to it.
- **Pull requests** are squash-merged only, and merged branches are deleted automatically (repo settings). Rulesets protect `main` and `v*` tags, and releases come only from tags on `main`. See `docs/releasing.md`.
- **Repo:** github.com/ant2012/vscode-sqltools-mcp, public. License: MIT.

## Structure
A TypeScript monorepo (npm workspaces, TypeScript 6.0, esbuild, ESLint, Vitest). Commands: `npm run build`, `npm run lint`, `npm test`, `npm run test:extension` (loads the extension in a real VS Code with SQLTools and its PostgreSQL driver installed from the Marketplace; with `DB_TESTS=1` it also runs queries and the schema tools through SQLTools against the test database), `npm run package` (.vsix into `dist/`). CI: `.github/workflows/ci.yml`. Each package keeps code in `src/` and tests in `test/` (never mixed): Vitest unit tests in `test/**/*.test.ts`, and the extension's in-VS Code tests in `packages/extension/test/vscode/`.
- `packages/extension`: the VS Code extension (MCP server on a local socket, access control, SQLTools bridge)
- `packages/mcp`: tool names, pipe protocol, read-only SQL check, connection fingerprints; no VS Code dependency
- `packages/mcp-shim`: stdio pipe script published to npm as `sqltools-mcp`; agents run it with `npx -y sqltools-mcp@latest`, and it pipes MCP messages to the socket of the matching VS Code window. `scripts/bundle.mjs` bundles it twice: `packages/mcp-shim/bin/` for npm and `packages/extension/dist/shim.js`, which Copilot runs.
- `SQLTOOLS_MCP_HOME` moves `~/.vscode-sqltools-mcp` (the extension tests use a temporary folder); `SQLTOOLS_MCP_SOCKET` makes the script skip the window lookup.

## Local test database
`dev/docker-compose.yml` runs PostgreSQL 17 on 127.0.0.1:55432 (database `shop`, user and password `dev`) with sample "shop" data; details in `dev/README.md`. `npm run db:up` starts it. The fixture connection "Dev PostgreSQL" in `packages/extension/test/vscode/fixture/.vscode/settings.json` points at it. The extension depends on no particular database or driver, and user-facing docs name none: tests use one light database only. In non-login shells the docker CLI is at `~/.docker/bin/docker`.

## Working with the owner
- Keep answers short. Say yes or no when that's enough, without long explanations.
- Install every tool through Homebrew (see the global `~/AGENTS.md`).
