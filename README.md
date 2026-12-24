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

[✨ 核心能力](#-核心能力) · [📸 界面预览](#-界面预览) · [🧭 精简设计](#-为什么是无限画布核心) · [📦 安装](#-安装) · [🧬 与上游的关系](#-与上游的关系)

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
| 📁 **嵌套素材库** | 多层嵌套文件夹树、面包屑导航、逐层展开；新建文件夹后直接在目录行内自动命名；删除文件夹时内容上移不丢数据 |
| ✏️ **图片重命名** | 素材库图片可通过卡片铅笔按钮或右键菜单行内改名（Enter / 失焦保存，Esc 取消）；多图条目中的单张图片自动拆分独立命名 |
| ☁️ **上传临时区** | 点击或拖拽本地图片（PNG / JPG / WebP / GIF）先进入宿主临时区，再移入素材库文件夹；不会自动进入画布 |
| 🕘 **历史生成** | 「保存到素材库」只创建副本，**历史记录保留一份**；也可删除单张历史图片、加入画布 |
| 🔍 **大图预览** | 双击或右键菜单「查看图片」打开大图：以鼠标为锚点的滚轮缩放（50%–800%）、放大后拖动平移、缩放比例重置、完整提示词与模型记录 |
| 🧭 **有序移动** | 移动 / 加入素材库采用可展开的文件夹树：点击文件夹仅选中目标，必须确认「确认加入 / 确认移动 / 确认保存」才会执行 |
| 🚀 **懒加载缩略图** | 卡片接近可视区域时才加载并下采样为最长边 360px 的 WebP，带内存缓存与占位骨架；大图预览仍加载原图 |
| ⚙️ **精简设置** | 设置页名称「无限画布」，仅保留 **模型**、**提示词增强设置**、**通用**（提示词注入 / 工具注入） |

> **关于三个标签页**：素材库 / 上传图片 / 历史生成都支持「加入画布」，都能管理图片；不再包含旧版 AI 生成标签页。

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
| 宿主负担 | Studio、模板、分享、更新、对象存储、Agent 工具等 | 只保留画布依赖的生成、存储、设置与技能能力；其余逐批移除 |
| 数据兼容 | 使用 `/api/dsh-imagegen/*` 与 `~/.dsh/dsh-imagegen/` | **沿用同一数据目录与路由前缀**，已有画布与素材不丢；请勿同时启用上游插件 |

<details>
<summary><b>🧹 已经移除的上游内容（点击展开）</b></summary>

- **客户端**：只保留画布必需模块，删除了 Studio、独立结果页、独立画廊/历史、对比、电商、提示词反推等旧界面
- **模板子系统**：后台同步定时器、模板与模板收藏接口、客户端模板 API、约 4MB 模板样例数据
- **Agent 侧**：不再注册上游 Agent 生图工具、`/edit_image` 命令与系统提示词注入，避免和独立安装的生图插件冲突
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

下载 [v0.2.2 Release](https://github.com/Wizard-Aox/dsh-infinite-canvas/releases/tag/v0.2.2) 中的 tarball，或克隆本仓库后构建：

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
| 与上游共存 | ❌ 请勿同时启用，避免路由与数据目录冲突 |

---

## 🛠️ 开发

要求：Node.js 20+、pnpm。

```powershell
pnpm install --frozen-lockfile --ignore-scripts
pnpm run typecheck   # 类型检查
pnpm test            # 存储层回归测试（隔离临时数据根）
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
