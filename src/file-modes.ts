export const OWNER_ONLY_UMASK = 0o077;

export function restrictFileModes(): void {
  process.umask(OWNER_ONLY_UMASK);
}
