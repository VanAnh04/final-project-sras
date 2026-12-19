import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  View,
  StyleSheet,
  ScrollView,
  StatusBar,
  TextInput,
  Image,
  Modal,
  Alert,
  ActivityIndicator,
  RefreshControl,
  Linking,
  Keyboard,
  TouchableWithoutFeedback,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  useWindowDimensions,
} from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect, useRouter, useLocalSearchParams, type Href } from 'expo-router';
import {
  Search,
  ArrowUpRight,
  X,
  CheckCircle2,
  RefreshCw,
  Copy,
  Check,
  ExternalLink,
  ShieldCheck,
  AlertCircle,
  Banknote,
  ChevronLeft,
  ChevronRight,
  CheckSquare,
  Square,
  Phone,
  Landmark,
  QrCode,
  Receipt,
  Wallet,
  User,
} from 'lucide-react-native';
import Svg, { Line, Rect, Text as SvgText } from 'react-native-svg';
import axiosClient, { resolveFileUrl } from '../../api/axiosClient';
import { garageWalletApi, PayOSTopupResponse } from '../../api/garageWalletApi';
import { garageApi, GarageStaffDto } from '../../api/garageApi';
import { resolveUserAvatar } from '../../utils/avatar';
import WithdrawDestinationSheet, { type WithdrawDestination } from '../../components/withdraw/WithdrawDestinationSheet';
import {
  Button,
  EmptyState,
  InlineError,
  KeyValueRow,
  Notice,
  OptionChip,
  Radio,
  SectionHeader,
  SegmentedControl,
  SelectableCard,
  Skeleton,
  StatusPill,
  Txt,
} from '@/components/rescue';
import { StatStrip } from '@/components/account/AccountUi';
import { C, E, HIT, INPUT_TEXT, LAYOUT, MAX_FONT_SCALE, NUM, R, S, type Tone } from '@/theme/tokens';

// Màn Ví tiền của chủ gara (app screen theo taste-skill + docs/design-system.md).
// Câu hỏi của màn: "Gara đang có bao nhiêu tiền, và tiền vào/ra từ đâu?" → số dư ví tiền mặt là con số to nhất,
// "Rút tiền" là nút chính duy nhất; tiền mặt thợ đang giữ (việc cần làm) được đưa lên ngay dưới số dư.

type IconType = React.ComponentType<{ size?: number; color?: string; strokeWidth?: number }>;

// typed routes chưa sinh lại cho các màn rút tiền
const WITHDRAW_ROUTES: Record<WithdrawDestination, Href> = {
  bank: { pathname: '/garage-owner/withdraw', params: { target: 'bank' } } as unknown as Href,
  'bank-setup': { pathname: '/garage-owner/bank-account', params: { next: 'withdraw' } } as unknown as Href,
  credit: { pathname: '/garage-owner/withdraw', params: { target: 'credit' } } as unknown as Href,
  history: '/garage-owner/withdrawals' as unknown as Href,
};

const formatVnd = (val: number) => {
  return (val || 0).toLocaleString('vi-VN') + 'đ';
};

const formatCompactVnd = (val: number) => {
  if (val >= 1000000) {
    const m = (val / 1000000).toFixed(1).replace('.0', '').replace('.', ',');
    return `${m}M`;
  }
  if (val >= 1000) {
    return `${Math.round(val / 1000)}k`;
  }
  return `${val}đ`;
};

