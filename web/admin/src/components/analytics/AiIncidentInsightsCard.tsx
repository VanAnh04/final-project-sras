import React, { useMemo, useState } from 'react';
import {
  RefreshCw,
  CheckCircle2,
  Clock,
  ChevronDown,
  ChevronUp,
  Package,
  X,
  Send,
  Phone,
  MapPin,
  Store,
  Search,
  ChevronRight,
  BellRing,
  Sparkles,
} from 'lucide-react';
import { analyticsApi } from '../../api/analyticsApi';
import { resolveFileUrl } from '../../api/axiosClient';
import type { AiAnalyticsInsight, GarageRestockAlert } from '../../types/analytics';
import { AiInsightsCardSkeleton } from './AiInsightsCardSkeleton';

interface Props {
  insight: AiAnalyticsInsight | null;
  loading: boolean;
  onRefresh: () => void;
  /** Lần phân tích gần nhất lỗi -> nút hiện "Phân Tích Lại" */
  failed?: boolean;
}

type NotificationTemplateType = 'BOTH' | 'ADD_SERVICE' | 'MAINTAIN_STOCK';

const MAX_TITLE_LEN = 150;
const MAX_BODY_LEN = 500;

const splitPartDisplay = (rawName: string): { mainName: string; compatNote: string | null } => {
  const match = rawName.match(/^(.*?)\s*\(([^)]+)\)\s*$/);
  if (match && match[1].trim()) {
    return {
      mainName: match[1].trim(),
      compatNote: match[2].trim(),
    };
  }
  return { mainName: rawName.trim(), compatNote: null };
};

const shortenPartName = (name: string) => {
  const cleaned = name.replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned.length > 38 ? cleaned.slice(0, 35).trim() + '...' : cleaned;
};

const formatCompactPartList = (parts: { partName: string }[], maxChars: number) => {
  const names = parts.map((p) => shortenPartName(p.partName));
  if (names.length === 0) return '';
  let result = '';
  let included = 0;
  for (let i = 0; i < names.length; i++) {
    const candidate = included === 0 ? names[i] : `${result}, ${names[i]}`;
    const remaining = names.length - (i + 1);
    const suffix = remaining > 0 ? ` và ${remaining} phụ tùng khác` : '';
    if (candidate.length + suffix.length > maxChars && included > 0) {
      return `${result} và ${names.length - included} phụ tùng khác`;
    }
    result = candidate;
    included++;
  }
  return result;
};

const clampText = (text: string, maxLen: number) =>
  text.length <= maxLen ? text : text.slice(0, maxLen - 3).trimEnd() + '...';

const buildGarageNotificationTemplate = (
  garage: GarageRestockAlert,
  template: NotificationTemplateType
) => {
  const parts = garage.suggestedParts || [];
  const disabledParts = parts.filter((p) => !p.serviceEnabled);
  const enabledParts = parts.filter((p) => Boolean(p.serviceEnabled));

  if (template === 'ADD_SERVICE') {
    const targetList = disabledParts.length > 0 ? disabledParts : parts;
    const partText = formatCompactPartList(targetList, 130);
    const title = clampText(`Đề xuất mở rộng dịch vụ cứu hộ — ${garage.garageName}`, MAX_TITLE_LEN);
    const body = clampText(
      `Kính gửi Quý đối tác ${garage.garageName},\n\nCác hạng mục phụ tùng sau hiện rất phổ biến và khách hàng thường xuyên gặp sự cố cần cứu hộ: ${partText}.\n\nHệ thống ghi nhận Gara chưa kích hoạt dịch vụ cho các hạng mục này. Quý Gara nên sớm bật cung cấp và chuẩn bị sẵn phụ tùng để mở rộng khả năng tiếp nhận đơn và gia tăng doanh thu.\n\nTrân trọng, Ban Quản trị SRAS.`,
      MAX_BODY_LEN
    );
    return { title, body };
  }

  if (template === 'MAINTAIN_STOCK') {
    const targetList = enabledParts.length > 0 ? enabledParts : parts;
    const partText = formatCompactPartList(targetList, 135);
    const title = clampText(`Đề xuất duy trì nguồn hàng cứu hộ — ${garage.garageName}`, MAX_TITLE_LEN);
    const body = clampText(
      `Kính gửi Quý đối tác ${garage.garageName},\n\nTheo thống kê cứu hộ gần đây, các dịch vụ & phụ tùng sau rất phổ biến và khách hàng thường xuyên gặp phải: ${partText}.\n\nQuý Gara nên kiểm tra kho định kỳ và duy trì nguồn hàng luôn ở mức an toàn để sẵn sàng tiếp nhận đơn cứu hộ kịp thời, đảm bảo trải nghiệm tốt nhất cho khách hàng.\n\nTrân trọng, Ban Quản trị SRAS.`,
      MAX_BODY_LEN
    );
    return { title, body };
  }

  // BOTH: gộp cả 2 nội dung chuyên nghiệp, luôn nằm gọn dưới 500 ký tự
  const sections: string[] = [];
  if (disabledParts.length > 0) {
    sections.push(
      `• Nên bật thêm dịch vụ (nhu cầu cao): ${formatCompactPartList(disabledParts, 90)}.`
    );
  }
  if (enabledParts.length > 0) {
    sections.push(
      `• Duy trì nguồn hàng ở mức an toàn để sẵn sàng nhận đơn: ${formatCompactPartList(enabledParts, 90)}.`
    );
  }

  const title = clampText(`Khuyến nghị dịch vụ & nguồn hàng cứu hộ — ${garage.garageName}`, MAX_TITLE_LEN);
  const body = clampText(
    `Kính gửi Quý đối tác ${garage.garageName},\n\nDựa trên các sự cố phổ biến khách hàng thường gặp gần đây, SRAS khuyến nghị Quý Gara:\n${sections.join('\n')}\n\nViệc chủ động chuẩn bị sẽ giúp Gara tối ưu tỷ lệ nhận đơn và phục vụ khách hàng nhanh chóng. Trân trọng, Ban Quản trị SRAS.`,
    MAX_BODY_LEN
  );
  return { title, body };
};

