# handoff-skills

[![CI](https://github.com/FuningnaKing/handoff-skills/actions/workflows/ci.yml/badge.svg)](https://github.com/FuningnaKing/handoff-skills/actions/workflows/ci.yml)

用 **`/handoff`** 把编程进度保存为 Markdown 文件。换个客户端，直接附上文件就能交接。能访问同一工作区时，用 **`/pickup`** 核对变化后继续。两个技能都自带本地 Node.js 脚本，无需安装第三方包。

[English](./README.md)

```text
Claude Code     /handoff auth-fix
                已保存 .handoff/auth-fix.md
                检查通过 · 约 650 tokens

Codex           /pickup auth-fix
                DRIFTED · 交接后 src/auth.js 有改动
                继续之前先核对改动
```

## 从源码安装

使用 Node.js 18 或更高版本。在源码目录中先预览安装位置，再安装技能。

```bash
node bin/handoff-skills.mjs install --global --dry-run
node bin/handoff-skills.mjs install --global
```

默认安装到 `.agents` 和检测到的智能体目录。用 `--targets claude,codex` 指定目标。仅安装到某个项目时，去掉 `--global` 并加上 `--dir <项目路径>`。每个技能都自带 `scripts/handoff.mjs`。

如需使用下文中的 `handoff-skills` 短命令，在源码目录执行 `npm link`。也可以直接把短命令替换成 `node /源码路径/handoff-skills/bin/handoff-skills.mjs`。快照、检查和读取命令都在待交接项目目录下运行。

## 切换智能体

输入 `/handoff auth-fix` 或说「交接一下」。智能体先生成并检查 `.handoff/auth-fix.md`，再给出文件链接或完整路径。默认不贴全文、不写剪贴板、不上传文件。并行任务请用不同的名字。

- **换到 Gemini 等其他客户端**，把检查过的 `auth-fix.md` 作为附件发过去，加一句「请按交接单继续，先核对当前进度」。只传这一个文件，保留本地的 `.meta/` 和 `history/`。仅凭附件无法核验工作区变化。
- **共用同一工作区**，在新会话输入 `/pickup auth-fix`。省略任务名时，只有一个任务会直接选中，有多个任务则按名称或编号选择。
- **需要纯文本**，可以说「把交接单贴出来」，或执行 `handoff-skills read auth-fix --plain`。要写入系统剪贴板，执行 `handoff-skills copy auth-fix --plain`。

技能按需触发。如果旧会话已经无法发消息，可执行 `handoff-skills snap rescue`。这条命令不调用模型，只记录工作区快照并生成模板。分享前请补充原对话里的任务背景。

## 常用命令

```bash
handoff-skills doctor                        # 查看智能体和技能安装路径
handoff-skills snap auth-fix                 # 保存快照和交接模板
handoff-skills list                          # 列出活跃任务
handoff-skills verify auth-fix               # 与交接时的工作区比较
handoff-skills check auth-fix                # 检查凭证、章节和预估 token 数
handoff-skills check auth-fix --fix          # 就地遮盖识别出的凭证
handoff-skills read auth-fix                 # 查看脱敏后的 Markdown
handoff-skills read auth-fix --plain         # 预览适合聊天的纯文本
handoff-skills copy auth-fix --plain         # 把纯文本写入系统剪贴板
handoff-skills done auth-fix                 # 归档交接单并移除活跃任务
handoff-skills uninstall --global --targets codex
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

- 交接单保存在 `.handoff/<任务名>.md`。更新同名任务时，旧版会备份到 `.handoff/history/`。`.handoff/.meta/` 保存本地路径和文件指纹。在 Git 项目中，工具尝试通过 `.git/info/exclude` 排除 `.handoff/`，保留原有 `.gitignore`。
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
