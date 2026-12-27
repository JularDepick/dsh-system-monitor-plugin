/*
 * 进程资源采集器
 *
 * 按轮询间隔采集 dsh 进程树与 Agent 已汇报句柄的资源占用:
 * Windows 经 PowerShell 查询系统进程快照(CIM 为主,Get-Process 为降级),
 * Linux(含 WSL)经 /proc 文件系统读取,macOS 与其余类 Unix 平台经 ps 读取;
 * CPU 占用率以相邻两次采样的累计 CPU 时间差分计算,
 * 内存换算为 GB 与系统总量百分比。
 * 数据仅供 UI 面板展示,不暴露给 dsh 使用。
 * 作者:JularDepick
 */

import { execFile } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { availableParallelism, cpus, freemem, totalmem } from 'node:os'
import { join } from 'node:path'
import { INSTANCE_TOKEN_TOLERANCE_MS, LINUX_CLK_TCK, MAX_REPORTED_HANDLES, QUERY_TIMEOUT_MS, REPORTED_HANDLE_GRACE_ROUNDS } from '../constants'
import type { MonitorSnapshot, ProcessHandle, ProcessOwner, ProcessRecord, ResourceSample } from './types'

import { readCgroupLimits, type CgroupLimits } from './cgroup'
import { resolveClkTck } from './clock-ticks'

/** 系统进程查询器接口(便于注入假实现测试) */
export interface ProcessQuery {
  /** 查询全部系统进程记录,失败时抛出 */
  query(): Promise<ProcessRecord[]>
  /** 最近一次查询是否走降级来源(未查询或首选来源成功时为 false) */
  readonly degraded: boolean
  /** 最近一次查询中读到但无权读取的进程数(平台无法判定时为 0) */
  readonly unreadable?: number
}

/**
 * 执行 PowerShell 脚本并返回输出文本与子进程标识。
 * 查询进程本身也会出现在它自己的枚举结果里,故由调用方按该标识剔除。
 */
function runPowershell(script: string): Promise<{ text: string; pid: number | undefined }> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { windowsHide: true, timeout: QUERY_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8' },
      (error, stdout) => {
        if (error) reject(error)
        else resolve({ text: stdout, pid: child.pid })
      },
    )
  })
}

/**
 * 剔除查询进程自身及其后代:查询进程是本次采集派生的工具进程, 不属于被监控对象;
 * 它的后代(Windows 上 PowerShell 起的 conhost 之类)同样是采集开销,
 * 留在枚举结果里会被计进「其他应用」的 CPU 与内存。
 */
function dropSampler(records: ProcessRecord[], samplerPid: number | undefined): ProcessRecord[] {
  if (samplerPid === undefined) return records
  const children = new Map<number, number[]>()
  for (const record of records) {
    if (record.parentPid === null) continue
    const list = children.get(record.parentPid)
    if (list === undefined) children.set(record.parentPid, [record.pid])
    else list.push(record.pid)
  }
  const dropped = new Set<number>([samplerPid])
  const queue: number[] = [samplerPid]
  while (queue.length > 0) {
    const pid = queue.pop() as number
    for (const child of children.get(pid) ?? []) {
      if (dropped.has(child)) continue
      dropped.add(child)
      queue.push(child)
    }
  }
  return records.filter((record) => !dropped.has(record.pid))
}

/**
 * CPU 差分基准键:把基准绑定到该进程实例(pid 加实例令牌),否则退回仅按 pid。
 * 系统回收 pid 后会分配给新进程,仅按 pid 记账会把上一进程的累计 CPU 时间
 * 当成新进程的基准,从而出现负差被截零或首个窗口的虚假占用。
 *
 * 键里的令牌取平台的 `instanceToken`(Linux 启动节拍数, Windows 规范化启动毫秒),
 * 必须是逐轮不变的量;没有该字段时退回 `startTimeMs`,而采集器会为这类平台
 * (macOS 与其余类 Unix)另存首轮观测值,避免推算值抖动让基准每轮失配。
 */
export function baselineKey(record: ProcessRecord): string {
  if (record.instanceToken !== undefined) return `${record.pid}@${record.instanceToken}`
  return record.startTimeMs === undefined ? String(record.pid) : `${record.pid}@${record.startTimeMs}`
}

/**
 * 解析平台给出的进程创建时刻(导出以便纯函数测试)。
 * 兼容四种形态:已是毫秒数;PowerShell 5.1 的 `\/Date(毫秒)\/`(可带时区偏移);
 * PowerShell 5.1 ConvertTo-Json 对 DateTime 生成的 `{ value, DateTime }` 对象;
 * PowerShell 7 的 ISO 8601 文本。缺失或不可解析时返回 undefined。
 */
export function parseCimDate(value: unknown): number | undefined {
  let raw: unknown = value
  if (typeof raw === 'object' && raw !== null) {
    const wrapped = raw as { value?: unknown; Value?: unknown; DateTime?: unknown }
    raw = wrapped.value ?? wrapped.Value ?? wrapped.DateTime
  }
  if (typeof raw === 'number') return Number.isFinite(raw) && raw > 0 ? raw : undefined
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (trimmed.length === 0) return undefined
  // PowerShell 5.1 的 ConvertTo-Json 会把 DateTime 写成 JSON 转义后的 `\/Date(毫秒)\/`
  const wrapped = /^\\?\/?Date\((-?\d+)(?:[+-]\d{4})?\)\\?\/?$/.exec(trimmed)
  if (wrapped !== null) {
    const ms = Number(wrapped[1])
    return Number.isFinite(ms) && ms > 0 ? ms : undefined
  }
  const parsed = Date.parse(trimmed)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined
}

