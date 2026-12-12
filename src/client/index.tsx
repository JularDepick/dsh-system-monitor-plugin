/*
 * 客户端插件:会话区域「系统监控」tab
 *
 * 经 conversation.view 槽注册浏览器端面板组件,
 * 通过 host webserver 数据端点同源轮询快照并展示。
 * 面板按四个维度各占一张卡:本会话维度(当前会话及其派生的子代理会话)、进程维度(dsh 进程树逐进程)、
 * 会话维度(按会话归并,子代理并成一行合计)与子代理维度(逐个会话独立成行)。
 * 四张卡的资源占比条形状一致,为三段固定泳道:
 * 左端「其他应用」(与 dsh 无关的系统进程合计)、中段「dsh 及其子进程」(按成员相对占比分段)、
 * 右端「空闲」(整机未被占用);三段宽度固定,占用数值由各段标签给出(占整机百分比,精确到 0.01%),
 * 标签仅在所在段放得下时显示。基准字号取宿主排版 token,配色为面板自绘的独立配色(--sm-* 变量,明暗两套),
 * 只有泳道内名称的白/黑二选一按分段底色对比度判定。
 * 作者:JularDepick
 */

import type { CSSProperties, ReactNode } from 'react'
import { Fragment, useEffect, useRef, useState } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { PropsRuntime, TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
// 类型面:conversation.view 槽的 SlotMap 合并(槽由 ui-conversation 声明)
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
// 类型面:ctx.slots 服务的 Context 合并(slots 服务由 ui-renderer 提供)
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import { Button, IconChevronDownOutlineRegular, IconChevronRightOutlineRegular, IconCloseOutlineRegular, Input, SegmentedControl, StateDot, Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import {
  CLIENT_POLL_INTERVAL,
  DEFAULT_CPU_SCOPE,
  DEFAULT_LANE_NAMES,
  DEFAULT_PANEL_COLUMNS,
  DEFAULT_RETAIN_ROUNDS,
  MAX_RETAIN_ROUNDS,
  MIN_RETAIN_ROUNDS,
  MONITOR_DATA_PATH,
  PANEL_AUTHOR,
  PANEL_AUTHOR_URL,
  PANEL_ACTIVE_COLOR,
  PANEL_BORDER_COLOR,
  PANEL_BORDER_STRONG_COLOR,
  PANEL_BOTTOM_PADDING,
  PANEL_CARD_COLOR,
  PANEL_CARD_BODY_PADDING_X,
  PANEL_CARD_HEAD_COLOR,
  PANEL_CARDS_DOUBLE_MIN_WIDTH,
  PANEL_CELL_PADDING_X,
  PANEL_CHART_LABEL_WIDTH,
  PANEL_COLUMN_GUTTER,
  PANEL_HIGH_LOAD_THRESHOLD,
  LANE_COLOR_IDLE,
  PANEL_LOCALE_NAMESPACE,
  PANEL_MAX_WIDTH,
  LANE_COLOR_OTHERS,
  PANEL_PROJECT_URL,
  LANE_COLOR_PRIMARY,
  LANE_COLOR_SUBAGENT,
  DEFAULT_LANE_COLOR_POOL,
  DEFAULT_LANE_COLOR_STRATEGY,
  MIN_LANE_COLOR_POOL_SIZE,
  MAX_LANE_COLOR_POOL_SIZE,
  PANEL_SHARE_BAR_FALLBACK_WIDTH,
  PANEL_SHARE_BAR_BORDER_COLOR,
  PANEL_SHARE_BAR_BORDER_WIDTH,
  PANEL_SHARE_BAR_HEIGHT,
  PANEL_SHARE_BAR_HEIGHT_NAMED,
  PANEL_SETTINGS_REGION_ID,
  PANEL_SHARE_DSH_RATIO,
  LANE_COLOR_EMPTY,
  PANEL_SHARE_IDLE_RATIO,
  PANEL_SHARE_LABEL_CHAR_WIDTH,
  PANEL_SHARE_LABEL_PADDING,
  PANEL_SHARE_MAX_SINGLE_RATIO,
  PANEL_SHARE_MEMBER_MIN_RATIO,
  PANEL_SHARE_NAME_PADDING,
  PANEL_SHARE_NAME_MIN_CONTRAST,
  PANEL_SHARE_OTHERS_RATIO,
  PANEL_SHARE_TRACK_COLOR,
  PANEL_SETTINGS_WIDTH,
  PANEL_STACK_GAP,
  PANEL_STATE_ERROR_COLOR,
  PANEL_STATE_OK_COLOR,
  PANEL_STATE_WARN_COLOR,
  PANEL_STATE_WARN_SURFACE_COLOR,
  PANEL_STORAGE_KEY,
  PANEL_EXPORT_TEXT_MAX_LENGTH,
  PANEL_SWATCH_SIZE,
  PANEL_TAB_ID,
  PANEL_TAB_ORDER,
  PANEL_TEXT_PRIMARY_COLOR,
  PANEL_TEXT_SECONDARY_COLOR,
  PANEL_TEXT_TERTIARY_COLOR,
  PANEL_TABLE_ACTION_WIDTH,
  PANEL_TABLE_CPU_WIDTH,
  PANEL_TABLE_MEMORY_PERCENT_WIDTH,
  PANEL_TABLE_MEMORY_VALUE_WIDTH,
  PANEL_TABLE_NAME_MIN_WIDTH,
  PANEL_TABLE_OPTIONAL_COLUMNS,
  PANEL_TABLE_PARENT_WIDTH,
  PANEL_TABLE_PID_WIDTH,
  PANEL_TABLE_SESSION_COUNT_WIDTH,
  PANEL_TABLE_SESSION_WIDTH,
  PANEL_TEXT_CJK_WIDTH,
  PANEL_TOP_PADDING,
  PANEL_REQUEST_TIMEOUT_MS,
  PANEL_TYPOGRAPHY,
  PLUGIN_NAME,
  PLUGIN_VERSION,
} from '../constants'
import type { CpuScope, PanelColumns, PanelTableColumn } from '../constants'
import { panelDictionaries } from './i18n'
import type { PanelTextKey } from './i18n'
import { cpuDisplayFactor, normalizeCpuScope, scaleCpuPercent } from '../monitor/cpu-scope'
import { formatPercent } from '../monitor/format'
import { normalizeTableSort, sortRows } from '../monitor/table-sort'
import { layoutColumnWidths } from '../monitor/table-layout'
import type { TableSort } from '../monitor/table-sort'
import { RowRetention } from '../monitor/retention'
import { normalizeLaneColor, normalizeLaneColorPool, normalizeLaneColorStrategy, planLaneColors, mixLaneColors } from '../monitor/lane-colors'
import type { LaneColorStrategy } from '../monitor/lane-colors'
import type { RetainedRow } from '../monitor/retention'
import type { MonitorSnapshot, ProcessOwner, ResourceSample } from '../monitor/types'

/** 框架注入的面板文案翻译函数(locale 座位) */
type PanelTranslate = TranslateNS<typeof PANEL_LOCALE_NAMESPACE>

/** 面板组件 props:会话视图运行时座位 + locale 座位 */
type MonitorTabProps = PropsRuntime<'conversation.view'> & { t: PanelTranslate }

/**
 * 数据端点的响应该有的最小形状: 采样时刻为数字,进程表与合计为可迭代结构。
 * 缺字段时渲染期会直接抛错(整页空白),故更新状态前先挡一道。
 */
function isPlausibleSnapshot(value: unknown): value is MonitorSnapshot {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as Partial<MonitorSnapshot>
  if (typeof candidate.sampledAt !== 'number') return false
  if (candidate.sampledAt <= 0) return true
  if (!Array.isArray(candidate.processes)) return false
  if (typeof candidate.totals !== 'object' || candidate.totals === null) return false
  return typeof candidate.pollInterval === 'number'
}

/** 分组表与占比条的一项(进程维度为单个进程,会话维度为一个会话/宿主/未归因) */
interface ShareGroup {
  /** 分组键(进程维度为 pid,会话维度为会话标识或保留键) */
  key: string
  /** 显示名 */
  label: string
  /** 附加标注(如子代理) */
  note?: string
  /** CPU 占用率(百分比,绝对量) */
  cpuPercent: number
  /** 内存占用(百分比,绝对量) */
  memoryPercent: number
  /** 内存占用(字节,绝对量) */
  memoryBytes: number
  /** 成员进程数 */
  count: number
  /** 是否为主进程/宿主分组:固定用品牌蓝,不参与系列色轮转 */
  primary?: boolean
  /**
   * 是否属于当前会话派生的子代理(会话维度分组用)。
   * 子代理卡据此把本会话派生的子代理行排在各行之前,并用 `note` 标注。
   */
  own?: boolean
  /**
   * 粘性身份键(进程按名称,会话按会话标识):行留存按它记账,
   * 缺席时按同一身份归零保留;缺省时退回 `key`。
   */
  stickyKey?: string
  /**
   * 该行是否为归属为子代理的进程(进程维度分组时标记)。
   * 本会话卡据此统计「其中子代理」合计,使两行读数与留存后的行保持同源。
   */
  subagent?: boolean
}

/** 表格列定义:表头单元(由前一列 colSpan 覆盖时为 null)与内容自适应宽度 */
interface PanelColumn {
  head: ReactNode | null
  /** 内容自适应宽度(像素):列宽先按它挤满,富余再按比例分配 */
  contentWidth: number
  /** 列宽下限(像素):表格宽度不足时按它兜底,避免数值列被压到低于自身文本宽 */
  minWidth?: number
  /**
   * 固定列宽(像素):给了该值即**不参与**自动分配(不按内容挤满,也不分富余),
   * 先从表格可用宽度里扣除,其余列再按内容比例分配;用于末尾的操作列。
   */
  fixedWidth?: number
}

/** 占比条两端泳道所需的整机口径数值(百分比 + 内存绝对值) */
interface MachineShare {
  /** 左端:与 dsh 无关的系统进程 CPU 合计 */
  othersCpu: number
  /** 右端:整机未被占用的 CPU */
  idleCpu: number
  /** 左端:与 dsh 无关的系统进程内存合计(占整机百分比) */
  othersMemory: number
  /** 左端:与 dsh 无关的系统进程内存合计(字节) */
  othersMemoryBytes: number
  /** 右端:整机未被占用的内存(占整机百分比) */
  idleMemory: number
  /** 整机物理内存总量(字节;用于推出「空闲」的绝对值) */
  totalMemoryBytes: number
}

/**
 * 各段候选文字(从左到右依次尝试,取第一个放得下的,都不放得下则留空);
 * 缺省时只用整机百分比。悬停提示恒取第一项(信息最全)。
 */
interface ShareTexts {
  /** 中段成员候选文字 */
  member?: (group: ShareGroup) => readonly string[]
  /** 左端候选文字 */
  others?: readonly string[]
  /** 右端候选文字 */
  idle?: readonly string[]
}

/** 归入「宿主」组的保留键(宿主进程承载全部会话,不能归给某一个会话) */
const HOST_GROUP_KEY = '\0host'
/** 归入「未归因」组的保留键 */
const UNATTRIBUTED_GROUP_KEY = '\0unattributed'
/**
 * 归入「子代理」合计行的保留键:
 * 会话维度卡把全部子代理并成一行(逐个展示子代理是子代理维度卡的事,
 * 否则会话卡会成为子代理卡的超集),故该行需要一个稳定的身份键供行留存记账。
 */
const SUBAGENT_GROUP_KEY = '\0subagents'

/** 格式化为 yyyy-MM-dd HH:mm:ss+HH:mm */
function formatDateTime(value: number): string {
  const date = new Date(value)
  const pad = (n: number, width = 2): string => String(n).padStart(width, '0')
  const offset = -date.getTimezoneOffset()
  const sign = offset >= 0 ? '+' : '-'
  const abs = Math.abs(offset)
  const zone = `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${zone}`
  )
}

/**
 * 把可能多行的诊断文本压成一行(导出文本按「键: 值」逐行组织,内嵌换行会打散结构)。
 * 空白折叠后截断到 `PANEL_EXPORT_TEXT_MAX_LENGTH`
 */
function oneLineText(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, PANEL_EXPORT_TEXT_MAX_LENGTH)
}

/**
 * 字节数按量级自适应单位(KB/MB/GB,两位小数)。
 * 量级按**四舍五入之后**的值判定,避免 1048575 字节这类贴着边界显示成 1024.00KB;
 * 确切 0 显示 0 B(真零是已知值,不写成 0.00KB);非有限值给占位文本,不产生 NaN。
 */
function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return bytes === 0 ? '0 B' : '--'
  const round2 = (value: number): number => Math.round(value * 100) / 100
  const kilobytes = round2(bytes / 1024)
  if (kilobytes < 1024) return `${kilobytes.toFixed(2)}KB`
  const megabytes = round2(bytes / 1024 / 1024)
  if (megabytes < 1024) return `${megabytes.toFixed(2)}MB`
  return `${round2(bytes / 1024 / 1024 / 1024).toFixed(2)}GB`
}

/** 第 index 个分段的分段配色(超出生效色池长度后循环;空池回退默认池,保证取色总有结果) */
function seriesColor(index: number, laneColors: readonly string[]): string {
  const palette = laneColors.length === 0 ? DEFAULT_LANE_COLOR_POOL : laneColors
  return palette[index % palette.length]
}

/**
 * 各分段的最终配色:主进程/宿主取语义蓝、会话卡的子代理合计行取语义紫,
 * 其余成员按出现顺序取系列色——系列色不参与主泳道,主泳道也不占用系列色名额。
 * 生效色池由调用方显式传入(见渲染处的 laneColors),不用模块级可变状态,
 * 避免多个面板实例或并发渲染时一处取色被另一处覆盖。
 */
function groupColors(groups: readonly ShareGroup[], start = 0, laneColors: readonly string[] = DEFAULT_LANE_COLOR_POOL): { colors: string[]; next: number } {
  let next = start
  const colors = groups.map((group) => {
    if (group.primary === true) return LANE_COLOR_PRIMARY
    if (group.key === SUBAGENT_GROUP_KEY) return LANE_COLOR_SUBAGENT
    const color = seriesColor(next, laneColors)
    next += 1
    return color
  })
  return { colors, next }
}

/** 文本宽度估算(像素):中日韩字符按整宽计,其余按拉丁字宽计 */
function textWidthPx(text: string): number {
  let width = 0
  for (const char of text) {
    width += (char.codePointAt(0) ?? 0) > 0x2e7f ? PANEL_TEXT_CJK_WIDTH : PANEL_SHARE_LABEL_CHAR_WIDTH
  }
  return width
}

/** 表格单元格内容宽度(像素,含左右内边距) */
function cellWidth(text: string): number {
  return textWidthPx(text) + PANEL_CELL_PADDING_X * 2
}

/** 一组文本里最宽者与给定下限的较大值(用于列宽按内容自适应) */
function maxCellWidth(texts: readonly string[], minimum: number): number {
  let width = minimum
  for (const text of texts) width = Math.max(width, cellWidth(text))
  return width
}

/** 占比条段标签是否放得下:按字宽估算,文字宽加留白不超过所在段/格宽度 */
function labelFits(text: string, available: number, padding: number = PANEL_SHARE_LABEL_PADDING): boolean {
  return text.length > 0 && available >= textWidthPx(text) + padding
}

/** 从候选文字里取第一个放得下的(都不放得下则留空,由悬停提示兜底) */
function fitText(candidates: readonly string[], cellWidth: number, padding: number = PANEL_SHARE_LABEL_PADDING): string {
  for (const candidate of candidates) {
    if (labelFits(candidate, cellWidth, padding)) return candidate
  }
  return ''
}

/** 进程显示名(缺失时退化为 pid) */
function displayName(sample: ResourceSample): string {
  return sample.handle.name ?? String(sample.handle.pid)
}

