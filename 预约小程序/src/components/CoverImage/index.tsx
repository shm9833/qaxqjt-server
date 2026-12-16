import { Image, Text, View } from '@tarojs/components'
import { useEffect, useRef, useState } from 'react'
import styles from './index.module.scss'

interface CoverImageProps {
  src: string
  className?: string
  mode?: 'aspectFill' | 'aspectFit' | 'widthFix' | 'scaleToFill'
  onClick?: () => void
  /** 懒加载：离屏图片延迟加载，首屏封面建议传 false */
  lazy?: boolean
  /** 无图兜底文字，默认“秦” */
  fallbackText?: string
}

/**
 * 模块级缓存
 *  - loadedSrc：本会话内成功加载过的 src，二次渲染直接显示，免骨架闪动
 *  - failedSrc：明确失败的 src，短期内不再反复重试，减少无效请求
 */
const loadedSrc = new Set<string>()
const failedSrc = new Set<string>()

/**
 * 封面/剧照图（加载/缓存/展示优化）
 *  1. 内存缓存：成功加载过的图片二次进入直接显示，无骨架闪动、无重复解码
 *  2. 懒加载：lazy=true 时离屏延迟加载，减轻首屏图片压力
 *  3. 失败兜底：onLoad 在部分机型不触发，骨架 1.2s 强制收起；失败用纯 CSS 兜底块
 *  4. 稳定显示：不因骨架状态反复挂载/卸载 <image>，避免真机偶发白屏
 */
export default function CoverImage({
  src,
  className,
  mode = 'aspectFill',
  onClick,
  lazy = false,
  fallbackText = '秦'
}: CoverImageProps) {
  const isLoaded = !!src && loadedSrc.has(src)
  const isFailed = !!src && failedSrc.has(src)
  const [failed, setFailed] = useState(isFailed)
  const [showSkeleton, setShowSkeleton] = useState(!isLoaded && !isFailed)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    const cachedLoaded = !!src && loadedSrc.has(src)
    const cachedFailed = !!src && failedSrc.has(src)
    setFailed(cachedFailed)
    setShowSkeleton(!cachedLoaded && !cachedFailed)
    if (timer.current) clearTimeout(timer.current)
    // onLoad 在部分微信版本不触发，兜底定时收起骨架，保证图片始终可见
    if (!cachedLoaded && !cachedFailed) {
      timer.current = setTimeout(() => setShowSkeleton(false), 1200)
    }
    return () => {
      if (timer.current) clearTimeout(timer.current)
    }
  }, [src])

  if (!src || failed) {
    return (
      <View className={`${styles.wrap} ${styles.fallback} ${className || ''}`} onClick={onClick}>
        <Text className={styles.fallbackText}>{fallbackText}</Text>
      </View>
    )
  }

  const handleLoad = () => {
    loadedSrc.add(src)
    failedSrc.delete(src)
    setFailed(false)
    setShowSkeleton(false)
  }
  const handleError = () => {
    failedSrc.add(src)
    loadedSrc.delete(src)
    setFailed(true)
    setShowSkeleton(false)
  }

  return (
    <View className={`${styles.wrap} ${className || ''}`} onClick={onClick}>
      {showSkeleton && <View className={styles.skeleton} />}
      <Image
        className={`${styles.img} ${isLoaded ? styles.imgCached : ''}`}
        src={src}
        mode={mode}
        lazyLoad={lazy}
        onLoad={handleLoad}
        onError={handleError}
      />
    </View>
  )
}