/** 解析 PowerShell 输出的 JSON 进程列表(单对象时包装为数组;导出以便纯函数测试) */
export function parseRecords(text: string): ProcessRecord[] {
  // 去掉 UTF-8 BOM:PowerShell 重定向输出可能带 BOM,直接 JSON.parse 会整轮失败并退到降级链
  const data = JSON.parse(text.replace(/^\uFEFF/, '')) as unknown
  const list = Array.isArray(data) ? data : [data]
  return list
    .filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
    // pid 0 是 System Idle Process, 其累计 CPU 时间就是整机空闲时间:
    // 计入「其他应用」会让空闲恒为 0、其他应用恒等于整机占用, 故与 ps 链一致按 pid 大于 0 过滤
    .filter((item) => Number.isInteger(item.ProcessId) && (item.ProcessId as number) > 0)
    .map((item) => {
      const cpuReadable = typeof item.cpu === 'number' && Number.isFinite(item.cpu)
      const record: ProcessRecord = {
        pid: item.ProcessId as number,
        parentPid: Number.isInteger(item.ParentProcessId) ? (item.ParentProcessId as number) : null,
        name: typeof item.Name === 'string' ? item.Name : String(item.ProcessId),
        cpuSeconds: cpuReadable ? (item.cpu as number) : 0,
        workingSetBytes: typeof item.WorkingSetSize === 'number' && item.WorkingSetSize > 0 ? item.WorkingSetSize : 0,
        ...(cpuReadable ? {} : { cpuUnreadable: true }),
      }
      const startTimeMs = parseCimDate(item.CreationDate)
      if (startTimeMs === undefined) return record
      // 令牌统一为规范化启动毫秒,使 CIM 与 Get-Process 对同一进程得到同一实例标识
      return { ...record, startTimeMs, instanceToken: String(startTimeMs) }
    })
}

/** CIM 主查询:一次取得全量进程的标识、父子关系、累计 CPU 时间与工作集 */
class CimProcessQuery implements ProcessQuery {
  /** 首选来源,不视为降级 */
  readonly degraded = false

  async query(): Promise<ProcessRecord[]> {
    const script = [
      "$ErrorActionPreference = 'Stop'",
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
      // cpu 必须保留原始的 $null: $null + $null 在 PowerShell 里得 0, 折成数字会让解析侧
      // 当成「读到 0」而记住基准, 一旦读数恢复就把整段生命周期算进一个窗口(面板出现一次极大峰值)
      'Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name, CreationDate, @{n=\'cpu\';e={if ($null -eq $_.UserModeTime -or $null -eq $_.KernelModeTime) { $null } else { ($_.UserModeTime + $_.KernelModeTime) / 10000000 }}}, WorkingSetSize | ConvertTo-Json -Compress',
    ].join('\n')
    const { text, pid } = await runPowershell(script)
    return dropSampler(parseRecords(text), pid)
  }
}

/** 降级查询:Get-Process 全量,无父子关系(父进程标识置空) */
class GetProcessQuery implements ProcessQuery {
  /** 独立使用时即降级来源,由回退链标注整体状态 */
  readonly degraded = true

  async query(): Promise<ProcessRecord[]> {
    const script = [
      "$ErrorActionPreference = 'Stop'",
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
      // cpu 保留原始的 $null(不要折成 0): 折成 0 会让解析侧当成「读到 0」而记住基准,
      // 下一轮读到真实累计值就把整段生命周期算进一个窗口,面板出现一次极大峰值
      // CreationDate 取 StartTime(无权访问的进程会抛错, 故逐项 try): 降级链也必须给出启动时刻,
      // 否则降级/恢复切换那一轮差分基准键从 pid@启动时刻 退化成 pid, 全机 CPU 读数归零
      "Get-Process | Select-Object @{n='ProcessId';e={$_.Id}}, @{n='ParentProcessId';e={$null}}, Name, @{n='cpu';e={try { $_.CPU } catch { $null }}}, @{n='CreationDate';e={try { $_.StartTime } catch { $null }}}, @{n='WorkingSetSize';e={if ($null -eq $_.WorkingSet64) { 0 } else { $_.WorkingSet64 }}} | ConvertTo-Json -Compress",
    ].join('\n')
    const { text, pid } = await runPowershell(script)
    return dropSampler(parseRecords(text), pid)
  }
}

/** 依次尝试查询器,全部失败时抛出最后一个错误 */
class FallbackProcessQuery implements ProcessQuery {
  /** 最近一次成功查询的索引(未成功为 -1) */
  private lastIndex = -1
  /** 最近一次成功查询源报告的无权读取数量 */
  private lastUnreadable = 0

  /** 最近一次查询是否走降级来源(首选索引 0 之外均视为降级) */
  get degraded(): boolean {
    return this.lastIndex > 0
  }

  /** 最近一次成功查询源报告的不可读进程数 */
  get unreadable(): number {
    return this.lastUnreadable
  }

  /** 构造回退查询器 */
  constructor(private readonly queries: ProcessQuery[]) {}

  async query(): Promise<ProcessRecord[]> {
    let lastError: unknown
    for (let index = 0; index < this.queries.length; index += 1) {
      const query = this.queries[index]
      try {
        const records = await query.query()
        this.lastIndex = index
        this.lastUnreadable = query.unreadable ?? 0
        return records
      } catch (error) {
        lastError = error
      }
    }
    throw lastError
  }
}

/** Linux 查询:/proc 文件系统读取(可注入根路径便于测试) */
export class LinuxProcQuery implements ProcessQuery {
  /** 首选来源,不视为降级 */
  readonly degraded = false

  /** 最近一次查询中因权限不足被跳过的进程数 */
  private unreadableCount = 0

  /** 构造 Linux 查询器:时钟节拍默认走探测与缓存(非 Linux 或探测不可信时为常量兜底) */
  constructor(private readonly root = '/proc', private readonly clkTck: number = resolveClkTck(root)) {}

  /** 最近一次查询中因权限不足被跳过的进程数(读不到的进程不会被计入任何一侧) */
  get unreadable(): number {
    return this.unreadableCount
  }

  /**
   * 进程显示名:取 `/proc/<pid>/cmdline` 首个参数的文件名。
   * `stat` 的 comm 是**线程名**而非程序名,Node 一类运行时会把它改成 `MainThread`,
   * 面板上整排宿主进程就都成了同一个无意义的名字;cmdline 给出的才是可执行文件名
   * (`node`,`bash`,`systemd-run`),与 `ps` 的观感一致。
   * cmdline 为空(内核线程,僵尸)或读不到时退回 comm,两者都空则退回 pid。
   */
  private readName(pid: number, comm: string): string {
    try {
      const raw = readFileSync(join(this.root, String(pid), 'cmdline'), 'utf8')
      const argv0 = raw.split('\0')[0]?.trim() ?? ''
      const base = argv0.length > 0 ? executableBaseName(argv0) : ''
      if (base.length > 0) return base
    } catch {
      // 进程已退出或无权限:退回 comm
    }
    return comm.length > 0 ? comm : String(pid)
  }

