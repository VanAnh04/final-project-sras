import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  Image,
  Alert,
  TextInput,
  Platform,
  ActivityIndicator,
  Modal,
  Keyboard,
  TouchableWithoutFeedback,
  KeyboardAvoidingView,
  Linking,
  PanResponder,
  Animated,
  BackHandler,
} from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter, useLocalSearchParams, useIsFocused, usePathname } from 'expo-router';
import {
  ChevronLeft,
  Pause,
  Play,
  Car,
  Check,
  Wrench,
  CheckCircle2,
  AlertOctagon,
  User,
  FileText,
  Phone,
  PhoneCall,
  MessageCircle,
  Plus,
  Minus,
  X,
  Search,
  Layers,
  FilePlus2,
  DollarSign,
  Truck,
  AlertCircle,
  Clock,
  Calendar,
  Camera,
  Trash2,
} from 'lucide-react-native';
import { rescueApi, RescueRequestDto } from '../../api/rescueApi';
import { garageApi } from '../../api/garageApi';
import { resolveFileUrl } from '../../api/axiosClient';
import { formatVnd } from '../../utils/rescueFee';
import { canFreeCall } from '../../utils/call';
import { callManager } from '../../realtime/callManager';

const BRAND_ORANGE = '#ea580c';
const GREEN = '#16a34a';
const SUB = '#64748b';
const INK = '#0f172a';

const formatDateTime = (iso?: string | null) => {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const MM = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  return `${hh}:${mm} · ${dd}/${MM}/${yyyy}`;
};

interface ChecklistItem {
  id: number;
  title: string;
  sub: string;
  completed: boolean;
  note?: string;
  price?: number;
  status?: string;
  phase?: string;
  approvedBy?: string;
  approvalNote?: string;
  evidencePhotoUrl?: string;
}

interface SwipeableTaskRowProps {
  task: ChecklistItem;
  onToggle: () => void;
  onNoteChange: (val: string) => void;
  onDelete: (task: ChecklistItem) => void;
}

function SwipeableTaskRow({ task, onToggle, onNoteChange, onDelete }: SwipeableTaskRowProps) {
  const translateX = useRef(new Animated.Value(0)).current;
  const [isOpen, setIsOpen] = useState(false);

  const closeSwipe = () => {
    Animated.spring(translateX, {
      toValue: 0,
      useNativeDriver: true,
      bounciness: 4,
    }).start(() => setIsOpen(false));
  };

  const openSwipe = () => {
    Animated.spring(translateX, {
      toValue: -84,
      useNativeDriver: true,
      bounciness: 4,
    }).start(() => setIsOpen(true));
  };

  const panResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => false,
      onMoveShouldSetPanResponder: (_: any, gestureState: any) => {
        // Chỉ nhận diện vuốt ngang khi vuốt rõ ràng sang trái hoặc phải
        return Math.abs(gestureState.dx) > 12 && Math.abs(gestureState.dx) > Math.abs(gestureState.dy) * 1.5;
      },
      onPanResponderMove: (_: any, gestureState: any) => {
        if (isOpen) {
          const newX = Math.min(0, Math.max(-110, -84 + gestureState.dx));
          translateX.setValue(newX);
        } else {
          if (gestureState.dx < 0) {
            const newX = Math.max(-110, gestureState.dx);
            translateX.setValue(newX);
          }
        }
      },
      onPanResponderRelease: (_: any, gestureState: any) => {
        if (isOpen) {
          if (gestureState.dx > 25) {
            closeSwipe();
          } else {
            openSwipe();
          }
        } else {
          if (gestureState.dx < -30) {
            openSwipe();
          } else {
            closeSwipe();
          }
        }
      },
    })
  ).current;

  return (
    <View style={styles.swipeContainer}>
      {/* Nút Xóa đỏ nằm phía sau thẻ khi lướt sang trái */}
      <View style={styles.swipeDeleteActionBox}>
        <TouchableOpacity
          style={styles.swipeDeleteBtn}
          onPress={() => {
            closeSwipe();
            onDelete(task);
          }}
          activeOpacity={0.85}
        >
          <Trash2 size={22} color="#FFFFFF" strokeWidth={2.5} />
          <Text style={styles.swipeDeleteBtnText}>Xóa</Text>
        </TouchableOpacity>
      </View>

      {/* Thẻ hạng mục trượt sang trái khi vuốt */}
      <Animated.View
        style={[
          styles.taskItem,
          { marginBottom: 0 },
          task.completed && styles.taskItemDone,
          { transform: [{ translateX }] },
        ]}
        {...panResponder.panHandlers}
      >
        <TouchableOpacity
          style={[styles.taskCheckbox, task.completed && styles.taskCheckboxDone]}
          onPress={() => {
            if (isOpen) closeSwipe();
            else onToggle();
          }}
          activeOpacity={0.8}
        >
          {task.completed && <Check size={14} color="#FFFFFF" strokeWidth={3} />}
        </TouchableOpacity>

        <View style={{ flex: 1 }}>
          <TouchableOpacity
            onPress={() => {
              if (isOpen) closeSwipe();
              else onToggle();
            }}
            activeOpacity={0.85}
          >
            <Text style={[styles.taskTitle, task.completed && styles.taskTitleDone]}>
              {task.title}
            </Text>
            <Text style={styles.taskSub}>{task.sub}</Text>
            {task.status === 'PENDING' && (
              <View style={styles.pendingBadgeRow}>
                <Text style={styles.pendingBadgeText}>⏳ Chờ khách duyệt (≥500.000đ)</Text>
              </View>
            )}
            {task.status === 'APPROVED' && (
              <View style={styles.approvedBadgeRow}>
                <Text style={styles.approvedBadgeText}>✓ Khách đã duyệt thay thế</Text>
              </View>
            )}
            {task.status === 'REJECTED' && (
              <View style={styles.rejectedBadgeRow}>
                <Text style={styles.rejectedBadgeText}>✕ Khách từ chối thay</Text>
              </View>
            )}
          </TouchableOpacity>

          {!task.completed && (
            <TextInput
              style={styles.taskNoteInput}
              placeholder="Ghi chú thêm tình trạng linh kiện..."
              placeholderTextColor="#94A3B8"
              value={task.note}
              onChangeText={onNoteChange}
            />
          )}
        </View>

        {task.completed && (
          <View style={styles.checkDoneCircle}>
            <Check size={12} color="#16A34A" strokeWidth={3} />
          </View>
        )}
      </Animated.View>
    </View>
  );
}

