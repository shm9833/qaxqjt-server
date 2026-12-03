import { Button, ScrollView, Text, View } from '@tarojs/components'
import Taro, { useDidShow, useRouter } from '@tarojs/taro'
import { useEffect, useState } from 'react'
import { API_BASE_URL } from '../../../config/api'
import { exportReport } from '../../report'
import { runSmoke } from '../../runner'
import { getLastReport, getProgress, subscribeProgress } from '../../store'
import type { SmokeCase, SmokeProgress, SmokeReport } from '../../types'
import styles from './index.module.scss'

const STATUS_TEXT: Record<SmokeCase['status'], string> = {
  pending: '待执行',
  running: '执行中',
  passed: '通过',
  failed: '失败',
  skipped: '跳过'
}

export default function SmokeIndex() {
  const router = useRouter()
  const [report, setReport] = useState<SmokeReport | null>(() => getLastReport())
  const [running, setRunning] = useState(false)
  const [progress, setLocalProgress] = useState<SmokeProgress>(() => getProgress())
  const [exporting, setExporting] = useState(false)

  useDidShow(() => {
    setReport(getLastReport())
    setLocalProgress(getProgress())
    setRunning(getProgress().running)
  })

  useEffect(() => {
    return subscribeProgress((next) => {
      setLocalProgress(next)
      setRunning(next.running)
    })
  }, [])

  const onRun = async () => {
    if (running) return
    setRunning(true)
    setReport(null)
    try {
      await runSmoke()
    } catch (error) {
      Taro.showToast({ title: (error as Error)?.message || '测试执行失败', icon: 'none' })
      setRunning(false)
    }
  }

  // 自动化入口：/smoke/pages/index/index?autorun=1 加载后自动开始测试
  useEffect(() => {
    if (router.params?.autorun !== '1') return
    const timer = setTimeout(() => {
      void onRun()
    }, 600)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const onExport = async () => {
    if (!report || exporting) return
    setExporting(true)
    try {
      const mode = await exportReport(report)
      Taro.showToast({
        title: mode === 'shared' ? '报告已发送' : '报告 JSON 已复制',
        icon: 'success'
      })
    } catch (error) {
      Taro.showToast({ title: (error as Error)?.message || '导出失败', icon: 'none' })
    } finally {
      setExporting(false)
    }
  }

  const summary = report?.summary
  const failedCases = report ? report.cases.filter((item) => item.status === 'failed') : []
  const percent = progress.total ? Math.min(100, Math.round((progress.current / progress.total) * 100)) : 0

  return (
    <View className={styles.page}>
      <View className={styles.header}>
        <Text className={styles.title}>核心功能冒烟测试</Text>
        <Text className={styles.subtitle}>
          首页加载 · 核心入口跳转 · 数据渲染 · 接口成功率
        </Text>
        <Text className={styles.meta}>API：{API_BASE_URL}</Text>
      </View>

      <View className={styles.actions}>
        <Button id='smoke-run-btn' className={styles.runBtn} onClick={onRun} disabled={running}>
          {running ? '测试执行中…' : '开始冒烟测试'}
        </Button>
        <Button id='smoke-export-btn' className={styles.exportBtn} onClick={onExport} disabled={!report || exporting}>
          {exporting ? '导出中…' : '导出结果'}
        </Button>
      </View>

      {running && (
        <View className={styles.progressCard}>
          <View className={styles.progressHead}>
            <Text className={styles.progressLabel}>{progress.label}</Text>
            <Text className={styles.progressValue}>
              {progress.current}/{progress.total}
            </Text>
          </View>
          <View className={styles.progressTrack}>
            <View className={styles.progressBar} style={{ width: `${percent}%` }} />
          </View>
        </View>
      )}

      {summary && (
        <View className={styles.summaryCard}>
          <View className={styles.summaryRow}>
            <View className={styles.summaryItem}>
              <Text className={styles.summaryValue}>{summary.total}</Text>
              <Text className={styles.summaryLabel}>用例总数</Text>
            </View>
            <View className={styles.summaryItem}>
              <Text className={styles.summaryValue}>{summary.passed}</Text>
              <Text className={styles.summaryLabel}>通过</Text>
            </View>
            <View className={styles.summaryItem}>
              <Text className={styles.summaryValue}>{summary.failed}</Text>
              <Text className={styles.summaryLabel}>失败</Text>
            </View>
            <View className={styles.summaryItem}>
              <Text className={styles.summaryValue}>{summary.passRate}%</Text>
              <Text className={styles.summaryLabel}>通过率</Text>
            </View>
          </View>
          <View className={styles.summaryRow}>
            <View className={styles.summaryItem}>
              <Text className={styles.summaryValue}>{summary.apiSuccessRate}%</Text>
              <Text className={styles.summaryLabel}>接口成功率</Text>
            </View>
            <View className={styles.summaryItem}>
              <Text className={styles.summaryValue}>{summary.accuracy}%</Text>
              <Text className={styles.summaryLabel}>结果准确率</Text>
            </View>
            <View className={styles.summaryItem}>
              <Text className={styles.summaryValue}>{summary.durationMs}ms</Text>
              <Text className={styles.summaryLabel}>总耗时</Text>
            </View>
            <View className={styles.summaryItem}>
              <Text className={styles.summaryValue}>{summary.within30s ? '达标' : '超标'}</Text>
              <Text className={styles.summaryLabel}>30 秒预算</Text>
            </View>
          </View>
          <Text className={styles.reportMeta}>
            {report.startedAt} · SDK {report.env.sdkVersion} · {report.env.platform}
          </Text>
        </View>
      )}

      {failedCases.length > 0 && (
        <View className={styles.failCard}>
          <Text className={styles.failTitle}>失败用例（{failedCases.length}）</Text>
          {failedCases.map((item) => (
            <View className={styles.failItem} key={item.id}>
              <Text className={styles.failName}>{item.name}</Text>
              <Text className={styles.failDetail}>错误：{item.error || item.actual}</Text>
              <Text className={styles.failDetail}>复现：{item.repro}</Text>
            </View>
          ))}
        </View>
      )}

      {report && (
        <View className={styles.caseCard}>
          <Text className={styles.caseTitle}>用例明细</Text>
          <ScrollView className={styles.caseList} scrollY>
            {report.cases.map((item) => (
              <View className={styles.caseItem} key={item.id}>
                <View className={styles.caseHead}>
                  <View className={styles.caseLeft}>
                    <View className={[styles.badge, styles[`badge_${item.status}`]].join(' ')}>
                      <Text className={styles.badgeText}>{STATUS_TEXT[item.status]}</Text>
                    </View>
                    <Text className={styles.caseName}>{item.name}</Text>
                  </View>
                  <Text className={styles.caseDuration}>{item.durationMs}ms</Text>
                </View>
                <Text className={styles.caseLine}>期望：{item.expected}</Text>
                <Text className={styles.caseLine}>实际：{item.actual}</Text>
                {item.status === 'failed' && (
                  <>
                    <Text className={styles.caseError}>错误：{item.error}</Text>
                    <Text className={styles.caseError}>复现：{item.repro}</Text>
                  </>
                )}
              </View>
            ))}
          </ScrollView>
        </View>
      )}

      {!report && !running && (
        <View className={styles.emptyCard}>
          <Text className={styles.emptyText}>尚未执行测试。点击「开始冒烟测试」后自动切换核心页面并校验。</Text>
          <Text className={styles.emptyTip}>入口：首页长按底部版本信息，也可直接访问 /smoke/pages/index/index</Text>
        </View>
      )}
    </View>
  )
}