  async query(): Promise<ProcessRecord[]> {
    const records: ProcessRecord[] = []
    const bootTimeMs = this.readBootTimeMs()
    let unreadable = 0
    for (const entry of readdirSync(this.root)) {
      if (!/^\d+$/.test(entry)) continue
      const pid = Number(entry)
      try {
        records.push(this.readProcess(pid, bootTimeMs))
      } catch (error) {
        // 单个进程读取失败(权限或退出竞态)时跳过,不中断整体;
        // 只有权限不足才计入不可读数量,进程已退出(ENOENT)属正常竞态
        const code = (error as NodeJS.ErrnoException).code
        if (code === 'EACCES' || code === 'EPERM') unreadable += 1
      }
    }
    this.unreadableCount = unreadable
    return records
  }

  /** 系统启动时刻(epoch 毫秒):由 `/proc/uptime` 与当前时刻推出;不可读时返回 undefined */
  private readBootTimeMs(): number | undefined {
    try {
      const uptime = readFileSync(join(this.root, 'uptime'), 'utf8')
      const seconds = Number(uptime.trim().split(/\s+/)[0])
      if (!Number.isFinite(seconds) || seconds < 0) return undefined
      return Date.now() - seconds * 1000
    } catch {
      return undefined
    }
  }

  /** 读取单个进程记录 */
  private readProcess(pid: number, bootTimeMs: number | undefined): ProcessRecord {
    const dir = join(this.root, String(pid))
    const stat = readFileSync(join(dir, 'stat'), 'utf8')
    const nameStart = stat.indexOf('(')
    const nameEnd = stat.lastIndexOf(')')
    const tail = stat.slice(nameEnd + 2).trim().split(/\s+/)
    // tail 自 stat 第 3 字段起:第 4 字段父进程标识、第 14 字段用户态时间、
    // 第 15 字段内核态时间、第 22 字段自启动以来的节拍数(tail 下标即字段号减 3)
    const parentPid = Number(tail[1])
    const utime = Number(tail[11])
    const stime = Number(tail[12])
    const startTicks = Number(tail[19])
    const status = readFileSync(join(dir, 'status'), 'utf8')
    const rssMatch = /^VmRSS:\s+(\d+)\s+kB$/m.exec(status)
    const cpuReadable = Number.isFinite(utime) && Number.isFinite(stime)
    const record: ProcessRecord = {
      pid,
      parentPid: Number.isInteger(parentPid) ? parentPid : null,
      name: this.readName(pid, stat.slice(nameStart + 1, nameEnd).trim()),
      /*
       * 累计时间读不出数值时按 0 计并标为不可读:采集器据此丢弃该轮基准,
       * 否则下一轮读到真实累计值会把整段生命周期算进一个窗口(面板出现一次极大峰值)
       */
      cpuSeconds: cpuReadable ? (utime + stime) / this.clkTck : 0,
      workingSetBytes: rssMatch ? Number(rssMatch[1]) * 1024 : 0,
      ...(cpuReadable ? {} : { cpuUnreadable: true }),
    }
    if (!Number.isFinite(startTicks) || startTicks < 0) return record
    const withToken: ProcessRecord = { ...record, instanceToken: String(startTicks) }
    if (bootTimeMs === undefined) return withToken
    return { ...withToken, startTimeMs: bootTimeMs + (startTicks / this.clkTck) * 1000 }
  }
}

/** 未适配平台占位查询:加载不失败,查询时报错由采集器记录 */
class UnsupportedQuery implements ProcessQuery {
  /** 无降级语义 */
  readonly degraded = false

  /** 构造占位查询器 */
  constructor(private readonly platform: NodeJS.Platform) {}

  async query(): Promise<ProcessRecord[]> {
    throw new Error(`尚未实现:${this.platform} 平台进程采集`)
  }
}

/** 执行 ps 并返回输出文本与子进程标识(macOS 采集;ps 也会出现在自己的输出里,由调用方剔除) */
function runPs(args: readonly string[]): Promise<{ text: string; pid: number | undefined }> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'ps',
      [...args],
      { timeout: QUERY_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8' },
      (error, stdout) => {
        if (error) reject(error)
        else resolve({ text: stdout, pid: child.pid })
      },
    )
  })
}

/** ps 累计 CPU 时间字段格式([[dd-]hh:]mm:ss,秒可带小数) */
const PS_TIME_PATTERN = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/

/** 解析 ps 的累计 CPU 时间字段([[dd-]hh:]mm:ss)为秒(导出以便纯函数测试) */
export function parseCpuSeconds(text: string): number {
  const match = PS_TIME_PATTERN.exec(text.trim())
  if (match === null) return 0
  const days = Number(match[1] ?? 0)
  const hours = Number(match[2] ?? 0)
  const minutes = Number(match[3] ?? 0)
  const seconds = Number(match[4] ?? 0)
  return days * 86400 + hours * 3600 + minutes * 60 + seconds
}

/**
 * 解析 ps 的已运行时长字段(etime,格式与累计时间同为 `[[dd-]hh:]mm:ss`)为秒;
 * 不可解析时返回 null(与 `parseCpuSeconds` 的零值语义区分开,启动时刻不能拿 0 兜底)。
 */
export function parseElapsedSeconds(text: string): number | null {
  const trimmed = text.trim()
  if (!PS_TIME_PATTERN.test(trimmed)) return null
  return parseCpuSeconds(trimmed)
}

/**
 * 取可执行文件名:macOS 的 `comm` 对图形应用会给出完整可执行路径,
 * 取末段便于面板按名称展示(不含路径时原样返回)。
 */
function executableBaseName(name: string): string {
  const trimmed = name.trim()
  const slash = trimmed.lastIndexOf('/')
  if (slash < 0) return trimmed
  const base = trimmed.slice(slash + 1)
  return base.length > 0 ? base : trimmed
}

/**
 * 解析 macOS ps 输出:字段顺序由调用方给定,名称固定放在最后。
 * 注意不能用 `split(sep, limit)` 取名称——它只截断元素个数,余下内容会被丢弃;
 * 故先整行按空白切开,再把布局字段之后的余下字段拼回名称(进程名可含空格)。
 * `stats.unreadable` 累计布局字段给出非数值(如 `-`,空)的记录数,供面板标注部分不可读。
 */
