/**
 * Popup UI controller for Split-Tunnel Proxy Routing (Mihomo / Clash)
 * and the active-tab Cross-Signal Consistency Auditor.
 *
 * Uses safe DOM construction (textContent / createElement — never innerHTML)
 * to preserve strict CSP and XSS safety.
 */

import type { Settings } from "@/shared/types/settings";
import type {
  GeocodeResponse,
  ProbeProxyNodeResponse,
  ProxyRoutingStatusResponse,
  TabRoutingInsightResponse,
} from "@/shared/types/messages";
import type { ConsistencyAuditItem, NodeLocationEntry } from "@/shared/proxy-routing/types";
import { clearChildren } from "./ui";
import { showPopupView } from "./views";
import { fitNavBar } from "./filters-nav";

let onSettingsChanged: (() => Promise<void>) | null = null;
let wired = false;
let splitTunnelConfigured = false;

/**
 * True when Clash / Mihomo split-tunnel routing has been configured, so the
 * Main-screen toggle acts as a clean Manual Location (off) ↔ Auto Split-Tunnel (on) switch.
 */
export function isSplitTunnelToggleMode(): boolean {
  return splitTunnelConfigured;
}

/** Toggle split-tunnel auto-follow directly from the Main-screen switch. */
export async function toggleSplitTunnelFromMain(enabled: boolean): Promise<void> {
  const toggle = document.getElementById("vpnSyncToggle") as HTMLInputElement | null;
  if (toggle) toggle.disabled = true;
  try {
    await browser.runtime.sendMessage({
      type: "SET_PROXY_ROUTING_SETTINGS",
      payload: { proxyRouting: { enabled } },
    });
    if (onSettingsChanged) await onSettingsChanged();
  } catch (err) {
    console.error("Failed to toggle split-tunnel mode:", err);
    if (toggle) toggle.checked = !enabled;
  } finally {
    if (toggle) toggle.disabled = false;
  }
}

/** Set callback invoked after proxy-routing actions mutate settings or state. */
export function setProxyRoutingUiReloadCallback(cb: () => Promise<void>): void {
  onSettingsChanged = cb;
}

/** Open the Split-Tunnel Proxy subscreen inside Settings. */
export function openProxyRoutingScreen(): void {
  const navBar = document.getElementById("settingsNavBar");
  const content = document.getElementById("advancedContent");
  const randomize = document.getElementById("randomizeScreen");
  const screen = document.getElementById("proxyRoutingScreen");
  if (!screen) return;

  if (navBar) navBar.hidden = true;
  if (content) content.hidden = true;
  if (randomize) randomize.hidden = true;
  screen.hidden = false;

  const subBar = screen.querySelector<HTMLElement>(".nav-bar");
  if (subBar) fitNavBar(subBar);
  document.getElementById("proxyRoutingTitle")?.focus();

  void refreshProxyRoutingScreen();
}

