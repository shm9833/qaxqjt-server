import { Text, View } from '@tarojs/components'
import styles from './index.module.scss'

interface Props {
  value?: number | null
  /** 已格式化文案，优先于 value */
  text?: string
  free?: boolean
  size?: 'sm' | 'md' | 'lg'
  suffix?: string
  className?: string
}

/** 价格展示：¥ + 整数突出、小数缩小 */
export default function PriceText({ value, text, free, size = 'md', suffix, className = '' }: Props) {
  if (free) {
    return <Text className={[styles.free, styles[size], className].filter(Boolean).join(' ')}>免费预约</Text>
  }

  if (text) {
    return <Text className={[styles.text, styles[size], className].filter(Boolean).join(' ')}>{text}</Text>
  }

  if (value == null || Number.isNaN(Number(value))) {
    return <Text className={[styles.text, styles[size], className].filter(Boolean).join(' ')}>价格待定</Text>
  }

  const amount = Number(value)
  const fixed = amount.toFixed(2)
  const [intPart, decPart] = fixed.split('.')

  return (
    <View className={[styles.price, styles[size], className].filter(Boolean).join(' ')}>
      <Text className={styles.symbol}>¥</Text>
      <Text className={styles.int}>{intPart}</Text>
      {decPart !== '00' && <Text className={styles.dec}>.{decPart}</Text>}
      {suffix && <Text className={styles.suffix}>{suffix}</Text>}
    </View>
  )
}