/**
 * 未采样行:值全部归零,保留身份信息(名称/会话标识)以便识别是哪一行。
 * 这类行仍在留存期内(连续未采样未达阈值),归零后继续显示,而不是从列表消失。
 */
function zeroedGroup(group: ShareGroup): ShareGroup {
  return { ...group, cpuPercent: 0, memoryPercent: 0, memoryBytes: 0, count: 0 }
}

/**
 * 中段各成员的显示宽度权重(合计为 1)。
 * 判定与分配都按该维度全部成员进行,使 CPU 与内存两行口径一致:
 * 只有一个成员时允许它独占中段;多个成员时每个成员先取保底宽度,
 * 最大成员封顶到 `PANEL_SHARE_MAX_SINGLE_RATIO`,其余宽度按数值比例分取
 * (其余成员数值合计为 0 时等分),任何情况下中段都被铺满、零占用成员也有可见占位。
 */
function computeLaneWeights(values: readonly number[]): number[] {
  const count = values.length
  if (count === 0) return []
  // 只有一个成员:独占中段
  if (count === 1) return [1]
  const total = values.reduce((sum, value) => sum + value, 0)
  // 全部为零:等分占位(成员仍可见,数值由表格给出)
  if (total <= 0) return values.map(() => 1 / count)
  // 成员很多时保底自动收窄,保证「非最大者」的份额够分
  const floor = Math.min(PANEL_SHARE_MEMBER_MIN_RATIO, (1 - PANEL_SHARE_MAX_SINGLE_RATIO) / count)
  // 用归约代替 Math.max(...values):成员极多时展开传参会超出调用栈上限
  const largest = values.reduce((best, value, index) => (value > values[best] ? index : best), 0)
  const pool = 1 - count * floor
  const proportional = values.map((value) => floor + pool * (value / total))
  /*
   * 判据用「保底 + 比例」的实际宽度:份额刚低于 1/3 时加上保底仍会越过封顶,
   * 只看原始份额会让最大成员在 0.32 至 0.33 这段区间里超出上限
   */
  if (proportional[largest] <= PANEL_SHARE_MAX_SINGLE_RATIO) return proportional
  /*
   * 成员只有两三个时不做封顶:封顶后余量只能落到其余少数成员上,
   * 份额小的成员反而拿到更宽的段(例如 95% 与 5% 会变成 1/3 与 2/3),
   * 宽度与数值的次序被颠倒,比「一段偏宽」更容易读错
   */
  if (count <= 3) return proportional
  // 最大成员封顶:其余成员先取保底,剩余宽度按其数值比例分取(合计为 0 时等分)
  const restCount = count - 1
  const restTotal = total - values[largest]
  const restPool = 1 - PANEL_SHARE_MAX_SINGLE_RATIO - restCount * floor
  const capped = values.map((value, index) => {
    if (index === largest) return PANEL_SHARE_MAX_SINGLE_RATIO
    if (restTotal > 0) return floor + restPool * (value / restTotal)
    return floor + restPool / restCount
  })
  /*
   * 封顶后仍要保证宽度随数值单调:其余成员里若有人的份额被余量推到超过最大成员,
   * 说明这个维度的成员分布不适合封顶,退回按比例分配
   */
  const maxRest = capped.reduce((best, value, index) => (index === largest ? best : value > best ? value : best), 0)
  return maxRest > PANEL_SHARE_MAX_SINGLE_RATIO ? proportional : capped
}

/**
 * 进程维度分组:每个进程一组,保持采集顺序(进程树在前);dsh 主进程标记为主泳道。
 * `subagentNote` 给定时,归属为子代理的进程行附该标注(本会话卡用,便于在一串进程里认出子代理)。
 */
function groupByProcess(
  processes: readonly ResourceSample[],
  rootPid: number,
  cpuFactor: number,
  subagentNote?: string,
): ShareGroup[] {
  return processes.map((sample) => {
    const subagent = sample.owner?.subagent === true
    return {
      key: String(sample.handle.pid),
      label: displayName(sample),
      ...(subagent && subagentNote !== undefined ? { note: subagentNote } : {}),
      // 行留存按进程名称记账:同名进程重启(pid 变化)后仍接着原行的计数。
      // 去掉 .exe 后缀:CIM 给 node.exe 而降级链给 node,不归一会在降级轮出现同名双行
      stickyKey: displayName(sample).replace(/\.exe$/i, ''),
      ...(subagent ? { subagent: true } : {}),
      ...(sample.handle.pid === rootPid ? { primary: true } : {}),
      // 采集值为整机口径,按展示口径换算(单核口径下超过 100% 属正常)
      cpuPercent: scaleCpuPercent(sample.cpuPercent, cpuFactor),
      memoryPercent: sample.memoryPercent,
      memoryBytes: sample.memoryBytes,
      count: 1,
    }
  })
}

/** 会话维度分组的选项 */
interface SessionGroupOptions {
  /**
   * 是否把归属为子代理的会话并成一行「子代理」合计(会话维度卡用)。
   * 子代理卡不合并:那里的每一行本来就都是子代理,合并会把整卡压成一行。
   */
  mergeSubagents?: boolean
  /**
   * 归属为当前会话派生(本会话自身或其子代理会话)时的行标注;
   * 返回空值时该行不属于当前会话。子代理卡据此把本会话派生的子代理排前并标注。
   */
  ownNote?: (owner: ProcessOwner) => string | undefined
}

/**
 * 会话维度分组:按会话归并成员进程;
 * 宿主进程与无归属进程各成一组并置于末尾(宿主承载全部会话,不并入任何一个会话)。
 *
 * `mergeSubagents` 为真时,归属为子代理的会话**并成一行「子代理」合计**
 * (会话维度卡与子代理维度卡的分工:前者给各会话的总体开销,后者逐个展示子代理;
 * 若会话卡也逐行列出子代理,它就退化成子代理卡的超集,两卡信息重复)。
 * 子代理卡自己调用时不合并:那里的每一行本来就都是子代理,合并会把整卡压成一行。
 */
function groupBySession(
  processes: readonly ResourceSample[],
  rootPid: number,
  t: PanelTranslate,
  cpuFactor: number,
  options: SessionGroupOptions = {},
): ShareGroup[] {
  const { mergeSubagents = false, ownNote } = options
  const groups = new Map<string, ShareGroup>()
  let host: ShareGroup | undefined
  let unattributed: ShareGroup | undefined
  let subagents: ShareGroup | undefined
  const merge = (group: ShareGroup, sample: ResourceSample): void => {
    group.cpuPercent += scaleCpuPercent(sample.cpuPercent, cpuFactor)
    group.memoryPercent += sample.memoryPercent
    group.memoryBytes += sample.memoryBytes
    group.count += 1
  }
  for (const sample of processes) {
    if (sample.handle.pid === rootPid) {
      host ??= { key: HOST_GROUP_KEY, label: t('session.host'), primary: true, cpuPercent: 0, memoryPercent: 0, memoryBytes: 0, count: 0 }
      merge(host, sample)
      continue
    }
    const owner = sample.owner
    if (owner === undefined) {
      unattributed ??= { key: UNATTRIBUTED_GROUP_KEY, label: t('session.unattributed'), cpuPercent: 0, memoryPercent: 0, memoryBytes: 0, count: 0 }
      merge(unattributed, sample)
      continue
    }
    if (mergeSubagents && owner.subagent === true) {
      subagents ??= { key: SUBAGENT_GROUP_KEY, label: t('session.subagent'), cpuPercent: 0, memoryPercent: 0, memoryBytes: 0, count: 0 }
      merge(subagents, sample)
      continue
    }
    let group = groups.get(owner.sessionId)
    if (group === undefined) {
      // 归属为当前会话派生的会话行附标注(own 同时作为子代理卡的排前判据)
      const note = ownNote?.(owner)
      group = {
        key: owner.sessionId,
        label: owner.label ?? owner.sessionId,
        ...(note === undefined ? {} : { note, own: true }),
        cpuPercent: 0,
        memoryPercent: 0,
        memoryBytes: 0,
        count: 0,
      }
      groups.set(owner.sessionId, group)
    }
    merge(group, sample)
  }
  /**
   * 顺序即展示顺序(中段泳道从左到右、表格自上而下):
   * 宿主组固定在最前(占中段左端),其后是各会话(向右依次排布),
   * 再后是子代理合计行(汇总性质,不与会话混排),无归属组置于最后。
   */
  return [
    ...(host === undefined ? [] : [host]),
    ...groups.values(),
    ...(subagents === undefined ? [] : [subagents]),
    ...(unattributed === undefined ? [] : [unattributed]),
  ]
}

/** 面板内联样式(组件私有,类名前缀 sm- 避免与宿主冲突) */
const panelCss = `
/* 面板独立配色(蓝白色调为主):取值全部在本插件内定义,不继承宿主主题 token;
   深色取值挂在宿主深色主题属性下,使面板在两套宿主主题下都保持可读 */
.sm-root {
  --sm-card: #ffffff; --sm-card-head: #e4eefc; --sm-track: #cfdff5;
  --sm-border: #cdddf2; --sm-border-strong: #a9c3e6;
  --sm-text-primary: #12233d; --sm-text-secondary: #45597a; --sm-text-tertiary: #5b6b86;
  --sm-active: #2470d824;
  --sm-ok: #0f7a36; --sm-warn: #9c5c08; --sm-warn-surface: #fff5e3; --sm-error: #d92d20;
  --sm-idle: #dce8f9; --sm-empty: #12233d2e;
}
body[data-ds-dark-theme] .sm-root {
  --sm-card: #16223a; --sm-card-head: #2a3a58; --sm-track: #3d5178;
  --sm-border: #33456a; --sm-border-strong: #5a7099;
  --sm-text-primary: #e9effb; --sm-text-secondary: #b5c3dc; --sm-text-tertiary: #8595b1;
  --sm-active: #5b9bff33;
  --sm-ok: #3ecf72; --sm-warn: #e0a63c; --sm-warn-surface: #2a2314; --sm-error: #ff6b6b;
  --sm-idle: #2a3a58; --sm-empty: #e9effb2e;
}
/* 维度卡容器:可用宽度容得下两列时并排,否则纵向堆叠(纯 CSS 栅格,无需测量宽度) */
.sm-cards { display: grid; gap: ${PANEL_STACK_GAP}px; align-items: start; }
/* 维度卡头部:浅灰底把标题行与卡片正文分开;整行可点折叠,悬停在同一底色上叠一层交互底色 */
.sm-card-head { display: flex; align-items: center; gap: 8px; width: 100%; padding: 6px 10px; border: 0; background: ${PANEL_CARD_HEAD_COLOR}; color: inherit; font: inherit; text-align: left; cursor: pointer; }
.sm-card-head:hover { background: linear-gradient(${PANEL_ACTIVE_COLOR}, ${PANEL_ACTIVE_COLOR}), ${PANEL_CARD_HEAD_COLOR}; }
/* 面板根是纵向 flex 滚动容器:子块一律不参与压缩。
   卡片带 overflow:hidden,其 flex 自动最小尺寸按规范为 0,不锁死会被压扁并裁掉表格内容 */
.sm-column > * { flex: none; }
.sm-column { min-width: 0; }
/* 仅读屏可见的文本(状态播报等):视觉上不占位,但仍进入无障碍树 */
.sm-sr-only { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; border: 0; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
`

/**
 * 内容列:宿主视图区与滚动容器均无内边距(0.2.0-rc.2 发布包核对,与 0.1.7-rc.2、0.1.5-rc.1 一致;0.2.2-rc.5 与 0.3.0-rc.1 的槽契约已复核一致,容器样式未逐项复测),
 * 间距与滚动兜底须由组件自带。
 * 宽度取 tab 区域可用宽度(仅超宽屏按 PANEL_MAX_WIDTH 收窄),不再对齐宿主对话列宽,
 * 否则在宽 tab 区域内会留下大片左右空白。
 * flex/minHeight/overflow 使宿主 composer-overlay 模式(视图区定高且 overflow:hidden)
 * 下面板自身成为滚动容器,长列表不会被裁掉。
 * minWidth 置 0 使面板随宿主宽度手柄(`wSkVaW_widthHandle`)拖动而收缩:flex 项的 min-width
 * 默认 auto,不置 0 会被表格等宽内容的 min-content 宽度钉住而横向溢出。
 */
const columnStyle: CSSProperties = {
  width: '100%',
  maxWidth: PANEL_MAX_WIDTH,
  margin: '0 auto',
  display: 'flex',
  flexDirection: 'column',
  flex: '0 1 auto',
  /**
   * 允许收缩到内容最小宽度以下:宿主视图区是 flex 容器,flex 项的 `min-width` 默认 `auto`,
   * 不加这一条时面板会被表格等宽内容的 min-content 宽度钉住 —— 拖动宿主宽度手柄把对话区域
   * 调窄时面板不跟随,而是横向溢出;置 0 后由列宽分配与实测宽度接手自适应。
   */
  minWidth: 0,
  minHeight: 0,
  overflowY: 'auto',
  gap: PANEL_STACK_GAP,
  boxSizing: 'border-box',
  padding: `${PANEL_TOP_PADDING}px ${PANEL_COLUMN_GUTTER}px ${PANEL_BOTTOM_PADDING}px`,
  color: PANEL_TEXT_PRIMARY_COLOR,
  // 面板容器不铺底色:最外层透明,由宿主页面底色承托(卡片自带底色保证可读性)
  background: 'transparent',
  textAlign: 'left',
  ...PANEL_TYPOGRAPHY.base,
}

/** 卡片容器:与原版卡片一致(圆角、描边、面色、内边距) */
const cardStyle: CSSProperties = {
  boxSizing: 'border-box',
  minWidth: 0,
  border: `1px solid ${PANEL_BORDER_COLOR}`,
  borderRadius: 12,
  background: PANEL_CARD_COLOR,
  overflow: 'hidden',
}

/** 卡片头部:维度标题 + 右侧计数与合计 */
const cardHeadStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
  padding: '6px 10px',
  borderBottom: `1px solid ${PANEL_BORDER_COLOR}`,
}

/** 卡片头部右侧元信息(计数与合计;压在标题行底色上,故取次档文字色) */
const cardMetaStyle: CSSProperties = {
  color: PANEL_TEXT_SECONDARY_COLOR,
  fontVariantNumeric: 'tabular-nums',
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  ...PANEL_TYPOGRAPHY.caption,
}

/** 表格数据单元格(守则:表格默认水平居中;显式盒模型防宿主继承) */
const cellStyle: CSSProperties = {
  boxSizing: 'border-box',
  padding: `3px ${PANEL_CELL_PADDING_X}px`,
  textAlign: 'center',
  fontFamily: 'inherit',
  ...PANEL_TYPOGRAPHY.base,
}

/** 表头单元格 */
const headCellStyle: CSSProperties = {
  ...cellStyle,
  ...PANEL_TYPOGRAPHY.baseStrong,
  color: PANEL_TEXT_TERTIARY_COLOR,
  borderBottom: `1px solid ${PANEL_BORDER_STRONG_COLOR}`,
}

/** 操作列单元格(表尾固定宽列:只放一个移除按钮,列宽恒定,不参与自动分配) */
const actionCellStyle: CSSProperties = { ...cellStyle, padding: `3px 0` }

/** 数据单元格 */
const dataCellStyle: CSSProperties = {
  ...cellStyle,
  color: PANEL_TEXT_PRIMARY_COLOR,
  // 表格被压到极窄时数值列仍可能低于内容宽,统一省略而不画进相邻列
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
}

/** 占比条段标签单元格(居中、等宽数字、放不下时整格留空) */
const shareLabelStyle: CSSProperties = {
  minWidth: 0,
  overflow: 'hidden',
  whiteSpace: 'nowrap',
  textAlign: 'center',
  color: PANEL_TEXT_TERTIARY_COLOR,
  fontVariantNumeric: 'tabular-nums',
  ...PANEL_TYPOGRAPHY.caption,
}

