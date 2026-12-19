import { useEffect, useState } from 'react';
import { Image, Modal, Pressable, StatusBar, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChevronDown, Mic, MicOff, Phone, PhoneOff } from 'lucide-react-native';
import { resolveFileUrl } from '../../api/axiosClient';
import { useAuth } from '../../contexts/AuthContext';
import { callManager, useCallState, type CallUiState } from '../../realtime/callManager';
import { PEER_LABEL, formatDuration } from '../../utils/call';
import { C, CALL, E, HIT, MAX_FONT_SCALE, R, S, T } from '@/theme/tokens';
import { avatarTint, initialOf } from '../chat/chatUi';
import CallEngine from './CallEngine';

/** Số giây đã nói chuyện, cập nhật mỗi giây từ lúc `connectedAt` có giá trị. */
function useElapsedSeconds(connectedAt: number | null): number {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    if (connectedAt == null) return;
    const first = setTimeout(() => setNow(Date.now()), 0);
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [connectedAt]);
  return connectedAt != null && now != null ? Math.max(0, Math.floor((now - connectedAt) / 1000)) : 0;
}

function statusLine(s: CallUiState, elapsed: number): string {
  switch (s.phase) {
    case 'outgoing':
      return 'Đang gọi…';
    case 'incoming':
      return 'Cuộc gọi đến…';
    case 'connecting':
      return 'Đang kết nối…';
    case 'active':
      return s.reconnecting ? 'Đang kết nối lại…' : formatDuration(elapsed);
    case 'ended':
      return s.endText ?? 'Cuộc gọi kết thúc';
    default:
      return '';
  }
}

type RoundTone = 'neutral' | 'on' | 'accept' | 'decline';

const ROUND_FILL: Record<RoundTone, { bg: string; pressed: string; icon: string }> = {
  neutral: { bg: CALL.raised, pressed: CALL.raisedPressed, icon: CALL.text },
  // Nút đang bật (mic đã tắt): đảo màu để nhìn là biết ngay.
  on: { bg: CALL.text, pressed: C.skeleton, icon: CALL.ground },
  accept: { bg: CALL.accept, pressed: CALL.acceptPressed, icon: CALL.text },
  decline: { bg: CALL.decline, pressed: CALL.declinePressed, icon: CALL.text },
};

