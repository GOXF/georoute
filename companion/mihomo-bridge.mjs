#!/usr/bin/env node
/**
 * GeoRoute Companion Bridge for Mihomo / Clash (Zero Dependencies, Node.js >= 18)
 *
 * Bridges two capabilities that browser extensions cannot access directly:
 *   1. Exact local RuleSet sync (`GET /rulesets`): reads Mihomo/Clash Verge's
 *      cached YAML/text rule-providers so the extension predicts every tab's
 *      exit node in <1ms before page scripts execute.
 *   2. Exact per-node exit-IP probing (`POST /probe-node`): switches the
 *      isolated `GeoSpoof-Probe` selector group to any leaf node and sends an
 *      IP-echo request strictly through the dedicated local probe listener
 *      (default 127.0.0.1:17899) to discover its real public exit IP, city,
 *      coordinates, and IANA timezone — solving multi-timezone countries (US,
 *      CA, AU, RU) and transit/IEPL/IX nodes with zero impact on normal traffic.
 *
 * Security:
 *   - Listens ONLY on 127.0.0.1 (never exposed to LAN).
 *   - Rejects cross-origin requests from regular web pages (only absent Origin
 *     or browser extension origins `chrome-extension://` / `moz-extension://`
 *     are accepted).
 *   - Optional Bearer token (`--token` / `GEOROUTE_BRIDGE_TOKEN`).
 *   - Never prints Mihomo secrets or tokens to stdout/stderr.
 */

import http from "node:http";
import net from "node:net";
import tls from "node:tls";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

// ── CLI / Env Configuration ──────────────────────────────────────────────────

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) continue;
    const eq = arg.indexOf("=");
    if (eq !== -1) {
      out[arg.slice(2, eq)] = arg.slice(eq + 1);
    } else if (i + 1 < argv.length && !argv[i + 1].startsWith("--")) {
      out[arg.slice(2)] = argv[++i];
    } else {
      out[arg.slice(2)] = "true";
    }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const BRIDGE_HOST = "127.0.0.1";
const BRIDGE_PORT = Number(args.port || process.env.GEOROUTE_BRIDGE_PORT || 19098);
const BRIDGE_TOKEN = String(args.token || process.env.GEOROUTE_BRIDGE_TOKEN || "").trim();
const PROBE_GROUP = String(args["probe-group"] || process.env.GEOROUTE_PROBE_GROUP || "GeoSpoof-Probe");
const PROBE_PORT = Number(args["probe-port"] || process.env.GEOROUTE_PROBE_PORT || 17899);
const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const MAX_RULESET_FILE_BYTES = 12 * 1024 * 1024; // 12 MB safety cap
const MAX_PROBE_RESPONSE_BYTES = 256 * 1024; // 256 KB safety cap for IP/GeoIP probe responses

function detectConfigDir() {
  const explicit = args["config-dir"] || process.env.MIHOMO_CONFIG_DIR;
  if (explicit && fs.existsSync(explicit)) return explicit;

  const home = os.homedir();
  const appData = process.env.APPDATA || "";
  const candidates =
    process.platform === "win32"
      ? [
          path.join(appData, "io.github.clash-verge-rev.clash-verge-rev"),
          path.join(appData, "mihomo-party"),
          path.join(appData, "clash-party"),
          path.join(appData, "flclash"),
          path.join(home, ".config", "mihomo"),
        ]
      : process.platform === "darwin"
        ? [
            path.join(home, "Library", "Application Support", "io.github.clash-verge-rev.clash-verge-rev"),
            path.join(home, "Library", "Application Support", "mihomo-party"),
            path.join(home, ".config", "mihomo"),
          ]
        : [
            path.join(home, ".local", "share", "io.github.clash-verge-rev.clash-verge-rev"),
            path.join(home, ".config", "clash-verge"),
            path.join(home, ".config", "mihomo-party"),
            path.join(home, ".config", "mihomo"),
          ];

  for (const dir of candidates) {
    if (dir && fs.existsSync(dir)) return dir;
  }
  return null;
}

function getCacheFilePath() {
  const base =
    process.platform === "win32"
      ? path.join(process.env.LOCALAPPDATA || os.tmpdir(), "georoute-bridge")
      : path.join(os.homedir(), ".cache", "georoute-bridge");
  return path.join(base, "exit-ip-cache.json");
}

