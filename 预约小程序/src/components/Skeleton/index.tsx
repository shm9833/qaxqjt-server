import { View } from '@tarojs/components'
import styles from './index.module.scss'

interface Props {
  width?: string
  height?: string
  circle?: boolean
  className?: string
}

/** 骨架屏占位块 */
export default function Skeleton({ width = '100%', height = '32rpx', circle = false, className = '' }: Props) {
  return (
    <View
      className={['qax-skeleton', circle ? styles.circle : '', className].filter(Boolean).join(' ')}
      style={{ width, height }}
    />
  )
}
