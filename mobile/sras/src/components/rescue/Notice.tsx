import type { ComponentType, ReactNode } from 'react';
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { ShieldCheck, ShieldAlert } from 'lucide-react-native';
import { HIT, MAX_FONT_SCALE, R, S, TONE, type Tone } from '@/theme/tokens';
import type { CheckDepositStatusDto } from '@/api/rescueApi';
import { formatVnd } from '@/utils/rescueFee';
import { Txt } from './Txt';

// Banner thông tin theo tone (DS-CMP-10) và pill trạng thái (DS-CMP-11).

type IconType = ComponentType<{ size?: number; color?: string; strokeWidth?: number }>;

export function Notice({
  tone = 'neutral',
  icon: Icon,
  title,
  children,
  action,
  style,
}: {
  tone?: Tone;
  icon?: IconType;
  title?: string;
  children?: ReactNode;
  action?: { label: string; onPress: () => void; icon?: IconType };
  style?: StyleProp<ViewStyle>;
}) {
  const t = TONE[tone];
  const ActionIcon = action?.icon;
  return (
    <View style={[styles.notice, { backgroundColor: t.bg, borderColor: t.border }, style]}>
      <View style={styles.noticeRow}>
        {Icon ? <Icon size={20} color={t.solid} strokeWidth={2.2} /> : null}
        <View style={styles.noticeBody}>
          {title ? (
            <Txt variant="label" style={{ color: t.ink }}>
              {title}
            </Txt>
          ) : null}
          {typeof children === 'string' ? (
            <Txt variant="meta" style={[{ color: t.ink }, title ? styles.gapTop : null]}>
              {children}
            </Txt>
          ) : (
            children
          )}
        </View>
      </View>
      {action ? (
        <Pressable
          onPress={action.onPress}
          accessibilityRole="button"
          style={({ pressed }) => [styles.action, { borderColor: t.solid }, pressed && { backgroundColor: t.border }]}
        >
          {ActionIcon ? <ActionIcon size={18} color={t.solid} strokeWidth={2.2} /> : null}
          <Txt variant="label" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: t.ink }}>
            {action.label}
          </Txt>
        </Pressable>
      ) : null}
    </View>
  );
}

/** Báo tiền cọc dùng chung cho describe & chọn gara. Trả null khi không cần báo. */
export function DepositNotice({ check, style }: { check: CheckDepositStatusDto | null; style?: StyleProp<ViewStyle> }) {
  if (!check) return null;
  const balance = check.customerDepositBalance ?? 0;
  const hasBalance = balance >= 50000;
  if (!check.depositRequired && !hasBalance) return null;
  if (hasBalance) {
    return (
      <Notice tone="positive" icon={ShieldCheck} title={`Đã có ${formatVnd(balance || 50000)} tiền cọc`} style={style}>
        {check.message || 'Tiền cọc sẽ tự động áp dụng cho yêu cầu này.'}
      </Notice>
    );
  }
  return (
    <Notice
      tone="warning"
      icon={ShieldAlert}
      title={`Cần đặt cọc ${formatVnd(check.depositAmount || 50000)} trước khi tìm gara`}
      style={style}
    >
      {check.message ||
        `Áp dụng đến khi bạn hoàn thành ${check.targetCompletedCount || 2} đơn (đã xong ${check.completedDepositCount || 0}).`}
    </Notice>
  );
}

export function StatusPill({ tone = 'neutral', label, icon: Icon }: { tone?: Tone; label: string; icon?: IconType }) {
  const t = TONE[tone];
  return (
    <View style={[styles.pill, { backgroundColor: t.bg, borderColor: t.border }]}>
      {Icon ? <Icon size={14} color={t.solid} strokeWidth={2.4} /> : null}
      <Txt variant="label" maxFontSizeMultiplier={MAX_FONT_SCALE} numberOfLines={1} style={{ color: t.ink }}>
        {label}
      </Txt>
    </View>
  );
}

const styles = StyleSheet.create({
  notice: { borderWidth: 1, borderRadius: R.field, padding: S.md, gap: S.md },
  noticeRow: { flexDirection: 'row', alignItems: 'flex-start', gap: S.sm + 2 },
  noticeBody: { flex: 1 },
  gapTop: { marginTop: 2 },
  action: {
    minHeight: HIT.min,
    borderRadius: R.pill,
    borderWidth: 1.5,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: S.sm,
    paddingHorizontal: S.lg,
    alignSelf: 'flex-start',
  },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.xs,
    paddingHorizontal: S.sm + 2,
    minHeight: 26,
    borderRadius: R.pill,
    borderWidth: 1,
    alignSelf: 'flex-start',
    flexShrink: 0,
  },
});
