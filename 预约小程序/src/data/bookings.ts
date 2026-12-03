import type { Booking } from '../types'

/** 首次进入时的演示预约（本地存储为空时写入） */
export const seedBookings: Booking[] = [
  {
    id: 'B20261110193001',
    playId: 'p02',
    playTitle: '三滴血',
    cover: 'https://picsum.photos/id/1018/300/300',
    sessionId: 's0201',
    date: '2026-11-18',
    time: '19:30',
    venue: '秦安县人民剧院',
    name: '张建国',
    phone: '13800001234',
    count: 2,
    amount: 80,
    status: 'confirmed',
    createdAt: '2026-11-10 19:30'
  },
  {
    id: 'B20261111101502',
    playId: 'p05',
    playTitle: '拾玉镯',
    cover: 'https://picsum.photos/id/1044/300/300',
    sessionId: 's0501',
    date: '2026-11-14',
    time: '14:30',
    venue: '陇城镇戏楼',
    name: '张建国',
    phone: '13800001234',
    count: 1,
    amount: 0,
    status: 'pending',
    remark: '希望靠前座位',
    createdAt: '2026-11-11 10:15'
  }
]
