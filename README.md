# Formloom（织形）

Forza Horizon 6 痛车立绘与涂装工作台（发行版与模块化更新仓库）。

## 模块化更新架构

Formloom 将运行环境、AI 权重与软件本体解耦为 4 个互不重叠的模块，日常修 Bug / 更界面 / 调算法时只需更新极小的 **pp-core** 模块（约 15~20 MB），无需反复重新下载 GB 级运行环境：

| 模块 | 说明 | 更新频率 | 当前状态 |
| :--- | :--- | :--- | :--- |
| 
untime-base | CPython 3.12 + CUDA Runtime + Python 依赖库 + 静态几何库（283.5 MB） | 极低 | 已上传 (ssets-runtime-v1) |
| i-models | IS-Net / SAM 2.1 等白名单 AI 推理权重（339.4 MB） | 极低 | 已上传 (ssets-models-v1) |
| prereq-webview2 | 可选 WebView2 离线安装包（280.7 MB，Win11 无需下载） | 几乎不变 | 已上传 (ssets-prereq-v1) |
| pp-core | Formloom.exe 与核心前后端引擎代码（约 15~20 MB） | 高频 | 内部测试中（待发布） |

- 机器可读更新清单：[manifest.json](./manifest.json)
- 问题反馈请前往 [Issues](https://github.com/Wunsch2048/Formloom/issues)。
