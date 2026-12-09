/**
 * Shared types for Split-Tunnel Proxy Routing (Mihomo / Clash integration)
 * and full-signal consistency auditing.
 *
 * Pure types + constants — no browser APIs.
 */

import type { Location, LocationName, Timezone } from "@/shared/types/settings";

export type MihomoMode = "rule" | "global" | "direct";

export type NodeGeoSource = "manual" | "probed" | "inferred";

export type NodeGeoConfidence = "exact" | "city" | "country";

/**
 * Stored or resolved geographic identity for one specific proxy exit node.
 */
export interface NodeLocationEntry {
  nodeName: string;
  location: Location;
  timezone: Timezone;
  locationName: LocationName | null;
  source: NodeGeoSource;
  confidence: NodeGeoConfidence;
  /** Public exit IP observed when source === "probed". */
  exitIp?: string;
  /** ISO country code if known (e.g. "US", "JP", "HK"). */
  countryCode?: string;
  /** True when guessed only at country level for a multi-timezone country (e.g. US). */
  multiTimezoneCountry?: boolean;
  updatedAt: number;
}

/**
 * Persisted split-tunnel proxy routing configuration inside Settings.
 * Secrets stay strictly in extension storage and never reach page payloads.
 */
export interface ProxyRoutingSettings {
  /** Master switch for automatic Mihomo / Clash split-tunnel following. */
  enabled: boolean;
  /**
   * True once the user has configured Clash / Mihomo split-tunnel routing.
   * Lets the Main-screen toggle switch seamlessly between Manual Location (off)
   * and Auto-Follow Split-Tunnel (on) without reverting to single-exit VPN sync.
   */
  configured?: boolean;
  /** Mihomo / Clash External Controller base URL, e.g. "http://127.0.0.1:9097". */
  controllerUrl: string;
  /** Optional Bearer secret for the External Controller. */
  secret: string;
  /** Optional local Companion Bridge base URL, e.g. "http://127.0.0.1:19098". */
  bridgeUrl: string;
  /** Optional Bearer token for the Companion Bridge. */
  bridgeToken: string;
  /**
   * When true, tabs routed to DIRECT (or REJECT) automatically bypass spoofing
   * so domestic/local sites receive real timezone, location, language, and WebRTC.
   */
  bypassDirect: boolean;
  /**
   * When true, WebRTC content-script blocking is also skipped on bypassed/DIRECT
   * tabs so local video meetings and domestic sites work normally while proxied
   * tabs stay strictly protected.
   */
  bypassWebrtcOnDirect: boolean;
  /**
   * When true (default), speechSynthesis.getVoices() is filtered to match the
   * active spoofed Reported Language so native OS voice packs don't leak real locale.
   */
  filterSpeechVoices: boolean;
  /**
   * Per-node overrides (manual user picks or probed exit-IP results).
   * Keyed by exact Mihomo leaf node name.
   */
  nodeOverrides: Record<string, NodeLocationEntry>;
}

export const DEFAULT_PROXY_ROUTING_SETTINGS: ProxyRoutingSettings = {
  enabled: false,
  controllerUrl: "http://127.0.0.1:9097",
  secret: "",
  bridgeUrl: "http://127.0.0.1:19098",
  bridgeToken: "",
  bypassDirect: true,
  bypassWebrtcOnDirect: true,
  filterSpeechVoices: true,
  nodeOverrides: {},
};

/** Maximal number of stored node overrides to bound storage size. */
export const MAX_NODE_OVERRIDES = 200;

/** Snapshot of one proxy or proxy-group entry returned by Mihomo GET /proxies. */
export interface MihomoProxyInfo {
  name: string;
  type: string;
  now?: string;
  all?: string[];
  alive?: boolean;
}

/** One routing rule entry returned by Mihomo GET /rules. */
export interface MihomoRuleEntry {
  type: string;
  payload: string;
  proxy: string;
}

/** Compiled domain-centric rule-set for O(1)/O(labels) pre-navigation matching. */
export interface CompiledRuleSet {
  name: string;
  behavior: string;
  exactDomains: Set<string>;
  suffixDomains: Set<string>;
  keywords: string[];
  ruleCount: number;
}

