import React, { useState, useCallback, useMemo, useRef } from 'react';
import {
  View,
  StyleSheet,
  ScrollView,
  Pressable,
  StatusBar,
  Alert,
  RefreshControl,
  Linking,
  useWindowDimensions,
  type ScrollViewInstance,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  MapPin,
  CheckCircle2,
  Navigation,
  Wrench,
  ChevronRight,
  Car,
  Banknote,
  MessageCircle,
} from 'lucide-react-native';
import axiosClient from '../../api/axiosClient';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { callManager } from '../../realtime/callManager';
import { canFreeCall } from '../../utils/call';
import {
  Button,
  ContactActions,
  EmptyState,
  ErrorState,
  KeyValueRow,
  PeerCard,
  SegmentedControl,
  Skeleton,
  StatusPill,
  TripProgress,
  Txt,
} from '@/components/rescue';
import type { TextTone } from '@/components/rescue/Txt';
import { C, HIT, LAYOUT, R, S } from '@/theme/tokens';
import { rescueStatusShort } from '@/utils/rescueStatus';

// Màn Nhiệm vụ của thợ cứu hộ — quy tắc giao diện: docs/design-system.md §12.
// Câu hỏi của màn: "Tôi đang có việc gì, và đã chạy được bao nhiêu?"
//  - Hiện trường: ca đang chạy (trạng thái, chặng, khách, hành động kế tiếp).
//  - Tại xưởng: xe đã kéo về đang sửa / chờ thu tiền.
//  - Lịch sử: sổ cuốc Hàng ngày / Hàng tuần (biểu đồ cột 7 ngày), tổng thu + danh sách cuốc của kỳ đang chọn.

// ─── Types ──────────────────────────────────────────────────────────────────


interface HistoryItem {
  id: number;
  code: string;
  status: string;
  symptom: string;
  pickupAddress: string;
  totalAmount: number | null;
  rescueFee: number | null;
  completedAt: string | null;
  createdAt: string;
  paymentMethod: string | null;
  customer: { id: number; name: string; phone: string; avatarUrl?: string | null } | null;
  vehicleType: string | null;
  licensePlate?: string | null;
  customerVehicle?: { licensePlate?: string | null } | null;
}

type HistoryMode = 'DAY' | 'WEEK';

// ─── Helpers ─────────────────────────────────────────────────────────────────

function formatDateTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  const now = new Date();
  const diffMs = now.getTime() - d.getTime();
  const diffDays = Math.floor(diffMs / 86400000);
  const timeStr = d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
  if (diffDays === 0) return `${timeStr} Hôm nay`;
  if (diffDays === 1) return `${timeStr} Hôm qua`;
  return `${timeStr} ${d.toLocaleDateString('vi-VN')}`;
}

function formatMoney(amount: number | null | undefined): string {
  if (!amount) return '0đ';
  return amount.toLocaleString('vi-VN') + 'đ';
}

function vehicleTypeLabel(vt: string | null): string {
  switch (vt) {
    case 'MOTORCYCLE':
    case 'MOTORBIKE':
      return 'Xe máy';
    case 'CAR':
      return 'Ô tô';
    case 'TRUCK':
      return 'Xe tải';
    default:
      return vt ?? 'Phương tiện';
  }
}

function paymentLabel(pm: string | null): string {
  switch (pm) {
    case 'CASH':
      return 'Tiền mặt';
    case 'BANK_TRANSFER':
      return 'Chuyển khoản';
    default:
      return pm ?? 'Chưa xác định';
  }
}

function getActivePaymentLabel(task: any): string {
  if (!task) return '';
  const isPaid = task.status === 'PAID' || task.status === 'RATED';
  if (!isPaid) return '';
  return task.paymentMethod === 'BANK_TRANSFER' ? 'Chuyển khoản' : 'Tiền mặt';
}


// ─── Helper hiển thị ─────────────────────────────────────────────────────────

const WEEKDAYS = ['Chủ nhật', 'Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6', 'Thứ 7'];
const WEEKDAY_SHORT = ['CN', 'Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6', 'Thứ 7'];
/** Sổ cuốc cho cuộn ngược tối đa 12 tuần (kể cả tuần hiện tại). */
const MAX_HISTORY_WEEKS = 12;
/** Bề rộng một ô trong dải ngày / dải tuần — dùng để cuộn ô đang chọn vào giữa. */
const DAY_ITEM_W = 52;
const WEEK_ITEM_W = 96;
const CHART_H = 132;

const pad2 = (n: number) => String(n).padStart(2, '0');
const isCancelledStatus = (s: string) => s === 'CANCELLED' || s === 'DECLINED';
const isPaidStatus = (s: string) => s === 'PAID' || s === 'RATED';

/** Tiền một cuốc được cộng vào "Tổng thu" — dòng đơn và con số tổng dùng chung để luôn khớp nhau. */
const itemRevenue = (it: HistoryItem) => (isCancelledStatus(it.status) ? 0 : it.totalAmount || it.rescueFee || 0);

/** Mốc thời gian của một cuốc: lúc hoàn tất, chưa có thì lúc tạo. */
function historyDate(it: HistoryItem): Date | null {
  const d = new Date(it.completedAt || it.createdAt);
  return isNaN(d.getTime()) ? null : d;
}

