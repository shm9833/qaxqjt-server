/**
 * 轻量二维码矩阵生成器（字节模式 / 纠错等级 M / 版本 1-15）。
 * 电子票核销码渲染使用，零第三方依赖，可在小程序与 H5 端运行。
 */

export interface QrMatrix {
  size: number
  modules: boolean[][]
}

export interface QrRun {
  x: number
  y: number
  width: number
  height: number
}

interface BlockSpec {
  ecPerBlock: number
  groups: Array<{ count: number; dataLength: number }>
}

/** 纠错等级 M 的 RS 分块表 */
const RS_BLOCKS: Record<number, BlockSpec> = {
  1: { ecPerBlock: 10, groups: [{ count: 1, dataLength: 16 }] },
  2: { ecPerBlock: 16, groups: [{ count: 1, dataLength: 28 }] },
  3: { ecPerBlock: 26, groups: [{ count: 1, dataLength: 44 }] },
  4: { ecPerBlock: 18, groups: [{ count: 2, dataLength: 32 }] },
  5: { ecPerBlock: 24, groups: [{ count: 2, dataLength: 43 }] },
  6: { ecPerBlock: 16, groups: [{ count: 4, dataLength: 27 }] },
  7: { ecPerBlock: 18, groups: [{ count: 4, dataLength: 31 }] },
  8: { ecPerBlock: 22, groups: [{ count: 2, dataLength: 38 }, { count: 2, dataLength: 39 }] },
  9: { ecPerBlock: 22, groups: [{ count: 3, dataLength: 36 }, { count: 2, dataLength: 37 }] },
  10: { ecPerBlock: 26, groups: [{ count: 4, dataLength: 43 }, { count: 1, dataLength: 44 }] },
  11: { ecPerBlock: 30, groups: [{ count: 1, dataLength: 50 }, { count: 4, dataLength: 51 }] },
  12: { ecPerBlock: 22, groups: [{ count: 6, dataLength: 36 }, { count: 2, dataLength: 37 }] },
  13: { ecPerBlock: 22, groups: [{ count: 8, dataLength: 37 }, { count: 1, dataLength: 38 }] },
  14: { ecPerBlock: 24, groups: [{ count: 4, dataLength: 40 }, { count: 5, dataLength: 41 }] },
  15: { ecPerBlock: 24, groups: [{ count: 5, dataLength: 41 }, { count: 5, dataLength: 42 }] }
}

/** 校正图形中心坐标 */
const ALIGN_POSITIONS: Record<number, number[]> = {
  1: [],
  2: [6, 18],
  3: [6, 22],
  4: [6, 26],
  5: [6, 30],
  6: [6, 34],
  7: [6, 22, 38],
  8: [6, 24, 42],
  9: [6, 26, 46],
  10: [6, 28, 50],
  11: [6, 30, 54],
  12: [6, 32, 58],
  13: [6, 34, 62],
  14: [6, 26, 46, 66],
  15: [6, 26, 48, 70]
}

const EXP: number[] = new Array(512)
const LOG: number[] = new Array(256)

;(() => {
  let x = 1
  for (let i = 0; i < 255; i += 1) {
    EXP[i] = x
    LOG[x] = i
    x <<= 1
    if (x & 0x100) x ^= 0x11d
  }
  for (let i = 255; i < 512; i += 1) EXP[i] = EXP[i - 255]
})()

const gfMul = (a: number, b: number) => (a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]])

function generatorPoly(count: number): number[] {
  let poly = [1]
  for (let i = 0; i < count; i += 1) {
    const next = new Array(poly.length + 1).fill(0)
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j]
      next[j + 1] ^= gfMul(poly[j], EXP[i])
    }
    poly = next
  }
  return poly.slice(1)
}

function rsEncode(data: number[], ecCount: number): number[] {
  const gen = generatorPoly(ecCount)
  const res: number[] = new Array(ecCount).fill(0)
  for (let d = 0; d < data.length; d += 1) {
    const factor = data[d] ^ res[0]
    res.shift()
    res.push(0)
    if (factor !== 0) {
      for (let i = 0; i < ecCount; i += 1) res[i] ^= gfMul(gen[i], factor)
    }
  }
  return res
}

function utf8Bytes(text: string): number[] {
  const out: number[] = []
  for (let i = 0; i < text.length; i += 1) {
    let code = text.charCodeAt(i)
    if (code < 0x80) {
      out.push(code)
    } else if (code < 0x800) {
      out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f))
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1)
      code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00)
      i += 1
      out.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f))
    } else {
      out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f))
    }
  }
  return out
}

function blockLayout(version: number) {
  const spec = RS_BLOCKS[version]
  const blocks: Array<{ dataLength: number; ecLength: number }> = []
  spec.groups.forEach(group => {
    for (let i = 0; i < group.count; i += 1) {
      blocks.push({ dataLength: group.dataLength, ecLength: spec.ecPerBlock })
    }
  })
  const totalData = blocks.reduce((sum, b) => sum + b.dataLength, 0)
  return { blocks, totalData, ecPerBlock: spec.ecPerBlock }
}

