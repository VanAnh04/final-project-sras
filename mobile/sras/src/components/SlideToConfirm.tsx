import { useEffect, useRef, useState } from 'react';
import { View, StyleSheet, Animated, PanResponder, ActivityIndicator, AccessibilityInfo } from 'react-native';
import { ChevronsRight, Check } from 'lucide-react-native';
import { C, MAX_FONT_SCALE, T, TONE, type Tone } from '@/theme/tokens';

const KNOB = 52;
const PAD = 4;

type SlideTone = Extract<Tone, 'info' | 'positive' | 'accent'>;

// Prop `color` cũ (màn rút tiền, hộp thu tiền mặt) → tone gần nhất, để nhãn luôn đủ tương phản.
function toneFromColor(color?: string): SlideTone {
  const c = (color || '').toLowerCase();
  if (c === '#16a34a' || c === '#15803d' || c === '#22c55e') return 'positive';
  if (c === '#2563eb' || c === '#1d4ed8' || c === '#3b82f6') return 'info';
  return 'accent';
}

/**
 * Thanh "trượt để xác nhận" — kéo núm từ trái sang phải để kích hoạt onConfirm.
 * Ngưỡng trượt mượt mà (65% quãng đường) giúp thao tác dễ dàng trên mọi thiết bị.
 *
 * Màu theo tone của trạng thái KẾ TIẾP (design-system §12, DS-STF-01): rãnh nền nhạt + nhãn chữ đậm cùng sắc
 * (≥ 6.9:1), núm đặc. Trình đọc màn hình kích hoạt bằng chạm hai lần (accessibilityActions) thay cho vuốt.
 */
export default function SlideToConfirm({
  label,
  tone,
  color,
  onConfirm,
  busy = false,
}: {
  label: string;
  tone?: SlideTone;
  /** @deprecated dùng `tone`. */
  color?: string;
  onConfirm: () => void;
  busy?: boolean;
}) {
  const t = TONE[tone ?? toneFromColor(color)];
  const [w, setW] = useState(0);
  const wRef = useRef(0);
  const x = useRef(new Animated.Value(0)).current;
  const startRef = useRef(0);
  const [done, setDone] = useState(false);
  const reduceMotionRef = useRef(false);

  const onConfirmRef = useRef(onConfirm);
  onConfirmRef.current = onConfirm;

  useEffect(() => {
    let alive = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((v) => {
        if (alive) reduceMotionRef.current = v;
      })
      .catch(() => {});
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', (v) => {
      reduceMotionRef.current = v;
    });
    return () => {
      alive = false;
      sub.remove();
    };
  }, []);

  const maxOf = () => Math.max(0, wRef.current - KNOB - PAD * 2);

  // Trả núm về đầu: bỏ hiệu ứng nảy khi người dùng bật Giảm chuyển động.
  const springBack = () => {
    if (reduceMotionRef.current) {
      Animated.timing(x, { toValue: 0, duration: 120, useNativeDriver: false }).start();
    } else {
      Animated.spring(x, { toValue: 0, useNativeDriver: false, bounciness: 6 }).start();
    }
  };

  const pan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onStartShouldSetPanResponderCapture: () => true,
      onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dx) > 2,
      onMoveShouldSetPanResponderCapture: (_, g) => Math.abs(g.dx) > 2,
      onPanResponderGrant: () => {
        x.stopAnimation((v) => {
          startRef.current = typeof v === 'number' ? v : 0;
        });
      },
      onPanResponderMove: (_, g) => {
        const max = maxOf();
        const nextVal = Math.min(max, Math.max(0, startRef.current + g.dx));
        x.setValue(nextVal);
      },
      onPanResponderRelease: (_, g) => {
        const max = maxOf();
        const cur = Math.min(max, Math.max(0, startRef.current + g.dx));
        // Ngưỡng trượt thân thiện: chỉ cần qua 60% thanh hoặc cách mép 60px là tự động chốt thành công
        const threshold = Math.max(max * 0.6, max - 60);

        if (max > 0 && cur >= threshold) {
          setDone(true);
          // useNativeDriver phải là false: cùng giá trị này được nội suy ra `width`
          // (thuộc tính chạy trên JS thread) nên không thể dùng native driver.
          Animated.timing(x, { toValue: max, duration: 140, useNativeDriver: false }).start(() => {
            try {
              onConfirmRef.current?.();
            } catch (err) {
              console.error('onConfirm error:', err);
            }
            setTimeout(() => {
              setDone(false);
              Animated.timing(x, { toValue: 0, duration: 200, useNativeDriver: false }).start();
            }, 600);
          });
        } else {
          springBack();
        }
      },
      onPanResponderTerminate: () => {
        springBack();
      },
    })
  ).current;

  const trackFill = x.interpolate({
    inputRange: [0, Math.max(1, maxOf())],
    outputRange: [KNOB + PAD, Math.max(KNOB + PAD, w)],
    extrapolate: 'clamp',
  });

  const labelOpacity = x.interpolate({
    inputRange: [0, Math.max(1, maxOf() / 2)],
    outputRange: [1, 0],
    extrapolate: 'clamp',
  });

  return (
    <View
      style={[styles.track, { backgroundColor: t.bg, borderColor: t.border }]}
      onLayout={(e) => {
        const measuredWidth = e.nativeEvent.layout.width;
        if (measuredWidth > 0) {
          wRef.current = measuredWidth;
          setW(measuredWidth);
        }
      }}
      accessible
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint="Chạm hai lần để xác nhận"
      accessibilityState={{ busy, disabled: busy }}
      accessibilityActions={[{ name: 'activate', label }]}
      onAccessibilityAction={(e) => {
        if (e.nativeEvent.actionName === 'activate' && !busy && !done) onConfirmRef.current?.();
      }}
    >
      <Animated.View
        style={[styles.fill, { backgroundColor: t.border, width: trackFill }]}
        pointerEvents="none"
      />
      <Animated.Text
        style={[styles.label, { color: t.ink, opacity: labelOpacity }]}
        numberOfLines={1}
        maxFontSizeMultiplier={MAX_FONT_SCALE}
        pointerEvents="none"
      >
        {label}
      </Animated.Text>
      <Animated.View
        style={[styles.knob, { backgroundColor: t.solid, transform: [{ translateX: x }] }]}
        {...(busy || done ? {} : pan.panHandlers)}
      >
        {busy ? (
          <ActivityIndicator color={C.onFill} size="small" />
        ) : done ? (
          <Check size={24} color={C.onFill} strokeWidth={2.6} />
        ) : (
          <ChevronsRight size={24} color={C.onFill} strokeWidth={2.6} />
        )}
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  track: {
    height: KNOB + PAD * 2,
    borderRadius: (KNOB + PAD * 2) / 2,
    borderWidth: 1,
    justifyContent: 'center',
    overflow: 'hidden',
  },
  // Phần đã kéo: màu viền của tone ở độ mờ 0.6 để nhãn vẫn ≥ 5.2:1 khi chồng lên (tone accent là sát nhất).
  fill: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    borderRadius: (KNOB + PAD * 2) / 2,
    opacity: 0.6,
  },
  // Nhãn chừa chỗ cho núm bên trái để không bị che khi chữ dài.
  label: {
    ...T.heading,
    textAlign: 'center',
    paddingLeft: KNOB + PAD * 2,
    paddingRight: 16,
  },
  knob: {
    position: 'absolute',
    left: PAD - 1,
    width: KNOB,
    height: KNOB,
    borderRadius: KNOB / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