const formatOrderDateTime = (dateStr?: string) => {
  if (!dateStr) return '';
  const d = new Date(dateStr);
  const pad = (n: number) => (n < 10 ? `0${n}` : `${n}`);
  return `${pad(d.getHours())}:${pad(d.getMinutes())} · ${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
};

/** Mốc trên cùng của trục tiền: làm tròn lên 1 / 2 / 4 / 5 / 10 × 10ⁿ để nửa trục cũng là số tròn. */
const niceAxisMax = (v: number) => {
  if (v <= 0) return 100000;
  const exp = Math.pow(10, Math.floor(Math.log10(v)));
  const f = v / exp;
  const nf = f <= 1 ? 1 : f <= 2 ? 2 : f <= 4 ? 4 : f <= 5 ? 5 : 10;
  return nf * exp;
};

type MasterTimeFilter = 'TODAY' | 'WEEK' | 'MONTH' | 'YEAR';
type TxnTypeFilter = 'ALL' | 'INCOME' | 'COMMISSION' | 'WITHDRAWAL' | 'TOPUP' | 'WALLET_CASH' | 'WALLET_CREDIT';

const PERIOD_OPTIONS: { key: MasterTimeFilter; label: string }[] = [
  { key: 'TODAY', label: 'Hôm nay' },
  { key: 'WEEK', label: 'Tuần này' },
  { key: 'MONTH', label: 'Theo tháng' },
  { key: 'YEAR', label: 'Theo năm' },
];

/** Năm sớm nhất backend nhận cho biểu đồ doanh thu. */
const MIN_CHART_YEAR = 2000;

const TXN_FILTER_OPTIONS: { key: TxnTypeFilter; label: string }[] = [
  { key: 'ALL', label: 'Tất cả' },
  { key: 'INCOME', label: 'Tiền vào' },
  { key: 'COMMISSION', label: 'Phí ứng dụng' },
  { key: 'WITHDRAWAL', label: 'Rút tiền' },
  { key: 'TOPUP', label: 'Nạp ví' },
  { key: 'WALLET_CASH', label: 'Ví tiền mặt' },
  { key: 'WALLET_CREDIT', label: 'Ví tín dụng' },
];

const TOPUP_PRESETS = [50000, 100000, 200000, 500000, 1000000, 2000000];

interface DailyChartPoint {
  dayLabel: string;
  amount: number;
  isToday?: boolean;
}

interface GarageTxn {
  id: number;
  orderCode: string;
  technicianName: string;
  technicianAvatar?: string;
  executedAtText: string;
  amount: number;
  status: string;
  serviceTitle?: string;
  paymentMethod?: 'CASH' | 'BANK_TRANSFER' | string;
  totalOrderAmount?: number;
  commissionAmount?: number;
  commissionRate?: number;
  txnType?: 'INCOME' | 'DEDUCTION' | 'TOPUP' | string;
  walletType?: 'CASH' | 'CREDIT' | string;
  description?: string;
  createdAt?: string;
}

interface GarageWalletData {
  cashBalance: number;
  creditBalance: number;
  todayIncome: number;
  todayOrdersCount: number;
  pendingOrdersCount: number;
  sevenDaysTotal: number;
  todayChart?: DailyChartPoint[];
  sevenDaysChart: DailyChartPoint[];
  monthlyChart: DailyChartPoint[];
  yearlyChart: DailyChartPoint[];
  transactions: GarageTxn[];
}

export default function GarageOwnerWalletScreen() {
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [searchText, setSearchText] = useState('');
  const [masterTimeFilter, setMasterTimeFilter] = useState<MasterTimeFilter>('WEEK');
  const [txnTypeFilter, setTxnTypeFilter] = useState<TxnTypeFilter>('ALL');
  // "Theo tháng" / "Theo năm": kỳ đang xem (mặc định tháng / năm hiện tại) và biểu đồ tải từ backend theo kỳ đó.
  const [periodMonth, setPeriodMonth] = useState(() => {
    const d = new Date();
    return { year: d.getFullYear(), month: d.getMonth() + 1 };
  });
  const [periodYear, setPeriodYear] = useState(() => new Date().getFullYear());
  const [periodChart, setPeriodChart] = useState<{ key: string; points: DailyChartPoint[] } | null>(null);
  const [periodChartErrorKey, setPeriodChartErrorKey] = useState<string | null>(null);
  const [periodReload, setPeriodReload] = useState(0);
  const [selectedChartIndex, setSelectedChartIndex] = useState<number | null>(null);

  const router = useRouter();
  const walletParams = useLocalSearchParams<{ tab?: string }>();

  // Sheet "Rút tiền": chọn nơi nhận (ngân hàng / ví tín dụng)
  const [withdrawSheetVisible, setWithdrawSheetVisible] = useState(false);

  // Modal nạp tiền vào ví tín dụng
  const [topupModalVisible, setTopupModalVisible] = useState(false);
  const [topupAmount, setTopupAmount] = useState('200.000');
  const [creatingTopup, setCreatingTopup] = useState(false);
  const [topupMethod, setTopupMethod] = useState<'PAYOS' | 'CASH_WALLET'>('PAYOS');
  const [transferringCash, setTransferringCash] = useState(false);

  // Modal hiển thị VietQR PayOS & Auto-polling
  const [payOSModalVisible, setPayOSModalVisible] = useState(false);
  const [payOSData, setPayOSData] = useState<PayOSTopupResponse | null>(null);
  const [checkingPayOS, setCheckingPayOS] = useState(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  // Modal xem chi tiết biến động số dư giao dịch
  const [selectedTxn, setSelectedTxn] = useState<GarageTxn | null>(null);

  // Tab chính: Ví & Doanh thu | Thu tiền mặt thợ
  const [activeMainTab, setActiveMainTab] = useState<'OVERVIEW' | 'CASH_SETTLEMENT'>(
    walletParams.tab === 'cash' ? 'CASH_SETTLEMENT' : 'OVERVIEW'
  );

  useEffect(() => {
    if (walletParams.tab === 'cash') {
      setActiveMainTab('CASH_SETTLEMENT');
    }
  }, [walletParams.tab]);
  const [staffList, setStaffList] = useState<GarageStaffDto[]>([]);
  const [settleModal, setSettleModal] = useState<{
    visible: boolean;
    staff: GarageStaffDto | null;
    loading: boolean;
    orders: any[];
    selectedOrderIds: number[];
    settling: boolean;
    expandedOrderId: number | null;
  }>({
    visible: false,
    staff: null,
    loading: false,
    orders: [],
    selectedOrderIds: [],
    settling: false,
    expandedOrderId: null,
  });

  // Modal xác nhận thu tiền mặt chuyên nghiệp (thay thế Alert native)
  const [confirmModal, setConfirmModal] = useState<{
    staffId: number;
    staffName: string;
    staffPhone?: string;
    staffAvatar?: string | null;
    amount: number;
    count: number;
    isAll: boolean;
    targetIds?: number[];
  } | null>(null);
  const [confirmSubmitting, setConfirmSubmitting] = useState(false);

  // Theo dõi trạng thái bàn phím để nhấn backdrop tắt bàn phím hoặc đóng modal
  const [isKeyboardVisible, setIsKeyboardVisible] = useState(false);

  useEffect(() => {
    const showSub = Keyboard.addListener('keyboardDidShow', () => setIsKeyboardVisible(true));
    const hideSub = Keyboard.addListener('keyboardDidHide', () => setIsKeyboardVisible(false));
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  const handleBackdropPressTopup = () => {
    if (isKeyboardVisible) {
      Keyboard.dismiss();
    } else {
      setTopupModalVisible(false);
    }
  };

  const [data, setData] = useState<GarageWalletData>({
    cashBalance: 0,
    creditBalance: 0,
    todayIncome: 0,
    todayOrdersCount: 0,
    pendingOrdersCount: 0,
    sevenDaysTotal: 0,
    todayChart: [],
    sevenDaysChart: [],
    monthlyChart: [],
    yearlyChart: [],
    transactions: [],
  });

  const copyToClipboard = async (text: string, fieldName: string) => {
    try {
      await Clipboard.setStringAsync(text);
      setCopiedField(fieldName);
      setTimeout(() => setCopiedField(null), 2000);
    } catch { }
  };

  const fetchWalletOverview = useCallback(async () => {
    try {
      const [walletRes, staffRes] = await Promise.allSettled([
        axiosClient.get('/garages/me/wallet/overview'),
        garageApi.listStaff(),
      ]);
      if (walletRes.status === 'fulfilled' && (walletRes.value as any)?.data) {
        const d = (walletRes.value as any).data;
        setData({
          cashBalance: d.cashBalance ?? 0,
          creditBalance: d.creditBalance ?? 0,
          todayIncome: d.todayIncome ?? 0,
          todayOrdersCount: d.todayOrdersCount ?? 0,
          pendingOrdersCount: d.pendingOrdersCount ?? 0,
          sevenDaysTotal: d.sevenDaysTotal ?? 0,
          todayChart: Array.isArray(d.todayChart) ? d.todayChart : [],
          sevenDaysChart: Array.isArray(d.sevenDaysChart) ? d.sevenDaysChart : [],
          monthlyChart: Array.isArray(d.monthlyChart) ? d.monthlyChart : [],
          yearlyChart: Array.isArray(d.yearlyChart) ? d.yearlyChart : [],
          transactions: Array.isArray(d.transactions) ? d.transactions : [],
        });
      }
      if (staffRes.status === 'fulfilled' && Array.isArray(staffRes.value)) {
        setStaffList(staffRes.value);
      }
    } catch (e: any) {
      console.log('Error fetching garage wallet overview:', e?.message);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  const totalUnsettledCash = useMemo(() => {
    return staffList.reduce((acc, s) => acc + (s.unsettledCash ?? 0), 0);
  }, [staffList]);

  const [staffSearchQuery, setStaffSearchQuery] = useState('');

  const unsettledStaffCount = useMemo(() => {
    return staffList.filter((s) => (s.unsettledCash ?? 0) > 0).length;
  }, [staffList]);

  const unsettledStaffList = useMemo(() => {
    return staffList.filter((s) => (s.unsettledCash ?? 0) > 0);
  }, [staffList]);

  const filteredUnsettledStaffList = useMemo(() => {
    const list = staffList.filter((s) => (s.unsettledCash ?? 0) > 0);
    if (!staffSearchQuery.trim()) return list;
    const q = staffSearchQuery.trim().toLowerCase();
    return list.filter((s) => {
      const name = (s.fullName || s.name || '').toLowerCase();
      const code = (s.staffCode || '').toLowerCase();
      const phone = (s.phone || '').toLowerCase();
      return name.includes(q) || code.includes(q) || phone.includes(q);
    });
  }, [staffList, staffSearchQuery]);

  const settledStaffList = useMemo(() => {
    return staffList.filter((s) => (s.unsettledCash ?? 0) === 0 && s.invitationStatus !== 'PENDING');
  }, [staffList]);

  const filteredSettledStaffList = useMemo(() => {
    const list = staffList.filter((s) => (s.unsettledCash ?? 0) === 0 && s.invitationStatus !== 'PENDING');
    if (!staffSearchQuery.trim()) return list;
    const q = staffSearchQuery.trim().toLowerCase();
    return list.filter((s) => {
      const name = (s.fullName || s.name || '').toLowerCase();
      const code = (s.staffCode || '').toLowerCase();
      const phone = (s.phone || '').toLowerCase();
      return name.includes(q) || code.includes(q) || phone.includes(q);
    });
  }, [staffList, staffSearchQuery]);

  const openSettleCashModal = async (s: GarageStaffDto) => {
    setSettleModal({
      visible: true,
      staff: s,
      loading: true,
      orders: [],
      selectedOrderIds: [],
      settling: false,
      expandedOrderId: null,
    });
    try {
      const orders = await garageApi.getUnsettledCashOrders(s.id);
      setSettleModal((prev) => ({
        ...prev,
        loading: false,
        orders: orders || [],
        selectedOrderIds: [], // Mặc định không tích chọn đơn nào trước
      }));
    } catch (e: any) {
      console.warn('Lỗi lấy đơn tiền mặt thợ:', e?.message);
      setSettleModal((prev) => ({ ...prev, loading: false }));
    }
  };

  const toggleSelectOrder = (orderId: number) => {
    setSettleModal((prev) => {
      const exists = prev.selectedOrderIds.includes(orderId);
      const next = exists
        ? prev.selectedOrderIds.filter((id) => id !== orderId)
        : [...prev.selectedOrderIds, orderId];
      return { ...prev, selectedOrderIds: next };
    });
  };

  const toggleSelectAllOrders = () => {
    setSettleModal((prev) => {
      if (prev.selectedOrderIds.length === prev.orders.length) {
        return { ...prev, selectedOrderIds: [] };
      }
      return { ...prev, selectedOrderIds: prev.orders.map((o: any) => o.id) };
    });
  };

  const handleViewOrderDetail = (orderId: number) => {
    setSettleModal((prev) => ({ ...prev, visible: false }));
    router.push({
      pathname: '/garage-owner/order-detail',
      params: { id: String(orderId), from: 'wallet' },
    });
  };

  const selectedTotalAmount = useMemo(() => {
    if (!settleModal.orders || settleModal.orders.length === 0) return 0;
    return settleModal.orders
      .filter((o: any) => settleModal.selectedOrderIds.includes(o.id))
      .reduce((sum: number, o: any) => sum + (o.totalAmount || o.rescueFee || 0), 0);
  }, [settleModal.orders, settleModal.selectedOrderIds]);

  // Mở popup confirm dạng Modal chuyên nghiệp (thay thế Alert.alert)
  const handleOpenConfirm = (isAllAction: boolean = false) => {
    if (!settleModal.staff) return;
    const staffId = settleModal.staff.id;
    const staffName = settleModal.staff.fullName || settleModal.staff.name || 'Thợ cứu hộ';

    let targetIds: number[] | undefined;
    let amountToSettle = 0;
    let countToSettle = 0;

    if (isAllAction) {
      targetIds = undefined;
      amountToSettle = settleModal.staff.unsettledCash ?? 0;
      countToSettle = settleModal.orders.length;
    } else {
      if (settleModal.selectedOrderIds.length === 0) {
        Alert.alert('Chưa chọn đơn', 'Vui lòng tích chọn ít nhất 1 đơn cần thu tiền.');
        return;
      }
      targetIds = [...settleModal.selectedOrderIds];
      const targetOrders = settleModal.orders.filter((o: any) => targetIds!.includes(o.id));
      amountToSettle = targetOrders.reduce((sum: number, o: any) => sum + (o.totalAmount || o.rescueFee || 0), 0);
      countToSettle = targetIds.length;
    }

    setConfirmModal({
      staffId,
      staffName,
      staffPhone: settleModal.staff.phone,
      staffAvatar: settleModal.staff.avatarUrl,
      amount: amountToSettle,
      count: countToSettle,
      isAll: isAllAction,
      targetIds,
    });
  };

  // Thực thi quyết toán sau khi bấm xác nhận trên Modal
  const handleExecuteSettle = async () => {
    if (!confirmModal) return;
    try {
      setConfirmSubmitting(true);
      await garageApi.settleStaffCash(confirmModal.staffId, confirmModal.targetIds);
      const settledAmountStr = formatVnd(confirmModal.amount);
      const staffName = confirmModal.staffName;
      setConfirmModal(null);
      setSettleModal((prev) => ({ ...prev, visible: false, settling: false }));
      Alert.alert('Thành công', `Đã quyết toán xong ${settledAmountStr} tiền mặt từ thợ ${staffName}.`);
      fetchWalletOverview();
    } catch (e: any) {
      Alert.alert('Lỗi', e?.response?.data?.message || 'Không thể quyết toán tiền mặt');
    } finally {
      setConfirmSubmitting(false);
    }
  };

  // Tải lại mỗi lần quay về tab (vd. sau luồng rút tiền) để số dư luôn mới.
  useFocusEffect(
    useCallback(() => {
      fetchWalletOverview();
      setPeriodReload((n) => n + 1);
    }, [fetchWalletOverview])
  );

  const onRefresh = () => {
    setRefreshing(true);
    fetchWalletOverview();
    setPeriodReload((n) => n + 1);
  };

  const handleWithdrawDestination = (dest: WithdrawDestination) => {
    setWithdrawSheetVisible(false);
    router.push(WITHDRAW_ROUTES[dest]);
  };

  // Tạo liên kết nạp tiền PayOS
  const handleCreateTopup = async () => {
    const amt = parseInt(topupAmount.replace(/\D/g, ''), 10);
    if (!amt || amt < 10000) {
      Alert.alert('Số tiền không hợp lệ', 'Số tiền nạp tối thiểu là 10.000đ.');
      return;
    }

    setCreatingTopup(true);
    try {
      const res = await garageWalletApi.createTopup(amt);
      setPayOSData(res);
      setTopupModalVisible(false);
      setPayOSModalVisible(true);
    } catch (e: any) {
      Alert.alert('Lỗi tạo giao dịch', e?.response?.data?.message || e?.message || 'Không thể kết nối cổng PayOS');
    } finally {
      setCreatingTopup(false);
    }
  };


  // Nạp tiền vào ví tín dụng bằng số dư ví tiền mặt
  const handleTransferCashToCredit = async () => {
    const amt = parseInt(topupAmount.replace(/\D/g, ''), 10);
    if (!amt || amt < 10000) {
      Alert.alert('Số tiền không hợp lệ', 'Số tiền nạp tối thiểu là 10.000đ.');
      return;
    }

    if (data.cashBalance < amt) {
      Alert.alert(
        'Số dư không đủ',
        `Số dư ví tiền mặt hiện tại (${formatVnd(data.cashBalance)}) không đủ để nạp ${formatVnd(amt)} vào ví tín dụng.`
      );
      return;
    }

    setTransferringCash(true);
    try {
      const overview = await garageWalletApi.transferToCredit(amt);
      setData(overview);
      setTopupModalVisible(false);
      Alert.alert(
        'Nạp tiền thành công!',
        `Đã chuyển thành công ${formatVnd(amt)} từ Ví tiền mặt sang Ví tín dụng.\n\n` +
        `• Số dư ví tiền mặt: ${formatVnd(overview.cashBalance)}\n` +
        `• Số dư ví tín dụng: ${formatVnd(overview.creditBalance)}`
      );
    } catch (e: any) {
      Alert.alert(
        'Lỗi chuyển tiền',
        e?.response?.data?.message || e?.message || 'Không thể chuyển tiền từ ví tiền mặt sang ví tín dụng'
      );
    } finally {
      setTransferringCash(false);
    }
  };

  // Kiểm tra thủ công trạng thái PayOS
  const handleManualCheckPayOS = async () => {
    if (!payOSData?.orderCode) return;
    setCheckingPayOS(true);
    try {
      const overview = await garageWalletApi.checkTopupStatus(payOSData.orderCode);
      const isPaid = overview.creditBalance > data.creditBalance;
      if (isPaid) {
        setData(overview);
        setPayOSModalVisible(false);
        setPayOSData(null);
        Alert.alert(
          'Nạp tiền thành công!',
          `Hệ thống đã ghi nhận nạp ${formatVnd(payOSData.amount)} vào ví tín dụng Gara.\nSố dư ví mới: ${formatVnd(overview.creditBalance)}.`
        );
      } else {
        Alert.alert('Chưa nhận được thanh toán', 'Hệ thống chưa ghi nhận tiền về. Nếu bạn đã chuyển khoản, vui lòng đợi 3-5 giây rồi thử lại.');
      }
    } catch (e: any) {
      Alert.alert('Thông báo', 'Đang cập nhật trạng thái từ PayOS...');
    } finally {
      setCheckingPayOS(false);
    }
  };

  // Tự động kiểm tra trạng thái thanh toán PayOS định kỳ mỗi 2.5 giây
  useEffect(() => {
    if (!payOSModalVisible || !payOSData?.orderCode) return;
    let isDone = false;
    const timer = setInterval(async () => {
      try {
        const overview = await garageWalletApi.checkTopupStatus(payOSData.orderCode);
        if (overview.creditBalance > data.creditBalance) {
          if (isDone) return;
          isDone = true;
          clearInterval(timer);
          setData(overview);
          setPayOSModalVisible(false);
          setPayOSData(null);
          Alert.alert(
            'Nạp tiền thành công!',
            `Bạn đã nạp thành công ${formatVnd(payOSData.amount)} vào ví tín dụng Gara.\nSố dư ví tín dụng mới: ${formatVnd(overview.creditBalance)}.`
          );
        }
      } catch (err) {
        console.log('Auto polling garage topup:', err);
      }
    }, 2500);

    return () => clearInterval(timer);
  }, [payOSModalVisible, payOSData, data.creditBalance]);

  // Helper tính mốc thời gian của tuần hiện tại (Thứ 2 00:00:00 -> Chủ nhật 23:59:59)
  const getWeekBounds = useCallback(() => {
    const d = new Date();
    const day = d.getDay(); // 0 là Chủ nhật, 1 là Thứ 2...
    const diffToMon = d.getDate() - day + (day === 0 ? -6 : 1);
    const monday = new Date(d);
    monday.setDate(diffToMon);
    monday.setHours(0, 0, 0, 0);

    const sunday = new Date(monday);
    sunday.setDate(monday.getDate() + 6);
    sunday.setHours(23, 59, 59, 999);
    return { start: monday.getTime(), end: sunday.getTime(), monday };
  }, []);

  const getWeekDayDate = useCallback((dayIndex: number) => {
    // dayIndex: 0 = Thứ 2, 1 = Thứ 3, ..., 6 = Chủ nhật
    const { monday } = getWeekBounds();
    const target = new Date(monday);
    target.setDate(monday.getDate() + dayIndex);
    return target;
  }, [getWeekBounds]);

  // Biểu đồ "Theo tháng" (cột theo ngày) / "Theo năm" (12 tháng) tải riêng theo kỳ đang xem.
  const periodKey =
    masterTimeFilter === 'MONTH'
      ? `M-${periodMonth.year}-${periodMonth.month}`
      : masterTimeFilter === 'YEAR'
        ? `Y-${periodYear}`
        : null;

  useEffect(() => {
    if (!periodKey) return;
    let cancelled = false;
    const request =
      masterTimeFilter === 'MONTH'
        ? garageWalletApi.getRevenueChart(periodMonth.year, periodMonth.month)
        : garageWalletApi.getRevenueChart(periodYear);
    request
      .then((res) => {
        if (cancelled) return;
        setPeriodChart({ key: periodKey, points: Array.isArray(res?.points) ? res.points : [] });
        setPeriodChartErrorKey(null);
      })
      .catch((e: any) => {
        console.log('Error fetching revenue chart:', e?.message);
        if (!cancelled) setPeriodChartErrorKey(periodKey);
      });
    return () => {
      cancelled = true;
    };
  }, [periodKey, periodReload, masterTimeFilter, periodMonth.year, periodMonth.month, periodYear]);

  const hasPeriodChart = !!periodKey && periodChart?.key === periodKey;
  const periodChartFailed = !!periodKey && !hasPeriodChart && periodChartErrorKey === periodKey;
  const periodChartLoading = !!periodKey && !hasPeriodChart && !periodChartFailed;

  // Xác định chart points theo Master Filter
  const activeChartPoints: DailyChartPoint[] =
    masterTimeFilter === 'TODAY'
      ? (data.todayChart || [])
      : masterTimeFilter === 'WEEK'
        ? data.sevenDaysChart
        : hasPeriodChart
          ? periodChart!.points
          : [];

  const activeChartTotal = activeChartPoints.reduce((acc, cur) => acc + (cur.amount || 0), 0);
  const nonZeroPoints = activeChartPoints.filter(p => (p.amount || 0) > 0);
  const averageChartAmount = nonZeroPoints.length > 0 ? Math.round(activeChartTotal / nonZeroPoints.length) : 0;
  const peakChartPoint = activeChartPoints.reduce(
    (max, cur) => ((cur.amount || 0) > (max.amount || 0) ? cur : max),
    activeChartPoints[0] || { dayLabel: '', amount: 0 }
  );

  // 1. Sắp xếp lịch sử nhận tiền theo thời gian mới nhất trước
  const sortedTxns = [...data.transactions].sort((a, b) => {
    const baseA = String(a.orderCode || '').replace(/^#(DEP|GRG|COMM|REL|CMP|INC|TOPUP|TRF|OFFSET)-/, '');
    const baseB = String(b.orderCode || '').replace(/^#(DEP|GRG|COMM|REL|CMP|INC|TOPUP|TRF|OFFSET)-/, '');
    if (baseA && baseA === baseB) {
      // Cùng một đơn cứu hộ: Thứ tự nghiệp vụ hoàn tất:
      // 1. +50k cọc (làm trước) -> 2. +PayOS (ở giữa) -> 3. -chiết khấu (làm sau cùng)
      // Hiển thị mới nhất trên đầu: -chiết khấu (trên cùng) -> +PayOS -> +50k cọc (ở dưới)
      const priority = (t: typeof a) => {
        if (t.walletType === 'CREDIT' && (t.amount || 0) < 0) return 3; // - chiết khấu
        if (t.walletType === 'CASH' && !String(t.orderCode || '').startsWith('#DEP') && !t.serviceTitle?.includes('tiền cọc')) return 2; // + tiền PayOS
        if (String(t.orderCode || '').startsWith('#DEP') || t.serviceTitle?.includes('tiền cọc')) return 1; // + 50k hoàn cọc
        return 0;
      };
      const pDiff = priority(b) - priority(a);
      if (pDiff !== 0) return pDiff;
    }

    const timeA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
    const timeB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
    if (timeB !== timeA) return timeB - timeA;

    return (b.id || 0) - (a.id || 0);
  });

  const now = new Date();
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth();
  const currentDate = now.getDate();

  // 2. Lọc danh sách giao dịch theo: Từ khóa, Loại giao dịch (Chips) và Master Time Filter (kèm điểm chạm biểu đồ)
  const filteredTxns = sortedTxns.filter(t => {
    // Bỏ qua giao dịch trừ tiền của ví tổng hệ thống
    if ((t as any).walletType === 'SYSTEM' || (t.txnType === 'COMPENSATION' && t.amount <= 0)) {
      return false;
    }

    // Lọc theo từ khóa
    if (searchText.trim()) {
      const s = searchText.toLowerCase();
      const codeStr = t.orderCode ? String(t.orderCode).toLowerCase() : '';
      const techStr = t.technicianName ? String(t.technicianName).toLowerCase() : '';
      const titleStr = t.serviceTitle ? String(t.serviceTitle).toLowerCase() : '';
      const match = codeStr.includes(s) || techStr.includes(s) || titleStr.includes(s);
      if (!match) return false;
    }

    // Lọc theo loại giao dịch (Chips)
    if (txnTypeFilter === 'INCOME') {
      if ((t.amount || 0) <= 0 || t.txnType === 'TOPUP') return false;
    } else if (txnTypeFilter === 'COMMISSION') {
      const isComm = t.txnType === 'DEDUCTION' || (t.walletType === 'CREDIT' && (t.amount || 0) < 0);
      if (!isComm) return false;
    } else if (txnTypeFilter === 'WITHDRAWAL') {
      if (t.txnType !== 'WITHDRAWAL' && t.txnType !== 'WITHDRAWAL_REFUND') return false;
    } else if (txnTypeFilter === 'TOPUP') {
      if (t.txnType !== 'TOPUP') return false;
    } else if (txnTypeFilter === 'WALLET_CASH') {
      if (t.walletType !== 'CASH') return false;
    } else if (txnTypeFilter === 'WALLET_CREDIT') {
      if (t.walletType !== 'CREDIT') return false;
    }

    // Lọc theo Master Time Filter (kèm điểm chạm biểu đồ)
    if (t.createdAt) {
      const d = new Date(t.createdAt);
      if (masterTimeFilter === 'TODAY') {
        const isSameDay =
          d.getFullYear() === currentYear &&
          d.getMonth() === currentMonth &&
          d.getDate() === currentDate;
        if (!isSameDay) return false;
        if (selectedChartIndex !== null) {
          return Math.floor(d.getHours() / 4) === selectedChartIndex;
        }
        return true;
      }
      if (masterTimeFilter === 'WEEK') {
        if (selectedChartIndex !== null) {
          // Lọc theo đúng ngày cụ thể mà chủ gara vừa chạm trên biểu đồ
          const targetDate = getWeekDayDate(selectedChartIndex);
          return (
            d.getFullYear() === targetDate.getFullYear() &&
            d.getMonth() === targetDate.getMonth() &&
            d.getDate() === targetDate.getDate()
          );
        } else {
          // Toàn bộ tuần này (Thứ 2 đến Chủ nhật)
          const { start, end } = getWeekBounds();
          const tTime = d.getTime();
          return tTime >= start && tTime <= end;
        }
      }
      if (masterTimeFilter === 'MONTH') {
        const isSameMonth =
          d.getFullYear() === periodMonth.year &&
          d.getMonth() + 1 === periodMonth.month;
        if (!isSameMonth) return false;
        if (selectedChartIndex !== null) {
          // Cột thứ i là ngày i + 1 của tháng
          return d.getDate() - 1 === selectedChartIndex;
        }
        return true;
      }
      if (masterTimeFilter === 'YEAR') {
        if (d.getFullYear() !== periodYear) return false;
        if (selectedChartIndex !== null) {
          // Cột thứ i là tháng i + 1 của năm
          return d.getMonth() === selectedChartIndex;
        }
        return true;
      }
    } else {
      // Fallback với chuỗi executedAtText
      if (masterTimeFilter === 'TODAY') {
        return (t.executedAtText || '').includes('Hôm nay');
      }
    }

    return true;
  });

  // Gom nhóm giao dịch theo Ngày để hiển thị chuyên nghiệp
  const getTxnDateKey = (t: GarageTxn) => {
    if (t.createdAt) {
      const d = new Date(t.createdAt);
      if (!isNaN(d.getTime())) {
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${y}-${m}-${day}`;
      }
    }
    if (t.executedAtText?.includes('Hôm nay')) {
      const d = new Date();
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }
    return 'Khác';
  };

  const formatGroupDateLabel = (dateKey: string) => {
    if (dateKey === 'Khác') return 'Giao dịch khác';
    const [y, m, d] = dateKey.split('-').map(Number);
    const target = new Date(y, m - 1, d);
    const dNow = new Date();
    const isToday =
      target.getFullYear() === dNow.getFullYear() &&
      target.getMonth() === dNow.getMonth() &&
      target.getDate() === dNow.getDate();

    const yesterday = new Date(dNow);
    yesterday.setDate(dNow.getDate() - 1);
    const isYesterday =
      target.getFullYear() === yesterday.getFullYear() &&
      target.getMonth() === yesterday.getMonth() &&
      target.getDate() === yesterday.getDate();

    if (isToday) return `Hôm nay · ${d}/${m}/${y}`;
    if (isYesterday) return `Hôm qua · ${d}/${m}/${y}`;

    const dows = ['Chủ nhật', 'Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6', 'Thứ 7'];
    return `${dows[target.getDay()]} · ${d}/${m}/${y}`;
  };

  interface TxnGroup {
    dateKey: string;
    dateLabel: string;
    txns: GarageTxn[];
    dayNetTotal: number;
  }

  const groupedTxns: TxnGroup[] = [];
  filteredTxns.forEach(t => {
    const key = getTxnDateKey(t);
    let g = groupedTxns.find(item => item.dateKey === key);
    if (!g) {
      g = {
        dateKey: key,
        dateLabel: formatGroupDateLabel(key),
        txns: [],
        dayNetTotal: 0,
      };
      groupedTxns.push(g);
    }
    g.txns.push(t);
    g.dayNetTotal += (t.amount || 0);
  });

  // ── Phần trình bày (chỉ đọc state ở trên, không thêm nghiệp vụ) ──
  const { width: screenWidth } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const sheetBottom = Math.max(insets.bottom, S.lg);

  const periodPhrase: Record<MasterTimeFilter, string> = {
    TODAY: 'hôm nay',
    WEEK: 'tuần này',
    MONTH: `tháng ${periodMonth.month}/${periodMonth.year}`,
    YEAR: `năm ${periodYear}`,
  };
  const averageUnit: Record<MasterTimeFilter, string> = {
    TODAY: 'khung giờ',
    WEEK: 'ngày',
    MONTH: 'ngày',
    YEAR: 'tháng',
  };
  /** Tên đầy đủ của 1 cột: "ngày 15/11", "tháng 3/2026"; hôm nay / tuần này giữ nhãn backend. */
  const pointName = (p: DailyChartPoint) =>
    masterTimeFilter === 'MONTH'
      ? `ngày ${p.dayLabel}/${periodMonth.month}`
      : masterTimeFilter === 'YEAR'
        ? `tháng ${p.dayLabel.replace(/^T/, '')}/${periodYear}`
        : p.dayLabel;

  // Chuyển kỳ: không cho đi tới tương lai, không lùi quá năm backend nhận.
  const canPrevPeriod =
    masterTimeFilter === 'MONTH'
      ? periodMonth.year > MIN_CHART_YEAR || periodMonth.month > 1
      : periodYear > MIN_CHART_YEAR;
  const canNextPeriod =
    masterTimeFilter === 'MONTH'
      ? periodMonth.year < currentYear || (periodMonth.year === currentYear && periodMonth.month < currentMonth + 1)
      : periodYear < currentYear;
  const shiftPeriod = (delta: number) => {
    setSelectedChartIndex(null);
    if (masterTimeFilter === 'MONTH') {
      setPeriodMonth((p) => {
        const idx = p.year * 12 + (p.month - 1) + delta;
        return { year: Math.floor(idx / 12), month: (idx % 12) + 1 };
      });
    } else {
      setPeriodYear((y) => y + delta);
    }
  };
  const periodTitle =
    masterTimeFilter === 'MONTH' ? `Tháng ${periodMonth.month}/${periodMonth.year}` : `Năm ${periodYear}`;
  const clearPointLabel =
    masterTimeFilter === 'TODAY'
      ? 'Xem cả ngày'
      : masterTimeFilter === 'WEEK'
        ? 'Xem cả tuần'
        : masterTimeFilter === 'MONTH'
          ? 'Xem cả tháng'
          : 'Xem cả năm';
  const selectedPoint = selectedChartIndex !== null ? activeChartPoints[selectedChartIndex] : undefined;
  const hasTxnFilter = txnTypeFilter !== 'ALL' || !!searchText.trim() || selectedChartIndex !== null;
  const resetTxnFilters = () => {
    setTxnTypeFilter('ALL');
    setSearchText('');
    setSelectedChartIndex(null);
  };

  const closeSettleModal = () =>
    setSettleModal({ visible: false, staff: null, loading: false, orders: [], selectedOrderIds: [], settling: false, expandedOrderId: null });
  const selectedOrderCount = settleModal.selectedOrderIds.length;
  const settleOrderCount = settleModal.orders.length;
  const allOrdersSelected = settleOrderCount > 0 && selectedOrderCount === settleOrderCount;

  const topupAmountValue = parseInt(topupAmount.replace(/\D/g, ''), 10) || 0;
  const cashInsufficient = data.cashBalance < topupAmountValue;
  const closeTopup = () => {
    Keyboard.dismiss();
    setTopupModalVisible(false);
  };

  const txnStatus = (status: string): { tone: Tone; label: string; icon: IconType } =>
    status === 'COMPLETED' || status === 'PAID' || status === 'TRANSFERRED'
      ? { tone: 'positive', label: 'Giao dịch thành công', icon: CheckCircle2 }
      : status === 'FAILED' || status === 'REJECTED'
        ? { tone: 'negative', label: 'Giao dịch thất bại', icon: AlertCircle }
        : { tone: 'warning', label: 'Đang xử lý', icon: RefreshCw };

  const txnCode = (t: GarageTxn, idx?: number) =>
    t.orderCode
      ? String(t.orderCode).startsWith('#')
        ? String(t.orderCode)
        : '#' + String(t.orderCode)
      : `#TXN-${t.id || (idx ?? 0) + 1}`;

  // Diễn giải 1 dòng giao dịch: giữ nguyên các nhánh phân loại cũ, chỉ đổi cách trình bày.
  const describeTxn = (t: GarageTxn, idx: number) => {
    const isCompensation = t.txnType === 'COMPENSATION';
    const isTopup = t.txnType === 'TOPUP';
    const isWithdrawal = t.txnType === 'WITHDRAWAL';
    const isRefund = t.txnType === 'WITHDRAWAL_REFUND';
    const amountVal = typeof t.amount === 'number' && !isNaN(t.amount) ? t.amount : 0;
    const isNegative = amountVal < 0 || t.txnType === 'DEDUCTION';
    const isDeduction = !isWithdrawal && !isRefund && isNegative;
    const isDepositCompensation =
      isCompensation &&
      (t.orderCode?.includes('DEP') || t.description?.includes('cọc') || t.serviceTitle?.includes('cọc'));

    const pill: { tone: Tone; label: string } | null = !isWithdrawal
      ? null
      : t.status === 'TRANSFERRED'
        ? { tone: 'positive', label: 'Đã chuyển' }
        : t.status === 'FAILED' || t.status === 'REJECTED'
          ? { tone: 'negative', label: 'Thất bại' }
          : { tone: 'warning', label: 'Đang xử lý' };

    const title = isCompensation
      ? isDepositCompensation
        ? 'Bồi thường tiền cọc khách hủy'
        : 'Bồi hoàn xăng xe'
      : t.serviceTitle ||
        (isWithdrawal
          ? 'Rút tiền về ngân hàng'
          : isRefund
            ? 'Hoàn tiền rút thất bại'
            : isTopup
              ? 'Nạp tiền ví tín dụng'
              : isDeduction
                ? 'Phí sử dụng ứng dụng'
                : 'Sửa chữa cứu hộ phương tiện');

    const note =
      t.description ||
      (isWithdrawal
        ? 'Chuyển về tài khoản ngân hàng đã liên kết'
        : isRefund
          ? 'Hoàn lại số tiền đã tạm giữ vào ví tiền mặt'
          : isCompensation
            ? 'Bồi hoàn chi phí xăng xe vào ví tiền mặt'
            : isTopup
              ? 'Nạp tiền vào ví tín dụng bằng chuyển khoản'
              : isDeduction
                ? `Trừ ${t.commissionRate ?? 15}% phí sử dụng ứng dụng từ ví tín dụng`
                : `Tổng đơn: ${formatVnd(t.totalOrderAmount || t.amount)} · Đã cộng vào ví tiền mặt`);

    const icon: IconType = isWithdrawal
      ? Landmark
      : isRefund
        ? RefreshCw
        : isTopup
          ? ArrowUpRight
          : isDeduction
            ? ShieldCheck
            : Banknote;

    const ownerAction = isTopup || isWithdrawal || isRefund;
    return {
      title,
      note,
      icon,
      pill,
      code: txnCode(t, idx),
      actor: ownerAction ? 'Bạn' : t.technicianName,
      avatarUri: !ownerAction && t.technicianAvatar ? resolveUserAvatar(t.technicianAvatar, t.technicianName) : null,
      walletLabel: t.walletType === 'CREDIT' ? 'Ví tín dụng' : 'Ví tiền mặt',
      amountText: isNegative ? `−${formatVnd(Math.abs(amountVal))}` : `+${formatVnd(amountVal)}`,
      amountColor: isNegative ? C.ink : C.positive,
    };
  };

  const txnTypeLabel = (t: GarageTxn) =>
    t.txnType === 'COMPENSATION'
      ? t.orderCode?.includes('DEP') || t.description?.includes('cọc') || t.serviceTitle?.includes('cọc')
        ? 'Bồi thường tiền cọc (khách hủy đơn)'
        : 'Bồi hoàn xăng xe (khách không có mặt)'
      : t.txnType === 'TOPUP'
        ? 'Nạp tiền ví tín dụng'
        : t.txnType === 'WITHDRAWAL'
          ? 'Rút tiền về ngân hàng'
          : t.txnType === 'WITHDRAWAL_REFUND'
            ? 'Hoàn tiền rút thất bại'
            : t.txnType === 'DEDUCTION'
              ? 'Phí sử dụng ứng dụng'
              : 'Thu phí dịch vụ cứu hộ';

  const renderStaffMeta = (s: GarageStaffDto) => [s.staffCode ? `Mã ${s.staffCode}` : null, s.phone].filter(Boolean).join(' · ');

  /* ───────────────────────── Tab 1: Ví & doanh thu ───────────────────────── */
  const renderOverview = () => (
    <ScrollView
      contentContainerStyle={styles.scrollContent}
      showsVerticalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={C.accent} colors={[C.accent]} />}
    >
      {/* Số dư: ví tiền mặt là con số to nhất màn, "Rút tiền" là nút chính duy nhất */}
      <View style={styles.card}>
        <Txt variant="meta" tone="muted">
          Số dư ví tiền mặt
        </Txt>
        {loading ? (
          <Skeleton width="62%" height={38} style={styles.figureSkeleton} />
        ) : (
          <Txt variant="figure" num accessibilityLabel={`Số dư ví tiền mặt ${formatVnd(data.cashBalance)}`}>
            {formatVnd(data.cashBalance)}
          </Txt>
        )}
        <Txt variant="meta" tone="muted">
          Tiền khách thanh toán qua ứng dụng. Rút được về ngân hàng.
        </Txt>
        <Button
          label="Rút tiền"
          icon={Landmark}
          onPress={() => setWithdrawSheetVisible(true)}
          style={styles.balanceAction}
        />

        <View style={styles.cardRule} />

        <View style={styles.creditRow}>
          <View style={styles.flex}>
            <Txt variant="meta" tone="muted">
              Ví tín dụng
            </Txt>
            {loading ? (
              <Skeleton width="50%" height={22} style={styles.lineSkeleton} />
            ) : (
              <Txt variant="heading" num>
                {formatVnd(data.creditBalance)}
              </Txt>
            )}
            <Txt variant="meta" tone="muted">
              Dùng để trừ phí sử dụng ứng dụng của các đơn cứu hộ
            </Txt>
          </View>
          <Button
            label="Nạp tiền"
            variant="secondary"
            size="md"
            fullWidth={false}
            onPress={() => setTopupModalVisible(true)}
            accessibilityLabel="Nạp tiền vào ví tín dụng"
          />
        </View>
      </View>

      {/* Việc cần làm: thợ đang giữ tiền mặt của gara */}
      {totalUnsettledCash > 0 ? (
        <Notice
          tone="warning"
          icon={Banknote}
          title={`Thợ đang giữ ${formatVnd(totalUnsettledCash)} tiền mặt`}
          action={{ label: 'Thu tiền thợ', onPress: () => setActiveMainTab('CASH_SETTLEMENT') }}
        >
          {`${unsettledStaffCount} thợ chưa nộp tiền mặt cho gara.`}
        </Notice>
      ) : null}

      {/* Hôm nay */}
      <StatStrip
        items={[
          { label: 'Thu hôm nay', value: loading ? '—' : formatVnd(data.todayIncome) },
          { label: 'Đơn hôm nay', value: loading ? '—' : String(data.todayOrdersCount ?? 0) },
          { label: 'Chờ xử lý', value: loading ? '—' : String(data.pendingOrdersCount ?? 0) },
        ]}
      />

      {/* Doanh thu theo khoảng thời gian — cũng là bộ lọc thời gian của lịch sử bên dưới */}
      <View style={styles.section}>
        <SectionHeader title="Doanh thu" />
        <SegmentedControl<MasterTimeFilter>
          options={PERIOD_OPTIONS}
          value={masterTimeFilter}
          onChange={(k) => {
            setMasterTimeFilter(k);
            setSelectedChartIndex(null);
          }}
        />

        <View style={styles.card}>
          {masterTimeFilter === 'MONTH' || masterTimeFilter === 'YEAR' ? (
            <View style={styles.periodNav}>
              <Pressable
                onPress={() => shiftPeriod(-1)}
                disabled={!canPrevPeriod}
                accessibilityRole="button"
                accessibilityLabel={masterTimeFilter === 'MONTH' ? 'Tháng trước' : 'Năm trước'}
                accessibilityState={{ disabled: !canPrevPeriod }}
                style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}
              >
                <ChevronLeft size={22} color={canPrevPeriod ? C.ink : C.iconFaint} strokeWidth={2.2} />
              </Pressable>
              <Txt variant="heading" num align="center" style={styles.flex} accessibilityRole="header">
                {periodTitle}
              </Txt>
              <Pressable
                onPress={() => shiftPeriod(1)}
                disabled={!canNextPeriod}
                accessibilityRole="button"
                accessibilityLabel={masterTimeFilter === 'MONTH' ? 'Tháng sau' : 'Năm sau'}
                accessibilityState={{ disabled: !canNextPeriod }}
                style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}
              >
                <ChevronRight size={22} color={canNextPeriod ? C.ink : C.iconFaint} strokeWidth={2.2} />
              </Pressable>
            </View>
          ) : null}
          <Txt variant="meta" tone="muted">
            Tổng thu {periodPhrase[masterTimeFilter]}
          </Txt>
          {periodChartLoading ? (
            <Skeleton width="45%" height={28} style={styles.lineSkeleton} />
          ) : (
            <Txt variant="title" num>
              {periodChartFailed ? '—' : formatVnd(activeChartTotal)}
            </Txt>
          )}
          {periodChartLoading || periodChartFailed ? null : (
            <Txt variant="meta" tone="muted" num>
              {activeChartTotal > 0 && peakChartPoint.dayLabel
                ? `Trung bình ${formatCompactVnd(averageChartAmount)}/${averageUnit[masterTimeFilter]} có thu · Cao nhất ${pointName(peakChartPoint)}: ${formatCompactVnd(peakChartPoint.amount || 0)}`
                : 'Chưa có doanh thu trong khoảng này'}
            </Txt>
          )}

          {periodChartLoading ? (
            <View style={styles.chartEmpty} accessibilityLabel="Đang tải biểu đồ doanh thu">
              <ActivityIndicator size="small" color={C.accent} />
            </View>
          ) : periodChartFailed ? (
            <View style={styles.chartError}>
              <InlineError message="Không tải được biểu đồ doanh thu." onRetry={() => setPeriodReload((n) => n + 1)} />
            </View>
          ) : activeChartPoints.length === 0 ? (
            <View style={styles.chartEmpty}>
              <Txt variant="meta" tone="muted">
                Chưa có dữ liệu doanh thu
              </Txt>
            </View>
          ) : (
            <RevenueBars
              points={activeChartPoints}
              selectedIndex={selectedChartIndex}
              onSelect={(idx) => setSelectedChartIndex(selectedChartIndex === idx ? null : idx)}
              availableWidth={screenWidth - LAYOUT.gutter * 2 - LAYOUT.cardPad * 2}
              labelOf={masterTimeFilter === 'YEAR' ? (p) => p.dayLabel.replace(/^T/, '') : undefined}
            />
          )}

          {selectedPoint ? (
            <View style={styles.readout} accessibilityLiveRegion="polite">
              <Txt variant="label" num style={styles.flex} numberOfLines={1}>
                {pointName(selectedPoint)}: {formatVnd(selectedPoint.amount || 0)}
              </Txt>
              <Pressable
                onPress={() => setSelectedChartIndex(null)}
                accessibilityRole="button"
                accessibilityLabel="Bỏ chọn mốc trên biểu đồ"
                hitSlop={8}
                style={({ pressed }) => [styles.textAction, pressed && styles.pressed]}
              >
                <Txt variant="label" tone="accent" maxFontSizeMultiplier={MAX_FONT_SCALE}>
                  Bỏ chọn
                </Txt>
              </Pressable>
            </View>
          ) : activeChartPoints.length > 0 && !periodChartLoading && !periodChartFailed ? (
            <Txt variant="meta" tone="faint">
              Chạm vào một cột để xem giao dịch của mốc đó
            </Txt>
          ) : null}
        </View>
      </View>

      {/* Lịch sử giao dịch gom theo ngày */}
      <View style={styles.section}>
        <SectionHeader
          title="Lịch sử giao dịch"
          aside={`${filteredTxns.length} giao dịch`}
          action={hasTxnFilter ? { label: 'Bỏ lọc', onPress: resetTxnFilters } : undefined}
        />

        {selectedPoint ? (
          <Notice
            tone="accent"
            title={`Đang lọc theo ${pointName(selectedPoint)}`}
            action={{ label: clearPointLabel, onPress: () => setSelectedChartIndex(null) }}
          >
            {`Doanh thu mốc này: ${formatVnd(selectedPoint.amount || 0)}`}
          </Notice>
        ) : null}

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.chipsBleed}
          contentContainerStyle={styles.chipsBar}
        >
          {TXN_FILTER_OPTIONS.map((chip) => (
            <OptionChip
              key={chip.key}
              label={chip.label}
              selected={txnTypeFilter === chip.key}
              onPress={() => setTxnTypeFilter(chip.key)}
            />
          ))}
        </ScrollView>

        <View style={styles.searchBox}>
          <Search size={18} color={C.iconFaint} strokeWidth={2.2} />
          <TextInput
            placeholder="Tìm mã đơn, thợ cứu hộ, dịch vụ…"
            placeholderTextColor={C.faint}
            value={searchText}
            onChangeText={setSearchText}
            style={styles.searchInput}
            returnKeyType="search"
            accessibilityLabel="Tìm giao dịch"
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

        {loading ? (
          <View style={styles.listCard}>
            {[0, 1, 2].map((i) => (
              <View key={i} style={[styles.txnRow, i > 0 && styles.rowDivider]}>
                <Skeleton width={36} height={36} radius={18} />
                <View style={[styles.flex, styles.skeletonLines]}>
                  <Skeleton width="70%" height={16} />
                  <Skeleton width="45%" height={13} />
                </View>
                <Skeleton width={72} height={16} />
              </View>
            ))}
          </View>
        ) : filteredTxns.length === 0 ? (
          <View style={styles.listCard}>
            {data.transactions.length === 0 ? (
              <EmptyState
                icon={Receipt}
                title="Chưa có giao dịch"
                body="Tiền từ đơn cứu hộ, nạp ví và rút tiền sẽ hiện ở đây."
              />
            ) : (
              <EmptyState
                icon={Search}
                title="Không có giao dịch khớp bộ lọc"
                body={
                  selectedChartIndex !== null
                    ? `Thử chọn mốc khác hoặc bấm "${clearPointLabel}".`
                    : 'Thử đổi khoảng thời gian hoặc loại giao dịch.'
                }
              >
                {hasTxnFilter ? <Button label="Bỏ lọc" variant="secondary" onPress={resetTxnFilters} /> : null}
              </EmptyState>
            )}
          </View>
        ) : (
          groupedTxns.map((group) => (
            <View key={group.dateKey} style={styles.dateGroup}>
              <View style={styles.dateGroupHeader}>
                <Txt variant="label" tone="muted" style={styles.flex} numberOfLines={1}>
                  {group.dateLabel}
                </Txt>
                <Txt variant="meta" tone="muted" num>
                  {group.dayNetTotal >= 0
                    ? `+${formatVnd(group.dayNetTotal)}`
                    : `−${formatVnd(Math.abs(group.dayNetTotal))}`}
                </Txt>
              </View>

              <View style={styles.listCard}>
                {group.txns.map((t, idx) => {
                  const d = describeTxn(t, idx);
                  const RowIcon = d.icon;
                  return (
                    <Pressable
                      key={`${t.id ?? 'txn'}-${idx}`}
                      onPress={() => setSelectedTxn(t)}
                      accessibilityRole="button"
                      accessibilityLabel={`${d.title}, ${d.amountText}, ${t.executedAtText}`}
                      accessibilityHint="Mở chi tiết giao dịch"
                      style={({ pressed }) => [styles.txnRow, idx > 0 && styles.rowDivider, pressed && styles.pressed]}
                    >
                      <View style={styles.txnMedia}>
                        {d.avatarUri ? (
                          <Image source={{ uri: d.avatarUri }} style={styles.txnAvatar} />
                        ) : (
                          <RowIcon size={20} color={C.muted} strokeWidth={2} />
                        )}
                      </View>

                      <View style={styles.txnBody}>
                        <Txt variant="body" numberOfLines={1} style={styles.semibold}>
                          {d.title}
                        </Txt>
                        <Txt variant="meta" tone="muted" numberOfLines={2}>
                          {d.note}
                        </Txt>
                        <Txt variant="meta" tone="faint" num numberOfLines={1}>
                          {d.code} · {d.actor} · {t.executedAtText}
                        </Txt>
                      </View>

                      <View style={styles.txnRight}>
                        <Txt variant="body" num style={[styles.semibold, { color: d.amountColor }]}>
                          {d.amountText}
                        </Txt>
                        {d.pill ? (
                          <View style={styles.pillEnd}>
                            <StatusPill tone={d.pill.tone} label={d.pill.label} />
                          </View>
                        ) : (
                          <Txt variant="meta" tone="faint" numberOfLines={1}>
                            {d.walletLabel}
                          </Txt>
                        )}
                      </View>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          ))
        )}
      </View>
    </ScrollView>
  );

  /* ───────────────────────── Tab 2: Thu tiền mặt từ thợ ───────────────────────── */
  const renderCashSettlement = () => (
    <ScrollView
      contentContainerStyle={styles.scrollContent}
      showsVerticalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={C.accent} colors={[C.accent]} />}
    >
      <View style={styles.card}>
        <Txt variant="meta" tone="muted">
          Tiền mặt thợ đang giữ
        </Txt>
        {loading ? (
          <Skeleton width="55%" height={38} style={styles.figureSkeleton} />
        ) : (
          <Txt variant="figure" num>
            {formatVnd(totalUnsettledCash)}
          </Txt>
        )}
        <Txt variant="meta" tone="muted">
          {totalUnsettledCash > 0
            ? `${unsettledStaffCount} thợ chưa nộp. Bấm "Thu tiền" khi bạn đã nhận tiền từ thợ.`
            : 'Tất cả thợ đã nộp đủ tiền mặt cho gara.'}
        </Txt>
      </View>

      {staffList.length > 0 && (
        <View style={styles.searchBox}>
          <Search size={18} color={C.iconFaint} strokeWidth={2.2} />
          <TextInput
            placeholder="Tìm thợ theo tên, số điện thoại, mã thợ…"
            placeholderTextColor={C.faint}
            value={staffSearchQuery}
            onChangeText={setStaffSearchQuery}
            style={styles.searchInput}
            returnKeyType="search"
            accessibilityLabel="Tìm thợ cứu hộ"
          />
          {!!staffSearchQuery && (
            <Pressable
              onPress={() => setStaffSearchQuery('')}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel="Xóa từ khóa tìm kiếm"
            >
              <X size={18} color={C.muted} strokeWidth={2.2} />
            </Pressable>
          )}
        </View>
      )}

      <View style={styles.section}>
        <SectionHeader title="Chưa nộp tiền" aside={`${filteredUnsettledStaffList.length} thợ`} />

        {loading ? (
          <View style={styles.listCard}>
            {[0, 1].map((i) => (
              <View key={i} style={[styles.staffRow, i > 0 && styles.rowDivider]}>
                <Skeleton width={44} height={44} radius={22} />
                <View style={[styles.flex, styles.skeletonLines]}>
                  <Skeleton width="60%" height={16} />
                  <Skeleton width="40%" height={13} />
                </View>
              </View>
            ))}
          </View>
        ) : filteredUnsettledStaffList.length === 0 ? (
          <View style={styles.listCard}>
            {staffSearchQuery.trim() ? (
              <EmptyState
                icon={Search}
                title="Không tìm thấy thợ"
                body={`Không có thợ nào khớp với "${staffSearchQuery.trim()}".`}
              >
                <Button label="Xóa tìm kiếm" variant="secondary" onPress={() => setStaffSearchQuery('')} />
              </EmptyState>
            ) : (
              <EmptyState
                icon={CheckCircle2}
                title="Không có tiền mặt cần thu"
                body="Tất cả thợ đã nộp đủ tiền mặt cho gara."
              />
            )}
          </View>
        ) : (
          <View style={styles.listCard}>
            {filteredUnsettledStaffList.map((s: GarageStaffDto, i: number) => {
              const photo = s.avatarUrl && s.avatarUrl.trim() ? resolveFileUrl(s.avatarUrl) : null;
              return (
                <View key={s.id} style={[styles.staffRow, i > 0 && styles.rowDivider]}>
                  <StaffAvatar uri={photo} size={44} />
                  <View style={styles.flex}>
                    <Txt variant="body" numberOfLines={1} style={styles.semibold}>
                      {s.fullName || s.name || 'Thợ cứu hộ'}
                    </Txt>
                    {renderStaffMeta(s) ? (
                      <Txt variant="meta" tone="muted" num numberOfLines={1}>
                        {renderStaffMeta(s)}
                      </Txt>
                    ) : null}
                    <Txt variant="meta" tone="warning" num>
                      {s.unsettledCashOrdersCount ?? 0} đơn chưa nộp
                    </Txt>
                  </View>
                  <View style={styles.staffRight}>
                    <Txt variant="body" num style={styles.semibold}>
                      {formatVnd(s.unsettledCash ?? 0)}
                    </Txt>
                    <Button
                      label="Thu tiền"
                      variant="secondary"
                      size="md"
                      fullWidth={false}
                      onPress={() => openSettleCashModal(s)}
                      accessibilityLabel={`Thu tiền mặt từ ${s.fullName || s.name || 'thợ cứu hộ'}`}
                    />
                  </View>
                </View>
              );
            })}
          </View>
        )}
      </View>

      {filteredSettledStaffList.length > 0 && (
        <View style={styles.section}>
          <SectionHeader title="Đã nộp đủ" aside={`${filteredSettledStaffList.length} thợ`} />
          <View style={styles.listCard}>
            {filteredSettledStaffList.map((s: GarageStaffDto, i: number) => {
              const photo = s.avatarUrl && s.avatarUrl.trim() ? resolveFileUrl(s.avatarUrl) : null;
              return (
                <View key={s.id} style={[styles.staffRow, i > 0 && styles.rowDivider]}>
                  <StaffAvatar uri={photo} size={36} />
                  <View style={styles.flex}>
                    <Txt variant="body" numberOfLines={1}>
                      {s.fullName || s.name || 'Thợ cứu hộ'}
                    </Txt>
                    {renderStaffMeta(s) ? (
                      <Txt variant="meta" tone="muted" num numberOfLines={1}>
                        {renderStaffMeta(s)}
                      </Txt>
                    ) : null}
                  </View>
                  <Txt variant="meta" tone="muted" num>
                    0đ
                  </Txt>
                </View>
              );
            })}
          </View>
        </View>
      )}
    </ScrollView>
  );

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      <StatusBar barStyle="dark-content" />

      {/* Đầu màn: tên màn (khớp nhãn tab) + làm mới + 2 tab */}
      <View style={styles.top}>
        <View style={styles.titleRow}>
          <Txt variant="title" accessibilityRole="header" style={styles.flex}>
            Ví tiền
          </Txt>
          <Pressable
            onPress={onRefresh}
            disabled={refreshing}
            accessibilityRole="button"
            accessibilityLabel="Làm mới số dư"
            accessibilityState={{ busy: refreshing }}
            style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}
          >
            {refreshing ? (
              <ActivityIndicator size="small" color={C.accent} />
            ) : (
              <RefreshCw size={22} color={C.ink} strokeWidth={2} />
            )}
          </Pressable>
        </View>

        <SegmentedControl<'OVERVIEW' | 'CASH_SETTLEMENT'>
          value={activeMainTab}
          onChange={setActiveMainTab}
          options={[
            { key: 'OVERVIEW', label: 'Ví & doanh thu' },
            {
              key: 'CASH_SETTLEMENT',
              label: unsettledStaffCount > 0 ? 'Thu tiền thợ ·' : 'Thu tiền thợ',
              count: unsettledStaffCount > 0 ? unsettledStaffCount : undefined,
            },
          ]}
        />
      </View>

      {activeMainTab === 'OVERVIEW' ? renderOverview() : renderCashSettlement()}

      {/* ── THU TIỀN MẶT TỪ THỢ (sheet) & HỘP XÁC NHẬN ── */}
      <Modal
        visible={settleModal.visible || !!confirmModal}
        transparent
        animationType="fade"
        onRequestClose={() => {
          if (confirmModal) {
            if (!confirmSubmitting) setConfirmModal(null);
          } else if (!settleModal.settling) {
            closeSettleModal();
          }
        }}
      >
        <View style={[styles.overlay, confirmModal ? styles.overlayCenter : styles.overlayBottom]}>
          {confirmModal ? (
            <View style={styles.dialog} accessibilityViewIsModal>
              <Banknote size={28} color={C.accent} strokeWidth={2.2} />
              <Txt variant="title" accessibilityRole="header">
                Xác nhận đã nhận tiền mặt
              </Txt>
              <Txt variant="body" tone="muted">
                Chỉ xác nhận khi bạn đã nhận đủ số tiền này từ thợ.
              </Txt>

              <View style={styles.well}>
                <View style={styles.confirmPerson}>
                  <StaffAvatar uri={confirmModal.staffAvatar?.trim() ? resolveFileUrl(confirmModal.staffAvatar) : null} size={36} />
                  <View style={styles.flex}>
                    <Txt variant="body" numberOfLines={1} style={styles.semibold}>
                      {confirmModal.staffName}
                    </Txt>
                    {confirmModal.staffPhone ? (
                      <Txt variant="meta" tone="muted" num>
                        {confirmModal.staffPhone}
                      </Txt>
                    ) : null}
                  </View>
                </View>
                <View style={styles.wellRule} />
                <KeyValueRow
                  label="Số đơn"
                  value={confirmModal.isAll ? `Toàn bộ (${confirmModal.count} đơn)` : `${confirmModal.count} đơn đã chọn`}
                  num
                />
                <View style={styles.totalRow}>
                  <Txt variant="body" tone="muted">
                    Tổng tiền nhận
                  </Txt>
                  <Txt variant="title" num>
                    {formatVnd(confirmModal.amount ?? 0)}
                  </Txt>
                </View>
              </View>

              <View style={styles.dialogActions}>
                <Button
                  label="Xác nhận đã thu"
                  icon={CheckCircle2}
                  onPress={handleExecuteSettle}
                  busy={confirmSubmitting}
                  busyLabel="Đang xác nhận…"
                />
                <Button
                  label="Kiểm tra lại"
                  variant="secondary"
                  onPress={() => setConfirmModal(null)}
                  disabled={confirmSubmitting}
                />
              </View>
            </View>
          ) : (
            <View style={[styles.sheet, styles.sheetTall, { paddingBottom: sheetBottom }]} accessibilityViewIsModal>
              <View style={styles.sheetHeader}>
                <StaffAvatar
                  uri={settleModal.staff?.avatarUrl?.trim() ? resolveFileUrl(settleModal.staff.avatarUrl) : null}
                  size={44}
                />
                <View style={styles.flex}>
                  <Txt variant="title" accessibilityRole="header">
                    Thu tiền mặt
                  </Txt>
                  <Txt variant="meta" tone="muted" numberOfLines={1}>
                    {settleModal.staff?.fullName || settleModal.staff?.name}
                    {settleModal.staff?.staffCode ? ` · ${settleModal.staff.staffCode}` : ''}
                  </Txt>
                  {settleModal.staff?.phone ? (
                    <View style={styles.inlineIconRow}>
                      <Phone size={14} color={C.muted} strokeWidth={2} />
                      <Txt variant="meta" tone="muted" num>
                        {settleModal.staff.phone}
                      </Txt>
                    </View>
                  ) : null}
                </View>
                <CloseButton onPress={closeSettleModal} disabled={settleModal.settling} />
              </View>

              <View style={styles.well}>
                <KeyValueRow label="Thợ đang giữ" value={formatVnd(settleModal.staff?.unsettledCash ?? 0)} num strong />
                <KeyValueRow label="Đang chọn thu" value={formatVnd(selectedTotalAmount)} num strong valueTone="accent" />
              </View>

              {settleModal.loading ? (
                <View style={styles.sheetLoading}>
                  <ActivityIndicator size="small" color={C.accent} />
                  <Txt variant="meta" tone="muted">
                    Đang tải danh sách đơn…
                  </Txt>
                </View>
              ) : settleOrderCount === 0 ? (
                <EmptyState icon={CheckCircle2} title="Không có đơn tiền mặt chưa nộp" />
              ) : (
                <>
                  <Pressable
                    onPress={toggleSelectAllOrders}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: allOrdersSelected }}
                    style={({ pressed }) => [styles.selectAllRow, pressed && styles.pressed]}
                  >
                    {allOrdersSelected ? (
                      <CheckSquare size={22} color={C.accent} strokeWidth={2} />
                    ) : (
                      <Square size={22} color={C.muted} strokeWidth={2} />
                    )}
                    <Txt variant="label" style={styles.flex}>
                      {allOrdersSelected ? 'Bỏ chọn tất cả' : 'Chọn tất cả'}
                    </Txt>
                    <Txt variant="meta" tone="muted" num>
                      Đã chọn {selectedOrderCount}/{settleOrderCount}
                    </Txt>
                  </Pressable>

                  <ScrollView style={styles.sheetList} showsVerticalScrollIndicator={false}>
                    {settleModal.orders.map((ord: any, i: number) => {
                      const isSelected = settleModal.selectedOrderIds.includes(ord.id);
                      const orderFee = ord.totalAmount || ord.rescueFee || 0;
                      return (
                        <Pressable
                          key={ord.id}
                          onPress={() => toggleSelectOrder(ord.id)}
                          accessibilityRole="checkbox"
                          accessibilityState={{ checked: isSelected }}
                          accessibilityLabel={`Đơn ${ord.code || ord.id}, ${formatVnd(orderFee)}`}
                          style={({ pressed }) => [
                            styles.orderRow,
                            i > 0 && styles.rowDivider,
                            isSelected && styles.orderRowOn,
                            pressed && !isSelected && styles.pressed,
                          ]}
                        >
                          {isSelected ? (
                            <CheckSquare size={22} color={C.accent} strokeWidth={2} />
                          ) : (
                            <Square size={22} color={C.muted} strokeWidth={2} />
                          )}
                          <View style={styles.flex}>
                            <Txt variant="label" num numberOfLines={1}>
                              {ord.code || `#${ord.id}`}
                              {ord.vehicleType ? ` · ${ord.vehicleType === 'CAR' ? 'Ô tô' : 'Xe máy'}` : ''}
                            </Txt>
                            {ord.completedAt ? (
                              <Txt variant="meta" tone="muted" num numberOfLines={1}>
                                {formatOrderDateTime(ord.completedAt)}
                              </Txt>
                            ) : null}
                          </View>
                          <View style={styles.orderRight}>
                            <Txt variant="body" num style={styles.semibold}>
                              {formatVnd(orderFee)}
                            </Txt>
                            <Pressable
                              onPress={() => handleViewOrderDetail(ord.id)}
                              accessibilityRole="link"
                              accessibilityLabel={`Xem chi tiết đơn ${ord.code || ord.id}`}
                              hitSlop={10}
                              style={styles.detailLink}
                            >
                              <Txt variant="label" tone="accent" maxFontSizeMultiplier={MAX_FONT_SCALE}>
                                Chi tiết
                              </Txt>
                              <ChevronRight size={16} color={C.accent} strokeWidth={2.2} />
                            </Pressable>
                          </View>
                        </Pressable>
                      );
                    })}
                  </ScrollView>

                  <View style={styles.sheetFooter}>
                    <Button
                      label={
                        selectedOrderCount === 0
                          ? 'Chọn đơn cần thu tiền'
                          : allOrdersSelected
                            ? `Thu toàn bộ ${settleOrderCount} đơn · ${formatVnd(selectedTotalAmount)}`
                            : `Thu ${selectedOrderCount} đơn · ${formatVnd(selectedTotalAmount)}`
                      }
                      icon={selectedOrderCount > 0 ? CheckCircle2 : undefined}
                      disabled={selectedOrderCount === 0}
                      onPress={() => handleOpenConfirm(false)}
                    />
                    {selectedOrderCount < settleOrderCount && (
                      <Button
                        label={`Thu toàn bộ ${settleOrderCount} đơn · ${formatVnd(settleModal.staff?.unsettledCash ?? 0)}`}
                        variant="ghost"
                        onPress={() => handleOpenConfirm(true)}
                      />
                    )}
                  </View>
                </>
              )}
            </View>
          )}
        </View>
      </Modal>

      <WithdrawDestinationSheet
        visible={withdrawSheetVisible}
        onClose={() => setWithdrawSheetVisible(false)}
        onSelect={handleWithdrawDestination}
      />

      {/* ── NẠP TIỀN VÀO VÍ TÍN DỤNG (sheet) ── */}
      <Modal visible={topupModalVisible} transparent animationType="fade" onRequestClose={closeTopup}>
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          style={[styles.overlay, styles.overlayBottom]}
        >
          <TouchableWithoutFeedback onPress={handleBackdropPressTopup} accessible={false}>
            <View style={StyleSheet.absoluteFill} />
          </TouchableWithoutFeedback>

          <View style={[styles.sheet, styles.sheetTall, { paddingBottom: sheetBottom }]} accessibilityViewIsModal>
            <View style={styles.sheetHeader}>
              <View style={styles.flex}>
                <Txt variant="title" accessibilityRole="header">
                  Nạp tiền ví tín dụng
                </Txt>
                <Txt variant="meta" tone="muted" num>
                  Số dư hiện tại: {formatVnd(data.creditBalance)}
                </Txt>
              </View>
              <CloseButton onPress={closeTopup} />
            </View>

            <ScrollView
              style={styles.sheetScroll}
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode="on-drag"
              showsVerticalScrollIndicator={false}
              bounces={false}
            >
              <Pressable onPress={Keyboard.dismiss} accessible={false} style={styles.sheetBody}>
                <View style={styles.fieldGroup}>
                  <Txt variant="label">Cách nạp</Txt>
                  <SelectableCard
                    selected={topupMethod === 'PAYOS'}
                    onPress={() => {
                      Keyboard.dismiss();
                      setTopupMethod('PAYOS');
                    }}
                    accessibilityLabel="Chuyển khoản (QR)"
                  >
                    <View style={styles.methodRow}>
                      <Radio selected={topupMethod === 'PAYOS'} />
                      <View style={styles.flex}>
                        <Txt variant="label">Chuyển khoản (QR)</Txt>
                        <Txt variant="meta" tone="muted">
                          Quét mã bằng ứng dụng ngân hàng
                        </Txt>
                      </View>
                      <QrCode size={20} color={C.muted} strokeWidth={2} />
                    </View>
                  </SelectableCard>
                  <SelectableCard
                    selected={topupMethod === 'CASH_WALLET'}
                    onPress={() => {
                      Keyboard.dismiss();
                      setTopupMethod('CASH_WALLET');
                    }}
                    accessibilityLabel={`Từ ví tiền mặt, số dư ${formatVnd(data.cashBalance)}`}
                  >
                    <View style={styles.methodRow}>
                      <Radio selected={topupMethod === 'CASH_WALLET'} />
                      <View style={styles.flex}>
                        <Txt variant="label">Từ ví tiền mặt</Txt>
                        <Txt variant="meta" tone="muted" num>
                          Số dư {formatVnd(data.cashBalance)}
                        </Txt>
                      </View>
                      <Wallet size={20} color={C.muted} strokeWidth={2} />
                    </View>
                  </SelectableCard>
                </View>

                <View style={styles.fieldGroup}>
                  <Txt variant="label">Số tiền nạp</Txt>
                  <View style={styles.amountField}>
                    <TextInput
                      style={styles.amountInput}
                      keyboardType="numeric"
                      placeholder="200.000"
                      placeholderTextColor={C.faint}
                      value={topupAmount}
                      accessibilityLabel="Số tiền nạp"
                      onChangeText={(val) => {
                        const clean = val.replace(/\D/g, '');
                        setTopupAmount(clean ? parseInt(clean, 10).toLocaleString('vi-VN') : '');
                      }}
                    />
                    {topupAmount ? (
                      <Pressable
                        onPress={() => setTopupAmount('')}
                        hitSlop={10}
                        accessibilityRole="button"
                        accessibilityLabel="Xóa số tiền"
                      >
                        <X size={18} color={C.muted} strokeWidth={2.2} />
                      </Pressable>
                    ) : null}
                    <Txt variant="heading" tone="muted">
                      đ
                    </Txt>
                  </View>
                  <Txt variant="meta" tone="muted">
                    Tối thiểu 10.000đ
                  </Txt>
                  <View style={styles.presetWrap}>
                    {TOPUP_PRESETS.map((preset) => (
                      <OptionChip
                        key={preset}
                        label={formatCompactVnd(preset)}
                        selected={topupAmountValue === preset}
                        onPress={() => {
                          Keyboard.dismiss();
                          setTopupAmount(preset.toLocaleString('vi-VN'));
                        }}
                      />
                    ))}
                  </View>
                </View>

                {topupMethod === 'CASH_WALLET' ? (
                  cashInsufficient ? (
                    <Notice tone="negative" icon={AlertCircle} title="Ví tiền mặt không đủ">
                      {`Số dư ${formatVnd(data.cashBalance)} chưa đủ để nạp ${formatVnd(topupAmountValue)}. Giảm số tiền hoặc chọn chuyển khoản (QR).`}
                    </Notice>
                  ) : (
                    <Notice tone="positive" icon={CheckCircle2}>
                      {`Trừ ${formatVnd(topupAmountValue)} từ ví tiền mặt và cộng ngay vào ví tín dụng.`}
                    </Notice>
                  )
                ) : (
                  <Notice tone="neutral" icon={ShieldCheck}>
                    Tiền nạp được cộng vào ví tín dụng để trừ phí sử dụng ứng dụng của các đơn cứu hộ.
                  </Notice>
                )}
              </Pressable>
            </ScrollView>

            <View style={styles.sheetFooter}>
              {topupMethod === 'PAYOS' ? (
                <Button
                  label="Tạo mã chuyển khoản"
                  icon={QrCode}
                  busy={creatingTopup}
                  busyLabel="Đang tạo mã…"
                  onPress={() => {
                    Keyboard.dismiss();
                    handleCreateTopup();
                  }}
                />
              ) : (
                <Button
                  label="Chuyển từ ví tiền mặt"
                  icon={Banknote}
                  busy={transferringCash}
                  busyLabel="Đang chuyển…"
                  disabled={cashInsufficient}
                  onPress={() => {
                    Keyboard.dismiss();
                    handleTransferCashToCredit();
                  }}
                />
              )}
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* ── CHUYỂN KHOẢN (QR) ĐỂ NẠP VÍ TÍN DỤNG (sheet) ── */}
      <Modal
        visible={payOSModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setPayOSModalVisible(false)}
      >
        <View style={[styles.overlay, styles.overlayBottom]}>
          <View style={[styles.sheet, styles.sheetFull, { paddingBottom: sheetBottom }]} accessibilityViewIsModal>
            <View style={styles.sheetHeader}>
              <View style={styles.flex}>
                <Txt variant="title" accessibilityRole="header">
                  Chuyển khoản (QR)
                </Txt>
                <Txt variant="meta" tone="muted">
                  Ví tín dụng tự cộng tiền khi nhận được chuyển khoản
                </Txt>
              </View>
              <CloseButton onPress={() => setPayOSModalVisible(false)} />
            </View>

            <ScrollView style={styles.sheetScroll} showsVerticalScrollIndicator={false} contentContainerStyle={styles.sheetBody}>
              <View style={styles.payAmount}>
                <Txt variant="meta" tone="muted">
                  Số tiền cần chuyển
                </Txt>
                <Txt variant="figure" num>
                  {formatVnd(payOSData?.amount || 0)}
                </Txt>
              </View>

              {payOSData && (
                <View style={styles.qrFrame}>
                  <Image
                    source={{
                      uri: payOSData.bin && payOSData.accountNumber
                        ? `https://img.vietqr.io/image/${payOSData.bin}-${payOSData.accountNumber}-compact2.png?amount=${payOSData.amount}&addInfo=${encodeURIComponent(payOSData.description)}&accountName=${encodeURIComponent(payOSData.accountName || '')}`
                        : `https://api.qrserver.com/v1/create-qr-code/?size=250x250&data=${encodeURIComponent(payOSData.checkoutUrl)}`,
                    }}
                    style={styles.qrImage}
                    resizeMode="contain"
                    accessibilityLabel="Mã QR chuyển khoản"
                  />
                  <View style={styles.liveRow} accessibilityLiveRegion="polite">
                    <ActivityIndicator size="small" color={C.accent} />
                    <Txt variant="meta" tone="muted" style={styles.flex}>
                      Đang chờ thanh toán. Mở ứng dụng ngân hàng và quét mã này.
                    </Txt>
                  </View>
                </View>
              )}

              {payOSData && (
                <View style={styles.well}>
                  {payOSData.accountName ? <KeyValueRow label="Người nhận" value={payOSData.accountName} strong /> : null}
                  {payOSData.accountNumber ? (
                    <CopyRow
                      label="Số tài khoản"
                      value={payOSData.accountNumber}
                      copied={copiedField === 'acc'}
                      onCopy={() => copyToClipboard(payOSData.accountNumber!, 'acc')}
                    />
                  ) : null}
                  <KeyValueRow label="Số tiền" value={formatVnd(payOSData.amount)} num strong />
                  <CopyRow
                    label="Nội dung"
                    value={payOSData.description}
                    copied={copiedField === 'desc'}
                    onCopy={() => copyToClipboard(payOSData.description, 'desc')}
                  />
                </View>
              )}

              {payOSData && (
                <Notice tone="warning" icon={AlertCircle} title="Giữ đúng nội dung chuyển khoản">
                  Hệ thống dựa vào nội dung này để tự cộng tiền vào ví, không cần gửi biên lai.
                </Notice>
              )}

              <View style={styles.payLinks}>
                {payOSData?.accountNumber && payOSData?.description ? (
                  <Button
                    label={copiedField === 'all' ? 'Đã sao chép thông tin' : 'Sao chép thông tin chuyển khoản'}
                    icon={copiedField === 'all' ? Check : Copy}
                    variant="secondary"
                    size="md"
                    onPress={async () => {
                      try {
                        await Clipboard.setStringAsync(
                          `STK: ${payOSData.accountNumber}\nChủ TK: ${payOSData.accountName || ''}\nSố tiền: ${payOSData.amount}\nNội dung: ${payOSData.description}`
                        );
                        copyToClipboard(payOSData.accountNumber || '', 'all');
                      } catch { }
                    }}
                  />
                ) : null}
                {payOSData?.checkoutUrl ? (
                  <Button
                    label="Mở trang thanh toán trên trình duyệt"
                    icon={ExternalLink}
                    variant="ghost"
                    size="md"
                    onPress={() => Linking.openURL(payOSData.checkoutUrl)}
                  />
                ) : null}
              </View>
            </ScrollView>

            <View style={styles.sheetFooter}>
              <Button
                label="Tôi đã chuyển, kiểm tra ngay"
                icon={RefreshCw}
                busy={checkingPayOS}
                busyLabel="Đang kiểm tra…"
                onPress={handleManualCheckPayOS}
              />
            </View>
          </View>
        </View>
      </Modal>

      {/* ── CHI TIẾT GIAO DỊCH (sheet) ── */}
      <Modal visible={!!selectedTxn} transparent animationType="fade" onRequestClose={() => setSelectedTxn(null)}>
        <View style={[styles.overlay, styles.overlayBottom]}>
          <TouchableWithoutFeedback onPress={() => setSelectedTxn(null)} accessible={false}>
            <View style={StyleSheet.absoluteFill} />
          </TouchableWithoutFeedback>

          <View style={[styles.sheet, styles.sheetTall, { paddingBottom: sheetBottom }]} accessibilityViewIsModal>
            <View style={styles.sheetHeader}>
              <Txt variant="title" accessibilityRole="header" style={styles.flex}>
                Chi tiết giao dịch
              </Txt>
              <CloseButton onPress={() => setSelectedTxn(null)} />
            </View>

            {selectedTxn && (
              <ScrollView style={styles.sheetScroll} showsVerticalScrollIndicator={false} contentContainerStyle={styles.sheetBody}>
                <View style={styles.detailHero}>
                  <Txt
                    variant="figure"
                    num
                    style={{ color: (selectedTxn.amount ?? 0) >= 0 ? C.positive : C.ink }}
                  >
                    {(selectedTxn.amount ?? 0) >= 0
                      ? `+${formatVnd(selectedTxn.amount)}`
                      : `−${formatVnd(Math.abs(selectedTxn.amount))}`}
                  </Txt>
                  {(() => {
                    const st = txnStatus(selectedTxn.status);
                    return (
                      <View style={styles.pillCenter}>
                        <StatusPill tone={st.tone} label={st.label} icon={st.icon} />
                      </View>
                    );
                  })()}
                </View>

                <View style={styles.well}>
                  <CopyRow
                    label="Mã giao dịch"
                    value={txnCode(selectedTxn)}
                    copied={copiedField === 'detailTxnCode'}
                    onCopy={() => copyToClipboard(selectedTxn.orderCode || String(selectedTxn.id || ''), 'detailTxnCode')}
                  />
                  <KeyValueRow label="Loại" value={txnTypeLabel(selectedTxn)} />
                  <KeyValueRow label="Ví" value={selectedTxn.walletType === 'CREDIT' ? 'Ví tín dụng' : 'Ví tiền mặt'} />
                  <KeyValueRow label="Thời gian" value={selectedTxn.executedAtText || 'Hôm nay'} num />
                  <KeyValueRow label="Bên thực hiện" value={selectedTxn.technicianName || 'Hệ thống SRAS'} />
                  {selectedTxn.serviceTitle ? <KeyValueRow label="Dịch vụ" value={selectedTxn.serviceTitle} /> : null}
                  {selectedTxn.totalOrderAmount && selectedTxn.totalOrderAmount > 0 && selectedTxn.commissionAmount ? (
                    <>
                      <View style={styles.wellRule} />
                      <KeyValueRow label="Tổng giá trị đơn" value={formatVnd(selectedTxn.totalOrderAmount)} num />
                      <KeyValueRow
                        label={`Phí sử dụng ứng dụng (${selectedTxn.commissionRate ?? 15}%)`}
                        value={`−${formatVnd(selectedTxn.commissionAmount)}`}
                        num
                      />
                    </>
                  ) : null}
                </View>

                <View style={styles.fieldGroup}>
                  <Txt variant="label" tone="muted">
                    Nội dung
                  </Txt>
                  <Txt variant="body">
                    {selectedTxn.description || selectedTxn.serviceTitle || 'Không có ghi chú thêm.'}
                  </Txt>
                </View>
              </ScrollView>
            )}

            <View style={styles.sheetFooter}>
              <Button label="Đóng" variant="secondary" onPress={() => setSelectedTxn(null)} />
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

