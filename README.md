# GeoRoute

[English](README.md) | [简体中文](README.zh-CN.md)

**Split-tunnel proxy-aware geolocation, timezone, locale & WebRTC consistency extension for Chrome, Edge, Brave, and Firefox.**

> **Zero scripts required.** Download a pre-built release ZIP, load it in your browser, connect to your Clash Verge / Mihomo local controller, and every tab automatically aligns its GPS coordinates, IANA timezone, browser language, `Accept-Language`, speech voices, and WebRTC policy with that tab's real proxy exit.

---

## Why GeoRoute?

Ordinary geolocation spoofers assume a **single global VPN exit** and pin every browser tab to one fixed city. If you use rule-based split-tunneling (**Clash Verge / Mihomo / Clash Party / FlClash**), different websites exit from different countries at the same time:

| Website                                   | Clash / Mihomo Route     | What Ordinary Spoofers Report                                    | What GeoRoute Reports                                                 |
| :---------------------------------------- | :----------------------- | :--------------------------------------------------------------- | :-------------------------------------------------------------------- |
| Domestic sites (Bilibili, Baidu, Taobao…) | `DIRECT`                 | Fake overseas city (conflicts with local IP, breaks local calls) | **Auto-Bypassed (`DIRECT`)** — real local location, timezone & WebRTC |
| AI platforms                              | `AI` → Japan node        | Fixed single city (mismatch!)                                    | **Tokyo, Japan** (`Asia/Tokyo`, `ja-JP`)                              |
| Telegram / Social                         | `Telegram` → US node     | Fixed single city (mismatch!)                                    | **Los Angeles / Pomona, US** (`America/Los_Angeles`, `en-US`)         |
| Fallback traffic                          | `Final` → Hong Kong node | Fixed single city                                                | **Hong Kong** (`Asia/Hong_Kong`, `zh-HK`)                             |

GeoRoute reads your live split-tunnel routing decisions and keeps **every browser signal on every tab consistent with its actual exit IP** — with zero cross-signal contradictions.

---

## Quick Start (3 Steps — No Node.js, No CMD, No Scripts)

### Step 1: Download the Pre-Built Extension