export default function RepairProgressScreen() {
  const router = useRouter();
  const pathname = usePathname();
  const isFocused = useIsFocused();
  const params = useLocalSearchParams<{
    id?: string;
    selectedServices?: string;
    photoUri?: string;
    fromOwner?: string;
    from?: string;
  }>();
  const requestId = params.id ? parseInt(params.id, 10) : NaN;
  const isOwnerOrigin = params.fromOwner === '1' || pathname.startsWith('/garage-owner');
  const orderDetailPath = isOwnerOrigin ? '/garage-owner/order-detail' : '/garage-staff/order-detail';
  const fallbackHomePath = isOwnerOrigin ? '/garage-owner/orders' : '/garage-staff/home';

  useEffect(() => {
    if (!isFocused || !isOwnerOrigin || !Number.isFinite(requestId)) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      router.replace({
        pathname: '/garage-owner/order-detail',
        params: { id: String(requestId) },
      } as any);
      return true;
    });
    return () => sub.remove();
  }, [isFocused, isOwnerOrigin, requestId, router]);

  const [job, setJob] = useState<RescueRequestDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [seconds, setSeconds] = useState(0);
  const [timerRunning, setTimerRunning] = useState(false);
  const [isManuallyPaused, setIsManuallyPaused] = useState(false);

  // Danh sách công việc cần làm
  const [tasks, setTasks] = useState<ChecklistItem[]>([]);

  const pendingTasks = useMemo(() => tasks.filter((t) => t.status === 'PENDING'), [tasks]);
  const totalPendingAmount = useMemo(
    () => pendingTasks.reduce((sum, item) => sum + (item.price || 0), 0),
    [pendingTasks]
  );

  // Modal xử lý các hạng mục phát sinh chưa được duyệt (Hướng 2 & Hướng 3)
  const [pendingResolutionModalVisible, setPendingResolutionModalVisible] = useState(false);
  const [pendingModalStep, setPendingModalStep] = useState<'LIST' | 'CONFIRM' | 'REJECT'>('LIST');
  const [selectedPendingItem, setSelectedPendingItem] = useState<ChecklistItem | null>(null);
  const [confirmEvidencePhoto, setConfirmEvidencePhoto] = useState<string | null>(null);
  const [confirmNote, setConfirmNote] = useState('Khách đồng ý trực tiếp / qua điện thoại');
  const [submittingPendingAction, setSubmittingPendingAction] = useState(false);

  // Modal hẹn giờ bàn giao xe tại garage
  const [etaModalVisible, setEtaModalVisible] = useState(false);
  const [updatingEta, setUpdatingEta] = useState(false);

  const submitEta = async (targetDate: Date) => {
    try {
      setUpdatingEta(true);
      const updated = await rescueApi.updateEstimatedCompletion(requestId, {
        estimatedCompletionAt: targetDate.toISOString(),
      });
      if (updated) {
        setJob(updated);
      }
      setEtaModalVisible(false);
      setConfirmModal({
        visible: true,
        title: 'Đã hẹn giờ bàn giao xe',
        message: `Đã cập nhật giờ dự kiến bàn giao: ${formatDateTime(targetDate.toISOString())}. Khách hàng đã được gửi thông báo trên ứng dụng.`,
        type: 'success',
      });
    } catch (err: any) {
      setConfirmModal({
        visible: true,
        title: 'Lỗi cập nhật',
        message: err?.response?.data?.message || err?.message || 'Không thể cập nhật giờ hẹn lúc này.',
        type: 'error',
      });
    } finally {
      setUpdatingEta(false);
    }
  };

  // Trạng thái tự chọn ngày giờ (mặc định bắt đầu từ Ngày mai)
  const [customDaysAhead, setCustomDaysAhead] = useState(1);
  const [customHour, setCustomHour] = useState(17);
  const [customMinute, setCustomMinute] = useState(0);

  const handleSetEtaFixed = (daysAhead: number, targetHour: number, targetMinute: number = 0) => {
    const target = new Date();
    target.setDate(target.getDate() + daysAhead);
    target.setHours(targetHour, targetMinute, 0, 0);
    submitEta(target);
  };

  const getDateChipLabel = (daysAhead: number) => {
    const d = new Date();
    d.setDate(d.getDate() + daysAhead);
    const day = String(d.getDate()).padStart(2, '0');
    const month = String(d.getMonth() + 1).padStart(2, '0');
    if (daysAhead === 1) return `Ngày mai\n${day}/${month}`;
    if (daysAhead === 2) return `Ngày mốt\n${day}/${month}`;
    return `+${daysAhead} ngày\n${day}/${month}`;
  };

  const getFullCustomEtaLabel = () => {
    const d = new Date();
    d.setDate(d.getDate() + customDaysAhead);
    const day = String(d.getDate()).padStart(2, '0');
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const year = d.getFullYear();
    const hh = String(customHour).padStart(2, '0');
    const mm = String(customMinute).padStart(2, '0');
    return `${hh}:${mm} · ${day}/${month}/${year}`;
  };

  // Modal thêm hạng mục phát sinh
  const [addItemModalVisible, setAddItemModalVisible] = useState(false);
  const [addItemMode, setAddItemMode] = useState<'CUSTOM' | 'CATALOG'>('CATALOG');
  const [customName, setCustomName] = useState('');
  const [customPrice, setCustomPrice] = useState('');
  const [customNote, setCustomNote] = useState('');
  const [selectedCatalogItems, setSelectedCatalogItems] = useState<any[]>([]);
  const [catalogNote, setCatalogNote] = useState('');
  const [submittingItem, setSubmittingItem] = useState(false);

  const totalSelectedCatalogPrice = useMemo(() => {
    return selectedCatalogItems.reduce((sum, item) => sum + (item.price || 0), 0);
  }, [selectedCatalogItems]);

  const toggleCatalogItem = (srv: any) => {
    setSelectedCatalogItems((prev) => {
      const exists = prev.some((it) => it.id === srv.id);
      if (exists) {
        return prev.filter((it) => it.id !== srv.id);
      }
      return [...prev, srv];
    });
  };

  // Danh mục dịch vụ hệ thống & gara
  const [catalogServices, setCatalogServices] = useState<any[]>([]);
  const [categories, setCategories] = useState<any[]>([]);
  const [selectedCategoryId, setSelectedCategoryId] = useState<number | null>(null);
  const [searchCatalogQuery, setSearchCatalogQuery] = useState('');
  const [loadingCatalog, setLoadingCatalog] = useState(false);

  const isTow =
    job?.quoteType === 'TOW' ||
    job?.status === 'TOW_TO_GARAGE' ||
    job?.isTowing === true ||
    (job?.towingFee != null && job.towingFee > 0);

  // Modal thông báo & xác nhận màu cam đồng bộ
  const [confirmModal, setConfirmModal] = useState<{
    visible: boolean;
    title: string;
    message: string;
    type?: 'confirm' | 'success' | 'warn' | 'error';
    icon?: 'delete' | 'warn' | 'check';
    confirmText?: string;
    cancelText?: string;
    onConfirm?: () => void;
    onCancel?: () => void;
  }>({ visible: false, title: '', message: '' });

  // 1. Nạp chi tiết đơn cứu hộ từ API & Polling liên tục kiểm tra phản hồi của khách
  useEffect(() => {
    if (!isFocused) return;
    if (Number.isNaN(requestId)) {
      setLoading(false);
      return;
    }
    let alive = true;
    let interval: ReturnType<typeof setInterval> | null = null;

    const checkJobStatus = async () => {
      try {
        const res = await rescueApi.getOne(requestId);
        if (!alive) return;
        setJob(res);

        // Trường hợp 0: Đơn đã HOÀN THÀNH hoặc ĐÃ THANH TOÁN XONG -> chuyển ngay sang màn chi tiết đơn
        if (
          res.status === 'COMPLETED' ||
          res.status === 'PAID' ||
          res.status === 'RATED' ||
          res.status === 'CANCELLED'
        ) {
          alive = false;
          if (interval) clearInterval(interval);
          setTimerRunning(false);
          const isTowRes =
            res.quoteType === 'TOW' ||
            res.isTowing === true ||
            (res.towingFee != null && res.towingFee > 0);
          router.replace({
            pathname: orderDetailPath as any,
            params: {
              id: String(requestId),
              ...(!isOwnerOrigin && (isTowRes || params.from === 'workshop') ? { from: 'workshop' } : {}),
            },
          });
          return;
        }

        // Trường hợp 1: Khách hàng TỪ CHỐI sửa chữa
        const isDeclined =
          res.quoteStatus === 'DECLINED' ||
          res.status === 'DECLINED' ||
          (res.status === 'AWAITING_PAYMENT' && res.quoteStatus !== 'ACCEPTED' && res.quoteStatus !== 'APPROVED');

        if (isDeclined) {
          alive = false;
          if (interval) clearInterval(interval);
          setTimerRunning(false);
          router.replace(fallbackHomePath as any);
          return;
        }

        // Trường hợp 2: Khách hàng ĐÃ ĐỒNG Ý sửa chữa (REPAIRING_ONSITE, TOW_TO_GARAGE hoặc quoteStatus === 'ACCEPTED' / 'APPROVED')
        const isAppr =
          res.status === 'REPAIRING_ONSITE' ||
          res.status === 'TOW_TO_GARAGE' ||
          res.quoteStatus === 'ACCEPTED' ||
          res.quoteStatus === 'APPROVED' ||
          res.status === 'TOWING';

        // Nếu là đơn kéo xe về garage (isTow): KHÔNG CHẠY TIMER
        const isTowOrder =
          res.quoteType === 'TOW' ||
          res.status === 'TOW_TO_GARAGE' ||
          res.isTowing === true ||
          (res.towingFee != null && res.towingFee > 0);

        if (isTowOrder) {
          setTimerRunning(false);
        } else if (isAppr) {
          setTimerRunning(isManuallyPaused ? false : true);
        } else {
          setTimerRunning(false);
        }

        // Tự động đồng bộ các hạng mục từ DB
        if (Array.isArray(res.repairItems) && res.repairItems.length > 0) {
          setTasks((prev) => {
            return res.repairItems!.map((s: any, idx: number) => {
              const existing = prev.find((p) => p.id === s.id);
              let statusLabel = 'Dự kiến';
              if (s.status === 'APPROVED') {
                statusLabel = s.approvedBy === 'STAFF_VERIFIED' ? 'Đã duyệt (Thỏa thuận)' : 'Khách đã duyệt';
              } else if (s.status === 'PENDING') {
                statusLabel = 'Chờ khách duyệt';
              } else if (s.status === 'REJECTED') {
                statusLabel = s.approvedBy === 'STAFF_REJECTED' ? 'Gara hủy bỏ' : 'Khách từ chối';
              }

              return {
                id: s.id || idx + 1,
                title: s.name,
                sub: `Đơn giá: ${formatVnd(s.price)} · ${statusLabel}`,
                completed: existing ? existing.completed : false,
                note: existing?.note || s.note || '',
                price: s.price,
                status: s.status,
                phase: s.phase,
                approvedBy: s.approvedBy,
                approvalNote: s.approvalNote,
                evidencePhotoUrl: s.evidencePhotoUrl,
              };
            });
          });
        }
      } catch (err) {
        console.warn('Lỗi nạp đơn trong tiến trình sửa chữa:', err);
      } finally {
        if (alive) setLoading(false);
      }
    };

    checkJobStatus();
    if (alive) {
      interval = setInterval(checkJobStatus, 3500);
    }

    return () => {
      alive = false;
      if (interval) clearInterval(interval);
    };
  }, [isFocused, requestId, isManuallyPaused]);

  // 2. Nạp các hạng mục công việc ban đầu từ params
  useEffect(() => {
    if (params.selectedServices) {
      try {
        const parsed = JSON.parse(params.selectedServices);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const mapped: ChecklistItem[] = parsed.map((s: any, idx: number) => ({
            id: s.id || idx + 1,
            title: s.name,
            sub: `Đơn giá: ${formatVnd(s.price)} · Hạng mục đã chọn`,
            completed: false,
            note: '',
            price: s.price,
          }));
          setTasks(mapped);
          return;
        }
      } catch (e) {
        console.warn('Lỗi parse selectedServices:', e);
      }
    }
  }, [params.selectedServices]);

  // Đếm giờ sửa chữa tại chỗ (chỉ chạy khi màn hình đang focus và timerRunning === true)
  useEffect(() => {
    let interval: any = null;
    if (isFocused && timerRunning) {
      interval = setInterval(() => {
        setSeconds((prev) => prev + 1);
      }, 1000);
    }
    return () => {
      if (interval) clearInterval(interval);
    };
  }, [isFocused, timerRunning]);

  const formatTimer = (sec: number) => {
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  const toggleTask = (id: number) => {
    setTasks((prev) =>
      prev.map((t) => (t.id === id ? { ...t, completed: !t.completed } : t))
    );
  };

  const handleDeleteTask = (task: ChecklistItem) => {
    setConfirmModal({
      visible: true,
      title: 'Xóa hạng mục này?',
      message: `Bạn có chắc chắn muốn xóa "${task.title}" khỏi danh sách sửa chữa không? Tiền của mục này sẽ được khấu trừ lại khỏi hóa đơn.`,
      type: 'confirm',
      icon: 'delete',
      confirmText: 'Xóa ngay',
      cancelText: 'Giữ lại',
      onConfirm: async () => {
        setConfirmModal((prev) => ({ ...prev, visible: false }));
        try {
          // Xóa ngay trên local UI
          setTasks((prev) => prev.filter((t) => t.id !== task.id));

          if (task.id && !Number.isNaN(requestId)) {
            const updated = await rescueApi.deleteRepairItem(requestId, task.id);
            if (updated) {
              setJob(updated);
            }
          }
        } catch (err: any) {
          console.warn('Lỗi khi xóa hạng mục:', err);
          try {
            const ref = await rescueApi.getOne(requestId);
            if (ref) setJob(ref);
          } catch {}
          setConfirmModal({
            visible: true,
            title: 'Lỗi xóa hạng mục',
            message: err?.response?.data?.message || err?.message || 'Không thể xóa hạng mục này lúc này.',
            type: 'error',
          });
        }
      },
    });
  };

  const completedCount = tasks.filter((t) => t.completed).length;

  // Kiểm tra khách đã duyệt báo giá chưa
  const isApproved =
    job?.status === 'REPAIRING_ONSITE' ||
    job?.status === 'TOW_TO_GARAGE' ||
    job?.status === 'TOWING' ||
    job?.quoteStatus === 'ACCEPTED' ||
    job?.quoteStatus === 'APPROVED' ||
    isTow;

  // ── MỞ MODAL THÊM HẠNG MỤC PHÁT SINH ──
  const openAddItemModal = async () => {
    setAddItemModalVisible(true);
    setSelectedCatalogItems([]);
    setCatalogNote('');
    if (catalogServices.length === 0) {
      try {
        setLoadingCatalog(true);
        const [catsRes, srvRes, garageSrvRes] = await Promise.all([
          garageApi.listCategories().catch(() => []),
          garageApi.listServices().catch(() => []),
          garageApi.listGarageServices().catch(() => []),
        ]);

        const rawCategories: any[] = Array.isArray(catsRes) ? catsRes : [];
        const rawServices: any[] = (Array.isArray(garageSrvRes) && garageSrvRes.length > 0)
          ? garageSrvRes
          : (Array.isArray(srvRes) ? srvRes : []);

        setCategories(rawCategories);

        if (rawServices.length > 0) {
          const mapped = rawServices
            .filter((item: any) => item.isActive !== false)
            .map((item: any) => {
              const name = item.serviceName || item.name || 'Dịch vụ sửa chữa';
              const price = item.price || item.minPrice || item.maxPrice || 200000;
              return {
                id: item.serviceId || item.id,
                name,
                price,
                minPrice: item.minPrice,
                maxPrice: item.maxPrice,
                code: item.serviceCode || item.code,
                categoryId: item.categoryId || (item.category ? item.category.id : undefined),
                categoryName: item.categoryName || (item.category ? item.category.name : undefined),
                unit: item.unit,
              };
            });
          setCatalogServices(mapped);
        } else {
          // Fallback danh mục sửa chữa phong phú tại garage
          setCatalogServices([
            { id: 101, name: 'Vá lốp xe lưu động / tại xưởng', price: 120000, categoryId: 1, categoryName: 'Cứu hộ lốp & Bánh xe' },
            { id: 102, name: 'Thay lốp xe dự phòng', price: 250000, categoryId: 1, categoryName: 'Cứu hộ lốp & Bánh xe' },
            { id: 103, name: 'Kích bình ắc quy 12V', price: 180000, categoryId: 2, categoryName: 'Điện & Ắc quy' },
            { id: 104, name: 'Thay bình ắc quy mới', price: 850000, categoryId: 2, categoryName: 'Điện & Ắc quy' },
            { id: 105, name: 'Thay bugi đánh lửa xe', price: 150000, categoryId: 3, categoryName: 'Động cơ & Nhiên liệu' },
            { id: 106, name: 'Thay dầu nhớt động cơ & lọc nhớt', price: 280000, categoryId: 3, categoryName: 'Động cơ & Nhiên liệu' },
            { id: 107, name: 'Căn chỉnh & thay má phanh', price: 320000, categoryId: 4, categoryName: 'Hệ thống phanh' },
            { id: 108, name: 'Thay dây curoa / xích tải', price: 350000, categoryId: 3, categoryName: 'Động cơ & Nhiên liệu' },
            { id: 109, name: 'Cân chỉnh thước lái / giảm xóc', price: 400000, categoryId: 4, categoryName: 'Khung gầm & Giảm xóc' },
          ]);
        }
      } catch (e) {
        console.warn('Lỗi tải danh mục dịch vụ:', e);
      } finally {
        setLoadingCatalog(false);
      }
    }
  };

  // 1. Xác nhận thêm từ Menu Dịch vụ có sẵn (Hỗ trợ chọn nhiều mục cùng lúc)
  const handleAddCatalogItem = async () => {
    Keyboard.dismiss();
    if (selectedCatalogItems.length === 0) {
      setConfirmModal({
        visible: true,
        title: 'Chưa chọn dịch vụ',
        message: 'Vui lòng nhấn chọn ít nhất một dịch vụ từ danh mục dịch vụ bên dưới.',
        type: 'warn',
      });
      return;
    }

    try {
      setSubmittingItem(true);
      let lastUpdated: any = null;
      const newItems: ChecklistItem[] = [];

      for (let i = 0; i < selectedCatalogItems.length; i++) {
        const item = selectedCatalogItems[i];
        const name = item.name;
        const price = item.price;
        const updated = await rescueApi.addRepairItem(requestId, {
          name,
          price,
          quantity: 1,
          serviceId: item.id,
          note: catalogNote.trim() || undefined,
        });
        if (updated) {
          lastUpdated = updated;
        }

        newItems.push({
          id: Date.now() + i,
          title: name,
          sub: `Đơn giá: ${formatVnd(price)} · Menu dịch vụ có sẵn`,
          completed: false,
          note: catalogNote.trim(),
          price,
        });
      }

      // Thêm các hạng mục vào checklist trên màn hình
      setTasks((prev) => [...prev, ...newItems]);

      if (lastUpdated) {
        setJob(lastUpdated);
      }

      const count = selectedCatalogItems.length;
      const totalPrice = totalSelectedCatalogPrice;

      setAddItemModalVisible(false);
      setSelectedCatalogItems([]);
      setCatalogNote('');

      setConfirmModal({
        visible: true,
        title: 'Đã thêm dịch vụ',
        message:
          count === 1
            ? `Đã bổ sung "${selectedCatalogItems[0]?.name}" (+${formatVnd(totalPrice)}) từ danh mục vào đơn sửa chữa.`
            : `Đã bổ sung ${count} dịch vụ (+${formatVnd(totalPrice)}) từ danh mục vào đơn sửa chữa.`,
        type: 'success',
      });
    } catch (e: any) {
      setConfirmModal({
        visible: true,
        title: 'Lỗi thêm dịch vụ',
        message: e?.response?.data?.message || e?.message || 'Không thể thêm dịch vụ lúc này.',
        type: 'error',
      });
    } finally {
      setSubmittingItem(false);
    }
  };

  // 2. Xác nhận thêm hạng mục tự ghi chú & tự gõ giá
  const handleConfirmCustomItem = async () => {
    Keyboard.dismiss();
    const name = customName.trim();
    const priceNum = parseInt(customPrice.replace(/\D/g, ''), 10) || 0;
    if (!name) {
      setConfirmModal({
        visible: true,
        title: 'Thiếu thông tin',
        message: 'Vui lòng nhập tên công việc hoặc linh kiện cần sửa chữa.',
        type: 'warn',
      });
      return;
    }
    if (priceNum <= 0) {
      setConfirmModal({
        visible: true,
        title: 'Thiếu thông tin',
        message: 'Vui lòng nhập chi phí sửa chữa / đơn giá hợp lệ.',
        type: 'warn',
      });
      return;
    }

    try {
      setSubmittingItem(true);
      const updated = await rescueApi.addRepairItem(requestId, {
        name,
        price: priceNum,
        quantity: 1,
        note: customNote.trim() || undefined,
      });

      // Thêm ngay vào checklist trên màn hình
      const newItem: ChecklistItem = {
        id: Date.now(),
        title: name,
        sub: `Đơn giá: ${formatVnd(priceNum)} · Tự ghi chú phát sinh`,
        completed: false,
        note: customNote.trim(),
        price: priceNum,
      };
      setTasks((prev) => [...prev, newItem]);

      if (updated) {
        setJob(updated);
      }

      setAddItemModalVisible(false);
      setCustomName('');
      setCustomPrice('');
      setCustomNote('');

      setConfirmModal({
        visible: true,
        title: 'Đã thêm hạng mục',
        message: `Đã bổ sung "${name}" (+${formatVnd(priceNum)}) vào đơn sửa chữa.`,
        type: 'success',
      });
    } catch (e: any) {
      setConfirmModal({
        visible: true,
        title: 'Lỗi thêm hạng mục',
        message: e?.response?.data?.message || e?.message || 'Không thể thêm hạng mục lúc này.',
        type: 'error',
      });
    } finally {
      setSubmittingItem(false);
    }
  };

  // ── HOÀN THÀNH SỬA CHỮA ──
  const handleFinishRepair = () => {
    if (!isApproved) {
      setConfirmModal({
        visible: true,
        title: 'Khách chưa duyệt báo giá',
        message: 'Khách hàng chưa đồng ý báo giá sửa xe. Bạn chưa thể hoàn tất sửa chữa khi khách chưa đồng ý.',
        type: 'warn',
        confirmText: 'Đã hiểu',
      });
      return;
    }

    // Kiểm tra các hạng mục phát sinh còn treo PENDING (chưa duyệt)
    const pendingItems = tasks.filter((t) => t.status === 'PENDING');
    if (pendingItems.length > 0) {
      setPendingResolutionModalVisible(true);
      return;
    }

    const uncompleted = tasks.filter((t) => !t.completed);
    if (uncompleted.length > 0) {
      setConfirmModal({
        visible: true,
        title: 'Chưa tích hoàn tất',
        message: `Còn ${uncompleted.length} hạng mục chưa được đánh dấu hoàn thành. Bạn có chắc chắn muốn xác nhận xong toàn bộ để mời khách nhận xe?`,
        type: 'confirm',
        icon: 'warn',
        cancelText: 'Kiểm tra lại',
        confirmText: 'Vẫn hoàn thành',
        onConfirm: () => {
          setConfirmModal((prev) => ({ ...prev, visible: false }));
          submitCompletion();
        },
      });
      return;
    }

    setConfirmModal({
      visible: true,
      title: 'Xác nhận hoàn thành sửa chữa?',
      message: isTow
        ? 'Bạn có chắc chắn đã sửa chữa hoàn tất xe tại garage? Hệ thống sẽ cập nhật trạng thái đơn thành COMPLETED và thông báo mời khách hàng đến nhận xe và thanh toán.'
        : 'Bạn có chắc chắn đã hoàn thành sửa chữa phương tiện? Hệ thống sẽ gửi yêu cầu thanh toán đến khách hàng.',
      type: 'confirm',
      icon: 'check',
      cancelText: 'Kiểm tra lại',
      confirmText: 'Xác nhận hoàn thành',
      onConfirm: () => {
        setConfirmModal((prev) => ({ ...prev, visible: false }));
        submitCompletion();
      },
    });
  };

  const takeProofPhoto = async () => {
    try {
      const { status } = await ImagePicker.requestCameraPermissionsAsync();
      if (status !== 'granted') {
        Alert.alert('Cần cấp quyền', 'Vui lòng cho phép ứng dụng truy cập máy ảnh để chụp ảnh phụ tùng');
        return;
      }
      const res = await ImagePicker.launchCameraAsync({ quality: 0.7 });
      if (!res.canceled && res.assets && res.assets[0]?.uri) {
        setConfirmEvidencePhoto(res.assets[0].uri);
      }
    } catch (err: any) {
      console.warn('Lỗi mở máy ảnh:', err);
    }
  };

  const pickProofPhoto = async () => {
    try {
      const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (status !== 'granted') {
        Alert.alert('Cần cấp quyền', 'Vui lòng cho phép ứng dụng truy cập thư viện ảnh');
        return;
      }
      const res = await ImagePicker.launchImageLibraryAsync({ quality: 0.7 });
      if (!res.canceled && res.assets && res.assets[0]?.uri) {
        setConfirmEvidencePhoto(res.assets[0].uri);
      }
    } catch (err: any) {
      console.warn('Lỗi mở thư viện:', err);
    }
  };

  const submitStaffConfirm = async () => {
    if (!Number.isFinite(requestId)) return;
    try {
      setSubmittingPendingAction(true);
      let uploadedUrl: string | undefined = undefined;
      if (confirmEvidencePhoto) {
        try {
          uploadedUrl = await rescueApi.uploadPhoto(confirmEvidencePhoto);
        } catch (uploadErr) {
          console.warn('Lỗi tải ảnh lên:', uploadErr);
        }
      }
      const notePayload = confirmNote.trim() || 'Khách hàng đã đồng ý trực tiếp / qua điện thoại';
      let updated: any;
      if (selectedPendingItem) {
        updated = await rescueApi.staffConfirmRepairItem(requestId, selectedPendingItem.id, {
          note: notePayload,
          evidencePhotoUrl: uploadedUrl,
        });
      } else {
        updated = await rescueApi.staffConfirmAllRepairItems(requestId, {
          note: notePayload,
          evidencePhotoUrl: uploadedUrl,
        });
      }
      setJob(updated);
      setPendingModalStep('LIST');
      setConfirmEvidencePhoto(null);
      setConfirmNote('Khách đồng ý trực tiếp / qua điện thoại');
      setSelectedPendingItem(null);

      const remainingPending = (updated.repairItems || []).filter((i: any) => i.status === 'PENDING');
      if (remainingPending.length === 0) {
        setPendingResolutionModalVisible(false);
      }
    } catch (e: any) {
      Alert.alert('Lỗi', e?.response?.data?.message || e?.message || 'Không thể xác nhận phụ tùng');
    } finally {
      setSubmittingPendingAction(false);
    }
  };

  const confirmStaffReject = async () => {
    if (!Number.isFinite(requestId)) return;
    try {
      setSubmittingPendingAction(true);
      const notePayload = 'Gara hủy bỏ / khách không thay thế';
      let updated: any;
      if (selectedPendingItem) {
        updated = await rescueApi.staffRejectRepairItem(requestId, selectedPendingItem.id, {
          note: notePayload,
        });
      } else {
        updated = await rescueApi.staffRejectAllRepairItems(requestId, {
          note: notePayload,
        });
      }
      setJob(updated);
      setPendingModalStep('LIST');
      setSelectedPendingItem(null);

      const remainingPending = (updated.repairItems || []).filter((i: any) => i.status === 'PENDING');
      if (remainingPending.length === 0) {
        setPendingResolutionModalVisible(false);
      }
    } catch (e: any) {
      Alert.alert('Lỗi', e?.response?.data?.message || e?.message || 'Không thể hủy hạng mục');
    } finally {
      setSubmittingPendingAction(false);
    }
  };

  const callCustomerPhone = () => {
    const phone = job?.customer?.phone;
    if (phone) {
      setPendingResolutionModalVisible(false);
      Linking.openURL(`tel:${phone}`);
    } else {
      Alert.alert('Thông báo', 'Đơn hàng chưa có số điện thoại khách hàng.');
    }
  };

  const freeCallCustomer = () => {
    if (!requestId) return;
    setPendingResolutionModalVisible(false);
    setTimeout(() => {
      callManager.startCall({
        rescueRequestId: requestId,
        peer: 'CUSTOMER',
        peerName: job?.customer?.name || 'Khách hàng',
        peerAvatarUrl: job?.customer?.avatarUrl ?? undefined,
      });
    }, 150);
  };

  const openCustomerChat = () => {
    setPendingResolutionModalVisible(false);
    setTimeout(() => {
      router.push({
        pathname: '/chat',
        params: {
          requestId: String(requestId),
          peer: 'CUSTOMER',
          peerName: job?.customer?.name || 'Khách hàng',
          peerPhone: job?.customer?.phone || '',
          peerRole: 'Khách hàng',
          peerAvatar: job?.customer?.avatarUrl ?? '',
        },
      } as any);
    }, 150);
  };

  const submitCompletion = async () => {
    try {
      if (Number.isFinite(requestId)) {
        await rescueApi.advance(requestId, 'COMPLETED');
      }
      if (isOwnerOrigin || isTow) {
        router.replace({
          pathname: orderDetailPath as any,
          params: {
            id: String(requestId),
            ...(!isOwnerOrigin && isTow ? { from: 'workshop' } : {}),
          },
        });
      } else {
        router.replace('/garage-staff/home');
      }
    } catch (e: any) {
      setConfirmModal({
        visible: true,
        title: 'Lỗi hoàn tất',
        message: e?.response?.data?.message || e?.message || 'Không thể cập nhật trạng thái lúc này.',
        type: 'error',
      });
    }
  };

  const submitCompletionWithCash = async () => {
    try {
      if (Number.isFinite(requestId)) {
        await rescueApi.confirmCash(requestId);
      }
      router.replace({
        pathname: orderDetailPath as any,
        params: { id: String(requestId) },
      });
    } catch (e: any) {
      setConfirmModal({
        visible: true,
        title: 'Lỗi xác nhận tiền mặt',
        message: e?.response?.data?.message || e?.message || 'Không thể xác nhận tiền mặt lúc này.',
        type: 'error',
      });
    }
  };

  // Thông tin xe & khách hàng
  const customerName = job?.customer?.name || 'Khách hàng';
  const customerPhone = job?.customer?.phone || '';
  const vehicleName = job?.vehicleType === 'CAR' ? 'Ô tô' : 'Xe máy';
  const orderCode = job?.code ? `#${job.code}` : `#TK-${requestId || '88291'}`;

  const evidencePhoto =
    params.photoUri ||
    (job?.diagnosisPhotos && job.diagnosisPhotos.length > 0
      ? resolveFileUrl(job.diagnosisPhotos[0])
      : null);

  // Bóc tách chi tiết từng loại chi phí minh bạch
  const inspectionFee = job?.inspectionFee ?? job?.rescueFee ?? 0;
  const towingFee = job?.towingFee ?? 0;
  const repairFee =
    job?.serviceFee ??
    job?.repairFee ??
    tasks.reduce((sum, t) => sum + (t.price || 0), 0);
  const hasPaidDeposit = Boolean(
    job?.depositRequired &&
    (job?.depositStatus === 'PAID' || job?.depositStatus === 'TRANSFERRED_TO_GARAGE')
  );
  const depositDeduction = hasPaidDeposit ? (job?.depositAmount || 50000) : 0;
  const grossGrandTotal = inspectionFee + (isTow ? towingFee : 0) + repairFee;
  const calculatedGrandTotal =
    job?.totalAmount ?? Math.max(0, grossGrandTotal - depositDeduction);
  const grandTotalFee = calculatedGrandTotal;

  // Lọc catalog theo category và từ khóa
  const filteredCatalog = catalogServices.filter((srv) => {
    const matchCat = !selectedCategoryId || srv.categoryId === selectedCategoryId;
    const matchQ = !searchCatalogQuery.trim() || srv.name?.toLowerCase().includes(searchCatalogQuery.toLowerCase());
    return matchCat && matchQ;
  });

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'bottom']}>
      {/* Header */}
      <View style={styles.header}>
        <TouchableOpacity
          onPress={() => {
            if (isOwnerOrigin && Number.isFinite(requestId)) {
              router.replace({
                pathname: '/garage-owner/order-detail',
                params: { id: String(requestId) },
              } as any);
            } else if (params.from === 'workshop') {
              router.replace({
                pathname: '/garage-staff/tasks',
                params: { tab: 'WORKSHOP' },
              } as any);
            } else {
              router.back();
            }
          }}
          style={styles.backBtn}
        >
          <ChevronLeft size={24} color="#1E293B" />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>
          {isTow ? 'Tiến Độ Sửa Chữa Tại Garage' : 'Thực Hiện Sửa Chữa Tại Chỗ'}
        </Text>
        <View style={{ width: 24 }} />
      </View>

      <ScrollView style={styles.container} contentContainerStyle={{ paddingBottom: 110 }}>
        {/* ── CARD TRẠNG THÁI: LOGIC KÉO VỀ GARA ĐÃ BỎ TIMER ── */}
        {isTow ? (
          <View style={styles.towWorkshopCard}>
            <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 6 }}>
              <Text style={{ fontSize: 20 }}>🚚</Text>
              <Text style={styles.towWorkshopTitle}>ĐANG SỬA CHỮA TẠI GARAGE</Text>
            </View>
            <Text style={styles.towWorkshopDesc}>
              Phương tiện đã được kéo về garage an toàn. Thợ đang tiến hành sửa chữa tại xưởng.
              {job?.towingReason ? `\nLý do kéo xe: ${job.towingReason}` : ''}
            </Text>
          </View>
        ) : null}

        {/* ── BẢNG KÊ CHI TIẾT TỪNG LOẠI TIỀN HIỆN TẠI (MINH BẠCH, RÕ RÀNG) ── */}
        <View style={styles.feeBreakdownCard}>
          <View style={styles.feeBreakdownHeader}>
            <View style={{ flexDirection: 'row', alignItems: 'center' }}>
              <DollarSign size={18} color={BRAND_ORANGE} style={{ marginRight: 6 }} />
              <Text style={styles.feeBreakdownTitle}>BẢNG CHI PHÍ HIỆN TẠI</Text>
            </View>
            <View style={styles.feeBadgeLive}>
              <Text style={styles.feeBadgeLiveText}>Tạm tính</Text>
            </View>
          </View>

          {/* 1. Phí di chuyển đến / kiểm tra xe */}
          <View style={styles.feeDetailRow}>
            <View style={{ flex: 1, paddingRight: 8 }}>
              <Text style={styles.feeDetailLabel}>📍 Phí di chuyển & kiểm tra</Text>
              <Text style={styles.feeDetailSub}>Cước thợ đến hiện trường & thẩm định ban đầu</Text>
            </View>
            <Text style={styles.feeDetailVal}>{formatVnd(inspectionFee)}</Text>
          </View>

          {/* 2. Cước kéo xe về garage (nếu có) */}
          {(isTow || towingFee > 0) && (
            <View style={styles.feeDetailRow}>
              <View style={{ flex: 1, paddingRight: 8 }}>
                <Text style={styles.feeDetailLabel}>🚚 Cước kéo xe về garage</Text>
                <Text style={styles.feeDetailSub}>
                  {job?.towingReason ? `Lý do: ${job.towingReason}` : 'Cước xe kéo chuyên dụng về xưởng'}
                </Text>
              </View>
              <Text style={[styles.feeDetailVal, { color: '#c2410c' }]}>{formatVnd(towingFee)}</Text>
            </View>
          )}

          {/* 3. Phí sửa chữa & phụ tùng */}
          <View style={styles.feeDetailRow}>
            <View style={{ flex: 1, paddingRight: 8 }}>
              <Text style={styles.feeDetailLabel}>🛠️ Phí sửa chữa & phụ tùng</Text>
              <Text style={styles.feeDetailSub}>
                Gồm {tasks.length} hạng mục ({tasks.filter((t) => t.completed).length}/{tasks.length} hoàn thành)
              </Text>
            </View>
            <Text style={styles.feeDetailVal}>{formatVnd(repairFee)}</Text>
          </View>

          {/* Vạch kẻ phân cách */}
          <View style={styles.feeDivider} />

          {hasPaidDeposit ? (
            <>
              <View style={[styles.feeDetailRow, { marginBottom: 6 }]}>
                <View style={{ flex: 1, paddingRight: 8 }}>
                  <Text style={styles.feeDetailLabel}>💰 Tổng giá trị dịch vụ (Gara nhận đủ)</Text>
                </View>
                <Text style={styles.feeDetailVal}>{formatVnd(grossGrandTotal)}</Text>
              </View>
              <View
                style={[
                  styles.feeDetailRow,
                  {
                    backgroundColor: '#f0fdf4',
                    padding: 10,
                    borderRadius: 10,
                    borderWidth: 1,
                    borderColor: '#86efac',
                    marginBottom: 10,
                  },
                ]}
              >
                <View style={{ flex: 1, paddingRight: 8 }}>
                  <Text style={[styles.feeDetailLabel, { color: '#15803d' }]}>
                    ✓ Khách đã đặt cọc trước (Sàn giữ)
                  </Text>
                  <Text style={[styles.feeDetailSub, { color: '#166534' }]}>
                    Sàn sẽ tự động giải ngân trả đủ {formatVnd(depositDeduction)} về ví tiền mặt Gara khi hoàn tất
                  </Text>
                </View>
                <Text style={[styles.feeDetailVal, { color: '#15803d' }]}>
                  -{formatVnd(depositDeduction)}
                </Text>
              </View>
              <View style={styles.feeTotalRow}>
                <View style={{ flex: 1, paddingRight: 8 }}>
                  <Text style={styles.feeTotalLabel}>KHÁCH CẦN TRẢ THÊM</Text>
                  <Text style={styles.feeTotalSub}>
                    Đã trừ {formatVnd(depositDeduction)} tiền cọc của khách tại sàn
                  </Text>
                </View>
                <Text style={styles.feeTotalVal}>{formatVnd(calculatedGrandTotal)}</Text>
              </View>
            </>
          ) : (
            /* 4. Tổng tiền hiện tại */
            <View style={styles.feeTotalRow}>
              <View>
                <Text style={styles.feeTotalLabel}>TỔNG TIỀN HIỆN TẠI</Text>
                <Text style={styles.feeTotalSub}>Đã cộng dồn tất cả các khoản chi phí phát sinh</Text>
              </View>
              <Text style={styles.feeTotalVal}>{formatVnd(calculatedGrandTotal)}</Text>
            </View>
          )}
        </View>

        {!isTow && (
          /* CARD ĐỒNG HỒ ĐẾM GIỜ DÀNH RIÊNG CHO SỬA CHỮA TẠI CHỖ */
          <View style={styles.timerCard}>
            <Text style={styles.timerLabel}>THỜI GIAN THỰC HIỆN TẠI CHỖ</Text>
            <Text style={[styles.timerValue, !isApproved && { color: '#94A3B8' }]}>
              {formatTimer(seconds)}
            </Text>

            {isApproved ? (
              <View style={styles.timerBadgeApproved}>
                <CheckCircle2 size={13} color="#16A34A" />
                <Text style={styles.timerBadgeApprovedText}>
                  Khách đã duyệt báo giá · Đang tính thời gian thực hiện
                </Text>
              </View>
            ) : (
              <View style={styles.timerBadgeWaiting}>
                <Text style={styles.timerBadgeWaitingText}>
                  ⏳ Đang chờ khách đồng ý báo giá · Chưa tính thời gian
                </Text>
              </View>
            )}

            <TouchableOpacity
              style={[styles.pauseBtn, !isApproved && { opacity: 0.5 }]}
              onPress={() => {
                if (!isApproved) {
                  Alert.alert(
                    'Chưa tính giờ',
                    'Đồng hồ chỉ bắt đầu đếm khi khách hàng xác nhận đồng ý báo giá trên ứng dụng.'
                  );
                  return;
                }
                const nextState = !timerRunning;
                setTimerRunning(nextState);
                setIsManuallyPaused(!nextState);
              }}
              activeOpacity={0.8}
            >
              {timerRunning ? (
                <>
                  <Pause size={14} color="#475569" style={{ marginRight: 4 }} />
                  <Text style={styles.pauseBtnText}>Tạm dừng</Text>
                </>
              ) : (
                <>
                  <Play size={14} color={BRAND_ORANGE} style={{ marginRight: 4 }} />
                  <Text style={[styles.pauseBtnText, { color: BRAND_ORANGE }]}>
                    {isApproved ? 'Tiếp tục' : 'Chờ khách duyệt'}
                  </Text>
                </>
              )}
            </TouchableOpacity>
          </View>
        )}

        {isTow && (
          /* CARD HẸN GIỜ BÀN GIAO XE TẠI GARAGE */
          <View style={styles.etaCard}>
            <View style={styles.etaHeaderRow}>
              <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                <Clock size={18} color="#0284c7" style={{ marginRight: 6 }} />
                <Text style={styles.etaTitle}>DỰ KIẾN BÀN GIAO XE</Text>
              </View>
              <TouchableOpacity
                style={styles.etaChangeBtn}
                onPress={() => setEtaModalVisible(true)}
                activeOpacity={0.8}
              >
                <Text style={styles.etaChangeBtnText}>
                  {job?.estimatedCompletionAt ? 'Đổi giờ hẹn' : 'Hẹn giờ lấy xe'}
                </Text>
              </TouchableOpacity>
            </View>

            <View style={styles.etaContentBox}>
              <Text style={styles.etaTimeText}>
                {job?.estimatedCompletionAt ? formatDateTime(job.estimatedCompletionAt) : 'Chưa hẹn giờ bàn giao'}
              </Text>
              <Text style={styles.etaSubText}>
                {job?.estimatedCompletionAt
                  ? 'Khách hàng có thể theo dõi thời gian này trên ứng dụng để chủ động đến garage nhận xe.'
                  : 'Sau khi rã máy/kiểm tra tại xưởng, hãy hẹn giờ hoàn thành để khách hàng chủ động đến nhận xe.'}
              </Text>
            </View>
          </View>
        )}

        {/* Card Thông tin xe khách hàng */}
        <View style={styles.card}>
          <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 12 }}>
            <Car size={18} color="#2563EB" />
            <Text style={[styles.cardTitle, { marginLeft: 6, marginBottom: 0 }]}>
              Thông tin xe & Khách hàng
            </Text>
          </View>

          {evidencePhoto ? (
            <Image
              source={{ uri: evidencePhoto }}
              style={styles.carImage}
              resizeMode="cover"
            />
          ) : null}

          <View style={styles.carDetailGrid}>
            <View style={styles.carDetailRow}>
              <Text style={styles.carDetailLabel}>Khách hàng</Text>
              <Text style={styles.carDetailVal}>{customerName}</Text>
            </View>
            {customerPhone ? (
              <View style={styles.carDetailRow}>
                <Text style={styles.carDetailLabel}>Số điện thoại</Text>
                <Text style={[styles.carDetailVal, { color: '#2563EB' }]}>{customerPhone}</Text>
              </View>
            ) : null}
            <View style={styles.carDetailRow}>
              <Text style={styles.carDetailLabel}>Loại phương tiện</Text>
              <Text style={styles.carDetailVal}>{vehicleName}</Text>
            </View>
            <View style={styles.carDetailRow}>
              <Text style={styles.carDetailLabel}>Mã đơn</Text>
              <Text style={styles.carDetailVal}>{orderCode}</Text>
            </View>
            {job?.symptom ? (
              <View style={styles.carDetailRow}>
                <Text style={styles.carDetailLabel}>Mô tả sự cố ban đầu</Text>
                <Text style={[styles.carDetailVal, { flex: 1, textAlign: 'right', marginLeft: 12 }]} numberOfLines={2}>
                  {job.symptom}
                </Text>
              </View>
            ) : null}
          </View>
        </View>

        {/* ── CARD CÁC HẠNG MỤC CÔNG VIỆC & NÚT THÊM PHÁT SINH ── */}
        <View style={styles.card}>
          <View style={styles.taskHeaderRow}>
            <View style={{ flexDirection: 'row', alignItems: 'center' }}>
              <Wrench size={18} color={BRAND_ORANGE} />
              <Text style={[styles.cardTitle, { marginLeft: 6, marginBottom: 0 }]}>
                Hạng mục sửa chữa ({tasks.length})
              </Text>
            </View>
            <View style={styles.progressBadge}>
              <Text style={styles.progressText}>
                Đã xử lý {completedCount}/{tasks.length}
              </Text>
            </View>
          </View>

          {/* Nút THÊM HẠNG MỤC PHÁT SINH (Yêu cầu quan trọng của người dùng) */}
          <TouchableOpacity
            style={styles.addExtraBtn}
            onPress={openAddItemModal}
            activeOpacity={0.88}
          >
            <Plus size={16} color="#FFFFFF" strokeWidth={3} />
            <Text style={styles.addExtraBtnText}>+ Thêm hạng mục phát sinh tại garage</Text>
          </TouchableOpacity>

          {tasks.length === 0 ? (
            <Text style={{ fontSize: 13, color: SUB, paddingVertical: 12, textAlign: 'center' }}>
              Chưa có hạng mục sửa chữa nào. Nhấn nút bên trên để thêm hạng mục.
            </Text>
          ) : (
            <>
              {tasks.length > 0 && (
                <Text style={styles.swipeHintText}>
                  💡 Lướt sang trái trên mục để xóa nhanh nếu thêm nhầm
                </Text>
              )}
              {tasks.map((task) => (
                <SwipeableTaskRow
                  key={task.id}
                  task={task}
                  onToggle={() => toggleTask(task.id)}
                  onNoteChange={(val: string) => {
                    setTasks((prev) =>
                      prev.map((t) => (t.id === task.id ? { ...t, note: val } : t))
                    );
                  }}
                  onDelete={handleDeleteTask}
                />
              ))}
            </>
          )}

          {/* Tổng tiền dự tính hiển thị ngay dưới danh sách */}
          <View style={styles.totalBox}>
            <Text style={styles.totalBoxLabel}>Tổng chi phí ước tính:</Text>
            <Text style={styles.totalBoxVal}>{formatVnd(grandTotalFee)}</Text>
          </View>
        </View>
      </ScrollView>

      {/* Bottom Bar: Báo cáo vấn đề & Hoàn thành */}
      <View style={styles.bottomBar}>
        <TouchableOpacity
          style={styles.reportBtn}
          onPress={() =>
            Alert.alert(
              'Báo cáo sự cố',
              'Gửi cảnh báo phát sinh vấn đề kỹ thuật tới quản lý Gara hoặc bộ phận hỗ trợ.'
            )
          }
        >
          <Text style={styles.reportBtnText}>Báo cáo Vấn đề</Text>
        </TouchableOpacity>

        <TouchableOpacity style={styles.finishBtn} onPress={handleFinishRepair}>
          <CheckCircle2 size={18} color="#FFFFFF" style={{ marginRight: 6 }} />
          <Text style={styles.finishBtnText}>Hoàn thành sửa chữa</Text>
        </TouchableOpacity>
      </View>

      {/* ── MODAL: THÊM HẠNG MỤC PHÁT SINH TẠI GARAGE ── */}
      <Modal
        visible={addItemModalVisible}
        transparent
        animationType="slide"
        onRequestClose={() => {
          Keyboard.dismiss();
          setAddItemModalVisible(false);
        }}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          style={styles.modalOverlay}
        >
          <TouchableWithoutFeedback onPress={Keyboard.dismiss} accessible={false}>
            <View style={styles.modalBackdropTap} />
          </TouchableWithoutFeedback>

          <View style={styles.modalContainer}>
            {/* Modal Header */}
            <View style={styles.modalHeader}>
              <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                <FilePlus2 size={20} color={BRAND_ORANGE} style={{ marginRight: 8 }} />
                <Text style={styles.modalTitle}>Thêm Hạng Mục Phát Sinh</Text>
              </View>
              <TouchableOpacity
                onPress={() => {
                  Keyboard.dismiss();
                  setAddItemModalVisible(false);
                }}
                style={styles.closeBtn}
              >
                <X size={20} color={BRAND_ORANGE} />
              </TouchableOpacity>
            </View>

            <Text style={styles.modalSub}>
              Khi xe về garage phát hiện hư hỏng thêm, bạn có thể chọn từ menu hoặc tự ghi chú hạng mục kèm đơn giá để cộng vào tổng tiền.
            </Text>

            <View style={styles.modalNoticeBanner}>
              <AlertCircle size={15} color="#b45309" style={{ marginRight: 6 }} />
              <Text style={styles.modalNoticeText}>
                Phụ tùng hoặc dịch vụ tại garage có đơn giá từ 500.000đ sẽ chuyển sang trạng thái chờ khách hàng xác nhận trên ứng dụng trước khi tính vào hóa đơn.
              </Text>
            </View>

            {/* Tab Chọn: Menu Dịch Vụ Có Sẵn VS Tự Ghi Chú & Đơn Giá */}
            <View style={styles.tabToggleRow}>
              <TouchableOpacity
                style={[styles.tabToggleBtn, addItemMode === 'CATALOG' && styles.tabToggleBtnActive]}
                onPress={() => {
                  Keyboard.dismiss();
                  setAddItemMode('CATALOG');
                }}
                activeOpacity={0.8}
              >
                <Text
                  style={[
                    styles.tabToggleText,
                    addItemMode === 'CATALOG' && styles.tabToggleTextActive,
                  ]}
                >
                  📋 Menu Dịch Vụ Có Sẵn
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.tabToggleBtn, addItemMode === 'CUSTOM' && styles.tabToggleBtnActive]}
                onPress={() => {
                  Keyboard.dismiss();
                  setAddItemMode('CUSTOM');
                }}
                activeOpacity={0.8}
              >
                <Text
                  style={[
                    styles.tabToggleText,
                    addItemMode === 'CUSTOM' && styles.tabToggleTextActive,
                  ]}
                >
                  ✍️ Tự Ghi Chú & Đơn Giá
                </Text>
              </TouchableOpacity>
            </View>

            {addItemMode === 'CATALOG' ? (
              /* TAB 1: CHỌN TỪ MENU DỊCH VỤ CÓ SẴN (Lấy tên và giá từ data danh mục dịch vụ) */
              <View style={{ flexShrink: 1 }}>
                {/* Search box */}
                <View style={styles.searchBox}>
                  <Search size={16} color="#94A3B8" style={{ marginRight: 8 }} />
                  <TextInput
                    style={styles.searchInput}
                    placeholder="Tìm tên dịch vụ, phụ tùng..."
                    placeholderTextColor="#94A3B8"
                    value={searchCatalogQuery}
                    onChangeText={setSearchCatalogQuery}
                  />
                  {searchCatalogQuery ? (
                    <TouchableOpacity onPress={() => setSearchCatalogQuery('')}>
                      <X size={16} color="#94A3B8" />
                    </TouchableOpacity>
                  ) : null}
                </View>

                {/* Categories horizontal filter */}
                {categories.length > 0 && (
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 10, flexGrow: 0 }}>
                    <TouchableOpacity
                      style={[
                        styles.catChip,
                        selectedCategoryId === null && styles.catChipActive,
                      ]}
                      onPress={() => setSelectedCategoryId(null)}
                    >
                      <Text
                        style={[
                          styles.catChipText,
                          selectedCategoryId === null && styles.catChipTextActive,
                        ]}
                      >
                        Tất cả
                      </Text>
                    </TouchableOpacity>
                    {categories.map((c) => (
                      <TouchableOpacity
                        key={c.id}
                        style={[
                          styles.catChip,
                          selectedCategoryId === c.id && styles.catChipActive,
                        ]}
                        onPress={() => setSelectedCategoryId(c.id)}
                      >
                        <Text
                          style={[
                            styles.catChipText,
                            selectedCategoryId === c.id && styles.catChipTextActive,
                          ]}
                        >
                          {c.name}
                        </Text>
                      </TouchableOpacity>
                    ))}
                  </ScrollView>
                )}

                {loadingCatalog ? (
                  <View style={{ paddingVertical: 20, alignItems: 'center' }}>
                    <ActivityIndicator color={BRAND_ORANGE} />
                    <Text style={{ fontSize: 12, color: SUB, marginTop: 6 }}>Đang tải menu dịch vụ...</Text>
                  </View>
                ) : filteredCatalog.length === 0 ? (
                  <Text style={{ textAlign: 'center', color: SUB, paddingVertical: 24, fontSize: 13 }}>
                    Không tìm thấy dịch vụ nào phù hợp.
                  </Text>
                ) : (
                  <ScrollView style={{ maxHeight: 200 }} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
                    {filteredCatalog.map((srv) => {
                      const isSelected = selectedCatalogItems.some((it) => it.id === srv.id);
                      return (
                        <TouchableOpacity
                          key={srv.id}
                          style={[styles.catalogItem, isSelected && styles.catalogItemSelected]}
                          onPress={() => toggleCatalogItem(srv)}
                          activeOpacity={0.8}
                        >
                          <View style={{ flex: 1 }}>
                            <Text style={[styles.catalogItemName, isSelected && { color: BRAND_ORANGE }]}>
                              {srv.name}
                            </Text>
                            <Text style={styles.catalogItemPrice}>{formatVnd(srv.price || 0)}</Text>
                            {srv.categoryName && (
                              <Text style={{ fontSize: 11, color: '#94A3B8', marginTop: 1 }}>
                                {srv.categoryName}
                              </Text>
                            )}
                          </View>
                          <View style={[styles.catalogSelectPill, isSelected && styles.catalogSelectPillActive]}>
                            {isSelected ? (
                              <Check size={14} color="#FFFFFF" strokeWidth={3} />
                            ) : (
                              <Text style={styles.catalogSelectText}>Chọn</Text>
                            )}
                          </View>
                        </TouchableOpacity>
                      );
                    })}
                  </ScrollView>
                )}

                {/* Khung xem trước các dịch vụ đã chọn & nút Xác nhận thêm */}
                {selectedCatalogItems.length > 0 ? (
                  <View style={styles.selectedCatalogBox}>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                      <Text style={styles.selectedCatalogTitle} numberOfLines={1}>
                        ✓ Đã chọn {selectedCatalogItems.length} dịch vụ
                      </Text>
                      <Text style={styles.selectedCatalogPrice}>
                        +{formatVnd(totalSelectedCatalogPrice)}
                      </Text>
                    </View>

                    {/* Danh sách chip các dịch vụ đã chọn để dễ dàng xem và bỏ bớt */}
                    <ScrollView
                      horizontal
                      showsHorizontalScrollIndicator={false}
                      style={{ marginBottom: 8 }}
                      contentContainerStyle={{ paddingVertical: 2 }}
                    >
                      {selectedCatalogItems.map((item) => (
                        <TouchableOpacity
                          key={item.id}
                          style={styles.selectedChip}
                          onPress={() => toggleCatalogItem(item)}
                          activeOpacity={0.7}
                        >
                          <Text style={styles.selectedChipText} numberOfLines={1}>
                            {item.name}
                          </Text>
                          <X size={12} color="#C2410C" strokeWidth={2.5} />
                        </TouchableOpacity>
                      ))}
                    </ScrollView>

                    <TextInput
                      style={styles.catalogNoteInput}
                      placeholder="Ghi chú thêm lý do phát sinh (không bắt buộc)..."
                      placeholderTextColor="#94A3B8"
                      value={catalogNote}
                      onChangeText={setCatalogNote}
                    />
                    <TouchableOpacity
                      style={[styles.confirmAddBtn, submittingItem && { opacity: 0.7 }]}
                      onPress={handleAddCatalogItem}
                      disabled={submittingItem}
                      activeOpacity={0.88}
                    >
                      {submittingItem ? (
                        <ActivityIndicator color="#FFFFFF" />
                      ) : (
                        <>
                          <Check size={18} color="#FFFFFF" style={{ marginRight: 6 }} />
                          <Text style={styles.confirmAddBtnText}>
                            Xác nhận thêm {selectedCatalogItems.length} dịch vụ (+{formatVnd(totalSelectedCatalogPrice)})
                          </Text>
                        </>
                      )}
                    </TouchableOpacity>
                  </View>
                ) : (
                  <Text style={styles.catalogHintText}>
                    💡 Chạm vào các dịch vụ trong danh mục ở trên để chọn (có thể chọn cùng lúc nhiều mục).
                  </Text>
                )}
              </View>
            ) : (
              /* TAB 2: TỰ GHI CHÚ & TỰ GHI GIÁ TIỀN */
              <ScrollView
                style={{ maxHeight: 380 }}
                showsVerticalScrollIndicator={false}
                keyboardShouldPersistTaps="handled"
              >
                <View style={styles.formGroup}>
                  <Text style={styles.formLabel}>Tên công việc / Linh kiện thay thế *</Text>
                  <TextInput
                    style={styles.formInput}
                    placeholder="VD: Thay dây curoa, Căn chỉnh phanh, Thay bugi..."
                    placeholderTextColor="#94A3B8"
                    value={customName}
                    onChangeText={setCustomName}
                  />
                </View>

                <View style={styles.formGroup}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                    <Text style={styles.formLabel}>Đơn giá (VND) *</Text>
                    <TouchableOpacity
                      onPress={() => Keyboard.dismiss()}
                      style={styles.dismissKeyBtn}
                      activeOpacity={0.7}
                    >
                      <Text style={styles.dismissKeyText}>Ẩn bàn phím ✕</Text>
                    </TouchableOpacity>
                  </View>
                  <TextInput
                    style={styles.formInput}
                    placeholder="VD: 150000"
                    placeholderTextColor="#94A3B8"
                    keyboardType="numeric"
                    returnKeyType="done"
                    blurOnSubmit={true}
                    onSubmitEditing={() => Keyboard.dismiss()}
                    value={customPrice}
                    onChangeText={(val: string) => {
                      const num = val.replace(/\D/g, '');
                      setCustomPrice(num);
                    }}
                  />
                  {customPrice ? (
                    <Text style={styles.pricePreview}>
                      Số tiền: {formatVnd(parseInt(customPrice, 10) || 0)}
                    </Text>
                  ) : null}
                </View>

                <View style={styles.formGroup}>
                  <Text style={styles.formLabel}>Ghi chú cụ thể lý do phát sinh</Text>
                  <TextInput
                    style={[styles.formInput, { height: 60, textAlignVertical: 'top' }]}
                    placeholder="VD: Linh kiện cũ bị mòn rỉ sét, phát hiện khi tháo máy..."
                    placeholderTextColor="#94A3B8"
                    multiline
                    value={customNote}
                    onChangeText={setCustomNote}
                  />
                </View>

                <TouchableOpacity
                  style={[styles.confirmAddBtn, submittingItem && { opacity: 0.7 }]}
                  onPress={handleConfirmCustomItem}
                  disabled={submittingItem}
                  activeOpacity={0.88}
                >
                  {submittingItem ? (
                    <ActivityIndicator color="#FFFFFF" />
                  ) : (
                    <>
                      <Check size={18} color="#FFFFFF" style={{ marginRight: 6 }} />
                      <Text style={styles.confirmAddBtnText}>
                        Xác nhận thêm vào đơn (+{formatVnd(parseInt(customPrice, 10) || 0)})
                      </Text>
                    </>
                  )}
                </TouchableOpacity>
              </ScrollView>
            )}
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* ── MODAL POPUP THÔNG BÁO & XÁC NHẬN CAM THẨM MỸ CAO ── */}
      <Modal visible={confirmModal.visible} transparent animationType="fade">
        <View style={styles.confirmModalOverlay}>
          <View style={styles.confirmModalBox}>
            <View
              style={[
                styles.confirmModalIconCircle,
                {
                  backgroundColor:
                    confirmModal.type === 'error' || confirmModal.icon === 'delete'
                      ? '#FEF2F2'
                      : confirmModal.type === 'warn' || confirmModal.icon === 'warn'
                        ? '#FFFBEB'
                        : confirmModal.icon === 'check' || confirmModal.type === 'success'
                          ? '#F0FDF4'
                          : '#FFF7ED',
                  borderColor:
                    confirmModal.type === 'error' || confirmModal.icon === 'delete'
                      ? '#FECACA'
                      : confirmModal.type === 'warn' || confirmModal.icon === 'warn'
                        ? '#FDE68A'
                        : confirmModal.icon === 'check' || confirmModal.type === 'success'
                          ? '#BBF7D0'
                          : '#FED7AA',
                },
              ]}
            >
              {confirmModal.icon === 'delete' ? (
                <Trash2 size={32} color="#DC2626" />
              ) : confirmModal.type === 'error' ? (
                <AlertOctagon size={34} color="#DC2626" />
              ) : confirmModal.type === 'warn' || confirmModal.icon === 'warn' ? (
                <AlertCircle size={34} color="#D97706" />
              ) : confirmModal.icon === 'check' || confirmModal.type === 'success' ? (
                <CheckCircle2 size={34} color={GREEN} />
              ) : (
                <CheckCircle2 size={34} color={BRAND_ORANGE} />
              )}
            </View>

            <Text style={styles.confirmModalTitle}>{confirmModal.title}</Text>
            <Text style={styles.confirmModalDesc}>{confirmModal.message}</Text>

            {confirmModal.type === 'confirm' ? (
              <View style={styles.confirmModalBtnRow}>
                <TouchableOpacity
                  style={styles.confirmModalCancelBtn}
                  onPress={() => {
                    if (confirmModal.onCancel) confirmModal.onCancel();
                    setConfirmModal((prev) => ({ ...prev, visible: false }));
                  }}
                  activeOpacity={0.8}
                >
                  <Text style={styles.confirmModalCancelText}>
                    {confirmModal.cancelText || 'Kiểm tra lại'}
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[
                    styles.confirmModalConfirmBtn,
                    confirmModal.icon === 'delete' && { backgroundColor: '#DC2626', shadowColor: '#DC2626' },
                  ]}
                  onPress={() => {
                    if (confirmModal.onConfirm) confirmModal.onConfirm();
                  }}
                  activeOpacity={0.88}
                >
                  <Text style={styles.confirmModalConfirmText}>
                    {confirmModal.confirmText || 'Xác nhận'}
                  </Text>
                </TouchableOpacity>
              </View>
            ) : (
              <TouchableOpacity
                style={[
                  styles.confirmModalSingleBtn,
                  {
                    backgroundColor:
                      confirmModal.type === 'error' ? '#DC2626' : BRAND_ORANGE,
                  },
                ]}
                onPress={() => {
                  if (confirmModal.onConfirm) {
                    confirmModal.onConfirm();
                  } else {
                    setConfirmModal((prev) => ({ ...prev, visible: false }));
                  }
                }}
                activeOpacity={0.88}
              >
                <Text style={styles.confirmModalConfirmText}>
                  {confirmModal.confirmText || 'Đã hiểu'}
                </Text>
              </TouchableOpacity>
            )}
          </View>
        </View>
      </Modal>

      {/* ── MODAL HẸN GIỜ BÀN GIAO XE TẠI GARAGE ── */}
      <Modal
        visible={etaModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setEtaModalVisible(false)}
      >
        <View style={styles.confirmModalOverlay}>
          <View style={[styles.confirmModalBox, { maxWidth: 390, maxHeight: '92%', padding: 20 }]}>
            {/* Nút đóng [X] ở góc trên bên phải */}
            <TouchableOpacity
              style={styles.modalCloseIconBtn}
              onPress={() => setEtaModalVisible(false)}
              disabled={updatingEta}
              hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
              activeOpacity={0.7}
            >
              <X size={22} color="#64748B" />
            </TouchableOpacity>

            <View style={[styles.confirmModalIconCircle, { backgroundColor: '#e0f2fe', borderColor: '#7dd3fc', marginBottom: 10 }]}>
              <Clock size={34} color="#0284c7" />
            </View>

            <Text style={styles.confirmModalTitle}>Hẹn Giờ Bàn Giao Xe</Text>
            <Text style={[styles.confirmModalDesc, { marginBottom: 12 }]}>
              Chọn thời gian dự kiến hoàn thành sửa chữa để khách theo dõi và chủ động nhận xe:
            </Text>

            <ScrollView
              style={{ width: '100%', maxHeight: 380 }}
              contentContainerStyle={{ flexGrow: 0 }}
              keyboardShouldPersistTaps="handled"
              nestedScrollEnabled={true}
            >
              {/* PHẦN 1: GỢI Ý NHANH (Ngày mai 17:00, Ngày mốt 17:00) */}
              <Text style={styles.etaSectionTitle}>Gợi ý nhanh (lúc 17:00):</Text>
              <View style={{ width: '100%', gap: 8, marginBottom: 16 }}>
                <TouchableOpacity
                  style={styles.quickEtaBtn}
                  onPress={() => handleSetEtaFixed(1, 17, 0)}
                  disabled={updatingEta}
                  activeOpacity={0.8}
                >
                  <Calendar size={16} color="#0284c7" />
                  <Text style={styles.quickEtaBtnText}>Ngày mai lúc 17:00</Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={styles.quickEtaBtn}
                  onPress={() => handleSetEtaFixed(2, 17, 0)}
                  disabled={updatingEta}
                  activeOpacity={0.8}
                >
                  <Calendar size={16} color="#0284c7" />
                  <Text style={styles.quickEtaBtnText}>Ngày mốt lúc 17:00</Text>
                </TouchableOpacity>
              </View>

              {/* PHẦN 2: TỰ CHỌN NGÀY VÀ GIỜ */}
              <View style={styles.customEtaSection}>
                <Text style={styles.etaSectionTitle}>Hoặc tự chọn ngày & giờ khác:</Text>

                {/* Chọn ngày: Cuộn ngang các ngày (bắt đầu từ Ngày mai) */}
                <Text style={styles.customEtaSubLabel}>1. Chọn ngày nhận xe:</Text>
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  style={styles.dayScrollWrap}
                  contentContainerStyle={{ gap: 8, paddingVertical: 2 }}
                >
                  {[1, 2, 3, 4, 5, 6, 7].map((days) => {
                    const isSelected = customDaysAhead === days;
                    return (
                      <TouchableOpacity
                        key={days}
                        style={[styles.dayChipBtn, isSelected && styles.dayChipBtnActive]}
                        onPress={() => setCustomDaysAhead(days)}
                        activeOpacity={0.75}
                      >
                        <Text style={[styles.dayChipText, isSelected && styles.dayChipTextActive]}>
                          {getDateChipLabel(days)}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </ScrollView>

                {/* Chọn giờ & phút bằng bộ chỉnh Stepper */}
                <Text style={styles.customEtaSubLabel}>2. Chọn giờ & phút:</Text>
                <View style={styles.timeStepperRow}>
                  {/* Cột Giờ */}
                  <View style={styles.stepperCol}>
                    <Text style={styles.stepperColLabel}>Giờ</Text>
                    <View style={styles.stepperControl}>
                      <TouchableOpacity
                        style={styles.stepperBtn}
                        onPress={() => setCustomHour((prev) => (prev > 0 ? prev - 1 : 23))}
                        activeOpacity={0.7}
                      >
                        <Minus size={16} color="#0284c7" />
                      </TouchableOpacity>
                      <View style={styles.stepperValBox}>
                        <Text style={styles.stepperValText}>
                          {String(customHour).padStart(2, '0')}
                        </Text>
                      </View>
                      <TouchableOpacity
                        style={styles.stepperBtn}
                        onPress={() => setCustomHour((prev) => (prev < 23 ? prev + 1 : 0))}
                        activeOpacity={0.7}
                      >
                        <Plus size={16} color="#0284c7" />
                      </TouchableOpacity>
                    </View>
                  </View>

                  <Text style={styles.timeColonSeparator}>:</Text>

                  {/* Cột Phút */}
                  <View style={styles.stepperCol}>
                    <Text style={styles.stepperColLabel}>Phút</Text>
                    <View style={styles.stepperControl}>
                      <TouchableOpacity
                        style={styles.stepperBtn}
                        onPress={() => setCustomMinute((prev) => (prev >= 15 ? prev - 15 : 45))}
                        activeOpacity={0.7}
                      >
                        <Minus size={16} color="#0284c7" />
                      </TouchableOpacity>
                      <View style={styles.stepperValBox}>
                        <Text style={styles.stepperValText}>
                          {String(customMinute).padStart(2, '0')}
                        </Text>
                      </View>
                      <TouchableOpacity
                        style={styles.stepperBtn}
                        onPress={() => setCustomMinute((prev) => (prev <= 30 ? prev + 15 : 0))}
                        activeOpacity={0.7}
                      >
                        <Plus size={16} color="#0284c7" />
                      </TouchableOpacity>
                    </View>
                  </View>
                </View>

                {/* Nút xác nhận giờ tự chọn */}
                <TouchableOpacity
                  style={[styles.confirmCustomEtaBtn, updatingEta && { opacity: 0.7 }]}
                  onPress={() => handleSetEtaFixed(customDaysAhead, customHour, customMinute)}
                  disabled={updatingEta}
                  activeOpacity={0.88}
                >
                  {updatingEta ? (
                    <ActivityIndicator size="small" color="#FFFFFF" />
                  ) : (
                    <>
                      <CheckCircle2 size={16} color="#FFFFFF" style={{ marginRight: 6 }} />
                      <Text style={styles.confirmCustomEtaText}>
                        Hẹn lúc: {getFullCustomEtaLabel()}
                      </Text>
                    </>
                  )}
                </TouchableOpacity>
              </View>
            </ScrollView>

            <TouchableOpacity
              style={[styles.confirmModalCancelBtn, { width: '100%', marginTop: 12 }]}
              onPress={() => setEtaModalVisible(false)}
              disabled={updatingEta}
              activeOpacity={0.8}
            >
              <Text style={styles.confirmModalCancelText}>Đóng</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* Modal Cảnh báo & Xử lý hạng mục phát sinh chưa được duyệt (Hướng 2 & 3 - Hợp nhất trong 1 modal) */}
      <Modal
        visible={pendingResolutionModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => {
          if (!submittingPendingAction) {
            setPendingResolutionModalVisible(false);
            setPendingModalStep('LIST');
            setSelectedPendingItem(null);
          }
        }}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          style={styles.confirmModalOverlay}
        >
          <View style={[styles.confirmModalBox, { maxWidth: 390, maxHeight: '92%', padding: 20 }]}>
            {/* Nút đóng [X] ở góc trên bên phải */}
            <TouchableOpacity
              style={styles.modalCloseIconBtn}
              onPress={() => {
                setPendingResolutionModalVisible(false);
                setPendingModalStep('LIST');
                setSelectedPendingItem(null);
              }}
              disabled={submittingPendingAction}
              hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
              activeOpacity={0.7}
            >
              <X size={22} color="#64748B" />
            </TouchableOpacity>

            {pendingModalStep === 'LIST' && (
              <>
                <View style={[styles.confirmModalIconCircle, { backgroundColor: '#FEF3C7', borderColor: '#FDE68A', marginBottom: 12 }]}>
                  <AlertCircle size={34} color="#D97706" />
                </View>

                <Text style={styles.confirmModalTitle}>Hạng mục chưa được duyệt!</Text>

                <Text style={styles.confirmModalDesc}>
                  Có các phụ tùng/dịch vụ phát sinh (Tổng ≥ 500.000đ) khách chưa duyệt trên app. Bạn không thể chốt đơn khi chưa giải quyết các mục này:
                </Text>

                {/* Khung tổng chi phí phát sinh & Nút xử lý trọn gói */}
                <View style={styles.batchPendingBox}>
                  <View style={styles.batchPendingHeader}>
                    <Text style={styles.batchPendingLabel}>Tổng các dịch vụ phát sinh:</Text>
                    <Text style={styles.batchPendingPrice}>+{formatVnd(totalPendingAmount)}</Text>
                  </View>
                  <View style={styles.batchPendingBtnRow}>
                    <TouchableOpacity
                      style={styles.batchConfirmBtn}
                      onPress={() => {
                        setSelectedPendingItem(null);
                        setConfirmNote('Khách đồng ý toàn bộ trực tiếp / qua điện thoại');
                        setConfirmEvidencePhoto(null);
                        setPendingModalStep('CONFIRM');
                      }}
                      disabled={submittingPendingAction}
                      activeOpacity={0.8}
                    >
                      <Camera size={16} color="#FFFFFF" style={{ marginRight: 6 }} />
                      <Text style={styles.batchConfirmBtnText}>Khách đã đồng ý toàn bộ</Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={styles.batchRejectBtn}
                      onPress={() => {
                        setSelectedPendingItem(null);
                        setPendingModalStep('REJECT');
                      }}
                      disabled={submittingPendingAction}
                      activeOpacity={0.8}
                    >
                      <X size={15} color="#DC2626" style={{ marginRight: 4 }} />
                      <Text style={styles.batchRejectBtnText}>Không làm toàn bộ</Text>
                    </TouchableOpacity>
                  </View>
                </View>

                <Text style={styles.pendingListSubHeading}>Chi tiết từng hạng mục ({pendingTasks.length}):</Text>

                <ScrollView
                  style={{ width: '100%', maxHeight: 180, marginBottom: 12 }}
                  contentContainerStyle={{ flexGrow: 0 }}
                  keyboardShouldPersistTaps="handled"
                  nestedScrollEnabled={true}
                >
                  {pendingTasks.map((item) => (
                    <View key={item.id} style={styles.pendingItemResCard}>
                      <View style={{ marginBottom: 8 }}>
                        <Text style={styles.pendingItemResTitle} numberOfLines={2}>
                          {item.title}
                        </Text>
                        <Text style={styles.pendingItemResPrice}>
                          Chi phí: {formatVnd(item.price || 0)}
                        </Text>
                      </View>

                      <View style={styles.pendingItemResActions}>
                        <TouchableOpacity
                          style={styles.pendingItemConfirmBtn}
                          onPress={() => {
                            setSelectedPendingItem(item);
                            setConfirmNote('Khách đồng ý trực tiếp / qua điện thoại');
                            setConfirmEvidencePhoto(null);
                            setPendingModalStep('CONFIRM');
                          }}
                          disabled={submittingPendingAction}
                          activeOpacity={0.7}
                          hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                        >
                          <Camera size={15} color="#FFFFFF" style={{ marginRight: 5 }} />
                          <Text style={styles.pendingItemConfirmText}>Duyệt mục này</Text>
                        </TouchableOpacity>

                        <TouchableOpacity
                          style={styles.pendingItemRejectBtn}
                          onPress={() => {
                            setSelectedPendingItem(item);
                            setPendingModalStep('REJECT');
                          }}
                          disabled={submittingPendingAction}
                          activeOpacity={0.7}
                          hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                        >
                          <X size={15} color="#DC2626" style={{ marginRight: 4 }} />
                          <Text style={styles.pendingItemRejectText}>Hủy mục này</Text>
                        </TouchableOpacity>
                      </View>
                    </View>
                  ))}
                </ScrollView>

                {/* 3 Biểu tượng liên hệ khách hàng: Gọi app, Gọi số, Nhắn tin */}
                <View style={styles.contactCustomerSection}>
                  <Text style={styles.contactSectionLabel}>
                    Liên hệ khách hàng:
                  </Text>
                  <View style={styles.contactActionRow}>
                    {/* 1. Gọi trên app */}
                    <TouchableOpacity
                      style={[styles.contactActionBtn, { backgroundColor: '#F0FDF4', borderColor: '#BBF7D0' }]}
                      onPress={freeCallCustomer}
                      activeOpacity={0.8}
                    >
                      <View style={[styles.contactIconCircle, { backgroundColor: '#16A34A' }]}>
                        <PhoneCall size={16} color="#FFFFFF" strokeWidth={2.4} />
                      </View>
                      <Text style={[styles.contactActionText, { color: '#166534' }]}>Gọi trên app</Text>
                    </TouchableOpacity>

                    {/* 2. Gọi số điện thoại */}
                    <TouchableOpacity
                      style={[styles.contactActionBtn, { backgroundColor: '#EFF6FF', borderColor: '#BFDBFE' }]}
                      onPress={callCustomerPhone}
                      activeOpacity={0.8}
                    >
                      <View style={[styles.contactIconCircle, { backgroundColor: '#2563EB' }]}>
                        <Phone size={16} color="#FFFFFF" strokeWidth={2.4} />
                      </View>
                      <Text style={[styles.contactActionText, { color: '#1E40AF' }]}>Gọi số</Text>
                    </TouchableOpacity>

                    {/* 3. Nhắn tin trong app */}
                    <TouchableOpacity
                      style={[styles.contactActionBtn, { backgroundColor: '#FFF7ED', borderColor: '#FED7AA' }]}
                      onPress={openCustomerChat}
                      activeOpacity={0.8}
                    >
                      <View style={[styles.contactIconCircle, { backgroundColor: BRAND_ORANGE }]}>
                        <MessageCircle size={16} color="#FFFFFF" strokeWidth={2.4} />
                      </View>
                      <Text style={[styles.contactActionText, { color: '#C2410C' }]}>Nhắn tin</Text>
                    </TouchableOpacity>
                  </View>
                </View>

                {/* Nút đóng modal dưới cùng */}
                <TouchableOpacity
                  style={[styles.confirmModalCancelBtn, { width: '100%', marginTop: 8 }]}
                  onPress={() => {
                    setPendingResolutionModalVisible(false);
                    setPendingModalStep('LIST');
                    setSelectedPendingItem(null);
                  }}
                  disabled={submittingPendingAction}
                  activeOpacity={0.8}
                >
                  <Text style={styles.confirmModalCancelText}>Đóng / Để khách tự duyệt app</Text>
                </TouchableOpacity>
              </>
            )}

            {pendingModalStep === 'CONFIRM' && (
              <>
                <View style={[styles.confirmModalIconCircle, { backgroundColor: '#DCFCE7', borderColor: '#BBF7D0', marginBottom: 10 }]}>
                  <CheckCircle2 size={34} color="#16A34A" />
                </View>

                <Text style={styles.confirmModalTitle}>
                  {selectedPendingItem ? 'Xác nhận theo thỏa thuận' : 'Xác nhận toàn bộ theo thỏa thuận'}
                </Text>
                <Text style={styles.confirmModalDesc}>
                  {selectedPendingItem
                    ? 'Khách hàng đã đồng ý thay thế trực tiếp tại xưởng hoặc qua điện thoại?'
                    : `Khách hàng đã đồng ý tất cả ${pendingTasks.length} dịch vụ phát sinh tại xưởng hoặc qua điện thoại?`}
                </Text>

                {/* Chi tiết phụ tùng */}
                <View style={styles.subModalItemBox}>
                  <Text style={styles.subModalItemName}>
                    {selectedPendingItem ? selectedPendingItem.title : `Toàn bộ ${pendingTasks.length} hạng mục phát sinh`}
                  </Text>
                  <Text style={styles.subModalItemPrice}>
                    Số tiền cộng vào hóa đơn: +{formatVnd(selectedPendingItem ? (selectedPendingItem.price || 0) : totalPendingAmount)}
                  </Text>
                </View>

                {/* Khung chụp ảnh bằng chứng */}
                <View style={{ width: '100%', marginBottom: 12 }}>
                  <Text style={styles.subModalFieldLabel}>Ảnh bằng chứng (khuyên dùng):</Text>
                  {confirmEvidencePhoto ? (
                    <View style={styles.proofPreviewContainer}>
                      <Image source={{ uri: confirmEvidencePhoto }} style={styles.proofPreviewImg} />
                      <TouchableOpacity
                        style={styles.removeProofBtn}
                        onPress={() => setConfirmEvidencePhoto(null)}
                      >
                        <X size={16} color="#FFFFFF" />
                      </TouchableOpacity>
                    </View>
                  ) : (
                    <View style={styles.proofBtnRow}>
                      <TouchableOpacity
                        style={styles.pickPhotoBtn}
                        onPress={takeProofPhoto}
                        activeOpacity={0.8}
                      >
                        <Camera size={18} color={BRAND_ORANGE} style={{ marginRight: 6 }} />
                        <Text style={styles.pickPhotoBtnText}>Chụp ảnh</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={styles.pickPhotoBtn}
                        onPress={pickProofPhoto}
                        activeOpacity={0.8}
                      >
                        <FileText size={18} color="#64748B" style={{ marginRight: 6 }} />
                        <Text style={[styles.pickPhotoBtnText, { color: '#475569' }]}>Chọn ảnh</Text>
                      </TouchableOpacity>
                    </View>
                  )}
                </View>

                {/* Ghi chú */}
                <View style={{ width: '100%', marginBottom: 14 }}>
                  <Text style={styles.subModalFieldLabel}>Ghi chú thỏa thuận:</Text>
                  <TextInput
                    style={styles.subModalTextInput}
                    placeholder="VD: Khách đứng tại xưởng đồng ý..."
                    value={confirmNote}
                    onChangeText={setConfirmNote}
                  />
                </View>

                <View style={styles.confirmModalBtnRow}>
                  <TouchableOpacity
                    style={styles.confirmModalCancelBtn}
                    onPress={() => {
                      setPendingModalStep('LIST');
                      setSelectedPendingItem(null);
                    }}
                    disabled={submittingPendingAction}
                    activeOpacity={0.8}
                  >
                    <Text style={styles.confirmModalCancelText}>Quay lại</Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={[styles.confirmModalConfirmBtn, submittingPendingAction && { opacity: 0.7 }]}
                    onPress={submitStaffConfirm}
                    disabled={submittingPendingAction}
                    activeOpacity={0.88}
                  >
                    {submittingPendingAction ? (
                      <ActivityIndicator size="small" color="#FFFFFF" />
                    ) : (
                      <>
                        <CheckCircle2 size={16} color="#FFFFFF" style={{ marginRight: 6 }} />
                        <Text style={styles.confirmModalConfirmText}>Xác nhận & Cộng tiền</Text>
                      </>
                    )}
                  </TouchableOpacity>
                </View>
              </>
            )}

            {pendingModalStep === 'REJECT' && (
              <>
                <View style={[styles.confirmModalIconCircle, { backgroundColor: '#FEE2E2', borderColor: '#FECACA', marginBottom: 10 }]}>
                  <X size={34} color="#DC2626" />
                </View>

                <Text style={styles.confirmModalTitle}>
                  {selectedPendingItem ? 'Xác nhận không thay thế?' : 'Xác nhận hủy tất cả phát sinh?'}
                </Text>

                <View style={[styles.subModalItemBox, { backgroundColor: '#FEF2F2', borderColor: '#FECACA' }]}>
                  <Text style={styles.subModalItemName}>
                    {selectedPendingItem ? selectedPendingItem.title : `Tất cả ${pendingTasks.length} hạng mục phát sinh`}
                  </Text>
                  <Text style={[styles.subModalItemPrice, { color: '#DC2626' }]}>
                    Chi phí: +{formatVnd(selectedPendingItem ? (selectedPendingItem.price || 0) : totalPendingAmount)} (Không tính tiền)
                  </Text>
                </View>

                <Text style={[styles.confirmModalDesc, { marginBottom: 16 }]}>
                  {selectedPendingItem
                    ? 'Hạng mục này sẽ được đánh dấu là [HỦY BỎ], gara không thực hiện và KHÔNG tính tiền vào hóa đơn thanh toán của khách.'
                    : 'Tất cả các hạng mục phát sinh này sẽ được đánh dấu là [HỦY BỎ], gara không thực hiện và KHÔNG tính tiền vào hóa đơn thanh toán của khách.'}
                </Text>

                <View style={styles.confirmModalBtnRow}>
                  <TouchableOpacity
                    style={styles.confirmModalCancelBtn}
                    onPress={() => {
                      setPendingModalStep('LIST');
                      setSelectedPendingItem(null);
                    }}
                    disabled={submittingPendingAction}
                    activeOpacity={0.8}
                  >
                    <Text style={styles.confirmModalCancelText}>Quay lại</Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={[styles.confirmModalConfirmBtn, { backgroundColor: '#DC2626' }, submittingPendingAction && { opacity: 0.7 }]}
                    onPress={confirmStaffReject}
                    disabled={submittingPendingAction}
                    activeOpacity={0.88}
                  >
                    {submittingPendingAction ? (
                      <ActivityIndicator size="small" color="#FFFFFF" />
                    ) : (
                      <Text style={styles.confirmModalConfirmText}>
                        {selectedPendingItem ? 'Xác nhận hủy món' : 'Xác nhận hủy tất cả'}
                      </Text>
                    )}
                  </TouchableOpacity>
                </View>
              </>
            )}
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#F8FAFC' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
  },
  backBtn: { padding: 4 },
  headerTitle: { fontSize: 16, fontWeight: '800', color: BRAND_ORANGE },
  container: { flex: 1, padding: 16 },

  // ── CARD THÔNG BÁO CHO ĐƠN KÉO VỀ XƯỞNG (ĐÃ BỎ TIMER) ──
  towWorkshopCard: {
    backgroundColor: '#FFF7ED',
    borderWidth: 1.5,
    borderColor: '#FED7AA',
    borderRadius: 16,
    padding: 16,
    marginBottom: 16,
  },
  towWorkshopTitle: {
    fontSize: 15,
    fontWeight: '900',
    color: '#C2410C',
    marginLeft: 6,
  },
  towWorkshopDesc: {
    fontSize: 13,
    color: '#9A3412',
    lineHeight: 19,
    marginTop: 4,
  },
  // ── BẢNG KÊ CHI TIẾT CHI PHÍ HIỆN TẠI ──
  feeBreakdownCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 16,
    marginBottom: 16,
    borderWidth: 1.5,
    borderColor: '#FED7AA',
    shadowColor: BRAND_ORANGE,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.08,
    shadowRadius: 6,
    elevation: 2,
  },
  feeBreakdownHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
    paddingBottom: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#FFEDD5',
  },
  feeBreakdownTitle: {
    fontSize: 13,
    fontWeight: '900',
    color: '#9A3412',
    letterSpacing: 0.3,
  },
  feeBadgeLive: {
    backgroundColor: '#FFF7ED',
    borderWidth: 1,
    borderColor: '#FED7AA',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 12,
  },
  feeBadgeLiveText: {
    fontSize: 11,
    fontWeight: '700',
    color: BRAND_ORANGE,
  },
  feeDetailRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 7,
  },
  feeDetailLabel: {
    fontSize: 13,
    fontWeight: '700',
    color: '#334155',
  },
  feeDetailSub: {
    fontSize: 11,
    color: '#64748B',
    marginTop: 2,
    lineHeight: 15,
  },
  feeDetailVal: {
    fontSize: 13,
    fontWeight: '800',
    color: '#0F172A',
  },
  feeDivider: {
    height: 1,
    backgroundColor: '#E2E8F0',
    marginVertical: 10,
  },
  feeTotalRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingTop: 2,
  },
  feeTotalLabel: {
    fontSize: 13,
    fontWeight: '900',
    color: '#0F172A',
    letterSpacing: 0.2,
  },
  feeTotalSub: {
    fontSize: 11,
    color: '#64748B',
    marginTop: 2,
  },
  feeTotalVal: {
    fontSize: 18,
    fontWeight: '900',
    color: BRAND_ORANGE,
  },

  // ── CARD TIMER CHO SỬA CHỮA TẠI CHỖ ──
  timerCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 20,
    alignItems: 'center',
    marginBottom: 16,
    borderWidth: 1,
    borderColor: '#F1F5F9',
  },
  timerLabel: { fontSize: 11, fontWeight: '700', color: '#94A3B8', letterSpacing: 0.5 },
  timerValue: { fontSize: 36, fontWeight: '900', color: BRAND_ORANGE, marginVertical: 8 },
  timerBadgeApproved: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F0FDF4',
    borderWidth: 1,
    borderColor: '#BBF7D0',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 20,
    marginBottom: 12,
    gap: 6,
  },
  timerBadgeApprovedText: { fontSize: 12, fontWeight: '700', color: '#166534' },
  timerBadgeWaiting: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFBEB',
    borderWidth: 1,
    borderColor: '#FDE68A',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 20,
    marginBottom: 12,
  },
  timerBadgeWaitingText: { fontSize: 12, fontWeight: '700', color: '#B45309' },
  pauseBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F1F5F9',
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 20,
  },
  pauseBtnText: { fontSize: 12, fontWeight: '600', color: '#475569' },

  // ── CARDS CHUNG ──
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 16,
    marginBottom: 16,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  cardTitle: { fontSize: 15, fontWeight: '700', color: '#0F172A' },
  carImage: { width: '100%', height: 140, borderRadius: 12, marginBottom: 12, backgroundColor: '#F1F5F9' },
  carDetailGrid: { gap: 8 },
  carDetailRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  carDetailLabel: { fontSize: 13, color: '#64748B' },
  carDetailVal: { fontSize: 13, fontWeight: '700', color: '#0F172A' },

  taskHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
  },
  progressBadge: {
    backgroundColor: '#FFF7ED',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
  },
  progressText: { fontSize: 11, fontWeight: '700', color: BRAND_ORANGE },

  // NÚT THÊM HẠNG MỤC PHÁT SINH
  addExtraBtn: {
    backgroundColor: BRAND_ORANGE,
    borderRadius: 10,
    height: 40,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 14,
    gap: 6,
  },
  addExtraBtnText: {
    color: '#FFFFFF',
    fontWeight: '800',
    fontSize: 13,
  },

  swipeContainer: {
    position: 'relative',
    marginBottom: 10,
    borderRadius: 12,
    overflow: 'hidden',
    backgroundColor: '#DC2626',
  },
  swipeDeleteActionBox: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    right: 0,
    width: 80,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: '#DC2626',
    borderTopRightRadius: 12,
    borderBottomRightRadius: 12,
  },
  swipeDeleteBtn: {
    width: '100%',
    height: '100%',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 4,
  },
  swipeDeleteBtnText: {
    fontSize: 12,
    fontWeight: '800',
    color: '#FFFFFF',
  },
  swipeHintText: {
    fontSize: 11.5,
    color: '#94A3B8',
    textAlign: 'center',
    marginBottom: 10,
    fontStyle: 'italic',
  },

  taskItem: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 12,
    padding: 12,
    marginBottom: 10,
  },
  taskItemDone: { backgroundColor: '#F8FAFC', borderColor: '#CBD5E1' },
  taskCheckbox: {
    width: 20,
    height: 20,
    borderRadius: 5,
    borderWidth: 1.5,
    borderColor: BRAND_ORANGE,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 10,
    marginTop: 2,
  },
  taskCheckboxDone: { backgroundColor: BRAND_ORANGE, borderColor: BRAND_ORANGE },
  taskTitle: { fontSize: 14, fontWeight: '700', color: '#0F172A' },
  taskTitleDone: { textDecorationLine: 'line-through', color: '#64748B' },
  taskSub: { fontSize: 12, color: '#64748B', marginTop: 3, lineHeight: 16 },
  taskNoteInput: {
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    fontSize: 12,
    marginTop: 8,
    color: '#0F172A',
  },
  checkDoneCircle: {
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: '#DCFCE7',
    justifyContent: 'center',
    alignItems: 'center',
    marginLeft: 6,
  },

  totalBox: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: '#F8FAFC',
    borderRadius: 10,
    padding: 12,
    marginTop: 6,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  totalBoxLabel: {
    fontSize: 13,
    fontWeight: '700',
    color: '#475569',
  },
  totalBoxVal: {
    fontSize: 15,
    fontWeight: '900',
    color: BRAND_ORANGE,
  },

  bottomBar: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: Platform.OS === 'ios' ? 24 : 14,
    flexDirection: 'row',
    borderTopWidth: 1,
    borderTopColor: '#E2E8F0',
    gap: 10,
  },
  reportBtn: {
    flex: 1,
    height: 48,
    borderRadius: 12,
    backgroundColor: '#FFF7ED',
    borderWidth: 1.5,
    borderColor: '#FED7AA',
    justifyContent: 'center',
    alignItems: 'center',
  },
  reportBtnText: { fontSize: 13, fontWeight: '800', color: BRAND_ORANGE },
  finishBtn: {
    flex: 1.5,
    height: 48,
    borderRadius: 12,
    backgroundColor: BRAND_ORANGE,
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
  },
  finishBtnText: { fontSize: 14, fontWeight: '800', color: '#FFFFFF' },

  // ── MODAL STYLES ──
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.65)',
    justifyContent: 'flex-end',
  },
  modalContainer: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderTopWidth: 2,
    borderTopColor: '#FED7AA',
    padding: 20,
    maxHeight: '85%',
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 6,
  },
  modalTitle: {
    fontSize: 17,
    fontWeight: '900',
    color: '#0F172A',
  },
  closeBtn: {
    padding: 6,
    backgroundColor: '#FFF7ED',
    borderRadius: 20,
    borderWidth: 1,
    borderColor: '#FED7AA',
  },
  modalSub: {
    fontSize: 12,
    color: SUB,
    lineHeight: 17,
    marginBottom: 14,
  },
  tabToggleRow: {
    flexDirection: 'row',
    backgroundColor: '#F1F5F9',
    borderRadius: 10,
    padding: 4,
    marginBottom: 14,
  },
  tabToggleBtn: {
    flex: 1,
    paddingVertical: 8,
    alignItems: 'center',
    borderRadius: 8,
  },
  tabToggleBtnActive: {
    backgroundColor: '#FFFFFF',
    shadowColor: '#000',
    shadowOpacity: 0.05,
    shadowOffset: { width: 0, height: 2 },
    shadowRadius: 3,
    elevation: 2,
  },
  tabToggleText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#64748B',
  },
  tabToggleTextActive: {
    color: BRAND_ORANGE,
  },

  formGroup: {
    marginBottom: 12,
  },
  formLabel: {
    fontSize: 13,
    fontWeight: '700',
    color: '#334155',
    marginBottom: 6,
  },
  formInput: {
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 13,
    color: '#0F172A',
  },
  pricePreview: {
    fontSize: 12,
    color: BRAND_ORANGE,
    fontWeight: '700',
    marginTop: 4,
  },
  confirmAddBtn: {
    backgroundColor: BRAND_ORANGE,
    borderRadius: 12,
    height: 46,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 8,
    marginBottom: 16,
  },
  confirmAddBtnText: {
    color: '#FFFFFF',
    fontWeight: '800',
    fontSize: 14,
  },

  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    marginBottom: 10,
  },
  searchInput: {
    flex: 1,
    fontSize: 13,
    color: '#0F172A',
  },
  catChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 20,
    backgroundColor: '#F1F5F9',
    marginRight: 8,
  },
  catChipActive: {
    backgroundColor: '#FFF7ED',
    borderWidth: 1,
    borderColor: '#FED7AA',
  },
  catChipText: {
    fontSize: 12,
    color: '#64748B',
    fontWeight: '600',
  },
  catChipTextActive: {
    color: BRAND_ORANGE,
    fontWeight: '800',
  },
  catalogItem: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 10,
    padding: 12,
    marginBottom: 8,
  },
  catalogItemName: {
    fontSize: 13,
    fontWeight: '700',
    color: '#0F172A',
  },
  catalogItemPrice: {
    fontSize: 12,
    color: BRAND_ORANGE,
    fontWeight: '800',
    marginTop: 2,
  },
  catalogSelectPill: {
    backgroundColor: '#FFF7ED',
    borderWidth: 1,
    borderColor: '#FED7AA',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
  },
  catalogSelectText: {
    fontSize: 12,
    fontWeight: '800',
    color: BRAND_ORANGE,
  },
  modalBackdropTap: {
    flex: 1,
  },
  dismissKeyBtn: {
    paddingVertical: 3,
    paddingHorizontal: 8,
    backgroundColor: '#F1F5F9',
    borderRadius: 6,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  dismissKeyText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#64748B',
  },
  catalogItemSelected: {
    borderColor: BRAND_ORANGE,
    backgroundColor: '#FFF7ED',
  },
  catalogSelectPillActive: {
    backgroundColor: BRAND_ORANGE,
    borderColor: BRAND_ORANGE,
  },
  selectedCatalogBox: {
    backgroundColor: '#FFF7ED',
    borderWidth: 1,
    borderColor: '#FED7AA',
    borderRadius: 12,
    padding: 12,
    marginTop: 10,
  },
  selectedChip: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFEDD5',
    borderWidth: 1,
    borderColor: '#FED7AA',
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 5,
    marginRight: 6,
    gap: 4,
  },
  selectedChipText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#C2410C',
    maxWidth: 160,
  },
  selectedCatalogTitle: {
    fontSize: 13,
    fontWeight: '800',
    color: '#C2410C',
    flex: 1,
    marginRight: 8,
  },
  selectedCatalogPrice: {
    fontSize: 13,
    fontWeight: '900',
    color: BRAND_ORANGE,
  },
  catalogNoteInput: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#FED7AA',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
    fontSize: 12,
    color: '#0F172A',
    marginTop: 8,
  },
  catalogHintText: {
    textAlign: 'center',
    fontSize: 12,
    color: SUB,
    marginTop: 10,
    fontStyle: 'italic',
  },

  // ── CONFIRM / NOTICE POPUP MODAL STYLES TONE CAM ĐẸP ──
  confirmModalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.65)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 16,
  },
  confirmModalBox: {
    width: '100%',
    maxWidth: 360,
    backgroundColor: '#FFFFFF',
    borderRadius: 24,
    padding: 24,
    alignItems: 'center',
    borderWidth: 1.5,
    borderColor: '#FED7AA',
    shadowColor: '#EA580C',
    shadowOpacity: 0.15,
    shadowOffset: { width: 0, height: 10 },
    shadowRadius: 25,
    elevation: 10,
  },
  confirmModalIconCircle: {
    width: 68,
    height: 68,
    borderRadius: 34,
    borderWidth: 2,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 16,
  },
  confirmModalTitle: {
    fontSize: 18,
    fontWeight: '900',
    color: '#0F172A',
    textAlign: 'center',
    marginBottom: 8,
    letterSpacing: -0.2,
  },
  confirmModalDesc: {
    fontSize: 13.5,
    color: '#475569',
    textAlign: 'center',
    lineHeight: 20,
    marginBottom: 20,
  },
  confirmModalBtnRow: {
    flexDirection: 'row',
    gap: 10,
    width: '100%',
  },
  confirmModalCancelBtn: {
    flex: 1,
    height: 46,
    borderRadius: 14,
    backgroundColor: '#FFF7ED',
    borderWidth: 1.5,
    borderColor: '#FED7AA',
    justifyContent: 'center',
    alignItems: 'center',
  },
  confirmModalCancelText: {
    fontSize: 13,
    fontWeight: '800',
    color: BRAND_ORANGE,
  },
  confirmModalConfirmBtn: {
    flex: 1.2,
    height: 46,
    borderRadius: 14,
    backgroundColor: BRAND_ORANGE,
    justifyContent: 'center',
    alignItems: 'center',
    shadowColor: BRAND_ORANGE,
    shadowOpacity: 0.35,
    shadowOffset: { width: 0, height: 4 },
    shadowRadius: 8,
    elevation: 4,
  },
  confirmModalConfirmText: {
    fontSize: 13.5,
    fontWeight: '800',
    color: '#FFFFFF',
  },
  confirmModalSingleBtn: {
    width: '100%',
    height: 46,
    borderRadius: 14,
    justifyContent: 'center',
    alignItems: 'center',
    shadowColor: BRAND_ORANGE,
    shadowOpacity: 0.35,
    shadowOffset: { width: 0, height: 4 },
    shadowRadius: 8,
    elevation: 4,
  },
  // ETA Card & Badges
  etaCard: {
    backgroundColor: '#f0f9ff',
    borderRadius: 16,
    padding: 16,
    borderWidth: 1.5,
    borderColor: '#bae6fd',
    marginBottom: 16,
    shadowColor: '#0284c7',
    shadowOpacity: 0.08,
    shadowOffset: { width: 0, height: 4 },
    shadowRadius: 8,
    elevation: 3,
  },
  etaHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 10,
  },
  etaTitle: {
    fontSize: 13,
    fontWeight: '800',
    color: '#0369a1',
    letterSpacing: 0.3,
  },
  etaChangeBtn: {
    backgroundColor: '#0284c7',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
  },
  etaChangeBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  etaContentBox: {
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: '#e0f2fe',
  },
  etaTimeText: {
    fontSize: 17,
    fontWeight: '900',
    color: '#0369a1',
    marginBottom: 4,
  },
  etaSubText: {
    fontSize: 12,
    color: '#64748b',
    lineHeight: 17,
  },
  quickEtaBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 10,
    paddingHorizontal: 14,
    backgroundColor: '#f0f9ff',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#bae6fd',
  },
  quickEtaBtnText: {
    fontSize: 13.5,
    fontWeight: '700',
    color: '#0369a1',
  },
  etaSectionTitle: {
    fontSize: 12.5,
    fontWeight: '800',
    color: '#334155',
    marginBottom: 8,
    textTransform: 'uppercase',
    letterSpacing: 0.3,
  },
  customEtaSection: {
    width: '100%',
    backgroundColor: '#F8FAFC',
    borderRadius: 14,
    padding: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    marginBottom: 8,
  },
  customEtaSubLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: '#475569',
    marginBottom: 6,
    marginTop: 4,
  },
  dayScrollWrap: {
    width: '100%',
    marginBottom: 10,
  },
  dayChipBtn: {
    paddingVertical: 7,
    paddingHorizontal: 12,
    borderRadius: 10,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    alignItems: 'center',
    justifyContent: 'center',
  },
  dayChipBtnActive: {
    backgroundColor: '#0284C7',
    borderColor: '#0284C7',
  },
  dayChipText: {
    fontSize: 11.5,
    fontWeight: '700',
    color: '#475569',
    textAlign: 'center',
    lineHeight: 16,
  },
  dayChipTextActive: {
    color: '#FFFFFF',
  },
  timeStepperRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
    marginVertical: 8,
  },
  stepperCol: {
    alignItems: 'center',
  },
  stepperColLabel: {
    fontSize: 11,
    fontWeight: '700',
    color: '#64748B',
    marginBottom: 4,
  },
  stepperControl: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#BAE6FD',
    overflow: 'hidden',
  },
  stepperBtn: {
    paddingHorizontal: 10,
    paddingVertical: 8,
    backgroundColor: '#F0F9FF',
    justifyContent: 'center',
    alignItems: 'center',
  },
  stepperValBox: {
    minWidth: 42,
    paddingVertical: 8,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
  },
  stepperValText: {
    fontSize: 16,
    fontWeight: '900',
    color: '#0F172A',
  },
  timeColonSeparator: {
    fontSize: 22,
    fontWeight: '900',
    color: '#0284C7',
    marginTop: 14,
  },
  confirmCustomEtaBtn: {
    marginTop: 10,
    backgroundColor: '#0284C7',
    borderRadius: 12,
    paddingVertical: 11,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#0284C7',
    shadowOpacity: 0.25,
    shadowOffset: { width: 0, height: 3 },
    shadowRadius: 6,
    elevation: 3,
  },
  confirmCustomEtaText: {
    fontSize: 13,
    fontWeight: '800',
    color: '#FFFFFF',
  },
  pendingBadgeRow: {
    backgroundColor: '#fef3c7',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    alignSelf: 'flex-start',
    marginTop: 4,
    borderWidth: 1,
    borderColor: '#fde68a',
  },
  pendingBadgeText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#b45309',
  },
  approvedBadgeRow: {
    backgroundColor: '#f0fdf4',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    alignSelf: 'flex-start',
    marginTop: 4,
    borderWidth: 1,
    borderColor: '#bbf7d0',
  },
  approvedBadgeText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#15803d',
  },
  rejectedBadgeRow: {
    backgroundColor: '#fef2f2',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    alignSelf: 'flex-start',
    marginTop: 4,
    borderWidth: 1,
    borderColor: '#fecaca',
  },
  rejectedBadgeText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#dc2626',
  },
  modalNoticeBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#fffbeb',
    borderRadius: 10,
    padding: 10,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: '#fde68a',
  },
  modalNoticeText: {
    flex: 1,
    fontSize: 12,
    color: '#b45309',
    lineHeight: 16,
  },
  // ── PENDING RESOLUTION STYLES ──
  modalCloseIconBtn: {
    position: 'absolute',
    top: 12,
    right: 12,
    zIndex: 10,
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: '#F1F5F9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  batchPendingBox: {
    backgroundColor: '#FEF3C7',
    borderWidth: 1.5,
    borderColor: '#FDE68A',
    borderRadius: 14,
    padding: 12,
    marginBottom: 12,
    width: '100%',
  },
  batchPendingHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 10,
  },
  batchPendingLabel: {
    fontSize: 13,
    fontWeight: '800',
    color: '#92400E',
  },
  batchPendingPrice: {
    fontSize: 16,
    fontWeight: '900',
    color: '#EA580C',
  },
  batchPendingBtnRow: {
    flexDirection: 'column',
    gap: 8,
    width: '100%',
  },
  batchConfirmBtn: {
    width: '100%',
    height: 40,
    backgroundColor: '#16A34A',
    borderRadius: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 10,
  },
  batchConfirmBtnText: {
    fontSize: 13,
    fontWeight: '800',
    color: '#FFFFFF',
  },
  batchRejectBtn: {
    width: '100%',
    height: 38,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#FECACA',
    borderRadius: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 10,
  },
  batchRejectBtnText: {
    fontSize: 12.5,
    fontWeight: '700',
    color: '#DC2626',
  },
  pendingListSubHeading: {
    fontSize: 12,
    fontWeight: '700',
    color: '#64748B',
    marginBottom: 6,
    alignSelf: 'flex-start',
  },
  pendingItemResCard: {
    backgroundColor: '#FFFBEB',
    borderWidth: 1,
    borderColor: '#FDE68A',
    borderRadius: 12,
    padding: 12,
    marginBottom: 8,
  },
  pendingItemResTitle: {
    fontSize: 13.5,
    fontWeight: '700',
    color: '#0F172A',
    marginBottom: 2,
  },
  pendingItemResPrice: {
    fontSize: 13,
    fontWeight: '800',
    color: BRAND_ORANGE,
  },
  pendingItemResActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 8,
  },
  pendingItemConfirmBtn: {
    flex: 1.3,
    minHeight: 40,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#16A34A',
    paddingVertical: 9,
    paddingHorizontal: 10,
    borderRadius: 10,
    shadowColor: '#16A34A',
    shadowOpacity: 0.2,
    shadowOffset: { width: 0, height: 2 },
    shadowRadius: 4,
    elevation: 2,
  },
  pendingItemConfirmText: {
    fontSize: 12,
    fontWeight: '800',
    color: '#FFFFFF',
  },
  pendingItemRejectBtn: {
    flex: 1,
    minHeight: 40,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#FEE2E2',
    borderWidth: 1,
    borderColor: '#FECACA',
    paddingVertical: 9,
    paddingHorizontal: 10,
    borderRadius: 10,
  },
  pendingItemRejectText: {
    fontSize: 12,
    fontWeight: '800',
    color: '#DC2626',
  },
  contactCustomerSection: {
    width: '100%',
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 14,
    padding: 10,
    marginBottom: 8,
  },
  contactSectionLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: '#475569',
    marginBottom: 8,
    textAlign: 'center',
  },
  contactActionRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 8,
  },
  contactActionBtn: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 8,
    paddingHorizontal: 4,
    borderRadius: 12,
    borderWidth: 1,
  },
  contactIconCircle: {
    width: 32,
    height: 32,
    borderRadius: 16,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 4,
  },
  contactActionText: {
    fontSize: 11,
    fontWeight: '700',
    textAlign: 'center',
  },
  subModalItemBox: {
    width: '100%',
    backgroundColor: '#F8FAFC',
    borderRadius: 12,
    padding: 12,
    marginBottom: 14,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  subModalItemName: {
    fontSize: 14,
    fontWeight: '800',
    color: '#0F172A',
    marginBottom: 4,
  },
  subModalItemPrice: {
    fontSize: 13,
    fontWeight: '700',
    color: BRAND_ORANGE,
  },
  subModalFieldLabel: {
    fontSize: 12.5,
    fontWeight: '700',
    color: '#334155',
    marginBottom: 6,
  },
  proofBtnRow: {
    flexDirection: 'row',
    gap: 10,
  },
  pickPhotoBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#F1F5F9',
    borderRadius: 10,
    paddingVertical: 10,
    borderWidth: 1,
    borderColor: '#CBD5E1',
  },
  pickPhotoBtnText: {
    fontSize: 12.5,
    fontWeight: '700',
    color: BRAND_ORANGE,
  },
  proofPreviewContainer: {
    position: 'relative',
    width: '100%',
    height: 120,
    borderRadius: 12,
    overflow: 'hidden',
  },
  proofPreviewImg: {
    width: '100%',
    height: '100%',
    resizeMode: 'cover',
  },
  removeProofBtn: {
    position: 'absolute',
    top: 6,
    right: 6,
    backgroundColor: 'rgba(0,0,0,0.6)',
    width: 24,
    height: 24,
    borderRadius: 12,
    justifyContent: 'center',
    alignItems: 'center',
  },
  subModalTextInput: {
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 13,
    color: '#0F172A',
  },
});