/** Read top-level scalar `external-controller` and `secret` from Mihomo runtime YAML. */
function readRuntimeYamlSettings(configDir) {
  if (!configDir) return { controller: null, secret: null, yamlPath: null };
  const candidates = ["clash-verge.yaml", "config.yaml"];
  for (const name of candidates) {
    const full = path.join(configDir, name);
    if (!fs.existsSync(full)) continue;
    try {
      const text = fs.readFileSync(full, "utf8");
      let controller = null;
      let secret = null;
      const ctrlMatch = text.match(/^external-controller:\s*['"]?([^'"\r\n#]+)['"]?/m);
      if (ctrlMatch) {
        const raw = ctrlMatch[1].trim();
        controller = /^https?:\/\//i.test(raw) ? raw : `http://${raw}`;
      }
      const secMatch = text.match(/^secret:\s*['"]?([^'"\r\n#]+)['"]?/m);
      if (secMatch) {
        secret = secMatch[1].trim();
      }
      return { controller, secret, yamlPath: full };
    } catch {
      /* continue */
    }
  }
  return { controller: null, secret: null, yamlPath: null };
}

const EXPLICIT_CONTROLLER = String(args.controller || process.env.MIHOMO_CONTROLLER || "")
  .trim()
  .replace(/\/+$/, "");
const EXPLICIT_SECRET =
  args.secret !== undefined
    ? String(args.secret).trim()
    : process.env.MIHOMO_SECRET !== undefined
      ? String(process.env.MIHOMO_SECRET).trim()
      : null;

let cachedConfigDir = detectConfigDir();
let cachedYamlPath = null;
let cachedYamlMtimeMs = -1;
let cachedYamlMeta = { controller: null, secret: null, yamlPath: null };

/**
 * Dynamically resolve the current Clash / Mihomo config directory, runtime YAML,
 * controller URL, and secret (cached by YAML mtime). Survives Clash Verge restarts,
 * delayed startup after OS boot, and profile/port changes with zero bridge restart.
 */
function getRuntimeMihomoConfig() {
  if (!cachedConfigDir || !fs.existsSync(cachedConfigDir)) {
    cachedConfigDir = detectConfigDir();
  }
  if (cachedConfigDir) {
    let activeYaml = null;
    for (const name of ["clash-verge.yaml", "config.yaml"]) {
      const full = path.join(cachedConfigDir, name);
      if (fs.existsSync(full)) {
        activeYaml = full;
        break;
      }
    }
    if (activeYaml) {
      try {
        const stat = fs.statSync(activeYaml);
        if (activeYaml !== cachedYamlPath || stat.mtimeMs !== cachedYamlMtimeMs) {
          cachedYamlPath = activeYaml;
          cachedYamlMtimeMs = stat.mtimeMs;
          cachedYamlMeta = readRuntimeYamlSettings(cachedConfigDir);
        }
      } catch {
        /* keep previous meta if file is mid-write during Clash restart */
      }
    }
  }
  return {
    configDir: cachedConfigDir,
    yamlPath: cachedYamlMeta.yamlPath,
    controller: (EXPLICIT_CONTROLLER || cachedYamlMeta.controller || "http://127.0.0.1:9097").replace(
      /\/+$/,
      ""
    ),
    secret: EXPLICIT_SECRET !== null ? EXPLICIT_SECRET : String(cachedYamlMeta.secret || "").trim(),
  };
}

const initialRuntimeConfig = getRuntimeMihomoConfig();

// ── Persistent Exit-IP Cache ─────────────────────────────────────────────────

const CACHE_FILE = getCacheFilePath();
let exitIpCache = {};

function loadExitIpCache() {
  try {
    if (!fs.existsSync(CACHE_FILE)) return;
    const raw = JSON.parse(fs.readFileSync(CACHE_FILE, "utf8"));
    if (raw && typeof raw === "object") {
      const now = Date.now();
      for (const [k, v] of Object.entries(raw)) {
        if (v && typeof v === "object" && now - (v.updatedAt || 0) <= CACHE_TTL_MS) {
          exitIpCache[k] = v;
        }
      }
    }
  } catch {
    exitIpCache = {};
  }
}