1. Go to the [**GitHub Releases**](https://github.com/GOXF/georoute/releases) page.
2. Download the ZIP for your browser and unzip it:
   - **Chrome / Edge / Brave / Arc:** `georoute-chromium-v2.3.0.zip`
   - **Firefox:** `georoute-firefox-v2.3.0.zip`

### Step 2: Load It in Your Browser

- **Chrome / Edge / Brave:**
  1. Open `chrome://extensions` (or `edge://extensions`).
  2. Toggle **Developer mode** ON (top-right).
  3. Click **Load unpacked** and select the unzipped folder.
- **Firefox:**
  1. Open `about:debugging#/runtime/this-firefox`.
  2. Click **Load Temporary Add-on…** and select `manifest.json` inside the unzipped folder.

### Step 3: Connect to Clash Verge / Mihomo

1. Open your Clash client (e.g., **Clash Verge → Settings → External Controller**) and note your **Controller Address** (usually `http://127.0.0.1:9097` or `http://127.0.0.1:9090`) and **Secret** (if set).
2. Click the **GeoRoute** toolbar icon → **⚙️ Settings** → **Split-Tunnel Proxy**.
3. Enter your **Controller URL** and **Secret**, leave Bridge URL untouched, and click **Save & Sync**.
4. Return to the **Main** tab and use the single switch:
   - **Auto-Follow Split-Tunnel ON** → Fully automatic per-tab spoofing following Clash/Mihomo rules.
   - **Auto-Follow Split-Tunnel OFF** → Manual mode using your chosen city or coordinates.

### Recommended Settings for Zero-Leak Consistency

- **Main tab:** Turn on **Location Protection** and **WebRTC Protection**.
- **Settings → What sites see → Reported Language:** Set to **Match my location**.
- **Settings → Advanced (Chromium):** Turn on **Engine-level Spoofing** (enforces timezone, locale, and geolocation natively inside Blink/V8 Workers and cross-site iframes).

---

## Standalone Mode vs. Optional Companion Bridge

**95% of users never need any script or Node.js.** GeoRoute works completely standalone right out of the box.

| Capability                                                    | Standalone Extension Mode (Default)                        | With Optional Companion Bridge                               |
| :------------------------------------------------------------ | :--------------------------------------------------------- | :----------------------------------------------------------- |
| **External scripts / Node.js needed?**                        | **None (0 scripts)**                                       | Optional single-file JS (`node companion/mihomo-bridge.mjs`) |
| Live Clash / Mihomo split-tunnel following                    | Yes (`ws:///connections` + `/rules` + `/proxies`)          | Yes                                                          |
| `DIRECT` domestic/LAN auto-bypass                             | Yes (built-in rules + live connection detection)           | Yes (100% exact local `ruleset/*.yaml` pre-matching)         |
| Single-timezone regions (`HK/JP/SG/TW/KR/UK/DE/FR/NL…`)       | Automatic                                                  | Automatic                                                    |
| City-named multi-timezone nodes (`LAX/NYC/SJC/Seattle…`)      | Automatic                                                  | Automatic                                                    |
| Unnamed multi-timezone nodes (e.g. `US-Node-01` with no city) | Click **Set City** once in Settings UI (saved permanently) | Automatic real exit-IP city & timezone probing               |

> **Why Companion Bridge is optional & transparent:** Everyday users can stay in **Standalone Mode** with zero scripts. Power users who want automated exit-IP probing and exact local ruleset pre-matching can audit [`companion/mihomo-bridge.mjs`](companion/mihomo-bridge.mjs) (a single zero-dependency plain JS file) and optionally run it manually (`node companion/mihomo-bridge.mjs`), via [`companion/start-bridge-windows.cmd`](companion/start-bridge-windows.cmd), or as a silent headless Windows logon task via [`companion/install-windows-autostart.ps1`](companion/install-windows-autostart.ps1). See [`companion/README.md`](companion/README.md).

---

## Full-Spectrum Consistency Features

1. **Real-Time Clash / Mihomo Split-Tunnel Following & Auto-Standby** — Supports `rule`, `global`, and `direct` modes; instantly re-aligns affected tabs when you switch proxy nodes. If you close or restart Clash Verge / Mihomo, GeoRoute automatically pauses into calm **Auto-Standby** (real local signals preserved, zero errors) and resumes automatically the moment your proxy comes back online.
2. **Automatic `DIRECT` Bypass** — Sites routed to `DIRECT` keep your real local location, timezone, language, and (optionally) native WebRTC so local meetings and calls work smoothly.
3. **Triple Engine-Level CDP Spoofing (Chromium)** — Uses `chrome.debugger` to set `Emulation.setTimezoneOverride`, `Emulation.setLocaleOverride`, and `Emulation.setGeolocationOverride` directly in Blink/V8 (covering URL/Module Workers and cross-site iframes), cleanly clearing all three overrides on `DIRECT` or disabled tabs.
4. **SpeechSynthesis Voice Alignment** — Filters `speechSynthesis.getVoices()` to real native OS voices matching the active spoofed locale (no fake WebIDL objects, no conflicting native language packs).
5. **Per-Tab `Accept-Language` Isolation** — Sends locale-matched `Accept-Language` HTTP headers per proxied tab while leaving `DIRECT` tabs untouched.
6. **Per-Site WebRTC Hygiene** — Blocks WebRTC local IP leaks on proxied tabs while letting bypassed `DIRECT` tabs keep native WebRTC if enabled.
7. **Built-In 6-Axis Consistency Auditor** — Open **Details → Signal Consistency Audit** to verify route, exit-IP precision, timezone, language/`Accept-Language`, speech voices, CDP status, and WebRTC at a glance — with one-click fixes.

---

## FAQ

**Q: Why does Chrome show a top banner saying `"GeoRoute started debugging this browser"`?**  
That banner appears whenever Chromium's **Engine-level Spoofing** (`chrome.debugger` API) is turned on — it is a built-in Chrome security notice. You can either turn off Engine-level Spoofing (JS-level protection still works) or launch Chrome with the standard flag `--silent-debugger-extension-api` in your desktop shortcut target to hide the banner.

**Q: Can I pin a specific website to a fixed city while keeping Auto-Follow ON for everything else?**  
Yes! Open the **Sites** tab while visiting that website, click the **This site** row, and choose a dedicated per-site location. Explicit per-site locations always take priority over split-tunnel routing.

**Q: Does GeoRoute touch my Clash routing rules or proxy traffic?**  
No. GeoRoute only reads routing state from your local Clash/Mihomo controller so your browser's reported geolocation/timezone/language matches where your traffic is already going.

---

## Privacy & Security

- **Zero telemetry, zero GeoRoute backend.** All settings, controller secrets, and cached node cities stay strictly in local `browser.storage.local`.
- Secrets are redacted from debug logs and never exposed to web pages.
- If you opt into the Companion Bridge, it binds strictly to `127.0.0.1`, checks `Host` and extension `Origin` headers (DNS rebinding protection), enforces path containment on local rulesets, and supports optional Bearer token auth.

---

> ⚠️ **Do not load GitHub's "Code → Download ZIP" source archive directly** — it has no `manifest.json`, so Chrome reports "Manifest file is missing or unreadable". Use the `georoute-chromium-*.zip` from Releases, or build it yourself and load the `dist` folder.

## Maintaining This Fork (GOXF)

- Upstream: [yinyues2/georoute](https://github.com/yinyues2/georoute) (itself derived from GeoSpoof, Apache-2.0). When upstream changes, use **Sync fork → Update branch** on the repository page.
- Releases: push a `v*` tag (e.g. `v2.3.0`) or run the **Release** workflow manually; it builds the Chromium and Firefox packages and attaches them to a GitHub Release.

## Build from Source (Developers)

Requires Node.js >= 24 (or compatible Node version with Vite):

```bash
npm ci
npm run type-check
npm run lint
npm test
npm run build:chromium   # outputs to dist/
npm run build:firefox    # outputs to dist/
```

---

## Attribution & License

GeoRoute is an independent open-source fork derived from [GeoSpoof](https://github.com/GeoSpoof/geospoof) under the **Apache License 2.0** (see [LICENSE](LICENSE) and [NOTICE](NOTICE)). It is not affiliated with or endorsed by GeoSpoof LLC.
