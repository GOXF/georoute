import { beforeEach, describe, expect, test, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_SETTINGS, type Settings } from "@/shared/types/settings";
import type { TabRoutingInsight } from "@/shared/proxy-routing/types";
import { loadSettings } from "@/popup/settings";

const POPUP_HTML = fs.readFileSync(
  path.join(__dirname, "../../../assets/popup.html"),
  "utf8"
);

function makeSettingsWithHongKongFallback(): Settings {
  return {
    ...DEFAULT_SETTINGS,
    enabled: true,
    onboardingCompleted: true,
    webrtcProtection: true,
    vpnSyncEnabled: true,
    location: { latitude: 22.2842, longitude: 114.1759, accuracy: 45 },
    timezone: { identifier: "Asia/Hong_Kong", offset: 480, dstOffset: 0 },
    locationName: {
      city: "Hong Kong",
      country: "Hong Kong",
      displayName: "Hong Kong",
    },
    proxyRouting: {
      ...DEFAULT_SETTINGS.proxyRouting!,
      enabled: true,
    },
  };
}

describe("Popup active-tab split-tunnel location display", () => {
  beforeEach(() => {
    document.documentElement.innerHTML = POPUP_HTML;
    document.documentElement.lang = "en";
    vi.mocked(browser.tabs.query).mockResolvedValue([
      { id: 1, url: "https://web.telegram.org/" } as browser.tabs.Tab,
    ]);
  });

  test("Main location card and Details view show active split-tunnel node instead of stale global fallback", async () => {
    const settings = makeSettingsWithHongKongFallback();
    const insight: TabRoutingInsight = {
      tabUrl: "https://web.telegram.org/",
      host: "web.telegram.org",
      proxyRoutingActive: true,
      route: {
        matched: true,
        isDirect: false,
        isReject: false,
        leafNode: "🇺🇸 US-Home-01",
        proxyGroup: "Telegram",
        rule: "RuleSet",
        rulePayload: "Telegram",
        source: "rule",
      },
      nodeGeo: {
        nodeName: "🇺🇸 US-Home-01",
        location: { latitude: 34.043, longitude: -117.7556, accuracy: 45 },
        timezone: { identifier: "America/Los_Angeles", offset: -480, dstOffset: 60 },
        locationName: {
          city: "Pomona",
          country: "United States",
          displayName: "Pomona, United States",
        },
        source: "probed",
        confidence: "exact",
        countryCode: "US",
        multiTimezoneCountry: false,
        updatedAt: Date.now(),
      },
      effectiveEnabled: true,
      effectiveTimezone: "America/Los_Angeles",
      effectiveLocale: "en-US",
      effectiveWebrtcBlocked: true,
      engineCdpActive: true,
      speechVoicesFiltered: true,
      auditItems: [],
      warningCount: 0,
    };

    vi.mocked(browser.runtime.sendMessage).mockImplementation((msg: unknown) => {
      const m = msg as { type?: string };
      if (m.type === "GET_SETTINGS") return Promise.resolve(settings);
      if (m.type === "GET_TAB_ROUTING_INSIGHT") return Promise.resolve(insight);
      if (m.type === "CHECK_TAB_INJECTION") return Promise.resolve({ injected: true, error: null });
      return Promise.resolve({});
    });

    await loadSettings();

    expect(document.getElementById("locationName")?.textContent).toBe("Pomona, United States");
    expect(document.getElementById("locationCoords")?.textContent).toBe("34.04300, -117.75560");
    expect(document.getElementById("detailLocation")?.textContent).toContain("Pomona, United States");
    expect(document.getElementById("detailLocation")?.textContent).toContain("34.043000");
    expect(document.getElementById("detailTimezone")?.textContent).toContain("America/Los_Angeles");
    // Sites tab "This site" card must also reflect the active split-tunnel exit instead of Hong Kong
    expect(document.querySelector("#thisSiteRow .site-row-value")?.textContent).toBe(
      "Pomona, United States"
    );
    expect(document.querySelector("#thisSiteRow .site-row-sub")?.textContent).toContain(
      "Split-Tunnel · Telegram"
    );
    // Unified Main toggle is ON (auto split-tunnel), manual picker & legacy Re-sync button both hidden
    expect((document.getElementById("vpnSyncToggle") as HTMLInputElement).checked).toBe(true);
    expect(document.querySelector('label[for="vpnSyncToggle"]')?.textContent).toBe(
      "Auto-Follow Split-Tunnel"
    );
    expect(document.getElementById("inputModeTabs")?.style.display).toBe("none");
    expect(document.getElementById("vpnSyncMode")?.style.display).toBe("none");
  });

  test("toggling unified switch OFF restores manual location display and city/coords picker", async () => {
    const settings: Settings = {
      ...makeSettingsWithHongKongFallback(),
      vpnSyncEnabled: false,
      proxyRouting: {
        ...DEFAULT_SETTINGS.proxyRouting!,
        enabled: false,
        configured: true,
      },
    };
    document.documentElement.lang = "zh-CN";
    const inactiveInsight: TabRoutingInsight = {
      tabUrl: "https://web.telegram.org/",
      host: "web.telegram.org",
      proxyRoutingActive: false,
      route: null,
      nodeGeo: null,
      effectiveEnabled: true,
      effectiveTimezone: "Asia/Hong_Kong",
      effectiveLocale: null,
      effectiveWebrtcBlocked: true,
      engineCdpActive: false,
      speechVoicesFiltered: false,
      auditItems: [],
      warningCount: 0,
    };

    vi.mocked(browser.runtime.sendMessage).mockImplementation((msg: unknown) => {
      const m = msg as { type?: string };
      if (m.type === "GET_SETTINGS") return Promise.resolve(settings);
      if (m.type === "GET_TAB_ROUTING_INSIGHT") return Promise.resolve(inactiveInsight);
      if (m.type === "CHECK_TAB_INJECTION") return Promise.resolve({ injected: true, error: null });
      return Promise.resolve({});
    });

    await loadSettings();

    expect((document.getElementById("vpnSyncToggle") as HTMLInputElement).checked).toBe(false);
    expect(document.querySelector('label[for="vpnSyncToggle"]')?.textContent).toBe("自动跟随分流");
    expect(document.getElementById("locationName")?.textContent).toBe("Hong Kong");
    expect(document.querySelector("#thisSiteRow .site-row-value")?.textContent).toBe("Hong Kong");
    expect(document.getElementById("inputModeTabs")?.style.display).not.toBe("none");
    expect(document.getElementById("searchMode")?.style.display).toBe("block");
    expect(document.getElementById("vpnSyncMode")?.style.display).toBe("none");
  });

  test("Main location card and Details view clearly show bypassed DIRECT state on domestic sites", async () => {
    const settings = makeSettingsWithHongKongFallback();
    document.documentElement.lang = "zh-CN";
    const insight: TabRoutingInsight = {
      tabUrl: "https://www.bilibili.com/",
      host: "www.bilibili.com",
      proxyRoutingActive: true,
      route: {
        matched: true,
        isDirect: true,
        isReject: false,
        leafNode: "DIRECT",
        proxyGroup: "DIRECT",
        rule: "RuleSet",
        rulePayload: "GeositeCN",
        source: "rule",
      },
      nodeGeo: null,
      effectiveEnabled: false,
      effectiveTimezone: null,
      effectiveLocale: null,
      effectiveWebrtcBlocked: false,
      engineCdpActive: false,
      speechVoicesFiltered: false,
      auditItems: [],
      warningCount: 0,
    };

    vi.mocked(browser.runtime.sendMessage).mockImplementation((msg: unknown) => {
      const m = msg as { type?: string };
      if (m.type === "GET_SETTINGS") return Promise.resolve(settings);
      if (m.type === "GET_TAB_ROUTING_INSIGHT") return Promise.resolve(insight);
      if (m.type === "CHECK_TAB_INJECTION") return Promise.resolve({ injected: true, error: null });
      return Promise.resolve({});
    });

    await loadSettings();

    expect(document.getElementById("locationName")?.textContent).toBe("直连本机（已自动旁路）");
    expect(document.getElementById("detailLocation")?.textContent).toContain("DIRECT");
    expect(document.getElementById("detailTimezone")?.textContent).toContain("DIRECT");
    expect(document.querySelector("#thisSiteRow .site-row-value")?.textContent).toBe("直连放行");
    expect(document.querySelector("#thisSiteRow .site-row-sub")?.textContent).toContain(
      "分流直连"
    );
  });

  test("Main, Sites, and Details show calm auto-standby when proxy software is closed", async () => {
    const settings = makeSettingsWithHongKongFallback();
    document.documentElement.lang = "zh-CN";
    const standbyInsight: TabRoutingInsight = {
      tabUrl: "https://web.telegram.org/",
      host: "web.telegram.org",
      proxyRoutingActive: false,
      route: {
        matched: true,
        isDirect: true,
        isReject: false,
        leafNode: "DIRECT",
        proxyGroup: "Proxy Offline",
        rule: "Standby",
        rulePayload: "Proxy not running",
        source: "standby",
      },
      nodeGeo: null,
      effectiveEnabled: false,
      effectiveTimezone: null,
      effectiveLocale: null,
      effectiveWebrtcBlocked: false,
      engineCdpActive: false,
      speechVoicesFiltered: false,
      auditItems: [
        {
          id: "routing",
          status: "info",
          title: "Proxy Offline (Auto-Standby)",
          detail: "Clash / Mihomo is not running — spoofing is automatically paused.",
        },
      ],
      warningCount: 0,
    };

    vi.mocked(browser.runtime.sendMessage).mockImplementation((msg: unknown) => {
      const m = msg as { type?: string };
      if (m.type === "GET_SETTINGS") return Promise.resolve(settings);
      if (m.type === "GET_TAB_ROUTING_INSIGHT") return Promise.resolve(standbyInsight);
      if (m.type === "CHECK_TAB_INJECTION") return Promise.resolve({ injected: true, error: null });
      return Promise.resolve({});
    });

    await loadSettings();

    expect(document.getElementById("locationName")?.textContent).toBe("代理未启动（自动休眠）");
    expect(document.querySelector("#thisSiteRow .site-row-value")?.textContent).toBe("自动休眠");
    expect(document.getElementById("detailLocation")?.textContent).toContain("Standby");
    expect(document.getElementById("detailTimezone")?.textContent).toContain("Standby");
  });
});
