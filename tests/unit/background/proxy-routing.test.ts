import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { DEFAULT_SETTINGS, type Settings } from "@/shared/types/settings";
import {
  _resetProxyRoutingStateForTest,
  buildTabRoutingInsight,
  handleConnectionsFrame,
  pollProxyTopologyIfStale,
  setProxyRoutingChangeHandler,
  syncProxyRouting,
} from "@/background/proxy-routing";
import { buildPagePayload } from "@/background/page-payload";
import { buildFullEngineOverridesForTab } from "@/background/debugger-spoof";
import { planAcceptLanguageRules, resolveAcceptLanguageFor } from "@/background/accept-language";
import { holdTab, revertAndDetachTab, TabSessionTracker, type DebuggerLike } from "@/background/debugger-sessions";

function makeProxySettings(overrides: Partial<Settings> = {}): Settings {
  return {
    ...DEFAULT_SETTINGS,
    enabled: true,
    webrtcProtection: true,
    debuggerModeEnabled: true,
    localeSpoofing: { mode: "match" },
    proxyRouting: {
      ...DEFAULT_SETTINGS.proxyRouting,
      enabled: true,
      controllerUrl: "http://127.0.0.1:9097",
      secret: "test-secret",
      bridgeUrl: "http://127.0.0.1:19098",
      bridgeToken: "",
      bypassDirect: true,
      bypassWebrtcOnDirect: true,
      filterSpeechVoices: true,
      nodeOverrides: {},
    },
    ...overrides,
  };
}

function mockMihomoFetch(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn((input: string | URL) => {
      const url = String(input);
      if (url.endsWith("/version")) {
        return Promise.resolve(
          new Response(JSON.stringify({ version: "v1.19.33", meta: true }), { status: 200 })
        );
      }
      if (url.endsWith("/configs")) {
        return Promise.resolve(new Response(JSON.stringify({ mode: "rule" }), { status: 200 }));
      }
      if (url.endsWith("/proxies")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              proxies: {
                AI: { name: "AI", type: "Selector", now: "Japan" },
                Google: { name: "Google", type: "Selector", now: "United States" },
                Final: { name: "Final", type: "Selector", now: "Hong Kong" },
                Japan: { name: "Japan", type: "Selector", now: "🇯🇵 沪日IEPL-01" },
                "United States": { name: "United States", type: "Selector", now: "🇺🇸 洛杉矶-01" },
                "Hong Kong": { name: "Hong Kong", type: "Selector", now: "🇭🇰 香港专线-01" },
              },
            }),
            { status: 200 }
          )
        );
      }
      if (url.endsWith("/rules")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              rules: [
                { type: "RuleSet", payload: "GeositeCN", proxy: "DIRECT" },
                { type: "RuleSet", payload: "AI", proxy: "AI" },
                { type: "RuleSet", payload: "Google", proxy: "Google" },
                { type: "Match", payload: "", proxy: "Final" },
              ],
            }),
            { status: 200 }
          )
        );
      }
      if (url.endsWith("/health")) {
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true, ruleSetCount: 2, probeReady: true }), {
            status: 200,
          })
        );
      }
      if (url.endsWith("/rulesets")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              ruleSets: [
                {
                  name: "GeositeCN",
                  behavior: "domain",
                  exactDomains: [],
                  suffixDomains: ["bilibili.com"],
                  keywords: [],
                  ruleCount: 1,
                },
                {
                  name: "AI",
                  behavior: "classical",
                  exactDomains: [],
                  suffixDomains: ["chatgpt.com"],
                  keywords: [],
                  ruleCount: 1,
                },
                {
                  name: "Google",
                  behavior: "classical",
                  exactDomains: [],
                  suffixDomains: ["google.com"],
                  keywords: [],
                  ruleCount: 1,
                },
              ],
            }),
            { status: 200 }
          )
        );
      }
      return Promise.resolve(new Response("Not Found", { status: 404 }));
    })
  );
}

beforeEach(() => {
  _resetProxyRoutingStateForTest();
  mockMihomoFetch();
});

afterEach(() => {
  _resetProxyRoutingStateForTest();
  vi.unstubAllGlobals();
});

