import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  StatusBar,
  TextInput,
  Image,
  Modal,
  Alert,
  ActivityIndicator,
  RefreshControl,
  Dimensions,
  Linking,
  Keyboard,
  TouchableWithoutFeedback,
  KeyboardAvoidingView,
  Platform,
  Pressable,
} from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect, useRouter, useLocalSearchParams, type Href } from 'expo-router';
import {
  CreditCard,
  Search,
  Calendar,
  ArrowDownLeft,
  ArrowUpRight,
  PlusCircle,
  X,
  CheckCircle2,
  Clock,
  Wrench,
  TrendingUp,
  BarChart3,
  User,
  RefreshCw,
  Copy,
  Check,
  ExternalLink,
  ShieldCheck,
  AlertCircle,
  Banknote,
  ChevronRight,
  CheckSquare,
  Square,
  ChevronDown,
  ChevronUp,
  MapPin,
  Phone,
  Filter,
} from 'lucide-react-native';
import axiosClient, { resolveFileUrl } from '../../api/axiosClient';
import { garageWalletApi, PayOSTopupResponse } from '../../api/garageWalletApi';
import { garageApi, GarageStaffDto } from '../../api/garageApi';
import { resolveUserAvatar } from '../../utils/avatar';
import WithdrawDestinationSheet, { type WithdrawDestination } from '../../components/withdraw/WithdrawDestinationSheet';
import Svg, { Path, Defs, LinearGradient, Stop, Circle, G, Text as SvgText, Line } from 'react-native-svg';

