import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  View,
  StyleSheet,
  StatusBar,
  Linking,
  Platform,
  ActivityIndicator,
  Image,
  Modal,
  ScrollView,
  Alert,
  Switch,
  TextInput,
  KeyboardAvoidingView,
  Pressable,
} from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter, useIsFocused } from 'expo-router';
import * as Notifications from 'expo-notifications';
import { WebView } from 'react-native-webview';
const RNWebView = WebView as any;
import * as Location from 'expo-location';
import {
  X,
  MapPin,
  AlertTriangle,
  ChevronUp,
  ShieldCheck,
  Bell,
  Navigation,
  RefreshCw,
  LocateFixed,
  QrCode,
  Copy,
  Check,
  CheckCircle2,
  Clock,
  Camera,
  PersonStanding,
  Truck,
  Wrench,
} from 'lucide-react-native';
import * as Clipboard from 'expo-clipboard';
import { rescueApi, RescueRequestDto, RescueStatus } from '../../api/rescueApi';
import { paymentApi, PayOSPaymentLinkDto } from '../../api/paymentApi';
import { notificationApi } from '../../api/notificationApi';
import { goongApi } from '../../api/goongApi';
import { buildNavMapHtml, setPersonJs } from '../../navigation/navMapHtml';
import { useRescueTarget } from '../../navigation/rescueTarget';
import { useRescueNavigation } from '../../navigation/useRescueNavigation';
import { distanceM } from '../../navigation/routeGeometry';
import { GOONG_MAPTILES_KEY } from '../../config/goong';
import axiosClient, { resolveFileUrl } from '../../api/axiosClient';
import { formatVnd, resolveRescueFee } from '../../utils/rescueFee';
import { rescueStatusShort } from '../../utils/rescueStatus';
import { useAuth } from '../../contexts/AuthContext';
import { resolveUserAvatar } from '../../utils/avatar';
import { canFreeCall } from '../../utils/call';
import { callManager } from '../../realtime/callManager';
import SlideToConfirm from '../../components/SlideToConfirm';
import {
  Button,
  ContactActions,
  Dialog,
  JobSheet,
  KeyValueRow,
  Notice,
  PeerCard,
  SectionHeader,
  SegmentedControl,
  Skeleton,
  StaleBanner,
  StatusHero,
  StatusPill,
  TripProgress,
  Txt,
} from '../../components/rescue';
import { C, E, HIT, INPUT_TEXT, LAYOUT, R, S, type Tone } from '../../theme/tokens';

const POLL_MS = 5000;
// App khách đang mở thì tối đa 15s gửi một lần; lâu hơn nhiều vậy là khách đã thoát app hoặc mất mạng.
const CUSTOMER_LOCATION_STALE_SEC = 45;
const TRACKING_STATUSES = ['ACCEPTED', 'ASSIGNED', 'EN_ROUTE', 'ARRIVED', 'DIAGNOSED', 'REPAIRING_ONSITE', 'TOWING'];

const VEHICLE_LABEL: Record<string, string> = { CAR: 'Ô tô', MOTORBIKE: 'Xe máy' };

// Bước kế tiếp của thanh trượt. `to` là trạng thái gửi lên backend (không đổi);
// `tone` = màu của trạng thái kế tiếp, khớp màu khách đang thấy (design-system §12, DS-STF-01).
const NEXT: Record<string, { to: RescueStatus; label: string; tone: Extract<Tone, 'info' | 'positive' | 'accent'> }> = {
  ACCEPTED: { to: 'EN_ROUTE', label: 'Trượt để bắt đầu di chuyển', tone: 'info' },
  ASSIGNED: { to: 'EN_ROUTE', label: 'Trượt để bắt đầu di chuyển', tone: 'info' },
  EN_ROUTE: { to: 'ARRIVED', label: 'Trượt khi đã đến nơi', tone: 'positive' },
  ARRIVED: { to: 'COMPLETED', label: 'Trượt để báo đã xong việc', tone: 'accent' },
  TOW_TO_GARAGE: { to: 'COMPLETED', label: 'Trượt để báo đã xong việc', tone: 'accent' },
};

// Nhãn dự phòng khi trạng thái chưa có trong rescueStatusShort.
const STATUS_TEXT: Record<string, string> = {
  ACCEPTED: 'Chuẩn bị xuất phát',
  ASSIGNED: 'Chuẩn bị xuất phát',
  EN_ROUTE: 'Đang tới chỗ khách',
  ARRIVED: 'Đã đến chỗ khách',
  DIAGNOSED: 'Chờ khách duyệt báo giá',
  REPAIRING_ONSITE: 'Đang sửa tại chỗ',
  TOWING: 'Đang kéo xe về gara',
  TOW_TO_GARAGE: 'Đang sửa tại gara',
  COMPLETED: 'Chờ thanh toán',
  AWAITING_PAYMENT: 'Chờ thanh toán',
  PAID: 'Đã thanh toán',
};

// ── BẢN ĐỒ THẬT GOONG KHI RẢNH (HIỂN THỊ CHÍNH XÁC VỊ TRÍ GPS HIỆN TẠI) ──
function formatAge(sec: number) {
  return sec < 60 ? `${sec} giây` : `${Math.floor(sec / 60)} phút`;
}
function buildIdleRealMapHtml(lat: number, lng: number) {
  return `<!DOCTYPE html>
<html>
<head>
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
  <link href="https://cdn.jsdelivr.net/npm/@goongmaps/goong-js@1.0.9/dist/goong-js.css" rel="stylesheet" />
  <style>
    html, body, #map { height: 100%; margin: 0; padding: 0; background: #e2e8f0; }
    .staff-pin {
      width: 26px;
      height: 26px;
      border-radius: 13px;
      background: #ea580c;
      border: 3.5px solid #ffffff;
      box-shadow: 0 3px 12px rgba(234, 88, 12, 0.7);
      position: relative;
    }
    .staff-pin::after {
      content: '';
      position: absolute;
      top: -10px; left: -10px; right: -10px; bottom: -10px;
      border-radius: 50%;
      background: rgba(234, 88, 12, 0.35);
      animation: pulseRadar 2.2s infinite ease-out;
    }
    @keyframes pulseRadar {
      0% { transform: scale(0.5); opacity: 1; }
      100% { transform: scale(2.2); opacity: 0; }
    }
  </style>
</head>
<body>
  <div id="map"></div>
  <script>
    var __coords = [${lng}, ${lat}];
    var __animRaf = 0;
    window.setMe = function(la, ln){
      var from = __coords;
      var to = [ln, la];
      if (!window.__marker) { __coords = to; return; }
      var dLng = to[0] - from[0], dLat = to[1] - from[1];
      if (Math.abs(dLng) < 1e-6 && Math.abs(dLat) < 1e-6) return;
      if (__animRaf) { cancelAnimationFrame(__animRaf); __animRaf = 0; }
      // Quãng xa > ~500m thì nhảy thẳng, còn lại trượt mượt 450ms để chấm không giật
      if (Math.abs(dLng) > 0.005 || Math.abs(dLat) > 0.005) {
        __coords = to;
        window.__marker.setLngLat(to);
        return;
      }
      var start = performance.now(), dur = 450;
      function step(now) {
        var t = Math.min(1, (now - start) / dur);
        var cur = [from[0] + dLng * t, from[1] + dLat * t];
        __coords = cur;
        window.__marker.setLngLat(cur);
        if (t < 1) __animRaf = requestAnimationFrame(step);
        else __animRaf = 0;
      }
      __animRaf = requestAnimationFrame(step);
    };
    window.recenter = function(la, ln){
      if(window.__map) {
        window.__map.flyTo({ center: [ln, la], zoom: 16, duration: 600 });
      }
    };
  </script>
  <script src="https://cdn.jsdelivr.net/npm/@goongmaps/goong-js@1.0.9/dist/goong-js.js"></script>
  <script>
    if (typeof goongjs !== 'undefined') {
      goongjs.accessToken = '${GOONG_MAPTILES_KEY}';
      var map = new goongjs.Map({
        container: 'map',
        style: 'https://tiles.goong.io/assets/goong_map_web.json',
        center: __coords,
        zoom: 16
      });
      window.__map = map;

      // Phần tử gốc của Marker KHÔNG được mang class có 'position' (sẽ đè position:absolute của
      // .mapboxgl-marker -> marker trôi khỏi toạ độ, rơi ra ngoài khung bản đồ) -> bọc chấm vào thẻ con.
      var el = document.createElement('div');
      var pin = document.createElement('div');
      pin.className = 'staff-pin';
      el.appendChild(pin);
      window.__marker = new goongjs.Marker({ element: el, anchor: 'center' }).setLngLat(__coords).addTo(map);

      map.on('load', function(){
        setTimeout(function(){ map.resize(); }, 300);
      });
      window.addEventListener('resize', function(){ map.resize(); });
    }
  </script>
</body>
</html>`;
}

