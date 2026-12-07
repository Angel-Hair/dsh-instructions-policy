# 设计说明

> 记录已落地的架构决定与取舍；改这些决定前先读这里。

## 挂载：为什么走导入缝

上游把 `agent-instructions` 的 host 行设为 `disabled`，由每个预设在自己的 `config.plugins` 里各挂一份。改预设意味着复制整份 `config.plugins`，DSH 一升级就漂移。

- 只包 `ctx.loader.internal.import`：命中 `@deepseek-ai/dsh-agent-instructions` 就换成 `lib/loader.js`，其余原样转发。
- host 行 `config` 是策略默认值的稳定住处；被替换行的 `config` 与之合并（普通字段预设行优先，`policy` 按字段合并）。
- 代价：`loader.internal` 不是文档化 API。用访问器防止整体赋值，双层自检（apply 扫预设行、首步看是否命中）；没命中就 warn 并退回官方行为。
- `engines.dsh` 只拦大版本：本项目依赖官方机制实现，官方没有大改前，次要升级放行比拦在门外更划算。

## 策略模型

| 字段 | 作用域 | 生效方式 |
|---|---|---|
| `root` / `file` / `global` | 会话开始 | 进 `baselineIdentity`；变化时整段重渲染 |
| `nested` | 会话中 | 不进 identity；只影响下一次 reconcile 的增删 |
| `readme` | 会话中 | `nested` 的子开关；只改子目录候选数组，不参与 baseline |

- 策略不是自定义事件，而是回放已声明的 `command/run` + `command/done`：resume、fork、compaction 共用一条路径，日志里不出现私有事件。
- 出现 `turn/start` 或 `step/start` 后 root/file/global 锁定；nested/readme 始终可切，下一步生效。
- 补全已触碰目录不是策略字段：它是一次性命令动作（`nested on backfill`），只影响下一步，避免为一次性行为维护持久模式。
- 目录发现只跟随 `read` / `write` / `edit` 的 `file_path`；shell 的 `cd` 或列目录不算触碰（与官方一致）。

## 控制面：能力表

`src/caps.ts` 是“能不能改”的唯一来源，UI、命令、投影都读同一份派生结果：

| 能力 | 值 | 前提 | 时间锁 |
|---|---|---|---|
| `root` / `custom` | `root === 'default'` / `'custom'` | — | 首回合后 |
| `global` | `policy.global` | — | 首回合后 |
| `nested` | `policy.nested` | — | — |
| `readme` | `policy.readme` | `nested` | — |

- `canWrite = applicable && authorized`；`effective = value && applicable`。**policy 只存意图**：子开关在父关闭时保留原值，父打开后自动恢复，不需要“上次值”状态位。
- `why` 非空 ⟺ `canWrite` 为假；原因是 `parent-off`（带 `by`）或 `locked`，且**前提先于锁**：父关闭时提示“先开启「子目录指令」”，而不是误报“已锁定”。
- **没有 `excludes`（互斥边）**：若 `custom` 排除 `root`，`/instructions root default` 会在 custom 生效时无权限，而它正是唯一离开 custom 的命令——命令行死路。因此根行保持可点，作为回到默认层的出口；两行都是定义明确的 mode 切换。
- 能力表在模块加载时校验（父存在、无环），拼错即 fail loud。

## 每步对账

- 可见状态 = `surface.nodes` 中 `agent-instructions` 消息的折叠结果；identity 一致不重发，不一致整段重渲染并补 `remove`。
- `surface.replaceGeneration` 变化（compaction）→ 折叠清零重扫；没有该字段时退化为“已折叠序列仍是 surface 前缀”的判定。
- compaction 后 baseline 下一步补发；nested 与官方一致，要等目录再次被触碰。
- 首步空 entering batch 是 no-step turn：不注入 baseline，避免把不发生的 turn 变成一次请求；`step > 1` 的空 batch 才补 compose。
- 每条消息的 `source` 带 `policy` 快照，作为对账依据。
- 子目录对账只有一处（`src/reconcile.ts`）：`allowed` 决定哪些文件名可以存在，`probed` 决定哪些目录被重新看过。`nested`/`readme` 关闭时 `allowed` 收紧，已加载 scope 自然被收回，不需要单独的移除分支。
- `knownDirs` 只在一次性 `backfill` 时并入探测集合；平时每步只探测本步触碰目录，重开子目录开关本身不触发回填。
- 一次性动作（`nested on backfill`、`readme on backfill`）只写 `SessionState.pendingBackfill`，由下一步 compose 消费后清空；它不进 policy、不进投影，也不参与回放（效果是已入日志的指令消息）。命令与下一步之间重启会丢掉这一次动作，普通 `on` 仍是不回填的默认。

## Web 端

