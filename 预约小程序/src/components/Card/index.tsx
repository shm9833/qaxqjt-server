import { Text, View } from '@tarojs/components'
import type { ReactNode } from 'react'
import styles from './index.module.scss'

interface Props {
  children: ReactNode
  title?: string
  extra?: ReactNode
  className?: string
  onTap?: () => void
}

/** 通用卡片：白底、蓝调阴影、24rpx 圆角 */
export default function Card({ children, title, extra, className = '', onTap }: Props) {
  return (
    <View className={[styles.card, 'qax-pressable', className].filter(Boolean).join(' ')} onClick={onTap}>
      {(title || extra) && (
        <View className={styles.header}>
          {title && <Text className={styles.title}>{title}</Text>}
          {extra}
        </View>
      )}
      {children}
    </View>
  )
}