export default function GarageStaffHomeScreen() {
  const router = useRouter();
  const isFocused = useIsFocused();
  const isFocusedRef = useRef(isFocused);
  useEffect(() => {
    isFocusedRef.current = isFocused;
  }, [isFocused]);
  const insets = useSafeAreaInsets();
  const { user, updateUser } = useAuth();

  // WebRefs cho 2 chế độ bản đồ thật
  const jobWebRef = useRef<WebView>(null);
  const idleWebRef = useRef<WebView>(null);

  // ── 1. ACTIVE RESCUE JOB STATES ──
  const [job, setJob] = useState<RescueRequestDto | null>(null);
  const [loadingJob, setLoadingJob] = useState(true);
  const [advancing, setAdvancing] = useState(false);
  const [showDetail, setShowDetail] = useState(false);
  const [viewPhoto, setViewPhoto] = useState<string | null>(null);

  const jobRef = useRef<RescueRequestDto | null>(null);
  const staffPosRef = useRef<{ lat: number; lng: number } | null>(null);
  jobRef.current = job;

  // ── MÃ QR THANH TOÁN VIETQR / PAYOS PHÍA NHÂN VIÊN ĐƯA KHÁCH QUÉT ──
  const [staffPayOSData, setStaffPayOSData] = useState<PayOSPaymentLinkDto | null>(null);
  // Hình thức khách thanh toán do nhân viên chọn cho đơn đang làm
  const [payChoice, setPayChoice] = useState<{ jobId: number; method: 'CASH' | 'QR' } | null>(null);
  const [loadingStaffPayOS, setLoadingStaffPayOS] = useState(false);
  const [qrModalVisible, setQrModalVisible] = useState(false);
  const [staffCopiedField, setStaffCopiedField] = useState<string | null>(null);
  const [unreadNotifCount, setUnreadNotifCount] = useState<number>(0);
  // Chỉ để hiển thị: lần poll đơn gần nhất có lỗi mạng không, và giờ đồng bộ thành công cuối.
  const [pollFailed, setPollFailed] = useState(false);
  const [lastSyncAt, setLastSyncAt] = useState<Date | null>(null);

  const fetchUnreadNotifCount = useCallback(async () => {
    try {
      const count = await notificationApi.getUnreadCount();
      setUnreadNotifCount(count);
    } catch {
      // silent
    }
  }, []);

  const copyToClipboardStaff = async (text: string, field: string) => {
    try {
      await Clipboard.setStringAsync(text);
      setStaffCopiedField(field);
      setTimeout(() => setStaffCopiedField(null), 2000);
    } catch {}
  };

  // ── BOM ĐƠN MODAL & TIMER ──
  const [nowTs, setNowTs] = useState(() => Date.now());
  const [bomModalVisible, setBomModalVisible] = useState(false);
  const [bomReason, setBomReason] = useState('Không liên lạc được khách hàng / Khách không có mặt tại điểm hẹn');
  const [bomPhotoUri, setBomPhotoUri] = useState<string | null>(null);
  const [submittingBom, setSubmittingBom] = useState(false);
  const [uploadingBomPhoto, setUploadingBomPhoto] = useState(false);
  const [quoteWaitingModalVisible, setQuoteWaitingModalVisible] = useState(false);
  const [paymentWaitingModalVisible, setPaymentWaitingModalVisible] = useState(false);
  const [arrivedGarageModalVisible, setArrivedGarageModalVisible] = useState(false);
  const [handoverSuccessData, setHandoverSuccessData] = useState<{ jobId: number; repairItems: any[] } | null>(null);

  useEffect(() => {
    if (job?.status !== 'ARRIVED') return;
    const interval = setInterval(() => {
      setNowTs(Date.now());
    }, 1000);
    return () => clearInterval(interval);
  }, [job?.status]);

  const arrivedAtMs = useMemo(() => {
    if (!job?.arrivedAt) return null;
    const t = new Date(job.arrivedAt).getTime();
    return Number.isNaN(t) ? null : t;
  }, [job?.arrivedAt]);

  const elapsedSeconds = arrivedAtMs ? Math.max(0, Math.floor((nowTs - arrivedAtMs) / 1000)) : 0;
  const requiredSeconds = 10 * 60; // Tối thiểu 10 phút = 600s
  const remainingSeconds = Math.max(0, requiredSeconds - elapsedSeconds);
  const canReportBom = job?.status === 'ARRIVED' && remainingSeconds === 0;

  const handlePickBomPhoto = async () => {
    try {
      const { status } = await ImagePicker.requestCameraPermissionsAsync();
      if (status !== 'granted') {
        Alert.alert('Cần quyền máy ảnh', 'Vui lòng cấp quyền Camera để chụp ảnh hiện trường.');
        return;
      }
      const res = await ImagePicker.launchCameraAsync({
        allowsEditing: true,
        quality: 0.8,
      });
      if (!res.canceled && res.assets[0]?.uri) {
        setBomPhotoUri(res.assets[0].uri);
      }
    } catch {
      Alert.alert('Lỗi máy ảnh', 'Không thể khởi động camera. Vui lòng thử lại.');
    }
  };

  const handleSubmitBom = async () => {
    if (!job?.id) return;
    if (!bomReason.trim()) {
      Alert.alert('Thiếu thông tin', 'Nhập lý do khách không có mặt.');
      return;
    }
    try {
      setSubmittingBom(true);
      let uploadedUrl: string | undefined;
      if (bomPhotoUri) {
        setUploadingBomPhoto(true);
        uploadedUrl = await rescueApi.uploadPhoto(bomPhotoUri);
        setUploadingBomPhoto(false);
      }
      const pos = staffPosRef.current;
      await rescueApi.reportBom(job.id, {
        reason: bomReason.trim(),
        photoUrl: uploadedUrl,
        reporterLat: pos?.lat,
        reporterLng: pos?.lng,
      });
      setBomModalVisible(false);
      setJob(null);
      Alert.alert(
        'Đã gửi báo cáo',
        'Đơn đã kết thúc. Bạn và xe cứu hộ có thể nhận đơn mới. Yêu cầu bồi hoàn 30% tiền xăng đã gửi quản trị viên duyệt vào ví gara.'
      );
    } catch (err: any) {
      Alert.alert('Lỗi gửi báo cáo', err?.response?.data?.message || err?.message || 'Chưa gửi được báo cáo. Thử lại sau.');
    } finally {
      setSubmittingBom(false);
      setUploadingBomPhoto(false);
    }
  };

  const loadStaffPayOS = useCallback(async (targetId: number, autoOpenModal = false) => {
    try {
      setLoadingStaffPayOS(true);
      const res = await paymentApi.createPayOSLink(targetId);
      setStaffPayOSData(res);
      if (autoOpenModal) {
        setQrModalVisible(true);
      }
    } catch (err: any) {
      console.warn('Lỗi tải mã QR cho thợ:', err?.message || err);
      const msg = err?.response?.data?.message || err?.message || 'Không thể tạo mã QR PayOS. Vui lòng thử lại hoặc yêu cầu khách chọn tiền mặt.';
      Alert.alert('Không thể tạo mã QR', msg);
    } finally {
      setLoadingStaffPayOS(false);
    }
  }, []);

  // ── 2. DASHBOARD / IDLE STATES ──
  const [isOnline, setIsOnline] = useState(true);
  const [refreshingDashboard, setRefreshingDashboard] = useState(false);
  const [locatingGps, setLocatingGps] = useState(false);
  const [gpsPermissionDenied, setGpsPermissionDenied] = useState(false);

  // Vị trí GPS THẬT của thợ (KHÔNG dùng toạ độ mặc định hay toạ độ Gara)
  const [staffPos, setStaffPos] = useState<{ lat: number; lng: number } | null>(null);
  // Tọa độ khởi tạo WebView bản đồ lúc rảnh (chỉ chốt 1 lần để WebView KHÔNG reload lại HTML khi GPS cập nhật)
  const [idleMapOrigin, setIdleMapOrigin] = useState<{ lat: number; lng: number } | null>(null);
  const idleMapOriginRef = useRef<{ lat: number; lng: number } | null>(null);
  const lastStatePosRef = useRef<{ lat: number; lng: number } | null>(null);
  const lastInjectedPosRef = useRef<{ lat: number; lng: number } | null>(null);
  const lastGeocodeRef = useRef<{ lat: number; lng: number; at: number } | null>(null);
  const lastDbPushAtRef = useRef<number>(0);
  const [myCurrentAddress, setMyCurrentAddress] = useState<string>('Đang định vị vị trí hiện tại của bạn...');

  const [staffData, setStaffData] = useState<any>({
    fullName: user?.fullName || '',
    garageName: 'Gara Cứu Hộ',
    todayCompletedJobs: 0,
    todayEarnings: 0,
    walletBalance: 0,
    isOnline: true,
  });

  // Modal cảnh báo thiếu tiền trong ví đối soát tiền mặt
  const [walletShortageModal, setWalletShortageModal] = useState<{
    visible: boolean;
    message: string;
    requestId?: number;
  }>({ visible: false, message: '' });

  // Tải dữ liệu thợ từ backend (chỉ lấy thông tin cá nhân/hiệu suất, KHÔNG đè vị trí GPS thợ)
  const fetchDashboardData = useCallback(async () => {
    try {
      setRefreshingDashboard(true);
      const res: any = await axiosClient.get('/garages/staff/me');
      if (res?.data) {
        setStaffData((prev: any) => ({
          ...prev,
          ...res.data,
          fullName: res.data.fullName || user?.fullName || prev.fullName,
          garageName: res.data.garageName || prev.garageName,
        }));
        if (res.data.isOnline !== undefined) {
          setIsOnline(res.data.isOnline);
        }
      }
    } catch (e: any) {
      console.log('Error fetching staff dashboard data:', e.message);
      const status = e?.response?.status;
      // Khi nhân viên bị chủ Gara cho thôi việc -> backend trả 400/403 -> tự động đồng bộ lại vai trò Khách hàng và chuyển màn hình
      if (status === 400 || status === 403 || status === 404) {
        try {
          const syncRes: any = await axiosClient.post('/auth/sync-role');
          if (syncRes?.data?.user) {
            await updateUser(syncRes.data.user);
            if (syncRes.data.user.role !== 'GARAGE_STAFF') {
              router.replace('/customer' as any);
              return;
            }
          }
        } catch (syncErr: any) {
          console.log('Error syncing role after staff dismissal:', syncErr?.message);
        }
      }
    } finally {
      setRefreshingDashboard(false);
      void fetchUnreadNotifCount();
    }
  }, [user, updateUser, router, fetchUnreadNotifCount]);

  useEffect(() => {
    fetchDashboardData();
    fetchUnreadNotifCount();
  }, [fetchDashboardData, fetchUnreadNotifCount]);

  // Lắng nghe thông báo đẩy thời gian thực (chuyển ngay về Khách hàng nếu bị cho thôi việc)
  useEffect(() => {
    const notifSub = Notifications.addNotificationReceivedListener(async (notif) => {
      fetchUnreadNotifCount();
      const data = notif.request.content.data;
      const title = notif.request.content.title || '';
      const body = notif.request.content.body || '';
      const isDismissed =
        data?.type === 'STAFF_INVITATION' ||
        data?.refType === 'GARAGE_STAFF' ||
        title.toLowerCase().includes('thôi việc') ||
        body.toLowerCase().includes('thôi việc');

      if (isDismissed) {
        try {
          const syncRes: any = await axiosClient.post('/auth/sync-role');
          if (syncRes?.data?.user) {
            await updateUser(syncRes.data.user);
            if (syncRes.data.user.role !== 'GARAGE_STAFF') {
              router.replace('/customer' as any);
            }
          }
        } catch (e: any) {
          console.log('Error syncing role on dismissal notification:', e.message);
        }
      }
    });

    return () => {
      notifSub.remove();
    };
  }, [updateUser, router, fetchUnreadNotifCount]);

  // Polling tự động kiểm tra giao dịch PayOS phía nhân viên mỗi 2.5 giây khi đang ở trạng thái chờ chuyển khoản
  useEffect(() => {
    if (!job?.id) return;
    const isAwaiting = job.status === 'COMPLETED' || job.status === 'AWAITING_PAYMENT';
    if (!isAwaiting) return;
    if (!staffPayOSData) return;

    const timer = setInterval(async () => {
      try {
        let updated: RescueRequestDto | null = null;
        if (staffPayOSData?.orderCode) {
          try {
            const checkRes = await paymentApi.checkPayOSStatus(staffPayOSData.orderCode);
            if (checkRes && (checkRes.status === 'PAID' || checkRes.status === 'RATED')) {
              updated = checkRes;
            }
          } catch {}
        }
        if (!updated) {
          const fresh = await rescueApi.staffActive();
          if (!fresh || fresh.status === 'PAID' || fresh.status === 'RATED') {
            updated = fresh || ({ ...job, status: 'PAID' } as RescueRequestDto);
          }
        }

        if (updated && (updated.status === 'PAID' || updated.status === 'RATED' || !updated.id)) {
          clearInterval(timer);
          const currentId = job.id;
          setQrModalVisible(false);
          setStaffPayOSData(null);
          setJob(null);
          fetchDashboardData();
          if (isFocusedRef.current) {
            router.replace({
              pathname: '/garage-staff/order-detail',
              params: { id: String(currentId) },
            });
          }
        }
      } catch {}
    }, 2500);

    return () => clearInterval(timer);
  }, [job?.id, job?.status, job?.paymentMethod, staffPayOSData, fetchDashboardData, router]);

  // Bật/tắt trạng thái nhận ca
  const handleToggleOnline = async (value: boolean) => {
    setIsOnline(value);
    try {
      await axiosClient.put('/garages/staff/me/status', { isOnline: value });
    } catch (e: any) {
      console.log('Error updating online status:', e.message);
      Alert.alert('Thông báo', 'Không thể cập nhật trạng thái nhận đơn.');
    }
  };

  // ── 3. POLL ĐƠN ĐANG ĐƯỢC GÁN & TÌNH TRẠNG THỢ ──
  useEffect(() => {
    let alive = true;
    let timer: any;
    let idleTickCount = 0;
    const tick = async () => {
      try {
        const res = await rescueApi.staffActive();
        if (!alive) return;
        setPollFailed(false);
        setLastSyncAt(new Date());
        // Nếu đơn đã thanh toán xong (PAID / RATED)
        if (res && res.id && (res.status === 'PAID' || res.status === 'RATED')) {
          const finishedId = res.id;
          setJob(null);
          if (isFocusedRef.current) {
            router.replace({
              pathname: '/garage-staff/order-detail',
              params: { id: String(finishedId) },
            });
          }
          return;
        }
        if (!res || !res.id || res.status === 'CANCELLED') {
          setJob(null);
          // Khi rảnh rỗi (không có job cứu hộ), định kỳ kiểm tra lại hồ sơ & tình trạng thôi việc
          idleTickCount++;
          if (idleTickCount % 2 === 0) {
            void fetchDashboardData();
          }
        } else {
          setJob(res);
          // Đẩy ngay toạ độ GPS hiện tại của nhân viên lên DB khi phát hiện có đơn active
          if (staffPosRef.current && TRACKING_STATUSES.includes(res.status)) {
            rescueApi
              .updateLocation(res.id, staffPosRef.current.lat, staffPosRef.current.lng)
              .catch(() => {});
          }
        }
      } catch {
        /* giữ dữ liệu cũ */
        if (alive) setPollFailed(true);
      } finally {
        if (alive) {
          setLoadingJob(false);
          const isWaitingQuote = jobRef.current?.status === 'DIAGNOSED';
          const nextPollMs = isWaitingQuote ? 2500 : POLL_MS;
          timer = setTimeout(tick, nextPollMs);
        }
      }
    };
    tick();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [fetchDashboardData, router]);

  // ── 4. LẤY VÀ THEO DÕI VỊ TRÍ GPS THỰC TẾ (KHÔNG DÙNG MẶC ĐỊNH) ──
  const applyInitialOrUpdatedOrigin = useCallback((lat: number, lng: number) => {
    if (!idleMapOriginRef.current) {
      idleMapOriginRef.current = { lat, lng };
      setIdleMapOrigin({ lat, lng });
    }
    const prevState = lastStatePosRef.current;
    if (!prevState || distanceM(prevState, { lat, lng }) >= 10) {
      lastStatePosRef.current = { lat, lng };
      setStaffPos({ lat, lng });
    }
  }, []);

  const initGpsLocation = useCallback(async () => {
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== 'granted') {
        setGpsPermissionDenied(true);
        return;
      }
      setGpsPermissionDenied(false);

      // 1. Thử lấy vị trí cache đã biết gần nhất của OS (rất nhanh, 0ms)
      const lastKnown = await Location.getLastKnownPositionAsync();
      if (lastKnown?.coords) {
        const { latitude, longitude } = lastKnown.coords;
        staffPosRef.current = { lat: latitude, lng: longitude };
        applyInitialOrUpdatedOrigin(latitude, longitude);

        if (jobRef.current?.id && TRACKING_STATUSES.includes(jobRef.current.status)) {
          lastDbPushAtRef.current = Date.now();
          rescueApi.updateLocation(jobRef.current.id, latitude, longitude).catch(() => {});
        }

        lastGeocodeRef.current = { lat: latitude, lng: longitude, at: Date.now() };
        goongApi
          .reverseGeocode(latitude, longitude)
          .then((addr) => {
            if (addr) setMyCurrentAddress(addr);
          })
          .catch(() => {});
      }

      // 2. Lấy vị trí GPS chính xác cao thời gian thực từ phần cứng
      const current = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
      if (current?.coords) {
        const { latitude, longitude } = current.coords;
        staffPosRef.current = { lat: latitude, lng: longitude };
        lastInjectedPosRef.current = { lat: latitude, lng: longitude };
        applyInitialOrUpdatedOrigin(latitude, longitude);

        if (jobRef.current?.id && TRACKING_STATUSES.includes(jobRef.current.status)) {
          lastDbPushAtRef.current = Date.now();
          rescueApi.updateLocation(jobRef.current.id, latitude, longitude).catch(() => {});
        }

        idleWebRef.current?.injectJavaScript(`window.setMe && window.setMe(${latitude}, ${longitude}); true;`);
        idleWebRef.current?.injectJavaScript(`window.recenter && window.recenter(${latitude}, ${longitude}); true;`);

        lastGeocodeRef.current = { lat: latitude, lng: longitude, at: Date.now() };
        goongApi
          .reverseGeocode(latitude, longitude)
          .then((addr) => {
            if (addr) setMyCurrentAddress(addr);
          })
          .catch(() => {});
      }
    } catch (e: any) {
      console.log('Error getting initial GPS:', e.message);
    }
  }, [applyInitialOrUpdatedOrigin]);

  useEffect(() => {
    let sub: Location.LocationSubscription | null = null;
    let cancelled = false;

    (async () => {
      await initGpsLocation();

      // Theo dõi di chuyển thời gian thực với ngưỡng giãn cách hợp lý (tránh spam re-render & giật bản đồ)
      try {
        sub = await Location.watchPositionAsync(
          { accuracy: Location.Accuracy.High, timeInterval: 1500, distanceInterval: 3 },
          (pos) => {
            if (cancelled) return;
            const { latitude, longitude } = pos.coords;
            const nextPos = { lat: latitude, lng: longitude };
            staffPosRef.current = nextPos;

            // Chỉ re-render state khi dịch chuyển >= 10m (hoặc lần đầu) để không làm giật cả màn hình
            applyInitialOrUpdatedOrigin(latitude, longitude);

            // Chỉ đẩy marker vào WebView khi lệch >= 2m để tránh rung chấm khi đứng yên
            const prevInjected = lastInjectedPosRef.current;
            const movedEnoughForPin = !prevInjected || distanceM(prevInjected, nextPos) >= 2;
            const activeJob = jobRef.current;
            const isNavigatingNow = activeJob && (activeJob.status === 'EN_ROUTE' || activeJob.status === 'TOWING');

            if (movedEnoughForPin) {
              lastInjectedPosRef.current = nextPos;
              if (!isNavigatingNow) {
                jobWebRef.current?.injectJavaScript(`window.setMe && window.setMe(${latitude}, ${longitude}); true;`);
              }
              idleWebRef.current?.injectJavaScript(`window.setMe && window.setMe(${latitude}, ${longitude}); true;`);
            }

            // Đẩy vị trí GPS lên Database tối đa 1 lần mỗi 2.5 giây (khi không dẫn đường; lúc dẫn đường hook nav tự đẩy)
            const now = Date.now();
            if (!isNavigatingNow && activeJob?.id && TRACKING_STATUSES.includes(activeJob.status) && now - lastDbPushAtRef.current >= 2500) {
              lastDbPushAtRef.current = now;
              rescueApi.updateLocation(activeJob.id, latitude, longitude).catch(() => {});
            }

            // Chỉ giải mã tên đường lại khi đã di chuyển >= 30m và cách lần trước >= 15 giây
            const lastGeo = lastGeocodeRef.current;
            if (!lastGeo || (now - lastGeo.at >= 15000 && distanceM(lastGeo, nextPos) >= 30)) {
              lastGeocodeRef.current = { lat: latitude, lng: longitude, at: now };
              goongApi
                .reverseGeocode(latitude, longitude)
                .then((addr) => {
                  if (addr && !cancelled) setMyCurrentAddress(addr);
                })
                .catch(() => {});
            }
          }
        );
      } catch {}
    })();

    return () => {
      cancelled = true;
      sub?.remove();
    };
  }, [initGpsLocation, applyInitialOrUpdatedOrigin]);

  // ── 4.1. ĐỒNG BỘ ĐỊNH KỲ VỊ TRÍ GPS THỰC TẾ CỦA NHÂN VIÊN LÊN DATABASE KHI CÓ ĐƠN ACTIVE ──
  const syncingLocationRef = useRef(false);
  useEffect(() => {
    if (!job?.id || !TRACKING_STATUSES.includes(job.status)) return;
    let alive = true;

    const pushCurrentGpsToDb = async () => {
      if (!alive || syncingLocationRef.current) return;
      const pos = staffPosRef.current;
      if (!pos) return;
      const now = Date.now();
      if (now - lastDbPushAtRef.current < 2000) return;
      syncingLocationRef.current = true;
      lastDbPushAtRef.current = now;
      try {
        await rescueApi.updateLocation(job.id, pos.lat, pos.lng);
      } catch {
        /* ignore transient network errors */
      } finally {
        syncingLocationRef.current = false;
      }
    };

    // Đẩy ngay khi nhận đơn / đổi trạng thái đơn
    void pushCurrentGpsToDb();

    // Heartbeat mỗi 3 giây (đủ real-time cho khách theo dõi mà không nghẽn mạng / lag UI)
    const timer = setInterval(pushCurrentGpsToDb, 3000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [job?.id, job?.status]);

  // Định vị lại vị trí hiện tại của tôi trên bản đồ
  const handleLocateMe = async () => {
    try {
      setLocatingGps(true);
      const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
      const { latitude, longitude } = pos.coords;
      staffPosRef.current = { lat: latitude, lng: longitude };
      lastInjectedPosRef.current = { lat: latitude, lng: longitude };
      applyInitialOrUpdatedOrigin(latitude, longitude);

      idleWebRef.current?.injectJavaScript(`window.setMe && window.setMe(${latitude}, ${longitude}); true;`);
      idleWebRef.current?.injectJavaScript(`window.recenter && window.recenter(${latitude}, ${longitude}); true;`);
      const isNavigating = jobRef.current && (jobRef.current.status === 'EN_ROUTE' || jobRef.current.status === 'TOWING');
      if (!isNavigating) {
        jobWebRef.current?.injectJavaScript(`window.setMe && window.setMe(${latitude}, ${longitude}); true;`);
      }

      if (jobRef.current?.id && TRACKING_STATUSES.includes(jobRef.current.status)) {
        rescueApi.updateLocation(jobRef.current.id, latitude, longitude).catch(() => {});
      }

      const addr = await goongApi.reverseGeocode(latitude, longitude);
      if (addr) {
        setMyCurrentAddress(addr);
      }
    } catch {
      Alert.alert('Định vị', 'Không thể xác định vị trí GPS hiện tại.');
    } finally {
      setLocatingGps(false);
    }
  };

  // Cấp quyền GPS hoặc mở cài đặt nếu đã bị chặn
  const handleRequestGpsPermission = async () => {
    try {
      const check = await Location.getForegroundPermissionsAsync();
      if (!check.canAskAgain && check.status !== 'granted') {
        Alert.alert(
          'Mở Cài đặt quyền vị trí',
          'Ứng dụng cần quyền vị trí để định vị và hiển thị bản đồ. Vui lòng mở Cài đặt thiết bị -> Quyền ứng dụng -> Cho phép quyền "Vị trí".',
          [
            { text: 'Để sau', style: 'cancel' },
            { text: 'Mở Cài đặt', onPress: () => Linking.openSettings() },
          ]
        );
        return;
      }

      const req = await Location.requestForegroundPermissionsAsync();
      if (req.status === 'granted') {
        setGpsPermissionDenied(false);
        await initGpsLocation();
      } else {
        setGpsPermissionDenied(true);
        Linking.openSettings();
      }
    } catch {
      Linking.openSettings();
    }
  };

  // ── 5. HTML CHO BẢN ĐỒ THẬT ──
  const pickupLat = job?.pickupLat;
  const pickupLng = job?.pickupLng;

  // Bản đồ khi có đơn cứu hộ (memo luôn object source để WebView không bị re-evaluate khi state khác đổi)
  const jobMapSource = useMemo(() => {
    if (pickupLat == null || pickupLng == null) return null;
    return { html: buildNavMapHtml(pickupLat, pickupLng), baseUrl: 'https://cdn.jsdelivr.net/' };
  }, [pickupLat, pickupLng]);

  const target = useRescueTarget(job);
  const markerLat = target.marker?.lat;
  const markerLng = target.marker?.lng;
  useEffect(() => {
    if (markerLat != null && markerLng != null) {
      jobWebRef.current?.injectJavaScript(`window.setDestination && window.setDestination(${markerLat}, ${markerLng}); true;`);
    }
  }, [markerLat, markerLng]);

  // Vị trí khách đang chia sẻ. Ghim điểm đón vẫn giữ nguyên để thấy cả nơi báo hỏng xe.
  const customerLat = job?.customerLat;
  const customerLng = job?.customerLng;
  const customerSharing = customerLat != null && customerLng != null;
  const customerAgeSec = job?.customerLocationAgeSec ?? 0;
  const customerStale = customerAgeSec > CUSTOMER_LOCATION_STALE_SEC;
  const personJs = setPersonJs(customerSharing ? { lat: customerLat, lng: customerLng, stale: customerStale } : null);
  useEffect(() => {
    jobWebRef.current?.injectJavaScript(personJs);
  }, [personJs]);

  // Bản đồ thật khi rảnh: CHỈ TẠO HTML 1 LẦN theo tọa độ GPS đầu tiên; mọi cập nhật sau chỉ đẩy qua window.setMe() để không reload WebView
  const idleMapSource = useMemo(() => {
    if (!idleMapOrigin) return null;
    return { html: buildIdleRealMapHtml(idleMapOrigin.lat, idleMapOrigin.lng), baseUrl: 'https://cdn.jsdelivr.net/' };
  }, [idleMapOrigin]);

  // ── 6. LỘ TRÌNH VÀ DẪN ĐƯỜNG TỚI KHÁCH, HOẶC VỀ GARAGE KHI KÉO XE ──
  const navigating = job?.status === 'EN_ROUTE' || target.towing;
  const navDestination = target.routeTo;
  const nav = useRescueNavigation({
    webRef: jobWebRef,
    requestId: job?.id ?? null,
    destination: navDestination,
    origin: staffPos ?? target.startFrom,
    vehicle: job?.vehicleType === 'MOTORBIKE' ? 'bike' : 'car',
    navigating,
  });
  const routeInfo = nav.routeInfo;

  const onJobMapLoadEnd = () => {
    let js = '';
    if (markerLat != null) js += `window.setDestination && window.setDestination(${markerLat}, ${markerLng});`;
    if (staffPosRef.current) js += `window.setMe && window.setMe(${staffPosRef.current.lat}, ${staffPosRef.current.lng});`;
    if (js) jobWebRef.current?.injectJavaScript(js + ' true;');
    jobWebRef.current?.injectJavaScript(personJs);
    nav.onMapLoadEnd();
  };

  const onIdleMapLoadEnd = () => {
    if (staffPosRef.current) {
      const { lat, lng } = staffPosRef.current;
      let js = `window.setMe && window.setMe(${lat}, ${lng});`;
      js += `window.recenter && window.recenter(${lat}, ${lng});`;
      idleWebRef.current?.injectJavaScript(js + ' true;');
    }
  };

  // ── 7. GỌI / NHẮN TIN KHÁCH HÀNG ──
  const callCustomer = () => job?.customer?.phone && Linking.openURL(`tel:${job.customer.phone}`);
  // Gọi miễn phí qua Internet trong app — không lộ số điện thoại, không tốn cước.
  const freeCallCustomer = () => {
    if (!job?.id) return;
    callManager.startCall({
      rescueRequestId: job.id,
      peer: 'CUSTOMER',
      peerName: job.customer?.name ?? 'Khách hàng',
    });
  };
  const openChat = () => {
    if (!job?.id) return;
    router.push({
      pathname: '/chat',
      params: {
        requestId: String(job.id),
        peer: 'CUSTOMER',
        peerName: job.customer?.name || 'Khách hàng',
        peerPhone: job.customer?.phone || '',
        peerRole: 'Khách cần cứu hộ',
      },
    } as any);
  };

  // ── 8. TIẾN TRÌNH TRẠNG THÁI ĐƠN ──
  const advance = useCallback(async () => {
    const j = jobRef.current;
    if (!j) return;
    const step = NEXT[j.status];
    if (!step) return;
    try {
      setAdvancing(true);
      if (staffPosRef.current && TRACKING_STATUSES.includes(step.to)) {
        rescueApi.updateLocation(j.id, staffPosRef.current.lat, staffPosRef.current.lng).catch(() => {});
      }
      const updated = await rescueApi.advance(j.id, step.to);
      if (staffPosRef.current && TRACKING_STATUSES.includes(step.to)) {
        rescueApi.updateLocation(j.id, staffPosRef.current.lat, staffPosRef.current.lng).catch(() => {});
      }
      if (updated && updated.status === 'COMPLETED' && updated.paymentMethod === 'CASH') {
        setJob(updated);
      } else if (updated && (updated.status === 'COMPLETED' || updated.status === 'PAID')) {
        const finishedId = j.id;
        setJob(null);
        fetchDashboardData();
        router.replace({
          pathname: '/garage-staff/order-detail',
          params: { id: String(finishedId) },
        });
      } else if (updated && updated.id) {
        setJob(updated);
      } else {
        const fresh = await rescueApi.staffActive();
        if (fresh && fresh.id) setJob(fresh);
        else setJob(null);
      }
    } catch (e: any) {
      Alert.alert('Không cập nhật được', e?.response?.data?.message || e?.message || 'Vui lòng thử lại.');
    } finally {
      setAdvancing(false);
    }
  }, [fetchDashboardData]);

  const confirmCash = useCallback(async () => {
    const j = jobRef.current;
    if (!j) return;
    try {
      setAdvancing(true);
      const updated = await rescueApi.confirmCash(j.id);
      if (updated?.paymentMethod === 'BANK_TRANSFER') {
        // Backend phát hiện khách đã chuyển khoản qua QR (webhook payOS chưa kịp về) -> không thu tiền mặt
        Alert.alert(
          'Khách đã chuyển khoản',
          'Khách đã thanh toán thành công qua mã QR. Đơn đã hoàn tất — KHÔNG thu thêm tiền mặt của khách.'
        );
      }
      const finishedId = j.id;
      setJob(null);
      fetchDashboardData();
      router.replace({
        pathname: '/garage-staff/order-detail',
        params: { id: String(finishedId) },
      });
    } catch (e: any) {
      const msg = e?.response?.data?.message || e?.message || 'Vui lòng thử lại.';
      Alert.alert('Không xác nhận được', msg);
    } finally {
      setAdvancing(false);
    }
  }, [fetchDashboardData, router]);

  const formatCurrency = (amount?: number) => {
    if (amount === undefined || amount === null) return '0đ';
    return amount.toLocaleString('vi-VN') + 'đ';
  };

  const renderWalletShortageModal = () => null;

  // Nút làm mới / "Thử lại": gọi đúng API đơn đang làm như trước (staffActive), chỉ thêm cập nhật trạng thái hiển thị.
  const refreshJob = () => {
    rescueApi
      .staffActive()
      .then((res) => {
        setJob(res && res.id ? res : null);
        setPollFailed(false);
        setLastSyncAt(new Date());
      })
      .catch(() => setPollFailed(true));
  };

  // ══════════════════════════════════════════════════════════════════════════
  // GIAO DIỆN 1: KHI CÓ ĐƠN CỨU HỘ ĐƯỢC GÁN (BẢN ĐỒ THẬT DẪN ĐƯỜNG)
  // Bản đồ chiếm nền, JobSheet ở đáy: dải chặng → trạng thái (câu trả lời của màn) → khách → khối theo trạng thái;
  // hành động chính dính ở footer của sheet (design-system §12, DS-STF-02/04).
  // ══════════════════════════════════════════════════════════════════════════
  if (job && job.id) {
    const step = NEXT[job.status];
    const arrived = job.status === 'ARRIVED';
    const photos = Array.isArray(job.customerPhotos)
      ? job.customerPhotos
      : (job.photos || []).filter((p) => !(job.diagnosisPhotos || []).includes(p));
    const feeText = formatVnd(resolveRescueFee(job));
    const chosenPay: 'CASH' | 'QR' | null =
      payChoice?.jobId === job.id ? payChoice.method : staffPayOSData ? 'QR' : null;
    const hasPaidDeposit = Boolean(
      job?.depositRequired &&
        (job?.depositStatus === 'PAID' || job?.depositStatus === 'TRANSFERRED_TO_GARAGE')
    );
    const depositDeduction = hasPaidDeposit ? (job?.depositAmount || 50000) : 0;
    const isTowJob = job?.quoteType === 'TOW' || job?.isTowing === true || ((job?.towingFee ?? 0) > 0 && !!job?.towingReason);
    const awaitingPayment = job.status === 'COMPLETED' || job.status === 'AWAITING_PAYMENT';
    const customerDeclined =
      !job.cashConfirmedByCustomer &&
      (job.quoteStatus === 'DECLINED' || (!job.repairFee && !job.serviceFee && job.status === 'AWAITING_PAYMENT'));
    const statusInfo = rescueStatusShort(job.status) ?? { label: STATUS_TEXT[job.status] || 'Đang xử lý', tone: 'neutral' as const };

    const handleArrivedGarage = () => {
      if (!job?.id) return;
      setArrivedGarageModalVisible(true);
    };

    const confirmArrivedGarage = async () => {
      if (!job?.id) return;
      const handedOverJobId = job.id;
      const fallbackItems = job.repairItems || [];
      try {
        setAdvancing(true);
        setArrivedGarageModalVisible(false);
        const updated = await rescueApi.advance(handedOverJobId, 'TOW_TO_GARAGE');
        // Nhân viên và xe cứu hộ đã được giải phóng về FREE -> trả Home về trạng thái sẵn sàng nhận cuốc mới
        setJob(null);
        setHandoverSuccessData({
          jobId: handedOverJobId,
          repairItems: updated.repairItems || fallbackItems,
        });
      } catch (err: any) {
        const msg = err?.response?.data?.message || err?.message || 'Không thể cập nhật trạng thái';
        Alert.alert('Lỗi cập nhật', msg);
      } finally {
        setAdvancing(false);
      }
    };

    // Kiểm tra lại phản hồi báo giá (giữ nguyên điều kiện mở hộp "khách chưa duyệt").
    const checkQuoteResponse = () => {
      rescueApi.staffActive().then(res => {
        if (res && res.id) {
          setJob(res);
          if (
            res.quoteStatus !== 'DECLINED' &&
            res.status !== 'AWAITING_PAYMENT' &&
            res.quoteStatus !== 'APPROVED' &&
            res.quoteStatus !== 'ACCEPTED' &&
            res.status !== 'REPAIRING_ONSITE' &&
            res.status !== 'TOWING' &&
            res.status !== 'TOW_TO_GARAGE'
          ) {
            setQuoteWaitingModalVisible(true);
          }
        } else {
          setJob(null);
        }
      }).catch(() => {});
    };

    const openRepairProgress = () =>
      router.push({
        pathname: '/garage-staff/repair-progress',
        params: {
          id: String(job.id),
          selectedServices: JSON.stringify(job.repairItems || []),
        },
      });

    const choosePay = (key: 'CASH' | 'QR') => {
      if (chosenPay === key) return;
      setPayChoice({ jobId: job.id, method: key });
      if (key === 'QR' && !staffPayOSData && !loadingStaffPayOS) loadStaffPayOS(job.id, true);
    };

    const qrUri = (size: number) =>
      staffPayOSData
        ? staffPayOSData.bin && staffPayOSData.accountNumber
          ? `https://img.vietqr.io/image/${staffPayOSData.bin}-${staffPayOSData.accountNumber}-compact2.png?amount=${staffPayOSData.amount}&addInfo=${encodeURIComponent(staffPayOSData.description)}&accountName=${encodeURIComponent(staffPayOSData.accountName || '')}`
          : `https://api.qrserver.com/v1/create-qr-code/?size=${size}x${size}&data=${encodeURIComponent(staffPayOSData.checkoutUrl)}`
        : undefined;

    const routeFigure = routeInfo
      ? {
          value: String(routeInfo.durationMin ?? 0),
          unit: 'phút',
          caption: `còn ${Number(routeInfo.distanceKm || 0).toFixed(1)} km`,
        }
      : undefined;

    // ── Trạng thái: tiêu đề + con số chính của từng bước ──
    let hero: { title: string; body?: string; figure?: { value: string; unit?: string; caption?: string } };
    if (job.status === 'PAID' || job.status === 'RATED') {
      hero = { title: 'Đã thanh toán', figure: { value: feeText } };
    } else if (awaitingPayment) {
      hero = {
        title:
          job.cashConfirmedByCustomer || chosenPay === 'CASH'
            ? 'Thu tiền mặt'
            : chosenPay === 'QR' || job.paymentMethod === 'BANK_TRANSFER'
            ? 'Khách chuyển khoản'
            : 'Chờ khách thanh toán',
        figure: { value: feeText },
        body: hasPaidDeposit ? `Đã trừ ${formatVnd(depositDeduction)} tiền cọc.` : undefined,
      };
    } else if (job.status === 'DIAGNOSED') {
      hero = {
        title: 'Đã gửi báo giá',
        figure: { value: feeText },
        body: 'Đang chờ khách duyệt. Đồng hồ sửa chỉ chạy khi khách đồng ý.',
      };
    } else if (job.status === 'TOW_TO_GARAGE') {
      hero = { title: 'Xe đang sửa tại gara', figure: { value: feeText }, body: 'Thêm hạng mục phát sinh và báo hoàn thành trong bảng tiến độ.' };
    } else if (job.status === 'TOWING') {
      hero = {
        title: 'Đang kéo xe về gara',
        figure: routeFigure,
        body: job.towingReason ? `Lý do kéo: ${job.towingReason}` : 'Khách đã đồng ý kéo xe.',
      };
    } else if (job.status === 'REPAIRING_ONSITE') {
      hero = { title: 'Khách đã duyệt báo giá', figure: { value: feeText }, body: 'Mở tiến độ để bắt đầu sửa. Đồng hồ tính giờ chạy từ lúc này.' };
    } else if (arrived) {
      hero = {
        title: 'Bạn đã đến chỗ khách',
        body: `Đã chờ ${Math.floor(elapsedSeconds / 60)}:${(elapsedSeconds % 60).toString().padStart(2, '0')}. Kiểm tra xe rồi lập báo giá.`,
      };
    } else if (job.status === 'EN_ROUTE') {
      hero = { title: 'Đang tới chỗ khách', figure: routeFigure, body: routeFigure ? undefined : 'Đang tính lộ trình…' };
    } else {
      hero = { title: 'Chuẩn bị xuất phát', figure: routeFigure, body: 'Trượt bên dưới khi bắt đầu lên đường.' };
    }

    // ── Hành động chính ở footer của sheet: mỗi trạng thái đúng một việc ──
    let footer: React.ReactNode = null;
    if ((job.status === 'ACCEPTED' || job.status === 'ASSIGNED' || job.status === 'EN_ROUTE') && step) {
      footer = <SlideToConfirm label={step.label} tone={step.tone} onConfirm={advance} busy={advancing} />;
    } else if (arrived) {
      footer = (
        <>
          <Button
            label="Lập báo giá & gửi khách"
            icon={Wrench}
            onPress={() => router.push({
              pathname: '/garage-staff/create-quote',
              params: { id: String(job.id) },
            })}
          />
          {/* Báo vắng mặt chỉ mở sau 10 phút chờ; lý do khoá nằm ngay trên nhãn (DS-CMP-02, DS-STF-03) */}
          <Button
            label={
              remainingSeconds > 0
                ? `Báo khách không có mặt (sau ${Math.floor(remainingSeconds / 60)}:${(remainingSeconds % 60).toString().padStart(2, '0')})`
                : 'Báo khách không có mặt'
            }
            icon={AlertTriangle}
            variant="dangerGhost"
            size="md"
            disabled={remainingSeconds > 0}
            onPress={() => setBomModalVisible(true)}
          />
        </>
      );
    } else if (job.status === 'DIAGNOSED') {
      footer = (
        <Button label="Kiểm tra phản hồi của khách" icon={RefreshCw} variant="secondary" onPress={checkQuoteResponse} />
      );
    } else if (isTowJob && job.status === 'TOW_TO_GARAGE') {
      footer = <Button label="Mở tiến độ sửa" icon={Wrench} onPress={openRepairProgress} />;
    } else if (isTowJob && job.status === 'TOWING') {
      footer = <Button label="Xe đã tới gara" icon={Truck} onPress={handleArrivedGarage} busy={advancing} />;
    } else if (job.status === 'REPAIRING_ONSITE') {
      footer = <Button label="Bắt đầu sửa xe" icon={Wrench} onPress={openRepairProgress} />;
    } else if (awaitingPayment && chosenPay === 'CASH') {
      footer = <SlideToConfirm label={`Trượt khi đã nhận ${feeText}`} tone="positive" onConfirm={confirmCash} busy={advancing} />;
    } else if (awaitingPayment && chosenPay === 'QR' && staffPayOSData) {
      footer = (
        <Button label="Phóng to mã QR cho khách" icon={QrCode} variant="secondary" onPress={() => setQrModalVisible(true)} />
      );
    } else if (job.status === 'PAID') {
      footer = (
        <Button
          label="Xem chi tiết đơn"
          onPress={() => {
            const finishedId = job.id;
            setJob(null);
            fetchDashboardData();
            router.replace({
              pathname: '/garage-staff/order-detail',
              params: { id: String(finishedId) },
            });
          }}
        />
      );
    }

    return (
      <View style={styles.root}>
        <StatusBar barStyle="dark-content" />

        {/* Bản đồ Goong thật dẫn đường */}
        <View style={styles.mapRegion}>
          {jobMapSource ? (
            <RNWebView
              ref={jobWebRef}
              originWhitelist={['*']}
              source={jobMapSource}
              style={styles.map}
              javaScriptEnabled
              domStorageEnabled
              startInLoadingState
              mixedContentMode="always"
              setSupportMultipleWindows={false}
              onLoadEnd={onJobMapLoadEnd}
              onMessage={nav.onMapMessage}
              androidLayerType={Platform.OS === 'android' ? 'hardware' : undefined}
            />
          ) : (
            <View style={[styles.map, styles.mapPlaceholder]}>
              <ActivityIndicator color={C.muted} />
            </View>
          )}

          {/* Trạng thái đơn (một lần) + làm mới */}
          <View style={[styles.floatHeader, { top: insets.top + S.sm }]} pointerEvents="box-none">
            <View style={styles.floatPill}>
              <StatusPill tone={statusInfo.tone} label={statusInfo.label} />
            </View>
            <Pressable
              style={({ pressed }) => [styles.floatBtn, pressed && styles.floatBtnPressed]}
              onPress={refreshJob}
              accessibilityRole="button"
              accessibilityLabel="Tải lại đơn"
            >
              <RefreshCw size={20} color={C.ink} strokeWidth={2.2} />
            </Pressable>
          </View>

          {customerSharing && (
            <View style={[styles.mapChip, { top: insets.top + S.sm + HIT.min + S.sm }]} pointerEvents="none">
              <PersonStanding size={18} color={customerStale ? C.muted : C.positive} strokeWidth={2.2} />
              <Txt variant="label" tone={customerStale ? 'muted' : 'ink'}>
                {customerStale ? `Vị trí khách cập nhật ${formatAge(customerAgeSec)} trước` : 'Khách đang chia sẻ vị trí'}
              </Txt>
            </View>
          )}

          {/* Đã kéo bản đồ ra chỗ khác: nút quay lại bám theo xe */}
          {navigating && !nav.following && (
            <Pressable
              style={({ pressed }) => [styles.recenterBtn, pressed && styles.floatBtnPressed]}
              onPress={nav.recenter}
              accessibilityRole="button"
            >
              <Navigation size={18} color={C.info} strokeWidth={2.4} />
              <Txt variant="label">Về vị trí xe</Txt>
            </Pressable>
          )}
        </View>

        {/* Sheet đáy (nằm ngay trên Tab Bar) */}
        <JobSheet footer={footer}>
          {pollFailed ? <StaleBanner lastUpdatedAt={lastSyncAt} onRetry={refreshJob} /> : null}

          <TripProgress status={job.status} towing={isTowJob} />

          <StatusHero
            tone={statusInfo.tone}
            title={hero.title}
            body={hero.body}
            figure={hero.figure}
            aside={
              <Button
                label="Chi tiết"
                variant="ghost"
                size="md"
                fullWidth={false}
                iconRight={ChevronUp}
                onPress={() => setShowDetail(true)}
              />
            }
          />

          {job.status === 'DIAGNOSED' ? (
            <View style={styles.inlineRow} accessibilityLiveRegion="polite">
              <ActivityIndicator size="small" color={C.warning} />
              <Txt variant="meta" tone="muted" style={styles.flex}>
                Tự cập nhật khi khách trả lời.
              </Txt>
            </View>
          ) : null}

          <PeerCard
            role="Khách hàng"
            avatarUrl={job.customer?.avatarUrl}
            name={job.customer?.name || (job.customer?.phone ? `Khách (${job.customer.phone})` : (job.code ? `Khách hàng #${job.code}` : 'Khách hàng'))}
            lines={[[VEHICLE_LABEL[job.vehicleType] || job.vehicleType, job.customer?.phone].filter(Boolean).join(' · ')]}
            actions={
              <ContactActions
                onMessage={openChat}
                onFreeCall={freeCallCustomer}
                freeCallDisabled={!canFreeCall(job.status)}
                onCall={callCustomer}
                phone={job.customer?.phone}
              />
            }
          />

          {/* Thu tiền: tiền mặt -> trượt xác nhận ở footer; chuyển khoản -> QR cho khách quét,
              ứng dụng tự chuyển sang màn hoàn tất khi payOS báo đã nhận tiền. */}
          {awaitingPayment && (
            <View style={styles.block}>
              {hasPaidDeposit && (
                <Notice tone="positive" icon={ShieldCheck} title={`Khách đã đặt cọc ${formatVnd(depositDeduction)}`}>
                  Số tiền cần thu đã trừ tiền cọc. Tiền cọc về ví tiền mặt của gara khi xong đơn.
                </Notice>
              )}
              {customerDeclined && (
                <Notice tone="negative" icon={AlertTriangle} title="Khách từ chối sửa chữa">
                  {`Chỉ thu phí di chuyển & kiểm tra: ${feeText}.`}
                </Notice>
              )}

              <SegmentedControl<'CASH' | 'QR'>
                options={[
                  { key: 'CASH', label: 'Tiền mặt' },
                  { key: 'QR', label: 'Chuyển khoản (QR)' },
                ]}
                value={(chosenPay ?? '') as 'CASH' | 'QR'}
                onChange={choosePay}
              />

              {chosenPay === null ? (
                <Txt variant="meta" tone="muted">
                  Chọn cách khách thanh toán.
                </Txt>
              ) : chosenPay === 'CASH' ? (
                <Txt variant="meta" tone="muted">
                  Nhận đủ tiền mặt từ khách rồi trượt xác nhận bên dưới.
                </Txt>
              ) : staffPayOSData || loadingStaffPayOS ? (
                <View style={styles.qrCard}>
                  {loadingStaffPayOS ? (
                    <View style={styles.qrLoading}>
                      <ActivityIndicator color={C.info} />
                      <Txt variant="meta" tone="muted">
                        Đang tạo mã QR…
                      </Txt>
                    </View>
                  ) : staffPayOSData ? (
                    <>
                      <Pressable
                        onPress={() => setQrModalVisible(true)}
                        style={styles.qrImageWrap}
                        accessibilityRole="imagebutton"
                        accessibilityLabel="Mã QR thanh toán, chạm để phóng to"
                      >
                        <Image source={{ uri: qrUri(220) }} style={styles.qrImage} resizeMode="contain" />
                      </Pressable>
                      <View>
                        {staffPayOSData.accountName ? (
                          <KeyValueRow label="Chủ tài khoản" value={staffPayOSData.accountName} />
                        ) : null}
                        {staffPayOSData.accountNumber ? (
                          <CopyRow
                            label="Số tài khoản"
                            value={staffPayOSData.accountNumber}
                            copied={staffCopiedField === 'acc'}
                            onCopy={() => copyToClipboardStaff(staffPayOSData.accountNumber!, 'acc')}
                          />
                        ) : null}
                        <CopyRow
                          label="Nội dung"
                          value={staffPayOSData.description}
                          copied={staffCopiedField === 'desc'}
                          onCopy={() => copyToClipboardStaff(staffPayOSData.description, 'desc')}
                        />
                      </View>
                    </>
                  ) : null}
                  <View style={styles.inlineRow} accessibilityLiveRegion="polite">
                    <ActivityIndicator size="small" color={C.positive} />
                    <Txt variant="meta" tone="muted" style={styles.flex}>
                      Khách chuyển xong, ứng dụng tự hoàn tất đơn.
                    </Txt>
                  </View>
                </View>
              ) : (
                <Button
                  label={loadingStaffPayOS ? 'Đang tạo mã QR…' : 'Mở mã QR cho khách quét'}
                  icon={QrCode}
                  variant="secondary"
                  busy={loadingStaffPayOS}
                  onPress={() => {
                    if (staffPayOSData) {
                      setQrModalVisible(true);
                    } else if (job?.id) {
                      loadStaffPayOS(job.id, true);
                    }
                  }}
                />
              )}
            </View>
          )}
        </JobSheet>

        {/* Chi tiết đơn */}
        <Modal visible={showDetail} transparent animationType="slide" onRequestClose={() => setShowDetail(false)}>
          <View style={styles.sheetOverlay}>
            <Pressable style={styles.sheetBackdrop} onPress={() => setShowDetail(false)} accessibilityLabel="Đóng chi tiết" />
            <View style={[styles.detailSheet, { paddingBottom: insets.bottom + S.lg }]}>
              <View style={styles.detailHeader}>
                <Txt variant="title" style={styles.flex} accessibilityRole="header">
                  Đơn {job.code ? `#${job.code}` : ''}
                </Txt>
                <IconButton icon={X} label="Đóng" onPress={() => setShowDetail(false)} />
              </View>
              <ScrollView contentContainerStyle={styles.detailBody} showsVerticalScrollIndicator={false}>
                {!!(job.pickupAddress || job.locationNote) && (
                  <View style={styles.inlineRowTop}>
                    <MapPin size={18} color={C.muted} strokeWidth={2.2} />
                    <Txt variant="body" style={styles.flex}>
                      {job.pickupAddress || job.locationNote}
                    </Txt>
                  </View>
                )}
                {!!job.symptom && (
                  <View style={styles.inlineRowTop}>
                    <AlertTriangle size={18} color={C.muted} strokeWidth={2.2} />
                    <Txt variant="body" style={styles.flex}>
                      {job.symptom}
                    </Txt>
                  </View>
                )}
                {photos.length > 0 && (
                  <View style={styles.block}>
                    <SectionHeader title="Ảnh khách gửi" aside={`${photos.length} ảnh`} />
                    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.photoRow}>
                      {photos.map((uri, i) => (
                        <Pressable
                          key={`${uri}-${i}`}
                          onPress={() => setViewPhoto(resolveFileUrl(uri) || null)}
                          accessibilityRole="imagebutton"
                          accessibilityLabel={`Ảnh khách gửi ${i + 1}`}
                        >
                          <Image source={{ uri: resolveFileUrl(uri) }} style={styles.thumb} />
                        </Pressable>
                      ))}
                    </ScrollView>
                  </View>
                )}
                <View>
                  <KeyValueRow label={hasPaidDeposit ? 'Khách cần trả thêm' : 'Phí dự kiến'} value={feeText} num strong />
                  {hasPaidDeposit ? (
                    <KeyValueRow label="Tiền cọc đã trừ" value={`−${formatVnd(depositDeduction)}`} num valueTone="positive" />
                  ) : null}
                  {job.rescueVehicle?.licensePlate ? (
                    <KeyValueRow label="Xe cứu hộ của bạn" value={job.rescueVehicle.licensePlate} num />
                  ) : null}
                </View>
              </ScrollView>
            </View>
          </View>
        </Modal>

        {/* Xem ảnh phóng to */}
        <Modal visible={!!viewPhoto} transparent animationType="fade" onRequestClose={() => setViewPhoto(null)}>
          <Pressable style={styles.lightbox} onPress={() => setViewPhoto(null)} accessibilityLabel="Đóng ảnh">
            {!!viewPhoto && <Image source={{ uri: viewPhoto }} style={styles.lightboxImg} resizeMode="contain" />}
          </Pressable>
        </Modal>

        {/* Mã QR phóng to cho khách quét */}
        <Modal visible={qrModalVisible} transparent animationType="fade" onRequestClose={() => setQrModalVisible(false)}>
          <View style={styles.dialogOverlay}>
            <View style={styles.qrDialog}>
              <View style={styles.detailHeader}>
                <Txt variant="title" style={styles.flex} accessibilityRole="header">
                  Mã QR thanh toán
                </Txt>
                <IconButton icon={X} label="Đóng" onPress={() => setQrModalVisible(false)} />
              </View>
              <Txt variant="body" tone="muted">
                Đưa màn hình này cho khách quét bằng ứng dụng ngân hàng.
              </Txt>
              {staffPayOSData && (
                <View style={styles.qrBigWrap}>
                  <Image source={{ uri: qrUri(300) }} style={styles.qrBig} resizeMode="contain" />
                </View>
              )}
              <Txt variant="figure" num align="center">
                {formatVnd(staffPayOSData?.amount || (job?.totalAmount ?? 0))}
              </Txt>
              {staffPayOSData?.accountName ? (
                <Txt variant="heading" align="center">
                  {staffPayOSData.accountName}
                </Txt>
              ) : null}
              {staffPayOSData?.accountNumber ? (
                <Txt variant="body" tone="muted" num align="center">
                  Số tài khoản {staffPayOSData.accountNumber}
                </Txt>
              ) : null}
              <View style={[styles.inlineRow, styles.centerRow]} accessibilityLiveRegion="polite">
                <ActivityIndicator size="small" color={C.positive} />
                <Txt variant="meta" tone="muted">
                  Đang chờ khách chuyển khoản…
                </Txt>
              </View>
            </View>
          </View>
        </Modal>

        {/* Modal thông báo thiếu tiền ví thợ khi thu tiền mặt */}
        {renderWalletShortageModal()}

        {/* Báo khách không có mặt (bom đơn) */}
        <Modal
          visible={bomModalVisible}
          transparent
          animationType="fade"
          onRequestClose={() => setBomModalVisible(false)}
        >
          <KeyboardAvoidingView
            behavior={Platform.OS === 'ios' ? 'padding' : undefined}
            style={styles.dialogOverlay}
          >
            <View style={styles.dialogBox}>
              <View style={styles.detailHeader}>
                <AlertTriangle size={24} color={C.negative} strokeWidth={2.2} />
                <Txt variant="title" style={styles.flex} accessibilityRole="header">
                  Báo khách không có mặt
                </Txt>
                <IconButton icon={X} label="Đóng" onPress={() => setBomModalVisible(false)} />
              </View>

              <Txt variant="body" tone="muted">
                {`Bạn đã chờ ${Math.floor(elapsedSeconds / 60)} phút. Sau khi báo, bạn và xe cứu hộ được nhận đơn mới ngay. Yêu cầu bồi hoàn 30% tiền xăng được gửi để quản trị viên duyệt vào ví gara.`}
              </Txt>

              <View style={styles.field}>
                <Txt variant="label">Lý do</Txt>
                <TextInput
                  style={styles.input}
                  placeholder="Nhập lý do chi tiết…"
                  placeholderTextColor={C.faint}
                  multiline
                  numberOfLines={3}
                  value={bomReason}
                  onChangeText={setBomReason}
                  accessibilityLabel="Lý do báo khách không có mặt"
                />
              </View>

              <View style={styles.field}>
                <Txt variant="label">Ảnh nơi bạn đang chờ (nên có)</Txt>
                <Pressable
                  style={({ pressed }) => [styles.photoPicker, pressed && { backgroundColor: C.sunken }]}
                  onPress={handlePickBomPhoto}
                  accessibilityRole="button"
                  accessibilityLabel={bomPhotoUri ? 'Chụp lại ảnh' : 'Chụp ảnh nơi đang chờ'}
                >
                  {bomPhotoUri ? (
                    <Image source={{ uri: bomPhotoUri }} style={styles.photoPreview} />
                  ) : (
                    <View style={styles.photoEmpty}>
                      <Camera size={24} color={C.muted} strokeWidth={2.2} />
                      <Txt variant="label" tone="muted">
                        Chụp ảnh
                      </Txt>
                    </View>
                  )}
                </Pressable>
              </View>

              <View style={styles.dialogActions}>
                <Button
                  label="Gửi báo cáo"
                  variant="danger"
                  onPress={handleSubmitBom}
                  busy={submittingBom || uploadingBomPhoto}
                />
                <Button label="Để sau" variant="ghost" onPress={() => setBomModalVisible(false)} />
              </View>
            </View>
          </KeyboardAvoidingView>
        </Modal>

        {/* Khách chưa duyệt báo giá */}
        <Dialog
          visible={quoteWaitingModalVisible}
          onRequestClose={() => setQuoteWaitingModalVisible(false)}
          tone="warning"
          icon={Clock}
          title="Khách chưa duyệt báo giá"
          body="Nhắc khách mở ứng dụng để xem báo giá, hoặc liên hệ trực tiếp."
        >
          <ContactActions
            onFreeCall={() => {
              setQuoteWaitingModalVisible(false);
              setTimeout(freeCallCustomer, 150);
            }}
            onCall={() => {
              setQuoteWaitingModalVisible(false);
              setTimeout(callCustomer, 150);
            }}
            phone={job.customer?.phone}
            onMessage={() => {
              setQuoteWaitingModalVisible(false);
              setTimeout(openChat, 150);
            }}
          />
          <Button label="Đóng" variant="secondary" onPress={() => setQuoteWaitingModalVisible(false)} />
        </Dialog>

        {/* Khách chưa thanh toán */}
        <Dialog
          visible={paymentWaitingModalVisible}
          onRequestClose={() => setPaymentWaitingModalVisible(false)}
          tone="warning"
          icon={Clock}
          title="Khách chưa thanh toán"
          body="Nhắc khách kiểm tra ứng dụng hoặc quét mã QR."
        >
          <Button label="Đã hiểu" variant="secondary" onPress={() => setPaymentWaitingModalVisible(false)} />
        </Dialog>

        {/* Xác nhận xe đã tới gara */}
        <Dialog
          visible={arrivedGarageModalVisible}
          onRequestClose={() => setArrivedGarageModalVisible(false)}
          tone="info"
          icon={Truck}
          title="Xe đã tới gara?"
          body="Xác nhận khi xe đã vào gara và bàn giao xong. Sau đó bạn và xe cứu hộ được nhận đơn mới."
        >
          <Button label="Đã tới gara" onPress={confirmArrivedGarage} busy={advancing} />
          <Button label="Chưa tới" variant="ghost" onPress={() => setArrivedGarageModalVisible(false)} />
        </Dialog>
      </View>
    );
  }

  // Đang tải đơn lần đầu: giữ khung, không lóe màn rảnh rồi mới nhảy sang đơn (DS-STA)
  if (loadingJob) {
    return (
      <View style={[styles.idleRoot, { paddingTop: insets.top + S.md }]} accessibilityLabel="Đang tải">
        <StatusBar barStyle="dark-content" />
        <View style={styles.idleBody}>
          <View style={styles.idleHeader}>
            <Skeleton width={44} height={44} radius={22} />
            <View style={styles.flexGap}>
              <Skeleton width="55%" height={18} />
              <Skeleton width="35%" height={14} />
            </View>
          </View>
          <Skeleton height={76} radius={R.card} />
          <Skeleton height={260} radius={R.card} style={styles.flex} />
        </View>
      </View>
    );
  }

  // ══════════════════════════════════════════════════════════════════════════
  // GIAO DIỆN 2: KHI RẢNH (BẢN ĐỒ GOONG THẬT TRỰC TUYẾN TẠI VỊ TRÍ HIỆN TẠI)
  // Câu hỏi của màn: "Tôi đang nhận đơn chưa?" → thẻ Trực tuyến là thứ nổi nhất.
  // ══════════════════════════════════════════════════════════════════════════
  const displayName = staffData.fullName || user?.fullName || '—';
  return (
    <View style={[styles.idleRoot, { paddingTop: insets.top }]}>
      <StatusBar barStyle="dark-content" />

      <View style={styles.idleBody}>
        {/* Đầu màn: người + gara, thông báo, tải lại */}
        <View style={styles.idleHeader}>
          <Image
            source={{
              uri: resolveUserAvatar(user?.avatarUrl, staffData.fullName || user?.fullName),
            }}
            style={styles.avatar}
            accessibilityIgnoresInvertColors
          />
          <View style={styles.flex}>
            <Txt variant="heading" numberOfLines={1}>
              {displayName}
            </Txt>
            <Txt variant="meta" tone="muted" numberOfLines={1}>
              Nhân viên {staffData.garageName || 'gara'}
            </Txt>
          </View>
          <View>
            <IconButton
              icon={Bell}
              label={unreadNotifCount > 0 ? `Thông báo, ${unreadNotifCount} chưa đọc` : 'Thông báo'}
              onPress={() => router.push('/garage-staff/notifications' as any)}
            />
            {unreadNotifCount > 0 && (
              <View style={styles.badge} pointerEvents="none">
                <Txt variant="label" tone="onFill" num maxFontSizeMultiplier={1.2}>
                  {unreadNotifCount > 9 ? '9+' : unreadNotifCount}
                </Txt>
              </View>
            )}
          </View>
          <IconButton icon={RefreshCw} label="Tải lại" onPress={fetchDashboardData} busy={refreshingDashboard} />
        </View>

        {/* Nhận đơn: câu trả lời của màn */}
        <View style={styles.onlineCard}>
          <View style={[styles.onlineDot, { backgroundColor: isOnline ? C.positive : C.iconFaint }]} />
          <View style={styles.flex}>
            <Txt variant="title">{isOnline ? 'Đang nhận đơn' : 'Đang tạm nghỉ'}</Txt>
            <Txt variant="meta" tone="muted">
              {isOnline ? 'Đơn mới sẽ tự hiện ở đây.' : 'Bật để nhận đơn mới.'}
            </Txt>
          </View>
          <Switch
            value={isOnline}
            onValueChange={handleToggleOnline}
            trackColor={{ false: C.borderStrong, true: C.positive }}
            thumbColor={C.surface}
            ios_backgroundColor={C.borderStrong}
            accessibilityLabel="Nhận đơn"
          />
        </View>

        {/* Bản đồ vị trí thật */}
        <View style={styles.mapCard}>
          {staffPos && idleMapSource ? (
            <>
              <RNWebView
                ref={idleWebRef}
                originWhitelist={['*']}
                source={idleMapSource}
                style={styles.idleMap}
                javaScriptEnabled
                domStorageEnabled
                startInLoadingState
                mixedContentMode="always"
                setSupportMultipleWindows={false}
                onLoadEnd={onIdleMapLoadEnd}
                androidLayerType={Platform.OS === 'android' ? 'hardware' : undefined}
              />

              <Pressable
                style={({ pressed }) => [styles.locateBtn, pressed && styles.floatBtnPressed]}
                onPress={handleLocateMe}
                accessibilityRole="button"
                accessibilityLabel="Định vị lại"
              >
                {locatingGps ? (
                  <ActivityIndicator size="small" color={C.ink} />
                ) : (
                  <LocateFixed size={20} color={C.ink} strokeWidth={2.2} />
                )}
              </Pressable>

              <View style={styles.addressPill}>
                <MapPin size={18} color={C.muted} strokeWidth={2.2} />
                <View style={styles.flex}>
                  <Txt variant="meta" tone="muted">
                    Vị trí của bạn
                  </Txt>
                  <Txt variant="body" numberOfLines={1}>
                    {myCurrentAddress}
                  </Txt>
                </View>
              </View>
            </>
          ) : gpsPermissionDenied ? (
            <View style={styles.mapState}>
              <AlertTriangle size={28} color={C.warning} strokeWidth={2.2} />
              <Txt variant="heading" align="center">
                Cần quyền vị trí
              </Txt>
              <Txt variant="body" tone="muted" align="center">
                Cho phép ứng dụng dùng vị trí để gara điều đơn gần bạn.
              </Txt>
              <Button label="Cấp quyền vị trí" variant="secondary" size="md" fullWidth={false} onPress={handleRequestGpsPermission} />
            </View>
          ) : (
            <View style={styles.mapState}>
              <ActivityIndicator color={C.muted} />
              <Txt variant="body" tone="muted" align="center">
                Đang tìm vị trí của bạn…
              </Txt>
            </View>
          )}
        </View>

        {/* Hiệu suất hôm nay */}
        <View style={styles.statCard}>
          <Txt variant="body" tone="muted" style={styles.flex}>
            Hoàn thành hôm nay
          </Txt>
          <Txt variant="title" num>
            {staffData.todayCompletedJobs ?? 0} đơn
          </Txt>
        </View>
      </View>

      {/* Đã bàn giao xe cho gara */}
      <Dialog
        visible={!!handoverSuccessData}
        onRequestClose={() => setHandoverSuccessData(null)}
        tone="positive"
        icon={CheckCircle2}
        title="Đã bàn giao xe cho gara"
        body={'Bạn và xe cứu hộ đã sẵn sàng nhận đơn mới. Đơn này vẫn theo dõi được ở tab "Tại xưởng" trong Nhiệm vụ.'}
      >
        <Button label="Sẵn sàng nhận đơn mới" onPress={() => setHandoverSuccessData(null)} />
        <Button
          label="Cập nhật tiến độ ở gara"
          icon={Wrench}
          variant="secondary"
          onPress={() => {
            const target = handoverSuccessData;
            setHandoverSuccessData(null);
            if (!target) return;
            router.push({
              pathname: '/garage-staff/repair-progress',
              params: {
                id: String(target.jobId),
                from: 'workshop',
                selectedServices: JSON.stringify(target.repairItems || []),
              },
            } as any);
          }}
        />
      </Dialog>
    </View>
  );
}

