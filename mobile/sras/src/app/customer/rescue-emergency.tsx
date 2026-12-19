import { useEffect, useRef, useState, useMemo } from 'react';
import {
  View,
  Pressable,
  TextInput,
  StyleSheet,
  StatusBar,
  Platform,
  ActivityIndicator,
  ScrollView,
  Keyboard,
  Animated,
  Linking,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { WebView } from 'react-native-webview';
import {
  Search,
  Crosshair,
  MapPin,
  X,
  Check,
  Clock,
  AlertTriangle,
  Maximize2,
  Minimize2,
  Store,
  LocateOff,
} from 'lucide-react-native';
import * as Location from 'expo-location';
import { GOONG_MAPTILES_KEY } from '../../config/goong';
import { goongApi, GoongPrediction } from '../../api/goongApi';
import { rescueApi } from '../../api/rescueApi';
import { C, E, HIT, INPUT_TEXT, R, S } from '@/theme/tokens';
import { Button, ErrorState, Notice, Skeleton, StepHeader, Txt, rescueStepTotal } from '@/components/rescue';

const RNWebView = WebView as any;

const FAR_THRESHOLD_M = 200; // cảnh báo khi ghim lệch GPS thực quá mức này

// Vị trí mặc định dự phòng (Đà Nẵng) nếu không đọc được GPS và không có param
const DEFAULT = { lat: 16.0678, lng: 108.2208 };

type RecentLoc = { address: string; lat: number; lng: number };

// Khoảng cách Haversine (mét) giữa 2 điểm.
function distanceM(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const R = 6371000;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const la1 = (a.lat * Math.PI) / 180;
  const la2 = (b.lat * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// Bản đồ goong-js trong WebView. Khởi tạo trực tiếp theo toạ độ ban đầu (GPS hoặc param).
function buildMapHtml(initLat: number, initLng: number) {
  return `<!DOCTYPE html>
<html>
<head>
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
  <link href="https://cdn.jsdelivr.net/npm/@goongmaps/goong-js@1.0.9/dist/goong-js.css" rel="stylesheet" />
  <style>
    html, body, #map { height: 100%; margin: 0; padding: 0; background: ${C.skeleton}; }
    .goongmaps-ctrl-bottom-left, .goongmaps-ctrl-bottom-right { font-size: 9px; }
  </style>
</head>
<body>
  <div id="map"></div>
  <script src="https://cdn.jsdelivr.net/npm/@goongmaps/goong-js@1.0.9/dist/goong-js.js"></script>
  <script>
    function post(o){ if(window.ReactNativeWebView){ window.ReactNativeWebView.postMessage(JSON.stringify(o)); } }
    window.onerror = function(m){ post({ type:'log', message:'js-error: '+m }); };
    if (typeof goongjs === 'undefined') {
      post({ type:'maperror', message:'goong-js CDN chưa tải được.' });
    } else {
      goongjs.accessToken = '${GOONG_MAPTILES_KEY}';
      var map = new goongjs.Map({
        container: 'map',
        style: 'https://tiles.goong.io/assets/goong_map_web.json',
        center: [${initLng}, ${initLat}],
        zoom: 16,
      });
      window.__map = map;
      map.on('error', function(e){ post({ type:'maperror', message: (e && e.error ? e.error.message : 'unknown') }); });
      // resize() cũng bắn movestart/moveend dù tâm không đổi → đánh dấu để không nhấc ghim
      // và không báo idle trùng (tránh vòng lặp: đổi chiều cao sheet → resize → reverse → đổi chiều cao).
      window.__resize = function(){ map.resize({ fromResize: true }); };
      var lastSent = null;
      map.on('movestart', function(e){ if (!e || !e.fromResize) post({ type:'drag' }); });
      function sendIdle(){
        var c = map.getCenter();
        if (lastSent && Math.abs(c.lat - lastSent.lat) < 1e-6 && Math.abs(c.lng - lastSent.lng) < 1e-6) {
          post({ type:'settle' });
          return;
        }
        lastSent = { lat: c.lat, lng: c.lng };
        post({ type:'idle', lat:c.lat, lng:c.lng });
      }
      map.on('moveend', sendIdle);
      map.on('load', function(){ sendIdle(); setTimeout(window.__resize, 300); });
      window.addEventListener('resize', window.__resize);
      window.recenter = function(la, ln){ map.flyTo({ center:[ln, la], zoom:17, essential:true }); };
      window.zoomIn = function(){ map.zoomIn(); };
      window.zoomOut = function(){ map.zoomOut(); };
    }
  </script>
</body>
</html>`;
}

export default function RescueLocationScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{
    lat?: string;
    lng?: string;
    address?: string;
    mode?: string;
    prefilledVehicle?: string;
    prefilledVehicleId?: string;
    prefilledModel?: string;
    prefilledIssue?: string;
    prefilledNote?: string;
    // Từ màn chẩn đoán AI: mô tả gốc, kết quả chẩn đoán (JSON) và ảnh đã tải lên (JSON) — chỉ chuyển tiếp
    prefilledSymptom?: string;
    prefilledAi?: string;
    prefilledPhotos?: string;
    garageId?: string;
    garageName?: string;
  }>();
  const webRef = useRef<WebView>(null);

  // Ưu tiên toạ độ truyền từ màn hình trước (hoặc mặc định nếu chưa có)
  const initialCoord = useMemo(() => {
    const pLat = params.lat ? parseFloat(params.lat) : NaN;
    const pLng = params.lng ? parseFloat(params.lng) : NaN;
    if (!isNaN(pLat) && !isNaN(pLng)) {
      return { lat: pLat, lng: pLng };
    }
    return DEFAULT;
  }, [params.lat, params.lng]);

  const [mapKey, setMapKey] = useState(0);
  const [mapError, setMapError] = useState(false);

  const [coord, setCoord] = useState(initialCoord);
  const [address, setAddress] = useState(params.address || '');
  const [reverseLoading, setReverseLoading] = useState(false);

  const [query, setQuery] = useState('');
  const [predictions, setPredictions] = useState<GoongPrediction[]>([]);
  const [searching, setSearching] = useState(false);
  // Đã tìm xong mà không có gợi ý nào (hoặc lỗi mạng) → báo cho người dùng thay vì im lặng.
  const [acEmpty, setAcEmpty] = useState(false);

  const [locating, setLocating] = useState(false);
  const [permDenied, setPermDenied] = useState(false);
  // Đã cấp quyền nhưng không đọc được GPS → báo để khách tự kéo ghim (bản đồ đang ở vị trí mặc định).
  const [gpsFailed, setGpsFailed] = useState(false);

  // Chế độ mở rộng bản đồ để nhìn rõ mọi con đường xung quanh
  const [isExpandedMap, setIsExpandedMap] = useState(false);

  // Vị trí đã từng đặt cứu hộ (từ lịch sử thật, không bịa).
  const [recent, setRecent] = useState<RecentLoc[]>([]);

  const acTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rvTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const skipNextAc = useRef(false);
  const skipNextReverse = useRef(false);
  const lastReversed = useRef<{ lat: number; lng: number } | null>(null);
  const rvSeq = useRef(0);
  const gpsRef = useRef<{ lat: number; lng: number } | null>(null);
  // Chặn bấm "Xác nhận" 2 lần liên tiếp (push 2 màn mô tả).
  const confirmAt = useRef(0);

  // Hiệu ứng "thả ghim": nhấc lên khi kéo, nảy nhẹ khi dừng.
  const pinLift = useRef(new Animated.Value(0)).current;
  const liftPin = () =>
    Animated.spring(pinLift, { toValue: -12, useNativeDriver: true, speed: 20, bounciness: 0 }).start();
  const dropPin = () =>
    Animated.spring(pinLift, { toValue: 0, useNativeDriver: true, speed: 14, bounciness: 12 }).start();

  // Nạp lịch sử → gom vị trí đã đặt (dedup theo địa chỉ), lấy 3 mục gần nhất.
  useEffect(() => {
    (async () => {
      try {
        const list = await rescueApi.mine();
        const seen = new Set<string>();
        const locs: RecentLoc[] = [];
        for (const r of list) {
          const addr = (r.pickupAddress ?? '').trim();
          if (!addr) continue; // chỉ hiển thị mục có địa chỉ thật
          const key = addr.toLowerCase();
          if (seen.has(key)) continue;
          seen.add(key);
          locs.push({ address: addr, lat: r.pickupLat, lng: r.pickupLng });
          if (locs.length >= 3) break;
        }
        setRecent(locs);
      } catch {
        /* không có lịch sử → ẩn khối này */
      }
    })();
  }, []);

  // Gõ search → Goong autocomplete (debounce 350ms).
  useEffect(() => {
    if (skipNextAc.current) {
      skipNextAc.current = false;
      return;
    }
    if (acTimer.current) clearTimeout(acTimer.current);
    const q = query.trim();
    setAcEmpty(false);
    if (q.length < 2) {
      setPredictions([]);
      setSearching(false);
      return;
    }
    setSearching(true);
    acTimer.current = setTimeout(async () => {
      try {
        const list = await goongApi.autocomplete(q, coord);
        setPredictions(list);
        setAcEmpty(list.length === 0);
      } catch {
        setPredictions([]);
        setAcEmpty(true);
      } finally {
        setSearching(false);
      }
    }, 350);
    return () => {
      if (acTimer.current) clearTimeout(acTimer.current);
    };
  }, [query]);

  // Ghim dừng → reverse geocode ra tên đường (skeleton trong lúc chờ).
  const reverseFor = (lat: number, lng: number) => {
    if (skipNextReverse.current) {
      skipNextReverse.current = false;
      lastReversed.current = { lat, lng };
      return;
    }
    // Cùng một điểm (vd. GPS trả về rồi bản đồ báo idle lại) → không gọi lại.
    if (lastReversed.current && distanceM(lastReversed.current, { lat, lng }) < 1) return;
    lastReversed.current = { lat, lng };
    if (rvTimer.current) clearTimeout(rvTimer.current);
    const seq = ++rvSeq.current;
    setReverseLoading(true);
    rvTimer.current = setTimeout(async () => {
      try {
        const addr = await goongApi.reverseGeocode(lat, lng);
        if (seq === rvSeq.current && addr) setAddress(addr);
      } catch {
        /* giữ địa chỉ cũ */
      } finally {
        // Chỉ request mới nhất được tắt loading, tránh nháy khi request cũ về muộn.
        if (seq === rvSeq.current) setReverseLoading(false);
      }
    }, 600);
  };

  const onMessage = (e: any) => {
    try {
      const d = JSON.parse(e.nativeEvent.data);
      if (d.type === 'log') {
        console.log('[map]', d.message);
        return;
      }
      if (d.type === 'maperror') {
        console.log('[map] error', d.message);
        setMapError(true);
        return;
      }
      if (d.type === 'drag') {
        liftPin();
        return;
      }
      if (d.type === 'settle') {
        dropPin();
        return;
      }
      if (d.type === 'idle' && typeof d.lat === 'number' && typeof d.lng === 'number') {
        dropPin();
        setCoord({ lat: d.lat, lng: d.lng });
        reverseFor(d.lat, d.lng);
      }
    } catch {}
  };

  const onSelectPrediction = async (p: GoongPrediction) => {
    Keyboard.dismiss();
    setPredictions([]);
    skipNextAc.current = true;
    setQuery(p.mainText);
    try {
      const place = await goongApi.placeDetail(p.placeId);
      if (place) {
        skipNextReverse.current = true; // đã có địa chỉ đầy đủ
        setCoord({ lat: place.lat, lng: place.lng });
        setAddress(place.address || p.description);
        webRef.current?.injectJavaScript(`window.recenter && window.recenter(${place.lat}, ${place.lng}); true;`);
      }
    } catch {}
  };

  const onSelectRecent = (r: RecentLoc) => {
    skipNextReverse.current = true;
    setCoord({ lat: r.lat, lng: r.lng });
    setAddress(r.address);
    webRef.current?.injectJavaScript(`window.recenter && window.recenter(${r.lat}, ${r.lng}); true;`);
  };

  // Lấy GPS thật → recenter + set toạ độ.
  const locateMe = async () => {
    try {
      setLocating(true);
      const { status, canAskAgain } = await Location.requestForegroundPermissionsAsync();
      if (status !== 'granted') {
        setPermDenied(true);
        if (!canAskAgain) Linking.openSettings();
        return;
      }
      setPermDenied(false);
      const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
      const lat = pos.coords.latitude;
      const lng = pos.coords.longitude;
      gpsRef.current = { lat, lng };
      setGpsFailed(false);
      setCoord({ lat, lng });
      reverseFor(lat, lng);
      webRef.current?.injectJavaScript(`window.recenter && window.recenter(${lat}, ${lng}); true;`);
    } catch {
      // Người dùng vẫn kéo map thủ công được — nhưng phải nói cho họ biết.
      setGpsFailed(true);
    } finally {
      setLocating(false);
    }
  };

  // Mặc định luôn lấy GPS hiện tại ngay khi vào màn hình
  useEffect(() => {
    locateMe();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Tự động resize lại canvas bản đồ khi phóng to hoặc thu nhỏ
  useEffect(() => {
    const t = setTimeout(() => {
      webRef.current?.injectJavaScript('if(window.__resize){ window.__resize(); } true;');
    }, 180);
    return () => clearTimeout(t);
  }, [isExpandedMap]);

  const reloadMap = () => {
    setMapError(false);
    setMapKey((k) => k + 1);
  };

  const onConfirm = () => {
    const now = Date.now();
    if (now - confirmAt.current < 1000) return;
    confirmAt.current = now;
    router.push({
      pathname: '/customer/rescue-describe',
      params: {
        lat: coord.lat.toFixed(6),
        lng: coord.lng.toFixed(6),
        address,
        mode: params.mode || 'EMERGENCY',
        resetKey: String(Date.now()),
        prefilledVehicle: params.prefilledVehicle,
        prefilledVehicleId: params.prefilledVehicleId,
        prefilledModel: params.prefilledModel,
        prefilledIssue: params.prefilledIssue,
        prefilledNote: params.prefilledNote,
        prefilledSymptom: params.prefilledSymptom,
        prefilledAi: params.prefilledAi,
        prefilledPhotos: params.prefilledPhotos,
        garageId: params.garageId,
        garageName: params.garageName,
      },
    } as any);
  };

  const farFromGps = gpsRef.current ? distanceM(coord, gpsRef.current) > FAR_THRESHOLD_M : false;
  const stepTotal = rescueStepTotal(params.mode || 'EMERGENCY');

  const mapHtml = useMemo(() => {
    return buildMapHtml(initialCoord.lat, initialCoord.lng);
  }, [initialCoord.lat, initialCoord.lng]);

  return (
    <View style={styles.root}>
      <StatusBar barStyle="dark-content" />

      {/* MAP */}
      <View style={styles.mapRegion}>
        {mapError ? (
          <View style={styles.mapFallback}>
            <ErrorState title="Không tải được bản đồ" onRetry={reloadMap} />
          </View>
        ) : (
          <RNWebView
            key={mapKey}
            ref={webRef}
            originWhitelist={['*']}
            source={{ html: mapHtml, baseUrl: 'https://cdn.jsdelivr.net/' }}
            style={styles.map}
            javaScriptEnabled
            domStorageEnabled
            onMessage={onMessage}
            startInLoadingState
            mixedContentMode="always"
            setSupportMultipleWindows={false}
            onError={() => setMapError(true)}
            onHttpError={(e: any) => {
              if (e.nativeEvent.statusCode >= 500) setMapError(true);
            }}
            onLoadEnd={() => {
              let js = 'setTimeout(function(){ if(window.__resize){ window.__resize(); } }, 150);';
              const target = gpsRef.current || (params.lat && params.lng ? initialCoord : null);
              if (target) js += `window.recenter && window.recenter(${target.lat}, ${target.lng});`;
              webRef.current?.injectJavaScript(js + ' true;');
            }}
            androidLayerType={Platform.OS === 'android' ? 'hardware' : undefined}
          />
        )}

        {/* Top overlay: header bước + ô tìm địa chỉ */}
        <SafeAreaView edges={['top']} style={styles.topSafe} pointerEvents="box-none">
          <StepHeader
            variant="floating"
            step={1}
            total={stepTotal}
            title="Bạn đang ở đâu?"
            onBack={() => router.back()}
          />

          {!mapError && (
            <View style={styles.searchWrap}>
              <View style={styles.searchBar}>
                <Search size={20} color={C.muted} strokeWidth={2.2} />
                <TextInput
                  placeholder="Tìm địa chỉ, tên đường..."
                  placeholderTextColor={C.faint}
                  value={query}
                  onChangeText={setQuery}
                  style={styles.searchInput}
                  returnKeyType="search"
                  accessibilityLabel="Tìm địa chỉ cứu hộ"
                />
                {searching ? (
                  <ActivityIndicator size="small" color={C.accent} />
                ) : query.length > 0 ? (
                  <Pressable
                    onPress={() => {
                      setQuery('');
                      setPredictions([]);
                      setAcEmpty(false);
                    }}
                    hitSlop={12}
                    accessibilityRole="button"
                    accessibilityLabel="Xóa nội dung tìm kiếm"
                    style={styles.clearBtn}
                  >
                    <X size={18} color={C.muted} strokeWidth={2.4} />
                  </Pressable>
                ) : null}
              </View>

              {predictions.length > 0 && (
                <ScrollView style={styles.suggestBox} keyboardShouldPersistTaps="handled" nestedScrollEnabled>
                  {predictions.map((p) => (
                    <Pressable
                      key={p.placeId}
                      style={({ pressed }) => [styles.suggestRow, pressed && styles.rowPressed]}
                      onPress={() => onSelectPrediction(p)}
                      accessibilityRole="button"
                    >
                      <MapPin size={18} color={C.accent} strokeWidth={2.2} />
                      <View style={styles.flex1}>
                        <Txt variant="body" numberOfLines={1} style={styles.semibold}>
                          {p.mainText}
                        </Txt>
                        {!!p.secondaryText && (
                          <Txt variant="meta" tone="muted" numberOfLines={1}>
                            {p.secondaryText}
                          </Txt>
                        )}
                      </View>
                    </Pressable>
                  ))}
                </ScrollView>
              )}

              {acEmpty && !searching && predictions.length === 0 && (
                <View style={styles.suggestEmpty}>
                  <Txt variant="meta" tone="muted">
                    Không tìm thấy địa chỉ. Thử gõ tên đường khác hoặc kéo bản đồ để đặt ghim.
                  </Txt>
                </View>
              )}
            </View>
          )}
        </SafeAreaView>

        {/* Ghim cố định ở tâm (Grab-style), có hiệu ứng thả ghim */}
        {!mapError && (
          <View style={styles.pinOverlay} pointerEvents="none">
            <Animated.View style={{ transform: [{ translateY: pinLift }], alignItems: 'center' }}>
              <View style={styles.pinHead}>
                <MapPin size={18} color={C.onFill} strokeWidth={2.6} />
              </View>
              <View style={styles.pinStem} />
            </Animated.View>
            <View style={styles.pinShadow} />
          </View>
        )}

        {/* Nút nổi: mở rộng bản đồ + định vị GPS (zoom bằng hai ngón tay) */}
        {!mapError && (
          <View style={styles.fabStack} pointerEvents="box-none">
            <Pressable
              style={({ pressed }) => [styles.fab, pressed && styles.fabPressed]}
              onPress={() => setIsExpandedMap((prev) => !prev)}
              accessibilityRole="button"
              accessibilityLabel={isExpandedMap ? 'Thu nhỏ bản đồ' : 'Mở rộng bản đồ'}
            >
              {isExpandedMap ? (
                <Minimize2 size={22} color={C.ink} strokeWidth={2.2} />
              ) : (
                <Maximize2 size={22} color={C.ink} strokeWidth={2.2} />
              )}
            </Pressable>

            <Pressable
              style={({ pressed }) => [styles.fab, pressed && styles.fabPressed]}
              onPress={locateMe}
              disabled={locating}
              accessibilityRole="button"
              accessibilityLabel="Về vị trí hiện tại của tôi"
              accessibilityState={{ busy: locating }}
            >
              {locating ? (
                <ActivityIndicator size="small" color={C.accent} />
              ) : (
                <Crosshair size={24} color={C.accent} strokeWidth={2.4} />
              )}
            </Pressable>
          </View>
        )}
      </View>

      {/* BOTTOM SECTION: THU GỌN / MỞ RỘNG BẢN ĐỒ */}
      {isExpandedMap ? (
        /* Chế độ MỞ RỘNG BẢN ĐỒ: dock gọn ở đáy, bản đồ chiếm gần trọn màn hình */
        <SafeAreaView edges={['bottom']} style={styles.dock}>
          <View style={styles.dockAddrRow}>
            <MapPin size={20} color={C.accent} strokeWidth={2.4} />
            <View style={styles.flex1}>
              {reverseLoading && !address ? (
                <Skeleton width="70%" height={14} style={styles.dockSkeleton} />
              ) : (
                <Txt variant="body" numberOfLines={1} style={styles.semibold}>
                  {address || 'Vị trí ghim trên bản đồ'}
                </Txt>
              )}
            </View>
          </View>

          <View style={styles.dockBtnRow}>
            <Button
              label="Thu nhỏ"
              icon={Minimize2}
              variant="secondary"
              fullWidth={false}
              onPress={() => setIsExpandedMap(false)}
            />
            <Button label="Xác nhận vị trí" icon={Check} onPress={onConfirm} style={styles.flex1} />
          </View>
        </SafeAreaView>
      ) : (
        /* Chế độ BÌNH THƯỜNG: sheet chi tiết */
        <SafeAreaView edges={['bottom']} style={styles.sheet}>
          <Pressable
            style={styles.handleWrap}
            onPress={() => setIsExpandedMap(true)}
            accessibilityRole="button"
            accessibilityLabel="Mở rộng bản đồ"
          >
            <View style={styles.handle} />
          </Pressable>

          <View style={styles.sheetBody}>
            {params.garageName ? (
              <Notice tone="neutral" icon={Store} title={`Gửi tới gara ${params.garageName}`} />
            ) : null}

            {permDenied && (
              <Notice
                tone="warning"
                icon={MapPin}
                title="Bật quyền vị trí để gara tìm thấy bạn nhanh hơn"
                action={{ label: 'Cho phép', onPress: locateMe }}
              />
            )}

            {gpsFailed && !permDenied && (
              <Notice
                tone="warning"
                icon={LocateOff}
                title="Không lấy được vị trí hiện tại"
                action={{ label: 'Thử lại', onPress: locateMe }}
              >
                Kéo bản đồ để đặt ghim đúng chỗ bạn đang đứng.
              </Notice>
            )}

            {/* Tên đường */}
            <View style={styles.addrRow}>
              <MapPin size={24} color={C.accent} strokeWidth={2.4} style={styles.addrIcon} />
              <View style={styles.flex1}>
                <Txt variant="meta" tone="muted">
                  Điểm cứu hộ
                </Txt>
                {/* Chiều cao cố định: skeleton ↔ chữ không làm sheet co giãn (bản đồ resize theo). */}
                <View style={styles.addrBody}>
                  {reverseLoading && !address ? (
                    <View style={styles.skeletonWrap}>
                      <Skeleton width="82%" height={14} />
                      <Skeleton width="55%" height={14} />
                    </View>
                  ) : (
                    <Txt variant="heading" numberOfLines={2}>
                      {address || 'Kéo bản đồ để đặt ghim đúng vị trí của bạn'}
                    </Txt>
                  )}
                </View>
              </View>
            </View>

            {farFromGps && (
              <Notice tone="warning" icon={AlertTriangle}>
                Vị trí bạn chọn khá xa chỗ bạn đang đứng — kiểm tra lại nhé.
              </Notice>
            )}

            {/* Vị trí đã từng đặt cứu hộ */}
            {recent.length > 0 && (
              <View>
                <Txt variant="meta" tone="muted" style={styles.recentLabel}>
                  Đã đặt gần đây
                </Txt>
                {recent.map((r, i) => (
                  <Pressable
                    key={`${r.lat},${r.lng},${i}`}
                    style={({ pressed }) => [styles.recentRow, pressed && styles.rowPressed]}
                    onPress={() => onSelectRecent(r)}
                    accessibilityRole="button"
                    accessibilityLabel={`Chọn địa chỉ ${r.address}`}
                  >
                    <Clock size={18} color={C.muted} strokeWidth={2.2} />
                    <Txt variant="body" numberOfLines={1} style={styles.flex1}>
                      {r.address}
                    </Txt>
                  </Pressable>
                ))}
              </View>
            )}

            <Button label="Xác nhận vị trí" icon={Check} onPress={onConfirm} />
          </View>
        </SafeAreaView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.ground },
  flex1: { flex: 1 },
  semibold: { fontWeight: '600' },

  mapRegion: { flex: 1, position: 'relative' },
  map: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: C.skeleton },
  mapFallback: { flex: 1, justifyContent: 'center', paddingHorizontal: S.lg, backgroundColor: C.ground },

  /* Top overlay */
  topSafe: { position: 'absolute', top: 0, left: 0, right: 0 },
  searchWrap: { paddingHorizontal: S.lg, marginTop: S.md },
  searchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.sm + 2,
    backgroundColor: C.surface,
    borderRadius: R.field,
    paddingLeft: S.md,
    paddingRight: S.xs,
    minHeight: 52,
    ...E.e1,
  },
  searchInput: { flex: 1, ...INPUT_TEXT, paddingVertical: S.sm },
  clearBtn: { width: HIT.min, height: HIT.min, alignItems: 'center', justifyContent: 'center' },
  suggestBox: { maxHeight: 260, marginTop: S.sm, borderRadius: R.field, backgroundColor: C.surface, ...E.e1 },
  suggestRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.md,
    paddingHorizontal: S.md,
    minHeight: 56,
    paddingVertical: S.sm,
    borderBottomWidth: 1,
    borderBottomColor: C.rule,
  },
  suggestEmpty: {
    marginTop: S.sm,
    borderRadius: R.field,
    backgroundColor: C.surface,
    padding: S.md,
    ...E.e1,
  },
  rowPressed: { backgroundColor: C.sunken },

  /* Center pin */
  pinOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pinHead: {
    width: 40,
    height: 40,
    borderRadius: R.pill,
    backgroundColor: C.accent,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 3,
    borderColor: C.surface,
    ...E.e1,
  },
  pinStem: { width: 3, height: 14, backgroundColor: C.accent },
  pinShadow: { width: 12, height: 4, borderRadius: R.pill, backgroundColor: C.scrim, opacity: 0.4, marginTop: 2 },

  /* Nút nổi */
  fabStack: { position: 'absolute', right: S.lg, bottom: S.lg, alignItems: 'center', gap: S.md },
  fab: {
    width: 48,
    height: 48,
    borderRadius: R.pill,
    backgroundColor: C.surface,
    alignItems: 'center',
    justifyContent: 'center',
    ...E.e1,
  },
  fabPressed: { backgroundColor: C.sunken },

  /* Sheet thường */
  sheet: {
    backgroundColor: C.surface,
    borderTopLeftRadius: R.sheet,
    borderTopRightRadius: R.sheet,
    paddingHorizontal: S.lg,
    ...E.e2,
  },
  handleWrap: { height: HIT.min, alignItems: 'center', justifyContent: 'center' },
  handle: { width: 40, height: 5, borderRadius: R.pill, backgroundColor: C.borderStrong },
  sheetBody: { gap: S.md, paddingBottom: S.sm },

  addrRow: { flexDirection: 'row', alignItems: 'flex-start', gap: S.md },
  addrIcon: { marginTop: S.md },
  addrBody: { height: 46, marginTop: 2 }, // = 2 dòng × lineHeight 22 (heading) + 2
  skeletonWrap: { marginTop: S.xs, gap: S.sm },

  recentLabel: { marginBottom: S.xs },
  recentRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.md,
    minHeight: 48,
    borderBottomWidth: 1,
    borderBottomColor: C.rule,
  },

  /* Dock khi mở rộng bản đồ */
  dock: {
    backgroundColor: C.surface,
    borderTopLeftRadius: R.sheet,
    borderTopRightRadius: R.sheet,
    paddingHorizontal: S.lg,
    paddingTop: S.md,
    paddingBottom: S.sm,
    ...E.e2,
  },
  dockAddrRow: { flexDirection: 'row', alignItems: 'center', gap: S.sm + 2, marginBottom: S.md, minHeight: 24 },
  // Cao bằng 1 dòng body (22) để skeleton ↔ chữ không làm dock co giãn.
  dockSkeleton: { marginVertical: 4 },
  dockBtnRow: { flexDirection: 'row', alignItems: 'center', gap: S.sm + 2 },
});
