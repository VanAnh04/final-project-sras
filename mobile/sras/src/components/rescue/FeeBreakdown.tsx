import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { C, S } from '@/theme/tokens';
import { formatVnd } from '@/utils/rescueFee';
import { Txt } from './Txt';

// Bảng tiền (DS-CMP-15): nhãn trái, số tiền phải dạng tabular, không đánh số dòng.
// Tổng là con số to nhất của khối, màu mực trên nền trắng (không cam trên nền cam).

export type MoneyLine = {
  label: string;
  sub?: string | null;
  amount: number;
  /** Khoản trừ (tiền cọc): hiện dấu − và màu xanh lá. */
  deduct?: boolean;
  /** Dòng con (hạng mục sửa chữa) thụt lề, chữ nhỏ hơn. */
  child?: boolean;
  /** Thay số tiền bằng chữ (ví dụ "Theo báo giá"). */
  valueText?: string;
};

export function MoneyRow({ line }: { line: MoneyLine }) {
  const color = line.deduct ? C.positive : C.ink;
  return (
    <View style={[styles.row, line.child && styles.rowChild]}>
      <View style={styles.labelCol}>
        <Txt variant={line.child ? 'meta' : 'body'} tone={line.child ? 'muted' : 'ink'}>
          {line.label}
        </Txt>
        {line.sub ? (
          <Txt variant="meta" tone="muted">
            {line.sub}
          </Txt>
        ) : null}
      </View>
      <Txt variant={line.child ? 'meta' : 'body'} num style={[styles.amount, { color }, !line.child && styles.amountStrong]}>
        {line.valueText ?? `${line.deduct ? '−' : ''}${formatVnd(line.amount)}`}
      </Txt>
    </View>
  );
}

export function FeeBreakdown({
  lines,
  total,
  footer,
}: {
  lines: MoneyLine[];
  /** size 'title' khi bảng tiền là thông tin phụ của màn (con số chính của màn là thứ khác, ví dụ ETA). */
  total?: { label: string; amount: number; hint?: string; size?: 'figure' | 'title' };
  footer?: ReactNode;
}) {
  return (
    <View>
      {lines.map((l, i) => (
        <MoneyRow key={`${l.label}-${i}`} line={l} />
      ))}
      {total ? (
        <View style={styles.total}>
          <View style={styles.labelCol}>
            <Txt variant="heading">{total.label}</Txt>
            {total.hint ? (
              <Txt variant="meta" tone="muted">
                {total.hint}
              </Txt>
            ) : null}
          </View>
          <Txt variant={total.size ?? 'figure'} num style={styles.amount} adjustsFontSizeToFit numberOfLines={1}>
            {formatVnd(total.amount)}
          </Txt>
        </View>
      ) : null}
      {footer}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: S.md, paddingVertical: S.sm },
  rowChild: { paddingVertical: S.xs, paddingLeft: S.md },
  labelCol: { flex: 1, minWidth: 0 },
  amount: { textAlign: 'right', flexShrink: 0 },
  amountStrong: { fontWeight: '600' },
  total: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.md,
    marginTop: S.sm,
    paddingTop: S.md,
    borderTopWidth: 1,
    borderTopColor: C.border,
  },
});
