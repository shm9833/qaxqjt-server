import { Text } from '@tarojs/components'
import { useState } from 'react'
import { maskCode, maskIdCard, maskPhone } from '../../utils/format'
import styles from './index.module.scss'

type Kind = 'phone' | 'idcard' | 'code'

interface Props {
  value?: string | null
  kind?: Kind
  /** 是否允许点击后短暂查看明文，默认 false */
  revealable?: boolean
  className?: string
}

const MASKERS: Record<Kind, (value: string) => string> = {
  phone: maskPhone,
  idcard: maskIdCard,
  code: maskCode
}

/** 敏感信息掩码展示 */
export default function MaskedText({ value, kind = 'phone', revealable = false, className = '' }: Props) {
  const [revealed, setRevealed] = useState(false)

  if (!value) return <Text className={className}>—</Text>

  const masked = MASKERS[kind](value)
  const canToggle = revealable && masked !== value

  return (
    <Text
      className={[styles.text, className].filter(Boolean).join(' ')}
      onClick={
        canToggle
          ? () => setRevealed((prev) => !prev)
          : undefined
      }
    >
      {revealed ? value : masked}
      {canToggle && <Text className={styles.toggle}>{revealed ? '隐藏' : '查看'}</Text>}
    </Text>
  )
}
