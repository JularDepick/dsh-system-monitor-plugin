/*
 * 全局常量与设计细节
 *
 * 可个性化修改但不影响核心功能的设计细节统一在此处隔离存放,
 * 具体索引同步登记于 AGENTS.md 设计细节段。
 * 作者:JularDepick
 */

/** 插件包名 */
export const PLUGIN_NAME = 'dsh-system-monitor-plugin'

/**
 * 插件版本号(面板页脚展示)。
 * 必须与 package.json 的 version 同步,迭代版本号时一并更新(见 version.index.md)。
 */
export const PLUGIN_VERSION = '0.4.0'

/** 资源采集轮询间隔默认值(毫秒) */
export const DEFAULT_POLL_INTERVAL = 1000

/**
 * 资源采集轮询间隔下限(毫秒):
 * 每轮采集在 Windows 与 macOS 上要派生一次查询进程,过小的间隔会让查询进程层层叠加,
 * 故配置面给出下界,越界在插件加载期响亮失败
 */
export const MIN_POLL_INTERVAL = 250

/**
 * 资源采集轮询间隔上限(毫秒):
 * Node 的定时器上限为 2147483647 毫秒,超过该值会被静默压成 1 毫秒并抛 TimeoutOverflowWarning,
 * 等于把轮询变成查询进程风暴,故配置面同时给出上界并在定时器创建前再兜底收敛一次
 */
export const MAX_POLL_INTERVAL = 60000

/** 泳道内名称显示开关的默认值(开启;由插件配置投影到面板载荷) */
export const DEFAULT_LANE_NAMES = true

/**
 * 面板视图列数:1 为单列(全部区域纵向排布),2 为双列(两列并列)
 */
export type PanelColumns = 1 | 2

/** 面板视图列数默认值(单列) */
export const DEFAULT_PANEL_COLUMNS: PanelColumns = 1

/**
 * CPU 展示口径:
 * `machine` 为整机口径(分母是口径核数: 有生效 CPU 配额时为配额核数,否则为可见逻辑处理器数;
 * 单进程上限 100%),`core` 为单核口径(占单个口径核数的百分比,多线程进程可超过 100%);
 * 仅影响面板展示,采集与差分口径始终按整机计算。
 */
export type CpuScope = 'machine' | 'core'

/** CPU 展示口径默认值(整机口径,与采集口径一致) */
export const DEFAULT_CPU_SCOPE: CpuScope = 'machine'

/** 面板本地偏好存储键(浏览器端记住用户在同页配置里的选择) */
export const PANEL_STORAGE_KEY = 'dsh-system-monitor:preferences'

/** Agent 汇报进程句柄的工具名称 */
export const REPORT_TOOL_NAME = 'system_monitor_report'

/** 系统进程查询超时(毫秒) */
export const QUERY_TIMEOUT_MS = 10000

/**
 * 单次汇报的句柄条数上限:超出部分不进拒绝列表(那会让拒绝计数与真实丢弃条数不符),
 * 而是在回执文案里给出真实条数;上限本身避免一次调用把任意多 pid 灌进采集集合而使快照体量线性膨胀
 */
/** 进程标识上限(与 Linux pid_max 的 32 位口径一致;超出它的值不可能对应真实进程) */
export const PID_MAX = 0x7fffffff

export const MAX_REPORTED_HANDLES = 256

/** 汇报句柄的可读名称长度上限(字符),超出按拒绝处理 */
export const MAX_HANDLE_NAME_LENGTH = 120

/** 汇报句柄的会话标识长度上限(字符),超出按拒绝处理 */
export const MAX_HANDLE_SESSION_ID_LENGTH = 200

/**
 * 汇报句柄在本轮采集中读不到时的宽限轮数。
 * 单轮读不到(权限不足,查询降级,进程刚派生尚未在枚举结果里)就丢弃会让回执「已纳入监控」变成空话,
 * 且该句柄不会再出现在面板上;宽限期内每轮重新尝试匹配,读得到即清零。
 */
