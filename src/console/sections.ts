/** Section ids the console pages render. Each page takes its section's id from here,
 * links name a section by this type, and login recovery restores exactly these. */

export const SECTION = {
  content: "content",
  // People
  peopleList: "people-list", personDetail: "person-detail", keyDetail: "key-detail",
  addPerson: "add-person", addService: "add-service", giveAccess: "give-access",
  // Credentials
  credentialsList: "credentials-list", credentialDetail: "credential-detail", issuanceDefaults: "issuance-defaults",
  credentialKeys: "credential-keys",
  // Client configuration
  syncConfiguration: "sync-configuration",
  // Requests and usage
  inboxRequests: "inbox-requests",
  requestHistory: "request-history", requestFilters: "request-filters", usageTrends: "usage-trends", timelineDetail: "timeline-detail",
  // Personal keys
  memberKeyForm: "member-key-form", memberKeyCreate: "create-key"
} as const;

export type ConsoleSection = typeof SECTION[keyof typeof SECTION];

export const CONSOLE_SECTIONS: readonly ConsoleSection[] = Object.values(SECTION);