export const AiIncidentInsightsCard: React.FC<Props> = ({ insight, loading, onRefresh, failed = false }) => {
  const [isExpanded, setIsExpanded] = useState<boolean>(true);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [failedAvatars, setFailedAvatars] = useState<Record<number, boolean>>({});

  // Modal chi tiết phụ tùng của 1 Gara
  const [detailGarageId, setDetailGarageId] = useState<number | null>(null);

  // Modal gửi thông báo chung cho 1 Gara
  const [notifyGarage, setNotifyGarage] = useState<GarageRestockAlert | null>(null);
  const [selectedTemplate, setSelectedTemplate] = useState<NotificationTemplateType>('BOTH');
  const [draftTitle, setDraftTitle] = useState<string>('');
  const [draftBody, setDraftBody] = useState<string>('');
  const [sending, setSending] = useState<boolean>(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [sentGarages, setSentGarages] = useState<Record<number, boolean>>({});
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  // Chỉ giữ các phụ tùng thực sự có lượt sử dụng cứu hộ (> 0)
  const garageAlerts = useMemo(() => {
    const raw = insight?.garageRestockAlerts || [];
    return raw
      .map((alert) => ({
        ...alert,
        suggestedParts: (alert.suggestedParts || []).filter((p) => (p.platformDemandQty || 0) > 0),
      }))
      .filter((alert) => alert.suggestedParts.length > 0);
  }, [insight]);

  const filteredGarages = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return garageAlerts;
    return garageAlerts.filter(
      (g) =>
        (g.garageName || '').toLowerCase().includes(q) ||
        (g.address || '').toLowerCase().includes(q) ||
        (g.phone || '').toLowerCase().includes(q)
    );
  }, [garageAlerts, searchQuery]);

  const activeDetailGarage = useMemo(() => {
    if (detailGarageId === null) return null;
    return garageAlerts.find((g) => g.garageId === detailGarageId) || null;
  }, [detailGarageId, garageAlerts]);

  const openGarageNotifyModal = (garage: GarageRestockAlert) => {
    const hasDisabled = garage.suggestedParts.some((p) => !p.serviceEnabled);
    const hasEnabled = garage.suggestedParts.some((p) => Boolean(p.serviceEnabled));
    const defaultTpl: NotificationTemplateType =
      hasDisabled && hasEnabled ? 'BOTH' : hasDisabled ? 'ADD_SERVICE' : 'MAINTAIN_STOCK';
    const built = buildGarageNotificationTemplate(garage, defaultTpl);
    setNotifyGarage(garage);
    setSelectedTemplate(defaultTpl);
    setDraftTitle(built.title);
    setDraftBody(built.body);
    setSendError(null);
  };

  const handleSwitchTemplate = (tpl: NotificationTemplateType) => {
    if (!notifyGarage) return;
    setSelectedTemplate(tpl);
    const built = buildGarageNotificationTemplate(notifyGarage, tpl);
    setDraftTitle(built.title);
    setDraftBody(built.body);
  };

  const handleConfirmSend = async () => {
    if (!notifyGarage) return;
    if (!draftTitle.trim() || !draftBody.trim()) {
      setSendError('Vui lòng nhập đầy đủ tiêu đề và nội dung thông báo.');
      return;
    }
    try {
      setSending(true);
      setSendError(null);
      await analyticsApi.sendGarageWarning(notifyGarage.garageId, draftTitle.trim(), draftBody.trim());
      setSentGarages((prev) => ({ ...prev, [notifyGarage.garageId]: true }));
      const gName = notifyGarage.garageName;
      setNotifyGarage(null);
      setToastMessage(`Đã gửi thông báo tới chủ gara "${gName}" thành công.`);
      setTimeout(() => setToastMessage(null), 4000);
    } catch (err: any) {
      setSendError(err?.response?.data?.message || err?.message || 'Không thể gửi thông báo tới gara.');
    } finally {
      setSending(false);
    }
  };

  if (!insight && !loading) {
    return (
      <div className="bg-white rounded-2xl border border-orange-100 shadow-sm overflow-hidden transition-all">
        <div className="bg-gradient-to-r from-orange-500/10 via-amber-500/10 to-orange-500/10 p-5 border-b border-orange-100 flex items-center justify-between gap-4">
          <div>
            <h3 className="font-extrabold text-gray-900 text-sm md:text-base">
              Phân Tích & Gợi Ý Nhập Kho Phụ Tùng Cho Gara
            </h3>
            <p className="text-xs text-gray-500 mt-0.5">
              Xem danh sách Gara, kiểm tra trạng thái bật/tắt các phụ tùng hay được cứu hộ và gửi thông báo trực tiếp
            </p>
          </div>
          <button
            onClick={onRefresh}
            className="px-4 py-2 rounded-xl bg-gradient-to-r from-orange-500 to-amber-500 hover:from-orange-600 hover:to-amber-600 text-white font-bold text-xs flex items-center gap-2 shadow-sm shadow-orange-200 transition-all cursor-pointer"
          >
            <span>{failed ? 'Phân Tích Lại' : 'Phân Tích Dữ Liệu'}</span>
          </button>
        </div>

        <div className="p-8 flex flex-col items-center justify-center text-center min-h-[220px] bg-gradient-to-b from-orange-50/20 via-white to-amber-50/10">
          <div className="w-14 h-14 rounded-2xl bg-orange-50 border border-orange-100 flex items-center justify-center text-orange-500 shadow-sm mb-3">
            <Store className="w-7 h-7 text-orange-500" />
          </div>
          <h4 className="font-bold text-gray-900 text-base mb-1.5">
            {failed ? 'Phân tích cho chu kỳ này chưa hoàn tất' : 'Chưa có dữ liệu phân tích cho chu kỳ này'}
          </h4>
          <p className="text-xs text-gray-500 max-w-md mx-auto mb-5 leading-relaxed">
            Nhấn nút phân tích để xem danh sách các Gara và tình trạng bật/tắt những phụ tùng cứu hộ được sử dụng nhiều nhất.
          </p>
          <button
            onClick={onRefresh}
            className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-orange-500 to-amber-500 hover:from-orange-600 hover:to-amber-600 text-white font-bold text-xs flex items-center gap-2 shadow-md shadow-orange-200 transition-all cursor-pointer hover:scale-105 active:scale-95"
          >
            <span>{failed ? 'Phân Tích Lại' : 'Bắt Đầu Phân Tích'}</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden transition-all">
      {/* Toast Notification */}
      {toastMessage && (
        <div className="bg-emerald-50 border-b border-emerald-200 px-6 py-3 flex items-center justify-between text-xs font-bold text-emerald-800">
          <span className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
            {toastMessage}
          </span>
          <button onClick={() => setToastMessage(null)} className="text-emerald-600 hover:text-emerald-800 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* 1. Header Card */}
      <div className="px-6 py-5 border-b border-gray-100 bg-gradient-to-r from-orange-50/50 via-white to-white flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start gap-3.5">
          <div className="w-10 h-10 rounded-xl bg-orange-50 border border-orange-100 text-orange-600 flex items-center justify-center flex-shrink-0 mt-0.5">
            <Store className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2.5 flex-wrap">
              <h3 className="font-extrabold text-gray-900 text-base">
                Phân Tích & Gợi Ý Nhập Kho Phụ Tùng Cho Gara
              </h3>
              {garageAlerts.length > 0 && (
                <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-orange-50 text-orange-700 border border-orange-200/70">
                  {garageAlerts.length} Gara đối tác
                </span>
              )}
            </div>
            <div className="text-xs text-gray-500 mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span>Chọn Gara để kiểm tra trạng thái bật/tắt các phụ tùng hay được cứu hộ và gửi thông báo</span>
              {insight?.generatedAt && (
                <span className="inline-flex items-center gap-1 text-[11px] text-gray-400">
                  · <Clock className="w-3 h-3" /> {new Date(insight.generatedAt).toLocaleString('vi-VN')}
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 self-end sm:self-center">
          <button
            onClick={onRefresh}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-orange-200/80 bg-white hover:bg-orange-50 text-orange-600 font-bold text-xs transition-colors disabled:opacity-50 cursor-pointer"
            title="Làm mới phân tích"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Làm mới</span>
          </button>
          <button
            onClick={() => setIsExpanded(!isExpanded)}
            className="p-2 rounded-xl border border-gray-200/80 text-gray-400 hover:text-gray-700 hover:bg-gray-50 transition-colors cursor-pointer"
            title={isExpanded ? 'Thu gọn' : 'Mở rộng'}
          >
            {isExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </button>
        </div>
      </div>

      {/* 2. Loading state */}
      {loading && (
        <AiInsightsCardSkeleton loadingMessage="Hệ thống đang tổng hợp danh sách Gara và trạng thái phụ tùng cứu hộ..." />
      )}

      {/* 3. Main Content Body: Lưới thẻ Gara 2 cột nổi bật */}
      {!loading && insight && isExpanded && (
        <div className="p-6 bg-gradient-to-b from-orange-50/40 via-slate-50/60 to-slate-50/40">
          {garageAlerts.length === 0 ? (
            <div className="py-12 px-6 text-center rounded-2xl bg-white border border-dashed border-orange-200 space-y-2 shadow-2xs">
              <div className="inline-flex p-3 rounded-2xl bg-orange-50 text-orange-600 mb-1">
                <Package className="w-6 h-6" />
              </div>
              <h5 className="font-bold text-gray-900 text-sm">
                Chưa có phụ tùng nào phát sinh sử dụng trong các đơn cứu hộ kỳ này
              </h5>
              <p className="text-xs text-gray-500 max-w-md mx-auto">
                Hãy chọn khoảng thời gian rộng hơn (30 ngày hoặc Tháng này) để kiểm tra danh sách Gara và các phụ tùng phổ biến.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {/* Tiêu đề mục & Thanh tìm kiếm nổi bật */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <span className="w-1.5 h-5 rounded-full bg-gradient-to-b from-orange-500 to-amber-400" />
                  <span className="text-xs font-extrabold text-gray-800 uppercase tracking-wider">
                    Danh Sách Gara Đối Tác
                  </span>
                  <span className="px-2 py-0.5 rounded-full bg-orange-100 text-orange-700 text-[11px] font-extrabold">
                    {filteredGarages.length}
                  </span>
                </div>
                <div className="relative w-full sm:w-80">
                  <Search className="w-4 h-4 text-orange-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Tìm tên gara, số điện thoại hoặc địa chỉ..."
                    className="w-full pl-9 pr-3.5 py-2.5 rounded-xl border border-orange-200/80 bg-white shadow-2xs text-xs font-medium text-gray-800 placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-orange-500/25 focus:border-orange-500 transition-all"
                  />
                </div>
              </div>

              {filteredGarages.length === 0 ? (
                <div className="py-10 text-center rounded-2xl bg-white border border-gray-200/70 text-xs text-gray-500 shadow-2xs">
                  Không tìm thấy gara nào khớp với từ khóa &ldquo;{searchQuery}&rdquo;.
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {filteredGarages.map((alert) => {
                    const isSent = alert.notificationSent || sentGarages[alert.garageId];
                    const initials = (alert.garageName || 'G')
                      .replace(/^Gara\s+/i, '')
                      .split(/\s+/)
                      .slice(0, 2)
                      .map((w) => w[0]?.toUpperCase() || '')
                      .join('') || 'G';

                    const resolvedAvatar =
                      alert.avatarUrl && !failedAvatars[alert.garageId]
                        ? resolveFileUrl(alert.avatarUrl)
                        : '';

                    return (
                      <div
                        key={alert.garageId}
                        onClick={() => setDetailGarageId(alert.garageId)}
                        className="group relative overflow-hidden rounded-2xl border border-orange-200/70 bg-white shadow-sm shadow-slate-200/70 hover:border-orange-400 hover:shadow-lg hover:shadow-orange-200/50 hover:-translate-y-0.5 transition-all duration-200 cursor-pointer flex flex-col justify-between"
                      >
                        {/* Thanh nhấn màu thương hiệu cạnh trái */}
                        <div
                          className={`absolute top-0 left-0 bottom-0 w-1.5 ${
                            isSent
                              ? 'bg-gradient-to-b from-emerald-500 to-teal-400'
                              : 'bg-gradient-to-b from-orange-500 to-amber-400'
                          }`}
                        />

                        {/* Nội dung chính của thẻ */}
                        <div className="p-4 pl-5 flex items-start gap-3.5 min-w-0">
                          {/* Avatar Gara (ảnh thật, tự fallback về monogram cam nổi bật) */}
                          {resolvedAvatar ? (
                            <img
                              src={resolvedAvatar}
                              alt={alert.garageName}
                              onError={() =>
                                setFailedAvatars((prev) => ({ ...prev, [alert.garageId]: true }))
                              }
                              className="w-13 h-13 rounded-2xl object-cover ring-2 ring-orange-100 border border-orange-200/70 shadow-xs flex-shrink-0 bg-orange-50 group-hover:ring-orange-300 transition-all"
                            />
                          ) : (
                            <div className="w-13 h-13 rounded-2xl bg-gradient-to-br from-orange-500 to-amber-500 text-white font-black text-sm flex items-center justify-center flex-shrink-0 shadow-sm shadow-orange-200 ring-2 ring-orange-100 group-hover:scale-105 transition-transform">
                              {initials}
                            </div>
                          )}

                          <div className="min-w-0 flex-1 space-y-1.5">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-extrabold text-gray-900 text-[15px] tracking-tight truncate group-hover:text-orange-600 transition-colors">
                                {alert.garageName}
                              </span>
                              {isSent && (
                                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-extrabold flex-shrink-0 shadow-2xs">
                                  <CheckCircle2 className="w-3 h-3" />
                                  Đã gửi TB
                                </span>
                              )}
                            </div>

                            {alert.phone && (
                              <div className="text-xs text-gray-700 flex items-center gap-1.5 font-semibold">
                                <Phone className="w-3.5 h-3.5 text-orange-500 flex-shrink-0" />
                                <span>{alert.phone}</span>
                              </div>
                            )}

                            {alert.address && (
                              <div className="text-xs text-gray-500 flex items-start gap-1.5" title={alert.address}>
                                <MapPin className="w-3.5 h-3.5 text-orange-400 flex-shrink-0 mt-0.5" />
                                <span className="line-clamp-1">{alert.address}</span>
                              </div>
                            )}
                          </div>
                        </div>

                        {/* Thanh hành động chân thẻ với nền cam dịu + nút gradient nổi bật */}
                        <div className="px-4 pl-5 py-3 bg-gradient-to-r from-orange-50/55 via-amber-50/35 to-white border-t border-orange-100/80 flex items-center justify-between gap-3">
                          <span className="text-[11px] font-semibold text-gray-500 group-hover:text-gray-700 transition-colors truncate">
                            Kiểm tra trạng thái phụ tùng & gửi thông báo
                          </span>
                          <span className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-xl bg-gradient-to-r from-orange-500 to-amber-500 group-hover:from-orange-600 group-hover:to-amber-600 text-white text-xs font-bold shadow-sm shadow-orange-200/80 transition-all flex-shrink-0">
                            Xem chi tiết
                            <ChevronRight className="w-3.5 h-3.5 transition-transform group-hover:translate-x-0.5" />
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* MODAL CHI TIẾT PHỤ TÙNG CỦA 1 GARA */}
      {activeDetailGarage && (
        <div
          className="fixed inset-0 bg-slate-900/50 backdrop-blur-[3px] z-50 flex items-center justify-center p-4"
          onClick={() => setDetailGarageId(null)}
        >
          <div
            className="bg-white rounded-3xl max-w-2xl w-full max-h-[88vh] flex flex-col shadow-2xl shadow-slate-900/20 border border-gray-200/70 overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Dải nhấn cam trên đỉnh modal */}
            <div className="h-1.5 w-full bg-gradient-to-r from-orange-500 via-amber-500 to-orange-400" />

            {/* Header Modal Chi Tiết */}
            <div className="px-6 py-5 border-b border-gray-100 flex items-start justify-between gap-4 bg-white">
              <div className="flex items-center gap-3.5 min-w-0">
                {activeDetailGarage.avatarUrl && !failedAvatars[activeDetailGarage.garageId] ? (
                  <img
                    src={resolveFileUrl(activeDetailGarage.avatarUrl)}
                    alt={activeDetailGarage.garageName}
                    onError={() =>
                      setFailedAvatars((prev) => ({
                        ...prev,
                        [activeDetailGarage.garageId]: true,
                      }))
                    }
                    className="w-12 h-12 rounded-2xl object-cover border border-gray-200/80 shadow-xs flex-shrink-0 bg-orange-50"
                  />
                ) : (
                  <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-orange-500 to-amber-500 text-white font-black text-sm flex items-center justify-center shadow-sm shadow-orange-200 flex-shrink-0">
                    {(activeDetailGarage.garageName || 'G')
                      .replace(/^Gara\s+/i, '')
                      .split(/\s+/)
                      .slice(0, 2)
                      .map((w) => w[0]?.toUpperCase() || '')
                      .join('') || 'G'}
                  </div>
                )}

                <div className="space-y-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h4 className="font-extrabold text-gray-900 text-base tracking-tight">
                      {activeDetailGarage.garageName}
                    </h4>
                    {(activeDetailGarage.notificationSent || sentGarages[activeDetailGarage.garageId]) && (
                      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200/80 text-[10px] font-bold">
                        <CheckCircle2 className="w-3 h-3" />
                        Đã gửi TB
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-xs text-gray-500">
                    {activeDetailGarage.phone && (
                      <span className="inline-flex items-center gap-1.5 font-medium text-gray-600">
                        <Phone className="w-3.5 h-3.5 text-orange-500/80" />
                        {activeDetailGarage.phone}
                      </span>
                    )}
                    {activeDetailGarage.address && (
                      <span className="inline-flex items-center gap-1.5 text-gray-500">
                        <MapPin className="w-3.5 h-3.5 text-gray-400 flex-shrink-0" />
                        <span className="line-clamp-1">{activeDetailGarage.address}</span>
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setDetailGarageId(null)}
                className="w-9 h-9 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-500 hover:text-slate-800 flex items-center justify-center transition-colors flex-shrink-0 cursor-pointer"
                title="Đóng"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Body Modal: Danh sách thẻ phụ tùng hiện đại, không gãy dòng tiêu đề */}
            <div className="px-6 py-5 overflow-y-auto flex-1 bg-slate-50/40">
              <div className="flex items-center justify-between px-2 mb-3">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-extrabold text-slate-500 uppercase tracking-wider">
                  <Package className="w-3.5 h-3.5 text-orange-500" />
                  Phụ tùng được sử dụng nhiều
                </span>
                <span className="text-[11px] font-extrabold text-slate-500 uppercase tracking-wider whitespace-nowrap">
                  Trạng thái tại Gara
                </span>
              </div>

              <div className="space-y-2.5">
                {activeDetailGarage.suggestedParts.map((part, pIdx) => {
                  const isEnabled = Boolean(part.serviceEnabled);
                  const { mainName, compatNote } = splitPartDisplay(part.partName);
                  const rankBadgeClass =
                    pIdx === 0
                      ? 'bg-gradient-to-br from-orange-500 to-amber-500 text-white shadow-xs shadow-orange-200'
                      : pIdx < 3
                      ? 'bg-orange-50 text-orange-700 border border-orange-200/80'
                      : 'bg-slate-100 text-slate-600';

                  return (
                    <div
                      key={`${part.partName}-${pIdx}`}
                      className="px-4 py-3.5 rounded-2xl bg-white border border-gray-200/75 hover:border-orange-300/80 hover:shadow-sm hover:shadow-orange-100/50 transition-all flex items-center justify-between gap-4"
                    >
                      <div className="flex items-center gap-3.5 min-w-0 flex-1">
                        <span
                          className={`w-7 h-7 rounded-xl text-[11px] font-black flex items-center justify-center flex-shrink-0 ${rankBadgeClass}`}
                        >
                          {pIdx + 1}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="font-bold text-gray-900 text-[13px] leading-snug">
                            {mainName}
                          </div>
                          {compatNote && (
                            <div className="text-[11px] text-gray-400 mt-0.5 truncate" title={compatNote}>
                              Dòng xe: {compatNote}
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="flex-shrink-0">
                        {isEnabled ? (
                          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200/80 text-[11px] font-bold whitespace-nowrap">
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                            Đang bật
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-rose-50 text-rose-700 border border-rose-200/80 text-[11px] font-bold whitespace-nowrap">
                            <span className="w-1.5 h-1.5 rounded-full bg-rose-500" />
                            Chưa bật
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Footer Modal Chi Tiết */}
            <div className="px-6 py-4 border-t border-gray-100 bg-white flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="text-[11px] text-gray-500 flex items-center gap-1.5">
                {activeDetailGarage.notificationSent || sentGarages[activeDetailGarage.garageId] ? (
                  <>
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 flex-shrink-0" />
                    <span className="font-semibold text-emerald-700">
                      Đã gửi thông báo nhắc nhở tới ứng dụng Chủ Gara
                    </span>
                  </>
                ) : (
                  <>
                    <BellRing className="w-3.5 h-3.5 text-orange-500 flex-shrink-0" />
                    <span>Gửi khuyến nghị trực tiếp tới ứng dụng của Chủ Gara</span>
                  </>
                )}
              </div>

              <div className="flex items-center justify-end gap-2.5 flex-shrink-0">
                <button
                  type="button"
                  onClick={() => setDetailGarageId(null)}
                  className="px-4 py-2 rounded-xl border border-gray-200 bg-white hover:bg-gray-50 text-gray-700 font-bold text-xs transition-colors cursor-pointer"
                >
                  Đóng
                </button>

                <button
                  type="button"
                  onClick={() => openGarageNotifyModal(activeDetailGarage)}
                  className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-xl font-bold text-xs transition-all cursor-pointer ${
                    activeDetailGarage.notificationSent || sentGarages[activeDetailGarage.garageId]
                      ? 'border border-orange-200 bg-orange-50 hover:bg-orange-100 text-orange-700'
                      : 'bg-gradient-to-r from-orange-500 to-amber-500 hover:from-orange-600 hover:to-amber-600 text-white shadow-sm shadow-orange-200'
                  }`}
                >
                  <Send className="w-3.5 h-3.5" />
                  {activeDetailGarage.notificationSent || sentGarages[activeDetailGarage.garageId]
                    ? 'Gửi lại thông báo'
                    : 'Gửi thông báo'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODAL CHỌN NỘI DUNG & GỬI THÔNG BÁO CHUNG TỚI CHỦ GARA */}
      {notifyGarage && (
        <div
          className="fixed inset-0 bg-slate-900/55 backdrop-blur-[3px] z-[60] flex items-center justify-center p-4"
          onClick={() => !sending && setNotifyGarage(null)}
        >
          <div
            className="bg-white rounded-3xl max-w-xl w-full shadow-2xl shadow-slate-900/20 border border-gray-200/70 overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Dải nhấn cam đồng bộ */}
            <div className="h-1.5 w-full bg-gradient-to-r from-orange-500 via-amber-500 to-orange-400" />

            <div className="p-6 space-y-5">
              {/* Header */}
              <div className="flex items-start justify-between gap-3 pb-4 border-b border-gray-100">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-10 h-10 rounded-2xl bg-gradient-to-br from-orange-500 to-amber-500 flex items-center justify-center text-white shadow-sm shadow-orange-200 flex-shrink-0">
                    <BellRing className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <h4 className="font-extrabold text-gray-900 text-sm truncate">
                      Gửi Thông Báo — {notifyGarage.garageName}
                    </h4>
                    <p className="text-[11px] text-gray-500 mt-0.5">
                      Thông báo sẽ gửi trực tiếp tới ứng dụng Chủ Gara; bạn có thể tùy chỉnh trước khi gửi
                    </p>
                  </div>
                </div>
                <button
                  onClick={() => setNotifyGarage(null)}
                  className="w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-500 hover:text-slate-800 flex items-center justify-center transition-colors flex-shrink-0 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Chọn mẫu nội dung chuyên nghiệp */}
              <div className="space-y-2">
                <label className="flex items-center gap-1.5 text-xs font-bold text-gray-700">
                  <Sparkles className="w-3.5 h-3.5 text-orange-500" />
                  Mẫu nội dung đề xuất chuyên nghiệp
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <button
                    type="button"
                    onClick={() => handleSwitchTemplate('BOTH')}
                    className={`p-3 rounded-2xl border text-left transition-all cursor-pointer ${
                      selectedTemplate === 'BOTH'
                        ? 'border-orange-500 bg-orange-50/70 ring-2 ring-orange-500/15 shadow-2xs'
                        : 'border-gray-200 hover:border-orange-200 bg-slate-50/40 hover:bg-white'
                    }`}
                  >
                    <div className="text-xs font-extrabold text-gray-900">Tổng hợp cả 2</div>
                    <div className="text-[10px] text-gray-500 mt-0.5 leading-snug">
                      Mở rộng dịch vụ & duy trì tồn kho an toàn
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleSwitchTemplate('ADD_SERVICE')}
                    className={`p-3 rounded-2xl border text-left transition-all cursor-pointer ${
                      selectedTemplate === 'ADD_SERVICE'
                        ? 'border-orange-500 bg-orange-50/70 ring-2 ring-orange-500/15 shadow-2xs'
                        : 'border-gray-200 hover:border-orange-200 bg-slate-50/40 hover:bg-white'
                    }`}
                  >
                    <div className="text-xs font-extrabold text-gray-900">Mở rộng dịch vụ</div>
                    <div className="text-[10px] text-gray-500 mt-0.5 leading-snug">
                      Bật thêm phụ tùng phổ biến để nhận đơn
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleSwitchTemplate('MAINTAIN_STOCK')}
                    className={`p-3 rounded-2xl border text-left transition-all cursor-pointer ${
                      selectedTemplate === 'MAINTAIN_STOCK'
                        ? 'border-orange-500 bg-orange-50/70 ring-2 ring-orange-500/15 shadow-2xs'
                        : 'border-gray-200 hover:border-orange-200 bg-slate-50/40 hover:bg-white'
                    }`}
                  >
                    <div className="text-xs font-extrabold text-gray-900">Duy trì nguồn hàng</div>
                    <div className="text-[10px] text-gray-500 mt-0.5 leading-snug">
                      Giữ tồn kho an toàn cho dịch vụ hay gặp
                    </div>
                  </button>
                </div>
              </div>

              {sendError && (
                <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs font-semibold text-rose-700">
                  {sendError}
                </div>
              )}

              <div className="space-y-3.5">
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="block text-xs font-bold text-gray-700">Tiêu đề thông báo</label>
                    <span className="text-[10px] text-gray-400 font-semibold">
                      {draftTitle.length}/{MAX_TITLE_LEN}
                    </span>
                  </div>
                  <input
                    type="text"
                    maxLength={MAX_TITLE_LEN}
                    value={draftTitle}
                    onChange={(e) => setDraftTitle(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl border border-gray-200 bg-slate-50/40 focus:bg-white text-xs font-semibold text-gray-900 focus:outline-none focus:ring-2 focus:ring-orange-500/25 focus:border-orange-500 transition-all"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="block text-xs font-bold text-gray-700">Nội dung chi tiết gửi Chủ Gara</label>
                    <span
                      className={`text-[10px] font-semibold ${
                        draftBody.length >= MAX_BODY_LEN ? 'text-rose-600' : 'text-gray-400'
                      }`}
                    >
                      {draftBody.length}/{MAX_BODY_LEN} ký tự
                    </span>
                  </div>
                  <textarea
                    rows={8}
                    maxLength={MAX_BODY_LEN}
                    value={draftBody}
                    onChange={(e) => setDraftBody(e.target.value)}
                    className="w-full px-3.5 py-3 rounded-xl border border-gray-200 bg-slate-50/40 focus:bg-white text-xs text-gray-800 leading-relaxed focus:outline-none focus:ring-2 focus:ring-orange-500/25 focus:border-orange-500 transition-all"
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-gray-100">
                <button
                  type="button"
                  onClick={() => setNotifyGarage(null)}
                  disabled={sending}
                  className="px-4 py-2 rounded-xl border border-gray-200 bg-white text-gray-600 hover:bg-gray-50 font-bold text-xs transition-colors cursor-pointer"
                >
                  Hủy
                </button>
                <button
                  type="button"
                  onClick={handleConfirmSend}
                  disabled={sending}
                  className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl bg-gradient-to-r from-orange-500 to-amber-500 hover:from-orange-600 hover:to-amber-600 text-white font-bold text-xs shadow-sm shadow-orange-200 disabled:opacity-50 transition-all cursor-pointer"
                >
                  <Send className="w-3.5 h-3.5" />
                  {sending ? 'Đang gửi...' : 'Xác nhận gửi thông báo'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
