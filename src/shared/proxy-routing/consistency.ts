/**
 * Cross-signal consistency auditor for an active tab.
 *
 * Inspects every spoofing axis (split-tunnel route, exit-IP precision,
 * timezone, Reported Language / Accept-Language, Chromium engine-level CDP,
 * speechSynthesis voices, and WebRTC) and flags real contradictions that
 * anti-fraud or fingerprinting scripts cross-check.
 */

import type { Settings } from "@/shared/types/settings";
import { getProxyRouting } from "@/shared/types/settings";
import { resolveLocale, computeEffectiveLocaleSpoofing } from "@/shared/locale/resolver";
import type {
  ConsistencyAuditItem,
  NodeLocationEntry,
  ResolvedProxyRoute,
} from "./types";

export interface ConsistencyAuditInput {
  settings: Settings;
  proxyRoutingConnected: boolean;
  probeReady: boolean;
  route: ResolvedProxyRoute | null;
  nodeGeo: NodeLocationEntry | null;
  effectiveEnabled: boolean;
  effectiveTimezone: string | null;
  effectiveLocale: string | null;
  effectiveWebrtcBlocked: boolean;
  engineCdpActive: boolean;
  speechVoicesFiltered: boolean;
}

/**
 * Run all cross-signal consistency checks for the current tab.
 * Pure & deterministic — runs in background and unit tests.
 */
