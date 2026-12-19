import { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  StatusBar,
  Alert,
  Linking,
  Platform,
  Animated,
  Easing,
  ActivityIndicator,
  useWindowDimensions,
  AccessibilityInfo,
  Pressable,
  PanResponder,
  Share,
  Modal,
  TextInput,
  KeyboardAvoidingView,
  Image,
  ScrollView,
} from 'react-native';
import * as Clipboard from 'expo-clipboard';
import * as ImagePicker from 'expo-image-picker';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter, useLocalSearchParams, useFocusEffect } from 'expo-router';
import { WebView } from 'react-native-webview';
const RNWebView = WebView as any;
import {
  ChevronLeft,
  ArrowLeft,
  Home,
  Phone,
  Star,
  FileText,
  Wrench,
  ShieldCheck,
  CheckCircle2,
  X,
  SearchX,
  Share2,
  LocateFixed,
  Lightbulb,
  CreditCard,
  RotateCcw,
  Navigation,
  Receipt,
  Clock,
  AlertTriangle,
  AlertCircle,
  MapPin,
  Camera,
  Copy,
  ExternalLink,
  Compass,
} from 'lucide-react-native';
import * as Location from 'expo-location';
import { rescueApi, RescueRequestDto, RescueStatus } from '../../api/rescueApi';
import { resolveFileUrl } from '../../api/axiosClient';
import { complaintApi, ComplaintDto } from '../../api/complaintApi';
import { ratingApi } from '../../api/ratingApi';
import { useCustomerLocationShare } from '../../navigation/customerLocationShare';
import { buildNavMapHtml, setPersonJs } from '../../navigation/navMapHtml';
import { useRescueTarget } from '../../navigation/rescueTarget';
import { useRouteTracker } from '../../navigation/useRouteTracker';
import { useRescueNavigation } from '../../navigation/useRescueNavigation';
import { formatVnd } from '../../utils/rescueFee';
import RatingModal from '../../components/RatingModal';
import ComplaintModal from '../../components/ComplaintModal';
import ComplaintTrackingModal from '../../components/ComplaintTrackingModal';
import { canFreeCall } from '../../utils/call';
import { callManager } from '../../realtime/callManager';
import { C, E, HIT, LAYOUT, R, S } from '@/theme/tokens';
import {
  Button,
  ContactActions,
  ErrorState,
  FeeBreakdown,
  Notice,
  PeerCard,
  Skeleton,
  StaleBanner,
  StatusHero,
  Txt,
  type MoneyLine,
} from '@/components/rescue';

// Màu lấy từ design system (src/theme/tokens.ts). Alias giữ tên cũ cho các khối chưa tách (modal, luồng kéo xe).
const BRAND = C.accent;
const GREEN = C.positive;
const AMBER_BG = C.warningBg;
const AMBER_INK = C.warningInk;
const DANGER = C.negative;
const DANGER_BG = C.negativeBg;
const INK = C.ink;
const SUB = C.muted;
const LINE = C.border;
const CARD = C.surface;
const BG = C.ground;
const FIELD = C.sunken;

const STEPS = ['Tìm gara', 'Nhận đơn', 'Đang đến', 'Đã đến', 'Thanh toán'];
const POLL_MS = 4000;
const TERMINAL: RescueStatus[] = ['NO_GARAGE_FOUND', 'DECLINED', 'CANCELLED', 'PAID', 'RATED'];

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

const SAFETY_TIPS = [
  'Bật đèn cảnh báo nguy hiểm để xe khác dễ thấy.',
  'Rời khỏi lòng đường, đứng ở nơi an toàn, sau rào chắn nếu có.',
  'Đặt vật cảnh báo cách xe khoảng 5–10 m về phía sau.',
];

function stepOf(status?: RescueStatus): number {
  switch (status) {
    case 'ACCEPTED':
    case 'ASSIGNED':
      return 1;
    case 'EN_ROUTE':
      return 2;
    case 'ARRIVED':
    case 'DIAGNOSED':
    case 'REPAIRING_ONSITE':
    case 'TOW_TO_GARAGE':
    case 'TOWING':
      return 3;
    case 'COMPLETED':
    case 'AWAITING_PAYMENT':
    case 'PAID':
    case 'RATED':
      return 4;
    default:
      return 0;
  }
}

