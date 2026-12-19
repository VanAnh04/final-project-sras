import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  View,
  StyleSheet,
  ScrollView,
  Image,
  Alert,
  TextInput,
  Platform,
  Modal,
  Keyboard,
  TouchableWithoutFeedback,
  KeyboardAvoidingView,
  Linking,
  PanResponder,
  Animated,
  BackHandler,
  Pressable,
} from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter, useLocalSearchParams, useIsFocused, usePathname } from 'expo-router';
import {
  ChevronLeft,
  Pause,
  Play,
  Check,
  CheckCircle2,
  AlertOctagon,
  FileText,
  Plus,
  Minus,
  X,
  Search,
  Truck,
  AlertCircle,
  Calendar,
  Camera,
  Trash2,
} from 'lucide-react-native';
import { rescueApi, RescueRequestDto } from '../../api/rescueApi';
import { garageApi } from '../../api/garageApi';
import { resolveFileUrl } from '../../api/axiosClient';
import { formatVnd } from '../../utils/rescueFee';
import { callManager } from '../../realtime/callManager';
import {
  Button,
  ContactActions,
  Dialog,
  FeeBreakdown,
  KeyValueRow,
  Notice,
  OptionChip,
  SectionHeader,
  SegmentedControl,
  Skeleton,
  StatusHero,
  StatusPill,
  StickyActionBar,
  Txt,
  type MoneyLine,
} from '../../components/rescue';
import { C, E, HIT, INPUT_TEXT, LAYOUT, MAX_FONT_SCALE, R, S, T, type Tone } from '../../theme/tokens';

// Mốc giá hạng mục phát sinh tại gara phải chờ khách duyệt trên ứng dụng (luật ở backend, docs/business-rules.md).
// Chỉ dùng để hiển thị câu chữ — một chỗ duy nhất thay vì gõ cứng "500.000đ" nhiều nơi (DS-STF-08).
const PENDING_APPROVAL_MIN = 500000;

// Hiện số tiền đang gõ có dấu chấm phân cách (150000 → 150.000) để đọc đúng trước khi thêm (DS-STF-09).
const groupThousands = (digits: string) => digits.replace(/\B(?=(\d{3})+(?!\d))/g, '.');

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

