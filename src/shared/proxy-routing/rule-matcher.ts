/**
 * Pure Mihomo / Clash routing rule evaluator and proxy-group dereferencer.
 *
 * Mirrors Mihomo's top-to-bottom rule evaluation so the extension can predict
 * each tab's outbound exit node *before* the page's first script executes
 * (zero cold-start race), while seamlessly incorporating live connection
 * observations (including GEOIP / IP-CIDR / dynamic rules) from ws:///connections.
 *
 * Pure & synchronous — no browser APIs, 100% unit-testable.
 */

import type { SiteGroupLookup } from "@/shared/site-groups/matcher";
import { NO_SITE_GROUPS } from "@/shared/site-groups/matcher";
import { hostToASCII } from "@/shared/utils/idn";
import type {
  CompiledRuleSet,
  MihomoMode,
  MihomoProxyInfo,
  MihomoRuleEntry,
  ObservedHostRoute,
  ResolvedProxyRoute,
  SerializedRuleSet,
} from "./types";

const BUILTIN_DIRECT_NAMES = new Set(["DIRECT", "PASS"]);
const BUILTIN_REJECT_NAMES = new Set(["REJECT", "REJECT-DROP"]);
const GROUP_TYPES = new Set([
  "Selector",
  "URLTest",
  "Fallback",
  "LoadBalance",
  "Relay",
  "Smart",
]);

/** Normalize a hostname from URL or Mihomo metadata to lowercase ASCII without port/dot. */
export function normalizeRouteHost(raw: string | undefined | null): string | null {
  if (!raw || typeof raw !== "string") return null;
  let host = raw.trim().toLowerCase();
  if (!host) return null;
  // Strip IPv6 brackets or trailing :port if present in metadata
  if (host.startsWith("[")) {
    const end = host.indexOf("]");
    if (end !== -1) host = host.slice(1, end);
  } else {
    const colon = host.indexOf(":");
    if (colon !== -1 && host.indexOf(":", colon + 1) === -1) {
      host = host.slice(0, colon);
    }
  }
  if (host.endsWith(".")) host = host.slice(0, -1);
  if (!host) return null;
  // Keep raw IPv4/IPv6 as-is; convert IDN domains to ASCII punycode
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(":")) {
    return host;
  }
  return hostToASCII(host) ?? host;
}

/** Extract normalized hostname from a URL string. */
export function hostFromUrl(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return normalizeRouteHost(parsed.hostname);
  } catch {
    return null;
  }
}

/** True for localhost, loopback, RFC1918 private IPv4, link-local, or .local/.lan hosts. */
export function isPrivateOrLanHost(host: string): boolean {
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".lan") ||
    host.endsWith(".home.arpa") ||
    host === "::1"
  ) {
    return true;
  }
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 169 && b === 254) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT / Tailscale
  return false;
}

export function isDirectTarget(name: string): boolean {
  return BUILTIN_DIRECT_NAMES.has(name.toUpperCase());
}

export function isRejectTarget(name: string): boolean {
  return BUILTIN_REJECT_NAMES.has(name.toUpperCase());
}

export function isProxyGroupType(type: string): boolean {
  return GROUP_TYPES.has(type);
}

/**
 * Recursively dereference a policy group name to its current final leaf node.
 * Guards against cycles and handles DIRECT / REJECT / COMPATIBLE cleanly.
 */
export function resolveLeafProxy(
  target: string,
  proxies: Readonly<Record<string, MihomoProxyInfo>>
): { leafNode: string; isDirect: boolean; isReject: boolean } {
  let current = target;
  const visited = new Set<string>();

  for (let depth = 0; depth < 32; depth++) {
    if (!current || isDirectTarget(current)) {
      return { leafNode: "DIRECT", isDirect: true, isReject: false };
    }
    if (isRejectTarget(current)) {
      return { leafNode: current.toUpperCase(), isDirect: false, isReject: true };
    }
    if (current.toUpperCase() === "COMPATIBLE") {
      return { leafNode: "DIRECT", isDirect: true, isReject: false };
    }
    if (visited.has(current)) {
      break;
    }
    visited.add(current);

    const entry = proxies[current];
    if (!entry || !entry.now || !isProxyGroupType(entry.type)) {
      return { leafNode: current, isDirect: false, isReject: false };
    }
    current = entry.now;
  }

  return {
    leafNode: current || "DIRECT",
    isDirect: isDirectTarget(current),
    isReject: isRejectTarget(current),
  };
}

/**
 * Compile a serialized RuleSet (from Companion Bridge or storage) into fast lookup Sets.
 */
