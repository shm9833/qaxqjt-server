import { Text } from '@tarojs/components'
import type { ReactNode } from 'react'
import styles from './index.module.scss'

type Tone = 'primary' | 'water' | 'gold' | 'success' | 'warning' | 'neutral'

interface Props {
  children: ReactNode
  tone?: Tone
  className?: string
}

/** 状态/类型标签 */
export default function Tag({ children, tone = 'water', className = '' }: Props) {
  return <Text className={[styles.tag, styles[tone], className].filter(Boolean).join(' ')}>{children}</Text>
}
