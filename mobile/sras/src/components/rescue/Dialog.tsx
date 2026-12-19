import type { ComponentType, ReactNode } from 'react';
import { Modal, StyleSheet, View } from 'react-native';
import { C, E, R, S, TONE, type Tone } from '@/theme/tokens';
import { Txt } from './Txt';

// Hộp thoại giữa màn cho thợ cứu hộ (xác nhận / báo kết quả). Icon trần theo tone (DS-CMP-10), tiêu đề `title`,
// một câu nói việc tiếp theo, rồi các nút (`Button`) — tối đa một nút primary (DS-CMP-01).

type IconType = ComponentType<{ size?: number; color?: string; strokeWidth?: number }>;

type Props = {
  visible: boolean;
  onRequestClose: () => void;
  tone?: Tone;
  icon?: IconType;
  title: string;
  body?: string;
  children?: ReactNode;
};

export function Dialog({ visible, onRequestClose, tone = 'neutral', icon: Icon, title, body, children }: Props) {
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onRequestClose}>
      <View style={styles.overlay}>
        <View style={styles.box} accessibilityViewIsModal>
          {Icon ? <Icon size={28} color={TONE[tone].solid} strokeWidth={2.2} /> : null}
          <Txt variant="title" accessibilityRole="header">
            {title}
          </Txt>
          {body ? (
            <Txt variant="body" tone="muted">
              {body}
            </Txt>
          ) : null}
          {children ? <View style={styles.actions}>{children}</View> : null}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: C.scrim, justifyContent: 'center', alignItems: 'center', padding: S.xl },
  box: {
    width: '100%',
    maxWidth: 380,
    backgroundColor: C.surface,
    borderRadius: R.sheet,
    padding: S.xl,
    gap: S.md,
    ...E.e3,
  },
  actions: { gap: S.sm, marginTop: S.sm },
});
