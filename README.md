<div align="center">

# dsh-infinite-canvas

**以无限画布为核心的 DeepSeek Harness AI 图像创作工作台**

把灵感、参考图与生成配置放在同一张无限画布上，从生成到归档都在一个界面里完成。

[![npm version](https://img.shields.io/npm/v/dsh-infinite-canvas-xaihi?style=flat-square&logo=npm&label=npm&color=cb3837)](https://www.npmjs.com/package/dsh-infinite-canvas-xaihi)
[![npm downloads](https://img.shields.io/npm/dm/dsh-infinite-canvas-xaihi?style=flat-square&label=downloads&color=cb3837)](https://www.npmjs.com/package/dsh-infinite-canvas-xaihi)
[![GitHub release](https://img.shields.io/github/v/release/Wizard-Aox/dsh-infinite-canvas?style=flat-square&logo=github&label=release&color=181717)](https://github.com/Wizard-Aox/dsh-infinite-canvas/releases)
[![License](https://img.shields.io/badge/license-Apache--2.0-3b82f6?style=flat-square)](LICENSE)
[![DSH Plugin](https://img.shields.io/badge/DSH-plugin-7c3aed?style=flat-square)](https://github.com/Wizard-Aox/dsh-infinite-canvas)
[![Canvas First](https://img.shields.io/badge/design-canvas--first-f59e0b?style=flat-square)](#-为什么是无限画布核心)
[![Fork of dsh-imagegen](https://img.shields.io/badge/fork%20of-dsh--imagegen-0ea5e9?style=flat-square&logo=github)](https://github.com/dickpy/dsh-imagegen)

[✨ 核心能力](#-核心能力) · [🤖 Agent 工具](#-agent-工具) · [📸 界面预览](#-界面预览) · [🧭 精简设计](#-为什么是无限画布核心) · [📦 安装](#-安装) · [🧬 与上游的关系](#-与上游的关系)

</div>

> **🔀 魔改声明**  
> 本项目是 [dickpy/dsh-imagegen](https://github.com/dickpy/dsh-imagegen)（Apache-2.0，上游 v1.27.2 / commit `90a2fce`）的 **社区魔改分支**，不是上游官方版本，也不代表上游作者背书。  
> 我们采用了更明确的 **以无限画布为核心的精简设计**：只保留无限画布工作台、生成配置与图片管理，移除了上游 Studio、模板库、独立结果页、分享、自动更新等与画布核心无关的界面与模块。完整修改记录见 [NOTICE](NOTICE)。

---

## 📸 界面预览

### 无限画布 · 节点式生成

![无限画布工作台：图片节点、参考图连线与生成配置节点](https://raw.githubusercontent.com/Wizard-Aox/dsh-infinite-canvas/main/docs/screenshots/canvas.webp)

### 图片管理 · 素材库 / 上传图片 / 历史生成

![图片管理窗口：嵌套文件夹树、缩略图网格与卡片快捷操作](https://raw.githubusercontent.com/Wizard-Aox/dsh-infinite-canvas/main/docs/screenshots/image-manager.webp)

| 右键快捷菜单 · 重命名 / 查看图片 / 移动 / 删除 | 大图预览 · 滚轮缩放、放大拖动、提示词记录 |
| :---: | :---: |
| ![图片右键菜单](https://raw.githubusercontent.com/Wizard-Aox/dsh-infinite-canvas/main/docs/screenshots/context-menu.webp) | ![大图预览与缩放控制](https://raw.githubusercontent.com/Wizard-Aox/dsh-infinite-canvas/main/docs/screenshots/preview.webp) |

---

## ✨ 核心能力

| 模块 | 能做什么 |
| --- | --- |
| 🎨 **无限画布** | 全屏画布工作台，支持文本 / 图片 / 文件 / 配置节点；自由连线、框选、画布切换、自动保存、撤销重做 |
| ⚙️ **生成配置** | 配置节点独立记忆提示词、模型、尺寸、清晰度与张数；支持提示词增强前后对比；选中配置节点时输入图片自动标记「图一 / 图二…」 |
| ⚡ **基于此图生成** | 图片节点底部工具栏的星形按钮（与配置节点同款图标）：一键在图片节点右侧创建并连接新的生成配置节点，同时打开生成输入栏 |
| 🖼️ **图片管理** | 底栏「图片管理」直达：素材库 / 上传图片 / 历史生成三个标签页；支持多选批量操作与每张图片的快捷操作 |
| 🧰 **工具箱 · 图层工作台** | 底栏技能库后的「工具箱」入口，不调用模型、不改原图。支持独立的图层工作台**实例**：可新建多个、重命名、收藏、删除并自动保存；可从画布或图库右键／「添加到…」送入任一实例或显式新建实例。在画布选中图片后点击图片的图层工作台按钮或工具箱，未关联实例的图片会作为**可编辑图层**加入最近更新的已有实例（没有实例时才新建），并立即出现在图层列表与操作框中。每张图片（包括第一张）都是可编辑图层；旧实例的固定底图会在读取时自动提升为最底层图层。也可从工具箱打开透明空白实例并从图库或文件管理器拖入 PNG／JPEG／WebP／GIF 图层。**工作区是无限画布**：原始画幅只作范围参考，所有图层可自由移动、缩放并移出原始范围，支持滚轮／按钮缩放、拖动平移、适应全部可见内容与 1:1 显示；合成和导出按原始画幅与所有可见图层的外接矩形自动扩大（单边上限 8192px）。支持文字图层、拖动或方向键定位、**宽高滑块与比例锁定**、旋转、不透明度、显隐、透明边缘描边增强；**拖动图层名称即可调整叠放顺序**，每个图层条目自带删除按钮，**双击名称或右键条目的菜单可重命名**。保存为新节点并可重新打开继续编辑；旧版「可编辑海报」节点自动迁移为实例 |
| 📁 **嵌套素材库** | 多层嵌套文件夹树、面包屑导航、逐层展开；新建文件夹后直接在目录行内自动命名；删除文件夹时内容上移不丢数据 |
| ✏️ **图片重命名** | 素材库图片可通过卡片铅笔按钮或右键菜单行内改名（Enter / 失焦保存，Esc 取消）；多图条目中的单张图片自动拆分独立命名 |
| ☁️ **上传临时区** | 点击或拖拽本地图片（PNG / JPG / WebP / GIF）先进入宿主临时区，再移入素材库文件夹；不会自动进入画布 |
| 🕘 **历史生成** | 「保存到素材库」只创建副本，**历史记录保留一份**；也可删除单张历史图片、加入画布 |
| 🔍 **大图预览** | 双击或右键菜单「查看图片」打开大图：以鼠标为锚点的滚轮缩放（50%–800%）、放大后拖动平移、缩放比例重置、完整提示词与模型记录 |
| 🧭 **有序移动** | 移动 / 加入素材库采用可展开的文件夹树：点击文件夹仅选中目标，必须确认「确认加入 / 确认移动 / 确认保存」才会执行 |
| 🚀 **懒加载缩略图** | 卡片接近可视区域时才加载并下采样为最长边 360px 的 WebP，带内存缓存与占位骨架；大图预览仍加载原图 |
| 🤖 **Agent 工具** | 10 个 `canvas_*` 工具：**全部在宿主持久化文档上后台工作**，读取/创建/修改/连线不要求画布页面打开；新增 `canvas_run_config_node`，按生成配置节点及连入的文本/图片自动生图并在节点右侧挂回结果；由「通用 → 工具注入」实时控制注册 |
| ⚙️ **精简设置** | 设置页名称「无限画布」，仅保留 **模型**、**提示词增强设置**、**通用**（提示词注入 / 工具注入，两个开关都真实生效） |

> **关于三个标签页**：素材库 / 上传图片 / 历史生成都支持「加入画布」，都能管理图片；不再包含旧版 AI 生成标签页。

---

## 🤖 Agent 工具

自 v0.4 起，无限画布的 Agent 工具直接在宿主侧 `CanvasStore` 上读写持久化文档：即使当前界面是对话、无限画布未打开，也可以后台读取、创建/修改节点和连线。浏览器画布仍可在前台手动编辑，并会定时拉取宿主 revision 变更；遇到并发保存时使用三方合并（本地视图/节点操作与后台修改尽量都保留）。`CanvasPresence` 现在只作为在线选中项/当前画布的可选提示，不再是 Agent 写入的前置条件。

| 工具 | 作用 |
| --- | --- |
| `canvas_state` | 从宿主持久化文档读取画布（可选 `canvas_id`，省略时优先当前打开的画布，否则最近更新的画布）：标题、revision、视口、节点（id / 类型 / 位置 / 尺寸 / 提示词等）、连线及在线选中项 |
| `canvas_view` | 查看图片节点像素；可传 `node_ids` 在后台查看，省略时使用在线选中项 |
| `canvas_add_node` | 创建节点：`text` 文本、`config` 生成配置、`sketch` 草图板、`image` 图片（用已完成任务的 `task_id`、已有图片节点的 `source_node_id` 复制，或用 `local_path` 直接导入本机 PNG/JPEG/WebP/GIF 作为画布素材/参考图）；支持坐标、标题、提示词、模型、渠道、尺寸、质量、张数、模式等 |
| `canvas_update_node` | 修改已有节点：标题 / 位置 / 尺寸；文本节点内容 / 字号 / 粗体；配置节点提示词 / 模型 / 渠道 / 尺寸 / 质量 / 张数 / 模式 |
| `canvas_connect` | 连接两个节点搭建生成工作流（拒绝自连与重复连线） |
| `canvas_generate_image` | 使用当前配置的文生图渠道生成图片；可用默认模型或指定已配置模型；支持后台模式、查询/取消任务 |
| `canvas_edit_image` | 编辑图片；可传入任务返回的附件引用、`source_node_id`（后台读画布节点），或 `source: "canvas_selection"` 编辑在线选中的图片节点；支持额外参考图 |
| `canvas_run_config_node` | **按画布配置节点生图/图生图**：读取配置节点的 prompt / model / channelId / size / quality / count；自身 prompt 为空时拼接连入的非标注文本节点；连入图片按连线顺序作为底图/参考图；任务提交后默认在配置节点右侧创建 `count` 个图片节点并连 `config → image`，即使 `wait_for_completion=false` 也由宿主队列监听器在完成后写入 `asset/status`（失败/取消写 `error`），与 UI 生成配置逻辑一致 |
| `canvas_get_task` | 查询生图 / 编辑任务状态；完成后返回图片引用，可在结果卡片旁直接查看 |
| `canvas_cancel_task` | 取消排队中或运行中的生图任务 |

**典型流程**

1. 想搭建工作流 → 即使无限画布没打开，也可用 `canvas_add_node` / `canvas_update_node` / `canvas_connect` 在后台创建文本、图片、配置节点并连线（可用 `canvas_id` 指定画布）。
2. 想了解当前画布或有选中图片 → `canvas_state` / `canvas_view`；`canvas_view(node_ids=[...])` 可在后台直接查看指定节点。
3. 按配置节点出图 → `canvas_run_config_node(config_node_id=...)`：宿主解析配置与上游输入、提交共享队列，并像 UI 一样自动更新配置节点、创建连接的生图占位节点，任务结束后填充 `asset/status`；也可用 `wait_for_completion=false` 后台等待宿主监听器收尾。
4. 需要临时显式生图/编辑 → `canvas_generate_image` / `canvas_edit_image`；需要把已有结果登记为画布节点时仍可用 `canvas_add_node(type="image", task_id="…", image_index=0)`。

**开关行为**

- `设置 → 无限画布 → 通用 → 工具注入`：关闭后立即注销全部 `canvas_*` 工具，Agent 不再看到它们；开启后重新注册。
- `设置 → 无限画布 → 通用 → 提示词注入`：开启后向 Agent 注入画布使用说明和当前可用渠道/模型列表；关闭后移除该提示词段落。
- Agent 画布工具全部走宿主后台（`CanvasStore` 原子 update + revision 校验），不要求 DSH 当前界面是无限画布；画布页面在线时会定时读取宿主的更新并与本地编辑合并。

---

## 🧭 为什么是「无限画布核心」

这个分支不是简单换皮，而是按「无限画布是唯一主界面」重新收口。

| 维度 | 上游 `dickpy/dsh-imagegen` | 本分支 `dsh-infinite-canvas-xaihi` |
| --- | --- | --- |
| 产品中心 | 对话生图 + 三栏 Studio + 画布等多入口 | **只有无限画布** 作为主工作台 |
| 图片管理 | 独立画廊 / 历史页 / 结果页等 | 统一的 **图片管理** 窗口，围绕画布素材流设计 |
| 模板库 | 内置模板与收藏、后台定时同步 | **完整移除**（接口、同步定时器、约 4MB 样例数据） |
| 画布生成流 | 图片节点另带模型选择器 | 模型统一由配置节点决定；新增「基于此图生成」一键续接配置 |
| 历史与素材库 | 独立语义 | 历史保留生成记录；**保存到素材库为复制副本**，不删除历史 |
| 宿主负担 | Studio、模板、分享、更新、对象存储、面向独立生图入口的 Agent 工具等 | 只保留画布依赖的生成、存储、设置、技能与**面向画布的 `canvas_*` Agent 工具**；其余逐批移除 |
| 数据兼容 | 使用 `/api/dsh-imagegen/*` 与 `~/.dsh/dsh-imagegen/` | **沿用同一数据目录与路由前缀**，已有画布与素材不丢；请勿同时启用上游插件 |

<details>
<summary><b>🧹 已经移除的上游内容（点击展开）</b></summary>

- **客户端**：只保留画布必需模块，删除了 Studio、独立结果页、独立画廊/历史、对比、电商、提示词反推等旧界面
- **模板子系统**：后台同步定时器、模板与模板收藏接口、客户端模板 API、约 4MB 模板样例数据
- **Agent 侧**：不沿用上游的 `generate_image` / `edit_image` 等独立生图工具与 `/edit_image` 命令（避免与独立安装的生图插件冲突）；改为在 `canvas_*` 命名空间下重新组织画布读写与生成工具，具体见 [Agent 工具](#-agent-工具)
- **旧宿主路由 / 模块**：会话与 Agent 图片、图片分享、对象存储探测与后台同步、自动更新、诊断查询、客户端启动上报、任务取消 / 重试等；并删除 `image-share`、`updater`、`storage-sync` 等无用模块

</details>

---

## 📦 安装

### 从 npm 安装（推荐）

```powershell
dsh plugin --profile web add dsh-infinite-canvas-xaihi
```

> npm 包名为 `dsh-infinite-canvas-xaihi`：`dsh-infinite-canvas` 已被另一个无关项目占用；GitHub 仓库仍名为 `Wizard-Aox/dsh-infinite-canvas`。

### 从 GitHub Release 或本地源码安装

下载 [v0.4.1 Release](https://github.com/Wizard-Aox/dsh-infinite-canvas/releases/tag/v0.4.1) 中的 tarball，或克隆本仓库后构建：

```powershell
git clone https://github.com/Wizard-Aox/dsh-infinite-canvas.git
cd dsh-infinite-canvas
pnpm install --frozen-lockfile --ignore-scripts
pnpm run typecheck
pnpm test
pnpm run build
```

然后将仓库目录作为本地 bundle 安装到 DSH profile。

> ⚠️ 安装前请先停用原 `@dickpy/dsh-imagegen`。本分支沿用旧路由与数据目录，**两者不要同时启用**。

### 首次配置

1. 打开 **设置 → 无限画布**
2. 在「模型」中填写你的渠道（API 地址、密钥、模型）
3. 需要提示词增强时，在「提示词增强设置」中选择对话模型
4. 回到左侧栏 **无限画布**，开始创作

原 `@dickpy/dsh-imagegen` 里配置的渠道不会自动迁移，需要在新设置页重新填写一次。

### GPT Image 图片编辑传输（CoderAPI 实测）

在渠道编辑页的「图片编辑传输方式」中按分组选择。默认的「自动」保留原有行为，不影响其他渠道。

| 选择 | 适用分组（`gpt-image-2.6-sunburst`） | 图片与请求 | 结果 |
| --- | --- | --- | --- |
| 自动（沿用现有格式） | 其他兼容渠道 | 原有 multipart 文件上传 | 由上游决定 |
| JSON · 内嵌图片（Data URL） | `coderapi-图片模型-1.5`（原生 4K） | `images: [{ image_url: "data:image/…" }]`，沿用该模型的 `size` / `quality` 参数 | 已实测 `b64_json` |
| JSON · 公网图片 URL | `Codex特惠0.1x`、`image0.7x` | 先上传底图和全部附加参考图，再发送 `aspect_ratio`、`resolution`、`images: [{ image_url: "https://…" }]` | 返回 URL，宿主自动下载为图片 |

选择「JSON · 公网图片 URL」时还需填写「图片上传地址」：

- CoderAPI 填 `https://wcf.coderapi.vip/image-upload/upload`。宿主会用该渠道的 API 密钥，把**被编辑的底图和全部附加参考图**逐张上传（multipart 字段 `file`），只接受实际字节为 PNG、JPEG、WebP 的素材。非本机地址必须为 HTTPS；若上传地址与 API 不同源，密钥也会发送到你填写的上传服务。缺少或填错地址时，渠道列表会提示「缺少上传地址」，不会等到生成时才静默失败。
- 返回的是公开链接，有效期由上传服务决定（实测约 7 天）；期间任何拿到链接的人都能访问，插件无法代为撤销或删除。**请勿上传需要保密的素材。**
- 一次任务只上传一次图片，多张并行结果和单次请求的临时重试会复用这些链接；上传失败或未配置上传地址时不会发出图片编辑请求。
- 画幅和清晰度显式选择时分别传入 `aspect_ratio`（如 `3:4`）和 `resolution`（`1K` / `2K` / `4K`）；选择「自动」时使用已实测的 `1:1` / `1K`。
- 目前仅支持 API 密钥、普通 Base URL 的 Images 渠道；上述两种 JSON 编辑方式都不支持遮罩。启用后旧的 `/images/generations` 开关会被忽略但不会丢失，切回「自动」后仍按旧设置生效。

这两类协议只对编辑模式生效，文生图仍走原有参数。若 URL 结果图很大或下载较慢，可在设置里调大「结果图下载超时」。

---

## 🧬 与上游的关系

- **上游项目**：[dickpy/dsh-imagegen](https://github.com/dickpy/dsh-imagegen)
- **上游版本**：v1.27.2（commit `90a2fce`）
- **上游许可**：Apache License 2.0
- **本分支性质**：社区魔改分支（fork），非官方发布；名称与 npm 包名均与上游区分
- **许可与声明**：[LICENSE](LICENSE) · [NOTICE](NOTICE) · [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)

本分支保留上游的 Apache-2.0 许可与版权声明，并在 [NOTICE](NOTICE) 中逐项记录了自上游快照以来的修改。原上游的模板样例数据已移除，因此不再随包分发相关第三方提示词快照。

---

## 📊 兼容性与数据

| 项目 | 当前行为 |
| --- | --- |
| 协议路由前缀 | 保留 `/api/dsh-imagegen/*`（兼容旧画布资源与客户端协议） |
| 默认数据目录 | `~/.dsh/dsh-imagegen/`（可在设置中覆盖本地存储目录） |
| 画布 / 素材库 / 历史 / 临时区 | 继续读写原目录中的现有数据，升级不丢画布与图片 |
| 设置命名空间 | 新插件行 `dsh-infinite-canvas-xaihi` 的独立命名空间 |
| Agent 画布命令 | 内存队列，随打开的画布存活；写入仍落在既有画布文件与资源目录中 |
| 与上游共存 | ❌ 请勿同时启用，避免路由与数据目录冲突 |

---

## 🛠️ 开发

要求：Node.js 20+、pnpm。

```powershell
pnpm install --frozen-lockfile --ignore-scripts
pnpm run typecheck   # 类型检查
pnpm test            # 存储层 + Agent 画布命令桥回归测试（隔离临时数据根）
pnpm run build       # 生成 lib/index.js 与 lib/client.js
```

<details>
<summary><b>📁 目录结构（点击展开）</b></summary>

```text
dsh-infinite-canvas/
├─ docs/screenshots/          # README 实际界面截图
├─ src/
│  ├─ index.ts                # 宿主入口、设置与路由注册
│  ├─ protocol.ts             # 宿主/客户端协议与路由常量
│  ├─ routes.ts               # 宿主 API 路由
│  ├─ agent-image-tools.ts    # Agent 图像生成/编辑/任务与画布读取工具
│  ├─ agent-canvas-tools.ts   # Agent 画布节点创建/修改/连线工具
│  ├─ canvas-presence.ts      # 当前画布镜像 + Agent 命令队列
│  ├─ engine.ts               # 图像生成引擎
│  ├─ gallery-store.ts        # 素材库（嵌套文件夹、单图移动/删除/重命名）
│  ├─ history-store.ts        # 历史生成记录
│  ├─ temp-uploads-store.ts   # 临时上传区
│  ├─ canvas-store.ts         # 画布文档与资源
│  └─ client/
│     ├─ index.ts             # 注册无限画布侧栏入口、主面板与设置页
│     ├─ CanvasWorkspace.tsx  # 无限画布工作台
│     ├─ ImageManager.tsx     # 图片管理窗口
│     ├─ CanvasOnlyPanel.tsx  # 画布专用根面板
│     ├─ SettingsCard.tsx     # 无限画布设置页
│     └─ ...                  # 画布组件与样式
├─ tests/stores.test.ts       # 存储层回归测试
├─ tests/agent-presence.test.ts # Agent 画布命令桥回归测试
├─ NOTICE                     # 魔改声明与修改摘要
├─ THIRD_PARTY_NOTICES.md
└─ LICENSE
```

</details>

---

<div align="center">

**dsh-infinite-canvas-xaihi** · 社区魔改自 [dickpy/dsh-imagegen](https://github.com/dickpy/dsh-imagegen) · 以无限画布为核心的精简设计

如果这个插件对你有帮助，欢迎在 GitHub 点一个 ⭐ 或到 [Issues](https://github.com/Wizard-Aox/dsh-infinite-canvas/issues) 反馈。

</div>
