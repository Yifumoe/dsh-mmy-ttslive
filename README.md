# dsh-mmy-ttslive · 台词悬浮窗

把本地 TTS 正在播的**每一段**同步显示成桌面字幕。无边框、置顶、可缩放的小窗，两套皮肤，风格沿用绫波丽冷调。

**版本 0.1.0** · **Windows 10/11** · **Node.js ≥ 18** · **零依赖** · [Apache-2.0](LICENSE)

[装之前先评估](#装之前先评估) · [安装](#安装) · [跑起来](#跑起来) · [接口](#接口serverjs只监听-127001) · [和 TTS 接线](#和-tts-接线) · [配皮肤](#配皮肤) · [停止 / 卸载](#停止--卸载) · [已知边界](#已知边界) · [开发](#开发) · [坑](#坑都踩过)

![皮肤 A · 通栏条幅](assets/preview-a.png)

![皮肤 B · 悬浮卡](assets/preview-b.png)

> 两张图是仓库里真实的 `ui/skin-a.xaml` / `ui/skin-b.xaml` 离屏渲染的，不是画的示意图。

## 装之前先评估

1. **平台兼容性。** 只有 Windows 能跑：窗口是 PowerShell + WPF，仓库 `os` 字段写死 `win32`。需要 Windows 10/11、系统自带的 Windows PowerShell 5.1、.NET Framework 4.7.2+（Win10 1803 之后自带，不用另装；用 PowerShell 7 则要装 .NET 桌面运行时）、Node.js ≥ 18（只用内置模块，**不需要 `npm install`**）。非 Windows 用户装了也用不了，只能读代码。
2. **它不是 DSH 插件。** 这是一个独立的 Windows 小工具，没有插件清单、不往 `~/.dsh` 里注册任何东西。DSH 侧只是调用方：宿主的 `say.js` 说话前探一次 `/health`，不通就拉 `launch.ps1`。想手动用，clone 下来直接跑即可。
3. **会动什么。** 只绑 `127.0.0.1`（端口 7788，占用则顺延 7789–7791），**不写注册表、不开机自启、不装服务、无安装器**。运行时落这些文件：

   | 文件 | 作用 |
   | --- | --- |
   | `.cache/ttslive-port.txt` | 实际监听端口，调用方靠它对齐，别写死 7788 |
   | `.cache/ttslive-latest.json` | 末句与序号，重启后恢复用；删掉就没有末句恢复 |
   | `.cache/launch.log` / `.cache/ttslive.log` | 启动与服务日志 |
   | `.cache/window-alive.txt` | 窗口心跳（每 5 秒），宿主靠它区分「服务活着但窗口关了」 |
   | `state.json` | 窗口位置、皮肤、透明度（已 gitignore） |

4. **字幕接口没有鉴权。** 只绑环回地址、不发 CORS 头，浏览器页面不能跨源推字，但**本机任意进程都能发 HTTP**。不要把 7788–7791 转发、反代或放到公网：能连上端口的人就能往你屏幕上写任意文字。
5. **看屏是可选功能，默认关闭。** 开启后按宿主提供的授权方式工作，见[可选看屏](#可选看屏)。

拿不准时，可以先只起接口层（`node server.js`）用 `curl` 推一句试试，确认没问题再拉窗口。

## 安装

没有包管理器这一层，clone 到本地就能跑。

### 从源码

```powershell
git clone https://github.com/Yifumoe/dsh-mmy-ttslive.git
cd dsh-mmy-ttslive
# 起服务 + 窗口（幂等，重复跑只补没起的部分）
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\launch.ps1
```

### 从压缩包

仓库 `files` 字段列的就是发布内容（`server.js`、`caption-client.ps1`、两份 ps1、`ui/`、`assets/`、`scripts/`、文档）。解压到任意目录后同样跑 `launch.ps1`。脚本用自身目录定位，不绑死盘符。

### 确认安装

1. 窗口出现，底部/桌面上有一条待机条；`Get-Content .\.cache\ttslive-port.txt` 能读到端口。
2. 推一句试试（见[快速验证](#快速验证)），字幕窗应立即换字。
3. 念完约 3 秒收成 34px 待机条，尾部字幕仍在；鼠标移入即展开。

### 快速验证

```powershell
$port = (Get-Content .\.cache\ttslive-port.txt).Trim()
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:$port/caption" `
  -ContentType 'application/json' -Body '{"text":"你好，字幕窗","index":1,"total":1}'
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:$port/clear"
```

窗口没出现先看 `.cache\launch.log` 和 `.cache\ttslive.log`。

## 跑起来

```powershell
# 幂等启动：只补没起的部分（先 server.js，再 WPF 窗口）
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\launch.ps1
```

`node` 要在 PATH（或设 `TTSLIVE_NODE` 指向 node.exe）。找不到 node 时会依次试 PATH、`%ProgramFiles%\nodejs`、`%ProgramFiles(x86)%\nodejs`、`%LOCALAPPDATA%\Programs\nodejs`。

只想起接口层：`node server.js`；只重开窗口：`powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\ttslive.ps1`；`npm start` 等价于 `launch.ps1`（仍然不需要 `npm install`）。

在 DSH 里正常不用手动：`mmy_say` 说话前会自动拉起。窗口被关掉也会被重新拉起，除非设置页「语音 → 台词悬浮窗」总开关为 0。

## 接口（server.js，只监听 127.0.0.1）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/health` | `{ok, seq, skin}`，给调用方探活 |
| GET | `/next?since=N&instance=ID` | 窗口异步轮询最新字幕。带上次的 `seq` 与 `instance` 可识别服务重启。有变化返回 `{has:true, instance, seq, text, index, total, prev, next, duration, breaks, speed, live, ts}`，无变化返回 `{has:false, instance, seq}`。旧客户端可省略 `instance` |
| GET | `/history?limit=N` | `{items:[{seq, text, index, total, ts}], total}`；默认 20，上限 **60** |
| POST | `/caption` | 更新当前字幕：`{text, index?, total?, duration?, prev?, next?, breaks?, speed?}` → `{ok, seq}`；`text` 为空返回 400 |
| POST | `/clear` | 播放结束：`live=false` 且 `seq+1`，文本留在屏幕上 |
| GET/POST | `/skin` | POST `{skin:"a"|"b"}`，GET 返回 `{skin}`；兼容保留，**WPF 窗口不消费**，切皮肤用右键面板/托盘 |
| GET | `/state` | `{skin, seq, text, index, total, live, historyTotal}`，查看当前状态 |

`breaks` 是句内停顿切点（0–1 比例），驱动字幕的波浪/进度轴；`speed` 用来对齐字速（默认 1.12）。

服务把末句和序号写进 `.cache/ttslive-latest.json`。重启后按**已结束**状态恢复末句，下一句照常开始播报；历史列表仍只记录本次运行的字幕。删掉这份缓存即可移除重启恢复。

字幕接口沿用原协议、不要求凭证。请保持端口仅供本机使用。

## 可选看屏

看屏默认关闭。它会让宿主抓一张当前屏幕、本地 OCR，再把结果排进会话，所以授权比字幕严格得多。

前提：宿主已安装带授权回填的 `tools/look-now.mjs`（在宿主工作区，不在本仓库）。先退出字幕窗并停止字幕服务，然后在受信任的 PowerShell 会话里**同时**启动两者：

```powershell
$env:TTSLIVE_ENABLE_LOOK = '1'
try { powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\launch.ps1 }
finally { Remove-Item Env:TTSLIVE_ENABLE_LOOK -ErrorAction SilentlyContinue }
```

启动器为这对进程生成**仅在内存里持有**的窗口凭证；核对监听端口确实归新起的服务进程后才交给窗口。看屏触发与状态查询需要窗口凭证，助手的回填凭证只对当次请求有效且只能成功一次；过期、请求 ID 不符或重放的结果都不会改写状态（返回 401 / 409）。

单独重开窗口时字幕照常可用，看屏需要重新用这一对进程启动。未启用时窗口上的「看」按钮置灰，悬停提示「未启用看屏」。常规字幕接线不受影响。

## 和 TTS 接线

窗口不知道音频怎么播，它只收「现在该显示哪一句」。接法只有一处：**每段音频开始时 POST 一次 `/caption`**。

端口从 `.cache/ttslive-port.txt` 读，不要写死 7788：

```bash
# Git Bash / cmd：用 curl.exe，不是 PowerShell 里的 curl 别名
PORT=$(cat .cache/ttslive-port.txt)
curl.exe -s -X POST "http://127.0.0.1:$PORT/caption" \
  -H "Content-Type: application/json" \
  -d '{"text":"这一句要显示的字幕","index":1,"total":3}'
```

```python
# Python（标准库，无依赖）
import json, pathlib, urllib.request
port = pathlib.Path(".cache/ttslive-port.txt").read_text().strip()
req = urllib.request.Request(
    f"http://127.0.0.1:{port}/caption",
    data=json.dumps({"text": "这一句要显示的字幕", "index": 1, "total": 3}).encode(),
    headers={"Content-Type": "application/json"},
)
urllib.request.urlopen(req, timeout=2).read()
```

本机 DSH 链路（下面这些文件在宿主工作区 `D:\DSH-MMYMOE`，**不在本仓库**，只是举例）：

1. `mmy-life/resources/voice/say.py` 按句切段、逐句合成播放，后台队列把每段 POST 到 `/caption`（端口先读 `.cache/ttslive-port.txt`，再依次试 7788–7791）；
2. `mmy-life/lib/core/say.js` 只负责说话前探活：`/health` 60 秒内只探一次，不通就跑 `launch.ps1`；
3. 窗口显示；念完约 3 秒收成 34px 待机条，下一段来了直接展开换字。

## 配皮肤

- **A · 通栏条幅**：960×118，底部居中。安静，最像字幕。
- **B · 悬浮卡**：720×190，带编号、时间、网格底纹与段进度。

1. **运行时切**：右键窗口 → 控制面板选 A / B；或托盘图标右键 → 皮肤。选择写进 `state.json`，下次启动沿用。
2. **改样式**：直接改 `ui/skin-a.xaml` / `ui/skin-b.xaml`。两套要同步改，别只改一边。
3. **颜色**：对齐宿主工作区 `tools/style-tokens.mjs` 的绫波丽冷调（不在本仓库）。现行落点：
   - 底：A `#F4F9FC` / B `#F7FBFD`；主色 `#176B91`，深字 `#0D4F68`
   - 文本 `#203849` / `#476173` / `#556C7F`（小字，对 `#F4F9FC` 对比度 5.16:1）；次要提示 `#5A7286`（4.74:1）
   - 发丝线一律青蓝 alpha（`#28698A0F` / `#28698A30` / `#28698A40`），不用中性灰；直角不用圆角，靠发丝线分层不靠投影
4. 改完重开窗口（先关掉旧窗口）。

其他交互：8 方向边缘缩放（7px 内是缩放、不是拖窗；最小 420×64）；拖过的位置会记住；鼠标穿透（`WS_EX_TRANSPARENT`）可在托盘/右键面板切换；历史在右键控制面板的「历史记录」或托盘菜单里看。

## 停止 / 卸载

- **只关窗口**：右键面板「退出」或托盘「退出」。服务还在，下次说话会自动重开窗口。
- **连服务一起停**：

  ```powershell
  $port = (Get-Content .\.cache\ttslive-port.txt).Trim()
  Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue |
    Select-Object -ExpandProperty OwningProcess -Unique |
    ForEach-Object { Stop-Process -Id $_ -Force }
  ```

- **卸载**：没有安装器、不写注册表、不开机自启。停掉进程后直接删仓库目录即可；设过 `TTSLIVE_NODE` 就顺手删掉。宿主 `say.js` 的自动拉起是宿主侧行为，探不到服务会自己跳过。

## 目录

```
ttslive.ps1          WPF 窗口主体：皮肤、控制面板、历史窗、8 方向缩放（保持纯 ASCII）
server.js            字幕 HTTP 服务：/caption 入队，窗口 /next 短轮询，可选看屏授权
caption-client.ps1   窗口侧字幕轮询客户端（异步请求 + 端口重读）
launch.ps1           幂等启动脚本（先 server 后窗口；用自身目录，node 可用 TTSLIVE_NODE 覆盖）
ui/skin-a.xaml       皮肤 A
ui/skin-b.xaml       皮肤 B
ui/menu.xaml         右键控制面板
assets/avatar.jpg    窗内头像 / 托盘图标（换成自己的图即可）
assets/preview-*.png README 截图（由 ui/*.xaml 离屏渲染）
scripts/check-ascii.js  自检：三份 ps1 必须纯 ASCII
state.json           窗口位置、皮肤、透明度（运行时生成，已 gitignore）
test/                Node 与 PowerShell 回归（字幕协议、重启恢复、看屏授权）
```

早期还有一个 Electron 试验版和一批一次性调试脚本（`click-*` / `probe-*` / `launch-wmi.ps1` 等），**2026-11-04 已删除**——它们不参与现行链路、硬编码本机路径，`npm start` 还会走错路线。需要看旧实现就翻 git 历史。

## 已知边界

- **只支持 Windows。** 窗口是 WPF，没有跨平台计划。
- **字幕接口无鉴权。** 只靠环回绑定与无 CORS 头。环回不等于授权：本机任意进程都能推字、也能读 `/history`。
- **看屏会读屏幕内容。** 所以默认关闭，且触发与回填都单独授权。它抓的是整屏，不区分窗口。
- **`/next` 是 220ms 短轮询**，不是长轮询。改协议时 `server.js` 与 `ttslive.ps1` 的 `$timer` 段要一起改。
- **历史只记本次运行**，进程重启就空；只有末句会从缓存恢复。
- **看屏助手有 150 秒防卡死兜底**，而服务端接受回填的期限是 120 秒。超期回填会被拒（401/409），状态不会被改写——两个计时起点在不同进程，刻意不对齐。

## 开发

```powershell
npm run check    # node --check server.js + 三份 ps1 纯 ASCII 校验
npm test         # 字幕协议回归（Node，6 例）
powershell -NoProfile -File .\test\caption-client.test.ps1   # 窗口侧轮询回归
```

截图不是手画的：`.cache/render-skins.ps1` 把 `ui/*.xaml` 离屏渲染成 `assets/preview-*.png`。

## 坑（都踩过）

- **子进程不能 `detached: true`**：Windows 的 `DETACHED_PROCESS` 下 powershell.exe 拿不到控制台，会静默 `exit 0`，脚本一行都不跑、日志也不写。用 `windowsHide: true` 即可。2026-11-03 踩过一次，`say.js` 的自动拉起一度完全失效。
- `ttslive.ps1` 必须保持纯 ASCII（PowerShell 5.1 读 UTF-8 无 BOM 会乱码）。`npm run check` 会拦。
- `server.js` 和窗口都靠 `.cache/ttslive-port.txt` 对齐端口；端口顺延后不要硬编码 7788。
- 鼠标穿透状态下点不到窗口，先切回来再操作。
- 别用 `Start-Process powershell` 直拉窗口（某些终端会留黑框）；`launch.ps1` 里已改成 `Start-Process -WindowStyle Hidden`。

## 版本历史

### 0.1.0（2026-11-29）

- **看屏访问控制**：默认关闭；`TTSLIVE_ENABLE_LOOK=1` 且由启动器同时拉起服务与窗口时才启用；窗口凭证与助手一次性回填凭证分离，回填绑定请求 ID，过期/重放不覆盖状态。
- **末句持久化**：`/caption` 与 `/clear` 之后把末句写进 `.cache/ttslive-latest.json`，服务重启后按已结束状态恢复，不再一重启就丢上一句。
- **服务重启后字幕不丢**：`/next` 带 `instance` 识别重启；窗口逐句轮询改为异步单请求，端口文件变化后自动重读并限频记日志。
- **看屏按钮改服务端记状态**：不再 spawn 完立刻复原，窗口轮询 `/look` 拿真实结果。

## License

代码以 [Apache-2.0](LICENSE) 授权。`assets/avatar.jpg` 是本机头像素材，随仓库公开；换成自己的图即可，替换前确认你有权使用。安全问题怎么报、使用边界见 [SECURITY.md](SECURITY.md)；想改代码见 [CONTRIBUTING.md](CONTRIBUTING.md)。
