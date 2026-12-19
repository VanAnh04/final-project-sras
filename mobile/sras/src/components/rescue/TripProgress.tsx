import { StyleSheet, View } from 'react-native';
import { C, S, TONE } from '@/theme/tokens';
import { rescueStatusShort } from '@/utils/rescueStatus';
import { Txt } from './Txt';

// Dải chặng của một chuyến cứu hộ (design-system §12): Nhận đơn · Di chuyển · Đến nơi · Sửa/Kéo xe · Thu tiền.
// Không đánh số; chặng đã qua và chặng hiện tại tô màu tone của trạng thái, chặng sau để xám.

const STAGE_OF: Record<string, number> = {
  ACCEPTED: 0,
  ASSIGNED: 0,
  EN_ROUTE: 1,
  ARRIVED: 2,
  DIAGNOSED: 2,
  REPAIRING_ONSITE: 3,
  TOWING: 3,
  TOW_TO_GARAGE: 3,
  COMPLETED: 4,
  AWAITING_PAYMENT: 4,
  PAID: 5,
  RATED: 5,
};

export function TripProgress({ status, towing }: { status?: string | null; towing?: boolean }) {
  const stage = status ? STAGE_OF[status] : undefined;
  if (stage == null) return null;
  const tone = rescueStatusShort(status)?.tone ?? 'neutral';
  const solid = TONE[tone].solid;
  const labels = ['Nhận đơn', 'Di chuyển', 'Đến nơi', towing ? 'Kéo xe' : 'Sửa xe', 'Thu tiền'];
  const current = Math.min(stage, labels.length - 1);
  const finished = stage >= labels.length;

  return (
    <View
      style={styles.wrap}
      accessible
      accessibilityLabel={
        finished ? 'Chuyến đã hoàn tất' : `Chặng ${current + 1} trên ${labels.length}: ${labels[current]}`
      }
    >
      {labels.map((l, i) => {
        const reached = i <= current;
        const isCurrent = i === current && !finished;
        return (
          <View key={l} style={styles.step}>
            <View style={[styles.bar, { backgroundColor: reached ? solid : C.border }]} />
            <Txt
              variant={isCurrent ? 'label' : 'meta'}
              tone={isCurrent ? 'ink' : reached ? 'muted' : 'faint'}
              numberOfLines={1}
              // Dải chặng hẹp (5 cột) nên trần phóng chữ thấp hơn MAX_FONT_SCALE.
              maxFontSizeMultiplier={1.2}
              adjustsFontSizeToFit
              style={styles.label}
            >
              {l}
            </Txt>
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flexDirection: 'row', gap: S.xs },
  step: { flex: 1, gap: S.xs + 2, minWidth: 0 },
  bar: { height: 4, borderRadius: 2 },
  label: { maxWidth: '100%' },
});
