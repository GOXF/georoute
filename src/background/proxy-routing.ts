/**
 * Background Split-Tunnel Proxy Routing Engine (Mihomo / Clash integration).
 *
 * Connects to Mihomo / Clash External Controller (REST + ws:///connections)
 * and the optional local Companion Bridge (exact rulesets + single-node exit-IP
 * probing), providing a fast, synchronous `DynamicSiteResolver` shared by every
 * spoofing surface (page payload, Chromium CDP, Accept-Language DNR, workers,
 * badge, and popup).
 *
 * Security invariant: controller secrets and bridge tokens stay strictly in
 * extension storage / background memory and never cross into page payloads.
 */

import type { LocationName, Settings } from "@/shared/types/settings";
import { DEFAULT_ACCURACY_M, getProxyRouting } from "@/shared/types/settings";
import type {
  ActiveProxyGroupSummary,
  CompiledRuleSet,
  DynamicSiteDecision,
  DynamicSiteResolver,
  MihomoMode,
  MihomoProxyInfo,
  MihomoRuleEntry,
  NodeLocationEntry,
  ObservedHostRoute,
  ProxyRoutingSettings,
  ProxyRoutingStatus,
  ResolvedProxyRoute,
  SerializedRuleSet,
  TabRoutingInsight,
} from "@/shared/proxy-routing/types";
import {
  compileSerializedRuleSet,
  hostFromUrl,
  isDirectTarget,
  isProxyGroupType,
  isRejectTarget,
  normalizeRouteHost,
  resolveLeafProxy,
  resolveRouteForHost,
} from "@/shared/proxy-routing/rule-matcher";
import {
  computeTimezoneFromIana,
  countryCodeToTimezoneMultiFlag,
  inferNodeLocation,
} from "@/shared/proxy-routing/node-geo";
import { auditTabConsistency } from "@/shared/proxy-routing/consistency";
import { resolvePageLocale } from "@/shared/locale/resolver";
import { resolveSiteSettings } from "@/shared/utils/site-locations";
import { isValidIANATimezone } from "@/shared/utils/type-guards";
import { createLogger } from "@/shared/utils/debug-logger";
import { currentSiteGroups } from "./site-groups-store";
import { isRestrictedUrl } from "./restricted-url";
import { sessionGet, sessionSet } from "./session-cache";
import { getTimezoneForCoordinates } from "./timezone";

const logger = createLogger("BG");

/** Periodic alarm name for keeping split-tunnel state fresh across MV3 SW sleeps. */
export const PROXY_ROUTING_SYNC_ALARM = "proxy-routing-sync";

const PROBED_CACHE_STORAGE_KEY = "proxyNodeGeoCache";
const PROBED_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const SESSION_SNAPSHOT_KEY = "proxyRoutingSnapshot";
const SESSION_OBSERVED_KEY = "proxyRoutingObserved";

const MAX_OBSERVED_HOSTS = 2000;
const CONTROLLER_TIMEOUT_MS = 4000;
const BRIDGE_TIMEOUT_MS = 8000;
const PROBE_TIMEOUT_MS = 22000;
const MIN_LIGHT_POLL_MS = 3000;
const PROBE_FAIL_COOLDOWN_MS = 2 * 60 * 1000;

/**
 * Sentinel route used when Split-Tunnel auto-follow is enabled while the proxy
 * client (Clash Verge / Mihomo) is closed or restarting. Causes GeoRoute to
 * enter calm auto-standby (bypassing spoofing & preserving real local signals)
 * instead of leaking a stale overseas city or throwing errors.
 */
const PROXY_OFFLINE_ROUTE: ResolvedProxyRoute = {
  matched: true,
  isDirect: true,
  isReject: false,
  leafNode: "DIRECT",
  proxyGroup: "Proxy Offline",
  rule: "Standby",
  rulePayload: "Proxy not running",
  source: "standby",
};

interface ProbedCacheStore {
  [nodeName: string]: NodeLocationEntry;
}

interface SessionSnapshot {
  mihomoVersion: string | null;
  mode: MihomoMode;
  proxies: Record<string, MihomoProxyInfo>;
  rules: MihomoRuleEntry[];
  ruleSets: SerializedRuleSet[];
  bridgeConnected: boolean;
  probeReady: boolean;
  lastSyncAt: number;
}

// ── Module-level runtime state ───────────────────────────────────────────────

let connected = false;
let mihomoVersion: string | null = null;
let mode: MihomoMode = "rule";
let proxies: Record<string, MihomoProxyInfo> = {};
let rules: MihomoRuleEntry[] = [];
let ruleSets = new Map<string, CompiledRuleSet>();
let observedRoutes = new Map<string, ObservedHostRoute>();
let probedGeoCache = new Map<string, NodeLocationEntry>();
let probedCacheLoaded = false;
let sessionHydrated = false;
let bridgeConnected = false;
let probeReady = false;
let lastSyncAt: number | null = null;
let lastLightPollAt = 0;
let lastError: string | null = null;
let lastTopologySignature = "";
let lastRulesSignature = "";

const probingNodes = new Set<string>();
const queuedProbeNodes = new Set<string>();
const probeFailureCooldown = new Map<string, number>();
let probeQueue: Promise<void> = Promise.resolve();

let ws: WebSocket | null = null;
let wsTargetUrl = "";
let wsConnected = false;
let wsReconnectTimer: ReturnType<typeof setTimeout> | null = null;
let wsReconnectAttempt = 0;
let persistObservedTimer: ReturnType<typeof setTimeout> | null = null;
let pendingChangedHosts = new Set<string>();
let changedHostsTimer: ReturnType<typeof setTimeout> | null = null;

/** Callback wired by background/index.ts to refresh tabs, CDP, Accept-Language, and badges. */
let onRoutingChangedCallback: ((affectedHosts?: Set<string>) => Promise<void>) | null = null;

/** Active settings snapshot used by WS handlers to avoid re-reading storage per frame. */
let activeSettingsRef: Settings | null = null;