/* ───────────────────────── Khối trình bày dùng trong màn ───────────────────────── */

/** Biểu đồ cột doanh thu: 1 sắc cam trên dữ liệu, trục tiền tròn số, chạm cột để lọc lịch sử. */
function RevenueBars({
  points,
  selectedIndex,
  onSelect,
  availableWidth,
  labelOf,
}: {
  points: DailyChartPoint[];
  selectedIndex: number | null;
  onSelect: (idx: number) => void;
  availableWidth: number;
  /** Nhãn trục ngang (mặc định dayLabel của backend). */
  labelOf?: (p: DailyChartPoint) => string;
}) {
  const scrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const n = points.length;
  const axisW = 36;
  const topPad = 24;
  const plotH = 132;
  const labelH = 28;
  const height = topPad + plotH + labelH;
  const fitW = Math.max(availableWidth - axisW, 120);
  // Tối đa 12 cột (12 tháng) vừa khung; nhiều hơn (31 ngày) thì cột 34pt và cuộn ngang.
  const scrollable = fitW / n < 22;
  const slot = scrollable ? 34 : fitW / n;
  const plotW = slot * n;
  // Mở biểu đồ cuộn ở cột hôm nay (tháng hiện tại) để thấy ngay số mới nhất.
  const todayIdx = points.findIndex((p) => p.isToday);
  const initialX = todayIdx >= 0 ? Math.max(0, (todayIdx + 1) * slot - fitW + slot) : 0;
  const axisMax = niceAxisMax(Math.max(...points.map((p) => p.amount || 0), 0));
  const baseY = topPad + plotH;
  const yOf = (v: number) => topPad + (1 - v / axisMax) * plotH;
  const barW = Math.min(28, slot * 0.55);
  const ticks = [axisMax, axisMax / 2, 0];

  const plot = (
    <Svg width={plotW} height={height}>
      {ticks.map((v) => (
        <Line
          key={`grid-${v}`}
          x1={0}
          x2={plotW}
          y1={yOf(v)}
          y2={yOf(v)}
          stroke={v === 0 ? C.borderStrong : C.border}
          strokeWidth={1}
        />
      ))}
      {points.map((p, i) => {
        const amount = p.amount || 0;
        const cx = slot * i + slot / 2;
        const isSelected = selectedIndex === i;
        const dimmed = selectedIndex !== null && !isSelected;
        const top = yOf(amount);
        return (
          <React.Fragment key={`${p.dayLabel}-${i}`}>
            {amount > 0 ? (
              <Rect
                x={cx - barW / 2}
                y={top}
                width={barW}
                height={baseY - top}
                fill={dimmed ? C.accentBorder : C.accent}
              />
            ) : null}
            {isSelected ? (
              <SvgText
                x={cx}
                y={Math.max(14, top - 6)}
                fontSize={13}
                fontWeight="600"
                fill={C.ink}
                textAnchor="middle"
              >
                {amount > 0 ? formatCompactVnd(amount) : '0'}
              </SvgText>
            ) : null}
            <SvgText
              x={cx}
              y={height - 8}
              fontSize={13}
              fontWeight={isSelected || p.isToday ? '600' : '400'}
              fill={isSelected || p.isToday ? C.ink : C.faint}
              textAnchor="middle"
            >
              {labelOf ? labelOf(p) : p.dayLabel}
            </SvgText>
            <Rect x={slot * i} y={0} width={slot} height={height} fill="transparent" onPress={() => onSelect(i)} />
          </React.Fragment>
        );
      })}
    </Svg>
  );

  return (
    <View style={styles.chartRow} accessibilityLabel="Biểu đồ doanh thu theo mốc thời gian">
      <Svg width={axisW} height={height}>
        {ticks.map((v) => (
          <SvgText key={`tick-${v}`} x={0} y={yOf(v) + 4} fontSize={13} fill={C.faint} textAnchor="start">
            {v === 0 ? '0' : formatCompactVnd(v)}
          </SvgText>
        ))}
      </Svg>
      {scrollable ? (
        <ScrollView
          ref={scrollRef}
          horizontal
          showsHorizontalScrollIndicator={false}
          onContentSizeChange={() => scrollRef.current?.scrollTo({ x: initialX, animated: false })}
        >
          {plot}
        </ScrollView>
      ) : (
        plot
      )}
    </View>
  );
}