/** Trạng thái duyệt của một hạng mục → pill (tone theo design-system §2). */
function itemStatusPill(task: ChecklistItem): { tone: Tone; label: string } | null {
  if (task.status === 'PENDING') return { tone: 'warning', label: 'Chờ khách duyệt' };
  if (task.status === 'APPROVED') {
    return { tone: 'positive', label: task.approvedBy === 'STAFF_VERIFIED' ? 'Đã duyệt theo thỏa thuận' : 'Khách đã duyệt' };
  }
  if (task.status === 'REJECTED') {
    return { tone: 'negative', label: task.approvedBy === 'STAFF_REJECTED' ? 'Gara hủy' : 'Khách từ chối' };
  }
  return null;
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

  const pill = itemStatusPill(task);
  const handleToggle = () => {
    if (isOpen) closeSwipe();
    else onToggle();
  };

  return (
    <View style={styles.swipeContainer}>
      {/* Nút Xóa nằm phía sau thẻ khi vuốt sang trái */}
      <View style={styles.swipeDeleteBox}>
        <Pressable
          style={styles.swipeDeleteBtn}
          onPress={() => {
            closeSwipe();
            onDelete(task);
          }}
          accessibilityRole="button"
          accessibilityLabel={`Xóa ${task.title}`}
        >
          <Trash2 size={22} color={C.onFill} strokeWidth={2.4} />
          <Txt variant="label" tone="onFill">
            Xóa
          </Txt>
        </Pressable>
      </View>

      {/* Thẻ hạng mục trượt sang trái khi vuốt. Trình đọc màn hình xoá qua accessibilityActions. */}
      <Animated.View
        style={[styles.taskItem, task.completed && styles.taskItemDone, { transform: [{ translateX }] }]}
        {...panResponder.panHandlers}
        accessibilityActions={[{ name: 'delete', label: 'Xóa hạng mục' }]}
        onAccessibilityAction={(e) => {
          if (e.nativeEvent.actionName === 'delete') onDelete(task);
        }}
      >
        <Pressable
          style={styles.taskCheckHit}
          onPress={handleToggle}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: task.completed }}
          accessibilityLabel={task.title}
        >
          <View style={[styles.checkbox, task.completed && styles.checkboxDone]}>
            {task.completed && <Check size={16} color={C.onFill} strokeWidth={3} />}
          </View>
        </Pressable>

        <View style={styles.flexGapXs}>
          <Pressable onPress={handleToggle} accessible={false}>
            <Txt variant="body" tone={task.completed ? 'muted' : 'ink'} style={!task.completed ? styles.strong : undefined}>
              {task.title}
            </Txt>
            <Txt variant="meta" tone="muted" num>
              {task.price != null ? formatVnd(task.price) : '—'}
            </Txt>
          </Pressable>
          {pill ? <StatusPill tone={pill.tone} label={pill.label} /> : null}

          {!task.completed && (
            <TextInput
              style={styles.taskNoteInput}
              placeholder="Ghi chú tình trạng linh kiện"
              placeholderTextColor={C.faint}
              value={task.note}
              onChangeText={onNoteChange}
              accessibilityLabel={`Ghi chú cho ${task.title}`}
            />
          )}
        </View>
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
  const [completing, setCompleting] = useState(false);
  const completingRef = useRef(false);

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
      message: `Xóa "${task.title}" khỏi đơn? Tiền của mục này được trừ khỏi hóa đơn.`,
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
        message: 'Chỉ báo hoàn thành được sau khi khách đồng ý báo giá.',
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
        message: `Còn ${uncompleted.length} hạng mục chưa đánh dấu xong. Vẫn báo hoàn thành để mời khách nhận xe?`,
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
        ? 'Xe đã sửa xong tại gara? Khách sẽ nhận thông báo mời tới nhận xe và thanh toán.'
        : 'Xe đã sửa xong? Khách sẽ nhận yêu cầu thanh toán trên ứng dụng.',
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
    if (completingRef.current) return;
    completingRef.current = true;
    setCompleting(true);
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
    } finally {
      completingRef.current = false;
      setCompleting(false);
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
  const orderCode = job?.code ? `#${job.code}` : `#${requestId || '—'}`;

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

  // Lọc catalog theo category và từ khóa
  const filteredCatalog = catalogServices.filter((srv) => {
    const matchCat = !selectedCategoryId || srv.categoryId === selectedCategoryId;
    const matchQ = !searchCatalogQuery.trim() || srv.name?.toLowerCase().includes(searchCatalogQuery.toLowerCase());
    return matchCat && matchQ;
  });

  const goBack = () => {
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
  };

  const closePendingModal = () => {
    setPendingResolutionModalVisible(false);
    setPendingModalStep('LIST');
    setSelectedPendingItem(null);
  };

  // Chỉ đếm hạng mục đã được tính tiền: bỏ dòng bị từ chối và phát sinh còn chờ khách duyệt.
  const billedTasks = tasks.filter(
    (t) => t.status !== 'REJECTED' && !(t.status === 'PENDING' && t.phase === 'AT_GARAGE')
  );

  // Bảng tiền: tổng chỉ hiện một lần trên màn (DS-STF-06).
  const feeLines: MoneyLine[] = [{ label: 'Phí di chuyển & kiểm tra', amount: inspectionFee }];
  if (isTow || towingFee > 0) {
    feeLines.push({ label: 'Phí kéo xe về gara', sub: job?.towingReason ? `Lý do: ${job.towingReason}` : null, amount: towingFee });
  }
  feeLines.push({
    label: 'Sửa chữa & phụ tùng',
    sub: `${billedTasks.length} hạng mục · xong ${billedTasks.filter((t) => t.completed).length}/${billedTasks.length}`,
    amount: repairFee,
  });
  if (hasPaidDeposit) {
    feeLines.push({ label: 'Tạm tính', sub: 'Gara nhận đủ số này', amount: grossGrandTotal });
    feeLines.push({
      label: 'Tiền cọc khách đã đặt',
      sub: 'Về ví tiền mặt của gara khi xong đơn',
      amount: depositDeduction,
      deduct: true,
    });
  }

  const finishHint = !isApproved
    ? 'Khách chưa duyệt báo giá.'
    : pendingTasks.length > 0
    ? `${pendingTasks.length} hạng mục phát sinh còn chờ khách duyệt.`
    : undefined;

  const modalTone: Tone =
    confirmModal.type === 'error' || confirmModal.icon === 'delete'
      ? 'negative'
      : confirmModal.type === 'warn' || confirmModal.icon === 'warn'
      ? 'warning'
      : confirmModal.icon === 'check' || confirmModal.type === 'success'
      ? 'positive'
      : 'accent';
  const ModalIcon =
    confirmModal.icon === 'delete'
      ? Trash2
      : confirmModal.type === 'error'
      ? AlertOctagon
      : confirmModal.type === 'warn' || confirmModal.icon === 'warn'
      ? AlertCircle
      : CheckCircle2;

  return (
    <View style={styles.root}>
      {/* Header */}
      <SafeAreaView edges={['top']} style={styles.headerSafe}>
        <View style={styles.header}>
          <Pressable
            onPress={goBack}
            style={({ pressed }) => [styles.iconBtn, pressed && { backgroundColor: C.sunken }]}
            accessibilityRole="button"
            accessibilityLabel="Quay lại"
          >
            <ChevronLeft size={24} color={C.ink} strokeWidth={2.4} />
          </Pressable>
          <View style={styles.headerTitle}>
            <Txt variant="heading" accessibilityRole="header">
              {isTow ? 'Sửa tại gara' : 'Sửa tại chỗ'}
            </Txt>
            <Txt variant="meta" tone="muted" num>
              Đơn {orderCode}
            </Txt>
          </View>
          <View style={styles.iconBtn} />
        </View>
      </SafeAreaView>

      {loading && !job ? (
        <View style={styles.body} accessibilityLabel="Đang tải đơn">
          <Skeleton height={132} radius={R.card} />
          <Skeleton width="50%" height={20} />
          <Skeleton height={72} radius={R.field} />
          <Skeleton height={72} radius={R.field} />
          <Skeleton height={160} radius={R.card} />
        </View>
      ) : (
        <ScrollView style={styles.flex} contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
          {/* Tiến trình: đồng hồ (sửa tại chỗ) hoặc giờ hẹn bàn giao (tại gara) */}
          {!isTow ? (
            <View style={styles.card}>
              <Txt variant="meta" tone="muted">
                Thời gian sửa tại chỗ
              </Txt>
              <Txt
                variant="figure"
                num
                tone={isApproved ? 'ink' : 'muted'}
                accessibilityLiveRegion="none"
                accessibilityLabel={`Đã sửa ${formatTimer(seconds)}`}
              >
                {formatTimer(seconds)}
              </Txt>
              <Txt variant="body" tone={isApproved ? 'positive' : 'warning'}>
                {isApproved ? 'Khách đã duyệt báo giá, đang tính giờ.' : 'Chờ khách duyệt báo giá, chưa tính giờ.'}
              </Txt>
              <Button
                label={timerRunning ? 'Tạm dừng' : isApproved ? 'Tiếp tục' : 'Chờ khách duyệt'}
                icon={timerRunning ? Pause : Play}
                variant="secondary"
                size="md"
                fullWidth={false}
                onPress={() => {
                  if (!isApproved) {
                    Alert.alert(
                      'Chưa tính giờ',
                      'Đồng hồ chỉ bắt đầu đếm khi khách xác nhận đồng ý báo giá trên ứng dụng.'
                    );
                    return;
                  }
                  const nextState = !timerRunning;
                  setTimerRunning(nextState);
                  setIsManuallyPaused(!nextState);
                }}
              />
            </View>
          ) : (
            <View style={styles.card}>
              <StatusHero
                tone="positive"
                icon={Truck}
                title="Xe đang sửa tại gara"
                body={job?.towingReason ? `Lý do kéo xe: ${job.towingReason}` : undefined}
              />
              <View style={styles.divider} />
              <KeyValueRow
                label="Hẹn bàn giao xe"
                value={job?.estimatedCompletionAt ? formatDateTime(job.estimatedCompletionAt) : 'Chưa hẹn'}
                valueTone={job?.estimatedCompletionAt ? 'ink' : 'warning'}
                num
                strong
              />
              <Txt variant="meta" tone="muted">
                {job?.estimatedCompletionAt
                  ? 'Khách thấy giờ này trên ứng dụng để chủ động tới nhận xe.'
                  : 'Kiểm tra xong, hẹn giờ sửa xong để khách chủ động tới nhận xe.'}
              </Txt>
              <Button
                label={job?.estimatedCompletionAt ? 'Đổi giờ hẹn' : 'Hẹn giờ lấy xe'}
                icon={Calendar}
                variant="secondary"
                size="md"
                fullWidth={false}
                onPress={() => setEtaModalVisible(true)}
              />
            </View>
          )}

          {/* Hạng mục sửa chữa */}
          <View style={styles.section}>
            <SectionHeader
              title="Hạng mục sửa chữa"
              aside={tasks.length > 0 ? `Xong ${completedCount}/${tasks.length}` : undefined}
            />
            {/* Thêm phát sinh chỉ khi xe đã về gara (sửa tại chỗ thì làm đúng báo giá khách đã duyệt) */}
            {isTow && (
              <Button label="Thêm hạng mục phát sinh" icon={Plus} variant="secondary" onPress={openAddItemModal} />
            )}
            {tasks.length === 0 ? (
              <View style={styles.emptyBox}>
                <Txt variant="body" tone="muted" align="center">
                  {isTow
                    ? 'Chưa có hạng mục nào. Thêm hạng mục khi kiểm tra xe tại gara.'
                    : 'Báo giá khách đã duyệt chưa có hạng mục sửa chữa.'}
                </Txt>
              </View>
            ) : (
              <>
                <Txt variant="meta" tone="muted">
                  Chạm để đánh dấu xong. Vuốt sang trái để xóa nếu thêm nhầm.
                </Txt>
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
          </View>

          {/* Chi phí tạm tính */}
          <View style={styles.card}>
            <SectionHeader title="Chi phí tạm tính" />
            <FeeBreakdown
              lines={feeLines}
              total={{
                label: hasPaidDeposit ? 'Khách cần trả thêm' : 'Tổng tạm tính',
                amount: calculatedGrandTotal,
                size: 'title',
              }}
            />
          </View>

          {/* Xe & khách hàng */}
          <View style={styles.card}>
            <SectionHeader title="Xe & khách hàng" />
            {evidencePhoto ? (
              <Image
                source={{ uri: evidencePhoto }}
                style={styles.carImage}
                resizeMode="cover"
                accessibilityLabel="Ảnh hiện trường"
              />
            ) : null}
            <View>
              <KeyValueRow label="Khách hàng" value={customerName} />
              {customerPhone ? <KeyValueRow label="Số điện thoại" value={customerPhone} num /> : null}
              <KeyValueRow label="Loại xe" value={vehicleName} />
              <KeyValueRow label="Mã đơn" value={orderCode} num />
              {job?.symptom ? <KeyValueRow label="Sự cố ban đầu" value={job.symptom} /> : null}
            </View>
          </View>
        </ScrollView>
      )}

      {/* Một hành động chính, lý do chưa xong nằm ngay trên nút (DS-CMP-02) */}
      <StickyActionBar hint={finishHint} hintTone="warning">
        <Button label="Hoàn thành sửa chữa" icon={CheckCircle2} onPress={handleFinishRepair} busy={completing} />
      </StickyActionBar>

      {/* ── Thêm hạng mục phát sinh tại gara ── */}
      <Modal
        visible={addItemModalVisible}
        transparent
        animationType="slide"
        onRequestClose={() => {
          Keyboard.dismiss();
          setAddItemModalVisible(false);
        }}
      >
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.sheetOverlay}>
          <TouchableWithoutFeedback onPress={Keyboard.dismiss} accessible={false}>
            <View style={styles.flex} />
          </TouchableWithoutFeedback>

          <View style={styles.sheet}>
            <View style={styles.rowCenter}>
              <Txt variant="title" style={styles.flex} accessibilityRole="header">
                Thêm hạng mục phát sinh
              </Txt>
              <IconButton
                icon={X}
                label="Đóng"
                onPress={() => {
                  Keyboard.dismiss();
                  setAddItemModalVisible(false);
                }}
              />
            </View>

            <Notice tone="warning" icon={AlertCircle}>
              {`Hạng mục từ ${formatVnd(PENDING_APPROVAL_MIN)} cần khách duyệt trên ứng dụng trước khi tính vào hóa đơn.`}
            </Notice>

            <SegmentedControl<'CATALOG' | 'CUSTOM'>
              options={[
                { key: 'CATALOG', label: 'Từ danh mục' },
                { key: 'CUSTOM', label: 'Tự ghi' },
              ]}
              value={addItemMode}
              onChange={(k) => {
                Keyboard.dismiss();
                setAddItemMode(k);
              }}
            />

            {addItemMode === 'CATALOG' ? (
              <View style={styles.sheetBody}>
                <View style={styles.search}>
                  <Search size={20} color={C.muted} strokeWidth={2.2} />
                  <TextInput
                    style={styles.searchInput}
                    placeholder="Tìm dịch vụ, phụ tùng"
                    placeholderTextColor={C.faint}
                    value={searchCatalogQuery}
                    onChangeText={setSearchCatalogQuery}
                    accessibilityLabel="Tìm dịch vụ"
                  />
                  {searchCatalogQuery ? (
                    <IconButton icon={X} label="Xóa từ khóa" onPress={() => setSearchCatalogQuery('')} />
                  ) : null}
                </View>

                {categories.length > 0 && (
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipScroll} contentContainerStyle={styles.chips}>
                    <OptionChip label="Tất cả" selected={selectedCategoryId === null} onPress={() => setSelectedCategoryId(null)} />
                    {categories.map((c) => (
                      <OptionChip
                        key={c.id}
                        label={c.name}
                        selected={selectedCategoryId === c.id}
                        onPress={() => setSelectedCategoryId(c.id)}
                      />
                    ))}
                  </ScrollView>
                )}

                {loadingCatalog ? (
                  <View style={styles.section} accessibilityLabel="Đang tải danh mục">
                    <Skeleton height={56} radius={R.field} />
                    <Skeleton height={56} radius={R.field} />
                  </View>
                ) : filteredCatalog.length === 0 ? (
                  <Txt variant="body" tone="muted" align="center" style={styles.emptyText}>
                    Không có dịch vụ phù hợp.
                  </Txt>
                ) : (
                  <ScrollView style={styles.catalogList} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
                    {filteredCatalog.map((srv) => {
                      const isSelected = selectedCatalogItems.some((it) => it.id === srv.id);
                      return (
                        <Pressable
                          key={srv.id}
                          style={({ pressed }) => [
                            styles.catalogRow,
                            isSelected && styles.catalogRowOn,
                            pressed && !isSelected && { backgroundColor: C.sunken },
                          ]}
                          onPress={() => toggleCatalogItem(srv)}
                          accessibilityRole="checkbox"
                          accessibilityState={{ checked: isSelected }}
                          accessibilityLabel={`${srv.name}, ${formatVnd(srv.price || 0)}`}
                        >
                          <View style={[styles.checkbox, isSelected && styles.checkboxOn]}>
                            {isSelected && <Check size={16} color={C.onFill} strokeWidth={3} />}
                          </View>
                          <View style={styles.flex}>
                            <Txt variant="body" style={isSelected ? styles.strong : undefined}>
                              {srv.name}
                            </Txt>
                            {srv.categoryName ? (
                              <Txt variant="meta" tone="muted">
                                {srv.categoryName}
                              </Txt>
                            ) : null}
                          </View>
                          <Txt variant="body" num>
                            {formatVnd(srv.price || 0)}
                          </Txt>
                        </Pressable>
                      );
                    })}
                  </ScrollView>
                )}

                {selectedCatalogItems.length > 0 ? (
                  <View style={styles.section}>
                    <View style={styles.rowCenter}>
                      <Txt variant="label" style={styles.flex}>
                        Đã chọn {selectedCatalogItems.length} dịch vụ
                      </Txt>
                      <Txt variant="label" num>
                        +{formatVnd(totalSelectedCatalogPrice)}
                      </Txt>
                    </View>
                    <TextInput
                      style={styles.input}
                      placeholder="Lý do phát sinh (không bắt buộc)"
                      placeholderTextColor={C.faint}
                      value={catalogNote}
                      onChangeText={setCatalogNote}
                    />
                    <Button
                      label={`Thêm ${selectedCatalogItems.length} hạng mục · +${formatVnd(totalSelectedCatalogPrice)}`}
                      icon={Check}
                      onPress={handleAddCatalogItem}
                      busy={submittingItem}
                    />
                  </View>
                ) : (
                  <Txt variant="meta" tone="muted">
                    Chạm để chọn, có thể chọn nhiều mục cùng lúc.
                  </Txt>
                )}
              </View>
            ) : (
              <ScrollView style={styles.customForm} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
                <View style={styles.formBody}>
                  <View style={styles.field}>
                    <Txt variant="label">
                      Tên việc / linh kiện <Txt variant="meta" tone="muted">(bắt buộc)</Txt>
                    </Txt>
                    <TextInput
                      style={styles.input}
                      placeholder="VD: Thay dây curoa, chỉnh phanh"
                      placeholderTextColor={C.faint}
                      value={customName}
                      onChangeText={setCustomName}
                    />
                  </View>

                  <View style={styles.field}>
                    <View style={styles.rowCenter}>
                      <Txt variant="label" style={styles.flex}>
                        Đơn giá <Txt variant="meta" tone="muted">(bắt buộc)</Txt>
                      </Txt>
                      <Button label="Ẩn bàn phím" variant="ghost" size="md" fullWidth={false} onPress={() => Keyboard.dismiss()} />
                    </View>
                    <TextInput
                      style={[styles.input, styles.moneyInput]}
                      placeholder="VD: 150.000"
                      placeholderTextColor={C.faint}
                      keyboardType="numeric"
                      returnKeyType="done"
                      blurOnSubmit={true}
                      onSubmitEditing={() => Keyboard.dismiss()}
                      value={groupThousands(customPrice)}
                      onChangeText={(val: string) => {
                        const num = val.replace(/\D/g, '');
                        setCustomPrice(num);
                      }}
                      accessibilityLabel="Đơn giá, đồng"
                    />
                  </View>

                  <View style={styles.field}>
                    <Txt variant="label">Lý do phát sinh</Txt>
                    <TextInput
                      style={[styles.input, styles.textArea]}
                      placeholder="VD: Linh kiện cũ mòn rỉ, phát hiện khi tháo máy"
                      placeholderTextColor={C.faint}
                      multiline
                      value={customNote}
                      onChangeText={setCustomNote}
                    />
                  </View>

                  <Button
                    label={`Thêm vào đơn · +${formatVnd(parseInt(customPrice, 10) || 0)}`}
                    icon={Check}
                    onPress={handleConfirmCustomItem}
                    busy={submittingItem}
                  />
                </View>
              </ScrollView>
            )}
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* ── Thông báo & xác nhận ── */}
      <Dialog
        visible={confirmModal.visible}
        onRequestClose={() => setConfirmModal((prev) => ({ ...prev, visible: false }))}
        tone={modalTone}
        icon={ModalIcon}
        title={confirmModal.title}
        body={confirmModal.message}
      >
        {confirmModal.type === 'confirm' ? (
          <>
            <Button
              label={confirmModal.confirmText || 'Xác nhận'}
              variant={confirmModal.icon === 'delete' ? 'danger' : 'primary'}
              onPress={() => {
                if (confirmModal.onConfirm) confirmModal.onConfirm();
              }}
            />
            <Button
              label={confirmModal.cancelText || 'Kiểm tra lại'}
              variant="ghost"
              onPress={() => {
                if (confirmModal.onCancel) confirmModal.onCancel();
                setConfirmModal((prev) => ({ ...prev, visible: false }));
              }}
            />
          </>
        ) : (
          <Button
            label={confirmModal.confirmText || 'Đã hiểu'}
            variant="secondary"
            onPress={() => {
              if (confirmModal.onConfirm) {
                confirmModal.onConfirm();
              } else {
                setConfirmModal((prev) => ({ ...prev, visible: false }));
              }
            }}
          />
        )}
      </Dialog>

      {/* ── Hẹn giờ bàn giao xe tại gara ── */}
      <Modal visible={etaModalVisible} transparent animationType="fade" onRequestClose={() => setEtaModalVisible(false)}>
        <View style={styles.dialogOverlay}>
          <View style={styles.dialogBox}>
            <View style={styles.rowCenter}>
              <Txt variant="title" style={styles.flex} accessibilityRole="header">
                Hẹn giờ bàn giao xe
              </Txt>
              <IconButton icon={X} label="Đóng" onPress={() => setEtaModalVisible(false)} disabled={updatingEta} />
            </View>
            <Txt variant="body" tone="muted">
              Chọn giờ dự kiến sửa xong để khách chủ động tới nhận xe.
            </Txt>

            <ScrollView style={styles.etaScroll} keyboardShouldPersistTaps="handled" nestedScrollEnabled>
              <View style={styles.formBody}>
                <View style={styles.section}>
                  <Button
                    label="Ngày mai, 17:00"
                    icon={Calendar}
                    variant="secondary"
                    size="md"
                    onPress={() => handleSetEtaFixed(1, 17, 0)}
                    disabled={updatingEta}
                  />
                  <Button
                    label="Ngày mốt, 17:00"
                    icon={Calendar}
                    variant="secondary"
                    size="md"
                    onPress={() => handleSetEtaFixed(2, 17, 0)}
                    disabled={updatingEta}
                  />
                </View>

                <SectionHeader title="Chọn ngày giờ khác" />
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
                  {[1, 2, 3, 4, 5, 6, 7].map((days) => (
                    <OptionChip
                      key={days}
                      label={getDateChipLabel(days).replace('\n', ' · ')}
                      selected={customDaysAhead === days}
                      onPress={() => setCustomDaysAhead(days)}
                    />
                  ))}
                </ScrollView>

                <View style={styles.timeRow}>
                  <TimeField
                    label="Giờ"
                    value={customHour}
                    onDecrement={() => setCustomHour((prev) => (prev > 0 ? prev - 1 : 23))}
                    onIncrement={() => setCustomHour((prev) => (prev < 23 ? prev + 1 : 0))}
                  />
                  <TimeField
                    label="Phút"
                    value={customMinute}
                    onDecrement={() => setCustomMinute((prev) => (prev >= 15 ? prev - 15 : 45))}
                    onIncrement={() => setCustomMinute((prev) => (prev <= 30 ? prev + 15 : 0))}
                  />
                </View>

                <Button
                  label={`Hẹn lúc ${getFullCustomEtaLabel()}`}
                  icon={CheckCircle2}
                  onPress={() => handleSetEtaFixed(customDaysAhead, customHour, customMinute)}
                  busy={updatingEta}
                />
              </View>
            </ScrollView>

            <Button label="Đóng" variant="ghost" onPress={() => setEtaModalVisible(false)} disabled={updatingEta} />
          </View>
        </View>
      </Modal>

      {/* ── Xử lý hạng mục phát sinh chưa được duyệt ── */}
      <Modal
        visible={pendingResolutionModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => {
          if (!submittingPendingAction) closePendingModal();
        }}
      >
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.dialogOverlay}>
          <View style={styles.dialogBox}>
            {pendingModalStep === 'LIST' && (
              <>
                <View style={styles.rowCenter}>
                  <AlertCircle size={24} color={C.warning} strokeWidth={2.2} />
                  <Txt variant="title" style={styles.flex} accessibilityRole="header">
                    Còn hạng mục chờ khách duyệt
                  </Txt>
                  <IconButton icon={X} label="Đóng" onPress={closePendingModal} disabled={submittingPendingAction} />
                </View>
                <Txt variant="body" tone="muted">
                  {`Phát sinh từ ${formatVnd(PENDING_APPROVAL_MIN)} cần khách duyệt trước khi chốt đơn. Xử lý từng mục hoặc tất cả.`}
                </Txt>

                <KeyValueRow label="Tổng phát sinh" value={`+${formatVnd(totalPendingAmount)}`} num strong />

                <ScrollView style={styles.pendingList} keyboardShouldPersistTaps="handled" nestedScrollEnabled>
                  {pendingTasks.map((item) => (
                    <View key={item.id} style={styles.pendingItem}>
                      <View style={styles.rowTop}>
                        <Txt variant="body" style={[styles.flex, styles.strong]} numberOfLines={2}>
                          {item.title}
                        </Txt>
                        <Txt variant="body" num>
                          {formatVnd(item.price || 0)}
                        </Txt>
                      </View>
                      <View style={styles.rowCenter}>
                        <Button
                          label="Khách đồng ý"
                          icon={Check}
                          variant="secondary"
                          size="md"
                          fullWidth={false}
                          style={styles.flex}
                          disabled={submittingPendingAction}
                          onPress={() => {
                            setSelectedPendingItem(item);
                            setConfirmNote('Khách đồng ý trực tiếp / qua điện thoại');
                            setConfirmEvidencePhoto(null);
                            setPendingModalStep('CONFIRM');
                          }}
                        />
                        <Button
                          label="Không làm"
                          variant="dangerGhost"
                          size="md"
                          fullWidth={false}
                          style={styles.flex}
                          disabled={submittingPendingAction}
                          onPress={() => {
                            setSelectedPendingItem(item);
                            setPendingModalStep('REJECT');
                          }}
                        />
                      </View>
                    </View>
                  ))}
                </ScrollView>

                <View style={styles.field}>
                  <Txt variant="label">Liên hệ khách</Txt>
                  <ContactActions
                    onMessage={openCustomerChat}
                    onFreeCall={freeCallCustomer}
                    onCall={callCustomerPhone}
                    phone={customerPhone}
                  />
                </View>

                <View style={styles.dialogActions}>
                  <Button
                    label="Khách đồng ý tất cả"
                    icon={CheckCircle2}
                    disabled={submittingPendingAction}
                    onPress={() => {
                      setSelectedPendingItem(null);
                      setConfirmNote('Khách đồng ý toàn bộ trực tiếp / qua điện thoại');
                      setConfirmEvidencePhoto(null);
                      setPendingModalStep('CONFIRM');
                    }}
                  />
                  <Button
                    label="Không làm tất cả"
                    variant="dangerGhost"
                    size="md"
                    disabled={submittingPendingAction}
                    onPress={() => {
                      setSelectedPendingItem(null);
                      setPendingModalStep('REJECT');
                    }}
                  />
                  <Button
                    label="Để khách tự duyệt trên ứng dụng"
                    variant="ghost"
                    size="md"
                    disabled={submittingPendingAction}
                    onPress={closePendingModal}
                  />
                </View>
              </>
            )}

            {pendingModalStep === 'CONFIRM' && (
              <>
                <CheckCircle2 size={28} color={C.positive} strokeWidth={2.2} />
                <Txt variant="title" accessibilityRole="header">
                  {selectedPendingItem ? 'Khách đồng ý mục này?' : `Khách đồng ý cả ${pendingTasks.length} mục?`}
                </Txt>
                <Txt variant="body" tone="muted">
                  Xác nhận khi khách đã đồng ý trực tiếp tại gara hoặc qua điện thoại.
                </Txt>

                <View style={styles.summaryBox}>
                  <Txt variant="body" style={styles.strong}>
                    {selectedPendingItem ? selectedPendingItem.title : `Tất cả ${pendingTasks.length} hạng mục phát sinh`}
                  </Txt>
                  <Txt variant="meta" tone="muted" num>
                    Cộng vào hóa đơn +{formatVnd(selectedPendingItem ? (selectedPendingItem.price || 0) : totalPendingAmount)}
                  </Txt>
                </View>

                <View style={styles.field}>
                  <Txt variant="label">Ảnh bằng chứng (nên có)</Txt>
                  {confirmEvidencePhoto ? (
                    <View>
                      <Image source={{ uri: confirmEvidencePhoto }} style={styles.proofImg} />
                      <View style={styles.proofRemove}>
                        <IconButton icon={X} label="Bỏ ảnh" onPress={() => setConfirmEvidencePhoto(null)} onDark />
                      </View>
                    </View>
                  ) : (
                    <View style={styles.rowCenter}>
                      <Button label="Chụp ảnh" icon={Camera} variant="secondary" size="md" fullWidth={false} style={styles.flex} onPress={takeProofPhoto} />
                      <Button label="Chọn ảnh" icon={FileText} variant="secondary" size="md" fullWidth={false} style={styles.flex} onPress={pickProofPhoto} />
                    </View>
                  )}
                </View>

                <View style={styles.field}>
                  <Txt variant="label">Ghi chú thỏa thuận</Txt>
                  <TextInput
                    style={styles.input}
                    placeholder="VD: Khách đứng tại gara đồng ý"
                    placeholderTextColor={C.faint}
                    value={confirmNote}
                    onChangeText={setConfirmNote}
                  />
                </View>

                <View style={styles.dialogActions}>
                  <Button label="Xác nhận & cộng tiền" icon={CheckCircle2} onPress={submitStaffConfirm} busy={submittingPendingAction} />
                  <Button
                    label="Quay lại"
                    variant="ghost"
                    disabled={submittingPendingAction}
                    onPress={() => {
                      setPendingModalStep('LIST');
                      setSelectedPendingItem(null);
                    }}
                  />
                </View>
              </>
            )}

            {pendingModalStep === 'REJECT' && (
              <>
                <X size={28} color={C.negative} strokeWidth={2.4} />
                <Txt variant="title" accessibilityRole="header">
                  {selectedPendingItem ? 'Không làm mục này?' : 'Không làm tất cả phát sinh?'}
                </Txt>
                <View style={styles.summaryBox}>
                  <Txt variant="body" style={styles.strong}>
                    {selectedPendingItem ? selectedPendingItem.title : `Tất cả ${pendingTasks.length} hạng mục phát sinh`}
                  </Txt>
                  <Txt variant="meta" tone="muted" num>
                    {formatVnd(selectedPendingItem ? (selectedPendingItem.price || 0) : totalPendingAmount)} · không tính tiền
                  </Txt>
                </View>
                <Txt variant="body" tone="muted">
                  {selectedPendingItem
                    ? 'Gara không làm và không tính tiền mục này vào hóa đơn của khách.'
                    : 'Gara không làm và không tính tiền các mục này vào hóa đơn của khách.'}
                </Txt>
                <View style={styles.dialogActions}>
                  <Button label="Xác nhận không làm" variant="danger" onPress={confirmStaffReject} busy={submittingPendingAction} />
                  <Button
                    label="Quay lại"
                    variant="ghost"
                    disabled={submittingPendingAction}
                    onPress={() => {
                      setPendingModalStep('LIST');
                      setSelectedPendingItem(null);
                    }}
                  />
                </View>
              </>
            )}
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </View>
  );
}

