/*
 * 容器配额读取(cgroup v2 与 v1)
 *
 * 容器内「整机口径」应当是运行环境自身的配额,而不是宿主机(或虚拟机)的总量;
 * 这里只读运行环境自身可见的 cgroup 文件,不穿透宿主机。
 * 读取一律尽力而为:文件缺失或不可解析时返回 null,由调用方回退到可见总量。
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/** 容器配额(两项独立,缺失表示该维度无配额) */
export interface CgroupLimits {
  /** CPU 配额核数(可为小数) */
  cpuQuotaCores: number | null
  /** 内存配额字节数 */
  memoryLimitBytes: number | null
}

/** v1 内存限额用来表示「不限」的哨兵值起点(达到或超出即视为不限) */
const V1_UNLIMITED_MEMORY = 0x7ffffffffffff000

/** 统一收敛为「正有限字节数」,其余为 null */
function toPositiveBytes(value: number): number | null {
  return Number.isFinite(value) && value > 0 ? value : null
}

/**
 * 解析 cgroup v2 CPU 配额(`cpu.max`,形如 `200000 100000` 或 `max 100000`)。
 * 返回配额核数(quota ÷ period);不限或格式不符时返回 null。
 */
export function parseCpuMax(text: string): number | null {
  const [quotaField, periodField] = text.trim().split(/\s+/)
  if (quotaField === undefined || periodField === undefined || quotaField === 'max') return null
  const quota = Number.parseInt(quotaField, 10)
  const period = Number.parseInt(periodField, 10)
  if (!Number.isFinite(quota) || !Number.isFinite(period) || quota <= 0 || period <= 0) return null
  return quota / period
}

/** 解析 cgroup v1 CPU 配额(quota 与 period 分别成文件,负值表示不限) */
export function parseCpuCfsQuota(quotaText: string, periodText: string): number | null {
  const quota = Number.parseInt(quotaText.trim(), 10)
  const period = Number.parseInt(periodText.trim(), 10)
  if (!Number.isFinite(quota) || !Number.isFinite(period) || quota <= 0 || period <= 0) return null
  return quota / period
}

/** 解析 cgroup v2 内存上限(`memory.max`,`max` 表示不限) */
export function parseMemoryMax(text: string): number | null {
  const trimmed = text.trim()
  if (trimmed === 'max') return null
  return toPositiveBytes(Number.parseInt(trimmed, 10))
}

/** 解析 cgroup v1 内存上限(`memory.limit_in_bytes`,哨兵值表示不限) */
export function parseMemoryLimit(text: string): number | null {
  const value = Number.parseInt(text.trim(), 10)
  if (!Number.isFinite(value) || value >= V1_UNLIMITED_MEMORY) return null
  return toPositiveBytes(value)
}

/** 读取一个文件的文本(缺失或不可读时返回 null) */
function readText(file: string): string | null {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

/**
 * 按候选顺序读取第一个存在的文件(v1 的控制器挂载点有两种布局:
 * 合并挂载在 cpu,cpuacct/ 或按控制器分开挂载在 cpu/ 与 cpuacct/)
 */
function readFirstText(files: readonly string[]): string | null {
  for (const file of files) {
    const text = readText(file)
    if (text !== null) return text
  }
  return null
}

/** 当前进程的 cgroup 层级与路径(取自 /proc/self/cgroup;不可读时为 null) */
interface CgroupMembership {
  /** v2 统一层级的相对路径(空串表示命名空间根) */
  v2: string
  /** v1 cpu 控制器的相对路径(缺失时为空串) */
  cpu: string
  /** v1 memory 控制器的相对路径(缺失时为空串) */
  memory: string
}

/** 只接受相对路径中的普通路径段,避免异常输入把读取位置带出挂载根 */
function safeRelativeCgroupPath(raw: string): string {
  return raw.split('/').filter((part) => part.length > 0 && part !== '.' && part !== '..').join('/')
}

/** 解析 /proc/self/cgroup(导出以便纯函数测试);无法读取时返回 null */
export function parseCgroupMembership(text: string): CgroupMembership | null {
  let found = false
  const membership: CgroupMembership = { v2: '', cpu: '', memory: '' }
  for (const line of text.split('\n')) {
    const match = /^(\d+):([^:]*):(.*)$/.exec(line.trim())
    if (match === null) continue
    const [, id, controllers, rawPath] = match
    const path = safeRelativeCgroupPath(rawPath)
    if (id === '0' && controllers === '') {
      membership.v2 = path
      found = true
      continue
    }
    const names = controllers.split(',')
    if (names.includes('cpu')) { membership.cpu = path; found = true }
    if (names.includes('memory')) { membership.memory = path; found = true }
  }
  return found ? membership : null
}

function uniqueDirs(dirs: readonly string[]): string[] {
  return [...new Set(dirs)]
}

/**
 * 读取运行环境自身的 cgroup 配额:优先统一层级(v2),其次 v1。
 * 先按 /proc/self/cgroup 定位当前进程所属的层级路径,再回退挂载根;
 * 这样既能覆盖容器命名空间私有根,也能覆盖 systemd 服务或 host cgroupns 中的子路径配额。
 * 非 Linux 平台直接返回空配额。
 */
export function readCgroupLimits(root = '/sys/fs/cgroup', procSelfCgroup = '/proc/self/cgroup'): CgroupLimits {
  if (process.platform !== 'linux') return { cpuQuotaCores: null, memoryLimitBytes: null }
  const membership = parseCgroupMembership(readText(procSelfCgroup) ?? '')
  const v2Dirs = uniqueDirs([...(membership === null ? [] : [join(root, membership.v2)]), root])
  let cpuQuotaCores: number | null = null
  let memoryLimitBytes: number | null = null
  for (const dir of v2Dirs) {
    if (cpuQuotaCores === null) {
      const text = readText(join(dir, 'cpu.max'))
      if (text !== null) cpuQuotaCores = parseCpuMax(text)
    }
    if (memoryLimitBytes === null) {
      const text = readText(join(dir, 'memory.max'))
      if (text !== null) memoryLimitBytes = parseMemoryMax(text)
    }
  }
  if (cpuQuotaCores === null) {
    const bases = [join(root, 'cpu,cpuacct'), join(root, 'cpu')]
    const dirs = uniqueDirs(bases.flatMap((base) => membership === null ? [base] : [join(base, membership.cpu), base]))
    for (const dir of dirs) {
      const quota = readFirstText([join(dir, 'cpu.cfs_quota_us')])
      const period = readFirstText([join(dir, 'cpu.cfs_period_us')])
      if (quota === null || period === null) continue
      const parsed = parseCpuCfsQuota(quota, period)
      if (parsed !== null) { cpuQuotaCores = parsed; break }
    }
  }
  if (memoryLimitBytes === null) {
    const base = join(root, 'memory')
    const dirs = uniqueDirs(membership === null ? [base] : [join(base, membership.memory), base])
    for (const dir of dirs) {
      const text = readText(join(dir, 'memory.limit_in_bytes'))
      if (text === null) continue
      const parsed = parseMemoryLimit(text)
      if (parsed !== null) { memoryLimitBytes = parsed; break }
    }
  }
  return { cpuQuotaCores, memoryLimitBytes }
}