export function parsePsRecords(
  text: string,
  layout: readonly ('pid' | 'ppid' | 'time' | 'rss' | 'etime')[],
  stats?: { unreadable: number },
  nowMs: number = Date.now(),
): ProcessRecord[] {
  const records: ProcessRecord[] = []
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (trimmed.length === 0) continue
    const fields = trimmed.split(/\s+/)
    if (fields.length <= layout.length) continue
    const pid = Number(fields[0])
    if (!Number.isInteger(pid) || pid <= 0) continue
    let parentPid: number | null = null
    let cpuSeconds = 0
    let cpuUnreadable = false
    let workingSetBytes = 0
    let startTimeMs: number | undefined
    // 不可读计数按「进程数」计,不按字段数计(同一进程多个字段不可读仍只算一个不可读进程)
    let unreadableField = false
    layout.forEach((field, index) => {
      const value = fields[index]
      if (field === 'ppid') {
        const parsed = Number(value)
        if (Number.isInteger(parsed) && parsed > 0) parentPid = parsed
        else {
          parentPid = null
          if (!/^\d+$/.test(value)) unreadableField = true
        }
      } else if (field === 'time') {
        if (PS_TIME_PATTERN.test(value)) cpuSeconds = parseCpuSeconds(value)
        else {
          cpuUnreadable = true
          unreadableField = true
        }
      } else if (field === 'etime') {
        // ps 只给已运行时长,故启动时刻由采样时刻反推(解析不了时不猜值)
        const elapsed = parseElapsedSeconds(value)
        if (elapsed !== null) startTimeMs = nowMs - elapsed * 1000
        else unreadableField = true
      } else if (field === 'rss') {
        const kb = Number(value)
        if (Number.isFinite(kb) && kb > 0) workingSetBytes = kb * 1024
        else if (!/^\d+$/.test(value)) unreadableField = true
      }
    })
    if (unreadableField && stats) stats.unreadable += 1
    const record: ProcessRecord = {
      pid,
      parentPid,
      name: executableBaseName(fields.slice(layout.length).join(' ') || String(pid)),
      cpuSeconds,
      workingSetBytes,
      ...(cpuUnreadable ? { cpuUnreadable: true } : {}),
    }
    records.push(startTimeMs === undefined ? record : { ...record, startTimeMs })
  }
  return records
}

/**
 * 组装 ps 的字段参数。
 * BSD 系(macOS 与各 BSD)用 `field=` 抑制表头;SVR4 系(SunOS, AIX)的 `ps -o` 只认逗号分隔的字段名,
 * 带 `=` 的写法会以未知输出格式直接非零退出 —— 两条查询链因此都会失败, 面板永久读成数据源不可用。
 * 表头行由 `parsePsRecords` 跳过(首个字段不是正整数)。
 */
function psArgs(full: boolean): string[] {
  const svr4 = process.platform === 'sunos' || process.platform === 'aix'
  if (full) {
    return svr4 ? ['-eo', 'pid,ppid,time,rss,etime,comm'] : ['-axo', 'pid=,ppid=,time=,rss=,etime=,comm=']
  }
  return svr4 ? ['-eo', 'pid,rss,comm'] : ['-axo', 'pid=,rss=,comm=']
}

/** 类 Unix 查询:ps 全量进程(含父子关系、累计 CPU 时间与常驻内存;macOS 与各 BSD,Solaris,AIX 共用) */
export class UnixPsQuery implements ProcessQuery {
  /** 首选来源,不视为降级 */
  readonly degraded = false

  /** 最近一次查询中布局字段不可解析的记录数(权限受限的进程表现为字段缺失) */
  private unreadableCount = 0

  /** 最近一次查询中布局字段不可解析的记录数 */
  get unreadable(): number {
    return this.unreadableCount
  }

  async query(): Promise<ProcessRecord[]> {
    const { text, pid } = await runPs(psArgs(true))
    const stats = { unreadable: 0 }
    const records = parsePsRecords(text, ['pid', 'ppid', 'time', 'rss', 'etime'], stats)
    this.unreadableCount = stats.unreadable
    return dropSampler(records, pid)
  }
}

/** 类 Unix 降级查询:ps 去父子关系与累计 CPU 时间(父进程置空、CPU 时间不可读,由回退链标注降级) */
export class UnixPsSimpleQuery implements ProcessQuery {
  /** 独立使用时即降级来源 */
  readonly degraded = true

  async query(): Promise<ProcessRecord[]> {
    const { text, pid } = await runPs(psArgs(false))
    // 该命令链拿不到累计 CPU 时间:整批标为不可读,采集器因此不会为它们保留基准,
    // 回到首选链时也不会把降级期间的累计值当成一个窗口的增量(否则出现一次极大 CPU 峰值)
    return dropSampler(parsePsRecords(text, ['pid', 'rss']), pid).map((record) => ({ ...record, cpuUnreadable: true }))
  }
}

/**
 * 按运行时平台创建查询链:Windows 用 PowerShell 回退链,Linux(含 WSL)用 /proc,
 * macOS 与其余类 Unix 平台(各 BSD,Solaris,AIX)共用 ps 链,未覆盖的平台为占位实现。
 */
export function createPlatformQuery(): ProcessQuery {
  switch (process.platform) {
    case 'win32':
      return new FallbackProcessQuery([new CimProcessQuery(), new GetProcessQuery()])
    case 'linux':
      return new LinuxProcQuery()
    case 'darwin':
    case 'freebsd':
    case 'openbsd':
    case 'netbsd':
    case 'sunos':
    case 'aix':
      return new FallbackProcessQuery([new UnixPsQuery(), new UnixPsSimpleQuery()])
    default:
      return new UnsupportedQuery(process.platform)
  }
}

/** 操作系统显示名(Linux 识别发行版与版本,类 Unix 平台给出通用名) */
export function resolvePlatformLabel(): string {
  if (process.platform === 'win32') return 'Windows'
  if (process.platform === 'darwin') return 'macOS'
  if (process.platform === 'freebsd') return 'FreeBSD'
  if (process.platform === 'openbsd') return 'OpenBSD'
  if (process.platform === 'netbsd') return 'NetBSD'
  if (process.platform === 'sunos') return 'SunOS'
  if (process.platform === 'aix') return 'AIX'
  if (process.platform === 'linux') {
    try {
      const osRelease = readFileSync('/etc/os-release', 'utf8')
      const pretty = /^PRETTY_NAME="?([^"\n]+)"?$/m.exec(osRelease)
      if (pretty) return pretty[1].trim()
      const name = /^NAME="?([^"\n]+)"?$/m.exec(osRelease)
      const version = /^VERSION_ID="?([^"\n]+)"?$/m.exec(osRelease)
      if (name) return version ? `${name[1].trim()} ${version[1].trim()}` : name[1].trim()
    } catch {
      // /etc/os-release 不可读时按通用 Linux 处理
    }
    return 'Linux'
  }
  return process.platform
}