function startOfDay(d: Date): Date {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

function addDays(d: Date, n: number): Date {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}

/** Thứ 2 đầu tuần chứa ngày d. */
function mondayOf(d: Date): Date {
  const x = startOfDay(d);
  return addDays(x, -((x.getDay() + 6) % 7));
}

/** Số tuần ISO 8601 (tuần bắt đầu thứ 2). */
function isoWeek(d: Date): number {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return Math.ceil(((t.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
}

function formatClock(d: Date | null): string {
  return d ? `${pad2(d.getHours())}:${pad2(d.getMinutes())}` : '—';
}

function dayKey(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function dayLabel(d: Date): string {
  const diff = Math.round((startOfDay(new Date()).getTime() - startOfDay(d).getTime()) / 86400000);
  if (diff === 0) return 'Hôm nay';
  if (diff === 1) return 'Hôm qua';
  return `${WEEKDAYS[d.getDay()]}, ${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}`;
}

/** Tiền rút gọn cho nhãn trên cột biểu đồ: 397k, 1,2tr. */
function shortMoney(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace('.', ',').replace(/,0$/, '')}tr`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return formatMoney(n);
}

/** Một trạng thái duy nhất cho mỗi dòng; chỉ "chờ thanh toán" và "đã huỷ" mang màu cảnh báo. */
function historyStatus(item: HistoryItem): { label: string; tone: TextTone } {
  if (isCancelledStatus(item.status)) return { label: 'Đã huỷ', tone: 'negative' };
  if (item.status === 'PAID') return { label: 'Đã thanh toán', tone: 'positive' };
  if (item.status === 'COMPLETED' || item.status === 'AWAITING_PAYMENT') {
    return { label: 'Chờ thanh toán', tone: 'warning' };
  }
  return { label: 'Hoàn thành', tone: 'positive' };
}

type DayBucket = { items: HistoryItem[]; revenue: number; done: number };
type WeekBar = { key: string; date: Date; revenue: number; done: number; future: boolean };

function HistoryRow({ item, first, onPress }: { item: HistoryItem; first: boolean; onPress: () => void }) {
  const cancelled = isCancelledStatus(item.status);
  const status = historyStatus(item);
  const revenue = itemRevenue(item);
  const amountText = revenue > 0 ? `+${formatMoney(revenue)}` : '—';
  const name = item.customer?.name ?? 'Khách hàng';
  const meta = [
    vehicleTypeLabel(item.vehicleType),
    isPaidStatus(item.status) && item.paymentMethod ? paymentLabel(item.paymentMethod) : null,
    item.customer?.phone,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${name}, ${revenue > 0 ? amountText : 'không thu tiền'}, ${status.label}`}
      accessibilityHint="Mở chi tiết đơn"
      style={({ pressed }) => [styles.row, !first && styles.rowRule, pressed && styles.rowPressed]}
    >
      <View style={styles.rowLine}>
        <Txt variant="body" numberOfLines={1} style={styles.rowName}>
          {name}
        </Txt>
        <Txt variant="body" num style={[styles.rowAmount, (cancelled || revenue === 0) && styles.rowAmountOff]}>
          {amountText}
        </Txt>
      </View>
      <View style={styles.rowLine}>
        <Txt variant="meta" tone="faint" numberOfLines={1} style={styles.flex}>
          {meta}
        </Txt>
        <Txt variant="meta" tone="faint" num>
          {formatClock(historyDate(item))}
        </Txt>
      </View>
      {!!item.symptom && (
        <Txt variant="meta" tone="muted" numberOfLines={1}>
          {item.symptom}
        </Txt>
      )}
      <View style={styles.rowAddress}>
        <MapPin size={14} color={C.iconFaint} strokeWidth={2.2} />
        <Txt variant="meta" tone="faint" numberOfLines={1} style={styles.flex}>
          {item.pickupAddress ?? '—'}
        </Txt>
      </View>
      <View style={styles.rowLine}>
        <Txt variant="meta" tone="faint" num numberOfLines={1} style={styles.flex}>
          #{item.code}
        </Txt>
        <View style={styles.rowStatus}>
          <Txt variant="label" tone={status.tone}>
            {status.label}
          </Txt>
          <ChevronRight size={16} color={C.iconFaint} strokeWidth={2.2} />
        </View>
      </View>
    </Pressable>
  );
}

/**
 * Biểu đồ cột 7 ngày của tuần (thứ 2 → CN), một màu cam. Chạm một cột để xem tiền ngày đó: cột được chọn giữ cam
 * đậm + nhãn tiền phía trên, các cột khác nhạt đi; chạm lại để bỏ chọn. Ngày chưa tới không có cột và không chạm được.
 */
function WeekBars({
  bars,
  selected,
  onSelect,
}: {
  bars: WeekBar[];
  selected: string | null;
  onSelect: (key: string | null) => void;
}) {
  const max = Math.max(0, ...bars.map((b) => b.revenue));
  return (
    <View>
      <View style={styles.chartPlot}>
        {bars.map((b) => {
          const on = selected === b.key;
          const dim = selected != null && !on;
          const h = b.revenue > 0 ? Math.max(6, Math.round((b.revenue / max) * CHART_H)) : 2;
          return (
            <Pressable
              key={b.key}
              disabled={b.future}
              onPress={() => onSelect(on ? null : b.key)}
              accessibilityRole="button"
              accessibilityState={{ selected: on, disabled: b.future }}
              accessibilityLabel={`${dayLabel(b.date)}: ${formatMoney(b.revenue)}, ${b.done} cuốc`}
              style={styles.barCol}
            >
              {on && (
                <Txt variant="label" num numberOfLines={1} style={styles.barValue} maxFontSizeMultiplier={1.2}>
                  {shortMoney(b.revenue)}
                </Txt>
              )}
              {!b.future && (
                <View
                  style={[
                    styles.bar,
                    { height: h, backgroundColor: b.revenue > 0 ? (dim ? C.accentBorder : C.primary) : C.border },
                  ]}
                />
              )}
            </Pressable>
          );
        })}
        {max === 0 && (
          <View style={styles.chartEmpty} pointerEvents="none">
            <Txt variant="body" tone="faint">
              Không có hoạt động
            </Txt>
          </View>
        )}
      </View>
      <View style={styles.chartAxis}>
        {bars.map((b) => (
          <Txt
            key={b.key}
            variant={selected === b.key ? 'label' : 'meta'}
            tone={selected === b.key ? 'accent' : 'faint'}
            align="center"
            numberOfLines={1}
            maxFontSizeMultiplier={1.2}
            style={styles.flex}
          >
            {WEEKDAY_SHORT[b.date.getDay()]}
          </Txt>
        ))}
      </View>
    </View>
  );
}

/** Khung chờ đúng kích thước nội dung thật (DS §6) — không spinner, không xô layout khi dữ liệu về. */
function CardSkeleton({ lines = 3 }: { lines?: number }) {
  return (
    <View style={styles.card} accessibilityLabel="Đang tải">
      <View style={styles.rowBetween}>
        <Skeleton width={120} height={26} radius={R.pill} />
        <Skeleton width={90} height={14} />
      </View>
      <Skeleton width="80%" height={22} />
      {Array.from({ length: lines }).map((_, i) => (
        <Skeleton key={i} width={i === lines - 1 ? '55%' : '100%'} height={14} />
      ))}
    </View>
  );
}

function HistorySkeleton() {
  return (
    <View style={styles.stack} accessibilityLabel="Đang tải lịch sử">
      <View style={styles.card}>
        <Skeleton width={64} height={14} />
        <Skeleton width={160} height={32} />
      </View>
      <Skeleton width={140} height={20} />
      <View style={styles.listCard}>
        {[0, 1, 2].map((i) => (
          <View key={i} style={[styles.row, i > 0 && styles.rowRule, styles.skeletonRow]}>
            <View style={styles.rowLine}>
              <Skeleton width="45%" height={16} />
              <Skeleton width={90} height={16} />
            </View>
            <Skeleton width="70%" height={13} />
            <Skeleton width="90%" height={13} />
          </View>
        ))}
      </View>
    </View>
  );
}

// ─── Component ───────────────────────────────────────────────────────────────

export default function GarageStaffTasksScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ tab?: string }>();
  const [activeTab, setActiveTab] = useState<'ACTIVE' | 'WORKSHOP' | 'HISTORY'>(
    params.tab === 'WORKSHOP' ? 'WORKSHOP' : params.tab === 'HISTORY' ? 'HISTORY' : 'ACTIVE'
  );

  React.useEffect(() => {
    if (params.tab === 'WORKSHOP' || params.tab === 'HISTORY' || params.tab === 'ACTIVE') {
      setActiveTab(params.tab);
    }
  }, [params.tab]);

  // Sổ cuốc (tab Lịch sử): mặc định Hàng ngày, hôm nay; Hàng tuần mặc định tuần này
  const [historyMode, setHistoryMode] = useState<HistoryMode>('DAY');
  const [selectedDay, setSelectedDay] = useState(() => dayKey(new Date()));
  const [selectedWeek, setSelectedWeek] = useState(() => dayKey(mondayOf(new Date())));
  const [selectedBarDay, setSelectedBarDay] = useState<string | null>(null);
  const dayStripRef = useRef<ScrollViewInstance>(null);
  const weekStripRef = useRef<ScrollViewInstance>(null);
  const { width: screenWidth } = useWindowDimensions();

  // Active task (từ API /staff/active - chỉ đơn cứu hộ hiện trường)
  const [activeTask, setActiveTask] = useState<any>(null);
  const [activeLoading, setActiveLoading] = useState(false);
  const [activeError, setActiveError] = useState<string | null>(null);
  const hasLoadedActiveRef = useRef(false);

  // Workshop tasks (từ API /staff/workshop - đơn đã kéo về xưởng đang sửa / chờ thanh toán)
  const [workshopTasks, setWorkshopTasks] = useState<any[]>([]);
  const [workshopLoading, setWorkshopLoading] = useState(false);
  const [workshopError, setWorkshopError] = useState<string | null>(null);
  const hasLoadedWorkshopRef = useRef(false);

  // History (từ API /staff/history)
  const [historyTasks, setHistoryTasks] = useState<HistoryItem[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const hasLoadedHistoryRef = useRef(false);

  const [refreshing, setRefreshing] = useState(false);

  // ── Fetch active ──
  const fetchActive = useCallback(async (showSpinner = false) => {
    if (showSpinner || !hasLoadedActiveRef.current) {
      setActiveLoading(true);
    }
    setActiveError(null);
    try {
      const apiRes: any = await axiosClient.get('/rescue-requests/staff/active');
      const payload = apiRes?.data !== undefined ? apiRes.data : apiRes;
      setActiveTask(payload && payload.id ? payload : null);
      hasLoadedActiveRef.current = true;
    } catch (e: any) {
      const msg = e?.response?.data?.message ?? e?.message ?? 'Lỗi kết nối';
      console.warn('[tasks] fetchActive error:', msg);
      setActiveError(msg || 'Không thể tải nhiệm vụ hiện tại. Vui lòng thử lại.');
    } finally {
      setActiveLoading(false);
    }
  }, []);

  // ── Fetch workshop (đơn đã kéo về xưởng đang sửa / chờ thanh toán) ──
  const fetchWorkshop = useCallback(async (showSpinner = false) => {
    if (showSpinner || !hasLoadedWorkshopRef.current) {
      setWorkshopLoading(true);
    }
    setWorkshopError(null);
    try {
      const apiRes: any = await axiosClient.get('/rescue-requests/staff/workshop');
      const list = Array.isArray(apiRes?.data)
        ? apiRes.data
        : Array.isArray(apiRes)
          ? apiRes
          : [];
      setWorkshopTasks(list);
      hasLoadedWorkshopRef.current = true;
    } catch (e: any) {
      const msg = e?.response?.data?.message ?? e?.message ?? 'Lỗi kết nối';
      console.warn('[tasks] fetchWorkshop error:', msg);
      setWorkshopError(`Không thể tải danh sách xe tại xưởng (${msg}).`);
    } finally {
      setWorkshopLoading(false);
    }
  }, []);

  // ── Fetch history ──
  const fetchHistory = useCallback(async (showSpinner = false) => {
    if (showSpinner || !hasLoadedHistoryRef.current) {
      setHistoryLoading(true);
    }
    setHistoryError(null);
    try {
      const apiRes: any = await axiosClient.get('/rescue-requests/staff/history');
      const list = Array.isArray(apiRes?.data)
        ? apiRes.data
        : Array.isArray(apiRes)
          ? apiRes
          : [];
      setHistoryTasks(list);
      hasLoadedHistoryRef.current = true;
    } catch (e: any) {
      const status = e?.response?.status;
      const msg = e?.response?.data?.message ?? e?.message ?? 'Lỗi kết nối';
      console.error('[tasks] fetchHistory error:', status, msg);
      setHistoryError(`Không thể tải lịch sử nhiệm vụ (${msg}). Vui lòng thử lại.`);
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  // ── Load khi tab được focus ──
  useFocusEffect(
    useCallback(() => {
      fetchActive();
      fetchWorkshop();
      fetchHistory();
    }, [fetchActive, fetchWorkshop, fetchHistory])
  );

  // ── Pull-to-refresh ──
  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await Promise.all([fetchActive(), fetchWorkshop(), fetchHistory()]);
    setRefreshing(false);
  }, [fetchActive, fetchWorkshop, fetchHistory]);

  // ── Call & Chat Actions ──
  const handleFreeCallCustomer = (task: any) => {
    if (!task) return;
    const peerName = task.customer?.name || 'Khách hàng';
    callManager.startCall({
      rescueRequestId: task.id,
      peer: 'CUSTOMER',
      peerName,
    });
  };

  const handleOpenChat = (task: any) => {
    if (!task) return;
    router.push({
      pathname: '/chat',
      params: {
        requestId: String(task.id),
        peer: 'CUSTOMER',
        peerName: task.customer?.name || 'Khách hàng',
        peerPhone: task.customer?.phone || '',
        peerRole: 'Khách hàng',
      },
    } as any);
  };

  const handleOpenMap = () => {
    router.replace('/garage-staff/home');
  };

  const handleArrived = async () => {
    if (!activeTask) return;
    Alert.alert('Xác nhận tới nơi', 'Bạn đã có mặt tại hiện trường cứu hộ?', [
      { text: 'Hủy', style: 'cancel' },
      {
        text: 'Đã tới nơi',
        onPress: async () => {
          try {
            await axiosClient.post(`/rescue-requests/${activeTask.id}/status`, { status: 'ARRIVED' });
            await fetchActive();
            Alert.alert('Cập nhật', 'Đã xác nhận bạn đã tới hiện trường.');
          } catch (e: any) {
            Alert.alert('Lỗi', e?.response?.data?.message ?? 'Không thể cập nhật trạng thái.');
          }
        },
      },
    ]);
  };

  const activeStatusLabel = () => {
    switch (activeTask?.status) {
      case 'ACCEPTED':
        return 'Đã nhận đơn';
      case 'ASSIGNED':
        return 'Đã phân công';
      case 'EN_ROUTE':
        return 'Đang di chuyển';
      case 'ARRIVED':
        return 'Đã tới hiện trường';
      case 'DIAGNOSED':
        return 'Chờ duyệt báo giá';
      case 'REPAIRING_ONSITE':
        return 'Đang sửa chữa';
      case 'TOWING':
        return 'Đang kéo xe';
      case 'TOW_TO_GARAGE':
        return 'Đang sửa tại Gara';
      case 'AWAITING_PAYMENT':
      case 'COMPLETED':
        return 'Chờ thanh toán';
      case 'PAID':
        return 'Đã thanh toán';
      case 'RATED':
        return 'Hoàn thành';
      default:
        return activeTask?.status ?? '';
    }
  };

  const callCustomer = (phone?: string | null) => {
    if (phone) Linking.openURL(`tel:${phone.replace(/\s+/g, '')}`);
  };

  const openOrderDetail = (id: number, from: 'tasks' | 'workshop') =>
    router.push({ pathname: '/garage-staff/order-detail', params: { id: String(id), from } } as any);

  // ── Sổ cuốc (tab Lịch sử): gom theo ngày, dựng dải ngày / dải tuần — chỉ tính ở app, không gọi thêm API ──
  const todayKey = dayKey(new Date());

  const historyByDay = useMemo(() => {
    const byDay = new Map<string, DayBucket>();
    let earliest: Date | null = null;
    for (const item of historyTasks) {
      const d = historyDate(item);
      if (!d) continue;
      const key = dayKey(d);
      let bucket = byDay.get(key);
      if (!bucket) {
        bucket = { items: [], revenue: 0, done: 0 };
        byDay.set(key, bucket);
      }
      bucket.items.push(item);
      if (!isCancelledStatus(item.status)) {
        bucket.revenue += itemRevenue(item);
        bucket.done += 1;
      }
      if (!earliest || d < earliest) earliest = d;
    }
    return { byDay, earliest };
  }, [historyTasks]);

  // Từ thứ 2 của tuần có cuốc đầu tiên (tối đa 12 tuần trước) tới hôm nay; không có ngày tương lai
  const { historyDays, historyWeeks } = useMemo(() => {
    const today = startOfDay(new Date());
    const thisMonday = mondayOf(today);
    const minStart = addDays(thisMonday, -(MAX_HISTORY_WEEKS - 1) * 7);
    let start = historyByDay.earliest ? mondayOf(historyByDay.earliest) : thisMonday;
    if (start < minStart) start = minStart;

    const days: Date[] = [];
    for (let d = start; d <= today; d = addDays(d, 1)) days.push(d);

    const weeks: { key: string; start: Date; days: Date[]; label: string; range: string }[] = [];
    for (let m = start; m <= thisMonday; m = addDays(m, 7)) {
      const weekDays = Array.from({ length: 7 }, (_, i) => addDays(m, i));
      weeks.push({
        key: dayKey(m),
        start: m,
        days: weekDays,
        label: `Tuần ${isoWeek(m)}`,
        range: `${m.getDate()} - ${weekDays[6].getDate()}`,
      });
    }
    return { historyDays: days, historyWeeks: weeks };
  }, [historyByDay]);

  const week = historyWeeks.find((w) => w.key === selectedWeek) ?? historyWeeks[historyWeeks.length - 1];
  const weekBars: WeekBar[] = week.days.map((d) => {
    const key = dayKey(d);
    const bucket = historyByDay.byDay.get(key);
    return { key, date: d, revenue: bucket?.revenue ?? 0, done: bucket?.done ?? 0, future: key > todayKey };
  });

  // Phạm vi đang xem: một ngày (Hàng ngày, hoặc cột đang chọn ở Hàng tuần) hay cả tuần
  const scopeDayKey = historyMode === 'DAY' ? selectedDay : selectedBarDay;
  const scopeDays = scopeDayKey ? [scopeDayKey] : [...week.days].reverse().map(dayKey);
  const scopeBuckets = scopeDays
    .map((key) => ({ key, bucket: historyByDay.byDay.get(key) }))
    .filter((x): x is { key: string; bucket: DayBucket } => !!x.bucket);
  const scopeRevenue = scopeBuckets.reduce((s, x) => s + x.bucket.revenue, 0);
  const scopeDone = scopeBuckets.reduce((s, x) => s + x.bucket.done, 0);
  const scopeCancelled = scopeBuckets.reduce((s, x) => s + x.bucket.items.length - x.bucket.done, 0);
  const scopeDate = scopeDayKey ? historyDays.find((d) => dayKey(d) === scopeDayKey) ?? null : null;

  const scopeTitle = scopeDate ? dayLabel(scopeDate) : week.label;
  const emptyScopeText = scopeDate
    ? scopeDayKey === todayKey
      ? 'Không có cuốc cứu hộ nào hôm nay'
      : 'Không có cuốc cứu hộ nào ngày này'
    : 'Không có cuốc cứu hộ nào tuần này';

  const thisYear = new Date().getFullYear();
  const monthOf = (d: Date) => `${d.getMonth() + 1}${d.getFullYear() !== thisYear ? `/${d.getFullYear()}` : ''}`;
  const periodLabel = (() => {
    if (historyMode === 'DAY') {
      const d = historyDays.find((x) => dayKey(x) === selectedDay) ?? new Date();
      return `Tháng ${monthOf(d)}`;
    }
    const a = monthOf(week.days[0]);
    const b = monthOf(week.days[6]);
    return a === b ? `Tháng ${a}` : `Tháng ${a} / ${b}`;
  })();

  // Cuộn ô đang chọn vào giữa dải khi dải được dựng / dữ liệu đổi (không giật khi chạm chọn ô khác)
  const centerStrip = (ref: React.RefObject<ScrollViewInstance | null>, index: number, itemW: number) => {
    if (index < 0) return;
    ref.current?.scrollTo({ x: Math.max(0, LAYOUT.gutter + index * itemW - (screenWidth - itemW) / 2), animated: false });
  };

  const selectWeek = (key: string) => {
    setSelectedWeek(key);
    setSelectedBarDay(null);
  };

  // ── 1. Hiện trường ──
  const renderActive = () => {
    if (activeLoading) {
      return (
        <View style={styles.stack}>
          <CardSkeleton lines={4} />
          <CardSkeleton lines={2} />
        </View>
      );
    }
    if (activeError) {
      return (
        <View style={styles.card}>
          <ErrorState
            title="Không tải được nhiệm vụ hiện tại"
            body={activeError}
            onRetry={() => fetchActive(true)}
          />
        </View>
      );
    }
    if (!activeTask) {
      return (
        <View style={styles.card}>
          <EmptyState
            icon={CheckCircle2}
            title="Bạn đang sẵn sàng nhận việc"
            body="Chưa có ca cứu hộ nào được giao. Khi có khách cần cứu hộ trong khu vực, chuông và thông báo sẽ báo ngay."
          >
            <Button label="Mở bản đồ trực ca" icon={Navigation} variant="secondary" onPress={handleOpenMap} />
          </EmptyState>
        </View>
      );
    }

    const tone = rescueStatusShort(activeTask.status)?.tone ?? 'neutral';
    const isTow =
      activeTask.quoteType === 'TOW' || activeTask.isTowing === true || (activeTask.towingFee ?? 0) > 0;
    const plate = activeTask.customerVehicle?.licensePlate || activeTask.licensePlate;
    const canArrive = activeTask.status === 'ASSIGNED' || activeTask.status === 'EN_ROUTE';
    const canQuote = activeTask.status === 'ARRIVED' || activeTask.status === 'DIAGNOSED';
    const paidBy = getActivePaymentLabel(activeTask);

    return (
      <View style={styles.stack}>
        <View style={styles.card}>
          <View style={styles.rowBetween}>
            <StatusPill tone={tone} label={activeStatusLabel()} />
            <Txt variant="meta" tone="faint" num numberOfLines={1} style={styles.code}>
              #{activeTask.code}
            </Txt>
          </View>

          <View style={styles.titleBlock}>
            <Txt variant="title" numberOfLines={2}>
              {activeTask.symptom || `Cứu hộ ${vehicleTypeLabel(activeTask.vehicleType).toLowerCase()}`}
            </Txt>
            <Txt variant="meta" tone="muted" num>
              {[vehicleTypeLabel(activeTask.vehicleType), plate].filter(Boolean).join(' · ')}
            </Txt>
          </View>

          <TripProgress status={activeTask.status} towing={isTow} />

          <View style={styles.addressRow}>
            <MapPin size={18} color={C.accent} strokeWidth={2.2} style={styles.addressIcon} />
            <Txt variant="body" style={styles.flex}>
              {activeTask.pickupAddress ?? 'Chưa xác định địa chỉ'}
            </Txt>
          </View>

          {/* Tổng phí (gồm phí kéo xe + sửa chữa nếu có), không chỉ phí cứu hộ */}
          {!!activeTask.totalAmount && (
            <View style={styles.kvGroup}>
              <KeyValueRow label="Tổng phí" value={formatMoney(activeTask.totalAmount)} num strong />
              {!!paidBy && <KeyValueRow label="Đã thanh toán" value={paidBy} valueTone="positive" />}
            </View>
          )}
        </View>

        <PeerCard
          role="Khách hàng"
          name={activeTask.customer?.name ?? 'Khách hàng'}
          avatarUrl={activeTask.customer?.avatarUrl}
          lines={[activeTask.customer?.phone]}
          actions={
            <ContactActions
              onMessage={() => handleOpenChat(activeTask)}
              onFreeCall={() => handleFreeCallCustomer(activeTask)}
              freeCallDisabled={!canFreeCall(activeTask.status)}
              onCall={() => callCustomer(activeTask.customer?.phone)}
              phone={activeTask.customer?.phone}
            />
          }
        />

        {/* Mỗi trạng thái đúng một nút chính (DS-STF-02); bản đồ là nút chính khi không có bước nào chờ */}
        <View style={styles.actions}>
          {canArrive ? (
            <Button label="Đã tới nơi" icon={CheckCircle2} onPress={handleArrived} />
          ) : canQuote ? (
            <Button
              label="Lập báo giá"
              icon={Wrench}
              onPress={() =>
                router.push({
                  pathname: '/garage-staff/create-quote',
                  params: { id: String(activeTask.id) },
                })
              }
            />
          ) : null}
          <Button
            label="Bản đồ chỉ đường"
            icon={Navigation}
            variant={canArrive || canQuote ? 'secondary' : 'primary'}
            onPress={handleOpenMap}
          />
          <Button
            label="Xem chi tiết đơn"
            iconRight={ChevronRight}
            variant="ghost"
            size="md"
            onPress={() => openOrderDetail(activeTask.id, 'tasks')}
          />
        </View>
      </View>
    );
  };

  // ── 2. Tại xưởng (không khoá trạng thái nhận đơn của thợ) ──
  const renderWorkshop = () => {
    if (workshopLoading) {
      return (
        <View style={styles.stack}>
          <CardSkeleton />
          <CardSkeleton />
        </View>
      );
    }
    if (workshopError) {
      return (
        <View style={styles.card}>
          <ErrorState title="Không tải được xe tại xưởng" body={workshopError} onRetry={() => fetchWorkshop(true)} />
        </View>
      );
    }
    if (workshopTasks.length === 0) {
      return (
        <View style={styles.card}>
          <EmptyState
            icon={Wrench}
            title="Không có xe đang sửa tại xưởng"
            body="Xe bạn đã kéo về gara (chờ phụ tùng hoặc chờ thanh toán) sẽ hiện ở đây. Bạn vẫn nhận được đơn mới."
          />
        </View>
      );
    }

    return (
      <View style={styles.stack}>
        {workshopTasks.map((item) => {
          const isRepairingAtWorkshop = item.status === 'TOW_TO_GARAGE';
          const plate = item.customerVehicle?.licensePlate || item.licensePlate || '';
          const openItem = () => {
            if (isRepairingAtWorkshop) {
              router.push({
                pathname: '/garage-staff/repair-progress',
                params: {
                  id: String(item.id),
                  from: 'workshop',
                  selectedServices: JSON.stringify(item.repairItems || []),
                },
              } as any);
            } else {
              openOrderDetail(item.id, 'workshop');
            }
          };

          return (
            <View key={item.id} style={styles.card}>
              <View style={styles.rowBetween}>
                <StatusPill
                  tone={isRepairingAtWorkshop ? 'positive' : 'warning'}
                  label={isRepairingAtWorkshop ? 'Đang sửa tại xưởng' : 'Chờ khách thanh toán'}
                />
                <Txt variant="meta" tone="faint" num numberOfLines={1} style={styles.code}>
                  #{item.code}
                </Txt>
              </View>

              <View style={styles.titleBlock}>
                <Txt variant="heading" num numberOfLines={1}>
                  {[vehicleTypeLabel(item.vehicleType), plate].filter(Boolean).join(' · ')}
                </Txt>
                {!!item.symptom && (
                  <Txt variant="meta" tone="muted" numberOfLines={2}>
                    {item.symptom}
                  </Txt>
                )}
              </View>

              <View style={styles.kvGroup}>
                <KeyValueRow label="Khách" value={item.customer?.name || 'Khách hàng'} />
                <KeyValueRow label="Điện thoại" value={item.customer?.phone} num />
                <KeyValueRow label="Tổng dự kiến" value={formatMoney(item.totalAmount || item.rescueFee)} num strong />
                {!!item.estimatedCompletionAt && (
                  <KeyValueRow label="Hẹn xong" value={formatDateTime(item.estimatedCompletionAt)} num />
                )}
              </View>

              <View style={styles.rowActions}>
                <Button
                  label={isRepairingAtWorkshop ? 'Cập nhật tiến độ' : 'Xem & thu tiền'}
                  icon={isRepairingAtWorkshop ? Wrench : Banknote}
                  variant="secondary"
                  size="md"
                  fullWidth={false}
                  style={styles.flex}
                  onPress={openItem}
                />
                <Pressable
                  onPress={() => handleOpenChat(item)}
                  accessibilityRole="button"
                  accessibilityLabel={`Nhắn tin cho ${item.customer?.name || 'khách hàng'}`}
                  hitSlop={4}
                  style={({ pressed }) => [styles.iconBtn, pressed && styles.rowPressed]}
                >
                  <MessageCircle size={20} color={C.primary} strokeWidth={2.2} />
                </Pressable>
              </View>
            </View>
          );
        })}
      </View>
    );
  };

  // ── 3. Lịch sử (sổ cuốc) ──
  const renderHistory = () => {
    if (historyLoading) return <HistorySkeleton />;
    if (historyError) {
      return (
        <View style={styles.card}>
          <ErrorState title="Không tải được lịch sử" body={historyError} onRetry={() => fetchHistory(true)} />
        </View>
      );
    }

    const openRow = (item: HistoryItem) => openOrderDetail(item.id, 'tasks');

    return (
      <View style={styles.stack}>
        {/* Câu trả lời của tab: thu được bao nhiêu trong ngày / tuần đang chọn */}
        <View style={styles.card}>
          <View style={styles.titleBlock}>
            <Txt variant="meta" tone="muted">
              Tổng thu · {scopeTitle}
            </Txt>
            <Txt variant="figure" num numberOfLines={1} adjustsFontSizeToFit>
              {formatMoney(scopeRevenue)}
            </Txt>
          </View>
          {historyMode === 'WEEK' && (
            <WeekBars bars={weekBars} selected={selectedBarDay} onSelect={setSelectedBarDay} />
          )}
        </View>

        <View style={styles.listHeader}>
          <Txt variant="heading" num accessibilityRole="header">
            Hoàn tất {scopeDone} cuốc
          </Txt>
          {scopeCancelled > 0 && (
            <Txt variant="meta" tone="faint" num>
              {scopeCancelled} đã huỷ
            </Txt>
          )}
        </View>

        {scopeBuckets.length === 0 ? (
          <View style={styles.card}>
            <EmptyState icon={Car} title={emptyScopeText} />
          </View>
        ) : scopeDayKey ? (
          <View style={styles.listCard}>
            {scopeBuckets[0].bucket.items.map((item, idx) => (
              <HistoryRow key={item.id} item={item} first={idx === 0} onPress={() => openRow(item)} />
            ))}
          </View>
        ) : (
          // Cả tuần: gom theo ngày, ngày mới nhất trước, mỗi ngày ghi số cuốc · tiền
          scopeBuckets.map(({ key, bucket }) => {
            const d = week.days.find((x) => dayKey(x) === key) as Date;
            return (
              <View key={key} style={styles.group}>
                <View style={styles.groupHeader}>
                  <Txt variant="label" accessibilityRole="header">
                    {dayLabel(d)}
                  </Txt>
                  <Txt variant="meta" tone="faint" num>
                    {bucket.done} cuốc · {formatMoney(bucket.revenue)}
                  </Txt>
                </View>
                <View style={styles.listCard}>
                  {bucket.items.map((item, idx) => (
                    <HistoryRow key={item.id} item={item} first={idx === 0} onPress={() => openRow(item)} />
                  ))}
                </View>
              </View>
            );
          })
        )}
      </View>
    );
  };

  // ─── Render ────────────────────────────────────────────────────────────────
  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      <StatusBar barStyle="dark-content" />

      <View style={styles.header}>
        <Txt variant="title" accessibilityRole="header">
          Nhiệm vụ
        </Txt>

        <SegmentedControl
          value={activeTab}
          onChange={setActiveTab}
          options={[
            { key: 'ACTIVE', label: 'Hiện trường', count: activeTask ? 1 : 0 },
            { key: 'WORKSHOP', label: 'Tại xưởng', count: workshopTasks.length },
            { key: 'HISTORY', label: 'Lịch sử', count: historyTasks.length },
          ]}
        />

        {/* Lịch sử: Hàng ngày / Hàng tuần + dải ngày hoặc dải tuần, cố định trên đầu như sổ cuốc */}
        {activeTab === 'HISTORY' && (
          <>
            <View style={styles.modeRow}>
              <View style={styles.modeSwitch} accessibilityRole="tablist">
                {(['DAY', 'WEEK'] as const).map((m) => {
                  const on = historyMode === m;
                  return (
                    <Pressable
                      key={m}
                      onPress={() => setHistoryMode(m)}
                      accessibilityRole="tab"
                      accessibilityState={{ selected: on }}
                      hitSlop={{ top: 4, bottom: 4 }}
                      style={({ pressed }) => [styles.modeBtn, on && styles.modeBtnOn, pressed && !on && styles.rowPressed]}
                    >
                      <Txt variant="label" maxFontSizeMultiplier={1.3} style={{ color: on ? C.accentInk : C.muted }}>
                        {m === 'DAY' ? 'Hàng ngày' : 'Hàng tuần'}
                      </Txt>
                    </Pressable>
                  );
                })}
              </View>
              <Txt variant="label" num numberOfLines={1} style={styles.periodLabel}>
                {periodLabel}
              </Txt>
            </View>

            {historyMode === 'DAY' ? (
              <ScrollView
                key="day-strip"
                ref={dayStripRef}
                horizontal
                showsHorizontalScrollIndicator={false}
                style={styles.stripScroll}
                contentContainerStyle={styles.stripBar}
                onContentSizeChange={() =>
                  centerStrip(dayStripRef, historyDays.findIndex((d) => dayKey(d) === selectedDay), DAY_ITEM_W)
                }
              >
                {historyDays.map((d) => {
                  const key = dayKey(d);
                  const on = key === selectedDay;
                  const done = historyByDay.byDay.get(key)?.done ?? 0;
                  return (
                    <Pressable
                      key={key}
                      onPress={() => setSelectedDay(key)}
                      accessibilityRole="button"
                      accessibilityState={{ selected: on }}
                      accessibilityLabel={`${dayLabel(d)}, ${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}: ${done} cuốc`}
                      style={styles.dayItem}
                    >
                      <Txt variant="meta" tone={on ? 'accent' : 'faint'} numberOfLines={1} maxFontSizeMultiplier={1.2}>
                        {WEEKDAY_SHORT[d.getDay()]}
                      </Txt>
                      <View style={[styles.dayCircle, on && styles.dayCircleOn]}>
                        <Txt variant="heading" num maxFontSizeMultiplier={1.2} style={on ? styles.onFill : null}>
                          {d.getDate()}
                        </Txt>
                      </View>
                      {/* Chấm nhỏ = ngày có cuốc hoàn tất */}
                      <View style={[styles.dayDot, done > 0 && !on && styles.dayDotOn]} />
                    </Pressable>
                  );
                })}
              </ScrollView>
            ) : (
              <ScrollView
                key="week-strip"
                ref={weekStripRef}
                horizontal
                showsHorizontalScrollIndicator={false}
                style={styles.stripScroll}
                contentContainerStyle={styles.stripBar}
                onContentSizeChange={() =>
                  centerStrip(weekStripRef, historyWeeks.findIndex((w) => w.key === week.key), WEEK_ITEM_W)
                }
              >
                {historyWeeks.map((w) => {
                  const on = w.key === week.key;
                  return (
                    <Pressable
                      key={w.key}
                      onPress={() => selectWeek(w.key)}
                      accessibilityRole="button"
                      accessibilityState={{ selected: on }}
                      accessibilityLabel={`${w.label}, ngày ${w.range}`}
                      style={styles.weekItem}
                    >
                      <Txt variant="meta" tone={on ? 'accent' : 'faint'} numberOfLines={1} maxFontSizeMultiplier={1.2}>
                        {w.label}
                      </Txt>
                      <View style={[styles.weekPill, on && styles.weekPillOn]}>
                        <Txt variant="label" num maxFontSizeMultiplier={1.2} style={on ? styles.onFill : null}>
                          {w.range}
                        </Txt>
                      </View>
                    </Pressable>
                  );
                })}
              </ScrollView>
            )}
          </>
        )}
      </View>

      <ScrollView
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={C.accent} />}
      >
        {activeTab === 'ACTIVE' && renderActive()}
        {activeTab === 'WORKSHOP' && renderWorkshop()}
        {activeTab === 'HISTORY' && renderHistory()}
      </ScrollView>
    </SafeAreaView>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: C.ground },
  flex: { flex: 1 },

  // Đầu màn: tiêu đề + tab + (lịch sử) chế độ xem & dải ngày / tuần
  header: {
    backgroundColor: C.surface,
    paddingHorizontal: LAYOUT.gutter,
    paddingTop: S.md,
    paddingBottom: S.md,
    gap: S.md,
    borderBottomWidth: 1,
    borderBottomColor: C.border,
  },
  modeRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: S.sm },
  modeSwitch: { flexDirection: 'row', gap: S.xs },
  modeBtn: {
    minHeight: 36,
    paddingHorizontal: S.md,
    borderRadius: R.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modeBtnOn: { backgroundColor: C.accentSoft },
  periodLabel: { flexShrink: 1 },
  stripScroll: { flexGrow: 0, marginHorizontal: -LAYOUT.gutter },
  stripBar: { paddingHorizontal: LAYOUT.gutter },
  dayItem: { width: DAY_ITEM_W, alignItems: 'center', gap: S.xs },
  dayCircle: {
    width: 40,
    height: 40,
    borderRadius: R.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dayCircleOn: { backgroundColor: C.primary },
  dayDot: { width: 5, height: 5, borderRadius: R.pill, backgroundColor: 'transparent' },
  dayDotOn: { backgroundColor: C.accent },
  weekItem: {
    width: WEEK_ITEM_W,
    alignItems: 'center',
    gap: S.xs,
    paddingBottom: S.xs,
    borderLeftWidth: 1,
    borderLeftColor: C.rule,
  },
  weekPill: {
    minHeight: 30,
    paddingHorizontal: S.md,
    borderRadius: R.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  weekPillOn: { backgroundColor: C.primary },
  onFill: { color: C.onFill, fontWeight: '700' },

  scrollContent: { padding: LAYOUT.gutter, paddingBottom: S.xxl },
  stack: { gap: S.md },

  card: {
    backgroundColor: C.surface,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: R.card,
    padding: LAYOUT.cardPad,
    gap: S.md,
  },
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: S.sm },
  code: { flexShrink: 1 },
  titleBlock: { gap: 2 },
  addressRow: { flexDirection: 'row', alignItems: 'flex-start', gap: S.sm },
  addressIcon: { marginTop: 2 },
  kvGroup: { gap: S.xs, paddingTop: S.md, borderTopWidth: 1, borderTopColor: C.rule },
  actions: { gap: S.sm },
  rowActions: { flexDirection: 'row', alignItems: 'center', gap: S.sm },
  iconBtn: {
    width: HIT.min,
    height: HIT.min,
    borderRadius: R.pill,
    borderWidth: 1.5,
    borderColor: C.borderStrong,
    alignItems: 'center',
    justifyContent: 'center',
  },

  // Lịch sử: biểu đồ cột tuần
  chartPlot: { height: CHART_H + 28, flexDirection: 'row', alignItems: 'flex-end', marginTop: S.xs },
  barCol: { flex: 1, height: '100%', alignItems: 'center', justifyContent: 'flex-end', gap: S.xs },
  bar: { width: '56%', maxWidth: 28, borderTopLeftRadius: 6, borderTopRightRadius: 6 },
  barValue: { color: C.accentInk },
  chartEmpty: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
  chartAxis: {
    flexDirection: 'row',
    paddingTop: S.sm,
    borderTopWidth: 1,
    borderTopColor: C.border,
  },
  listHeader: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: S.sm,
    paddingHorizontal: S.xs,
    marginTop: S.sm,
  },

  // Lịch sử: nhóm theo ngày
  group: { gap: S.sm, marginTop: S.sm },
  groupHeader: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: S.sm,
    paddingHorizontal: S.xs,
  },
  listCard: {
    backgroundColor: C.surface,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: R.card,
    overflow: 'hidden',
  },
  row: { paddingHorizontal: LAYOUT.cardPad, paddingVertical: S.md, gap: 2 },
  rowRule: { borderTopWidth: 1, borderTopColor: C.rule },
  rowPressed: { backgroundColor: C.sunken },
  rowLine: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: S.md },
  rowName: { flex: 1, fontWeight: '600' },
  rowAmount: { fontWeight: '700' },
  rowAmountOff: { color: C.faint, fontWeight: '400' },
  rowAddress: { flexDirection: 'row', alignItems: 'center', gap: S.xs },
  rowStatus: { flexDirection: 'row', alignItems: 'center', gap: 2, flexShrink: 0 },
  skeletonRow: { gap: S.sm },
});