- 菜单保留官方 `Menu` 外壳（定位、outside click、Escape、焦点返还、方向键），body 通过 `children` 自绘；行仍是 `menuitem`，点击只入队，不关闭。关闭来源是触发器、外部 `pointerdown`、Escape；Tab 保持官方 Menu 的 settle 行为，不新增关闭路径。
- 状态在 host：`instructionsPolicy` 投影 fold 命令结果、锁定、指令消息（含项目根、已加载文件与 policy 快照）和成功的 compaction。
- 初始 policy 按 `header.agentPreset` 查 `loader.entries()` 里预设行的 instruction config，找不到回退 host 行。
- chip 只读投影（`useProjection`）；命令走 `remote.commands.execute`——`Session.command` 只返回 `matched`，会吞 host 错误。无 `sessionId` 时命令留在 intent 队列，错误可从投影 `lastCommand` 恢复。
- 投影 schema 只实现 `parse`，零依赖用窄适配器；`contract.test.mjs` 对真实 registry 验证。
- UI：chip 在 `conversation.input.left`；自定义根通过系统文件选择器导入为附件（快照，替代项目根这一层）；需要实时路径时仍可用 `/instructions root custom <path>`。
- 所有切换进入一条 intent 队列：`sessionId` 缺失时暂存，到达后按序 flush；同一时间一条命令，同一行有 active/queued intent 时忽略重复点击。队列 worker 不关闭菜单。
- 自定义文件是项目根层的子状态（`root: default|custom|off`），在扁平 UI 列表里缩进并用 CSS 直角线挂在根行下；两行都保持可点（没有互斥边），根行因此也是“回到默认层”的快捷出口。
- 投影除 `policy` 外还下发 `caps`（`value` / `canWrite` / `why`）；chip 的开关位置与置灰完全由它驱动，客户端不重算规则。
- 子目录 README 是 `nested` 的子行，父开关关闭时因 `canWrite=false` 置灰，并显示 `why=parent-off` 的原因。
- 把 `nested`/`readme` 从关切到开会弹一次行内确认，并明确提示补全可能增加上下文开销；「补全」发 `… on backfill`，「不补全」发普通 `… on`，Esc/外部点击只关闭菜单、不发命令。“是否有待补全文件”属于 loader 的 `knownDirs`，不伪造到投影里，所以询问不依赖 pending 状态。
- 首步前 projection 没有 `projectRoot` 也没有 `locked`：chip 把这种状态识别为「任务尚未开始」并显示 staged，而不是永久「解析中」；只有 `sessionId` 缺失才显示「会话未连接」。

## 手工验收夹具与 Release asset

- 夹具源提交在 `fixtures/instructions/`，候选文件用 `*.template` 后缀：**该目录内**不能出现真名 `AGENTS.md` / `CLAUDE.md`，否则开发会话的 nested discovery 会注入测试标记；父级 `fixtures/AGENTS.md` 是刻意的目录说明，不进入 stage。
- 运行副本由 `scripts/fixture.mjs` 生成到 `.tmp/instructions-fixture`，并写入 `.git/HEAD`。Git 不能提交 `.git`；没有它，项目根会向上落到插件仓库，baseline 会读错。
- 同一 stage 产物在 CI 打成 `instructions-fixture.zip`，作为 GitHub Release asset 发布；`package.json.files` 白名单不含 `fixtures/`、`dist/`，npm 包不受影响。
- 夹具只读会话日志；不创建、不备份、不修改用户级 `AGENTS.md`（用户级测试涉及重要文件，仅由维护者自行本地测试）。

## 已否决的方案

- **项目级插件**：DSH 没有按目录加载组合的机制；项目目录只贡献内容。
- **自定义 `instructions-policy/selected` 会话事件**：会往日志里塞私有事件；改用已声明的命令生命周期。
- **包装 `ctx.fs`**：路径寻址、拿不到 session，还要重写整个 provider。
- **客户端折叠事件窗口 + 乐观 `draft`**：窗口会被分页/compaction 裁剪，命令又拿不到 handler 错误，chip 会长期显示 host 没接受的策略。
- **事后改写上游消息**：上游按 payload 对账，改写会导致每步重注入。
- **fork 全量上游**：约 2100 行，升级即漂移；本实现只重写发现与状态层。

## 兼容性

- `source.kind` 固定 `agent-instructions`；`changes` 为 `{ action, scope, path, digest? }`，另带 `policy` 快照；resume 和卡片依赖它。
- `changes` 只记录真正进入文本的文件；预算丢弃的条目不记账，等下次触碰。
- `baselineIdentity` 含 cwd、markers、候选名、策略三字段、两个预算；不含 nested。
- 指令内容里的 `</system-reminder>` 一律转义，仓库文本不能截断插件自己的 frame。
- 内置回退按整条消息算 `maxBytes`；官方 renderer 可用时完全以它为准（两链各一份，合并帧最多 2×）。
- 回退的降级顺序：先试整批 → 逐份丢最宽泛（`omitted`）→ 截断最具体 → 放弃；baseline 与 nested 共用。
- 配置覆盖是**整行替换**，不做深合并。
- 投影 `stateVersion` 随 state 形状变化；旧缓存重新初始化，旧消息缺字段时按当前策略补齐，已移除的字段忽略。
- `root` 指项目根；`off` 只跳过顶端；相对自定义路径先 cwd 后项目根；同路径只渲染一次。
- 导入的根文件是附件引用，发现阶段从附件库读，不落盘、不需要写权限。

## 运行时硬化

- `loader.internal` 访问器；compose 异常隔离 + 同 session 串行；`maxBytes: 0` 禁用；自定义根越界拒绝并给出项目根提示。
