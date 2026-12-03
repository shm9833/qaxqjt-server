/** 演出票务相关类型（与后端 /v1/ticket/public/** 返回结构对齐） */

export type TicketEventType = 'temple_fair' | 'commercial' | 'public_welfare'
export type TicketSeatStatus = 'available' | 'held' | 'sold' | 'blocked'
export type TicketOrderStatus =
  | 'pending_payment'
  | 'paid'
  | 'issued'
  | 'checked_in'
  | 'cancelled'
  | 'expired'
  | 'refunded'

export interface TicketEventSummary {
  id: string
  eventNo: string
  type: TicketEventType
  typeLabel: string
  title: string
  subtitle: string
  posterUrl: string
  freeFlag: boolean
  identityRequired: boolean
  organizer: string
  sessionCount: number
  nextStartAt: string | null
  venueName: string
  minPrice: number | null
  maxPrice: number | null
}

export interface TicketTypeInfo {
  id: string
  name: string
  price: number
  inventory: number
  sold: number
  remaining: number
  minPerOrder: number
  maxPerOrder: number
  saleStatus?: 'onsale' | 'stopped'
  description: string
}

export interface TicketVenueBrief {
  id: string
  name: string
  address: string
  latitude: number | null
  longitude: number | null
  /** 坐标系统；缺省按 gcj02 处理，可选 wgs84 / bd09 */
  coordSystem?: string | null
}

export interface TicketSessionInfo {
  id: string
  sessionNo: string
  startAt: string
  endAt: string
  doorsOpenAt: string | null
  status: 'onsale' | 'closed' | 'cancelled' | 'finished'
  totalSeats: number
  soldSeats: number
  availableSeats: number
  ticketTypes: TicketTypeInfo[]
  venue: TicketVenueBrief | null
}

export interface TicketEventDetail {
  id: string
  eventNo: string
  type: TicketEventType
  typeLabel: string
  title: string
  subtitle: string
  posterUrl: string
  description: string
  organizer: string
  contactPhone: string
  freeFlag: boolean
  identityRequired: boolean
  sessions: TicketSessionInfo[]
}

export interface TicketSeat {
  id: string
  key: string
  areaCode: string
  areaName: string
  row: string
  no: string
  label: string
  ticketTypeId: string | null
  status: TicketSeatStatus
}

export interface SeatLayoutRow {
  label: string
  count?: number
  seats?: string[]
}

export interface SeatLayoutArea {
  code: string
  name: string
  ticketTypeName?: string
  rows: SeatLayoutRow[]
}

export interface SeatLayout {
  stage?: string
  areas: SeatLayoutArea[]
}

export interface SeatMapData {
  changed: boolean
  version: number
  updatedAt: string
  layout?: SeatLayout | null
  stats?: { total: number; available: number; held: number; sold: number; blocked: number }
  seats?: TicketSeat[]
}

export interface SeatHoldResult {
  holdToken: string
  expiresAt: string
  version: number
  seatIds: string[]
  seats: Array<{ id: string; label: string; ticketTypeId: string | null }>
}

export interface TicketETicket {
  ticketNo: string
  seatLabel: string
  status: 'valid' | 'used' | 'void' | 'refunded'
  qrPayload: string
  issuedAt: string
}

export interface TicketOrderDetail {
  orderNo: string
  status: TicketOrderStatus
  orderType: TicketEventType
  typeLabel: string
  customerName: string
  phone: string
  idCardMasked: string | null
  totalAmount: number
  payableAmount: number
  paidAmount: number
  feeAmount: number
  splitAmount: number
  freeFlag: boolean
  expireAt: string
  paidAt: string | null
  /** 支付方式：wxpay / offline（offline 表示线下收款，待工作人员确认到账） */
  paymentMethod?: string | null
  createdAt: string
  event: { id: string; title: string; posterUrl: string; typeLabel: string } | null
  session: { id: string; startAt: string; endAt: string } | null
  venue: { name: string; address: string } | null
  items: Array<{
    ticketName: string
    unitPrice: number
    quantity: number
    seatLabels: string
    subtotal: number
  }>
  tickets: TicketETicket[]
}

export interface MyTicketOrder {
  orderNo: string
  status: TicketOrderStatus
  orderType: TicketEventType
  typeLabel: string
  title: string
  posterUrl: string
  startAt: string | null
  endAt: string | null
  venueName: string
  venueAddress: string
  seatLabels: string
  quantity: number
  payableAmount: number
  paidAmount: number
  freeFlag: boolean
  expireAt: string
  createdAt: string
  tickets: TicketETicket[]
}

export interface TicketVenueDetail {
  id: string
  name: string
  province: string | null
  city: string | null
  district: string | null
  address: string
  latitude: number | null
  longitude: number | null
  /** 坐标系统；缺省按 gcj02 处理，可选 wgs84 / bd09 */
  coordSystem?: string | null
  contactName: string | null
  contactPhone: string | null
  facilities: Array<{ name: string; desc?: string }>
  transport: Array<{ type?: string; line: string; tip?: string }>
  arrivalGuide: string
  capacity: number
}
