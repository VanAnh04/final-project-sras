import { Platform } from 'react-native';
import axiosClient from './axiosClient';
import { getPersistentDeviceId } from '../utils/device';

export type VehicleType = 'CAR' | 'MOTORBIKE';
export type RescueStatus =
  | 'DRAFT'
  | 'SEARCHING'
  | 'PENDING_GARAGE'
  | 'NO_GARAGE_FOUND'
  | 'ACCEPTED'
  | 'ASSIGNED'
  | 'EN_ROUTE'
  | 'ARRIVED'
  | 'DIAGNOSED'
  | 'REPAIRING_ONSITE'
  | 'TOW_TO_GARAGE'
  | 'TOWING'
  | 'DECLINED'
  | 'COMPLETED'
  | 'AWAITING_PAYMENT'
  | 'PAID'
  | 'RATED'
  | 'CANCELLED';

export interface CreateRescuePayload {
  vehicleType: VehicleType;
  symptom: string;
  pickupLat: number;
  pickupLng: number;
  pickupAddress?: string;
  locationNote?: string;
  /** Loại sự cố có cấu trúc (không nén vào symptom). */
  issueType?: string;
  /** SĐT liên hệ cho ca này (mặc định = SĐT tài khoản). */
  contactPhone?: string;
  customerVehicleId?: number;
  photoUrls?: string[];
  paymentMethod?: 'CASH' | 'BANK_TRANSFER';
  /** ID của gara khách chủ động chọn trước (null = tự động điều phối). */
  garageId?: number;
  /** Mã định danh cố định duy nhất của thiết bị máy (Persistent Device ID). */
  deviceId?: string;
}

export interface RescueRequestItemDto {
  id: number;
  name: string;
  price: number;
  quantity?: number;
  amount?: number;
  done?: boolean;
  note?: string;
  status?: 'PENDING' | 'APPROVED' | 'REJECTED' | string;
  phase?: 'ONSITE' | 'AT_GARAGE' | string;
  approvedBy?: 'CUSTOMER' | 'STAFF_VERIFIED' | 'STAFF_REJECTED' | string;
  approvalNote?: string | null;
  evidencePhotoUrl?: string | null;
  respondedAt?: string | null;
  serviceId?: number;
}

