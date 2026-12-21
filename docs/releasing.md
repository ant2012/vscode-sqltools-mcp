# Branching and releases

## Branches

```mermaid
gitGraph
  commit id: "v0.2.0" tag: "v0.2.0"
  branch feature/mcp-server
  commit
  commit
  checkout main
  merge feature/mcp-server
  branch feature/write-prompts
  commit
  checkout main
  merge feature/write-prompts
  commit id: "v0.3.0" tag: "v0.3.0"
```

- **`main`** is the only long-lived branch. It must always build and pass CI.
- **Feature branches** (`feature/<topic>`, `fix/<topic>`) are short-lived. Each one is merged into `main` through a pull request once CI passes. Pull requests are **squash-merged** (one commit per PR, titled after the PR), and GitHub deletes the branch automatically after the merge. The repository allows only squash merges.
- There are no `dev` or `release` branches.
- **Hotfix for an older version:** only when an older release needs a fix that can't wait for the next release from `main`. Cut `release/<major>.<minor>` from that version's tag, fix it there, tag a patch release, and cherry-pick the fix to `main`.

## Versions

- [Semantic versioning](https://semver.org). The extension and the `sqltools-mcp` shim share one version number and are released together.
- VS Code's pre-release convention: an **even minor** (`0.2.x`, `0.4.x`) is a stable release, and an **odd minor** (`0.3.x`, `0.5.x`) is a pre-release, published with `--pre-release`. Users who opt into pre-releases in the Marketplace get the odd versions.

## Releasing

1. Make sure `main` is green.
2. Bump the version in `packages/extension/package.json` and `packages/mcp-shim/package.json`, update the changelog, and merge that through a pull request.
3. Tag the merge commit on `main` with `v<version>`, for example `v0.4.0`, and push the tag.
4. The tag triggers the release workflow, which:
   - builds and tests everything again
   - publishes the extension to the **VS Code Marketplace** (`vsce publish`) and to **Open VSX** (`ovsx publish`), adding `--pre-release` for odd minors
   - publishes the shim to **npm** as `sqltools-mcp`
   - creates a **GitHub Release** with the `.vsix` attached and the changelog entry as notes

The workflow is `.github/workflows/release.yml`. How it authenticates:

- **VS Code Marketplace:** trusted publishing, no token. The `ant2012` publisher has a policy (Manage → Trusted Publishing) for the repository `ant2012/vscode-sqltools-mcp` and the workflow `release.yml`.
- **Open VSX:** the repository secret `OVSX_PAT` (an Open VSX access token for the `ant2012` namespace). Open VSX trusted publishing needs an extension that already has a published version and a verified namespace. Once both hold, register a trusted publisher for `ant2012.vscode-sqltools-mcp` (Settings → Trusted Publishers, workflow `release.yml`) and delete the secret; `ovsx` then uses the workflow's OIDC token.
- **npm:** trusted publishing, no token. The `sqltools-mcp` package has a trusted publisher (package Settings → Trusted Publisher) for the repository `ant2012/vscode-sqltools-mcp` and the workflow `release.yml`, allowed to `npm publish`.