function saveExitIpCache() {
  const tmp = `${CACHE_FILE}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true, mode: 0o700 });
    fs.writeFileSync(tmp, JSON.stringify(exitIpCache, null, 2), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, CACHE_FILE);
  } catch (err) {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch {
      /* ignore cleanup error */
    }
    console.warn("[georoute-bridge] Failed to save exit-ip cache:", err.message);
  }
}

loadExitIpCache();

// ── RuleSet YAML / Text Parser ───────────────────────────────────────────────

/**
 * Parse `rule-providers:` block from Mihomo runtime YAML to get
 * `{ [providerName]: { behavior, path } }`.
 */
function parseRuleProvidersMap(yamlPath, configDir) {
  const map = new Map();
  if (!yamlPath || !fs.existsSync(yamlPath)) return map;

  let text;
  try {
    text = fs.readFileSync(yamlPath, "utf8");
  } catch {
    return map;
  }

  const lines = text.split(/\r?\n/);
  let inProviders = false;
  let currentName = null;
  let currentIndent = -1;

  for (const rawLine of lines) {
    if (!rawLine.trim() || rawLine.trim().startsWith("#")) continue;
    const indent = rawLine.search(/\S/);

    if (indent === 0) {
      inProviders = /^rule-providers\s*:/.test(rawLine);
      currentName = null;
      currentIndent = -1;
      continue;
    }

    if (!inProviders) continue;

    if (currentIndent === -1 || indent <= currentIndent) {
      const keyMatch = rawLine.trim().match(/^['"]?([^'":]+)['"]?\s*:\s*$/);
      if (keyMatch) {
        currentName = keyMatch[1].trim();
        currentIndent = indent;
        if (!map.has(currentName)) {
          map.set(currentName, { behavior: "classical", filePath: null });
        }
      }
      continue;
    }

    if (currentName && indent > currentIndent) {
      const entry = map.get(currentName);
      const bMatch = rawLine.trim().match(/^behavior\s*:\s*['"]?([^'"#\s]+)['"]?/i);
      if (bMatch) entry.behavior = bMatch[1].toLowerCase();

      const pMatch = rawLine.trim().match(/^path\s*:\s*['"]?([^'"#]+)['"]?/i);
      if (pMatch) {
        const rawPath = pMatch[1].trim();
        const candidate = path.isAbsolute(rawPath)
          ? path.resolve(rawPath)
          : path.resolve(configDir, rawPath.replace(/^\.\//, ""));
        // Containment guard: only read ruleset files strictly inside CONFIG_DIR
        const rootReal = path.resolve(configDir);
        const rel = path.relative(rootReal, candidate);
        if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) {
          entry.filePath = candidate;
        }
      }
    }
  }

  return map;
}

/**
 * Parse a Mihomo YAML or plain-text rule-set file into exact/suffix/keyword arrays.
 */
function parseRuleSetContent(text, behavior = "classical") {
  const exactDomains = new Set();
  const suffixDomains = new Set();
  const keywords = new Set();
  let ruleCount = 0;

  const lines = text.split(/\r?\n/);
  const isDomainBehavior = behavior.toLowerCase() === "domain";

  for (const rawLine of lines) {
    let line = rawLine.trim();
    if (!line || line.startsWith("#") || line === "payload:" || line === "---") continue;

    // Strip YAML list prefix "- "
    if (line.startsWith("-")) {
      line = line.slice(1).trim();
    }
    // Strip inline comments outside quotes
    const hashIdx = line.indexOf(" #");
    if (hashIdx !== -1) line = line.slice(0, hashIdx).trim();

    // Unquote single/double quotes
    if (
      (line.startsWith("'") && line.endsWith("'")) ||
      (line.startsWith('"') && line.endsWith('"'))
    ) {
      line = line.slice(1, -1).trim();
    }
    if (!line) continue;

    if (isDomainBehavior) {
      if (line.startsWith("+.")) {
        const d = line.slice(2).toLowerCase().trim();
        if (d) {
          suffixDomains.add(d);
          ruleCount++;
        }
      } else if (line.startsWith(".")) {
        const d = line.slice(1).toLowerCase().trim();
        if (d) {
          suffixDomains.add(d);
          ruleCount++;
        }
      } else if (!line.includes("*") && !line.includes("/")) {
        exactDomains.add(line.toLowerCase());
        ruleCount++;
      }
      continue;
    }

    // Classical format: TYPE,VALUE[,no-resolve]
    const parts = line.split(",").map((p) => p.trim());
    if (parts.length >= 2) {
      const kind = parts[0].toUpperCase();
      const val = parts[1].toLowerCase();
      if (!val) continue;

      if (kind === "DOMAIN") {
        exactDomains.add(val);
        ruleCount++;
      } else if (kind === "DOMAIN-SUFFIX") {
        suffixDomains.add(val.replace(/^\.+/, ""));
        ruleCount++;
      } else if (kind === "DOMAIN-KEYWORD") {
        keywords.add(val);
        ruleCount++;
      }
    } else if (line.startsWith("+.")) {
      const d = line.slice(2).toLowerCase().trim();
      if (d) {
        suffixDomains.add(d);
        ruleCount++;
      }
    }
  }

  return {
    exactDomains: [...exactDomains],
    suffixDomains: [...suffixDomains],
    keywords: [...keywords],
    ruleCount,
  };
}

const ruleSetFileCache = new Map(); // filePath -> { mtimeMs, parsed }

function loadAllRuleSets() {
  const { configDir, yamlPath } = getRuntimeMihomoConfig();
  if (!configDir) return [];
  const providersMap = parseRuleProvidersMap(yamlPath, configDir);
  const results = [];
  const seenNames = new Set();

  const configRealDir = (() => {
    try {
      return fs.realpathSync(configDir);
    } catch {
      return path.resolve(configDir);
    }
  })();

  const tryReadProvider = (name, behavior, filePath) => {
    if (!filePath || !fs.existsSync(filePath)) return;
    try {
      // Symlink containment check: never follow symlinks escaping configDir
      const realFile = fs.realpathSync(filePath);
      const rel = path.relative(configRealDir, realFile);
      if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return;

      const stat = fs.statSync(realFile);
      if (!stat.isFile() || stat.size > MAX_RULESET_FILE_BYTES) return;
      const cached = ruleSetFileCache.get(realFile);
      if (cached && cached.mtimeMs === stat.mtimeMs && cached.behavior === behavior) {
        results.push({ name, behavior, ...cached.parsed });
        seenNames.add(name);
        return;
      }
      const content = fs.readFileSync(realFile, "utf8");
      const parsed = parseRuleSetContent(content, behavior);
      ruleSetFileCache.set(realFile, { mtimeMs: stat.mtimeMs, behavior, parsed });
      results.push({ name, behavior, ...parsed });
      seenNames.add(name);
    } catch {
      /* skip unreadable */
    }
  };

  for (const [name, meta] of providersMap.entries()) {
    if (meta.behavior === "ipcidr") continue;
    let candidate = meta.filePath;
    if (!candidate || !fs.existsSync(candidate)) {
      const fallbacks = [
        path.join(configDir, "ruleset", `${name}.yaml`),
        path.join(configDir, "ruleset", `${name}_No_Resolve.yaml`),
        path.join(configDir, "ruleset", `${name}_Domain.yaml`),
        path.join(configDir, "providers", `${name}.yaml`),
      ];
      candidate = fallbacks.find((f) => fs.existsSync(f)) || null;
    }
    if (candidate) {
      tryReadProvider(name, meta.behavior, candidate);
    }
  }

  return results;
}

// ── Mihomo API helpers ───────────────────────────────────────────────────────

async function mihomoFetchJson(endpoint, init = {}, timeoutMs = 4000) {
  const { controller: mihomoController, secret: mihomoSecret } = getRuntimeMihomoConfig();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers = { ...(init.headers || {}) };
    if (mihomoSecret) headers.Authorization = `Bearer ${mihomoSecret}`;
    const resp = await fetch(`${mihomoController}${endpoint}`, {
      ...init,
      headers,
      signal: controller.signal,
    });
    if (!resp.ok) {
      throw new Error(`Mihomo ${endpoint} returned HTTP ${resp.status}`);
    }
    const text = await resp.text();
    return text ? JSON.parse(text) : {};
  } finally {
    clearTimeout(timer);
  }
}

async function checkMihomoAndProbeHealth() {
  try {
    const [ver, cfg, proxiesResp] = await Promise.all([
      mihomoFetchJson("/version"),
      mihomoFetchJson("/configs"),
      mihomoFetchJson("/proxies"),
    ]);
    const proxiesObj = proxiesResp.proxies || {};
    const probeGroupObj = proxiesObj[PROBE_GROUP];
    const probeGroupExists = Boolean(probeGroupObj && probeGroupObj.type === "Selector");
    const probePortOpen = probeGroupExists ? await checkTcpPortOpen("127.0.0.1", PROBE_PORT) : false;

    return {
      mihomoConnected: true,
      mihomoVersion: ver.version || null,
      mode: cfg.mode || "rule",
      probeReady: probeGroupExists && probePortOpen,
      probeGroupExists,
      probePortOpen,
    };
  } catch (err) {
    return {
      mihomoConnected: false,
      mihomoVersion: null,
      mode: null,
      probeReady: false,
      probeGroupExists: false,
      probePortOpen: false,
      error: err.message,
    };
  }
}

function checkTcpPortOpen(host, port, timeoutMs = 800) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    let settled = false;
    const done = (val) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(val);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => done(true));
    socket.once("timeout", () => done(false));
    socket.once("error", () => done(false));
  });
}

// ── Zero-Dependency HTTPS-over-HTTP-CONNECT Proxy Client ─────────────────────

const CRLF_BUF = Buffer.from("\r\n");
const HEADER_SEP_BUF = Buffer.from("\r\n\r\n");

/** Decode HTTP/1.1 Transfer-Encoding: chunked on raw byte Buffers (UTF-8 safe). */
function decodeChunkedBuffer(rawBuf) {
  const parts = [];
  let idx = 0;
  while (idx < rawBuf.length) {
    const lineEnd = rawBuf.indexOf(CRLF_BUF, idx);
    if (lineEnd === -1) break;
    const sizeHex = rawBuf.subarray(idx, lineEnd).toString("ascii").split(";")[0].trim();
    const size = parseInt(sizeHex, 16);
    if (!Number.isFinite(size) || size <= 0) break;
    idx = lineEnd + 2;
    if (idx + size > rawBuf.length) {
      parts.push(rawBuf.subarray(idx));
      break;
    }
    parts.push(rawBuf.subarray(idx, idx + size));
    idx += size + 2;
  }
  return Buffer.concat(parts);
}

/**
 * Perform an HTTPS GET request strictly tunneled through a local HTTP CONNECT
 * proxy (127.0.0.1:PROBE_PORT) so traffic exits through the exact Mihomo node
 * selected in `GeoSpoof-Probe`.
 */
function httpsGetViaHttpProxy(targetUrl, proxyHost, proxyPort, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(targetUrl);
    const targetPort = Number(parsed.port) || 443;
    let settled = false;
    let activeTlsSock = null;

    const cleanup = () => {
      clearTimeout(overallTimer);
      if (activeTlsSock && !activeTlsSock.destroyed) {
        activeTlsSock.destroy();
      }
    };

    const fail = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err instanceof Error ? err : new Error(String(err)));
    };

    const connectReq = http.request({
      host: proxyHost,
      port: proxyPort,
      method: "CONNECT",
      path: `${parsed.hostname}:${targetPort}`,
      headers: {
        Host: `${parsed.hostname}:${targetPort}`,
      },
      timeout: timeoutMs,
    });

    const overallTimer = setTimeout(() => {
      connectReq.destroy();
      fail(new Error("Proxy probe timed out"));
    }, timeoutMs);

    connectReq.on("connect", (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        fail(new Error(`Proxy CONNECT failed: HTTP ${res.statusCode}`));
        return;
      }

      const tlsSock = tls.connect({
        socket,
        servername: parsed.hostname,
        rejectUnauthorized: true,
      });
      activeTlsSock = tlsSock;

      const chunks = [];
      let totalBytes = 0;
      tlsSock.setTimeout(timeoutMs);

      tlsSock.once("secureConnect", () => {
        const reqPath = `${parsed.pathname || "/"}${parsed.search || ""}`;
        const rawHttp =
          `GET ${reqPath} HTTP/1.1\r\n` +
          `Host: ${parsed.hostname}\r\n` +
          `User-Agent: GeoRoute-Bridge/1.0\r\n` +
          `Accept: */*\r\n` +
          `Connection: close\r\n\r\n`;
        tlsSock.write(rawHttp);
      });

      tlsSock.on("data", (chunk) => {
        totalBytes += chunk.length;
        if (totalBytes > MAX_PROBE_RESPONSE_BYTES) {
          fail(new Error("Probe response exceeded size limit"));
          return;
        }
        chunks.push(chunk);
      });
      tlsSock.on("timeout", () => {
        fail(new Error("TLS socket timeout"));
      });
      tlsSock.on("error", (err) => {
        fail(err);
      });

      const finalize = () => {
        if (settled) return;
        const fullBuf = Buffer.concat(chunks);
        const sep = fullBuf.indexOf(HEADER_SEP_BUF);
        if (sep === -1) {
          fail(new Error("Malformed HTTP response from probe endpoint"));
          return;
        }
        const headerBlock = fullBuf.subarray(0, sep).toString("latin1");
        let bodyBuf = fullBuf.subarray(sep + 4);
        const statusLine = headerBlock.split("\r\n")[0] || "";
        const statusMatch = statusLine.match(/HTTP\/\d\.\d\s+(\d{3})/);
        const statusCode = statusMatch ? Number(statusMatch[1]) : 0;
        if (statusCode < 200 || statusCode >= 300) {
          fail(new Error(`HTTP ${statusCode}`));
          return;
        }
        if (/^transfer-encoding:\s*chunked/im.test(headerBlock)) {
          bodyBuf = decodeChunkedBuffer(bodyBuf);
        }
        settled = true;
        cleanup();
        resolve(bodyBuf.toString("utf8"));
      };

      tlsSock.on("end", finalize);
      tlsSock.on("close", (hadError) => {
        if (!settled) {
          if (hadError || chunks.length === 0) {
            fail(new Error("TLS socket closed before response completed"));
          } else {
            finalize();
          }
        }
      });
    });

    connectReq.on("timeout", () => {
      connectReq.destroy();
      fail(new Error("CONNECT timeout"));
    });

    connectReq.on("error", (err) => {
      fail(err);
    });

    connectReq.end();
  });
}

// ── Exit-IP & GeoIP Probing ──────────────────────────────────────────────────

const IP_ECHO_ENDPOINTS = [
  { name: "aws", url: "https://checkip.amazonaws.com/", parse: (b) => b.trim() },
  {
    name: "cloudflare",
    url: "https://www.cloudflare.com/cdn-cgi/trace",
    parse: (b) => {
      const line = b.split("\n").find((l) => l.startsWith("ip="));
      return line ? line.slice(3).trim() : "";
    },
  },
  { name: "akamai", url: "https://whatismyip.akamai.com/", parse: (b) => b.trim() },
  { name: "ipify", url: "https://api.ipify.org/", parse: (b) => b.trim() },
];

function isValidIp(ip) {
  if (typeof ip !== "string" || !ip) return false;
  if (/^(\d{1,3}\.){3}\d{1,3}$/.test(ip)) {
    return ip.split(".").every((o) => Number(o) >= 0 && Number(o) <= 255);
  }
  return /^([0-9a-fA-F]{0,4}:){2,7}[0-9a-fA-F]{0,4}$/.test(ip);
}

async function detectExitIpViaProbePort() {
  const errors = [];
  for (const ep of IP_ECHO_ENDPOINTS) {
    try {
      const body = await httpsGetViaHttpProxy(ep.url, "127.0.0.1", PROBE_PORT, 7000);
      const ip = ep.parse(body);
      if (isValidIp(ip)) return ip;
      errors.push(`${ep.name}: invalid IP`);
    } catch (err) {
      errors.push(`${ep.name}: ${err.message}`);
    }
  }
  throw new Error(`Exit IP probe failed (${errors.join("; ")})`);
}

async function geolocateIp(ip) {
  const providers = [
    async () => {
      const resp = await fetch(`https://get.geojs.io/v1/ip/geo/${encodeURIComponent(ip)}.json`, {
        signal: AbortSignal.timeout(6000),
      });
      if (!resp.ok) throw new Error(`geojs HTTP ${resp.status}`);
      const d = await resp.json();
      const lat = parseFloat(d.latitude);
      const lng = parseFloat(d.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) throw new Error("geojs invalid coords");
      return {
        ip,
        latitude: lat,
        longitude: lng,
        city: d.city || "",
        country: d.country || "",
        countryCode: d.country_code || "",
        timezone: d.timezone || "",
      };
    },
    async () => {
      const resp = await fetch(`https://ipinfo.io/${encodeURIComponent(ip)}/json`, {
        signal: AbortSignal.timeout(6000),
      });
      if (!resp.ok) throw new Error(`ipinfo HTTP ${resp.status}`);
      const d = await resp.json();
      const parts = String(d.loc || "").split(",");
      const lat = parseFloat(parts[0]);
      const lng = parseFloat(parts[1]);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) throw new Error("ipinfo invalid coords");
      return {
        ip,
        latitude: lat,
        longitude: lng,
        city: d.city || "",
        country: d.country || "",
        countryCode: d.country || "",
        timezone: d.timezone || "",
      };
    },
    async () => {
      const resp = await fetch(`https://free.freeipapi.com/api/json/${encodeURIComponent(ip)}`, {
        signal: AbortSignal.timeout(6000),
      });
      if (!resp.ok) throw new Error(`freeipapi HTTP ${resp.status}`);
      const d = await resp.json();
      if (!Number.isFinite(d.latitude) || !Number.isFinite(d.longitude)) {
        throw new Error("freeipapi invalid coords");
      }
      const tz =
        Array.isArray(d.timeZones) && d.timeZones.length === 1 ? d.timeZones[0] : d.timeZone || "";
      if (!tz) throw new Error("freeipapi missing timezone");
      return {
        ip,
        latitude: d.latitude,
        longitude: d.longitude,
        city: d.cityName || "",
        country: d.countryName || "",
        countryCode: d.countryCode || "",
        timezone: tz,
      };
    },
  ];

  // Try direct fetch first; if network blocks direct GeoIP, fall back via probe port
  try {
    return await Promise.any(providers.map((fn) => fn()));
  } catch {
    const raw = await httpsGetViaHttpProxy(
      `https://get.geojs.io/v1/ip/geo/${encodeURIComponent(ip)}.json`,
      "127.0.0.1",
      PROBE_PORT,
      7000
    );
    const d = JSON.parse(raw);
    const lat = parseFloat(d.latitude);
    const lng = parseFloat(d.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      throw new Error("GeoIP lookup failed for exit IP");
    }
    return {
      ip,
      latitude: lat,
      longitude: lng,
      city: d.city || "",
      country: d.country || "",
      countryCode: d.country_code || "",
      timezone: d.timezone || "",
    };
  }
}

let probeMutex = Promise.resolve();

function probeNodeExitGeo(nodeName, forceRefresh = false) {
  const run = async () => {
    if (!forceRefresh) {
      const cached = exitIpCache[nodeName];
      if (cached && Date.now() - cached.updatedAt <= CACHE_TTL_MS) {
        return { ok: true, nodeName, ...cached, cached: true };
      }
    }

    // 1. Switch isolated GeoSpoof-Probe selector group to target leaf node
    await mihomoFetchJson(
      `/proxies/${encodeURIComponent(PROBE_GROUP)}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: nodeName }),
      },
      4000
    );

    // 2. Detect real exit IP strictly through the dedicated probe listener
    const ip = await detectExitIpViaProbePort();

    // 3. Geolocate exit IP to exact city + IANA timezone
    const geo = await geolocateIp(ip);
    const record = {
      ...geo,
      updatedAt: Date.now(),
    };
    exitIpCache[nodeName] = record;
    saveExitIpCache();

    console.log(
      `[georoute-bridge] Probed "${nodeName}" -> ${geo.ip} (${geo.city || "?"}, ${geo.country || "?"}, ${geo.timezone || "?"})`
    );
    return { ok: true, nodeName, ...record, cached: false };
  };

  const next = probeMutex.then(run, run);
  probeMutex = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

// ── HTTP Server ──────────────────────────────────────────────────────────────

const EXTENSION_ORIGIN_RE =
  /^(?:chrome-extension|moz-extension|safari-web-extension):\/\/[a-z0-9-]+$/i;

function isAllowedOrigin(origin) {
  if (!origin) return true; // Non-browser / curl / service worker without Origin
  return EXTENSION_ORIGIN_RE.test(origin);
}

/** Reject DNS-rebinding Host headers — only 127.0.0.1 / localhost allowed. */
function isAllowedHost(hostHeader) {
  if (!hostHeader) return true;
  const normalized = String(hostHeader).trim().toLowerCase();
  return (
    normalized === `127.0.0.1:${BRIDGE_PORT}` ||
    normalized === `localhost:${BRIDGE_PORT}` ||
    normalized === "127.0.0.1" ||
    normalized === "localhost"
  );
}

function constantTimeTokenMatch(providedAuthHeader, expectedToken) {
  const expected = Buffer.from(`Bearer ${expectedToken}`, "utf8");
  const actual = Buffer.from(String(providedAuthHeader || ""), "utf8");
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

function corsHeaders(origin) {
  if (!origin || !isAllowedOrigin(origin)) return {};
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  };
}

function sendJson(res, status, data, origin) {
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...corsHeaders(origin),
  };
  res.writeHead(status, headers);
  res.end(JSON.stringify(data));
}