/**
 * 系统报告的空闲内存(字节)。
 * Linux 的 os.freemem() 取 sysinfo.freeram(不含可回收页缓存),把它当「空闲」会让
 * 「其他应用」把内核页缓存一并算进去,空闲读数因此远小于实际可回收量;
 * 故 Linux 优先读 /proc/meminfo 的 MemAvailable(含可回收量),读不到再退回 os.freemem()。
 */
function availableMemoryBytes(): number {
  if (process.platform === 'linux') {
    try {
      const meminfo = readFileSync('/proc/meminfo', 'utf8')
      const match = /^MemAvailable:\s+(\d+)\s+kB$/m.exec(meminfo)
      if (match !== null) {
        const bytes = Number(match[1]) * 1024
        if (Number.isFinite(bytes) && bytes >= 0) return bytes
      }
    } catch {
      // /proc/meminfo 不可读:退回 os.freemem()
    }
  }
  return freemem()
}

/** 解析 Linux Cpus_allowed_list(如 0-3,8,10-11)为可用逻辑处理器数;非法时返回 null */
export function parseCpuListCount(text: string): number | null {
  const trimmed = text.trim()
  if (trimmed.length === 0) return null
  let count = 0
  for (const part of trimmed.split(',')) {
    const match = /^(\d+)(?:-(\d+))?$/.exec(part)
    if (match === null) return null
    const start = Number(match[1])
    const end = match[2] === undefined ? start : Number(match[2])
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start) return null
    count += end - start + 1
  }
  return count > 0 ? count : null
}

/**
 * 当前进程可用的逻辑处理器数:Linux 读 Cpus_allowed_list(反映 cpuset/affinity,不被 cgroup CPU 配额向下取整);
 * 其它平台用 availableParallelism;读取失败时 Linux 回退在线逻辑处理器数。
 */
function availableCpuCount(): number {
  if (process.platform === 'linux') {
    try {
      const status = readFileSync('/proc/self/status', 'utf8')
      const match = /^Cpus_allowed_list:\s*(\S+)/m.exec(status)
      const count = match === null ? null : parseCpuListCount(match[1])
      if (count !== null) return Math.max(1, count)
    } catch {
      // /proc/self/status 不可读:回退在线逻辑处理器数
    }
    return Math.max(1, cpus().length)
  }
  return Math.max(1, availableParallelism())
}

/** 进程资源采集器 */
export class ProcessCollector {
  /** 可用逻辑处理器数量(受 affinity/cpuset 限制,但不被 cgroup CPU 配额向下取整,至少按 1 计) */
  private readonly cpuCount = availableCpuCount()
  /** 系统物理内存总量(字节) */
  private readonly totalMemoryBytes = totalmem()
  /** 生效的 CPU 配额核数(小于可用核数时才生效;每轮刷新) */
  private cpuQuotaCores: number | null = null
  /** CPU 百分比分母:有配额按配额核数,否则按可用逻辑处理器数 */
  private cpuDenominator = this.cpuCount
  /** 生效的内存配额(小于可见物理内存时才生效;每轮刷新) */
  private memoryQuotaBytes: number | null = null
  /** 内存百分比分母:有配额按配额,否则按可见物理内存总量 */
  private memoryDenominator = this.totalMemoryBytes
  /** Agent 汇报句柄(按 pid 合并) */
  private readonly reported = new Map<number, ProcessHandle>()
  /** 汇报句柄绑定的实例令牌(pid → 令牌;令牌变化即作废该句柄,避免 pid 复用后沿用旧名称) */
  private readonly reportedTokens = new Map<number, string>()
  /**
   * 汇报句柄本轮未能从平台枚举中读到的连续轮数(pid → 次数)。
   * 单轮读不到就丢会让一次权限不足或降级查询把句柄永久丢掉(回执却已告知「已纳入监控」),
   * 故宽限 `REPORTED_HANDLE_GRACE_ROUNDS` 轮,期间每轮重新尝试匹配。
   */
  private readonly reportedMisses = new Map<number, number>()
  /** 各进程实例的上一轮累计 CPU 时间(键见 `baselineKey`,秒) */
  private readonly lastCpu = new Map<string, number>()
  /**
   * 平台只给出可推算启动时刻时, 首轮观测值固定下来的实例令牌(pid → 令牌)。
   * macOS 与其余类 Unix 平台的 ps 只给已运行时长, 反推的启动时刻逐轮抖动,
   * 不能直接进差分键, 否则 CPU 恒为 0。
   */
  private readonly instanceTokens = new Map<number, { token: string; baseMs: number }>()
  /**
   * 最近一次采样的单调时钟刻度(纳秒)。
   * CPU 差分窗口长度取单调时钟:墙钟被回拨时窗口会变成负数(本轮读数归零且基准照样被覆盖,
   * 那段增量就此丢失),休眠唤醒后又会被拉成小时级而把读数摊薄成 0。
   */
  private lastSampleMark: bigint | null = null
  /** 是否有采集轮询在执行中(查询慢于轮询间隔时跳过本轮,不并发重入) */
  private polling = false
  /** 首份快照就绪的兑现器(产出首份快照时置空) */
  private firstSampleResolve: (() => void) | null = null
  /** 首份快照就绪信号:数据端点据此等待,避免先返回占位快照 */
  private readonly firstSample = new Promise<void>((resolve) => {
    this.firstSampleResolve = resolve
  })
  /** 最近一次快照(查询失败时保留旧值) */
  private snapshot: MonitorSnapshot | null = null
  /** 最近一次查询失败原因(诊断用) */
  private lastError: string | null = null
  /** 平台显示名(首次采样时解析一次并缓存;Linux 上要读 /etc/os-release,不必每轮读) */
  private platformLabel: string | null = null

