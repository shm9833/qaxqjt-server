import { View } from '@tarojs/components'
import type { ReactNode } from 'react'
import styles from './index.module.scss'

interface Props {
  children: ReactNode
  className?: string
}

/** 底部固定操作栏：白底、上浮阴影、安全区适配 */
export default function BottomBar({ children, className = '' }: Props) {
  return <View className={[styles.bar, className].filter(Boolean).join(' ')}>{children}</View>
}