export const REPORTED_HANDLE_GRACE_ROUNDS = 3

/**
 * 会话标识环境变量名:宿主在每次模型 shell 调用时把它注入子进程环境(见宿主 shell-env 注册表)。
 * Linux 与 WSL 可经 `/proc/<pid>/environ` 读回;Windows 与 macOS 读不到进程环境。
 * 两条信源在所有平台同时启用(派生锚点见 monitor/spawn-tracking.ts):Linux 上锚点不是兜底而是必要补充,
 * 宿主经 systemd 瞬态 scope 派生时直接子进程只拿到 runner 环境,会话标识要由内部 runner 从启动文件再应用。
 */
export const SESSION_ENV_KEY = 'DSH_SESSION_ID'

/**
 * 子进程环境读取失败的重试上限(单位:采集轮次)。
 * 读失败(权限不足,进程刚派生尚未 exec)不写归属缓存,连续失败达该轮数后才按无归属处理;
 * 避免一次瞬时失败把进程长期钉成未归因(见 monitor/attribution.ts)。
 */
export const ENVIRON_RETRY_LIMIT = 5

/**
 * 推算型启动时刻的缓存容差(毫秒)。
 * macOS 与其余类 Unix 平台只能由 ps 的已运行时长反推启动时刻,该值逐轮抖动,
 * 故采集器把首轮观测值缓存成实例令牌;后续轮次与缓存值偏差超过该容差时,
 * 视为 pid 已被新进程复用并刷新令牌(见 monitor/collector.ts 的 baselineKeyOf)。
 */
export const INSTANCE_TOKEN_TOLERANCE_MS = 5000

/**
 * Linux 时钟节拍兜底值(/proc 时间字段单位,标准 USER_HZ):
 * 首次运行时会探测真实值并缓存(见 monitor/clock-ticks.ts),
 * 探测不可信或非 Linux 平台时用该值。
 */
export const LINUX_CLK_TCK = 100

/** 时钟节拍缓存目录(相对 DSH_HOME;插件自管状态文件,不进插件 Config schema) */
export const ENV_CACHE_DIR = 'system-monitor-plugin'

/** 时钟节拍缓存文件名 */
export const ENV_CACHE_FILE = 'env.json'

/** 时钟节拍可信下限(正整数刻度) */
export const CLK_TCK_MIN = 1

/** 时钟节拍可信上限(超出即视为探测异常) */
export const CLK_TCK_MAX = 10000

/** 两种探测法的相对偏差上限(超出则采信由 /proc 推算的值) */
export const CLK_TCK_PROBE_TOLERANCE = 0.05

/**
 * 采信推算值前要求的量级自洽区间(推算值除以标准接口值)。
 * 系统休眠期(CLOCK_BOOTTIME 含休眠,而 cpuN 行累计节拍不增长)与 CPU 热插拔
 * 都能把推算值压低数倍,此时推算不可信,须退回标准接口值,不得写盘长期沿用。
 */
export const CLK_TCK_PROBE_MISMATCH_RATIO_MIN = 0.5

/** 量级自洽区间上限(见 CLK_TCK_PROBE_MISMATCH_RATIO_MIN) */
export const CLK_TCK_PROBE_MISMATCH_RATIO_MAX = 2

/** 推算探测所需的最小开机时长(秒;过短则误差大,跳过推算) */
export const CLK_TCK_PROBE_MIN_UPTIME_SECONDS = 60

/**
 * 时钟节拍标准接口(getconf)的调用超时(毫秒)。
 * 该命令本身是毫秒级返回,而探测发生在插件装配期的同步调用里,
 * 复用系统进程查询的 10 秒超时会在异常挂起时把宿主加载卡住,故单独取短超时。
 */
export const CLK_TCK_PROBE_TIMEOUT_MS = 2000

/**
 * 时钟节拍缓存格式版本:
 * 缓存一经写入会被长期复用,故推算口径或缓存结构变化时必须递增该值,
 * 让旧缓存自动失效并重新探测(避免把历史错误值一直沿用下去);
 * 第 3 版起把单次诊断字段改为探测历史数组;
 * 第 4 版起剔除 guest 与 guest_nice 字段(它们已计入 user 与 nice)并给推算值加量级自洽校验。
 */