export function setProxyRoutingChangeHandler(
  handler: (affectedHosts?: Set<string>) => Promise<void>
): void {
  onRoutingChangedCallback = handler;
}

// ── Fetch helpers ────────────────────────────────────────────────────────────

function authHeaders(token: string): Record<string, string> {
  const trimmed = token.trim();
  return trimmed ? { Authorization: `Bearer ${trimmed}` } : {};
}

async function fetchJson<T>(
  url: string,
  token: string,
  timeoutMs: number,
  init: RequestInit = {}
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      ...init,
      signal: controller.signal,
      cache: "no-store",
      credentials: "omit",
      headers: {
        ...authHeaders(token),
        ...(init.headers as Record<string, string> | undefined),
      },
    });
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}`);
    }
    return (await resp.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

// ── Cache hydration & persistence ────────────────────────────────────────────

async function ensureProbedCacheLoaded(): Promise<void> {
  if (probedCacheLoaded) return;
  probedCacheLoaded = true;
  try {
    const raw = (await browser.storage.local.get(PROBED_CACHE_STORAGE_KEY))[
      PROBED_CACHE_STORAGE_KEY
    ] as ProbedCacheStore | undefined;
    if (!raw || typeof raw !== "object") return;
    const now = Date.now();
    for (const [nodeName, entry] of Object.entries(raw)) {
      if (
        entry &&
        typeof entry === "object" &&
        entry.location &&
        entry.timezone &&
        isValidIANATimezone(entry.timezone.identifier) &&
        now - (entry.updatedAt ?? 0) <= PROBED_CACHE_TTL_MS
      ) {
        probedGeoCache.set(nodeName, entry);
      }
    }
  } catch (error) {
    logger.debug("[proxy-routing] Failed to hydrate probed geo cache:", error);
  }
}

async function persistProbedGeoEntry(entry: NodeLocationEntry): Promise<void> {
  probedGeoCache.set(entry.nodeName, entry);
  try {
    const existing = (await browser.storage.local.get(PROBED_CACHE_STORAGE_KEY))[
      PROBED_CACHE_STORAGE_KEY
    ] as ProbedCacheStore | undefined;
    const store: ProbedCacheStore = existing && typeof existing === "object" ? { ...existing } : {};
    store[entry.nodeName] = entry;
    await browser.storage.local.set({ [PROBED_CACHE_STORAGE_KEY]: store });
  } catch (error) {
    logger.warn("[proxy-routing] Failed to persist probed geo entry:", error);
  }
}

async function ensureSessionHydrated(): Promise<void> {
  if (sessionHydrated) return;
  sessionHydrated = true;
  try {
    const snap = await sessionGet<SessionSnapshot>(SESSION_SNAPSHOT_KEY);
    if (snap && typeof snap === "object" && snap.proxies && Array.isArray(snap.rules)) {
      mihomoVersion = snap.mihomoVersion ?? null;
      mode = snap.mode ?? "rule";
      proxies = snap.proxies;
      rules = snap.rules;
      bridgeConnected = snap.bridgeConnected === true;
      probeReady = snap.probeReady === true;
      lastSyncAt = snap.lastSyncAt ?? null;
      connected = true;
      if (Array.isArray(snap.ruleSets)) {
        const next = new Map<string, CompiledRuleSet>();
        for (const rs of snap.ruleSets) {
          next.set(rs.name, compileSerializedRuleSet(rs));
        }
        ruleSets = next;
      }
      lastTopologySignature = computeTopologySignature(mode, proxies);
    }

    const obs = await sessionGet<ObservedHostRoute[]>(SESSION_OBSERVED_KEY);
    if (Array.isArray(obs)) {
      const next = new Map<string, ObservedHostRoute>();
      for (const item of obs) {
        if (item?.host) next.set(item.host, item);
      }
      observedRoutes = next;
    }
  } catch (error) {
    logger.debug("[proxy-routing] Failed to hydrate session snapshot:", error);
  }
}

function serializeRuleSets(): SerializedRuleSet[] {
  const out: SerializedRuleSet[] = [];
  for (const rs of ruleSets.values()) {
    out.push({
      name: rs.name,
      behavior: rs.behavior,
      exactDomains: [...rs.exactDomains],
      suffixDomains: [...rs.suffixDomains],
      keywords: [...rs.keywords],
      ruleCount: rs.ruleCount,
    });
  }
  return out;
}

async function persistSessionSnapshot(): Promise<void> {
  try {
    // Only persist compact rule-sets (< 1.5MB serialized) to stay well inside session storage limits.
    const serializedSets = serializeRuleSets();
    const totalEntries = serializedSets.reduce(
      (acc, r) => acc + r.exactDomains.length + r.suffixDomains.length + r.keywords.length,
      0
    );
    const snapshot: SessionSnapshot = {
      mihomoVersion,
      mode,
      proxies,
      rules,
      ruleSets: totalEntries <= 25000 ? serializedSets : [],
      bridgeConnected,
      probeReady,
      lastSyncAt: lastSyncAt ?? Date.now(),
    };
    await sessionSet(SESSION_SNAPSHOT_KEY, snapshot);
  } catch (error) {
    logger.debug("[proxy-routing] Failed to persist session snapshot:", error);
  }
}

function schedulePersistObservedRoutes(): void {
  if (persistObservedTimer !== null) return;
  persistObservedTimer = setTimeout(() => {
    persistObservedTimer = null;
    const recent = [...observedRoutes.values()].slice(-400);
    void sessionSet(SESSION_OBSERVED_KEY, recent).catch(() => undefined);
  }, 3000);
}

/**
 * Hydrate caches before a synchronous resolution runs (safe & cheap to call from
 * startup and settings updates). Never throws.
 */
export async function ensureProxyRoutingHydrated(settings?: Settings): Promise<void> {
  if (settings) activeSettingsRef = settings;
  await Promise.all([ensureProbedCacheLoaded(), ensureSessionHydrated()]);
}

// ── Topology & Node Geo resolution ───────────────────────────────────────────

function computeTopologySignature(
  currentMode: MihomoMode,
  currentProxies: Readonly<Record<string, MihomoProxyInfo>>
): string {
  const parts: string[] = [currentMode];
  const groupNames = Object.keys(currentProxies)
    .filter((k) => isProxyGroupType(currentProxies[k].type) && k !== "GeoSpoof-Probe")
    .sort();
  for (const g of groupNames) {
    const resolved = resolveLeafProxy(g, currentProxies);
    parts.push(`${g}=${currentProxies[g].now ?? ""}=>${resolved.leafNode}`);
  }
  return parts.join("|");
}

function computeRulesSignature(currentRules: readonly MihomoRuleEntry[]): string {
  if (currentRules.length === 0) return "0";
  let h = currentRules.length;
  for (let i = 0; i < currentRules.length; i++) {
    const r = currentRules[i];
    const s = `${r.type}:${r.payload}:${r.proxy}`;
    for (let j = 0; j < s.length; j++) {
      h = (Math.imul(h, 31) + s.charCodeAt(j)) | 0;
    }
  }
  return `${currentRules.length}:${h}`;
}

function normalizeMode(raw: unknown): MihomoMode {
  if (typeof raw !== "string") return "rule";
  const lower = raw.toLowerCase();
  if (lower === "global") return "global";
  if (lower === "direct") return "direct";
  return "rule";
}

/**
 * Resolve the geographic identity for a Mihomo leaf exit node using the 4-tier waterfall:
 *   1. User manual override (`settings.proxyRouting.nodeOverrides[nodeName]` with source="manual")
 *   2. Probed exact exit-IP result (30-day persistent cache or stored override with source="probed")
 *   3. High-precision multilingual node/group name parser (`inferNodeLocation`)
 *   4. Null (caller falls back to main location)
 */
export function resolveGeoForNode(
  nodeName: string,
  proxyConfig: ProxyRoutingSettings,
  fallbackGroupName?: string
): NodeLocationEntry | null {
  if (!nodeName || isDirectTarget(nodeName) || isRejectTarget(nodeName)) {
    return null;
  }

  const storedOverride = proxyConfig.nodeOverrides[nodeName];
  if (storedOverride && storedOverride.source === "manual") {
    return storedOverride;
  }

  const probed = probedGeoCache.get(nodeName);
  if (probed) {
    return probed;
  }

  if (storedOverride) {
    return storedOverride;
  }

  return inferNodeLocation(nodeName, fallbackGroupName);
}

/**
 * Resolve the Mihomo route for a URL without applying spoofing decisions.
 * Used by both `resolveDynamicSite` and the popup tab insight view.
 */
export function resolveProxyRouteForUrl(url: string | undefined): ResolvedProxyRoute | null {
  if (!connected) return null;
  const host = hostFromUrl(url);
  if (!host) return null;
  return resolveRouteForHost({
    hostname: host,
    mode,
    proxies,
    rules,
    ruleSets,
    observedRoutes,
    siteGroups: currentSiteGroups(),
  });
}

/**
 * Build a synchronous `DynamicSiteResolver` bound to `settings`.
 * Passed to the site-settings resolver by every background consumer.
 */
export function createProxyDynamicResolver(settings: Settings): DynamicSiteResolver {
  const cfg = getProxyRouting(settings);
  return (topLevelUrl: string): DynamicSiteDecision | null => {
    if (!cfg.enabled) return null;
    if (!connected) {
      // Adaptive standby: when the user enabled Split-Tunnel auto-follow and
      // Clash / Mihomo is not running or is restarting, pause spoofing cleanly
      // so traffic going directly from the local network keeps real local
      // signals with zero contradiction and zero error. Auto-resumes as soon
      // as the proxy controller comes back online.
      return {
        action: "bypass",
        bypassWebrtc: cfg.bypassWebrtcOnDirect,
        route: PROXY_OFFLINE_ROUTE,
        nodeGeo: null,
      };
    }
    const route = resolveProxyRouteForUrl(topLevelUrl);
    if (!route || !route.matched) return null;

    if (route.isDirect || route.isReject) {
      if (cfg.bypassDirect) {
        return {
          action: "bypass",
          bypassWebrtc: cfg.bypassWebrtcOnDirect,
          route,
          nodeGeo: null,
        };
      }
      return null;
    }

    const nodeGeo = resolveGeoForNode(route.leafNode, cfg, route.proxyGroup);
    if (!nodeGeo) {
      return null;
    }

    return {
      action: "override",
      location: nodeGeo.location,
      timezone: nodeGeo.timezone,
      locationName: nodeGeo.locationName,
      route,
      nodeGeo,
    };
  };
}

/**
 * Resolve one tab's full settings including site groups and split-tunnel proxy routing.
 */
export function resolveTabSiteSettings(
  settings: Settings,
  topLevelUrl: string | undefined
) {
  const cfg = getProxyRouting(settings);
  return resolveSiteSettings(
    settings,
    topLevelUrl,
    isRestrictedUrl,
    currentSiteGroups(),
    cfg.enabled ? createProxyDynamicResolver(settings) : undefined
  );
}

// ── Companion Bridge: exact rulesets & real exit-IP probing ──────────────────

interface BridgeHealthResponse {
  ok: boolean;
  mihomoConnected?: boolean;
  ruleSetCount?: number;
  probeReady?: boolean;
  probeGroup?: string;
}

interface BridgeRuleSetsResponse {
  ruleSets: SerializedRuleSet[];
}

interface BridgeProbeResponse {
  ok: boolean;
  nodeName: string;
  ip?: string;
  latitude?: number;
  longitude?: number;
  city?: string;
  country?: string;
  countryCode?: string;
  timezone?: string;
  error?: string;
  message?: string;
}

async function syncCompanionBridge(cfg: ProxyRoutingSettings): Promise<void> {
  const baseUrl = cfg.bridgeUrl.trim();
  if (!baseUrl) {
    bridgeConnected = false;
    probeReady = false;
    return;
  }

  try {
    const health = await fetchJson<BridgeHealthResponse>(
      `${baseUrl}/health`,
      cfg.bridgeToken,
      BRIDGE_TIMEOUT_MS
    );
    bridgeConnected = health.ok === true;
    probeReady = health.probeReady === true;

    if (bridgeConnected) {
      try {
        const rsResp = await fetchJson<BridgeRuleSetsResponse>(
          `${baseUrl}/rulesets`,
          cfg.bridgeToken,
          BRIDGE_TIMEOUT_MS
        );
        if (Array.isArray(rsResp.ruleSets)) {
          const next = new Map<string, CompiledRuleSet>();
          for (const item of rsResp.ruleSets) {
            if (item?.name) next.set(item.name, compileSerializedRuleSet(item));
          }
          ruleSets = next;
          logger.info(`[proxy-routing] Loaded ${ruleSets.size} exact rule-sets from Companion Bridge`);
        }
      } catch (rsErr) {
        logger.debug("[proxy-routing] Bridge /rulesets fetch failed:", rsErr);
      }
    }
  } catch (err) {
    bridgeConnected = false;
    probeReady = false;
    logger.debug(
      "[proxy-routing] Companion Bridge unavailable (pure extension mode active):",
      err instanceof Error ? err.message : String(err)
    );
  }
}

/**
 * Probe one specific Mihomo leaf exit node via the Companion Bridge to discover
 * its exact public exit IP, city, coordinates, and IANA timezone.
 * Serialized through `probeQueue` so concurrent requests never race on the
 * single `GeoSpoof-Probe` selector group.
 */
export async function probeProxyNode(
  nodeName: string,
  cfg: ProxyRoutingSettings,
  forceRefresh = false
): Promise<{ success: true; entry: NodeLocationEntry } | { error: string; message: string }> {
  await ensureProbedCacheLoaded();

  if (!nodeName || isDirectTarget(nodeName) || isRejectTarget(nodeName)) {
    return { error: "INVALID_NODE", message: "Cannot probe DIRECT/REJECT target." };
  }

  if (!forceRefresh) {
    const cached = probedGeoCache.get(nodeName);
    if (cached && Date.now() - cached.updatedAt <= PROBED_CACHE_TTL_MS) {
      return { success: true, entry: cached };
    }
  }

  const baseUrl = cfg.bridgeUrl.trim();
  if (!baseUrl || !bridgeConnected || !probeReady) {
    return {
      error: "BRIDGE_UNAVAILABLE",
      message:
        "Companion Bridge with GeoSpoof-Probe listener is not connected. Start companion/mihomo-bridge.mjs or set the node's city manually.",
    };
  }

  let result: { success: true; entry: NodeLocationEntry } | { error: string; message: string } = {
    error: "PROBE_FAILED",
    message: "Unknown probe failure",
  };

  const job = async (): Promise<void> => {
    // Re-check cache once our turn arrives in the queue to deduplicate rapid requests
    if (!forceRefresh) {
      const cachedNow = probedGeoCache.get(nodeName);
      if (cachedNow && Date.now() - cachedNow.updatedAt <= PROBED_CACHE_TTL_MS) {
        result = { success: true, entry: cachedNow };
        return;
      }
    }
    probingNodes.add(nodeName);
    try {
      const resp = await fetchJson<BridgeProbeResponse>(
        `${baseUrl}/probe-node`,
        cfg.bridgeToken,
        PROBE_TIMEOUT_MS,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ nodeName, forceRefresh }),
        }
      );

      if (
        !resp.ok ||
        typeof resp.latitude !== "number" ||
        typeof resp.longitude !== "number" ||
        !Number.isFinite(resp.latitude) ||
        !Number.isFinite(resp.longitude)
      ) {
        probeFailureCooldown.set(nodeName, Date.now());
        result = {
          error: resp.error ?? "PROBE_FAILED",
          message: resp.message ?? `Failed to probe exit IP for ${nodeName}`,
        };
        return;
      }

      // Resolve exact IANA timezone (prefer verified IANA from GeoIP, else offline polygon lookup)
      let tz =
        resp.timezone && isValidIANATimezone(resp.timezone)
          ? computeTimezoneFromIana(resp.timezone)
          : await getTimezoneForCoordinates(resp.latitude, resp.longitude, resp.timezone);

      if (!tz || tz.fallback) {
        tz = computeTimezoneFromIana(resp.timezone && isValidIANATimezone(resp.timezone) ? resp.timezone : "UTC");
      }

      const city = resp.city?.trim() ?? "";
      const country = resp.country?.trim() ?? "";
      const displayName =
        city && country && city !== country
          ? `${city}, ${country}`
          : city || country || `${resp.latitude.toFixed(4)}, ${resp.longitude.toFixed(4)}`;

      const entry: NodeLocationEntry = {
        nodeName,
        location: {
          latitude: resp.latitude,
          longitude: resp.longitude,
          accuracy: DEFAULT_ACCURACY_M,
        },
        timezone: {
          identifier: tz.identifier,
          offset: tz.offset,
          dstOffset: tz.dstOffset,
        },
        locationName: { city, country, displayName },
        source: "probed",
        confidence: "exact",
        exitIp: resp.ip,
        countryCode: resp.countryCode,
        multiTimezoneCountry: false,
        updatedAt: Date.now(),
      };

      await persistProbedGeoEntry(entry);
      probeFailureCooldown.delete(nodeName);
      logger.info(
        `[proxy-routing] Probed ${nodeName} → ${displayName} (${tz.identifier}, IP: ${resp.ip ?? "?"})`
      );
      result = { success: true, entry };

      // Refresh tabs immediately so open pages adopt the exact verified city & timezone!
      if (onRoutingChangedCallback) {
        await onRoutingChangedCallback();
      }
    } catch (err) {
      probeFailureCooldown.set(nodeName, Date.now());
      const message = err instanceof Error ? err.message : String(err);
      logger.warn(`[proxy-routing] Probe failed for ${nodeName}:`, message);
      result = { error: "PROBE_ERROR", message };
    } finally {
      probingNodes.delete(nodeName);
      queuedProbeNodes.delete(nodeName);
    }
  };

  queuedProbeNodes.add(nodeName);
  const myRun = probeQueue.then(job, job);
  probeQueue = myRun.catch(() => undefined);
  await myRun;
  return result;
}

/** Enqueue background exit-IP probing for active leaf nodes not yet in cache. */
function enqueueAutoProbesForActiveNodes(cfg: ProxyRoutingSettings): void {
  if (!cfg.enabled || !bridgeConnected || !probeReady) return;
  const activeLeaves = collectActiveLeafNodes();
  const now = Date.now();
  for (const nodeName of activeLeaves) {
    if (cfg.nodeOverrides[nodeName]?.source === "manual") continue;
    const cached = probedGeoCache.get(nodeName);
    if (cached && now - cached.updatedAt <= PROBED_CACHE_TTL_MS) continue;
    const lastFail = probeFailureCooldown.get(nodeName);
    if (lastFail && now - lastFail < PROBE_FAIL_COOLDOWN_MS) continue;
    if (probingNodes.has(nodeName) || queuedProbeNodes.has(nodeName)) continue;

    // Fire-and-forget onto serialized probeQueue
    void probeProxyNode(nodeName, cfg, false);
  }
}

function collectActiveLeafNodes(): Set<string> {
  const out = new Set<string>();
  for (const [name, info] of Object.entries(proxies)) {
    if (!isProxyGroupType(info.type)) continue;
    if (name === "GeoSpoof-Probe") continue;
    const resolved = resolveLeafProxy(name, proxies);
    if (!resolved.isDirect && !resolved.isReject && resolved.leafNode) {
      out.add(resolved.leafNode);
    }
  }
  return out;
}

// ── Mihomo REST synchronization ──────────────────────────────────────────────

interface MihomoVersionResponse {
  version?: string;
  meta?: boolean;
}

interface MihomoConfigsResponse {
  mode?: string;
}

interface MihomoProxiesResponse {
  proxies?: Record<string, MihomoProxyInfo>;
}

interface MihomoRulesResponse {
  rules?: MihomoRuleEntry[];
}

/**
 * Full sync against Mihomo External Controller (`/version`, `/configs`, `/proxies`, `/rules`)
 * plus optional Companion Bridge (`/health`, `/rulesets`), and starts the live WebSocket stream.
 */
export async function syncProxyRouting(
  settings: Settings,
  options: { triggerProbes?: boolean; notifyOnChange?: boolean } = {}
): Promise<ProxyRoutingStatus> {
  activeSettingsRef = settings;
  await ensureProxyRoutingHydrated(settings);

  const cfg = getProxyRouting(settings);
  if (!cfg.enabled) {
    stopConnectionsWebSocket();
    connected = false;
    lastError = null;
    void browser.alarms?.clear(PROXY_ROUTING_SYNC_ALARM).catch(() => undefined);
    return getProxyRoutingStatus(settings);
  }

  const base = cfg.controllerUrl.trim().replace(/\/+$/, "");
  if (!base) {
    connected = false;
    lastError = "Controller URL is empty";
    stopConnectionsWebSocket();
    return getProxyRoutingStatus(settings);
  }

  const wasConnected = connected;
  try {
    const [verRes, cfgRes, proxRes, rulesRes] = await Promise.all([
      fetchJson<MihomoVersionResponse>(`${base}/version`, cfg.secret, CONTROLLER_TIMEOUT_MS),
      fetchJson<MihomoConfigsResponse>(`${base}/configs`, cfg.secret, CONTROLLER_TIMEOUT_MS),
      fetchJson<MihomoProxiesResponse>(`${base}/proxies`, cfg.secret, CONTROLLER_TIMEOUT_MS),
      fetchJson<MihomoRulesResponse>(`${base}/rules`, cfg.secret, CONTROLLER_TIMEOUT_MS),
    ]);

    const nextRules = Array.isArray(rulesRes.rules) ? rulesRes.rules : [];
    const nextRulesSig = computeRulesSignature(nextRules);
    const rulesChanged = lastRulesSignature !== "" && nextRulesSig !== lastRulesSignature;
    if (rulesChanged) {
      observedRoutes.clear();
    }
    lastRulesSignature = nextRulesSig;

    mihomoVersion = verRes.version ?? null;
    mode = normalizeMode(cfgRes.mode);
    proxies = proxRes.proxies ?? {};
    rules = nextRules;
    connected = true;
    lastError = null;
    lastSyncAt = Date.now();
    lastLightPollAt = lastSyncAt;

    await syncCompanionBridge(cfg);

    const newSig = computeTopologySignature(mode, proxies);
    const topologyChanged = !wasConnected || newSig !== lastTopologySignature || rulesChanged;
    lastTopologySignature = newSig;

    await persistSessionSnapshot();
    ensureConnectionsWebSocket(cfg);
    ensureSyncAlarm();

    if (options.triggerProbes !== false) {
      enqueueAutoProbesForActiveNodes(cfg);
    }

    if (topologyChanged && options.notifyOnChange !== false && onRoutingChangedCallback) {
      await onRoutingChangedCallback();
    }
  } catch (err) {
    connected = false;
    wsConnected = false;
    bridgeConnected = false;
    probeReady = false;
    lastError = err instanceof Error ? err.message : String(err);
    observedRoutes.clear();
    lastTopologySignature = "";
    // Keep lightweight alarm + WS reconnect armed so we auto-resume the instant
    // Clash / Mihomo starts up or finishes restarting, with zero manual clicks.
    ensureSyncAlarm();
    ensureConnectionsWebSocket(cfg);
    logger.debug("[proxy-routing] Controller offline — adaptive standby active:", lastError);
    if (wasConnected && options.notifyOnChange !== false && onRoutingChangedCallback) {
      await onRoutingChangedCallback();
    }
  }

  return getProxyRoutingStatus(settings);
}

/**
 * Lightweight throttled check of `/configs` + `/proxies` to detect instant node
 * switches made in Clash Verge UI. Runs on tab focus / navigation / alarm.
 */
export async function pollProxyTopologyIfStale(settings: Settings): Promise<boolean> {
  activeSettingsRef = settings;
  const cfg = getProxyRouting(settings);
  if (!cfg.enabled) return false;

  const now = Date.now();
  if (connected && now - lastLightPollAt < MIN_LIGHT_POLL_MS) {
    ensureConnectionsWebSocket(cfg);
    return false;
  }
  lastLightPollAt = now;

  if (!connected) {
    await syncProxyRouting(settings, { triggerProbes: true, notifyOnChange: true });
    return connected;
  }

  const base = cfg.controllerUrl.trim().replace(/\/+$/, "");
  try {
    const [cfgRes, proxRes] = await Promise.all([
      fetchJson<MihomoConfigsResponse>(`${base}/configs`, cfg.secret, CONTROLLER_TIMEOUT_MS),
      fetchJson<MihomoProxiesResponse>(`${base}/proxies`, cfg.secret, CONTROLLER_TIMEOUT_MS),
    ]);

    const nextMode = normalizeMode(cfgRes.mode);
    const nextProxies = proxRes.proxies ?? {};
    const nextSig = computeTopologySignature(nextMode, nextProxies);
    mode = nextMode;
    proxies = nextProxies;
    lastSyncAt = Date.now();
    lastError = null;

    ensureConnectionsWebSocket(cfg);

    if (nextSig !== lastTopologySignature) {
      logger.info("[proxy-routing] Detected Mihomo policy-group or mode switch — updating tabs");
      lastTopologySignature = nextSig;
      // Also refresh rules on mode/topology shift in case profile reloaded
      try {
        const rulesRes = await fetchJson<MihomoRulesResponse>(
          `${base}/rules`,
          cfg.secret,
          CONTROLLER_TIMEOUT_MS
        );
        if (Array.isArray(rulesRes.rules)) {
          const nextRulesSig = computeRulesSignature(rulesRes.rules);
          if (lastRulesSignature !== "" && nextRulesSig !== lastRulesSignature) {
            observedRoutes.clear();
          }
          lastRulesSignature = nextRulesSig;
          rules = rulesRes.rules;
        }
      } catch {
        /* keep existing rules */
      }
      await persistSessionSnapshot();
      enqueueAutoProbesForActiveNodes(cfg);
      if (onRoutingChangedCallback) {
        await onRoutingChangedCallback();
      }
      return true;
    }
    return false;
  } catch (err) {
    const wasConnected = connected;
    connected = false;
    wsConnected = false;
    bridgeConnected = false;
    probeReady = false;
    lastError = err instanceof Error ? err.message : String(err);
    observedRoutes.clear();
    lastTopologySignature = "";
    ensureSyncAlarm();
    scheduleWsReconnect();
    logger.debug("[proxy-routing] Controller went offline — entering adaptive standby:", lastError);
    if (wasConnected && onRoutingChangedCallback) {
      await onRoutingChangedCallback();
      return true;
    }
    return false;
  }
}

function ensureSyncAlarm(): void {
  try {
    void browser.alarms?.create(PROXY_ROUTING_SYNC_ALARM, {
      periodInMinutes: 1,
    });
  } catch {
    /* alarms unavailable in tests */
  }
}

// ── Live WebSocket connection observer (ws:///connections) ───────────────────

interface MihomoConnectionItem {
  metadata?: {
    host?: string;
    sniffHost?: string;
    destinationIP?: string;
  };
  chains?: string[];
  rule?: string;
  rulePayload?: string;
}

interface MihomoConnectionsFrame {
  connections?: MihomoConnectionItem[] | null;
}

function buildConnectionsWsUrl(cfg: ProxyRoutingSettings): string | null {
  try {
    const parsed = new URL(cfg.controllerUrl.trim());
    parsed.protocol = parsed.protocol === "https:" ? "wss:" : "ws:";
    const basePath = parsed.pathname.replace(/\/+$/, "");
    parsed.pathname = `${basePath}/connections`;
    if (cfg.secret.trim()) {
      parsed.searchParams.set("token", cfg.secret.trim());
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function stopConnectionsWebSocket(): void {
  if (wsReconnectTimer !== null) {
    clearTimeout(wsReconnectTimer);
    wsReconnectTimer = null;
  }
  if (changedHostsTimer !== null) {
    clearTimeout(changedHostsTimer);
    changedHostsTimer = null;
  }
  if (persistObservedTimer !== null) {
    clearTimeout(persistObservedTimer);
    persistObservedTimer = null;
  }
  pendingChangedHosts.clear();
  wsTargetUrl = "";
  wsConnected = false;
  wsReconnectAttempt = 0;
  if (ws) {
    try {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      ws.close();
    } catch {
      /* ignore */
    }
    ws = null;
  }
}

function ensureConnectionsWebSocket(cfg: ProxyRoutingSettings): void {
  if (typeof WebSocket === "undefined") return;
  const target = buildConnectionsWsUrl(cfg);
  if (!target) return;
  if (ws && wsTargetUrl === target && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    return;
  }
  stopConnectionsWebSocket();
  wsTargetUrl = target;

  try {
    const socket = new WebSocket(target);
    ws = socket;

    socket.onopen = () => {
      if (ws !== socket) return;
      wsConnected = true;
      wsReconnectAttempt = 0;
      logger.info("[proxy-routing] Connected to Mihomo ws:///connections");
      // If Clash / Mihomo just started up or recovered after a restart while we
      // were in adaptive standby, immediately run a full sync so all open tabs
      // resume split-tunnel spoofing within <1 second.
      if (!connected && activeSettingsRef) {
        void syncProxyRouting(activeSettingsRef, {
          triggerProbes: true,
          notifyOnChange: true,
        });
      }
    };

    socket.onmessage = (event: MessageEvent) => {
      if (ws !== socket || typeof event.data !== "string") return;
      handleConnectionsFrame(event.data);
    };

    socket.onerror = () => {
      if (ws !== socket) return;
      wsConnected = false;
    };

    socket.onclose = () => {
      if (ws !== socket) return;
      ws = null;
      wsConnected = false;
      scheduleWsReconnect();
      // If the proxy client was just closed or restarted, trigger an immediate
      // lightweight controller check so open tabs transition to standby (or
      // pick up new rules) without waiting for the 1-minute alarm.
      if (connected && activeSettingsRef) {
        lastLightPollAt = 0;
        void pollProxyTopologyIfStale(activeSettingsRef);
      }
    };
  } catch (err) {
    logger.debug("[proxy-routing] WebSocket init failed:", err);
    scheduleWsReconnect();
  }
}

function scheduleWsReconnect(): void {
  if (wsReconnectTimer !== null) return;
  const cfg = activeSettingsRef?.proxyRouting;
  if (!cfg?.enabled) return;

  const delays = [1000, 2000, 5000, 10000, 30000];
  const delay = delays[Math.min(wsReconnectAttempt, delays.length - 1)];
  wsReconnectAttempt++;
  wsReconnectTimer = setTimeout(() => {
    wsReconnectTimer = null;
    const currentCfg = activeSettingsRef?.proxyRouting;
    if (currentCfg?.enabled) {
      ensureConnectionsWebSocket(currentCfg);
    }
  }, delay);
}

/**
 * Process one JSON frame from Mihomo `ws:///connections`.
 * Exported for unit testing.
 */
