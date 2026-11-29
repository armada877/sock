import { realpathSync } from "node:fs";
import { basename, dirname, join, sep } from "node:path";

export const resolveReal = (path: string): string => {
  const missing: string[] = [];
  let head = path;
  for (;;) {
    try {
      return join(realpathSync(head), ...missing.reverse());
    } catch {
      const parent = dirname(head);
      if (parent === head) return path;
      missing.push(basename(head));
      head = parent;
    }
  }
};

export const insideScope = (path: string, scope: string[]): boolean => {
  const real = resolveReal(path);
  return scope.some((root) => {
    const base = resolveReal(root);
    return real === base || real.startsWith(base.endsWith(sep) ? base : base + sep);
  });
};
