# Formloom Desktop UI 设计与开发红线（AI 必读）

你在修改 `desktop/` 下任何 `.tsx` / `.ts` / `.css` 文件前，**必须先完整阅读本文件**，严格遵守 Formloom（织形）既有的 **Nothing OS 工业极简（Industrial Minimalism）** 视觉语言，**严禁把界面做成廉价通用“AI 后台/蓝紫渐变模板”**。

---

## 1. 铁律：必须复用既有 Design Tokens，禁止硬编码颜色

所有颜色、圆角、阴影、字体、动效必须来自：
- `src/design/reference.css`（主题色板、表面层级、圆角、字体、阴影）
- `src/motion/tokens.css`（时长、缓动、微动效 Token）
- `src/controls.css`、`src/desktop.css`、`src/studio.css`（既有组件样式）

**常用核心 Token（亮色 / 暗色自动切换，严禁写死 `#fff` / `#000` / `#3b82f6` 等色值）：**
- 背景与表面：`var(--bg-base)`、`var(--surface)`、`var(--surface-solid)`、`var(--surface-subtle)`、`var(--surface-hover)`
- 边框：`var(--border)`、`var(--border-strong)`
- 文字层级：`var(--text-1)`（主文）、`var(--text-2)`（次文）、`var(--text-3)`（辅助/说明）
- 强调色：`var(--accent)` + `var(--accent-inv)`（黑白高对比主按钮）、`var(--nothing-red)`（点睛红，仅用于关键激活态/录制点/焦点环/警告点，**严禁大面积铺底**）
- 状态色：`var(--ok)`、`var(--warn)`、`var(--sky)`（仅用于小徽章/状态点，不做大块彩色卡片）
- 圆角阶梯：`var(--r-xl)` (22px)、`var(--r-lg)` (16px)、`var(--r-md)` (12px)、`var(--r-sm)` (9px)、`var(--r-pill)` (999px)
- 字体：`var(--font-sans)`（正文基准 `13px`）、`var(--font-dot)` + `.dot-num`（数字/参数/版本号/进度百分比，带 `tabular-nums`）
- 动效：`var(--dur-instant)` / `var(--dur-fast)` / `var(--dur-base)` + `var(--ease-out-expo)` / `var(--ease-spring)`

---

## 2. 视觉禁令（出现以下任意一条即视为不合格）

1. **禁止“AI 味”蓝紫渐变与霓虹发光**：严禁使用紫色/靛蓝/青色渐变背景、彩虹边框、夸张 `box-shadow` 发光效果。Formloom 主色调永远是**克制的黑白灰工业质感 + 极少量 `--nothing-red` 点睛**。
2. **禁止滥用 Emoji 充当 UI 图标**：严禁在按钮、标题、状态栏里塞 `🚀✨🎨⚙️🔥` 等彩色 Emoji。图标统一使用项目既有细线 SVG（`stroke="currentColor"`、`1.5px` 线宽）。
3. **禁止卡片套卡片（俄罗斯套娃）**：不要为了放一个开关或说明文字就包一层带阴影的独立卡片；优先用轻分割线（`1px solid var(--border)`）、留白与 `--surface-subtle` 分组。
4. **禁止臃肿文案与说教式提示框**：工具界面保持克制、高信息密度但呼吸感充足。标签简短明确（2–6 字），不要写一整段说明文字塞满面板。
5. **禁止丑陋的原生浏览器控件**：不要直接裸放未定制样式的 `<select>`、原生粗滚动条或 `window.alert` / `window.confirm`；复用 `controls.css` 里的自定义控件样式。
6. **禁止无节制的常驻动画**：CUDA 生图期间 GPU 占用接近 98%，任何新增常驻动画必须遵守 `:root[data-gpu-busy='true']` 暂停规则与 `@media (prefers-reduced-motion: reduce)`。
7. **禁止破坏单引擎极简布局**：`Studio.tsx` 已定型为单一极速引擎无档位卡片设计，**禁止**再把“性能档/质量档”或多余技术参数表单塞回主工作流。

---

## 3. 布局与交互规范

- **对齐与留白**：遵守 4px / 8px 栅格间距；同行按钮高度一致、基线对齐，主次按钮区分清晰（主操作用 `var(--accent)` 实心胶囊/圆角按钮，次操作用 `var(--surface-subtle)` + `var(--border)` 描边按钮）。
- **双主题必须同时美观**：每改一处 UI，都必须同时检查 **Light 模式** 与 **Dark 模式（`[data-theme="dark"]`）** 下的对比度与可读性，确保无白底白字、黑底黑字或突兀硬边。
- **窗口缩放与中文排版**：适配桌面端常见窗口宽度，中文不意外折行、数字不抖动（用 `.dot-num`），长文件名做 `text-overflow: ellipsis` 截断并给 `title` 提示。
- **改动前先看现有页面**：新增面板或弹窗前，先参考 `Studio.tsx`、`studio.css`、`desktop.css` 的既有类名与结构，**模仿并融入现有界面，而不是另起炉灶发明新风格**。

---

## 4. 改完前端后的必做自检

1. 检查新增 CSS 中是否存在硬编码颜色（`#xxx` / `rgb()`）或多余 `!important`，如有则替换为 `reference.css` Token。
2. 运行 `npm run build`（或 `Build-Desktop.ps1`）确认 TypeScript 与 Vite 零报错。
3. 在 Light 与 Dark 两种主题下实际目视检查改动区域，确认无错位、裁切、低对比度或违和感后再交付。