export function handleConnectionsFrame(rawJson: string): void {
  let frame: MihomoConnectionsFrame;
  try {
    frame = JSON.parse(rawJson) as MihomoConnectionsFrame;
  } catch {
    return;
  }
  if (!Array.isArray(frame.connections) || frame.connections.length === 0) return;

  const now = Date.now();
  const changedHosts = new Set<string>();
  let anyUpdated = false;

  for (const conn of frame.connections) {
    const rawHost = conn.metadata?.host || conn.metadata?.sniffHost;
    const host = normalizeRouteHost(rawHost);
    if (!host) continue;

    const chains = Array.isArray(conn.chains) ? conn.chains : [];
    if (chains.length === 0) continue;

    // Ignore our own Companion Bridge probe traffic (chains contains "GeoSpoof-Probe")
    // so probing never pollutes observedRoutes for IP-echo or GeoIP domains.
    if (chains.includes("GeoSpoof-Probe")) continue;

    // Mihomo convention (verified on mihomo v1.19.33):
    // chains[0] = final leaf exit node (or "DIRECT" / "REJECT")
    // chains[chains.length - 1] = top-level policy group matched by rule
    const leafNode = chains[0];
    if (!leafNode) continue;
    const proxyGroup = chains[chains.length - 1] || leafNode;
    const isDirect = isDirectTarget(leafNode);
    const isReject = isRejectTarget(leafNode);
    const rule = typeof conn.rule === "string" ? conn.rule : "";
    const rulePayload = typeof conn.rulePayload === "string" ? conn.rulePayload : "";

    const prev = observedRoutes.get(host);
    const changed =
      !prev ||
      prev.leafNode !== leafNode ||
      prev.proxyGroup !== proxyGroup ||
      prev.isDirect !== isDirect;

    const entry: ObservedHostRoute = {
      host,
      leafNode,
      proxyGroup,
      rule,
      rulePayload,
      isDirect,
      isReject,
      groupLeafAtObservation: leafNode,
      updatedAt: now,
    };

    // LRU refresh: delete then re-insert to move to newest end of Map
    if (prev) observedRoutes.delete(host);
    observedRoutes.set(host, entry);
    if (observedRoutes.size > MAX_OBSERVED_HOSTS) {
      const oldestKey = observedRoutes.keys().next().value;
      if (oldestKey !== undefined) observedRoutes.delete(oldestKey);
    }

    if (changed) {
      changedHosts.add(host);
      anyUpdated = true;

      // If we observed a brand-new leaf node, trigger background exit-IP probe if Bridge is ready
      const cfg = activeSettingsRef?.proxyRouting;
      if (
        cfg &&
        !isDirect &&
        !isReject &&
        bridgeConnected &&
        probeReady &&
        !probedGeoCache.has(leafNode) &&
        cfg.nodeOverrides[leafNode]?.source !== "manual" &&
        !probingNodes.has(leafNode) &&
        !queuedProbeNodes.has(leafNode)
      ) {
        const lastFail = probeFailureCooldown.get(leafNode);
        if (!lastFail || now - lastFail >= PROBE_FAIL_COOLDOWN_MS) {
          void probeProxyNode(leafNode, cfg, false);
        }
      }
    }
  }

  if (anyUpdated) {
    schedulePersistObservedRoutes();
    if (changedHosts.size > 0 && onRoutingChangedCallback) {
      for (const h of changedHosts) pendingChangedHosts.add(h);
      if (changedHostsTimer === null) {
        changedHostsTimer = setTimeout(() => {
          changedHostsTimer = null;
          const batch = pendingChangedHosts;
          pendingChangedHosts = new Set<string>();
          if (batch.size > 0 && onRoutingChangedCallback) {
            void onRoutingChangedCallback(batch);
          }
        }, 250);
      }
    }
  }
}

