import type { ComponentType, ReactNode } from 'react';
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { C, HIT, MAX_FONT_SCALE, R, S } from '@/theme/tokens';
import { Txt } from './Txt';

// Lựa chọn (DS-CMP-07): thẻ chọn, chip, radio. Viền luôn 1.5 để không xô layout khi chọn.

type IconType = ComponentType<{ size?: number; color?: string; strokeWidth?: number }>;

export function SelectableCard({
  selected,
  onPress,
  disabled,
  children,
  style,
  accessibilityLabel,
  danger,
}: {
  selected: boolean;
  onPress: () => void;
  disabled?: boolean;
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
  /** Lựa chọn nguy hiểm (tai nạn): khi chọn dùng tone đỏ. */
  danger?: boolean;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="radio"
      accessibilityState={{ selected, disabled }}
      accessibilityLabel={accessibilityLabel}
      style={({ pressed }) => [
        styles.card,
        selected && (danger ? styles.cardDanger : styles.cardOn),
        pressed && !selected && styles.cardPressed,
        disabled && styles.dim,
        style,
      ]}
    >
      {children}
    </Pressable>
  );
}

export function OptionChip({
  label,
  selected,
  onPress,
  icon: Icon,
  disabled,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
  icon?: IconType;
  disabled?: boolean;
}) {
  const fg = selected ? C.accentInk : C.ink;
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ selected, disabled }}
      style={({ pressed }) => [
        styles.chip,
        selected && styles.chipOn,
        pressed && !selected && styles.cardPressed,
        disabled && styles.dim,
      ]}
    >
      {Icon ? <Icon size={16} color={selected ? C.accent : C.muted} strokeWidth={2.2} /> : null}
      <Txt variant="label" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: fg }} numberOfLines={1}>
        {label}
      </Txt>
    </Pressable>
  );
}

export function Radio({ selected }: { selected: boolean }) {
  return (
    <View style={[styles.radio, selected && styles.radioOn]}>
      {selected ? <View style={styles.radioDot} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: C.surface,
    borderWidth: 1.5,
    borderColor: C.border,
    borderRadius: R.field,
    padding: S.md,
    minHeight: HIT.min,
  },
  cardOn: { borderColor: C.accent, backgroundColor: C.accentSoft },
  cardDanger: { borderColor: C.negative, backgroundColor: C.negativeBg },
  cardPressed: { backgroundColor: C.sunken },
  dim: { opacity: 0.5 },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.xs + 2,
    minHeight: HIT.min,
    paddingHorizontal: S.lg,
    borderRadius: R.pill,
    borderWidth: 1.5,
    borderColor: C.borderStrong,
    backgroundColor: C.surface,
  },
  chipOn: { borderColor: C.accent, backgroundColor: C.accentSoft },
  radio: {
    width: 22,
    height: 22,
    borderRadius: R.pill,
    borderWidth: 2,
    borderColor: C.borderStrong,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: C.surface,
  },
  radioOn: { borderColor: C.accent },
  radioDot: { width: 11, height: 11, borderRadius: R.pill, backgroundColor: C.accent },
});