/** 泳道单元格:名称在其中居中,超出即裁切(自身不带内外边距与行高,避免影响泳道高度) */
const laneCellStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  minWidth: 0,
  overflow: 'hidden',
  padding: 0,
  margin: 0,
  lineHeight: 0,
}

/**
 * 泳道内名称。
 * 名称直接压在分段底色上(不加底色块),文字色由分段底色的相对亮度在黑与白之间取对比度更高者;
 * 静态色 token 在明暗主题下取同一套取值,故按回退十六进制值判定即可。
 */
const nameTextStyle: CSSProperties = {
  maxWidth: '100%',
  padding: 0,
  margin: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  ...PANEL_TYPOGRAPHY.caption,
  // 行高压到 1:文字框只占字号高度,不把宿主说明字号的 18px 行高带进泳道
  lineHeight: 1,
}

/**
 * 从颜色 token 的回退十六进制值推出可读文字色。
 * 取色策略按「优先白色、次选黑色」:白色相对分段底色的对比度不低于阈值即用白字,
 * 只有浅色底(白色读不清)才退回黑字。
 */
function contrastTextColor(token: string): string {
  const match = /#([0-9a-f]{6})/i.exec(token)
  if (match === null) return PANEL_TEXT_PRIMARY_COLOR
  const value = Number.parseInt(match[1], 16)
  const channel = (shift: number): number => {
    const raw = ((value >> shift) & 0xff) / 255
    return raw <= 0.03928 ? raw / 12.92 : ((raw + 0.055) / 1.055) ** 2.4
  }
  const luminance = 0.2126 * channel(16) + 0.7152 * channel(8) + 0.0722 * channel(0)
  const whiteContrast = 1.05 / (luminance + 0.05)
  // 黑字回退取纯黑:阈值 4.5 下白色已覆盖 L 不大于 0.1833 的底色,纯黑覆盖 L 不小于 0.175 的底色,
  // 两段并集覆盖全部底色;若回退用 #111111(亮度 0.0056),中明度底上白与黑都达不到 4.5(如 #3d7ea6 黑字仅 4.26)
  return whiteContrast >= PANEL_SHARE_NAME_MIN_CONTRAST ? '#ffffff' : '#000000'
}

/** 配置子页:设置行(标签在左、控件在右,行间以宿主分隔线分栏) */
const settingsRowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 12,
  minHeight: 36,
  padding: '4px 0',
  borderBottom: `1px solid ${PANEL_BORDER_COLOR}`,
}

/** 配置子页:设置行的标签 */
const settingsLabelStyle: CSSProperties = {
  color: PANEL_TEXT_PRIMARY_COLOR,
  minWidth: 0,
  ...PANEL_TYPOGRAPHY.base,
}

/** 可折叠卡片的稳定标识(把折叠状态写进本地偏好时作键) */
const PANEL_CARD_IDS = ['current', 'process', 'conversation', 'subagent'] as const

/** 可折叠卡片标识 */
type PanelCardId = (typeof PANEL_CARD_IDS)[number]

/** 各卡折叠状态(true 为已折叠;缺失表示默认展开) */
type PanelCollapsed = Partial<Record<PanelCardId, boolean>>

/** 可隐藏列标识 → 文案键(设置子页逐列开关与表头共用同一术语) */
const COLUMN_LABEL_KEYS: Record<PanelTableColumn, PanelTextKey> = {
  pid: 'config.columnPid',
  parent: 'config.columnParent',
  session: 'config.columnSession',
  memoryPercent: 'config.columnMemoryPercent',
}

/** 面板本地偏好(未记录项为 null,沿用插件配置) */
interface StoredPreferences {
  /** 泳道内名称开关 */
  laneNames: boolean | null
  /** 面板视图列数 */
  columns: PanelColumns | null
  /** 各区域卡的折叠状态(缺失表示默认展开) */
  collapsed: PanelCollapsed | null
  /** CPU 展示口径(整机或单核) */
  cpuScope: CpuScope | null
  /** 明细表排序方式 */
  tableSort: TableSort | null
  /** 明细表隐藏的可选列(空集表示全部显示) */
  hiddenColumns: PanelTableColumn[] | null
  /** 行留存轮数(浏览器端覆盖插件配置;缺失表示沿用插件配置) */
  retainRounds: number | null
  /** 泳道预备颜色池(本地改动覆盖插件配置;null 表示未改过) */
  laneColorPool: string[] | null
  /** 泳道颜色取色方案(本地改动覆盖插件配置) */
  laneColorStrategy: LaneColorStrategy | null
  /** 取间色新增时的候选起点(仅自动取间色方案有意义) */
  laneColorCursor: number | null
}

/**
 * 归一化行留存轮数:非有限值视为未设置,越界收敛到 `MIN_RETAIN_ROUNDS` 至 `MAX_RETAIN_ROUNDS`
 * (与插件配置的 schema 上下限一致,避免本地偏好写入非法值)。
 */
function normalizeRetainRounds(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  return Math.min(MAX_RETAIN_ROUNDS, Math.max(MIN_RETAIN_ROUNDS, Math.round(value)))
}

/** 归一化隐藏列:只接受已知列标识,去重后为空则视为全部显示 */
function normalizeHiddenColumns(value: unknown): PanelTableColumn[] | null {
  if (!Array.isArray(value)) return null
  const result: PanelTableColumn[] = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const column = PANEL_TABLE_OPTIONAL_COLUMNS.find((known) => known === item)
    if (column !== undefined && !result.includes(column)) result.push(column)
  }
  return result.length > 0 ? result : null
}

/** 归一化折叠状态:只接受已知卡片标识的布尔值,其余丢弃 */
function normalizeCollapsed(value: unknown): PanelCollapsed | null {
  if (typeof value !== 'object' || value === null) return null
  const source = value as Record<string, unknown>
  const result: PanelCollapsed = {}
  for (const id of PANEL_CARD_IDS) {
    if (typeof source[id] === 'boolean') result[id] = source[id]
  }
  return Object.keys(result).length > 0 ? result : null
}

/** 读取浏览器端记住的偏好(不可用或未记录时各项为 null) */
function readStoredPreferences(): StoredPreferences {
  const empty: StoredPreferences = { laneNames: null, columns: null, collapsed: null, cpuScope: null, tableSort: null, hiddenColumns: null, retainRounds: null, laneColorPool: null, laneColorStrategy: null, laneColorCursor: null }
  try {
    if (typeof localStorage === 'undefined') return empty
    const raw = localStorage.getItem(PANEL_STORAGE_KEY)
    if (raw === null) return empty
    const parsed = JSON.parse(raw) as {
      laneNames?: unknown
      columns?: unknown
      collapsed?: unknown
      cpuScope?: unknown
      tableSort?: unknown
      hiddenColumns?: unknown
      retainRounds?: unknown
      laneColorPool?: unknown
      laneColorStrategy?: unknown
      laneColorCursor?: unknown
    }
    return {
      laneNames: typeof parsed.laneNames === 'boolean' ? parsed.laneNames : null,
      columns: parsed.columns === 1 || parsed.columns === 2 ? parsed.columns : null,
      collapsed: normalizeCollapsed(parsed.collapsed),
      cpuScope: normalizeCpuScope(parsed.cpuScope),
      tableSort: parsed.tableSort === undefined || parsed.tableSort === null ? null : normalizeTableSort(parsed.tableSort),
      hiddenColumns: normalizeHiddenColumns(parsed.hiddenColumns),
      retainRounds: normalizeRetainRounds(parsed.retainRounds),
      laneColorPool: Array.isArray(parsed.laneColorPool) ? normalizeLaneColorPool(parsed.laneColorPool, DEFAULT_LANE_COLOR_POOL, MIN_LANE_COLOR_POOL_SIZE) : null,
      laneColorStrategy: parsed.laneColorStrategy === undefined ? null : normalizeLaneColorStrategy(parsed.laneColorStrategy, DEFAULT_LANE_COLOR_STRATEGY),
      laneColorCursor: typeof parsed.laneColorCursor === 'number' && Number.isFinite(parsed.laneColorCursor) ? Math.max(0, Math.floor(parsed.laneColorCursor)) : null,
    }
  } catch {
    return empty
  }
}

/** 记录浏览器端偏好(不可用时静默:配置仍在本页生效) */
function writeStoredPreferences(patch: Partial<StoredPreferences>): void {
  try {
    if (typeof localStorage === 'undefined') return
    const raw = localStorage.getItem(PANEL_STORAGE_KEY)
    let current: Record<string, unknown> = {}
    if (raw !== null) {
      try {
        const parsed: unknown = JSON.parse(raw)
        current = typeof parsed === 'object' && parsed !== null ? parsed as Record<string, unknown> : {}
      } catch {
        /*
         * 键内容已损坏(外部工具写坏或写入中途被打断):按空偏好重写。
         * 若在这里直接抛出,此后每次写入都会落到外层 catch,面板设置
         * (折叠,列开关,留存轮数,色池与取间色新增)变成永久静默失效
         */
        current = {}
      }
    }
    localStorage.setItem(PANEL_STORAGE_KEY, JSON.stringify({ ...current, ...patch }))
  } catch {
    // 无存储权限时忽略
  }
}

/** 名称前配色标识块(与占比条分段同色,充当图例);纯装饰,对读屏隐藏 */
function Swatch(props: { color: string }): ReactNode {
  return (
    <span
      aria-hidden="true"
      style={{
        width: PANEL_SWATCH_SIZE,
        height: PANEL_SWATCH_SIZE,
        flex: 'none',
        borderRadius: 3,
        background: props.color,
      }}
    />
  )
}

/** 状态徽章:官方状态点 + 语义色文本 */
function StatusBadge(props: { tone: 'ok' | 'warn' | 'error'; label: string }): ReactNode {
  const state = props.tone === 'ok' ? 'done' : props.tone === 'warn' ? 'warning' : 'error'
  const color = props.tone === 'ok'
    ? PANEL_STATE_OK_COLOR
    : props.tone === 'warn'
      ? PANEL_STATE_WARN_COLOR
      : PANEL_STATE_ERROR_COLOR
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        color,
        fontWeight: 500,
        whiteSpace: 'nowrap',
        ...PANEL_TYPOGRAPHY.caption,
      }}
    >
      <StateDot state={state} size={8} />
      {props.label}
    </span>
  )
}

/**
 * 资源占比条(单行):三段固定宽度泳道。
 * 左端「其他应用」为与 dsh 无关的系统进程合计,中段为 dsh 及其子进程(按成员相对占比分段),
 * 右端「空闲」为整机未被占用部分;三段宽度都不随真实占用变化,占用数值由段标签给出。
 * 开启「泳道内名称」时,各段内部居中显示对应名称(进程名/会话名;两端显示泳道名),
 * 放不下则留空并只保留悬停提示。
 */
function ShareTrack(props: {
  groups: readonly ShareGroup[]
  /** 成员配色(与明细表同源;缺省时按本组从头取色) */
  colors?: readonly string[]
  pick: (group: ShareGroup) => number
  /** 段文字候选(缺省用整机百分比;内存泳道给「具体数值 · 百分比」等逐级退化的候选) */
  texts?: ShareTexts
  others: number
  idle: number
  width: number
  label: string
  names: boolean
  t: PanelTranslate
}): ReactNode {
  const values = props.groups.map((group) => props.pick(group))
  const weights = computeLaneWeights(values)
  const colors = props.colors ?? groupColors(props.groups, 0, DEFAULT_LANE_COLOR_POOL).colors
  const dshTotal = values.reduce((sum, value) => sum + value, 0)
  const othersText = formatPercent(props.others)
  const idleText = formatPercent(props.idle)
  const othersCandidates = props.texts?.others ?? [othersText]
  const idleCandidates = props.texts?.idle ?? [idleText]
  const othersName = props.t('chart.others')
  const idleName = props.t('chart.idle')
  const laneWidth = (ratio: number): number => props.width * ratio
  const othersFlex = `0 0 ${PANEL_SHARE_OTHERS_RATIO * 100}%`
  const dshFlex = `0 0 ${PANEL_SHARE_DSH_RATIO * 100}%`
  const idleFlex = `0 0 ${PANEL_SHARE_IDLE_RATIO * 100}%`
  const named = (text: string, cellWidth: number, color: string): ReactNode =>
    props.names && labelFits(text, cellWidth, PANEL_SHARE_NAME_PADDING)
      ? <span style={{ ...nameTextStyle, color }}>{text}</span>
      : null
  /** 段文字候选:内存泳道给「具体数值 · 百分比」并逐级退化,其余给整机百分比 */
  const segmentCandidates = (group: ShareGroup, value: number): readonly string[] =>
    props.texts?.member?.(group) ?? [formatPercent(value)]
  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: '1 1 auto', minWidth: 0 }}>
      <div
        role="img"
        // 读屏口径:先给合计,再逐段给出成员名与数值(段内文字只是视觉标注,放不下会被省略)
        aria-label={[
          `${props.t('chart.total')} ${props.label}`,
          `${othersName} ${othersText}`,
          ...props.groups.map((group) => {
            const value = props.pick(group)
            return `${group.label} ${segmentCandidates(group, value)[0] ?? formatPercent(value)}`
          }),
          `${props.t('chart.dsh')} ${formatPercent(dshTotal)}`,
          `${idleName} ${idleText}`,
        ].join(', ')}
        style={{
          display: 'flex',
          height: props.names ? PANEL_SHARE_BAR_HEIGHT_NAMED : PANEL_SHARE_BAR_HEIGHT,
          boxSizing: 'border-box',
          border: `${PANEL_SHARE_BAR_BORDER_WIDTH}px solid ${PANEL_SHARE_BAR_BORDER_COLOR}`,
          borderRadius: 999,
          background: PANEL_SHARE_TRACK_COLOR,
          overflow: 'hidden',
          // 泳道内文本只作视觉标注:禁止选中复制,避免误复制进程名/会话名或拖出选区高亮
          userSelect: 'none',
        }}
      >
        {/* 左端泳道:与 dsh 无关的系统进程合计 */}
        <div title={`${othersName} ${othersCandidates[0]}`} style={{ flex: othersFlex, background: LANE_COLOR_OTHERS, ...laneCellStyle }}>
          {named(othersName, laneWidth(PANEL_SHARE_OTHERS_RATIO), contrastTextColor(LANE_COLOR_OTHERS))}
        </div>
        {/* 中段泳道:dsh 及其子进程,按成员显示权重分段(最大者封顶 1/3,零占用成员保底占位);
            无成员时铺灰暗占位并给兜底悬停提示,避免中段露出空白 */}
        <div
          title={props.groups.length === 0 ? props.t('chart.noMembers') : undefined}
          style={{
            display: 'flex',
            flex: dshFlex,
            minWidth: 0,
            ...(props.groups.length === 0 ? { background: LANE_COLOR_EMPTY } : {}),
          }}
        >
          {props.groups.map((group, index) => {
            if (weights[index] <= 0) return null
            return (
              <div
                key={group.key}
                title={`${group.label} ${segmentCandidates(group, values[index])[0]}`}
                style={{ flexGrow: weights[index], flexBasis: 0, background: colors[index], ...laneCellStyle }}
              >
                {named(group.label, laneWidth(PANEL_SHARE_DSH_RATIO) * weights[index], contrastTextColor(colors[index]))}
              </div>
            )
          })}
        </div>
        {/* 右端泳道:整机未被占用的资源(淡灰底色,不用纯白) */}
        <div title={`${idleName} ${idleCandidates[0]}`} style={{ flex: idleFlex, background: LANE_COLOR_IDLE, ...laneCellStyle }}>
          {named(idleName, laneWidth(PANEL_SHARE_IDLE_RATIO), PANEL_TEXT_SECONDARY_COLOR)}
        </div>
      </div>
      {/* 段标签行:与三段同构,取第一个放得下的候选文字(内存行会给「数值 · 百分比」);
          对读屏隐藏 —— 数值已并入上方占比条的 aria-label,重复播报同一批数字没有意义 */}
      <div aria-hidden="true" style={{ display: 'flex', width: '100%', height: 18 }}>
        <div style={{ flex: othersFlex, ...shareLabelStyle }}>
          {fitText(othersCandidates, laneWidth(PANEL_SHARE_OTHERS_RATIO))}
        </div>
        <div style={{ display: 'flex', flex: dshFlex, minWidth: 0 }}>
          {props.groups.map((group, index) => {
            const value = values[index]
            // 零占用成员不静默隐藏:CPU 为整机口径,1 秒窗口内常为 0.00%,按零值隐藏会让整行空白;
            // 是否显示只由「放得下」决定(放不下靠悬停提示)
            const candidates = segmentCandidates(group, value)
            const segmentWidth = laneWidth(PANEL_SHARE_DSH_RATIO) * weights[index]
            return (
              <div key={group.key} style={{ flexGrow: weights[index], flexBasis: 0, ...shareLabelStyle }}>
                {fitText(candidates, segmentWidth)}
              </div>
            )
          })}
        </div>
        <div style={{ flex: idleFlex, ...shareLabelStyle }}>
          {fitText(idleCandidates, laneWidth(PANEL_SHARE_IDLE_RATIO))}
        </div>
      </div>
    </div>
  )
}

