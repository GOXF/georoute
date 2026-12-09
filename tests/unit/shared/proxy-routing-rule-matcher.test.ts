import { describe, expect, test } from "vitest";
import {
  compileSerializedRuleSet,
  evaluateMihomoRules,
  isPrivateOrLanHost,
  resolveLeafProxy,
  resolveRouteForHost,
} from "@/shared/proxy-routing/rule-matcher";
import type {
  CompiledRuleSet,
  MihomoProxyInfo,
  MihomoRuleEntry,
  ObservedHostRoute,
} from "@/shared/proxy-routing/types";

const PROXIES: Record<string, MihomoProxyInfo> = {
  AI: { name: "AI", type: "Selector", now: "Japan" },
  Google: { name: "Google", type: "Selector", now: "United States" },
  Final: { name: "Final", type: "Selector", now: "Hong Kong" },
  Japan: { name: "Japan", type: "Selector", now: "🇯🇵 沪日IEPL-01" },
  "United States": { name: "United States", type: "Selector", now: "🇺🇸 美国家宽-01" },
  "Hong Kong": { name: "Hong Kong", type: "Selector", now: "🇭🇰 香港专线-01" },
  "🇯🇵 沪日IEPL-01": { name: "🇯🇵 沪日IEPL-01", type: "Trojan" },
  "🇺🇸 美国家宽-01": { name: "🇺🇸 美国家宽-01", type: "Shadowsocks" },
  "🇭🇰 香港专线-01": { name: "🇭🇰 香港专线-01", type: "Trojan" },
};

const RULES: MihomoRuleEntry[] = [
  { type: "Domain", payload: "exact.direct.test", proxy: "DIRECT" },
  { type: "DomainSuffix", payload: "cn.example.org", proxy: "DIRECT" },
  { type: "RuleSet", payload: "GeositeCN", proxy: "DIRECT" },
  { type: "RuleSet", payload: "AI", proxy: "AI" },
  { type: "RuleSet", payload: "Google", proxy: "Google" },
  { type: "Match", payload: "", proxy: "Final" },
];