/** Return from the Split-Tunnel Proxy subscreen back to Settings root. */
export function resetProxyRoutingScreen(): void {
  const navBar = document.getElementById("settingsNavBar");
  const content = document.getElementById("advancedContent");
  const screen = document.getElementById("proxyRoutingScreen");
  if (screen) screen.hidden = true;
  if (navBar) navBar.hidden = false;
  if (content) content.hidden = false;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Wire static DOM listeners for the Split-Tunnel screen and row. Idempotent. */
export function initProxyRoutingControl(): void {
  if (wired) return;
  wired = true;

  const row = document.getElementById("proxyRoutingRow");
  if (row) {
    const open = () => openProxyRoutingScreen();
    row.addEventListener("click", open);
    row.addEventListener("keydown", (e: KeyboardEvent) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        open();
      }
    });
  }

  document.getElementById("proxyRoutingBack")?.addEventListener("click", () => {
    resetProxyRoutingScreen();
    document.getElementById("proxyRoutingRow")?.focus();
  });

  document.getElementById("proxyRoutingScreen")?.addEventListener("keydown", (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      resetProxyRoutingScreen();
      document.getElementById("proxyRoutingRow")?.focus();
    }
  });

  document.getElementById("mainProxyConfigBtn")?.addEventListener("click", () => {
    showPopupView("settings");
    openProxyRoutingScreen();
  });

  document.getElementById("proxySecretRevealBtn")?.addEventListener("click", (e) => {
    const input = document.getElementById("proxySecretInput") as HTMLInputElement | null;
    const btn = e.currentTarget as HTMLButtonElement | null;
    if (!input) return;
    const showing = input.type === "password";
    input.type = showing ? "text" : "password";
    if (btn) {
      btn.textContent = showing ? "Hide" : "Show";
      btn.setAttribute("aria-pressed", String(showing));
    }
  });

  document.getElementById("proxySaveSyncBtn")?.addEventListener("click", () => {
    void saveAndSyncFromForm();
  });

  document.getElementById("proxyProbeAllBtn")?.addEventListener("click", () => {
    void probeAllActiveNodes();
  });

  // Immediate save on toggles for smooth UX
  for (const id of [
    "proxyRoutingEnabledToggle",
    "proxyBypassDirectToggle",
    "proxyBypassWebrtcToggle",
    "proxyFilterSpeechToggle",
  ]) {
    document.getElementById(id)?.addEventListener("change", () => {
      void saveAndSyncFromForm();
    });
  }
}

/** Populate form inputs and Settings row summary from loaded Settings. */
export function restoreProxyRoutingControl(settings: Settings): void {
  const cfg = settings.proxyRouting;
  splitTunnelConfigured = Boolean(
    cfg && (cfg.enabled || cfg.configured === true || cfg.secret.trim().length > 0)
  );
  if (!cfg) return;

  const enabledToggle = document.getElementById(
    "proxyRoutingEnabledToggle"
  ) as HTMLInputElement | null;
  const controllerInput = document.getElementById("proxyControllerInput") as HTMLInputElement | null;
  const secretInput = document.getElementById("proxySecretInput") as HTMLInputElement | null;
  const bridgeUrlInput = document.getElementById("proxyBridgeUrlInput") as HTMLInputElement | null;
  const bridgeTokenInput = document.getElementById(
    "proxyBridgeTokenInput"
  ) as HTMLInputElement | null;
  const bypassDirect = document.getElementById(
    "proxyBypassDirectToggle"
  ) as HTMLInputElement | null;
  const bypassWebrtc = document.getElementById(
    "proxyBypassWebrtcToggle"
  ) as HTMLInputElement | null;
  const filterSpeech = document.getElementById(
    "proxyFilterSpeechToggle"
  ) as HTMLInputElement | null;

  if (enabledToggle) enabledToggle.checked = cfg.enabled;
  if (controllerInput && document.activeElement !== controllerInput) {
    controllerInput.value = cfg.controllerUrl;
  }
  if (secretInput && document.activeElement !== secretInput) {
    secretInput.value = cfg.secret;
  }
  if (bridgeUrlInput && document.activeElement !== bridgeUrlInput) {
    bridgeUrlInput.value = cfg.bridgeUrl;
  }
  if (bridgeTokenInput && document.activeElement !== bridgeTokenInput) {
    bridgeTokenInput.value = cfg.bridgeToken;
  }
  if (bypassDirect) bypassDirect.checked = cfg.bypassDirect;
  if (bypassWebrtc) bypassWebrtc.checked = cfg.bypassWebrtcOnDirect;
  if (filterSpeech) filterSpeech.checked = cfg.filterSpeechVoices;

  const rowValue = document.getElementById("proxyRoutingRowValue");
  if (rowValue) {
    rowValue.textContent = cfg.enabled ? "On" : "Off";
  }
}