/** 一行资源占比:指标名 + 三段占比条 */
function ShareRow(props: {
  label: string
  groups: readonly ShareGroup[]
  colors?: readonly string[]
  pick: (group: ShareGroup) => number
  texts?: ShareTexts
  others: number
  idle: number
  width: number
  names: boolean
  t: PanelTranslate
}): ReactNode {
  return (
    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, minWidth: 0 }}>
      <span style={{ width: PANEL_CHART_LABEL_WIDTH, flex: 'none', color: PANEL_TEXT_SECONDARY_COLOR, ...PANEL_TYPOGRAPHY.caption }}>
        {props.label}
      </span>
      <ShareTrack
        groups={props.groups}
        {...(props.colors === undefined ? {} : { colors: props.colors })}
        pick={props.pick}
        {...(props.texts === undefined ? {} : { texts: props.texts })}
        others={props.others}
        idle={props.idle}
        width={props.width}
        label={props.label}
        names={props.names}
        t={props.t}
      />
    </div>
  )
}

/** 占比条图例:三段泳道的含义(中段用系列色渐变表示按成员分段) */
function ShareLegend(props: { t: PanelTranslate; colors: readonly string[] }): ReactNode {
  const items: { key: string; color: string; label: string }[] = [
    { key: 'others', color: LANE_COLOR_OTHERS, label: props.t('chart.others') },
    {
      key: 'dsh',
      color: `linear-gradient(90deg, ${LANE_COLOR_PRIMARY} 0 34%, ${seriesColor(0, props.colors)} 34% 67%, ${seriesColor(1, props.colors)} 67% 100%)`,
      label: props.t('chart.dsh'),
    },
    { key: 'idle', color: LANE_COLOR_IDLE, label: props.t('chart.idle') },
  ]
  return (
    <div
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        gap: '2px 12px',
        color: PANEL_TEXT_TERTIARY_COLOR,
        ...PANEL_TYPOGRAPHY.caption,
      }}
    >
      {items.map((item) => (
        <span key={item.key} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <span
            aria-hidden="true"
            style={{
              width: PANEL_SWATCH_SIZE,
              height: PANEL_SWATCH_SIZE,
              flex: 'none',
              borderRadius: 3,
              background: item.color,
            }}
          />
          {item.label}
        </span>
      ))}
    </div>
  )
}

/**
 * 维度卡片:标题 + 计数与合计 + 图例 + CPU/内存两条三段占比条 + 该维度的明细表。
 * 条宽按卡片实测宽度推导(指标名列与间隙之外的剩余宽度)。
 */
function DimensionCard(props: {
  title: string
  countText: string
  groups: readonly ShareGroup[]
  /** 成员配色(由上层按四卡串行分配,与明细表同源) */
  colors?: readonly string[]
  machine: MachineShare
  names: boolean
  t: PanelTranslate
  columns: readonly PanelColumn[]
  row: (group: ShareGroup, index: number, sampled: boolean) => ReactNode
  /** 每行本轮是否采样到(与 `groups` 同序;缺省视为全部采样到) */
  sampled?: readonly boolean[]
  /**
   * 头部第二行元信息(如本会话卡的「其中子代理」合计);
   * 单列出来而不并进第一行,避免窄卡片下把计数与合计挤成省略号。
   */
  extraMeta?: string
  emptyText: string
  ariaLabel: string
  /** 卡片内容(泳道图 + 明细表)是否展开:由上层持有,便于把折叠状态写进本地偏好 */
  open: boolean
  /** 切换展开与折叠 */
  onToggle: () => void
}): ReactNode {
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const [width, setWidth] = useState(PANEL_SHARE_BAR_FALLBACK_WIDTH)
  const [tableWidth, setTableWidth] = useState(0)

  useEffect(() => {
    const element = bodyRef.current
    if (element === null || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      // 行内两段:指标名列 + 占比条,一处 gap 10px;
      // clientWidth 含卡片正文左右内边距,须扣掉左右各一份,否则段标签的「放得下」估算偏乐观
      const next = element.clientWidth - PANEL_CARD_BODY_PADDING_X * 2 - PANEL_CHART_LABEL_WIDTH - 10
      if (next > 0) setWidth(next)
      /*
       * 表格可用宽度取卡片内容宽,不能取表格自身的 clientWidth:
       * table-layout:fixed 下表格的 used width 是 max(100%, 各列宽之和),
       * 内容比卡片宽时读回的就是溢出后的宽度,反馈给列宽分配后压缩分支永不命中,
       * 右侧列(先被裁的是操作列与内存占比)会被卡片 overflow:hidden 裁掉且不再自愈
       */
      // 表格是卡片正文的兄弟节点, 不承担正文的左右内边距: 可用宽度就是卡片内容宽本身
      if (element.clientWidth > 0) setTableWidth(element.clientWidth)
    })
    observer.observe(element)
    return () => observer.disconnect()
    /*
     * 展开时才测量:折叠期间泳道与表格不在 DOM 中,重新展开需重新挂观察器;
     * 表格在无成员时不渲染,且它是被观察的 body 的兄弟节点,空态转为有成员时
     * body 尺寸不变,观察器不会回调,故依赖里一并盯住空态
     */
  }, [props.open, props.groups.length === 0])

  const cpuTotal = props.groups.reduce((sum, group) => sum + group.cpuPercent, 0)
  const memoryTotal = props.groups.reduce((sum, group) => sum + group.memoryPercent, 0)
  /**
   * 空闲内存绝对值:由采集器给出的空闲百分比按整机总量回推。
   * 采集器已按「系统空闲内存」推导该百分比(进程工作集含共享内存,不能用求和反推),
   * 此处只做换算,保证绝对值与百分比严格一致。
   */
  const idleMemoryBytes = Math.round(props.machine.totalMemoryBytes * (props.machine.idleMemory / 100))
  /** 列宽:先按内容挤满,再把富余按各列内容比例分配(固定宽列不参与分配) */
  const columnWidths = layoutColumnWidths(props.columns, tableWidth)
  /** 折叠开关的提示文案(展开时提示可收起,收起时提示可展开) */
  const toggleLabel = props.open ? props.t('table.collapse') : props.t('table.expand')

  return (
    <div style={cardStyle}>
      {/* 头部整行是折叠开关:标题即入口,左侧用宿主 chevron 图标指示展开状态;
          第二行(如「其中子代理」合计)只在给定时出现,仍属头部整行开关的点击范围 */}
      <button
        type="button"
        className="sm-card-head"
        style={props.extraMeta === undefined ? undefined : { flexDirection: 'column', alignItems: 'stretch', gap: 2 }}
        aria-expanded={props.open}
        title={toggleLabel}
        onClick={props.onToggle}
      >
        <span style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%', minWidth: 0 }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', flex: 'none', color: PANEL_TEXT_SECONDARY_COLOR }}>
            {props.open ? <IconChevronDownOutlineRegular /> : <IconChevronRightOutlineRegular />}
          </span>
          <span style={{ color: PANEL_TEXT_SECONDARY_COLOR, flex: 'none', ...PANEL_TYPOGRAPHY.baseStrong }}>{props.title}</span>
          <span style={cardMetaStyle}>
            {props.countText}
            {' · '}
            {props.t('chart.headerTotal', { metric: props.t('table.column.cpu'), value: formatPercent(cpuTotal) })}
            {' · '}
            {props.t('chart.headerTotal', { metric: props.t('table.column.memory'), value: formatPercent(memoryTotal) })}
          </span>
        </span>
        {props.extraMeta === undefined ? null : (
          <span style={{ ...cardMetaStyle, paddingLeft: 20 }}>{props.extraMeta}</span>
        )}
      </button>
      {!props.open ? null : (
        <>
          <div ref={bodyRef} style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: `8px ${PANEL_CARD_BODY_PADDING_X}px` }}>
            <ShareLegend t={props.t} colors={props.colors ?? DEFAULT_LANE_COLOR_POOL} />
        <ShareRow
          label={props.t('table.column.cpu')}
          groups={props.groups}
          {...(props.colors === undefined ? {} : { colors: props.colors })}
          pick={(group) => group.cpuPercent}
          others={props.machine.othersCpu}
          idle={props.machine.idleCpu}
          width={width}
          names={props.names}
          t={props.t}
        />
        <ShareRow
          label={props.t('table.column.memory')}
          groups={props.groups}
          {...(props.colors === undefined ? {} : { colors: props.colors })}
          pick={(group) => group.memoryPercent}
          texts={{
            // 依次尝试:数值 · 百分比 → 仅数值 → 仅百分比(放不下就退化,悬停恒给最全的一条)
            member: (group) => [
              `${formatBytes(group.memoryBytes)} · ${formatPercent(group.memoryPercent)}`,
              formatBytes(group.memoryBytes),
              formatPercent(group.memoryPercent),
            ],
            others: [
              `${formatBytes(props.machine.othersMemoryBytes)} · ${formatPercent(props.machine.othersMemory)}`,
              formatBytes(props.machine.othersMemoryBytes),
              formatPercent(props.machine.othersMemory),
            ],
            idle: [
              `${formatBytes(idleMemoryBytes)} · ${formatPercent(props.machine.idleMemory)}`,
              formatBytes(idleMemoryBytes),
              formatPercent(props.machine.idleMemory),
            ],
          }}
          others={props.machine.othersMemory}
          idle={props.machine.idleMemory}
          width={width}
          names={props.names}
          t={props.t}
        />
          </div>
          {props.groups.length === 0 ? (
        <div style={{ color: PANEL_TEXT_TERTIARY_COLOR, textAlign: 'center', padding: '0 0 10px', ...PANEL_TYPOGRAPHY.base }}>
          {props.emptyText}
        </div>
      ) : (
        <table
          style={{ width: '100%', tableLayout: 'fixed', borderCollapse: 'collapse', borderSpacing: 0 }}
          aria-label={props.ariaLabel}
        >
          <colgroup>
            {columnWidths.map((columnWidth, index) => (
              <col key={index} style={columnWidth > 0 ? { width: columnWidth } : undefined} />
            ))}
          </colgroup>
          <thead>
            <tr>
              {props.columns.map((column, index) => (
                <Fragment key={index}>{column.head}</Fragment>
              ))}
            </tr>
          </thead>
          <tbody>{props.groups.map((group, index) => props.row(group, index, props.sampled?.[index] ?? true))}</tbody>
        </table>
          )}
        </>
      )}
    </div>
  )
}

