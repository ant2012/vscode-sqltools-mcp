// Bundles the extension and the pipe script with esbuild.
// - packages/extension/dist/extension.js   the VS Code extension
// - packages/extension/dist/shim.js        the pipe script, shipped inside the extension (Copilot runs it)
// - packages/mcp-shim/bin/sqltools-mcp.js  the same script, published to npm as sqltools-mcp
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));
const version = (pkg) => JSON.parse(readFileSync(`${root}/packages/${pkg}/package.json`, 'utf8')).version;
const common = { bundle: true, platform: 'node', format: 'cjs', target: 'node22', logLevel: 'info', absWorkingDir: root };

await Promise.all([
  build({
    ...common,
    entryPoints: ['packages/extension/src/extension.ts'],
    outfile: 'packages/extension/dist/extension.js',
    external: ['vscode'],
    // Not minified, so error reports show real function names and lines.
    sourcemap: true,
  }),
  ...[
    ['packages/extension/dist/shim.js', version('extension')],
    ['packages/mcp-shim/bin/sqltools-mcp.js', version('mcp-shim')],
  ].map(([outfile, v]) =>
    build({
      ...common,
      entryPoints: ['packages/mcp-shim/src/cli.ts'],
      outfile,
      define: { SQLTOOLS_MCP_VERSION: JSON.stringify(v) },
    }),
  ),
]);