async function saveAndSyncFromForm(): Promise<void> {
  const statusEl = document.getElementById("proxySyncFeedback");
  const saveBtn = document.getElementById("proxySaveSyncBtn") as HTMLButtonElement | null;

  const enabled =
    (document.getElementById("proxyRoutingEnabledToggle") as HTMLInputElement | null)?.checked ??
    false;
  const controllerUrl =
    (document.getElementById("proxyControllerInput") as HTMLInputElement | null)?.value.trim() ??
    "";
  const secret =
    (document.getElementById("proxySecretInput") as HTMLInputElement | null)?.value.trim() ?? "";
  const bridgeUrl =
    (document.getElementById("proxyBridgeUrlInput") as HTMLInputElement | null)?.value.trim() ?? "";
  const bridgeToken =
    (document.getElementById("proxyBridgeTokenInput") as HTMLInputElement | null)?.value.trim() ??
    "";
  const bypassDirect =
    (document.getElementById("proxyBypassDirectToggle") as HTMLInputElement | null)?.checked ??
    true;
  const bypassWebrtcOnDirect =
    (document.getElementById("proxyBypassWebrtcToggle") as HTMLInputElement | null)?.checked ??
    true;
  const filterSpeechVoices =
    (document.getElementById("proxyFilterSpeechToggle") as HTMLInputElement | null)?.checked ??
    true;

  if (saveBtn) saveBtn.disabled = true;
  if (statusEl) {
    statusEl.hidden = false;
    statusEl.textContent = "Syncing with Mihomo / Clash…";
  }

  try {
    const resp = (await browser.runtime.sendMessage({
      type: "SET_PROXY_ROUTING_SETTINGS",
      payload: {
        proxyRouting: {
          enabled,
          controllerUrl,
          secret,
          bridgeUrl,
          bridgeToken,
          bypassDirect,
          bypassWebrtcOnDirect,
          filterSpeechVoices,
        },
      },
    })) as { success?: boolean; status?: ProxyRoutingStatusResponse; error?: string };

    if (resp?.status) {
      renderProxyStatus(resp.status);
    }
    if (statusEl) {
      if (resp?.error) {
        statusEl.textContent = `Save failed: ${resp.error}`;
      } else if (!enabled) {
        statusEl.textContent = "Split-tunnel proxy routing disabled.";
      } else if (resp?.status?.connected) {
        statusEl.textContent = `Connected to Mihomo ${resp.status.mihomoVersion ?? ""} (${(resp.status.mode ?? "rule").toUpperCase()})`;
      } else {
        statusEl.textContent =
          "Saved (Auto-Standby: proxy not running right now — will connect automatically when Clash / Mihomo starts).";
      }
    }
    if (onSettingsChanged) await onSettingsChanged();
  } catch (err) {
    if (statusEl) {
      statusEl.textContent = `Error: ${err instanceof Error ? err.message : String(err)}`;
    }
  } finally {
    if (saveBtn) saveBtn.disabled = false;
  }
}

/** Fetch fresh status from background and update the Split-Tunnel subscreen. */
export async function refreshProxyRoutingScreen(): Promise<void> {
  try {
    const status = (await browser.runtime.sendMessage({
      type: "GET_PROXY_ROUTING_STATUS",
    })) as ProxyRoutingStatusResponse;
    if (status) renderProxyStatus(status);
  } catch {
    /* ignore */
  }
}