export function auditTabConsistency(input: ConsistencyAuditInput): ConsistencyAuditItem[] {
  const items: ConsistencyAuditItem[] = [];
  const {
    settings,
    proxyRoutingConnected,
    probeReady,
    route,
    nodeGeo,
    effectiveEnabled,
    effectiveTimezone,
    effectiveLocale,
    effectiveWebrtcBlocked,
    engineCdpActive,
    speechVoicesFiltered,
  } = input;

  // 1. Split-tunnel routing state
  if (getProxyRouting(settings).enabled) {
    if (!proxyRoutingConnected) {
      items.push({
        id: "routing",
        status: "info",
        title: "Proxy Offline (Auto-Standby)",
        detail:
          "Clash / Mihomo is not running — spoofing is automatically paused (real local signals preserved) and will resume when your proxy starts.",
      });
      return items;
    } else if (route?.isDirect) {
      items.push({
        id: "routing",
        status: "ok",
        title: "Direct Route (Bypassed)",
        detail: `Matched ${route.rule}${route.rulePayload ? ` (${route.rulePayload})` : ""} → DIRECT. Real local signals preserved.`,
      });
      // For bypassed direct sites, skip proxy-only conflict checks.
      return items;
    } else if (route) {
      items.push({
        id: "routing",
        status: "ok",
        title: `Split-Tunnel → ${route.proxyGroup}`,
        detail: `Exit node: ${route.leafNode} (${route.rule}${route.rulePayload ? `: ${route.rulePayload}` : ""})`,
      });
    }
  }

  if (!effectiveEnabled) {
    items.push({
      id: "timezone",
      status: "info",
      title: "Spoofing Off on This Site",
      detail: "Protection is disabled or excluded by Filters.",
    });
    return items;
  }

  // 2. Exit-IP vs city precision check
  if (nodeGeo) {
    if (nodeGeo.source === "probed") {
      items.push({
        id: "exit_ip",
        status: "ok",
        title: "Exact Exit-IP Verified",
        detail: `${nodeGeo.locationName?.displayName ?? nodeGeo.timezone.identifier}${nodeGeo.exitIp ? ` (${nodeGeo.exitIp})` : ""}`,
      });
    } else if (nodeGeo.source === "manual") {
      items.push({
        id: "exit_ip",
        status: "ok",
        title: "Manual Node Location",
        detail: `${nodeGeo.locationName?.displayName ?? nodeGeo.timezone.identifier}`,
      });
    } else if (nodeGeo.multiTimezoneCountry) {
      items.push({
        id: "exit_ip",
        status: "warn",
        title: "Multi-Timezone Country Guess",
        detail: `${nodeGeo.nodeName} has no city tag; guessed ${nodeGeo.timezone.identifier}. Probe real exit IP or set city to avoid timezone mismatch.`,
        action: probeReady ? "probe_node" : undefined,
      });
    } else {
      items.push({
        id: "exit_ip",
        status: "ok",
        title: "Node Region Matched",
        detail: `Inferred ${nodeGeo.locationName?.displayName ?? nodeGeo.timezone.identifier} from node name.`,
      });
    }
  }

  // 3. Timezone check
  if (effectiveTimezone) {
    items.push({
      id: "timezone",
      status: "ok",
      title: "Timezone Aligned",
      detail: `${effectiveTimezone} (Date, Intl, Temporal, lastModified, Workers)`,
    });
  } else {
    items.push({
      id: "timezone",
      status: "warn",
      title: "No Timezone Set",
      detail: "Page will see your real system timezone while using a proxy IP.",
    });
  }

  // 4. Locale / Accept-Language consistency check
  const effectiveLocalePref = computeEffectiveLocaleSpoofing(
    settings.localeSpoofing,
    settings.proFeaturesBlocked
  );
  const expectedMatchLocale = effectiveTimezone
    ? resolveLocale({ mode: "match" }, effectiveTimezone)?.tag ?? null
    : null;

  if (effectiveLocalePref.mode === "off") {
    items.push({
      id: "locale",
      status: "warn",
      title: "Language Not Aligned",
      detail: `Reported Language is Off — browser sends real OS language while exit is ${effectiveTimezone ?? "proxied"}. Switch to "Match location" for zero conflict.`,
      action: "enable_match_locale",
    });
  } else if (effectiveLocale) {
    const mismatchCustom =
      effectiveLocalePref.mode === "custom" &&
      expectedMatchLocale !== null &&
      effectiveLocale.split("-")[0].toLowerCase() !==
        expectedMatchLocale.split("-")[0].toLowerCase();
    items.push({
      id: "locale",
      status: mismatchCustom ? "info" : "ok",
      title: mismatchCustom ? `Custom Language (${effectiveLocale})` : `Language Aligned (${effectiveLocale})`,
      detail: mismatchCustom
        ? `Using custom ${effectiveLocale} (region dominant is ${expectedMatchLocale}). JS & Accept-Language agree.`
        : `navigator.language, Intl, and Accept-Language all report ${effectiveLocale}.`,
    });
  }

  // 5. SpeechSynthesis voices check
  if (effectiveLocale) {
    items.push({
      id: "speech_voices",
      status: speechVoicesFiltered ? "ok" : "warn",
      title: speechVoicesFiltered ? "Speech Voices Filtered" : "Speech Voices Unfiltered",
      detail: speechVoicesFiltered
        ? `speechSynthesis.getVoices() restricted to ${effectiveLocale} voices.`
        : "System TTS voices may reveal your real OS language.",
    });
  }

  // 6. Chromium Engine-level CDP check
  if (__CHROMIUM__) {
    if (engineCdpActive) {
      items.push({
        id: "engine_cdp",
        status: "ok",
        title: "Engine-Level CDP Active",
        detail: effectiveLocale
          ? "Timezone + Locale + Geolocation enforced in Blink/V8 engine (covers URL/Module Workers)."
          : "Timezone + Geolocation enforced in Blink/V8 engine (enable Match Language for engine Locale).",
      });
    } else {
      items.push({
        id: "engine_cdp",
        status: "warn",
        title: "Engine-Level CDP Off",
        detail: "URL/Module Workers on Chromium can still read your real OS timezone & locale.",
        action: "enable_debugger_mode",
      });
    }
  }

  // 7. WebRTC check
  items.push({
    id: "webrtc",
    status: effectiveWebrtcBlocked ? "ok" : "warn",
    title: effectiveWebrtcBlocked ? "WebRTC Leak Blocked" : "WebRTC Protection Off",
    detail: effectiveWebrtcBlocked
      ? "ICE candidate gathering blocked & stats scrubbed on proxied tabs."
      : "WebRTC STUN can expose your real public/LAN IP behind a proxy.",
    action: effectiveWebrtcBlocked ? undefined : "enable_webrtc",
  });

  return items;
}
