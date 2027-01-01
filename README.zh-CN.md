# handoff-skills

[![CI](https://github.com/FuningnaKing/handoff-skills/actions/workflows/ci.yml/badge.svg)](https://github.com/FuningnaKing/handoff-skills/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/handoff-skills?color=cb3837)](https://www.npmjs.com/package/handoff-skills)
![Node.js >= 18](https://img.shields.io/badge/node-%3E%3D18-3c873a)
![零依赖](https://img.shields.io/badge/%E4%BE%9D%E8%B5%96-0-006b54)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)

换个 AI 或新开聊天，怎么让它知道上次做到哪了？装好后，在 **AI 聊天框** 里说两句话就行。

1. **现在的对话** → 说「**交接一下**」。AI 会把目标、进度、你的嘱咐、踩过的坑和下一步写进交接单，发给你文件链接或路径。
2. **同一个项目的新对话** → 说「**请按上次的交接单继续**」。新 AI 会检查项目有没有变化，核对哪些要求和经验仍然适用。手头有多个任务时，告诉它要接哪一个。

**[下载安装包 (Release)](https://github.com/FuningnaKing/handoff-skills/releases/latest)** · **[npm](https://www.npmjs.com/package/handoff-skills)** · [为什么用它](#为什么用-handoff-skills) · [试一次交接](#试一次交接) · [没额度怎么救场](#常见问题) · [卸载技能](#卸载技能) · [English](./README.md)

## 为什么用 handoff-skills？

每个技能都自带零依赖的 Node.js 脚本（约 `90 KiB`），用于校验交接单和恢复本机聊天记录。

- **记住你的嘱咐** — 交接时保留本任务仍适用的偏好、限制和验收标准，注明适用范围和期限。接手时以你最新的要求为准，之前同意过一次发布，不代表下次也能发布。
- **留住踩坑经验** — 即使问题已解决，也记下容易重现的条件、症状、处理办法和验证方法。临时绕过的办法会标明，试过却没用的方案另列原因。
- **0 额度找回本机聊天（`recover`）** — AI 突然没额度来不及交接？不调模型、不上传日志，直接在本机筛选、预览并确认当前项目的 **Claude Code / Codex** 最近会话（也可运行 `snap rescue` 仅记下文件现状）。
- **SHA-256 防漂移核验** — 新对话接手前自动校验分支、`HEAD`、未提交改动和文件指纹（`CLEAN` / `DRIFTED` / `PARTIAL`），Git 和非 Git 文件夹都支持。
- **密钥脱敏与安全剪贴板** — 自动遮盖常见 API Key、`Bearer`/`Basic`/`Token`/`ApiKey`/`Digest` 凭证、`npm_`/`hf_` 令牌、带 `@` 的数据库密码、`.env` 凭证与私钥块。检出未脱敏密钥时拒绝 `check --copy`，默认不改动剪贴板。
- **多任务槽位与自动备份** — 多个并行窗口各存独立的 `.handoff/<任务名>.md` 互不覆盖，旧版自动归档到 `.handoff/history/`，并写入 `.git/info/exclude` 避免污染仓库。
- **6 端安装与安全回滚** — Windows 双击图形安装/卸载向导（`install.cmd` / `uninstall.cmd`，带覆盖前备份和锁文件回滚），同时支持 Claude Code、Codex、Antigravity、Cursor、GitHub Copilot 与 OpenCode 共享目录（`.agents`）。

<p align="center">
  <img src="./docs/installer-zh.png" alt="handoff-skills Windows 安装向导" width="460">
</p>

## 第一次安装

需要能打开本地项目、支持技能的 AI 编程客户端（如 Codex 或 Claude Code）。先启动它一次，方便安装器找到它。**只用网页版接收交接单？** 跳到[发给网页版 AI](#发给网页版-ai)，接收方不用安装。

**最快方式：一行命令安装（macOS / Linux / Windows 终端均适用）**

已有 [Node.js 18+](https://nodejs.org/zh-cn/download) 时，在任意终端粘贴回车即可安装或更新共享目录与已检测到的客户端（只想装到 Codex 可在末尾加 `--targets codex`，加 `--dry-run` 可先预览）：

```bash
npx handoff-skills install --global
```

**或使用安装包 ZIP（推荐给习惯图形界面的 Windows 新手，无需 `npm`）**

1. **装好 Node.js**。从 [Node.js 官网](https://nodejs.org/zh-cn/download) 下载适合系统的 **LTS（长期支持版）**，按默认选项安装。已有 Node.js 18 或更高版本可跳过。
2. **[下载 Release 安装包 ZIP](https://github.com/FuningnaKing/handoff-skills/releases/latest)**，解压整个压缩包。打开能同时看到 `install.cmd`、`bin` 和 `START-HERE.html` 的文件夹。双击 `START-HERE.html` 可离线查看图文指南。
3. **安装技能**。见下方对应系统。无需 Git，也不用运行 `npm install`。

**Windows**

1. 双击 **`install.cmd`**（可能显示为 `install`），打开安装窗口。
2. **勾选要安装或更新的客户端。** 顶部显示安装包版本，每行显示已装版本和可执行的操作。只用 Codex 时，点「清空」，再勾选「OpenAI Codex」。
3. **更新旧版无需先卸载。** 改过的技能、安装残留和共享目录需要手动勾选。若仅缺少文件，「修复」只会补齐缺失的文件，无需备份。「确认覆盖」会替换所选位置的技能自带文件，保留自己添加的文件。
4. 建议保留默认勾选的「更新或覆盖前自动备份原文件」。有备份时，在完成页复制备份路径，再点「完成」。全新安装和文件相同的重装无需备份。

用 OpenCode 时请勾选「共享目录」。取消勾选不会卸载已有技能。v0.1.0 和 v0.1.1 的技能文件完全相同，v0.1.2 和 v0.1.3 也一样，所以这两组旧版会显示为版本范围。

**macOS / Linux，或 Windows 手动安装**　在解压后的文件夹里打开终端。Windows 可在文件夹地址栏输入 `cmd` 并回车，macOS 可在 Finder 中右键文件夹 →「服务」→「新建位于文件夹位置的终端窗口」。粘贴下面这行，按回车。

```bash
node bin/handoff-skills.mjs install --global
```

这条命令会安装或更新共享目录和所有已检测到的客户端，包含本地改过的同名技能。只想装到 Codex，在末尾加 `--targets codex`。加 `--dry-run` 可先预览。

**恢复旧文件**　更新或覆盖时，安装器默认把原有的技能自带文件存入用户目录下的 `.handoff-skills-backups/`（项目安装时在项目根目录）。打开完成页或终端显示的备份路径，再打开对应客户端目录，例如 `codex/`。把里面的 `handoff` 和 `pickup` 文件夹合并复制回该客户端的 `skills` 目录，覆盖同名文件。

安装完成后，**完全退出并重新打开 AI 客户端**。打开你平时写代码的项目，安装包文件夹可以关掉了。

## 试一次交接

不用写代码。下面用一个虚构的按钮做演示。`demo` 是这次的任务名。把这三条消息依次发给 AI，前两条发在同一段聊天里。

**① 先给 AI 一件事记住。** 发完等它回复「收到」。

```text
这是交接演示。按钮现在叫「提交」，下一步讨论要不要改成「保存」。这次只讨论文案，不改代码。之前长文案在 320px 宽的屏幕上会换行，换成「提交」后我确认能放在一行。请只回复「收到」。
```

**② 在原对话里保存。**

```text
交接一下，任务名用 demo。请保存交接单，把文件路径发给我。
```

等 AI 发回 **`.handoff/demo.md`** 的链接或路径。点开看看，除了按钮名称和下一步，还应该有「只讨论文案」的嘱咐和窄屏换行的记录。没收到路径？先保留原对话，按[常见问题](#常见问题)里的方法找。

**③ 在同一个项目里新开对话。**

```text
请读 demo 的交接单，告诉我上次做到哪了、我嘱咐过什么、踩过什么坑，项目文件有没有变化。
```

新 AI 应该能说出「按钮现在叫『提交』，还在考虑『保存』。这次只讨论文案，不改代码。之前长文案会换行，你确认『提交』在 320px 宽时能放在一行。交接单里没有『保存』的测试结果」。它还会报告文件检查结果。看到 `DRIFTED`，先让它解释哪些文件变了。

如果 AI 没有调用技能，可以试试 `/handoff demo` 和 `/pickup demo`。在 Codex 中也可以用 `$handoff demo` 和 `$pickup demo` 选择技能。

### 发给网页版 AI

请发送方按 AI 返回的路径打开交接单，检查有无隐私或密钥。把交接单文件（上例中的 **`demo.md`**）单独附到 Gemini、ChatGPT 等新对话里，再发这句。

```text
请按附件里的交接单继续。先概括进度和下一步，缺少哪些项目文件请告诉我。
```

只发附件不会自动触发接手。网页 AI 仅凭交接单无法核验本地文件。请把 `.meta/` 和 `history/` 留在电脑上。工具默认不上传文件，也不改剪贴板。

## 常见问题

<details>
<summary><strong>AI 突然没额度了，来不及交接怎么办？</strong></summary>

有交接单就让新 AI 直接读。没有交接单，想找回上次聊到哪了？如果之前用的是 **Claude Code 或 Codex**，可以从这台电脑上保留的聊天记录里找。

**还能用另一个 AI**，在同一项目里开新对话，发这句。

```text
请用 /pickup 找回上次聊天。先列出这个项目的本机会话，让我选一条预览，等我确认后再存。
```

普通的 `/pickup` 不会自动查聊天。选中后，节选会进入新 AI 的对话，可能消耗它的额度。想先自己看，用下面的终端方法。

**现在没有 AI 额度**，也可以自己在本机操作。下面的命令不会调用模型、上传记录或改动剪贴板。

装好 Node.js 和技能后，先保存手头的文件，打开**你自己项目的最外层文件夹**，例如平时在 AI 里打开的那个文件夹。安装包可以关掉。

**Windows**　点击文件夹顶部的地址栏，输入 `cmd`，按回车。下例适用于安装时勾选了 **OpenAI Codex** 的用户。装到了别处？双击解压目录里的 `START-HERE.html`，点「来不及交接怎么办？」，选你安装过的客户端，复制对应命令。粘贴到命令提示符，按回车。

```bat
node "%USERPROFILE%\.codex\skills\pickup\scripts\handoff.mjs" recover
```

**macOS / Linux**　在项目文件夹中打开终端，粘贴这一行并按回车。

```bash
node "$HOME/.agents/skills/pickup/scripts/handoff.mjs" recover
```

1. **选聊天**。按客户端和更新时间挑一条，输入编号，按回车。直接回车可取消。
2. **看预览**。最多保留最近 8 条可见消息，长消息会截短。确认内容和隐私无误，输入 `y` 再回车。直接回车不会保存。
3. **接着做**。看到 `Handoff saved` 后，把下一行的 `/pickup recovered-…` 完整指令发到同一项目的新对话。网页版 AI 可以接收你检查过的 `.md` 附件。

工具会在本机检查两种客户端的日志，按项目目录匹配，最多列出 20 条会话。目录变过、记录缺失或格式不支持时，可能找不到。它只保存聊天节选和恢复时的项目现状，无法还原完整对话或核实当时的代码。自动脱敏可能漏掉私人信息，分享前请检查。

**只想记下文件现状，或没有匹配的聊天？** 把上方命令最后的 `recover` 换成 `snap rescue`。它会列出部分改动过或最近保存的文件名，不读取聊天，也不会备份代码或未保存的编辑。成功后会显示 `.handoff/rescue.md`，重复运行会把同名旧版放进 `.handoff/history/`。

等能用 AI 时，在同一个项目的新对话里补上任务目标。把下面的「排查登录失败」换成自己的任务。

```text
请读 .handoff/rescue.md。我在排查登录失败，帮我看看相关文件，建议下一步怎么做。先别改代码。
```

用网页版时，请先检查并附上 `rescue.md`，再说明任务目标。遇到 `Cannot find module`，请确认命令中的路径与[技能安装位置](#技能安装位置)一致。

</details>

| 遇到的情况 | 怎么做 |
| --- | --- |
| `Install Node.js LTS` 或找不到 `node` | 安装 Node.js LTS，重新打开终端或安装器。运行 `node -v` 应显示 v18 或更高版本。 |
| 找不到 `bin/handoff-skills.mjs` | 完整解压，确认当前目录里同时有 `bin`、`src`、`skills` 和 `install.cmd`。 |
| `Existing skill differs` | `--no-overwrite` 阻止了覆盖。核对路径后去掉该参数重新运行，默认会备份原文件。 |
| 没看到技能 | 在解压目录运行 `node bin/handoff-skills.mjs doctor`。`global:YES` 表示该位置有两份技能说明和脚本，客户端是否加载请在新会话里试。缺少 Codex 时，在安装命令末尾加 `--targets codex` 重试。 |
| AI 没发文件路径 | 在原对话里说「请确认交接单已保存，发我完整文件路径」。如果还没保存，试试上面的 `/handoff demo`。 |
| 新对话找不到交接单 | 确认打开了同一个项目，任务名一致。也可以把文件路径发给它。若换了电脑，请直接附上检查过的交接单。 |

## 卸载技能

**Windows**

1. 打开解压后的文件夹，双击 **`uninstall.cmd`**（可能显示为 `uninstall`）。也可以打开 `install.cmd`，点右上角「卸载技能」。
2. 勾选要移除技能的客户端，点「下一步」。默认不勾选任何位置。只想从 Codex 卸载，就只勾选「OpenAI Codex」。
3. 核对清单，点红色的「确认卸载」。看到「卸载完成」后点「完成」，完全退出并重新打开相关客户端。

旧版、改过的技能和不完整的安装都能卸载。**确认后会删除所选位置的整个 `handoff` 和 `pickup` 文件夹，包括自定义文件。** 需要保留的内容请先备份。AI 客户端、其他技能和项目里 `.handoff/` 下的交接单及历史都会保留。

- **卸载后还能用？** 客户端也可能从「共享目录」读取技能。卸载共享副本会影响所有使用它的客户端。
- **显示「已保护」？** 请检查路径和访问权限。卸载器会保留包含链接、挂载点、特殊文件或无法安全检查的位置。
- **卸载中途失败？** 卸载器会尝试恢复本次已移走的文件。若提示 `Rollback incomplete`，请保留提示中的暂存目录，对照原位置检查文件后再重试。Windows 窗口会重新检查安装状态，若刷新失败，请关闭窗口再打开。

**macOS / Linux 或使用命令行**　在解压目录打开终端。请先确认目录里有 `uninstall.cmd`，旧版（如 v0.1.1）会忽略卸载的 `--dry-run`，直接删除文件。下面以 Codex 为例，先预览清单。

```bash
node bin/handoff-skills.mjs uninstall --global --targets codex --dry-run
```

确认路径后，去掉末尾的 `--dry-run` 再运行一次，然后重启客户端。用 `--targets` 指定客户端，或用 `--targets all` 删除所有位置的副本（包括修改版）。省略 `--targets` 会检查所有位置，只要有副本与安装包不一致，就会在删除前停止。只卸载某个项目里的技能时，把 `--global` 换成 `--dir "项目路径"`。

## 进阶用法

- Windows 安装窗口仅处理勾选的位置。命令行安装默认备份要替换的不同内容，加 `--no-backup` 关闭备份。加 `--no-overwrite` 跳过相同技能，遇到冲突会在写入前停止。
- 指定客户端可加 `--targets claude,codex`。只给一个项目安装时，去掉 `--global` 并加 `--dir "项目路径"`。
- 多个任务请用不同的名字。`/pickup` 不带名字时，单个任务会自动选中，有多个时可按名称或编号选择。
- 搜索结果沿用当前完整列表的编号。若显示 `[3]`，用 `read 3` 读取。列表会随更新重新排序，归档前可用 `list` 核对。若任务名本身为 `3`，用 `read name:3` 或 `done name:3` 精确指定。
- 下方短命令需要在解压目录运行一次 `npm link`（Windows 用 `npm.cmd link`）。也可将 `handoff-skills` 替换为 `node "解压目录的完整路径/bin/handoff-skills.mjs"`。**在要交接的项目目录里**运行记录、检查和读取命令。

## 命令参考（可选）

`/handoff` 由 AI 根据当前对话和本任务已接手的交接单整理这两栏。`snap` 不读取聊天记录，可以手动填写，例如

```bash
handoff-skills snap button-copy --user-instructions "本次只讨论文案，不改代码" --pitfalls "长文案在 320px 宽时换行，用户确认改成提交后能放在一行"
```

其他栏目仍可在生成的 Markdown 里补齐。旧交接单可以照常读取。`recover` 只把找回的对话作为历史引文保留，两栏都标为未知。

```bash
handoff-skills doctor                        # 检查各位置的技能文件是否齐全
handoff-skills recover                       # 在项目里选一段本机聊天，预览后确认保存
handoff-skills recover --json                # 只列出匹配的会话信息，不显示正文
handoff-skills snap auth-fix                 # 记下项目现状，任务背景留空
handoff-skills list                          # 列出还没归档的交接单
handoff-skills verify auth-fix               # 检查交接后哪些文件变了
handoff-skills check auth-fix                # 检查凭证、章节和预估 token 数
handoff-skills check auth-fix --fix          # 就地遮盖识别出的凭证
handoff-skills read auth-fix                 # 查看脱敏后的 Markdown
handoff-skills read auth-fix --plain         # 预览适合聊天的纯文本
handoff-skills copy auth-fix --plain         # 把纯文本写入系统剪贴板
handoff-skills done auth-fix                 # 归档交接单并移除活跃任务
```

### 如何看核验结果

| 状态 | 含义 |
| --- | --- |
| `CLEAN` | 在已检查的范围内未发现变化。 |
| `DRIFTED` | 已确认至少一处变化。仍需留意其他检查范围提示。 |
| `PARTIAL` | 暂未确认变化，但检查不完整。请按提示核对相关文件。 |
| `NO_META` | 没有可读取的基线。请直接核对工作区。 |

Git 项目会比较分支、HEAD 和文件状态，最多为 200 个有改动的文件计算指纹。非 Git 目录最多扫描 500 个文件、深入六层子目录，跳过 `node_modules`、`dist` 等目录。单文件上限为 2 MiB，指纹取 SHA-256 的前 16 个十六进制字符。旧版快照和不可读文件可能限制核验范围。

`check --fix` 保留原核验基线。核对改动后，只有在需要接受当前工作区为新基线时，才执行 `handoff-skills check auth-fix --refresh-meta`。

### 本地保存与分享

- 交接单保存在 `.handoff/<任务名>.md`。更新同名任务时，旧版会备份到 `.handoff/history/`。`.handoff/.meta/` 保存本地路径和文件指纹。工具会尝试将 `.handoff/`、`.handoff-skills-backups/` 和 `.handoff-skills-tmp-*/` 加入 Git 本地排除规则，保留原有 `.gitignore`。已被 Git 跟踪的文件仍需自行检查。
- 脱敏规则可识别常见密钥、令牌、密码、连接串和私钥块，仍可能漏检。分享前请检查内容，避免在任务名、分支名、路径和日志里放入敏感信息。历史备份可能保留原文。
- 仅 `copy` 命令或给 `snap`、`check` 显式加上 `--copy` 才会请求写入剪贴板。凭证检查失败会阻止复制。剪贴板写入失败时，命令返回退出码 1，保留已保存的交接单。
- `read` 和 `copy` 均会脱敏，保留原始文件。加上 `--plain` 可简化 Markdown 标记。若文件保存的是聊天客户端转义过的完整交接单，纯文本模式还会尝试还原一层转义。

## 技能安装位置

| 目标 | 全局 | 项目 |
| --- | --- | --- |
| `agents`（通用） | `~/.agents/skills/` | `.agents/skills/` |
| `claude` | `~/.claude/skills/` | `.claude/skills/` |
| `codex` | `~/.codex/skills/` | `.codex/skills/` |
| `antigravity` | `~/.gemini/config/skills/` | `.agent/skills/` |
| `cursor` | `~/.cursor/skills/` | `.cursor/skills/` |
| `copilot` | `~/.copilot/skills/` | `.github/skills/` |

## 开源协议

[MIT](./LICENSE)
