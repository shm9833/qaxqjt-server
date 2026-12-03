import { Text, View } from '@tarojs/components'
import CoverImage from '../CoverImage'
import type { Play } from '../../types'
import { firstBookableSession, playBookingGate } from '../../utils/booking'
import { relativeDay, priceText } from '../../utils/format'
import styles from './index.module.scss'

interface Props {
  play: Play
  onClick?: () => void
}

export default function PlayCard({ play, onClick }: Props) {
  const upcoming = firstBookableSession(play)
  const gate = playBookingGate(play)
  return (
    <View className={styles.card} onClick={onClick}>
      <View className={styles.coverWrap}>
        {/* 懒加载仅在 weapp 启用；H5 下 Taro 4.1.9 的 lazyLoad 会抛 IntersectionObserver 异常 */}
        <CoverImage src={play.cover} className={styles.cover} mode='aspectFill' />
        <View className={`${styles.badge} ${gate.open ? styles.badgeOpen : styles.badgeOff}`}>
          {gate.open ? '可预约' : '暂不可约'}
        </View>
      </View>
      <View className={styles.body}>
        <View className={styles.head}>
          <Text className={styles.title}>{play.title}</Text>
          <Text className={styles.category}>{play.category}</Text>
        </View>
        <View className={styles.tags}>
          {play.tags.slice(0, 3).map((tag) => (
            <Text className={styles.tag} key={tag}>
              {tag}
            </Text>
          ))}
        </View>
        <View className={styles.meta}>
          <Text className={styles.metaText}>{play.duration} 分钟</Text>
          <Text className={styles.dot}>·</Text>
          <Text className={styles.metaText}>{play.venue}</Text>
        </View>
        <View className={styles.foot}>
          <View className={styles.price}>
            <Text className={styles.priceValue}>{priceText(play.price)}</Text>
            {play.price > 0 && <Text className={styles.priceUnit}>/张</Text>}
          </View>
          {upcoming ? (
            <Text className={styles.session}>
              {relativeDay(upcoming.date)} {upcoming.time}
            </Text>
          ) : (
            <Text className={styles.sessionOff}>{gate.reason}</Text>
          )}
        </View>
      </View>
    </View>
  )
}