export function compileSerializedRuleSet(raw: SerializedRuleSet): CompiledRuleSet {
  return {
    name: raw.name,
    behavior: raw.behavior,
    exactDomains: new Set(raw.exactDomains.map((d) => d.toLowerCase())),
    suffixDomains: new Set(raw.suffixDomains.map((d) => d.toLowerCase())),
    keywords: raw.keywords.map((k) => k.toLowerCase()).filter(Boolean),
    ruleCount: raw.ruleCount,
  };
}

/**
 * Match `hostname` against a compiled Mihomo rule-set.
 * Checks exact domains, every dot-suffix label of hostname, and domain keywords.
 */
export function matchCompiledRuleSet(hostname: string, ruleSet: CompiledRuleSet): boolean {
  if (ruleSet.exactDomains.has(hostname)) return true;
  if (ruleSet.suffixDomains.size > 0) {
    let cursor = hostname;
    while (cursor.length > 0) {
      if (ruleSet.suffixDomains.has(cursor)) return true;
      const dot = cursor.indexOf(".");
      if (dot === -1) break;
      cursor = cursor.slice(dot + 1);
    }
  }
  for (const kw of ruleSet.keywords) {
    if (hostname.includes(kw)) return true;
  }
  return false;
}

/**
 * Built-in fallback hints used ONLY when Companion Bridge has not supplied
 * the exact local ruleset file. Maps common community rule-set names to
 * built-in geosite tokens and well-known domains so pure-extension mode still
 * pre-classifies major services accurately before the first network packet.
 */
const CN_DIRECT_DOMAINS = [
  "cn",
  "bilibili.com",
  "bilivideo.com",
  "hdslb.com",
  "baidu.com",
  "bdstatic.com",
  "taobao.com",
  "tmall.com",
  "alicdn.com",
  "aliyun.com",
  "aliyuncs.com",
  "alipay.com",
  "jd.com",
  "360buyimg.com",
  "qq.com",
  "wechat.com",
  "weixin.qq.com",
  "tencent.com",
  "zhihu.com",
  "zhimg.com",
  "xiaohongshu.com",
  "xhscdn.com",
  "douyin.com",
  "bytedance.com",
  "feishu.cn",
  "dingtalk.com",
  "weibo.com",
  "sina.com.cn",
  "163.com",
  "126.com",
  "csdn.net",
  "douban.com",
  "iqiyi.com",
  "youku.com",
  "meituan.com",
  "pinduoduo.com",
  "kuaishou.com",
  "mi.com",
  "huawei.com",
  "amap.com",
  "ctrip.com",
  "12306.cn",
];

const RULESET_FALLBACK_HINTS: Record<
  string,
  { geosites?: string[]; suffixes?: string[] }
