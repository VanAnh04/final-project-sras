import type { ReactNode } from 'react';
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { Minus, Plus } from 'lucide-react-native';
import { C, HIT, MAX_FONT_SCALE, R, S } from '@/theme/tokens';
import { Txt, type TextTone } from './Txt';

// Khối dựng dùng chung cho các màn của thợ cứu hộ (design-system §12):
//  - SectionHeader: tiêu đề mục không đánh số, nhãn phụ ("Bắt buộc", "3 mục") và 1 hành động chữ.
//  - KeyValueRow: nhãn trái xám, giá trị phải mực; số dạng tabular.
//  - QuantityStepper: −/+ 44pt cho số lượng phụ tùng.

export function SectionHeader({
  title,
  aside,
  asideTone = 'muted',
  action,
  style,
}: {
  title: string;
  aside?: string;
  asideTone?: TextTone;
  action?: { label: string; onPress: () => void; disabled?: boolean };
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View style={[styles.header, style]}>
      <View style={styles.headerText}>
        <Txt variant="heading" accessibilityRole="header">
          {title}
        </Txt>
        {aside ? (
          <Txt variant="meta" tone={asideTone}>
            {aside}
          </Txt>
        ) : null}
      </View>
      {action ? (
        <Pressable
          onPress={action.onPress}
          disabled={action.disabled}
          accessibilityRole="button"
          accessibilityState={{ disabled: !!action.disabled }}
          hitSlop={8}
          style={({ pressed }) => [styles.headerAction, pressed && { backgroundColor: C.sunken }]}
        >
          <Txt variant="label" tone={action.disabled ? 'faint' : 'accent'} maxFontSizeMultiplier={MAX_FONT_SCALE}>
            {action.label}
          </Txt>
        </Pressable>
      ) : null}
    </View>
  );
}

export function KeyValueRow({
  label,
  value,
  num,
  strong,
  valueTone = 'ink',
  style,
}: {
  label: string;
  value?: ReactNode;
  num?: boolean;
  strong?: boolean;
  valueTone?: TextTone;
  style?: StyleProp<ViewStyle>;
}) {
  const empty = value == null || value === '';
  return (
    <View style={[styles.kv, style]}>
      <Txt variant="body" tone="muted" style={styles.kvLabel}>
        {label}
      </Txt>
      {typeof value === 'string' || typeof value === 'number' || empty ? (
        <Txt
          variant="body"
          tone={empty ? 'faint' : valueTone}
          num={num}
          style={[styles.kvValue, strong && styles.strong]}
        >
          {empty ? '—' : value}
        </Txt>
      ) : (
        <View style={styles.kvNode}>{value}</View>
      )}
    </View>
  );
}

export function QuantityStepper({
  value,
  onDecrement,
  onIncrement,
  decrementDisabled,
  incrementDisabled,
  itemLabel,
}: {
  value: number;
  onDecrement: () => void;
  onIncrement: () => void;
  decrementDisabled?: boolean;
  incrementDisabled?: boolean;
  /** Tên hạng mục cho trình đọc màn hình. */
  itemLabel?: string;
}) {
  return (
    <View
      style={styles.stepper}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={itemLabel ? `Số lượng ${itemLabel}` : 'Số lượng'}
      accessibilityValue={{ now: value, text: String(value) }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={(e) => {
        if (e.nativeEvent.actionName === 'increment' && !incrementDisabled) onIncrement();
        if (e.nativeEvent.actionName === 'decrement' && !decrementDisabled) onDecrement();
      }}
    >
      <StepButton icon="minus" onPress={onDecrement} disabled={decrementDisabled} />
      <Txt variant="heading" num style={styles.stepValue}>
        {value}
      </Txt>
      <StepButton icon="plus" onPress={onIncrement} disabled={incrementDisabled} />
    </View>
  );
}

function StepButton({ icon, onPress, disabled }: { icon: 'minus' | 'plus'; onPress: () => void; disabled?: boolean }) {
  const Icon = icon === 'minus' ? Minus : Plus;
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [styles.stepBtn, pressed && !disabled && { backgroundColor: C.sunken }]}
    >
      <Icon size={20} color={disabled ? C.iconFaint : C.ink} strokeWidth={2.4} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: S.md },
  headerText: { flex: 1, flexDirection: 'row', alignItems: 'baseline', gap: S.sm, flexWrap: 'wrap' },
  headerAction: {
    minHeight: HIT.min,
    paddingHorizontal: S.sm,
    borderRadius: R.pill,
    justifyContent: 'center',
  },
  kv: { flexDirection: 'row', alignItems: 'flex-start', gap: S.md, paddingVertical: S.xs + 2 },
  kvLabel: { flexShrink: 0, maxWidth: '45%' },
  kvValue: { flex: 1, textAlign: 'right' },
  kvNode: { flex: 1, alignItems: 'flex-end' },
  strong: { fontWeight: '600' },
  stepper: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1.5,
    borderColor: C.borderStrong,
    borderRadius: R.pill,
    backgroundColor: C.surface,
  },
  stepBtn: {
    width: HIT.min,
    height: HIT.min,
    borderRadius: R.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepValue: { minWidth: 28, textAlign: 'center' },
});
