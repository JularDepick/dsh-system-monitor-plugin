/*
 * 泳道配色(纯函数)
 *
 * 面板的泳道/堆叠条按语义分配颜色:主进程与宿主、子代理合计、其他应用、空闲各有固定语义色,
 * 其余成员(普通进程与会话)按顺序取「泳道预备颜色池」。
 * 预备颜色池由用户在配置中增删,数量不少于 `MIN_LANE_COLOR_POOL_SIZE`;
 * 成员数超过池容量时按取色方案处理:
 *   - `cycle`:循环复用池内颜色,绝不新增、不提醒;
 *   - `midpoint`:取相邻两色的中间色作为新预备色追加到池尾(被占用则按轮询取下一个中间色),
 *     新增色写回偏好,下次取中间色从池头继续轮询。追加而非插入中间:
 *     插入会移动既有成员的下标,池增长那一帧之后所有成员的颜色会整体位移。
 * 纯函数,不含 DOM 依赖,便于回归测试。
 * 作者:JularDepick
 */

import { DEFAULT_LANE_COLOR_POOL, LANE_COLOR_STRATEGIES, MAX_LANE_COLOR_POOL_SIZE } from '../constants'

/** 取色方案:`cycle` 循环复用,`midpoint` 自动取间色新增(取值集合由常量定义,避免多处硬编码漂移) */
export type LaneColorStrategy = (typeof LANE_COLOR_STRATEGIES)[number]

/** 取色结果:成员颜色序列、可能已增长的池、下一次取中间色的候选起点 */
export interface LaneColorPlan {
  /** 依次分配给普通成员的颜色(长度等于请求的成员数;请求数超过上界时按上界截断,调用方按取模复用) */
  colors: string[]
  /** 取色后的池(策略为 midpoint 时可能已插入新色;cycle 时原样返回) */
  pool: string[]
  /** 下一次取中间色的候选起点(池内相邻对的索引) */
  cursor: number
}

/** 十六进制颜色(3 位或 6 位,可带 `#`)→ 归一化的 `#rrggbb` 小写;非法返回 null */
export function normalizeLaneColor(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const raw = value.trim().toLowerCase()
  const match = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/.exec(raw)
  if (match === null) return null
  const body = match[1]
  const full = body.length === 3 ? body.split('').map((char) => char + char).join('') : body
  return `#${full}`
}

/**
 * 归一化泳道预备颜色池:逐项校验、去重、保底补足。
 * 合法项保留原有顺序;数量低于 `minimum` 时按默认池顺序补足(不重复);无法补足时返回默认池。
 */
export function normalizeLaneColorPool(
  value: unknown,
  fallback: readonly string[],
  minimum: number,
): string[] {
  const source = Array.isArray(value) ? value : []
  const pool: string[] = []
  for (const item of source) {
    const color = normalizeLaneColor(item)
    if (color !== null && !pool.includes(color)) pool.push(color)
  }
  if (pool.length >= minimum) return pool
  for (const item of fallback) {
    if (pool.length >= minimum) break
    const color = normalizeLaneColor(item)
    if (color !== null && !pool.includes(color)) pool.push(color)
  }
  return pool.length >= minimum ? pool : fallback.map((item) => normalizeLaneColor(item) ?? item)
}

/** 归一化取色方案:非法值回退默认方案 */
export function normalizeLaneColorStrategy(value: unknown, fallback: LaneColorStrategy): LaneColorStrategy {
  return value === 'cycle' || value === 'midpoint' ? value : fallback
}

/** 两色的中间色(按通道线性插值后四舍五入;非法输入回退第一个可解析色) */
export function mixLaneColors(a: string, b: string, ratio = 0.5): string {
  const first = normalizeLaneColor(a)
  const second = normalizeLaneColor(b)
  if (first === null && second === null) return '#000000'
  if (first === null) return second as string
  if (second === null) return first
  const channel = (offset: number): number => {
    const left = Number.parseInt(first.slice(1 + offset * 2, 3 + offset * 2), 16)
    const right = Number.parseInt(second.slice(1 + offset * 2, 3 + offset * 2), 16)
    return Math.max(0, Math.min(255, Math.round(left + (right - left) * ratio)))
  }
  const hex = [channel(0), channel(1), channel(2)].map((value) => value.toString(16).padStart(2, '0')).join('')
  return `#${hex}`
}