export interface RescueRequestDto {
  id: number;
  code: string;
  status: RescueStatus;
  vehicleType: VehicleType;
  symptom: string;
  pickupLat: number;
  pickupLng: number;
  pickupAddress?: string;
  locationNote?: string;
  rescueFee?: number;
  totalAmount?: number;
  dispatchDistanceKm?: number;
  contactPhone?: string;
  customer?: { id: number; name: string; phone: string; avatarUrl?: string | null } | null;
  createdAt?: string;
  enRouteAt?: string;
  arrivedAt?: string;
  completedAt?: string;
  estimatedCompletionAt?: string | null;
  rescuerLat?: number | null;
  rescuerLng?: number | null;
  rescuerLocationAt?: string | null;
  /** Vị trí khách đang chia sẻ; server chỉ trả cho chính khách và nhân viên được giao. */
  customerLat?: number | null;
  customerLng?: number | null;
  customerLocationAgeSec?: number | null;
  /** Điểm xe cứu hộ tới khi khách đã đi xa điểm đón; null là vẫn tới điểm đón. */
  meetLat?: number | null;
  meetLng?: number | null;
  garage?: {
    id: number;
    name: string;
    phone: string;
    address?: string;
    /** Điểm trung bình thật (1–5); null nếu chưa có đánh giá. */
    avgRating?: number | null;
    /** Số lượt đánh giá thật. */
    ratingCount?: number | null;
    lat?: number;
    lng?: number;
    avatarUrl?: string | null;
  } | null;
  staff?: {
    id: number;
    name: string;
    phone: string;
    /** Điểm trung bình thật (1–5); null nếu chưa có đánh giá. */
    rating?: number | null;
    /** Số lượt đánh giá thật. */
    ratingCount?: number | null;
    avatarUrl?: string | null;
  } | null;
  rescueVehicle?: { id: number; licensePlate: string; vehicleKind?: string } | null;
  photos?: string[];
  customerPhotos?: string[];
  diagnosisPhotos?: string[];
  paymentMethod?: 'CASH' | 'BANK_TRANSFER';
  cashConfirmedByCustomer?: boolean;
  cashSettled?: boolean;
  cashSettledAt?: string;
  inspectionFee?: number;
  repairFee?: number;
  towingFee?: number;
  serviceFee?: number;
  minPayableAmount?: number;
  repairItems?: RescueRequestItemDto[];
  quoteStatus?: 'PENDING' | 'ACCEPTED' | 'APPROVED' | 'DECLINED';
  quoteType?: 'ONSITE' | 'TOW' | string;
  towingReason?: string;
  isTowing?: boolean;
  quoteNote?: string;
  cancelReason?: string;
  cancelledAt?: string | null;
  cancelledBy?: 'CUSTOMER' | 'GARAGE' | 'ADMIN' | string | null;
  customerVehicle?: {
    id?: number;
    licensePlate?: string;
    brand?: string;
    model?: string;
    color?: string;
    vehicleType?: string;
  } | null;
  bomReportedAt?: string | null;
  bomWaitingMinutes?: number | null;
  bomReason?: string | null;
  bomPhotoUrl?: string | null;
  customerCounterExplanation?: string | null;
  customerCounterPhotoUrl?: string | null;
  gasCompensationAmount?: number | null;
  gasCompensationStatus?: 'AUTO_CREDITED' | 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED' | string | null;
  /** Mã định danh phần cứng máy cố định hoặc IP của thiết bị khi đặt đơn */
  deviceId?: string;
  customerIpAddress?: string;
  /** Đã gửi đánh giá dịch vụ cho đơn này hay chưa (truy xuất từ bảng ratings) */
  rated?: boolean;
  /** Cơ chế đặt cọc 50.000đ chống bom đơn (theo Tài khoản & Mã thiết bị máy) */
  depositRequired?: boolean;
  depositAmount?: number;
  depositStatus?: 'NONE' | 'PENDING' | 'PAID' | 'REFUNDED_TO_WALLET' | 'TRANSFERRED_TO_GARAGE' | 'FORFEITED_TO_SYSTEM' | string;
  depositPaymentLink?: string | null;
  depositPaidAt?: string | null;
}

export interface CheckDepositStatusDto {
  depositRequired: boolean;
  depositAmount: number;
  approvedBomCount: number;
  completedDepositCount: number;
  targetCompletedCount: number;
  customerDepositBalance: number;
  message: string;
}

