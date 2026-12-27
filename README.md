<div align="center">

# dsh-system-monitor-plugin

![Version](https://img.shields.io/badge/version-0.4.2-2f6feb)
![License](https://img.shields.io/badge/license-Apache--2.0-3c8d40)

**[简体中文]** | [English](README_en-US.md)

</div>

dsh-system-monitor-plugin 是面向 DeepSeek Harness (dsh) 的系统监控插件。它在会话区域提供“系统监控”标签页,采集 dsh 进程树和 Agent 汇报句柄的 CPU 与内存占用,并按本会话、进程、会话、子代理四个维度展示;同时给出整机口径的“其他应用”与“空闲”占比。

## 特性

- 采集 dsh 进程树及 Agent 汇报句柄的 CPU 与内存占用;CPU 占用率由相邻两次采样的累计 CPU 时间差分计算。
- 按本会话、进程、会话、子代理四个维度展示资源占用,自动归集会话语义并单独呈现子代理开销。
- 每个维度提供 CPU 与内存两条占比条,以及可按 CPU、内存或名称排序的明细表。
- 支持隐藏可选列、行留存、手动移除行、浏览器本地偏好与快照导出。
- 提供 `system_monitor_report` 工具,接收 Agent 上报的进程句柄。
- 查询或快照请求失败时保留最近一次成功快照并显示“数据源不可用”;从未成功时也显示“数据源不可用”。“降级模式”用于查询源回退到次选命令、存在不可读进程或采样结果可疑的情况。
- 支持 Windows、Linux (含 WSL)、macOS 及其他类 Unix 平台的进程采集。

## 兼容性

| 项目 | 说明 |
|:---:|:---:|
| dsh 版本 | `>=0.4.0-rc.1 <0.4.1-0 \|\| >=0.3.0-rc.1 <0.4.0-0` |
| 适用 profile | `web`、`desktop`;两者共用同一份插件包 |
| Node.js | `>=20` |
| 界面语言 | 简体中文、英文;其他宿主语言按宿主语言链回退,最终回退英文 |

### dsh 版本范围

- `0.3.0` 段: 自 `0.3.0-rc.1` 起,上界为 `<0.4.0-0`,覆盖 `0.3.0` 线自 rc.1 起的版本及后续 `0.3` 稳定版。
- `0.4.0` 段: 自 `0.4.0-rc.1` 起,上界为 `<0.4.1-0`,覆盖 `0.4.0` 线,不含 `0.4.1` 及其预发布版。
- 按标准 SemVer 匹配时,`0.3.0` 与 `0.4.0` 自身的预发布版以及两线的稳定版都在范围内;`0.3.1` 及后续 `0.3` 修订的预发布版只在宿主采用 `includePrerelease` 口径时放行。
- 同一范围用于 `package.json` 的 `engines.dsh` 与 `@deepseek-ai/dsh-tools` 的 peer 依赖。

## 安装

需要已安装 dsh,并准备好目标 profile。通过 npm 包安装到 `web` profile:

```sh
dsh plugin --profile web add dsh-system-monitor-plugin
```

从本地 tarball 安装:

```sh
dsh plugin --profile web add ./release/dsh-system-monitor-plugin-0.4.2.tgz
```

`dsh plugin --profile <name> <args...>` 会在该 profile 目录内转发给 pnpm;首次使用会初始化 profile,并把声明了 `dsh.bundle` 的插件包加入 profile 的组合包列表。目标为 `desktop` profile 时,把命令中的 `web` 换成 `desktop`。

卸载:

```sh
dsh plugin --profile web remove dsh-system-monitor-plugin
```

## 使用

启动 dsh 并打开任一会话,在会话区域标签栏选择“系统监控”标签页(英文界面为 System Monitor)。客户端串行轮询同源端点,每轮请求结束后间隔 1000 毫秒开始下一轮。面板内容包括:

- 取得快照后,顶部统计条显示被监控进程数与状态徽章(正常、降级模式或数据源不可用)。
- 四张资源卡: “本会话进程资源”“进程资源”“会话资源”“子代理资源”。
- 每张卡头部给出计数与该维度的 CPU、内存合计,并包含 CPU 与内存两条占比条、图例及明细表。
- 系统信息行: 采样时间、平台、轮询间隔、逻辑处理器、总内存、dsh 进程标识、其他应用进程数,以及存在时的容器配额与不可读进程数。原始采集失败原因只在可导出的旧快照文本中给出。
- CPU 或内存占用达到或超过 90% 时,对应数值高亮显示。

“本会话进程资源”归集当前会话及其派生的子代理会话的进程,卡头另有“其中子代理”合计;“会话资源”把归属为子代理的会话合并为一行“子代理”;“子代理资源”逐个展示子代理,本会话派生的子代理标注“本会话”。

每张卡的标题行同时是折叠开关,默认展开,折叠状态保存在浏览器本地。明细表末尾的操作列可移除某一身份的全部行: 进程按名称、会话按会话标识;移除只作用于当前页面,不写入存储,该身份先缺席一轮并在之后重新出现时自动补回。

### 占比条与读数口径

- 每条占比条由三段固定宽度的泳道组成: 其他应用 20%、dsh 及其子进程 60%、空闲 20%。段宽不随真实占用变化,实际数值由段下标签与悬停提示给出;中段按成员占用权重分配宽度,并有保底宽度、最大成员封顶与退化规则。
- CPU 采集与差分始终为整机口径: 整机百分比的分母为生效的 CPU 配额核数(可为小数,如 1.5 核),无有效配额时为可用逻辑处理器数。可用逻辑处理器数受 affinity/cpuset 限制: Linux 读取 `/proc/self/status` 的 `Cpus_allowed_list`,其他平台使用 `os.availableParallelism()`;Linux 读取失败时回退在线逻辑处理器数。Linux 不使用 `os.availableParallelism()` 的向下取整结果作为核数。
- cgroup CPU 配额大于 0 且不大于可用逻辑处理器数时生效。面板可切换为单核口径展示: 单核值 = 整机值 × 口径核数(有生效配额时为配额核数,否则为可用逻辑处理器数),多线程进程可超过 100%;高占用警示始终按整机口径判定。
- 内存按量级自适应 KB、MB、GB,确切 0 显示为 `0 B`。百分比三档显示: 确切 0 为 `0%`,非零但低于 0.01% 为 `<0.01%`,其余保留两位小数。
- 列表行留存: 某身份(进程按名称、会话按标识)连续未采样时仍保留显示且数值归零,达到 `retainRounds` 轮后移除。默认 10 轮,范围 5 至 60。
- 在 Linux 上,容器 CPU、内存配额从当前环境可见的 cgroup v2 或 v1 读取,不穿透宿主机。CPU 配额在大于 0 且不大于可用逻辑处理器数时生效;内存配额在小于可见物理内存时生效。

### 面板设置

面板右上角的“配置”按钮会打开设置子页,替换四张资源卡;按 ESC 或“关闭”可收起。设置项包括:

- 泳道内名称
- CPU 口径: 整机或单核
- 视图列数: 单列或双列
- 表格排序: 默认、CPU、内存或名称
- 显示列: PID、父进程、会话、内存占比
- 行留存轮数: 5 至 60
- 泳道颜色取色方案: 循环使用或自动取间色新增
- 泳道预备颜色池: 10 至 64 色
- 快照导出: 复制快照

除快照导出外,这些设置写入浏览器本地偏好,只影响当前浏览器;本地未改动时沿用插件配置。快照导出由用户显式点击触发,文本只写入本机剪贴板,不经过 dsh 通道,也不写回采集器。快照文本中的每一行数值自带 CPU 与内存标签。

面板使用自绘的蓝白配色并适配宿主明暗主题,字号跟随宿主的内容字号设置。四张卡的标题行带 `aria-expanded`,可用键盘折叠;状态变化通过 `aria-live` 播报;配置子页展开时焦点移入,按 ESC 关闭后回到入口按钮;占比条与数值列提供读屏说明。

## 配置

在宿主的插件设置或 profile 配置中,设置插件行 `system-monitor` 的 `config`。配置由 Schemastery schema 在插件加载时校验并填充默认值;不合法或越界的值会使插件加载失败。后应用的配置层会替换整个 `config` 值,而不是逐键深度合并,因此覆盖时请写出完整对象。

| 配置项 | 类型 | 默认值 | 取值范围 | 说明 |
|:---:|:---:|:---:|:---:|:---:|
| `pollInterval` | number | `1000` | `250` 至 `60000` | 资源采集轮询间隔(毫秒),整数 |
| `laneNames` | boolean | `true` | - | 是否在占比条泳道内显示名称;关闭后只保留悬停提示 |
| `columns` | number | `1` | `1` 或 `2` | 面板视图列数;可用宽度低于 720 像素时双列自动回退为单列 |
| `cpuScope` | string | `machine` | `machine` 或 `core` | CPU 展示口径: 整机或单核;采集口径不变 |
| `retainRounds` | number | `10` | `5` 至 `60` | 某身份连续未采样多少轮后从列表移除;期间数值归零 |
| `laneColorPool` | string[] | 16 色默认池 | 10 至 64 色 | 普通进程与会话按顺序取用的颜色池;取十六进制颜色 |
| `laneColorStrategy` | string | `cycle` | `cycle` 或 `midpoint` | 成员数超过池容量时的取色方案: 循环复用或自动取间色追加 |

`laneColorPool` 的默认 16 色为 `#3d7ea6`、`#12a3b4`、`#6d5bd6`、`#1f9d5b`、`#d9822b`、`#cf4a63`、`#4a63b8`、`#0f9b9b`、`#8d5bd6`、`#5aa02c`、`#e0a12b`、`#c2417a`、`#3b82a0`、`#158f7a`、`#8a6a3b`、`#6b7a99`。颜色池读取时会归一化: 非法或重复颜色被剔除,数量不足时按默认池补足;`midpoint` 新增的颜色追加到池尾,候选都已被占用或达到 64 色上限时退回循环复用。

除 `pollInterval` 外,上述展示项可在面板设置子页由浏览器本地偏好覆盖。表格排序、隐藏列与卡片折叠状态仅存在于浏览器本地偏好,不属于插件配置。

## Agent 进程句柄汇报

插件监控 dsh 进程树和已汇报的句柄,并尽量为其中的进程解析会话归属。对无法自主识别的进程句柄(例如树外的子代理进程),Agent 可在会话中调用 `system_monitor_report` 工具上报;汇报句柄与进程树取并集,共同参与采集。

### 入参

`handles`(必填)为进程句柄数组,每项字段如下:

| 字段 | 类型 | 必填 | 约束 | 说明 |
|:---:|:---:|:---:|:---:|:---:|
| `pid` | number | 是 | 安全整数,`1` 至 `2147483647` | 进程标识 |
| `name` | string | 否 | 非空白,最多 120 个字符 | 可读名称;提供时覆盖面板显示名 |
| `parentPid` | number | 否 | 安全整数,`1` 至 `2147483647`,不得等于 `pid` | 父进程标识;提供时覆盖父进程显示值 |
| `sessionId` | string | 否 | 非空白,最多 200 个字符 | 会话归属;缺省取发起本次调用的会话 |

`handles` 中不是对象的元素同样按逐条校验拒绝,不影响同批其他句柄。多余字段会被忽略。示例:

```json
{
  "handles": [
    { "pid": 12345, "name": "worker", "sessionId": "session-abc" },
    { "pid": 12346, "parentPid": 12345 }
  ]
}
```

### 回执与规则

工具返回 JSON 字符串,结构如下:

| 字段 | 类型 | 说明 |
|:---:|:---:|:---:|
| `accepted` | number | 本次实际纳入监控的句柄数 |
| `rejected` | array | 逐条校验失败的 `{ pid, reason }` 列表;`pid` 不是有限数值时记为 `0` |
| `message` | string | 汇总文案,包含纳入数,以及仅在非零时出现的拒绝数、重复合并数与超限未纳入数 |

- 逐条校验在前,去重在后。同一 `pid` 的多个合法项只纳入第一条,其余计入 `message` 的重复合并条数;同一正数数值 `pid` 的重复非法项只记录一条拒绝原因。
- 单次最多纳入 256 条。超出部分不进入 `rejected`,其真实条数写入 `message`;非法项与重复项不占名额。
- 已纳入的汇报句柄总量也以 256 为上限。新增 `pid` 且已达上限时,会淘汰最早纳入的句柄。
- 已纳入的句柄若本轮采集读不到,会进入 3 轮宽限,期间每轮重试匹配并保留汇报时的会话归属;超过宽限后从集合移除。
- 回执只反映逐条校验与本次纳入结果,不对句柄在面板上的可见性作承诺。平台枚举不到或无权读取的 `pid` 不会出现在面板上。
- 工具名、工具描述与回执文案面向模型侧,不随宿主界面语言切换。

## 权限与数据边界

- 监控数据只用于插件面板展示: 面板通过 host webserver 的匿名只读同源端点 `GET /api/system-monitor/snapshot` 读取。端点只接受 `GET` 与 `HEAD`;其他方法返回 `405`,并带 `Allow: GET, HEAD`。
- 该端点声明为匿名访问。任何能访问 dsh web 端口的进程都可以读取快照,其中包含进程名、PID、父进程、CPU 与内存占用、会话归属等监控数据。不要将 dsh web 服务暴露给不可信网络。
- 监控数据不注册为 dsh 工具输出、事件或模型上下文;Agent 只能拿到 `system_monitor_report` 的回执。
- 快照导出只在用户显式点击后写入本机剪贴板,不经过 dsh 通道,也不写回采集器。
- 为解析会话归属,插件会读取宿主的会话清单、会话标题、终端快照与 `subprocess` 派生入口。派生入口的包装只做透传并观察本次派生的子进程标识,插件卸载时还原。
- 本地写入只有两类: 浏览器本地偏好,存储键为 `dsh-system-monitor:preferences`;以及 Linux 时钟节拍缓存 `$DSH_HOME/system-monitor-plugin/env.json`(未设置 `DSH_HOME` 时为用户目录下的 `.dsh/system-monitor-plugin/env.json`)。插件不向外部网络发送监控数据。

## 支持的平台与已知边界

### 平台支持

| 平台 | 采集方式 | 说明 |
|:---:|:---:|:---:|
| Windows | PowerShell: `Get-CimInstance Win32_Process`;失败时降级到 `Get-Process` | 降级源无父子关系;每轮派生的查询进程会从结果中剔除,首选源可连同子树剔除,降级源只能剔除自身 |
| Linux (含 WSL) | `/proc` | 发行版名称取自 `/etc/os-release`;时钟节拍成功探测后缓存 |
| macOS | `ps` 完整字段;失败时降级到简化字段 | 降级源无父子关系与累计 CPU 时间 |
| FreeBSD、OpenBSD、NetBSD、SunOS、AIX | `ps` | 字段参数按平台差异拼装 |
| 其他平台 | 占位查询 | 插件仍加载,查询失败,面板显示数据源不可用 |

### 已知边界

- Windows 与 macOS 读不到进程环境,`DSH_SESSION_ID` 信源缺席;终端映射、宿主派生锚点与显式汇报仍然可用,其余进程归入“dsh 宿主”或“未归因”。Linux 与 WSL 可经 `/proc/<pid>/environ` 读取该信源。
- 平台枚举不到或无权读取的 `pid` 不会出现在面板;汇报回执只做逐条校验,不保证可见性。
- 查询或快照请求失败时保留最近一次成功快照并显示“数据源不可用”;从未成功时显示同样的“数据源不可用”提示。查询源回退成功、存在不可读进程或采样结果可疑时显示“降级模式”,不可读进程数同时显示在系统信息行。
- 在 Linux 上,容器 CPU 与内存配额只读取当前环境可见的 cgroup v2 或 v1 限额,不穿透宿主机;CPU 配额大于可用逻辑处理器数时视为无效,内存配额不小于可见物理内存时视为无效,此时分别回退到可用逻辑处理器数与可见物理内存。
- 面板文案只提供简体中文与英文;宿主内置的其他语言(`de`、`es`、`fr`、`ja`、`pt`、`ru`)按宿主语言链回退,最终使用英文。采集失败原因是服务端诊断原文,不随界面语言本地化;仅当已有旧快照可供导出时,该原因才出现在导出的快照文本中。
- 配置子页的分段控件沿用宿主 `SegmentedControl` 的 tablist 语义,但其 `aria-controls` 指向的面板节点未渲染,读屏会遇到没有对应面板的选项卡。

## 语言支持

- 面板文案跟随宿主界面语言(不是浏览器语言),只提供简体中文(`zh`)与英文(`en`)两套字典。
- 宿主内置的其他语言(`de`、`es`、`fr`、`ja`、`pt`、`ru`)没有本插件字典,按宿主语言链回退,最终回退英文。
- 标签页名称与面板文案随宿主界面语言切换;工具名 `system_monitor_report`、工具描述与回执文案面向模型侧,不随界面语言切换。
- 新增界面语言需要同时补充翻译文件与客户端字典;只添加翻译文件不会让界面出现新语言。

## 工作原理

- 插件以 Cordis 插件运行于 dsh,注册名为 `dsh-system-monitor-plugin`,并导出 `Config` 配置 schema。
- 采集器按轮询间隔读取操作系统进程表,合并 Agent 汇报的句柄,计算 CPU 与内存占用;CPU 采用相邻采样的累计 CPU 时间差分,内存采用工作集。
- 会话归属由终端服务映射、宿主 `subprocess` 派生入口包装、汇报工具的显式 `sessionId` 与子进程环境(`DSH_SESSION_ID`)等信源合并得出;会话谱系来自宿主会话头。
- 插件在 host webserver 注册快照端点,并在 `conversation.view` 槽注册 id 为 `system-monitor`、排序为 30 的标签页;客户端同源轮询该端点。
- 插件向 dsh tools 服务注册 `system_monitor_report`;卸载时注销工具、移除路由并还原 `subprocess` 包装。
- 运行时由宿主或 profile 提供 Cordis、dsh-tools 与客户端 UI 模块;`@deepseek-ai/schemastery` 作为包依赖安装。

## 开发

项目使用 TypeScript (ESM)、tsdown 与 pnpm,要求 Node.js `>=20`。

```sh
pnpm install
pnpm build
pnpm check
pnpm typecheck
pnpm pack
```

| 脚本 | 作用 |
|:---:|:---:|
| `pnpm build` | 使用 tsdown 构建 |
| `pnpm dev` | 使用 tsdown 监听源码变化并重建 |
| `pnpm typecheck` | 使用 `tsc --noEmit` 做类型检查 |
| `pnpm check` | 运行源码语法、包清单与翻译一致性检查,以及客户端产物结构校验;需先执行 `pnpm build` |
| `pnpm pack` | 生成 tarball 并归位到 `release/`;后置脚本清理历史版本 tarball 并更新 `latest` 别名 |
| `pnpm prepare` | 自动执行 `pnpm build` |
| `pnpm prepublishOnly` | 依次执行 `pnpm build`、`pnpm check` 与 `pnpm typecheck` |

另有 `node scripts/check-official-docs.mjs` 可用于核对已收录的官方开发文档与上游是否一致。

## 版权与许可

Copyright (c) 2026 [JularDepick](https://github.com/JularDepick)。

本项目采用 [Apache License 2.0](LICENSE) 许可,完整条款见 [LICENSE](LICENSE),版权信息见 [COPYRIGHT](COPYRIGHT)。

## 相关链接

- [GitHub 仓库](https://github.com/JularDepick/dsh-system-monitor-plugin)
- [问题反馈](https://github.com/JularDepick/dsh-system-monitor-plugin/issues)
- [GitHub Releases](https://github.com/JularDepick/dsh-system-monitor-plugin/releases)
- [npm 包](https://www.npmjs.com/package/dsh-system-monitor-plugin)
- [DeepSeek Harness 官方仓库](https://github.com/deepseek-ai/deepseek-harness)
- [DeepSeek Harness 官方插件开发文档](https://github.com/deepseek-ai/deepseek-harness/tree/master/docs/user/develop)
