import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { C, E, S } from '@/theme/tokens';
import { Txt } from './Txt';

// Thanh hành động cố định ở đáy (DS-CMP-06): vùng ngón cái, chứa nút chính.
// `hint` nói lý do nút đang khoá hoặc tóm tắt lựa chọn — luôn đọc được (không xám nhạt).
// `safeBottom=false` khi màn đã có tab bar bên dưới (payment) hoặc SafeAreaView đã xử lý cạnh dưới.

type Props = {
  children: ReactNode;
  hint?: string;
  hintTone?: 'muted' | 'warning' | 'negative';
  safeBottom?: boolean;
};

export function StickyActionBar({ children, hint, hintTone = 'muted', safeBottom = true }: Props) {
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.bar, { paddingBottom: (safeBottom ? insets.bottom : 0) + S.md }]}>
      {hint ? (
        <Txt variant="meta" tone={hintTone} numberOfLines={2} style={styles.hint}>
          {hint}
        </Txt>
      ) : null}
      <View style={styles.actions}>{children}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    backgroundColor: C.surface,
    paddingHorizontal: S.lg,
    paddingTop: S.md,
    borderTopWidth: 1,
    borderTopColor: C.border,
    ...E.e2,
  },
  hint: { marginBottom: S.sm },
  actions: { gap: S.sm },
});
