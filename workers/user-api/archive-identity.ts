/** Provider namespaces used by the canonical archive player registry.
 * Generic IDs are legacy; new ATP and WTA IDs are tour-scoped.
 */
export const ARCHIVE_IDENTITY_PROVIDER_SCOPES = [
  "predyktor_archive",
  "predyktor_archive:atp",
  "predyktor_archive:wta",
] as const;
