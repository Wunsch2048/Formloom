# 织形桌面端联调验收 · 2026-11-28

## 1. 交付

[启动正式桌面端](<D:/FormloomEngine/Formloom-Desktop-20261128/Formloom.exe>)，当前发行 EXE 的 SHA-256 为 `1c8f5c05f0b748719616231fbe326307871fd08cf112f2cbc1715fab9ca11eb7`。[本版发行文件与验收指纹](<D:/FormloomEngine/formloom-desktop-ui-polish-20261128/release-files.json>)

Tauri v2、React、TypeScript 和 Vite 的 Windows 发行版使用一个宿主、一个统一本机服务和一个会话 token。首页为 01 接入车辆。运行与工程目录见 [桌面工程说明](README.md)。

## 2. 实测结果

| 环节 | 观测与样件 |
| --- | --- |
| 宿主 | Windows WebView2 调用 PowerShell 启动服务，核验动态回环端口与握手后才能调用 API。拒绝外部绝对 URL 和未授权的本地文件。完整接口冒烟从启动到退出 370.967 秒，关闭后该服务的子进程数为 0。 |
| 01 接入车辆 | 真实车库索引 690 台，Civic 原厂车壳、收藏、建工程、风险面与 UV 检查走公开接口。实验室开启后可载入及清除独立海报叠层。 |
| 02 立绘色卡 | 原图导入、五色、抠图、点选、修边、线稿及融车处理均产生真实修订。带底影的旧工程从现有立绘补出色卡，自定义底影色改动 45 个底影叶层，另 909 层的参数和顺序逐层一致。 |
| 03 车壳生图 | 新 800 层性能任务完成 1,350 次更新，实际交付 788 层。WebSocket 收到第 1–37 条连续事件并自然关闭。归档作业另验回放、分屏和跨窗恢复，车身 760 层、玻璃 796 层，可在 05 分别选择。 |
| 04 车标字标 | Intel 与 Arial 的 E 经 CPU 分别生成 44 和 12 层，合包为 56 层。SVG 导入和 Adina 海报切字已走真实前处理。用已解码的 Intel 原生叶构造受控边界，3000 层实包可重新打开，3001 层被界面拦下，新增编辑请求和文档均为 0。 |
| 05 导出 | 工程、单面与历史 ZIP 下载成功，核验成员及 SHA-256。954 层面与两个标志共选 1158 层，将安全上限设为 1000 后会拦截合并。隔离槽位副本完成应用和还原。 |
| 06 离线编辑器 | 空白三层组、已有车标和工程面已载入及原生预览。模块 C 来源版本写回后原包仍可下载。文档与来源两个版本冲突分别复验，保住本地四层草稿。 |

[宿主实测回执](host-acceptance/full-01/webview-ipc.json) · [ZIP 独立核验](host-acceptance/full-01/archive-audit.json) · [宿主进程回收](host-acceptance/full-01/process.json)

## 3. 界面验收口径

### 本次六页打磨复验

同一发行构建在 1440×900、1024×768 和 900×720 下，分别以日间、夜间主题打开 01–06 与设置，共 42 张正式窗口截图。控制台错误、破图、横向溢出和可视控件遮挡检查均为零。[发行窗口回执](<D:/FormloomEngine/formloom-desktop-ui-polish-20261128/release-window/audit.json>) · [日间六页](<D:/FormloomEngine/formloom-desktop-ui-polish-20261128/release-window/desktop-overview.jpg>) · [夜间六页](<D:/FormloomEngine/formloom-desktop-ui-polish-20261128/release-window/desktop-overview-dark.jpg>)

| 页面 | 复核结果 |
| --- | --- |
| 01 车辆 | 恢复按钮在悬停时给出工程全名；690 台车辆的分页可从第 1 页翻到第 2 页。 |
| 02 色卡 | 宽屏左栏按内容收高，五槽同排。空槽使用虚线浅底；角度盘、距离、透明度与色点同排，抠图方式显示中文。 |
| 03 生图 | 归档样件显示主绘 909 层、拟合度 98.0%、耗时 5:19。拟合度取同画框透明原图与原生回读的像素接近度；独立重算首轮和末轮均一致，未取得可比帧时显示「—」。已核对合并摆位徽章与半透明工具条。 |
| 04 字标 | 默认字库 Arial 的 E 经手动 CPU 几何档生成 12 层、零蒙版，成品状态与读回、下载在同一行。任务回执中自动分派建议为 CUDA。用于联调的 E 仍可见局部毛刺。实机单图滑块止于 300，模拟能力降至 180 时滑块、显示值与请求同步收紧。 |
| 05 导出 | 1440px 窗口下预览卡宽 280px，缩略图高 171px，色点 16px。历史列出车面、层数、归档状态和清单的本机文件时间。正式窗口已点击打开目录，独立读取 Windows 资源管理器核对实际所在路径；专项另验了历史 ZIP 下载。内存直写置灰。 |
| 06 编辑 | 网格吸附、对称中轴采用轻量激活态，保存导出作为唯一主按钮。正式窗口由 04 进入编辑并显示刚生成的原生图层。 |

