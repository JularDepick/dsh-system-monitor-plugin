/*
 * 列表行留存(粘性行)
 *
 * 面板列表默认只显示本轮采样到的成员;启用留存后:
 *  - 采样过的身份在后续某轮没采样到时不移除,该行以零值继续显示;
 *  - 连续未采样达到阈值(默认 10 轮,配置范围 5 至 60)才从列表移除;
 *  - 允许用户手动移除一行,手动移除不记录到任何地方(不写本地存储,也不写服务端);
 *    该身份先缺席一轮(退出后再出现)时才自动补回,持续存活期间保持隐藏。
 * 身份口径:进程按进程名称,会话按会话标识;同一身份可能对应多行(同名多进程本轮仍逐行显示),
 * 零值行按身份聚合,代表行取权重最大者。
 * 本模块为纯逻辑,不含平台与 DOM 依赖,便于回归测试。
 * 作者:JularDepick
 */

/** 留存层的一行输入 */
export interface RetentionInput<T> {
  /** 粘性身份键(进程按名称,会话按会话标识);零值行按它聚合,故同一身份的多行只留一行 */
  key: string
  /** 行负载(渲染用;零值行沿用该身份最近一次采样到的负载) */
  row: T
  /** 代表行权重(同身份多行时取最大者作零值行的代表行) */
  weight: number
}

/** 留存层的一行输出 */
export interface RetainedRow<T> {
  /** 行负载 */
  row: T
  /** 本轮是否采样到(为假表示本轮未采样,调用方应按零值渲染该行) */
  sampled: boolean
}

/** 固定身份集合的行留存 */
export class RowRetention<T> {
  /** 身份键 → 最近一次采样到的代表行与连续未采样轮数 */
  private readonly entries = new Map<string, { row: T; misses: number }>()

  /** 被手动移除的身份(仅内存;该身份再次采样到时自动清除) */
  private readonly removed = new Set<string>()

  /** 构造留存:轮数必须为正整数(配置面另有 5 至 60 的范围校验) */
  constructor(public retainRounds: number) {
    if (!Number.isInteger(retainRounds) || retainRounds < 1) {
      throw new Error(`行留存轮数必须为正整数,收到 ${retainRounds}`)
    }
  }

  /** 当前留存的身份数(诊断与测试用) */
  get size(): number {
    return this.entries.size
  }

  /** 某身份是否处于手动移除状态(诊断与测试用) */
  isRemoved(key: string): boolean {
    return this.removed.has(key)
  }

  /**
   * 推进一轮,返回本轮应显示的行:
   * 本轮采样到的行在前(保持传入顺序),未采样的零值行按身份首次出现顺序在后;
   * 未采样行连续达到 `retainRounds` 轮即从留存中移除。
   */
  advance(current: readonly RetentionInput<T>[]): RetainedRow<T>[] {
    const present = new Set<string>()
    const representative = new Map<string, RetentionInput<T>>()
    for (const item of current) {
      present.add(item.key)
      const best = representative.get(item.key)
      if (best === undefined || item.weight > best.weight) representative.set(item.key, item)
    }
    /*
     * 手动移除的标记要保留到该身份真正缺席一轮之后才清除:
     * 每轮一见到就清除的话,对持续存活的进程来说移除按钮在下一轮即失效,
     * 而对用户最想隐藏的正是这类长期运行的进程
     */
    for (const key of [...this.removed]) {
      if (present.has(key)) continue
      /*
       * 退出后的那一轮同时丢掉留存条目:只清标记的话,条目还在 entries 里,
       * 它会以「本轮未采样」的零值行再出现最多 retainRounds 轮,与手动移除的语义相反
       */
      this.removed.delete(key)
      this.entries.delete(key)
    }
    for (const [key, item] of representative) this.entries.set(key, { row: item.row, misses: 0 })
    for (const [key, entry] of [...this.entries]) {
      if (present.has(key)) continue
      entry.misses += 1
      if (entry.misses >= this.retainRounds) this.entries.delete(key)
    }

    const rows: RetainedRow<T>[] = []
    for (const item of current) {
      if (this.removed.has(item.key)) continue
      rows.push({ row: item.row, sampled: true })
    }
    for (const [key, entry] of this.entries) {
      if (present.has(key) || this.removed.has(key)) continue
      rows.push({ row: entry.row, sampled: false })
    }
    return rows
  }

  /** 手动移除一个身份(不持久化;该身份再次被采样到时自动补回) */
  remove(key: string): void {
    this.removed.add(key)
    this.entries.delete(key)
  }
}