describe("split-tunnel proxy routing end-to-end integration", () => {
  test("each tab gets a different location, timezone, locale, Accept-Language, and engine CDP override based on Clash rules", async () => {
    const settings = makeProxySettings();
    const status = await syncProxyRouting(settings, {
      triggerProbes: false,
      notifyOnChange: false,
    });
    expect(status.connected).toBe(true);
    expect(status.bridgeConnected).toBe(true);
    expect(status.bridgeRuleSetCount).toBe(3);

    // 1. chatgpt.com -> AI -> Japan (Asia/Tokyo, ja-JP)
    const aiPayload = await buildPagePayload(settings, "https://chatgpt.com/");
    expect(aiPayload.enabled).toBe(true);
    expect(aiPayload.timezone?.identifier).toBe("Asia/Tokyo");
    expect(aiPayload.locale?.tag).toBe("ja-JP");
    expect(aiPayload.webrtcProtection).toBe(true);
    expect(aiPayload.locale?.filterVoices).toBeUndefined();

    const noSpeechSettings = makeProxySettings({
      proxyRouting: { ...settings.proxyRouting!, filterSpeechVoices: false },
    });
    const noSpeechPayload = await buildPagePayload(noSpeechSettings, "https://chatgpt.com/");
    expect(noSpeechPayload.locale?.filterVoices).toBe(false);

    // 2. google.com -> Google -> US Los Angeles (America/Los_Angeles, en-US)
    const usPayload = await buildPagePayload(settings, "https://www.google.com/");
    expect(usPayload.enabled).toBe(true);
    expect(usPayload.timezone?.identifier).toBe("America/Los_Angeles");
    expect(usPayload.locale?.tag).toBe("en-US");
    expect(usPayload.webrtcProtection).toBe(true);

    // 3. github.com -> Match -> Final -> Hong Kong (Asia/Hong_Kong, zh-HK)
    const hkPayload = await buildPagePayload(settings, "https://github.com/");
    expect(hkPayload.enabled).toBe(true);
    expect(hkPayload.timezone?.identifier).toBe("Asia/Hong_Kong");
    expect(hkPayload.locale?.tag).toMatch(/^zh-HK/i);

    // 4. bilibili.com -> GeositeCN -> DIRECT -> bypassed + WebRTC allowed!
    const cnPayload = await buildPagePayload(settings, "https://www.bilibili.com/");
    expect(cnPayload.enabled).toBe(false);
    expect(cnPayload.webrtcProtection).toBe(false);

    // Engine-level full CDP overrides (Timezone + Locale + Geolocation)
    const aiEngine = buildFullEngineOverridesForTab(settings, "https://chatgpt.com/");
    expect(aiEngine?.timezoneId).toBe("Asia/Tokyo");
    expect(aiEngine?.locale).toBe("ja-JP");
    expect(aiEngine?.geolocation?.latitude).toBeCloseTo(35.6762, 2);
    expect(buildFullEngineOverridesForTab(settings, "https://www.bilibili.com/")).toBeNull();

    // Accept-Language DNR per-tab plan never attaches a global rule onto DIRECT tabs
    expect(resolveAcceptLanguageFor(settings, "https://chatgpt.com/")).toMatch(/^ja-JP/);
    expect(resolveAcceptLanguageFor(settings, "https://www.google.com/")).toMatch(/^en-US/);
    expect(resolveAcceptLanguageFor(settings, "https://www.bilibili.com/")).toBeNull();

    const dnrPlan = planAcceptLanguageRules(settings, [
      { id: 1, url: "https://chatgpt.com/" },
      { id: 2, url: "https://www.google.com/" },
      { id: 3, url: "https://www.bilibili.com/" },
    ]);
    // Tab 3 (DIRECT) must NOT appear in any Accept-Language override rule, and no wildcard rule exists
    expect(dnrPlan.some((r) => "urlFilter" in r.condition)).toBe(false);
    expect(dnrPlan.flatMap((r) => ("tabIds" in r.condition ? r.condition.tabIds : []))).toEqual(
      expect.arrayContaining([1, 2])
    );
    expect(dnrPlan.flatMap((r) => ("tabIds" in r.condition ? r.condition.tabIds : []))).not.toContain(
      3
    );
  });

  test("live ws:///connections frame captures GEOIP/sniffHost routes for domains outside rule-sets", async () => {
    const settings = makeProxySettings();
    await syncProxyRouting(settings, { triggerProbes: false, notifyOnChange: false });

    handleConnectionsFrame(
      JSON.stringify({
        connections: [
          {
            metadata: { host: "", sniffHost: "domestic-geoip.example" },
            chains: ["DIRECT"],
            rule: "GeoIP",
            rulePayload: "cn",
          },
        ],
      })
    );

    const payload = await buildPagePayload(settings, "https://domestic-geoip.example/");
    expect(payload.enabled).toBe(false);
    expect(payload.webrtcProtection).toBe(false);
  });

  test("triple CDP holdTab & revertAndDetachTab send and clear timezone, locale, and geolocation", async () => {
    const calls: Array<{ method: string; params: Record<string, unknown> | undefined }> = [];
    const attach = vi.fn(() => Promise.resolve(undefined));
    const detach = vi.fn(() => Promise.resolve(undefined));
    const sendCommand = vi.fn(
      (
        _target: ChromeDebugger.DebuggerSession,
        method: string,
        params?: Record<string, unknown>
      ) => {
        calls.push({ method, params });
        return Promise.resolve(undefined);
      }
    );
    const dbg: DebuggerLike = { attach, detach, sendCommand };
    const tracker = new TabSessionTracker();
    const gen1 = tracker.begin(10);

    await holdTab(
      dbg,
      tracker,
      10,
      "Asia/Tokyo",
      gen1,
      { protocolVersion: "1.3", childSessions: false },
      1,
      "ja-JP",
      { latitude: 35.6762, longitude: 139.6503, accuracy: 45 }
    );

    expect(calls).toEqual(
      expect.arrayContaining([
        { method: "Emulation.setTimezoneOverride", params: { timezoneId: "Asia/Tokyo" } },
        { method: "Emulation.setLocaleOverride", params: { locale: "ja-JP" } },
        {
          method: "Emulation.setGeolocationOverride",
          params: { latitude: 35.6762, longitude: 139.6503, accuracy: 45 },
        },
      ])
    );

    calls.length = 0;
    const gen2 = tracker.begin(10);
    await revertAndDetachTab(dbg, tracker, 10, gen2, 2);

    expect(calls).toEqual(
      expect.arrayContaining([
        { method: "Emulation.setTimezoneOverride", params: { timezoneId: "" } },
        { method: "Emulation.setLocaleOverride", params: { locale: "" } },
        { method: "Emulation.clearGeolocationOverride", params: {} },
      ])
    );
    expect(detach).toHaveBeenCalledWith({ tabId: 10 });
  });

  test("live ws:///connections ignores GeoSpoof-Probe chains so probing never pollutes observed routes", async () => {
    const settings = makeProxySettings();
    await syncProxyRouting(settings, { triggerProbes: false, notifyOnChange: false });

    handleConnectionsFrame(
      JSON.stringify({
        connections: [
          {
            metadata: { host: "checkip.amazonaws.com" },
            chains: ["🇯🇵 沪日IEPL-01", "GeoSpoof-Probe"],
            rule: "Match",
            rulePayload: "",
          },
        ],
      })
    );

    // checkip.amazonaws.com should still fall through to Match -> Final -> Hong Kong, NOT Tokyo!
    const payload = await buildPagePayload(settings, "https://checkip.amazonaws.com/");
    expect(payload.timezone?.identifier).toBe("Asia/Hong_Kong");
  });

  test("consistency auditor flags unaligned locale when Reported Language is off", async () => {
    const settings = makeProxySettings({ localeSpoofing: { mode: "off" } });
    await syncProxyRouting(settings, { triggerProbes: false, notifyOnChange: false });

    const insight = buildTabRoutingInsight(settings, "https://chatgpt.com/");
    expect(insight.proxyRoutingActive).toBe(true);
    expect(insight.warningCount).toBeGreaterThan(0);
    expect(insight.auditItems.find((i) => i.id === "locale")?.status).toBe("warn");
    expect(insight.auditItems.find((i) => i.id === "locale")?.action).toBe("enable_match_locale");
  });

  test("proxy closed enters calm auto-standby (zero errors, real local) and auto-resumes when proxy restarts", async () => {
    const settings = makeProxySettings({
      location: { latitude: 22.2842, longitude: 114.1759, accuracy: 45 },
      timezone: { identifier: "Asia/Hong_Kong", offset: 480, dstOffset: 0 },
    });
    const onChange = vi.fn(() => Promise.resolve());
    setProxyRoutingChangeHandler(onChange);

    // 1. Proxy running: chatgpt.com spoofs Japan
    await syncProxyRouting(settings, { triggerProbes: false, notifyOnChange: false });
    expect((await buildPagePayload(settings, "https://chatgpt.com/")).enabled).toBe(true);
    expect((await buildPagePayload(settings, "https://chatgpt.com/")).timezone?.identifier).toBe(
      "Asia/Tokyo"
    );

    // 2. Proxy closed: controller refuses connection -> smooth auto-standby
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new Error("Failed to fetch")))
    );
    const offlineStatus = await syncProxyRouting(settings, {
      triggerProbes: false,
      notifyOnChange: true,
    });
    expect(offlineStatus.connected).toBe(false);
    expect(onChange).toHaveBeenCalledTimes(1);

    // Must auto-pause spoofing & preserve real local signals (NOT leak stale Hong Kong!)
    const standbyPayload = await buildPagePayload(settings, "https://chatgpt.com/");
    expect(standbyPayload.enabled).toBe(false);
    expect(standbyPayload.webrtcProtection).toBe(false);
    expect(buildFullEngineOverridesForTab(settings, "https://chatgpt.com/")).toBeNull();
    expect(resolveAcceptLanguageFor(settings, "https://chatgpt.com/")).toBeNull();

    // Consistency audit reports calm standby with ZERO warnings
    const standbyInsight = buildTabRoutingInsight(settings, "https://chatgpt.com/");
    expect(standbyInsight.proxyRoutingActive).toBe(false);
    expect(standbyInsight.route?.rule).toBe("Standby");
    expect(standbyInsight.warningCount).toBe(0);
    expect(standbyInsight.auditItems[0]?.status).toBe("info");

    // 3. Proxy restarts: poll/sync reconnects and immediately restores split-tunnel spoofing
    mockMihomoFetch();
    const recovered = await pollProxyTopologyIfStale(settings);
    expect(recovered).toBe(true);
    expect(onChange).toHaveBeenCalledTimes(2);
    const resumedPayload = await buildPagePayload(settings, "https://chatgpt.com/");
    expect(resumedPayload.enabled).toBe(true);
    expect(resumedPayload.timezone?.identifier).toBe("Asia/Tokyo");
  });
});