function sendNoContent(res, origin) {
  res.writeHead(204, {
    "Cache-Control": "no-store",
    ...corsHeaders(origin),
  });
  res.end();
}

function readJsonBody(req, maxBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        req.destroy();
        reject(new Error("Request body too large"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

const server = http.createServer(async (req, res) => {
  if (!isAllowedHost(req.headers.host)) {
    sendJson(res, 403, { ok: false, error: "FORBIDDEN_HOST" });
    return;
  }

  const origin = req.headers.origin;
  if (!isAllowedOrigin(origin)) {
    sendJson(res, 403, { ok: false, error: "FORBIDDEN_ORIGIN" });
    return;
  }

  if (req.method === "OPTIONS") {
    sendNoContent(res, origin);
    return;
  }

  if (BRIDGE_TOKEN) {
    if (!constantTimeTokenMatch(req.headers.authorization, BRIDGE_TOKEN)) {
      sendJson(res, 401, { ok: false, error: "UNAUTHORIZED" }, origin);
      return;
    }
  }

  const urlObj = new URL(req.url || "/", `http://${BRIDGE_HOST}:${BRIDGE_PORT}`);

  try {
    if (req.method === "GET" && urlObj.pathname === "/health") {
      const mihomoHealth = await checkMihomoAndProbeHealth();
      const ruleSets = loadAllRuleSets();
      const { configDir } = getRuntimeMihomoConfig();
      sendJson(
        res,
        200,
        {
          ok: true,
          ...mihomoHealth,
          configDirDetected: Boolean(configDir),
          ruleSetCount: ruleSets.length,
          probeGroup: PROBE_GROUP,
          probePort: PROBE_PORT,
          cachedNodes: Object.keys(exitIpCache).length,
        },
        origin
      );
      return;
    }

    if (req.method === "GET" && urlObj.pathname === "/rulesets") {
      const ruleSets = loadAllRuleSets();
      sendJson(res, 200, { ok: true, ruleSets }, origin);
      return;
    }

    if (req.method === "GET" && urlObj.pathname === "/probe-cache") {
      sendJson(res, 200, { ok: true, cache: exitIpCache }, origin);
      return;
    }

    if (req.method === "POST" && urlObj.pathname === "/probe-node") {
      const body = await readJsonBody(req);
      const nodeName = typeof body.nodeName === "string" ? body.nodeName.trim() : "";
      if (!nodeName) {
        sendJson(res, 400, { ok: false, error: "MISSING_NODE_NAME" }, origin);
        return;
      }
      const health = await checkMihomoAndProbeHealth();
      if (!health.probeReady) {
        sendJson(
          res,
          503,
          {
            ok: false,
            nodeName,
            error: "PROBE_LISTENER_NOT_READY",
            message: `Mihomo group "${PROBE_GROUP}" or local listener 127.0.0.1:${PROBE_PORT} is not active. Add companion/clash-verge-probe-hook.js to your Mihomo config.`,
          },
          origin
        );
        return;
      }

      const result = await probeNodeExitGeo(nodeName, body.forceRefresh === true);
      sendJson(res, 200, result, origin);
      return;
    }

    sendJson(res, 404, { ok: false, error: "NOT_FOUND" }, origin);
  } catch (err) {
    sendJson(
      res,
      500,
      {
        ok: false,
        error: "BRIDGE_ERROR",
        message: err instanceof Error ? err.message : String(err),
      },
      origin
    );
  }
});

process.on("unhandledRejection", (reason) => {
  console.warn(
    `[georoute-bridge] Suppressed transient async error: ${reason instanceof Error ? reason.message : String(reason)}`
  );
});

process.on("uncaughtException", (err) => {
  const code = err && typeof err === "object" && "code" in err ? err.code : "";
  if (code === "ECONNRESET" || code === "EPIPE" || code === "ECONNREFUSED" || code === "ETIMEDOUT") {
    console.warn(`[georoute-bridge] Suppressed transient socket error (${code})`);
    return;
  }
  console.error(`[georoute-bridge] Unexpected error: ${err instanceof Error ? err.message : String(err)}`);
});

server.on("error", (err) => {
  if (err && err.code === "EADDRINUSE") {
    console.log(
      `[georoute-bridge] Port ${BRIDGE_PORT} already in use — another bridge instance is running; exiting cleanly.`
    );
    process.exit(0);
  }
  console.error(`[georoute-bridge] Server error: ${err.message}`);
  process.exit(1);
});

server.listen(BRIDGE_PORT, BRIDGE_HOST, () => {
  console.log(`[georoute-bridge] Listening on http://${BRIDGE_HOST}:${BRIDGE_PORT}`);
  console.log(
    `[georoute-bridge] Mihomo controller: ${initialRuntimeConfig.controller} (secret: ${initialRuntimeConfig.secret ? "configured" : "none"})`
  );
  console.log(
    `[georoute-bridge] Config dir: ${initialRuntimeConfig.configDir || "(waiting for Clash / Mihomo)"}`
  );
  console.log(`[georoute-bridge] Probe target: group="${PROBE_GROUP}" via 127.0.0.1:${PROBE_PORT}`);
});