function mmss(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

// Đốm sáng chạy dọc đoạn "đang diễn ra" — kích thước & khoảng chừa để không đè lên chấm.
const COMET = 10;
const SEG_START_INSET = 9; // chừa mép chấm hiện tại (to hơn)
const SEG_END_INSET = 4; // để đốm chạy sát tới chấm kế tiếp

export default function RescueTrackingScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ id?: string; lat?: string; lng?: string; from?: string }>();
  const requestId = params.id ? parseInt(params.id, 10) : NaN;
  const insets = useSafeAreaInsets();
  const webRef = useRef<WebView>(null);
  // Sheet 2 nấc tính theo kích thước màn thật (xoay màn / chia đôi màn hình vẫn đúng).
  const { height: winH } = useWindowDimensions();
  const SHEET_MAX = Math.round(winH * 0.88);
  const SHEET_MIN = Math.round(winH * 0.48);
  const DRAG_RANGE = SHEET_MAX - SHEET_MIN;
  const dragRangeRef = useRef(DRAG_RANGE);

  const [data, setData] = useState<RescueRequestDto | null>(null);
  const [loading, setLoading] = useState(true);
  // Trạng thái mạng (DS-STA-02/03): poll lỗi → báo mất kết nối, giữ dữ liệu cũ.
  const [pollError, setPollError] = useState(false);
  const [lastOkAt, setLastOkAt] = useState<Date | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const retryLoad = () => setReloadKey((k) => k + 1);
  const [mapError, setMapError] = useState(false);
  const [mapKey, setMapKey] = useState(0);
  const [reduceMotion, setReduceMotion] = useState(false);
  const [nowTs, setNowTs] = useState(() => Date.now());
  const [etaSec, setEtaSec] = useState<number | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [showRatingModal, setShowRatingModal] = useState(false);
  const [showComplaintModal, setShowComplaintModal] = useState(false);
  const [existingComplaint, setExistingComplaint] = useState<ComplaintDto | null>(null);
  const [showComplaintTrackingModal, setShowComplaintTrackingModal] = useState(false);
  const [locationShareBusy, setLocationShareBusy] = useState(false);

  // Giải trình cáo buộc bom đơn
  const [counterModalVisible, setCounterModalVisible] = useState(false);
  const [counterExplanation, setCounterExplanation] = useState('');
  const [counterPhotoUri, setCounterPhotoUri] = useState<string | null>(null);
  const [submittingCounter, setSubmittingCounter] = useState(false);

  // Thanh toán cọc 50.000đ qua PayOS VietQR ngay trong app
  const [creatingDepositLink, setCreatingDepositLink] = useState(false);
  const [depositPayOSData, setDepositPayOSData] = useState<any | null>(null);
  const [depositPayOSModalVisible, setDepositPayOSModalVisible] = useState(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  const copyToClipboard = async (text: string, fieldName: string) => {
    try {
      await Clipboard.setStringAsync(text);
      setCopiedField(fieldName);
      setTimeout(() => setCopiedField(null), 2000);
    } catch { }
  };

  const pulse = useRef(new Animated.Value(0)).current;
  const ringScale = pulse.interpolate({ inputRange: [0, 1], outputRange: [0.7, 2.2] });
  const ringOpacity = pulse.interpolate({ inputRange: [0, 1], outputRange: [0.45, 0] });
  const cometX = useRef(new Animated.Value(0)).current;
  const [stepperW, setStepperW] = useState(0);
  const declinedAlertShownRef = useRef(false);
  const paidModalShownRef = useRef(false);

  // 2-snap bottom sheet (thu gọn / mở rộng).
  const translateY = useRef(new Animated.Value(DRAG_RANGE)).current;
  const startYRef = useRef(DRAG_RANGE);
  const snapTo = (to: number) =>
    Animated.spring(translateY, { toValue: to, useNativeDriver: true, bounciness: 2, speed: 14 }).start();
  const pan = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dy) > 6,
      onPanResponderGrant: () => translateY.stopAnimation((v) => (startYRef.current = v)),
      onPanResponderMove: (_, g) => {
        const next = Math.max(0, Math.min(dragRangeRef.current, startYRef.current + g.dy));
        translateY.setValue(next);
      },
      onPanResponderRelease: (_, g) => {
        const cur = startYRef.current + g.dy;
        snapTo(cur > dragRangeRef.current / 2 ? dragRangeRef.current : 0);
      },
    })
  ).current;
  useEffect(() => {
    if (dragRangeRef.current === DRAG_RANGE) return;
    dragRangeRef.current = DRAG_RANGE;
    translateY.setValue(DRAG_RANGE);
  }, [DRAG_RANGE, translateY]);

  // Tôn trọng tuỳ chọn "Giảm chuyển động" của hệ thống (DS-MOT-02).
  useEffect(() => {
    AccessibilityInfo.isReduceMotionEnabled()
      .then(setReduceMotion)
      .catch(() => {});
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduceMotion);
    return () => sub.remove();
  }, []);

  const status = data?.status;
  const activeStep = stepOf(status);
  const searching = status === 'DRAFT' || status === 'SEARCHING' || status === 'PENDING_GARAGE';

  // Lập tức reset state đơn cũ khi đổi requestId để không bị hiển thị chồng chéo dữ liệu đơn trước
  useEffect(() => {
    setData(null);
    setExistingComplaint(null);
    setLoading(true);
    setEtaSec(null);
    setShowRatingModal(false);
    setShowComplaintModal(false);
    setShowComplaintTrackingModal(false);
    declinedAlertShownRef.current = false;
    paidModalShownRef.current = false;
  }, [requestId]);

  // Poll trạng thái thật (lỗi mạng → thử lại êm).
  useEffect(() => {
    if (Number.isNaN(requestId)) {
      setLoading(false);
      return;
    }
    let alive = true;
    let timer: any;
    const tick = async () => {
      try {
        const res = await rescueApi.getStatus(requestId);
        if (!alive) return;
        setData(res);
        setLoading(false);
        setPollError(false);
        setLastOkAt(new Date());

        // Thợ gửi báo giá (DIAGNOSED): KHÔNG tự mở màn duyệt — khách tự bấm "Xem & duyệt báo giá" trên sheet.

        // COMPLETED: khách không tự chọn hình thức thanh toán nữa — trả trực tiếp cho nhân viên,
        // màn này hiện hoá đơn và tự chuyển sang PAID khi nhân viên xác nhận / payOS báo về.

        // Khi đơn hoàn tất thanh toán (PAID / RATED) -> tự động mở modal đánh giá
        if ((res.status === 'PAID' || res.status === 'RATED') && !res.rated && !paidModalShownRef.current) {
          paidModalShownRef.current = true;
          setTimeout(() => {
            setShowRatingModal(true);
          }, 600);
        }

        // Khi gara từ chối hoặc hết hạn 90s -> lập tức thông báo để khách chọn gara khác ngay
        if (res.status === 'DECLINED' && !declinedAlertShownRef.current) {
          declinedAlertShownRef.current = true;
          Alert.alert(
            'Gara không nhận yêu cầu',
            `${res.garage?.name || 'Gara bạn chọn'} đã từ chối hoặc không phản hồi trong 90 giây.\n\nBạn muốn chọn gara khác hay gửi cứu hộ khẩn cấp?`,
            [
              {
                text: 'Cứu hộ khẩn cấp',
                onPress: () => goEmergencyDirect(res),
                style: 'cancel',
              },
              {
                text: 'Chọn gara khác',
                onPress: () => goPickAnotherGarage(res),
              },
            ],
            { cancelable: false }
          );
        }

        if (!TERMINAL.includes(res.status)) {
          // Khi đang chờ gara nhận, hoặc khi đang chờ nhân viên xác nhận thanh toán -> poll nhanh hơn (2s)
          const isWaitingPayment = res.status === 'COMPLETED' || res.status === 'AWAITING_PAYMENT';
          const nextPollMs =
            (res.status === 'PENDING_GARAGE' || res.status === 'SEARCHING' || isWaitingPayment)
              ? 2000
              : POLL_MS;
          timer = setTimeout(tick, nextPollMs);
        }
      } catch {
        if (!alive) return;
        setLoading(false);
        setPollError(true);
        timer = setTimeout(tick, POLL_MS);
      }
    };
    tick();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [requestId, reloadKey]);

  // Kiểm tra xem đơn này đã từng khiếu nại hoặc đánh giá chưa (truy xuất từ bảng ratings và complaints)
  useEffect(() => {
    if (Number.isNaN(requestId)) {
      setExistingComplaint(null);
      return;
    }
    let alive = true;
    (async () => {
      try {
        const [c, r] = await Promise.all([
          complaintApi.getByRequest(requestId).catch(() => null),
          ratingApi.getByRequest(requestId).catch(() => null),
        ]);
        if (alive) {
          // Luôn cập nhật c (dù null hay có giá trị), không bao giờ giữ lại khiếu nại của đơn cũ
          setExistingComplaint(c || null);
          if (r) {
            setData((prev) => (prev ? { ...prev, rated: true } : null));
          }
        }
      } catch (err) {
        console.warn('Lỗi kiểm tra khiếu nại / đánh giá của đơn:', err);
        if (alive) {
          setExistingComplaint(null);
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [requestId]);

  // Đồng bộ lại khi màn hình được focus
  useFocusEffect(
    useCallback(() => {
      if (Number.isNaN(requestId)) return;
      complaintApi
        .getByRequest(requestId)
        .then((c) => setExistingComplaint(c || null))
        .catch(() => setExistingComplaint(null));
    }, [requestId])
  );


  // Radar khi đang quét.
  useEffect(() => {
    if (!searching) return;
    const t = setInterval(() => setNowTs(Date.now()), 1000);
    return () => clearInterval(t);
  }, [searching]);
  useEffect(() => {
    if (!searching || reduceMotion) return;
    const loop = Animated.loop(
      Animated.timing(pulse, { toValue: 1, duration: 1600, easing: Easing.out(Easing.ease), useNativeDriver: true })
    );
    loop.start();
    return () => loop.stop();
  }, [searching, pulse, reduceMotion]);

  // Đốm sáng chạy dọc đoạn đang diễn ra: lặp lại khi còn bước kế tiếp.
  const hasRunningStep = activeStep < STEPS.length - 1;
  useEffect(() => {
    if (!hasRunningStep || reduceMotion) return;
    cometX.setValue(0);
    const loop = Animated.loop(
      Animated.timing(cometX, { toValue: 1, duration: 1400, easing: Easing.inOut(Easing.ease), useNativeDriver: true })
    );
    loop.start();
    return () => loop.stop();
  }, [hasRunningStep, activeStep, cometX, reduceMotion]);

  // Toạ độ khởi tạo an toàn (dùng fallback nếu API chưa trả về hoặc chưa có toạ độ)
  const initialCoord = useMemo(() => {
    const pLat = params.lat ? parseFloat(params.lat) : NaN;
    const pLng = params.lng ? parseFloat(params.lng) : NaN;
    if (!isNaN(pLat) && !isNaN(pLng)) {
      return { lat: pLat, lng: pLng };
    }
    return { lat: 21.0285, lng: 105.8542 }; // Mặc định Hà Nội
  }, [params.lat, params.lng]);

  const pickupLat = data?.pickupLat;
  const pickupLng = data?.pickupLng;

  // Tạo mapHtml bám toạ độ điểm đón thật của khách, tránh reload lại WebView liên tục mỗi chu kỳ polling
  const mapHtml = useMemo(() => {
    const lat = pickupLat ?? initialCoord.lat;
    const lng = pickupLng ?? initialCoord.lng;
    return buildNavMapHtml(lat, lng, {
      camera: 'watch',
      destinationColor: BRAND,
      fitPadding: { top: 80, left: 50, right: 50, bottom: SHEET_MIN + 25 },
    });
  }, [pickupLat, pickupLng, initialCoord.lat, initialCoord.lng, SHEET_MIN]);

  // Định vị người nhân viên sửa chữa của gara:
  // Lấy toạ độ GPS thời gian thực của thợ, tự động fallback về Gara nếu thợ vừa nhận đơn chưa gửi GPS
  const rescuerCoord = useMemo(() => {
    if (data?.rescuerLat != null && data?.rescuerLng != null) {
      return { lat: data.rescuerLat, lng: data.rescuerLng };
    }
    return null;
  }, [data?.rescuerLat, data?.rescuerLng]);

  // Xe tới khách, hoặc về garage khi kéo xe. Vị trí xe chỉ tới theo từng lần poll nên bản đồ tự nội suy giữa hai điểm.
  const target = useRescueTarget(data);
  const [mainCameraMode, setMainCameraMode] = useState<'watch' | 'follow'>('watch');

  const {
    routeInfo,
    route,
    following,
    recenter,
    onMapMessage,
    pushFix,
    callMap,
    onMapLoadEnd: resendToMap,
  } = useRouteTracker({
    webRef,
    destination: target.routeTo,
    origin: rescuerCoord ?? target.startFrom,
    vehicle: data?.vehicleType === 'MOTORBIKE' ? 'bike' : 'car',
    straightLineFallback: true,
  });

  useEffect(() => {
    if (rescuerCoord) {
      pushFix({
        lat: rescuerCoord.lat,
        lng: rescuerCoord.lng,
        timestamp: Date.now(),
      });
    }
  }, [rescuerCoord?.lat, rescuerCoord?.lng, pushFix]);

  const toggleMainCameraMode = useCallback(() => {
    if (mainCameraMode === 'watch') {
      setMainCameraMode('follow');
      callMap('setNavMode', 'follow');
      callMap('setFollow', true);
    } else {
      setMainCameraMode('watch');
      callMap('setNavMode', 'overview');
      callMap('setFollow', true);
    }
  }, [mainCameraMode, callMap]);

  const handleResetNorthMain = useCallback(() => {
    callMap('resetNorth');
  }, [callMap]);

  const markerLat = target.marker?.lat ?? initialCoord.lat;
  const markerLng = target.marker?.lng ?? initialCoord.lng;
  useEffect(() => {
    webRef.current?.injectJavaScript(`window.setDestination && window.setDestination(${markerLat}, ${markerLng}); true;`);
  }, [markerLat, markerLng]);

  // Khách tự chia sẻ vị trí cho nhân viên; icon hình người lấy từ GPS của máy nên hiện ngay.
  const locationShare = useCustomerLocationShare(requestId, data);
  const personJs = setPersonJs(locationShare.position);
  useEffect(() => {
    webRef.current?.injectJavaScript(personJs);
  }, [personJs]);

  const toggleLocationShare = async () => {
    setLocationShareBusy(true);
    try {
      if (locationShare.sharing) {
        await locationShare.stop();
      } else if (!(await locationShare.start())) {
        Alert.alert('Không lấy được vị trí', 'Hãy cho phép SRAS dùng vị trí và bật GPS để chia sẻ với thợ cứu hộ.', [
          { text: 'Để sau', style: 'cancel' },
          { text: 'Mở cài đặt', onPress: () => Linking.openSettings() },
        ]);
      }
    } finally {
      setLocationShareBusy(false);
    }
  };

  // Đồng hồ đếm ngược ETA khi xe đang chạy; cập nhật theo quãng đường còn lại.
  const showEta = status === 'EN_ROUTE' || target.towing;
  useEffect(() => {
    if (showEta && routeInfo?.durationMin != null) setEtaSec(routeInfo.durationMin * 60);
    else setEtaSec(null);
  }, [showEta, routeInfo?.durationMin]);
  useEffect(() => {
    if (etaSec == null) return;
    const t = setInterval(() => setEtaSec((s) => (s == null ? s : Math.max(0, s - 1))), 1000);
    return () => clearInterval(t);
  }, [etaSec == null]);

  const onMapLoadEnd = () => {
    webRef.current?.injectJavaScript(`window.setDestination && window.setDestination(${markerLat}, ${markerLng}); true;`);
    webRef.current?.injectJavaScript(personJs);
    resendToMap();
  };

  const callPhone = (phone?: string) => phone && Linking.openURL(`tel:${phone}`);

  const openMessages = (peer: 'GARAGE' | 'STAFF', name: string, phone?: string, role?: string) =>
    router.push({
      pathname: '/chat',
      params: { requestId: String(requestId), peer, peerName: name, peerPhone: phone || '', peerRole: role || '' },
    } as any);

  // Gọi miễn phí qua Internet ngay trong app (không lộ số điện thoại thật, không tốn cước).
  const startFreeCall = (peer: 'GARAGE' | 'STAFF', name: string) =>
    callManager.startCall({ rescueRequestId: requestId, peer, peerName: name });
  const freeCallDisabled = !canFreeCall(status);

  // ── IN-APP ĐIỀU HƯỚNG TRỰC TIẾP CỨU HỘ (KHI NHÂN VIÊN ĐANG CHẠY / KÉO XE) ──
  const [liveNavModalVisible, setLiveNavModalVisible] = useState(false);
  const [liveNavActiveTab, setLiveNavActiveTab] = useState<'MAP' | 'STEPS'>('MAP');
  const [liveNavCameraMode, setLiveNavCameraMode] = useState<'follow' | 'overview'>('follow');
  const liveNavWebRef = useRef<any>(null);

  const liveNavDestination = target.routeTo;
  const liveNavOrigin = rescuerCoord ?? target.startFrom;
  const liveNavVehicle = data?.vehicleType === 'MOTORBIKE' ? 'bike' : 'car';

  const liveNavMapHtml = useMemo(() => {
    const lat = liveNavDestination?.lat ?? pickupLat ?? 16.0;
    const lng = liveNavDestination?.lng ?? pickupLng ?? 108.0;
    return buildNavMapHtml(lat, lng, {
      camera: 'follow', // Chế độ Follow 3D bám theo xe nhân viên cứu hộ
      destinationColor: C.negative,
      fitPadding: { top: 70, left: 40, right: 40, bottom: 220 },
    });
  }, [liveNavDestination?.lat, liveNavDestination?.lng, pickupLat, pickupLng]);

  const liveNavTracker = useRouteTracker({
    webRef: liveNavWebRef,
    destination: liveNavDestination,
    origin: liveNavOrigin,
    vehicle: liveNavVehicle,
    straightLineFallback: true,
  });

  useEffect(() => {
    if (rescuerCoord && liveNavModalVisible) {
      liveNavTracker.pushFix({
        lat: rescuerCoord.lat,
        lng: rescuerCoord.lng,
        timestamp: Date.now(),
      });
    }
  }, [rescuerCoord?.lat, rescuerCoord?.lng, liveNavModalVisible, liveNavTracker.pushFix]);

  const openLiveTracking = useCallback(() => {
    setLiveNavModalVisible(true);
    setLiveNavActiveTab('MAP');
    setLiveNavCameraMode('follow');
  }, []);

  const toggleLiveCameraMode = useCallback(() => {
    if (liveNavCameraMode === 'follow') {
      setLiveNavCameraMode('overview');
      liveNavWebRef.current?.injectJavaScript(`window.setNavMode && window.setNavMode('overview'); true;`);
    } else {
      setLiveNavCameraMode('follow');
      liveNavTracker.recenter();
    }
  }, [liveNavCameraMode, liveNavTracker]);

  const handleResetNorthLive = useCallback(() => {
    liveNavWebRef.current?.injectJavaScript(`window.resetNorth && window.resetNorth(); true;`);
  }, []);

  // ── IN-APP DẪN ĐƯỜNG ĐẾN GARAGE NHẬN XE ──
  const [garageNavModalVisible, setGarageNavModalVisible] = useState(false);
  const [garageNavVehicle, setGarageNavVehicle] = useState<'bike' | 'car'>('bike');
  const [customerNavCoords, setCustomerNavCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [activeStepTab, setActiveStepTab] = useState<'MAP' | 'STEPS'>('MAP');
  const [garageNavCameraMode, setGarageNavCameraMode] = useState<'follow' | 'overview'>('follow');
  const garageNavWebRef = useRef<any>(null);

  const garageNavMapHtml = useMemo(() => {
    const garageLat = data?.garage?.lat ?? 16.0;
    const garageLng = data?.garage?.lng ?? 108.0;
    return buildNavMapHtml(garageLat, garageLng, {
      camera: 'follow', // Chế độ Follow 3D bám xe và tự xoay góc nhìn theo đường đi
      destinationColor: C.positive,
      fitPadding: { top: 70, left: 40, right: 40, bottom: 220 },
    });
  }, [data?.garage?.lat, data?.garage?.lng]);

  const garageNavDestination = useMemo(() => {
    if (data?.garage?.lat != null && data?.garage?.lng != null) {
      return { lat: data.garage.lat, lng: data.garage.lng };
    }
    return null;
  }, [data?.garage?.lat, data?.garage?.lng]);

  const garageNavOrigin = useMemo(() => {
    if (customerNavCoords) return customerNavCoords;
    if (data?.pickupLat != null && data?.pickupLng != null) {
      return { lat: data.pickupLat, lng: data.pickupLng };
    }
    return initialCoord;
  }, [customerNavCoords, data?.pickupLat, data?.pickupLng, initialCoord]);

  // Dùng chung hook dẫn đường chuẩn useRescueNavigation (tần suất GPS 100ms, tự nội suy chuyển động và xoay camera)
  const garageNav = useRescueNavigation({
    webRef: garageNavWebRef,
    requestId: null, // Không đẩy vị trí của khách lên rescuer_lat/rescuer_lng
    destination: garageNavDestination,
    origin: garageNavOrigin,
    vehicle: garageNavVehicle,
    navigating: garageNavModalVisible,
  });

  const openDirectionsToGarage = useCallback(async () => {
    const lat = data?.garage?.lat;
    const lng = data?.garage?.lng;
    if (!lat || !lng) {
      Alert.alert('Chưa có vị trí', 'Garage chưa cập nhật toạ độ bản đồ.');
      return;
    }
    setGarageNavModalVisible(true);
    setActiveStepTab('MAP');
    setGarageNavCameraMode('follow');
    const defaultVehicle = data?.vehicleType === 'CAR' ? 'car' : 'bike';
    setGarageNavVehicle(defaultVehicle);

    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status === 'granted') {
        const loc = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.BestForNavigation });
        setCustomerNavCoords({ lat: loc.coords.latitude, lng: loc.coords.longitude });
      }
    } catch (e) {
      console.warn('Cannot get GPS:', e);
    }
  }, [data?.garage, data?.vehicleType]);

  const handleSwitchGarageVehicle = (v: 'bike' | 'car') => {
    setGarageNavVehicle(v);
  };

  const handleRecenterGarageNav = useCallback(() => {
    garageNav.recenter();
    setGarageNavCameraMode('follow');
  }, [garageNav]);

  const toggleGarageCameraMode = useCallback(() => {
    if (garageNavCameraMode === 'follow') {
      setGarageNavCameraMode('overview');
      garageNavWebRef.current?.injectJavaScript(
        `window.setNavMode && window.setNavMode('overview'); true;`
      );
    } else {
      setGarageNavCameraMode('follow');
      garageNav.recenter();
    }
  }, [garageNavCameraMode, garageNav]);

  const handleResetNorth = useCallback(() => {
    garageNavWebRef.current?.injectJavaScript(
      `window.resetNorth && window.resetNorth(); true;`
    );
  }, []);

  const openExternalGoogleMaps = () => {
    const lat = data?.garage?.lat;
    const lng = data?.garage?.lng;
    const addr = data?.garage?.address || data?.garage?.name || '';
    if (lat && lng) {
      Linking.openURL(`https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`);
    } else if (addr) {
      Linking.openURL(`https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(addr)}`);
    }
  };

  // ── PHỤ TÙNG PHÁT SINH TẠI GARAGE (CHỈ ÁP DỤNG KHI KÉO XE VỀ GARAGE, KHÔNG ÁP DỤNG CHO SỬA TẠI CHỖ / BÁO GIÁ BAN ĐẦU) ──
  const pendingItems = useMemo(() => {
    const isAtGarageFlow =
      data?.status === 'TOW_TO_GARAGE' ||
      (data?.status !== 'DIAGNOSED' &&
        (data?.quoteType === 'TOW' || data?.isTowing === true));
    if (!isAtGarageFlow) return [];
    return (data?.repairItems || []).filter(
      (item) => item.phase === 'AT_GARAGE' && item.status === 'PENDING'
    );
  }, [data?.repairItems, data?.status, data?.quoteType, data?.isTowing]);

  const totalPendingAmount = useMemo(() => {
    return pendingItems.reduce((sum, item) => sum + (item.price || 0), 0);
  }, [pendingItems]);

  // Modal xác nhận khách duyệt / từ chối phụ tùng phát sinh
  const [confirmItemModal, setConfirmItemModal] = useState<{
    visible: boolean;
    type: 'APPROVE' | 'REJECT';
    isBatch: boolean;
    item?: any;
    title: string;
    message: string;
    amount: number;
  }>({
    visible: false,
    type: 'APPROVE',
    isBatch: true,
    title: '',
    message: '',
    amount: 0,
  });
  const [submittingItemConfirm, setSubmittingItemConfirm] = useState(false);

  const openApproveAllModal = () => {
    setConfirmItemModal({
      visible: true,
      type: 'APPROVE',
      isBatch: true,
      title: 'Đồng ý toàn bộ phát sinh',
      message: `Bạn xác nhận đồng ý làm toàn bộ ${pendingItems.length} hạng mục phát sinh tại garage với tổng chi phí +${formatVnd(totalPendingAmount)}? Chi phí sẽ được cộng vào hóa đơn sau khi gara hoàn tất.`,
      amount: totalPendingAmount,
    });
  };

  const openRejectAllModal = () => {
    setConfirmItemModal({
      visible: true,
      type: 'REJECT',
      isBatch: true,
      title: 'Từ chối toàn bộ phát sinh',
      message: `Bạn có chắc chắn KHÔNG muốn thực hiện các hạng mục phát sinh này (+${formatVnd(totalPendingAmount)})? Garage sẽ giữ nguyên linh kiện cũ và không tính chi phí này.`,
      amount: totalPendingAmount,
    });
  };

  const handleConfirmItemModalAction = async () => {
    try {
      setSubmittingItemConfirm(true);
      if (confirmItemModal.isBatch) {
        if (confirmItemModal.type === 'APPROVE') {
          const updated = await rescueApi.approveAllRepairItems(requestId);
          if (updated) setData(updated);
        } else {
          const updated = await rescueApi.rejectAllRepairItems(requestId);
          if (updated) setData(updated);
        }
      } else if (confirmItemModal.item) {
        if (confirmItemModal.type === 'APPROVE') {
          const updated = await rescueApi.approveRepairItem(requestId, confirmItemModal.item.id);
          if (updated) setData(updated);
        } else {
          const updated = await rescueApi.rejectRepairItem(requestId, confirmItemModal.item.id);
          if (updated) setData(updated);
        }
      }
      setConfirmItemModal((prev) => ({ ...prev, visible: false }));
    } catch (e: any) {
      Alert.alert('Lỗi', e?.response?.data?.message || 'Không thể thực hiện thao tác lúc này.');
    } finally {
      setSubmittingItemConfirm(false);
    }
  };

  const resolvedGarageItems = useMemo(() => {
    const isAtGarageFlow =
      data?.status === 'TOW_TO_GARAGE' ||
      data?.quoteType === 'TOW' ||
      data?.isTowing === true;
    if (!isAtGarageFlow) return [];
    return (data?.repairItems || []).filter(
      (item) => item.phase === 'AT_GARAGE' && item.status !== 'PENDING'
    );
  }, [data?.repairItems, data?.status, data?.quoteType, data?.isTowing]);

  const [previewEvidencePhotoUrl, setPreviewEvidencePhotoUrl] = useState<string | null>(null);

  const onShare = () => {
    const code = data?.code ? ` #${data.code}` : '';
    Share.share({ message: `Mình đang theo dõi chuyến cứu hộ SRAS${code}. Đội cứu hộ đang xử lý xe của mình.` });
  };

  const goBack = () => {
    if (params.from) {
      router.replace(params.from as any);
      return;
    }
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.replace('/customer/activity');
  };
  const goHome = () => router.replace('/customer');
  const goRecreate = () => router.replace('/customer/rescue-options' as any);
  const goPickAnotherGarage = (currData?: RescueRequestDto | null) => {
    const d = currData || data;
    router.replace({
      pathname: '/customer/rescue-garage-select',
      params: {
        lat: String(d?.pickupLat || ''),
        lng: String(d?.pickupLng || ''),
        address: d?.pickupAddress || '',
        vehicleType: d?.vehicleType || 'MOTORBIKE',
        symptom: d?.symptom || '',
        issueType: (d as any)?.issueType || '',
        contactPhone: (d as any)?.contactPhone || '',
        paymentMethod: d?.paymentMethod || 'CASH',
        customerVehicleId: d?.customerVehicle?.id ? String(d.customerVehicle.id) : '',
        photoUrls: JSON.stringify(
          Array.isArray(d?.customerPhotos)
            ? d.customerPhotos
            : (d?.photos || []).filter((p) => !(d?.diagnosisPhotos || []).includes(p))
        ),
      },
    } as any);
  };
  const goEmergencyDirect = (currData?: RescueRequestDto | null) => {
    const d = currData || data;
    router.replace({
      pathname: '/customer/rescue-emergency',
      params: d?.pickupLat && d?.pickupLng
        ? { lat: String(d.pickupLat), lng: String(d.pickupLng), address: d.pickupAddress || '', mode: 'EMERGENCY' }
        : { mode: 'EMERGENCY' },
    } as any);
  };
  const goPayment = () =>
    router.push({
      pathname: '/customer/payment',
      params: {
        id: String(requestId),
        amount: String(isDeclined ? (data?.rescueFee ?? 0) : (data?.totalAmount ?? data?.rescueFee ?? '')),
        rejectQuote: isDeclined ? '1' : undefined,
      },
    } as any);

  const doCancel = async () => {
    try {
      setCancelling(true);
      await rescueApi.cancel(requestId);
      goHome();
    } catch (e: any) {
      Alert.alert('Không hủy được yêu cầu', e?.response?.data?.message || e?.message || 'Kiểm tra kết nối mạng rồi thử lại.');
    } finally {
      setCancelling(false);
    }
  };

  const onCancel = () => {
    let confirmMsg = 'Hệ thống sẽ ngừng tìm gara cho bạn.';
    if (status === 'EN_ROUTE') {
      confirmMsg =
        'Thợ đang trên đường tới bạn. Nếu thợ đã xuất phát hơn 3 phút, hệ thống sẽ tính hỗ trợ chi phí xăng xe cho thợ theo quy định. Bạn vẫn muốn hủy?';
    } else if (status === 'ASSIGNED') {
      confirmMsg = 'Gara đã phân công thợ chuẩn bị tới bạn. Bạn vẫn muốn hủy?';
    } else if (status === 'ACCEPTED') {
      confirmMsg = 'Gara đã nhận yêu cầu và đang phân công thợ. Bạn vẫn muốn hủy?';
    }
    Alert.alert('Hủy yêu cầu cứu hộ?', confirmMsg, [
      { text: 'Không', style: 'cancel' },
      { text: 'Hủy yêu cầu', style: 'destructive', onPress: doCancel },
    ]);
  };

  const handlePickCounterImage = async () => {
    try {
      const res = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        quality: 0.7,
        allowsEditing: true,
      });
      if (!res.canceled && res.assets && res.assets.length > 0) {
        setCounterPhotoUri(res.assets[0].uri);
      }
    } catch {
      Alert.alert('Lỗi', 'Không thể chọn ảnh từ thư viện.');
    }
  };

  const handleTakeCounterPhoto = async () => {
    try {
      const perm = await ImagePicker.requestCameraPermissionsAsync();
      if (!perm.granted) {
        Alert.alert('Cần quyền camera', 'Hãy cấp quyền camera để chụp ảnh chứng minh.');
        return;
      }
      const res = await ImagePicker.launchCameraAsync({
        mediaTypes: ['images'],
        quality: 0.7,
        allowsEditing: true,
      });
      if (!res.canceled && res.assets && res.assets.length > 0) {
        setCounterPhotoUri(res.assets[0].uri);
      }
    } catch {
      Alert.alert('Lỗi', 'Không thể khởi động camera.');
    }
  };

  const handleChooseCounterSource = () => {
    Alert.alert('Thêm ảnh chứng minh', 'Ảnh cho thấy bạn có mặt tại điểm hẹn', [
      { text: 'Chụp ảnh mới', onPress: handleTakeCounterPhoto },
      { text: 'Chọn từ thư viện', onPress: handlePickCounterImage },
      { text: 'Hủy', style: 'cancel' },
    ]);
  };

  const handleSubmitCounter = async () => {
    if (!counterExplanation.trim()) {
      Alert.alert('Thiếu thông tin', 'Vui lòng nhập nội dung giải trình của bạn.');
      return;
    }
    if (!data?.id) return;
    try {
      setSubmittingCounter(true);
      let uploadedAttachmentUrl: string | undefined = undefined;
      if (counterPhotoUri) {
        try {
          uploadedAttachmentUrl = await rescueApi.uploadPhoto(counterPhotoUri);
        } catch {
          console.warn('Không thể upload ảnh minh chứng kháng cáo');
        }
      }
      const updated = await rescueApi.counterBom(data.id, {
        explanation: counterExplanation.trim(),
        attachmentUrl: uploadedAttachmentUrl,
      });
      setData(updated);
      setCounterModalVisible(false);
      setCounterPhotoUri(null);
      Alert.alert('Đã gửi giải trình', 'Ban quản trị sẽ xem xét giải trình và ảnh của bạn.');
    } catch (e: any) {
      Alert.alert('Lỗi', e?.response?.data?.message || 'Không thể gửi giải trình.');
    } finally {
      setSubmittingCounter(false);
    }
  };

  // Mở modal thanh toán cọc 50.000đ bằng VietQR PayOS ngay trong ứng dụng
  const handleOpenDepositPayOS = async () => {
    if (!requestId || Number.isNaN(requestId)) return;
    try {
      setCreatingDepositLink(true);
      const linkData = await rescueApi.createDepositLink(requestId);
      setDepositPayOSData(linkData);
      setDepositPayOSModalVisible(true);
    } catch (e: any) {
      Alert.alert(
        'Không thể tạo mã QR đặt cọc',
        e?.response?.data?.message || e?.message || 'Vui lòng thử lại sau giây lát.'
      );
    } finally {
      setCreatingDepositLink(false);
    }
  };

  // Kiểm tra trạng thái thanh toán cọc PayOS (tự động polling 3s)
  const handleCheckDepositPayOS = useCallback(
    async (silent = false) => {
      if (!depositPayOSData?.orderCode && (!requestId || Number.isNaN(requestId))) return;
      try {
        let updatedReq: RescueRequestDto | null = null;
        if (depositPayOSData?.orderCode) {
          try {
            const res = await rescueApi.checkDepositPayOSStatus(depositPayOSData.orderCode);
            if (res && res.id) updatedReq = res;
          } catch { }
        }
        if ((!updatedReq || updatedReq.depositStatus === 'PENDING') && requestId) {
          try {
            const fresh = await rescueApi.getStatus(requestId);
            if (fresh && fresh.depositStatus && fresh.depositStatus !== 'PENDING') {
              updatedReq = fresh;
            }
          } catch { }
        }
        if (updatedReq && updatedReq.depositStatus && updatedReq.depositStatus !== 'PENDING') {
          setDepositPayOSModalVisible(false);
          setDepositPayOSData(null);
          setData(updatedReq);
        } else if (!silent) {
          Alert.alert('Chưa ghi nhận giao dịch', 'Hệ thống đang chờ ngân hàng xác nhận chuyển khoản cọc 50.000đ.');
        }
      } catch { }
    },
    [depositPayOSData?.orderCode, requestId]
  );

  useEffect(() => {
    if (!depositPayOSModalVisible || !depositPayOSData?.orderCode) return;
    const poll = setInterval(() => {
      handleCheckDepositPayOS(true);
    }, 3000);
    return () => clearInterval(poll);
  }, [depositPayOSModalVisible, depositPayOSData?.orderCode, handleCheckDepositPayOS]);

  // Huỷ được khi nhân viên chưa tới nơi: DRAFT / SEARCHING / PENDING_GARAGE / ACCEPTED / ASSIGNED / EN_ROUTE.
  const canCancel =
    status === 'DRAFT' ||
    status === 'SEARCHING' ||
    status === 'PENDING_GARAGE' ||
    status === 'ACCEPTED' ||
    status === 'ASSIGNED' ||
    status === 'EN_ROUTE' ||
    !status;
  const isCompleted =
    status === 'COMPLETED' || status === 'AWAITING_PAYMENT' || status === 'PAID' || status === 'RATED';
  const showStepper = status !== 'NO_GARAGE_FOUND' && status !== 'DECLINED' && status !== 'CANCELLED';

  const isDeclined = data?.quoteStatus === 'DECLINED';
  const isTow = !isDeclined && (data?.quoteType === 'TOW' || data?.isTowing === true || ((data?.towingFee ?? 0) > 0 && !!data?.towingReason));
  const towingFee = !isDeclined && isTow ? (data?.towingFee ?? 0) : 0;
  const repairFee = isDeclined ? 0 : (data?.repairFee ?? data?.serviceFee ?? 0);
  const hasQuoteSubmitted =
    status === 'DIAGNOSED' ||
    status === 'REPAIRING_ONSITE' ||
    status === 'TOWING' ||
    status === 'TOW_TO_GARAGE' ||
    status === 'COMPLETED' ||
    status === 'AWAITING_PAYMENT' ||
    status === 'PAID';
  const hasPaidDeposit =
    Boolean(data?.depositRequired) &&
    (data?.depositStatus === 'PAID' || data?.depositStatus === 'TRANSFERRED_TO_GARAGE');
  const depositDeduction = hasPaidDeposit ? (data?.depositAmount || 50000) : 0;

  const km1 = (n: number) => n.toFixed(1).replace('.', ',');
  const etaMin = etaSec != null ? Math.max(1, Math.ceil(etaSec / 60)) : null;
  const waitedSec =
    searching && data?.createdAt ? Math.max(0, Math.floor((nowTs - new Date(data.createdAt).getTime()) / 1000)) : null;
  const isTowStage = status === 'TOW_TO_GARAGE' || status === 'TOWING' || (status === 'REPAIRING_ONSITE' && isTow);
  const totalDue = data?.totalAmount ?? data?.rescueFee ?? 0;
  const depositAmount = data?.depositAmount || 50000;

  // Bảng tiền: không đánh số dòng; ở màn theo dõi tổng tiền là thông tin phụ nên dùng cỡ title (DS-CMP-15).
  const feeLines: MoneyLine[] = [];
  if (data?.rescueFee != null) {
    feeLines.push({ label: 'Phí di chuyển & kiểm tra', amount: data.rescueFee });
    if (!isDeclined && isTow && towingFee > 0) feeLines.push({ label: 'Phí kéo xe về gara', amount: towingFee });
    if (!isDeclined && repairFee > 0) {
      feeLines.push({
        label: isTow ? (isCompleted ? 'Phí sửa chữa tại gara' : 'Phí sửa chữa (dự kiến)') : 'Phí sửa chữa tại chỗ',
        amount: repairFee,
      });
    }
    if (hasPaidDeposit) feeLines.push({ label: 'Trừ tiền cọc đã đặt', amount: depositDeduction, deduct: true });
  }
  const showFeeTotal =
    !isDeclined && data?.totalAmount != null && (data.totalAmount !== data.rescueFee || hasPaidDeposit);
  const feeNote = isDeclined
    ? 'Bạn đã từ chối báo giá nên chỉ trả phí di chuyển & kiểm tra.'
    : isTow
    ? status === 'DIAGNOSED'
      ? 'Thợ đề xuất kéo xe về gara, đang chờ bạn duyệt báo giá.'
      : isCompleted
      ? 'Xe đã sửa xong tại gara. Chi phí đã gồm các hạng mục phát sinh bạn đồng ý.'
      : 'Đã đồng ý kéo xe về gara. Chi phí sửa chữa là dự kiến.'
    : hasQuoteSubmitted
    ? 'Thợ sửa tại chỗ theo báo giá bạn đã duyệt.'
    : 'Nếu cần sửa, thợ sẽ gửi báo giá để bạn duyệt trước khi làm.';

  const feeBlock =
    data?.rescueFee != null ? (
      <View style={styles.card}>
        <Txt variant="heading" accessibilityRole="header">
          Chi phí
        </Txt>
        <FeeBreakdown
          lines={feeLines}
          total={
            showFeeTotal
              ? {
                  label: hasPaidDeposit
                    ? 'Còn cần thanh toán'
                    : isTow
                    ? isCompleted
                      ? 'Tổng chi phí'
                      : 'Tổng dự kiến'
                    : 'Tổng chi phí',
                  amount: data.totalAmount ?? 0,
                  size: 'title',
                }
              : undefined
          }
        />
        <Txt variant="meta" tone="muted">
          {feeNote}
        </Txt>
      </View>
    ) : null;

  // Đã thanh toán xong thì lối thoát hợp lý là về trang chủ; còn đang chờ thanh toán thì quay lại màn trước.
  // Hai nút cùng hàng, cùng kiểu viền (secondary) để ngang hàng nhau.
  const complaintActions = (afterPaid: boolean) => (
    <View style={styles.rowGap}>
      {existingComplaint ? (
        <Button
          label="Theo dõi khiếu nại"
          icon={Clock}
          variant="secondary"
          onPress={() => setShowComplaintTrackingModal(true)}
          style={styles.flex1}
        />
      ) : (
        <Button
          label="Khiếu nại"
          icon={AlertTriangle}
          variant="secondary"
          onPress={() => setShowComplaintModal(true)}
          style={styles.flex1}
        />
      )}
      {afterPaid ? (
        <Button label="Trang chủ" icon={Home} variant="secondary" onPress={goHome} style={styles.flex1} />
      ) : (
        <Button label="Quay lại" icon={ArrowLeft} variant="secondary" onPress={goBack} style={styles.flex1} />
      )}
    </View>
  );

  const cancelButton = canCancel ? (
    <Button
      label="Hủy yêu cầu"
      icon={X}
      variant="dangerGhost"
      size="md"
      onPress={onCancel}
      busy={cancelling}
      busyLabel="Đang hủy..."
    />
  ) : null;

  const backButton = <Button label="Quay lại" icon={ArrowLeft} variant="ghost" size="md" onPress={goBack} />;

  // Khuôn trạng thái chung cho các bước đang xử lý (DS-CMP-12).
  const activeHero = (() => {
    switch (status) {
      case 'DIAGNOSED':
        return (
          <StatusHero
            tone="warning"
            icon={FileText}
            title="Thợ đã gửi báo giá"
            body="Xem và duyệt báo giá để thợ bắt đầu sửa xe."
          />
        );
      case 'ARRIVED':
        return (
          <StatusHero
            tone="positive"
            icon={MapPin}
            title="Thợ đã đến nơi"
            body="Thợ đang kiểm tra xe và lập báo giá. Báo giá sẽ hiện để bạn duyệt."
            aside={<ActivityIndicator color={C.positive} />}
          />
        );
      case 'REPAIRING_ONSITE':
        return (
          <StatusHero
            tone="positive"
            icon={Wrench}
            title="Thợ đang sửa xe"
            body="Sửa xong, hóa đơn sẽ hiện ở đây để bạn thanh toán."
          />
        );
      case 'EN_ROUTE':
        return (
          <StatusHero
            tone="info"
            icon={Navigation}
            title="Thợ đang đến"
            figure={
              etaMin != null
                ? {
                    value: String(etaMin),
                    unit: 'phút',
                    caption: routeInfo ? `còn ${km1(routeInfo.distanceKm)} km` : undefined,
                  }
                : undefined
            }
            body={
              etaMin != null
                ? 'Giữ điện thoại bên mình để thợ liên lạc.'
                : routeInfo
                ? `Còn khoảng ${km1(routeInfo.distanceKm)} km.`
                : 'Đang tính quãng đường...'
            }
          />
        );
      case 'ACCEPTED':
        return (
          <StatusHero
            tone="accent"
            icon={CheckCircle2}
            title="Gara đã nhận yêu cầu"
            body={`Gara đang phân công thợ cho bạn.${
              data?.dispatchDistanceKm != null ? ` Gara cách bạn ${km1(Number(data.dispatchDistanceKm))} km.` : ''
            }`}
          />
        );
      default:
        return (
          <StatusHero
            tone="accent"
            icon={Wrench}
            title="Thợ đang chuẩn bị xuất phát"
            body={
              data?.dispatchDistanceKm != null
                ? `Gara cách bạn ${km1(Number(data.dispatchDistanceKm))} km.`
                : 'Thợ sẽ lên đường ngay.'
            }
          />
        );
    }
  })();

  return (
    <View style={styles.root}>
      <StatusBar barStyle="dark-content" />

      {/* Map nền toàn màn */}
      <View style={styles.mapRegion}>
        {mapError ? (
          <View style={[styles.map, styles.mapPlaceholder]}>
            <ErrorState
              title="Không tải được bản đồ"
              body="Thông tin đơn bên dưới vẫn cập nhật bình thường."
              onRetry={() => {
                setMapError(false);
                setMapKey((k) => k + 1);
              }}
            />
          </View>
        ) : mapHtml ? (
          <RNWebView
            key={mapKey}
            ref={webRef}
            originWhitelist={['*']}
            source={{ html: mapHtml, baseUrl: 'https://cdn.jsdelivr.net/' }}
            style={styles.map}
            javaScriptEnabled
            domStorageEnabled
            startInLoadingState
            mixedContentMode="always"
            setSupportMultipleWindows={false}
            onLoadEnd={onMapLoadEnd}
            onMessage={onMapMessage}
            onError={() => setMapError(true)}
            androidLayerType={Platform.OS === 'android' ? 'hardware' : undefined}
          />
        ) : (
          <View style={[styles.map, styles.mapPlaceholder]}>
            <ActivityIndicator color={BRAND} />
            <Text style={styles.mapPlaceholderText}>Đang tải bản đồ...</Text>
          </View>
        )}

        {/* Nút điều khiển bản đồ nổi khi xe đang di chuyển */}
        {showEta && (
          <View style={[styles.mainMapFloatingControls, { top: insets.top + 60 }]} pointerEvents="box-none">
            <TouchableOpacity
              style={styles.garageNavModeBtn}
              onPress={toggleMainCameraMode}
              activeOpacity={0.85}
            >
              <Compass
                size={16}
                color={mainCameraMode === 'follow' ? C.info : C.muted}
                strokeWidth={2.4}
              />
              <Text
                style={[
                  styles.garageNavModeBtnText,
                  mainCameraMode === 'follow' && { color: C.info, fontWeight: '700' },
                ]}
              >
                {mainCameraMode === 'follow' ? 'Bám theo xe' : 'Toàn cảnh'}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.garageNavNorthBtn}
              onPress={handleResetNorthMain}
              activeOpacity={0.85}
              accessibilityRole="button"
              accessibilityLabel="Xoay bản đồ về hướng bắc"
            >
              <Text style={styles.garageNavNorthBtnText}>N</Text>
            </TouchableOpacity>
          </View>
        )}

        {/* Nút định vị lại khi kéo bản đồ ra xa */}
        {showEta && !following && (
          <TouchableOpacity
            style={[styles.garageNavRecenterBtn, { bottom: SHEET_MIN + 20 }]}
            onPress={() => {
              recenter();
              setMainCameraMode('follow');
            }}
            activeOpacity={0.9}
          >
            <LocateFixed size={18} color={C.onFill} strokeWidth={2.5} />
            <Text style={styles.garageNavRecenterText}>Về xe của thợ</Text>
          </TouchableOpacity>
        )}

        {/* Nút nổi: back + chia sẻ vị trí cho nhân viên + chia sẻ chuyến đi (nguyên bản khách hàng) */}
        <SafeAreaView edges={['top']} style={styles.floatHeader} pointerEvents="box-none">
          <TouchableOpacity
            style={styles.roundBtn}
            onPress={goBack}
            hitSlop={8}
            activeOpacity={0.85}
            accessibilityRole="button"
            accessibilityLabel="Quay lại"
          >
            <ChevronLeft size={22} color={INK} strokeWidth={2.4} />
          </TouchableOpacity>
          {locationShare.canShare && (
            <TouchableOpacity
              style={[styles.locationShareBtn, locationShare.sharing && styles.locationShareBtnOn]}
              onPress={toggleLocationShare}
              disabled={locationShareBusy}
              activeOpacity={0.85}
              accessibilityRole="switch"
              accessibilityState={{ checked: locationShare.sharing, disabled: locationShareBusy }}
            >
              <LocateFixed size={17} color={locationShare.sharing ? C.onFill : INK} strokeWidth={2.4} />
              <Text style={[styles.locationShareText, locationShare.sharing && styles.locationShareTextOn]}>
                {locationShare.sharing ? 'Đang chia sẻ vị trí' : 'Chia sẻ vị trí với thợ'}
              </Text>
            </TouchableOpacity>
          )}
          <TouchableOpacity
            style={styles.roundBtn}
            onPress={onShare}
            hitSlop={8}
            activeOpacity={0.85}
            accessibilityRole="button"
            accessibilityLabel="Chia sẻ chuyến cứu hộ"
          >
            <Share2 size={20} color={INK} strokeWidth={2.2} />
          </TouchableOpacity>
        </SafeAreaView>
      </View>

      {/* Bottom sheet 2 nấc */}
      <Animated.View style={[styles.sheet, { height: SHEET_MAX, transform: [{ translateY }] }]}>
        <View
          style={styles.handleZone}
          {...pan.panHandlers}
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel="Kéo để mở rộng hoặc thu gọn thông tin đơn"
        >
          <View style={styles.handle} />
        </View>

        <Animated.ScrollView
          style={styles.scroll}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={[styles.sheetBody, { paddingBottom: DRAG_RANGE + 40 + insets.bottom }]}
          keyboardShouldPersistTaps="handled"
        >
          {/* Stepper 5 bước */}
          {showStepper && data && (
            <View style={styles.stepper} onLayout={(e) => setStepperW(e.nativeEvent.layout.width)}>
              {STEPS.map((label, i) => {
                const done = i < activeStep;
                const current = i === activeStep;
                return (
                  <View key={label} style={styles.stepItem}>
                    <View style={styles.stepLine}>
                      {/* Luôn có 2 bar (bar ngoài cùng trong suốt) để mọi chấm nằm đúng tâm cột, cách đều nhau */}
                      <View style={[styles.stepBar, i === 0 && styles.stepBarHidden, i > 0 && i <= activeStep && styles.stepBarOn]} />
                      <View style={[styles.stepDot, (done || current) && styles.stepDotOn, current && styles.stepDotCurrent]} />
                      <View
                        style={[
                          styles.stepBar,
                          i === STEPS.length - 1 && styles.stepBarHidden,
                          i < STEPS.length - 1 && i < activeStep && styles.stepBarOn,
                        ]}
                      />
                    </View>
                    <Text
                      style={[styles.stepLabel, (done || current) && styles.stepLabelOn]}
                      numberOfLines={1}
                      maxFontSizeMultiplier={1.2}
                    >
                      {label}
                    </Text>
                  </View>
                );
              })}

              {/* Đốm sáng chạy trọn đoạn từ chấm hiện tại → chấm kế tiếp */}
              {stepperW > 0 && hasRunningStep && !reduceMotion && (() => {
                const itemW = stepperW / STEPS.length;
                const segLeft = (activeStep + 0.5) * itemW + SEG_START_INSET;
                const segWidth = itemW - SEG_START_INSET - SEG_END_INSET;
                if (segWidth <= 0) return null;
                const tx = cometX.interpolate({ inputRange: [0, 1], outputRange: [0, Math.max(0, segWidth - COMET)] });
                return (
                  <View pointerEvents="none" style={[styles.runTrack, { left: segLeft, width: segWidth }]}>
                    <Animated.View style={[styles.comet, { transform: [{ translateX: tx }] }]} />
                  </View>
                );
              })()}
            </View>
          )}

          {pollError && data ? (
            <StaleBanner lastUpdatedAt={lastOkAt} onRetry={retryLoad} />
          ) : null}

          {loading && !data ? (
            <View style={styles.section} accessibilityLabel="Đang tải yêu cầu">
              <Skeleton width="70%" height={28} />
              <Skeleton width="90%" height={16} />
              <Skeleton height={120} radius={R.card} />
            </View>
          ) : Number.isNaN(requestId) ? (
            <ErrorState title="Không tìm thấy yêu cầu" offline={false} body="Yêu cầu có thể đã bị xóa.">
              {backButton}
            </ErrorState>
          ) : !data ? (
            /* Lỗi tải lần đầu: không giả làm "đang tìm gara" (DS-STA-02) */
            <ErrorState title="Không tải được yêu cầu" onRetry={retryLoad}>
              {backButton}
            </ErrorState>
          ) : status === 'CANCELLED' ? (
            <View style={styles.section}>
              <StatusHero
                tone={data.bomReason ? 'warning' : 'negative'}
                icon={data.bomReason ? AlertTriangle : X}
                title={data.bomReason ? 'Gara báo bạn không có mặt' : 'Yêu cầu đã hủy'}
                body={
                  data.bomReason
                    ? `Thợ báo không gặp bạn tại điểm hẹn sau ${data.bomWaitingMinutes ?? 10} phút chờ. Lý do: "${data.bomReason}".`
                    : `Yêu cầu đã được hủy${
                        data.cancelledAt || (data as any).updatedAt
                          ? ` lúc ${formatDateTime(data.cancelledAt || (data as any).updatedAt)}`
                          : ''
                      }.`
                }
              />

              {data.depositStatus === 'REFUNDED_TO_WALLET' && (
                <Notice tone="positive" icon={ShieldCheck} title={`Đã giữ lại ${formatVnd(depositAmount)} tiền cọc`}>
                  Bạn hủy trước khi gara xác nhận nên tiền cọc được giữ trong tài khoản và tự dùng cho lần cứu hộ sau.
                </Notice>
              )}

              {data.depositStatus === 'FORFEITED_TO_SYSTEM' && (
                <Notice tone="negative" icon={AlertCircle} title={`Không hoàn lại ${formatVnd(depositAmount)} tiền cọc`}>
                  Đơn bị hủy sau khi gara đã xác nhận, hoặc báo cáo không có mặt đã được duyệt, nên tiền cọc không được hoàn
                  theo quy định.
                </Notice>
              )}

              {data.bomReason ? (
                data.customerCounterExplanation ? (
                  <Notice tone="neutral" icon={CheckCircle2} title="Đã gửi giải trình">
                    {`"${data.customerCounterExplanation}" — Ban quản trị đang xem xét.`}
                  </Notice>
                ) : (
                  <Button
                    label="Không đúng? Gửi giải trình"
                    icon={AlertCircle}
                    variant="secondary"
                    onPress={() => setCounterModalVisible(true)}
                  />
                )
              ) : null}

              <Button label="Quay lại" icon={ArrowLeft} onPress={goBack} />
            </View>
          ) : status === 'NO_GARAGE_FOUND' || status === 'DECLINED' ? (
            <View style={styles.section}>
              <StatusHero
                tone="negative"
                icon={SearchX}
                title={status === 'NO_GARAGE_FOUND' ? 'Chưa tìm được gara' : 'Gara không nhận yêu cầu'}
                body={
                  status === 'NO_GARAGE_FOUND'
                    ? 'Chưa có gara nào nhận đơn trong khu vực. Bạn có thể gửi lại yêu cầu hoặc gọi tổng đài.'
                    : `${data.garage?.name || 'Gara'} đã từ chối hoặc không phản hồi trong 90 giây. Chọn gara khác hoặc gửi cứu hộ khẩn cấp.`
                }
              />

              {data.depositStatus === 'REFUNDED_TO_WALLET' && (
                <Notice tone="positive" icon={ShieldCheck} title={`Đã giữ lại ${formatVnd(depositAmount)} tiền cọc`}>
                  Tiền cọc tự dùng khi bạn chọn gara khác hoặc tạo lại yêu cầu.
                </Notice>
              )}

              <Button
                label={status === 'DECLINED' ? 'Chọn gara khác' : 'Tạo lại yêu cầu'}
                icon={RotateCcw}
                onPress={() => (status === 'DECLINED' ? goPickAnotherGarage() : goRecreate())}
              />
              {status === 'DECLINED' ? (
                <Button label="Gửi cứu hộ khẩn cấp" icon={Navigation} variant="secondary" onPress={() => goEmergencyDirect()} />
              ) : (
                <Button
                  label="Gọi tổng đài 1900 6868"
                  icon={Phone}
                  variant="secondary"
                  onPress={() => Linking.openURL('tel:19006868')}
                />
              )}
              {backButton}
            </View>
          ) : searching ? (
            data.depositRequired && data.depositStatus === 'PENDING' ? (
              <View style={styles.section}>
                <StatusHero
                  tone="warning"
                  icon={ShieldCheck}
                  title={`Cần đặt cọc ${formatVnd(depositAmount)}`}
                  body="Tài khoản của bạn đã có 2 lần bị báo không có mặt được xác nhận. Đặt cọc để hệ thống bắt đầu tìm gara."
                />
                <Button
                  label={`Đặt cọc ${formatVnd(depositAmount)} qua QR`}
                  icon={CreditCard}
                  onPress={handleOpenDepositPayOS}
                  busy={creatingDepositLink}
                  busyLabel="Đang tạo mã QR..."
                />
                <Notice tone="neutral" title="Tiền cọc được xử lý thế nào?">
                  <View style={styles.ruleList}>
                    <Txt variant="meta">• Hoàn thành đơn: trừ thẳng vào hóa đơn.</Txt>
                    <Txt variant="meta">• Hủy trước khi gara xác nhận: giữ lại cho lần sau.</Txt>
                    <Txt variant="meta">• Lại bị báo không có mặt: không hoàn lại.</Txt>
                    <Txt variant="meta" style={styles.positiveInk}>
                      • Hoàn thành 2 đơn có cọc thì không cần đặt cọc nữa.
                    </Txt>
                  </View>
                </Notice>
                {cancelButton}
              </View>
            ) : (
              <View style={styles.section}>
                <View style={styles.radarRow}>
                  <View style={styles.radarWrap}>
                    {!reduceMotion && (
                      <Animated.View style={[styles.radarRing, { transform: [{ scale: ringScale }], opacity: ringOpacity }]} />
                    )}
                    <View style={styles.radarCore}>
                      <Navigation size={22} color={C.onFill} strokeWidth={2.4} />
                    </View>
                  </View>
                  <View style={styles.flex1}>
                    <StatusHero
                      tone="accent"
                      title={
                        status === 'PENDING_GARAGE' && data.garage?.name
                          ? `Đang chờ ${data.garage.name} xác nhận`
                          : 'Đang tìm gara gần bạn'
                      }
                    />
                    {waitedSec != null ? (
                      <Txt variant="meta" tone="muted" num>
                        Đã chờ {mmss(waitedSec)}
                      </Txt>
                    ) : null}
                  </View>
                </View>
                <Txt variant="body" tone="muted">
                  {status === 'PENDING_GARAGE' && data.garage?.name
                    ? 'Gara có tối đa 90 giây để nhận yêu cầu. Nếu gara không nhận, bạn có thể chọn gara khác ngay.'
                    : 'Đã gửi yêu cầu tới các gara đang trực gần bạn.'}
                </Txt>

                {hasPaidDeposit && (
                  <Notice tone="positive" icon={ShieldCheck} title={`Đã nhận ${formatVnd(depositAmount)} tiền cọc`}>
                    Trừ vào hóa đơn khi xong, hoặc giữ lại cho lần sau nếu bạn hủy trước khi gara xác nhận.
                  </Notice>
                )}

                <SafetyTips />
                {cancelButton}
                {backButton}
              </View>
            )
          ) : isCompleted ? (
            status === 'PAID' || status === 'RATED' ? (
              /* ĐÃ THANH TOÁN XONG (PAID / RATED) */
              <View style={styles.section}>
                <StatusHero
                  tone="positive"
                  icon={CheckCircle2}
                  title="Đã hoàn tất cứu hộ"
                  figure={{ value: formatVnd(totalDue), caption: 'đã thanh toán' }}
                  body="Cảm ơn bạn đã dùng dịch vụ cứu hộ SRAS."
                />

                {!data.rated && status !== 'RATED' ? (
                  <Button label="Đánh giá dịch vụ" icon={Star} onPress={() => setShowRatingModal(true)} />
                ) : (
                  <Notice tone="positive" icon={Star} title="Bạn đã gửi đánh giá cho dịch vụ này" />
                )}

                {feeBlock}
                {complaintActions(true)}
              </View>
            ) : (
              /* CHỜ THANH TOÁN — khách trả trực tiếp cho thợ (tiền mặt hoặc quét QR của thợ),
                 thợ xác nhận trên máy họ; màn này hiện hoá đơn và tự cập nhật */
              <View style={styles.section}>
                <StatusHero
                  tone="warning"
                  icon={Clock}
                  title={
                    isDeclined
                      ? 'Đã từ chối báo giá · Chờ thanh toán'
                      : isTow
                      ? 'Xe đã sửa xong · Mời bạn đến nhận xe'
                      : 'Đã sửa xong · Chờ thanh toán'
                  }
                  figure={{ value: formatVnd(totalDue), caption: 'cần trả' }}
                  body={
                    isTow && !isDeclined
                      ? `Đến ${data.garage?.name || 'gara'}${data.garage?.address ? ` (${data.garage.address})` : ''} nhận xe và trả cho nhân viên gara, bằng tiền mặt hoặc quét mã QR.`
                      : 'Trả trực tiếp cho thợ, bằng tiền mặt hoặc quét mã QR thợ đưa.'
                  }
                />
                <Button label="Xem hóa đơn" icon={Receipt} onPress={goPayment} />

                <View style={styles.waitingRow} accessibilityLiveRegion="polite">
                  <ActivityIndicator size="small" color={C.warning} />
                  <Txt variant="label" tone="warning" style={styles.flex1}>
                    Tự cập nhật khi thợ xác nhận đã nhận tiền
                  </Txt>
                </View>

                {/* ds-ignore-start: luồng kéo xe giữ nguyên */}
                {/* Nút chỉ đường đến Garage nhận xe — CHỈ hiện khi xe được kéo về garage */}
                  {isTow && data?.garage && (
                    <TouchableOpacity
                      style={[styles.garageDirectionsBtn, { marginBottom: 14 }]}
                      onPress={openDirectionsToGarage}
                      activeOpacity={0.88}
                    >
                      <Navigation size={16} color="#FFFFFF" strokeWidth={2.4} style={{ marginRight: 6 }} />
                      <Text style={styles.garageDirectionsText}>Chỉ đường đến Garage nhận xe</Text>
                    </TouchableOpacity>
                  )}
                {/* ds-ignore-end */}

                {feeBlock}
                {complaintActions(false)}
              </View>
            )
          ) : (
            // ACCEPTED / ASSIGNED / EN_ROUTE / ARRIVED / DIAGNOSED / REPAIRING_ONSITE (+ các bước kéo xe)
            <View style={styles.section}>
              {isTowStage ? (
                <>
                  {/* ds-ignore-start: luồng kéo xe giữ nguyên */}
                  {status === 'TOW_TO_GARAGE' ? (
                    <View>
                  <View style={[styles.statusBanner, { backgroundColor: '#fff7ed', borderColor: '#fed7aa', borderWidth: 1 }]}>
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.statusText, { color: '#c2410c', fontWeight: '800' }]}>
                        Xe đã về tới garage · Đang sửa chữa
                      </Text>
                      <Text style={{ fontSize: 12, color: '#9a3412', marginTop: 2 }}>
                        Xe đang được sửa tại {data?.garage?.name || 'garage'}. Bạn sẽ nhận thông báo khi xe sửa xong để đến nhận.
                      </Text>
                    </View>
                  </View>

                  {/* Thẻ hẹn giờ bàn giao xe */}
                  {data?.estimatedCompletionAt && (
                    <View style={styles.estimatedCard}>
                      <View style={styles.estimatedHeader}>
                        <Clock size={16} color="#0284c7" />
                        <Text style={styles.estimatedTitle}>Dự kiến bàn giao xe</Text>
                      </View>
                      <Text style={styles.estimatedTimeVal}>
                        {formatDateTime(data.estimatedCompletionAt)}
                      </Text>
                      <Text style={styles.estimatedSub}>
                        Gara hẹn giao xe vào thời điểm trên. Giờ có thể đổi nếu phát sinh hạng mục cần bạn duyệt.
                      </Text>
                    </View>
                  )}
                </View>
                  ) : (
                    <View style={[styles.statusBanner, { backgroundColor: '#eff6ff', borderColor: '#bfdbfe', borderWidth: 1 }]}>
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.statusText, { color: '#1d4ed8', fontWeight: '800' }]}>
                      Đang kéo xe về garage
                    </Text>
                    <Text style={{ fontSize: 12, color: '#1e40af', marginTop: 2 }}>
                      Phương tiện đang được chuyển về {data?.garage?.name || 'garage'} để chuẩn bị sửa chữa.
                      {routeInfo ? ` Còn khoảng ${routeInfo.distanceKm.toFixed(1)} km.` : ''}
                    </Text>
                  </View>
                  <View style={{ alignItems: 'flex-end', gap: 6 }}>
                    {etaSec != null && (
                      <View style={styles.etaPill}>
                        <Text style={styles.etaPillVal}>{mmss(etaSec)}</Text>
                        <Text style={styles.etaPillUnit}>phút</Text>
                      </View>
                    )}
                    <TouchableOpacity
                      style={styles.liveNavBannerBtn}
                      onPress={openLiveTracking}
                      activeOpacity={0.85}
                    >
                      <Navigation size={13} color="#ffffff" strokeWidth={2.4} />
                      <Text style={styles.liveNavBannerBtnText}>Xem điều hướng</Text>
                    </TouchableOpacity>
                  </View>
                </View>
                  )}
                  {/* ds-ignore-end */}
                </>
              ) : (
                activeHero
              )}

              {status === 'DIAGNOSED' ? (
                <Button
                  label="Xem & duyệt báo giá"
                  icon={FileText}
                  onPress={() =>
                    router.push({
                      pathname: '/customer/rescue-quote',
                      params: { id: String(requestId) },
                    })
                  }
                />
              ) : status === 'EN_ROUTE' ? (
                <Button
                  label="Xem đường thợ đang đi"
                  icon={Navigation}
                  variant="secondary"
                  size="md"
                  onPress={openLiveTracking}
                />
              ) : null}

              {/* Thợ cứu hộ trực tiếp xử lý */}
              {data.staff ? (
                <PeerCard
                  role="Thợ cứu hộ"
                  name={data.staff.name}
                  rating={data.staff.ratingCount ? data.staff.rating : null}
                  plate={data.rescueVehicle?.licensePlate}
                  lines={[data.garage?.name ? `Thuộc gara ${data.garage.name}` : null]}
                  actions={
                    <ContactActions
                      phone={data.staff.phone}
                      onMessage={() => openMessages('STAFF', data.staff!.name, data.staff!.phone, 'Thợ cứu hộ')}
                      onFreeCall={() => startFreeCall('STAFF', data.staff!.name)}
                      freeCallDisabled={freeCallDisabled}
                      onCall={() => callPhone(data.staff!.phone)}
                    />
                  }
                />
              ) : data.garage ? (
                <View style={styles.assigningRow}>
                  <ActivityIndicator size="small" color={C.accent} />
                  <Txt variant="body" tone="muted" style={styles.flex1}>
                    Gara đang phân công thợ cho bạn...
                  </Txt>
                </View>
              ) : null}

              {/* Gara phụ trách */}
              {data.garage && (
                <PeerCard
                  role="Gara phụ trách"
                  name={data.garage.name}
                  rating={data.garage.ratingCount ? data.garage.avgRating : null}
                  lines={[data.garage.address]}
                  actions={
                    <ContactActions
                      phone={data.garage.phone}
                      onMessage={() => openMessages('GARAGE', data.garage!.name, data.garage!.phone, 'Gara')}
                      onFreeCall={() => startFreeCall('GARAGE', data.garage!.name)}
                      freeCallDisabled={freeCallDisabled}
                      onCall={() => callPhone(data.garage!.phone)}
                    />
                  }
                >
                  {/* ds-ignore-start: luồng kéo xe giữ nguyên */}
                  {/* Nút chỉ đường đến Garage nhận xe (In-App) — CHỈ hiện khi xe đã được duyệt kéo/đang ở garage */}
                  {((isTow && status !== 'DIAGNOSED') || (status as string) === 'TOW_TO_GARAGE') && data?.garage && (
                    <TouchableOpacity
                      style={styles.garageDirectionsBtn}
                      onPress={openDirectionsToGarage}
                      activeOpacity={0.88}
                    >
                      <Navigation size={16} color="#FFFFFF" strokeWidth={2.4} style={{ marginRight: 6 }} />
                      <Text style={styles.garageDirectionsText}>Chỉ đường đến Garage nhận xe</Text>
                    </TouchableOpacity>
                  )}
                  {/* ds-ignore-end */}
                </PeerCard>
              )}

              {/* ds-ignore-start: luồng kéo xe giữ nguyên */}
              {/* PHỤ TÙNG PHÁT SINH CẦN DUYỆT TẠI GARAGE (TỔNG CÁC DỊCH VỤ ≥ 500.000đ) */}
              {pendingItems.length > 0 && (
                <View style={styles.pendingPackageBox}>
                  <View style={styles.pendingItemHeader}>
                    <AlertTriangle size={18} color="#b45309" />
                    <Text style={styles.pendingItemHeadText}>Gara đề xuất thêm hạng mục, cần bạn duyệt</Text>
                  </View>
                  <Text style={styles.pendingItemSub}>
                    Gara kiểm tra thực tế và phát hiện cần làm các hạng mục sau (Tổng chi phí ≥ 500.000đ):
                  </Text>

                  <View style={styles.pendingPackageTable}>
                    {pendingItems.map((item, idx) => (
                      <View key={item.id} style={[styles.pendingPackageRow, idx > 0 && styles.pendingPackageRowBorder]}>
                        <View style={{ flex: 1, paddingRight: 8 }}>
                          <Text style={styles.pendingPackageItemName}>• {item.name}</Text>
                          {item.note ? <Text style={styles.pendingPackageItemNote}>{item.note}</Text> : null}
                        </View>
                        <Text style={styles.pendingPackageItemPrice}>+{formatVnd(item.price)}</Text>
                      </View>
                    ))}

                    <View style={styles.pendingPackageTotalRow}>
                      <Text style={styles.pendingPackageTotalLabel}>Tổng phát sinh đề xuất:</Text>
                      <Text style={styles.pendingPackageTotalVal}>+{formatVnd(totalPendingAmount)}</Text>
                    </View>
                  </View>

                  <View style={styles.pendingItemBtnRow}>
                    <TouchableOpacity
                      style={styles.pendingItemRejectBtn}
                      onPress={openRejectAllModal}
                      disabled={submittingItemConfirm}
                      activeOpacity={0.8}
                    >
                      <Text style={styles.pendingItemRejectText}>Từ chối toàn bộ</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={styles.pendingItemApproveBtn}
                      onPress={openApproveAllModal}
                      disabled={submittingItemConfirm}
                      activeOpacity={0.88}
                    >
                      <Text style={styles.pendingItemApproveText}>Đồng ý toàn bộ (+{formatVnd(totalPendingAmount)})</Text>
                    </TouchableOpacity>
                  </View>
                </View>
              )}

              {/* CÁC PHỤ TÙNG PHÁT SINH TẠI GARAGE ĐÃ XỬ LÝ */}
              {resolvedGarageItems.length > 0 && (
                <View style={styles.resolvedItemsContainer}>
                  <Text style={styles.resolvedItemsHeader}>Hạng mục phát sinh tại xưởng</Text>
                  {resolvedGarageItems.map((item) => (
                    <View key={item.id} style={styles.resolvedItemCard}>
                      <View style={{ flex: 1, marginRight: 8 }}>
                        <Text style={styles.resolvedItemName}>{item.name}</Text>
                        <Text style={styles.resolvedItemPrice}>
                          {item.status === 'APPROVED' ? `+${formatVnd(item.price)}` : 'Không thực hiện'}
                        </Text>
                        {item.approvalNote ? (
                          <Text style={styles.resolvedItemNote} numberOfLines={2}>
                            Ghi chú: {item.approvalNote}
                          </Text>
                        ) : null}
                      </View>

                      <View style={{ alignItems: 'flex-end', gap: 4 }}>
                        <View
                          style={[
                            styles.resolvedItemBadge,
                            item.status === 'APPROVED' ? styles.resolvedApprovedBadge : styles.resolvedRejectedBadge,
                          ]}
                        >
                          <Text
                            style={[
                              styles.resolvedBadgeText,
                              item.status === 'APPROVED' ? { color: '#16A34A' } : { color: '#DC2626' },
                            ]}
                          >
                            {item.status === 'APPROVED'
                              ? (item.approvedBy === 'STAFF_VERIFIED' ? 'Thỏa thuận trực tiếp' : 'Bạn đã duyệt')
                              : 'Đã hủy / Từ chối'}
                          </Text>
                        </View>
                        {item.evidencePhotoUrl ? (
                          <TouchableOpacity
                            style={styles.viewEvidenceBtn}
                            onPress={() => setPreviewEvidencePhotoUrl(resolveFileUrl(item.evidencePhotoUrl) || null)}
                          >
                            <Camera size={13} color="#2563EB" style={{ marginRight: 4 }} />
                            <Text style={styles.viewEvidenceText}>Xem ảnh</Text>
                          </TouchableOpacity>
                        ) : null}
                      </View>
                    </View>
                  ))}
                </View>
              )}
              {/* ds-ignore-end */}

              {feeBlock}
              {(status === 'ACCEPTED' || status === 'ASSIGNED' || status === 'EN_ROUTE') && <SafetyTips />}
              {cancelButton}
              {backButton}
            </View>
          )}
        </Animated.ScrollView>
      </Animated.View>

      {/* Rating Modal */}
      {!Number.isNaN(requestId) && (
        <RatingModal
          visible={showRatingModal}
          requestId={requestId}
          requestCode={data?.code}
          garageName={data?.garage?.name}
          staffName={data?.staff?.name}
          onClose={() => setShowRatingModal(false)}
          onSuccess={() => {
            setData((prev) => (prev ? { ...prev, rated: true } : null));
          }}
        />
      )}

      {/* Complaint Modal */}
      {!Number.isNaN(requestId) && (
        <ComplaintModal
          visible={showComplaintModal}
          requestId={requestId}
          requestCode={data?.code}
          targetType="GARAGE"
          targetName={data?.garage?.name}
          onClose={() => setShowComplaintModal(false)}
          onSuccess={(created) => {
            const comp = created || {
              id: Date.now(),
              requestId,
              requestCode: data?.code,
              targetType: 'GARAGE',
              content: '',
              status: 'OPEN',
              createdByUserId: 0,
              createdAt: new Date().toISOString(),
            };
            setExistingComplaint(comp);
            setShowComplaintModal(false);
            if (!Number.isNaN(requestId)) {
              complaintApi.getByRequest(requestId).then((c) => {
                if (c) setExistingComplaint(c);
              }).catch(() => { });
            }
          }}
        />
      )}

      {/* Complaint Tracking Modal */}
      {existingComplaint && (
        <ComplaintTrackingModal
          visible={showComplaintTrackingModal}
          complaint={existingComplaint}
          requestCode={data?.code}
          garageName={data?.garage?.name}
          onClose={() => setShowComplaintTrackingModal(false)}
        />
      )}

      {/* Giải trình khi bị báo không có mặt */}
      <Modal
        visible={counterModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setCounterModalVisible(false)}
      >
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <View style={styles.modalHeader}>
              <Txt variant="title" style={styles.flex1}>
                Gửi giải trình
              </Txt>
              <Pressable
                onPress={() => setCounterModalVisible(false)}
                style={styles.iconBtn}
                accessibilityRole="button"
                accessibilityLabel="Đóng"
              >
                <X size={22} color={C.muted} />
              </Pressable>
            </View>
            <Txt variant="body" tone="muted">
              Thợ báo bạn không có mặt tại điểm hẹn. Nếu không đúng, hãy kể lại sự việc để ban quản trị xem xét.
            </Txt>
            <TextInput
              style={styles.modalInput}
              placeholder="Ví dụ: Tôi đứng chờ trước số nhà 12, gọi thợ lúc 10:15 nhưng máy bận"
              placeholderTextColor={C.faint}
              multiline
              numberOfLines={4}
              value={counterExplanation}
              onChangeText={setCounterExplanation}
              editable={!submittingCounter}
              accessibilityLabel="Nội dung giải trình"
            />

            <Txt variant="label">Ảnh chứng minh (không bắt buộc)</Txt>
            {counterPhotoUri ? (
              <View style={styles.counterPhotoWrap}>
                <Image source={{ uri: counterPhotoUri }} style={styles.counterPhoto} resizeMode="cover" />
                <Pressable
                  style={styles.counterPhotoRemove}
                  onPress={() => setCounterPhotoUri(null)}
                  accessibilityRole="button"
                  accessibilityLabel="Xóa ảnh"
                >
                  <X size={16} color={C.onFill} />
                </Pressable>
              </View>
            ) : (
              <Button label="Chụp hoặc chọn ảnh" icon={Camera} variant="secondary" onPress={handleChooseCounterSource} />
            )}

            <View style={styles.rowGap}>
              <Button
                label="Đóng"
                variant="secondary"
                fullWidth={false}
                onPress={() => setCounterModalVisible(false)}
                disabled={submittingCounter}
              />
              <Button label="Gửi giải trình" onPress={handleSubmitCounter} busy={submittingCounter} style={styles.flex1} />
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* ── MODAL THANH TOÁN CỌC 50.000Đ PAYOS (QUÉT MÃ VIETQR TRONG APP) ── */}
      <Modal
        visible={depositPayOSModalVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setDepositPayOSModalVisible(false)}
      >
        <View style={styles.payOSOverlay}>
          <View style={styles.payOSModalContainer}>
            <View style={styles.payOSHeader}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <View style={styles.payOSIconPill}>
                  <CreditCard size={18} color={C.onFill} />
                </View>
                <View>
                  <Text style={styles.payOSHeaderTitle}>Đặt cọc qua chuyển khoản</Text>
                  <Text style={styles.payOSHeaderSub}>Quét mã QR bằng app ngân hàng</Text>
                </View>
              </View>
              <TouchableOpacity
                style={styles.payOSCloseBtn}
                onPress={() => setDepositPayOSModalVisible(false)}
                activeOpacity={0.7}
                accessibilityRole="button"
                accessibilityLabel="Đóng"
              >
                <X size={20} color={BRAND} />
              </TouchableOpacity>
            </View>

            <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.payOSScrollContent}>
              <View style={styles.payOSAmountBox}>
                <Text style={styles.payOSAmountLabel}>Số tiền cọc cần thanh toán</Text>
                <Text style={styles.payOSAmountValue}>
                  {formatVnd(depositPayOSData?.amount || data?.depositAmount || 50000)}
                </Text>
              </View>

              {depositPayOSData && (
                <View style={styles.payOSQRCard}>
                  <Text style={styles.payOSQRInstruction}>Mở app ngân hàng bất kỳ để quét mã</Text>
                  <View style={styles.payOSQRImageWrap}>
                    <Image
                      source={{
                        uri:
                          depositPayOSData.bin && depositPayOSData.accountNumber
                            ? `https://img.vietqr.io/image/${depositPayOSData.bin}-${depositPayOSData.accountNumber}-compact2.png?amount=${depositPayOSData.amount || 50000}&addInfo=${encodeURIComponent(depositPayOSData.description || '')}&accountName=${encodeURIComponent(depositPayOSData.accountName || '')}`
                            : `https://api.qrserver.com/v1/create-qr-code/?size=250x250&data=${encodeURIComponent(depositPayOSData.checkoutUrl || '')}`,
                      }}
                      style={styles.payOSQRImage}
                      resizeMode="contain"
                    />
                  </View>
                  <View style={styles.payOSQRStatusRow}>
                    <ActivityIndicator size="small" color={BRAND} />
                    <Text style={styles.payOSQRStatusText}>Đang chờ bạn chuyển khoản...</Text>
                  </View>
                </View>
              )}

              {depositPayOSData && (
                <View style={styles.payOSInfoCard}>
                  {depositPayOSData.accountName ? (
                    <View style={styles.payOSInfoRow}>
                      <Text style={styles.payOSInfoLabel}>Người nhận</Text>
                      <Text style={styles.payOSInfoValBold}>{depositPayOSData.accountName}</Text>
                    </View>
                  ) : null}
                  {depositPayOSData.accountNumber ? (
                    <View style={styles.payOSInfoRow}>
                      <Text style={styles.payOSInfoLabel}>Số tài khoản</Text>
                      <TouchableOpacity
                        style={styles.payOSCopyRow}
                        onPress={() => copyToClipboard(depositPayOSData.accountNumber, 'acc')}
                        activeOpacity={0.7}
                      >
                        <Text style={styles.payOSInfoValMono}>{depositPayOSData.accountNumber}</Text>
                        <Copy size={13} color={copiedField === 'acc' ? GREEN : BRAND} />
                        <Text style={[styles.copyTip, copiedField === 'acc' && { color: GREEN }]}>
                          {copiedField === 'acc' ? 'Đã chép' : 'Sao chép'}
                        </Text>
                      </TouchableOpacity>
                    </View>
                  ) : null}
                  <View style={styles.payOSInfoRow}>
                    <Text style={styles.payOSInfoLabel}>Số tiền</Text>
                    <Text style={[styles.payOSInfoValBold, { color: BRAND, fontSize: 17 }]}>
                      {formatVnd(depositPayOSData.amount || data?.depositAmount || 50000)}
                    </Text>
                  </View>
                </View>
              )}

              {depositPayOSData && (
                <View style={styles.payOSDescCard}>
                  <View style={styles.payOSDescHeader}>
                    <Text style={styles.payOSDescLabel}>Nội dung chuyển khoản (bắt buộc)</Text>
                    <TouchableOpacity
                      style={styles.payOSDescCopyBtn}
                      onPress={() =>
                        copyToClipboard(depositPayOSData.description || `COC ${data?.code || ''}`, 'desc')
                      }
                      activeOpacity={0.7}
                    >
                      <Copy size={13} color={copiedField === 'desc' ? GREEN : BRAND} />
                      <Text style={[styles.copyTip, copiedField === 'desc' && { color: GREEN }]}>
                        {copiedField === 'desc' ? 'Đã chép' : 'Sao chép'}
                      </Text>
                    </TouchableOpacity>
                  </View>
                  <View style={styles.payOSDescBox}>
                    <Text style={styles.payOSDescText} selectable>
                      {depositPayOSData.description || `COC ${data?.code || ''}`}
                    </Text>
                  </View>
                  <Text style={styles.payOSDescNote}>
                    Giữ đúng nội dung chuyển khoản để hệ thống tự xác nhận tiền cọc.
                  </Text>
                </View>
              )}

              <View style={styles.payOSActionGroup}>
                <View style={styles.payOSAutoStatusBox}>
                  <View style={styles.payOSAutoStatusPulse}>
                    <ActivityIndicator size="small" color={C.positive} />
                  </View>
                  <View style={{ flex: 1, marginLeft: 10 }}>
                    <Text style={styles.payOSAutoStatusTitle}>Đang chờ ngân hàng xác nhận...</Text>
                    <Text style={styles.payOSAutoStatusSub}>
                      Chuyển khoản xong, hệ thống tự xác nhận và bắt đầu tìm gara cho bạn.
                    </Text>
                  </View>
                </View>
              </View>
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* ds-ignore-start: modal luồng kéo xe giữ nguyên */}
      {/* ── MODAL XEM ẢNH MINH CHỨNG PHỤ TÙNG TẠI XƯỞNG ── */}
      <Modal
        visible={!!previewEvidencePhotoUrl}
        transparent
        animationType="fade"
        onRequestClose={() => setPreviewEvidencePhotoUrl(null)}
      >
        <View style={styles.evidenceModalOverlay}>
          <View style={styles.evidenceModalBox}>
            <View style={styles.evidenceModalHead}>
              <Text style={styles.evidenceModalTitle}>Ảnh phụ tùng tại xưởng</Text>
              <TouchableOpacity
                onPress={() => setPreviewEvidencePhotoUrl(null)}
                style={styles.evidenceCloseBtn}
              >
                <X size={20} color="#0F172A" />
              </TouchableOpacity>
            </View>
            {previewEvidencePhotoUrl ? (
              <Image
                source={{ uri: previewEvidencePhotoUrl }}
                style={styles.evidenceModalImg}
                resizeMode="contain"
              />
            ) : null}
          </View>
        </View>
      </Modal>

      {/* ── MODAL KHÁCH XÁC NHẬN ĐỒNG Ý / TỪ CHỐI PHỤ TÙNG PHÁT SINH ── */}
      <Modal
        visible={confirmItemModal.visible}
        transparent
        animationType="fade"
        onRequestClose={() => {
          if (!submittingItemConfirm) {
            setConfirmItemModal((prev) => ({ ...prev, visible: false }));
          }
        }}
      >
        <View style={styles.confirmModalOverlay}>
          <View style={styles.confirmModalBox}>
            <TouchableOpacity
              style={styles.confirmModalCloseBtn}
              onPress={() => setConfirmItemModal((prev) => ({ ...prev, visible: false }))}
              disabled={submittingItemConfirm}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              activeOpacity={0.7}
            >
              <X size={20} color="#64748B" />
            </TouchableOpacity>

            <View
              style={[
                styles.confirmModalIconCircle,
                confirmItemModal.type === 'APPROVE'
                  ? { backgroundColor: '#DCFCE7', borderColor: '#BBF7D0' }
                  : { backgroundColor: '#FEE2E2', borderColor: '#FECACA' },
              ]}
            >
              {confirmItemModal.type === 'APPROVE' ? (
                <CheckCircle2 size={36} color="#16A34A" />
              ) : (
                <AlertTriangle size={36} color="#DC2626" />
              )}
            </View>

            <Text style={styles.confirmModalTitleText}>{confirmItemModal.title}</Text>
            <Text style={styles.confirmModalDescText}>{confirmItemModal.message}</Text>

            <View
              style={[
                styles.confirmModalSummaryCard,
                confirmItemModal.type === 'APPROVE'
                  ? { backgroundColor: '#F0FDF4', borderColor: '#BBF7D0' }
                  : { backgroundColor: '#FEF2F2', borderColor: '#FECACA' },
              ]}
            >
              <Text style={styles.confirmModalSummaryLabel}>
                {confirmItemModal.type === 'APPROVE' ? 'Số tiền cộng vào hóa đơn:' : 'Chi phí không tính:'}
              </Text>
              <Text
                style={[
                  styles.confirmModalSummaryPrice,
                  { color: confirmItemModal.type === 'APPROVE' ? '#16A34A' : '#DC2626' },
                ]}
              >
                {confirmItemModal.type === 'APPROVE'
                  ? `+${formatVnd(confirmItemModal.amount)}`
                  : '0 đ (Đã hủy)'}
              </Text>
            </View>

            <View style={styles.confirmModalActionsRow}>
              <TouchableOpacity
                style={styles.confirmModalSecondaryBtn}
                onPress={() => setConfirmItemModal((prev) => ({ ...prev, visible: false }))}
                disabled={submittingItemConfirm}
                activeOpacity={0.8}
              >
                <Text style={styles.confirmModalSecondaryBtnText}>Suy nghĩ lại</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[
                  styles.confirmModalPrimaryBtn,
                  confirmItemModal.type === 'APPROVE'
                    ? { backgroundColor: BRAND }
                    : { backgroundColor: '#DC2626' },
                  submittingItemConfirm && { opacity: 0.7 },
                ]}
                onPress={handleConfirmItemModalAction}
                disabled={submittingItemConfirm}
                activeOpacity={0.88}
              >
                {submittingItemConfirm ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <Text style={styles.confirmModalPrimaryBtnText}>
                    {confirmItemModal.type === 'APPROVE' ? 'Xác nhận đồng ý' : 'Xác nhận từ chối'}
                  </Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* ── MODAL CHỈ ĐƯỜNG ĐẾN GARAGE NHẬN XE TRONG APP ── */}
      <Modal
        visible={garageNavModalVisible}
        animationType="slide"
        statusBarTranslucent
        onRequestClose={() => setGarageNavModalVisible(false)}
      >
        <StatusBar barStyle="dark-content" />
        <View
          style={[
            styles.garageNavContainer,
            {
              paddingTop: Math.max(insets.top, Platform.OS === 'android' ? (StatusBar.currentHeight || 28) : 44),
              paddingBottom: Math.max(insets.bottom, 12),
            },
          ]}
        >
          {/* Header Bar */}
          <View style={styles.garageNavHeader}>
            <TouchableOpacity
              style={styles.garageNavBackBtn}
              onPress={() => setGarageNavModalVisible(false)}
              hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
              activeOpacity={0.7}
            >
              <ArrowLeft size={22} color="#0F172A" strokeWidth={2.4} />
            </TouchableOpacity>

            <View style={{ flex: 1, marginHorizontal: 8 }}>
              <Text style={styles.garageNavHeaderTitle} numberOfLines={1}>
                {data?.garage?.name || 'Garage nhận xe'}
              </Text>
              <Text style={styles.garageNavHeaderAddr} numberOfLines={1}>
                {data?.garage?.address || 'Điểm trả xe'}
              </Text>
            </View>

            {/* Vehicle Toggle Pills */}
            <View style={styles.garageNavPillGroup}>
              <TouchableOpacity
                style={[styles.garageNavPill, garageNavVehicle === 'bike' && styles.garageNavPillActive]}
                onPress={() => handleSwitchGarageVehicle('bike')}
                activeOpacity={0.8}
              >
                <Text style={[styles.garageNavPillText, garageNavVehicle === 'bike' && styles.garageNavPillTextActive]}>
                  Xe máy
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.garageNavPill, garageNavVehicle === 'car' && styles.garageNavPillActive]}
                onPress={() => handleSwitchGarageVehicle('car')}
                activeOpacity={0.8}
              >
                <Text style={[styles.garageNavPillText, garageNavVehicle === 'car' && styles.garageNavPillTextActive]}>
                  Ô tô
                </Text>
              </TouchableOpacity>
            </View>
          </View>

          {/* Quick Metrics Bar: Distance & ETA */}
          <View style={styles.garageNavMetricsBar}>
            <View style={styles.garageNavMetricItem}>
              <Navigation size={16} color="#0284C7" style={{ marginRight: 6 }} />
              <Text style={styles.garageNavMetricVal}>
                {garageNav.routeInfo ? `${garageNav.routeInfo.distanceKm.toFixed(1)} km` : '-- km'}
              </Text>
            </View>
            <View style={styles.garageNavMetricDivider} />
            <View style={styles.garageNavMetricItem}>
              <Clock size={16} color="#16A34A" style={{ marginRight: 6 }} />
              <Text style={styles.garageNavMetricVal}>
                {garageNav.routeInfo ? `~${garageNav.routeInfo.durationMin} phút` : '-- phút'}
              </Text>
            </View>
            <View style={styles.garageNavMetricDivider} />
            <TouchableOpacity
              style={styles.garageNavToggleTabBtn}
              onPress={() => setActiveStepTab((prev) => (prev === 'MAP' ? 'STEPS' : 'MAP'))}
              activeOpacity={0.7}
            >
              <Text style={styles.garageNavToggleTabText}>
                {activeStepTab === 'MAP' ? 'Xem các bước' : 'Xem bản đồ'}
              </Text>
            </TouchableOpacity>
          </View>

          {/* Body Content: Map with Steps Drawer & Floating Controls */}
          <View style={{ flex: 1, position: 'relative' }}>
            <RNWebView
              ref={garageNavWebRef}
              style={{ flex: 1 }}
              originWhitelist={['*']}
              source={{ html: garageNavMapHtml, baseUrl: 'https://cdn.jsdelivr.net/' }}
              onLoadEnd={() => {
                if (data?.garage?.lat != null && data?.garage?.lng != null) {
                  garageNavWebRef.current?.injectJavaScript(
                    `window.setDestination && window.setDestination(${data.garage.lat}, ${data.garage.lng}); true;`
                  );
                }
                if (customerNavCoords) {
                  garageNavWebRef.current?.injectJavaScript(
                    `window.setMe && window.setMe(${customerNavCoords.lat}, ${customerNavCoords.lng}); true;`
                  );
                }
                garageNav.onMapLoadEnd();
              }}
              onMessage={garageNav.onMapMessage}
              javaScriptEnabled
              domStorageEnabled
              startInLoadingState
              mixedContentMode="always"
            />

            {/* Floating Controls: Camera Mode Toggle & Reset North */}
            <View style={styles.garageNavFloatingControls}>
              <TouchableOpacity
                style={styles.garageNavModeBtn}
                onPress={toggleGarageCameraMode}
                activeOpacity={0.85}
              >
                <Compass
                  size={16}
                  color={garageNavCameraMode === 'follow' ? '#0284C7' : '#64748B'}
                  strokeWidth={2.4}
                />
                <Text
                  style={[
                    styles.garageNavModeBtnText,
                    garageNavCameraMode === 'follow' && { color: '#0284C7', fontWeight: '700' },
                  ]}
                >
                  {garageNavCameraMode === 'follow' ? '3D Xoay xe' : '2D Toàn cảnh'}
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.garageNavNorthBtn}
                onPress={handleResetNorth}
                activeOpacity={0.85}
              >
                <Text style={styles.garageNavNorthBtnText}>N</Text>
              </TouchableOpacity>
            </View>

            {/* Floating Recenter / Follow Button when user gestures away */}
            {!garageNav.following && (
              <TouchableOpacity
                style={styles.garageNavRecenterBtn}
                onPress={handleRecenterGarageNav}
                activeOpacity={0.9}
              >
                <LocateFixed size={18} color="#FFFFFF" strokeWidth={2.5} />
                <Text style={styles.garageNavRecenterText}>Bám theo xe của thợ</Text>
              </TouchableOpacity>
            )}

            {!garageNav.route && (
              <View style={styles.garageNavLoadingOverlay}>
                <ActivityIndicator size="large" color={BRAND} />
                <Text style={styles.garageNavLoadingText}>Đang tính lộ trình...</Text>
              </View>
            )}

            {activeStepTab === 'STEPS' && (
              <View style={styles.garageNavStepsDrawer}>
                <Text style={styles.garageNavStepsTitle}>
                  Lộ trình di chuyển chi tiết ({garageNav.route?.steps?.length || 0} bước):
                </Text>
                <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 16 }}>
                  {(garageNav.route?.steps || []).map((step, idx) => (
                    <View key={idx} style={styles.garageNavStepRow}>
                      <View style={styles.garageNavStepNumCircle}>
                        <Text style={styles.garageNavStepNumText}>{idx + 1}</Text>
                      </View>
                      <View style={{ flex: 1, paddingRight: 8 }}>
                        <Text style={styles.garageNavStepInstruction}>
                          {step.instruction || 'Đi thẳng'}
                        </Text>
                        <Text style={styles.garageNavStepDistance}>
                          {step.distanceM < 1000 ? `${step.distanceM}m` : `${(step.distanceM / 1000).toFixed(1)}km`}
                        </Text>
                      </View>
                    </View>
                  ))}
                  {(!garageNav.route?.steps || garageNav.route.steps.length === 0) && (
                    <Text style={{ fontSize: 13, color: '#64748B', textAlign: 'center', marginVertical: 20 }}>
                      Đang lấy dữ liệu các bước chỉ đường...
                    </Text>
                  )}
                </ScrollView>
              </View>
            )}
          </View>

          {/* Footer Bar: Nút mở Google Maps dự phòng */}
          <View style={styles.garageNavFooter}>
            <View style={{ flex: 1 }}>
              <Text style={styles.garageNavFooterHint}>
                Chỉ đường trực tiếp trong SRAS bằng Goong Maps
              </Text>
            </View>
            <TouchableOpacity
              style={styles.garageNavExtBtn}
              onPress={openExternalGoogleMaps}
              activeOpacity={0.8}
            >
              <ExternalLink size={14} color="#64748B" style={{ marginRight: 4 }} />
              <Text style={styles.garageNavExtBtnText}>Google Maps</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* ds-ignore-end */}

      {/* ── MODAL ĐIỀU HƯỚNG CỨU HỘ TRỰC TIẾP (KHI NHÂN VIÊN ĐANG CHẠY / KÉO XE) ── */}
      <Modal
        visible={liveNavModalVisible}
        animationType="slide"
        statusBarTranslucent
        onRequestClose={() => setLiveNavModalVisible(false)}
      >
        <StatusBar barStyle="dark-content" />
        <View
          style={[
            styles.garageNavContainer,
            {
              paddingTop: Math.max(insets.top, Platform.OS === 'android' ? (StatusBar.currentHeight || 28) : 44),
              paddingBottom: Math.max(insets.bottom, 12),
            },
          ]}
        >
          {/* Header Bar */}
          <View style={styles.garageNavHeader}>
            <TouchableOpacity
              style={styles.garageNavBackBtn}
              accessibilityRole="button"
              accessibilityLabel="Đóng dẫn đường"
              onPress={() => setLiveNavModalVisible(false)}
              hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
              activeOpacity={0.7}
            >
              <ArrowLeft size={22} color={C.ink} strokeWidth={2.4} />
            </TouchableOpacity>

            <View style={{ flex: 1, marginHorizontal: 8 }}>
              <Text style={styles.garageNavHeaderTitle} numberOfLines={1}>
                {status === 'TOWING' ? 'Theo dõi kéo xe về gara' : 'Thợ đang đến'}
              </Text>
              <Text style={styles.garageNavHeaderAddr} numberOfLines={1}>
                {data?.staff?.name
                  ? `${data.staff.name} ${data.rescueVehicle?.licensePlate ? `(${data.rescueVehicle.licensePlate})` : ''}`
                  : (data?.garage?.name || 'Nhân viên cứu hộ')}
              </Text>
            </View>

            {data?.staff?.phone && (
              <TouchableOpacity
                style={styles.liveNavCallBtn}
                onPress={() => callPhone(data.staff!.phone)}
                activeOpacity={0.8}
              >
                <Phone size={15} color={C.onFill} strokeWidth={2.4} />
                <Text style={styles.liveNavCallText}>Gọi thợ</Text>
              </TouchableOpacity>
            )}
          </View>

          {/* Quick Metrics Bar: Distance & ETA */}
          <View style={styles.garageNavMetricsBar}>
            <View style={styles.garageNavMetricItem}>
              <Navigation size={16} color={C.info} style={{ marginRight: 6 }} />
              <Text style={styles.garageNavMetricVal}>
                {liveNavTracker.routeInfo ? `${liveNavTracker.routeInfo.distanceKm.toFixed(1)} km` : (routeInfo ? `${routeInfo.distanceKm.toFixed(1)} km` : '-- km')}
              </Text>
            </View>
            <View style={styles.garageNavMetricDivider} />
            <View style={styles.garageNavMetricItem}>
              <Clock size={16} color={C.positive} style={{ marginRight: 6 }} />
              <Text style={styles.garageNavMetricVal}>
                {etaSec != null ? `${Math.max(1, Math.ceil(etaSec / 60))} phút` : (liveNavTracker.routeInfo ? `~${liveNavTracker.routeInfo.durationMin} phút` : (routeInfo ? `~${routeInfo.durationMin} phút` : '-- phút'))}
              </Text>
            </View>
            <View style={styles.garageNavMetricDivider} />
            <TouchableOpacity
              style={styles.garageNavToggleTabBtn}
              onPress={() => setLiveNavActiveTab((prev) => (prev === 'MAP' ? 'STEPS' : 'MAP'))}
              activeOpacity={0.7}
            >
              <Text style={styles.garageNavToggleTabText}>
                {liveNavActiveTab === 'MAP' ? 'Xem các bước' : 'Xem bản đồ'}
              </Text>
            </TouchableOpacity>
          </View>

          {/* Body Content: Map with Steps Drawer & Floating Controls */}
          <View style={{ flex: 1, position: 'relative' }}>
            <RNWebView
              ref={liveNavWebRef}
              style={{ flex: 1 }}
              originWhitelist={['*']}
              source={{ html: liveNavMapHtml, baseUrl: 'https://cdn.jsdelivr.net/' }}
              onLoadEnd={() => {
                const d = liveNavDestination;
                if (d?.lat != null && d?.lng != null) {
                  liveNavWebRef.current?.injectJavaScript(
                    `window.setDestination && window.setDestination(${d.lat}, ${d.lng}); true;`
                  );
                }
                const p = rescuerCoord ?? liveNavOrigin;
                if (p) {
                  liveNavWebRef.current?.injectJavaScript(
                    `window.setMe && window.setMe(${p.lat}, ${p.lng}); true;`
                  );
                }
                liveNavTracker.onMapLoadEnd();
              }}
              onMessage={liveNavTracker.onMapMessage}
              javaScriptEnabled
              domStorageEnabled
              startInLoadingState
              mixedContentMode="always"
            />

            {/* Floating Controls: Camera Mode Toggle & Reset North */}
            <View style={styles.garageNavFloatingControls}>
              <TouchableOpacity
                style={styles.garageNavModeBtn}
                onPress={toggleLiveCameraMode}
                activeOpacity={0.85}
              >
                <Compass
                  size={16}
                  color={liveNavCameraMode === 'follow' ? C.info : C.muted}
                  strokeWidth={2.4}
                />
                <Text
                  style={[
                    styles.garageNavModeBtnText,
                    liveNavCameraMode === 'follow' && { color: C.info, fontWeight: '700' },
                  ]}
                >
                  {liveNavCameraMode === 'follow' ? 'Bám theo xe' : 'Toàn cảnh'}
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.garageNavNorthBtn}
                onPress={handleResetNorthLive}
                activeOpacity={0.85}
                accessibilityRole="button"
                accessibilityLabel="Xoay bản đồ về hướng bắc"
              >
                <Text style={styles.garageNavNorthBtnText}>N</Text>
              </TouchableOpacity>
            </View>

            {/* Floating Recenter / Follow Button when user gestures away */}
            {!liveNavTracker.following && (
              <TouchableOpacity
                style={styles.garageNavRecenterBtn}
                onPress={() => {
                  setLiveNavCameraMode('follow');
                  liveNavTracker.recenter();
                }}
                activeOpacity={0.9}
              >
                <LocateFixed size={18} color={C.onFill} strokeWidth={2.5} />
                <Text style={styles.garageNavRecenterText}>Định vị lại · Bám theo xe</Text>
              </TouchableOpacity>
            )}

            {!liveNavTracker.route && !route && (
              <View style={styles.garageNavLoadingOverlay}>
                <ActivityIndicator size="large" color={BRAND} />
                <Text style={styles.garageNavLoadingText}>Đang tính toán lộ trình tối ưu...</Text>
              </View>
            )}

            {liveNavActiveTab === 'STEPS' && (
              <View style={styles.garageNavStepsDrawer}>
                <Text style={styles.garageNavStepsTitle}>
                  Lộ trình của thợ ({(liveNavTracker.route?.steps || route?.steps || []).length} bước)
                </Text>
                <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 16 }}>
                  {((liveNavTracker.route?.steps || route?.steps || [])).map((step: any, idx: number) => (
                    <View key={idx} style={styles.garageNavStepRow}>
                      <View style={styles.garageNavStepNumCircle}>
                        <Text style={styles.garageNavStepNumText}>{idx + 1}</Text>
                      </View>
                      <View style={{ flex: 1, paddingRight: 8 }}>
                        <Text style={styles.garageNavStepInstruction}>
                          {step.instruction || 'Đi thẳng'}
                        </Text>
                        <Text style={styles.garageNavStepDistance}>
                          {step.distanceM < 1000 ? `${step.distanceM}m` : `${(step.distanceM / 1000).toFixed(1)}km`}
                        </Text>
                      </View>
                    </View>
                  ))}
                  {(!(liveNavTracker.route?.steps || route?.steps) || (liveNavTracker.route?.steps || route?.steps || []).length === 0) && (
                    <Text style={{ fontSize: 13, color: C.muted, textAlign: 'center', marginVertical: 20 }}>
                      Đang lấy dữ liệu các bước chỉ đường...
                    </Text>
                  )}
                </ScrollView>
              </View>
            )}
          </View>

          {/* Footer Bar */}
          <View style={styles.garageNavFooter}>
            <View style={{ flex: 1 }}>
              <Text style={styles.garageNavFooterHint}>
                {status === 'TOWING' ? 'Theo dõi xe đang được kéo về gara' : 'Theo dõi thợ đang đến chỗ bạn'}
              </Text>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