// ── Status & Consistency Insight Builders (for Popup UI) ─────────────────────

export function getProxyRoutingStatus(settings: Settings): ProxyRoutingStatus {
  const cfg = getProxyRouting(settings);
  const activeGroups: ActiveProxyGroupSummary[] = [];
  const nodeMap = new Map<string, NodeLocationEntry>();

  const groupNames = Object.keys(proxies)
    .filter((k) => isProxyGroupType(proxies[k].type) && k !== "GeoSpoof-Probe")
    .sort((a, b) => a.localeCompare(b));

  for (const groupName of groupNames) {
    const info = proxies[groupName];
    const resolved = resolveLeafProxy(groupName, proxies);
    const geo =
      resolved.isDirect || resolved.isReject
        ? null
        : resolveGeoForNode(resolved.leafNode, cfg, groupName);

    activeGroups.push({
      group: groupName,
      type: info.type,
      selected: info.now ?? "",
      leafNode: resolved.leafNode,
      isDirect: resolved.isDirect,
      isReject: resolved.isReject,
      nodeGeo: geo,
    });

    if (geo && !nodeMap.has(resolved.leafNode)) {
      nodeMap.set(resolved.leafNode, geo);
    }
  }

  // Also include any manually overridden or probed nodes not currently selected
  for (const entry of Object.values(cfg.nodeOverrides)) {
    if (!nodeMap.has(entry.nodeName)) {
      nodeMap.set(entry.nodeName, entry);
    }
  }

  return {
    enabled: cfg.enabled,
    connected,
    mihomoVersion,
    mode: connected ? mode : null,
    ruleCount: rules.length,
    wsConnected,
    bridgeConnected,
    bridgeRuleSetCount: ruleSets.size,
    probeReady,
    probingNodes: [...probingNodes],
    activeGroups,
    activeNodes: [...nodeMap.values()].sort((a, b) => a.nodeName.localeCompare(b.nodeName)),
    lastSyncAt,
    lastError,
  };
}

