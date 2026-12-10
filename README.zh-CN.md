# GeoRoute

[English](README.md) | 简体中文

**专为分流代理（Clash Verge / Mihomo / Clash Party / FlClash）打造的全维度浏览器位置、时区、语言与 WebRTC 自动对齐扩展。**

> **零脚本、零命令行、开箱即用。** 从 Releases 下载现成压缩包解压安装到 Chrome / Edge / Firefox，填上本地 Clash 控制器地址，即可让每个标签页自动跟随真实分流出口切换城市坐标、时区、浏览器语言、`Accept-Language`、系统语音列表与 WebRTC 策略，彻底消除“IP 在美国、时区在香港、语言在中文”的穿帮矛盾。

---

## 为什么需要 GeoRoute？

传统的定位伪造插件都假设你用的是**全局单一 VPN**：它们只请求一个固定的查 IP 网站，然后把整个浏览器死死锁死在某一个城市。

但如果你平时用的是 **Clash / Mihomo 规则分流**，每个网站的真实出口其实是完全不同的：

| 你正在访问的网站                   | Clash 分流出口           | 普通伪造插件的表现                                  | GeoRoute 的表现                                            |
| :--------------------------------- | :----------------------- | :-------------------------------------------------- | :--------------------------------------------------------- |
| 国内网站（B站、百度、淘宝、飞书…） | `DIRECT`（直连）         | 死锁在海外城市（位置/时区冲突，且国内视频会议卡顿） | **自动直连放行** — 保留本机真实位置、时区与原生 WebRTC     |
| AI 服务                            | `AI` 组 → 日本节点       | 死锁在别的国家（穿帮！）                            | **自动对齐东京**（`Asia/Tokyo`、`ja-JP`）                  |
| Telegram / 社交平台                | `Telegram` 组 → 美国节点 | 死锁在别的国家（穿帮！）                            | **自动对齐美国出口城市**（`America/Los_Angeles`、`en-US`） |
| 其他默认流量                       | `Final` 组 → 香港节点    | 单一固定位置                                        | **自动对齐香港**（`Asia/Hong_Kong`、`zh-HK`）              |

当你在 Clash 里手动切节点时，GeoRoute 也会自动感知并立刻重新对齐受影响的标签页。

---

## 3 分钟快速上手（不用装 Node、不用敲命令、不用双击任何脚本）

### 第 1 步：下载现成插件包

