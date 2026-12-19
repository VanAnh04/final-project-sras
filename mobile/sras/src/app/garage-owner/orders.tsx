import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View,
  StyleSheet,
  ScrollView,
  Pressable,
  StatusBar,
  Alert,
  ActivityIndicator,
  RefreshControl,
  Linking,
  Image,
  Modal,
  TextInput,
  useWindowDimensions,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter, useFocusEffect } from 'expo-router';
import {
  Phone,
  MapPin,
  Truck,
  ChevronRight,
  ChevronLeft,
  Camera,
  X,
  Clock,
  Search,
  SearchX,
  SlidersHorizontal,
  UserPlus,
  Inbox,
  ClipboardList,
  History,
  ShieldCheck,
  ShieldAlert,
  Wallet,
} from 'lucide-react-native';
import { garageApi, GarageStaffDto, RescueVehicleDto } from '../../api/garageApi';
import { RescueRequestDto, RescueStatus } from '../../api/rescueApi';
import { resolveFileUrl } from '../../api/axiosClient';
import AssignStaffModal from '../../components/AssignStaffModal';
import { useGarageOrders } from '../../contexts/GarageOrdersContext';
import {
  Button,
  EmptyState,
  KeyValueRow,
  Notice,
  OptionChip,
  SegmentedControl,
  Skeleton,
  StatusPill,
  Txt,
} from '@/components/rescue';
import { C, E, HIT, INPUT_TEXT, LAYOUT, MAX_FONT_SCALE, R, S, type Tone } from '@/theme/tokens';
import { rescueStatusShort } from '@/utils/rescueStatus';
import { formatVnd as formatVndDs } from '@/utils/rescueFee';

// Màn Đơn cứu hộ của chủ gara — quy tắc giao diện: docs/design-system.md.
// Câu hỏi của màn: "Đơn nào đang cần tôi xử lý ngay?"
//  - Chờ nhận: gara có đủ thợ / xe / ví để nhận không, và các yêu cầu mới.
//  - Đang xử lý: đơn chưa gán thợ lên trước mắt (lọc theo chặng), mỗi đơn một trạng thái.
//  - Đã xử lý: doanh thu theo bộ lọc là con số lớn nhất, kèm danh sách đơn.

const VEHICLE_LABEL: Record<string, string> = { CAR: 'Ô tô', MOTORBIKE: 'Xe máy' };
const STATUS_LABEL: Record<string, string> = {
  ACCEPTED: 'Chờ gán thợ',
  ASSIGNED: 'Đã gán thợ · chờ xuất phát',
  EN_ROUTE: 'Thợ đang tới',
  ARRIVED: 'Thợ đã đến nơi',
  DIAGNOSED: 'Chờ khách duyệt báo giá',
  REPAIRING_ONSITE: 'Đang sửa tại chỗ',
  TOW_TO_GARAGE: 'Đang sửa tại gara',
  TOWING: 'Đang kéo xe về gara',
  AWAITING_PAYMENT: 'Chờ thanh toán',
  COMPLETED: 'Chờ thanh toán',
  PAID: 'Đã thanh toán',
  RATED: 'Đã hoàn tất & đánh giá',
  CANCELLED: 'Đã hủy',
  DECLINED: 'Đã từ chối',
};

/** Tone trạng thái phía chủ gara: theo §2.3, riêng ACCEPTED là việc chủ gara phải làm (gán thợ) → warning. */
const statusToneOf = (status: RescueStatus): Tone =>
  status === 'ACCEPTED' ? 'warning' : rescueStatusShort(status)?.tone ?? 'neutral';

/** Tổng giá trị đơn (gồm cọc) = thực nhận + phí ứng dụng; null khi backend chưa trả (chuyến chưa xong). */
const orderValueOf = (req: RescueRequestDto): number | null =>
  req.commissionAmount != null && req.garageNetAmount != null ? req.garageNetAmount + req.commissionAmount : null;

const formatVnd = (num?: number) => formatVndDs(num || 0);

const formatDateTime = (iso?: string) => {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const MM = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  return `${hh}:${mm} ${dd}/${MM}/${yyyy}`;
};

const formatDateOnly = (d: Date) => {
  const dd = String(d.getDate()).padStart(2, '0');
  const MM = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  return `${dd}/${MM}/${yyyy}`;
};

const getHistoryStatusBadge = (status: RescueStatus): { tone: Tone; label: string } => {
  if (status === 'PAID' || status === 'RATED') {
    return { tone: 'positive', label: status === 'RATED' ? 'Hoàn tất · đã đánh giá' : 'Đã hoàn tất' };
  }
  if (status === 'COMPLETED' || status === 'AWAITING_PAYMENT') {
    return { tone: 'warning', label: 'Chờ thanh toán' };
  }
  if (status === 'CANCELLED') {
    return { tone: 'negative', label: 'Đã hủy' };
  }
  if (status === 'DECLINED') {
    return { tone: 'negative', label: 'Đã từ chối' };
  }
  return { tone: statusToneOf(status), label: STATUS_LABEL[status] || status };
};

type DateFilter = 'ALL' | 'TODAY' | 'WEEK' | 'MONTH' | 'CUSTOM';
type HistoryStatusFilter = 'ALL' | 'DONE' | 'CANCELLED' | 'DECLINED';
type ActiveStageFilter = 'ALL' | 'NEED_ASSIGN' | 'EN_ROUTE' | 'IN_PROGRESS' | 'AWAITING_PAY';
type VehicleTypeFilter = 'ALL' | 'CAR' | 'MOTORBIKE';
type PaymentMethodFilter = 'ALL' | 'CASH' | 'BANK_TRANSFER';
type StaffFilter = 'ALL' | number;

const DATE_OPTIONS: { key: DateFilter; label: string }[] = [
  { key: 'ALL', label: 'Tất cả' },
  { key: 'TODAY', label: 'Hôm nay' },
  { key: 'WEEK', label: '7 ngày qua' },
  { key: 'MONTH', label: 'Tháng này' },
  { key: 'CUSTOM', label: 'Chọn ngày' },
];

const STATUS_OPTIONS: { key: HistoryStatusFilter; label: string }[] = [
  { key: 'ALL', label: 'Tất cả' },
  { key: 'DONE', label: 'Hoàn thành' },
  { key: 'CANCELLED', label: 'Đã hủy' },
  { key: 'DECLINED', label: 'Từ chối' },
];

const VEHICLE_FILTER_OPTIONS: { key: VehicleTypeFilter; label: string }[] = [
  { key: 'ALL', label: 'Tất cả' },
  { key: 'CAR', label: 'Ô tô' },
  { key: 'MOTORBIKE', label: 'Xe máy' },
];

const PAYMENT_FILTER_OPTIONS: { key: PaymentMethodFilter; label: string }[] = [
  { key: 'ALL', label: 'Tất cả' },
  { key: 'BANK_TRANSFER', label: 'Chuyển khoản (QR)' },
  { key: 'CASH', label: 'Tiền mặt' },
];

type OrdersTab = 'offers' | 'active' | 'history';