function renderProxyStatus(status: ProxyRoutingStatusResponse): void {
  const rowValue = document.getElementById("proxyRoutingRowValue");
  if (rowValue) {
    rowValue.textContent = !status.enabled
      ? "Off"
      : status.connected
        ? (status.mode ?? "rule").toUpperCase()
        : "Standby";
  }

  const badge = document.getElementById("proxyStatusSummary");
  if (badge) {
    clearChildren(badge);
    const pill = el(
      "div",
      `proxy-status-pill ${!status.enabled ? "is-off" : status.connected ? "is-ok" : "is-off"}`
    );
    if (!status.enabled) {
      pill.textContent = "Disabled";
    } else if (status.connected) {
      const wsTag = status.wsConnected ? "WS Live" : "Polling";
      const bridgeTag = status.bridgeConnected
        ? status.probeReady
          ? `Companion Bridge: ${status.bridgeRuleSetCount} rulesets · Exit-IP Probe Ready`
          : `Companion Bridge: ${status.bridgeRuleSetCount} rulesets`
        : "Standalone mode (direct Mihomo connection · no companion script needed)";
      pill.appendChild(
        el(
          "div",
          "proxy-status-line",
          `● Mihomo ${status.mihomoVersion ?? ""} · ${(status.mode ?? "rule").toUpperCase()} · ${status.ruleCount} rules · ${wsTag}`
        )
      );
      pill.appendChild(el("div", "proxy-status-sub", bridgeTag));
    } else {
      pill.appendChild(el("div", "proxy-status-line", "⏸ Standby — Proxy not running"));
      pill.appendChild(
        el(
          "div",
          "proxy-status-sub",
          "Spoofing is auto-paused (real local signals preserved). Resumes automatically when Clash / Mihomo starts."
        )
      );
    }
    badge.appendChild(pill);
  }

  const probeAllBtn = document.getElementById("proxyProbeAllBtn") as HTMLButtonElement | null;
  if (probeAllBtn) {
    probeAllBtn.hidden = !status.enabled || !status.connected || !status.probeReady;
    probeAllBtn.disabled = status.probingNodes.length > 0;
  }

  renderActiveNodesList(status);
}

function renderActiveNodesList(status: ProxyRoutingStatusResponse): void {
  const container = document.getElementById("proxyNodesList");
  if (!container) return;
  clearChildren(container);

  if (!status.enabled || !status.connected) {
    container.appendChild(
      el(
        "div",
        "proxy-nodes-empty",
        status.enabled
          ? "Connect to Clash / Mihomo controller to inspect active exit nodes."
          : "Enable Split-Tunnel Proxy to follow your Clash / Mihomo routing."
      )
    );
    return;
  }

  if (status.activeNodes.length === 0) {
    container.appendChild(el("div", "proxy-nodes-empty", "No active proxy exit nodes found."));
    return;
  }

  for (const node of status.activeNodes) {
    container.appendChild(buildNodeCard(node, status));
  }
}

