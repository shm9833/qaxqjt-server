import { View, Text } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { request } from '../../services/http'
import styles from './index.module.scss'

/**
 * 签约抽奖气泡（小程序端）
 *
 * 设计要点：
 *  - 与 Web 端同源同交互，尺寸用 rpx 自适应，底部避让安全区
 *  - 拖拽只在「大屏/自定义导航」场景开放，避免与页面滚动冲突（touchmove 使用 catchMove）
 *  - 动画只用 transform/opacity，rAF 节流，低端机不掉帧
 *  - 设备指纹：小程序无法取 canvas 指纹，改用「系统信息 + 存储 UUID」组合，
 *    服务端仍会叠加 IP/UA 归一，因此端侧指纹仅作弱标识
 */

interface Quota {
  allowed: boolean
  reason?: string
  used?: number
  limit?: number
  remaining?: number
}

interface RuleBrief {
  minDays?: number
  minShows?: number
  minRate?: number
  maxRate?: number
}

interface Props {
  /** 首页为 true 时展示更醒目的角标动画 */
  emphasize?: boolean
  /** 抽奖页相对路径，默认走 H5 页面（webview） */
  href?: string
}

const STORE_KEY = 'qaxqjt:lottery:bubble'

function uuid(): string {
  try {
    const existed = Taro.getStorageSync(STORE_KEY + ':id')
    if (existed) return String(existed)
  } catch {
    /* ignore */
  }
  const id = 'mp' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36)
  try {
    Taro.setStorageSync(STORE_KEY + ':id', id)
  } catch {
    /* ignore */
  }
  return id
}

function buildFingerprint(): string {
  const id = uuid()
  let sys: Record<string, any> = {}
  try {
    sys = Taro.getSystemInfoSync() as unknown as Record<string, any>
  } catch {
    sys = {}
  }
  const parts = [
    id,
    sys.platform || '',
    sys.system || '',
    sys.brand || '',
    sys.model || '',
    sys.screenWidth || 0,
    sys.screenHeight || 0,
    sys.pixelRatio || 0,
    sys.language || ''
  ]
  let h = 2166136261
  const s = parts.join('|')
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return 'm' + (h >>> 0).toString(16).padStart(8, '0') + id.replace(/[^A-Za-z0-9]/g, '').slice(0, 12)
}