/** 面板主组件 */
const MonitorTab = (props: MonitorTabProps): ReactNode => {
  const { t } = props
  const [snapshot, setSnapshot] = useState<MonitorSnapshot | null>(null)
  const [unavailable, setUnavailable] = useState(false)
  /** 配置子页是否展开 */
  const [configOpen, setConfigOpen] = useState(false)
  /** 面板本地偏好(泳道内名称、布局;null 表示本地未改过,沿用插件配置) */
  const [preferences, setPreferences] = useState<StoredPreferences>(readStoredPreferences)
  /**
   * 行留存轮数输入框的草稿值(仅在编辑中非空):
   * 直接受控于已提交值会让「先输入 1 再输入 5」被即时收敛成 5 而无法继续输入,
   * 故编辑期只记草稿,失焦或回车时才收敛并提交。
   */
  const [retainDraft, setRetainDraft] = useState<string | null>(null)
  /**
   * 色池颜色输入框的草稿值(仅在编辑中非空):
   * 直接受控于已提交值会让逐字符输入经过 1 至 2 位中间态,归一化会把该条判为非法并删掉,
   * 故编辑期只记草稿,失焦或回车时才归一化并提交。
   */
  const [laneColorDraft, setLaneColorDraft] = useState<{ index: number; value: string } | null>(null)
  /** 取间色新增后的待落盘色池(渲染期登记,快照更新后的副作用里提交) */
  const lanePoolPendingRef = useRef<{ pool: string[]; cursor: number } | null>(null)
  useEffect(() => {
    const pending = lanePoolPendingRef.current
    if (pending === null) return
    lanePoolPendingRef.current = null
    /*
     * 必须落盘:新增色与候选起点是下次取色的起点,只写 React state 会在刷新后回到旧池,
     * 新增色全部丢失并因此重洗一次配色(同一进程换色),设置子页的色池也与实际配色不符
     */
    setPreferences((prev) => ({ ...prev, laneColorPool: pending.pool, laneColorCursor: pending.cursor }))
    writeStoredPreferences({ laneColorPool: pending.pool, laneColorCursor: pending.cursor })
  }, [snapshot])

  /**
   * 配置入口按钮(面板右上角;用宿主官方按钮,配色继承当前 profile)。
   * 无障碍:声明弹出关系与展开状态;收起后焦点回到该按钮(见下方的焦点管理副作用)。
   */
  const settingsButton = (
    <Button variant="ghost" size="sm" aria-expanded={configOpen} aria-controls={PANEL_SETTINGS_REGION_ID} onClick={() => setConfigOpen((open) => !open)}>
      {t('config.open')}
    </Button>
  )
  /** 配置入口的焦点锚点:官方 Button 支持 ref 透传,这里按容器取内部按钮回焦以免额外引入转发组件 */
  const settingsAnchorRef = useRef<HTMLSpanElement | null>(null)
  const settingsRegionRef = useRef<HTMLDivElement | null>(null)
  const configWasOpen = useRef(false)
  useEffect(() => {
    if (configOpen) {
      // 展开时把焦点移入子页,键盘用户不必再 Tab 一圈找控件
      settingsRegionRef.current?.focus()
    } else {
      /*
       * 收起时丢弃未提交的草稿:重开子页若还显示上次的草稿,
       * 输入框会与已生效值不一致(直到再次失焦才提交)
       */
      setRetainDraft(null)
      setLaneColorDraft(null)
      // 收起时(含 ESC 与 关闭 按钮)焦点回到入口按钮,避免焦点落在已卸载的节点上
      if (configWasOpen.current) settingsAnchorRef.current?.querySelector('button')?.focus()
    }
    configWasOpen.current = configOpen
  }, [configOpen])
  /** 配置入口的焦点锚点容器(三个渲染分支共用同一入口) */
  const settingsAnchor = (
    <span ref={settingsAnchorRef} style={{ display: 'inline-flex' }}>
      {settingsButton}
    </span>
  )

  useEffect(() => {
    let alive = true
    let timer: ReturnType<typeof setTimeout> | undefined
    let timeout: ReturnType<typeof setTimeout> | undefined
    let controller: AbortController | undefined
    /**
     * 单次轮询:只有「计算完成」的快照才更新界面。
     * 占位响应(采集器尚未产出首份快照)与轮询失败一律不覆盖既有内容,
     * 已渲染的面板因此不会因为一次空响应而被清空。
     */
    const tick = async (): Promise<void> => {
      try {
        /*
         * 请求带超时:裸 fetch 一旦挂起,串行轮询的下一轮永远排不上,面板会停在旧帧且无法自愈
         * (服务端自身最长等 PANEL_FIRST_SAMPLE_WAIT_MS,故超时取它加一段余量)
         */
        controller = new AbortController()
        timeout = setTimeout(() => controller?.abort(), PANEL_REQUEST_TIMEOUT_MS)
        const response = await fetch(MONITOR_DATA_PATH, { cache: 'no-store', signal: controller.signal })
        if (!response.ok) throw new Error(String(response.status))
        const data = (await response.json()) as MonitorSnapshot
        if (!alive) return
        /*
         * 形状校验: 服务端与客户端版本错配(宿主缓存了旧 bundle)时,缺字段会让渲染期
         * 直接抛错并打空整页,故只接受形状完整的数据,其余按请求失败处理
         */
        if (!isPlausibleSnapshot(data)) throw new Error('snapshot shape')
        const failed = typeof data.error === 'string' && data.error.length > 0
        if (data.sampledAt > 0) {
          // 带着失败原因的旧快照:保留数据但改示徽章,不能清成「正常」
          setSnapshot(data)
          setUnavailable(failed)
        } else if (failed) {
          // 采集失败:有旧快照时保留旧快照并标记不可用,无旧快照时显示不可用提示
          setUnavailable(true)
        }
        // 无错但无采样的占位响应:仅表示首轮采集尚未完成,保持当前界面等待下一轮
      } catch {
        if (!alive) return
        setUnavailable(true)
      } finally {
        if (timeout !== undefined) clearTimeout(timeout)
        timeout = undefined
        controller = undefined
        // 串行轮询:等本轮请求结束再排下一轮,避免请求堆叠
        if (alive) timer = setTimeout(() => void tick(), CLIENT_POLL_INTERVAL)
      }
    }
    void tick()
    return () => {
      alive = false
      if (timer !== undefined) clearTimeout(timer)
      // 卸载时一并中止在途请求并清掉它的超时定时器,避免切走 tab 后仍占着连接
      if (timeout !== undefined) clearTimeout(timeout)
      controller?.abort()
    }
  }, [])

  // 配置子页:展开期间按 ESC 关闭
  useEffect(() => {
    if (!configOpen || typeof window === 'undefined') return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      // 配置子页是面板内的模态视图,故该按键在此消费掉,避免宿主自身的 ESC 语义同时响应。
      // 必须挂在捕获阶段:宿主把按键仲裁放在 document 与更早注册的 window 监听上,
      // 冒泡阶段再阻止已经来不及(先到者已读过 defaultPrevented 并做出判定)。
      event.preventDefault()
      event.stopPropagation()
      setConfigOpen(false)
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [configOpen])

  /** 是否在泳道内显示名称:本地偏好优先,其次插件配置,最后默认值 */
  const laneNames = preferences.laneNames ?? snapshot?.panelOptions?.laneNames ?? DEFAULT_LANE_NAMES
  /** 面板视图列数:本地偏好优先,其次插件配置,最后默认值 */
  const columns: PanelColumns = preferences.columns ?? snapshot?.panelOptions?.columns ?? DEFAULT_PANEL_COLUMNS
  /** CPU 展示口径:本地偏好优先,其次插件配置,最后默认值(采集口径恒为整机) */
  const cpuScope: CpuScope = preferences.cpuScope ?? snapshot?.panelOptions?.cpuScope ?? DEFAULT_CPU_SCOPE
  /** CPU 展示换算倍率(整机口径为 1,单核口径为逻辑处理器数量;容器内按配额核数) */
  const cpuFactor = cpuDisplayFactor(cpuScope, snapshot?.cpuQuotaCores ?? snapshot?.cpuCount ?? 1)
  /** 高占用警示阈值:恒按整机口径判定,故按同一倍率换算以保持语义一致 */
  const cpuWarnThreshold = PANEL_HIGH_LOAD_THRESHOLD * cpuFactor
  /** 更新一项面板偏好(同时写入浏览器端存储) */
  const setPreference = <K extends keyof StoredPreferences>(key: K, value: StoredPreferences[K]): void => {
    setPreferences((current) => ({ ...current, [key]: value }))
    writeStoredPreferences({ [key]: value } as Partial<StoredPreferences>)
  }
  /** 各区域卡的折叠状态(缺失表示展开) */
  const collapsed = preferences.collapsed ?? {}
  /** 切换某张卡的折叠状态并写入本地偏好(刷新与重开后保持) */
  const toggleCard = (id: PanelCardId): void => {
    setPreference('collapsed', { ...collapsed, [id]: collapsed[id] !== true })
  }
  /** 明细表排序方式(本地偏好;默认保留采集顺序) */
  const tableSort: TableSort = preferences.tableSort ?? 'default'
  /** 明细表隐藏的可选列(名称列与 CPU 列恒显示,不在此列) */
  const hiddenColumns = preferences.hiddenColumns ?? []
  /**
   * 行留存轮数(设置子页可调,范围 `MIN_RETAIN_ROUNDS` 至 `MAX_RETAIN_ROUNDS`):
   * 本地偏好优先,其次插件配置(随数据端点下发),最后内置默认值;
   * 连续未采样达到该轮数即从列表移除该行(见下方留存逻辑)。
   * 声明位置需早于使用它的提交函数,故与其它偏好派生值放在一起。
   * 载荷里的轮数一并按同一区间收敛:留存实例在渲染期创建,而构造器对非法轮数直接抛错,
   * 一个越界载荷会把整个面板打空(配置 schema 正常时不会出现)。
   */
  const retainRounds = preferences.retainRounds ?? normalizeRetainRounds(snapshot?.panelOptions?.retainRounds) ?? DEFAULT_RETAIN_ROUNDS
  /**
   * 泳道预备颜色池(本地偏好优先,其次插件配置,最后内置默认值;数量不足时自动补足)。
   * 本地偏好可能被写到上限之外,故读取时一并按 `MAX_LANE_COLOR_POOL_SIZE` 收敛,
   * 否则设置页会显示超量输入框且加色按钮永久禁用。
   */
  const lanePool = normalizeLaneColorPool(
    preferences.laneColorPool ?? snapshot?.panelOptions?.laneColorPool,
    DEFAULT_LANE_COLOR_POOL,
    MIN_LANE_COLOR_POOL_SIZE,
  ).slice(0, MAX_LANE_COLOR_POOL_SIZE)
  /** 泳道颜色取色方案:池内颜色不够用时循环复用或自动取间色新增 */
  const laneStrategy = normalizeLaneColorStrategy(
    preferences.laneColorStrategy ?? snapshot?.panelOptions?.laneColorStrategy,
    DEFAULT_LANE_COLOR_STRATEGY,
  )
  /** 某可选列当前是否可见 */
  const columnVisible = (id: PanelTableColumn): boolean => !hiddenColumns.includes(id)
  /** 切换某可选列的显示与隐藏并写入本地偏好 */
  const toggleColumn = (id: PanelTableColumn): void => {
    setPreference('hiddenColumns', columnVisible(id) ? [...hiddenColumns, id] : hiddenColumns.filter((item) => item !== id))
  }
  /**
   * 提交行留存轮数输入:解析失败或越界时收敛到合法范围(失败则回到当前生效值),
   * 提交后清空草稿,输入框重新显示已生效值。
   */
  const commitRetainRounds = (raw: string): void => {
    const parsed = Number.parseInt(raw, 10)
    setPreference('retainRounds', Number.isFinite(parsed) ? normalizeRetainRounds(parsed) ?? retainRounds : retainRounds)
    setRetainDraft(null)
  }

  /** 提交颜色输入框:合法且与原值不同才归一化落盘,非法输入不改动原色,提交后清空草稿 */
  const commitLaneColor = (index: number, raw: string): void => {
    const normalized = normalizeLaneColor(raw)
    if (normalized !== null && normalized !== lanePool[index]) updateLaneColor(index, normalized)
    setLaneColorDraft(null)
  }

  /** 改写池内某个颜色:归一化后再落盘,非法输入回退为原池 */
  const updateLaneColor = (index: number, raw: string): void => {
    if (index < 0 || index >= lanePool.length) return
    const next = [...lanePool]
    next[index] = raw
    setPreference('laneColorPool', normalizeLaneColorPool(next, lanePool, MIN_LANE_COLOR_POOL_SIZE))
  }

  /**
   * 追加一个颜色:取池尾与池首之间的插值色,使新增色与相邻色协调。
   * 依次尝试多个插值位置,避免算出的色已在池内而被归一化去重,表现为点击无反应。
   */
  const addLaneColor = (): void => {
    if (lanePool.length >= MAX_LANE_COLOR_POOL_SIZE) return
    const last = lanePool[lanePool.length - 1] ?? '#3d7ea6'
    const first = lanePool[0] ?? '#12a3b4'
    const candidate = [0.5, 0.25, 0.75, 0.125, 0.375, 0.0625, 0.1875, 0.3125, 0.4375, 0.5625, 0.6875, 0.8125, 0.9375]
      .map((ratio) => mixLaneColors(last, first, ratio))
      .find((color) => !lanePool.includes(color))
    if (candidate === undefined) return
    setPreference('laneColorPool', [...lanePool, candidate])
  }

  /** 移除池内某个颜色:不低于下限时才允许,避免池被删空 */
  const removeLaneColor = (index: number): void => {
    if (lanePool.length <= MIN_LANE_COLOR_POOL_SIZE) return
    setPreference('laneColorPool', lanePool.filter((_, at) => at !== index))
  }

  /** 恢复默认颜色池并重置取间色的候选起点 */
  const resetLaneColorPool = (): void => {
    setPreference('laneColorPool', [...DEFAULT_LANE_COLOR_POOL])
    setPreference('laneColorCursor', 0)
  }

  /**
   * 导出反馈状态:空闲 / 已复制 / 复制失败。
   * 反馈就地显示在按钮上(守则禁止浏览器原声弹窗),2 秒后回到空闲。
   */
  const [exportState, setExportState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const exportTimer = useRef<number | null>(null)
  useEffect(() => () => {
    if (exportTimer.current !== null) window.clearTimeout(exportTimer.current)
  }, [])

  /** 卡片栅格实测宽度(用于双列窄屏回退;配置子页展开时栅格隐藏,收起后重新测量) */
  const [cardsWidth, setCardsWidth] = useState(0)
  /**
   * 行留存的重新渲染计数:手动移除一行时留存状态在 ref 上就地更新,
   * 用一个只增不减的计数触发重渲染(不参与渲染结果)。
   */
  const [, setRetentionTick] = useState(0)
  /**
   * 行留存状态(四张卡各一个)与「本轮已推进到哪个采样时刻」的记账。
   * 注意:这两个 ref 必须与其它 hook 一起声明在提前 return(骨架屏/不可用)之前 ——
   * 若放在提前 return 之后,首屏渲染会跳过它们,首个快照到达时才第一次调用,
   * hook 数量在两次渲染间不一致,React 会直接抛错并让整个面板空白。
   */
  const retentionRef = useRef<Record<PanelCardId, RowRetention<ShareGroup>> | null>(null)
  const retainedRef = useRef<{ sampledAt: number; rows: Partial<Record<PanelCardId, RetainedRow<ShareGroup>[]>> }>({
    sampledAt: -1,
    rows: {},
  })
  const cardsRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    const element = cardsRef.current
    if (element === null || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => setCardsWidth(element.clientWidth))
    observer.observe(element)
    setCardsWidth(element.clientWidth)
    return () => observer.disconnect()
    /*
     * 栅格只在有快照的分支里渲染:加载态与数据源不可用态走提前 return,首帧取不到节点;
     * 若只盯 configOpen,观察器此后永不挂载,实测宽度恒为 0,选双列也只会渲染单列
     */
  }, [configOpen, snapshot !== null])
  /** 生效列数:用户选双列但栅格宽度不足两列最小宽度时自动回退单列 */
  const effectiveColumns: PanelColumns = columns === 2 && cardsWidth >= PANEL_CARDS_DOUBLE_MIN_WIDTH ? 2 : 1

  /**
   * 配置子页:面板内展开的配置视图,由右上角按钮呼起、ESC 或「关闭」收起。
   * 控件一律用宿主官方组件(开关、分段控件、按钮),配色与外观继承当前 profile;
   * 设置行收在 PANEL_SETTINGS_WIDTH 内,避免宽卡片下标签与控件相距过远。
   * 快照导出行按 allowExport 取舍:快照导出依赖 return 之后声明的处理函数,
   * 而加载态与数据源不可用态在这两处 return 之前就要渲染本卡片,
   * 故那两个分支传 false,不渲染导出行(没有快照也无内容可导出)。
   */
  const renderConfigCard = (allowExport: boolean) => (
    <div
      ref={settingsRegionRef}
      id={PANEL_SETTINGS_REGION_ID}
      role="region"
      aria-label={t('config.title')}
      tabIndex={-1}
      style={cardStyle}
    >
      <div style={cardHeadStyle}>
        <span style={{ color: PANEL_TEXT_SECONDARY_COLOR, ...PANEL_TYPOGRAPHY.baseStrong }}>{t('config.title')}</span>
        <Button variant="ghost" size="sm" onClick={() => setConfigOpen(false)}>
          {t('config.close')}
        </Button>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', padding: '2px 12px 10px', maxWidth: PANEL_SETTINGS_WIDTH }}>
        <div style={settingsRowStyle}>
          <span style={settingsLabelStyle}>{t('config.laneNames')}</span>
          <Switch checked={laneNames} onChange={(next) => setPreference('laneNames', next)} label={t('config.laneNames')} />
        </div>
        <div style={settingsRowStyle}>
          <span style={settingsLabelStyle}>{t('config.columns')}</span>
          <SegmentedControl
            id="sm-columns"
            value={String(columns)}
            options={[
              { value: '1', label: t('config.columnsOne') },
              { value: '2', label: t('config.columnsTwo') },
            ]}
            onChange={(next) => setPreference('columns', next === '2' ? 2 : 1)}
            label={t('config.columns')}
          />
        </div>
        <div style={settingsRowStyle}>
          <span style={settingsLabelStyle}>{t('config.cpuScope')}</span>
          <SegmentedControl
            id="sm-cpu-scope"
            value={cpuScope}
            options={[
              { value: 'machine', label: t('config.cpuScopeMachine') },
              { value: 'core', label: t('config.cpuScopeCore') },
            ]}
            onChange={(next) => setPreference('cpuScope', normalizeCpuScope(next))}
            label={t('config.cpuScope')}
          />
        </div>
        <div style={settingsRowStyle}>
          <span style={settingsLabelStyle}>{t('config.tableSort')}</span>
          <SegmentedControl
            id="sm-table-sort"
            value={tableSort}
            options={[
              { value: 'default', label: t('config.sortDefault') },
              { value: 'cpu', label: t('config.sortCpu') },
              { value: 'memory', label: t('config.sortMemory') },
              { value: 'name', label: t('config.sortName') },
            ]}
            onChange={(next) => setPreference('tableSort', normalizeTableSort(next))}
            label={t('config.tableSort')}
          />
        </div>
        <div style={settingsRowStyle}>
          <span style={settingsLabelStyle}>{t('config.showColumns')}</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            {PANEL_TABLE_OPTIONAL_COLUMNS.map((id) => (
              <span key={id} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <span style={{ color: PANEL_TEXT_TERTIARY_COLOR, ...PANEL_TYPOGRAPHY.caption }}>{t(COLUMN_LABEL_KEYS[id])}</span>
                <Switch
                  checked={columnVisible(id)}
                  onChange={() => toggleColumn(id)}
                  label={t(COLUMN_LABEL_KEYS[id])}
                />
              </span>
            ))}
          </div>
        </div>
        <div style={settingsRowStyle}>
          <span style={settingsLabelStyle}>{t('config.retainRounds')}</span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Input
              type="number"
              inputMode="numeric"
              min={MIN_RETAIN_ROUNDS}
              max={MAX_RETAIN_ROUNDS}
              step={1}
              value={retainDraft ?? String(retainRounds)}
              aria-label={t('config.retainRounds')}
              title={t('config.retainRoundsHint')}
              style={{ width: 72 }}
              onChange={(event) => setRetainDraft(event.target.value)}
              onBlur={(event) => commitRetainRounds(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') commitRetainRounds((event.target as HTMLInputElement).value)
              }}
            />
            <span style={{ color: PANEL_TEXT_TERTIARY_COLOR, ...PANEL_TYPOGRAPHY.caption }}>
              {t('config.retainRoundsUnit', { min: MIN_RETAIN_ROUNDS, max: MAX_RETAIN_ROUNDS })}
            </span>
          </span>
        </div>
        <div style={settingsRowStyle}>
          <span style={settingsLabelStyle}>{t('config.laneColorStrategy')}</span>
          <SegmentedControl
            id="sm-lane-color-strategy"
            value={laneStrategy}
            options={[
              { value: 'cycle', label: t('config.laneColorStrategyCycle') },
              { value: 'midpoint', label: t('config.laneColorStrategyMidpoint') },
              // 取值集合以常量 LANE_COLOR_STRATEGIES 为准(上方两项与之同源,增删方案时一并调整)
            ]}
            onChange={(next) => setPreference('laneColorStrategy', normalizeLaneColorStrategy(next, laneStrategy))}
            label={t('config.laneColorStrategy')}
          />
        </div>
        <div style={settingsRowStyle}>
          <span style={settingsLabelStyle}>{t('config.laneColorPool', { count: lanePool.length })}</span>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {lanePool.map((color, index) => (
                <span key={`sm-lane-${index}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <span
                    aria-hidden="true"
                    style={{ width: PANEL_SWATCH_SIZE * 1.4, height: PANEL_SWATCH_SIZE * 1.4, borderRadius: 3, background: color, border: `1px solid ${PANEL_BORDER_COLOR}`, boxSizing: 'border-box' }}
                  />
                  <Input
                    value={laneColorDraft !== null && laneColorDraft.index === index ? laneColorDraft.value : color}
                    aria-label={t('config.laneColorValue', { index: index + 1 })}
                    title={t('config.laneColorValueHint')}
                    style={{ width: 92 }}
                    onChange={(event) => setLaneColorDraft({ index, value: event.target.value })}
                    onBlur={(event) => commitLaneColor(index, event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') commitLaneColor(index, (event.target as HTMLInputElement).value)
                    }}
                  />
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={lanePool.length <= MIN_LANE_COLOR_POOL_SIZE}
                    title={t('config.laneColorRemove')}
                    aria-label={t('config.laneColorRemove')}
                    onClick={() => removeLaneColor(index)}
                  >
                    <IconCloseOutlineRegular />
                  </Button>
                </span>
              ))}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <Button variant="ghost" size="sm" disabled={lanePool.length >= MAX_LANE_COLOR_POOL_SIZE} onClick={addLaneColor}>{t('config.laneColorAdd')}</Button>
              <Button variant="ghost" size="sm" onClick={resetLaneColorPool}>{t('config.laneColorReset')}</Button>
            </div>
            <span style={{ color: PANEL_TEXT_TERTIARY_COLOR, ...PANEL_TYPOGRAPHY.caption }}>
              {t('config.laneColorPoolHint', { min: MIN_LANE_COLOR_POOL_SIZE, max: MAX_LANE_COLOR_POOL_SIZE })}
            </span>
          </div>
        </div>
        {allowExport ? (
          <div style={settingsRowStyle}>
            <span style={settingsLabelStyle}>{t('config.exportLabel')}</span>
            <Button variant="ghost" size="sm" onClick={() => { void copySnapshot() }}>
              {exportState === 'copied' ? t('config.exported') : exportState === 'failed' ? t('config.exportFailed') : t('config.export')}
            </Button>
          </div>
        ) : null}
        <span style={{ color: PANEL_TEXT_TERTIARY_COLOR, paddingTop: 8, ...PANEL_TYPOGRAPHY.caption }}>{t('config.hint')}</span>
      </div>
    </div>
  )

  /**
   * 状态只保存「计算完成」的快照(采样时刻大于 0),故 snapshot 非空即可展示。
   * 占位响应不会写入状态:数据端点在首轮采集期间先等待计算完成,等待超时才返回占位快照,
   * 此时界面要么保持加载态、要么继续显示既有内容,不会出现 1970 年采样时间与全 0 指标。
   */
  const sampled = snapshot !== null
  // 加载中:只给一行状态文本(不铺填充块),版面留白由面板底色承担
  if (snapshot === null && !unavailable) {
    return (
      <div className="sm-root sm-column" style={columnStyle}>
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>{settingsAnchor}</div>
        {configOpen ? renderConfigCard(false) : null}
        <span role="status" aria-live="polite" style={{ color: PANEL_TEXT_TERTIARY_COLOR, ...PANEL_TYPOGRAPHY.base }}>
          {t('loading.sampling')}
        </span>
        <style>{panelCss}</style>
      </div>
    )
  }

  // 数据源不可用(无采样或轮询失败且无旧快照):警告条(自动轮询重试)
  if (!sampled) {
    return (
      <div className="sm-root sm-column" style={columnStyle}>
        <div
          role="alert"
          style={{ ...cardStyle, background: PANEL_STATE_WARN_SURFACE_COLOR, padding: '8px 10px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, color: PANEL_STATE_WARN_COLOR, ...PANEL_TYPOGRAPHY.base }}>
            <StateDot state="warning" size={8} />
            {t('error.unavailable')}
          </span>
          {settingsAnchor}
        </div>
        {configOpen ? renderConfigCard(false) : null}
        <style>{panelCss}</style>
      </div>
    )
  }

  const processes = snapshot.processes
  /** 状态文案与语气:徽章与读屏播报共用同一口径,避免两处判定漂移 */
  const statusLabel = unavailable ? t('stat.unavailable') : snapshot.degraded ? t('stat.degraded') : t('stat.normal')
  const statusTone: 'ok' | 'warn' = unavailable || snapshot.degraded ? 'warn' : 'ok'
  /**
   * 当前会话标识:由会话座位标准 props 注入(merged by 宿主的 ui-session,本地未安装其类型包),
   * 故按最小类型面取值:运行时为 branded 字符串,缺失时退化为空串(卡片显示空态)。
   * 会话谱系来自样本归属的 `lineage`(宿主 `SessionHeader.parentSession` 逐级上溯),
   * 故「当前会话」口径含其派生的子代理会话,而不是只认与会话标识完全相等的那一个会话。
   */
  const injectedSessionId = (props as { sessionId?: unknown }).sessionId
  const currentSessionId = typeof injectedSessionId === 'string' ? injectedSessionId : ''
  /** 该归属是否就是当前会话或其子代理会话(即当前会话派生) */
  const belongsToCurrentSession = (owner: ProcessOwner): boolean =>
    currentSessionId.length > 0 &&
    (owner.sessionId === currentSessionId || (owner.lineage ?? []).includes(currentSessionId))
  // 本轮采样到的分组(留存前的原始结果)
  const sampledProcessGroups = groupByProcess(processes, snapshot.rootPid, cpuFactor)
  // 会话卡把全部子代理并成一行「子代理」合计(逐个展示子代理是子代理卡的事)
  const sampledSessionGroups = groupBySession(processes, snapshot.rootPid, t, cpuFactor, { mergeSubagents: true })
  /**
   * 子代理维度:只取归属为子代理(subagent 派生)的进程,按会话分组。
   * 子代理开销常被父会话掩盖,单独成卡后其资源占用不再分散在会话卡的多行里;
   * 过滤后不会出现宿主与未归因组(样本本身已被过滤掉),故分组结果只有子代理。
   * 属于当前会话派生的子代理附「本会话」标注(排序时排在各行之前),使「我的子代理」可辨认。
   */
  const sampledSubagentGroups = groupBySession(
    processes.filter((sample) => sample.owner?.subagent === true),
    snapshot.rootPid,
    t,
    cpuFactor,
    { ownNote: (owner) => (belongsToCurrentSession(owner) ? t('subagent.current') : undefined) },
  )
  /**
   * 本会话维度:取归属为当前会话**及其派生的子代理会话**的进程,按进程维度逐条分组
   * (子代理进程逐条列出便于看清是哪个进程,其合计另由卡头给出)。
   */
  const currentSessionProcesses = processes.filter(
    (sample) => sample.owner !== undefined && belongsToCurrentSession(sample.owner),
  )
  /**
   * 本轮是否存在「采到了却没解析出归属」的派生进程(排除宿主根进程:它按设计不参与归属)。
   * 用于分辨本会话卡空态的两种成因:确实没有属于本会话的进程,还是归属链没有产出。
   */
  const attributable = processes.filter((sample) => sample.handle.pid !== snapshot.rootPid)
  const attributionMissed = attributable.length > 0 && attributable.every((sample) => sample.owner === undefined)
  const sampledCurrentSessionGroups = groupByProcess(
    currentSessionProcesses,
    snapshot.rootPid,
    cpuFactor,
    t('session.subagent'),
  )

  /**
   * 表格排序:在留存之前对「本轮采样到的行」排序(未采样行按留存顺序附在其后),
   * 故明细表与占比条泳道共用同一顺序;宿主与未归因行保持固定位置(宿主最前,未归因最后)。
   * `ownFirst` 为真时(子代理卡),属于当前会话派生的子代理排在各行之前(默认顺序下也如此)。
   */
  const applySort = (groups: ShareGroup[], ownFirst = false): ShareGroup[] => {
    // 固定位次:宿主最前,子代理合计行紧随各会话之后,未归因最后(排序不改变这三者的相对位置)
    const pinned = (group: ShareGroup): number =>
      group.key === HOST_GROUP_KEY
        ? -1
        : group.key === UNATTRIBUTED_GROUP_KEY
          ? 2
          : group.key === SUBAGENT_GROUP_KEY
            ? 1
            : ownFirst && group.own === true
              ? -1
              : 0
    if (tableSort === 'default') return ownFirst ? sortRows(groups, () => 0, pinned) : groups
    if (tableSort === 'name') return sortRows(groups, (a, b) => a.label.localeCompare(b.label), pinned)
    const weight = tableSort === 'cpu'
      ? (group: ShareGroup): number => group.cpuPercent
      : (group: ShareGroup): number => group.memoryBytes
    return sortRows(groups, (a, b) => weight(b) - weight(a), pinned)
  }

  /**
   * 行留存:采样过的身份(进程按名称,会话按会话标识)在后续某轮没采样到时不移除,
   * 该行以零值继续显示;连续未采样达到 `retainRounds` 轮才从列表移除;
   * 手动移除只作用于本页面内存,该身份再次被采样到时自动补回。
   * 轮次以快照采样时刻推进,故同一份快照不会被重复推进。
   */
  if (retentionRef.current === null) {
    retentionRef.current = {
      current: new RowRetention<ShareGroup>(retainRounds),
      process: new RowRetention<ShareGroup>(retainRounds),
      conversation: new RowRetention<ShareGroup>(retainRounds),
      subagent: new RowRetention<ShareGroup>(retainRounds),
    }
  }
  const retention = retentionRef.current
  // 配置改动后即时生效(宿主设置页写回配置,随下一次轮询下发)
  for (const id of PANEL_CARD_IDS) retention[id].retainRounds = retainRounds
  if (retainedRef.current.sampledAt !== snapshot.sampledAt) {
    const sampledGroups: Record<PanelCardId, ShareGroup[]> = {
      current: applySort(sampledCurrentSessionGroups),
      process: applySort(sampledProcessGroups),
      conversation: applySort(sampledSessionGroups),
      subagent: applySort(sampledSubagentGroups, true),
    }
    const rows: Record<PanelCardId, RetainedRow<ShareGroup>[]> = { current: [], process: [], conversation: [], subagent: [] }
    for (const id of PANEL_CARD_IDS) {
      rows[id] = retention[id].advance(sampledGroups[id].map((group) => ({
        key: group.stickyKey ?? group.key,
        row: group,
        // 同一身份多行时,零值行取占用最高的一行作代表
        weight: group.cpuPercent,
      })))
    }
    retainedRef.current = { sampledAt: snapshot.sampledAt, rows }
  }
  /** 某张卡本轮应显示的行与采样标记(未采样行按零值渲染) */
  const cardRows = (id: PanelCardId): { groups: ShareGroup[]; sampled: boolean[] } => {
    const rows = retainedRef.current.rows[id] ?? []
    return {
      groups: rows.map((item) => (item.sampled ? item.row : zeroedGroup(item.row))),
      sampled: rows.map((item) => item.sampled),
    }
  }
  const currentCard = cardRows('current')
  const processCard = cardRows('process')
  const sessionCard = cardRows('conversation')
  const subagentCard = cardRows('subagent')
  const currentSessionGroups = currentCard.groups
  const processGroups = processCard.groups
  const sessionGroups = sessionCard.groups
  const subagentGroups = subagentCard.groups
  /**
   * 本会话卡头部的第二行元信息(「其中子代理」合计)。
   * 与第一行的计数同源(都取留存后的行),故子代理进程退出后两行一起变化,不会一行先消失。
   */
  const currentSessionSubagentRows = currentSessionGroups.filter(
    (group) => group.subagent === true && group.key !== HOST_GROUP_KEY,
  )
  const currentSessionSubagentMeta = currentSessionSubagentRows.length === 0
    ? undefined
    : [
      t('currentProcess.subagentCount', { count: currentSessionSubagentRows.length }),
      t('chart.headerTotal', {
        metric: t('table.column.cpu'),
        value: formatPercent(currentSessionSubagentRows.reduce((sum, group) => sum + group.cpuPercent, 0)),
      }),
      t('chart.headerTotal', {
        metric: t('table.column.memory'),
        value: formatPercent(currentSessionSubagentRows.reduce((sum, group) => sum + group.memoryPercent, 0)),
      }),
    ].join(' · ')
  /** 会话卡计数只数真实会话:宿主与未归因是补充行,不计入会话数(卡片与导出共用同一口径) */
  const sessionCount = sessionGroups.filter(
    (group) => group.key !== HOST_GROUP_KEY && group.key !== UNATTRIBUTED_GROUP_KEY && group.key !== SUBAGENT_GROUP_KEY,
  ).length
  /**
   * 泳道配色:语义槽位(主进程与宿主、会话卡的子代理合计行)不占用预备色池名额,
   * 其余普通成员按顺序取池内颜色;成员数超过池容量时按取色方案处理,结果写入生效色池。
   */
  const lanePlan = planLaneColors(
    [currentSessionGroups, processGroups, sessionGroups, subagentGroups].reduce(
      (total, groups) => total + groups.filter((group) => group.primary !== true && group.key !== SUBAGENT_GROUP_KEY).length,
      0,
    ),
    lanePool,
    laneStrategy,
    preferences.laneColorCursor ?? 0,
  )
  const laneColors: readonly string[] = lanePlan.colors.length === 0 ? lanePool : lanePlan.colors
  if (laneStrategy === 'midpoint' && lanePlan.pool.length !== lanePool.length) {
    lanePoolPendingRef.current = { pool: lanePlan.pool, cursor: lanePlan.cursor }
  }
  /**
   * 四张卡的成员配色按顺序串行分配(主进程与宿主、会话卡的子代理合计行不占名额):
   * 逐卡从上一卡终点继续取色, 卡间不撞色, 消耗量也与取色方案算出的容量一致。
   */
  const currentSessionPlan = groupColors(currentSessionGroups, 0, laneColors)
  const processPlan = groupColors(processGroups, currentSessionPlan.next, laneColors)
  const sessionPlan = groupColors(sessionGroups, processPlan.next, laneColors)
  const subagentPlan = groupColors(subagentGroups, sessionPlan.next, laneColors)
  const currentSessionColors = currentSessionPlan.colors
  const processColors = processPlan.colors
  const sessionColors = sessionPlan.colors
  const subagentColors = subagentPlan.colors
  /** 进程分组键 → 样本(进程维度分组与样本一一对应,按键取用避免下标耦合) */
  const sampleByPid = new Map(processes.map((sample) => [String(sample.handle.pid), sample]))

  /**
   * 手动移除一行:只作用于本页面内存(不写浏览器存储,也不写服务端),
   * 故刷新或重开面板后该行会重新出现;被移除的身份再次被采样到时自动补回。
   */
  const removeRow = (id: PanelCardId, group: ShareGroup): void => {
    const key = group.stickyKey ?? group.key
    retention[id].remove(key)
    const rows = retainedRef.current.rows[id] ?? []
    retainedRef.current = {
      sampledAt: retainedRef.current.sampledAt,
      rows: { ...retainedRef.current.rows, [id]: rows.filter((item) => (item.row.stickyKey ?? item.row.key) !== key) },
    }
    setRetentionTick((tick) => tick + 1)
  }
  /** 占比条两端泳道的整机口径数值(四张卡一致,只有中段分组不同) */
  const machine: MachineShare = {
    othersCpu: scaleCpuPercent(snapshot.totals.othersCpuPercent, cpuFactor),
    idleCpu: scaleCpuPercent(snapshot.totals.idleCpuPercent, cpuFactor),
    othersMemory: snapshot.totals.othersMemoryPercent,
    othersMemoryBytes: snapshot.totals.othersMemoryBytes,
    idleMemory: snapshot.totals.idleMemoryPercent,
    /*
     * 内存分母与采集器同口径:配额小于可见总量时按配额,否则按可见总量
     * (配额若大于可见总量属无效上限,按它推空闲内存会得出负数与大块误差)
     */
    totalMemoryBytes: snapshot.memoryLimitBytes !== null && snapshot.memoryLimitBytes < snapshot.totalMemoryBytes
      ? snapshot.memoryLimitBytes
      : snapshot.totalMemoryBytes,
  }
  /**
   * 行显示名:带标注时拼上标注(如本会话卡里子代理进程行的「子代理」、
   * 子代理卡里属于本会话的子代理行的「本会话」);列宽,单元格与快照导出共用同一口径。
   */
  const rowLabel = (group: ShareGroup): string =>
    group.note === undefined ? group.label : `${group.label} · ${group.note}`
  /**
   * 把当前快照整理为纯文本(用户显式触发的导出内容)。
   * 导出只在本机剪贴板落地,不经任何 dsh 通道,也不写回采集器;口径与面板展示一致。
   * 每行数值都自带 CPU 与内存标签 —— 文本脱离表格列头后仍能读懂。
   */
  const snapshotText = (): string => {
    const lines: string[] = [
      `${t('summary.sampledAt')}: ${formatDateTime(snapshot.sampledAt)}`,
      `${t('summary.status')}: ${statusLabel}`,
      // 失败原因与不可读进程数同属排障信息:导出文本脱离面板后仍要能看出本轮是否降级
      ...(typeof snapshot.error === 'string' && snapshot.error.length > 0
        ? [`${t('summary.error')}: ${oneLineText(snapshot.error)}`]
        : []),
      ...(snapshot.unreadableCount > 0 ? [`${t('summary.unreadable')}: ${snapshot.unreadableCount}`] : []),
      `${t('summary.platform')}: ${snapshot.platform || t('summary.platformUnknown')}`,
      `${t('summary.cpuCount')}: ${snapshot.cpuCount}`,
      `${t('summary.totalMemory')}: ${formatBytes(snapshot.totalMemoryBytes)}`,
      `${t('config.cpuScope')}: ${cpuScope === 'core' ? t('config.cpuScopeCore') : t('config.cpuScopeMachine')}`,
      ...(quotaParts.length === 0 ? [] : [`${t('summary.quota')}: ${quotaParts.join(' / ')}`]),
      `${t('chart.others')}: ${t('table.column.cpu')} ${formatPercent(machine.othersCpu)} · ${t('table.column.memory')} ${formatPercent(machine.othersMemory)}`,
      `${t('chart.idle')}: ${t('table.column.cpu')} ${formatPercent(machine.idleCpu)} · ${t('table.column.memory')} ${formatPercent(machine.idleMemory)}`,
    ]
    const appendCard = (
      title: string,
      countText: string,
      groups: readonly ShareGroup[],
      sampled: readonly boolean[],
      extraMeta?: string,
    ): void => {
      lines.push('', `${title} (${countText})`)
      if (extraMeta !== undefined) lines.push(extraMeta)
      groups.forEach((group, index) => {
        const stale = sampled[index] === false ? ` · ${t('row.unsampled')}` : ''
        lines.push(`- ${oneLineText(rowLabel(group))}: ${t('table.column.cpu')} ${formatPercent(group.cpuPercent)} · ${t('table.column.memory')} ${formatBytes(group.memoryBytes)} (${formatPercent(group.memoryPercent)})${stale}`)
      })
    }
    appendCard(t('currentProcess.title'), t('currentProcess.count', { count: currentSessionGroups.length }), currentSessionGroups, currentCard.sampled, currentSessionSubagentMeta)
    appendCard(t('table.title'), t('table.count', { count: processGroups.length }), processGroups, processCard.sampled)
    appendCard(t('session.title'), t('session.count', { count: sessionCount }), sessionGroups, sessionCard.sampled)
    appendCard(t('subagent.title'), t('subagent.count', { count: subagentGroups.length }), subagentGroups, subagentCard.sampled)
    return lines.join('\n')
  }

  /** 复制快照文本到剪贴板:剪贴板不可用时就地提示失败,不改动面板数据 */
  const copySnapshot = async (): Promise<void> => {
    let copied = false
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard !== undefined) {
        await navigator.clipboard.writeText(snapshotText())
        copied = true
      }
    } catch {
      copied = false
    }
    setExportState(copied ? 'copied' : 'failed')
    if (exportTimer.current !== null) window.clearTimeout(exportTimer.current)
    exportTimer.current = window.setTimeout(() => setExportState('idle'), 2000)
  }

  /**
   * 容器配额展示项(仅在该维度有配额时出现)。
   * 配额存在时百分比一律按配额口径计算,故这里把配额与可见总量并列给出,读数才可解释。
   */
  const quotaParts: string[] = []
  if (snapshot.cpuQuotaCores !== null) quotaParts.push(t('summary.cores', { count: snapshot.cpuQuotaCores }))
  if (snapshot.memoryLimitBytes !== null) quotaParts.push(formatBytes(snapshot.memoryLimitBytes))

  const summary: { key: 'summary.sampledAt' | 'summary.platform' | 'summary.pollInterval' | 'summary.cpuCount' | 'summary.totalMemory' | 'summary.rootPid' | 'summary.others' | 'summary.quota' | 'summary.unreadable'; value: string }[] = [
    { key: 'summary.sampledAt', value: formatDateTime(snapshot.sampledAt) },
    { key: 'summary.platform', value: snapshot.platform || t('summary.platformUnknown') },
    { key: 'summary.pollInterval', value: `${snapshot.pollInterval}ms` },
    { key: 'summary.cpuCount', value: String(snapshot.cpuCount) },
    { key: 'summary.totalMemory', value: formatBytes(snapshot.totalMemoryBytes) },
    ...(quotaParts.length === 0 ? [] : [{ key: 'summary.quota' as const, value: quotaParts.join(' / ') }]),
    { key: 'summary.rootPid', value: String(snapshot.rootPid) },
    { key: 'summary.others', value: String(snapshot.totals.othersCount) },
    // 读到但无权读取的进程数:它们不计入任何分组,会让「空闲」偏高,故在降级时一并给出数量
    ...(snapshot.unreadableCount > 0 ? [{ key: 'summary.unreadable' as const, value: String(snapshot.unreadableCount) }] : []),
  ]

  /**
   * 单元格中的数值(高占用时按语义色高亮)。
   * `ariaLabel` 给读屏用的完整说明(如「某进程 CPU 占用率」),视觉仍只显示数值。
   */
  const valueCell = (text: string, high: boolean, ariaLabel?: string): ReactNode => (
    <td
      style={{ ...dataCellStyle, fontVariantNumeric: 'tabular-nums', color: high ? PANEL_STATE_ERROR_COLOR : undefined }}
      {...(ariaLabel === undefined ? {} : { 'aria-label': ariaLabel })}
    >
      {text}
    </td>
  )

  /**
   * 名称单元格:色块 + 名称 + 手动移除按钮。
   * 未采样行(本轮缺席但仍在留存期内)用弱化文字色,并在悬停提示里说明;
   * 移除按钮只作用于本页面内存,该身份再次被采样到时该行会自动补回。
   */
  const nameCell = (group: ShareGroup, color: string, label: string, sampled: boolean): ReactNode => (
    <td
      style={sampled ? dataCellStyle : { ...dataCellStyle, color: PANEL_TEXT_TERTIARY_COLOR }}
      title={sampled ? label : `${label} · ${t('row.unsampled')}`}
    >
      <span style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, minWidth: 0 }}>
        <Swatch color={color} />
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</span>
      </span>
    </td>
  )

  /**
   * 操作列单元格:移除本行的按钮,单独成表尾一列(列宽固定,不参与自动分配)。
   * 按钮常驻可见(不做悬停才显示),以保证键盘与触屏用户同样可达。
   */
  const actionCell = (cardId: PanelCardId, group: ShareGroup, label: string): ReactNode => (
    <td style={actionCellStyle}>
      <button
        type="button"
        onClick={() => removeRow(cardId, group)}
        aria-label={t('row.remove', { name: label })}
        title={t('row.removeHint')}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: 24,
          height: 24,
          padding: 0,
          borderRadius: 4,
          border: 'none',
          background: 'transparent',
          color: PANEL_TEXT_TERTIARY_COLOR,
          cursor: 'pointer',
        }}
      >
        <IconCloseOutlineRegular size={12} />
      </button>
    </td>
  )

  /** 进程样本的会话名称(无归属显示占位符) */
  const sessionLabelOf = (sample: ResourceSample): string =>
    sample.owner === undefined ? '--' : sample.owner.label ?? sample.owner.sessionId
  /** 表头单元(统一样式;span 用于「内存」这类跨两列的共用表头) */
  const head = (text: string, span?: number): ReactNode => (
    <th scope="col" {...(span === undefined ? {} : { colSpan: span })} style={headCellStyle}>{text}</th>
  )
  /**
   * 操作列(表尾固定宽列):移除本行。
   * 列宽取 `PANEL_TABLE_ACTION_WIDTH` 且不参与自动分配,故表头不放可见文字
   * (该宽度放不下两个字),改以仅读屏文本给出列名,保证读屏用户知道这一列是什么。
   */
  const actionColumn = (): PanelColumn => ({
    head: (
      <th scope="col" style={headCellStyle}>
        <span className="sm-sr-only">{t('table.column.action')}</span>
      </th>
    ),
    contentWidth: 0,
    fixedWidth: PANEL_TABLE_ACTION_WIDTH,
  })
  /** 名称列下限(名称前还有色块与间距):内容宽度与列宽下限同源,避免压缩时低于下限 */
  const nameColumnMinWidth = PANEL_TABLE_NAME_MIN_WIDTH + PANEL_SWATCH_SIZE + 6
  /** 名称列内容宽度 */
  const nameColumnWidth = (labels: readonly string[]): number => maxCellWidth(labels, nameColumnMinWidth)
  /** 进程维度表的列定义(内容宽度取表头文案与最长内容的较大者,并不低于列宽下限);
      可选列按本地偏好取舍,表头与行单元同源,隐藏时两处一起缺省,不会错位 */
  const processColumns: PanelColumn[] = [
    {
      head: head(t('table.column.process')),
      contentWidth: nameColumnWidth(processGroups.map((group) => group.label)),
      minWidth: nameColumnMinWidth,
    },
    ...(columnVisible('pid') ? [{
      head: head(t('table.column.pid')),
      contentWidth: maxCellWidth([t('table.column.pid'), ...processes.map((sample) => String(sample.handle.pid))], PANEL_TABLE_PID_WIDTH),
      minWidth: PANEL_TABLE_PID_WIDTH,
    }] : []),
    ...(columnVisible('parent') ? [{
      head: head(t('table.column.parent')),
      contentWidth: maxCellWidth([t('table.column.parent'), ...processes.map((sample) => String(sample.handle.parentPid ?? ''))], PANEL_TABLE_PARENT_WIDTH),
      minWidth: PANEL_TABLE_PARENT_WIDTH,
    }] : []),
    ...(columnVisible('session') ? [{
      head: head(t('table.column.session')),
      contentWidth: maxCellWidth([t('table.column.session'), ...processes.map(sessionLabelOf)], PANEL_TABLE_SESSION_WIDTH),
      minWidth: PANEL_TABLE_SESSION_WIDTH,
    }] : []),
    {
      head: head(t('table.column.cpu')),
      contentWidth: maxCellWidth([t('table.column.cpu'), ...processGroups.map((group) => formatPercent(group.cpuPercent))], PANEL_TABLE_CPU_WIDTH),
      minWidth: PANEL_TABLE_CPU_WIDTH,
    },
    {
      head: head(t('table.column.memory'), columnVisible('memoryPercent') ? 2 : 1),
      contentWidth: maxCellWidth([t('table.column.memory'), ...processGroups.map((group) => formatBytes(group.memoryBytes))], PANEL_TABLE_MEMORY_VALUE_WIDTH),
      minWidth: PANEL_TABLE_MEMORY_VALUE_WIDTH,
    },
    ...(columnVisible('memoryPercent') ? [{
      head: null,
      contentWidth: maxCellWidth(processGroups.map((group) => formatPercent(group.memoryPercent)), PANEL_TABLE_MEMORY_PERCENT_WIDTH),
      minWidth: PANEL_TABLE_MEMORY_PERCENT_WIDTH,
    }] : []),
    actionColumn(),
  ]
  /**
   * 会话类表的列结构(会话卡与子代理卡同构:名称,进程数,CPU,内存,内存占比,操作)。
   * 内容宽度按各自的行内容计算,故两张卡各自按自己的名称与数值分配列宽(不互相压缩)。
   */
  const groupCardColumns = (labels: readonly string[], groups: readonly ShareGroup[]): PanelColumn[] => [
    {
      head: head(t('session.column.session')),
      contentWidth: nameColumnWidth(labels),
      minWidth: nameColumnMinWidth,
    },
    {
      head: head(t('session.column.processes')),
      contentWidth: maxCellWidth([t('session.column.processes'), ...groups.map((group) => String(group.count))], PANEL_TABLE_SESSION_COUNT_WIDTH),
      minWidth: PANEL_TABLE_SESSION_COUNT_WIDTH,
    },
    {
      head: head(t('table.column.cpu')),
      contentWidth: maxCellWidth([t('table.column.cpu'), ...groups.map((group) => formatPercent(group.cpuPercent))], PANEL_TABLE_CPU_WIDTH),
      minWidth: PANEL_TABLE_CPU_WIDTH,
    },
    {
      head: head(t('table.column.memory'), columnVisible('memoryPercent') ? 2 : 1),
      contentWidth: maxCellWidth([t('table.column.memory'), ...groups.map((group) => formatBytes(group.memoryBytes))], PANEL_TABLE_MEMORY_VALUE_WIDTH),
      minWidth: PANEL_TABLE_MEMORY_VALUE_WIDTH,
    },
    ...(columnVisible('memoryPercent') ? [{
      head: null,
      contentWidth: maxCellWidth(groups.map((group) => formatPercent(group.memoryPercent)), PANEL_TABLE_MEMORY_PERCENT_WIDTH),
      minWidth: PANEL_TABLE_MEMORY_PERCENT_WIDTH,
    }] : []),
    actionColumn(),
  ]
  /** 会话维度表列定义(首列显示会话名,子代理合计行带标注) */
  const sessionColumns = groupCardColumns(sessionGroups.map(rowLabel), sessionGroups)
  /** 子代理维度表列定义:按子代理行自己的名称与数值计算列宽 */
  const subagentColumns = groupCardColumns(subagentGroups.map(rowLabel), subagentGroups)
  /**
   * 本会话维度表的列定义(全部行同属当前会话及其派生的子代理,故不设会话列;
   * 子代理进程行在名称后带「子代理」标注,与会话卡把子代理并成合计行的口径互补)
   */
  const currentSessionColumns: PanelColumn[] = [
    {
      head: head(t('table.column.process')),
      contentWidth: nameColumnWidth(currentSessionGroups.map(rowLabel)),
      minWidth: nameColumnMinWidth,
    },
    ...(columnVisible('pid') ? [{
      head: head(t('table.column.pid')),
      contentWidth: maxCellWidth([t('table.column.pid'), ...currentSessionProcesses.map((sample) => String(sample.handle.pid))], PANEL_TABLE_PID_WIDTH),
      minWidth: PANEL_TABLE_PID_WIDTH,
    }] : []),
    ...(columnVisible('parent') ? [{
      head: head(t('table.column.parent')),
      contentWidth: maxCellWidth([t('table.column.parent'), ...currentSessionProcesses.map((sample) => String(sample.handle.parentPid ?? ''))], PANEL_TABLE_PARENT_WIDTH),
      minWidth: PANEL_TABLE_PARENT_WIDTH,
    }] : []),
    {
      head: head(t('table.column.cpu')),
      contentWidth: maxCellWidth([t('table.column.cpu'), ...currentSessionGroups.map((group) => formatPercent(group.cpuPercent))], PANEL_TABLE_CPU_WIDTH),
      minWidth: PANEL_TABLE_CPU_WIDTH,
    },
    {
      head: head(t('table.column.memory'), columnVisible('memoryPercent') ? 2 : 1),
      contentWidth: maxCellWidth([t('table.column.memory'), ...currentSessionGroups.map((group) => formatBytes(group.memoryBytes))], PANEL_TABLE_MEMORY_VALUE_WIDTH),
      minWidth: PANEL_TABLE_MEMORY_VALUE_WIDTH,
    },
    ...(columnVisible('memoryPercent') ? [{
      head: null,
      contentWidth: maxCellWidth(currentSessionGroups.map((group) => formatPercent(group.memoryPercent)), PANEL_TABLE_MEMORY_PERCENT_WIDTH),
      minWidth: PANEL_TABLE_MEMORY_PERCENT_WIDTH,
    }] : []),
    actionColumn(),
  ]

  return (
    <div className="sm-root sm-column" style={columnStyle}>
      <style>{panelCss}</style>
      {/* 统计卡:KPI 与状态(静态面色用层级 token,不用交互态 hover token) */}
      <div style={{ ...cardStyle, background: PANEL_CARD_COLOR, padding: '6px 12px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, minWidth: 0 }}>
          <span style={{ color: PANEL_TEXT_PRIMARY_COLOR, fontVariantNumeric: 'tabular-nums', ...PANEL_TYPOGRAPHY.kpi }}>
            {processGroups.length}
          </span>
          <span style={{ color: PANEL_TEXT_TERTIARY_COLOR, ...PANEL_TYPOGRAPHY.base }}>{t('stat.processes')}</span>
        </div>
        {/* 右侧成组:状态徽章与配置入口相邻,避免宽卡片下空间被均摊 */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 'none' }}>
          {/* 旧快照仍在展示时,轮询失败以警示徽章标明数据已非最新 */}
          <StatusBadge tone={statusTone} label={statusLabel} />
          {/* 状态播报:视觉不占位,状态变化时读屏念一次(徽章本身仍可被逐项读到) */}
          <span className="sm-sr-only" role="status" aria-live="polite">{statusLabel}</span>
          {settingsAnchor}
        </div>
      </div>
      {/* 系统信息行 */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: '0 12px',
          color: PANEL_TEXT_TERTIARY_COLOR,
          ...PANEL_TYPOGRAPHY.caption,
        }}
      >
        {summary.map((item) => (
          <span key={item.key}>
            {t(item.key)}:
            <span style={{ color: PANEL_TEXT_SECONDARY_COLOR, fontVariantNumeric: 'tabular-nums' }}> {item.value}</span>
          </span>
        ))}
      </div>
      {/* 配置子页展开时替换维度卡;关闭时还原为响应式栅格 */}
      {configOpen ? renderConfigCard(true) : null}
      <div
        ref={cardsRef}
        className="sm-cards"
        style={{
          display: configOpen ? 'none' : undefined,
          // 视图列数由用户选择:单列纵向排布,双列两列等高起点对齐;栅格过窄时双列自动回退单列
          gridTemplateColumns: effectiveColumns === 2 ? 'repeat(2, minmax(0, 1fr))' : '1fr',
        }}
      >
      {/* 本会话维度卡(最前):统计当前会话及其派生的子代理进程(子代理逐条列出,合计另见卡头) */}
      <DimensionCard
        title={t('currentProcess.title')}
        countText={t('currentProcess.count', { count: currentSessionGroups.length })}
        extraMeta={currentSessionSubagentMeta}
        groups={currentSessionGroups}
        colors={currentSessionColors}
        machine={machine}
        names={laneNames}
        t={t}
        columns={currentSessionColumns}
        sampled={currentCard.sampled}
        row={(group, index, sampled) => {
          const sample = sampled ? sampleByPid.get(group.key) : undefined
          const last = index === currentSessionGroups.length - 1
          const high = group.memoryPercent >= PANEL_HIGH_LOAD_THRESHOLD
          const label = rowLabel(group)
          return (
            <tr key={`${group.key}${sampled ? '' : '~'}${group.label}`} style={{ borderBottom: last ? 'none' : `1px solid ${PANEL_BORDER_COLOR}` }}>
              {nameCell(group, currentSessionColors[index], label, sampled)}
              {columnVisible('pid') ? <td style={{ ...dataCellStyle, fontVariantNumeric: 'tabular-nums' }}>{sample?.handle.pid ?? group.key}</td> : null}
              {columnVisible('parent') ? <td style={{ ...dataCellStyle, fontVariantNumeric: 'tabular-nums' }}>{sample?.handle.parentPid ?? (sampled ? '' : '--')}</td> : null}
              {valueCell(formatPercent(group.cpuPercent), group.cpuPercent >= cpuWarnThreshold, t('aria.usage.cpu', { name: label, value: formatPercent(group.cpuPercent) }))}
              {valueCell(formatBytes(group.memoryBytes), high)}
              {columnVisible('memoryPercent') ? valueCell(formatPercent(group.memoryPercent), high, t('aria.usage.memory', { name: label, value: formatPercent(group.memoryPercent) })) : null}
              {actionCell('current', group, label)}
            </tr>
          )
        }}
        emptyText={
          currentSessionId.length === 0
            ? t('empty.noSessionScope')
            : currentSessionGroups.length === 0 && (attributionMissed || snapshot?.degraded === true)
              ? t('empty.noAttribution')
              : t('empty.noCurrentProcesses')
        }
        ariaLabel={t('currentProcess.title')}
        open={collapsed.current !== true}
        onToggle={() => toggleCard('current')}
      />
      {/* 进程维度卡 */}
      <DimensionCard
        title={t('table.title')}
        countText={t('table.count', { count: processGroups.length })}
        groups={processGroups}
        colors={processColors}
        machine={machine}
        names={laneNames}
        t={t}
        emptyText={t('empty.noProcesses')}
        ariaLabel={t('table.ariaLabel')}
        open={collapsed.process !== true}
        onToggle={() => toggleCard('process')}
        columns={processColumns}
        sampled={processCard.sampled}
        row={(group, index, sampled) => {
          const sample = sampled ? sampleByPid.get(group.key) : undefined
          const last = index === processGroups.length - 1
          const owner = sample?.owner
          const sessionLabel = sample === undefined ? '--' : sessionLabelOf(sample)
          const high = group.memoryPercent >= PANEL_HIGH_LOAD_THRESHOLD
          return (
            <tr key={`${group.key}${sampled ? '' : '~'}${group.label}`} style={{ borderBottom: last ? 'none' : `1px solid ${PANEL_BORDER_COLOR}` }}>
              {nameCell(group, processColors[index], group.label, sampled)}
              {columnVisible('pid') ? <td style={{ ...dataCellStyle, fontVariantNumeric: 'tabular-nums' }}>{sample?.handle.pid ?? group.key}</td> : null}
              {columnVisible('parent') ? <td style={{ ...dataCellStyle, fontVariantNumeric: 'tabular-nums' }}>{sample?.handle.parentPid ?? (sampled ? '' : '--')}</td> : null}
              {columnVisible('session') ? (
                <td style={{ ...dataCellStyle, color: owner === undefined ? PANEL_TEXT_TERTIARY_COLOR : undefined }} title={sessionLabel}>
                  <span style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{sessionLabel}</span>
                </td>
              ) : null}
              {valueCell(formatPercent(group.cpuPercent), group.cpuPercent >= cpuWarnThreshold, t('aria.usage.cpu', { name: group.label, value: formatPercent(group.cpuPercent) }))}
              {valueCell(formatBytes(group.memoryBytes), high)}
              {columnVisible('memoryPercent') ? valueCell(formatPercent(group.memoryPercent), high, t('aria.usage.memory', { name: group.label, value: formatPercent(group.memoryPercent) })) : null}
              {actionCell('process', group, group.label)}
            </tr>
          )
        }}
      />
      {/* 会话维度卡 */}
      <DimensionCard
        title={t('session.title')}
        countText={t('session.count', { count: sessionCount })}
        groups={sessionGroups}
        colors={sessionColors}
        machine={machine}
        names={laneNames}
        t={t}
        emptyText={t('empty.noSessions')}
        ariaLabel={t('session.title')}
        open={collapsed.conversation !== true}
        onToggle={() => toggleCard('conversation')}
        columns={sessionColumns}
        sampled={sessionCard.sampled}
        row={(group, index, sampled) => {
          const last = index === sessionGroups.length - 1
          const label = rowLabel(group)
          const high = group.memoryPercent >= PANEL_HIGH_LOAD_THRESHOLD
          return (
            <tr key={`${group.key}${sampled ? '' : '~'}${group.label}`} style={{ borderBottom: last ? 'none' : `1px solid ${PANEL_BORDER_COLOR}` }}>
              {nameCell(group, sessionColors[index], label, sampled)}
              <td style={{ ...dataCellStyle, fontVariantNumeric: 'tabular-nums' }}>{group.count}</td>
              {valueCell(formatPercent(group.cpuPercent), group.cpuPercent >= cpuWarnThreshold, t('aria.usage.cpu', { name: label, value: formatPercent(group.cpuPercent) }))}
              {valueCell(formatBytes(group.memoryBytes), high)}
              {columnVisible('memoryPercent') ? valueCell(formatPercent(group.memoryPercent), high, t('aria.usage.memory', { name: label, value: formatPercent(group.memoryPercent) })) : null}
              {actionCell('conversation', group, label)}
            </tr>
          )
        }}
      />
      {/* 子代理维度卡:统计全部归属为子代理的进程,使子代理开销不被父会话掩盖;
          属于当前会话派生的子代理排在各行之前并带「本会话」标注 */}
      <DimensionCard
        title={t('subagent.title')}
        countText={t('subagent.count', { count: subagentGroups.length })}
        groups={subagentGroups}
        colors={subagentColors}
        machine={machine}
        names={laneNames}
        t={t}
        emptyText={t('subagent.empty')}
        ariaLabel={t('subagent.title')}
        open={collapsed.subagent !== true}
        onToggle={() => toggleCard('subagent')}
        columns={subagentColumns}
        sampled={subagentCard.sampled}
        row={(group, index, sampled) => {
          const last = index === subagentGroups.length - 1
          const label = rowLabel(group)
          const high = group.memoryPercent >= PANEL_HIGH_LOAD_THRESHOLD
          return (
            <tr key={`${group.key}${sampled ? '' : '~'}${group.label}`} style={{ borderBottom: last ? 'none' : `1px solid ${PANEL_BORDER_COLOR}` }}>
              {nameCell(group, subagentColors[index], label, sampled)}
              <td style={{ ...dataCellStyle, fontVariantNumeric: 'tabular-nums' }}>{group.count}</td>
              {valueCell(formatPercent(group.cpuPercent), group.cpuPercent >= cpuWarnThreshold, t('aria.usage.cpu', { name: label, value: formatPercent(group.cpuPercent) }))}
              {valueCell(formatBytes(group.memoryBytes), high)}
              {columnVisible('memoryPercent') ? valueCell(formatPercent(group.memoryPercent), high, t('aria.usage.memory', { name: label, value: formatPercent(group.memoryPercent) })) : null}
              {actionCell('subagent', group, label)}
            </tr>
          )
        }}
      />
      </div>
      {/* 页脚:项目与作者链接 */}
      <div style={{ color: PANEL_TEXT_TERTIARY_COLOR, textAlign: 'center', ...PANEL_TYPOGRAPHY.caption }}>
        <a href={PANEL_PROJECT_URL} target="_blank" rel="noreferrer" style={{ color: 'inherit', textDecoration: 'underline' }}>
          {PLUGIN_NAME}-v{PLUGIN_VERSION}
        </a>
        {' · '}
        <a href={PANEL_AUTHOR_URL} target="_blank" rel="noreferrer" style={{ color: 'inherit', textDecoration: 'underline' }}>
          {PANEL_AUTHOR}
        </a>
      </div>
    </div>
  )
}

/** 客户端插件名称 */
export const name = PLUGIN_NAME

/** 客户端插件依赖的服务(缺失时框架不执行 apply,故运行时无需再判空) */
export const inject = ['slots', 'locale']

/**
 * 宿主 locale 服务的最小类型面:注册字典 + 绑定命名空间。
 * 类型家为 `@deepseek-ai/dsh-client-locale`,它只承载类型用途,
 * 故不引入为 devDependency(与本插件其余 dsh 包走 type-only 引入同理)。
 */
interface LocaleRuntimeFace {
  /** 注册某命名空间全部内置语言的字典(返回注销器) */
  register(namespace: string, dictionaries: Record<string, Record<string, string>>): () => void
  /** 绑定命名空间的翻译函数(读取时取当前语言) */
  bind(namespace: string): (key: string, params?: Record<string, unknown>) => string
}

/** 注册会话区域「系统监控」tab */
export function apply(ctx: Context): void {
  // 文案字典注册进宿主 locale 服务,标签与面板文案因此跟随 dsh 界面语言
  const locale = ctx.get('locale') as unknown as LocaleRuntimeFace
  ctx.effect(() => locale.register(PANEL_LOCALE_NAMESPACE, panelDictionaries))
  const translate = locale.bind(PANEL_LOCALE_NAMESPACE)
  ctx.slots.inject('conversation.view', () => ctx.slots.register({
    name: 'conversation.view',
    id: PANEL_TAB_ID,
    order: PANEL_TAB_ORDER,
    // 声明字典命名空间:框架向组件注入 t 座位,并在语言切换时重建该座位
    locale: PANEL_LOCALE_NAMESPACE,
    label: () => translate('tab.label'),
  }, MonitorTab))
}