> = {
  geositecn: { geosites: ["geosite:cn"], suffixes: CN_DIRECT_DOMAINS },
  direct_domain: { geosites: ["geosite:cn"], suffixes: CN_DIRECT_DOMAINS },
  chinadns_domain: { geosites: ["geosite:cn"], suffixes: CN_DIRECT_DOMAINS },
  china: { geosites: ["geosite:cn"], suffixes: CN_DIRECT_DOMAINS },
  cn: { geosites: ["geosite:cn"], suffixes: CN_DIRECT_DOMAINS },
  domestic: { geosites: ["geosite:cn"], suffixes: CN_DIRECT_DOMAINS },
  direct: { geosites: ["geosite:cn"], suffixes: CN_DIRECT_DOMAINS },
  finance: {
    suffixes: [
      "paypal.com",
      "stripe.com",
      "wise.com",
      "binance.com",
      "okx.com",
      "coinbase.com",
      "bybit.com",
      "kraken.com",
      "interactivebrokers.com",
    ],
  },
  private: { suffixes: ["local", "lan", "localhost"] },
  lan: { suffixes: ["local", "lan", "localhost"] },
  ai: {
    geosites: ["geosite:category-ai-!cn", "geosite:openai", "geosite:anthropic"],
    suffixes: [
      "openai.com",
      "chatgpt.com",
      "oaistatic.com",
      "oaiusercontent.com",
      "anthropic.com",
      "claude.ai",
      "claude.com",
      "gemini.google.com",
      "aistudio.google.com",
      "generativelanguage.googleapis.com",
      "perplexity.ai",
      "grok.com",
      "x.ai",
      "poe.com",
      "cursor.sh",
      "cursor.com",
      "copilot.microsoft.com",
      "midjourney.com",
    ],
  },
  openai: {
    geosites: ["geosite:openai"],
    suffixes: ["openai.com", "chatgpt.com", "oaistatic.com", "oaiusercontent.com"],
  },
  google: {
    geosites: ["geosite:google"],
    suffixes: ["google.com", "googleapis.com", "gstatic.com", "googleusercontent.com", "gmail.com", "youtube.com", "youtu.be", "ytimg.com", "googlevideo.com"],
  },
  youtube: {
    geosites: ["geosite:youtube"],
    suffixes: ["youtube.com", "youtu.be", "ytimg.com", "googlevideo.com"],
  },
  meta: {
    geosites: ["geosite:meta", "geosite:facebook", "geosite:instagram"],
    suffixes: ["facebook.com", "fb.com", "instagram.com", "threads.net", "whatsapp.com", "meta.com", "meta.ai"],
  },
  instagram: {
    geosites: ["geosite:instagram"],
    suffixes: ["instagram.com", "cdninstagram.com"],
  },
  discord: {
    geosites: ["geosite:discord"],
    suffixes: ["discord.com", "discord.gg", "discordapp.com", "discordapp.net"],
  },
  reddit: {
    geosites: ["geosite:reddit"],
    suffixes: ["reddit.com", "redd.it", "redditmedia.com", "redditstatic.com"],
  },
  telegram: {
    geosites: ["geosite:telegram"],
    suffixes: ["telegram.org", "t.me", "telegra.ph", "tdesktop.com"],
  },
  tiktok: {
    geosites: ["geosite:tiktok"],
    suffixes: ["tiktok.com", "tiktokv.com", "tiktokcdn.com", "musical.ly"],
  },
  line: {
    geosites: ["geosite:line"],
    suffixes: ["line.me", "line-apps.com", "line-scdn.net"],
  },
  twitter: {
    geosites: ["geosite:twitter"],
    suffixes: ["twitter.com", "x.com", "twimg.com", "t.co"],
  },
  netflix: {
    geosites: ["geosite:netflix"],
    suffixes: ["netflix.com", "nflxvideo.net", "nflximg.net"],
  },
  github: {
    geosites: ["geosite:github"],
    suffixes: ["github.com", "githubusercontent.com", "githubassets.com", "github.io"],
  },
  apple: {
    geosites: ["geosite:apple"],
    suffixes: ["apple.com", "icloud.com", "mzstatic.com"],
  },
  microsoft: {
    geosites: ["geosite:microsoft"],
    suffixes: ["microsoft.com", "live.com", "office.com", "bing.com", "msn.com"],
  },
  spotify: {
    geosites: ["geosite:spotify"],
    suffixes: ["spotify.com", "scdn.co"],
  },
  adobe: {
    geosites: ["geosite:adobe"],
    suffixes: ["adobe.com", "adobe.io"],
  },
};

function matchesSuffix(hostname: string, suffix: string): boolean {
  const s = suffix.toLowerCase().replace(/^\.+/, "");
  return hostname === s || hostname.endsWith(`.${s}`);
}

function matchFallbackRuleSetName(
  hostname: string,
  ruleSetName: string,
  siteGroups: SiteGroupLookup
): boolean {
  const normalized = ruleSetName.toLowerCase().replace(/[-_\s]no[-_\s]resolve$/i, "");
  const hint = RULESET_FALLBACK_HINTS[normalized];
  if (!hint) return false;
  if (hint.geosites) {
    for (const token of hint.geosites) {
      if (siteGroups.has(token, hostname)) return true;
    }
  }
  if (hint.suffixes) {
    for (const s of hint.suffixes) {
      if (matchesSuffix(hostname, s)) return true;
    }
  }
  return false;
}

/**
 * Evaluate Mihomo's ordered rules list against a normalized ASCII hostname.
 */
export function evaluateMihomoRules(
  hostname: string,
  rules: readonly MihomoRuleEntry[],
  proxies: Readonly<Record<string, MihomoProxyInfo>>,
  ruleSets: ReadonlyMap<string, CompiledRuleSet>,
  siteGroups: SiteGroupLookup = NO_SITE_GROUPS
): ResolvedProxyRoute | null {
  if (isPrivateOrLanHost(hostname)) {
    return {
      matched: true,
      isDirect: true,
      isReject: false,
      leafNode: "DIRECT",
      proxyGroup: "LAN",
      rule: "Lan",
      rulePayload: hostname,
      source: "lan",
    };
  }

  for (const rule of rules) {
    const type = rule.type;
    const payload = rule.payload ?? "";
    let hit = false;

    switch (type) {
      case "Domain":
      case "DOMAIN": {
        hit = hostname === payload.toLowerCase();
        break;
      }
      case "DomainSuffix":
      case "DOMAIN-SUFFIX": {
        hit = matchesSuffix(hostname, payload);
        break;
      }
      case "DomainKeyword":
      case "DOMAIN-KEYWORD": {
        hit = payload.length > 0 && hostname.includes(payload.toLowerCase());
        break;
      }
      case "DomainRegex":
      case "DOMAIN-REGEX": {
        if (payload.length > 0 && payload.length <= 256) {
          try {
            hit = new RegExp(payload, "i").test(hostname);
          } catch {
            hit = false;
          }
        }
        break;
      }
      case "GeoSite":
      case "GEOSITE": {
        const token = `geosite:${payload.toLowerCase()}`;
        hit = siteGroups.has(token, hostname);
        break;
      }
      case "RuleSet":
      case "RULE-SET": {
        const compiled = ruleSets.get(payload);
        if (compiled) {
          hit = matchCompiledRuleSet(hostname, compiled);
        } else {
          hit = matchFallbackRuleSetName(hostname, payload, siteGroups);
        }
        break;
      }
      case "Match":
      case "MATCH": {
        hit = true;
        break;
      }
      default:
        // IP-based rules (GeoIP, IPCIDR, ProcessName) cannot be evaluated offline
        // from a hostname alone; live ws:///connections observations cover them.
        hit = false;
        break;
    }

    if (hit) {
      const resolved = resolveLeafProxy(rule.proxy, proxies);
      return {
        matched: true,
        isDirect: resolved.isDirect,
        isReject: resolved.isReject,
        leafNode: resolved.leafNode,
        proxyGroup: rule.proxy,
        rule: type,
        rulePayload: payload,
        source: "rule",
      };
    }
  }

  return null;
}

