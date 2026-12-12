/*
 * 表格列宽分配(纯函数)
 *
 * 规则:
 *   1. 内容自适应列先按各自内容宽度挤满(内容宽度由调用方算出);
 *   2. 表格宽度有富余时,富余按各列内容宽度比例分给所有自适应列(不被单列独吞);
 *   3. 内容挤不下时先给各列列宽下限:下限之和仍超出可用宽度时按下限等比压缩,
 *      否则把可用宽度减下限之和的余量按各列「内容宽与下限之差」的比例分配
 *      (差全为零时等分),保证可用宽度再窄也不会把数值列压到低于自身下限;
 *   4. 固定宽列(fixedWidth)全程不参与分配:先从可用宽度里扣除,自身宽度恒等于声明值。
 * 返回顺序与传入列顺序一致,可直接用于生成 colgroup。
 * 纯函数,不含 DOM 依赖,便于回归测试。
 * 作者:JularDepick
 */

/** 参与列宽分配的最小列描述(客户端的列定义在结构上满足该形状) */
export interface TableColumnLayout {
  /** 内容自适应宽度(像素) */
  contentWidth: number
  /** 列宽下限(像素);缺省时按内容宽度处理,即不参与下限保护 */
  minWidth?: number
  /** 固定列宽(像素):给了该值即不参与分配,自身宽度恒定 */
  fixedWidth?: number
}

/** 自适应列的列宽分配:先按内容挤满,再把富余按各列内容比例分配 */
export function distributeColumnWidths(
  contents: readonly number[],
  tableWidth: number,
  minimums?: readonly number[],
): number[] {
  const mins = contents.map((value, index) => Math.min(minimums?.[index] ?? value, value))
  const total = contents.reduce((sum, value) => sum + value, 0)
  if (total <= 0) return contents.map(() => 0)
  if (tableWidth <= 0) return contents.slice()
  if (tableWidth > total) {
    const extra = tableWidth - total
    return contents.map((value) => value + (extra * value) / total)
  }
  const minTotal = mins.reduce((sum, value) => sum + value, 0)
  // 下限之和已经超过可用宽度:按下限比例压缩,保不住下限也不让某一列独占余量
  if (minTotal >= tableWidth) {
    if (minTotal <= 0) return contents.map(() => tableWidth / contents.length)
    return mins.map((value) => (value * tableWidth) / minTotal)
  }
  // 先给下限,余量按「内容宽 - 下限」的比例分配,全为零时等分
  const spare = tableWidth - minTotal
  const slackTotal = contents.reduce((sum, value, index) => sum + (value - mins[index]), 0)
  if (slackTotal <= 0) return mins.map((value) => value + spare / contents.length)
  return contents.map((value, index) => mins[index] + (spare * (value - mins[index])) / slackTotal)
}

/** 表格整体列宽:固定宽列先从可用宽度里扣除,其余列再按内容比例分配 */
export function layoutColumnWidths(columns: readonly TableColumnLayout[], tableWidth: number): number[] {
  const flexible: number[] = []
  const minimums: number[] = []
  const positions: number[] = []
  let fixed = 0
  columns.forEach((column, index) => {
    if (column.fixedWidth === undefined) {
      flexible.push(column.contentWidth)
      minimums.push(column.minWidth ?? column.contentWidth)
      positions.push(index)
    } else {
      fixed += column.fixedWidth
    }
  })
  const distributed = distributeColumnWidths(flexible, tableWidth - fixed, minimums)
  const widths = columns.map((column) => column.fixedWidth ?? 0)
  positions.forEach((index, position) => {
    widths[index] = distributed[position]
  })
  return widths
}