/** Ảnh thợ cứu hộ; chưa có ảnh thì vòng xám trung tính + icon người. */
function StaffAvatar({ uri, size }: { uri: string | null | undefined; size: number }) {
  const box = { width: size, height: size, borderRadius: size / 2 };
  return uri ? (
    <Image source={{ uri }} style={[styles.avatar, box]} />
  ) : (
    <View style={[styles.avatar, styles.avatarEmpty, box]}>
      <User size={Math.round(size * 0.45)} color={C.muted} strokeWidth={2} />
    </View>
  );
}

function CloseButton({ onPress, disabled }: { onPress: () => void; disabled?: boolean }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel="Đóng"
      accessibilityState={{ disabled: !!disabled }}
      style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}
    >
      <X size={22} color={C.ink} strokeWidth={2} />
    </Pressable>
  );
}

/** Dòng nhãn – giá trị có nút sao chép 44pt (số tài khoản, nội dung chuyển khoản, mã giao dịch). */
function CopyRow({ label, value, copied, onCopy }: { label: string; value: string; copied: boolean; onCopy: () => void }) {
  return (
    <View style={styles.copyRow}>
      <Txt variant="body" tone="muted" style={styles.copyLabel}>
        {label}
      </Txt>
      <Txt variant="body" num selectable style={[styles.copyValue, styles.semibold]}>
        {value}
      </Txt>
      <Pressable
        onPress={onCopy}
        accessibilityRole="button"
        accessibilityLabel={copied ? `Đã sao chép ${label.toLowerCase()}` : `Sao chép ${label.toLowerCase()}`}
        style={({ pressed }) => [styles.copyBtn, pressed && styles.pressed]}
      >
        {copied ? (
          <Check size={18} color={C.positive} strokeWidth={2.4} />
        ) : (
          <Copy size={18} color={C.accent} strokeWidth={2.2} />
        )}
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: C.ground },
  flex: { flex: 1, minWidth: 0 },
  semibold: { fontWeight: '600' },
  pressed: { backgroundColor: C.sunken },

  /* Đầu màn */
  top: {
    backgroundColor: C.surface,
    paddingHorizontal: LAYOUT.gutter,
    paddingTop: S.sm,
    paddingBottom: S.md,
    gap: S.md,
    borderBottomWidth: 1,
    borderBottomColor: C.border,
  },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: S.sm },
  iconBtn: {
    width: HIT.min,
    height: HIT.min,
    borderRadius: R.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },

  /* Nội dung */
  scrollContent: { padding: LAYOUT.gutter, gap: LAYOUT.sectionGap, paddingBottom: S.xxl },
  section: { gap: S.md },
  card: {
    backgroundColor: C.surface,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: R.card,
    padding: LAYOUT.cardPad,
    gap: S.xs,
  },
  cardRule: { height: 1, backgroundColor: C.border, marginVertical: S.md },
  figureSkeleton: { marginVertical: S.xs },
  lineSkeleton: { marginVertical: S.xs / 2 },
  balanceAction: { marginTop: S.md },
  creditRow: { flexDirection: 'row', alignItems: 'center', gap: S.md },

  /* Biểu đồ */
  chartRow: { flexDirection: 'row', marginTop: S.md },
  chartEmpty: { height: 120, alignItems: 'center', justifyContent: 'center' },
  chartError: { marginTop: S.md },
  periodNav: { flexDirection: 'row', alignItems: 'center', gap: S.xs, marginHorizontal: -S.sm, marginTop: -S.sm, marginBottom: S.xs },
  readout: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.sm,
    backgroundColor: C.accentSoft,
    borderRadius: R.field,
    paddingLeft: S.md,
    paddingRight: S.xs,
    minHeight: HIT.min,
    marginTop: S.xs,
  },
  textAction: { minHeight: HIT.min, paddingHorizontal: S.sm, borderRadius: R.pill, justifyContent: 'center' },

  /* Bộ lọc & tìm kiếm */
  chipsBleed: { marginHorizontal: -LAYOUT.gutter, flexGrow: 0 },
  chipsBar: { paddingHorizontal: LAYOUT.gutter, gap: S.sm },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.sm,
    minHeight: HIT.min,
    paddingHorizontal: S.md,
    borderRadius: R.pill,
    backgroundColor: C.surface,
    borderWidth: 1,
    borderColor: C.border,
  },
  searchInput: { ...INPUT_TEXT, flex: 1, paddingVertical: S.sm },

  /* Danh sách */
  listCard: {
    backgroundColor: C.surface,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: R.card,
    overflow: 'hidden',
  },
  rowDivider: { borderTopWidth: 1, borderTopColor: C.rule },
  skeletonLines: { gap: S.sm },
  dateGroup: { gap: S.sm },
  dateGroupHeader: { flexDirection: 'row', alignItems: 'center', gap: S.sm, paddingHorizontal: S.xs },
  txnRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: S.md,
    paddingVertical: S.md,
    paddingHorizontal: LAYOUT.cardPad,
    minHeight: 72,
  },
  txnMedia: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  txnAvatar: { width: 36, height: 36, borderRadius: 18, backgroundColor: C.sunken },
  txnBody: { flex: 1, minWidth: 0, gap: 2 },
  txnRight: { alignItems: 'flex-end', gap: S.xs, maxWidth: '42%' },
  pillEnd: { alignSelf: 'flex-end' },
  pillCenter: { alignSelf: 'center' },

  /* Thu tiền thợ */
  staffRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.md,
    paddingVertical: S.md,
    paddingHorizontal: LAYOUT.cardPad,
    minHeight: 64,
  },
  staffRight: { alignItems: 'flex-end', gap: S.sm },
  avatar: { backgroundColor: C.sunken },
  avatarEmpty: { alignItems: 'center', justifyContent: 'center' },

  /* Modal chung */
  overlay: { flex: 1, backgroundColor: C.scrim },
  overlayBottom: { justifyContent: 'flex-end' },
  overlayCenter: { justifyContent: 'center', alignItems: 'center', padding: S.xl },
  sheet: {
    backgroundColor: C.surface,
    borderTopLeftRadius: R.sheet,
    borderTopRightRadius: R.sheet,
    paddingTop: S.lg,
    paddingHorizontal: S.xl,
    gap: S.md,
    ...E.e3,
  },
  sheetTall: { maxHeight: '88%' },
  sheetFull: { maxHeight: '94%' },
  sheetHeader: { flexDirection: 'row', alignItems: 'center', gap: S.md },
  sheetBody: { gap: S.lg, paddingBottom: S.sm },
  sheetFooter: { gap: S.sm, paddingTop: S.sm },
  sheetLoading: { alignItems: 'center', gap: S.sm, paddingVertical: S.xl },
  sheetScroll: { flexGrow: 0, flexShrink: 1 },
  sheetList: { flexGrow: 0, flexShrink: 1, marginHorizontal: -S.xl },
  well: {
    backgroundColor: C.sunken,
    borderRadius: R.field,
    paddingHorizontal: S.md,
    paddingVertical: S.sm,
  },
  wellRule: { height: 1, backgroundColor: C.border, marginVertical: S.sm },
  inlineIconRow: { flexDirection: 'row', alignItems: 'center', gap: S.xs, marginTop: 2 },
  fieldGroup: { gap: S.sm },

  /* Hộp xác nhận */
  dialog: {
    width: '100%',
    maxWidth: 400,
    backgroundColor: C.surface,
    borderRadius: R.sheet,
    padding: S.xl,
    gap: S.md,
    ...E.e3,
  },
  dialogActions: { gap: S.sm, marginTop: S.xs },
  confirmPerson: { flexDirection: 'row', alignItems: 'center', gap: S.md, paddingVertical: S.xs },
  totalRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: S.md,
    paddingVertical: S.xs,
  },

  /* Thu tiền: chọn đơn */
  selectAllRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.md,
    minHeight: HIT.min,
    borderRadius: R.field,
    paddingHorizontal: S.xs,
  },
  orderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.md,
    minHeight: 64,
    paddingVertical: S.sm,
    paddingHorizontal: S.xl,
  },
  orderRowOn: { backgroundColor: C.accentSoft },
  orderRight: { alignItems: 'flex-end' },
  detailLink: { flexDirection: 'row', alignItems: 'center', gap: 2, minHeight: 28 },

  /* Nạp tiền */
  methodRow: { flexDirection: 'row', alignItems: 'center', gap: S.md },
  amountField: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.sm,
    minHeight: HIT.primary + 4,
    paddingHorizontal: S.lg,
    borderRadius: R.field,
    borderWidth: 1.5,
    borderColor: C.borderStrong,
    backgroundColor: C.surface,
  },
  amountInput: {
    ...INPUT_TEXT,
    flex: 1,
    fontSize: 22,
    lineHeight: 28,
    fontWeight: '700',
    paddingVertical: S.sm,
    ...NUM,
  },
  presetWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: S.sm, marginTop: S.xs },

  /* Chuyển khoản (QR) */
  payAmount: { alignItems: 'center', gap: S.xs },
  qrFrame: {
    alignItems: 'center',
    gap: S.md,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: R.card,
    padding: S.lg,
  },
  qrImage: { width: 220, height: 220 },
  liveRow: { flexDirection: 'row', alignItems: 'center', gap: S.sm, alignSelf: 'stretch' },
  payLinks: { gap: S.xs },
  copyRow: { flexDirection: 'row', alignItems: 'center', gap: S.sm, minHeight: HIT.min },
  copyLabel: { flexShrink: 0, maxWidth: '40%' },
  copyValue: { flex: 1, textAlign: 'right' },
  copyBtn: {
    width: HIT.min,
    height: HIT.min,
    marginRight: -S.sm,
    borderRadius: R.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },

  /* Chi tiết giao dịch */
  detailHero: { alignItems: 'center', gap: S.sm, paddingVertical: S.sm },
});