describe("proxy-routing rule-matcher", () => {
  test("recursively dereferences nested policy groups and guards against cycles", () => {
    expect(resolveLeafProxy("AI", PROXIES)).toEqual({
      leafNode: "🇯🇵 沪日IEPL-01",
      isDirect: false,
      isReject: false,
    });
    expect(resolveLeafProxy("DIRECT", PROXIES).isDirect).toBe(true);
    expect(resolveLeafProxy("REJECT", PROXIES).isReject).toBe(true);

    const cyclic: Record<string, MihomoProxyInfo> = {
      A: { name: "A", type: "Selector", now: "B" },
      B: { name: "B", type: "Selector", now: "A" },
    };
    expect(() => resolveLeafProxy("A", cyclic)).not.toThrow();
  });

  test("classifies localhost, RFC1918, Tailscale CGNAT, and .local hosts as LAN", () => {
    expect(isPrivateOrLanHost("localhost")).toBe(true);
    expect(isPrivateOrLanHost("127.0.0.1")).toBe(true);
    expect(isPrivateOrLanHost("192.168.1.10")).toBe(true);
    expect(isPrivateOrLanHost("100.64.10.1")).toBe(true);
    expect(isPrivateOrLanHost("router.local")).toBe(true);
    expect(isPrivateOrLanHost("chatgpt.com")).toBe(false);
  });

  test("evaluates rules top-to-bottom using compiled rule-sets from Companion Bridge", () => {
    const sets = new Map<string, CompiledRuleSet>([
      [
        "GeositeCN",
        compileSerializedRuleSet({
          name: "GeositeCN",
          behavior: "domain",
          exactDomains: [],
          suffixDomains: ["bilibili.com", "xiaohongshu.com"],
          keywords: [],
          ruleCount: 2,
        }),
      ],
      [
        "AI",
        compileSerializedRuleSet({
          name: "AI",
          behavior: "classical",
          exactDomains: [],
          suffixDomains: ["chatgpt.com", "claude.ai"],
          keywords: ["openai"],
          ruleCount: 3,
        }),
      ],
      [
        "Google",
        compileSerializedRuleSet({
          name: "Google",
          behavior: "classical",
          exactDomains: [],
          suffixDomains: ["google.com", "youtube.com"],
          keywords: [],
          ruleCount: 2,
        }),
      ],
    ]);

    const cn = evaluateMihomoRules("www.bilibili.com", RULES, PROXIES, sets);
    expect(cn?.isDirect).toBe(true);

    const ai = evaluateMihomoRules("chatgpt.com", RULES, PROXIES, sets);
    expect(ai?.proxyGroup).toBe("AI");
    expect(ai?.leafNode).toBe("🇯🇵 沪日IEPL-01");

    const google = evaluateMihomoRules("www.google.com", RULES, PROXIES, sets);
    expect(google?.proxyGroup).toBe("Google");
    expect(google?.leafNode).toBe("🇺🇸 美国家宽-01");

    const match = evaluateMihomoRules("github.com", RULES, PROXIES, sets);
    expect(match?.proxyGroup).toBe("Final");
    expect(match?.leafNode).toBe("🇭🇰 香港专线-01");
  });

  test("remaps cached observed host routes immediately when user switches a policy group node", () => {
    const observed = new Map<string, ObservedHostRoute>([
      [
        "api.openai.com",
        {
          host: "api.openai.com",
          leafNode: "🇯🇵 沪日IEPL-01",
          proxyGroup: "AI",
          rule: "RuleSet",
          rulePayload: "AI",
          isDirect: false,
          isReject: false,
          groupLeafAtObservation: "🇯🇵 沪日IEPL-01",
          updatedAt: Date.now(),
        },
      ],
    ]);

    // User switches AI group in Clash Verge from Japan -> United States!
    const switchedProxies: Record<string, MihomoProxyInfo> = {
      ...PROXIES,
      AI: { name: "AI", type: "Selector", now: "United States" },
    };

    const route = resolveRouteForHost({
      hostname: "api.openai.com",
      mode: "rule",
      proxies: switchedProxies,
      rules: RULES,
      ruleSets: new Map(),
      observedRoutes: observed,
    });

    expect(route?.source).toBe("observed");
    expect(route?.proxyGroup).toBe("AI");
    expect(route?.leafNode).toBe("🇺🇸 美国家宽-01");

    // Also verify switching a policy group FROM DIRECT TO a proxy node remaps cleanly!
    const directObserved = new Map<string, ObservedHostRoute>([
      [
        "switched.example.com",
        {
          host: "switched.example.com",
          leafNode: "DIRECT",
          proxyGroup: "AI",
          rule: "RuleSet",
          rulePayload: "AI",
          isDirect: true,
          isReject: false,
          groupLeafAtObservation: "DIRECT",
          updatedAt: Date.now(),
        },
      ],
    ]);
    const remapped = resolveRouteForHost({
      hostname: "switched.example.com",
      mode: "rule",
      proxies: PROXIES,
      rules: RULES,
      ruleSets: new Map(),
      observedRoutes: directObserved,
    });
    expect(remapped?.isDirect).toBe(false);
    expect(remapped?.leafNode).toBe("🇯🇵 沪日IEPL-01");
  });

  test("honors Mihomo direct and global modes", () => {
    const direct = resolveRouteForHost({
      hostname: "chatgpt.com",
      mode: "direct",
      proxies: PROXIES,
      rules: RULES,
      ruleSets: new Map(),
      observedRoutes: new Map(),
    });
    expect(direct?.isDirect).toBe(true);

    const globalProxies: Record<string, MihomoProxyInfo> = {
      ...PROXIES,
      GLOBAL: { name: "GLOBAL", type: "Selector", now: "🇯🇵 沪日IEPL-01" },
    };
    const globalRoute = resolveRouteForHost({
      hostname: "bilibili.com",
      mode: "global",
      proxies: globalProxies,
      rules: RULES,
      ruleSets: new Map(),
      observedRoutes: new Map(),
    });
    expect(globalRoute?.leafNode).toBe("🇯🇵 沪日IEPL-01");
    expect(globalRoute?.source).toBe("global");
  });
});