/** Serializable transfer shape of CompiledRuleSet over HTTP / storage. */
export interface SerializedRuleSet {
  name: string;
  behavior: string;
  exactDomains: string[];
  suffixDomains: string[];
  keywords: string[];
  ruleCount: number;
}

/** Live connection route observed from Mihomo ws:///connections. */
export interface ObservedHostRoute {
  host: string;
  /** Final leaf node name (chains[0] in Mihomo), e.g. "DIRECT" or exit node name. */
  leafNode: string;
  /** Top-level matched policy group (chains[chains.length - 1]), if any. */
  proxyGroup: string;
  /** Matched Mihomo rule type, e.g. "RuleSet", "GeoIP", "Match". */
  rule: string;
  /** Matched Mihomo rule payload, e.g. "Google", "cn". */
  rulePayload: string;
  isDirect: boolean;
  isReject: boolean;
  /**
   * Snapshot of what `proxyGroup` resolved to when this connection was observed.
   * If the user later switches `proxyGroup` to another node, we dynamically remap
   * to the group's new leaf node without waiting for a stale connection to close.
   */
  groupLeafAtObservation: string;
  updatedAt: number;
}

/** Final per-host routing verdict produced by the split-tunnel engine. */
export interface ResolvedProxyRoute {
  matched: boolean;
  isDirect: boolean;
  isReject: boolean;
  leafNode: string;
  proxyGroup: string;
  rule: string;
  rulePayload: string;
  source: "observed" | "rule" | "global" | "direct-mode" | "lan" | "standby";
}

/** Dynamic route override returned to `resolveSiteSettings` for one URL. */
export interface DynamicSiteDecision {
  /** "bypass": disable spoofing for this tab (e.g. DIRECT). "override": apply this location. */
  action: "bypass" | "override";
  bypassWebrtc?: boolean;
  location?: Location;
  timezone?: Timezone;
  locationName?: LocationName | null;
  route: ResolvedProxyRoute;
  nodeGeo?: NodeLocationEntry | null;
}

/** Synchronous callback consumed by resolveSiteSettings and all background consumers. */
export type DynamicSiteResolver = (topLevelUrl: string) => DynamicSiteDecision | null;

/** Active policy group summary exposed to the popup UI. */
export interface ActiveProxyGroupSummary {
  group: string;
  type: string;
  selected: string;
  leafNode: string;
  isDirect: boolean;
  isReject: boolean;
  nodeGeo: NodeLocationEntry | null;
}

/** Overall status of the Mihomo controller + optional Companion Bridge. */
export interface ProxyRoutingStatus {
  enabled: boolean;
  connected: boolean;
  mihomoVersion: string | null;
  mode: MihomoMode | null;
  ruleCount: number;
  wsConnected: boolean;
  bridgeConnected: boolean;
  bridgeRuleSetCount: number;
  probeReady: boolean;
  probingNodes: string[];
  activeGroups: ActiveProxyGroupSummary[];
  /** Distinct active leaf exit nodes currently referenced by groups or observed traffic. */
  activeNodes: NodeLocationEntry[];
  lastSyncAt: number | null;
  lastError: string | null;
}

/** One consistency audit item for the active tab. */
export interface ConsistencyAuditItem {
  id:
    | "routing"
    | "exit_ip"
    | "timezone"
    | "locale"
    | "engine_cdp"
    | "speech_voices"
    | "webrtc";
  status: "ok" | "warn" | "info";
  title: string;
  detail: string;
  action?: "enable_match_locale" | "enable_debugger_mode" | "enable_webrtc" | "probe_node";
}

/** Full per-tab routing + consistency insight displayed in the popup. */
export interface TabRoutingInsight {
  tabUrl: string | null;
  host: string | null;
  proxyRoutingActive: boolean;
  route: ResolvedProxyRoute | null;
  nodeGeo: NodeLocationEntry | null;
  effectiveEnabled: boolean;
  effectiveTimezone: string | null;
  effectiveLocale: string | null;
  effectiveWebrtcBlocked: boolean;
  engineCdpActive: boolean;
  speechVoicesFiltered: boolean;
  auditItems: ConsistencyAuditItem[];
  warningCount: number;
}
