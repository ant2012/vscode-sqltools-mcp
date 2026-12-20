import * as path from 'node:path';
import type { InstanceInfo } from '@vscode-sqltools-mcp/mcp';

/**
 * Picks the VS Code window that has a folder containing `cwd`.
 * A window can have several folders (a multi-root workspace); any of them can match.
 * When matching folders are nested, the window with the deepest one wins.
 */
export function findInstance(cwd: string, instances: InstanceInfo[]): InstanceInfo | undefined {
  const target = path.resolve(cwd);
  let best: InstanceInfo | undefined;
  let bestDepth = -1;
  for (const instance of instances) {
    for (const folder of instance.folders) {
      const root = path.resolve(folder);
      const inside = target === root || target.startsWith(root + path.sep);
      if (inside && root.length > bestDepth) {
        best = instance;
        bestDepth = root.length;
      }
    }
  }
  return best;
}