export default function GarageOrdersScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { height: winHeight } = useWindowDimensions();
  const [activeTab, setActiveTab] = useState<OrdersTab>('offers');
  const [searchText, setSearchText] = useState('');

  // Lọc tab "Đang xử lý"
  const [activeStageFilter, setActiveStageFilter] = useState<ActiveStageFilter>('ALL');

  // Lọc tab "Đã xử lý"
  const [historyStatusFilter, setHistoryStatusFilter] = useState<HistoryStatusFilter>('ALL');
  const [dateFilter, setDateFilter] = useState<DateFilter>('ALL');
  const [customDate, setCustomDate] = useState<Date>(new Date());
  const [vehicleTypeFilter, setVehicleTypeFilter] = useState<VehicleTypeFilter>('ALL');
  const [paymentMethodFilter, setPaymentMethodFilter] = useState<PaymentMethodFilter>('ALL');
  const [staffFilter, setStaffFilter] = useState<StaffFilter>('ALL');

  const [showFilterModal, setShowFilterModal] = useState(false);
  const [tempDateFilter, setTempDateFilter] = useState<DateFilter>('ALL');
  const [tempStatusFilter, setTempStatusFilter] = useState<HistoryStatusFilter>('ALL');
  const [tempCustomDate, setTempCustomDate] = useState<Date>(new Date());
  const [tempVehicleTypeFilter, setTempVehicleTypeFilter] = useState<VehicleTypeFilter>('ALL');
  const [tempPaymentMethodFilter, setTempPaymentMethodFilter] = useState<PaymentMethodFilter>('ALL');
  const [tempStaffFilter, setTempStaffFilter] = useState<StaffFilter>('ALL');

  const openFilterModal = () => {
    setTempDateFilter(dateFilter);
    setTempStatusFilter(historyStatusFilter);
    setTempCustomDate(customDate);
    setTempVehicleTypeFilter(vehicleTypeFilter);
    setTempPaymentMethodFilter(paymentMethodFilter);
    setTempStaffFilter(staffFilter);
    setShowFilterModal(true);
  };

  const applyFilter = () => {
    setDateFilter(tempDateFilter);
    setHistoryStatusFilter(tempStatusFilter);
    setCustomDate(tempCustomDate);
    setVehicleTypeFilter(tempVehicleTypeFilter);
    setPaymentMethodFilter(tempPaymentMethodFilter);
    setStaffFilter(tempStaffFilter);
    setShowFilterModal(false);
  };

  const resetFilter = () => {
    const today = new Date();
    setTempDateFilter('ALL');
    setTempStatusFilter('ALL');
    setTempCustomDate(today);
    setTempVehicleTypeFilter('ALL');
    setTempPaymentMethodFilter('ALL');
    setTempStaffFilter('ALL');

    setDateFilter('ALL');
    setHistoryStatusFilter('ALL');
    setCustomDate(today);
    setVehicleTypeFilter('ALL');
    setPaymentMethodFilter('ALL');
    setStaffFilter('ALL');
    setShowFilterModal(false);
  };

  const isFiltered =
    dateFilter !== 'ALL' ||
    historyStatusFilter !== 'ALL' ||
    vehicleTypeFilter !== 'ALL' ||
    paymentMethodFilter !== 'ALL' ||
    staffFilter !== 'ALL';

  const activeFilterCount = [dateFilter, historyStatusFilter, vehicleTypeFilter, paymentMethodFilter, staffFilter].filter(
    (f) => f !== 'ALL',
  ).length;

  const getDateFilterLabel = (d: DateFilter) => {
    if (d === 'TODAY') return 'Hôm nay';
    if (d === 'WEEK') return '7 ngày qua';
    if (d === 'MONTH') return 'Tháng này';
    if (d === 'CUSTOM') return formatDateOnly(customDate);
    return '';
  };

  const getStatusFilterLabel = (s: HistoryStatusFilter) => {
    if (s === 'DONE') return 'Hoàn thành';
    if (s === 'CANCELLED') return 'Đã hủy';
    if (s === 'DECLINED') return 'Từ chối';
    return '';
  };

  const getFilterSummaryText = () => {
    const parts: string[] = [];
    if (dateFilter !== 'ALL') parts.push(getDateFilterLabel(dateFilter));
    if (historyStatusFilter !== 'ALL') parts.push(getStatusFilterLabel(historyStatusFilter));
    if (vehicleTypeFilter === 'CAR') parts.push('Ô tô');
    if (vehicleTypeFilter === 'MOTORBIKE') parts.push('Xe máy');
    if (paymentMethodFilter === 'CASH') parts.push('Tiền mặt');
    if (paymentMethodFilter === 'BANK_TRANSFER') parts.push('Chuyển khoản');
    if (staffFilter !== 'ALL') {
      const st = staffList.find((s) => s.id === staffFilter);
      if (st) parts.push(st.fullName || st.name || 'Thợ');
    }
    return parts.length > 0 ? parts.join(' · ') : 'Tất cả';
  };

  // offers + active dùng chung từ GarageOrdersContext (poll 5s ở layout); lịch sử/nhân viên/xe chỉ tải khi cần.
  const { offers, active, loading: ordersLoading, refresh } = useGarageOrders();
  const [history, setHistory] = useState<RescueRequestDto[]>([]);
  const [staffList, setStaffList] = useState<GarageStaffDto[]>([]);
  const [vehicleList, setVehicleList] = useState<RescueVehicleDto[]>([]);
  const [myGarage, setMyGarage] = useState<any>(null);
  const [staticLoading, setStaticLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [viewPhoto, setViewPhoto] = useState<string | null>(null);
  const loading = ordersLoading || staticLoading;

  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);

  const loadStatic = useCallback(async () => {
    try {
      // Dùng allSettled để mỗi API độc lập, API nào lỗi không ảnh hưởng các API khác
      const [resHistory, resStaff, resVehicles, resGarage] = await Promise.allSettled([
        garageApi.listHistory(),
        garageApi.listStaff(),
        garageApi.listVehicles(),
        garageApi.getMyGarage(),
      ]);

      if (resHistory.status === 'fulfilled' && Array.isArray(resHistory.value)) {
        setHistory(resHistory.value);
      }
      if (resStaff.status === 'fulfilled' && Array.isArray(resStaff.value)) {
        setStaffList(resStaff.value);
      }
      if (resVehicles.status === 'fulfilled' && Array.isArray(resVehicles.value)) {
        setVehicleList(resVehicles.value);
      }
      if (resGarage.status === 'fulfilled' && resGarage.value) {
        setMyGarage(resGarage.value);
      }
    } catch (e: any) {
      console.warn('[orders] load error:', e?.message);
    } finally {
      if (aliveRef.current) setStaticLoading(false);
    }
  }, []);

  // Tải lại khi màn được focus (vào tab / quay lại từ màn chi tiết).
  useFocusEffect(
    useCallback(() => {
      loadStatic();
    }, [loadStatic]),
  );

  // Luôn đảm bảo spinner biến mất sau tối đa 2.5s dù mạng có chậm
  useEffect(() => {
    const safetyTimer = setTimeout(() => {
      if (aliveRef.current) setStaticLoading(false);
    }, 2500);
    return () => clearTimeout(safetyTimer);
  }, []);

  // Có đơn rời danh sách đang xử lý (xong/huỷ/thanh toán) → tải lại lịch sử + nhân viên/xe rảnh.
  const prevActiveIdsRef = useRef<Set<number> | null>(null);
  useEffect(() => {
    const currentIds = new Set(active.map((r) => r.id));
    if (prevActiveIdsRef.current !== null) {
      const anyLeft = [...prevActiveIdsRef.current].some((id) => !currentIds.has(id));
      if (anyLeft) {
        loadStatic();
      }
    }
    prevActiveIdsRef.current = currentIds;
  }, [active, loadStatic]);

  const onRefresh = async () => {
    setRefreshing(true);
    await Promise.all([refresh(), loadStatic()]);
    setRefreshing(false);
  };

  const callPhone = (phone?: string) => phone && Linking.openURL(`tel:${phone}`);

  // Đếm nhân viên rảnh, xe cứu hộ rảnh và kiểm tra số dư ví ký quỹ (>= 500.000đ)
  // Chỉ đánh giá khi dữ liệu gara đã được tải xong từ API
  const isDataLoaded = !staticLoading && myGarage !== null;
  const freeStaffCount = staffList.filter((s) => s.isActive !== false && s.status === 'FREE').length;
  const freeVehicleCount = vehicleList.filter((v) => v.isActive !== false && v.status === 'FREE').length;
  const creditBalance = myGarage?.creditBalance ?? 0;
  const isWalletEligible = isDataLoaded ? creditBalance >= 500000 : true;
  const isReadyToAccept = isDataLoaded && freeStaffCount > 0 && freeVehicleCount > 0 && isWalletEligible;

  const onAccept = (req: RescueRequestDto) => {
    if (!isDataLoaded) {
      Alert.alert('Đang tải dữ liệu', 'Đang cập nhật trạng thái ví và nhân sự gara, vui lòng chờ trong giây lát.');
      return;
    }
    // 1. Kiểm tra số dư ví ký quỹ tối thiểu 500.000đ
    if (!isWalletEligible) {
      Alert.alert(
        'Số dư ví không đủ điều kiện',
        `Ví tín dụng của bạn hiện có ${formatVnd(creditBalance)}. Quy định hệ thống yêu cầu số dư tối thiểu 500.000đ để nhận đơn cứu hộ. Vui lòng nạp tiền vào ví.`,
        [
          { text: 'Đóng', style: 'cancel' },
          {
            text: 'Nạp tiền ngay',
            onPress: () => router.push('/garage-owner/wallet' as any),
          },
        ]
      );
      return;
    }

    // 2. Kiểm tra có nhân viên sẵn sàng
    if (freeStaffCount <= 0) {
      Alert.alert(
        'Chưa thể nhận đơn',
        'Gara hiện không có thợ cứu hộ nào đang rảnh. Vui lòng đợi thợ hoàn thành đơn hiện tại.'
      );
      return;
    }

    // 3. Kiểm tra có xe cứu hộ sẵn sàng
    if (freeVehicleCount <= 0) {
      Alert.alert(
        'Chưa thể nhận đơn',
        'Gara hiện không có xe cứu hộ nào đang rảnh. Vui lòng đợi xe hoàn thành đơn hiện tại.'
      );
      return;
    }

    Alert.alert('Nhận yêu cầu?', 'Bạn sẽ nhận đơn cứu hộ này và cần gán thợ ngay sau đó.', [
      { text: 'Hủy', style: 'cancel' },
      {
        text: 'Nhận ngay',
        onPress: async () => {
          try {
            await garageApi.accept(req.id);
            await Promise.all([refresh(), loadStatic()]);
            setActiveTab('active');
          } catch (e: any) {
            Alert.alert('Không nhận được', e?.response?.data?.message || 'Đơn có thể đã được gara khác nhận.');
          }
        },
      },
    ]);
  };

  // Chủ gara chỉ XEM chi tiết (trạng thái + vị trí nhân viên & khách trên map).
  const openDetail = (req: RescueRequestDto) => {
    router.push({ pathname: '/garage-owner/order-detail', params: { id: String(req.id), from: 'orders' } } as any);
  };

  // Đơn đang mở modal gán nhân viên + xe.
  const [assignFor, setAssignFor] = useState<RescueRequestDto | null>(null);

  // 1. Lọc danh sách Đơn chờ nhận
  const filteredOffers = offers.filter((req) => {
    if (searchText.trim()) {
      const s = searchText.toLowerCase().trim();
      const codeMatch = String(req.code || '').toLowerCase().includes(s);
      const plateMatch = String(req.customerVehicle?.licensePlate || '').toLowerCase().includes(s);
      const nameMatch = String(req.customer?.name || '').toLowerCase().includes(s);
      const phoneMatch = String(req.customer?.phone || '').toLowerCase().includes(s);
      const symptomMatch = String(req.symptom || '').toLowerCase().includes(s);
      return codeMatch || plateMatch || nameMatch || phoneMatch || symptomMatch;
    }
    return true;
  });

  // 2. Lọc danh sách Đơn đang xử lý
  const filteredActive = active.filter((req) => {
    // Tìm kiếm từ khoá
    if (searchText.trim()) {
      const s = searchText.toLowerCase().trim();
      const codeMatch = String(req.code || '').toLowerCase().includes(s);
      const plateMatch = String(req.customerVehicle?.licensePlate || '').toLowerCase().includes(s);
      const nameMatch = String(req.customer?.name || '').toLowerCase().includes(s);
      const phoneMatch = String(req.customer?.phone || '').toLowerCase().includes(s);
      const staffMatch = String(req.staff?.name || '').toLowerCase().includes(s);
      const symptomMatch = String(req.symptom || '').toLowerCase().includes(s);
      if (!codeMatch && !plateMatch && !nameMatch && !phoneMatch && !staffMatch && !symptomMatch) {
        return false;
      }
    }

    // Lọc theo tiến độ giai đoạn (ActiveStageFilter)
    if (activeStageFilter === 'NEED_ASSIGN') {
      return req.status === 'ACCEPTED';
    }
    if (activeStageFilter === 'EN_ROUTE') {
      return req.status === 'ASSIGNED' || req.status === 'EN_ROUTE' || req.status === 'ARRIVED';
    }
    if (activeStageFilter === 'IN_PROGRESS') {
      return (
        req.status === 'DIAGNOSED' ||
        req.status === 'REPAIRING_ONSITE' ||
        req.status === 'TOW_TO_GARAGE' ||
        req.status === 'TOWING'
      );
    }
    if (activeStageFilter === 'AWAITING_PAY') {
      return req.status === 'AWAITING_PAYMENT' || req.status === 'COMPLETED';
    }

    return true;
  });

  // 3. Lọc danh sách Đơn đã xử lý (Lịch sử)
  const filteredHistory = history.filter((req) => {
    // Tìm kiếm từ khoá
    if (searchText.trim()) {
      const s = searchText.toLowerCase().trim();
      const codeMatch = String(req.code || '').toLowerCase().includes(s);
      const plateMatch = String(req.customerVehicle?.licensePlate || '').toLowerCase().includes(s);
      const nameMatch = String(req.customer?.name || '').toLowerCase().includes(s);
      const phoneMatch = String(req.customer?.phone || '').toLowerCase().includes(s);
      const staffMatch = String(req.staff?.name || '').toLowerCase().includes(s);
      const symptomMatch = String(req.symptom || '').toLowerCase().includes(s);
      if (!codeMatch && !plateMatch && !nameMatch && !phoneMatch && !staffMatch && !symptomMatch) {
        return false;
      }
    }

    // Lọc theo trạng thái
    if (historyStatusFilter === 'DONE') {
      const isDone = req.status === 'PAID' || req.status === 'RATED';
      if (!isDone) return false;
    } else if (historyStatusFilter === 'CANCELLED') {
      if (req.status !== 'CANCELLED') return false;
    } else if (historyStatusFilter === 'DECLINED') {
      if (req.status !== 'DECLINED') return false;
    }

    // Lọc theo loại phương tiện
    if (vehicleTypeFilter !== 'ALL') {
      if (req.vehicleType !== vehicleTypeFilter) return false;
    }

    // Lọc theo phương thức thanh toán
    if (paymentMethodFilter !== 'ALL') {
      if (req.paymentMethod !== paymentMethodFilter) return false;
    }

    // Lọc theo nhân viên
    if (staffFilter !== 'ALL') {
      if (!req.staff || req.staff.id !== staffFilter) return false;
    }

    // Lọc theo ngày
    if (dateFilter !== 'ALL' && req.createdAt) {
      const now = new Date();
      const reqDate = new Date(req.createdAt);
      if (isNaN(reqDate.getTime())) return true;

      if (dateFilter === 'TODAY') {
        const isToday =
          reqDate.getFullYear() === now.getFullYear() &&
          reqDate.getMonth() === now.getMonth() &&
          reqDate.getDate() === now.getDate();
        if (!isToday) return false;
      } else if (dateFilter === 'WEEK') {
        const diffMs = now.getTime() - reqDate.getTime();
        const diffDays = diffMs / (1000 * 60 * 60 * 24);
        if (diffDays < 0 || diffDays > 7) return false;
      } else if (dateFilter === 'MONTH') {
        const isSameMonth =
          reqDate.getFullYear() === now.getFullYear() &&
          reqDate.getMonth() === now.getMonth();
        if (!isSameMonth) return false;
      } else if (dateFilter === 'CUSTOM') {
        const isSameDate =
          reqDate.getFullYear() === customDate.getFullYear() &&
          reqDate.getMonth() === customDate.getMonth() &&
          reqDate.getDate() === customDate.getDate();
        if (!isSameDate) return false;
      }
    }

    return true;
  });

  // Tính tổng doanh thu hoàn tất theo kết quả lọc
  const totalFilteredHistoryRevenue = filteredHistory.reduce((acc, req) => {
    if (req.status === 'PAID' || req.status === 'RATED') {
      // Ưu tiên tổng giá trị đơn (gồm cọc) để khớp với phí ứng dụng & số thực nhận
      const amt = orderValueOf(req) ?? (
        req.totalAmount && req.totalAmount > 0
          ? req.totalAmount
          : (req.rescueFee || 0) + (req.towingFee || 0) + (req.serviceFee || 0));
      return acc + amt;
    }
    return acc;
  }, 0);

  // Tổng phí sử dụng ứng dụng & số thực nhận của các đơn đã thanh toán trong kết quả lọc
  const filteredSettled = filteredHistory.filter(
    (req) => (req.status === 'PAID' || req.status === 'RATED') && req.commissionAmount != null && req.garageNetAmount != null
  );
  const totalFilteredCommission = filteredSettled.reduce((acc, req) => acc + (req.commissionAmount || 0), 0);
  const totalFilteredNet = filteredSettled.reduce((acc, req) => acc + (req.garageNetAmount || 0), 0);

  const list = activeTab === 'offers' ? filteredOffers : activeTab === 'active' ? filteredActive : filteredHistory;

  // ─── Phần hiển thị ─────────────────────────────────────────────────────────

  const sourceCount = activeTab === 'offers' ? offers.length : activeTab === 'active' ? active.length : history.length;
  const hasSearch = !!searchText.trim();

  // Bỏ tìm kiếm + bộ lọc của tab đang xem (chỉ đổi state lọc, không gọi lại API).
  const clearFiltersOfTab = () => {
    setSearchText('');
    if (activeTab === 'active') setActiveStageFilter('ALL');
    if (activeTab === 'history') resetFilter();
  };

  const stageCounts: Record<ActiveStageFilter, number> = {
    ALL: active.length,
    NEED_ASSIGN: active.filter((r) => r.status === 'ACCEPTED').length,
    EN_ROUTE: active.filter((r) => r.status === 'ASSIGNED' || r.status === 'EN_ROUTE' || r.status === 'ARRIVED').length,
    IN_PROGRESS: active.filter(
      (r) => r.status === 'DIAGNOSED' || r.status === 'REPAIRING_ONSITE' || r.status === 'TOW_TO_GARAGE' || r.status === 'TOWING',
    ).length,
    AWAITING_PAY: active.filter((r) => r.status === 'AWAITING_PAYMENT' || r.status === 'COMPLETED').length,
  };

  const STAGE_CHIPS: { key: ActiveStageFilter; label: string }[] = [
    { key: 'ALL', label: 'Tất cả' },
    { key: 'NEED_ASSIGN', label: 'Chưa gán thợ' },
    { key: 'EN_ROUTE', label: 'Đang di chuyển' },
    { key: 'IN_PROGRESS', label: 'Đang sửa / kéo' },
    { key: 'AWAITING_PAY', label: 'Chờ thanh toán' },
  ];

  const HISTORY_QUICK_CHIPS: { label: string; selected: boolean; onPress: () => void }[] = [
    { label: 'Hôm nay', selected: dateFilter === 'TODAY', onPress: () => setDateFilter(dateFilter === 'TODAY' ? 'ALL' : 'TODAY') },
    { label: '7 ngày qua', selected: dateFilter === 'WEEK', onPress: () => setDateFilter(dateFilter === 'WEEK' ? 'ALL' : 'WEEK') },
    { label: 'Tháng này', selected: dateFilter === 'MONTH', onPress: () => setDateFilter(dateFilter === 'MONTH' ? 'ALL' : 'MONTH') },
    {
      label: 'Hoàn thành',
      selected: historyStatusFilter === 'DONE',
      onPress: () => setHistoryStatusFilter(historyStatusFilter === 'DONE' ? 'ALL' : 'DONE'),
    },
    {
      label: 'Đã hủy',
      selected: historyStatusFilter === 'CANCELLED',
      onPress: () => setHistoryStatusFilter(historyStatusFilter === 'CANCELLED' ? 'ALL' : 'CANCELLED'),
    },
    {
      label: 'Ô tô',
      selected: vehicleTypeFilter === 'CAR',
      onPress: () => setVehicleTypeFilter(vehicleTypeFilter === 'CAR' ? 'ALL' : 'CAR'),
    },
    {
      label: 'Xe máy',
      selected: vehicleTypeFilter === 'MOTORBIKE',
      onPress: () => setVehicleTypeFilter(vehicleTypeFilter === 'MOTORBIKE' ? 'ALL' : 'MOTORBIKE'),
    },
  ];

  /** Khối "gara có nhận đơn được không" ở đầu tab Chờ nhận. */
  const renderReadiness = () => {
    if (!isDataLoaded) {
      if (staticLoading) {
        return (
          <View style={styles.readinessLoading} accessibilityLiveRegion="polite">
            <ActivityIndicator size="small" color={C.accent} />
            <Txt variant="meta" tone="muted">Đang kiểm tra thợ, xe cứu hộ và ví…</Txt>
          </View>
        );
      }
      return (
        <Notice tone="neutral" title="Chưa tải được dữ liệu ví gara">
          Kéo xuống để tải lại trước khi nhận đơn.
        </Notice>
      );
    }
    const resources = `${freeStaffCount} thợ rảnh · ${freeVehicleCount} xe cứu hộ rảnh`;
    if (isReadyToAccept) {
      return (
        <Notice tone="positive" icon={ShieldCheck} title="Sẵn sàng nhận đơn">
          {`${resources} · Ví ${formatVnd(creditBalance)}`}
        </Notice>
      );
    }
    if (!isWalletEligible) {
      return (
        <Notice
          tone="warning"
          icon={Wallet}
          title="Ví cần tối thiểu 500.000đ để nhận đơn"
          action={{ label: 'Nạp tiền', onPress: () => router.push('/garage-owner/wallet' as any) }}
        >
          {`Số dư hiện tại ${formatVnd(creditBalance)}. Nạp thêm để nhận yêu cầu mới.`}
        </Notice>
      );
    }
    return (
      <Notice tone="warning" icon={ShieldAlert} title="Chưa thể nhận đơn">
        {`${resources}. Cần ít nhất 1 thợ và 1 xe cứu hộ rảnh.`}
      </Notice>
    );
  };

  /** Tổng kết tab Đã xử lý: doanh thu là con số lớn nhất màn (DS-TYP-06). */
  const renderHistorySummary = () => {
    if (history.length === 0) return null;
    return (
      <View style={styles.summaryCard}>
        <Txt variant="meta" tone="muted" numberOfLines={1}>
          Doanh thu hoàn tất · {isFiltered ? getFilterSummaryText() : 'Tất cả'}
        </Txt>
        <Txt variant="figure" num accessibilityLiveRegion="polite">
          {formatVnd(totalFilteredHistoryRevenue)}
        </Txt>
        {filteredSettled.length > 0 && (
          <View style={styles.summaryRows}>
            <KeyValueRow label="Phí ứng dụng" value={`−${formatVnd(totalFilteredCommission)}`} num />
            <KeyValueRow label="Thực nhận" value={formatVnd(totalFilteredNet)} num strong />
          </View>
        )}
        <View style={styles.summaryFoot}>
          <Txt variant="meta" tone="faint" num style={styles.flex}>
            {isFiltered || hasSearch ? `${filteredHistory.length} / ${history.length} đơn` : `${history.length} đơn`}
          </Txt>
          {(isFiltered || hasSearch) && (
            <Button label="Bỏ lọc" variant="ghost" size="md" fullWidth={false} onPress={clearFiltersOfTab} />
          )}
        </View>
      </View>
    );
  };

  const renderEmpty = () => {
    if (sourceCount > 0) {
      return (
        <EmptyState icon={SearchX} title="Không có đơn khớp bộ lọc" body="Thử từ khóa khác hoặc bỏ lọc để xem tất cả đơn.">
          <Button label="Bỏ lọc" variant="secondary" size="md" onPress={clearFiltersOfTab} />
        </EmptyState>
      );
    }
    if (activeTab === 'offers') {
      return <EmptyState icon={Inbox} title="Chưa có yêu cầu mới" body="Yêu cầu cứu hộ gửi tới gara sẽ tự hiện ở đây." />;
    }
    if (activeTab === 'active') {
      return (
        <EmptyState
          icon={ClipboardList}
          title="Không có đơn đang xử lý"
          body="Đơn bạn đã nhận sẽ nằm ở đây cho tới khi khách thanh toán."
        />
      );
    }
    return <EmptyState icon={History} title="Chưa có đơn đã xử lý" body="Đơn đã thanh toán, đã hủy hoặc từ chối sẽ hiện ở đây." />;
  };

  const renderSkeletonCard = (key: number) => (
    <View key={key} style={styles.card}>
      <Skeleton width="40%" height={14} />
      <Skeleton width="85%" height={20} />
      <Skeleton width="60%" height={14} />
      <View style={styles.divider} />
      <Skeleton width="50%" height={16} />
      <Skeleton height={HIT.min} radius={R.pill} />
    </View>
  );

  const renderCard = (req: RescueRequestDto) => {
    const isHistory = activeTab === 'history';
    const needsAssign = activeTab === 'active' && req.status === 'ACCEPTED';
    // Giữ nguyên lối vào cũ: chỉ đơn đang xử lý (đã gán) và đơn đã xử lý mới mở được chi tiết.
    const canOpenDetail = activeTab !== 'offers' && !needsAssign;
    const historyBadge = isHistory ? getHistoryStatusBadge(req.status) : null;
    const vehicleLabel = VEHICLE_LABEL[req.vehicleType] || req.vehicleType;
    const brandModel = [req.customerVehicle?.brand, req.customerVehicle?.model].filter(Boolean).join(' ');
    const custPhotos = Array.isArray(req.customerPhotos)
      ? req.customerPhotos
      : (req.photos || []).filter((p) => !(req.diagnosisPhotos || []).includes(p));
    const hasAmount = (req.totalAmount || 0) > 0 || (req.rescueFee || 0) > 0 || (req.serviceFee || 0) > 0;
    const amount = orderValueOf(req) ?? (req.status === 'DECLINED' || req.quoteStatus === 'DECLINED'
      ? (req.rescueFee || 0)
      : (req.totalAmount && req.totalAmount > 0
        ? req.totalAmount
        : ((req.rescueFee || 0) + (req.towingFee || 0) + (req.serviceFee || 0))));
    const gasOk = req.gasCompensationStatus === 'AUTO_CREDITED' || req.gasCompensationStatus === 'APPROVED';

    return (
      <Pressable
        key={req.id}
        onPress={canOpenDetail ? () => openDetail(req) : undefined}
        disabled={!canOpenDetail}
        accessibilityRole={canOpenDetail ? 'button' : undefined}
        accessibilityHint={canOpenDetail ? 'Mở chi tiết đơn cứu hộ' : undefined}
        style={({ pressed }) => [styles.card, pressed && canOpenDetail && styles.cardPressed]}
      >
        {/* Mã đơn · loại xe · giờ tạo */}
        <View style={styles.metaRow}>
          <Txt variant="label" tone="muted" num numberOfLines={1} style={styles.flex}>
            #{req.code || '—'} · {vehicleLabel}
          </Txt>
          {!!req.createdAt && (
            <View style={styles.inlineIcon}>
              <Clock size={14} color={C.iconFaint} strokeWidth={2.2} />
              <Txt variant="meta" tone="faint" num>{formatDateTime(req.createdAt)}</Txt>
            </View>
          )}
        </View>

        <Txt variant="heading" numberOfLines={2}>{req.symptom || '—'}</Txt>

        {!!req.customerVehicle?.licensePlate && (
          <View style={styles.plateRow}>
            <View style={styles.plate}>
              <Txt variant="label" num maxFontSizeMultiplier={MAX_FONT_SCALE}>{req.customerVehicle.licensePlate}</Txt>
            </View>
            {!!brandModel && <Txt variant="meta" tone="muted" numberOfLines={1} style={styles.flex}>{brandModel}</Txt>}
          </View>
        )}

        {!!(req.pickupAddress || req.locationNote) && (
          <View style={styles.iconRow}>
            <MapPin size={16} color={C.muted} strokeWidth={2.2} style={styles.iconTop} />
            <Txt variant="body" tone="muted" numberOfLines={2} style={styles.flex}>
              {req.pickupAddress || req.locationNote}
            </Txt>
          </View>
        )}

        {!!req.completedAt && (
          <Txt variant="meta" tone="faint" num>Hoàn tất lúc {formatDateTime(req.completedAt)}</Txt>
        )}

        {custPhotos.length > 0 && (
          <View style={styles.photoBlock}>
            <View style={styles.inlineIcon}>
              <Camera size={16} color={C.muted} strokeWidth={2.2} />
              <Txt variant="meta" tone="muted" num>Ảnh khách gửi · {custPhotos.length}</Txt>
            </View>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.photoStrip}>
              {custPhotos.map((uri, i) => (
                <Pressable
                  key={`${uri}-${i}`}
                  onPress={() => setViewPhoto(resolveFileUrl(uri) || null)}
                  accessibilityRole="imagebutton"
                  accessibilityLabel={`Xem ảnh ${i + 1} khách gửi`}
                >
                  <Image source={{ uri: resolveFileUrl(uri) }} style={styles.photoThumb} />
                </Pressable>
              ))}
            </ScrollView>
          </View>
        )}

        <View style={styles.divider} />

        {/* Khách hàng + nút gọi */}
        <View style={styles.personRow}>
          <View style={styles.flex}>
            <Txt variant="meta" tone="faint">Khách</Txt>
            <Txt variant="body" numberOfLines={1}>{req.customer?.name || '—'}</Txt>
          </View>
          {!!req.customer?.phone && (
            <Button
              label="Gọi"
              icon={Phone}
              variant="secondary"
              size="md"
              fullWidth={false}
              onPress={() => callPhone(req.customer?.phone)}
              accessibilityLabel={`Gọi khách ${req.customer.phone}`}
              style={styles.callBtn}
            />
          )}
        </View>

        {/* Thợ + xe cứu hộ đã gán */}
        {!!req.staff && (
          <View style={styles.iconRow}>
            <Truck size={16} color={C.muted} strokeWidth={2.2} style={styles.iconTop} />
            <Txt variant="body" numberOfLines={1} style={styles.flex}>
              <Txt variant="body" tone="muted">Thợ </Txt>
              {req.staff.name}
            </Txt>
            {!!req.rescueVehicle?.licensePlate && (
              <View style={styles.plate}>
                <Txt variant="label" num maxFontSizeMultiplier={MAX_FONT_SCALE}>{req.rescueVehicle.licensePlate}</Txt>
              </View>
            )}
          </View>
        )}

        {/* Trạng thái đơn đang xử lý */}
        {activeTab === 'active' && (
          <View style={styles.statusRow}>
            <StatusPill tone={statusToneOf(req.status)} label={STATUS_LABEL[req.status] || req.status} />
          </View>
        )}

        {/* Trạng thái + tiền của đơn đã xử lý: pill nằm cạnh số tiền (DS-CMP-11) */}
        {isHistory && historyBadge && (
          <View style={styles.moneyBlock}>
            <View style={styles.moneyHead}>
              <View style={styles.pillGroup}>
                <StatusPill tone={historyBadge.tone} label={historyBadge.label} />
                {(req.status === 'PAID' || req.status === 'RATED') && !!req.paymentMethod && (
                  <Txt variant="meta" tone="faint" numberOfLines={1}>
                    {req.paymentMethod === 'BANK_TRANSFER' ? 'Chuyển khoản' : 'Tiền mặt'}
                  </Txt>
                )}
              </View>
              {hasAmount && <Txt variant="heading" num>{formatVnd(amount)}</Txt>}
            </View>

            {/* Phí sử dụng ứng dụng + số gara thực nhận (backend chỉ trả khi chuyến đã xong) */}
            {req.commissionAmount != null && req.garageNetAmount != null && (
              <View style={styles.commissionBox}>
                <KeyValueRow
                  label={`Phí ứng dụng (${req.commissionPercent ?? 15}%)`}
                  value={`−${formatVnd(req.commissionAmount)}`}
                  num
                />
                <KeyValueRow
                  label={req.status === 'PAID' || req.status === 'RATED' ? 'Thực nhận' : 'Dự kiến nhận'}
                  value={formatVnd(req.garageNetAmount)}
                  num
                  strong
                />
              </View>
            )}
          </View>
        )}

        {/* Lý do hủy / từ chối */}
        {!!req.cancelReason && (req.status === 'CANCELLED' || req.status === 'DECLINED') && (
          <Txt variant="meta" tone="negative" numberOfLines={2}>Lý do: {req.cancelReason}</Txt>
        )}

        {/* Bồi hoàn tiền xăng */}
        {!!req.gasCompensationStatus && (
          <Txt variant="meta" tone={gasOk ? 'positive' : req.gasCompensationStatus === 'PENDING_APPROVAL' ? 'warning' : 'muted'} num>
            {req.gasCompensationStatus === 'AUTO_CREDITED'
              ? `Đã bồi hoàn tiền xăng: +${formatVnd(req.gasCompensationAmount || 0)}`
              : req.gasCompensationStatus === 'PENDING_APPROVAL'
                ? 'Chờ duyệt bồi hoàn tiền xăng (30%)'
                : req.gasCompensationStatus === 'APPROVED'
                  ? `Đã duyệt bồi hoàn tiền xăng: +${formatVnd(req.gasCompensationAmount || 0)}`
                  : 'Không được bồi hoàn tiền xăng'}
          </Txt>
        )}

        {/* Hành động */}
        {activeTab === 'offers' ? (
          <Button
            label={isReadyToAccept ? 'Nhận yêu cầu' : !isWalletEligible ? 'Ví chưa đủ để nhận' : 'Chưa có thợ / xe rảnh'}
            variant={isReadyToAccept ? 'primary' : 'secondary'}
            size="md"
            onPress={() => onAccept(req)}
            accessibilityHint={isReadyToAccept ? undefined : 'Xem lý do chưa nhận được đơn'}
            style={styles.actionGap}
          />
        ) : needsAssign ? (
          <Button
            label="Gán thợ & xe cứu hộ"
            icon={UserPlus}
            size="md"
            onPress={() => setAssignFor(req)}
            style={styles.actionGap}
          />
        ) : (
          <View style={styles.detailLink} importantForAccessibility="no-hide-descendants">
            <Txt variant="label" tone="accent">Xem chi tiết</Txt>
            <ChevronRight size={16} color={C.accent} strokeWidth={2.4} />
          </View>
        )}
      </Pressable>
    );
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      <StatusBar barStyle="dark-content" />

      {/* Đầu màn: tiêu đề, tab, tìm kiếm, bộ lọc nhanh — cố định */}
      <View style={styles.top}>
        <Txt variant="title" accessibilityRole="header">Đơn cứu hộ</Txt>

        <SegmentedControl<OrdersTab>
          value={activeTab}
          onChange={setActiveTab}
          options={[
            { key: 'offers', label: 'Chờ nhận', count: offers.length },
            { key: 'active', label: 'Đang xử lý', count: active.length },
            { key: 'history', label: 'Đã xử lý', count: history.length },
          ]}
        />

        <View style={styles.searchBox}>
          <Search size={18} color={C.iconFaint} strokeWidth={2.2} />
          <TextInput
            placeholder="Tìm mã đơn, biển số, khách, thợ…"
            placeholderTextColor={C.faint}
            value={searchText}
            onChangeText={setSearchText}
            style={styles.searchInput}
            returnKeyType="search"
            accessibilityLabel="Tìm đơn cứu hộ"
          />
          {!!searchText && (
            <Pressable
              onPress={() => setSearchText('')}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel="Xóa từ khóa tìm kiếm"
            >
              <X size={18} color={C.muted} strokeWidth={2.2} />
            </Pressable>
          )}
        </View>
      </View>

      {activeTab === 'active' && (
        <View style={styles.chipsWrap}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipsBar}>
            {STAGE_CHIPS.map((chip) => (
              <OptionChip
                key={chip.key}
                label={`${chip.label} ${stageCounts[chip.key]}`}
                selected={activeStageFilter === chip.key}
                onPress={() => setActiveStageFilter(chip.key)}
              />
            ))}
          </ScrollView>
        </View>
      )}

      {activeTab === 'history' && (
        <View style={styles.chipsWrap}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipsBar}>
            <OptionChip
              label={activeFilterCount > 0 ? `Bộ lọc · ${activeFilterCount}` : 'Bộ lọc'}
              icon={SlidersHorizontal}
              selected={isFiltered}
              onPress={openFilterModal}
            />
            {HISTORY_QUICK_CHIPS.map((chip) => (
              <OptionChip key={chip.label} label={chip.label} selected={chip.selected} onPress={chip.onPress} />
            ))}
          </ScrollView>
        </View>
      )}

      <ScrollView
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={C.accent} colors={[C.accent]} />}
      >
        {activeTab === 'offers' && renderReadiness()}
        {activeTab === 'history' && !loading && renderHistorySummary()}

        {loading ? (
          [0, 1].map(renderSkeletonCard)
        ) : list.length === 0 ? (
          renderEmpty()
        ) : (
          list.map(renderCard)
        )}
      </ScrollView>

      <AssignStaffModal
        visible={assignFor !== null}
        request={assignFor}
        onClose={() => setAssignFor(null)}
        onAssigned={() => { refresh(); loadStatic(); }}
      />

      {/* Bộ lọc chi tiết (bottom sheet) */}
      <Modal visible={showFilterModal} transparent animationType="slide" onRequestClose={() => setShowFilterModal(false)}>
        <View style={styles.sheetOverlay}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => setShowFilterModal(false)}
            accessibilityLabel="Đóng bộ lọc"
          />
          <View style={[styles.sheet, { paddingBottom: Math.max(insets.bottom, S.lg) }]} accessibilityViewIsModal>
            <View style={styles.grabber} />
            <View style={styles.sheetHeader}>
              <Txt variant="title" accessibilityRole="header" style={styles.flex}>Bộ lọc đơn</Txt>
              <Pressable
                onPress={() => setShowFilterModal(false)}
                hitSlop={10}
                accessibilityRole="button"
                accessibilityLabel="Đóng bộ lọc"
                style={styles.iconBtn}
              >
                <X size={22} color={C.ink} strokeWidth={2.2} />
              </Pressable>
            </View>

            <ScrollView
              showsVerticalScrollIndicator={false}
              style={{ maxHeight: winHeight * 0.6 }}
              contentContainerStyle={styles.sheetBody}
            >
              <View style={styles.sheetSection}>
                <Txt variant="heading">Thời gian</Txt>
                <View style={styles.chipGrid}>
                  {DATE_OPTIONS.map((opt) => (
                    <OptionChip
                      key={opt.key}
                      label={opt.label}
                      selected={tempDateFilter === opt.key}
                      onPress={() => setTempDateFilter(opt.key)}
                    />
                  ))}
                </View>

                {tempDateFilter === 'CUSTOM' && (
                  <View style={styles.datePicker}>
                    <View style={styles.dateStepper}>
                      <Pressable
                        style={({ pressed }) => [styles.iconBtn, pressed && styles.iconBtnPressed]}
                        onPress={() => {
                          const d = new Date(tempCustomDate);
                          d.setDate(d.getDate() - 1);
                          setTempCustomDate(d);
                        }}
                        accessibilityRole="button"
                        accessibilityLabel="Ngày trước"
                      >
                        <ChevronLeft size={22} color={C.ink} strokeWidth={2.2} />
                      </Pressable>
                      <Txt variant="heading" num align="center" style={styles.flex} accessibilityLiveRegion="polite">
                        {formatDateOnly(tempCustomDate)}
                      </Txt>
                      <Pressable
                        style={({ pressed }) => [styles.iconBtn, pressed && styles.iconBtnPressed]}
                        onPress={() => {
                          const d = new Date(tempCustomDate);
                          d.setDate(d.getDate() + 1);
                          setTempCustomDate(d);
                        }}
                        accessibilityRole="button"
                        accessibilityLabel="Ngày sau"
                      >
                        <ChevronRight size={22} color={C.ink} strokeWidth={2.2} />
                      </Pressable>
                    </View>

                    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipsBarTight}>
                      {[0, 1, 2, 3, 4, 5, 6].map((daysAgo) => {
                        const target = new Date();
                        target.setDate(target.getDate() - daysAgo);
                        const isSelected =
                          target.getFullYear() === tempCustomDate.getFullYear() &&
                          target.getMonth() === tempCustomDate.getMonth() &&
                          target.getDate() === tempCustomDate.getDate();
                        const label = daysAgo === 0 ? 'Hôm nay' : daysAgo === 1 ? 'Hôm qua' : `${target.getDate()}/${target.getMonth() + 1}`;
                        return (
                          <OptionChip key={daysAgo} label={label} selected={isSelected} onPress={() => setTempCustomDate(target)} />
                        );
                      })}
                    </ScrollView>
                  </View>
                )}
              </View>

              <View style={styles.sheetSection}>
                <Txt variant="heading">Trạng thái đơn</Txt>
                <View style={styles.chipGrid}>
                  {STATUS_OPTIONS.map((opt) => (
                    <OptionChip
                      key={opt.key}
                      label={opt.label}
                      selected={tempStatusFilter === opt.key}
                      onPress={() => setTempStatusFilter(opt.key)}
                    />
                  ))}
                </View>
              </View>

              <View style={styles.sheetSection}>
                <Txt variant="heading">Loại xe của khách</Txt>
                <View style={styles.chipGrid}>
                  {VEHICLE_FILTER_OPTIONS.map((opt) => (
                    <OptionChip
                      key={opt.key}
                      label={opt.label}
                      selected={tempVehicleTypeFilter === opt.key}
                      onPress={() => setTempVehicleTypeFilter(opt.key)}
                    />
                  ))}
                </View>
              </View>

              <View style={styles.sheetSection}>
                <Txt variant="heading">Hình thức thanh toán</Txt>
                <View style={styles.chipGrid}>
                  {PAYMENT_FILTER_OPTIONS.map((opt) => (
                    <OptionChip
                      key={opt.key}
                      label={opt.label}
                      selected={tempPaymentMethodFilter === opt.key}
                      onPress={() => setTempPaymentMethodFilter(opt.key)}
                    />
                  ))}
                </View>
              </View>

              {staffList.length > 0 && (
                <View style={styles.sheetSection}>
                  <Txt variant="heading">Thợ phụ trách</Txt>
                  <View style={styles.chipGrid}>
                    <OptionChip
                      label="Tất cả thợ"
                      selected={tempStaffFilter === 'ALL'}
                      onPress={() => setTempStaffFilter('ALL')}
                    />
                    {staffList.map((st) => (
                      <OptionChip
                        key={st.id}
                        label={st.fullName || st.name || 'Thợ'}
                        selected={tempStaffFilter === st.id}
                        onPress={() => setTempStaffFilter(st.id)}
                      />
                    ))}
                  </View>
                </View>
              )}
            </ScrollView>

            <View style={styles.sheetFooter}>
              <Button label="Đặt lại" variant="secondary" onPress={resetFilter} style={styles.flex} />
              <Button label="Áp dụng" onPress={applyFilter} style={styles.flex} />
            </View>
          </View>
        </View>
      </Modal>

      {/* Xem ảnh phóng to */}
      <Modal visible={!!viewPhoto} transparent animationType="fade" onRequestClose={() => setViewPhoto(null)}>
        <Pressable style={styles.lightbox} onPress={() => setViewPhoto(null)} accessibilityLabel="Đóng ảnh">
          {!!viewPhoto && <Image source={{ uri: viewPhoto }} style={styles.lightboxImg} resizeMode="contain" />}
          <Pressable
            style={[styles.lightboxClose, { top: insets.top + S.md }]}
            onPress={() => setViewPhoto(null)}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel="Đóng ảnh"
          >
            <X size={24} color={C.onFill} strokeWidth={2.4} />
          </Pressable>
        </Pressable>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: C.ground },
  flex: { flex: 1 },

  /* Đầu màn */
  top: {
    backgroundColor: C.surface,
    paddingHorizontal: LAYOUT.gutter,
    paddingTop: S.md,
    paddingBottom: S.md,
    gap: S.md,
    borderBottomWidth: 1,
    borderBottomColor: C.border,
  },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.sm,
    minHeight: HIT.min,
    paddingHorizontal: S.md,
    borderRadius: R.pill,
    backgroundColor: C.sunken,
  },
  searchInput: { ...INPUT_TEXT, flex: 1, paddingVertical: S.sm },

  chipsWrap: { backgroundColor: C.surface, borderBottomWidth: 1, borderBottomColor: C.border },
  chipsBar: { paddingHorizontal: LAYOUT.gutter, paddingVertical: S.sm, gap: S.sm },
  chipsBarTight: { gap: S.sm },

  /* Danh sách */
  scrollContent: { padding: LAYOUT.gutter, gap: S.md, paddingBottom: S.xxl },
  readinessLoading: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.sm,
    minHeight: HIT.min,
    paddingHorizontal: S.md,
    borderRadius: R.field,
    backgroundColor: C.sunken,
  },

  summaryCard: {
    backgroundColor: C.surface,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: R.card,
    padding: LAYOUT.cardPad,
    gap: S.xs,
  },
  summaryRows: { marginTop: S.xs },
  summaryFoot: { flexDirection: 'row', alignItems: 'center', minHeight: HIT.min, marginBottom: -S.sm },

  card: {
    backgroundColor: C.surface,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: R.card,
    padding: LAYOUT.cardPad,
    gap: S.sm,
  },
  cardPressed: { backgroundColor: C.sunken },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: S.sm },
  inlineIcon: { flexDirection: 'row', alignItems: 'center', gap: S.xs },
  iconRow: { flexDirection: 'row', alignItems: 'flex-start', gap: S.sm },
  iconTop: { marginTop: 3 },
  plateRow: { flexDirection: 'row', alignItems: 'center', gap: S.sm },
  // Biển số hiển thị như biển thật: viền mực, số tabular (DS-CMP-13).
  plate: {
    borderWidth: 1.5,
    borderColor: C.ink,
    borderRadius: 6,
    paddingHorizontal: S.sm,
    paddingVertical: 2,
    backgroundColor: C.surface,
    flexShrink: 0,
  },

  photoBlock: { gap: S.sm },
  photoStrip: { gap: S.sm },
  photoThumb: { width: 72, height: 72, borderRadius: R.field, backgroundColor: C.sunken },

  divider: { height: 1, backgroundColor: C.rule, marginVertical: S.xs },
  personRow: { flexDirection: 'row', alignItems: 'center', gap: S.md },
  callBtn: { minHeight: HIT.contact },
  statusRow: { flexDirection: 'row' },

  moneyBlock: { gap: S.sm, marginTop: S.xs },
  moneyHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: S.sm },
  pillGroup: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: S.sm, flexWrap: 'wrap' },
  commissionBox: { backgroundColor: C.ground, borderRadius: R.field, paddingHorizontal: S.md, paddingVertical: S.xs },

  actionGap: { marginTop: S.xs },
  detailLink: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: S.xs, paddingTop: S.xs },

  /* Bottom sheet bộ lọc */
  sheetOverlay: { flex: 1, backgroundColor: C.scrim, justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: C.surface,
    borderTopLeftRadius: R.sheet,
    borderTopRightRadius: R.sheet,
    paddingHorizontal: LAYOUT.gutter,
    paddingTop: S.sm,
    ...E.e3,
  },
  grabber: { alignSelf: 'center', width: 40, height: 4, borderRadius: R.pill, backgroundColor: C.borderStrong, marginBottom: S.sm },
  sheetHeader: { flexDirection: 'row', alignItems: 'center', gap: S.sm, marginBottom: S.sm },
  sheetBody: { gap: LAYOUT.sectionGap, paddingBottom: S.lg },
  sheetSection: { gap: S.md },
  chipGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: S.sm },
  datePicker: { gap: S.md, backgroundColor: C.ground, borderRadius: R.field, padding: S.md },
  dateStepper: { flexDirection: 'row', alignItems: 'center', gap: S.sm },
  iconBtn: { width: HIT.min, height: HIT.min, borderRadius: R.pill, alignItems: 'center', justifyContent: 'center' },
  iconBtnPressed: { backgroundColor: C.sunken },
  sheetFooter: {
    flexDirection: 'row',
    gap: S.md,
    paddingTop: S.md,
    borderTopWidth: 1,
    borderTopColor: C.rule,
  },

  /* Xem ảnh */
  lightbox: { flex: 1, backgroundColor: C.ink, alignItems: 'center', justifyContent: 'center' },
  lightboxImg: { width: '100%', height: '80%' },
  lightboxClose: {
    position: 'absolute',
    right: S.lg,
    width: HIT.min,
    height: HIT.min,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
