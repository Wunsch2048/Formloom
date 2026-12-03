# 织形 Formloom | Forza Horizon 6 痛车立绘与涂装工作台

面向《极限竞速：地平线 6》的本地全流程痛车立绘与涂装工具。集选车排雷、AI 抠图配色、CUDA 极速立绘生图、车标字标、贴图库管理与离线逐层编辑器于一体；采用模块化分发，基础环境与 AI 模型只需下载一次，后续版本更新仅拉取轻量程序本体。

**[最新发行版](https://github.com/Wunsch2048/Formloom/releases)** | **[模块化组件](#模块化下载与更新)** | **[使用说明](docs/使用说明.md)** | **[提交反馈](https://github.com/Wunsch2048/Formloom/issues/new/choose)**

当前处于 **v1.2 内部测试筹备阶段**。基础运行环境与 AI 模型静态模块已就绪，核心程序 `app-core` 将在完成系统性实测后发布首个测试版。

![织形 Formloom 封面](docs/media/cover.png)

## 版本动态

### v1.2（筹备中）

- **1.2 Clean 单一极速引擎**　统一立绘生成管线，单图数十秒内完成高拟合度求解与独立原生回读校验（0px 偏差），并支持 0→N 逐层堆叠动画回放。
- **全流程工作台**　覆盖 01 选车排雷、02 抠图配色、03 立绘生图、04 车标字标、05 打包导出、贴图库与 06 离线编辑器。
- **模块化线上更新框架**　将运行环境、AI 权重、离线运行库补丁与程序本体拆分为 4 个互不重叠的模块，日常修 Bug 与功能迭代只更新约 15–20 MB 的 `app-core`。
- **图文工程管理与视觉打磨**　宽幅图文工程浏览器、贴图库自定义文件夹分类、双主题与点睛色个性化定制、全站滑动条一键重置与两段式加载动效。

[查看全部 Releases 与静态模块](https://github.com/Wunsch2048/Formloom/releases)

## 主要功能

- **01 选车排雷**：读取本机游戏车库并展示 3D 车壳与贴花风险区，支持试贴预览、禁区红斜纹、贴花拉伸与棋盘格核查。
- **02 抠图配色**：内置白名单本地 AI 模型去背，支持边缘净化、色板提取与基础特效微调，无需联网上传原图。
- **03 立绘生图**：基于本机 NVIDIA CUDA 的矢量图元求解引擎，实时预览与逐层回放，支持 3D 反向裁切、跨车身裁切与摆位精调。
- **04 车标字标**：独立车标/字标矢量生成与合包，兼顾硬边锐度与层数控制。
- **05 打包导出**：按车面一键汇总立绘、柔底衬垫与车标，生成可直接导入游戏的原生图组包。
- **贴图库与 06 离线编辑器**：自动过滤社区锁定贴图，支持备份至织形本地库、恢复到游戏、自定义文件夹归类，以及全功能离线逐层精修。

<details>
<summary>查看界面与工作流预览（待补充实机截图）</summary>

实机界面截图与逐层绘制回放动图将在 `v1.2` 首轮系统性测试完成后补充至 `docs/media/`。

</details>

[完整使用说明](docs/使用说明.md) | [更新清单 `manifest.json`](manifest.json)

## 模块化下载与更新

为避免每次小版本修复都重新下载 GB 级运行环境，织形将程序拆分为 4 个独立模块。更新器会校验本地版本与 [`manifest.json`](manifest.json) 的 SHA-256，**仅下载发生变化的模块**：

| 模块 | 说明 | 传输体积 | 更新频率 | 获取方式 |
| :--- | :--- | :--- | :--- | :--- |
| **`runtime-base`** | CPython 3.12 + CUDA Runtime + Python 依赖与静态几何库 | 283.5 MB | 极低 | [assets-runtime-v1](https://github.com/Wunsch2048/Formloom/releases/tag/assets-runtime-v1) |
| **`ai-models`** | IS-Net / SAM 2.1 等白名单本地 AI 权重 | 339.4 MB | 极低 | [assets-models-v1](https://github.com/Wunsch2048/Formloom/releases/tag/assets-models-v1) |
| **`prereq-webview2`** | WebView2 x64 离线安装包（Win11 系统自带，通常无需下载） | 280.7 MB | 几乎不变 | [assets-prereq-v1](https://github.com/Wunsch2048/Formloom/releases/tag/assets-prereq-v1) |
| **`app-core`** | `Formloom.exe` 与前后端核心代码（日常更新仅需此包） | 约 15–20 MB | 高频 | *内测筹备中* |

## 安装与运行要求

1. **系统要求**：仅支持 **Windows 10 / 11 x64**（Windows 11 已自带 WebView2；老版 Windows 10 若启动提示缺少运行库，再按需安装 `prereq-webview2`）。
2. **显卡要求**：03 立绘生图与 04 CUDA 加速需要兼容的 **NVIDIA RTX 显卡及最新驱动**；无独显环境下仍可使用选车、抠图、CPU 车标、贴图库与离线编辑器。
3. **快速上手**：首次使用将 `runtime-base`、`ai-models` 与 `app-core` 解压至同一 `app/` 目录，双击 `Formloom.exe` 即可运行，无需本机安装 Python。
4. **安全操作提示**：对游戏存档执行移出、删除或恢复贴图前，请先完全退出《极限竞速：地平线 6》。

## 问题反馈

遇到 Bug 或有交互建议，欢迎前往 [Issues](https://github.com/Wunsch2048/Formloom/issues/new/choose) 提交反馈。

提交时请尽量附上：
- 织形版本号与 Windows 系统版本（及屏幕缩放比例）
- 显卡型号与驱动版本（如涉及 03 生图或 3D 预览）
- 问题截图与复现步骤（请先遮挡个人存档路径或账号信息）

## 声明与第三方许可

- 本项目为独立第三方辅助工具，与 Playground Games、Turn 10 Studios、Xbox 及 Microsoft 无任何隶属或官方合作关系。
- 随包分发的第三方开源组件与运行库（包括 DeepGHS、IS-Net、SAM 2.1、CPython、CUDA Runtime、MSVC Redistributable、WebView2 等）许可证与版权声明详见 [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt)。
