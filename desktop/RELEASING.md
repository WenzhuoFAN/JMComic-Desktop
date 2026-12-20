# 发布 JMComic 桌面版

推送到 `main` 或提交拉取请求时，符合[工作流](../.github/workflows/desktop.yml)触发条件的变更只运行构建和测试。正式发布需要手动操作。

## 1. 更新版本并推送

先把本次功能改动合入 `main`，确保本地工作区干净。在仓库根目录执行以下命令即可递增修订号，并同步更新 `package.json` 和 `package-lock.json`。

```sh
git switch main
git pull --ff-only origin main
npm version patch --no-git-tag-version
git diff -- package.json package-lock.json
git add package.json package-lock.json
git commit -m "更新桌面版版本号"
git push origin main
```

次版本或主版本更新可把 `patch` 换成 `minor` 或 `major`。版本必须为 `X.Y.Z`，由工作流创建 `vX.Y.Z` 标签。请勿提前创建同名标签或发行草稿。

## 2. 在 Actions 发布

1. 打开 [Actions → Desktop builds](https://github.com/WenzhuoFAN/JMComic-Desktop/actions/workflows/desktop.yml)，点击 **Run workflow**，选择 `main`。
2. 勾选 `publish`。可在 `release_notes` 填写公开更新说明，留空时使用默认安装说明。**不要输入个人信息、凭据、下载记录或本机路径。** 仅验证构建时保持 `publish` 未勾选。
3. 点击 **Run workflow**。macOS 和 Windows 的打包、测试及安装包启动检查都成功后，`publish` 任务会在本次运行对应的提交上创建正式版。

如需多行 Markdown，也可以用已登录的 GitHub CLI 从本地说明文件发起同一次发布。网页和命令行任选一种。

```sh
gh workflow run desktop.yml --ref main -f publish=true -F release_notes=@release-notes.md
```

## 3. 核对发行版

在 [Releases](https://github.com/WenzhuoFAN/JMComic-Desktop/releases) 检查版本、提交、macOS arm64 的 `.dmg`、Windows x64 的 `-Setup.exe` 和 `SHA256SUMS.txt`。在同一目录下载这三个文件后，macOS 可运行 `shasum -a 256 -c SHA256SUMS.txt`，Windows 可用 PowerShell 的 `Get-FileHash -Algorithm SHA256 *.dmg,*.exe` 与校验文件逐项比对。

遇到同名标签、正式版、预发布版或草稿时，流程会停止。若上传中断，请先检查 Releases 和 Tags 中的现有内容，确认处理方式后再发版。工作流不会自动覆盖或删除已有内容。
