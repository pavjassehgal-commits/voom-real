/** The table or column does not exist yet (a migration not applied), as opposed to a read that failed. */
export function isMissingRelationError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "42P01" || code === "PGRST205";
}