export const CLK_TCK_CACHE_VERSION = 4

/** 状态文件中保留的探测历史条数上限(旧值在前,超出按先入先出丢弃) */
export const CLK_TCK_PROBE_HISTORY_MAX = 10

/** 面板数据端点路径(host webserver 路由,浏览器端同源轮询) */
export const MONITOR_DATA_PATH = '/api/system-monitor/snapshot'

/** 客户端 tab 轮询间隔(毫秒,与采集轮询默认值一致) */
export const CLIENT_POLL_INTERVAL = 1000

/**
 * 一轮采集最多串行尝试的查询源个数(Windows 为 CIM 加 Get-Process, 类 Unix 为 ps 全量加 ps 简化)。
 * 首轮等待预算按它放大:只按单源推导时,首选源超时后还要跑降级源,
 * 端点会先于首份快照返回占位,面板白等一整个失败窗口。
 */
export const QUERY_FALLBACK_SOURCE_MAX = 2

/**
 * 数据端点在采集器尚未产出首份快照时的最长等待(毫秒):
 * 等首轮采集计算完成后再回答,浏览器端因此不会先拿到占位快照、把面板置空;
 * 等待超时后仍按占位快照回答,由面板按「无有效采样」处理并继续轮询。
 * 一轮采集最坏要串行跑满整条查询链,故按源数放大后再加一段余量。
 */
export const PANEL_FIRST_SAMPLE_WAIT_MS = QUERY_TIMEOUT_MS * QUERY_FALLBACK_SOURCE_MAX + 2000

/**
 * 客户端数据请求超时(毫秒)。
 * 服务端在首轮未完成时最长等 `PANEL_FIRST_SAMPLE_WAIT_MS`,故超时取它加一段余量;
 * 没有超时的话,一次挂起的请求会让串行轮询再也排不上下一轮,面板停在旧帧且无法自愈。
 */
export const PANEL_REQUEST_TIMEOUT_MS = PANEL_FIRST_SAMPLE_WAIT_MS + 5000

/**
 * 派生包装的存活心跳阈值(轮次)。
 * 宿主替换 subprocess 实例后,旧实例的包装记录不再被任何作用域取用,
 * 心跳超过该轮数即还原包装并丢弃记录,避免模块级映射长期持有旧实例与观察器。
 */
export const SPAWN_HOOK_STALE_BEATS = 120

/**
 * 派生锚点表的条数上限。
 * 锚点按 pid 记账并在每轮采集时被取走,取用前若宿主状态刷新抛错,表内的项只进不出;
 * 加上限避免这种异常路径让映射无界增长。
 */
export const MAX_SPAWN_ANCHORS = 512

/** 会话区域 tab 标识(conversation.view 槽注册 id) */
export const PANEL_TAB_ID = 'system-monitor'

/** 面板内配置子页的 DOM 标识(入口按钮经 aria-controls 指向它,展开时焦点移入该区域) */
export const PANEL_SETTINGS_REGION_ID = 'sm-settings'

/** 会话区域 tab 排序(位于「对话」「轨迹」之后) */
export const PANEL_TAB_ORDER = 30

/** 面板文案字典命名空间(注册进宿主 locale 服务,文案随之跟随界面语言) */
export const PANEL_LOCALE_NAMESPACE = 'system-monitor'

/** 面板页脚作者信息(便于动态替换) */
export const PANEL_AUTHOR = 'JularDepick'

/** 面板页脚作者主页链接(便于动态替换) */
export const PANEL_AUTHOR_URL = 'https://github.com/JularDepick'

/** 面板页脚项目仓库链接(便于动态替换) */
export const PANEL_PROJECT_URL = 'https://github.com/JularDepick/dsh-system-monitor-plugin'

