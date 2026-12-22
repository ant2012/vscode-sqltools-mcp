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
- **Every release comes from `main`**, fixes included. Older versions get no separate fixes, and the release workflow refuses a tag that isn't on `main`.

### Protection

GitHub rulesets (repository Settings → Rules) enforce this, for the owner too:

- **Protect main:** changes only through a squash-merged pull request whose Ubuntu, Windows and VS Code checks pass; no deletion or force-push. CI has no macOS job: GitHub often has no free macOS machine, and the unit tests run on the owner's Mac anyway.
- **Keep release tags:** a `v*` tag can't be moved or deleted.
- **Only admins create release tags.**

The required checks are listed by job name, so renaming a job in `ci.yml` means updating the *Protect main* ruleset.

## Versions

- [Semantic versioning](https://semver.org). The extension and the `sqltools-mcp` shim share one version number and are released together.
- VS Code's pre-release convention: an **even minor** (`0.2.x`, `0.4.x`) is a stable release, and an **odd minor** (`0.3.x`, `0.5.x`) is a pre-release, published with `--pre-release`. Users who opt into pre-releases in the Marketplace get the odd versions.

## Releasing

1. Make sure `main` is green.
2. Bump both versions with `npm version <version> --no-git-tag-version -w vscode-sqltools-mcp -w sqltools-mcp`, turn the changelog's "Unreleased" heading into `## <version>`, and merge that through a pull request.
3. Tag the merge commit on `main` with `v<version>`, for example `v0.4.0`, and push the tag. A pushed tag can't be moved, so check that `main` is the commit you want:

   ```bash
   git switch main && git pull && git tag v0.4.0 && git push origin v0.4.0
   ```

4. The tag triggers the release workflow, which:
   - checks that the tag is on `main` and matches both package versions and a changelog section
   - builds and tests everything again
   - publishes the extension to the **VS Code Marketplace** (`vsce publish`) and to **Open VSX** (`ovsx publish`), adding `--pre-release` for odd minors
   - publishes the shim to **npm** as `sqltools-mcp`
   - creates a **GitHub Release** with the `.vsix` attached and the changelog entry as notes

If a step fails, re-run the workflow: it skips the registries that already have the version.

The workflow is `.github/workflows/release.yml`. It needs no secrets: every registry accepts the workflow's GitHub OIDC token.

- **VS Code Marketplace:** trusted publishing, no token. The `ant2012` publisher has a policy (Manage → Trusted Publishing) for the repository `ant2012/vscode-sqltools-mcp` and the workflow `release.yml`.
- **Open VSX:** trusted publishing, no token. The extension `ant2012.vscode-sqltools-mcp` has a trusted publisher (Settings → Trusted Publishers) for the repository `ant2012/vscode-sqltools-mcp` and the workflow `release.yml`.
- **npm:** trusted publishing, no token. The `sqltools-mcp` package has a trusted publisher (package Settings → Trusted Publisher) for the repository `ant2012/vscode-sqltools-mcp` and the workflow `release.yml`, allowed to `npm publish`.
