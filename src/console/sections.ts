/** Section ids the console pages render. Each page takes its section's id from here,
 * links name a section by this type, and login recovery restores exactly these. */
import { CAPABILITY_SOURCES, type CapabilitySource } from "../auth/credential-policy";
import { UPSTREAMS, type UpstreamId } from "../plans/upstreams";

export const SECTION = {
  content: "content",
  // People
  peopleList: "people-list", personDetail: "person-detail", personStatus: "person-status", identity: "identity",
  assignedServices: "assigned-services", credits: "credits", xaiAccess: "xai-access", keys: "keys", keyDetail: "key-detail",
  addPerson: "add-person", addService: "add-service", giveAccess: "give-access", capabilities: "capabilities",
  // Credentials
  credentialsList: "credentials-list", credentialDetail: "credential-detail", issuanceDefaults: "issuance-defaults",
  connectionManagement: "connection-management", dailyUsage: "daily-usage", credentialKeys: "credential-keys", upstreamUsage: "upstream-usage",
  // Client configuration
  setupList: "setup-list", setupDetail: "setup-detail", syncConfiguration: "sync-configuration",
  // Requests and usage
  requestHistory: "request-history", requestDetail: "request-detail", usageFilter: "usage-filter", usageTrends: "usage-trends", usageDetails: "usage-details",
  // Personal keys
  memberKeyForm: "member-key-form", memberKeyInventory: "member-key-inventory"
} as const;

/** The add-credential choice for one provider. */
export function credentialSourceSection(source: CapabilitySource) {
  return `add-${source}` as const;
}
/** An upstream's heading in the route catalog. */
export function routeUpstreamAnchor(upstream: UpstreamId) {
  return `route-upstream-${upstream}` as const;
}

export type ConsoleSection = typeof SECTION[keyof typeof SECTION] | ReturnType<typeof credentialSourceSection> | ReturnType<typeof routeUpstreamAnchor>;

export const CONSOLE_SECTIONS: readonly ConsoleSection[] = [
  ...Object.values(SECTION),
  ...CAPABILITY_SOURCES.map(credentialSourceSection),
  ...(Object.keys(UPSTREAMS) as UpstreamId[]).map(routeUpstreamAnchor)
];