function SafetyTips() {
  return (
    <View style={styles.tipsCard}>
      <View style={styles.tipsHead}>
        <Lightbulb size={18} color={C.warning} strokeWidth={2.2} />
        <Txt variant="label">Trong lúc chờ, hãy giữ an toàn</Txt>
      </View>
      {SAFETY_TIPS.map((t, i) => (
        <View key={i} style={styles.tipRow}>
          <View style={styles.tipDot} />
          <Txt variant="meta" style={styles.flex1}>
            {t}
          </Txt>
        </View>
      ))}
    </View>
  );
}

const CARD_SHADOW = E.e1;

const styles = StyleSheet.create({
  flex1: { flex: 1 },
  section: { gap: S.md },
  rowGap: { flexDirection: 'row', gap: S.sm + 2 },
  card: {
    backgroundColor: C.surface,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: R.card,
    padding: LAYOUT.cardPad,
    gap: S.md,
  },
  waitingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.sm,
    backgroundColor: C.warningBg,
    borderRadius: R.field,
    paddingHorizontal: S.md,
    minHeight: 48,
  },
  ruleList: { gap: S.xs, marginTop: S.xs },
  positiveInk: { color: C.positiveInk },
  radarRow: { flexDirection: 'row', alignItems: 'center', gap: S.lg },
  iconBtn: { width: HIT.min, height: HIT.min, alignItems: 'center', justifyContent: 'center' },
  counterPhotoWrap: { width: '100%', height: 140, borderRadius: R.field, overflow: 'hidden', backgroundColor: C.sunken },
  counterPhoto: { width: '100%', height: '100%' },
  counterPhotoRemove: {
    position: 'absolute',
    top: S.xs,
    right: S.xs,
    width: HIT.min,
    height: HIT.min,
    borderRadius: R.pill,
    backgroundColor: C.scrim,
    alignItems: 'center',
    justifyContent: 'center',
  },
  root: { flex: 1, backgroundColor: BG },

  mapRegion: { flex: 1, backgroundColor: C.border },
  map: { flex: 1, backgroundColor: C.border },
  mapPlaceholder: { alignItems: 'center', justifyContent: 'center', gap: 10 },
  mapPlaceholderText: { fontSize: 13, fontWeight: '600', color: SUB },

  floatHeader: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: S.sm,
    paddingHorizontal: LAYOUT.gutter,
    paddingTop: S.sm,
  },
  roundBtn: { width: HIT.min, height: HIT.min, borderRadius: R.pill, backgroundColor: CARD, alignItems: 'center', justifyContent: 'center', ...CARD_SHADOW },
  locationShareBtn: { height: HIT.min, borderRadius: R.pill, paddingHorizontal: S.lg, flexDirection: 'row', alignItems: 'center', gap: S.xs + 2, backgroundColor: CARD, ...CARD_SHADOW },
  locationShareBtnOn: { backgroundColor: GREEN },
  locationShareText: { fontSize: 13, fontWeight: '700', color: INK },
  locationShareTextOn: { color: C.onFill },

  /* Sheet */
  sheet: {
    position: 'absolute', left: 0, right: 0, bottom: 0,
    backgroundColor: BG, borderTopLeftRadius: R.sheet, borderTopRightRadius: R.sheet,
    ...E.e2,
  },
  handleZone: { alignItems: 'center', justifyContent: 'center', height: HIT.min },
  handle: { width: 40, height: 5, borderRadius: R.pill, backgroundColor: C.borderStrong },
  // Sheet cao SHEET_MAX nhưng bị dịch xuống DRAG_RANGE khi thu gọn → chừa đủ padding
  // để nội dung luôn cuộn tới đáy dù ở nấc thu gọn.
  scroll: { flex: 1 },
  sheetBody: { paddingHorizontal: LAYOUT.gutter, gap: S.lg },

  /* Stepper */
  stepper: { flexDirection: 'row', marginTop: S.xs },
  stepItem: { flex: 1, alignItems: 'center' },
  stepLine: { flexDirection: 'row', alignItems: 'center', width: '100%', justifyContent: 'center', height: 16 },
  stepBar: { flex: 1, height: 3, backgroundColor: LINE, borderRadius: 12 },
  stepBarOn: { backgroundColor: BRAND },
  stepBarHidden: { backgroundColor: 'transparent' },
  runTrack: { position: 'absolute', top: 6.5, height: 3, borderRadius: 12, backgroundColor: C.accentBorder },
  comet: {
    position: 'absolute', left: 0, top: (3 - COMET) / 2, width: COMET, height: COMET, borderRadius: COMET / 2,
    backgroundColor: BRAND,
  },
  stepDot: { width: 11, height: 11, borderRadius: 12, backgroundColor: LINE },
  stepDotOn: { backgroundColor: BRAND },
  stepDotCurrent: { width: 15, height: 15, borderRadius: 12, borderWidth: 3, borderColor: C.accentBorder, backgroundColor: BRAND },
  stepLabel: { fontSize: 13, color: SUB, marginTop: 6, fontWeight: '600' },
  stepLabelOn: { color: C.accentInk, fontWeight: '700' },


  radarWrap: { width: 72, height: 72, alignItems: 'center', justifyContent: 'center' },
  radarRing: { position: 'absolute', width: 44, height: 44, borderRadius: 22, backgroundColor: BRAND },
  radarCore: { width: 44, height: 44, borderRadius: 22, backgroundColor: BRAND, alignItems: 'center', justifyContent: 'center', borderWidth: 4, borderColor: C.accentBorder },

  /* Buttons */

  /* Status banners */
  statusBanner: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    borderRadius: 12, paddingHorizontal: 16, paddingVertical: 12, marginTop: 4,
  },
  statusText: { fontSize: 15, fontWeight: '700' },
  etaPill: { backgroundColor: C.info, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 6, alignItems: 'center' },
  etaPillVal: { fontSize: 17, fontWeight: '700', color: C.onFill, fontVariant: ['tabular-nums'] },
  etaPillUnit: { fontSize: 13, fontWeight: '600', color: C.infoBorder },

  /* Peer — bố cục phẳng, phân tách bằng đường kẻ (không dùng card) */

  assigningRow: { flexDirection: 'row', alignItems: 'center', gap: S.sm + 2, minHeight: 48 },

  /* Hàng hành động: Nhắn tin | Gọi miễn phí | Gọi */

  /* Fee */

  /* Safety tips */
  tipsCard: { backgroundColor: AMBER_BG, borderRadius: R.field, padding: S.md, gap: S.xs },
  tipsHead: { flexDirection: 'row', alignItems: 'center', gap: S.sm, marginBottom: S.xs },
  tipRow: { flexDirection: 'row', alignItems: 'flex-start', gap: S.sm },
  tipDot: { width: 5, height: 5, borderRadius: 12, backgroundColor: AMBER_INK, marginTop: 7 },


  /* Counter bom & Modal */
  modalOverlay: {
    flex: 1,
    backgroundColor: C.scrim,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  modalCard: {
    width: '100%',
    backgroundColor: C.surface,
    borderRadius: R.sheet,
    padding: S.xl,
    gap: S.md,
    ...E.e3,
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  modalInput: {
    borderWidth: 1.5,
    borderColor: LINE,
    borderRadius: R.field,
    padding: S.md,
    fontSize: 16,
    color: INK,
    minHeight: 90,
    textAlignVertical: 'top',
    backgroundColor: C.ground,
  },

  /* PayOS Deposit VietQR Modal Styles */
  payOSOverlay: {
    flex: 1,
    backgroundColor: C.scrim,
    justifyContent: 'flex-end',
  },
  payOSModalContainer: {
    backgroundColor: C.surface,
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    borderWidth: 1.5,
    borderColor: C.accentBorder,
    maxHeight: '90%',
    paddingBottom: 24,
    ...Platform.select({
      ios: { shadowColor: C.shadow, shadowOffset: { width: 0, height: -6 }, shadowOpacity: 0.15, shadowRadius: 16 },
      android: { elevation: 16 },
    }),
  },
  payOSHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingVertical: 16,
    borderBottomWidth: 1,
    borderBottomColor: C.accentBorder,
  },
  payOSIconPill: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: BRAND,
    alignItems: 'center',
    justifyContent: 'center',
  },
  payOSHeaderTitle: {
    fontSize: 17,
    fontWeight: '700',
    color: INK,
  },
  payOSHeaderSub: {
    fontSize: 13,
    color: SUB,
    marginTop: 1,
  },
  payOSCloseBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: C.accentSoft,
    borderWidth: 1,
    borderColor: C.accentBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  payOSScrollContent: {
    padding: 20,
    gap: 16,
  },
  payOSAmountBox: {
    backgroundColor: C.accentSoft,
    borderRadius: 16,
    padding: 16,
    alignItems: 'center',
    borderWidth: 1.5,
    borderColor: C.accentBorder,
  },
  payOSAmountLabel: {
    fontSize: 13,
    fontWeight: '700',
    color: C.accentInk,
  },
  payOSAmountValue: {
    fontSize: 22,
    fontWeight: '700',
    color: BRAND,
    marginTop: 4,
    fontVariant: ['tabular-nums'],
  },
  payOSQRCard: {
    backgroundColor: C.surface,
    borderRadius: 20,
    padding: 16,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: LINE,
  },
  payOSQRInstruction: {
    fontSize: 13,
    fontWeight: '600',
    color: SUB,
    marginBottom: 12,
    textAlign: 'center',
  },
  payOSQRImageWrap: {
    width: 220,
    height: 220,
    borderRadius: 16,
    backgroundColor: C.ground,
    padding: 8,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: C.border,
  },
  payOSQRImage: {
    width: '100%',
    height: '100%',
  },
  payOSQRStatusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 14,
    backgroundColor: C.accentSoft,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 20,
  },
  payOSQRStatusText: {
    fontSize: 13,
    fontWeight: '700',
    color: BRAND,
  },
  payOSInfoCard: {
    backgroundColor: C.ground,
    borderRadius: 16,
    padding: 14,
    gap: 10,
    borderWidth: 1,
    borderColor: C.border,
  },
  payOSInfoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  payOSInfoLabel: {
    fontSize: 13,
    color: SUB,
    fontWeight: '600',
  },
  payOSInfoValBold: {
    fontSize: 13,
    fontWeight: '700',
    color: INK,
  },
  payOSInfoValMono: {
    fontSize: 15,
    fontWeight: '700',
    color: INK,
    
  },
  payOSCopyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: C.surface,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: C.border,
  },
  copyTip: {
    fontSize: 13,
    fontWeight: '700',
    color: BRAND,
  },
  payOSDescCard: {
    backgroundColor: C.warningBg,
    borderRadius: 14,
    padding: 12,
    borderWidth: 1,
    borderColor: C.warningBorder,
    gap: 8,
  },
  payOSDescHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  payOSDescLabel: {
    fontSize: 13,
    fontWeight: '700',
    color: C.warningInk,
    flex: 1,
  },
  payOSDescCopyBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: C.surface,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: C.warningBorder,
  },
  payOSDescBox: {
    backgroundColor: C.surface,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: C.warningBorder,
  },
  payOSDescText: {
    fontSize: 15,
    fontWeight: '700',
    color: INK,
    
  },
  payOSDescNote: {
    fontSize: 13,
    color: C.warningInk,
    lineHeight: 16,
  },
  payOSActionGroup: {
    gap: 10,
    marginTop: 4,
  },
  payOSAutoStatusBox: {
    backgroundColor: C.positiveBg,
    borderWidth: 1.5,
    borderColor: C.positiveBorder,
    borderRadius: 16,
    padding: 14,
    flexDirection: 'row',
    alignItems: 'center',
  },
  payOSAutoStatusPulse: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: C.positiveBg,
    justifyContent: 'center',
    alignItems: 'center',
  },
  payOSAutoStatusTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: C.positive,
  },
  payOSAutoStatusSub: {
    fontSize: 13,
    color: C.positiveInk,
    marginTop: 2,
    lineHeight: 16,
  },
  // ── ESTIMATED TIME CARD ──
  // ds-ignore-start: style luồng kéo xe giữ nguyên
  estimatedCard: {
    backgroundColor: '#F0F9FF',
    borderWidth: 1.5,
    borderColor: '#BAE6FD',
    borderRadius: 14,
    padding: 14,
    marginTop: 10,
  },
  estimatedHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 6,
  },
  estimatedTitle: {
    fontSize: 13,
    fontWeight: '800',
    color: '#0369A1',
  },
  estimatedTimeVal: {
    fontSize: 18,
    fontWeight: '900',
    color: '#0284C7',
    marginBottom: 4,
    fontVariant: ['tabular-nums'],
  },
  estimatedSub: {
    fontSize: 12,
    color: '#0C4A6E',
    lineHeight: 16,
  },
  // ── GARAGE DIRECTIONS BUTTON ──
  garageDirectionsBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#0284C7',
    borderRadius: 12,
    paddingVertical: 12,
    paddingHorizontal: 16,
    marginTop: 10,
  },
  garageDirectionsText: {
    fontSize: 13.5,
    fontWeight: '800',
    color: '#FFFFFF',
  },
  // ── PENDING ITEMS PACKAGE APPROVAL ──
  pendingPackageBox: {
    backgroundColor: '#fffbeb',
    borderRadius: 14,
    padding: 14,
    borderWidth: 1.5,
    borderColor: '#fde68a',
    marginTop: 10,
  },
  pendingPackageTable: {
    backgroundColor: '#ffffff',
    borderRadius: 10,
    padding: 10,
    borderWidth: 1,
    borderColor: '#fef3c7',
    marginBottom: 10,
  },
  pendingPackageRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 6,
  },
  pendingPackageRowBorder: {
    borderTopWidth: 1,
    borderTopColor: '#fef3c7',
  },
  pendingPackageItemName: {
    fontSize: 13.5,
    fontWeight: '700',
    color: '#0f172a',
  },
  pendingPackageItemNote: {
    fontSize: 11.5,
    color: '#64748b',
    marginTop: 2,
    paddingLeft: 8,
    fontStyle: 'italic',
  },
  pendingPackageItemPrice: {
    fontSize: 13,
    fontWeight: '700',
    color: '#b45309',
    fontVariant: ['tabular-nums'],
  },
  pendingPackageTotalRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    borderTopWidth: 1.5,
    borderTopColor: '#fde68a',
    marginTop: 6,
    paddingTop: 8,
  },
  pendingPackageTotalLabel: {
    fontSize: 13,
    fontWeight: '800',
    color: '#92400e',
  },
  pendingPackageTotalVal: {
    fontSize: 15,
    fontWeight: '900',
    color: '#ea580c',
    fontVariant: ['tabular-nums'],
  },
  pendingItemHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 6,
  },
  pendingItemHeadText: {
    fontSize: 14,
    fontWeight: '800',
    color: '#b45309',
  },
  pendingItemSub: {
    fontSize: 12,
    color: '#92400e',
    marginBottom: 8,
    lineHeight: 16,
  },
  pendingItemBtnRow: {
    flexDirection: 'row',
    gap: 8,
  },
  pendingItemRejectBtn: {
    flex: 1,
    height: 48,
    borderRadius: 10,
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#fca5a5',
    justifyContent: 'center',
    alignItems: 'center',
  },
  pendingItemRejectText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#dc2626',
  },
  pendingItemApproveBtn: {
    flex: 1.6,
    height: 48,
    borderRadius: 10,
    backgroundColor: '#16a34a',
    justifyContent: 'center',
    alignItems: 'center',
  },
  pendingItemApproveText: {
    fontSize: 13,
    fontWeight: '800',
    color: '#ffffff',
  },
  // ── RESOLVED GARAGE ITEMS STYLES ──
  resolvedItemsContainer: {
    backgroundColor: '#F8FAFC',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    padding: 12,
    marginTop: 10,
    marginBottom: 10,
  },
  resolvedItemsHeader: {
    fontSize: 13,
    fontWeight: '800',
    color: '#475569',
    marginBottom: 8,
  },
  resolvedItemCard: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderRadius: 10,
    padding: 10,
    marginBottom: 6,
    borderWidth: 1,
    borderColor: '#F1F5F9',
  },
  resolvedItemName: {
    fontSize: 13,
    fontWeight: '700',
    color: '#0F172A',
    marginBottom: 2,
  },
  resolvedItemPrice: {
    fontSize: 12.5,
    fontWeight: '800',
    color: '#EA580C',
    fontVariant: ['tabular-nums'],
  },
  resolvedItemNote: {
    fontSize: 11,
    color: '#64748B',
    fontStyle: 'italic',
    marginTop: 2,
  },
  resolvedItemBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  resolvedApprovedBadge: {
    backgroundColor: '#DCFCE7',
  },
  resolvedRejectedBadge: {
    backgroundColor: '#FEE2E2',
  },
  resolvedBadgeText: {
    fontSize: 11,
    fontWeight: '700',
  },
  viewEvidenceBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#EFF6FF',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: '#BFDBFE',
    marginTop: 4,
  },
  viewEvidenceText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#2563EB',
  },
  evidenceModalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.75)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  evidenceModalBox: {
    width: '100%',
    maxWidth: 360,
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    overflow: 'hidden',
    paddingBottom: 16,
  },
  evidenceModalHead: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
  },
  evidenceModalTitle: {
    fontSize: 14,
    fontWeight: '800',
    color: '#0F172A',
  },
  evidenceCloseBtn: {
    padding: 4,
  },
  evidenceModalImg: {
    width: '100%',
    height: 260,
    backgroundColor: '#0F172A',
  },
  // ── CONFIRM PENDING ITEM MODAL STYLES ──
  confirmModalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.55)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  confirmModalBox: {
    width: '100%',
    maxWidth: 360,
    backgroundColor: '#FFFFFF',
    borderRadius: 20,
    padding: 22,
    alignItems: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.15,
    shadowRadius: 12,
    elevation: 8,
    position: 'relative',
  },
  confirmModalCloseBtn: {
    position: 'absolute',
    top: 14,
    right: 14,
    zIndex: 10,
    padding: 6,
    borderRadius: 20,
    backgroundColor: '#F1F5F9',
  },
  confirmModalIconCircle: {
    width: 68,
    height: 68,
    borderRadius: 34,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 14,
  },
  confirmModalTitleText: {
    fontSize: 17,
    fontWeight: '800',
    color: '#0F172A',
    textAlign: 'center',
    marginBottom: 8,
  },
  confirmModalDescText: {
    fontSize: 13,
    color: '#475569',
    textAlign: 'center',
    lineHeight: 19,
    marginBottom: 16,
  },
  confirmModalSummaryCard: {
    width: '100%',
    borderRadius: 12,
    borderWidth: 1,
    paddingVertical: 12,
    paddingHorizontal: 14,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 18,
  },
  confirmModalSummaryLabel: {
    fontSize: 12.5,
    fontWeight: '700',
    color: '#334155',
  },
  confirmModalSummaryPrice: {
    fontSize: 15,
    fontWeight: '900',
    fontVariant: ['tabular-nums'],
  },
  confirmModalActionsRow: {
    flexDirection: 'row',
    gap: 10,
    width: '100%',
  },
  confirmModalSecondaryBtn: {
    flex: 1,
    height: 44,
    backgroundColor: '#F1F5F9',
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  confirmModalSecondaryBtnText: {
    fontSize: 13.5,
    fontWeight: '700',
    color: '#475569',
  },
  confirmModalPrimaryBtn: {
    flex: 1.4,
    height: 44,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  confirmModalPrimaryBtnText: {
    fontSize: 13.5,
    fontWeight: '800',
    color: '#FFFFFF',
  },
  // ds-ignore-end
  // ── IN-APP GARAGE NAVIGATION MODAL STYLES ──
  garageNavContainer: {
    flex: 1,
    backgroundColor: C.ground,
  },
  garageNavHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 12,
    backgroundColor: C.surface,
    borderBottomWidth: 1,
    borderBottomColor: C.border,
    elevation: 3,
    shadowColor: C.shadow,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.08,
    shadowRadius: 4,
  },
  garageNavBackBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: C.sunken,
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: C.border,
  },
  garageNavHeaderTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: C.ink,
  },
  garageNavHeaderAddr: {
    fontSize: 13,
    color: C.muted,
    marginTop: 1,
  },
  garageNavPillGroup: {
    flexDirection: 'row',
    backgroundColor: C.sunken,
    borderRadius: 10,
    padding: 3,
    gap: 3,
  },
  garageNavPill: {
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 7,
  },
  garageNavPillActive: {
    backgroundColor: C.surface,
    elevation: 1,
    shadowColor: C.shadow,
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.1,
    shadowRadius: 2,
  },
  garageNavPillText: {
    fontSize: 13,
    fontWeight: '700',
    color: C.muted,
  },
  garageNavPillTextActive: {
    color: C.accent,
  },
  garageNavMetricsBar: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: C.surface,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: C.border,
  },
  garageNavMetricItem: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  garageNavMetricVal: {
    fontSize: 15,
    fontWeight: '700',
    color: C.ink,
    fontVariant: ['tabular-nums'],
  },
  garageNavMetricDivider: {
    width: 1,
    height: 18,
    backgroundColor: C.borderStrong,
    marginHorizontal: 12,
  },
  garageNavToggleTabBtn: {
    marginLeft: 'auto',
    backgroundColor: C.infoBg,
    borderWidth: 1,
    borderColor: C.infoBorder,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
  },
  garageNavToggleTabText: {
    fontSize: 13,
    fontWeight: '700',
    color: C.info,
  },
  garageNavLoadingOverlay: {
    ...StyleSheet.absoluteFill,
    backgroundColor: C.scrim,
    justifyContent: 'center',
    alignItems: 'center',
    zIndex: 20,
    gap: 10,
  },
  garageNavLoadingText: {
    fontSize: 13,
    fontWeight: '700',
    color: C.muted,
  },
  garageNavStepsDrawer: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    height: 320,
    backgroundColor: C.surface,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    padding: 16,
    elevation: 10,
    shadowColor: C.shadow,
    shadowOffset: { width: 0, height: -4 },
    shadowOpacity: 0.15,
    shadowRadius: 8,
    zIndex: 15,
  },
  garageNavStepsTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: C.ink,
    marginBottom: 12,
  },
  garageNavStepRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: C.border,
  },
  garageNavStepNumCircle: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: C.sunken,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 10,
    marginTop: 2,
  },
  garageNavStepNumText: {
    fontSize: 13,
    fontWeight: '700',
    color: C.muted,
  },
  garageNavStepInstruction: {
    fontSize: 13,
    fontWeight: '700',
    color: C.ink,
    lineHeight: 18,
  },
  garageNavStepDistance: {
    fontSize: 13,
    color: C.muted,
    marginTop: 2,
  },
  garageNavFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 10,
    backgroundColor: C.surface,
    borderTopWidth: 1,
    borderTopColor: C.border,
  },
  garageNavFooterHint: {
    fontSize: 13,
    color: C.muted,
  },
  garageNavExtBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: C.sunken,
  },
  garageNavExtBtnText: {
    fontSize: 13,
    fontWeight: '700',
    color: C.muted,
  },
  garageNavFloatingControls: {
    position: 'absolute',
    top: 14,
    right: 14,
    flexDirection: 'column',
    alignItems: 'flex-end',
    gap: 8,
    zIndex: 10,
  },
  garageNavModeBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: C.scrim,
    paddingVertical: 7,
    paddingHorizontal: 12,
    borderRadius: 20,
    shadowColor: C.shadow,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.15,
    shadowRadius: 4,
    elevation: 3,
  },
  garageNavModeBtnText: {
    fontSize: 13,
    fontWeight: '600',
    color: C.muted,
  },
  garageNavNorthBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: C.scrim,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: C.shadow,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.15,
    shadowRadius: 4,
    elevation: 3,
    borderWidth: 1,
    borderColor: C.border,
  },
  garageNavNorthBtnText: {
    fontSize: 13,
    fontWeight: '700',
    color: C.negative,
  },
  garageNavRecenterBtn: {
    position: 'absolute',
    bottom: 24,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: C.info,
    paddingVertical: 10,
    paddingHorizontal: 18,
    borderRadius: 24,
    shadowColor: C.shadow,
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.35,
    shadowRadius: 5,
    elevation: 5,
    zIndex: 11,
  },
  garageNavRecenterText: {
    color: C.onFill,
    fontSize: 13,
    fontWeight: '700',
  },
  liveNavBannerBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: C.info,
    paddingVertical: 5,
    paddingHorizontal: 10,
    borderRadius: 14,
    shadowColor: C.shadow,
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.2,
    shadowRadius: 2,
    elevation: 2,
  },
  liveNavBannerBtnText: {
    color: C.onFill,
    fontSize: 13,
    fontWeight: '700',
  },
  liveNavCallBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: C.positive,
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: 16,
  },
  liveNavCallText: {
    color: C.onFill,
    fontSize: 13,
    fontWeight: '700',
  },
  mainMapFloatingControls: {
    position: 'absolute',
    right: 16,
    alignItems: 'flex-end',
    gap: 8,
    zIndex: 10,
  },
});
