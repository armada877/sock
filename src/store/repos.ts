import type { DatabaseSync } from "node:sqlite";

export type RepoStore = {
  setRoot(repoId: string, root: string): void;
  rootOf(repoId: string): string | undefined;
};

export function createRepoStore(db: DatabaseSync): RepoStore {
  const upsert = db.prepare(
    "INSERT INTO repos (repo_id, root) VALUES (?, ?) ON CONFLICT (repo_id) DO UPDATE SET root = excluded.root",
  );
  const select = db.prepare("SELECT root FROM repos WHERE repo_id = ?");
  return {
    setRoot(repoId, root) {
      upsert.run(repoId, root);
    },
    rootOf: (repoId) => (select.get(repoId) as { root: string } | undefined)?.root,
  };
}
