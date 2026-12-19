import type { Tone } from '@/theme/tokens';

/** Trạng thái đơn → nhãn ngắn + tone (design-system §2.3). Dùng ở hộp thư, màn chat, màn Hoạt động. */
const STATUS_SHORT: Record<string, { label: string; tone: Tone }> = {
  SEARCHING: { label: 'Đang tìm gara', tone: 'accent' },
  PENDING_GARAGE: { label: 'Chờ gara nhận', tone: 'accent' },
  NO_GARAGE_FOUND: { label: 'Không có gara', tone: 'negative' },
  ACCEPTED: { label: 'Gara đã nhận', tone: 'accent' },
  ASSIGNED: { label: 'Đã gán thợ', tone: 'accent' },
  EN_ROUTE: { label: 'Thợ đang tới', tone: 'info' },
  ARRIVED: { label: 'Thợ đã đến', tone: 'positive' },
  DIAGNOSED: { label: 'Chờ duyệt báo giá', tone: 'warning' },
  REPAIRING_ONSITE: { label: 'Đang sửa tại chỗ', tone: 'positive' },
  TOWING: { label: 'Đang kéo xe', tone: 'info' },
  TOW_TO_GARAGE: { label: 'Đang sửa tại gara', tone: 'positive' },
  COMPLETED: { label: 'Chờ thanh toán', tone: 'warning' },
  AWAITING_PAYMENT: { label: 'Chờ thanh toán', tone: 'warning' },
  PAID: { label: 'Đã thanh toán', tone: 'positive' },
  RATED: { label: 'Đã đánh giá', tone: 'positive' },
  CANCELLED: { label: 'Đã hủy', tone: 'negative' },
  DECLINED: { label: 'Bị từ chối', tone: 'negative' },
};

export const rescueStatusShort = (status?: string | null): { label: string; tone: Tone } | null =>
  status ? STATUS_SHORT[status] ?? null : null;
