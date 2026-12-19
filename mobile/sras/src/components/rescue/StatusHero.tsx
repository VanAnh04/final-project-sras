import type { ComponentType, ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { S, TONE, type Tone } from '@/theme/tokens';
import { Txt } from './Txt';

// Khối trạng thái đầu sheet theo dõi đơn (DS-CMP-12): mọi trạng thái cùng một khuôn.
// Câu trả lời cho "chuyện gì đang xảy ra?" là tiêu đề; con số quan trọng nhất (ETA, tiền) là thứ to nhất.

type IconType = ComponentType<{ size?: number; color?: string; strokeWidth?: number }>;

type Props = {
  tone: Tone;
  icon?: IconType;
  title: string;
  body?: string;
  /** Con số chính: { value: '12', unit: 'phút', caption: 'còn 3,2 km' }. */
  figure?: { value: string; unit?: string; caption?: string };
  /** Phần tử bên phải tiêu đề (spinner, đồng hồ...). */
  aside?: ReactNode;
  children?: ReactNode;
};

export function StatusHero({ tone, icon: Icon, title, body, figure, aside, children }: Props) {
  const t = TONE[tone];
  return (
    <View style={styles.wrap} accessibilityRole="header" accessibilityLiveRegion="polite">
      <View style={styles.titleRow}>
        {Icon ? (
          <View style={styles.icon}>
            <Icon size={24} color={t.solid} strokeWidth={2.4} />
          </View>
        ) : null}
        <Txt variant="title" style={styles.title}>
          {title}
        </Txt>
        {aside}
      </View>
      {figure ? (
        <View style={styles.figureRow}>
          <Txt variant="figure" num style={{ color: t.solid }}>
            {figure.value}
          </Txt>
          {figure.unit ? (
            <Txt variant="heading" style={{ color: t.solid }}>
              {figure.unit}
            </Txt>
          ) : null}
          {figure.caption ? (
            <Txt variant="body" tone="muted" style={styles.caption}>
              {figure.caption}
            </Txt>
          ) : null}
        </View>
      ) : null}
      {body ? (
        <Txt variant="body" tone="muted">
          {body}
        </Txt>
      ) : null}
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: S.sm },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: S.sm },
  icon: { marginTop: 1 },
  title: { flex: 1 },
  figureRow: { flexDirection: 'row', alignItems: 'baseline', gap: S.xs + 2, flexWrap: 'wrap' },
  caption: { marginLeft: S.sm },
});