function buildNodeCard(
  node: NodeLocationEntry,
  status: ProxyRoutingStatusResponse
): HTMLElement {
  const card = el("div", "proxy-node-card");

  const top = el("div", "proxy-node-top");
  top.appendChild(el("span", "proxy-node-name", node.nodeName));

  const badgeText =
    node.source === "probed"
      ? "Exact IP"
      : node.source === "manual"
        ? "Manual"
        : node.multiTimezoneCountry
          ? "⚠ Multi-TZ Guess"
          : "Inferred";
  const badgeClass =
    node.source === "probed" || node.source === "manual"
      ? "proxy-tag is-ok"
      : node.multiTimezoneCountry
        ? "proxy-tag is-warn"
        : "proxy-tag is-info";
  top.appendChild(el("span", badgeClass, badgeText));
  card.appendChild(top);

  const placeText = `${node.locationName?.displayName ?? "Unknown"} · ${node.timezone.identifier}${node.exitIp ? ` · ${node.exitIp}` : ""}`;
  card.appendChild(el("div", "proxy-node-meta", placeText));

  const actions = el("div", "proxy-node-actions");

  if (status.probeReady) {
    const isProbing = status.probingNodes.includes(node.nodeName);
    const probeBtn = el(
      "button",
      "proxy-mini-btn",
      isProbing ? "Probing…" : "Probe Exit IP"
    );
    probeBtn.type = "button";
    probeBtn.disabled = isProbing;
    probeBtn.addEventListener("click", () => {
      void probeSingleNode(node.nodeName, probeBtn);
    });
    actions.appendChild(probeBtn);
  }

  const editBtn = el("button", "proxy-mini-btn", "Set City");
  editBtn.type = "button";
  actions.appendChild(editBtn);

  if (node.source === "manual") {
    const resetBtn = el("button", "proxy-mini-btn is-danger", "Reset");
    resetBtn.type = "button";
    resetBtn.addEventListener("click", () => {
      void (async () => {
        await browser.runtime.sendMessage({
          type: "REMOVE_NODE_LOCATION_OVERRIDE",
          payload: { nodeName: node.nodeName },
        });
        await refreshProxyRoutingScreen();
        if (onSettingsChanged) await onSettingsChanged();
      })();
    });
    actions.appendChild(resetBtn);
  }

  card.appendChild(actions);

  // Inline city picker drawer (hidden until "Set City" clicked)
  const picker = el("div", "proxy-node-picker");
  picker.hidden = true;
  const searchInput = el("input", "proxy-picker-input");
  searchInput.type = "text";
  searchInput.placeholder = "Search city (e.g. Los Angeles, Tokyo)…";
  const resultsBox = el("div", "proxy-picker-results");
  picker.appendChild(searchInput);
  picker.appendChild(resultsBox);
  card.appendChild(picker);

  let timer: ReturnType<typeof setTimeout> | undefined;
  editBtn.addEventListener("click", () => {
    picker.hidden = !picker.hidden;
    if (!picker.hidden) searchInput.focus();
  });

  searchInput.addEventListener("input", () => {
    clearTimeout(timer);
    const q = searchInput.value.trim();
    clearChildren(resultsBox);
    if (q.length < 2) return;
    timer = setTimeout(() => {
      void (async () => {
        try {
          const resp = (await browser.runtime.sendMessage({
            type: "GEOCODE_QUERY",
            payload: { query: q },
          })) as GeocodeResponse;
          clearChildren(resultsBox);
          for (const r of (resp.results ?? []).slice(0, 4)) {
            const item = el("button", "proxy-picker-item", r.name);
            item.type = "button";
            item.addEventListener("click", () => {
              void (async () => {
                await browser.runtime.sendMessage({
                  type: "SET_NODE_LOCATION_OVERRIDE",
                  payload: {
                    nodeName: node.nodeName,
                    latitude: r.latitude,
                    longitude: r.longitude,
                    locationName: {
                      city: r.city,
                      country: r.country,
                      displayName: r.name,
                    },
                  },
                });
                picker.hidden = true;
                await refreshProxyRoutingScreen();
                if (onSettingsChanged) await onSettingsChanged();
              })();
            });
            resultsBox.appendChild(item);
          }
        } catch {
          /* ignore */
        }
      })();
    }, 300);
  });

  return card;
}

async function probeSingleNode(nodeName: string, btn: HTMLButtonElement): Promise<void> {
  btn.disabled = true;
  btn.textContent = "Probing…";
  const feedback = document.getElementById("proxySyncFeedback");
  try {
    const resp = (await browser.runtime.sendMessage({
      type: "PROBE_PROXY_NODE",
      payload: { nodeName, forceRefresh: true },
    })) as ProbeProxyNodeResponse;
    if (feedback) {
      feedback.hidden = false;
      feedback.textContent =
        "success" in resp
          ? `Verified ${nodeName} → ${resp.entry.locationName?.displayName ?? resp.entry.timezone.identifier} (${resp.entry.exitIp ?? ""})`
          : `Probe failed: ${resp.message}`;
    }
    await refreshProxyRoutingScreen();
    if (onSettingsChanged) await onSettingsChanged();
  } catch (err) {
    if (feedback) {
      feedback.hidden = false;
      feedback.textContent = `Probe error: ${err instanceof Error ? err.message : String(err)}`;
    }
  } finally {
    btn.disabled = false;
  }
}

