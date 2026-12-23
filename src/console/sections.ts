/** Section ids the console pages render. Each page takes its section's id from here,
 * links name a section by this type, and login recovery restores exactly these. */
import { CAPABILITY_SOURCES, type CapabilitySource } from "../auth/credential-policy";

export const SECTION = {
  content: "content",
  // People
  peopleList: "people-list", personDetail: "person-detail", personStatus: "person-status", keyDetail: "key-detail",
  addPerson: "add-person", addService: "add-service", giveAccess: "give-access",
  // Credentials
  credentialsList: "credentials-list", credentialDetail: "credential-detail", issuanceDefaults: "issuance-defaults",
  connectionManagement: "connection-management", credentialKeys: "credential-keys",
  // Client configuration
  syncConfiguration: "sync-configuration",
  // Operation catalog
  operationDetail: "operation-detail",
  // Requests and usage
  inboxRequests: "inbox-requests",
  requestHistory: "request-history", requestDetail: "request-detail", usageFilter: "usage-filter", usageTrends: "usage-trends", usageDetails: "usage-details", timelineDetail: "timeline-detail",
  // Personal keys
  memberKeyForm: "member-key-form", memberKeyInventory: "member-key-inventory"
} as const;

/** The add-credential choice for one provider. */
export function credentialSourceSection(source: CapabilitySource) {
  return `add-${source}` as const;
}

export type ConsoleSection = typeof SECTION[keyof typeof SECTION] | ReturnType<typeof credentialSourceSection>;

export const CONSOLE_SECTIONS: readonly ConsoleSection[] = [
  ...Object.values(SECTION),
  ...CAPABILITY_SOURCES.map(credentialSourceSection)
];