function pickVersion(byteLength: number): number {
  for (let version = 1; version <= 15; version += 1) {
    const { totalData } = blockLayout(version)
    const headerBits = 4 + (version < 10 ? 8 : 16)
    if (totalData * 8 >= headerBits + byteLength * 8) return version
  }
  throw new Error('二维码内容过长，无法生成')
}

function buildCodewords(bytes: number[], version: number): number[] {
  const { blocks, totalData, ecPerBlock } = blockLayout(version)
  const bits: number[] = []
  const push = (value: number, length: number) => {
    for (let i = length - 1; i >= 0; i -= 1) bits.push((value >> i) & 1)
  }
  push(0b0100, 4)
  push(bytes.length, version < 10 ? 8 : 16)
  bytes.forEach(byte => push(byte, 8))

  const capacity = totalData * 8
  const terminator = Math.min(4, capacity - bits.length)
  push(0, terminator)
  while (bits.length % 8 !== 0) bits.push(0)

  const data: number[] = []
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0
    for (let j = 0; j < 8; j += 1) byte = (byte << 1) | bits[i + j]
    data.push(byte)
  }
  const pads = [0xec, 0x11]
  let index = 0
  while (data.length < totalData) {
    data.push(pads[index % 2])
    index += 1
  }

  const dataBlocks: number[][] = []
  const ecBlocks: number[][] = []
  let offset = 0
  blocks.forEach(block => {
    const chunk = data.slice(offset, offset + block.dataLength)
    offset += block.dataLength
    dataBlocks.push(chunk)
    ecBlocks.push(rsEncode(chunk, ecPerBlock))
  })

  const maxDataLength = Math.max(...blocks.map(b => b.dataLength))
  const result: number[] = []
  for (let i = 0; i < maxDataLength; i += 1) {
    dataBlocks.forEach(chunk => {
      if (i < chunk.length) result.push(chunk[i])
    })
  }
  for (let i = 0; i < ecPerBlock; i += 1) {
    ecBlocks.forEach(chunk => result.push(chunk[i]))
  }
  return result
}

const MASK_FUNCTIONS: Array<(row: number, col: number) => boolean> = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
]

function formatBits(mask: number): number {
  const data = mask // 纠错等级 M 的两个标志位为 00
  let remainder = data << 10
  for (let i = 14; i >= 10; i -= 1) {
    if ((remainder >> i) & 1) remainder ^= 0x537 << (i - 10)
  }
  return ((data << 10) | remainder) ^ 0x5412
}

function versionBits(version: number): number {
  let remainder = version << 12
  for (let i = 17; i >= 12; i -= 1) {
    if ((remainder >> i) & 1) remainder ^= 0x1f25 << (i - 12)
  }
  return (version << 12) | remainder
}

function createMatrix(version: number, codewords: number[], mask: number): boolean[][] {
  const size = version * 4 + 17
  const modules: boolean[][] = Array.from({ length: size }, () => new Array(size).fill(false))
  const reserved: boolean[][] = Array.from({ length: size }, () => new Array(size).fill(false))

  const place = (row: number, col: number, dark: boolean) => {
    if (row < 0 || row >= size || col < 0 || col >= size) return
    modules[row][col] = dark
    reserved[row][col] = true
  }

  const placeFinder = (row: number, col: number) => {
    for (let r = -1; r <= 7; r += 1) {
      for (let c = -1; c <= 7; c += 1) {
        const inRing = r >= 0 && r <= 6 && c >= 0 && c <= 6
        const dark = inRing && (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4))
        place(row + r, col + c, dark)
      }
    }
  }

  placeFinder(0, 0)
  placeFinder(0, size - 7)
  placeFinder(size - 7, 0)

  for (let i = 8; i < size - 8; i += 1) {
    const dark = i % 2 === 0
    if (!reserved[6][i]) place(6, i, dark)
    if (!reserved[i][6]) place(i, 6, dark)
  }

  const align = ALIGN_POSITIONS[version] || []
  const lastIndex = align.length - 1
  align.forEach((row, ri) => {
    align.forEach((col, ci) => {
      const isFinderCorner = (ri === 0 && ci === 0) || (ri === 0 && ci === lastIndex) || (ri === lastIndex && ci === 0)
      if (isFinderCorner) return
      for (let r = -2; r <= 2; r += 1) {
        for (let c = -2; c <= 2; c += 1) {
          place(row + r, col + c, Math.max(Math.abs(r), Math.abs(c)) !== 1)
        }
      }
    })
  })

  // 预留格式信息区域
  for (let i = 0; i <= 8; i += 1) {
    if (!reserved[8][i]) place(8, i, false)
    if (!reserved[i][8]) place(i, 8, false)
  }
  for (let i = 0; i < 8; i += 1) {
    if (!reserved[8][size - 1 - i]) place(8, size - 1 - i, false)
  }
  for (let i = 0; i < 7; i += 1) {
    if (!reserved[size - 1 - i][8]) place(size - 1 - i, 8, false)
  }
  place(size - 8, 8, true)

  // 预留版本信息区域（版本 7 及以上）
  if (version >= 7) {
    for (let i = 0; i < 6; i += 1) {
      for (let j = 0; j < 3; j += 1) {
        place(i, size - 11 + j, false)
        place(size - 11 + j, i, false)
      }
    }
  }

  const maskFn = MASK_FUNCTIONS[mask]
  let bitIndex = 7
  let byteIndex = 0
  let row = size - 1
  let direction = -1

  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col -= 1
    for (;;) {
      for (let c = 0; c < 2; c += 1) {
        const targetRow = row
        const targetCol = col - c
        if (reserved[targetRow][targetCol]) continue
        let dark = false
        if (byteIndex < codewords.length) {
          dark = ((codewords[byteIndex] >> bitIndex) & 1) === 1
        }
        if (maskFn(targetRow, targetCol)) dark = !dark
        modules[targetRow][targetCol] = dark
        reserved[targetRow][targetCol] = true
        bitIndex -= 1
        if (bitIndex < 0) {
          byteIndex += 1
          bitIndex = 7
        }
      }
      row += direction
      if (row < 0 || row >= size) {
        row -= direction
        direction = -direction
        break
      }
    }
  }

  const bits = formatBits(mask)
  for (let i = 0; i < 15; i += 1) {
    const dark = ((bits >> i) & 1) === 1
    if (i < 6) modules[i][8] = dark
    else if (i < 8) modules[i + 1][8] = dark
    else modules[size - 15 + i][8] = dark

    if (i < 8) modules[8][size - i - 1] = dark
    else if (i < 9) modules[8][15 - i - 1 + 1] = dark
    else modules[8][15 - i - 1] = dark
  }
  modules[size - 8][8] = true

  if (version >= 7) {
    const vbits = versionBits(version)
    for (let i = 0; i < 18; i += 1) {
      const dark = ((vbits >> i) & 1) === 1
      modules[Math.floor(i / 3)][(i % 3) + size - 8 - 3] = dark
      modules[(i % 3) + size - 8 - 3][Math.floor(i / 3)] = dark
    }
  }

  return modules
}