async function probeAllActiveNodes(): Promise<void> {
  const feedback = document.getElementById("proxySyncFeedback");
  const btn = document.getElementById("proxyProbeAllBtn") as HTMLButtonElement | null;
  if (btn) btn.disabled = true;
  if (feedback) {
    feedback.hidden = false;
    feedback.textContent = "Probing all active exit nodes…";
  }
  try {
    const status = (await browser.runtime.sendMessage({
      type: "SYNC_PROXY_ROUTING",
    })) as ProxyRoutingStatusResponse;
    const nodes = status.activeNodes ?? [];
    let okCount = 0;
    for (const node of nodes) {
      if (node.source === "manual") continue;
      const resp = (await browser.runtime.sendMessage({
        type: "PROBE_PROXY_NODE",
        payload: { nodeName: node.nodeName, forceRefresh: true },
      })) as ProbeProxyNodeResponse;
      if ("success" in resp) okCount++;
    }
    if (feedback) {
      feedback.textContent = `Finished probing ${okCount}/${nodes.length} active exit nodes.`;
    }
    await refreshProxyRoutingScreen();
    if (onSettingsChanged) await onSettingsChanged();
  } finally {
    if (btn) btn.disabled = false;
  }
}

/**
 * Fetch active-tab routing & 6-axis consistency insight, and render both:
 *   1. The Main View live Split-Tunnel banner (`#mainProxyBanner`)
 *   2. The Details View Full Consistency Audit (`#detailConsistencySection`)
 *
 * Returns the resolved `TabRoutingInsightResponse` (or `null` when unavailable)
 * so the popup can also reflect the active tab's live location & timezone in
 * the Main location card and Details view.
 */
export async function renderTabRoutingAndAudit(
  tabUrl: string | undefined
): Promise<TabRoutingInsightResponse | null> {
  if (!tabUrl || (!tabUrl.startsWith("http://") && !tabUrl.startsWith("https://"))) {
    const banner = document.getElementById("mainProxyBanner");
    if (banner) banner.hidden = true;
    const auditSection = document.getElementById("detailConsistencySection");
    if (auditSection) auditSection.hidden = true;
    return null;
  }

  let insight: TabRoutingInsightResponse | null = null;
  try {
    insight = (await browser.runtime.sendMessage({
      type: "GET_TAB_ROUTING_INSIGHT",
      payload: { tabUrl },
    })) as TabRoutingInsightResponse;
  } catch {
    return null;
  }

  if (!insight || typeof insight !== "object") return null;

  // 1. Main View compact live banner
  const banner = document.getElementById("mainProxyBanner");
  const bannerRoute = document.getElementById("mainProxyRouteText");
  const bannerPlace = document.getElementById("mainProxyPlaceText");
  if (banner && bannerRoute && bannerPlace) {
    const isZh = (document.documentElement.lang || "").toLowerCase().startsWith("zh");
    const isStandby = !insight.proxyRoutingActive && insight.route?.rule === "Standby";
    if (isStandby) {
      banner.hidden = false;
      bannerRoute.textContent = isZh ? "⏸ 代理未启动 · 自动休眠" : "⏸ Proxy offline · Auto-standby";
      bannerPlace.textContent = isZh
        ? "已自动暂停伪造，保留本机真实位置（启动代理后自动恢复）"
        : "Spoofing paused (real local) — resumes automatically when proxy starts";
    } else if (insight.proxyRoutingActive && insight.route) {
      banner.hidden = false;
      if (insight.route.isDirect) {
        bannerRoute.textContent = `DIRECT · ${insight.route.rule}${insight.route.rulePayload ? ` (${insight.route.rulePayload})` : ""}`;
        bannerPlace.textContent = isZh
          ? "直连放行 · 保留本机真实位置与时区"
          : "Bypassed — real local location & timezone";
      } else {
        bannerRoute.textContent = `${insight.route.proxyGroup} → ${insight.route.leafNode}`;
        const place =
          insight.nodeGeo?.locationName?.displayName ?? insight.effectiveTimezone ?? "Main location";
        const tz = insight.effectiveTimezone ? ` · ${insight.effectiveTimezone}` : "";
        const src =
          insight.nodeGeo?.source === "probed"
            ? " ✓IP"
            : insight.nodeGeo?.multiTimezoneCountry
              ? " ⚠Guess"
              : "";
        bannerPlace.textContent = `${place}${tz}${src}`;
      }
    } else {
      banner.hidden = true;
    }
  }

  // 2. Details View Consistency Audit Card
  const auditSection = document.getElementById("detailConsistencySection");
  const auditSummary = document.getElementById("detailConsistencySummary");
  const auditList = document.getElementById("detailConsistencyList");
  if (auditSection && auditSummary && auditList) {
    clearChildren(auditList);
    if (Array.isArray(insight.auditItems) && insight.auditItems.length > 0) {
      auditSection.hidden = false;
      auditSummary.textContent =
        insight.warningCount === 0
          ? "✓ All signals consistent"
          : `⚠ ${insight.warningCount} consistency warning${insight.warningCount > 1 ? "s" : ""}`;
      auditSummary.className = `consistency-summary ${insight.warningCount === 0 ? "is-ok" : "is-warn"}`;

      for (const item of insight.auditItems) {
        auditList.appendChild(buildAuditRow(item, insight));
      }
    } else {
      auditSection.hidden = true;
    }
  }

  return insight;
}

