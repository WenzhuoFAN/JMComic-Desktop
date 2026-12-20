<div align="center">

<img src="desktop/assets/mark.svg" width="76" alt="JMComic 图标">

# JMComic Desktop

在 macOS 和 Windows 上下载、整理和阅读漫画。

[**下载安装包**](https://github.com/WenzhuoFAN/JMComic-Desktop/releases/latest) · [使用说明](#快速上手) · [从源码运行](#从源码运行) · [反馈问题](https://github.com/WenzhuoFAN/JMComic-Desktop/issues)

</div>

JMComic Desktop 是基于 [hect0x7/JMComic-Crawler-Python](https://github.com/hect0x7/JMComic-Crawler-Python) 开发的非官方中文桌面客户端。粘贴 JM 号或作品链接，即可把整本或单章加入下载队列。下载完成的作品会自动进入本地书架，下次打开时可以从上次读到的那一页继续。

![JMComic Desktop 下载中心](desktop/assets/preview.png)

## 下载安装

安装包已包含下载引擎，无需单独安装 Python 或 Node.js。请从 [GitHub Releases](https://github.com/WenzhuoFAN/JMComic-Desktop/releases/latest) 选择与你的设备匹配的文件。

| 平台 | 文件 | 安装方法 |
| --- | --- | --- |
| macOS · Apple 芯片 | `JMComic-*-macOS-arm64.dmg` | 打开磁盘映像，将 JMComic 拖到「应用程序」 |
| Windows · x64 | `JMComic-*-Windows-x64-Setup.exe` | 运行安装程序，按向导选择安装目录 |

当前 macOS 安装包使用本地临时签名，尚未通过 Apple 公证。Windows 安装包未使用发布者证书签名。首次运行时系统可能提示无法验证开发者。每个版本均提供 SHA-256 校验值。

## 快速上手

1. **选择保存位置**。默认目录是系统下载文件夹中的 `JMComic`。在「设置」里更改目录只影响新任务。要连同已有作品一起移动，请使用左下角「本地存储」下的「移动文件夹」。
2. **添加下载**。输入数字、带 JM 前缀的编号或作品链接。输入编号时可选「整本下载」或「单章下载」。链接会根据路径自动识别类型。
3. **批量管理**。一次最多添加 50 个任务，支持换行、空格或逗号分隔。相同类型的重复编号会被跳过。可以暂停、继续、重试、按状态筛选或搜索任务。
4. **离线阅读**。点击「我的书架」中的封面打开阅读器。用左右方向键翻页，或切换至适应宽度、跳转章节、拖动进度条。按 Esc 返回书架。
5. **导出与整理**。点击爱心收藏作品。点击压缩包图标可按章节和页码导出 CBZ，供其他阅读器使用。移除任务会一并移除书架记录，保留本地图片。

### 移动已有作品

暂停下载并等待导出完成，点击「移动文件夹」，选择一个目标位置。应用会在其中新建 `JMComic` 文件夹。确认路径、作品数量与容量后再开始移动，目标已存在时不会合并或覆盖。

应用先复制并校验文件，然后更新书架路径、阅读进度对应的文件位置和默认下载目录。只有核对无误的原文件才会被清理。原目录中的其他资料和之前保存到其他位置的作品保持不变。

## 下载与隐私

- **断点续传**。退出应用时未完成的任务会暂停。重新启动后点击继续，下载引擎会验证已有图片并补齐缺页。每页先写入临时文件，验证可读后再更名。
- **格式与并发**。支持原图、JPG、PNG 和 WebP，GIF 保留动图格式。可设置同时下载的作品数和每个任务的图片线程数。建议保持默认并发。
- **接口选择**。支持移动端 API 与网页端。下载失败时先核对编号和下载类型，也可在设置中切换接口后重试。桌面端目前仅处理无需登录即可访问的作品。
- **封面与外观**。下载列表和书架优先显示专辑封面。封面单独缓存，不占正文页码，无法获取时使用第一页。macOS 版使用系统毛玻璃效果，支持深色和浅色界面。
- **隐私显示**。点击右上角眼睛图标，可在列表和书架中隐藏标题、作者与封面，仅显示编号。此功能只改变界面显示，磁盘上的文件和记录仍然保留。
- **本地数据**。任务、收藏和阅读进度保存在本机应用数据目录中的 `tasks.json`。下载时应用会访问内容服务及其图片服务器。书架只显示通过本应用完成的下载。

## 软件更新

打开「设置 → 软件更新」，点击「检查更新」。应用会访问本仓库的 GitHub Releases，比较最新正式版和本机版本。发现更新时可查看说明并下载对应系统的安装包。应用会核对安装包的大小和 SHA-256，确认安装前会再次校验。

- macOS 会打开新版磁盘映像，按提示将 JMComic 拖入「应用程序」替换旧版。
- Windows 会启动新版安装向导。建议安装到原目录。
- 更新前请暂停下载并等待导出完成。若 GitHub 暂时不可用，可通过「发行记录」查看全部版本。

维护者可按[发布指南](desktop/RELEASING.md)在 GitHub Actions 中构建并发布正式版。

## 从源码运行

开发环境建议使用 Node.js 24、npm 和 Python 3.12。前端采用 React 和 Vite，桌面窗口由 Electron 提供。每个下载任务在独立的 Python 子进程中运行，通过标准输入输出与桌面进程交换 JSON 消息。

```bash
git clone https://github.com/WenzhuoFAN/JMComic-Desktop.git
cd JMComic-Desktop
```

**macOS**

```bash
python3.12 -m venv .venv
.venv/bin/python -m pip install -r desktop/requirements.txt -e .
npm ci
npm start
```

**Windows PowerShell**

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r desktop/requirements.txt -e .
npm ci
npm start
```

### 测试和构建

| 命令 | 用途 |
| --- | --- |
| `npm test` | 测试队列调度、输入解析、读写与 CBZ 导出 |
| `npm run test:app` | 在隔离的应用数据目录中启动 Electron，测试批量输入、偏好设置、书架与阅读器 |
| `python desktop/engine/test_worker.py` | 在已激活的虚拟环境中，用本地合成图片测试下载流程 |
| `npm run package:mac` | 在 Mac 上构建对应处理器架构的 DMG |
| `npm run package:win` | 在 Windows 上构建包含独立 Python 运行时的 x64 安装程序 |

构建产物位于 `release/`。持续集成使用本地测试素材，无需提供账号、Cookie 或作品编号。详见[桌面构建工作流](.github/workflows/desktop.yml)。

## 来源与许可

下载引擎来自 [JMComic-Crawler-Python 2.7.16](https://github.com/hect0x7/JMComic-Crawler-Python/tree/47daf94d99d72342b33267940b43395861767d24)。仓库保留了上游的源码、提交历史和 [Python API 说明](README.upstream.md)。桌面应用、打包工具和测试位于 [desktop](desktop/) 目录。

项目遵循 [MIT 许可证](LICENSE)。请遵守当地法律与来源站点的使用条款，仅下载和保存你有权使用的内容。
