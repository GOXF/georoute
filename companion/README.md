# GeoRoute Companion Bridge (100% Optional — Power Users)

> **Most users do NOT need this bridge.** GeoRoute's browser extension works **standalone** out of the box by talking directly to your Mihomo / Clash External Controller (`GET /configs`, `/proxies`, `/rules`, and live `ws:///connections`), and lets you pin any unnamed US/CA/AU node's city once via **Set City** in the popup UI.

This single-file, **zero-dependency** Node.js script (`mihomo-bridge.mjs`) is strictly optional for power users who want two advanced capabilities that browser extension sandboxes do not allow:

1. **Exact Local RuleSet Pre-Matching** — reads your local Mihomo / Clash `ruleset/*.yaml` files (`classical` and `domain` behaviors) so every tab's exit node is known *before* its first `<script>` executes.
2. **Automatic Per-Node Exit-IP Probing** — discovers the true public exit IP, city, coordinates, and IANA timezone of every proxy node (helpful if you have many unnamed US/CA/AU or IEPL/IX transit nodes).

> **Transparency Note:** `mihomo-bridge.mjs` is one plain, auditable, zero-dependency JavaScript file. It stays cleanly idle with zero errors when Clash / Mihomo is closed and automatically re-detects your runtime YAML if Clash Verge restarts or changes profiles. Optional Windows convenience launchers (`start-bridge-windows.cmd` and `install-windows-autostart.ps1`) are also open-sourced here so you can inspect them and choose whether to use them.

---

## Setup

### 1. Add the 1-Port Loopback Probe Hook in Clash Verge / Mihomo

Copy [`clash-verge-probe-hook.js`](./clash-verge-probe-hook.js) into Clash Verge's **Global Extend Script** (or merge the YAML block below into your Mihomo config):

```yaml
proxy-groups:
  - name: GeoSpoof-Probe
    type: select
    hidden: true
    include-all: true

listeners:
  - name: geospoof-probe
    type: http
    port: 17899
    listen: 127.0.0.1
    proxy: GeoSpoof-Probe
```

This adds one hidden loopback listener on `127.0.0.1:17899` used solely for exit-IP probing and does **not** alter any of your normal routing rules or browsing traffic.

### 2. Run the Bridge with Node.js

Requires Node.js 18+ (no `npm install` needed):

```bash
node companion/mihomo-bridge.mjs
```

**Optional Windows helpers (all plain text & auditable):**

- **Quick console launch:** double-click [`start-bridge-windows.cmd`](./start-bridge-windows.cmd).
- **Zero-window permanent background logon autostart (recommended for daily full-power use):**
  ```powershell
  powershell -ExecutionPolicy Bypass -File .\companion\install-windows-autostart.ps1
  ```
  This registers a per-user Windows Scheduled Task (`GeoRoute-Companion-Bridge`) via native `conhost.exe --headless` (no console window, auto-restarts on failure, stays cleanly in standby when Clash is closed). To remove it anytime:
  ```powershell
  powershell -ExecutionPolicy Bypass -File .\companion\install-windows-autostart.ps1 -Uninstall
  ```

It automatically detects Clash Verge / Clash Party / FlClash / `~/.config/mihomo` and listens strictly on `http://127.0.0.1:19098`.

#### Optional CLI Flags / Environment Variables

| Flag | Env Variable | Default | Description |
| :--- | :--- | :--- | :--- |
| `--port` | `GEOROUTE_BRIDGE_PORT` | `19098` | Local bridge listen port (`127.0.0.1` only) |
| `--token` | `GEOROUTE_BRIDGE_TOKEN` | _(empty)_ | Optional Bearer token for bridge auth |
| `--controller` | `MIHOMO_CONTROLLER` | _(auto-detected)_ | Mihomo External Controller URL |
| `--secret` | `MIHOMO_SECRET` | _(auto-detected)_ | Mihomo External Controller secret |
| `--config-dir` | `MIHOMO_CONFIG_DIR` | _(auto-detected)_ | Mihomo / Clash Verge working directory |
| `--probe-group` | `GEOROUTE_PROBE_GROUP` | `GeoSpoof-Probe` | Isolated selector group name |
| `--probe-port` | `GEOROUTE_PROBE_PORT` | `17899` | Loopback listener port bound to probe group |

### 3. Sync in GeoRoute

Open **GeoRoute → ⚙️ Settings → Split-Tunnel Proxy**:

1. Keep **Bridge URL** at `http://127.0.0.1:19098` (and enter Bridge Token if you passed `--token`).
2. Click **Save & Sync**, then click **Probe All Exit IPs**.
