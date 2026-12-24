# dsh-infinite-canvas

以 **无限画布** 为中心的 DeepSeek Harness（DSH）独立插件。

当前版本是「从 `@dickpy/dsh-imagegen` 拆出无限画布」的审查基线（`0.1.0`）：
UI 只保留无限画布，宿主层暂时沿用上游生成能力以保证画布可用，后续再按画布模型重构。

## 已实现（拆出基线）

- DSH 左侧栏入口：**无限画布**（`sidebar.panellist`，真实全局面板入口）
- 对应的 `main` keyed 面板直接渲染 `CanvasWorkspace`：
  - 画布工作台铺满主工作区，不再套旧「AI 生图」三栏 Studio
  - 节点 / 连线 / 文本节点 / 生成配置节点 / 图片节点 / 文件节点 / 示意图
  - 框选、标注改图、蒙版、去背景、海报、拆图层、技能入口、模板库、模型选择
  - 生成输入栏、任务回读、图片选择器（历史 / 画廊）
- 配套设置页：**无限画布配置**，界面只保留三组：**模型**、**提示词增强设置**、**通用**（提示词注入 / 工具注入）；已移除配置概览、对象存储同步、图片分享、无限画布技能设置以及启用插件/接管左侧栏开关
- 模板库（右侧浮标与底栏入口）已移除；画布顶栏只保留画布切换、新建与重命名，收藏/删除移入画布切换列表
- 重任务技能已下线：不再提供 PPT 转换等重任务内置技能，也不在画布目录/技能库中列出被判定为 heavy 的外部技能
- 配置节点会记住上次的提示词、模型、尺寸、清晰度与张数（退出、刷新后重新点开自动恢复）
- 生成出的图片节点保留并显示生成时的提示词记录（悬停可看全文，预览浮层显示完整记录与模型）
- 选中配置节点时，连接到它的图片输入节点会按实际发送顺序在节点右上角标出「图一 / 图二…」，离开配置节点后标记消失
- 配置节点卡片提供「提示词增强」入口：调用提示词增强模型后弹出对比窗口（增强前 / 增强后），可重新增强、保留原提示词或应用增强结果；只有点击应用才会写回配置节点的提示词输入框
- 图片节点不再提供模型选择器：模型只在配置节点与生成输入栏选择，图片底部的模型名仅作为生成来源记录保留
- 底栏「图片」改为「图片管理」，移除悬浮菜单，点击直接打开图片管理窗口（素材库 / 上传图片 / 历史生成，不再包含 AI 生成标签页）
- 图片管理支持每个标签页多选后批量移动/删除，也支持每张图片的快捷移动/删除；素材库支持多层嵌套文件夹，新建文件夹后直接在文件夹行内自动进入命名
- 上传图片先进入宿主持久化的临时区，可多选或单张移入素材库任意文件夹；历史生成图片可移入素材库文件夹（原历史图片随之移除）或删除单张图片
- 图片管理中的任意图片支持双击或右键菜单「查看图片」打开大图预览（显示完整图片、提示词与来源/模型记录）
- 大图预览支持滚轮以鼠标位置为锚点缩放（50%–800%）、放大后按住拖动平移、顶部缩放比例与 +/-/重置按钮
- 移动 / 加入素材库窗口改为可逐层展开的文件夹树：点击箭头展开或收起子文件夹，点击文件夹仅选中目标，需再点击「确认加入」（素材库内部移动为「确认移动」）才会执行
- 默认只注册：
  - `settings.section`（无限画布配置）
  - `sidebar.panellist`（无限画布入口）
  - `main`（无限画布工作台）
- 不注册上游的 Agent 生图工具 / `/edit_image` 命令 / 系统提示词注入，避免和新画布设计以及独立安装的 imagegen 冲突

## 与上游的关系 / 当前兼容边界

- 上游：[dickpy/dsh-imagegen](https://github.com/dickpy/dsh-imagegen) v1.27.2（commit `90a2fce`），Apache-2.0；许可与第三方声明保留在 `LICENSE`、`THIRD_PARTY_NOTICES.md`
- **客户端**只保留画布必需的 38 个文件，删除了 56 个旧 Studio / 结果页 / 独立画廊历史 / 对比 / 电商 / 提示词反推等客户端文件
- **宿主层**目前仍是上游的拷贝（`src/` 根目录的服务、路由、生成引擎、画布存储、技能运行器等），只移除了 Agent 工具/命令/系统提示词注册；后续重构时再替换为画布专用后端
- **过渡期命名兼容**：
  - 包名 / 插件行：`dsh-infinite-canvas` / `infinite-canvas`
  - 旧客户端协议仍使用 `/api/dsh-imagegen/*` 与 `~/.dsh/dsh-imagegen/` 数据目录，以保留已有画布文档与图片资源
  - 因此**暂时不能与原 `@dickpy/dsh-imagegen` 同时启用**；重构时要迁移路由、设置命名空间、存储路径
- **渠道配置**：新插件由独立插件行加载，设置命名空间随新行 id 为 `infinite-canvas`；原插件「生图配置」中的渠道不会自动出现在新插件里，需要在「设置 → 无限画布配置」重新配置（或后续补迁移）

## 开发

要求 Node.js 20+、pnpm。

```powershell
pnpm install --frozen-lockfile --ignore-scripts
pnpm run typecheck
pnpm run build
```

产物：

- `lib/index.js` — 宿主半部（ESM）
- `lib/client.js` — 浏览器半部（`window.__ModuleLoader__.load({ id: "dsh-infinite-canvas", ... })`）

安装到当前 DSH profile：

```text
plugin_manager: install_bundle target="E:\ECR\dsh-infinite-canvas"
```

## 目录

```text
src/
├─ index.ts                  # 宿主入口（过渡期沿用上游能力）
├─ protocol.ts               # 客户端/宿主协议
├─ routes.ts / engine.ts / ... # 上游宿主服务（画布生成/存储/技能依赖）
└─ client/
   ├─ index.ts               # 浏览器入口：注册 无限画布 左侧栏 + main 面板 + 设置
   ├─ CanvasWorkspace.tsx    # 无限画布主体
   ├─ CanvasOnlyPanel.tsx    # 画布专用根面板（只给画布喂必要状态）
   ├─ canvas-runtime.ts      # 面板共享运行时（api / settings scope）
   ├─ sidebar-panel.tsx      # 左侧栏入口组件
   ├─ SettingsCard.tsx       # 无限画布配置页（沿用上游表单）
   ├─ CanvasBackgrounds.tsx / CanvasFilePreview.tsx / TemplateLibrary.tsx
   ├─ MaskEditor.tsx / PosterEditor.tsx / ModelPicker.tsx / Select.tsx
   ├─ image-ops.ts / poster-render.ts / markdown.tsx / ...
   └─ *.module.css
```

## 下一步重构方向

1. 宿主瘦身：只保留画布项目/资源/任务/生成/技能需要的 API，改名并迁移存储
2. 模型层：把无限画布作为唯一主界面，而非「Studio 的一个工作区」
3. 单节点生成入口：选中图像节点直接输入提示词生成/编辑（当前仍需要生成配置节点或蒙版）
4. 统一节点类型与连接规则，清理旧 studio 遗留状态与命名
