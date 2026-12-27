/*
 * 监控模块数据类型
 *
 * 定义进程句柄、资源样本、原始进程记录、面板快照与汇报回执的规范结构,
 * 结构与字段由本文件统一定义。
 * 作者:JularDepick
 */

import type { CpuScope, PanelColumns } from '../constants'
import type { LaneColorStrategy } from './lane-colors'

/** 进程句柄,用于标识一个可被监控的进程 */
export interface ProcessHandle {
  /** 进程标识(平台进程号) */
  pid: number
  /** 进程可读名称(可选) */
  name?: string
  /** 父进程标识(可选,用于表达树形关系) */
  parentPid?: number
  /** 所属会话标识(可选,由 Agent 汇报时显式标注,用于会话维度分组) */
  sessionId?: string
}

/**
 * 进程归属:标识该进程属于哪个会话(会话)。
 * 归属来源见 `attribution.ts`(子进程环境、终端 pid 映射、Agent 汇报),
 * 仅用于面板分组展示,不改变资源采样口径。
 */
export interface ProcessOwner {
  /** 会话标识(会话维度分组键) */
  sessionId: string
  /** 会话显示名(宿主会话标题;缺失时面板显示会话标识) */
  label?: string
  /** 是否由子代理(subagent)派生 */
  subagent?: boolean
  /**
   * 所属会话的祖先会话标识(自根到直接父会话,不含自身;顶层会话缺席)。
   * 面板据此把子代理会话归入其父会话的维度卡(本会话卡纳入当前会话派生的子代理)。
   */
  lineage?: string[]
}

/** 进程资源占用样本 */
export interface ResourceSample {
  /** 进程句柄 */
  handle: ProcessHandle
  /** 资源归属(缺失表示未归因,由面板归入宿主/未归因组) */
  owner?: ProcessOwner
  /** CPU 占用率(百分比) */
  cpuPercent: number
  /** 内存占用(字节) */
  memoryBytes: number
  /** 内存占用(百分比) */
  memoryPercent: number
}

/** Agent 汇报进程句柄的请求 */
export interface ReportRequest {
  /** 待监控的进程句柄列表 */
  handles: ProcessHandle[]
}

/** 系统进程快照中的一条原始进程记录 */
export interface ProcessRecord {
  /** 进程标识 */
  pid: number
  /** 父进程标识(平台未提供时为 null) */
  parentPid: number | null
  /** 进程名称 */
  name: string
  /**
   * 累计 CPU 时间(秒)。
   * 平台读不到该字段时置 0 并同时置 `cpuUnreadable`,采集器据此跳过该轮的差分基准更新 ——
   * 否则下一轮读到真实累计值会把整段生命周期算进一个窗口,面板出现一次极大 CPU%。
   */
  cpuSeconds: number
  /** 累计 CPU 时间是否不可读(不可读时 cpuSeconds 只是占位 0,不代表真实占用) */
  cpuUnreadable?: boolean
  /** 工作集内存占用(字节) */
  workingSetBytes: number
  /**
   * 进程启动时刻(epoch 毫秒;平台无法给出时为 undefined)。
   * 用于把 CPU 差分基准绑定到具体进程实例,规避 pid 复用把上一进程的累计 CPU 时间当成新进程基准。
   */
  startTimeMs?: number
  /**
   * 进程实例令牌(平台给出的稳定标识:Linux 取 `stat` 的启动节拍数, Windows 取规范化后的启动毫秒字符串)。
   * 与 startTimeMs 的分工: 该值必须是平台权威且逐轮不变的量, 不能由本地时间推算 ——
   * 推算值逐轮抖动会让 CPU 差分基准失配, CPU 因此恒为 0。
   */
  instanceToken?: string
}

/**
 * 整机资源合计(占比条左右两端用)。
 * 「其他应用」为与 dsh 无关的系统进程合计,「空闲」为整机未被占用的部分;
 * 所有百分比均相对整机资源(CPU 为占用率百分比,内存为占物理内存百分比)。
 */
