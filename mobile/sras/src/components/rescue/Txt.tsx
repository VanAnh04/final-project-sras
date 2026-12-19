import { Text, type TextProps, type TextStyle } from 'react-native';
import { C, NUM, T, type TextVariant } from '@/theme/tokens';

// Chữ theo thang của design system (DS-TYP). Không tự đặt fontSize trong màn — chọn variant.

export type TextTone =
  | 'ink'
  | 'muted'
  | 'faint'
  | 'accent'
  | 'onFill'
  | 'positive'
  | 'negative'
  | 'warning'
  | 'info';

const TONE_COLOR: Record<TextTone, string> = {
  ink: C.ink,
  muted: C.muted,
  faint: C.faint,
  accent: C.accentInk,
  onFill: C.onFill,
  positive: C.positive,
  negative: C.negative,
  warning: C.warningInk,
  info: C.info,
};

type Props = TextProps & {
  variant?: TextVariant;
  tone?: TextTone;
  /** Số dạng tabular (tiền, giờ, km) để các chữ số thẳng cột. */
  num?: boolean;
  align?: TextStyle['textAlign'];
};

export function Txt({ variant = 'body', tone = 'ink', num, align, style, ...rest }: Props) {
  return (
    <Text
      {...rest}
      style={[T[variant], { color: TONE_COLOR[tone] }, num && NUM, align ? { textAlign: align } : null, style]}
    />
  );
}