/** 面板高占用警示阈值(百分比,CPU 或内存占用超过时高亮) */
export const PANEL_HIGH_LOAD_THRESHOLD = 90

/** 面板内容区左右内边距(像素;宿主视图区不提供内边距,窗口窄于内容列宽时由它兜底留白) */
export const PANEL_COLUMN_GUTTER = 60

/** 面板内容最大宽度(像素):tab 区域内尽量用满可用宽度,仅在超宽屏上收窄以免表格与占比条过度拉伸 */
export const PANEL_MAX_WIDTH = 1440

/**
 * 双列视图的最小栅格宽度(像素):用户选择双列但可用宽度低于此值时自动回退单列,
 * 避免窄屏下每张卡被压到无法阅读;取值约等于两列各自可用的最小宽度加一处列间距。
 */
export const PANEL_CARDS_DOUBLE_MIN_WIDTH = 720

/**
 * 明细表可隐藏的可选列(名称列与 CPU 列恒显示:它们是识别行与判读占用的最小信息面)。
 * 取值同时用作本地偏好里的列标识,新增可选列时在此追加。
 */
export const PANEL_TABLE_OPTIONAL_COLUMNS = ['pid', 'parent', 'session', 'memoryPercent'] as const

/** 可隐藏列标识 */
export type PanelTableColumn = (typeof PANEL_TABLE_OPTIONAL_COLUMNS)[number]

/**
 * 列表行留存的默认轮数:某身份连续这么多轮没被采样到即从面板移除该行
 * (期间该行保留显示但数值归零);配置面范围 `MIN_RETAIN_ROUNDS` 至 `MAX_RETAIN_ROUNDS`。
 */
export const DEFAULT_RETAIN_ROUNDS = 10

/** 行留存轮数下限(配置面校验;低于它会让瞬时抖动也触发移除) */
export const MIN_RETAIN_ROUNDS = 5

/** 行留存轮数上限(配置面校验;高于它会让早已退出的进程长期留在面板) */
export const MAX_RETAIN_ROUNDS = 60

/**
 * 百分比展示下限(单位:百分比):低于该值且不为零的读数显示为 `<0.01%`,
 * 确切为零的读数显示为 `0%`(真零是已知值,不能与「小于精度」混为一谈);
 * 恰为下限时按原值显示。
 */
export const PERCENT_DISPLAY_FLOOR = 0.01

/** 面板区域栅格:列数由用户选择(单列或双列),列间距取 `PANEL_STACK_GAP` */

/** 面板顶部内边距(像素;分隔宿主标签栏下边框) */
export const PANEL_TOP_PADDING = 16

/** 面板底部内边距(像素) */
export const PANEL_BOTTOM_PADDING = 24

/** 面板区块纵向间距(像素) */
export const PANEL_STACK_GAP = 6

/**
 * 面板排版(字号与行高):直接取宿主排版 token,
 * 使面板基准字号与 dsh 界面一致并跟随宿主「内容字号」设置;
 * 回退值为宿主默认值(s-14 = 14px/22px,xxs-12 = 12px/18px,l-20 = 20px/28px)
 */
export const PANEL_TYPOGRAPHY = {
  /** 基准正文与表格(宿主 s-14) */
  base: { fontSize: 'var(--dsw-font-s-14-font-size, 14px)', lineHeight: 'var(--dsw-font-s-14-line-height, 22px)' },
  /** 基准正文强调(宿主 s-strong-14) */
  baseStrong: { fontSize: 'var(--dsw-font-s-strong-14-font-size, 14px)', lineHeight: 'var(--dsw-font-s-strong-14-line-height, 22px)', fontWeight: 500 },
  /** 次级说明与页脚(宿主 xxs-12) */
  caption: { fontSize: 'var(--dsw-font-xxs-12-font-size, 12px)', lineHeight: 'var(--dsw-font-xxs-12-line-height, 18px)' },
  /** 统计卡 KPI 数字(宿主 l-20) */
  kpi: { fontSize: 'var(--dsw-font-l-20-font-size, 20px)', lineHeight: 'var(--dsw-font-l-20-line-height, 28px)', fontWeight: 600 },
} as const