/**
 * Compute full per-tab routing + 6-axis consistency audit for the popup UI.
 */
export function buildTabRoutingInsight(
  settings: Settings,
  tabUrl: string | undefined
): TabRoutingInsight {
  const cfg = getProxyRouting(settings);
  const host = hostFromUrl(tabUrl);
  const resolved = resolveTabSiteSettings(settings, tabUrl);
  const route =
    resolved.dynamicRoute ??
    (cfg.enabled ? (connected ? resolveProxyRouteForUrl(tabUrl) : PROXY_OFFLINE_ROUTE) : null);
  const nodeGeo =
    resolved.dynamicNodeGeo ??
    (route && !route.isDirect && !route.isReject
      ? resolveGeoForNode(route.leafNode, cfg, route.proxyGroup)
      : null);

  const effectiveTimezone = resolved.enabled
    ? (resolved.settings.timezone?.identifier ?? null)
    : null;
  const pageLocale = resolved.enabled
    ? resolvePageLocale(
        settings.localeSpoofing,
        effectiveTimezone,
        settings.proFeaturesBlocked
      )
    : null;
  const effectiveLocale = pageLocale?.tag ?? null;
  const effectiveWebrtcBlocked =
    settings.webrtcProtection && resolved.bypassWebrtc !== true;
  const engineCdpActive =
    __CHROMIUM__ &&
    settings.debuggerModeEnabled &&
    resolved.enabled &&
    effectiveTimezone !== null;
  const speechVoicesFiltered =
    resolved.enabled &&
    effectiveLocale !== null &&
    settings.proxyRouting?.filterSpeechVoices !== false;

  const auditItems = auditTabConsistency({
    settings,
    proxyRoutingConnected: connected,
    probeReady,
    route,
    nodeGeo,
    effectiveEnabled: resolved.enabled,
    effectiveTimezone,
    effectiveLocale,
    effectiveWebrtcBlocked,
    engineCdpActive,
    speechVoicesFiltered,
  });

  return {
    tabUrl: tabUrl ?? null,
    host,
    proxyRoutingActive: settings.proxyRouting?.enabled === true && connected,
    route,
    nodeGeo,
    effectiveEnabled: resolved.enabled,
    effectiveTimezone,
    effectiveLocale,
    effectiveWebrtcBlocked,
    engineCdpActive,
    speechVoicesFiltered,
    auditItems,
    warningCount: auditItems.filter((i) => i.status === "warn").length,
  };
}