  /**
   * 刷新运行环境自身的 cgroup 配额:运行期调额后下一轮采样即生效。
   * 只读本环境可见的配额,不穿透宿主机;读取失败保留上一轮值。
   */
  private refreshQuotas(): void {
    try {
      const limits = this.readQuotaLimits()
      // CPU 配额正数且不大于可用核数时生效(等于可用核数也如实展示配额);超过可用核数属无效上限
      this.cpuQuotaCores = limits.cpuQuotaCores !== null && limits.cpuQuotaCores > 0 && limits.cpuQuotaCores <= this.cpuCount
        ? limits.cpuQuotaCores
        : null
      this.cpuDenominator = this.cpuQuotaCores ?? this.cpuCount
      this.memoryQuotaBytes = limits.memoryLimitBytes !== null && limits.memoryLimitBytes < this.totalMemoryBytes
        ? limits.memoryLimitBytes
        : null
      this.memoryDenominator = this.memoryQuotaBytes ?? this.totalMemoryBytes
    } catch {
      // 配额读取异常沿用上一轮值,不中断采集
    }
  }

  /** 构造采集器 */
  constructor(
    /** 采集轮询间隔(毫秒) */
    public readonly pollInterval: number,
    /** dsh 根进程标识 */
    private readonly rootPid: number,
    /** 系统进程查询器 */
    private readonly query: ProcessQuery = createPlatformQuery(),
    /**
     * 归属解析器:按当前采样进程集合与父子关系给出「进程 → 会话」归属(缺省时不解析,样本无 owner);
     * `held` 给出本轮未采样到但仍需保活的 pid(汇报句柄宽限期内),让解析器保留其会话归属
     */
    private readonly resolveOwners: (
      pids: readonly number[],
      parents: ReadonlyMap<number, number | null>,
      instances: ReadonlyMap<number, string>,
      held: readonly number[],
    ) => Map<number, ProcessOwner> = () => new Map(),
    /** 汇报句柄归属同步:句柄并入监控集合时把其会话标注告知归属解析器 */
    private readonly onReported: (handle: ProcessHandle) => void = () => {},
    /** cgroup 配额读取器(测试可注入;默认读取真实 /proc/self/cgroup 与 /sys/fs/cgroup) */
    private readonly readQuotaLimits: () => CgroupLimits = readCgroupLimits,
  ) {
    this.refreshQuotas()
  }

