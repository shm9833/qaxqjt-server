import { Text, View } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { useEffect, useState } from 'react'
import CoverImage from '../../components/CoverImage'
import { getUpcoming } from '../../services/api'
import styles from './index.module.scss'

const PHONE = '13993839833'

const FEATURES = [
  { title: '本戏全本', desc: '保留秦腔传统本戏结构，一场演完一个完整故事。' },
  { title: '折子精粹', desc: '精选经典折子戏，节奏紧凑，适合初次接触秦腔的观众。' },
  { title: '公益惠民', desc: '定期安排公益专场，凭预约免费入场，服务本地群众。' }
]

export default function About() {
  // 剧照取自剧团后台真实剧目海报，避免使用第三方随机占位图
  const [poster, setPoster] = useState('')

  useEffect(() => {
    getUpcoming(1)
      .then((list) => setPoster(list[0]?.play.banner || ''))
      .catch(() => undefined)
  }, [])

  const callTroupe = () => {
    Taro.makePhoneCall({ phoneNumber: PHONE }).catch(() => undefined)
  }

  return (
    <View className={styles.page}>
      <View className={styles.hero}>
        <Text className={styles.heroMark}>秦</Text>
        <Text className={styles.heroTitle}>秦安县秦剧团文化演出有限公司</Text>
        <Text className={styles.heroSub}>专业秦腔演出 · 云端预约服务</Text>
      </View>

      <View className={styles.card}>
        <Text className={styles.cardTitle}>剧团简介</Text>
        <Text className={styles.paragraph}>
          秦安县秦剧团文化演出有限公司长期扎根陇东南，以秦腔本戏、折子戏的演出与传承为主业，常年承担县内外文艺演出、下乡惠民演出与节庆专场任务。
        </Text>
        <Text className={styles.paragraph}>
          剧团坚持传统唱腔与舞台呈现并重，保留《火焰驹》《三滴血》《周仁回府》等经典保留剧目，同时创排贴近当代生活的现代戏。
        </Text>
      </View>

      <View className={styles.card}>
        <Text className={styles.cardTitle}>演出特色</Text>
        {FEATURES.map((item) => (
          <View className={styles.feature} key={item.title}>
            <Text className={styles.featureTitle}>{item.title}</Text>
            <Text className={styles.featureDesc}>{item.desc}</Text>
          </View>
        ))}
      </View>

      {poster && (
        <View className={styles.card}>
          <Text className={styles.cardTitle}>近期演出剧照</Text>
          <CoverImage src={poster} className={styles.scene} mode='aspectFill' />
          <Text className={styles.sceneTip}>秦安县秦剧团文化演出有限公司剧场 · 演出前 30 分钟开放入场</Text>
        </View>
      )}

      <View className={styles.card}>
        <Text className={styles.cardTitle}>联系与备案</Text>
        <View className={styles.infoRow}>
          <Text className={styles.infoLabel}>预约咨询</Text>
          <Text className={styles.infoValue} onClick={callTroupe}>
            {PHONE}
          </Text>
        </View>
        <View className={styles.infoRow}>
          <Text className={styles.infoLabel}>演出场馆</Text>
          <Text className={styles.infoValue}>秦安县秦剧团文化演出有限公司剧场</Text>
        </View>
        <View className={styles.infoRowLast}>
          <Text className={styles.infoLabel}>备案号</Text>
          <Text className={styles.infoValue}>陇ICP备2026010386号-1</Text>
        </View>
      </View>

      <View className={styles.footer}>
        <Text className={styles.footerText}>秦安县秦剧团文化演出有限公司云端预约管理系统 V1.0</Text>
      </View>
    </View>
  )
}
