import type { ComponentType, ReactNode } from 'react';
import { StyleSheet, View, type DimensionValue, type StyleProp, type ViewStyle } from 'react-native';
import { AlertCircle, RefreshCw, WifiOff } from 'lucide-react-native';
import { C, R, S } from '@/theme/tokens';
import { Txt } from './Txt';
import { Button } from './Button';

// Trạng thái dữ liệu (DS-STA): đang tải, rỗng, lỗi, dữ liệu cũ do mất mạng.

type IconType = ComponentType<{ size?: number; color?: string; strokeWidth?: number }>;

/** Khối xám phẳng đúng kích thước nội dung thật — không shimmer, không xô layout. */
export function Skeleton({
  width = '100%',
  height = 16,
  radius = 6,
  style,
}: {
  width?: DimensionValue;
  height?: number;
  radius?: number;
  style?: StyleProp<ViewStyle>;
}) {
  return <View style={[{ width, height, borderRadius: radius, backgroundColor: C.skeleton }, style]} />;
}

export function EmptyState({
  icon: Icon,
  title,
  body,
  children,
}: {
  icon?: IconType;
  title: string;
  body?: string;
  /** Các nút hành động (1–2). */
  children?: ReactNode;
}) {
  return (
    <View style={styles.box}>
      {Icon ? <Icon size={28} color={C.muted} strokeWidth={2} /> : null}
      <Txt variant="heading" align="center">
        {title}
      </Txt>
      {body ? (
        <Txt variant="body" tone="muted" align="center">
          {body}
        </Txt>
      ) : null}
      {children ? <View style={styles.actions}>{children}</View> : null}
    </View>
  );
}

/** Lỗi cả khối/màn: nói cái gì lỗi + Thử lại. Không bao giờ thay bằng dữ liệu giả. */
export function ErrorState({
  title,
  body = 'Kiểm tra kết nối mạng rồi thử lại.',
  onRetry,
  retrying,
  offline = true,
  children,
}: {
  title: string;
  body?: string;
  onRetry?: () => void;
  retrying?: boolean;
  offline?: boolean;
  children?: ReactNode;
}) {
  return (
    <View style={styles.box}>
      {offline ? <WifiOff size={28} color={C.muted} strokeWidth={2} /> : <AlertCircle size={28} color={C.negative} strokeWidth={2} />}
      <Txt variant="heading" align="center">
        {title}
      </Txt>
      <Txt variant="body" tone="muted" align="center">
        {body}
      </Txt>
      <View style={styles.actions}>
        {onRetry ? <Button label="Thử lại" icon={RefreshCw} onPress={onRetry} busy={retrying} variant="secondary" /> : null}
        {children}
      </View>
    </View>
  );
}

/** Lỗi nằm trong một khối nhỏ (danh sách đánh giá, xe đã lưu). */
export function InlineError({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <View style={styles.inline}>
      <AlertCircle size={18} color={C.negative} strokeWidth={2.2} />
      <Txt variant="meta" style={styles.inlineText}>
        {message}
      </Txt>
      {onRetry ? <Button label="Thử lại" onPress={onRetry} variant="ghost" size="md" fullWidth={false} /> : null}
    </View>
  );
}

function hhmm(d: Date) {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** Mất kết nối khi đang có dữ liệu: giữ dữ liệu cũ, nói rõ cập nhật lần cuối lúc nào. */
export function StaleBanner({
  lastUpdatedAt,
  onRetry,
  style,
}: {
  lastUpdatedAt: Date | null;
  onRetry?: () => void;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View style={[styles.stale, style]} accessibilityLiveRegion="polite">
      <WifiOff size={18} color={C.warningInk} strokeWidth={2.2} />
      <Txt variant="meta" style={styles.staleText}>
        Mất kết nối{lastUpdatedAt ? ` · cập nhật lúc ${hhmm(lastUpdatedAt)}` : ''}
      </Txt>
      {onRetry ? <Button label="Thử lại" onPress={onRetry} variant="ghost" size="md" fullWidth={false} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { alignItems: 'center', gap: S.sm, paddingVertical: S.xl, paddingHorizontal: S.lg },
  actions: { alignSelf: 'stretch', gap: S.sm, marginTop: S.md },
  inline: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.sm,
    backgroundColor: C.negativeBg,
    borderRadius: R.field,
    paddingLeft: S.md,
    paddingRight: S.xs,
    minHeight: 52,
  },
  inlineText: { flex: 1, color: C.negativeInk },
  stale: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.sm,
    backgroundColor: C.warningBg,
    borderWidth: 1,
    borderColor: C.warningBorder,
    borderRadius: R.field,
    paddingLeft: S.md,
    paddingRight: S.xs,
    minHeight: 52,
  },
  staleText: { flex: 1, color: C.warningInk },
});