窗口冒烟还复验了队列插队、移出与中止。发布目录 EXE 已实测启动动画跳过、320ms 弹簧跨布局重测、点击位置 400ms 主题扩散、180ms 队列抽屉和减少动态效果。启动脚本在服务入口或桌面 EXE 缺失时给出中文路径并以状态码 1 退出。[动效回执](<D:/FormloomEngine/formloom-desktop-ui-polish-20261128/release-motion/audit.json>) · [启动预检](<D:/FormloomEngine/formloom-desktop-ui-polish-20261128/startup-preflight.json>)

### 首版全链与界面基线

正式发行 EXE 通过 WebView2 驱动。每个尺寸覆盖六个页面和设置。检查文档宽度、已显示控件是否超出水平边界、顶栏和可视控件中心能否点中、图片解码及浏览器错误，再保存截图供目视比较。取景和主题以最终 HTML 的原始样式、图标、字标和动画资源为准。窄屏下较长的工具面板支持纵向滚动。

首版发行 EXE 在 1440×900、1024×768 和 900×720 各完成七个视图，共 21 张截图。真实窗口中从顶栏将第二个等待项移至队首，移出两项并中止运行项，三个状态均经服务确认。第 2 节另有自然完成任务的实包回读。

[正式窗口回执与队列结果](<D:/FormloomEngine/formloom-desktop-ui-check-20261128/release-window/audit.json>) · [六页截图](<D:/FormloomEngine/formloom-desktop-ui-check-20261128/release-window/desktop-overview.jpg>)

在发布目录的 EXE 中重播并点击跳过点阵启动动画。导航滑块处于 320ms 弹簧过渡时触发布局重测，窗口保留了同一个运行中的动画。主题圆形扩散从实际点击点出发，持续 400ms，缓动为 ease-out。队列抽屉过渡为 180ms，系统开启减少动态效果后，主题立即切换。[正式发行包动效回执](<D:/FormloomEngine/formloom-desktop-ui-check-20261128/release-motion/audit.json>)

## 4. 测试中发现和修复

开发服务器监听到了 WebView 运行时锁定的文件，现已排除运行时目录。首次正式窗口复核发现 CSP 阻止读取本包编辑器选取网格，已放行同源资源。02 的窄屏车面槽已改为同排。未标定的有图车面显示带标记的二维摆位，用户可点适屏，已有工程的摆位只有在用户修改后才写回。

## 5. 服务能力边界

- 01 可手动从车库选车、接收 UDP。统一服务未提供实时进程内存读写；05 提供离线工程、分面和合组交付。实时内存直写及游戏内整车直出显示当前能力状态。
- 原厂 Civic 1273 右侧有已核对的车身／玻璃自动分区。其余车面按实际资源显示车壳或二维摆位。
- GPU 档位上限从 capabilities 读取，本机主绘最高 2500。04 单图滑块同步服务的预算上下限，本机为 3–300。旧手动值随上限降低同步收紧，恢复推荐后交由后端选预算。工程的合组安全上限独立设置为 1000–3000，默认 3000。
- 立绘队列的插队、移出、中止走公开服务；模块 C 的队列接口提供提交与状态。外部 PS 的路径和副本启动受宿主授权检查，真实 Photoshop 程序、实车 UDP 及游戏内显示此次未实测。

## 6. 启动与复跑

```powershell
& 'D:/GPT工作流/FH6/Formloom/desktop/Start-Desktop.ps1'
```

全链函数级复跑见[宿主说明](host-acceptance/HOST.md)。用新的专用目录执行 `python acceptance/prepare-ui-data.py <归档根> <新数据根>`，再执行 `node acceptance/ui-smoke.mjs <新数据根> <新回执目录> --queue-check --open-folder-check`。此项真实提交并中止测试任务、打开归档目录。加 `--motion-only` 单独复验动效；`python acceptance/window-overview.py <通过验收的截图目录>` 生成日夜六页总览。

## 7. 证据索引

- [车库、车壳、实验室与跨窗回放](<D:/DSH工作流/FH6/_vinyl_gen/out/formloom-desktop-20261128/studio-split-02/receipt.json>)
- [真实色卡、字标与合组](<D:/FormloomEngine/desktop-art-marks-20261128-03/report.json>) · [3000 / 3001 边界及小屏](<D:/FormloomEngine/desktop-art-marks-extra-20261128-02/report.json>) · [底影重读](<D:/FormloomEngine/desktop-backing-color-20261128-01/report.json>)
- [05 / 06 操作、导出和冲突复验](<D:/FormloomEngine/desktop-editor-delivery-ui-release/verification.json>)

## 8. 验收范围

新立绘任务通过真实宿主 WebView 接口完成，视觉复核另用正式 React 桌面窗口。04 真实小图生成可在同一窗口进入 06 编辑。跨窗与部分复杂工程使用已验成品和隔离数据副本。所有截图、离线回读及原生包验收的范围均为本机离线工作流。
