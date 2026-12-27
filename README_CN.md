# CIE Helper

[English](README.md) | 简体中文

给 CIE（剑桥国际）考生用的桌面应用：下载历年真题，用视觉模型对照 mark scheme 批改手写答卷，还能按 topic 组卷练习。

支持 Windows 和 Apple Silicon 的 Mac，界面为中文。

## 功能

- **下载**：按科目和考季批量下载试卷与 mark scheme，也能查分数线。
- **总览**：完整整卷的平均分和最高分，各科目的最近、最佳和平均，还没交回的练习，以及最近的作答。
- **作答记录**（「管理 → 作答记录」）：整卷、专项练习和错题重做，每次作答都有记录。打开一条可以看丢分在哪、改分数或 topic、批改没批到的题，也可以删除。自己批过的卷子用「记分」直接填总分。
- **批改**：选一份答卷 PDF，每道题按采分点逐个给分并写明理由，保存前可以手动调分。
- **错题本**：自动收集丢分的题，可以按卷子或 topic 查看，也可以导出成 PDF 重做。
- **专项练习**：选好 topic 和考季范围，生成一份只含相关题目的 PDF，做完再交回来批改。
- **看题**：任选一道题，和它对应的 mark scheme 并排看。
- **成绩趋势**：在总览点开一个科目，对照 A\*、A、B、C 的分数线看每次成绩，旁边列出你反复犯的错。

批改支持笔答卷和选择题卷，专项练习和看题只支持笔答卷。

## 安装

在[最新 Release](https://github.com/Ambitions0x39e/CAIE_helper/releases/latest) 下载安装包。

**Windows**：运行 `.exe`。安装包没有签名，SmartScreen 可能会拦截，点**更多信息**，再点**仍要运行**。

**macOS**：打开 `.dmg`，把 CIE Helper 拖进「应用程序」。应用没有签名，第一次打开前先在终端运行一次：

```bash
xattr -rd com.apple.quarantine "/Applications/CIE Helper.app"
```

之后的新版本可以在应用内的「设置 → 关于」里更新。

## 配置

### 批改

批改和专项练习需要一个支持图片输入的模型的 API key，填在「设置 → Grader API」。

默认模型是阿里云的 `qwen3.6-flash`，key 在[百炼控制台](https://bailian.console.aliyun.com/cn-beijing?tab=model#/api-key)申请。也可以换成其他服务商，只要接口兼容 OpenAI，改掉 Base URL 和 Model 就行。调用费用由服务商收取。

### GoodNotes

应用可以用邮件把试卷直接发进 GoodNotes。在「设置 → SMTP / GoodNotes」里填写：

- 发件邮箱的地址、应用专用密码和 SMTP 服务器
- GoodNotes 的导入邮箱，在 GoodNotes 的设置里可以找到

## 数据

试卷、成绩和错题都存在本机的 `~/.cie_helper/`。API key 和邮箱密码也在这里，以明文保存在 `.env` 中。

批改和专项练习会把答卷、试卷和 mark scheme 的页面发送给你配置的模型服务商。保存批改结果时，丢分题的得分和评语也会发过去，用来整理你反复犯的错。

## 从源码运行

需要先装好 [uv](https://docs.astral.sh/uv/getting-started/installation/)、[Node.js](https://nodejs.org/) 24 和 [pnpm](https://pnpm.io/installation)。

```bash
git clone https://github.com/Ambitions0x39e/CAIE_helper.git
cd CAIE_helper
uv sync
pnpm -C frontend install
pnpm -C frontend build
uv run python -m app_web
```

运行测试用 `uv run pytest`。

## 声明

CIE Helper 是独立项目，与 Cambridge University Press & Assessment 没有隶属关系，也未获其认可。试卷和 mark scheme 的版权归原权利人所有。模型给出的分数仅供参考，可能有误。