function RoundButton({
  label,
  onPress,
  tone = 'neutral',
  size = 64,
  selected,
  icon: Icon,
}: {
  label: string;
  onPress: () => void;
  tone?: RoundTone;
  size?: number;
  selected?: boolean;
  icon: typeof Phone;
}) {
  const fill = ROUND_FILL[tone];
  return (
    <View style={styles.btnWrap}>
      <Pressable
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={selected != null ? { selected } : undefined}
        style={({ pressed }) => [
          styles.btn,
          { width: size, height: size, borderRadius: size / 2, backgroundColor: pressed ? fill.pressed : fill.bg },
        ]}
      >
        <Icon size={Math.round(size * 0.42)} color={fill.icon} strokeWidth={2.2} />
      </Pressable>
      <Text style={styles.btnLabel} maxFontSizeMultiplier={MAX_FONT_SCALE} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

/**
 * Giao diện cuộc gọi nổi trên mọi màn: màn toàn màn hình (đổ chuông / đang gọi / đang nói), thanh thu nhỏ,
 * và WebView ẩn chạy WebRTC. Gắn một lần ở `_layout.tsx` gốc, bên trong AuthProvider.
 */
export default function CallOverlay() {
  const { user } = useAuth();
  const state = useCallState();
  const insets = useSafeAreaInsets();
  const elapsed = useElapsedSeconds(state.connectedAt);
  const [failedAvatar, setFailedAvatar] = useState<string | null>(null);

  // Đăng ký nhận sự kiện cuộc gọi theo người dùng đang đăng nhập.
  useEffect(() => {
    if (user?.id == null) return;
    return callManager.init(user.id);
  }, [user?.id]);

  const visible = state.phase !== 'idle' && !state.minimized;
  const showBar =
    state.minimized && (state.phase === 'outgoing' || state.phase === 'connecting' || state.phase === 'active');

  const avatar = resolveFileUrl(state.peerAvatarUrl);
  const showAvatarImage = !!avatar && failedAvatar !== avatar;
  const tint = avatarTint(state.peerName);
  const inCall = state.phase === 'outgoing' || state.phase === 'connecting' || state.phase === 'active';
  const talking = state.phase === 'active' && !state.reconnecting;
  const status = statusLine(state, elapsed);

  return (
    <>
      {/* Đặt NGOÀI Modal: thu nhỏ màn gọi không làm unmount engine nên cuộc gọi không bị ngắt. */}
      {state.engineMounted && <CallEngine />}

      <Modal
        visible={visible}
        animationType="fade"
        // iOS: kiểu mặc định `fullScreen` gỡ màn hình bên dưới khỏi cửa sổ → WebView ẩn (engine WebRTC) bị WebKit coi là
        // "không hiển thị" và không chạy tiếp. `overFullScreen` giữ màn dưới trong cửa sổ (màn gọi vẫn phủ kín bằng nền tối).
        presentationStyle="overFullScreen"
        statusBarTranslucent
        onRequestClose={() => {
          // Đang đổ chuông thì phải chọn Nghe / Từ chối; các pha khác Back = thu nhỏ.
          if (state.phase !== 'incoming') callManager.setMinimized(true);
        }}
      >
        <StatusBar barStyle="light-content" />
        <View style={[styles.screen, { paddingTop: insets.top + S.lg, paddingBottom: insets.bottom + S.xxl }]}>
          {/* Ngữ cảnh: gọi qua app (không lộ số), thuộc đơn nào */}
          <View style={styles.header}>
            <Text style={styles.headerText} maxFontSizeMultiplier={MAX_FONT_SCALE}>
              Cuộc gọi miễn phí qua SRAS
            </Text>
            {!!state.rescueCode && (
              <Text style={styles.headerCode} maxFontSizeMultiplier={MAX_FONT_SCALE}>
                Đơn #{state.rescueCode}
              </Text>
            )}
          </View>

          {/* Câu hỏi của màn: đang nói với ai, cuộc gọi đang ở bước nào */}
          <View style={styles.center}>
            {showAvatarImage ? (
              <Image source={{ uri: avatar }} style={styles.avatar} onError={() => setFailedAvatar(avatar ?? null)} />
            ) : (
              <View style={[styles.avatar, styles.avatarFallback, { backgroundColor: tint.bg }]}>
                <Text style={[styles.avatarInitial, { color: tint.ink }]} allowFontScaling={false}>
                  {initialOf(state.peerName)}
                </Text>
              </View>
            )}
            <Text style={styles.name} numberOfLines={2} accessibilityRole="header">
              {state.peerName}
            </Text>
            {!!state.peerRole && <Text style={styles.role}>{PEER_LABEL[state.peerRole]}</Text>}
            <Text
              style={[styles.status, talking && styles.timer, state.reconnecting && styles.statusWarn]}
              accessibilityLiveRegion="polite"
            >
              {status}
            </Text>
          </View>

          <View style={styles.actions}>
            {state.phase === 'incoming' && (
              <>
                <RoundButton label="Từ chối" tone="decline" size={76} icon={PhoneOff} onPress={() => callManager.reject()} />
                <RoundButton label="Nghe" tone="accept" size={76} icon={Phone} onPress={() => callManager.accept()} />
              </>
            )}

            {inCall && (
              <>
                <RoundButton
                  label={state.muted ? 'Bật mic' : 'Tắt mic'}
                  tone={state.muted ? 'on' : 'neutral'}
                  selected={state.muted}
                  icon={state.muted ? MicOff : Mic}
                  onPress={() => callManager.toggleMute()}
                />
                <RoundButton label="Kết thúc" tone="decline" size={76} icon={PhoneOff} onPress={() => callManager.hangup()} />
                <RoundButton label="Thu nhỏ" icon={ChevronDown} onPress={() => callManager.setMinimized(true)} />
              </>
            )}
          </View>
        </View>
      </Modal>

      {/* Thanh thu nhỏ: chạm để quay lại màn gọi. */}
      {showBar && (
        <Pressable
          onPress={() => callManager.setMinimized(false)}
          style={({ pressed }) => [styles.bar, { top: insets.top + S.sm }, pressed && styles.barPressed]}
          accessibilityRole="button"
          accessibilityLabel={`Quay lại cuộc gọi với ${state.peerName}, ${status}`}
        >
          <View style={[styles.barDot, state.reconnecting && styles.barDotWarn]} />
          <Text style={styles.barName} numberOfLines={1} maxFontSizeMultiplier={MAX_FONT_SCALE}>
            {state.peerName}
          </Text>
          <Text style={styles.barStatus} numberOfLines={1} maxFontSizeMultiplier={MAX_FONT_SCALE}>
            {status}
          </Text>
          <Text style={styles.barAction} maxFontSizeMultiplier={MAX_FONT_SCALE}>
            Mở
          </Text>
        </Pressable>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  // Nền tối phẳng: không gradient; tách lớp bằng độ sáng (raised) chứ không bằng viền/bóng.
  screen: { flex: 1, backgroundColor: CALL.ground, paddingHorizontal: S.xl, justifyContent: 'space-between' },

  header: { alignItems: 'center', gap: 2 },
  headerText: { ...T.meta, color: CALL.muted },
  headerCode: { ...T.label, color: CALL.text, fontVariant: ['tabular-nums'] },

  center: { alignItems: 'center', paddingHorizontal: S.sm },
  avatar: { width: 120, height: 120, borderRadius: 60, backgroundColor: CALL.raised },
  avatarFallback: { alignItems: 'center', justifyContent: 'center' },
  avatarInitial: { fontSize: 48, lineHeight: 56, fontWeight: '700' },
  name: { ...T.title, fontSize: 26, lineHeight: 32, marginTop: S.xl, color: CALL.text, textAlign: 'center' },
  role: { ...T.body, marginTop: S.xs, color: CALL.muted },
  status: { ...T.heading, marginTop: S.lg, color: CALL.muted, textAlign: 'center' },
  // Đồng hồ khi đang nói: số tabular để không nhảy từng giây.
  timer: { fontSize: 22, lineHeight: 28, fontWeight: '600', color: CALL.text, fontVariant: ['tabular-nums'] },
  statusWarn: { color: CALL.warn },

  actions: { flexDirection: 'row', justifyContent: 'space-evenly', alignItems: 'flex-end', minHeight: 110 },
  btnWrap: { alignItems: 'center', gap: S.sm, minWidth: 88 },
  btn: { alignItems: 'center', justifyContent: 'center' },
  btnLabel: { ...T.label, color: CALL.text },

  // Thanh thu nhỏ nổi trên mọi màn → được phép đổ bóng.
  bar: {
    position: 'absolute',
    left: S.md,
    right: S.md,
    minHeight: HIT.contact,
    borderRadius: R.pill,
    backgroundColor: CALL.ground,
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.sm,
    paddingHorizontal: S.lg,
    zIndex: 9999,
    ...E.e1,
    elevation: 20,
  },
  barPressed: { backgroundColor: CALL.raised },
  barDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: CALL.live },
  barDotWarn: { backgroundColor: CALL.warn },
  barName: { ...T.label, color: CALL.text, flexShrink: 1 },
  barStatus: { ...T.meta, color: CALL.muted, fontVariant: ['tabular-nums'], flex: 1 },
  barAction: { ...T.label, color: CALL.text },
});
