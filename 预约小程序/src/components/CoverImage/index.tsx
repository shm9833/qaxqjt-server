import { Image, Text, View } from '@tarojs/components'
import { useEffect, useRef, useState } from 'react'
import styles from './index.module.scss'

interface CoverImageProps {
  src: string
  className?: string
  mode?: 'aspectFill' | 'aspectFit' | 'widthFix' | 'scaleToFill'
  onClick?: () => void
}

/**
 * 封面/剧照图
 * 注意：真机上 <image> 的 onLoad 在部分微信版本/机型会不触发，
 * 因此这里不再用 opacity 门控图片显示（避免永远不可见），
 * 骨架屏仅作占位并在 1.5s 后强制收起；图片失效时用纯 CSS 兜底块。
 */
export default function CoverImage({ src, className, mode = 'aspectFill', onClick }: CoverImageProps) {
  const [failed, setFailed] = useState(false)
  const [skeleton, setSkeleton] = useState(true)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    setFailed(false)
    setSkeleton(true)
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => setSkeleton(false), 1500)
    return () => {
      if (timer.current) clearTimeout(timer.current)
    }
  }, [src])

  if (!src || failed) {
    return (
      <View className={`${styles.wrap} ${styles.fallback} ${className || ''}`} onClick={onClick}>
        <Text className={styles.fallbackText}>秦</Text>
      </View>
    )
  }

  return (
    <View className={`${styles.wrap} ${className || ''}`} onClick={onClick}>
      {skeleton && <View className={styles.skeleton} />}
      <Image
        className={styles.img}
        src={src}
        mode={mode}
        onLoad={() => setSkeleton(false)}
        onError={() => {
          setFailed(true)
          setSkeleton(false)
        }}
      />
    </View>
  )
}