/*
 * 面板独立配色(不继承 profile 的主题 token,蓝白色调为主)
 *
 * 明暗两套取值集中在客户端注入样式的 `--sm-*` 变量里(见 `src/client/index.tsx` 的 panelCss),
 * 常量只引用变量名,故同一套语义在明暗两套下各自成立,且完全不依赖宿主主题取值。
 * 组织原则:
 *   面 —— 由浅到深三级台阶:卡片面 → 标题行 → 占比条轨道;
 *   字 —— 三档(主 / 次 / 三级);
 *   线 —— 两档(常规描边、强化描边);
 *   彩 —— 语义泳道色固定(主进程与宿主、子代理合计、其他应用、空闲、无成员占位),
 *         普通成员按顺序取「泳道预备颜色池」(见下方 LANE_COLOR_* 与 DEFAULT_LANE_COLOR_POOL)。
 */

/** 卡片面(统计卡与四张维度卡共用:蓝白主题下的白面/深蓝面) */
export const PANEL_CARD_COLOR = 'var(--sm-card)'

/** 维度卡标题行底色(比卡片面深一档,用于区分标题与正文) */
export const PANEL_CARD_HEAD_COLOR = 'var(--sm-card-head)'

/** 占比条轨道底色(比标题行再深一档;三段泳道铺满,故只在圆角与边框内侧可见) */
export const PANEL_SHARE_TRACK_COLOR = 'var(--sm-track)'

/** 常规描边(卡片外框、行分隔) */
export const PANEL_BORDER_COLOR = 'var(--sm-border)'

/** 强化描边(表头下边框、占比条外框) */
export const PANEL_BORDER_STRONG_COLOR = 'var(--sm-border-strong)'

/** 文字:主档(标题、KPI、数值) */
export const PANEL_TEXT_PRIMARY_COLOR = 'var(--sm-text-primary)'

/** 文字:次档(卡片标题、系统信息标签) */
export const PANEL_TEXT_SECONDARY_COLOR = 'var(--sm-text-secondary)'

/** 文字:三级档(辅助说明、未采样行、装饰性提示、页脚) */
export const PANEL_TEXT_TERTIARY_COLOR = 'var(--sm-text-tertiary)'

/** 交互态叠加底色:按下 */
export const PANEL_ACTIVE_COLOR = 'var(--sm-active)'

/** 状态:正常(状态徽章、无高占用) */
export const PANEL_STATE_OK_COLOR = 'var(--sm-ok)'

/** 状态:警示文字(降级 / 数据源不可用徽章与提示文案) */
export const PANEL_STATE_WARN_COLOR = 'var(--sm-warn)'

/** 状态:警示底色(数据源不可用提示卡的底色) */
export const PANEL_STATE_WARN_SURFACE_COLOR = 'var(--sm-warn-surface)'

/** 状态:错误(高占用数值高亮) */
export const PANEL_STATE_ERROR_COLOR = 'var(--sm-error)'

/*
 * 语义泳道色:主进程,子代理合计与其他应用三色参与泳道名文字色的对比度判定,
 * 故必须是具体十六进制值(不接受 CSS 变量);
 * 空闲与无成员占位两色不承载名称文字,按明暗两套主题取 CSS 变量。
 */

/** 语义泳道色:主进程与宿主(强调蓝,与预备色池刻意区分) */
export const LANE_COLOR_PRIMARY = '#2470d8'

/** 语义泳道色:会话卡里的子代理合计行(紫) */
export const LANE_COLOR_SUBAGENT = '#6f5bd6'

/** 语义泳道色:其他应用(灰蓝) */
export const LANE_COLOR_OTHERS = '#8fa3bf'

/** 语义泳道色:空闲(极浅蓝,明暗两套各自取值) */
export const LANE_COLOR_IDLE = 'var(--sm-idle)'

/** 语义泳道色:本轮无成员占位(遮罩) */
export const LANE_COLOR_EMPTY = 'var(--sm-empty)'

