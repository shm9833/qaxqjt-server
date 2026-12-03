import { Text, View } from '@tarojs/components'
import classNames from 'classnames'
import { useEffect, useMemo, useState } from 'react'
import type { SeatLayout, TicketSeat, TicketTypeInfo } from '../../types/ticket'
import styles from './index.module.scss'

interface SeatMapProps {
  layout?: SeatLayout | null
  seats: TicketSeat[]
  selectedIds: string[]
  ticketTypes?: TicketTypeInfo[]
  onToggle: (seat: TicketSeat) => void
  loading?: boolean
}

interface RowGroup {
  key: string
  row: string
  seats: TicketSeat[]
}

interface AreaGroup {
  code: string
  name: string
  rows: RowGroup[]
  maxPerRow: number
}

const cmpText = (a: string, b: string) => a.localeCompare(b, 'zh-CN', { numeric: true })

/** 座位按「区域 → 排 → 座号」分组；数据只在票池变化时重排一次
 *  对字段缺失做归一化，避免 undefined 参与排序或渲染导致整页中断 */
function groupSeats(seats: TicketSeat[]): AreaGroup[] {
  const areaMap = new Map<string, AreaGroup>()
  const rowMap = new Map<string, RowGroup>()
  seats.forEach((seat, index) => {
    if (!seat) return
    const areaKey = String(seat.areaCode || 'A')
    let area = areaMap.get(areaKey)
    if (!area) {
      area = { code: areaKey, name: String(seat.areaName || areaKey), rows: [], maxPerRow: 0 }
      areaMap.set(areaKey, area)
    }
    const rowLabel = String(seat.row ?? '')
    const rowKey = `${areaKey}-${rowLabel}`
    let row = rowMap.get(rowKey)
    if (!row) {
      row = { key: rowKey, row: rowLabel, seats: [] }
      rowMap.set(rowKey, row)
      area.rows.push(row)
    }
    row.seats.push({
      ...seat,
      id: String(seat.id || `${areaKey}-${rowLabel}-${seat.no ?? index}`),
      areaCode: areaKey,
      areaName: String(seat.areaName || areaKey),
      row: rowLabel,
      no: String(seat.no ?? '')
    })
  })
  return Array.from(areaMap.values())
    .sort((a, b) => cmpText(a.code, b.code))
    .map(area => {
      const rows = area.rows
        .sort((a, b) => cmpText(a.row, b.row))
        .map(row => ({ ...row, seats: row.seats.sort((a, b) => cmpText(a.no, b.no)) }))
      const maxPerRow = rows.reduce((max, row) => Math.max(max, row.seats.length), 0)
      return { ...area, rows, maxPerRow }
    })
}

/** 过道分段：12 座 2 段，20/24 座 3 段，更多 4 段，形成剧院走道观感 */
function splitIntoBlocks<T>(list: T[], maxPerRow: number): T[][] {
  const parts = maxPerRow <= 12 ? 2 : maxPerRow <= 24 ? 3 : 4
  const size = Math.ceil(list.length / Math.max(1, parts))
  const blocks: T[][] = []
  for (let i = 0; i < list.length; i += size) blocks.push(list.slice(i, i + size))
  return blocks
}