const { width } = Dimensions.get('window');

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
    const m = (val / 1000000).toFixed(1).replace('.0', '');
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
  return `${pad(d.getHours())}:${pad(d.getMinutes())} • ${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
};

type MasterTimeFilter = 'TODAY' | 'WEEK' | 'MONTH' | 'ALL';
type TxnTypeFilter = 'ALL' | 'INCOME' | 'COMMISSION' | 'WITHDRAWAL' | 'TOPUP' | 'WALLET_CASH' | 'WALLET_CREDIT';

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
    }, [fetchWalletOverview])
  );

  const onRefresh = () => {
    setRefreshing(true);
    fetchWalletOverview();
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
        'Nạp tiền thành công! 🎉',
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
          'Nạp tiền thành công! 🎉',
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
            'Nạp tiền thành công! 🎉',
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

  // Xác định chart points theo Master Filter
  const activeChartPoints: DailyChartPoint[] =
    masterTimeFilter === 'TODAY'
      ? (data.todayChart || [])
      : masterTimeFilter === 'WEEK'
        ? data.sevenDaysChart
        : masterTimeFilter === 'MONTH'
          ? data.monthlyChart
          : data.yearlyChart;

  const activeChartTotal = activeChartPoints.reduce((acc, cur) => acc + (cur.amount || 0), 0);
  const maxActiveChartAmount = Math.max(...activeChartPoints.map(p => p.amount), 1);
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
    if (masterTimeFilter === 'ALL') {
      if (selectedChartIndex !== null && t.createdAt) {
        const targetYear = Number(activeChartPoints[selectedChartIndex]?.dayLabel);
        if (!Number.isNaN(targetYear)) {
          return new Date(t.createdAt).getFullYear() === targetYear;
        }
      }
      return true;
    }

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
          d.getFullYear() === currentYear &&
          d.getMonth() === currentMonth;
        if (!isSameMonth) return false;
        if (selectedChartIndex !== null) {
          return Math.floor((d.getDate() - 1) / 7) === selectedChartIndex;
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

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      <StatusBar barStyle="dark-content" />

      {/* Top Header Bar */}
      <View style={styles.topHeader}>
        <View style={{ flex: 1 }}>
          <Text style={styles.topHeaderTitle}>Ví tiền & Doanh thu Gara</Text>
          <Text style={styles.topHeaderSub}>Quản lý số dư ví, doanh thu & tiền mặt thợ</Text>
        </View>
        <TouchableOpacity
          style={styles.refreshBtn}
          onPress={onRefresh}
          activeOpacity={0.7}
        >
          <RefreshCw size={14} color="#ea580c" strokeWidth={2.4} />
          <Text style={styles.refreshBtnText}>Làm mới</Text>
        </TouchableOpacity>
      </View>

      {/* Main Tabs: Ví & Doanh thu | Thu tiền thợ */}
      <View style={styles.mainTabsBar}>
        <TouchableOpacity
          style={[styles.mainTabItem, activeMainTab === 'OVERVIEW' && styles.mainTabItemActive]}
          onPress={() => setActiveMainTab('OVERVIEW')}
          activeOpacity={0.8}
        >
          <CreditCard size={15} color={activeMainTab === 'OVERVIEW' ? '#ea580c' : '#64748b'} strokeWidth={2.2} />
          <Text style={[styles.mainTabText, activeMainTab === 'OVERVIEW' && styles.mainTabTextActive]}>
            Ví & Doanh thu
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.mainTabItem, activeMainTab === 'CASH_SETTLEMENT' && styles.mainTabItemActive]}
          onPress={() => setActiveMainTab('CASH_SETTLEMENT')}
          activeOpacity={0.8}
        >
          <Banknote size={15} color={activeMainTab === 'CASH_SETTLEMENT' ? '#ea580c' : '#64748b'} strokeWidth={2.2} />
          <Text style={[styles.mainTabText, activeMainTab === 'CASH_SETTLEMENT' && styles.mainTabTextActive]}>
            Thu tiền thợ
          </Text>
          {totalUnsettledCash > 0 && (
            <View style={styles.tabBadgeCash}>
              <Text style={styles.tabBadgeCashText}>
                {formatCompactVnd(totalUnsettledCash)}
              </Text>
            </View>
          )}
        </TouchableOpacity>
      </View>

      {activeMainTab === 'OVERVIEW' ? (
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor="#ea580c" />}
      >
        {/* ── 1. THẺ SỐ DƯ VÍ TIỀN MẶT (ĐƯA LÊN TRÊN, CÓ THỂ RÚT VỀ NGÂN HÀNG) ── */}
        <View style={styles.cashWalletCardPrimary}>
          <View style={styles.walletCardTop}>
            <View style={{ flex: 1, marginRight: 12 }}>
              <View style={styles.walletBadgeRow}>
                <View style={styles.cashBadgePrimary}>
                  <Banknote size={12} color="#ffffff" strokeWidth={2.6} />
                  <Text style={styles.cashBadgePrimaryText}>VÍ TIỀN MẶT</Text>
                </View>
              </View>
              <Text style={styles.walletCardBalance}>
                {formatVnd(data.cashBalance)}
              </Text>
              <Text style={styles.walletCardSubNote}>
                Nhận tiền từ các đơn thanh toán qua hệ thống (có thể rút về ngân hàng)
              </Text>
            </View>

            <View style={styles.walletIconWrap}>
              <Banknote size={24} color="#ffffff" strokeWidth={2.4} />
            </View>
          </View>

          {/* Nút rút tiền: chọn về ngân hàng hoặc sang ví tín dụng */}
          <TouchableOpacity
            style={styles.withdrawBtnWhite}
            activeOpacity={0.88}
            onPress={() => setWithdrawSheetVisible(true)}
          >
            <ArrowDownLeft size={18} color="#ea580c" strokeWidth={2.6} />
            <Text style={styles.withdrawBtnWhiteText}>Rút tiền</Text>
          </TouchableOpacity>
        </View>

        {/* ── 2. THẺ SỐ DƯ VÍ TÍN DỤNG (CHUYỂN XUỐNG DƯỚI) ── */}
        <View style={styles.creditWalletCardSecondary}>
          <View style={styles.walletCardTop}>
            <View style={{ flex: 1, marginRight: 12 }}>
              <View style={styles.walletBadgeRow}>
                <View style={styles.creditBadgeSecondary}>
                  <ShieldCheck size={12} color="#ea580c" strokeWidth={2.6} />
                  <Text style={styles.creditBadgeSecondaryText}>VÍ TÍN DỤNG</Text>
                </View>
              </View>
              <Text style={styles.creditBalanceSecondaryAmount}>
                {formatVnd(data.creditBalance)}
              </Text>
              <Text style={styles.creditCardSecondarySubNote}>
                Dùng để trừ chiết khấu hoa hồng các đơn cứu hộ
              </Text>
            </View>

            <View style={styles.creditIconWrapSecondary}>
              <CreditCard size={22} color="#ea580c" strokeWidth={2.4} />
            </View>
          </View>

          {/* Nút nạp tiền PayOS */}
          <TouchableOpacity
            style={styles.topupBtnSecondary}
            activeOpacity={0.88}
            onPress={() => setTopupModalVisible(true)}
          >
            <ArrowUpRight size={18} color="#ffffff" strokeWidth={2.6} />
            <Text style={styles.topupBtnSecondaryText}>Nạp tiền vào ví tín dụng</Text>
          </TouchableOpacity>
        </View>

        {/* ── 2. DOANH THU HÔM NAY VÀ SỐ ĐƠN (PHÍA DƯỚI VÍ) ── */}
        <View style={styles.quickStatsRow}>
          {/* Card Doanh thu hôm nay */}
          <View style={styles.statMiniCard}>
            <View style={styles.statMiniTop}>
              <Text style={styles.statMiniLabel}>DOANH THU HÔM NAY</Text>
              <TrendingUp size={16} color="#16a34a" />
            </View>
            <Text style={styles.statMiniValueBlack}>
              {formatVnd(data.todayIncome)}
            </Text>
            <Text style={styles.statMiniSub}>Thu thực nhận trong ngày</Text>
          </View>

          {/* Card Số đơn hôm nay */}
          <View style={styles.statMiniCard}>
            <View style={styles.statMiniTop}>
              <Text style={styles.statMiniLabel}>SỐ ĐƠN CỨU HỘ</Text>
              <CheckCircle2 size={16} color="#ea580c" />
            </View>
            <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 6 }}>
              <Text style={styles.statMiniValueOrange}>
                {data.todayOrdersCount ?? 0}
              </Text>
              <Text style={styles.statUnitText}>đơn hôm nay</Text>
            </View>
            <Text style={styles.statMiniSub}>
              Đang chờ xử lý: <Text style={{ color: '#ea580c', fontWeight: '800' }}>{data.pendingOrdersCount ?? 0}</Text>
            </Text>
          </View>
        </View>

        {/* ── BỘ LỌC THỜI GIAN ĐỒNG NHẤT (MASTER TIME FILTER) ── */}
        <View style={styles.masterFilterBar}>
          {(
            [
              { key: 'TODAY', label: 'Hôm nay' },
              { key: 'WEEK', label: 'Tuần này' },
              { key: 'MONTH', label: 'Tháng này' },
              { key: 'ALL', label: 'Tất cả' },
            ] as { key: MasterTimeFilter; label: string }[]
          ).map((tab) => {
            const isActive = masterTimeFilter === tab.key;
            return (
              <TouchableOpacity
                key={tab.key}
                style={[styles.masterFilterBtn, isActive && styles.masterFilterBtnActive]}
                onPress={() => {
                  setMasterTimeFilter(tab.key);
                  setSelectedChartIndex(null);
                }}
                activeOpacity={0.78}
              >
                <Text style={[styles.masterFilterBtnText, isActive && styles.masterFilterBtnTextActive]}>
                  {tab.label}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>

        {/* ── 3. BIỂU ĐỒ DOANH THU ── */}
        <View style={styles.chartCard}>
          <View style={styles.chartHeaderRow}>
            <View style={{ flex: 1 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <TrendingUp size={16} color="#ea580c" />
                <Text style={styles.chartCardTitle}>Biểu đồ doanh thu</Text>
                <View style={styles.chartPeriodBadge}>
                  <Text style={styles.chartPeriodBadgeText}>
                    {masterTimeFilter === 'TODAY'
                      ? 'Hôm nay'
                      : masterTimeFilter === 'WEEK'
                        ? 'Tuần này'
                        : masterTimeFilter === 'MONTH'
                          ? 'Tháng này'
                          : 'Toàn bộ'}
                  </Text>
                </View>
              </View>
              <Text style={styles.chartCardSub}>
                Chạm vào các điểm để xem chi tiết & lọc ngày
              </Text>
            </View>
          </View>

          {/* 3 Thẻ thống kê KPI chu kỳ */}
          <View style={styles.chartMetricsRow}>
            <View style={styles.chartMetricTile}>
              <Text style={styles.chartMetricLabel}>TỔNG THU</Text>
              <Text style={styles.chartMetricValueOrange} numberOfLines={1}>
                {formatVnd(activeChartTotal)}
              </Text>
            </View>
            <View style={styles.chartMetricDivider} />
            <View style={styles.chartMetricTile}>
              <Text style={styles.chartMetricLabel}>TRUNG BÌNH</Text>
              <Text style={styles.chartMetricValueDark} numberOfLines={1}>
                {formatCompactVnd(averageChartAmount)}
              </Text>
            </View>
            <View style={styles.chartMetricDivider} />
            <View style={styles.chartMetricTile}>
              <Text style={styles.chartMetricLabel}>ĐỈNH ĐIỂM</Text>
              <Text style={styles.chartMetricValueDark} numberOfLines={1}>
                {activeChartTotal > 0 && peakChartPoint.dayLabel
                  ? `${peakChartPoint.dayLabel}: ${formatCompactVnd(peakChartPoint.amount || 0)}`
                  : '—'}
              </Text>
            </View>
          </View>

          {/* Tooltip khi chạm vào một điểm trên biểu đồ */}
          {selectedChartIndex !== null && activeChartPoints[selectedChartIndex] && (
            <View style={styles.chartActiveTooltipCard}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1 }}>
                <View style={styles.chartTooltipDot} />
                <Text style={styles.chartTooltipDayLabel}>
                  {activeChartPoints[selectedChartIndex].dayLabel}:
                </Text>
                <Text style={styles.chartTooltipValueText}>
                  {formatVnd(activeChartPoints[selectedChartIndex].amount || 0)}
                </Text>
                <Text style={styles.chartTooltipHintText}>· Đang lọc danh sách</Text>
              </View>
              <TouchableOpacity
                onPress={() => setSelectedChartIndex(null)}
                style={styles.chartTooltipClearBtn}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                <X size={13} color="#64748b" />
              </TouchableOpacity>
            </View>
          )}

          {/* Line Chart SVG */}
          {activeChartPoints.length === 0 ? (
            <View style={styles.chartEmptyWrap}>
              <Text style={styles.chartEmptyText}>Chưa có dữ liệu doanh thu</Text>
            </View>
          ) : (
            (() => {
              const n = activeChartPoints.length;
              // Nếu số điểm > 7 (như 12 tháng), cho phép cuộn ngang để không bị đè chữ
              const isScrollable = n > 7;
              const chartWidth = isScrollable ? Math.max(width - 64, n * 48) : Math.max(300, width - 64);
              const chartHeight = 175;
              const padX = 24;
              const padTop = 32;
              const padBottom = 26;

              const points = activeChartPoints.map((item, i) => {
                const x = n === 1 ? chartWidth / 2 : padX + (i / (n - 1)) * (chartWidth - padX * 2);
                const ratio = maxActiveChartAmount > 0 ? (item.amount || 0) / maxActiveChartAmount : 0;
                const y = padTop + (1 - ratio) * (chartHeight - padTop - padBottom);
                return { x, y, item, idx: i };
              });

              let pathD = `M ${points[0].x} ${points[0].y}`;
              if (points.length === 1) {
                pathD += ` L ${points[0].x + 1} ${points[0].y}`;
              } else {
                for (let i = 0; i < points.length - 1; i++) {
                  const p0 = points[i];
                  const p1 = points[i + 1];
                  const cx1 = p0.x + (p1.x - p0.x) / 2;
                  const cy1 = p0.y;
                  const cx2 = p0.x + (p1.x - p0.x) / 2;
                  const cy2 = p1.y;
                  pathD += ` C ${cx1} ${cy1}, ${cx2} ${cy2}, ${p1.x} ${p1.y}`;
                }
              }

              const bottomY = chartHeight - padBottom;
              const areaD = `${pathD} L ${points[points.length - 1].x} ${bottomY} L ${points[0].x} ${bottomY} Z`;

              const chartContent = (
                <Svg width={chartWidth} height={chartHeight}>
                  <Defs>
                    <LinearGradient id="chartGradient" x1="0" y1="0" x2="0" y2="1">
                      <Stop offset="0%" stopColor="#ea580c" stopOpacity="0.35" />
                      <Stop offset="70%" stopColor="#ea580c" stopOpacity="0.08" />
                      <Stop offset="100%" stopColor="#ea580c" stopOpacity="0.00" />
                    </LinearGradient>
                  </Defs>

                  {/* Lưới ngang mờ */}
                  <Line x1={padX} y1={padTop} x2={chartWidth - padX} y2={padTop} stroke="#f1f5f9" strokeWidth={1} strokeDasharray="4, 4" />
                  <Line x1={padX} y1={(padTop + bottomY) / 2} x2={chartWidth - padX} y2={(padTop + bottomY) / 2} stroke="#f1f5f9" strokeWidth={1} strokeDasharray="4, 4" />
                  <Line x1={padX} y1={bottomY} x2={chartWidth - padX} y2={bottomY} stroke="#e2e8f0" strokeWidth={1} />

                  {/* Đường gióng dọc khi chọn điểm */}
                  {selectedChartIndex !== null && points[selectedChartIndex] && (
                    <Line
                      x1={points[selectedChartIndex].x}
                      y1={padTop}
                      x2={points[selectedChartIndex].x}
                      y2={bottomY}
                      stroke="#ea580c"
                      strokeWidth={1.5}
                      strokeDasharray="3, 3"
                    />
                  )}

                  {/* Vùng Gradient dưới đường */}
                  <Path d={areaD} fill="url(#chartGradient)" />

                  {/* Đường Line chính */}
                  <Path d={pathD} fill="none" stroke="#ea580c" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" />

                  {/* Các điểm Dots và Text */}
                  {points.map((p, idx) => {
                    const isSelected = selectedChartIndex === idx;
                    const isToday = p.item.isToday;

                    return (
                      <G key={idx}>
                        {/* Vòng sáng nổi bật */}
                        {(isSelected || isToday) && (
                          <Circle
                            cx={p.x}
                            cy={p.y}
                            r={isSelected ? 12 : 9}
                            fill={isSelected ? '#fed7aa' : '#ffedd5'}
                            opacity={0.8}
                          />
                        )}
                        <Circle
                          cx={p.x}
                          cy={p.y}
                          r={isSelected ? 6 : isToday ? 5 : 4}
                          fill={isSelected || isToday ? '#ea580c' : '#ffffff'}
                          stroke="#ea580c"
                          strokeWidth={isSelected ? 3 : 2.2}
                        />

                        {/* Label giá trị phía trên điểm */}
                        <SvgText
                          x={p.x}
                          y={Math.max(12, p.y - 8)}
                          fontSize={isSelected ? '11' : '10'}
                          fontWeight={isSelected ? '900' : 'bold'}
                          fill={isSelected ? '#ea580c' : isToday ? '#c2410c' : '#64748b'}
                          textAnchor="middle"
                        >
                          {formatCompactVnd(p.item.amount)}
                        </SvgText>

                        {/* Label thời gian trục hoành */}
                        <SvgText
                          x={p.x}
                          y={chartHeight - 8}
                          fontSize="11"
                          fontWeight={isSelected || isToday ? 'bold' : '600'}
                          fill={isSelected || isToday ? '#ea580c' : '#94a3b8'}
                          textAnchor="middle"
                        >
                          {p.item.dayLabel}
                        </SvgText>

                        {/* Vùng chạm cảm ứng lớn (44x44) */}
                        <Circle
                          cx={p.x}
                          cy={p.y}
                          r={22}
                          fill="transparent"
                          onPress={() => setSelectedChartIndex(selectedChartIndex === idx ? null : idx)}
                        />
                      </G>
                    );
                  })}
                </Svg>
              );

              return (
                <View style={styles.lineChartWrap}>
                  {isScrollable ? (
                    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 2 }}>
                      {chartContent}
                    </ScrollView>
                  ) : (
                    chartContent
                  )}
                </View>
              );
            })()
          )}
        </View>

        {/* ── 4. LỊCH SỬ GIAO DỊCH DẠNG GOM NHÓM THEO NGÀY ── */}
        <View style={styles.historySection}>
          <View style={styles.historyHeaderRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.historySectionTitle}>Lịch sử biến động & Nhận tiền</Text>
              <Text style={styles.historySectionSub}>
                {filteredTxns.length} giao dịch ·{' '}
                {selectedChartIndex !== null && activeChartPoints[selectedChartIndex]
                  ? `Lọc ${activeChartPoints[selectedChartIndex].dayLabel}`
                  : masterTimeFilter === 'TODAY'
                    ? 'Hôm nay'
                    : masterTimeFilter === 'WEEK'
                      ? 'Tuần này'
                      : masterTimeFilter === 'MONTH'
                        ? 'Tháng này'
                        : 'Tất cả'}
              </Text>
            </View>
          </View>

          {/* Banner báo đang lọc theo điểm chạm biểu đồ */}
          {selectedChartIndex !== null && activeChartPoints[selectedChartIndex] && (
            <View style={styles.activeDayFilterBanner}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1 }}>
                <Calendar size={13} color="#ea580c" />
                <Text style={styles.activeDayFilterText} numberOfLines={1}>
                  Đang lọc theo:{' '}
                  <Text style={{ fontWeight: '800', color: '#c2410c' }}>
                    {activeChartPoints[selectedChartIndex]?.dayLabel}
                  </Text>{' '}
                  ({formatVnd(activeChartPoints[selectedChartIndex]?.amount || 0)})
                </Text>
              </View>
              <TouchableOpacity
                style={styles.clearDayFilterBtn}
                onPress={() => setSelectedChartIndex(null)}
                activeOpacity={0.75}
              >
                <Text style={styles.clearDayFilterBtnText}>
                  {masterTimeFilter === 'TODAY'
                    ? '✕ Xem cả ngày'
                    : masterTimeFilter === 'WEEK'
                      ? '✕ Xem cả tuần'
                      : masterTimeFilter === 'MONTH'
                        ? '✕ Xem cả tháng'
                        : '✕ Xem tất cả'}
                </Text>
              </TouchableOpacity>
            </View>
          )}

          {/* Bộ lọc phân loại luồng tiền (Horizontal Chips) */}
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.txnChipsScroll}
          >
            {(
              [
                { key: 'ALL', label: 'Tất cả' },
                { key: 'INCOME', label: '💵 Tiền vào' },
                { key: 'COMMISSION', label: '🛡️ Chiết khấu' },
                { key: 'WITHDRAWAL', label: '🏦 Rút tiền' },
                { key: 'TOPUP', label: '⚡ Nạp ví' },
                { key: 'WALLET_CASH', label: '👛 Ví tiền mặt' },
                { key: 'WALLET_CREDIT', label: '💳 Ví tín dụng' },
              ] as { key: TxnTypeFilter; label: string }[]
            ).map((chip) => {
              const isSelected = txnTypeFilter === chip.key;
              return (
                <TouchableOpacity
                  key={chip.key}
                  style={[styles.txnChip, isSelected && styles.txnChipActive]}
                  onPress={() => setTxnTypeFilter(chip.key)}
                  activeOpacity={0.75}
                >
                  <Text style={[styles.txnChipText, isSelected && styles.txnChipTextActive]}>
                    {chip.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </ScrollView>

          {/* Thanh tìm kiếm */}
          <View style={styles.searchBarWrap}>
            <Search size={16} color="#94a3b8" />
            <TextInput
              placeholder="Tìm theo mã đơn, nhân viên hoặc dịch vụ..."
              placeholderTextColor="#94a3b8"
              value={searchText}
              onChangeText={setSearchText}
              style={styles.searchInput}
            />
            {!!searchText && (
              <TouchableOpacity onPress={() => setSearchText('')}>
                <X size={16} color="#94a3b8" />
              </TouchableOpacity>
            )}
          </View>

          {/* Danh sách giao dịch theo nhóm ngày */}
          {filteredTxns.length === 0 ? (
            <View style={styles.emptyWrap}>
              <AlertCircle size={32} color="#cbd5e1" style={{ marginBottom: 8 }} />
              <Text style={{ color: '#475569', fontSize: 13.5, fontWeight: '700' }}>
                Không tìm thấy giao dịch nào phù hợp
              </Text>
              <Text style={{ color: '#94a3b8', fontSize: 12, marginTop: 4, textAlign: 'center' }}>
                {selectedChartIndex !== null
                  ? 'Thử chọn ngày khác hoặc bấm "Xem cả tuần"'
                  : 'Thử chuyển sang bộ lọc "Tuần này" hoặc "Tất cả"'}
              </Text>
            </View>
          ) : (
            <View style={styles.txnsList}>
              {groupedTxns.map((group) => (
                <View key={group.dateKey} style={styles.dateGroupWrap}>
                  {/* Header phân nhóm theo ngày */}
                  <View style={styles.dateGroupHeader}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                      <Calendar size={13} color="#ea580c" />
                      <Text style={styles.dateGroupTitle}>{group.dateLabel}</Text>
                      <View style={styles.dateGroupCountBadge}>
                        <Text style={styles.dateGroupCountText}>{group.txns.length}</Text>
                      </View>
                    </View>
                    <Text
                      style={[
                        styles.dateGroupTotalText,
                        { color: group.dayNetTotal >= 0 ? '#16a34a' : '#dc2626' },
                      ]}
                    >
                      {group.dayNetTotal >= 0
                        ? `+${formatVnd(group.dayNetTotal)}`
                        : `-${formatVnd(Math.abs(group.dayNetTotal))}`}
                    </Text>
                  </View>

                  {/* Danh sách thẻ giao dịch trong ngày */}
                  {group.txns.map((t, idx) => {
                    const isCompensation = t.txnType === 'COMPENSATION';
                    const isTopup = t.txnType === 'TOPUP';
                    const isWithdrawal = t.txnType === 'WITHDRAWAL';
                    const isRefund = t.txnType === 'WITHDRAWAL_REFUND';
                    const amountVal = typeof t.amount === 'number' && !isNaN(t.amount) ? t.amount : 0;
                    const isNegative = amountVal < 0 || t.txnType === 'DEDUCTION';
                    const isDeduction = !isWithdrawal && !isRefund && isNegative;
                    const withdrawalState = !isWithdrawal
                      ? null
                      : t.status === 'TRANSFERRED'
                        ? { label: 'Đã chuyển', color: '#15803d', bg: '#dcfce7' }
                        : t.status === 'FAILED' || t.status === 'REJECTED'
                          ? { label: 'Thất bại', color: '#b91c1c', bg: '#fee2e2' }
                          : { label: 'Đang xử lý', color: '#92400e', bg: '#fffbeb' };
                    const formattedAmount = isNegative
                      ? `-${formatVnd(Math.abs(amountVal))}`
                      : `+${formatVnd(amountVal)}`;
                    const amountColor = isNegative ? '#dc2626' : '#16a34a';
                    const displayCode = t.orderCode
                      ? String(t.orderCode).startsWith('#')
                        ? String(t.orderCode)
                        : '#' + String(t.orderCode)
                      : `#TXN-${t.id || idx + 1}`;

                    return (
                      <TouchableOpacity
                        key={`${t.id ?? 'txn'}-${idx}`}
                        style={styles.txnCard}
                        activeOpacity={0.72}
                        onPress={() => setSelectedTxn(t)}
                      >
                        {/* Hàng 1: Mã đơn & Số tiền biến động */}
                        <View style={styles.txnCardTopRow}>
                          <View style={styles.orderCodeTag}>
                            <Text style={styles.orderCodeTagText}>{displayCode}</Text>
                          </View>

                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                            <Text style={[styles.orderAmountEarned, { color: amountColor }]}>
                              {formattedAmount}
                            </Text>
                            <ChevronRight size={14} color="#94a3b8" />
                          </View>
                        </View>

                        {/* Hàng 2: Tên dịch vụ & Badge loại ví */}
                        <View style={styles.serviceRow}>
                          <View
                            style={{
                              flexDirection: 'row',
                              alignItems: 'center',
                              gap: 6,
                              flex: 1,
                              minWidth: 0,
                              marginRight: 8,
                            }}
                          >
                            {isWithdrawal ? (
                              <ArrowDownLeft size={15} color="#dc2626" />
                            ) : isRefund ? (
                              <RefreshCw size={15} color="#16a34a" />
                            ) : isCompensation ? (
                              <Banknote size={15} color="#16a34a" />
                            ) : isTopup ? (
                              <ArrowUpRight size={15} color="#16a34a" />
                            ) : isDeduction ? (
                              <ShieldCheck size={15} color="#dc2626" />
                            ) : (
                              <Banknote size={15} color="#16a34a" />
                            )}
                            <Text style={styles.serviceRowTitle} numberOfLines={1}>
                              {isCompensation
                                ? t.orderCode?.includes('DEP') ||
                                  t.description?.includes('cọc') ||
                                  t.serviceTitle?.includes('cọc')
                                  ? 'Bồi thường tiền cọc khách huỷ'
                                  : 'Bồi hoàn xăng xe'
                                : t.serviceTitle ||
                                  (isWithdrawal
                                    ? 'Rút tiền về ngân hàng'
                                    : isRefund
                                      ? 'Hoàn tiền rút thất bại'
                                      : isTopup
                                        ? 'Nạp tiền ví tín dụng Gara'
                                        : isDeduction
                                          ? 'Chiết khấu hoa hồng hệ thống'
                                          : 'Sửa chữa cứu hộ phương tiện')}
                            </Text>
                          </View>

                          {withdrawalState ? (
                            <View
                              style={[
                                styles.successBadge,
                                { backgroundColor: withdrawalState.bg },
                              ]}
                            >
                              <Text
                                style={[
                                  styles.successBadgeText,
                                  { color: withdrawalState.color },
                                ]}
                              >
                                {withdrawalState.label}
                              </Text>
                            </View>
                          ) : isRefund ? (
                            <View
                              style={[styles.successBadge, { backgroundColor: '#dcfce7' }]}
                            >
                              <Text
                                style={[styles.successBadgeText, { color: '#15803d' }]}
                              >
                                Hoàn tiền
                              </Text>
                            </View>
                          ) : isCompensation ? (
                            <View
                              style={[styles.successBadge, { backgroundColor: '#dcfce7' }]}
                            >
                              <CheckCircle2 size={12} color="#16a34a" />
                              <Text
                                style={[styles.successBadgeText, { color: '#15803d' }]}
                              >
                                {t.orderCode?.includes('DEP') ||
                                t.description?.includes('cọc') ||
                                t.serviceTitle?.includes('cọc')
                                  ? '💵 Bồi thường cọc'
                                  : '⛽ Bồi hoàn xăng xe'}
                              </Text>
                            </View>
                          ) : isTopup ? (
                            <View
                              style={[styles.successBadge, { backgroundColor: '#dcfce7' }]}
                            >
                              <CheckCircle2 size={12} color="#16a34a" />
                              <Text
                                style={[styles.successBadgeText, { color: '#15803d' }]}
                              >
                                ⚡ Nạp ví tín dụng
                              </Text>
                            </View>
                          ) : isDeduction ? (
                            <View
                              style={[styles.successBadge, { backgroundColor: '#fee2e2' }]}
                            >
                              <Text
                                style={[styles.successBadgeText, { color: '#dc2626' }]}
                              >
                                🛡️ Trừ ví tín dụng
                              </Text>
                            </View>
                          ) : (
                            <View
                              style={[styles.successBadge, { backgroundColor: '#ecfdf5' }]}
                            >
                              <CheckCircle2 size={12} color="#16a34a" />
                              <Text
                                style={[styles.successBadgeText, { color: '#059669' }]}
                              >
                                💵 Vào ví tiền mặt
                              </Text>
                            </View>
                          )}
                        </View>

                        {/* Dòng ghi chú đối soát ví tiền mặt / ví tín dụng */}
                        <View style={styles.calculationNoteWrap}>
                          <Text style={styles.calculationNoteText} numberOfLines={2}>
                            {t.description ||
                              (isWithdrawal
                                ? 'Chuyển về tài khoản ngân hàng đã liên kết'
                                : isRefund
                                  ? 'Hoàn lại số tiền đã tạm giữ vào ví tiền mặt'
                                  : isCompensation
                                    ? 'Bồi hoàn chi phí xăng xe vào Ví tiền mặt Gara'
                                    : isTopup
                                      ? 'Nạp tiền vào ví tín dụng Gara thành công qua cổng PayOS'
                                      : isDeduction
                                        ? `Trừ ${t.commissionRate ?? 15}% hoa hồng hệ thống từ ví tín dụng`
                                        : `Tổng đơn: ${formatVnd(t.totalOrderAmount || t.amount)} · Đã cộng vào ví tiền mặt`)}
                          </Text>
                        </View>

                        {/* Hàng 3: Kỹ thuật viên & Thời gian */}
                        <View style={styles.txnCardBottomRow}>
                          <View style={styles.techInfoWrap}>
                            {t.technicianAvatar ? (
                              <Image
                                source={{
                                  uri: resolveUserAvatar(t.technicianAvatar, t.technicianName),
                                }}
                                style={styles.techAvatarImg}
                              />
                            ) : (
                              <View style={styles.techAvatarPlaceholder}>
                                {isTopup ? (
                                  <User size={13} color="#16a34a" />
                                ) : (
                                  <User size={13} color="#ea580c" />
                                )}
                              </View>
                            )}
                            <Text style={styles.techFullName} numberOfLines={1}>
                              {isTopup || isWithdrawal || isRefund
                                ? 'Chủ Gara (Bạn)'
                                : t.technicianName}
                            </Text>
                          </View>

                          <View style={styles.timeWrap}>
                            <Clock size={12} color="#64748b" />
                            <Text style={styles.timeText}>{t.executedAtText}</Text>
                          </View>
                        </View>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              ))}
            </View>
          )}
        </View>
      </ScrollView>
      ) : (
        <ScrollView
          contentContainerStyle={styles.scrollContent}
          showsVerticalScrollIndicator={false}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor="#ea580c" />}
        >
          {/* Banner Thẻ Tổng Tiền Mặt Thợ Đang Giữ */}
          <View style={styles.cashSettlementBannerCard}>
            <View style={styles.cashSettlementBannerTop}>
              <View style={styles.cashSettlementIconWrap}>
                <Banknote size={26} color="#ffffff" strokeWidth={2.4} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.cashSettlementBannerLabel}>
                  TIỀN MẶT THỢ ĐANG GIỮ CHƯA NỘP
                </Text>
                <Text style={styles.cashSettlementBannerAmount}>
                  {formatVnd(totalUnsettledCash)}
                </Text>
              </View>
            </View>
            <View style={styles.cashSettlementDivider} />
            <Text style={styles.cashSettlementBannerSub}>
              {totalUnsettledCash > 0
                ? `${unsettledStaffCount} thợ chưa bàn giao tiền mặt. Bấm "Thu tiền" để quyết toán.`
                : 'Tất cả thợ đã bàn giao đủ tiền mặt.'}
            </Text>
          </View>

          {/* Ô tìm kiếm nhân viên */}
          {staffList.length > 0 && (
            <View style={[styles.searchBarWrap, { marginTop: 4, marginBottom: 12 }]}>
              <Search size={16} color="#94a3b8" />
              <TextInput
                placeholder="Tìm nhân viên theo tên, SĐT hoặc mã thợ..."
                placeholderTextColor="#94a3b8"
                value={staffSearchQuery}
                onChangeText={setStaffSearchQuery}
                style={styles.searchInput}
              />
              {!!staffSearchQuery && (
                <TouchableOpacity
                  onPress={() => setStaffSearchQuery('')}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                >
                  <X size={16} color="#94a3b8" />
                </TouchableOpacity>
              )}
            </View>
          )}

          {/* Danh sách thợ đang giữ tiền */}
          <View style={styles.settleSection}>
            <View style={styles.settleSectionHeader}>
              <Text style={styles.settleSectionTitle}>
                Thợ đang giữ tiền mặt ({filteredUnsettledStaffList.length})
              </Text>
            </View>

            {filteredUnsettledStaffList.length === 0 ? (
              <View style={styles.settleEmptyBox}>
                {staffSearchQuery.trim() ? (
                  <>
                    <Search size={36} color="#94a3b8" />
                    <Text style={styles.settleEmptyTitle}>Không tìm thấy nhân viên</Text>
                    <Text style={styles.settleEmptySub}>
                      Không có nhân viên nào phù hợp với từ khóa "{staffSearchQuery}".
                    </Text>
                  </>
                ) : (
                  <>
                    <CheckCircle2 size={40} color="#16a34a" />
                    <Text style={styles.settleEmptyTitle}>Tất cả thợ đã nộp đủ tiền</Text>
                    <Text style={styles.settleEmptySub}>
                      Hiện không có đơn tiền mặt nào chưa nộp. Toàn bộ thợ đã bàn giao đầy đủ cho Gara!
                    </Text>
                  </>
                )}
              </View>
            ) : (
              filteredUnsettledStaffList.map((s: GarageStaffDto) => {
                const photo = s.avatarUrl && s.avatarUrl.trim() ? resolveFileUrl(s.avatarUrl) : null;
                return (
                  <View key={s.id} style={styles.staffCashCard}>
                    <View style={styles.staffCashLeft}>
                      <View style={styles.staffCashAvatarWrap}>
                        {photo ? (
                          <Image source={{ uri: photo }} style={styles.staffCashAvatarImg} />
                        ) : (
                          <User size={22} color="#ea580c" />
                        )}
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.staffCashName}>
                          {s.fullName || s.name || 'Kỹ thuật viên'}
                        </Text>
                        <Text style={styles.staffCashSub}>
                          {s.staffCode ? `Mã: ${s.staffCode} • ` : ''}{s.phone}
                        </Text>
                        <View style={styles.staffCashCountRow}>
                          <Clock size={12} color="#ea580c" />
                          <Text style={styles.staffCashCountText}>
                            {s.unsettledCashOrdersCount ?? 0} đơn chưa nộp tiền
                          </Text>
                        </View>
                      </View>
                    </View>

                    <View style={styles.staffCashRight}>
                      <Text style={styles.staffCashAmountLabel}>Đang giữ:</Text>
                      <Text style={styles.staffCashAmountVal}>
                        {formatVnd(s.unsettledCash ?? 0)}
                      </Text>
                      <TouchableOpacity
                        style={styles.staffCollectBtn}
                        activeOpacity={0.85}
                        onPress={() => openSettleCashModal(s)}
                      >
                        <Text style={styles.staffCollectBtnText}>Thu tiền</Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                );
              })
            )}
          </View>

          {/* Danh sách thợ đã nộp đủ */}
          {filteredSettledStaffList.length > 0 && (
            <View style={styles.settleSection}>
              <View style={styles.settleSectionHeader}>
                <Text style={styles.settleSectionTitleMuted}>
                  Đã bàn giao xong ({filteredSettledStaffList.length})
                </Text>
              </View>
              {filteredSettledStaffList.map((s: GarageStaffDto) => {
                const photo = s.avatarUrl && s.avatarUrl.trim() ? resolveFileUrl(s.avatarUrl) : null;
                return (
                  <View key={s.id} style={styles.staffCashCardMuted}>
                    <View style={styles.staffCashLeft}>
                      <View style={styles.staffCashAvatarWrapMuted}>
                        {photo ? (
                          <Image source={{ uri: photo }} style={styles.staffCashAvatarImgMuted} />
                        ) : (
                          <User size={18} color="#94a3b8" />
                        )}
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.staffCashNameMuted}>
                          {s.fullName || s.name || 'Kỹ thuật viên'}
                        </Text>
                        <Text style={styles.staffCashSubMuted}>
                          {s.staffCode ? `Mã: ${s.staffCode} • ` : ''}{s.phone}
                        </Text>
                      </View>
                    </View>
                    <View style={styles.settledBadgeSmall}>
                      <CheckCircle2 size={12} color="#16a34a" />
                      <Text style={styles.settledBadgeSmallText}>0đ đang giữ</Text>
                    </View>
                  </View>
                );
              })}
            </View>
          )}
        </ScrollView>
      )}

      {/* ── MODAL THU TIỀN MẶT TỪ THỢ & XÁC NHẬN ── */}
      <Modal
        visible={settleModal.visible || !!confirmModal}
        transparent
        animationType="fade"
        onRequestClose={() => {
          if (confirmModal) {
            if (!confirmSubmitting) setConfirmModal(null);
          } else if (!settleModal.settling) {
            setSettleModal({ visible: false, staff: null, loading: false, orders: [], selectedOrderIds: [], settling: false, expandedOrderId: null });
          }
        }}
      >
        <View style={styles.modalOverlay}>
          {confirmModal ? (
            /* ── VIEW XÁC NHẬN QUYẾT TOÁN TIỀN MẶT CHUYÊN NGHIỆP ── */
            <View style={styles.confirmBox}>
              <View style={styles.confirmIconWrap}>
                <Banknote size={32} color="#ea580c" />
              </View>

              <Text style={styles.confirmTitle}>Xác nhận đã nhận tiền mặt</Text>
              <Text style={styles.confirmSub}>
                Vui lòng kiểm tra kỹ số tiền thợ đã bàn giao trước khi xác nhận.
              </Text>

              <View style={styles.confirmCard}>
                <View style={styles.confirmRow}>
                  <Text style={styles.confirmRowLabel}>Kỹ thuật viên</Text>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    {confirmModal?.staffAvatar && confirmModal.staffAvatar.trim() ? (
                      <Image
                        source={{ uri: resolveFileUrl(confirmModal.staffAvatar) }}
                        style={styles.confirmAvatarImg}
                      />
                    ) : null}
                    <View style={{ alignItems: 'flex-end' }}>
                      <Text style={styles.confirmRowValueBold}>{confirmModal?.staffName}</Text>
                      {confirmModal?.staffPhone ? (
                        <Text style={{ fontSize: 11.5, color: '#64748b', marginTop: 1, fontWeight: '600' }}>
                          {confirmModal.staffPhone}
                        </Text>
                      ) : null}
                    </View>
                  </View>
                </View>

                <View style={styles.confirmDivider} />

                <View style={styles.confirmRow}>
                  <Text style={styles.confirmRowLabel}>Số đơn quyết toán</Text>
                  <Text style={styles.confirmRowValue}>
                    {confirmModal?.isAll
                      ? `Toàn bộ (${confirmModal?.count} đơn)`
                      : `${confirmModal?.count} đơn đã chọn`}
                  </Text>
                </View>

                <View style={styles.confirmDivider} />

                <View style={styles.confirmAmountRow}>
                  <Text style={styles.confirmAmountLabel}>Tổng tiền bàn giao:</Text>
                  <Text style={styles.confirmAmountValue}>
                    {formatVnd(confirmModal?.amount ?? 0)}
                  </Text>
                </View>
              </View>

              <View style={styles.confirmNoteBox}>
                <Text style={styles.confirmNoteText}>
                  Chỉ xác nhận khi bạn đã nhận đủ số tiền mặt trên từ thợ.
                </Text>
              </View>

              <View style={styles.confirmActionRow}>
                <TouchableOpacity
                  style={styles.confirmCancelBtn}
                  onPress={() => setConfirmModal(null)}
                  disabled={confirmSubmitting}
                  activeOpacity={0.8}
                >
                  <Text style={styles.confirmCancelBtnText}>Kiểm tra lại</Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[styles.confirmSubmitBtn, confirmSubmitting && { opacity: 0.7 }]}
                  onPress={handleExecuteSettle}
                  disabled={confirmSubmitting}
                  activeOpacity={0.85}
                >
                  {confirmSubmitting ? (
                    <ActivityIndicator size="small" color="#ffffff" />
                  ) : (
                    <>
                      <CheckCircle2 size={16} color="#ffffff" />
                      <Text style={styles.confirmSubmitBtnText}>Xác nhận đã thu</Text>
                    </>
                  )}
                </TouchableOpacity>
              </View>
            </View>
          ) : (
            /* ── VIEW DANH SÁCH ĐƠN THU TIỀN MẶT ── */
            <View style={styles.settleModalBox}>
              {/* Header modal */}
              <View style={styles.settleModalHeader}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, flex: 1 }}>
                  <View style={styles.settleModalAvatarWrap}>
                    {settleModal.staff?.avatarUrl && settleModal.staff.avatarUrl.trim() ? (
                      <Image
                        source={{ uri: resolveFileUrl(settleModal.staff.avatarUrl) }}
                        style={styles.settleModalAvatarImg}
                      />
                    ) : (
                      <User size={24} color="#ea580c" />
                    )}
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.settleModalTitle}>Thu tiền mặt từ thợ</Text>
                    <Text style={styles.settleModalSub}>
                      {settleModal.staff?.fullName || settleModal.staff?.name} {settleModal.staff?.staffCode ? `(${settleModal.staff.staffCode})` : ''}
                    </Text>
                    {settleModal.staff?.phone ? (
                      <View style={styles.settleModalPhoneRow}>
                        <Phone size={12} color="#ea580c" />
                        <Text style={styles.settleModalPhoneText}>{settleModal.staff.phone}</Text>
                      </View>
                    ) : null}
                  </View>
                </View>
                <TouchableOpacity
                  style={styles.settleModalCloseBtn}
                  onPress={() => setSettleModal({ visible: false, staff: null, loading: false, orders: [], selectedOrderIds: [], settling: false, expandedOrderId: null })}
                  disabled={settleModal.settling}
                >
                  <X size={20} color="#64748b" />
                </TouchableOpacity>
              </View>

              {/* Thống kê & chọn tất cả */}
              <View style={styles.settleSummaryBox}>
                <View style={styles.settleSummaryTop}>
                  <View>
                    <Text style={styles.settleSummaryLabel}>TỔNG TIỀN THỢ GIỮ</Text>
                    <Text style={styles.settleSummaryTotalVal}>
                      {formatVnd(settleModal.staff?.unsettledCash ?? 0)}
                    </Text>
                  </View>
                  <View style={{ alignItems: 'flex-end' }}>
                    <Text style={styles.settleSummaryLabel}>ĐANG CHỌN THU</Text>
                    <Text style={styles.settleSummarySelectedVal}>
                      {formatVnd(selectedTotalAmount)}
                    </Text>
                  </View>
                </View>

                <View style={styles.settleSelectionBar}>
                  <TouchableOpacity
                    style={styles.selectAllBtn}
                    onPress={toggleSelectAllOrders}
                    activeOpacity={0.7}
                  >
                    {settleModal.selectedOrderIds.length === settleModal.orders.length && settleModal.orders.length > 0 ? (
                      <CheckSquare size={16} color="#ea580c" />
                    ) : (
                      <Square size={16} color="#94a3b8" />
                    )}
                    <Text style={styles.selectAllBtnText}>
                      {settleModal.selectedOrderIds.length === settleModal.orders.length
                        ? `Bỏ chọn tất cả (${settleModal.orders.length} đơn)`
                        : `Chọn tất cả (${settleModal.orders.length} đơn)`}
                    </Text>
                  </TouchableOpacity>

                  <Text style={styles.selectedCountText}>
                    Đã chọn {settleModal.selectedOrderIds.length}/{settleModal.orders.length}
                  </Text>
                </View>
              </View>

              {/* Danh sách đơn */}
              <Text style={styles.ordersListTitle}>Chi tiết các đơn thu tiền mặt:</Text>
              {settleModal.loading ? (
                <View style={{ paddingVertical: 28, alignItems: 'center' }}>
                  <ActivityIndicator size="small" color="#ea580c" />
                  <Text style={{ fontSize: 12, color: '#64748b', marginTop: 6 }}>Đang tải danh sách đơn...</Text>
                </View>
              ) : settleModal.orders.length === 0 ? (
                <View style={{ paddingVertical: 20, alignItems: 'center' }}>
                  <Text style={{ fontSize: 13, color: '#64748b' }}>Không có đơn tiền mặt nào chưa nộp.</Text>
                </View>
              ) : (
                <ScrollView style={{ maxHeight: 330 }} showsVerticalScrollIndicator={false}>
                  {settleModal.orders.map((ord: any) => {
                    const isSelected = settleModal.selectedOrderIds.includes(ord.id);
                    const orderFee = ord.totalAmount || ord.rescueFee || 0;

                    return (
                      <TouchableOpacity
                        key={ord.id}
                        style={[
                          styles.settleOrderItemCard,
                          isSelected && styles.settleOrderItemCardSelected,
                        ]}
                        onPress={() => toggleSelectOrder(ord.id)}
                        activeOpacity={0.7}
                      >
                        {/* Checkbox */}
                        <View style={styles.checkboxTouchCompact}>
                          {isSelected ? (
                            <CheckSquare size={19} color="#ea580c" />
                          ) : (
                            <Square size={19} color="#94a3b8" />
                          )}
                        </View>

                        {/* Thông tin đơn rút gọn (bỏ tên & sđt) */}
                        <View style={{ flex: 1, marginLeft: 10, justifyContent: 'center' }}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                            <Text style={styles.orderCodeText}>
                              {ord.code || `#${ord.id}`}
                            </Text>
                            {ord.vehicleType && (
                              <View style={styles.vehicleTypeMiniBadge}>
                                <Text style={styles.vehicleTypeMiniText}>
                                  {ord.vehicleType === 'CAR' ? 'Ô tô' : 'Xe máy'}
                                </Text>
                              </View>
                            )}
                          </View>
                          {ord.completedAt ? (
                            <Text style={styles.orderCompactSub} numberOfLines={1}>
                              {formatOrderDateTime(ord.completedAt)}
                            </Text>
                          ) : null}
                        </View>

                        {/* Tiền mặt & Nút Chi tiết */}
                        <View style={styles.orderCompactRight}>
                          <Text style={styles.orderAmountValueCompact}>
                            {formatVnd(orderFee)}
                          </Text>
                          <TouchableOpacity
                            style={styles.viewDetailLinkCompact}
                            onPress={() => handleViewOrderDetail(ord.id)}
                            hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                            activeOpacity={0.7}
                          >
                            <Text style={styles.viewDetailLinkTextCompact}>Chi tiết</Text>
                            <ChevronRight size={12} color="#ea580c" />
                          </TouchableOpacity>
                        </View>
                      </TouchableOpacity>
                    );
                  })}
                </ScrollView>
              )}

              {/* Nút hành động chân modal */}
              {settleModal.orders.length > 0 && (
                <View style={styles.modalBottomActions}>
                  {settleModal.selectedOrderIds.length > 0 ? (
                    <View style={{ gap: 8 }}>
                      <TouchableOpacity
                        style={styles.settleConfirmBtn}
                        onPress={() => handleOpenConfirm(false)}
                        activeOpacity={0.85}
                      >
                        <CheckCircle2 size={17} color="#ffffff" />
                        <Text style={styles.settleConfirmBtnText}>
                          {settleModal.selectedOrderIds.length === settleModal.orders.length
                            ? `Thu toàn bộ ${settleModal.orders.length} đơn (${formatVnd(selectedTotalAmount)})`
                            : `Thu ${settleModal.selectedOrderIds.length} đơn đã chọn (${formatVnd(selectedTotalAmount)})`}
                        </Text>
                      </TouchableOpacity>

                      {settleModal.selectedOrderIds.length < settleModal.orders.length && (
                        <TouchableOpacity
                          style={styles.settleAllSecondaryBtn}
                          onPress={() => handleOpenConfirm(true)}
                          activeOpacity={0.8}
                        >
                          <Text style={styles.settleAllSecondaryText}>
                            Hoặc thu toàn bộ {settleModal.orders.length} đơn ({formatVnd(settleModal.staff?.unsettledCash ?? 0)})
                          </Text>
                        </TouchableOpacity>
                      )}
                    </View>
                  ) : (
                    <View style={{ gap: 8 }}>
                      <TouchableOpacity
                        style={[styles.settleConfirmBtn, { opacity: 0.6, backgroundColor: '#94a3b8' }]}
                        disabled={true}
                      >
                        <Text style={styles.settleConfirmBtnText}>
                          Vui lòng tích chọn đơn cần thu tiền
                        </Text>
                      </TouchableOpacity>

                      <TouchableOpacity
                        style={styles.settleAllSecondaryBtn}
                        onPress={() => handleOpenConfirm(true)}
                        activeOpacity={0.8}
                      >
                        <Text style={styles.settleAllSecondaryText}>
                          Hoặc thu toàn bộ {settleModal.orders.length} đơn ({formatVnd(settleModal.staff?.unsettledCash ?? 0)})
                        </Text>
                      </TouchableOpacity>
                    </View>
                  )}
                </View>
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

      {/* ── MODAL NẠP TIỀN VÀO VÍ TÍN DỤNG ── */}
      <Modal
        visible={topupModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => {
          Keyboard.dismiss();
          setTopupModalVisible(false);
        }}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          style={styles.modalOverlay}
        >
          <TouchableWithoutFeedback onPress={handleBackdropPressTopup} accessible={false}>
            <View style={StyleSheet.absoluteFill} />
          </TouchableWithoutFeedback>

          <View style={styles.withdrawModalBox}>
            <ScrollView
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode="on-drag"
              showsVerticalScrollIndicator={false}
              bounces={false}
            >
              <Pressable onPress={Keyboard.dismiss}>
                <View style={styles.modalHeaderRow}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <View style={styles.modalIconWrap}>
                      <ArrowUpRight size={18} color="#ea580c" strokeWidth={2.6} />
                    </View>
                    <Text style={styles.modalTitle}>Nạp tiền vào ví tín dụng</Text>
                  </View>
                  <TouchableOpacity
                    onPress={() => {
                      Keyboard.dismiss();
                      setTopupModalVisible(false);
                    }}
                  >
                    <X size={20} color="#64748b" />
                  </TouchableOpacity>
                </View>

                {/* Chọn phương thức nạp tiền */}
                <Text style={styles.inputLabel}>PHƯƠNG THỨC NẠP TIỀN</Text>
                <View style={styles.methodSelectorRow}>
                  {/* Phương thức 1: VietQR PayOS */}
                  <TouchableOpacity
                    style={[
                      styles.methodCard,
                      topupMethod === 'PAYOS' && styles.methodCardActive,
                    ]}
                    onPress={() => {
                      Keyboard.dismiss();
                      setTopupMethod('PAYOS');
                    }}
                    activeOpacity={0.8}
                  >
                    <View style={[styles.methodRadio, topupMethod === 'PAYOS' && styles.methodRadioActive]}>
                      {topupMethod === 'PAYOS' && <View style={styles.methodRadioInner} />}
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.methodTitle, topupMethod === 'PAYOS' && styles.methodTitleActive]}>
                        🏦 VietQR
                      </Text>
                      <Text style={styles.methodDesc}>Quét mã ngân hàng</Text>
                    </View>
                  </TouchableOpacity>

                  {/* Phương thức 2: Ví tiền mặt */}
                  <TouchableOpacity
                    style={[
                      styles.methodCard,
                      topupMethod === 'CASH_WALLET' && styles.methodCardActive,
                    ]}
                    onPress={() => {
                      Keyboard.dismiss();
                      setTopupMethod('CASH_WALLET');
                    }}
                    activeOpacity={0.8}
                  >
                    <View style={[styles.methodRadio, topupMethod === 'CASH_WALLET' && styles.methodRadioActive]}>
                      {topupMethod === 'CASH_WALLET' && <View style={styles.methodRadioInner} />}
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.methodTitle, topupMethod === 'CASH_WALLET' && styles.methodTitleActive]}>
                        💵 Ví tiền mặt
                      </Text>
                      <Text style={styles.methodDesc} numberOfLines={1}>
                        Dư: {formatCompactVnd(data.cashBalance)}
                      </Text>
                    </View>
                  </TouchableOpacity>
                </View>

                {/* Thông tin giải thích tùy theo phương thức */}
                {topupMethod === 'CASH_WALLET' ? (
                  (() => {
                    const amt = parseInt(topupAmount.replace(/\D/g, ''), 10) || 0;
                    const isInsufficient = data.cashBalance < amt;
                    return isInsufficient ? (
                      <View style={[styles.topupInfoNote, { backgroundColor: '#fef2f2', borderColor: '#fecaca' }]}>
                        <AlertCircle size={16} color="#dc2626" />
                        <Text style={[styles.topupInfoNoteText, { color: '#991b1b' }]}>
                          Số dư ví tiền mặt ({formatVnd(data.cashBalance)}) không đủ để nạp {formatVnd(amt)}. Vui lòng giảm số tiền hoặc nạp qua VietQR PayOS.
                        </Text>
                      </View>
                    ) : (
                      <View style={[styles.topupInfoNote, { backgroundColor: '#f0fdf4', borderColor: '#bbf7d0' }]}>
                        <CheckCircle2 size={16} color="#16a34a" />
                        <Text style={[styles.topupInfoNoteText, { color: '#166534' }]}>
                          Tiền sẽ được trừ trực tiếp từ Ví tiền mặt (hiện có: {formatVnd(data.cashBalance)}) và cộng ngay vào Ví tín dụng.
                        </Text>
                      </View>
                    );
                  })()
                ) : (
                  <View style={styles.topupInfoNote}>
                    <ShieldCheck size={16} color="#ea580c" />
                    <Text style={styles.topupInfoNoteText}>
                      Số tiền nạp sẽ được cộng trực tiếp vào ví tín dụng để trừ chiết khấu hoa hồng các đơn cứu hộ.
                    </Text>
                  </View>
                )}

                {/* Nhập số tiền */}
                <View style={{ marginBottom: 14 }}>
                  <Text style={styles.inputLabel}>SỐ TIỀN CẦN NẠP (VNĐ)</Text>
                  <View style={styles.amountInputWrap}>
                    <TextInput
                      style={styles.amountInput}
                      keyboardType="numeric"
                      placeholder="VD: 200.000"
                      placeholderTextColor="#94a3b8"
                      value={topupAmount}
                      onChangeText={(val) => {
                        const clean = val.replace(/\D/g, '');
                        setTopupAmount(clean ? parseInt(clean, 10).toLocaleString('vi-VN') : '');
                      }}
                    />
                    {topupAmount ? (
                      <TouchableOpacity
                        style={{ padding: 6, marginRight: 2 }}
                        onPress={() => setTopupAmount('')}
                        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                      >
                        <X size={15} color="#94a3b8" />
                      </TouchableOpacity>
                    ) : null}
                    <Text style={styles.currencySuffix}>đ</Text>
                  </View>
                  <Text style={styles.minAmountNote}>* Số tiền nạp tối thiểu là 10.000đ</Text>
                </View>

                {/* Gợi ý mức nạp nhanh */}
                <Text style={[styles.inputLabel, { marginBottom: 8 }]}>CHỌN NHANH MỨC NẠP</Text>
                <View style={styles.presetGrid}>
                  {[50000, 100000, 200000, 500000, 1000000, 2000000].map((preset) => {
                    const isSelected = topupAmount.replace(/\D/g, '') === String(preset);
                    return (
                      <TouchableOpacity
                        key={preset}
                        style={[styles.presetChip, isSelected && styles.presetChipActive]}
                        onPress={() => {
                          Keyboard.dismiss();
                          setTopupAmount(preset.toLocaleString('vi-VN'));
                        }}
                        activeOpacity={0.7}
                      >
                        <Text style={[styles.presetChipText, isSelected && styles.presetChipTextActive]}>
                          {formatCompactVnd(preset)}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>

                {/* Nút hành động tùy theo phương thức */}
                {topupMethod === 'PAYOS' ? (
                  <TouchableOpacity
                    style={styles.submitTopupBtn}
                    activeOpacity={0.88}
                    onPress={() => {
                      Keyboard.dismiss();
                      handleCreateTopup();
                    }}
                    disabled={creatingTopup}
                  >
                    {creatingTopup ? (
                      <ActivityIndicator color="#ffffff" size="small" />
                    ) : (
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <Text style={styles.submitTopupBtnText}>TẠO MÃ THANH TOÁN</Text>
                        <ArrowUpRight size={18} color="#ffffff" strokeWidth={2.4} />
                      </View>
                    )}
                  </TouchableOpacity>
                ) : (
                  <TouchableOpacity
                    style={[
                      styles.submitTopupBtn,
                      { backgroundColor: '#059669' },
                      (data.cashBalance < (parseInt(topupAmount.replace(/\D/g, ''), 10) || 0) || transferringCash) && { opacity: 0.6 }
                    ]}
                    activeOpacity={0.88}
                    onPress={() => {
                      Keyboard.dismiss();
                      handleTransferCashToCredit();
                    }}
                    disabled={transferringCash || data.cashBalance < (parseInt(topupAmount.replace(/\D/g, ''), 10) || 0)}
                  >
                    {transferringCash ? (
                      <ActivityIndicator color="#ffffff" size="small" />
                    ) : (
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <Banknote size={18} color="#ffffff" strokeWidth={2.4} />
                        <Text style={styles.submitTopupBtnText}>CHUYỂN TỪ VÍ TIỀN MẶT</Text>
                      </View>
                    )}
                  </TouchableOpacity>
                )}
              </Pressable>
            </ScrollView>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* ── MODAL THANH TOÁN VIETQR PAYOS ── */}
      <Modal
        visible={payOSModalVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setPayOSModalVisible(false)}
      >
        <View style={styles.payOSOverlay}>
          <View style={styles.payOSModalContainer}>
            {/* Header Modal */}
            <View style={styles.payOSHeader}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <View style={styles.payOSIconPill}>
                  <CreditCard size={18} color="#ffffff" strokeWidth={2.4} />
                </View>
                <View>
                  <Text style={styles.payOSHeaderTitle}>Nạp tiền qua PayOS / VietQR</Text>
                  <Text style={styles.payOSHeaderSub}>Chuyển khoản tự động xác nhận 24/7</Text>
                </View>
              </View>
              <TouchableOpacity
                style={styles.payOSCloseBtn}
                onPress={() => setPayOSModalVisible(false)}
                activeOpacity={0.7}
              >
                <X size={20} color="#ea580c" />
              </TouchableOpacity>
            </View>

            <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.payOSScrollContent}>
              {/* Badge số tiền */}
              <View style={styles.payOSAmountBox}>
                <Text style={styles.payOSAmountLabel}>Số tiền cần thanh toán</Text>
                <Text style={styles.payOSAmountValue}>{formatVnd(payOSData?.amount || 0)}</Text>
              </View>

              {/* Box Mã QR VietQR */}
              {payOSData && (
                <View style={styles.payOSQRCard}>
                  <Text style={styles.payOSQRInstruction}>Mở ứng dụng Ngân hàng bất kỳ để quét mã VietQR:</Text>
                  <View style={styles.payOSQRImageWrap}>
                    <Image
                      source={{
                        uri: payOSData.bin && payOSData.accountNumber
                          ? `https://img.vietqr.io/image/${payOSData.bin}-${payOSData.accountNumber}-compact2.png?amount=${payOSData.amount}&addInfo=${encodeURIComponent(payOSData.description)}&accountName=${encodeURIComponent(payOSData.accountName || '')}`
                          : `https://api.qrserver.com/v1/create-qr-code/?size=250x250&data=${encodeURIComponent(payOSData.checkoutUrl)}`,
                      }}
                      style={styles.payOSQRImage}
                      resizeMode="contain"
                    />
                  </View>
                  <View style={styles.payOSQRStatusRow}>
                    <ActivityIndicator size="small" color="#ea580c" />
                    <Text style={styles.payOSQRStatusText}>Đang chờ bạn quét mã thanh toán...</Text>
                  </View>
                </View>
              )}

              {/* Thông tin chuyển khoản chi tiết */}
              {payOSData && (
                <View style={styles.payOSInfoCard}>
                  {payOSData.accountName ? (
                    <View style={styles.payOSInfoRow}>
                      <Text style={styles.payOSInfoLabel}>Người thụ hưởng:</Text>
                      <Text style={styles.payOSInfoValBold}>{payOSData.accountName}</Text>
                    </View>
                  ) : null}
                  {payOSData.accountNumber ? (
                    <View style={styles.payOSInfoRow}>
                      <Text style={styles.payOSInfoLabel}>Số tài khoản:</Text>
                      <TouchableOpacity
                        style={styles.payOSCopyRow}
                        onPress={() => copyToClipboard(payOSData.accountNumber!, 'acc')}
                        activeOpacity={0.7}
                      >
                        <Text style={styles.payOSInfoValMono}>{payOSData.accountNumber}</Text>
                        <Copy size={13} color={copiedField === 'acc' ? '#16a34a' : '#ea580c'} />
                        <Text style={[styles.copyTip, copiedField === 'acc' && { color: '#16a34a' }]}>
                          {copiedField === 'acc' ? 'Đã chép' : 'Sao chép'}
                        </Text>
                      </TouchableOpacity>
                    </View>
                  ) : null}
                  <View style={styles.payOSInfoRow}>
                    <Text style={styles.payOSInfoLabel}>Số tiền:</Text>
                    <Text style={[styles.payOSInfoValBold, { color: '#ea580c', fontSize: 16 }]}>
                      {formatVnd(payOSData.amount)}
                    </Text>
                  </View>
                </View>
              )}

              {/* Box nội dung chuyển khoản bắt buộc */}
              {payOSData && (
                <View style={styles.payOSDescCard}>
                  <View style={styles.payOSDescHeader}>
                    <Text style={styles.payOSDescLabel}>Nội dung chuyển khoản (bắt buộc):</Text>
                    <TouchableOpacity
                      style={styles.payOSDescCopyBtn}
                      onPress={() => copyToClipboard(payOSData.description, 'desc')}
                      activeOpacity={0.7}
                    >
                      <Copy size={13} color={copiedField === 'desc' ? '#16a34a' : '#ea580c'} />
                      <Text style={[styles.copyTip, copiedField === 'desc' && { color: '#16a34a' }]}>
                        {copiedField === 'desc' ? 'Đã chép' : 'Sao chép'}
                      </Text>
                    </TouchableOpacity>
                  </View>
                  <View style={styles.payOSDescBox}>
                    <Text style={styles.payOSDescText} selectable>
                      {payOSData.description}
                    </Text>
                  </View>
                  <Text style={styles.payOSDescNote}>
                    * Vui lòng giữ đúng nội dung chuyển khoản để hệ thống tự động cộng tiền vào ví trong giây lát.
                  </Text>
                </View>
              )}

              {/* Tự động xác nhận giao dịch & Nút hành động */}
              <View style={styles.payOSActionGroup}>
                <View style={styles.payOSAutoStatusBox}>
                  <View style={styles.payOSAutoStatusPulse}>
                    <ActivityIndicator size="small" color="#16a34a" />
                  </View>
                  <View style={{ flex: 1, marginLeft: 10 }}>
                    <Text style={styles.payOSAutoStatusTitle}>Đang tự động kiểm tra giao dịch...</Text>
                    <Text style={styles.payOSAutoStatusSub}>
                      Sau khi chuyển khoản thành công, hệ thống sẽ tự động cập nhật số dư ví tức thì mà bạn không cần phải chụp biên lai.
                    </Text>
                  </View>
                </View>

                {/* Sao chép toàn bộ thông tin */}
                {payOSData?.accountNumber && payOSData?.description ? (
                  <TouchableOpacity
                    style={styles.payOSCopyAllBtn}
                    onPress={async () => {
                      try {
                        await Clipboard.setStringAsync(
                          `STK: ${payOSData.accountNumber}\nChủ TK: ${payOSData.accountName || ''}\nSố tiền: ${payOSData.amount}\nNội dung: ${payOSData.description}`
                        );
                        copyToClipboard(payOSData.accountNumber || '', 'all');
                      } catch { }
                    }}
                    activeOpacity={0.88}
                  >
                    <Copy size={16} color={copiedField === 'all' ? '#16a34a' : '#ea580c'} style={{ marginRight: 8 }} />
                    <Text style={[styles.payOSCopyAllText, copiedField === 'all' && { color: '#16a34a' }]}>
                      {copiedField === 'all' ? '✓ Đã sao chép tất cả thông tin' : 'Sao chép đầy đủ thông tin chuyển khoản'}
                    </Text>
                  </TouchableOpacity>
                ) : null}

                {/* Nút kiểm tra thủ công */}
                <TouchableOpacity
                  style={styles.payOSManualCheckBtn}
                  onPress={handleManualCheckPayOS}
                  disabled={checkingPayOS}
                  activeOpacity={0.88}
                >
                  {checkingPayOS ? (
                    <ActivityIndicator color="#ea580c" size="small" />
                  ) : (
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                      <RefreshCw size={15} color="#ea580c" strokeWidth={2.4} />
                      <Text style={styles.payOSManualCheckText}>Tôi đã chuyển tiền, kiểm tra ngay</Text>
                    </View>
                  )}
                </TouchableOpacity>

                {/* Mở link trình duyệt */}
                {payOSData?.checkoutUrl ? (
                  <TouchableOpacity
                    style={styles.payOSOpenBrowserBtn}
                    onPress={() => Linking.openURL(payOSData.checkoutUrl)}
                    activeOpacity={0.88}
                  >
                    <ExternalLink size={16} color="#ea580c" style={{ marginRight: 8 }} />
                    <Text style={styles.payOSOpenBrowserText}>Mở trang thanh toán PayOS trên web</Text>
                  </TouchableOpacity>
                ) : null}
              </View>
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* ── MODAL CHI TIẾT BIẾN ĐỘNG SỐ DƯ GIAO DỊCH ── */}
      <Modal
        visible={!!selectedTxn}
        transparent
        animationType="fade"
        onRequestClose={() => setSelectedTxn(null)}
      >
        <View style={styles.modalOverlay}>
          <TouchableWithoutFeedback onPress={() => setSelectedTxn(null)}>
            <View style={StyleSheet.absoluteFill} />
          </TouchableWithoutFeedback>

          <View style={styles.txnDetailModalBox}>
            {/* Header Modal */}
            <View style={styles.modalHeaderRow}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <View style={[
                  styles.modalIconWrap,
                  selectedTxn?.amount && selectedTxn.amount > 0
                    ? { backgroundColor: '#dcfce7' }
                    : { backgroundColor: '#fee2e2' }
                ]}>
                  {selectedTxn?.txnType === 'COMPENSATION' ? (
                    <Banknote size={18} color="#16a34a" strokeWidth={2.4} />
                  ) : selectedTxn?.txnType === 'TOPUP' ? (
                    <ArrowUpRight size={18} color="#16a34a" strokeWidth={2.4} />
                  ) : selectedTxn?.txnType === 'WITHDRAWAL' ? (
                    <ArrowDownLeft size={18} color="#dc2626" strokeWidth={2.4} />
                  ) : selectedTxn?.amount && selectedTxn.amount > 0 ? (
                    <CheckCircle2 size={18} color="#16a34a" strokeWidth={2.4} />
                  ) : (
                    <ShieldCheck size={18} color="#dc2626" strokeWidth={2.4} />
                  )}
                </View>
                <Text style={styles.modalTitle}>Chi tiết giao dịch</Text>
              </View>
              <TouchableOpacity
                onPress={() => setSelectedTxn(null)}
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              >
                <X size={20} color="#64748b" />
              </TouchableOpacity>
            </View>

            {selectedTxn && (
              <ScrollView showsVerticalScrollIndicator={false} style={{ maxHeight: 480 }}>
                {/* Khối số tiền nổi bật & Trạng thái */}
                <View style={styles.detailAmountCard}>
                  <Text style={[
                    styles.detailAmountText,
                    { color: (selectedTxn.amount ?? 0) >= 0 ? '#16a34a' : '#dc2626' }
                  ]}>
                    {(selectedTxn.amount ?? 0) >= 0
                      ? `+${formatVnd(selectedTxn.amount)}`
                      : `-${formatVnd(Math.abs(selectedTxn.amount))}`}
                  </Text>
                  <View style={[
                    styles.detailStatusBadge,
                    selectedTxn.status === 'COMPLETED' || selectedTxn.status === 'PAID' || selectedTxn.status === 'TRANSFERRED'
                      ? { backgroundColor: '#dcfce7' }
                      : selectedTxn.status === 'FAILED' || selectedTxn.status === 'REJECTED'
                      ? { backgroundColor: '#fee2e2' }
                      : { backgroundColor: '#fef3c7' }
                  ]}>
                    <CheckCircle2
                      size={12}
                      color={
                        selectedTxn.status === 'COMPLETED' || selectedTxn.status === 'PAID' || selectedTxn.status === 'TRANSFERRED'
                          ? '#16a34a'
                          : selectedTxn.status === 'FAILED' || selectedTxn.status === 'REJECTED'
                          ? '#dc2626'
                          : '#d97706'
                      }
                    />
                    <Text style={[
                      styles.detailStatusText,
                      {
                        color:
                          selectedTxn.status === 'COMPLETED' || selectedTxn.status === 'PAID' || selectedTxn.status === 'TRANSFERRED'
                            ? '#15803d'
                            : selectedTxn.status === 'FAILED' || selectedTxn.status === 'REJECTED'
                            ? '#b91c1c'
                            : '#b45309'
                      }
                    ]}>
                      {selectedTxn.status === 'COMPLETED' || selectedTxn.status === 'PAID' || selectedTxn.status === 'TRANSFERRED'
                        ? 'Giao dịch thành công'
                        : selectedTxn.status === 'FAILED' || selectedTxn.status === 'REJECTED'
                        ? 'Giao dịch thất bại'
                        : 'Đang xử lý'}
                    </Text>
                  </View>
                </View>

                {/* Các trường thông tin chi tiết */}
                <View style={styles.detailRowsWrap}>
                  {/* Mã đơn / Mã giao dịch */}
                  <View style={styles.detailRow}>
                    <Text style={styles.detailRowLabel}>Mã giao dịch</Text>
                    <TouchableOpacity
                      style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}
                      onPress={() => copyToClipboard(selectedTxn.orderCode || String(selectedTxn.id || ''), 'detailTxnCode')}
                    >
                      <Text style={styles.detailRowValueBold}>
                        {selectedTxn.orderCode
                          ? (String(selectedTxn.orderCode).startsWith('#') ? String(selectedTxn.orderCode) : '#' + String(selectedTxn.orderCode))
                          : `#TXN-${selectedTxn.id}`}
                      </Text>
                      {copiedField === 'detailTxnCode' ? (
                        <Check size={14} color="#16a34a" />
                      ) : (
                        <Copy size={14} color="#94a3b8" />
                      )}
                    </TouchableOpacity>
                  </View>

                  {/* Loại giao dịch */}
                  <View style={styles.detailRow}>
                    <Text style={styles.detailRowLabel}>Loại giao dịch</Text>
                    <Text style={styles.detailRowValue}>
                      {selectedTxn.txnType === 'COMPENSATION'
                        ? (selectedTxn.orderCode?.includes('DEP') || selectedTxn.description?.includes('cọc') || selectedTxn.serviceTitle?.includes('cọc')
                          ? 'Bồi thường cọc chống bom (Khách huỷ đơn)'
                          : 'Bồi hoàn xăng xe (Bom đơn)')
                        : selectedTxn.txnType === 'TOPUP'
                        ? 'Nạp tiền ví tín dụng'
                        : selectedTxn.txnType === 'WITHDRAWAL'
                        ? 'Rút tiền về ngân hàng'
                        : selectedTxn.txnType === 'WITHDRAWAL_REFUND'
                        ? 'Hoàn tiền rút thất bại'
                        : selectedTxn.txnType === 'DEDUCTION'
                        ? 'Chiết khấu hoa hồng hệ thống'
                        : 'Thu phí dịch vụ cứu hộ'}
                    </Text>
                  </View>

                  {/* Ví giao dịch */}
                  <View style={styles.detailRow}>
                    <Text style={styles.detailRowLabel}>Ví áp dụng</Text>
                    <Text style={styles.detailRowValue}>
                      {selectedTxn.walletType === 'CREDIT' ? 'Ví tín dụng Gara' : 'Ví tiền mặt Gara'}
                    </Text>
                  </View>

                  {/* Thời gian */}
                  <View style={styles.detailRow}>
                    <Text style={styles.detailRowLabel}>Thời gian</Text>
                    <Text style={styles.detailRowValue}>{selectedTxn.executedAtText || 'Hôm nay'}</Text>
                  </View>

                  {/* Phụ trách / Người thực hiện */}
                  <View style={styles.detailRow}>
                    <Text style={styles.detailRowLabel}>Bên thực hiện</Text>
                    <Text style={styles.detailRowValue}>{selectedTxn.technicianName || 'Hệ thống SRAS'}</Text>
                  </View>

                  {/* Dịch vụ */}
                  {selectedTxn.serviceTitle ? (
                    <View style={styles.detailRow}>
                      <Text style={styles.detailRowLabel}>Dịch vụ</Text>
                      <Text style={[styles.detailRowValue, { flex: 1, textAlign: 'right' }]}>
                        {selectedTxn.serviceTitle || (selectedTxn.txnType === 'COMPENSATION' ? 'Bồi hoàn xăng xe' : 'Sửa chữa cứu hộ')}
                      </Text>
                    </View>
                  ) : null}

                  {/* Tổng đơn & hoa hồng nếu có */}
                  {selectedTxn.totalOrderAmount && selectedTxn.totalOrderAmount > 0 && selectedTxn.commissionAmount ? (
                    <>
                      <View style={styles.detailRow}>
                        <Text style={styles.detailRowLabel}>Tổng giá trị đơn</Text>
                        <Text style={styles.detailRowValue}>{formatVnd(selectedTxn.totalOrderAmount)}</Text>
                      </View>
                      <View style={styles.detailRow}>
                        <Text style={styles.detailRowLabel}>Hoa hồng ({selectedTxn.commissionRate ?? 15}%)</Text>
                        <Text style={[styles.detailRowValue, { color: '#dc2626' }]}>
                          -{formatVnd(selectedTxn.commissionAmount)}
                        </Text>
                      </View>
                    </>
                  ) : null}

                  {/* Nội dung diễn giải chi tiết */}
                  <View style={[styles.detailRow, { flexDirection: 'column', alignItems: 'flex-start', gap: 6, borderBottomWidth: 0 }]}>
                    <Text style={styles.detailRowLabel}>Nội dung / Diễn giải chi tiết</Text>
                    <View style={styles.detailDescBox}>
                      <Text style={styles.detailDescText}>
                        {selectedTxn.description || selectedTxn.serviceTitle || 'Không có ghi chú thêm.'}
                      </Text>
                    </View>
                  </View>
                </View>

                {/* Nút đóng */}
                <TouchableOpacity
                  style={styles.detailCloseBtn}
                  onPress={() => setSelectedTxn(null)}
                  activeOpacity={0.85}
                >
                  <Text style={styles.detailCloseBtnText}>Đóng</Text>
                </TouchableOpacity>
              </ScrollView>
            )}
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: '#ffffff',
  },
  topHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: '#ffffff',
    borderBottomWidth: 1,
    borderBottomColor: '#f1f5f9',
  },
  topHeaderTitle: {
    fontSize: 18,
    fontWeight: '800',
    color: '#0f172a',
    letterSpacing: 0.3,
  },
  topHeaderSub: {
    fontSize: 12,
    color: '#64748b',
    marginTop: 2,
    fontWeight: '500',
  },
  refreshBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 10,
  },
  refreshBtnText: {
    fontSize: 12,
    color: '#475569',
    fontWeight: '700',
  },

  /* Main Tabs */
  mainTabsBar: {
    flexDirection: 'row',
    backgroundColor: '#ffffff',
    paddingHorizontal: 16,
    paddingTop: 4,
    borderBottomWidth: 1,
    borderBottomColor: '#f1f5f9',
    gap: 8,
  },
  mainTabItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderBottomWidth: 2.5,
    borderBottomColor: 'transparent',
  },
  mainTabItemActive: {
    borderBottomColor: '#ea580c',
  },
  mainTabText: {
    fontSize: 13.5,
    fontWeight: '700',
    color: '#64748b',
  },
  mainTabTextActive: {
    color: '#ea580c',
    fontWeight: '800',
  },
  tabBadgeCash: {
    backgroundColor: '#ffedd5',
    paddingHorizontal: 6,
    paddingVertical: 1.5,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#fed7aa',
  },
  tabBadgeCashText: {
    fontSize: 10.5,
    fontWeight: '800',
    color: '#ea580c',
  },

  /* Cash Settlement Banner */
  cashSettlementBannerCard: {
    backgroundColor: '#ea580c',
    borderRadius: 22,
    padding: 18,
    shadowColor: '#ea580c',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.25,
    shadowRadius: 12,
    elevation: 4,
  },
  cashSettlementBannerTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  cashSettlementIconWrap: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: 'rgba(255, 255, 255, 0.22)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  cashSettlementBannerLabel: {
    fontSize: 10.5,
    fontWeight: '800',
    color: '#fed7aa',
    letterSpacing: 0.5,
  },
  cashSettlementBannerAmount: {
    fontSize: 25,
    fontWeight: '900',
    color: '#ffffff',
    marginTop: 2,
  },
  cashSettlementDivider: {
    height: 1,
    backgroundColor: 'rgba(255, 255, 255, 0.2)',
    marginVertical: 12,
  },
  cashSettlementBannerSub: {
    fontSize: 12,
    color: '#ffedd5',
    lineHeight: 18,
    fontWeight: '500',
  },

  /* Settle Section */
  settleSection: {
    gap: 10,
  },
  settleSectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 6,
    marginBottom: 2,
  },
  settleSectionTitle: {
    fontSize: 14,
    fontWeight: '800',
    color: '#0f172a',
    letterSpacing: 0.2,
  },
  settleSectionTitleMuted: {
    fontSize: 13,
    fontWeight: '700',
    color: '#64748b',
    letterSpacing: 0.2,
  },
  settleEmptyBox: {
    backgroundColor: '#ffffff',
    borderRadius: 18,
    padding: 28,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#f1f5f9',
    gap: 8,
  },
  settleEmptyTitle: {
    fontSize: 15,
    fontWeight: '800',
    color: '#0f172a',
  },
  settleEmptySub: {
    fontSize: 12,
    color: '#64748b',
    textAlign: 'center',
    lineHeight: 18,
  },

  /* Staff Cash Card */
  staffCashCard: {
    backgroundColor: '#ffffff',
    borderRadius: 18,
    padding: 14,
    borderWidth: 1,
    borderColor: '#fed7aa',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    shadowColor: '#ea580c',
    shadowOpacity: 0.04,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 1,
  },
  staffCashLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    flex: 1,
    marginRight: 10,
  },
  staffCashAvatarWrap: {
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: '#fff7ed',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: '#ffedd5',
    overflow: 'hidden',
  },
  staffCashAvatarImg: {
    width: '100%',
    height: '100%',
    borderRadius: 21,
  },
  staffCashName: {
    fontSize: 14,
    fontWeight: '800',
    color: '#0f172a',
  },
  staffCashSub: {
    fontSize: 11.5,
    color: '#64748b',
    marginTop: 1,
  },
  staffCashCountRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 4,
  },
  staffCashCountText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#ea580c',
  },
  staffCashRight: {
    alignItems: 'flex-end',
    gap: 4,
  },
  staffCashAmountLabel: {
    fontSize: 10,
    fontWeight: '700',
    color: '#64748b',
  },
  staffCashAmountVal: {
    fontSize: 15,
    fontWeight: '900',
    color: '#ea580c',
  },
  staffCollectBtn: {
    backgroundColor: '#ea580c',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    marginTop: 2,
  },
  staffCollectBtnText: {
    fontSize: 11.5,
    fontWeight: '800',
    color: '#ffffff',
  },

  /* Muted Staff Cash Card */
  staffCashCardMuted: {
    backgroundColor: '#ffffff',
    borderRadius: 16,
    padding: 12,
    borderWidth: 1,
    borderColor: '#f1f5f9',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  staffCashAvatarWrapMuted: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#f8fafc',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    overflow: 'hidden',
  },
  staffCashAvatarImgMuted: {
    width: '100%',
    height: '100%',
    borderRadius: 18,
  },
  staffCashNameMuted: {
    fontSize: 13,
    fontWeight: '700',
    color: '#334155',
  },
  staffCashSubMuted: {
    fontSize: 11,
    color: '#94a3b8',
    marginTop: 1,
  },
  settledBadgeSmall: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#f0fdf4',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: '#dcfce7',
  },
  settledBadgeSmallText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#16a34a',
  },

  /* Modal Thu Tiền Mặt - Chi tiết & Đánh dấu từng đơn hoặc thu hết */
  settleModalBox: {
    backgroundColor: '#ffffff',
    borderRadius: 24,
    padding: 18,
    width: '94%',
    maxWidth: 440,
    maxHeight: '88%',
    elevation: 6,
    shadowColor: '#000',
    shadowOpacity: 0.12,
    shadowRadius: 12,
  },
  settleModalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  settleModalTitle: {
    fontSize: 18,
    fontWeight: '900',
    color: '#0f172a',
  },
  settleModalSub: {
    fontSize: 12.5,
    color: '#64748b',
    marginTop: 2,
    fontWeight: '500',
  },
  settleModalPhoneRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 3,
  },
  settleModalPhoneText: {
    fontSize: 12,
    color: '#ea580c',
    fontWeight: '700',
  },
  settleModalAvatarWrap: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: '#fff7ed',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1.5,
    borderColor: '#fed7aa',
    overflow: 'hidden',
  },
  settleModalAvatarImg: {
    width: '100%',
    height: '100%',
    borderRadius: 22,
  },
  settleModalCloseBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: '#f1f5f9',
    alignItems: 'center',
    justifyContent: 'center',
  },

  /* Thanh tổng quan & Chọn tất cả */
  settleSummaryBox: {
    backgroundColor: '#fff7ed',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#ffedd5',
    padding: 12,
    marginBottom: 12,
  },
  settleSummaryTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingBottom: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#fed7aa',
  },
  settleSummaryLabel: {
    fontSize: 10,
    fontWeight: '800',
    color: '#9a3412',
    letterSpacing: 0.5,
  },
  settleSummaryTotalVal: {
    fontSize: 16,
    fontWeight: '900',
    color: '#ea580c',
    marginTop: 1,
  },
  settleSummarySelectedVal: {
    fontSize: 16,
    fontWeight: '900',
    color: '#16a34a',
    marginTop: 1,
  },
  settleSelectionBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 8,
  },
  selectAllBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  selectAllBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#0f172a',
  },
  selectedCountText: {
    fontSize: 11.5,
    fontWeight: '600',
    color: '#64748b',
  },

  ordersListTitle: {
    fontSize: 12,
    fontWeight: '800',
    color: '#0f172a',
    marginBottom: 8,
    textTransform: 'uppercase',
    letterSpacing: 0.3,
  },

  /* Card từng đơn */
  settleOrderItemCard: {
    backgroundColor: '#ffffff',
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 9,
    marginBottom: 8,
    borderWidth: 1.5,
    borderColor: '#e2e8f0',
    flexDirection: 'row',
    alignItems: 'center',
  },
  settleOrderItemCardSelected: {
    borderColor: '#ea580c',
    backgroundColor: '#fffbf7',
  },
  checkboxTouchCompact: {
    justifyContent: 'center',
    alignItems: 'center',
  },
  orderCompactSub: {
    fontSize: 11,
    color: '#64748b',
    marginTop: 2,
    fontWeight: '500',
  },
  orderCompactRight: {
    alignItems: 'flex-end',
    marginLeft: 8,
  },
  orderAmountValueCompact: {
    fontSize: 13.5,
    fontWeight: '900',
    color: '#ea580c',
  },
  viewDetailLinkCompact: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    marginTop: 2,
  },
  viewDetailLinkTextCompact: {
    fontSize: 11,
    fontWeight: '700',
    color: '#ea580c',
  },
  orderItemHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingBottom: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#f1f5f9',
  },
  checkboxTouch: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
  },
  orderCodeText: {
    fontSize: 13,
    fontWeight: '900',
    color: '#0f172a',
  },
  vehicleTypeMiniBadge: {
    backgroundColor: '#f1f5f9',
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 6,
  },
  vehicleTypeMiniText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#475569',
  },
  collectSingleBtn: {
    backgroundColor: '#fff7ed',
    borderWidth: 1,
    borderColor: '#ea580c',
    paddingHorizontal: 9,
    paddingVertical: 3.5,
    borderRadius: 8,
  },
  collectSingleBtnText: {
    fontSize: 10.5,
    fontWeight: '800',
    color: '#ea580c',
  },
  orderItemBodyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 8,
  },
  orderInfoLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 2,
  },
  orderCustomerText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#1e293b',
  },
  orderPhoneText: {
    fontSize: 11.5,
    color: '#64748b',
    fontWeight: '500',
  },
  orderSymptomText: {
    fontSize: 11.5,
    color: '#ea580c',
    fontWeight: '600',
    flex: 1,
  },
  orderTimeText: {
    fontSize: 10.5,
    color: '#94a3b8',
    fontWeight: '500',
  },
  orderAmountCol: {
    alignItems: 'flex-end',
    marginLeft: 10,
  },
  orderAmountLabel: {
    fontSize: 9.5,
    color: '#64748b',
    fontWeight: '600',
  },
  orderAmountValue: {
    fontSize: 15,
    fontWeight: '900',
    color: '#16a34a',
  },
  expandToggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    marginTop: 3,
  },
  expandToggleText: {
    fontSize: 10,
    fontWeight: '600',
    color: '#94a3b8',
  },

  /* Chi tiết mở rộng */
  orderExpandedBox: {
    backgroundColor: '#f8fafc',
    borderRadius: 10,
    padding: 10,
    marginTop: 8,
    borderWidth: 1,
    borderColor: '#f1f5f9',
    gap: 4,
  },
  expandedLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  expandedLabel: {
    fontSize: 11,
    fontWeight: '700',
    color: '#475569',
  },
  expandedVal: {
    fontSize: 11,
    color: '#0f172a',
    flex: 1,
  },
  expandedFeeRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingTop: 2,
  },
  expandedFeeLabel: {
    fontSize: 10.5,
    color: '#64748b',
  },
  expandedFeeVal: {
    fontSize: 11,
    fontWeight: '700',
    color: '#0f172a',
  },

  /* Nút hành động chân modal */
  modalBottomActions: {
    marginTop: 12,
  },
  settleConfirmBtn: {
    backgroundColor: '#ea580c',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 13,
    borderRadius: 14,
    elevation: 2,
    shadowColor: '#ea580c',
    shadowOpacity: 0.25,
    shadowRadius: 6,
  },
  settleConfirmBtnText: {
    color: '#ffffff',
    fontSize: 13.5,
    fontWeight: '800',
  },
  settleAllSecondaryBtn: {
    alignItems: 'center',
    paddingVertical: 6,
  },
  settleAllSecondaryText: {
    fontSize: 11.5,
    fontWeight: '700',
    color: '#ea580c',
  },
  scrollContent: {
    backgroundColor: '#f8fafc',
    padding: 16,
    paddingBottom: 40,
    gap: 16,
  },

  /* ── 1. Thẻ Ví Tiền Mặt (Primary - Ở trên) ── */
  cashWalletCardPrimary: {
    backgroundColor: '#ea580c',
    borderRadius: 24,
    padding: 22,
    shadowColor: '#ea580c',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.35,
    shadowRadius: 16,
    elevation: 8,
  },
  walletBadgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 6,
  },
  cashBadgePrimary: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: 'rgba(255, 255, 255, 0.22)',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
  },
  cashBadgePrimaryText: {
    fontSize: 10.5,
    fontWeight: '800',
    color: '#ffffff',
    letterSpacing: 0.5,
  },
  withdrawablePillWhite: {
    backgroundColor: '#ffffff',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  withdrawablePillWhiteText: {
    fontSize: 10,
    fontWeight: '800',
    color: '#ea580c',
  },
  walletCardTop: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    marginBottom: 18,
  },
  walletCardBalance: {
    fontSize: 32,
    fontWeight: '900',
    color: '#ffffff',
    letterSpacing: 0.5,
  },
  walletCardSubNote: {
    fontSize: 11,
    color: 'rgba(255,255,255,0.85)',
    fontWeight: '600',
    marginTop: 4,
    lineHeight: 15,
  },
  walletIconWrap: {
    width: 44,
    height: 44,
    borderRadius: 14,
    backgroundColor: 'rgba(255, 255, 255, 0.22)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  withdrawBtnWhite: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#ffffff',
    borderRadius: 16,
    height: 46,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.08,
    shadowRadius: 6,
    elevation: 2,
  },
  withdrawBtnWhiteText: {
    color: '#ea580c',
    fontSize: 14.5,
    fontWeight: '900',
  },

  /* ── 2. Thẻ Ví Tín Dụng / Ký Quỹ (Secondary - Ở dưới) ── */
  creditWalletCardSecondary: {
    backgroundColor: '#ffffff',
    borderRadius: 24,
    padding: 22,
    borderWidth: 1.5,
    borderColor: '#fed7aa',
    shadowColor: '#64748b',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.08,
    shadowRadius: 12,
    elevation: 3,
  },
  creditBadgeSecondary: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#fff7ed',
    borderWidth: 1,
    borderColor: '#fed7aa',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
  },
  creditBadgeSecondaryText: {
    fontSize: 10.5,
    fontWeight: '800',
    color: '#c2410c',
    letterSpacing: 0.5,
  },
  creditBalanceSecondaryAmount: {
    fontSize: 30,
    fontWeight: '900',
    color: '#0f172a',
    letterSpacing: 0.5,
  },
  creditCardSecondarySubNote: {
    fontSize: 11,
    color: '#64748b',
    fontWeight: '600',
    marginTop: 4,
    lineHeight: 15,
  },
  creditIconWrapSecondary: {
    width: 44,
    height: 44,
    borderRadius: 14,
    backgroundColor: '#fff7ed',
    borderWidth: 1,
    borderColor: '#fed7aa',
    alignItems: 'center',
    justifyContent: 'center',
  },
  topupBtnSecondary: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#ea580c',
    borderRadius: 16,
    height: 46,
    marginTop: 16,
    shadowColor: '#ea580c',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.25,
    shadowRadius: 6,
    elevation: 3,
  },
  topupBtnSecondaryText: {
    color: '#ffffff',
    fontSize: 14.5,
    fontWeight: '900',
  },

  /* ── 2. Thẻ Thống Kê Nhanh (Doanh Thu Hôm Nay, Số Đơn) ── */
  quickStatsRow: {
    flexDirection: 'row',
    gap: 12,
  },
  statMiniCard: {
    flex: 1,
    backgroundColor: '#ffffff',
    borderRadius: 18,
    padding: 14,
    borderWidth: 1,
    borderColor: '#f1f5f9',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.04,
    shadowRadius: 8,
    elevation: 2,
  },
  statMiniTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 6,
  },
  statMiniLabel: {
    fontSize: 11,
    fontWeight: '800',
    color: '#64748b',
    letterSpacing: 0.3,
  },
  statMiniValueBlack: {
    fontSize: 19,
    fontWeight: '900',
    color: '#0f172a',
  },
  statMiniValueOrange: {
    fontSize: 22,
    fontWeight: '900',
    color: '#ea580c',
  },
  statUnitText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#64748b',
  },
  statMiniSub: {
    fontSize: 10.5,
    color: '#94a3b8',
    marginTop: 4,
    fontWeight: '600',
  },

  /* ── 3. Biểu Đồ Doanh Thu ── */
  chartCard: {
    backgroundColor: '#ffffff',
    borderRadius: 22,
    padding: 18,
    borderWidth: 1,
    borderColor: '#f1f5f9',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.04,
    shadowRadius: 8,
    elevation: 2,
  },
  /* ── Master Filter Bar (Đồng nhất 1 bộ lọc) ── */
  masterFilterBar: {
    flexDirection: 'row',
    backgroundColor: '#f1f5f9',
    borderRadius: 14,
    padding: 4,
    gap: 4,
  },
  masterFilterBtn: {
    flex: 1,
    paddingVertical: 9,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  masterFilterBtnActive: {
    backgroundColor: '#ea580c',
    shadowColor: '#ea580c',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 5,
    elevation: 3,
  },
  masterFilterBtnText: {
    fontSize: 12.5,
    fontWeight: '700',
    color: '#64748b',
  },
  masterFilterBtnTextActive: {
    color: '#ffffff',
    fontWeight: '900',
  },

  chartHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  chartCardTitle: {
    fontSize: 15,
    fontWeight: '900',
    color: '#0f172a',
  },
  chartPeriodBadge: {
    backgroundColor: '#fff7ed',
    borderWidth: 1,
    borderColor: '#fed7aa',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  chartPeriodBadgeText: {
    fontSize: 10,
    fontWeight: '800',
    color: '#ea580c',
  },
  chartCardSub: {
    fontSize: 11.5,
    fontWeight: '500',
    color: '#94a3b8',
    marginTop: 2,
  },

  /* 3 Thẻ thống kê KPI */
  chartMetricsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#f8fafc',
    borderRadius: 14,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    marginBottom: 12,
  },
  chartMetricTile: {
    flex: 1,
    alignItems: 'center',
  },
  chartMetricDivider: {
    width: 1,
    height: 24,
    backgroundColor: '#e2e8f0',
  },
  chartMetricLabel: {
    fontSize: 9.5,
    fontWeight: '800',
    color: '#94a3b8',
    letterSpacing: 0.3,
    marginBottom: 2,
  },
  chartMetricValueOrange: {
    fontSize: 13,
    fontWeight: '900',
    color: '#ea580c',
  },
  chartMetricValueDark: {
    fontSize: 12.5,
    fontWeight: '800',
    color: '#0f172a',
  },

  /* Tooltip điểm chạm biểu đồ */
  chartActiveTooltipCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#fff7ed',
    borderWidth: 1,
    borderColor: '#fed7aa',
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 6,
    marginBottom: 6,
  },
  chartTooltipDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: '#ea580c',
  },
  chartTooltipDayLabel: {
    fontSize: 12,
    fontWeight: '800',
    color: '#9a3412',
  },
  chartTooltipValueText: {
    fontSize: 12.5,
    fontWeight: '900',
    color: '#ea580c',
  },
  chartTooltipHintText: {
    fontSize: 11,
    color: '#c2410c',
    fontStyle: 'italic',
  },
  chartTooltipClearBtn: {
    padding: 2,
  },

  lineChartWrap: {
    alignItems: 'center',
    marginTop: 4,
    paddingVertical: 2,
  },
  chartEmptyWrap: {
    paddingVertical: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chartEmptyText: {
    color: '#94a3b8',
    fontSize: 13,
    fontWeight: '600',
  },

  /* Banner báo đang lọc theo ngày chạm */
  activeDayFilterBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#fff7ed',
    borderWidth: 1,
    borderColor: '#fed7aa',
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
    marginBottom: 10,
  },
  activeDayFilterText: {
    fontSize: 12,
    color: '#7c2d12',
    fontWeight: '600',
    flex: 1,
  },
  clearDayFilterBtn: {
    backgroundColor: '#ea580c',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
  },
  clearDayFilterBtnText: {
    color: '#ffffff',
    fontSize: 11,
    fontWeight: '800',
  },

  /* Chips phân loại giao dịch */
  txnChipsScroll: {
    gap: 6,
    paddingBottom: 10,
  },
  txnChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 10,
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  txnChipActive: {
    backgroundColor: '#ea580c',
    borderColor: '#ea580c',
  },
  txnChipText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#64748b',
  },
  txnChipTextActive: {
    color: '#ffffff',
    fontWeight: '800',
  },

  /* Phân nhóm theo ngày */
  dateGroupWrap: {
    marginBottom: 16,
    gap: 8,
  },
  dateGroupHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingBottom: 4,
    borderBottomWidth: 1,
    borderBottomColor: '#f1f5f9',
    marginBottom: 4,
  },
  dateGroupTitle: {
    fontSize: 13,
    fontWeight: '800',
    color: '#1e293b',
  },
  dateGroupCountBadge: {
    backgroundColor: '#f1f5f9',
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 8,
  },
  dateGroupCountText: {
    fontSize: 10.5,
    fontWeight: '800',
    color: '#64748b',
  },
  dateGroupTotalText: {
    fontSize: 13,
    fontWeight: '900',
  },

  /* ── 4. Lịch Sử Giao Dịch Dạng Card ── */
  historySection: {
    backgroundColor: '#ffffff',
    borderRadius: 22,
    padding: 16,
    borderWidth: 1,
    borderColor: '#f1f5f9',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.04,
    shadowRadius: 8,
    elevation: 2,
  },
  historyHeaderRow: {
    marginBottom: 12,
  },
  historySectionTitle: {
    fontSize: 16,
    fontWeight: '900',
    color: '#0f172a',
  },
  historySectionSub: {
    fontSize: 12,
    color: '#64748b',
    marginTop: 2,
  },
  searchBarWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#f8fafc',
    borderRadius: 12,
    paddingHorizontal: 12,
    height: 42,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    marginBottom: 14,
    gap: 8,
  },
  searchInput: {
    flex: 1,
    fontSize: 13,
    color: '#0f172a',
    height: '100%',
  },
  emptyWrap: {
    paddingVertical: 30,
    alignItems: 'center',
  },
  txnsList: {
    gap: 12,
  },
  txnCard: {
    backgroundColor: '#f8fafc',
    borderRadius: 16,
    padding: 14,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  txnCardTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  orderCodeTag: {
    backgroundColor: '#e2e8f0',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  orderCodeTagText: {
    fontSize: 12,
    fontWeight: '800',
    color: '#1e293b',
  },
  successBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: '#dcfce7',
    paddingHorizontal: 6,
    paddingVertical: 3,
    borderRadius: 6,
    flexShrink: 0,
  },
  successBadgeText: {
    fontSize: 10,
    fontWeight: '800',
    color: '#16a34a',
  },
  orderAmountEarned: {
    fontSize: 16,
    fontWeight: '900',
    textAlign: 'right',
  },
  serviceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  serviceRowTitle: {
    fontSize: 13.5,
    fontWeight: '800',
    color: '#0f172a',
    flex: 1,
  },
  calculationNoteWrap: {
    backgroundColor: '#ffffff',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: '#f1f5f9',
  },
  calculationNoteText: {
    fontSize: 11,
    color: '#64748b',
    fontWeight: '600',
  },
  txnCardBottomRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: '#e2e8f0',
  },
  techInfoWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flex: 1,
  },
  techAvatarImg: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: '#e2e8f0',
  },
  techAvatarPlaceholder: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: '#fff7ed',
    alignItems: 'center',
    justifyContent: 'center',
  },
  techFullName: {
    fontSize: 12,
    fontWeight: '700',
    color: '#334155',
    flex: 1,
  },
  timeWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  timeText: {
    fontSize: 11,
    color: '#64748b',
    fontWeight: '600',
  },

  /* ── Modal Rút Tiền ── */
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.7)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  withdrawModalBox: {
    width: '100%',
    maxWidth: 380,
    maxHeight: '90%',
    backgroundColor: '#ffffff',
    borderRadius: 24,
    padding: 22,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.2,
    shadowRadius: 20,
    elevation: 10,
  },
  modalHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 16,
  },
  modalIconWrap: {
    width: 32,
    height: 32,
    borderRadius: 10,
    backgroundColor: '#fff7ed',
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: '#0f172a',
  },
  inputLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: '#475569',
    marginBottom: 6,
  },
  amountInputWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#ffffff',
    borderWidth: 1.5,
    borderColor: '#fed7aa',
    borderRadius: 14,
    paddingHorizontal: 12,
    height: 48,
    marginBottom: 18,
  },
  amountInput: {
    flex: 1,
    fontSize: 15,
    fontWeight: '800',
    color: '#0f172a',
    height: '100%',
  },

  /* ── MODAL NẠP TIỀN & PRESETS ── */
  methodSelectorRow: {
    flexDirection: 'row',
    gap: 10,
    marginBottom: 12,
  },
  methodCard: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 10,
    paddingHorizontal: 10,
    borderRadius: 14,
    borderWidth: 1.5,
    borderColor: '#e2e8f0',
    backgroundColor: '#f8fafc',
  },
  methodCardActive: {
    borderColor: '#ea580c',
    backgroundColor: '#fff7ed',
  },
  methodRadio: {
    width: 16,
    height: 16,
    borderRadius: 8,
    borderWidth: 1.5,
    borderColor: '#94a3b8',
    alignItems: 'center',
    justifyContent: 'center',
  },
  methodRadioActive: {
    borderColor: '#ea580c',
  },
  methodRadioInner: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: '#ea580c',
  },
  methodTitle: {
    fontSize: 12.5,
    fontWeight: '800',
    color: '#334155',
  },
  methodTitleActive: {
    color: '#c2410c',
  },
  methodDesc: {
    fontSize: 10.5,
    color: '#64748b',
    fontWeight: '600',
    marginTop: 2,
  },
  topupInfoNote: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#fff7ed',
    padding: 12,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#fed7aa',
    marginBottom: 14,
  },
  topupInfoNoteText: {
    fontSize: 12,
    color: '#9a3412',
    fontWeight: '600',
    flex: 1,
    lineHeight: 17,
  },
  currencySuffix: {
    fontSize: 16,
    fontWeight: '800',
    color: '#64748b',
    marginLeft: 4,
  },
  minAmountNote: {
    fontSize: 11,
    color: '#94a3b8',
    fontWeight: '600',
    marginTop: 4,
  },
  presetGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: 18,
  },
  presetChip: {
    width: '31%',
    backgroundColor: '#f8fafc',
    borderWidth: 1.5,
    borderColor: '#e2e8f0',
    borderRadius: 12,
    paddingVertical: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  presetChipActive: {
    backgroundColor: '#fff7ed',
    borderColor: '#ea580c',
  },
  presetChipText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#475569',
  },
  presetChipTextActive: {
    color: '#ea580c',
    fontWeight: '900',
  },
  submitTopupBtn: {
    backgroundColor: '#ea580c',
    height: 48,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#ea580c',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 3,
  },
  submitTopupBtnText: {
    color: '#ffffff',
    fontSize: 14,
    fontWeight: '900',
    letterSpacing: 0.5,
  },

  /* ── PAYOS MODAL STYLES ── */
  payOSOverlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.7)',
    justifyContent: 'flex-end',
  },
  payOSModalContainer: {
    backgroundColor: '#ffffff',
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    borderWidth: 1.5,
    borderColor: '#fed7aa',
    maxHeight: '92%',
    paddingBottom: 24,
  },
  payOSHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingVertical: 16,
    borderBottomWidth: 1,
    borderBottomColor: '#fed7aa',
  },
  payOSIconPill: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#ea580c',
    alignItems: 'center',
    justifyContent: 'center',
  },
  payOSHeaderTitle: {
    fontSize: 16.5,
    fontWeight: '800',
    color: '#0f172a',
  },
  payOSHeaderSub: {
    fontSize: 12,
    color: '#64748b',
    marginTop: 1,
  },
  payOSCloseBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#fff7ed',
    borderWidth: 1,
    borderColor: '#fed7aa',
    alignItems: 'center',
    justifyContent: 'center',
  },
  payOSScrollContent: {
    padding: 20,
    gap: 16,
  },
  payOSAmountBox: {
    backgroundColor: '#fff7ed',
    borderRadius: 16,
    padding: 16,
    alignItems: 'center',
    borderWidth: 1.5,
    borderColor: '#fed7aa',
  },
  payOSAmountLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: '#9a3412',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  payOSAmountValue: {
    fontSize: 26,
    fontWeight: '900',
    color: '#ea580c',
    marginTop: 4,
  },
  payOSQRCard: {
    backgroundColor: '#ffffff',
    borderRadius: 20,
    padding: 16,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  payOSQRInstruction: {
    fontSize: 13,
    fontWeight: '600',
    color: '#64748b',
    marginBottom: 12,
    textAlign: 'center',
  },
  payOSQRImageWrap: {
    width: 220,
    height: 220,
    borderRadius: 16,
    backgroundColor: '#f8fafc',
    padding: 8,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  payOSQRImage: {
    width: '100%',
    height: '100%',
  },
  payOSQRStatusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 12,
  },
  payOSQRStatusText: {
    fontSize: 12.5,
    fontWeight: '700',
    color: '#ea580c',
  },
  payOSInfoCard: {
    backgroundColor: '#f8fafc',
    borderRadius: 16,
    padding: 14,
    gap: 10,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  payOSInfoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  payOSInfoLabel: {
    fontSize: 12.5,
    color: '#64748b',
    fontWeight: '600',
  },
  payOSInfoValBold: {
    fontSize: 13.5,
    color: '#0f172a',
    fontWeight: '800',
  },
  payOSInfoValMono: {
    fontSize: 14,
    fontWeight: '800',
    color: '#0f172a',
    letterSpacing: 0.5,
  },
  payOSCopyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#ffffff',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  copyTip: {
    fontSize: 11,
    fontWeight: '700',
    color: '#ea580c',
  },
  payOSDescCard: {
    backgroundColor: '#fff7ed',
    borderRadius: 16,
    padding: 14,
    borderWidth: 1.5,
    borderColor: '#fed7aa',
  },
  payOSDescHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  payOSDescLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: '#9a3412',
  },
  payOSDescCopyBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#ffffff',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: '#fed7aa',
  },
  payOSDescBox: {
    backgroundColor: '#ffffff',
    padding: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#fed7aa',
  },
  payOSDescText: {
    fontSize: 13.5,
    fontWeight: '800',
    color: '#0f172a',
    textAlign: 'center',
    letterSpacing: 0.5,
  },
  payOSDescNote: {
    fontSize: 11,
    color: '#9a3412',
    fontStyle: 'italic',
    marginTop: 6,
    lineHeight: 15,
  },
  payOSActionGroup: {
    gap: 12,
    marginTop: 4,
  },
  payOSAutoStatusBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#f0fdf4',
    padding: 12,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#bbf7d0',
  },
  payOSAutoStatusPulse: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: '#dcfce7',
    alignItems: 'center',
    justifyContent: 'center',
  },
  payOSAutoStatusTitle: {
    fontSize: 12.5,
    fontWeight: '800',
    color: '#15803d',
  },
  payOSAutoStatusSub: {
    fontSize: 11,
    color: '#166534',
    marginTop: 2,
    lineHeight: 15,
  },
  payOSCopyAllBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#f8fafc',
    borderWidth: 1.5,
    borderColor: '#e2e8f0',
    height: 46,
    borderRadius: 14,
  },
  payOSCopyAllText: {
    fontSize: 13.5,
    fontWeight: '800',
    color: '#0f172a',
  },
  payOSManualCheckBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#fff7ed',
    borderWidth: 1.5,
    borderColor: '#fed7aa',
    height: 46,
    borderRadius: 14,
  },
  payOSManualCheckText: {
    fontSize: 13.5,
    fontWeight: '800',
    color: '#ea580c',
  },
  payOSOpenBrowserBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    height: 40,
  },
  payOSOpenBrowserText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#ea580c',
    textDecorationLine: 'underline',
  },

  /* ── 9. MODAL CHI TIẾT GIAO DỊCH ── */
  txnDetailModalBox: {
    backgroundColor: '#ffffff',
    borderRadius: 24,
    padding: 20,
    width: '100%',
    maxWidth: 420,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.25,
    shadowRadius: 20,
    elevation: 10,
  },
  detailAmountCard: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#f8fafc',
    borderRadius: 18,
    paddingVertical: 18,
    paddingHorizontal: 16,
    marginVertical: 12,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  detailAmountText: {
    fontSize: 26,
    fontWeight: '900',
    marginBottom: 8,
  },
  detailStatusBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 8,
  },
  detailStatusText: {
    fontSize: 12,
    fontWeight: '800',
  },
  detailRowsWrap: {
    backgroundColor: '#ffffff',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#f1f5f9',
    overflow: 'hidden',
    marginBottom: 16,
  },
  detailRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderBottomWidth: 1,
    borderBottomColor: '#f1f5f9',
  },
  detailRowLabel: {
    fontSize: 12.5,
    color: '#64748b',
    fontWeight: '600',
  },
  detailRowValue: {
    fontSize: 13,
    color: '#0f172a',
    fontWeight: '700',
  },
  detailRowValueBold: {
    fontSize: 13,
    color: '#ea580c',
    fontWeight: '800',
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
  },
  detailDescBox: {
    backgroundColor: '#f8fafc',
    borderRadius: 10,
    padding: 10,
    width: '100%',
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  detailDescText: {
    fontSize: 12.5,
    color: '#334155',
    lineHeight: 18,
    fontWeight: '500',
  },
  detailCloseBtn: {
    backgroundColor: '#ea580c',
    borderRadius: 14,
    paddingVertical: 13,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 4,
    marginBottom: 6,
  },
  detailCloseBtnText: {
    fontSize: 14,
    fontWeight: '800',
    color: '#ffffff',
  },
  // Nút xem chi tiết đơn
  viewDetailLinkBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
    backgroundColor: '#fff7ed',
    gap: 2,
  },
  viewDetailLinkText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#ea580c',
  },
  // Modal xác nhận chuyên nghiệp
  confirmBox: {
    backgroundColor: '#ffffff',
    borderRadius: 24,
    width: '92%',
    maxWidth: 400,
    padding: 22,
    alignItems: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.18,
    shadowRadius: 20,
    elevation: 8,
  },
  confirmIconWrap: {
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: '#fff7ed',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 14,
  },
  confirmTitle: {
    fontSize: 18,
    fontWeight: '800',
    color: '#0f172a',
    textAlign: 'center',
  },
  confirmSub: {
    fontSize: 13,
    color: '#64748b',
    textAlign: 'center',
    marginTop: 6,
    lineHeight: 18,
  },
  confirmCard: {
    width: '100%',
    backgroundColor: '#f8fafc',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    padding: 14,
    marginTop: 16,
  },
  confirmRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  confirmRowLabel: {
    fontSize: 13,
    color: '#64748b',
    fontWeight: '500',
  },
  confirmRowValue: {
    fontSize: 13,
    color: '#0f172a',
    fontWeight: '600',
  },
  confirmRowValueBold: {
    fontSize: 13,
    color: '#0f172a',
    fontWeight: '800',
  },
  confirmAvatarImg: {
    width: 32,
    height: 32,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  confirmDivider: {
    height: 1,
    backgroundColor: '#e2e8f0',
    marginVertical: 10,
  },
  confirmAmountRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  confirmAmountLabel: {
    fontSize: 13.5,
    color: '#0f172a',
    fontWeight: '700',
  },
  confirmAmountValue: {
    fontSize: 18,
    color: '#ea580c',
    fontWeight: '900',
  },
  confirmNoteBox: {
    backgroundColor: '#fffbeb',
    borderRadius: 10,
    padding: 10,
    width: '100%',
    borderWidth: 1,
    borderColor: '#fef3c7',
    marginTop: 12,
  },
  confirmNoteText: {
    fontSize: 11.5,
    color: '#b45309',
    lineHeight: 16,
    fontWeight: '500',
  },
  confirmActionRow: {
    flexDirection: 'row',
    gap: 10,
    width: '100%',
    marginTop: 18,
  },
  confirmCancelBtn: {
    flex: 1,
    backgroundColor: '#f1f5f9',
    borderRadius: 12,
    paddingVertical: 13,
    alignItems: 'center',
    justifyContent: 'center',
  },
  confirmCancelBtnText: {
    fontSize: 13.5,
    fontWeight: '700',
    color: '#475569',
  },
  confirmSubmitBtn: {
    flex: 1.5,
    backgroundColor: '#ea580c',
    borderRadius: 12,
    paddingVertical: 13,
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    gap: 6,
  },
  confirmSubmitBtnText: {
    fontSize: 13.5,
    fontWeight: '800',
    color: '#ffffff',
  },
});