1. 打开本项目的 [**Releases 发布页**](https://github.com/GOXF/georoute/releases)。
2. 按你的浏览器下载对应的压缩包并**解压到一个固定文件夹**（后续不要删这个文件夹）：
   - **Chrome / Edge / Brave / Arc：** 下载 `georoute-chromium-v2.3.0.zip`
   - **Firefox：** 下载 `georoute-firefox-v2.3.0.zip`

### 第 2 步：安装到浏览器

- **Chrome / Edge / Brave：**
  1. 地址栏输入 `chrome://extensions`（Edge 输入 `edge://extensions`）并回车。
  2. 打开右上角的 **开发者模式**。
  3. 点击左上角 **加载已解压的扩展程序**，选中刚才解压出来的文件夹即可。
- **Firefox：**
  1. 地址栏输入 `about:debugging#/runtime/this-firefox`。
  2. 点击 **临时载入附加组件**，选中解压文件夹里的 `manifest.json`。

### 第 3 步：连接 Clash Verge / Mihomo

1. **查看 Clash 外部控制地址与密钥：**
   - 打开 Clash Verge → 左侧 **设置** → 找到 **外部控制**（External Controller）。
   - 记下监听地址（通常为 `http://127.0.0.1:9097` 或 `http://127.0.0.1:9090`）以及密钥 **Secret**（如果留空则不用填）。
2. **在 GeoRoute 中保存配置：**
   - 点击浏览器右上角的 **GeoRoute** 图标 → 点击右上角 **⚙️ 设置** → 找到 **Split-Tunnel Proxy（分流代理）**。
   - 填入 **Controller URL** 和 **Secret**，**Bridge URL 保持默认不管**，点击 **Save & Sync（保存并同步）**。
3. **一键切换手动 / 全自动分流：**
   - 回到弹窗 **主页**，用主开关控制一切：
     - **打开「自动跟随分流」**：全自动按每个网站的 Clash 出口实时切换位置与时区；
     - **关闭「自动跟随分流」**：切回手动模式，按你手动搜索的城市或坐标生效。

### 推荐一并开启的“无死角防穿帮”选项

- **主页：** 同时打开 **位置保护** 和 **WebRTC 保护**。
- **设置 → 网站可见信息 → Reported Language（报告语言）：** 选择 **Match my location（匹配当前位置）**。
- **设置 → 高级（Chrome/Edge）：** 打开 **引擎级伪造（Engine-level Spoofing）**，将时区、语言、坐标直接下发至 Chromium 底层内核（同时覆盖 Web Worker 与跨域 iframe）。

---

## 普通用户需要运行脚本或黑框吗？（完全不需要！）

**95% 的日常用户完全不需要安装 Node.js，也不需要运行任何命令行或脚本！** 直接用**纯扩展独立模式**即可完整运行：

| 功能项                                                | 纯扩展独立模式（默认，推荐绝大多数人）                     | 可选伴侣桥模式（极客进阶）                      |
| :---------------------------------------------------- | :--------------------------------------------------------- | :---------------------------------------------- |
| **需要装 Node / 跑脚本吗？**                          | **完全不需要（0 脚本）**                                   | 需要自行执行 `node companion/mihomo-bridge.mjs` |
| 实时跟随 Clash / Mihomo 分流规则                      | 支持（直连 Mihomo 控制器与实时连接流）                     | 支持                                            |
| 国内网站 `DIRECT` 自动放行                            | 支持（内置常见规则集 + 实时连接判定）                      | 支持（精确读取本地 `ruleset/*.yaml`）           |
| 单时区国家/地区（港/日/新/台/韩/英/德/法/荷…）        | 自动精准匹配                                               | 自动精准匹配                                    |
| 名称含城市的多时区节点（洛杉矶/纽约/西雅图/LAX/SJC…） | 自动精准匹配                                               | 自动精准匹配                                    |
| 名称未写城市的美国/加拿大/澳洲节点（如“美国家宽01”）  | 在插件设置里点一下 **Set City** 手动选一次城市（永久记住） | 全自动探测每个节点的真实出口 IP 与城市          |

> **完全由你自由选择（纯扩展 vs 满血伴侣桥）：**  
> 绝大多数人直接用默认「纯扩展模式」就够了，不需要跑任何脚本；如果你想要“满血版”（自动读取全部本地 YAML 规则集 + 一键探测每个节点真实出口 IP 与城市），仓库里已完整开源零依赖明文伴侣桥 [`companion/mihomo-bridge.mjs`](companion/mihomo-bridge.mjs)，并贴心附带了可选的 Windows 启动脚本 [`companion/start-bridge-windows.cmd`](companion/start-bridge-windows.cmd) 和一键无黑框开机静默自启脚本 [`companion/install-windows-autostart.ps1`](companion/install-windows-autostart.ps1)（支持 `-Uninstall` 一键卸载），源码全部透明可审阅，用不用完全自己决定。详见 [`companion/README.md`](companion/README.md)。

---

## 核心防穿帮能力一览

1. **分流规则全自动跟随 + 代理关闭自适应休眠** — 兼容 `rule`（规则）、`global`（全局）、`direct`（直连）三种模式，节点切换实时同步。如果你关闭或重启代理软件，GeoRoute 会自动进入**无报错休眠模式**（停止伪造、保留本机真实位置与网络），等你重新打开代理后 1 秒内全自动恢复满血运行。
2. **国内 / 局域网 `DIRECT` 智能旁路** — 直连网站不伪造坐标、不改时区、不改请求头，并可放行原生 WebRTC，避免国内腾讯会议/飞书/B站异常。
3. **Chromium 三重内核级 CDP 伪造** — 通过 `chrome.debugger` 原生注入时区（`setTimezoneOverride`）、语言区域（`setLocaleOverride`）与定位坐标（`setGeolocationOverride`），彻底堵住 Worker 与跨域 iframe 泄露；切到直连页或关闭时干净清除覆盖。
4. **系统语音列表（SpeechSynthesis）过滤对齐** — 仅保留与当前伪造语言匹配的真实操作系统原生语音（不造假对象、不泄露中文语音包）。
5. **标签页级 `Accept-Language` 请求头隔离** — 仅对走代理的标签页按出口国家注入对应 `Accept-Language`，绝不污染直连页面。
6. **内置 6 维一致性自检面板** — 打开弹窗 **详情 → 信号一致性体检**，一眼看到当前网页的分流路线、出口城市精度、时区、语言、语音、内核级 CDP、WebRTC 是否存在任何冲突，并支持一键修复。

---

## 常见问题 FAQ

**Q：打开“引擎级伪造”后，Chrome 顶部出现黄色提示条“GeoRoute 开始调试此浏览器”，正常吗？**  
完全正常。这是 Chrome 对 `chrome.debugger` 接口的系统级提示，说明底层内核伪造正在生效。如果你觉得占地方，可以右键你的 Chrome 桌面快捷方式 → **属性** → 在 **目标** 末尾加一个空格和 `--silent-debugger-extension-api`，重启浏览器即可隐藏该提示条。

**Q：我已经开了全自动分流，但想单独让某一个网站固定在指定城市，可以吗？**  
可以！在那个网页点开 GeoRoute → 切到 **网站** 标签页 → 点 **此网站** 卡片，为它单独设置专属位置。手动设置的网站专属位置优先级最高，不会被自动分流覆盖。

**Q：GeoRoute 会修改我的 Clash 节点配置或转发我的上网流量吗？**  
不会。GeoRoute 只从你电脑本地的 Clash 控制器读取“当前网站走了哪个节点”，不接管、不转发任何网络流量。

---

## 隐私安全与开源协议

- **零遥测、零自有服务器**：所有配置、控制器密钥、缓存节点城市仅保存在你的浏览器本地（`browser.storage.local`），绝不上传，且在调试日志中自动脱敏。
- **开源协议**：本项目基于 [GeoSpoof](https://github.com/GeoSpoof/geospoof) 按 **Apache License 2.0** 协议独立二次开发并开源（详见 [LICENSE](LICENSE) 与 [NOTICE](NOTICE)），与 GeoSpoof LLC 无隶属或背书关系。

---

> ⚠️ **不要直接加载 GitHub 的「Code → Download ZIP」源码包**，那里没有 `manifest.json`，Chrome 会报「清单文件缺失或不可读取」。请用 Releases 里的 `georoute-chromium-*.zip`，或按下文自己构建后加载 `dist` 文件夹。

## 本仓库（GOXF fork）的维护方式

- 上游：[yinyues2/georoute](https://github.com/yinyues2/georoute)（再往上是 GeoSpoof，Apache-2.0）。上游有更新时，在 GitHub 仓库页点 **Sync fork → Update branch** 同步。
- 发版：推送 `v*` 标签（如 `v2.3.0`），或在 Actions 里手动运行 **Release**，会自动构建 Chromium / Firefox 压缩包并发布到 Releases。

## 开发者从源码构建

需要 Node.js >= 24（或兼容 Vite 的版本）：

```bash
npm ci
npm run type-check
npm run lint
npm test
npm run build:chromium   # 构建产物输出到 dist/
npm run build:firefox    # 构建产物输出到 dist/
```