/**
 * 相邻两色的中间色候选(含首尾环绕对,共池长度个候选)。
 * 候选顺序即轮询顺序,起点由 `cursor` 决定。
 */
export function midpointCandidates(pool: readonly string[]): string[] {
  if (pool.length < 2) return []
  return pool.map((color, index) => mixLaneColors(color, pool[(index + 1) % pool.length]))
}

/**
 * 取一个当前不在池内的新色: 依次尝试各相邻对的多个插值比例, 命中即返回, 全被占用时返回 null。
 * 只对池尾与池首这一对插值会让新增色成为新池尾, 池尾逐步逼近池首,
 * 候选空间被自己耗尽, 表现为颜色到二三十项后加色按钮点击无反应。
 */
export function nextLaneColor(pool: readonly string[]): string | null {
  if (pool.length === 0) return null
  const ratios = [0.5, 0.25, 0.75, 0.125, 0.375, 0.625, 0.875]
  // 比例在外、相邻对在内:先取各对的中点,再逐档加密,新增色分散到池内各处而不挤在池首那一对
  for (const ratio of ratios) {
    for (let index = 0; index < pool.length; index += 1) {
      const color = mixLaneColors(pool[index], pool[(index + 1) % pool.length], ratio)
      if (!pool.includes(color)) return color
    }
  }
  return null
}

/**
 * 选择预备色:
 * 池内成员直接取对应位置的颜色;池外成员按策略处理。
 * `midpoint` 在池外逐次取中间色追加到池尾(被占用则轮询下一个候选),
 * 使返回的 `colors` 恒等于增长后池的前若干项(同一位次始终对应同一颜色);
 * 候选都被占用或池已达上限 `maxPool` 时退回循环复用,
 * 保证取色一定有结果,且池不会随成员数无限增长(上限与配置面一致)。
 */
export function planLaneColors(
  count: number,
  pool: readonly string[],
  strategy: LaneColorStrategy,
  cursor = 0,
  maxPool: number = MAX_LANE_COLOR_POOL_SIZE,
): LaneColorPlan {
  const colors: string[] = []
  // 池不足 2 色时按默认池补足:midpoint 需要至少一对相邻色,单色池的候选恒为空
  const next = normalizeLaneColorPool(pool, DEFAULT_LANE_COLOR_POOL, 2)
  let start = Number.isFinite(cursor) && cursor >= 0 ? Math.floor(cursor) : 0
  if (next.length === 0) {
    const blank = Number.isFinite(count) ? Math.min(Math.max(0, Math.floor(count)), MAX_LANE_COLOR_POOL_SIZE * 64) : 0
    return { colors: new Array(blank).fill('#94a3b8'), pool: [], cursor: 0 }
  }
  // count 一律收敛到有界整数: Infinity 会让循环永不结束,安全整数的大值同样会无界拉长数组
  const wanted = Number.isFinite(count) ? Math.min(Math.max(0, Math.floor(count)), MAX_LANE_COLOR_POOL_SIZE * 64) : 0
  for (let index = 0; index < wanted; index += 1) {
    if (index < next.length) {
      colors.push(next[index])
      continue
    }
    if (strategy === 'cycle') {
      colors.push(next[index % next.length])
      continue
    }
    if (next.length >= maxPool) {
      colors.push(next[index % next.length])
      continue
    }
    const candidates = midpointCandidates(next)
    let inserted = false
    for (let step = 0; step < candidates.length; step += 1) {
      const at = (start + step) % candidates.length
      const color = candidates[at]
      if (next.includes(color)) continue
      /*
       * 追加到池尾而不是插到成对的前一色之后:插入中间会让既有成员在池里的下标后移,
       * 池增长那一帧之后所有成员的颜色整体位移(同一进程下一秒换色,颜色不再能作标识)
       */
      next.push(color)
      colors.push(color)
      // 新增色已在池尾,候选从池头继续轮询
      start = 0
      inserted = true
      break
    }
    if (!inserted) colors.push(next[index % next.length])
  }
  return { colors, pool: next, cursor: start }
}