function buildAuditRow(
  item: ConsistencyAuditItem,
  insight: TabRoutingInsightResponse
): HTMLElement {
  const row = el("div", `consistency-row is-${item.status}`);
  const icon = item.status === "ok" ? "✓" : item.status === "warn" ? "⚠" : "ℹ";
  const head = el("div", "consistency-row-head");
  head.appendChild(el("span", "consistency-row-title", `${icon} ${item.title}`));

  if (item.action) {
    const fixBtn = el("button", "proxy-mini-btn", actionLabel(item.action));
    fixBtn.type = "button";
    fixBtn.addEventListener("click", () => {
      void runQuickFix(item.action!, insight, fixBtn);
    });
    head.appendChild(fixBtn);
  }
  row.appendChild(head);
  row.appendChild(el("div", "consistency-row-detail", item.detail));
  return row;
}

function actionLabel(action: NonNullable<ConsistencyAuditItem["action"]>): string {
  switch (action) {
    case "enable_match_locale":
      return "Match Language";
    case "enable_debugger_mode":
      return "Enable Engine CDP";
    case "enable_webrtc":
      return "Enable WebRTC";
    case "probe_node":
      return "Probe Exit IP";
  }
}

async function runQuickFix(
  action: NonNullable<ConsistencyAuditItem["action"]>,
  insight: TabRoutingInsightResponse,
  btn: HTMLButtonElement
): Promise<void> {
  btn.disabled = true;
  try {
    if (action === "enable_match_locale") {
      await browser.runtime.sendMessage({
        type: "SET_LOCALE_SPOOFING",
        payload: { localeSpoofing: { mode: "match" } },
      });
    } else if (action === "enable_webrtc") {
      await browser.runtime.sendMessage({
        type: "SET_WEBRTC_PROTECTION",
        payload: { enabled: true },
      });
    } else if (action === "enable_debugger_mode") {
      try {
        await browser.permissions?.request({ permissions: ["webNavigation"] });
      } catch {
        /* optional */
      }
      await browser.runtime.sendMessage({
        type: "SET_DEBUGGER_MODE",
        payload: { enabled: true },
      });
    } else if (action === "probe_node" && insight.nodeGeo?.nodeName) {
      await browser.runtime.sendMessage({
        type: "PROBE_PROXY_NODE",
        payload: { nodeName: insight.nodeGeo.nodeName, forceRefresh: true },
      });
    }
    if (onSettingsChanged) await onSettingsChanged();
  } finally {
    btn.disabled = false;
  }
}
