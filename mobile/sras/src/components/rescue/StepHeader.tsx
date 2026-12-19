import { Pressable, StyleSheet, View } from 'react-native';
import { ChevronLeft } from 'lucide-react-native';
import { C, E, HIT, R, S } from '@/theme/tokens';
import { Txt } from './Txt';

// Header các bước tạo yêu cầu (DS-CMP-05). Tổng số bước phải lấy theo mode thực tế:
// chỉ mode PICK_GARAGE đi qua màn chọn gara (3 bước); khẩn cấp / gửi thẳng gara = 2 bước.

export function rescueStepTotal(mode?: string): number {
  return mode === 'PICK_GARAGE' ? 3 : 2;
}

type Props = {
  step: number;
  total: number;
  title: string;
  onBack: () => void;
  backDisabled?: boolean;
  /** floating: nổi trên bản đồ (thẻ trắng có bóng); bar: thanh trắng có viền dưới. */
  variant?: 'bar' | 'floating';
};

export function StepHeader({ step, total, title, onBack, backDisabled, variant = 'bar' }: Props) {
  const floating = variant === 'floating';
  return (
    <View style={[styles.row, floating ? styles.rowFloating : styles.rowBar]}>
      <Pressable
        onPress={onBack}
        disabled={backDisabled}
        accessibilityRole="button"
        accessibilityLabel="Quay lại"
        hitSlop={6}
        style={({ pressed }) => [
          styles.back,
          floating && styles.backFloating,
          pressed && styles.backPressed,
          backDisabled && styles.dim,
        ]}
      >
        <ChevronLeft size={24} color={C.ink} strokeWidth={2.2} />
      </Pressable>

      <View
        style={[styles.titleBox, floating && styles.titleBoxFloating]}
        accessible
        accessibilityLabel={`${title}, bước ${step} trên ${total}`}
      >
        <Txt variant="heading" numberOfLines={1}>
          {title}
        </Txt>
        <View style={styles.progressRow}>
          <Txt variant="meta" tone="muted" num>
            Bước {step}/{total}
          </Txt>
          <View style={styles.segs}>
            {Array.from({ length: total }).map((_, i) => (
              <View key={i} style={[styles.seg, i < step && styles.segOn]} />
            ))}
          </View>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: S.sm },
  rowBar: {
    paddingHorizontal: S.md,
    paddingVertical: S.sm,
    backgroundColor: C.surface,
    borderBottomWidth: 1,
    borderBottomColor: C.border,
  },
  rowFloating: { paddingHorizontal: S.md, paddingTop: S.sm },
  back: {
    width: HIT.min,
    height: HIT.min,
    borderRadius: R.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  backFloating: { backgroundColor: C.surface, ...E.e1 },
  backPressed: { backgroundColor: C.sunken },
  dim: { opacity: 0.5 },
  titleBox: { flex: 1, minHeight: HIT.min, justifyContent: 'center' },
  titleBoxFloating: {
    backgroundColor: C.surface,
    borderRadius: R.field,
    paddingHorizontal: S.md,
    paddingVertical: S.xs + 2,
    ...E.e1,
  },
  progressRow: { flexDirection: 'row', alignItems: 'center', gap: S.sm, marginTop: 2 },
  segs: { flexDirection: 'row', gap: S.xs, flex: 1, maxWidth: 120 },
  seg: { flex: 1, height: 4, borderRadius: R.pill, backgroundColor: C.border },
  segOn: { backgroundColor: C.accent },
});
