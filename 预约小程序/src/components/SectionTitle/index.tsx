import { Text, View } from '@tarojs/components'
import styles from './index.module.scss'

interface Props {
  title: string
  extra?: string
  onMore?: () => void
}

export default function SectionTitle({ title, extra, onMore }: Props) {
  return (
    <View className={styles.wrap}>
      <View className={styles.left}>
        <View className={styles.mark} />
        <Text className={styles.title}>{title}</Text>
      </View>
      {extra && (
        <Text className={styles.extra} onClick={onMore}>
          {extra}
        </Text>
      )}
    </View>
  )
}