/**
 * Build a manual node location override object ready to save into `settings.proxyRouting.nodeOverrides`.
 */
export async function buildManualNodeOverride(
  nodeName: string,
  latitude: number,
  longitude: number,
  locationName?: LocationName | null
): Promise<NodeLocationEntry> {
  const tz = await getTimezoneForCoordinates(latitude, longitude);
  return {
    nodeName,
    location: {
      latitude,
      longitude,
      accuracy: DEFAULT_ACCURACY_M,
    },
    timezone: {
      identifier: tz.identifier,
      offset: tz.offset,
      dstOffset: tz.dstOffset,
    },
    locationName: locationName ?? null,
    source: "manual",
    confidence: "exact",
    countryCode: undefined,
    multiTimezoneCountry: countryCodeToTimezoneMultiFlag(undefined),
    updatedAt: Date.now(),
  };
}

/** Clear cached probed entry for one node (used when user removes override or resets). */
export async function clearProbedGeoForNode(nodeName: string): Promise<void> {
  probedGeoCache.delete(nodeName);
  try {
    const existing = (await browser.storage.local.get(PROBED_CACHE_STORAGE_KEY))[
      PROBED_CACHE_STORAGE_KEY
    ] as ProbedCacheStore | undefined;
    if (existing && nodeName in existing) {
      delete existing[nodeName];
      await browser.storage.local.set({ [PROBED_CACHE_STORAGE_KEY]: existing });
    }
  } catch {
    /* ignore */
  }
}

/** Test-only state reset seam. */
export function _resetProxyRoutingStateForTest(): void {
  stopConnectionsWebSocket();
  connected = false;
  mihomoVersion = null;
  mode = "rule";
  proxies = {};
  rules = [];
  ruleSets = new Map();
  observedRoutes = new Map();
  probedGeoCache = new Map();
  probedCacheLoaded = false;
  sessionHydrated = false;
  bridgeConnected = false;
  probeReady = false;
  lastSyncAt = null;
  lastLightPollAt = 0;
  lastError = null;
  lastTopologySignature = "";
  lastRulesSignature = "";
  probingNodes.clear();
  queuedProbeNodes.clear();
  probeFailureCooldown.clear();
  activeSettingsRef = null;
  onRoutingChangedCallback = null;
}
