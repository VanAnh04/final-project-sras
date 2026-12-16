import { useEffect, useRef } from 'react';
import { Alert, AppState } from 'react-native';
import * as Notifications from 'expo-notifications';
import { useRouter } from 'expo-router';
import { useAuth } from '../contexts/AuthContext';
import axiosClient from '../api/axiosClient';
import { notificationApi } from '../api/notificationApi';
import { devicePlatform, registerForPushAsync } from '../notifications/push';
import { routeForNotification } from '../notifications/route';
import { callManager } from '../realtime/callManager';

/**
 * Không render gì. Khi đã đăng nhập: đăng ký Expo push token với backend, và mở đúng màn khi người
 * dùng bấm vào push (cả lúc app đang chạy nền lẫn lúc mở app từ trạng thái tắt hẳn).
 */
export default function PushNotificationManager() {
  const router = useRouter();
  const { user, isAuthenticated, isLoading, updateUser } = useAuth();
  const role = user?.role?.toUpperCase();
  // Chặn xử lý 2 lần cùng 1 push (listener + last response lúc khởi động).
  const handledIds = useRef(new Set<string>());
  // Theo dõi các notificationId đã nhận qua remote push hoặc đã phát local fallback để không bị lặp.
  const seenNotifIds = useRef(new Set<number>());
  const notifBaselineReady = useRef(false);

  // Đăng ký token sau khi session đã sẵn sàng (!isLoading) và mỗi khi quay lại foreground
  // (tránh lỗi gửi kèm accessToken cũ hết hạn trước khi /auth/refresh hoàn tất).
  useEffect(() => {
    if (isLoading || !isAuthenticated || user?.id == null) return;
    let alive = true;
    const syncDeviceToken = async () => {
      const token = await registerForPushAsync();
      if (!alive || !token) return;
      try {
        await notificationApi.registerDevice(token, devicePlatform());
      } catch (e: any) {
        console.warn('[push] Đăng ký thiết bị thất bại:', e?.response?.data?.message || e?.message);
      }
    };

    void syncDeviceToken();
    const appStateSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        void syncDeviceToken();
      }
    });

    return () => {
      alive = false;
      appStateSub.remove();
    };
  }, [isLoading, isAuthenticated, user?.id]);

  // Fallback local Expo Notification cho Chủ Gara (hỗ trợ cả Expo Go Android SDK 53+, Expo Go iOS,
  // và bản App Store nếu remote push bị chậm/chưa nhận): phát banner Expo khi có thông báo mới từ Admin.
  useEffect(() => {
    seenNotifIds.current.clear();
    notifBaselineReady.current = false;

    if (isLoading || !isAuthenticated || user?.id == null || role !== 'GARAGE_OWNER') return;

    let alive = true;
    const timers: ReturnType<typeof setTimeout>[] = [];

    const checkNewAdminNotifications = async () => {
      if (!alive || AppState.currentState !== 'active') return;
      try {
        const list = await notificationApi.getRecent();
        if (!alive || !Array.isArray(list)) return;

        if (!notifBaselineReady.current) {
          list.forEach((n) => {
            if (n?.id != null) seenNotifIds.current.add(Number(n.id));
          });
          notifBaselineReady.current = true;
          return;
        }

        const now = Date.now();
        for (const n of list) {
          const nid = Number(n?.id);
          if (!nid || n.isRead || seenNotifIds.current.has(nid)) continue;

          const createdMs = n.createdAt ? new Date(n.createdAt).getTime() : now;
          const isRecent = !Number.isNaN(createdMs) && now - createdMs <= 10 * 60 * 1000;
          const isAdminAlert =
            n.type === 'SYSTEM_WARNING' ||
            n.refType === 'GARAGE' ||
            n.refType === 'INVENTORY';

          if (!isRecent || !isAdminAlert) {
            seenNotifIds.current.add(nid);
            continue;
          }

          // Đợi 1.5s để ưu tiên remote Expo Push nếu đang trên đường tới; nếu chưa nhận thì bắn local Expo banner.
          const t = setTimeout(async () => {
            if (!alive || seenNotifIds.current.has(nid)) return;
            seenNotifIds.current.add(nid);
            try {
              await Notifications.scheduleNotificationAsync({
                content: {
                  title: n.title || 'Thông báo từ Quản trị viên SRAS',
                  body: n.body || '',
                  data: {
                    notificationId: nid,
                    type: n.type || 'SYSTEM_WARNING',
                    refType: n.refType || 'GARAGE',
                    refId: n.refId ?? undefined,
                  },
                  sound: true,
                },
                trigger: null,
              });
            } catch (err) {
              console.warn('[push] Không thể hiện thông báo Expo local:', err);
            }
          }, 1500);
          timers.push(t);
        }
      } catch {
        // Bỏ qua lỗi mạng tạm thời
      }
    };

    void checkNewAdminNotifications();
    const intervalId = setInterval(() => {
      void checkNewAdminNotifications();
    }, 8000);

    return () => {
      alive = false;
      clearInterval(intervalId);
      timers.forEach((t) => clearTimeout(t));
    };
  }, [isLoading, isAuthenticated, user?.id, role]);

  useEffect(() => {
    if (isLoading || !isAuthenticated || !role) return;

    const open = async (response: Notifications.NotificationResponse) => {
      if (response.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER) return;
      const id = response.notification.request.identifier;
      if (handledIds.current.has(id)) return;
      handledIds.current.add(id);

      const data = response.notification.request.content.data ?? {};
      if (data.notificationId != null) {
        seenNotifIds.current.add(Number(data.notificationId));
      }

      // Push "Cuộc gọi đến": còn đổ chuông thì hiện màn đổ chuông để nghe máy, không điều hướng.
      if (data.type === 'INCOMING_CALL') {
        if (await callManager.openFromPush(Number(data.callId))) return;
        // Đã có người nghe / người gọi đã cúp → báo rồi mở chat với người gọi như cuộc gọi nhỡ.
        Alert.alert('Cuộc gọi đã kết thúc');
      }

      // Nếu là thông báo liên quan đến thay đổi nhân sự / thôi việc: đồng bộ vai trò mới trước khi chuyển
      if (
        data.refType === 'GARAGE_STAFF' ||
        data.type === 'STAFF_INVITATION' ||
        data.refType === 'STAFF_INVITATION'
      ) {
        try {
          const syncRes: any = await axiosClient.post('/auth/sync-role');
          if (syncRes?.data?.user) {
            await updateUser(syncRes.data.user);
            if (syncRes.data.user.role === 'CUSTOMER') {
              router.replace('/customer' as any);
              return;
            }
          }
        } catch {}
      }

      // Xác nhận thu tiền mặt từ chủ gara: chuyển sang ví/thu tiền của thợ
      const notifTitle = (response.notification.request.content.title || '').toLowerCase();
      const notifBody = (response.notification.request.content.body || '').toLowerCase();
      if (
        data.refType === 'CASH_SETTLEMENT' ||
        notifTitle.includes('thu tiền mặt') ||
        (notifTitle.includes('thu tiền') && notifBody.includes('tiền mặt'))
      ) {
        if (role === 'GARAGE_STAFF') {
          router.push('/garage-staff/wallet' as any);
          return;
        }
      }

      // Thông báo xét duyệt hồ sơ đối tác Gara (Duyệt / Từ chối / Chờ duyệt)
      if (
        (data.refType === 'GARAGE' || data.type === 'GARAGE' || data.type === 'GARAGE_REVIEWED') &&
        data.refType !== 'RESCUE_REQUEST'
      ) {
        if (role === 'CUSTOMER' || !role) {
          router.push('/customer/register-partner' as any);
          return;
        }
      }

      const target = routeForNotification(role, data);
      if (target) {
        if (typeof target === 'string' && target === '/customer') {
          router.replace(target as any);
        } else {
          router.push(target);
        }
      }
    };

    const sub = Notifications.addNotificationResponseReceivedListener((response) => {
      void open(response);
    });

    // Lắng nghe thông báo đẩy khi app đang ở foreground để đồng bộ vai trò ngay lập tức
    const foregroundSub = Notifications.addNotificationReceivedListener(async (notification) => {
      const data = notification.request.content.data ?? {};
      const title = notification.request.content.title || '';
      const body = notification.request.content.body || '';
      if (data.notificationId != null) {
        seenNotifIds.current.add(Number(data.notificationId));
      }

      if (
        data.refType === 'GARAGE_STAFF' ||
        data.type === 'STAFF_INVITATION' ||
        title.toLowerCase().includes('thôi việc') ||
        body.toLowerCase().includes('thôi việc')
      ) {
        try {
          const syncRes: any = await axiosClient.post('/auth/sync-role');
          if (syncRes?.data?.user) {
            await updateUser(syncRes.data.user);
            if (syncRes.data.user.role === 'CUSTOMER') {
              router.replace('/customer' as any);
            }
          }
        } catch {}
      }
    });

    // Mở app từ push khi app đã tắt: đợi màn chính theo vai trò (index → replace) dựng xong rồi mới push.
    let timer: ReturnType<typeof setTimeout> | undefined;
    Notifications.getLastNotificationResponseAsync()
      .then((last) => {
        if (!last) return;
        timer = setTimeout(() => {
          void open(last);
          Notifications.clearLastNotificationResponseAsync().catch(() => {});
        }, 800);
      })
      .catch(() => {});

    return () => {
      sub.remove();
      foregroundSub.remove();
      if (timer) clearTimeout(timer);
    };
  }, [isLoading, isAuthenticated, role, router, updateUser]);

  return null;
}
