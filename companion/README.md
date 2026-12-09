# GeoRoute Companion Bridge (Optional, Recommended for 100% Accuracy)

GeoRoute's browser extension works **standalone** by talking directly to Mihomo / Clash's External Controller (`GET /configs`, `/proxies`, `/rules`, `ws:///connections`).

Running this single-file, **zero-dependency** Node.js bridge (`mihomo-bridge.mjs`) unlocks two capabilities browsers cannot perform from an extension sandbox:

1. **Exact Pre-Navigation RuleSet Matching** — reads your local Mihomo/Clash `ruleset/*.yaml` files so every tab's exit node is known *before* its first `<script>` executes (zero cold-start timezone/locale race).
2. **Exact Per-Node Exit-IP Probing** — discovers the real public exit IP, city, coordinates, and IANA timezone of every proxy node (critical for multi-timezone countries like US/CA/AU and transit/IEPL/IX nodes).

## Quick Start

### 1. Enable the 1-Port Loopback Probe Hook in Clash Verge / Mihomo

Copy the snippet from [`clash-verge-probe-hook.js`](./clash-verge-probe-hook.js) into your Clash Verge **Global Extend Script** (or merge the `proxy-groups` + `listeners` block into your Mihomo YAML):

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

This does **not** alter any of your routing rules or daily browsing traffic.

### 2. Start the Bridge

Requires Node.js 18+ (zero `npm install` needed):

```bash
node companion/mihomo-bridge.mjs
```

On Windows, you can also double-click [`start-bridge-windows.cmd`](./start-bridge-windows.cmd) (console window) or [`start-bridge-hidden.vbs`](./start-bridge-hidden.vbs) (silent background process; drop a shortcut in `shell:startup` for auto-start on login).

It automatically detects Clash Verge / Clash Party / FlClash / `~/.config/mihomo` and listens strictly on `http://127.0.0.1:19098`.

Optional CLI flags / environment variables:

| Flag | Env Variable | Default | Description |
| :--- | :--- | :--- | :--- |
| `--port` | `GEOROUTE_BRIDGE_PORT` | `19098` | Local bridge listen port |
| `--token` | `GEOROUTE_BRIDGE_TOKEN` | _(empty)_ | Optional Bearer token for bridge auth |
| `--controller` | `MIHOMO_CONTROLLER` | _(auto-detected)_ | Mihomo External Controller URL |
| `--secret` | `MIHOMO_SECRET` | _(auto-detected)_ | Mihomo External Controller secret |
| `--config-dir` | `MIHOMO_CONFIG_DIR` | _(auto-detected)_ | Mihomo / Clash Verge working directory |
| `--probe-group` | `GEOROUTE_PROBE_GROUP` | `GeoSpoof-Probe` | Isolated selector group name |
| `--probe-port` | `GEOROUTE_PROBE_PORT` | `17899` | Loopback listener port bound to probe group |

### 3. Connect in GeoRoute Popup

Open **GeoRoute → Settings (⚙) → Split-Tunnel Proxy**:

1. Enable **Follow Clash / Mihomo Split-Tunnel**.
2. Enter your Controller URL (e.g. `http://127.0.0.1:9097`) and Secret.
3. Keep Bridge URL at `http://127.0.0.1:19098` and click **Save & Sync**.
