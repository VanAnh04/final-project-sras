import { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import {
  View,
  Pressable,
  StyleSheet,
  StatusBar,
  Linking,
  Platform,
  ScrollView,
  Image,
  Modal,
  BackHandler,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter, useLocalSearchParams, useNavigation } from 'expo-router';
import { WebView } from 'react-native-webview';
import {
  ChevronLeft,
  MapPin,
  Clock,
  X,
  CheckCircle2,
  XCircle,
  Wrench,
  QrCode,
  Banknote,
  UserX,
  SearchX,
  Fuel,
  MessageSquareQuote,
} from 'lucide-react-native';
import { rescueApi, RescueRequestDto, RescueStatus } from '../../api/rescueApi';
import { goongApi } from '../../api/goongApi';
import { GOONG_MAPTILES_KEY } from '../../config/goong';
import axiosClient, { resolveFileUrl } from '../../api/axiosClient';
import { canFreeCall } from '../../utils/call';
import { callManager } from '../../realtime/callManager';
import PayOSQrModal from '../../components/PayOSQrModal';
import ConfirmCashModal from '../../components/ConfirmCashModal';
import { formatVnd as formatVndCore } from '../../utils/rescueFee';
import {
  Button,
  ContactActions,
  EmptyState,
  ErrorState,
  FeeBreakdown,
  KeyValueRow,
  Notice,
  PeerCard,
  SectionHeader,
  Skeleton,
  StaleBanner,
  StarRow,
  StatusHero,
  StatusPill,
  StickyActionBar,
  TripProgress,
  Txt,
  type MoneyLine,
} from '@/components/rescue';
import { C, HIT, LAYOUT, R, S, type Tone } from '@/theme/tokens';
import { rescueStatusShort } from '@/utils/rescueStatus';

const RNWebView = WebView as any;

// Chi tiết đơn cứu hộ của chủ gara — quy tắc giao diện: docs/design-system.md §13.
// Câu hỏi của màn: "Đơn đang ở bước nào, ai đang xử lý, tiền bao nhiêu?"
//  - Đầu màn: dải chặng + StatusHero (ETA khi thợ đang tới, số tiền khi chờ / đã thanh toán).
//  - Sau đó: bản đồ, khách, thợ, xe & sự cố, báo giá, chi phí, đối soát, mốc thời gian.
//  - Hành động (tiến độ sửa tại gara, thu tiền) nằm trong StickyActionBar ở đáy.

const POLL_MS = 4000;

function isTowRequest(data?: RescueRequestDto | null): boolean {
  if (!data || data.quoteStatus === 'DECLINED') return false;
  return data.quoteType === 'TOW' || data.isTowing === true || (data.towingFee ?? 0) > 0;
}

const TERMINAL: RescueStatus[] = ['NO_GARAGE_FOUND', 'DECLINED', 'PAID', 'RATED', 'CANCELLED'];

const VEHICLE_LABEL: Record<string, string> = { CAR: 'Ô tô', MOTORBIKE: 'Xe máy' };

function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const r = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return r * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// Dùng chung bộ định dạng của app: "1.010.000đ" (Hermes không luôn nhóm số với toLocaleString).
const formatVnd = (num?: number) => formatVndCore(num ?? 0);

const formatDateTime = (iso?: string) => {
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

function buildMapHtml(lat: number, lng: number) {
  return `<!DOCTYPE html>
<html>
<head>
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
  <link href="https://cdn.jsdelivr.net/npm/@goongmaps/goong-js@1.0.9/dist/goong-js.css" rel="stylesheet" />
  <style>html, body, #map { height: 100%; margin: 0; padding: 0; background: ${C.skeleton}; }</style>
</head>
<body>
  <div id="map"></div>
  <script>
    var __s = { pickup: null, rescuer: null, route: null, ready: false, autoFit: true };
    function rnlog(m){ if(window.ReactNativeWebView){ window.ReactNativeWebView.postMessage(JSON.stringify({type:'log',message:String(m)})); } }
    window.onerror = function(m){ rnlog('js-error: ' + m); };
    window.setPickup = function(la, ln){ __s.pickup = [ln, la]; window.__apply && window.__apply(); };
    window.setRescuer = function(la, ln){ __s.rescuer = [ln, la]; window.__apply && window.__apply(); };
    window.setRoute = function(j){ try { __s.route = JSON.parse(j); } catch(e){} window.__apply && window.__apply(); };
  </script>
  <script src="https://cdn.jsdelivr.net/npm/@goongmaps/goong-js@1.0.9/dist/goong-js.js"></script>
  <script>
    if (typeof goongjs === 'undefined') { rnlog('goong-js CDN chưa tải được.'); }
    else {
      goongjs.accessToken = '${GOONG_MAPTILES_KEY}';
      var map = new goongjs.Map({ container:'map', style:'https://tiles.goong.io/assets/goong_map_web.json', center:[${lng}, ${lat}], zoom:15 });
      window.__map = map;
      map.on('error', function(e){ rnlog('map lỗi: ' + (e && e.error ? e.error.message : '?')); });
      map.on('dragstart', function(){ __s.autoFit = false; });
      var pm = null, rm = null;
      function ensureRoute(){ if (map.getSource('route')) return;
        map.addSource('route', { type:'geojson', data:{ type:'Feature', geometry:{ type:'LineString', coordinates: [] } } });
        map.addLayer({ id:'route-line', type:'line', source:'route', layout:{ 'line-cap':'round','line-join':'round' }, paint:{ 'line-color':'${C.accent}','line-width':4,'line-opacity':0.85 } });
      }
      function fit(){ var pts=[]; if(__s.route&&__s.route.length) pts=__s.route.slice(); if(__s.pickup) pts.push(__s.pickup); if(__s.rescuer) pts.push(__s.rescuer);
        if(pts.length===0) return; if(pts.length===1){ map.easeTo({center:pts[0],zoom:15}); return; }
        var b=new goongjs.LngLatBounds(pts[0],pts[0]); for(var i=1;i<pts.length;i++) b.extend(pts[i]); map.fitBounds(b,{padding:60,maxZoom:16,duration:600}); }
      window.__apply = function(){ if(!__s.ready) return;
        if(__s.pickup){ if(!pm) pm=new goongjs.Marker({color:'${C.accent}'}).setLngLat(__s.pickup).addTo(map); else pm.setLngLat(__s.pickup); }
        if(__s.rescuer){ if(!rm) rm=new goongjs.Marker({color:'${C.info}'}).setLngLat(__s.rescuer).addTo(map); else rm.setLngLat(__s.rescuer); }
        if(__s.route){ ensureRoute(); map.getSource('route').setData({ type:'Feature', geometry:{ type:'LineString', coordinates: __s.route } }); }
        if(__s.autoFit) fit();
      };
      map.on('load', function(){ __s.ready = true; ensureRoute(); window.__apply(); setTimeout(function(){ map.resize(); }, 300); });
    }
  </script>
</body>
</html>`;
}

/** Tiêu đề + câu việc tiếp theo của từng trạng thái, nhìn từ phía chủ gara (DS-CPY-04). */
const STATUS_COPY: Record<string, { title: string; body?: string }> = {
  ACCEPTED: { title: 'Chờ gán thợ', body: 'Gán thợ và xe cứu hộ ở tab Đang xử lý để thợ xuất phát.' },
  ASSIGNED: { title: 'Thợ chuẩn bị xuất phát', body: 'Đang chờ thợ bắt đầu di chuyển tới chỗ khách.' },
  EN_ROUTE: { title: 'Thợ đang tới chỗ khách' },
  ARRIVED: { title: 'Thợ đã đến nơi', body: 'Thợ đang kiểm tra xe và lập báo giá.' },
  DIAGNOSED: { title: 'Chờ khách duyệt báo giá', body: 'Thợ đã gửi báo giá, đang chờ khách trả lời.' },
  REPAIRING_ONSITE: { title: 'Đang sửa tại chỗ', body: 'Khách đã duyệt báo giá, thợ đang sửa xe.' },
  TOWING: { title: 'Đang kéo xe về gara', body: 'Xe của khách đang trên đường về gara.' },
  TOW_TO_GARAGE: {
    title: 'Xe đang sửa tại gara',
    body: 'Thợ và xe cứu hộ đã rảnh để nhận đơn mới. Bạn cập nhật tiến độ, hạng mục phát sinh và giờ giao xe.',
  },
  DECLINED: { title: 'Đơn đã từ chối' },
  NO_GARAGE_FOUND: { title: 'Không có gara nhận' },
};

/** Tone trạng thái phía chủ gara: theo §2.3, riêng ACCEPTED là việc chủ gara phải làm → warning. */
const statusToneOf = (status?: string | null): Tone =>
  status === 'ACCEPTED' ? 'warning' : rescueStatusShort(status)?.tone ?? 'neutral';

export default function GarageOrderDetailScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ id?: string; from?: string }>();
  const requestId = params.id ? parseInt(params.id, 10) : NaN;
  const webRef = useRef<WebView>(null);

  const [data, setData] = useState<RescueRequestDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [viewPhoto, setViewPhoto] = useState<string | null>(null);
  const [qrModalVisible, setQrModalVisible] = useState(false);
  const [cashModalVisible, setCashModalVisible] = useState(false);
  const [routeInfo, setRouteInfo] = useState<{ distanceKm: number; durationMin: number } | null>(null);
  const [ratingData, setRatingData] = useState<any>(null);
  // Trạng thái hiển thị lỗi tải: lần đầu lỗi → ErrorState; đã có dữ liệu mà poll lỗi → StaleBanner (DS-STA-02/03).
  const [loadError, setLoadError] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<Date | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const routeCoordsRef = useRef<[number, number][] | null>(null);
  const lastOriginRef = useRef<{ lat: number; lng: number } | null>(null);

  const navigation = useNavigation<any>();

  const handleBack = useCallback(() => {
    // 1. Ưu tiên kiểm tra `params.from` để quay về đúng trang trước đó đã truyền sang
    if (params.from) {
      if (params.from === 'notifications' || params.from === 'index_notif') {
        router.replace({ pathname: '/garage-owner', params: { openNotif: '1' } });
        return;
      }
      if (params.from === 'settings_notif') {
        router.replace({ pathname: '/garage-owner/settings', params: { openNotif: '1' } });
        return;
      }
      if (params.from === 'orders') {
        router.replace('/garage-owner/orders');
        return;
      }
      if (params.from === 'reviews') {
        router.replace('/garage-owner/reviews');
        return;
      }
      if (params.from === 'settings') {
        router.replace('/garage-owner/settings');
        return;
      }
      if (params.from === 'index') {
        router.replace('/garage-owner');
        return;
      }
      if (params.from === 'wallet') {
        router.replace('/garage-owner/wallet');
        return;
      }
      if (params.from === 'staff') {
        router.replace('/garage-owner/staff');
        return;
      }
      if (typeof params.from === 'string' && params.from.startsWith('/')) {
        router.replace(params.from as any);
        return;
      }
    }

    // 2. Nếu không có params.from, kiểm tra lịch sử tab navigation để quay về tab trước
    try {
      const state = navigation.getState();
      const history = state?.history;
      if (Array.isArray(history) && history.length > 1) {
        const prevKey = history[history.length - 2]?.key;
        const prevRoute = state.routes?.find((r: any) => r.key === prevKey);
        if (prevRoute?.name && prevRoute.name !== 'order-detail') {
          navigation.navigate(prevRoute.name);
          return;
        }
      }
    } catch {}

    // 3. Fallback mặc định về quản lý đơn cứu hộ nếu không xác định được
    router.replace('/garage-owner/orders');
  }, [params.from, router, navigation]);

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      handleBack();
      return true;
    });
    return () => sub.remove();
  }, [handleBack]);

  const diagnosisPhotos = useMemo(() => {
    if (data?.diagnosisPhotos && data.diagnosisPhotos.length > 0) {
      return data.diagnosisPhotos;
    }
    return [];
  }, [data?.diagnosisPhotos]);

  const customerPhotos = useMemo(() => {
    if (Array.isArray(data?.customerPhotos)) {
      return data.customerPhotos;
    }
    if (data?.photos && data.photos.length > 0) {
      const diagSet = new Set(data.diagnosisPhotos || []);
      return data.photos.filter((p) => !diagSet.has(p));
    }
    return [];
  }, [data?.customerPhotos, data?.diagnosisPhotos, data?.photos]);

  const status = data?.status;
  const towFlow = isTowRequest(data);

  useEffect(() => {
    // Reset dữ liệu đơn cũ ngay lập tức để không bị chớp hiển thị đơn A khi mở đơn B
    setData(null);
    setRatingData(null);
    setLoading(true);
    setLoadError(false);
    setRouteInfo(null);
    routeCoordsRef.current = null;
    lastOriginRef.current = null;

    if (Number.isNaN(requestId)) { setLoading(false); return; }
    let alive = true;
    let timer: any;
    const tick = async () => {
      try {
        const res = await rescueApi.getStatus(requestId);
        if (!alive) return;
        setData(res);
        setLoadError(false);
        setLastUpdatedAt(new Date());
        setLoading(false);
        if (!TERMINAL.includes(res.status)) timer = setTimeout(tick, POLL_MS);
      } catch {
        if (!alive) return;
        setLoadError(true);
        setLoading(false);
        timer = setTimeout(tick, POLL_MS);
      }
    };
    tick();
    return () => { alive = false; if (timer) clearTimeout(timer); };
  }, [requestId, retryNonce]);

  useEffect(() => {
    if (!requestId || Number.isNaN(requestId)) return;
    if (data?.status === 'RATED' || (data as any)?.rated) {
      axiosClient
        .get(`/ratings/request/${requestId}`)
        .then((res: any) => {
          if (res?.data) {
            setRatingData(res.data);
          }
        })
        .catch(() => {});
    }
  }, [requestId, data?.status, (data as any)?.rated]);

  const mapHtml = useMemo(() => {
    if (data?.id === requestId && data?.pickupLat != null && data?.pickupLng != null) {
      return buildMapHtml(data.pickupLat, data.pickupLng);
    }
    return null;
  }, [data?.id, requestId, data?.pickupLat, data?.pickupLng]);

  useEffect(() => {
    if (data?.pickupLat != null && data?.pickupLng != null) {
      webRef.current?.injectJavaScript(`window.setPickup && window.setPickup(${data.pickupLat}, ${data.pickupLng}); true;`);
    }
  }, [data?.pickupLat, data?.pickupLng]);

  useEffect(() => {
    if (data?.rescuerLat != null && data?.rescuerLng != null) {
      webRef.current?.injectJavaScript(`window.setRescuer && window.setRescuer(${data.rescuerLat}, ${data.rescuerLng}); true;`);
    }
  }, [data?.rescuerLat, data?.rescuerLng]);

  useEffect(() => {
    const pLat = data?.pickupLat, pLng = data?.pickupLng;
    if (pLat == null || pLng == null) return;
    const oLat = data?.rescuerLat ?? data?.garage?.lat;
    const oLng = data?.rescuerLng ?? data?.garage?.lng;
    if (oLat == null || oLng == null) return;
    const last = lastOriginRef.current;
    if (last && haversineKm(last.lat, last.lng, oLat, oLng) < 0.03) return;
    lastOriginRef.current = { lat: oLat, lng: oLng };
    let alive = true;
    (async () => {
      const r = await goongApi.directions({ lat: oLat, lng: oLng }, { lat: pLat, lng: pLng }, data?.vehicleType === 'MOTORBIKE' ? 'bike' : 'car');
      if (!alive || !r) return;
      routeCoordsRef.current = r.coordinates;
      setRouteInfo({ distanceKm: r.distanceKm, durationMin: r.durationMin });
      webRef.current?.injectJavaScript(`window.setRoute && window.setRoute(${JSON.stringify(JSON.stringify(r.coordinates))}); true;`);
    })();
    return () => { alive = false; };
  }, [data?.rescuerLat, data?.rescuerLng, data?.garage?.lat, data?.garage?.lng, data?.pickupLat, data?.pickupLng]);

  const onMapLoadEnd = () => {
    let js = '';
    if (data?.pickupLat != null) js += `window.setPickup && window.setPickup(${data.pickupLat}, ${data.pickupLng});`;
    if (data?.rescuerLat != null) js += `window.setRescuer && window.setRescuer(${data.rescuerLat}, ${data.rescuerLng});`;
    if (routeCoordsRef.current) js += `window.setRoute && window.setRoute(${JSON.stringify(JSON.stringify(routeCoordsRef.current))});`;
    if (js) webRef.current?.injectJavaScript(js + ' true;');
  };

  const callPhone = (phone?: string) => phone && Linking.openURL(`tel:${phone}`);

  // Gọi miễn phí qua Internet trong app — chỉ khi đơn ở trạng thái cho phép gọi.
  const freeCallEnabled = canFreeCall(data?.status);
  const freeCall = (peer: 'CUSTOMER' | 'STAFF', name: string) =>
    callManager.startCall({ rescueRequestId: requestId, peer, peerName: name });

  const openChat = (peer: 'CUSTOMER' | 'STAFF', name?: string, phone?: string, role?: string) =>
    router.push({
      pathname: '/chat',
      params: { requestId: String(requestId), peer, peerName: name || '', peerPhone: phone || '', peerRole: role || '' },
    } as any);

  // ─── Phần hiển thị ─────────────────────────────────────────────────────────
  const insets = useSafeAreaInsets();

  const isCancelled = status === 'CANCELLED';
  const isDeclinedOrder = status === 'DECLINED';
  const isPaid = status === 'PAID' || status === 'RATED';
  const isAwaitingPayment = status === 'COMPLETED' || status === 'AWAITING_PAYMENT';
  const quoteDeclined = data?.quoteStatus === 'DECLINED';
  const hasPaidDeposit = !!data?.depositRequired && (data?.depositStatus === 'PAID' || data?.depositStatus === 'TRANSFERRED_TO_GARAGE');
  const depositAmount = data?.depositAmount || 50000;

  // Tổng giá trị đơn (gara nhận đủ, gồm tiền cọc) và số khách phải trả — giữ nguyên cách tính cũ của màn.
  const orderTotal = quoteDeclined
    ? (data?.rescueFee || 0)
    : ((data?.rescueFee || 0) + (data?.towingFee || 0) + (data?.serviceFee || 0));
  const customerPays = hasPaidDeposit
    ? (data?.totalAmount != null ? data.totalAmount : Math.max(0, orderTotal - depositAmount))
    : (quoteDeclined
      ? (data?.rescueFee || 0)
      : (data?.totalAmount && data.totalAmount > 0 ? data.totalAmount : orderTotal));

  const isBankPaid = isPaid && data?.paymentMethod === 'BANK_TRANSFER';
  const methodLabel = !isPaid
    ? 'Chưa thanh toán'
    : isBankPaid
      ? 'Chuyển khoản (QR)'
      : (data?.quoteType === 'TOW' || data?.isTowing === true || (data?.towingFee ?? 0) > 0)
        ? 'Tiền mặt tại gara'
        : 'Tiền mặt tại chỗ';

  const feeLines: MoneyLine[] = [{ label: 'Phí di chuyển & kiểm tra', amount: data?.rescueFee || 0 }];
  if (!quoteDeclined && !!data?.towingFee) feeLines.push({ label: 'Phí kéo xe về gara', amount: data.towingFee });
  if (!quoteDeclined && !!data?.serviceFee) feeLines.push({ label: 'Sửa chữa & phụ tùng', amount: data.serviceFee });
  if (hasPaidDeposit) {
    feeLines.push({
      label: 'Tiền cọc khách đã trả',
      sub: data?.depositStatus === 'TRANSFERRED_TO_GARAGE'
        ? `Ứng dụng đã chuyển ${formatVnd(depositAmount)} về ví tiền mặt gara`
        : `Ứng dụng chuyển ${formatVnd(depositAmount)} về ví tiền mặt gara khi đơn hoàn tất`,
      amount: depositAmount,
      deduct: true,
    });
  }
  const totalLabel = hasPaidDeposit
    ? (isPaid ? 'Khách đã trả thêm' : 'Khách trả thêm')
    : (isPaid ? 'Đã thanh toán' : 'Tổng thanh toán');

  const gasOk = data?.gasCompensationStatus === 'AUTO_CREDITED' || data?.gasCompensationStatus === 'APPROVED';
  const gasPending = data?.gasCompensationStatus === 'PENDING_APPROVAL';
  const cancelledByLabel = data?.cancelledBy === 'CUSTOMER' ? 'Khách' : data?.cancelledBy ? 'Gara / hệ thống' : '—';

  const renderPhotos = (title: string, list: string[], prefix: string, emptyText?: string) => (
    <View style={styles.block}>
      <SectionHeader title={title} aside={list.length > 0 ? `${list.length} ảnh` : undefined} />
      {list.length > 0 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.photoRow}>
          {list.map((uri, idx) => (
            <Pressable
              key={`${prefix}-${uri}-${idx}`}
              onPress={() => setViewPhoto(resolveFileUrl(uri) || null)}
              accessibilityRole="imagebutton"
              accessibilityLabel={`${title}, ảnh ${idx + 1}`}
            >
              <Image source={{ uri: resolveFileUrl(uri) }} style={styles.photoThumb} />
            </Pressable>
          ))}
        </ScrollView>
      ) : emptyText ? (
        <Txt variant="meta" tone="faint">{emptyText}</Txt>
      ) : null}
    </View>
  );

  const renderHero = () => {
    if (!data) return null;
    if (isCancelled) {
      return (
        <StatusHero
          tone="negative"
          icon={data.bomReason ? UserX : XCircle}
          title={data.bomReason ? 'Thợ báo khách không có mặt' : 'Đơn đã hủy'}
          body="Đơn này không còn được xử lý."
        />
      );
    }
    if (isPaid) {
      return (
        <StatusHero
          tone="positive"
          icon={CheckCircle2}
          title={status === 'RATED' ? 'Đã thanh toán · khách đã đánh giá' : 'Đã thanh toán'}
          figure={{ value: formatVnd(customerPays) }}
          body={`${methodLabel} · ${formatDateTime(data.completedAt || data.createdAt)}`}
        />
      );
    }
    if (isAwaitingPayment) {
      return (
        <StatusHero
          tone={statusToneOf(status)}
          icon={Clock}
          title="Chờ khách thanh toán"
          figure={{ value: formatVnd(customerPays) }}
          body={towFlow ? 'Xe đã sửa xong tại gara. Thu tiền khi bàn giao xe.' : 'Thợ đã sửa xong tại chỗ.'}
        />
      );
    }
    const copy = STATUS_COPY[status || ''] || { title: status || '—' };
    const showEta = !!routeInfo && (status === 'EN_ROUTE' || status === 'ASSIGNED');
    return (
      <StatusHero
        tone={isDeclinedOrder ? 'negative' : statusToneOf(status)}
        icon={isDeclinedOrder ? XCircle : status === 'TOW_TO_GARAGE' || status === 'REPAIRING_ONSITE' ? Wrench : Clock}
        title={copy.title}
        figure={showEta && routeInfo
          ? { value: String(routeInfo.durationMin), unit: 'phút', caption: `còn ${routeInfo.distanceKm.toFixed(1)} km` }
          : undefined}
        body={copy.body}
      />
    );
  };

  const isLoadingView = loading || (data != null && data.id !== requestId);
  const hasQuoteInfo = !!data?.quoteStatus || (data?.repairItems?.length ?? 0) > 0 || diagnosisPhotos.length > 0 || !!data?.quoteNote;
  const showActionBar = !!data && data.id === requestId && (status === 'TOW_TO_GARAGE' || isAwaitingPayment);

  return (
    <View style={styles.root}>
      <StatusBar barStyle="dark-content" />
      <SafeAreaView edges={['top']} style={styles.headerSafe}>
        <View style={styles.header}>
          <Pressable
            style={({ pressed }) => [styles.backBtn, pressed && { backgroundColor: C.sunken }]}
            onPress={handleBack}
            accessibilityRole="button"
            accessibilityLabel="Quay lại"
          >
            <ChevronLeft size={24} color={C.ink} strokeWidth={2.4} />
          </Pressable>
          {/* Mã đơn tách thành dòng phụ để không bị cắt "…" trên máy hẹp */}
          <View style={styles.headerTitleWrap}>
            <Txt variant="heading" numberOfLines={1} accessibilityRole="header">Chi tiết đơn</Txt>
            <Txt variant="meta" tone="muted" num numberOfLines={1}>
              #{data && data.id === requestId ? data.code : Number.isNaN(requestId) ? '—' : requestId}
            </Txt>
          </View>
          <View style={styles.backBtn} />
        </View>
      </SafeAreaView>

      {isLoadingView ? (
        <View style={styles.body} accessibilityLabel="Đang tải chi tiết đơn">
          <Skeleton height={4} />
          <Skeleton width="60%" height={28} />
          <Skeleton width="85%" height={18} />
          <Skeleton height={200} radius={R.card} style={styles.skelGap} />
          <Skeleton height={140} radius={R.card} />
        </View>
      ) : !data ? (
        loadError ? (
          <ErrorState title="Không tải được đơn" onRetry={() => setRetryNonce((n) => n + 1)} />
        ) : (
          <EmptyState icon={SearchX} title="Không tìm thấy đơn này" body="Đơn có thể đã bị xóa hoặc không thuộc gara của bạn.">
            <Button label="Về danh sách đơn" variant="secondary" onPress={() => router.replace('/garage-owner/orders')} />
          </EmptyState>
        )
      ) : (
        <>
          <ScrollView style={styles.scroll} contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
            {loadError ? <StaleBanner lastUpdatedAt={lastUpdatedAt} /> : null}

            {/* Trạng thái: câu trả lời cho "đơn đang ở bước nào?" */}
            <View style={styles.card}>
              <TripProgress status={status} towing={towFlow} />
              {renderHero()}
              {isCancelled && (
                <View>
                  <KeyValueRow label="Người hủy" value={cancelledByLabel} />
                  <KeyValueRow label="Thời gian hủy" value={formatDateTime(data.cancelledAt || (data as any).updatedAt)} num />
                  {data.bomWaitingMinutes != null && (
                    <KeyValueRow label="Thợ đã chờ tại chỗ" value={`${data.bomWaitingMinutes} phút`} num />
                  )}
                </View>
              )}
              {!!(data.cancelReason || data.bomReason) && (isCancelled || isDeclinedOrder || !!data.gasCompensationStatus) && (
                <View style={styles.reasonBox}>
                  <Txt variant="meta" tone="muted">{data.cancelReason ? 'Lý do' : 'Lý do thợ báo vắng mặt'}</Txt>
                  <Txt variant="body">{data.cancelReason || data.bomReason}</Txt>
                </View>
              )}
            </View>

            {/* Phản hồi của khách khi bị báo vắng mặt */}
            {!!data.customerCounterExplanation && (
              <Notice tone="warning" icon={MessageSquareQuote} title="Khách phản hồi">
                {data.customerCounterExplanation}
              </Notice>
            )}

            {/* Bồi hoàn tiền xăng */}
            {!!data.gasCompensationStatus && (
              <Notice
                tone={gasOk ? 'positive' : gasPending ? 'warning' : 'neutral'}
                icon={Fuel}
                title={
                  (data.gasCompensationStatus === 'AUTO_CREDITED'
                    ? 'Đã nhận bồi hoàn tiền xăng'
                    : gasPending
                      ? 'Chờ duyệt bồi hoàn tiền xăng (30%)'
                      : data.gasCompensationStatus === 'APPROVED'
                        ? 'Đã duyệt bồi hoàn tiền xăng'
                        : 'Không được bồi hoàn tiền xăng') +
                  (data.gasCompensationAmount ? ` · +${formatVnd(data.gasCompensationAmount)}` : '')
                }
              >
                {data.gasCompensationStatus === 'AUTO_CREDITED'
                  ? 'Khoản bồi hoàn 30% tiền xăng đã cộng vào ví tiền mặt của gara.'
                  : gasPending
                    ? 'Quản trị viên đang đối soát. Tiền vào ví tiền mặt ngay khi được duyệt.'
                    : data.gasCompensationStatus === 'APPROVED'
                      ? 'Quản trị viên đã xác minh và chuyển tiền vào ví tiền mặt của gara.'
                      : 'Yêu cầu bồi hoàn không được duyệt.'}
              </Notice>
            )}

            {/* Bản đồ: điểm khách (cam) và vị trí thợ (xanh) */}
            <View style={styles.mapCard}>
              {mapHtml ? (
                <RNWebView
                  ref={webRef}
                  originWhitelist={['*']}
                  source={{ html: mapHtml, baseUrl: 'https://cdn.jsdelivr.net/' }}
                  style={styles.map}
                  javaScriptEnabled
                  domStorageEnabled
                  startInLoadingState
                  mixedContentMode="always"
                  setSupportMultipleWindows={false}
                  onMessage={(e: any) => { try { const d = JSON.parse(e.nativeEvent.data); if (d?.type === 'log') console.log('[detail-map]', d.message); } catch { } }}
                  onLoadEnd={onMapLoadEnd}
                  androidLayerType={Platform.OS === 'android' ? 'hardware' : undefined}
                />
              ) : (
                <View style={[styles.map, styles.mapEmpty]}>
                  <MapPin size={24} color={C.iconFaint} strokeWidth={2} />
                  <Txt variant="meta" tone="faint">Đơn chưa có tọa độ để hiện bản đồ</Txt>
                </View>
              )}
              {mapHtml ? (
                <View style={styles.legend}>
                  <View style={styles.legendItem}>
                    <View style={[styles.legendDot, { backgroundColor: C.accent }]} />
                    <Txt variant="meta" tone="muted">Chỗ khách</Txt>
                  </View>
                  {data.rescuerLat != null && (
                    <View style={styles.legendItem}>
                      <View style={[styles.legendDot, { backgroundColor: C.info }]} />
                      <Txt variant="meta" tone="muted">Thợ cứu hộ</Txt>
                    </View>
                  )}
                </View>
              ) : null}
            </View>

            {/* Đánh giá của khách */}
            {Boolean(ratingData) && (
              <View style={styles.card}>
                <SectionHeader title="Khách đánh giá" />
                <View style={styles.ratingRow}>
                  <StarRow value={ratingData.stars || 0} size={20} />
                  <Txt variant="heading" num>{ratingData.stars || 0}/5</Txt>
                </View>
                {Boolean(ratingData.comment) && <Txt variant="body">{ratingData.comment}</Txt>}
                {ratingData.staffStars != null && (
                  <KeyValueRow label={`Thợ ${data.staff?.name || ''}`.trim()} value={`${ratingData.staffStars}/5`} num />
                )}
              </View>
            )}

            {/* Khách hàng */}
            <PeerCard
              role="Khách hàng"
              name={data.customer?.name || 'Khách hàng'}
              avatarUrl={data.customer?.avatarUrl}
              lines={[data.customer?.phone || 'Chưa có số điện thoại']}
              actions={
                <ContactActions
                  onMessage={() => openChat('CUSTOMER', data.customer?.name || 'Khách hàng', data.customer?.phone, 'Khách cần cứu hộ')}
                  onFreeCall={() => freeCall('CUSTOMER', data.customer?.name || 'Khách hàng')}
                  freeCallDisabled={!freeCallEnabled}
                  onCall={() => callPhone(data.customer?.phone)}
                  phone={data.customer?.phone}
                />
              }
            />

            {/* Thợ cứu hộ phụ trách */}
            {data.staff && (
              <PeerCard
                role="Thợ cứu hộ"
                name={data.staff.name || 'Thợ cứu hộ'}
                avatarUrl={data.staff.avatarUrl}
                plate={data.rescueVehicle?.licensePlate}
                lines={[data.staff.phone || 'Chưa có số điện thoại']}
                actions={
                  <ContactActions
                    onMessage={() => openChat('STAFF', data.staff?.name || 'Nhân viên', data.staff?.phone, 'Nhân viên cứu hộ')}
                    onFreeCall={() => freeCall('STAFF', data.staff?.name || 'Nhân viên')}
                    freeCallDisabled={!freeCallEnabled}
                    onCall={() => callPhone(data.staff?.phone)}
                    phone={data.staff.phone}
                  />
                }
              />
            )}

            {/* Xe & sự cố */}
            <View style={styles.card}>
              <SectionHeader title="Xe & sự cố" />
              <View>
                <KeyValueRow label="Loại xe" value={VEHICLE_LABEL[data.vehicleType || ''] || data.vehicleType} />
                {data.customerVehicle?.licensePlate ? (
                  <KeyValueRow label="Biển số" value={data.customerVehicle.licensePlate} num strong />
                ) : null}
                {data.customerVehicle?.brand ? (
                  <KeyValueRow
                    label="Hãng / dòng xe"
                    value={[data.customerVehicle.brand, data.customerVehicle.model].filter(Boolean).join(' ')}
                  />
                ) : null}
              </View>
              <View style={styles.symptom}>
                <Txt variant="meta" tone="muted">Sự cố khách mô tả</Txt>
                <Txt variant="body">{data.symptom || '—'}</Txt>
              </View>
              {(data.pickupAddress || data.locationNote) && (
                <View style={styles.address}>
                  <MapPin size={18} color={C.muted} strokeWidth={2.2} />
                  <View style={styles.flex}>
                    {data.pickupAddress ? <Txt variant="body">{data.pickupAddress}</Txt> : null}
                    {data.locationNote ? (
                      <Txt variant="meta" tone="muted">Ghi chú vị trí: {data.locationNote}</Txt>
                    ) : null}
                  </View>
                </View>
              )}
              {renderPhotos('Ảnh khách gửi', customerPhotos, 'cust', 'Khách không gửi ảnh.')}
            </View>

            {/* Báo giá & kiểm tra tại chỗ */}
            {!isCancelled || hasQuoteInfo ? (
              <View style={styles.card}>
                <View style={styles.sectionRow}>
                  <SectionHeader title="Báo giá" style={styles.flex} />
                  {data.quoteStatus === 'ACCEPTED' || data.quoteStatus === 'APPROVED' ? (
                    <StatusPill tone="positive" label="Khách đã duyệt" />
                  ) : data.quoteStatus === 'DECLINED' ? (
                    <StatusPill tone="negative" label="Khách từ chối" />
                  ) : data.quoteStatus === 'PENDING' ? (
                    <StatusPill tone="warning" label="Chờ khách duyệt" />
                  ) : null}
                </View>

                {hasQuoteInfo ? (
                  <>
                    <View>
                      <KeyValueRow
                        label="Phương án"
                        value={data.quoteType === 'TOW' || data.isTowing ? 'Kéo xe về gara' : 'Sửa tại chỗ'}
                        strong
                      />
                      {(data.quoteType === 'TOW' || data.isTowing) && !!data.towingReason && (
                        <KeyValueRow label="Lý do kéo xe" value={data.towingReason} />
                      )}
                    </View>

                    {!!data.repairItems && data.repairItems.length > 0 && (
                      <View style={styles.items}>
                        {data.repairItems.map((item, idx) => {
                          const rejected = item.status === 'REJECTED';
                          const pendingAtGarage = item.status === 'PENDING' && item.phase === 'AT_GARAGE';
                          return (
                            <View key={item.id || idx} style={styles.itemRow}>
                              <View style={styles.flex}>
                                <Txt variant="body" tone={rejected ? 'faint' : 'ink'} style={rejected && styles.strike}>
                                  {item.name}
                                </Txt>
                                <Txt variant="meta" tone="muted" num>
                                  {item.quantity || 1} × {formatVnd(item.price)}
                                </Txt>
                                {rejected ? (
                                  <Txt variant="label" tone="negative">Khách từ chối</Txt>
                                ) : pendingAtGarage ? (
                                  <Txt variant="label" tone="warning">Hạng mục phát sinh · chờ khách duyệt</Txt>
                                ) : null}
                              </View>
                              <Txt variant="body" num tone={rejected || pendingAtGarage ? 'faint' : 'ink'} style={styles.itemAmount}>
                                {formatVnd(item.amount ?? (item.price || 0) * (item.quantity || 1))}
                              </Txt>
                            </View>
                          );
                        })}
                        {/* Tổng lấy serviceFee của backend: không cộng dòng khách từ chối / phát sinh tại gara còn chờ duyệt */}
                        <KeyValueRow
                          label={`Tổng ${data.repairItems.length} hạng mục`}
                          value={formatVnd(data.quoteStatus === 'DECLINED' ? 0 : (data.serviceFee ?? 0))}
                          num
                          strong
                          style={styles.itemsTotal}
                        />
                      </View>
                    )}

                    {!!data.quoteNote && (
                      <View style={styles.symptom}>
                        <Txt variant="meta" tone="muted">Ghi chú của thợ</Txt>
                        <Txt variant="body">{data.quoteNote}</Txt>
                      </View>
                    )}

                    {renderPhotos('Ảnh hiện trường', diagnosisPhotos, 'diag', 'Thợ không gửi ảnh hiện trường.')}
                  </>
                ) : (
                  <Txt variant="body" tone="muted">Thợ sẽ gửi báo giá sau khi đến nơi và kiểm tra xe.</Txt>
                )}
              </View>
            ) : null}

            {/* Chi phí (đơn đã hủy không phát sinh hóa đơn) */}
            {!isCancelled && (
              <View style={styles.card}>
                <SectionHeader title="Chi phí" />
                {quoteDeclined ? (
                  <Notice tone="negative">
                    Khách từ chối báo giá. Chỉ thu phí di chuyển & kiểm tra, không có phí kéo xe hay sửa chữa.
                  </Notice>
                ) : null}
                <FeeBreakdown
                  lines={feeLines}
                  total={{
                    label: totalLabel,
                    amount: customerPays,
                    size: 'title',
                    hint: hasPaidDeposit ? `Gara nhận đủ ${formatVnd(orderTotal)} (gồm tiền cọc)` : undefined,
                  }}
                  footer={
                    <KeyValueRow
                      label="Hình thức thanh toán"
                      value={methodLabel}
                      valueTone={isPaid ? 'ink' : 'muted'}
                      style={styles.payRow}
                    />
                  }
                />
              </View>
            )}

            {/* Đối soát phí sử dụng ứng dụng: chỉ hiện khi chuyến đã xong, số lấy nguyên từ backend */}
            {data.commissionAmount != null && data.garageNetAmount != null && (
              <View style={styles.card}>
                <View style={styles.sectionRow}>
                  <SectionHeader title="Đối soát với ứng dụng" style={styles.flex} />
                  <StatusPill tone={isPaid ? 'positive' : 'warning'} label={isPaid ? 'Đã đối soát' : 'Dự kiến'} />
                </View>
                <View>
                  <KeyValueRow label="Tổng giá trị đơn" value={formatVnd(data.garageNetAmount + data.commissionAmount)} num />
                  <KeyValueRow
                    label={`Phí sử dụng ứng dụng (${data.commissionPercent ?? 15}%)`}
                    value={`−${formatVnd(data.commissionAmount)}`}
                    num
                  />
                </View>
                <View style={styles.netRow}>
                  <Txt variant="heading" style={styles.flex}>Gara thực nhận</Txt>
                  <Txt variant="title" num>{formatVnd(data.garageNetAmount)}</Txt>
                </View>
                <Txt variant="meta" tone="muted">
                  {isPaid
                    ? 'Phí đã trừ vào ví tín dụng của gara khi đơn thanh toán. Khách không trả khoản này.'
                    : 'Phí sẽ trừ vào ví tín dụng của gara khi khách thanh toán. Khách không trả khoản này.'}
                </Txt>
              </View>
            )}

            {/* Mốc thời gian */}
            <View style={styles.card}>
              <SectionHeader title="Mốc thời gian" />
              <View>
                <KeyValueRow label="Khách gửi yêu cầu" value={formatDateTime(data.createdAt)} num />
                {data.enRouteAt ? <KeyValueRow label="Thợ xuất phát" value={formatDateTime(data.enRouteAt)} num /> : null}
                {data.arrivedAt ? <KeyValueRow label="Thợ đến nơi" value={formatDateTime(data.arrivedAt)} num /> : null}
                {data.completedAt ? (
                  <KeyValueRow label={towFlow ? 'Gara sửa xong' : 'Hoàn tất'} value={formatDateTime(data.completedAt)} num strong />
                ) : null}
                {isCancelled ? (
                  <KeyValueRow
                    label={data.cancelledBy === 'CUSTOMER' ? 'Khách hủy' : 'Đơn bị hủy'}
                    value={formatDateTime(data.cancelledAt || (data as any).updatedAt)}
                    num
                    valueTone="negative"
                  />
                ) : null}
              </View>
            </View>
          </ScrollView>

          {/* Hành động theo trạng thái, luôn trong vùng ngón cái (DS-LAY-02) */}
          {showActionBar && (
            <StickyActionBar>
              {status === 'TOW_TO_GARAGE' && (
                <Button
                  label="Mở tiến độ sửa"
                  icon={Wrench}
                  onPress={() => {
                    router.push({
                      pathname: '/garage-owner/repair-progress',
                      params: {
                        id: String(data.id),
                        fromOwner: '1',
                        selectedServices: JSON.stringify(data.repairItems || []),
                      },
                    } as any);
                  }}
                />
              )}
              {isAwaitingPayment && (
                <>
                  <Button label="Khách trả tiền mặt" icon={Banknote} onPress={() => setCashModalVisible(true)} />
                  <Button label="Mở mã QR cho khách" icon={QrCode} variant="secondary" onPress={() => setQrModalVisible(true)} />
                </>
              )}
            </StickyActionBar>
          )}
        </>
      )}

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

      <PayOSQrModal
        visible={qrModalVisible}
        requestId={data?.id ?? null}
        orderCodeLabel={data?.code}
        fallbackAmount={data?.totalAmount ?? ((data?.rescueFee || 0) + (data?.towingFee || 0) + (data?.serviceFee || 0))}
        onClose={() => setQrModalVisible(false)}
        onPaid={(updated) => setData(updated)}
      />

      <ConfirmCashModal
        visible={cashModalVisible}
        requestId={data?.id ?? null}
        orderCode={data?.code}
        amount={data?.totalAmount ?? ((data?.rescueFee || 0) + (data?.towingFee || 0) + (data?.serviceFee || 0))}
        onClose={() => setCashModalVisible(false)}
        onConfirmed={(updated) => setData(updated)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.ground },
  flex: { flex: 1 },

  headerSafe: { backgroundColor: C.surface, borderBottomWidth: 1, borderBottomColor: C.border },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: S.sm, paddingVertical: S.xs, gap: S.xs },
  backBtn: { width: HIT.min, height: HIT.min, borderRadius: R.pill, alignItems: 'center', justifyContent: 'center' },
  headerTitleWrap: { flex: 1, alignItems: 'center' },

  scroll: { flex: 1 },
  body: { padding: LAYOUT.gutter, gap: S.md, paddingBottom: S.xxl },
  skelGap: { marginTop: S.md },

  card: {
    backgroundColor: C.surface,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: R.card,
    padding: LAYOUT.cardPad,
    gap: S.md,
  },
  block: { gap: S.sm },
  sectionRow: { flexDirection: 'row', alignItems: 'center', gap: S.sm },
  reasonBox: { backgroundColor: C.ground, borderRadius: R.field, padding: S.md, gap: 2 },

  mapCard: {
    backgroundColor: C.surface,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: R.card,
    overflow: 'hidden',
  },
  map: { width: '100%', height: 220, backgroundColor: C.sunken },
  mapEmpty: { alignItems: 'center', justifyContent: 'center', gap: S.sm, height: 120 },
  legend: { flexDirection: 'row', gap: S.lg, paddingHorizontal: S.lg, paddingVertical: S.md },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: S.xs + 2 },
  legendDot: { width: 10, height: 10, borderRadius: R.pill },

  ratingRow: { flexDirection: 'row', alignItems: 'center', gap: S.sm },

  symptom: { backgroundColor: C.ground, borderRadius: R.field, padding: S.md, gap: 2 },
  address: { flexDirection: 'row', alignItems: 'flex-start', gap: S.sm },

  photoRow: { gap: S.sm },
  photoThumb: { width: 88, height: 88, borderRadius: R.field, backgroundColor: C.sunken },

  items: { borderTopWidth: 1, borderTopColor: C.rule },
  itemRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: S.md,
    paddingVertical: S.sm + 2,
    borderBottomWidth: 1,
    borderBottomColor: C.rule,
  },
  itemAmount: { textAlign: 'right', flexShrink: 0 },
  itemsTotal: { paddingTop: S.sm },
  strike: { textDecorationLine: 'line-through' },

  payRow: { marginTop: S.sm },
  netRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.md,
    paddingTop: S.md,
    borderTopWidth: 1,
    borderTopColor: C.border,
  },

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
