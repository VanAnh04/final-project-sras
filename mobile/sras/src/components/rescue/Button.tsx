import type { ComponentType } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { C, HIT, MAX_FONT_SCALE, R, S } from '@/theme/tokens';

// Nút chuẩn (DS-CMP-01..04). Mỗi màn chỉ 1 nút `primary`.
//  - primary: hành động chính (nền cam đậm, chữ trắng 5.2:1)
//  - secondary: hành động phụ (viền, chữ mực)
//  - ghost: hành động thứ ba, chỉ chữ
//  - danger: xác nhận hành động phá huỷ trong hộp thoại
//  - dangerGhost: lối vào hành động phá huỷ (Hủy yêu cầu) — không to bằng nút chính

type IconType = ComponentType<{ size?: number; color?: string; strokeWidth?: number }>;
export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'dangerGhost';

type Props = {
  label: string;
  onPress: () => void;
  variant?: ButtonVariant;
  /** lg = 52pt (nút chính ở đáy), md = 44pt (nút trong nội dung). */
  size?: 'lg' | 'md';
  icon?: IconType;
  iconRight?: IconType;
  disabled?: boolean;
  /** Đang xử lý: hiện spinner, khoá bấm. */
  busy?: boolean;
  busyLabel?: string;
  fullWidth?: boolean;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  style?: StyleProp<ViewStyle>;
};

export function Button({
  label,
  onPress,
  variant = 'primary',
  size = 'lg',
  icon: Icon,
  iconRight: IconRight,
  disabled = false,
  busy = false,
  busyLabel,
  fullWidth = true,
  accessibilityLabel,
  accessibilityHint,
  style,
}: Props) {
  const off = disabled || busy;
  const v = VARIANT[variant];
  const fg = disabled && !busy ? v.fgDisabled : v.fg;
  const iconSize = size === 'lg' ? 20 : 18;

  return (
    <Pressable
      onPress={onPress}
      disabled={off}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: off, busy }}
      hitSlop={size === 'md' ? 4 : 0}
      style={({ pressed }) => [
        styles.base,
        { minHeight: size === 'lg' ? HIT.primary : HIT.min },
        fullWidth && styles.full,
        v.box,
        disabled && !busy && v.boxDisabled,
        pressed && !off && v.boxPressed,
        style,
      ]}
    >
      <View style={styles.row}>
        {busy ? <ActivityIndicator size="small" color={fg} /> : Icon ? <Icon size={iconSize} color={fg} strokeWidth={2.2} /> : null}
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={MAX_FONT_SCALE}
          style={[styles.label, size === 'md' && styles.labelMd, { color: fg }]}
        >
          {busy && busyLabel ? busyLabel : label}
        </Text>
        {!busy && IconRight ? <IconRight size={iconSize} color={fg} strokeWidth={2.2} /> : null}
      </View>
    </Pressable>
  );
}

const VARIANT: Record<
  ButtonVariant,
  { box: ViewStyle; boxPressed: ViewStyle; boxDisabled: ViewStyle; fg: string; fgDisabled: string }
> = {
  primary: {
    box: { backgroundColor: C.primary },
    boxPressed: { backgroundColor: C.primaryPressed },
    boxDisabled: { backgroundColor: C.disabledBg },
    fg: C.onFill,
    fgDisabled: C.disabledInk,
  },
  secondary: {
    box: { backgroundColor: C.surface, borderWidth: 1.5, borderColor: C.borderStrong },
    boxPressed: { backgroundColor: C.sunken },
    boxDisabled: { borderColor: C.border },
    fg: C.ink,
    fgDisabled: C.faint,
  },
  ghost: {
    box: { backgroundColor: 'transparent' },
    boxPressed: { backgroundColor: C.sunken },
    boxDisabled: {},
    fg: C.ink,
    fgDisabled: C.faint,
  },
  danger: {
    box: { backgroundColor: C.negative },
    boxPressed: { backgroundColor: C.negativeInk },
    boxDisabled: { backgroundColor: C.disabledBg },
    fg: C.onFill,
    fgDisabled: C.disabledInk,
  },
  dangerGhost: {
    box: { backgroundColor: 'transparent' },
    boxPressed: { backgroundColor: C.negativeBg },
    boxDisabled: {},
    fg: C.negative,
    fgDisabled: C.faint,
  },
};

const styles = StyleSheet.create({
  base: {
    borderRadius: R.pill,
    paddingHorizontal: S.lg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  full: { alignSelf: 'stretch' },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: S.sm, maxWidth: '100%' },
  // Đậm 700 để chữ trắng trên nền cam (3.6:1) vẫn rõ ngoài trời.
  label: { fontSize: 17, lineHeight: 22, fontWeight: '700', flexShrink: 1 },
  labelMd: { fontSize: 15, lineHeight: 20 },
});