  /**
   * 执行一轮采集,失败不影响既有快照。
   * 采集期间不重入:平台查询慢于轮询间隔时跳过本轮,
   * 避免查询进程层层叠加,也避免多轮差分基准交错。
   */
  async poll(): Promise<void> {
    if (this.polling) return
    this.polling = true
    try {
      /*
       * 窗口起点取查询发起时刻:累计 CPU 时间是在查询过程中读到的,
       * 若等查询结束才取刻度,窗口会短于真实增量窗口,查询越慢读数越偏大
       */
      const startedAt = process.hrtime.bigint()
      this.advance(await this.query.query(), startedAt)
      this.lastError = null
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error)
    } finally {
      this.polling = false
    }
  }

  /**
   * 取一条记录的差分基准键:平台给出的实例令牌优先;
   * 平台只给可推算启动时刻时,把首次观测到的该值缓存下来当令牌用,避免逐轮抖动让基准失配。
   */
  private baselineKeyOf(record: ProcessRecord): string {
    const cached = this.instanceTokens.get(record.pid)
    /*
     * 启动时刻是唯一跨查询源可比的观测值:首选源(CIM 的 CreationDate)与降级源
     * (Get-Process 的 StartTime)时点相同而序列化文本不同,各平台推算值也有毫秒级抖动,
     * 故一律按启动时刻在容差内匹配已缓存的令牌,使同一进程在切换查询源时键保持不变
     * (键一变,该轮 lastCpu 全部失配,全机 CPU 读数会被读成 0)
     */
    if (record.startTimeMs !== undefined) {
      const startMs = record.startTimeMs
      /*
       * 容差匹配只用于吸收跨源序列化差异与推算抖动;
       * 若本轮拿到原生令牌或规范化时间令牌且与缓存令牌不同,那是明确的新实例(pid 已被复用),
       * 此时沿用旧令牌会让锚点与归属缓存一起漏作废,必须立即换键
       */
      const tokenChanged = record.instanceToken !== undefined && cached !== undefined && cached.token !== record.instanceToken
      if (cached !== undefined && !tokenChanged && Math.abs(cached.baseMs - startMs) <= INSTANCE_TOKEN_TOLERANCE_MS) {
        return `${record.pid}@${cached.token}`
      }
      // 令牌优先取平台原生值(Linux 启动节拍, Windows 规范化启动毫秒),缺失时用启动时刻毫秒
      const token = record.instanceToken ?? String(startMs)
      this.instanceTokens.set(record.pid, { token, baseMs: startMs })
      return `${record.pid}@${token}`
    }
    // 平台只给原生令牌(拿不到可推算的启动时刻):按原文比较
    if (record.instanceToken !== undefined) return baselineKey(record)
    /*
     * 观测不到实例标识(降级链既无启动时刻也无原生令牌):沿用上一轮该 pid 的令牌,
     * 否则键退化成纯 pid,与主源的键不同,切换那一轮的全机 CPU 读数被读成 0
     */
    return cached !== undefined ? `${record.pid}@${cached.token}` : String(record.pid)
  }

  /**
   * 以原始记录推进一轮采样(纯逻辑,便于测试)。
   * @param startedAt 本轮查询的发起时刻(单调时钟),缺省取调用时刻
   */
  advance(records: ProcessRecord[], startedAt?: bigint): MonitorSnapshot {
    this.refreshQuotas()
    const byPid = new Map<number, ProcessRecord>()
    for (const record of records) byPid.set(record.pid, record)

    /*
     * 先按本轮观测刷新实例令牌缓存:句柄存续校验与差分基准都取本轮值。
     * 若把刷新留在差分循环里,存续校验读到的是上一轮该 pid 的令牌,
     * pid 被系统复用后要晚一轮才作废句柄(这一轮该 pid 顶着旧名称与旧会话留在面板上)
     */
    const keyByPid = new Map<number, string>()
    for (const record of records) keyByPid.set(record.pid, this.baselineKeyOf(record))

    // 进程树:自 dsh 根进程按父子关系深度优先
    const children = new Map<number, number[]>()
    for (const record of records) {
      if (record.parentPid === null) continue
      const list = children.get(record.parentPid)
      if (list) list.push(record.pid)
      else children.set(record.parentPid, [record.pid])
    }
    const treePids: number[] = []
    const seen = new Set<number>()
    const visit = (pid: number): void => {
      if (seen.has(pid) || !byPid.has(pid)) return
      seen.add(pid)
      treePids.push(pid)
      for (const child of children.get(pid) ?? []) visit(child)
    }
    visit(this.rootPid)

    /**
     * 汇报句柄的存续校验:
     * 1. 已退出的移出集合;
     * 2. 实例令牌变化说明该 pid 已被新进程复用,旧句柄的名称与父进程不得沿用(否则新进程会顶着旧名字
     *    留在 dsh 泳道里,且不会自愈) —— 首次见到时记下令牌,不匹配即作废该句柄。
     */
    for (const pid of [...this.reported.keys()]) {
      if (!byPid.has(pid)) {
        // 本轮读不到:宽限内的轮次不丢,下一轮重新尝试匹配(读到即清零)
        const misses = (this.reportedMisses.get(pid) ?? 0) + 1
        if (misses <= REPORTED_HANDLE_GRACE_ROUNDS) {
          this.reportedMisses.set(pid, misses)
        } else {
          this.reported.delete(pid)
          this.reportedTokens.delete(pid)
          this.reportedMisses.delete(pid)
        }
        continue
      }
      this.reportedMisses.delete(pid)
      const record = byPid.get(pid) as ProcessRecord
      const token = record.instanceToken ?? this.instanceTokens.get(pid)?.token
      if (token === undefined) continue
      const bound = this.reportedTokens.get(pid)
      if (bound === undefined) this.reportedTokens.set(pid, token)
      else if (bound !== token) {
        this.reported.delete(pid)
        this.reportedTokens.delete(pid)
        this.reportedMisses.delete(pid)
      }
    }

    // 采样集合:进程树在前,树外的汇报句柄按 pid 升序在后
    const order = [...treePids]
    const extraReported = [...this.reported.keys()]
      .filter((pid) => byPid.has(pid) && !seen.has(pid))
      .sort((a, b) => a - b)
    order.push(...extraReported)

    // CPU 差分:全量进程都算(中段样本用 dsh 集合,左端「其他应用」用其余进程合计)
    const now = Date.now()
    // 窗口刻度取查询发起时刻(见 poll),墙钟只用于展示采样时刻
    const mark = startedAt ?? process.hrtime.bigint()
    // 窗口长度取单调时钟,与墙钟跳变解耦(墙钟只用于展示采样时刻)
    const elapsed = this.lastSampleMark === null ? 0 : Number(mark - this.lastSampleMark) / 1e9
    /*
     * 窗口刻度先提交再推进基准:本轮若在其后抛错(归属解析之外的解析与快照组装路径),
     * 下一轮窗口长度仍然正常;把提交留在末尾会让异常轮的窗口翻倍,
     * 全机 CPU 读数被整体摊薄一半,还会被 poll 记成「查询失败」而无从察觉
     */
    this.lastSampleMark = mark
    const cpuPercentByPid = new Map<number, number>()
    const aliveKeys = new Set<string>()
    for (const record of records) {
      const key = keyByPid.get(record.pid) ?? String(record.pid)
      aliveKeys.add(key)
      const previous = this.lastCpu.get(key)
      if (record.cpuUnreadable === true) {
        // 本轮累计时间不可读:该进程本轮记 0,并丢弃基准,使下一轮从新的观测点重新起算,
        // 不把整段不可读窗口的累计时间算进一个 1 秒窗口(否则会读出一个极大的 CPU 峰值)
        cpuPercentByPid.set(record.pid, 0)
        this.lastCpu.delete(key)
        continue
      }
      const cpuPercent = previous !== undefined && elapsed > 0 && record.cpuSeconds >= previous
        ? ((record.cpuSeconds - previous) / elapsed / this.cpuDenominator) * 100
        : 0
      cpuPercentByPid.set(record.pid, cpuPercent)
      this.lastCpu.set(key, record.cpuSeconds)
    }
    // 清理已退出进程的差分基准:避免长期运行后映射无限增长,同时规避 pid 复用带来的错误差分
    for (const key of [...this.lastCpu.keys()]) {
      if (!aliveKeys.has(key)) this.lastCpu.delete(key)
    }
    for (const pid of [...this.instanceTokens.keys()]) {
      if (!byPid.has(pid)) this.instanceTokens.delete(pid)
    }

    // 归属解析按本轮采样集合进行(进程树 + 汇报句柄);父子关系一并给出,供终端子树归属上溯
    const parents = new Map<number, number | null>(records.map((record) => [record.pid, record.parentPid]))
    // 实例令牌交给归属解析器:pid 复用后令牌不同,据此作废对应派生锚点。
    // 平台没有原生令牌时(ps 链平台)退回采集器缓存的推算令牌,否则这些平台上的锚点校验一直空转
    const instances = new Map<number, string>()
    for (const record of records) {
      /*
       * 交给归属解析器的必须是跨查询源稳定的令牌:原生原文在首选源与降级源之间格式不同,
       * 直接透传会让切换源那一轮把所有锚点判成 pid 复用,归属整轮丢失。
       * 故取基准键里的令牌(已按启动时刻归一)
       */
      const key = keyByPid.get(record.pid)
      if (key === undefined) continue
      const at = key.indexOf('@')
      if (at < 0) continue
      instances.set(record.pid, key.slice(at + 1))
    }
    /*
     * 宽限期内的汇报句柄本轮不在采样集合里,但不应因此丢掉会话归属:
     * 解析器按采样集合裁剪汇报映射,若只传 order,句柄重新可见时 Windows 与 macOS(无进程环境信源)
     * 会把它归到「未归因」,汇报时标注的会话随之丢失
     */
    let owners: Map<number, ProcessOwner> = new Map()
    try {
      owners = this.resolveOwners(order, parents, instances, [...this.reportedMisses.keys()])
    } catch {
      /*
       * 归属解析失败只影响会话维度(样本落进 未归因),不得中断本轮:
       * 差分基准与窗口刻度都已在本次采样里提交,此处抛出不会让下一轮窗口翻倍,
       * 只会让本轮归属落空。
       */
    }
    /*
     * 单项占比截断到 100: 进程工作集含共享内存,配额偏小时逐个相加会超过配额,
     * 不截断会读出 136%、甚至 1 亿这样无法解读的数值。
     */
    const memoryPercentOf = (bytes: number): number => {
      if (this.memoryDenominator <= 0) return 0
      return Math.min(100, (bytes / this.memoryDenominator) * 100)
    }
    const processes: ResourceSample[] = order.map((pid) => {
      const record = byPid.get(pid)!
      const reportedHandle = this.reported.get(pid)
      const parentPid = reportedHandle?.parentPid ?? record.parentPid ?? undefined
      const handle: ProcessHandle = {
        pid,
        name: reportedHandle?.name ?? record.name,
        ...(parentPid === undefined ? {} : { parentPid }),
      }
      const owner = owners.get(pid)
      return {
        handle,
        ...(owner === undefined ? {} : { owner }),
        cpuPercent: cpuPercentByPid.get(pid) ?? 0,
        memoryBytes: record.workingSetBytes,
        memoryPercent: memoryPercentOf(record.workingSetBytes),
      }
    })

    // 整机口径:左端「其他应用」为 dsh 集合外全部进程合计,右端「空闲」为整机未被占用部分
    const sampled = new Set(order)
    let othersCpuPercent = 0
    let othersMemoryBytes = 0
    /** 整机口径的空闲内存(字节),按是否受容器配额限制分别推导,见下方口径说明 */
    let idleMemoryBytes = 0
    let othersCount = 0
    for (const record of records) {
      if (sampled.has(record.pid)) continue
      othersCpuPercent += cpuPercentByPid.get(record.pid) ?? 0
      othersMemoryBytes += record.workingSetBytes
      othersCount += 1
    }
    const dshCpuPercent = processes.reduce((sum, sample) => sum + sample.cpuPercent, 0)
    const dshMemoryBytes = processes.reduce((sum, sample) => sum + sample.memoryBytes, 0)
    /**
     * 内存口径修正:进程工作集含共享内存(DLL,mmap 页),逐个相加会超过物理总量,
     * 直接拿求和结果当整机占用会让「其他应用」读出 100% 以上、并把「空闲」永远截成 0。
     * 故无内存配额时「空闲」取系统报告的空闲内存(截断到总量),
     * 「其他应用」取「总量减空闲减已监控成员」;有配额时仍按配额口径推剩余,两端都截断到合法区间。
     */
    const memoryQuota = this.memoryQuotaBytes
    const hasMemoryQuota = memoryQuota !== null
    if (hasMemoryQuota) {
      othersMemoryBytes = Math.min(othersMemoryBytes, this.memoryDenominator)
      idleMemoryBytes = Math.max(0, this.memoryDenominator - othersMemoryBytes - dshMemoryBytes)
    } else {
      idleMemoryBytes = Math.max(0, Math.min(availableMemoryBytes(), this.memoryDenominator))
      othersMemoryBytes = Math.max(0, Math.min(this.memoryDenominator - idleMemoryBytes - dshMemoryBytes, this.memoryDenominator))
    }
    const othersMemoryPercent = memoryPercentOf(othersMemoryBytes)
    const idleMemoryPercent = memoryPercentOf(idleMemoryBytes)

    // 读到但无权读取的进程既不计入 dsh 集合,也不会计入「其他应用」,会使「空闲」偏高,
    // 故与查询链降级一并标注,由面板显示为采集降级
    const unreadableCount = this.query.unreadable ?? 0
    // 空采样或采样集合里没有 dsh 根进程,说明查询链这次没拿到有效数据:
    // 本轮仍产出快照(不沿用上一轮读数,否则界面会把旧值当成本轮),但必须标成降级,
    // 不能让界面读成「正常且 0 进程」
    const sampleSuspect = records.length === 0 || !byPid.has(this.rootPid)
    // 平台显示名只解析一次(首次采样时求值):Linux 上它要读 /etc/os-release,不必每轮同步读一次
    this.platformLabel ??= resolvePlatformLabel()
    this.snapshot = {
      sampledAt: now,
      pollInterval: this.pollInterval,
      cpuCount: this.cpuCount,
      totalMemoryBytes: this.totalMemoryBytes,
      cpuQuotaCores: this.cpuQuotaCores,
      memoryLimitBytes: this.memoryQuotaBytes,
      rootPid: this.rootPid,
      platform: this.platformLabel,
      degraded: this.query.degraded || unreadableCount > 0 || sampleSuspect,
      unreadableCount,
      processes,
      totals: {
        othersCpuPercent,
        othersMemoryBytes,
        othersMemoryPercent,
        othersCount,
        idleCpuPercent: Math.max(0, 100 - othersCpuPercent - dshCpuPercent),
        idleMemoryPercent,
      },
    }
    // 首份快照就绪:唤醒等待中的数据端点请求
    this.firstSampleResolve?.()
    this.firstSampleResolve = null
    return this.snapshot
  }

  /**
   * 等待首份快照就绪(至多 timeoutMs 毫秒)。
   * 数据端点在采集器尚未产出时据此等待,等这一轮计算完成再回答,
   * 避免浏览器端先拿到占位快照而把面板置空;超时返回 null。
   */
  async whenSampled(timeoutMs: number): Promise<MonitorSnapshot | null> {
    if (this.snapshot !== null) return this.snapshot
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        this.firstSample,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs)
        }),
      ])
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
    return this.snapshot
  }

  /** 合并 Agent 汇报句柄(重复按 pid 合并,存在性在下一轮采样确认;会话标注转交归属解析器) */
  mergeReported(handles: readonly ProcessHandle[]): void {
    for (const handle of handles) {
      // 多次汇报累积可能超过单批上限:按最早纳入者淘汰,避免映射无界增长
      if (!this.reported.has(handle.pid) && this.reported.size >= MAX_REPORTED_HANDLES) {
        const oldest = this.reported.keys().next()
        if (!oldest.done) {
          this.reported.delete(oldest.value)
          this.reportedTokens.delete(oldest.value)
          this.reportedMisses.delete(oldest.value)
        }
      }
      this.reported.set(handle.pid, handle)
      // 新上报的句柄重新绑定实例令牌:该 pid 若已换进程,以本次采样到的实例为准
      this.reportedTokens.delete(handle.pid)
      this.reportedMisses.delete(handle.pid)
      this.onReported(handle)
    }
  }

  /**
   * 获取最近一次面板快照:查询失败时保留上一份成功快照(由数据端点附上失败原因),
   * 只有从未成功采集过才为空
   */
  getSnapshot(): MonitorSnapshot | null {
    return this.snapshot
  }

  /** 获取最近一次查询失败原因(无失败时为空) */
  getLastError(): string | null {
    return this.lastError
  }
}
