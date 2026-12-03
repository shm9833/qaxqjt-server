import { Text, View } from '@tarojs/components'
import Taro, { useRouter } from '@tarojs/taro'
import { useEffect, useMemo, useRef, useState } from 'react'
import { cacheMessage, getCachedMessage, markRead } from '../../services/messages'
import type { MessageItem } from '../../services/messages'
import {
  MESSAGE_CATEGORY_META,
  formatMessageDateTime,
  openMessagePagePath,
  payloadEntries
} from '../../utils/message'
import styles from './detail.module.scss'

/** 返回：优先回上一页，无历史时回到「我的」 */
function goBack() {
  Taro.navigateBack({ delta: 1 }).catch(() => {
    Taro.switchTab({ url: '/pages/mine/index' }).catch(() => undefined)
  })
}

export default function MessageDetail() {
  const router = useRouter()
  const id = router.params.id || ''
  const [message, setMessage] = useState<MessageItem | null>(() => getCachedMessage(id) || null)
  // 同一条消息只自动上报一次已读
  const markedRef = useRef(false)

  useEffect(() => {
    if (!message || message.readAt || markedRef.current) return
    markedRef.current = true
    const readAt = new Date().toISOString()
    setMessage((prev) => (prev ? { ...prev, readAt } : prev))
    cacheMessage({ ...message, readAt })
    markRead(message.id).catch(() => undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [message?.id])

  const entries = useMemo(() => payloadEntries(message?.payload), [message?.payload])
  const categoryMeta = MESSAGE_CATEGORY_META[message?.category || ''] || MESSAGE_CATEGORY_META.system

  if (!message) {
    return (
      <View className={styles.page}>
        <View className={styles.emptyCard}>
          <Text className={styles.emptyText}>消息不存在或已失效</Text>
          <View className={styles.emptyBtn} onClick={goBack}>
            <Text className={styles.emptyBtnText}>返回</Text>
          </View>
        </View>
      </View>
    )
  }

  const pagePath = (message.pagePath || '').trim()

  return (
    <View className={styles.page}>
      <View className={styles.card}>
        <View className={styles.badge} style={{ color: categoryMeta.color, background: categoryMeta.bg }}>
          <Text className={styles.badgeText}>{categoryMeta.label}</Text>
        </View>
        <Text className={styles.title}>{message.title}</Text>
        <Text className={styles.time}>{formatMessageDateTime(message.createdAt)}</Text>
        {!!message.body && <Text className={styles.body}>{message.body}</Text>}
      </View>

      {entries.length > 0 && (
        <View className={styles.card}>
          <Text className={styles.cardTitle}>业务信息</Text>
          {entries.map((entry) => (
            <View className={styles.row} key={entry.key}>
              <Text className={styles.rowLabel}>{entry.label}</Text>
              <Text className={styles.rowValue}>{entry.value}</Text>
            </View>
          ))}
        </View>
      )}

      <View className={styles.bottomBar}>
        {!!pagePath && (
          <View className={styles.primaryBtn} onClick={() => openMessagePagePath(pagePath)}>
            <Text className={styles.primaryText}>查看详情</Text>
          </View>
        )}
        <View className={pagePath ? styles.ghostBtn : styles.ghostBtnBlock} onClick={goBack}>
          <Text className={styles.ghostText}>返回</Text>
        </View>
      </View>
    </View>
  )
}
