import { create } from 'zustand'
import { getRealtimeVersions, onRealtimeChange, onRealtimeStatus } from '../services/realtime'
import type { RealtimeStatus } from '../services/realtime'

interface RealtimeState {
  status: RealtimeStatus
  versions: Record<string, number>
  lastDomain: string
  lastChangeAt: number
}

/** 实时连接状态与各域版本，供页面做「同步中/已同步」提示 */
export const useRealtimeStore = create<RealtimeState>(() => ({
  status: 'closed',
  versions: getRealtimeVersions(),
  lastDomain: '',
  lastChangeAt: 0
}))

onRealtimeStatus((status) => {
  useRealtimeStore.setState({ status })
})

onRealtimeChange((domain, version) => {
  useRealtimeStore.setState((state) => ({
    versions: { ...state.versions, [domain]: version },
    lastDomain: domain,
    lastChangeAt: Date.now()
  }))
})