export default function LotteryBubble({ emphasize = false, href = '/pages/webview/index?url=%2Flottery.html' }: Props) {
  const [open, setOpen] = useState(false)
  const [quota, setQuota] = useState<Quota | null>(null)
  const [rule, setRule] = useState<RuleBrief | null>(null)
  const [dot, setDot] = useState(false)
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const [dragging, setDragging] = useState(false)

  const fpRef = useRef('')
  const startRef = useRef<{ x: number; y: number; ox: number; oy: number; moved: boolean } | null>(null)
  const loadedRef = useRef(false)

  const loadData = useCallback(async () => {
    if (loadedRef.current) return
    loadedRef.current = true
    if (!fpRef.current) fpRef.current = buildFingerprint()
    try {
      const r = await request<RuleBrief>('/lottery/rule')
      setRule(r || null)
    } catch {
      loadedRef.current = false
    }
    try {
      const q = await request<Quota>('/security/device/register', {
        method: 'POST',
        data: { fingerprint: fpRef.current, platform: 'wxmp', screen: '' }
      })
      setQuota(q || null)
    } catch {
      /* 上报失败不阻塞展示 */
    }
  }, [])

  useEffect(() => {
    try {
      const saved = Taro.getStorageSync(STORE_KEY + ':pos')
      if (saved && typeof saved.x === 'number') setOffset({ x: saved.x, y: saved.y })
      const seen = Taro.getStorageSync(STORE_KEY + ':seen')
      if (!seen && emphasize) {
        setDot(true)
      }
    } catch {
      /* ignore */
    }
  }, [emphasize])

  const toggle = useCallback(() => {
    if (dragging) return
    setOpen((v) => {
      const next = !v
      if (next) {
        setDot(false)
        try {
          Taro.setStorageSync(STORE_KEY + ':seen', 1)
        } catch {
          /* ignore */
        }
        loadData()
      }
      return next
    })
  }, [dragging, loadData])

  const onTouchStart = useCallback(
    (e: any) => {
      if (open) return
      const t = e.touches && e.touches[0]
      if (!t) return
      startRef.current = { x: t.clientX, y: t.clientY, ox: offset.x, oy: offset.y, moved: false }
    },
    [open, offset.x, offset.y]
  )

  const onTouchMove = useCallback((e: any) => {
    const s = startRef.current
    const t = e.touches && e.touches[0]
    if (!s || !t) return
    const dx = t.clientX - s.x
    const dy = t.clientY - s.y
    if (!s.moved && Math.abs(dx) + Math.abs(dy) < 8) return
    s.moved = true
    setDragging(true)
    setOffset({ x: s.ox + dx, y: s.oy + dy })
  }, [])

  const onTouchEnd = useCallback(() => {
    const s = startRef.current
    startRef.current = null
    if (s && s.moved) {
      try {
        Taro.setStorageSync(STORE_KEY + ':pos', offset)
      } catch {
        /* ignore */
      }
      setTimeout(() => setDragging(false), 80)
    }
  }, [offset])

  const goDraw = useCallback(() => {
    setOpen(false)
    Taro.navigateTo({ url: href }).catch(() => {
      Taro.showToast({ title: '暂时无法打开，请稍后重试', icon: 'none' })
    })
  }, [href])

  const remainText = useMemo(() => {
    if (!quota) return '—'
    if (typeof quota.remaining === 'number') return String(quota.remaining)
    return String(Math.max(0, (quota.limit || 1) - (quota.used || 0)))
  }, [quota])

  const warn = useMemo(() => {
    if (!quota || quota.allowed) return ''
    return quota.reason === 'DEVICE_BLOCKED'
      ? '该设备已被限制参与抽奖，如有异议请联系剧团'
      : '该设备今日抽奖次数已达上限，明日可继续'
  }, [quota])

  const bubbleStyle = useMemo(
    () => ({ transform: `translate3d(${offset.x}rpx, ${offset.y}rpx, 0)` }),
    [offset.x, offset.y]
  )

  return (
    <View className={styles.host}>
      {open && (
        <View className={styles.card} catchMove>
          <View className={styles.cardHd}>
            <Text className={styles.cardTitle}>庙会签约抽奖</Text>
            <Text className={styles.cardClose} onClick={() => setOpen(false)}>
              ✕
            </Text>
          </View>
          <Text className={styles.cardDesc}>
            {rule && rule.minRate != null
              ? `签约即抽，奖金池按订单总价 ${(rule.minRate * 100).toFixed(0)}%–${(rule.maxRate * 100).toFixed(0)}% 生成，抽完即时到账 20%`
              : '签约即抽，奖金池按订单总价 2%–5% 生成，抽完即时到账 20%'}
          </Text>
          <View className={styles.grid}>
            <View className={styles.cell}>
              <Text className={styles.k}>今日可抽</Text>
              <Text className={styles.v}>{remainText}</Text>
            </View>
            <View className={styles.cell}>
              <Text className={styles.k}>已抽次数</Text>
              <Text className={styles.v}>{quota ? String(quota.used || 0) : '—'}</Text>
            </View>
          </View>
          <View className={`${styles.cta} ${quota && !quota.allowed ? styles.ctaDisabled : ''}`} onClick={goDraw}>
            <Text className={styles.ctaText}>{quota && !quota.allowed ? '查看我的抽奖结果' : '立即抽奖'}</Text>
          </View>
          <Text className={styles.ft}>一单一次 · 结果随机留痕 · 可溯源</Text>
          {warn ? <Text className={styles.warn}>{warn}</Text> : null}
        </View>
      )}

      <View
        className={`${styles.bubble} ${dragging ? styles.dragging : ''}`}
        style={bubbleStyle}
        onClick={toggle}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        catchMove
      >
        <Text className={styles.icon}>🎁</Text>
        <Text className={styles.label}>签约抽奖</Text>
        {dot ? <Text className={styles.dot}>1</Text> : null}
      </View>
    </View>
  )
}
