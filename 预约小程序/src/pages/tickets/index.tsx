import { Input, Text, View } from '@tarojs/components'
import Taro, { useDidShow, usePullDownRefresh } from '@tarojs/taro'
import { useState } from 'react'
import CoverImage from '../../components/CoverImage'
import { listTicketEvents } from '../../services/ticket'
import type { TicketEventSummary, TicketEventType } from '../../types/ticket'
import { sessionTimeText, TYPE_META } from '../../utils/ticket'
import { assetUrl } from '../../services/http'
import styles from './index.module.scss'

const TABS: Array<{ key: '' | TicketEventType; label: string }> = [
  { key: '', label: '全部' },
  { key: 'temple_fair', label: '庙会' },
  { key: 'commercial', label: '商业演出' },
  { key: 'public_welfare', label: '公益性演出' }
]

export default function TicketList() {
  const [type, setType] = useState<'' | TicketEventType>('')
  const [keyword, setKeyword] = useState('')
  const [list, setList] = useState<TicketEventSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const load = (nextType: '' | TicketEventType = type, nextKeyword = keyword) => {
    setLoading(true)
    setError('')
    listTicketEvents({ type: nextType, keyword: nextKeyword.trim() })
      .then(data => {
        setList(Array.isArray(data) ? data : [])
        setLoading(false)
      })
      .catch(err => {
        setList([])
        setError((err as Error).message || '演出加载失败，请稍后重试')
        setLoading(false)
      })
  }

  useDidShow(() => {
    load()
  })

  usePullDownRefresh(() => {
    listTicketEvents({ type, keyword: keyword.trim() })
      .then(data => setList(Array.isArray(data) ? data : []))
      .catch(err => setError((err as Error).message || '刷新失败'))
      .finally(() => Taro.stopPullDownRefresh())
  })

  const switchType = (next: '' | TicketEventType) => {
    if (next === type) return
    setType(next)
    load(next, keyword)
  }

  const goEvent = (id: string) => Taro.navigateTo({ url: `/pages/event/index?id=${id}` })
  const goMine = () => Taro.navigateTo({ url: '/pages/my-tickets/index' })

  return (
    <View className={styles.page}>
      <View className={styles.header}>
        <View className={styles.headerTop}>
          <View>
            <Text className={styles.title}>演出票务</Text>
            <Text className={styles.subtitle}>庙会 · 商业演出 · 公益性演出</Text>
          </View>
          <Text className={styles.mineBtn} onClick={goMine}>
            我的票夹
          </Text>
        </View>
        <View className={styles.searchBox}>
          <Text className={styles.searchIcon}>⌕</Text>
          <Input
            className={styles.searchInput}
            value={keyword}
            placeholder='搜索演出名称'
            placeholderClass={styles.placeholder}
            confirmType='search'
            onInput={e => setKeyword(e.detail.value)}
            onConfirm={() => load(type, keyword)}
          />
          {!!keyword && (
            <Text
              className={styles.clear}
              onClick={() => {
                setKeyword('')
                load(type, '')
              }}
            >
              清除
            </Text>
          )}
        </View>
        <View className={styles.tabs}>
          {TABS.map(tab => (
            <View
              key={tab.key || 'all'}
              className={type === tab.key ? styles.tabActive : styles.tab}
              onClick={() => switchType(tab.key)}
            >
              <Text className={type === tab.key ? styles.tabTextActive : styles.tabText}>{tab.label}</Text>
            </View>
          ))}
        </View>
      </View>

      <View className={styles.body}>
        {loading && <Text className={styles.tip}>正在加载演出…</Text>}
        {!loading && error && (
          <View className={styles.errorBox}>
            <Text className={styles.errorText}>{error}</Text>
            <Text className={styles.retry} onClick={() => load()}>
              重新加载
            </Text>
          </View>
        )}
        {!loading && !error && list.length === 0 && (
          <Text className={styles.tip}>该分类暂无在售演出，敬请期待</Text>
        )}
        {!loading &&
          !error &&
          list.map(item => {
            const meta = TYPE_META[item.type] || TYPE_META.commercial
            return (
              <View className={styles.card} key={item.id} onClick={() => goEvent(item.id)}>
                <View className={styles.posterWrap}>
                  {item.posterUrl ? (
                    <CoverImage src={assetUrl(item.posterUrl)} className={styles.poster} mode='aspectFill' />
                  ) : (
                    <View className={styles.posterFallback}>
                      <Text className={styles.posterText}>{meta.short}</Text>
                    </View>
                  )}
                  <View className={styles.typeBadge} style={{ color: meta.color, background: meta.bg }}>
                    <Text className={styles.typeBadgeText}>{item.typeLabel}</Text>
                  </View>
                </View>
                <View className={styles.info}>
                  <Text className={styles.cardTitle}>{item.title}</Text>
                  {!!item.subtitle && <Text className={styles.cardSub}>{item.subtitle}</Text>}
                  <Text className={styles.meta}>
                    {item.nextStartAt ? sessionTimeText(item.nextStartAt) : '场次待定'}
                  </Text>
                  {!!item.venueName && <Text className={styles.venue}>{item.venueName}</Text>}
                  <View className={styles.foot}>
                    <Text className={styles.price}>
                      {item.freeFlag
                        ? '免费预约'
                        : item.minPrice == null
                          ? '价格待定'
                          : `¥${Number(item.minPrice).toFixed(0)} 起`}
                    </Text>
                    <Text className={styles.buy}>{item.freeFlag ? '去预约' : '选座购票'}</Text>
                  </View>
                </View>
              </View>
            )
          })}
        <View className={styles.bottomTip}>
          <Text className={styles.bottomText}>演出票务由秦安县秦剧团文化演出有限公司提供服务</Text>
        </View>
      </View>
    </View>
  )
}