export interface MachineTotals {
  /** 与 dsh 无关的系统进程 CPU 合计(占整机百分比) */
  othersCpuPercent: number
  /** 与 dsh 无关的系统进程内存合计(字节) */
  othersMemoryBytes: number
  /** 与 dsh 无关的系统进程内存合计(占整机百分比) */
  othersMemoryPercent: number
  /** 与 dsh 无关的系统进程数 */
  othersCount: number
  /** 整机未被占用的 CPU(占整机百分比) */
  idleCpuPercent: number
  /** 整机未被占用的内存(占整机百分比) */
  idleMemoryPercent: number
}

/**
 * 面板展示选项(由插件配置投影给客户端,供面板按时下发展示)。
 * 配置改动经宿主设置页写回插件配置后,随下一次轮询的载荷生效。
 */
export interface PanelOptions {
  /** 是否在占比条泳道内显示进程/会话名称(关闭后仅保留悬停提示) */
  laneNames: boolean
  /** 面板视图列数:单列或双列 */
  columns: PanelColumns
  /** CPU 展示口径:整机或单核(仅影响面板展示换算,采集口径不变) */
  cpuScope: CpuScope
  /** 列表行留存轮数(连续未采样达到该轮数即从面板移除该行) */
  retainRounds: number
  /** 泳道预备颜色池(用户可增删改;数量不少于 `MIN_LANE_COLOR_POOL_SIZE`) */
  laneColorPool: string[]
  /** 泳道颜色取色方案:循环复用或自动取间色新增 */
  laneColorStrategy: LaneColorStrategy
}

/** 面板展示快照 */
export interface MonitorSnapshot {
  /** 采样时刻(epoch 毫秒) */
  sampledAt: number
  /** 采集轮询间隔(毫秒) */
  pollInterval: number
  /** 当前进程可用的逻辑处理器数量(受 affinity/cpuset 限制,即可用并行度) */
  cpuCount: number
  /** 系统物理内存总量(字节) */
  totalMemoryBytes: number
  /** 运行环境自身的 CPU 配额核数(可为小数;无有效配额为 null,此时百分比按可用核数) */
  cpuQuotaCores: number | null
  /** 运行环境自身的内存配额(字节;非容器环境为 null,此时百分比按可见内存总量) */
  memoryLimitBytes: number | null
  /** dsh 根进程标识 */
  rootPid: number
  /** 采集器运行平台的显示名(如 `Windows`,`macOS`,`Ubuntu 24.04.4 LTS`),非 `process.platform` 原值 */
  platform: string
  /** 最近一次查询是否降级(数据来源非首选,或存在读到但无权读取的进程) */
  degraded: boolean
  /** 最近一次查询中读到但无权读取的进程数(平台无法判定时为 0;这些进程不计入任何一侧) */
  unreadableCount: number
  /** 被监控进程的资源样本(进程树在前,汇报句柄在后) */
  processes: ResourceSample[]
  /** 整机口径合计(其他应用与空闲),占整机百分比 */
  totals: MachineTotals
  /** 面板展示选项(泳道内名称开关等;缺失时客户端按默认值处理) */
  panelOptions?: PanelOptions
  /**
   * 采集失败原因。
   * `sampledAt` 为 0 时表示尚未产出快照(其余指标为占位值,面板不得当作有效数据展示);
   * `sampledAt` 大于 0 时表示这是一份仍在展示的旧快照 —— 数据端点把最近一次失败原因一并带回,
   * 面板据此保留旧数据但改示徽章,避免查询持续失败时界面看起来一切正常。
   */
  error?: string
}

/** 汇报工具回执 */
export interface ReportReceipt {
  /** 已纳入监控的句柄数量 */
  accepted: number
  /** 拒绝明细 */
  rejected: { pid: number; reason: string }[]
  /** 汇总说明 */
  message: string
}