function penaltyScore(modules: boolean[][], size: number): number {
  let score = 0
  const line = (values: boolean[]) => {
    let run = 1
    for (let i = 1; i < values.length; i += 1) {
      if (values[i] === values[i - 1]) {
        run += 1
      } else {
        if (run >= 5) score += 3 + (run - 5)
        run = 1
      }
    }
    if (run >= 5) score += 3 + (run - 5)
    const text = values.map(v => (v ? '1' : '0')).join('')
    const patternA = '10111010000'
    const patternB = '00001011101'
    let from = 0
    for (;;) {
      const hit = text.indexOf(patternA, from)
      if (hit < 0) break
      score += 40
      from = hit + 1
    }
    from = 0
    for (;;) {
      const hit = text.indexOf(patternB, from)
      if (hit < 0) break
      score += 40
      from = hit + 1
    }
  }

  for (let r = 0; r < size; r += 1) line(modules[r])
  for (let c = 0; c < size; c += 1) line(modules.map(row => row[c]))

  for (let r = 0; r < size - 1; r += 1) {
    for (let c = 0; c < size - 1; c += 1) {
      const v = modules[r][c]
      if (v === modules[r][c + 1] && v === modules[r + 1][c] && v === modules[r + 1][c + 1]) score += 3
    }
  }

  let dark = 0
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) if (modules[r][c]) dark += 1
  }
  const ratio = (dark * 100) / (size * size)
  score += Math.floor(Math.abs(ratio - 50) / 5) * 10
  return score
}

export function createQrMatrix(text: string): QrMatrix {
  const bytes = utf8Bytes(text)
  const version = pickVersion(bytes.length)
  const codewords = buildCodewords(bytes, version)

  let best = { mask: 0, score: Number.MAX_SAFE_INTEGER, modules: createMatrix(version, codewords, 0) }
  for (let mask = 0; mask < 8; mask += 1) {
    const modules = createMatrix(version, codewords, mask)
    const score = penaltyScore(modules, modules.length)
    if (score < best.score) best = { mask, score, modules }
  }
  return { size: best.modules.length, modules: best.modules }
}

/** 将矩阵转为可渲染的深色连续块（含 4 模块静区），单位为模块 */
export function qrRuns(matrix: QrMatrix, quietZone = 4): { total: number; runs: QrRun[] } {
  const total = matrix.size + quietZone * 2
  const runs: QrRun[] = []
  for (let r = 0; r < matrix.size; r += 1) {
    let c = 0
    while (c < matrix.size) {
      if (!matrix.modules[r][c]) {
        c += 1
        continue
      }
      let width = 1
      while (c + width < matrix.size && matrix.modules[r][c + width]) width += 1
      runs.push({ x: c + quietZone, y: r + quietZone, width, height: 1 })
      c += width
    }
  }
  return { total, runs }
}