/**
 * Master route resolver combining Mihomo mode, live observed connections (with
 * instant policy-group switch remapping), and pre-navigation rule evaluation.
 */
export function resolveRouteForHost(args: {
  hostname: string;
  mode: MihomoMode;
  proxies: Readonly<Record<string, MihomoProxyInfo>>;
  rules: readonly MihomoRuleEntry[];
  ruleSets: ReadonlyMap<string, CompiledRuleSet>;
  observedRoutes: ReadonlyMap<string, ObservedHostRoute>;
  siteGroups?: SiteGroupLookup;
  /** Maximum age for observed route entries (default 30 minutes). */
  observedTtlMs?: number;
  nowMs?: number;
}): ResolvedProxyRoute | null {
  const {
    hostname,
    mode,
    proxies,
    rules,
    ruleSets,
    observedRoutes,
    siteGroups = NO_SITE_GROUPS,
    observedTtlMs = 30 * 60 * 1000,
    nowMs = Date.now(),
  } = args;

  if (isPrivateOrLanHost(hostname)) {
    return {
      matched: true,
      isDirect: true,
      isReject: false,
      leafNode: "DIRECT",
      proxyGroup: "LAN",
      rule: "Lan",
      rulePayload: hostname,
      source: "lan",
    };
  }

  if (mode === "direct") {
    return {
      matched: true,
      isDirect: true,
      isReject: false,
      leafNode: "DIRECT",
      proxyGroup: "DIRECT",
      rule: "Mode",
      rulePayload: "direct",
      source: "direct-mode",
    };
  }

  if (mode === "global") {
    const resolved = resolveLeafProxy("GLOBAL", proxies);
    return {
      matched: true,
      isDirect: resolved.isDirect,
      isReject: resolved.isReject,
      leafNode: resolved.leafNode,
      proxyGroup: "GLOBAL",
      rule: "Mode",
      rulePayload: "global",
      source: "global",
    };
  }

  // Rule mode:
  // 1. Check live observed route from Mihomo /connections (captures GeoIP, IPCIDR,
  //    exact RuleSet matches, etc.). If the policy group it matched was since
  //    switched to another node by the user, dynamically remap to the group's
  //    NEW leaf node immediately!
  const observed = observedRoutes.get(hostname);
  if (observed && nowMs - observed.updatedAt <= observedTtlMs) {
    // Re-evaluate switchable policy groups FIRST against current `proxies`
    // snapshot so switching a group between DIRECT and a proxy node (or between
    // two nodes) in Clash Verge updates every cached host immediately!
    if (
      observed.proxyGroup &&
      !isDirectTarget(observed.proxyGroup) &&
      !isRejectTarget(observed.proxyGroup) &&
      proxies[observed.proxyGroup]
    ) {
      const fresh = resolveLeafProxy(observed.proxyGroup, proxies);
      return {
        matched: true,
        isDirect: fresh.isDirect,
        isReject: fresh.isReject,
        leafNode: fresh.leafNode,
        proxyGroup: observed.proxyGroup,
        rule: observed.rule,
        rulePayload: observed.rulePayload,
        source: "observed",
      };
    }

    return {
      matched: true,
      isDirect: observed.isDirect,
      isReject: observed.isReject,
      leafNode: observed.leafNode,
      proxyGroup: observed.proxyGroup,
      rule: observed.rule,
      rulePayload: observed.rulePayload,
      source: "observed",
    };
  }

  // 2. Pre-navigation rule evaluation (zero cold-start race!)
  return evaluateMihomoRules(hostname, rules, proxies, ruleSets, siteGroups);
}