// axiosClient interceptor trả về body (ApiResponse), nên res.data là payload bên trong.
const uploadPhoto = async (uri: string): Promise<string> => {
  const form = new FormData();
  const name = uri.split('/').pop()?.split('?')[0] || `photo_${Date.now()}.jpg`;
  const ext = /\.(\w+)$/.exec(name)?.[1]?.toLowerCase();
  const type = ext ? `image/${ext === 'jpg' ? 'jpeg' : ext}` : 'image/jpeg';

  if (Platform.OS === 'web' || uri.startsWith('blob:') || uri.startsWith('data:')) {
    const response = await fetch(uri);
    const blob = await response.blob();
    form.append('file', blob, name);
  } else {
    form.append('file', { uri, name, type } as any);
  }

  const res: any = await axiosClient.post('/upload', form, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
  
  const finalUrl = (res?.data?.url || res?.url || (typeof res?.data === 'string' ? res.data : '')) as string;
  if (!finalUrl) {
    console.error('❌ [uploadPhoto] Máy chủ không trả về URL:', res);
    throw new Error('Máy chủ không trả về đường dẫn ảnh hợp lệ');
  }
  console.log('✅ [uploadPhoto] Tải ảnh lên thành công:', finalUrl);
  return finalUrl;
};

const deletePhoto = async (url: string): Promise<void> => {
  if (!url) return;
  try {
    await axiosClient.delete('/upload', { params: { url } });
  } catch (err) {
    console.warn('Lỗi khi xóa file tạm / rollback:', err);
  }
};

export const rescueApi = {
  uploadPhoto,
  deletePhoto,

  create: async (payload: CreateRescuePayload): Promise<RescueRequestDto> => {
    let finalPayload = payload;
    try {
      const deviceId = await getPersistentDeviceId();
      if (deviceId) {
        finalPayload = { ...payload, deviceId };
      }
    } catch {}
    const res: any = await axiosClient.post('/rescue-requests', finalPayload);
    return res.data;
  },

  getStatus: async (id: number): Promise<RescueRequestDto> => {
    const res: any = await axiosClient.get(`/rescue-requests/${id}`);
    return (res?.data ?? res) as RescueRequestDto;
  },

  getOne: async (id: number): Promise<RescueRequestDto> => {
    const res: any = await axiosClient.get(`/rescue-requests/${id}`);
    return (res?.data ?? res) as RescueRequestDto;
  },

  mine: async (): Promise<RescueRequestDto[]> => {
    const res: any = await axiosClient.get('/rescue-requests/mine');
    const data = res?.data ?? res;
    return Array.isArray(data) ? data : [];
  },

  // Nhân viên/gara đẩy vị trí xe cứu hộ theo thời gian thực.
  updateLocation: async (id: number, lat: number, lng: number, heading?: number): Promise<RescueRequestDto> => {
    const res: any = await axiosClient.post(`/rescue-requests/${id}/location`, { lat, lng, heading });
    return res.data;
  },

  // Khách đang bật chia sẻ vị trí đẩy vị trí mới cho nhân viên.
  updateCustomerLocation: async (id: number, lat: number, lng: number, accuracy: number | null): Promise<void> => {
    await axiosClient.post(`/rescue-requests/${id}/customer-location`, { lat, lng, accuracy });
  },

  stopCustomerLocation: async (id: number): Promise<void> => {
    await axiosClient.delete(`/rescue-requests/${id}/customer-location`);
  },

  // Khách huỷ yêu cầu (khi còn SEARCHING / PENDING_GARAGE / ACCEPTED / ASSIGNED / EN_ROUTE).
  cancel: async (id: number): Promise<RescueRequestDto> => {
    const res: any = await axiosClient.post(`/rescue-requests/${id}/cancel`);
    return res.data;
  },

  // Thợ / Gara báo khách bom đơn (chờ >= 10 phút tại hiện trường)
  reportBom: async (
    id: number,
    data: { reason: string; photoUrl?: string; reporterLat?: number; reporterLng?: number }
  ): Promise<RescueRequestDto> => {
    const res: any = await axiosClient.post(`/rescue-requests/${id}/report-bom`, data);
    return (res?.data ?? res) as RescueRequestDto;
  },

  // Khách hàng gửi giải trình phản hồi lại cáo buộc bom đơn
  counterBom: async (
    id: number,
    data: { explanation: string; attachmentUrl?: string }
  ): Promise<RescueRequestDto> => {
    const res: any = await axiosClient.post(`/rescue-requests/${id}/counter-bom`, data);
    return (res?.data ?? res) as RescueRequestDto;
  },

  // Nhân viên: đơn cứu hộ hiện trường đang được gán cho mình (null nếu không có).
  staffActive: async (): Promise<RescueRequestDto | null> => {
    const res: any = await axiosClient.get('/rescue-requests/staff/active');
    if (!res) return null;
    const payload = res.data !== undefined ? res.data : res;
    return payload && payload.id ? (payload as RescueRequestDto) : null;
  },

  // Nhân viên: danh sách các đơn đã kéo về xưởng đang sửa / chờ thanh toán tại xưởng.
  staffWorkshop: async (): Promise<RescueRequestDto[]> => {
    const res: any = await axiosClient.get('/rescue-requests/staff/workshop');
    const data = res?.data ?? res;
    return Array.isArray(data) ? (data as RescueRequestDto[]) : [];
  },

  // Đẩy trạng thái tuần tự: EN_ROUTE / ARRIVED / COMPLETED.
  advance: async (id: number, status: RescueStatus): Promise<RescueRequestDto> => {
    const res: any = await axiosClient.post(`/rescue-requests/${id}/status`, { status });
    return (res?.data ?? res) as RescueRequestDto;
  },

  // Khách thanh toán chuyển khoản (mock trừ ngân hàng) → PAID.
  payTransfer: async (id: number): Promise<RescueRequestDto> => {
    const res: any = await axiosClient.post(`/rescue-requests/${id}/pay`);
    return (res?.data ?? res) as RescueRequestDto;
  },

  // Nhân viên/gara xác nhận đã nhận tiền mặt → PAID.
  confirmCash: async (id: number): Promise<RescueRequestDto> => {
    const res: any = await axiosClient.post(`/rescue-requests/${id}/confirm-cash`);
    return (res?.data ?? res) as RescueRequestDto;
  },

  // Khách hàng xác nhận chọn thanh toán bằng tiền mặt trực tiếp cho thợ.
  selectCash: async (id: number): Promise<RescueRequestDto> => {
    const res: any = await axiosClient.post(`/rescue-requests/${id}/select-cash`);
    return (res?.data ?? res) as RescueRequestDto;
  },

  // Thợ gửi báo giá + ảnh minh chứng chẩn đoán
  submitQuote: async (id: number, payload: {
    photoUrls?: string[];
    photoUrl?: string;
    repairItems?: any[];
    inspectionFee?: number;
    rescueFee?: number;
    towingFee?: number;
    repairFee?: number;
    quoteType?: 'ONSITE' | 'TOW' | string;
    isTowing?: boolean;
    towingReason?: string;
  }): Promise<RescueRequestDto> => {
    const res: any = await axiosClient.post(`/rescue-requests/${id}/quote`, payload);
    return (res?.data ?? res) as RescueRequestDto;
  },

  // Khách hàng đồng ý duyệt báo giá → REPAIRING_ONSITE
  acceptQuote: async (id: number): Promise<RescueRequestDto> => {
    const res: any = await axiosClient.post(`/rescue-requests/${id}/accept-quote`);
    return (res?.data ?? res) as RescueRequestDto;
  },

  // Khách hàng từ chối sửa chữa → chuyển sang thanh toán phí kiểm tra xe
  declineQuote: async (id: number): Promise<RescueRequestDto> => {
    const res: any = await axiosClient.post(`/rescue-requests/${id}/decline-quote`);
    return (res?.data ?? res) as RescueRequestDto;
  },

  // Thợ bổ sung hạng mục sửa chữa phát sinh
  addRepairItem: async (id: number, payload: {
    name: string;
    price: number;
    quantity?: number;
    serviceId?: number;
    note?: string;
    requiresApproval?: boolean;
  }): Promise<RescueRequestDto> => {
    const res: any = await axiosClient.post(`/rescue-requests/${id}/add-item`, payload);
    return (res?.data ?? res) as RescueRequestDto;
  },

  // Thợ xóa hạng mục sửa chữa phát sinh (lỡ thêm nhầm)
  deleteRepairItem: async (id: number, itemId: number): Promise<RescueRequestDto> => {
    const res: any = await axiosClient.delete(`/rescue-requests/${id}/items/${itemId}`);
    return (res?.data ?? res) as RescueRequestDto;
  },

  // Cập nhật thời gian dự kiến hoàn thành sửa chữa (hẹn giờ bàn giao xe)
  updateEstimatedCompletion: async (
    id: number,
    payload: string | { estimatedCompletionAt: string }
  ): Promise<RescueRequestDto> => {
    const estimatedCompletionAt = typeof payload === 'string' ? payload : payload.estimatedCompletionAt;
    const res: any = await axiosClient.put(`/rescue-requests/${id}/estimated-completion`, {
      estimatedCompletionAt,
    });
    return (res?.data ?? res) as RescueRequestDto;
  },

  // Khách hàng đồng ý duyệt phụ tùng phát sinh giá trị cao tại xưởng
  approveRepairItem: async (id: number, itemId: number): Promise<RescueRequestDto> => {
    const res: any = await axiosClient.post(`/rescue-requests/${id}/items/${itemId}/approve`);
    return (res?.data ?? res) as RescueRequestDto;
  },

  // Khách hàng từ chối phụ tùng phát sinh
  rejectRepairItem: async (id: number, itemId: number): Promise<RescueRequestDto> => {
    const res: any = await axiosClient.post(`/rescue-requests/${id}/items/${itemId}/reject`);
    return (res?.data ?? res) as RescueRequestDto;
  },

  // Thợ xác nhận phụ tùng theo thỏa thuận trực tiếp / qua điện thoại kèm bằng chứng
  staffConfirmRepairItem: async (
    id: number,
    itemId: number,
    payload?: { note?: string; evidencePhotoUrl?: string }
  ): Promise<RescueRequestDto> => {
    const res: any = await axiosClient.post(`/rescue-requests/${id}/items/${itemId}/staff-confirm`, payload || {});
    return (res?.data ?? res) as RescueRequestDto;
  },

  // Thợ hủy bỏ / từ chối hạng mục phát sinh (do khách không đồng ý hoặc không làm nữa)
  staffRejectRepairItem: async (
    id: number,
    itemId: number,
    payload?: { note?: string }
  ): Promise<RescueRequestDto> => {
    const res: any = await axiosClient.post(`/rescue-requests/${id}/items/${itemId}/staff-reject`, payload || {});
    return (res?.data ?? res) as RescueRequestDto;
  },

  // Khách hàng duyệt TOÀN BỘ phụ tùng phát sinh tại xưởng
  approveAllRepairItems: async (id: number): Promise<RescueRequestDto> => {
    const res: any = await axiosClient.post(`/rescue-requests/${id}/items/approve-all`);
    return (res?.data ?? res) as RescueRequestDto;
  },

  // Khách hàng từ chối TOÀN BỘ phụ tùng phát sinh tại xưởng
  rejectAllRepairItems: async (id: number): Promise<RescueRequestDto> => {
    const res: any = await axiosClient.post(`/rescue-requests/${id}/items/reject-all`);
    return (res?.data ?? res) as RescueRequestDto;
  },

  // Thợ xác nhận TOÀN BỘ phụ tùng theo thỏa thuận trực tiếp kèm bằng chứng
  staffConfirmAllRepairItems: async (
    id: number,
    payload?: { note?: string; evidencePhotoUrl?: string }
  ): Promise<RescueRequestDto> => {
    const res: any = await axiosClient.post(`/rescue-requests/${id}/items/staff-confirm-all`, payload || {});
    return (res?.data ?? res) as RescueRequestDto;
  },

  // Thợ hủy bỏ / từ chối TOÀN BỘ hạng mục phát sinh tại xưởng
  staffRejectAllRepairItems: async (
    id: number,
    payload?: { note?: string }
  ): Promise<RescueRequestDto> => {
    const res: any = await axiosClient.post(`/rescue-requests/${id}/items/staff-reject-all`, payload || {});
    return (res?.data ?? res) as RescueRequestDto;
  },

  // Kiểm tra trạng thái yêu cầu đặt cọc 50.000đ theo Tài khoản & Mã thiết bị máy
  checkDepositRequirement: async (): Promise<CheckDepositStatusDto> => {
    let deviceId: string | undefined;
    try {
      deviceId = await getPersistentDeviceId();
    } catch {}
    const res: any = await axiosClient.get('/rescue-requests/deposit-status', {
      params: deviceId ? { deviceId } : undefined,
    });
    return (res?.data ?? res) as CheckDepositStatusDto;
  },

  // Xác nhận đã nộp tiền cọc 50.000đ và điều phối Gara
  confirmDeposit: async (id: number): Promise<RescueRequestDto> => {
    const res: any = await axiosClient.post(`/rescue-requests/${id}/confirm-deposit`);
    return (res?.data ?? res) as RescueRequestDto;
  },

  // Tạo link QR PayOS cọc 50.000đ
  createDepositLink: async (requestId: number): Promise<any> => {
    const res: any = await axiosClient.post(`/payments/payos/create-deposit-link?requestId=${requestId}`);
    return res?.data ?? res;
  },

  // Kiểm tra trạng thái thanh toán cọc 50.000đ qua PayOS
  checkDepositPayOSStatus: async (orderCode: number | string): Promise<any> => {
    const res: any = await axiosClient.get(`/payments/payos/deposit-status/${orderCode}`);
    return res?.data ?? res;
  },
};

