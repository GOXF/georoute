/**
 * GeoRoute Clash Verge / Mihomo Global Extend Script Hook
 *
 * Injects ONE hidden selector group (`GeoSpoof-Probe`) and ONE loopback-only
 * HTTP listener (`127.0.0.1:17899`) bound to that group.
 *
 * - Zero impact on your existing routing rules, proxy groups, or normal traffic.
 * - Hidden in Clash/Mihomo UI (`hidden: true`).
 * - Enables GeoRoute Companion Bridge to measure the true public exit IP,
 *   exact city, coordinates, and IANA timezone of ANY proxy node on demand.
 *
 * Usage:
 *   - Standalone: paste as your Clash Verge Global Extend Script (`Script.js`).
 *   - Alongside an existing script: copy `attachGeoRouteProbe(config)` and call
 *     it right before `return config;` inside your `main(config)`.
 */

function attachGeoRouteProbe(config) {
  if (!config || typeof config !== "object") return config;

  // 1. Add hidden selector group containing all proxy nodes
  if (!Array.isArray(config["proxy-groups"])) {
    config["proxy-groups"] = [];
  }
  const hasProbeGroup = config["proxy-groups"].some((g) => g && g.name === "GeoSpoof-Probe");
  if (!hasProbeGroup) {
    config["proxy-groups"].push({
      name: "GeoSpoof-Probe",
      type: "select",
      hidden: true,
      "include-all": true,
      proxies: ["DIRECT"],
    });
  }

  // 2. Add loopback-only HTTP listener bound strictly to GeoSpoof-Probe
  if (!Array.isArray(config.listeners)) {
    config.listeners = [];
  }
  const hasProbeListener = config.listeners.some((l) => l && l.name === "geospoof-probe");
  if (!hasProbeListener) {
    config.listeners.push({
      name: "geospoof-probe",
      type: "http",
      port: 17899,
      listen: "127.0.0.1",
      proxy: "GeoSpoof-Probe",
    });
  }

  return config;
}

// Standalone entry point for Clash Verge Global Extend Script
// eslint-disable-next-line @typescript-eslint/no-unused-vars
function main(config) {
  return attachGeoRouteProbe(config);
}
