import { Pressable, StyleSheet, View } from 'react-native';
import { Star } from 'lucide-react-native';
import { C, HIT, MAX_FONT_SCALE, R, S } from '@/theme/tokens';
import { Txt } from './Txt';

// Điều khiển phân đoạn 44pt (DS-CMP-16) và hàng sao (DS-CMP-17).

export function SegmentedControl<K extends string>({
  options,
  value,
  onChange,
}: {
  options: { key: K; label: string; count?: number }[];
  value: K;
  onChange: (k: K) => void;
}) {
  return (
    <View style={styles.track} accessibilityRole="tablist">
      {options.map((o) => {
        const on = o.key === value;
        return (
          <Pressable
            key={o.key}
            onPress={() => onChange(o.key)}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            style={[styles.seg, on && styles.segOn]}
          >
            <Txt
              variant="label"
              numberOfLines={1}
              maxFontSizeMultiplier={MAX_FONT_SCALE}
              style={{ color: on ? C.ink : C.muted }}
            >
              {o.label}
              {o.count != null ? ` ${o.count}` : ''}
            </Txt>
          </Pressable>
        );
      })}
    </View>
  );
}

export function StarRow({ value, size = 16 }: { value: number; size?: number }) {
  return (
    <View style={styles.stars} accessibilityLabel={`${value} trên 5 sao`}>
      {[1, 2, 3, 4, 5].map((s) => (
        <Star
          key={s}
          size={size}
          color={s <= Math.round(value) ? C.star : C.starEmpty}
          fill={s <= Math.round(value) ? C.star : C.starEmpty}
          strokeWidth={1.5}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  track: {
    flexDirection: 'row',
    backgroundColor: C.sunken,
    borderRadius: R.pill,
    padding: 3,
    minHeight: HIT.min + 4,
  },
  seg: {
    flex: 1,
    minHeight: HIT.min - 2,
    borderRadius: R.pill,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: S.sm,
  },
  segOn: { backgroundColor: C.surface, borderWidth: 1, borderColor: C.border },
  stars: { flexDirection: 'row', gap: 2 },
});
