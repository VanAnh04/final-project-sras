import type { ReactNode } from 'react';
import { ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { C, E, R, S } from '@/theme/tokens';

// Sheet đáy nằm trên bản đồ (DS-STF-04): nội dung cuộn được trong tối đa ~60% chiều cao màn,
// hành động chính (thanh trượt / nút) dính ở `footer` nên không bao giờ bị cuộn mất.
// Đặt cạnh WebView bản đồ (không bọc nó) để bản đồ không bị remount.

type Props = {
  children: ReactNode;
  footer?: ReactNode;
  /** Tỉ lệ chiều cao tối đa so với màn. */
  maxHeightRatio?: number;
  /** false khi bên dưới đã có tab bar lo phần safe-area. */
  safeBottom?: boolean;
};

export function JobSheet({ children, footer, maxHeightRatio = 0.6, safeBottom = false }: Props) {
  const { height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.sheet, { maxHeight: height * maxHeightRatio }]}>
      <View style={styles.grabber} />
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        {children}
      </ScrollView>
      {footer ? (
        <View style={[styles.footer, { paddingBottom: (safeBottom ? insets.bottom : 0) + S.md }]}>{footer}</View>
      ) : (
        <View style={{ height: (safeBottom ? insets.bottom : 0) + S.sm }} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  sheet: {
    backgroundColor: C.surface,
    borderTopLeftRadius: R.sheet,
    borderTopRightRadius: R.sheet,
    ...E.e2,
  },
  grabber: {
    alignSelf: 'center',
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: C.borderStrong,
    marginTop: S.sm,
    marginBottom: S.xs,
  },
  scroll: { flexGrow: 0, flexShrink: 1 },
  content: { paddingHorizontal: S.lg, paddingTop: S.sm, paddingBottom: S.md, gap: S.lg },
  footer: {
    paddingHorizontal: S.lg,
    paddingTop: S.md,
    borderTopWidth: 1,
    borderTopColor: C.border,
    gap: S.sm,
  },
});