/*
 * 泳道预备颜色池:普通进程/会话按顺序取用,用户可在面板配置中增删改
 * (默认 16 色,不少于 MIN_LANE_COLOR_POOL_SIZE;全部为中明度色,
 * 使白字或黑字至少一侧可读,且在明暗两套底色上都可辨)
 */
export const DEFAULT_LANE_COLOR_POOL: readonly string[] = [
  '#3d7ea6', '#12a3b4', '#6d5bd6', '#1f9d5b',
  '#d9822b', '#cf4a63', '#4a63b8', '#0f9b9b',
  '#8d5bd6', '#5aa02c', '#e0a12b', '#c2417a',
  '#3b82a0', '#158f7a', '#8a6a3b', '#6b7a99',
]

/** 泳道预备颜色池的颜色数下限与上限(下限即「不少于 10 个颜色」) */
export const MIN_LANE_COLOR_POOL_SIZE = 10
export const MAX_LANE_COLOR_POOL_SIZE = 64

/** 泳道颜色取色方案取值;默认循环复用(不新增颜色) */
export const LANE_COLOR_STRATEGIES = ['cycle', 'midpoint'] as const
export const DEFAULT_LANE_COLOR_STRATEGY = 'cycle'

/**
 * 快照导出里单行诊断文本的长度上限(字符)。
 * 失败原因可能来自命令行 stderr(多行,带脚本片段),整段原样拼进「键: 值」会打散导出的逐行结构,
 * 故压成一行并截断;长度上限同时避免一次导出被异常长的诊断撑爆
 */
export const PANEL_EXPORT_TEXT_MAX_LENGTH = 200

/** 占比条整体外边框宽度(像素):2px,明暗主题下都清晰可辨 */
export const PANEL_SHARE_BAR_BORDER_WIDTH = 2

/** 占比条整体外边框颜色(取强化描边色,使三段泳道有统一外框) */
export const PANEL_SHARE_BAR_BORDER_COLOR = PANEL_BORDER_STRONG_COLOR

/** 资源占比堆叠条高度(像素;外边框 2px 由 `PANEL_SHARE_BAR_BORDER_WIDTH` 配 `boxSizing:border-box` 内缩,不改变条高) */
export const PANEL_SHARE_BAR_HEIGHT = 18

/**
 * 资源占比堆叠条高度(泳道内显示名称时,像素)。
 * 必须与 `PANEL_SHARE_BAR_HEIGHT` 相等:泳道高度恒定,不随名称开关跳动
 * (名称本身无内外边距、行高压到 1,不会把行高带进泳道)。
 */
export const PANEL_SHARE_BAR_HEIGHT_NAMED = PANEL_SHARE_BAR_HEIGHT

/**
 * 泳道内名称的留白(像素,0 表示文字与段边之间不留空):
 * 名称不参与段内外边距,避免其行高或内边距反过来影响泳道高度。
 */
export const PANEL_SHARE_NAME_PADDING = 0

/**
 * 泳道内名称文字色的判定阈值:
 * 白色相对分段底色的对比度不低于该值即用白字,否则退回黑字。
 * 取 WCAG AA 正文要求 4.5:泳道内名称是 12px 小字,白字在 3.0 至 4.4 的中明度底上不达标。
 */
export const PANEL_SHARE_NAME_MIN_CONTRAST = 4.5

/** 配置子页设置行的最大宽度(像素):设置行只在舒适宽度内排布,避免标签与控件相距过远 */
export const PANEL_SETTINGS_WIDTH = 560

/**
 * 占比条三泳道宽度比例:左端「其他应用」、中段「dsh 及其子进程」、右端「空闲」。
 * 三段都是固定 UI 长度(不随真实占用变化),占用数值由各段标签给出,
 * 因此低占用时中段仍能清楚比较各进程/会话;中段按 dsh 成员相对占比分段。
 */
export const PANEL_SHARE_OTHERS_RATIO = 0.2

