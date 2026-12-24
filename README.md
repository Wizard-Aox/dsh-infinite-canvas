# dsh-infinite-canvas

> **魔改声明**：本项目是 [dickpy/dsh-imagegen](https://github.com/dickpy/dsh-imagegen)（Apache-2.0，上游 v1.27.2 / commit `90a2fce`）的 **社区魔改分支**，不是上游官方版本，也不代表上游作者背书。  
> 我们采用了更明确的 **以无限画布为核心的精简设计**：只围绕无限画布工作台、生成配置与图片管理做收口，移除了上游 Studio、模板库、独立结果页、分享、自动更新等与画布核心无关的界面和模块。详细修改记录见 [NOTICE](NOTICE)。

一个以 **无限画布** 为中心的 DeepSeek Harness（DSH）独立插件：在自由画布上组织文本/图片节点，连线到生成配置节点进行 AI 图像生成、参考图迭代与素材归档。

当前版本：`0.2.0`。

GitHub 仓库：[`Wizard-Aox/dsh-infinite-canvas`](https://github.com/Wizard-Aox/dsh-infinite-canvas)  
npm 包：[`dsh-infinite-canvas-xaihi`](https://www.npmjs.com/package/dsh-infinite-canvas-xaihi)（npm 上的 `dsh-infinite-canvas` 已被另一个无关项目占用）

## 核心功能

### 无限画布

- DSH 左侧栏入口「无限画布」直接打开全屏画布工作台，不再套用旧版三栏 Studio
- 节点：文本节点、生成配置节点、图片节点、文件节点、手绘草图/示意图
- 画布切换、新建、重命名、收藏、两步确认删除；画布自动保存并支持撤销/重做
- 图片节点底部工具栏提供 **「基于此图生成」**（配置节点同款星形图标）：一键在图片右侧创建并连接新的生成配置节点，同时打开生成输入栏

### 生成与配置

- 配置节点会记住上次的提示词、模型、尺寸、清晰度与张数（刷新/离开后恢复）
- 选中配置节点时，输入图片节点按实际发送顺序显示「图一 / 图二…」角标
- 配置节点卡片提供「提示词增强」：增强前后对比，可重新增强、保留原文或应用结果
- 生成图片保留提示词来源记录（悬停看全文，预览浮层显示完整提示词与模型）；图片节点不再承担模型选择器，模型只由配置节点/生成输入栏决定

### 图片管理

底栏「图片管理」入口直接打开管理窗口，包含 **素材库 / 上传图片 / 历史生成** 三个标签页：

- **素材库**
  - 多层嵌套文件夹，可展开/收起、面包屑导航；新建文件夹后在目录行内自动命名；支持重命名/删除文件夹（删除时子文件夹与图片上移父级，不丢数据）
  - 多选批量移动/删除，也有每张卡片的快捷操作与右键菜单
  - **支持给素材库图片重命名**（卡片铅笔按钮或右键菜单，行内输入，Enter/失焦保存，Esc 取消）
  - 多图条目中的单张图片重命名时自动拆分为独立条目，不影响其他图片
- **上传图片**
  - 点击或拖拽本地图片（PNG/JPG/WebP/GIF）先进入宿主临时区，不会自动加入画布
  - 临时区图片可移入素材库任意文件夹，也可直接「加入画布」
- **历史生成**
  - 「保存到素材库」会在素材库创建副本，**历史记录保留一份**，不再删除原记录
  - 可加入画布、保存副本或删除单张历史图片
- **通用能力**
  - 三个标签页均支持「加入画布」、多选/取消全选/全选
  - 移动/加入素材库采用可逐层展开的文件夹树：点击箭头展开子文件夹，点击文件夹仅选中目标，必须点击「确认加入 / 确认移动 / 确认保存」才会执行
  - 双击图片或右键菜单「查看图片」打开大图预览：提示词与来源记录，支持以鼠标为锚点的滚轮缩放（50%–800%）、放大后拖动平移、比例显示与重置
  - 卡片使用按需加载的缩略图：接近可视区域时才加载并下采样为最长边 360px 的 WebP，带内存缓存与占位骨架；大图预览仍加载原图

### 设置页

- 设置页名称为 **无限画布**（原「无限画布配置」）
- 界面只保留三组：**模型**（渠道与模型映射）、**提示词增强设置**、**通用**（提示词注入 / 工具注入）
- 已移除配置概览、对象存储同步、图片分享与技能设置等旧界面

## 与上游的关系 / 精简范围

- 上游：[dickpy/dsh-imagegen](https://github.com/dickpy/dsh-imagegen) v1.27.2（commit `90a2fce`），Apache-2.0
- 许可与声明：[LICENSE](LICENSE)、[NOTICE](NOTICE)、[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)
- **客户端**只保留画布必需的模块（约 38 个文件），删除了 Studio、结果页、独立画廊/历史、对比、电商、提示词反推等旧客户端文件
- **宿主层**保留上游生成引擎、画布/素材/历史存储、渠道与提示词增强、技能运行器等画布仍依赖的能力，并已移除：
  - Agent 生图工具、`/edit_image` 命令注册、系统提示词注入
  - 模板库后台同步定时器、模板与模板收藏路由、客户端模板 API、约 4MB 模板样例数据
  - 旧版会话/Agent 图片、图片分享、对象存储测试、自动更新检查、诊断查询、客户端启动上报、任务取消/重试等未使用路由
  - `image-share`、`updater` 等不再使用的宿主模块

## 兼容性与数据

- 为保护已有画布文档、素材库、历史与图片文件，当前版本默认继续使用：
  - 协议路由前缀：`/api/dsh-imagegen/*`
  - 数据目录：`~/.dsh/dsh-imagegen/`（可通过设置中的本地存储目录覆盖）
- 设置通过新插件行 `dsh-infinite-canvas` 的命名空间保存；原 `@dickpy/dsh-imagegen` 中配置的渠道不会自动迁移，请在「设置 → 无限画布」重新填写
- **请勿同时启用原插件与本魔改分支**，两者会使用同一套旧路由/数据目录造成冲突

## 安装

从 npm 安装到 DSH profile：

```powershell
dsh plugin --profile web add dsh-infinite-canvas-xaihi
```

也可以将本目录（含构建产物 `lib/`）作为本地 bundle 安装，或使用 GitHub Release 中的 tarball。安装前确保原 `@dickpy/dsh-imagegen` 已停用。

## 开发

要求 Node.js 20+、pnpm。

```powershell
pnpm install --frozen-lockfile --ignore-scripts
pnpm run typecheck
pnpm test
pnpm run build
```

产物：

- `lib/index.js` — 宿主半部（ESM）
- `lib/client.js` — 浏览器半部

## 目录

```text
src/
├─ index.ts                  # 宿主入口与设置/路由注册
├─ protocol.ts               # 客户端/宿主协议与路由常量
├─ routes.ts                 # 宿主 API 路由
├─ engine.ts                 # 图像生成引擎
├─ gallery-store.ts          # 素材库（嵌套文件夹、单图移动/删除/重命名）
├─ history-store.ts          # 历史生成记录
├─ temp-uploads-store.ts     # 临时上传区
├─ canvas-store.ts           # 画布文档与资源
└─ client/
   ├─ index.ts               # 注册无限画布侧栏入口、主面板与设置页
   ├─ CanvasWorkspace.tsx    # 无限画布工作台
   ├─ ImageManager.tsx       # 图片管理窗口（素材库/上传/历史）
   ├─ CanvasOnlyPanel.tsx    # 画布专用根面板
   ├─ SettingsCard.tsx       # 无限画布设置页
   └─ ...                    # 画布编辑器、背景、预览、辅助组件与样式
tests/
└─ stores.test.ts            # 隔离数据根下的存储层回归测试
```
