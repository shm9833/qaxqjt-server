import { Button as TaroButton } from '@tarojs/components'
import type { ButtonProps } from '@tarojs/components'
import type { ReactNode } from 'react'
import styles from './index.module.scss'

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger'

interface Props extends Omit<ButtonProps, 'size' | 'type'> {
  children: ReactNode
  variant?: Variant
  size?: 'sm' | 'md' | 'lg'
  block?: boolean
  loading?: boolean
}

/** 统一按钮：水调蓝主色，按压反馈，支持微信开放能力透传 */
export default function Button({
  children,
  variant = 'primary',
  size = 'md',
  block = true,
  loading = false,
  disabled,
  className = '',
  ...rest
}: Props) {
  const cls = [
    styles.btn,
    styles[variant],
    styles[size],
    block ? styles.block : '',
    disabled || loading ? styles.disabled : '',
    'qax-btn-press',
    className
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <TaroButton className={cls} disabled={disabled || loading} {...rest}>
      {loading ? '处理中…' : children}
    </TaroButton>
  )
}