/** 占比条中段(dsh 及其子进程)宽度比例 */
export const PANEL_SHARE_DSH_RATIO = 0.6

/**
 * 中段单个成员的最大宽度比例(1/3):
 * 中段成员多于一个时,最大成员的 UI 宽度不得超过中段的这一比例,
 * 其余宽度由其余成员按各自占整机数值的比例分取;只有一个成员时才允许它独占中段。
 * 判定与分配都按该维度全部成员进行,CPU 与内存两行口径一致。
 */
export const PANEL_SHARE_MAX_SINGLE_RATIO = 1 / 3

/**
 * 中段每个成员的保底宽度比例(0.04):
 * 先给每个成员留一份保底宽度,剩余宽度再按数值比例分配,使零占用成员也有可见占位、
 * 中段任何情况下都被铺满;成员很多时保底会自动收窄,不超过「非最大者份额 ÷ 成员数」。
 */
export const PANEL_SHARE_MEMBER_MIN_RATIO = 0.04

/** 占比条右端(空闲)宽度比例 */
export const PANEL_SHARE_IDLE_RATIO = 0.2

/** 堆叠条段标签的字宽估算(像素,12px 等宽数字下约 7px/字符) */
export const PANEL_SHARE_LABEL_CHAR_WIDTH = 7

/** 中日韩字符的宽度估算(像素,基准字号下约整宽 14px;其余字符按拉丁字宽计) */
export const PANEL_TEXT_CJK_WIDTH = 14

/** 堆叠条段标签的左右留白(像素,段宽需容下「文字宽 + 该留白」才显示标签) */
export const PANEL_SHARE_LABEL_PADDING = 4

/** 堆叠条宽度测量不可用时的回退值(像素,本地渲染/首帧测量前使用) */
export const PANEL_SHARE_BAR_FALLBACK_WIDTH = 600

/** 资源占比行左侧指标名宽度(像素,两行对齐) */
export const PANEL_CHART_LABEL_WIDTH = 44

/** 进程名前的配色标识块边长(像素) */
export const PANEL_SWATCH_SIZE = 10

/** 表格数据单元格左右内边距(像素,固定列宽由此与数值文本宽度推导) */
export const PANEL_CELL_PADDING_X = 6

/** 卡片正文左右内边距(像素):占比条按 body 实测宽度推导可用宽度时须扣掉左右各一份 */
export const PANEL_CARD_BODY_PADDING_X = 10

/**
 * 表格列宽为「内容自适应 + 富余按比例分配」:下列常量是各列的内容宽度下限(兜底),
 * 实际列宽先由该列最长内容(含表头文案)估出,再把表格富余宽度按各列内容宽度比例分给所有列。
 */
export const PANEL_TABLE_PID_WIDTH = 64

/** 进程表父进程列最小宽度(像素) */
export const PANEL_TABLE_PARENT_WIDTH = 72

/** 进程表会话名称列最小宽度(像素) */
export const PANEL_TABLE_SESSION_WIDTH = 140

/** 进程表 CPU 列最小宽度(像素) */
export const PANEL_TABLE_CPU_WIDTH = 76

/** 内存列(具体数值)最小宽度(像素) */
export const PANEL_TABLE_MEMORY_VALUE_WIDTH = 104

/** 内存列(占比)最小宽度(像素) */
export const PANEL_TABLE_MEMORY_PERCENT_WIDTH = 64

/** 会话表进程数列最小宽度(像素) */
export const PANEL_TABLE_SESSION_COUNT_WIDTH = 64

/** 名称列最小宽度(像素;进程名/会话名很长时也保证可读) */
export const PANEL_TABLE_NAME_MIN_WIDTH = 160

/**
 * 操作列(末尾的移除按钮列)固定宽度(像素):
 * 该列**不参与**列宽的自动分配(既不按内容宽度挤满,也不分富余宽度),
 * 故取「按钮 16px + 两侧单元格内边距 12px」再留 2px 余量,恒定 30px。
 */
export const PANEL_TABLE_ACTION_WIDTH = 30