export default function SeatMap({ layout, seats, selectedIds, ticketTypes, onToggle, loading }: SeatMapProps) {
  const areas = useMemo(() => groupSeats(seats), [seats])
  const selected = useMemo(() => new Set(selectedIds), [selectedIds])
  const [zoomArea, setZoomArea] = useState('')

  // 票池刷新后若放大的分区已不存在，自动退出放大态，避免停留在空视图
  useEffect(() => {
    if (!zoomArea) return
    if (!areas.some(area => area.code === zoomArea)) setZoomArea('')
  }, [areas, zoomArea])

  const typeMap = useMemo(() => {
    const map = new Map<string, TicketTypeInfo>()
    ;(ticketTypes || []).forEach(t => map.set(t.id, t))
    return map
  }, [ticketTypes])

  /** 每个区域展示票价：优先取座位真实绑定的票种，回退到布局快照里的票种名 */  const areaPrices = useMemo(() => {
    const result: Record<string, number | undefined> = {}
    areas.forEach(area => {
      let price: number | undefined
      for (let i = 0; i < area.rows.length && price === undefined; i += 1) {
        const rowSeats = area.rows[i].seats
        for (let j = 0; j < rowSeats.length; j += 1) {
          const type = rowSeats[j].ticketTypeId ? typeMap.get(rowSeats[j].ticketTypeId!) : undefined
          if (type) {
            price = Number(type.price) || 0
            break
          }
        }
      }
      if (price === undefined) {
        const layoutArea = (layout?.areas || []).find(item => item.code === area.code)
        const byName = layoutArea && layoutArea.ticketTypeName
          ? (ticketTypes || []).find(item => item.name === layoutArea.ticketTypeName)
          : undefined
        if (byName) price = Number(byName.price) || 0
      }
      result[area.code] = price
    })
    return result
  }, [areas, typeMap, layout, ticketTypes])

  if (loading && !seats.length) {
    return (
      <View className={styles.skeleton}>
        <Text className={styles.skeletonText}>正在加载票池座位…</Text>
      </View>
    )
  }

  if (!seats.length) {
    return (
      <View className={styles.skeleton}>
        <Text className={styles.skeletonText}>该场次暂未开放座位，请稍后再试</Text>
      </View>
    )
  }

  return (
    <View className={styles.wrap}>
      {/* 舞台：弧形台口，座位区在其下方由前到后排列 */}
      <View className={styles.stageWrap}>
        <View className={styles.stageBar}>
          <Text className={styles.stageText}>{layout?.stage || '舞 台'}</Text>
        </View>
        <View className={styles.stageShadow} />
      </View>

      {areas.map(area => {
        const price = areaPrices[area.code]
        const zoom = zoomArea === area.code
        const freeCount = area.rows.reduce(
          (sum, row) => sum + row.seats.filter(seat => seat.status === 'available').length,
          0
        )
        const dense = area.maxPerRow > 24
        const seatHeight = dense ? 34 : area.maxPerRow > 16 ? 44 : 54
        return (
          <View className={styles.area} key={area.code}>
            <View className={styles.areaHead}>
              <View className={styles.areaTitle}>
                <Text className={styles.areaName}>{area.name}</Text>
                <Text className={styles.areaSub}>可选 {freeCount} 座</Text>
              </View>
              <View className={styles.areaRight}>
                {price !== undefined && <Text className={styles.areaPrice}>¥{price.toFixed(2)}</Text>}
                <View
                  className={zoom ? styles.zoomBtnOn : styles.zoomBtn}
                  onClick={() => setZoomArea(zoom ? '' : area.code)}
                >
                  <Text className={zoom ? styles.zoomTextOn : styles.zoomText}>{zoom ? '缩小' : '放大'}</Text>
                </View>
              </View>
            </View>

            <View className={zoom ? styles.areaBodyZoom : styles.areaBody}>
              <View className={styles.rowLabels}>
                {area.rows.map(row => (
                  <Text
                    className={styles.rowLabelStatic}
                    style={{ height: `${seatHeight}rpx` }}
                    key={`label-${row.key}`}
                  >
                    {row.row}
                  </Text>
                ))}
              </View>

              {zoom ? (
                <View className={styles.rowsBoxZoom}>
                  {area.rows.map(row => (
                    <View className={styles.seatLineZoom} style={{ height: `${seatHeight}rpx` }} key={row.key}>
                      {row.seats.map(seat => {
                        const isSelected = selected.has(seat.id)
                        const type = seat.ticketTypeId ? typeMap.get(seat.ticketTypeId) : undefined
                        const typeStopped = type?.saleStatus === 'stopped'
                        const disabled = seat.status !== 'available' || typeStopped
                        return (
                          <View
                            key={seat.id}
                            className={classNames(
                              styles.seat,
                              styles.seatZoom,
                              isSelected && styles.seatSelected,
                              seat.status === 'sold' && styles.seatSold,
                              seat.status === 'held' && styles.seatHeld,
                              seat.status === 'blocked' && styles.seatBlocked,
                              typeStopped && styles.seatStopped
                            )}
                            onClick={() => {
                              if (disabled) return
                              onToggle(seat)
                            }}
                          >
                            <Text className={styles.seatText}>{seat.no}</Text>
                          </View>
                        )
                      })}
                    </View>
                  ))}
                </View>
              ) : (
                <View className={styles.rowsBox}>
                  {area.rows.map(row => (
                    <View className={styles.seatLine} style={{ height: `${seatHeight}rpx` }} key={row.key}>
                      {splitIntoBlocks(row.seats, area.maxPerRow).map((block, blockIndex) => (
                        <View className={styles.block} style={{ flex: block.length }} key={`${row.key}-b${blockIndex}`}>
                          {block.map(seat => {
                            const isSelected = selected.has(seat.id)
                            const type = seat.ticketTypeId ? typeMap.get(seat.ticketTypeId) : undefined
                            const typeStopped = type?.saleStatus === 'stopped'
                            const disabled = seat.status !== 'available' || typeStopped
                            const showNo = !dense || isSelected
                            return (
                              <View
                                key={seat.id}
                                className={classNames(
                                  styles.seat,
                                  isSelected && styles.seatSelected,
                                  seat.status === 'sold' && styles.seatSold,
                                  seat.status === 'held' && styles.seatHeld,
                                  seat.status === 'blocked' && styles.seatBlocked,
                                  typeStopped && styles.seatStopped
                                )}
                                onClick={() => {
                                  if (disabled) return
                                  onToggle(seat)
                                }}
                              >
                                {showNo && <Text className={styles.seatText}>{seat.no}</Text>}
                              </View>
                            )
                          })}
                        </View>
                      ))}
                    </View>
                  ))}
                </View>
              )}
            </View>
          </View>
        )
      })}

      <View className={styles.aisleHint}>
        <Text className={styles.aisleHintText}>座位区之间为过道 · 点「放大」可查看座号</Text>
      </View>
    </View>
  )
}