/** Nút chỉ có icon 44pt, có nhãn cho trình đọc màn hình (DS-A11Y-01). */
function IconButton({
  icon: Icon,
  label,
  onPress,
  busy,
}: {
  icon: typeof X;
  label: string;
  onPress: () => void;
  busy?: boolean;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={busy}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ busy: !!busy }}
      style={({ pressed }) => [styles.iconBtn, pressed && { backgroundColor: C.sunken }]}
    >
      {busy ? <ActivityIndicator size="small" color={C.ink} /> : <Icon size={22} color={C.ink} strokeWidth={2.2} />}
    </Pressable>
  );
}

/** Dòng thông tin chuyển khoản có nút sao chép (cả hàng là vùng chạm 44pt). */
function CopyRow({ label, value, copied, onCopy }: { label: string; value: string; copied: boolean; onCopy: () => void }) {
  return (
    <Pressable
      onPress={onCopy}
      accessibilityRole="button"
      accessibilityLabel={`Sao chép ${label}: ${value}`}
      style={({ pressed }) => [styles.copyRow, pressed && { backgroundColor: C.sunken }]}
    >
      <Txt variant="body" tone="muted">
        {label}
      </Txt>
      <Txt variant="body" num style={styles.copyValue} numberOfLines={1}>
        {value}
      </Txt>
      {copied ? (
        <Check size={18} color={C.positive} strokeWidth={2.4} />
      ) : (
        <Copy size={18} color={C.muted} strokeWidth={2.2} />
      )}
    </Pressable>
  );
}

