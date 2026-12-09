# GeoRoute

**Split-tunnel proxy-aware geolocation, timezone, locale & WebRTC consistency extension for Chromium and Firefox.**

> **Attribution & License:** GeoRoute is an independent open-source fork derived from [GeoSpoof](https://github.com/GeoSpoof/geospoof) under the **Apache License 2.0** (see [LICENSE](LICENSE) and [NOTICE](NOTICE)). It is not affiliated with or endorsed by GeoSpoof LLC.

---

## Why GeoRoute Exists

Traditional geolocation spoofers assume a **single global VPN exit** and probe one fixed IP-echo URL (like `checkip.amazonaws.com`). If you use rule-based split-tunneling (**Clash Verge / Mihomo / Clash Party / FlClash**), every website exits from a different region:

- Domestic sites (`GeositeCN` / `GEOIP,cn`) go **`DIRECT`**
- AI services (`AI` rule-set) might exit in **Japan**
- Google / Social services might exit in **United States**
- Fallback traffic (`Match` / `Final`) might exit in **Hong Kong**

A single-exit spoofer freezes every tab to whichever node handles `checkip.amazonaws.com` — creating immediate IP-vs-timezone/location contradictions across almost every tab.

**GeoRoute fixes this at the architecture level** and closes the remaining cross-signal fingerprint gaps:

### What GeoRoute Adds Over Upstream

1. **Real-Time Mihomo / Clash Split-Tunnel Following**
   - Connects directly to Mihomo's External Controller (`GET /configs`, `/proxies`, `/rules`, and live `ws:///connections`).
   - Supports `rule`, `global`, and `direct` modes automatically.
   - Detects policy-group switches in Clash Verge / Mihomo and immediately re-aligns all affected open tabs.
   - **DIRECT Auto-Bypass**: domestic/LAN sites routed to `DIRECT` automatically bypass spoofing (preserving real local location, timezone, language, and optionally native WebRTC for local video calls).
   - **Pre-Navigation Prediction + Live Connection Calibration**: evaluates Mihomo's ordered rule list *before* page scripts run to avoid cold-start races, while `ws:///connections` captures `GEOIP` / `IP-CIDR` / SNI-sniffed routes in real time.

2. **Optional Zero-Dependency Companion Bridge (`companion/mihomo-bridge.mjs`)**
   - Reads your exact local Mihomo `ruleset/*.yaml` files (`classical` and `domain` behaviors) for 100% faithful pre-navigation matching.
   - Performs **exact per-node public exit-IP probing** via a single hidden loopback listener (`GeoSpoof-Probe` on `127.0.0.1:17899`) — discovering the true city, coordinates, and IANA timezone of every exit node (critical for multi-timezone countries like US/CA/AU and IEPL/IX transit nodes) with **zero impact** on normal browsing traffic.

3. **Triple Engine-Level CDP Spoofing (Chromium)**
   - Extends `chrome.debugger` engine-level spoofing beyond timezone to enforce all three axes in Blink/V8 (including URL/Module Workers and cross-site iframes on Chrome 125+):
     - `Emulation.setTimezoneOverride`
     - `Emulation.setLocaleOverride` (closes the Chromium Worker/iframe locale leak when Reported Language is enabled)
     - `Emulation.setGeolocationOverride` (dual-layer coordinate parity without clobbering site permissions)
   - Explicitly clears all three overrides before detaching when a tab switches to a `DIRECT` site or spoofing turns off.

4. **SpeechSynthesis Voice List Alignment**
   - Filters `speechSynthesis.getVoices()` (top-level window + same-origin iframes) to real native OS voices matching the active spoofed Reported Language — never synthesizing fake WebIDL objects and never leaking conflicting native OS voice packs (such as `zh-CN` voices while spoofing `en-US` or `ja-JP`).

5. **Per-Site WebRTC Hygiene**
   - Keeps strict WebRTC ICE/stats blocking on proxied tabs while optionally unblocking WebRTC on bypassed `DIRECT` tabs so domestic calls/meetings keep working.

6. **Locale-Aligned `Date.prototype.toString()` + Per-Tab `Accept-Language` DNR**
   - Ensures per-tab `declarativeNetRequest` `Accept-Language` rules stay active in split-tunnel mode (never forcing a global header onto `DIRECT` tabs).
   - Aligns fallback JS `Date.prototype.toString()` long timezone names with the active spoofed locale.

7. **Built-In 6-Axis Signal Consistency Auditor**
   - Inspect the active tab in **Details → Signal Consistency Audit** to verify split-tunnel route, exit-IP precision, timezone, language/`Accept-Language`, speech voices, engine-level CDP, and WebRTC — with one-click fix buttons for any contradiction.

---

## Quick Start

### 1. Build the Extension

Requires Node.js >= 24 (or compatible Node version with Vite):

```bash
npm ci
npm run build:chromium   # outputs to dist/
# or for Firefox:
npm run build:firefox
```

Load `dist/` in Chrome via `chrome://extensions` → enable **Developer mode** → **Load unpacked** → select the `dist` folder.

### 2. Enable Split-Tunnel Following

1. Open **GeoRoute → Settings (⚙) → Split-Tunnel Proxy → Clash / Mihomo Routing**.
2. Turn on **Follow Split-Tunnel Rules**.
3. Set your Mihomo External Controller URL (e.g. `http://127.0.0.1:9097`) and Secret (if configured).
4. Click **Save & Sync**.
5. For maximum consistency across every signal:
   - Enable **Location Protection** & **WebRTC Protection** on the Main tab.
   - Set **Reported Language** to **Match my location** (Settings → What sites see).
   - Enable **Engine-level Spoofing** (Settings → Advanced, Chromium).

### 3. Optional: Start the Zero-Dependency Companion Bridge (100% Exact RuleSets + Exit-IP Probing)

See [`companion/README.md`](companion/README.md) for full details:

1. Add [`companion/clash-verge-probe-hook.js`](companion/clash-verge-probe-hook.js) to your Clash Verge Global Extend Script (injects 1 hidden `GeoSpoof-Probe` group + `127.0.0.1:17899` loopback listener).
2. Run:
   ```bash
   node companion/mihomo-bridge.mjs
   ```
3. Click **Save & Sync** → **Probe All Exit IPs** in GeoRoute Settings.

---

## Engine-Level Spoofing

When **Engine-level Spoofing** is enabled on Chromium, GeoRoute uses `chrome.debugger` (CDP) to enforce `Emulation.setTimezoneOverride`, `Emulation.setLocaleOverride`, and `Emulation.setGeolocationOverride` directly inside Blink/V8 (covering URL/Module Workers and cross-site iframes).

Chrome displays a `"GeoRoute started debugging this browser"` infobar while a debugger session is attached. To hide the infobar on desktop Chrome, launch Chrome with:

```bash
--silent-debugger-extension-api
```

## Privacy & Security

- Zero telemetry, zero external backend owned by GeoRoute.
- Mihomo controller secrets and bridge tokens stay strictly in local `browser.storage.local`, are redacted from debug logs, and are never injected into web pages.
- `companion/mihomo-bridge.mjs` binds strictly to `127.0.0.1`, validates `Host` (DNS rebinding protection) and strict browser-extension `Origin` headers, enforces path containment on ruleset files, and supports constant-time Bearer token authentication.

## Development & Validation

```bash
npm run type-check
npm run lint
npm test
npm run build:chromium
```

## License

Licensed under the **Apache License 2.0**. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
