import * as path from 'node:path';
import type { InstanceInfo } from '@vscode-sqltools-mcp/mcp';

/**
 * Picks the VS Code window whose project folder contains `cwd`.
 * When project folders are nested, the deepest one wins.
 */
export function findInstance(cwd: string, instances: InstanceInfo[]): InstanceInfo | undefined {
  const target = path.resolve(cwd);
  let best: InstanceInfo | undefined;
  for (const instance of instances) {
    const root = path.resolve(instance.projectPath);
    const inside = target === root || target.startsWith(root + path.sep);
    if (inside && (!best || root.length > path.resolve(best.projectPath).length)) {
      best = instance;
    }
  }
  return best;
}
