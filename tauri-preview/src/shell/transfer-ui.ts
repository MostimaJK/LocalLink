import type { Locale } from './bridge'
import { words } from './labels'

export const activeTransfer = new Set(['queued', 'preparing', 'awaiting', 'transferring', 'confirming', 'receiving', 'verifying'])
const unit = ['B', 'KiB', 'MiB', 'GiB', 'TiB']

export function size(bytes = 0, locale: Locale = 'en'): string {
  if (bytes <= 0 || !Number.isFinite(bytes)) return '0 B'
  const power = Math.max(0, Math.min(unit.length - 1, Math.floor(Math.log(bytes) / Math.log(1024))))
  return `${(bytes / 1024 ** power).toLocaleString(locale, { maximumFractionDigits: power ? 1 : 0 })} ${unit[power]}`
}

const statuses: Record<string, [string, string, string]> = {
  queued: ['排隊中', '排队中', 'Queued'],
  preparing: ['準備中', '准备中', 'Preparing'],
  awaiting: ['等待確認', '等待确认', 'Waiting for confirmation'],
  transferring: ['傳送中', '发送中', 'Sending'],
  receiving: ['接收中', '接收中', 'Receiving'],
  verifying: ['驗證中', '校验中', 'Verifying'],
  confirming: ['確認中', '确认中', 'Confirming'],
  delivered: ['已傳送', '已发送', 'Sent'],
  received: ['已接收', '已接收', 'Received'],
  failed: ['失敗', '失败', 'Failed'],
  cancelled: ['已取消', '已取消', 'Cancelled'],
}
export function transferStatus(status: string, locale: Locale) {
  const text = statuses[status]
  return text ? words(locale, ...text) : status
}
