import { View } from '@tarojs/components'
import type { ReactNode } from 'react'
import styles from './index.module.scss'

interface Props {
  children: ReactNode
  className?: string
  /** 是否保留左右安全边距，默认 true */
  padded?: boolean
  /** 页面底部有自定义 tabBar / 固定操作栏时增加底部留白 */
  reserveBottom?: boolean
}

/** 页面统一容器：水调蓝底、安全边距、入场动效 */
export default function PageShell({ children, className = '', padded = true, reserveBottom = false }: Props) {
  const cls = [
    styles.root,
    'qax-page-enter',
    padded ? styles.padded : '',
    reserveBottom ? styles.reserveBottom : '',
    className
  ]
    .filter(Boolean)
    .join(' ')

  return <View className={cls}>{children}</View>
}
