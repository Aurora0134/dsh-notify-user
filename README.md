# dsh-notify-user

DSH 插件：提供 `notify_user(title, message)` 工具，让 agent 在不结束当前轮次的情况下向用户发布进度更新，并在 Web 会话中显示为可展开的卡片。

## 功能特性

- **进度更新工具**：标题和正文均必填。标题必须是具体发现、任务或阶段的一行标题，不能使用“进度更新”等泛化标题；正文不能为空。成功时工具返回 `Update shown to the user.`。
- **会话内卡片**：工具调用在对话中显示标题、正文、时间与状态。正文支持段落、无序列表、粗体、行内代码和围栏代码块；较长正文初始折叠，可展开或收起。缺少标题时卡片显示本地化的“进度更新”标题。历史卡片在会话目录标明其来源为子 agent 时显示来源角标。
- **会话面板**：同一份更新也会出现在会话右侧的 Session 面板「最新进度」区块，栏内只保留本会话最新一条更新，新更新替换旧的一条。正文与会话卡片共用同一折叠判定，估算超过 6 行时默认收起，可展开或收起；展开状态在同一次页面会话内保留。栏内内容以会话日志为准，刷新或重开会话后仍显示这条更新。收到新更新不会自动打开面板。
- **使用引导**：何时发布更新的引导随工具声明一起渲染，工具因部署禁用或作用域限制而不可见时，引导也一并消失；PTC 程序内的工具绑定同样能看到它。
- **Nudge 提醒**：默认在连续 8 次工具调用没有发布更新后提醒；其后每再经过 8 次调用最多提醒一次。提醒随工具结果送入后续请求。发布更新或用户发送新消息都会重置计数。PTC 的外层 `run_code` 只是程序入口，不计入次数，程序内的每次嵌套工具调用分别计数。
- **子代理排除**：会话标记为 `origin: subagent` 的子代理不会获得 `notify_user` 工具，也不会被 nudge 计数。Web 卡片仍可为历史子代理会话显示来源角标。

## 安装

在 DSH Harness 中可通过插件管理器安装本地插件目录，或从 GitHub 安装：

```text
plugin_manager(action="install_bundle", target="<插件目录的绝对路径>")
plugin_manager(action="install_bundle", target="https://github.com/Aurora0134/dsh-notify-user.git")
```

也可在 DSH 的“插件”页面通过“添加插件”选择本地目录。命令行可将 GitHub 仓库作为 profile 依赖添加：

```sh
dsh plugin --profile <profile> add https://github.com/Aurora0134/dsh-notify-user.git
```

插件安装后由 profile 加载；管理器负责安装插件包并将 bundle 加入 profile。

## 配置

在 profile 的 `cordis.patch.yml` 中按插件行 ID `notify-user` 覆盖配置。覆盖会替换该行整个 config，需要重述全部键，而不是只写改动的那个。以下示例保留源码默认值：

```yaml
- id: notify-user
  config:
    enabled: true
    nudgeAfterRounds: 8
    nudgeRepeatRounds: 8
```

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 设为 `false` 后，工具对所有 agent 隐藏，提示词引导和 nudge 也停用。 |
| `nudgeAfterRounds` | `8` | 无更新后触发首次提醒所需的工具调用次数。 |
| `nudgeRepeatRounds` | `8` | 首次提醒后再次提醒之间所需的工具调用次数。 |

尽管配置名使用“Rounds”，提醒实际按工具调用次数计数。两个 nudge 数值必须为正整数；无效值会回退到对应默认值。

## 与 kimi-code 的关系

本插件复刻 kimi-code 中的 NotifyUser 功能：保留相同的触发语义（何时发送、如何撰写以及 nudge 节奏），并按 DSH 的工具与 UI 契约重新实现。

与 kimi-code 原版相比，原版需实验开关和 `update_panel` 能力共同启用且默认关闭，开关按会话生效；本插件默认启用，由 profile 插件行配置控制。原版提供 TUI Updates 面板及 Web/桌面进度行，本插件提供 Web 会话卡片与 Session 面板的「最新进度」区块，不提供终端面板；原版发送遥测事件，本插件不发送对应遥测事件。

## 验证

可先对入口脚本进行语法检查：

```sh
node --check index.js
node --check client.js
```

安装并启用插件后，在 DSH 会话中确认工具列表可见 `notify_user`；再让 agent 发布一条包含具体标题与正文的更新。工具详情中应出现对话卡片；折叠详情或把卡片滚出可视区后，输入区不应出现该更新的副本。打开会话右侧的 Session 面板，确认「最新进度」区块显示同一条更新；重新加载页面后该区块仍显示它，再发布一条更新时旧的一条被替换。若调整 nudge 配置，可通过不发布更新、连续进行相应次数的工具调用来确认提醒节奏；PTC 模式还应确认外层 `run_code` 不被计数。
