#!/usr/bin/env node
/**
 * Cross-platform Vite build wrapper setting BROWSER=<target> on Windows, macOS, and Linux.
 */
import { spawnSync } from "node:child_process";

const [, , target = "firefox", mode = "production"] = process.argv;
const viteBin = process.platform === "win32" ? "npx.cmd" : "npx";
const res = spawnSync(viteBin, ["vite", "build", "--mode", mode], {
  stdio: "inherit",
  env: { ...process.env, BROWSER: target },
  shell: process.platform === "win32",
});
process.exit(res.status ?? 1);
