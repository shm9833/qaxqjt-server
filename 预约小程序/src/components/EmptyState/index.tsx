import { Text, View } from '@tarojs/components'
import styles from './index.module.scss'

interface Props {
  text: string
  actionText?: string
  onAction?: () => void
}

export default function EmptyState({ text, actionText, onAction }: Props) {
  return (
    <View className={styles.wrap}>
      <View className={styles.circle}>
        <Text className={styles.symbol}>戏</Text>
      </View>
      <Text className={styles.text}>{text}</Text>
      {actionText && (
        <View className={styles.action} onClick={onAction}>
          <Text className={styles.actionText}>{actionText}</Text>
        </View>
      )}
    </View>
  )
}
