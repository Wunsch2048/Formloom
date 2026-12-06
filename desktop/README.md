# 织形 Formloom 桌面端

在 PowerShell 中启动已构建的桌面应用。窗口启动时会自动启动统一本机服务，关闭窗口时宿主收回本次服务和子进程。

```powershell
& 'D:/GPT工作流/FH6/Formloom/desktop/Start-Desktop.ps1'
```

本机服务默认位于 `D:/FormloomEngine/Formloom-Unified-20261128`，用户数据默认位于 `%LOCALAPPDATA%/Formloom`。可用 `-ServiceRoot` 和 `-DataDirectory` 指向其他安装与独立验收库。手动启动第二份服务前，应为它指定独立的数据目录。 启动前检查服务入口和发行 EXE，文件缺失时输出中文路径并以非零状态退出。

## 工程布局

| 路径 | 职责 |
| --- | --- |
| `src/App.tsx`、`ui.tsx`、`Settings.tsx` | 顶栏、启动动画、分段导航、队列、设置与工程切换 |
| `src/design/`、`public/formloom.webp` | 最终 HTML 的主题、点阵字标、启动点阵与莫比乌斯结 |
| `src/api.ts`、`store.tsx` | 宿主 IPC、版本化工程写入、车面草稿、队列与交付项 |
| `src/Garage.tsx`、`Scene.tsx`、`Studio.tsx` | 01 车库及排雷、03 车面摆位与生成 |
| `src/Artwork.tsx`、`Marks.tsx` | 02 色卡及主体处理、04 图片和文字生成 |
| `src/Export.tsx`、`deliveryPack.ts` | 05 单面、分区和工程交付、导出校验 |
| `src/Editor.tsx`、`editorModel.ts` | 06 图层编辑、历史、原生预览及回写 |
| `src-tauri/src/` | Windows 子进程管理、服务握手、HTTP 与 WebSocket 中继、文件选择与保存 |
| `host-acceptance/`、`acceptance/` | 宿主接口及桌面窗口回归测试 |

## 本地构建

在此目录执行。需要 Node/npm、WebView2、Windows MSVC 工具链及统一本机服务。构建脚本可在项目自己的 `.toolchain` 下引导 Rust。通过 `-VisualCpp` 可覆盖默认的 vcvars64.bat 路径。

```powershell
npm.cmd ci
.\Build-Desktop.ps1
.\Start-Desktop.ps1
```

正式应用位于 `src-tauri/target/release/formloom.exe`，发行页面和本地字体编入 EXE。单独运行 Vite 可用于样式开发，真实操作需通过桌面宿主。

## 联调契约

宿主以动态回环端口启动 `Start-Formloom.ps1 -Port 0`，从首行握手读取地址与 token，仅保存在宿主内存。React 通过相对路径 IPC 调用，由宿主给 HTTP 添加 Bearer 认证，给任务 WebSocket 添加服务要求的子协议。容量限制从 `GET /capabilities` 读取，模型状态从 `GET /artwork-models` 读取。

| 页面 | 主要操作 |
| --- | --- |
| 01 | `/vehicles/index`、`/vehicles`、收藏与 UDP 状态、`/projects`、`/projects/{id}/vehicle-scene` |
| 02 | `/assets`、`/assets/{id}/prepare`、`/artwork/{revision}` 的取色、检测、抠图、精修与工作副本、工程面素材绑定 |
| 03 | `/projects/{id}/faces/{side}` 的预算、底影和作业，`/jobs/{job}/stream`、事件补读和可编辑结果，`/vehicle-split` 的车身与玻璃独立任务 |
| 04 | `/module-c/jobs`、96/320 原生回读、独立组 ZIP、本人贴图库 |
| 05 | `/export-preflight`、`/paint-recipe`、`/export` 和 `/exports`，真实图层计数与合组 |
| 06 | `/editor/documents`、`/preview`、`/layers`、`/export` 及 `/writeback` |

工程面写操作由共享队列串行递交当前 revision。编辑文档有独立的 revision。冲突时刷新相应对象，保留本地草稿供核对。工程修改由服务持久化，顶栏保存同时记录最近车面与已核实的工程版本。

统一服务的完整接口、坐标及图组限制以安装目录的 `FRONTEND-API.md` 和 `RUNTIME.md` 为准。