// Ảnh phóng to: nền gần đen để ảnh nổi; ngoại lệ duy nhất ngoài token (lớp phủ xem ảnh).
const LIGHTBOX_BG = 'rgba(0,0,0,0.92)';

const styles = StyleSheet.create({
  flex: { flex: 1 },
  flexGap: { flex: 1, gap: S.sm },
  block: { gap: S.md },

  // ── Đang có đơn ──
  root: { flex: 1, backgroundColor: C.ground },
  mapRegion: { flex: 1, position: 'relative' },
  map: { flex: 1 },
  mapPlaceholder: { alignItems: 'center', justifyContent: 'center', backgroundColor: C.sunken },
  floatHeader: {
    position: 'absolute',
    left: S.lg,
    right: S.lg,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: S.sm,
  },
  floatPill: { borderRadius: R.pill, backgroundColor: C.surface, ...E.e1 },
  floatBtn: {
    width: HIT.min,
    height: HIT.min,
    borderRadius: R.pill,
    backgroundColor: C.surface,
    alignItems: 'center',
    justifyContent: 'center',
    ...E.e1,
  },
  floatBtnPressed: { backgroundColor: C.sunken },
  mapChip: {
    position: 'absolute',
    left: S.lg,
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.sm,
    backgroundColor: C.surface,
    borderRadius: R.pill,
    paddingHorizontal: S.md,
    minHeight: 36,
    ...E.e1,
  },
  recenterBtn: {
    position: 'absolute',
    right: S.lg,
    bottom: S.lg,
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.sm,
    minHeight: HIT.min,
    paddingHorizontal: S.lg,
    borderRadius: R.pill,
    backgroundColor: C.surface,
    ...E.e1,
  },
  inlineRow: { flexDirection: 'row', alignItems: 'center', gap: S.sm },
  inlineRowTop: { flexDirection: 'row', alignItems: 'flex-start', gap: S.sm },
  centerRow: { justifyContent: 'center' },
  qrCard: {
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: R.card,
    padding: S.lg,
    gap: S.md,
    backgroundColor: C.surface,
  },
  qrLoading: { alignItems: 'center', gap: S.sm, paddingVertical: S.xl },
  qrImageWrap: { alignItems: 'center' },
  qrImage: { width: 200, height: 200 },
  copyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.md,
    minHeight: HIT.min,
    borderRadius: R.field,
  },
  copyValue: { flex: 1, textAlign: 'right', fontWeight: '600' },

  // ── Sheet chi tiết & hộp thoại ──
  sheetOverlay: { flex: 1, justifyContent: 'flex-end', backgroundColor: C.scrim },
  sheetBackdrop: { flex: 1 },
  detailSheet: {
    backgroundColor: C.surface,
    borderTopLeftRadius: R.sheet,
    borderTopRightRadius: R.sheet,
    paddingHorizontal: S.lg,
    paddingTop: S.md,
    maxHeight: '80%',
    ...E.e3,
  },
  detailHeader: { flexDirection: 'row', alignItems: 'center', gap: S.sm },
  detailBody: { gap: S.lg, paddingTop: S.md, paddingBottom: S.lg },
  photoRow: { gap: S.sm },
  thumb: { width: 88, height: 88, borderRadius: R.field, backgroundColor: C.sunken },
  lightbox: { flex: 1, backgroundColor: LIGHTBOX_BG, justifyContent: 'center', alignItems: 'center' },
  lightboxImg: { width: '100%', height: '80%' },
  dialogOverlay: { flex: 1, backgroundColor: C.scrim, justifyContent: 'center', alignItems: 'center', padding: S.lg },
  dialogBox: {
    width: '100%',
    maxWidth: 400,
    backgroundColor: C.surface,
    borderRadius: R.sheet,
    padding: S.xl,
    gap: S.md,
    ...E.e3,
  },
  qrDialog: {
    width: '100%',
    maxWidth: 380,
    backgroundColor: C.surface,
    borderRadius: R.sheet,
    padding: S.xl,
    gap: S.md,
    ...E.e3,
  },
  qrBigWrap: {
    alignSelf: 'center',
    padding: S.md,
    borderRadius: R.card,
    borderWidth: 1,
    borderColor: C.border,
    backgroundColor: C.surface,
  },
  qrBig: { width: 250, height: 250 },
  field: { gap: S.sm },
  input: {
    ...INPUT_TEXT,
    minHeight: 88,
    borderWidth: 1,
    borderColor: C.borderStrong,
    borderRadius: R.field,
    padding: S.md,
    backgroundColor: C.surface,
    textAlignVertical: 'top',
  },
  photoPicker: {
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: C.borderStrong,
    borderRadius: R.field,
    overflow: 'hidden',
    minHeight: 96,
    justifyContent: 'center',
  },
  photoEmpty: { alignItems: 'center', gap: S.xs, paddingVertical: S.lg },
  photoPreview: { width: '100%', height: 160 },
  dialogActions: { gap: S.sm, marginTop: S.sm },

  // ── Rảnh ──
  idleRoot: { flex: 1, backgroundColor: C.ground },
  idleBody: { flex: 1, paddingHorizontal: LAYOUT.gutter, paddingTop: S.sm, paddingBottom: S.lg, gap: S.lg },
  idleHeader: { flexDirection: 'row', alignItems: 'center', gap: S.md },
  avatar: { width: 44, height: 44, borderRadius: 22, backgroundColor: C.sunken },
  iconBtn: {
    width: HIT.min,
    height: HIT.min,
    borderRadius: R.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badge: {
    position: 'absolute',
    top: 2,
    right: 0,
    minWidth: 20,
    height: 20,
    paddingHorizontal: 5,
    borderRadius: 10,
    backgroundColor: C.negative,
    alignItems: 'center',
    justifyContent: 'center',
  },
  onlineCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.md,
    backgroundColor: C.surface,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: R.card,
    padding: LAYOUT.cardPad,
  },
  onlineDot: { width: 12, height: 12, borderRadius: 6 },
  mapCard: {
    flex: 1,
    minHeight: 220,
    borderRadius: R.card,
    overflow: 'hidden',
    backgroundColor: C.sunken,
    borderWidth: 1,
    borderColor: C.border,
  },
  idleMap: { flex: 1 },
  locateBtn: {
    position: 'absolute',
    top: S.md,
    right: S.md,
    width: HIT.min,
    height: HIT.min,
    borderRadius: R.pill,
    backgroundColor: C.surface,
    alignItems: 'center',
    justifyContent: 'center',
    ...E.e1,
  },
  addressPill: {
    position: 'absolute',
    left: S.md,
    right: S.md,
    bottom: S.md,
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.sm,
    backgroundColor: C.surface,
    borderRadius: R.field,
    paddingHorizontal: S.md,
    paddingVertical: S.sm,
    ...E.e1,
  },
  mapState: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: S.sm, padding: S.xl },
  statCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.md,
    backgroundColor: C.surface,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: R.card,
    paddingHorizontal: LAYOUT.cardPad,
    paddingVertical: S.md,
  },
});