/** Nút chỉ có icon 44pt, có nhãn cho trình đọc màn hình (DS-A11Y-01). */
function IconButton({
  icon: Icon,
  label,
  onPress,
  disabled,
  onDark,
}: {
  icon: typeof X;
  label: string;
  onPress: () => void;
  disabled?: boolean;
  /** Nằm trên ảnh: nền tối mờ để icon trắng đọc được. */
  onDark?: boolean;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled }}
      style={({ pressed }) => [
        styles.iconBtn,
        onDark && styles.iconBtnOnDark,
        pressed && !onDark && { backgroundColor: C.sunken },
      ]}
    >
      <Icon size={22} color={onDark ? C.onFill : disabled ? C.iconFaint : C.ink} strokeWidth={2.2} />
    </Pressable>
  );
}

/** Ô chỉnh giờ / phút: −  09  + (mỗi nút 44pt). */
function TimeField({
  label,
  value,
  onDecrement,
  onIncrement,
}: {
  label: string;
  value: number;
  onDecrement: () => void;
  onIncrement: () => void;
}) {
  return (
    <View style={styles.timeField}>
      <Txt variant="meta" tone="muted">
        {label}
      </Txt>
      <View
        style={styles.timeControl}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={label}
        accessibilityValue={{ text: String(value).padStart(2, '0') }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={(e) => {
          if (e.nativeEvent.actionName === 'increment') onIncrement();
          if (e.nativeEvent.actionName === 'decrement') onDecrement();
        }}
      >
        <Pressable style={({ pressed }) => [styles.iconBtn, pressed && { backgroundColor: C.sunken }]} onPress={onDecrement}>
          <Minus size={20} color={C.ink} strokeWidth={2.4} />
        </Pressable>
        <Txt variant="title" num maxFontSizeMultiplier={MAX_FONT_SCALE} style={styles.timeValue}>
          {String(value).padStart(2, '0')}
        </Txt>
        <Pressable style={({ pressed }) => [styles.iconBtn, pressed && { backgroundColor: C.sunken }]} onPress={onIncrement}>
          <Plus size={20} color={C.ink} strokeWidth={2.4} />
        </Pressable>
      </View>
    </View>
  );
}

// Nút xoá nền tối trên ảnh bằng chứng — lớp phủ ảnh, ngoại lệ duy nhất ngoài token.
const PHOTO_SCRIM = 'rgba(15,23,42,0.6)';

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.ground },
  flex: { flex: 1 },
  flexGapXs: { flex: 1, gap: S.xs },
  strong: { fontWeight: '600' },
  rowCenter: { flexDirection: 'row', alignItems: 'center', gap: S.sm },
  rowTop: { flexDirection: 'row', alignItems: 'flex-start', gap: S.md },
  headerSafe: { backgroundColor: C.surface, borderBottomWidth: 1, borderBottomColor: C.border },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: S.sm, paddingVertical: S.xs, gap: S.xs },
  headerTitle: { flex: 1, alignItems: 'center' },
  iconBtn: {
    width: HIT.min,
    height: HIT.min,
    borderRadius: R.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconBtnOnDark: { backgroundColor: PHOTO_SCRIM },
  body: { padding: LAYOUT.gutter, gap: LAYOUT.sectionGap, paddingBottom: S.xxl },
  section: { gap: S.md },
  card: {
    backgroundColor: C.surface,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: R.card,
    padding: LAYOUT.cardPad,
    gap: S.md,
  },
  divider: { height: 1, backgroundColor: C.border },
  emptyBox: {
    backgroundColor: C.surface,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: R.card,
    padding: S.xl,
  },
  emptyText: { paddingVertical: S.xl },
  carImage: { width: '100%', height: 180, borderRadius: R.field, backgroundColor: C.sunken },

  // Hạng mục (vuốt để xoá)
  swipeContainer: { position: 'relative', borderRadius: R.field, overflow: 'hidden' },
  swipeDeleteBox: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    width: 84,
    backgroundColor: C.negative,
  },
  swipeDeleteBtn: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: S.xs },
  taskItem: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: S.xs,
    backgroundColor: C.surface,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: R.field,
    paddingVertical: S.sm,
    paddingRight: S.md,
  },
  taskItemDone: { backgroundColor: C.sunken },
  taskCheckHit: { width: 48, minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  checkbox: {
    width: 24,
    height: 24,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: C.borderStrong,
    backgroundColor: C.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkboxDone: { backgroundColor: C.positive, borderColor: C.positive },
  checkboxOn: { backgroundColor: C.accent, borderColor: C.accent },
  taskNoteInput: {
    ...INPUT_TEXT,
    minHeight: HIT.min,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: R.field,
    paddingHorizontal: S.md,
    paddingVertical: S.sm,
    backgroundColor: C.surface,
    marginTop: S.xs,
  },

  // Sheet thêm hạng mục
  sheetOverlay: { flex: 1, backgroundColor: C.scrim, justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: C.surface,
    borderTopLeftRadius: R.sheet,
    borderTopRightRadius: R.sheet,
    padding: S.lg,
    paddingBottom: S.xl,
    gap: S.md,
    maxHeight: '90%',
    ...E.e3,
  },
  sheetBody: { gap: S.md, flexShrink: 1 },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.sm,
    minHeight: 48,
    paddingLeft: S.md,
    borderWidth: 1,
    borderColor: C.borderStrong,
    borderRadius: R.field,
    backgroundColor: C.surface,
  },
  searchInput: { ...INPUT_TEXT, flex: 1, paddingVertical: S.sm },
  chipScroll: { flexGrow: 0 },
  chips: { gap: S.sm, paddingRight: S.lg },
  catalogList: { maxHeight: 240 },
  catalogRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.md,
    minHeight: 56,
    paddingHorizontal: S.md,
    paddingVertical: S.sm,
    borderRadius: R.field,
  },
  catalogRowOn: { backgroundColor: C.accentSoft },
  customForm: { maxHeight: 420 },
  formBody: { gap: S.lg, paddingBottom: S.sm },
  field: { gap: S.sm },
  input: {
    ...INPUT_TEXT,
    minHeight: 48,
    borderWidth: 1,
    borderColor: C.borderStrong,
    borderRadius: R.field,
    paddingHorizontal: S.md,
    paddingVertical: S.sm,
    backgroundColor: C.surface,
  },
  moneyInput: { fontWeight: '600', fontVariant: ['tabular-nums'] },
  textArea: { minHeight: 88, textAlignVertical: 'top', paddingTop: S.md },

  // Hộp thoại
  dialogOverlay: { flex: 1, backgroundColor: C.scrim, justifyContent: 'center', alignItems: 'center', padding: S.lg },
  dialogBox: {
    width: '100%',
    maxWidth: 400,
    maxHeight: '92%',
    backgroundColor: C.surface,
    borderRadius: R.sheet,
    padding: S.xl,
    gap: S.md,
    ...E.e3,
  },
  dialogActions: { gap: S.sm, marginTop: S.xs },
  etaScroll: { flexGrow: 0 },
  timeRow: { flexDirection: 'row', gap: S.md },
  timeField: { flex: 1, gap: S.xs },
  timeControl: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderWidth: 1.5,
    borderColor: C.borderStrong,
    borderRadius: R.pill,
  },
  timeValue: { ...T.title, textAlign: 'center', minWidth: 40 },
  pendingList: { maxHeight: 240, flexGrow: 0 },
  pendingItem: { gap: S.sm, paddingVertical: S.md, borderTopWidth: 1, borderTopColor: C.rule },
  summaryBox: { backgroundColor: C.sunken, borderRadius: R.field, padding: S.md, gap: 2 },
  proofImg: { width: '100%', height: 160, borderRadius: R.field, backgroundColor: C.sunken },
  proofRemove: { position: 'absolute', top: S.sm, right: S.sm },
});
