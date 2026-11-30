import { RefObject, useCallback, useEffect, useState } from 'react';
import * as Location from 'expo-location';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import type { WebView, WebViewMessageEvent } from 'react-native-webview';
import type { LatLng } from './routeGeometry';
import { useRouteTracker } from './useRouteTracker';
import { rescueApi } from '../api/rescueApi';

const KEEP_AWAKE_TAG = 'rescue-navigation';
const GPS_OPTIONS: Location.LocationOptions = {
  accuracy: Location.Accuracy.BestForNavigation,
  timeInterval: 100,
  distanceInterval: 0,
};

interface Options {
  webRef: RefObject<WebView | null>;
  /** ID của đơn cứu hộ đang thực hiện để đẩy GPS thời gian thực lên Database */
  requestId?: number | null;
  /** null thì không có lộ trình, bản đồ xoá đường đang vẽ. */
  destination: LatLng | null;
  /** Điểm xuất phát cho tuyến đầu tiên, khi chưa bật dẫn đường. */
  origin: LatLng | null;
  vehicle: 'car' | 'bike';
  /** Bật camera bám xe và GPS tần suất cao. */
  navigating: boolean;
}

/** Dẫn đường cho nhân viên: GPS của máy, camera bám xe, giữ màn hình sáng. */
export function useRescueNavigation({ webRef, requestId, destination, origin, vehicle, navigating }: Options) {
  const { routeInfo, route, pushFix, callMap, onMapLoadEnd: resendToMap } = useRouteTracker({
    webRef,
    destination,
    origin,
    vehicle,
  });
  const [following, setFollowing] = useState(true);
  const hasDestination = destination != null;

  useEffect(() => {
    if (!navigating || !hasDestination) return;
    let cancelled = false;
    let sub: Location.LocationSubscription | null = null;
    let headingSub: Location.LocationSubscription | null = null;
    let latestHeading: number | null = null;
    let lastFixRef: { lat: number; lng: number; speed?: number | null; accuracy?: number | null } | null = null;
    activateKeepAwakeAsync(KEEP_AWAKE_TAG).catch(() => { });

    const onHeading = (h: Location.LocationHeadingObject) => {
      if (cancelled) return;
      const deg = h.trueHeading >= 0 ? h.trueHeading : h.magHeading;
      if (deg >= 0) {
        latestHeading = deg;
        if (lastFixRef) {
          pushFix({
            ...lastFixRef,
            heading: deg,
            timestamp: Date.now(),
          });
        }
      }
    };

    const onFix = (pos: Location.LocationObject) => {
      if (cancelled) return;
      const heading = (pos.coords.heading != null && pos.coords.heading >= 0)
        ? pos.coords.heading
        : (latestHeading ?? null);

      lastFixRef = {
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
        speed: pos.coords.speed,
        accuracy: pos.coords.accuracy,
      };

      pushFix({
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
        heading,
        speed: pos.coords.speed,
        accuracy: pos.coords.accuracy,
        timestamp: pos.timestamp,
      });
      if (requestId) {
        rescueApi.updateLocation(requestId, pos.coords.latitude, pos.coords.longitude).catch(() => { });
      }
    };

    (async () => {
      try {
        const { status } = await Location.requestForegroundPermissionsAsync();
        if (status !== 'granted' || cancelled) return;
        callMap('setNavMode', 'follow');
        callMap('setFollow', true);
        const watch = await Location.watchPositionAsync(GPS_OPTIONS, onFix);
        if (cancelled) watch.remove();
        else sub = watch;

        try {
          const hWatch = await Location.watchHeadingAsync(onHeading);
          if (cancelled) hWatch.remove();
          else headingSub = hWatch;
        } catch {
          // Nếu máy không có cảm biến la bàn, hệ thống tự động dựa vào chuyển động GPS
        }
      } catch { }
    })();

    return () => {
      cancelled = true;
      sub?.remove();
      headingSub?.remove();
      deactivateKeepAwake(KEEP_AWAKE_TAG).catch(() => { });
      callMap('setNavMode', 'overview');
    };
  }, [navigating, hasDestination, callMap, pushFix, requestId]);

  const recenter = useCallback(() => {
    setFollowing(true);
    callMap('setFollow', true);
  }, [callMap]);

  const onMapMessage = useCallback((event: WebViewMessageEvent) => {
    try {
      const msg = JSON.parse(event.nativeEvent.data);
      if (msg?.type === 'follow') setFollowing(!!msg.value);
    } catch { }
  }, []);

  /** Trang mới tải thì camera luôn bám xe. */
  const onMapLoadEnd = useCallback(() => {
    resendToMap();
    setFollowing(true);
  }, [resendToMap]);

  return { routeInfo, route, following, recenter, onMapMessage, onMapLoadEnd };
}
