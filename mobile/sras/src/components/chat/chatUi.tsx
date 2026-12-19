import { useState } from 'react';
import { Image, StyleSheet, View } from 'react-native';
import { AVATAR_TINTS } from '@/theme/tokens';
import { Txt } from '@/components/rescue';

// Phần hiển thị dùng chung cho hộp thư (ChatInbox), màn trò chuyện (app/chat.tsx) và màn gọi (CallOverlay).
// Chỉ là định dạng / trình bày — không gọi API, không giữ state nghiệp vụ. Nhãn vai dùng `PEER_LABEL` (utils/call).

/** Tin nhắn có phải nhật ký cuộc gọi không (giữ nguyên quy tắc nhận diện cũ). */
export const isCallMessage = (content?: string | null): boolean => {
  if (!content) return false;
  return (
    content.startsWith('Cuộc gọi') ||
    content.startsWith('Đã hủy cuộc gọi') ||
    content.includes('Cuộc gọi thoại') ||
    content.includes('Cuộc gọi nhỡ') ||
    content.includes('Cuộc gọi bị từ chối') ||
    content.includes('Cuộc gọi không thành công')
  );
};

export type CallLogKind = 'outgoing' | 'incoming' | 'missed' | 'unanswered' | 'declined' | 'failed';

/**
 * Diễn giải nội dung nhật ký cuộc gọi thành tiêu đề + dòng phụ theo góc nhìn người xem.
 * `missed` = cuộc gọi đến mà mình bỏ lỡ (cần chú ý); `unanswered` = mình gọi đi nhưng không ai nghe.
 */
export const describeCall = (
  content: string,
  mine: boolean,
): { kind: CallLogKind; title: string; detail: string } => {
  const duration = content.startsWith('Cuộc gọi thoại') ? content.split('·')[1]?.trim() || '' : '';
  if (content.startsWith('Cuộc gọi thoại')) {
    return { kind: mine ? 'outgoing' : 'incoming', title: mine ? 'Cuộc gọi đi' : 'Cuộc gọi đến', detail: duration };
  }
  if (content === 'Cuộc gọi nhỡ') {
    return mine
      ? { kind: 'unanswered', title: 'Cuộc gọi đi', detail: 'Không trả lời' }
      : { kind: 'missed', title: 'Cuộc gọi nhỡ', detail: '' };
  }
  if (content === 'Cuộc gọi bị từ chối') {
    return mine
      ? { kind: 'declined', title: 'Cuộc gọi đi', detail: 'Bị từ chối' }
      : { kind: 'declined', title: 'Bạn đã từ chối', detail: 'Cuộc gọi đến' };
  }
  if (content.includes('không thành công')) {
    return { kind: 'failed', title: 'Cuộc gọi không thành công', detail: '' };
  }
  return { kind: mine ? 'outgoing' : 'incoming', title: content, detail: '' };
};

/** Chọn màu nhận diện ổn định theo id (hoặc tên) — cùng người luôn cùng màu ở mọi màn. */
export const avatarTint = (seed: string | number | null | undefined) => {
  const s = String(seed ?? '');
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return AVATAR_TINTS[h % AVATAR_TINTS.length];
};

/** Chữ cái đại diện: chữ đầu của TÊN (từ cuối) — "Nguyễn Văn An" → "A". */
export const initialOf = (name?: string | null): string => {
  const parts = (name || '').trim().split(/\s+/).filter(Boolean);
  return parts.length ? parts[parts.length - 1][0].toUpperCase() : '?';
};

/** Avatar tròn: ảnh nếu có (lỗi ảnh thì về chữ cái), không thì chữ cái trên nền nhạt nhận diện. */
export function Avatar({
  name,
  uri,
  seed,
  size = 48,
}: {
  name?: string | null;
  uri?: string | null;
  seed?: string | number | null;
  size?: number;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  const tint = avatarTint(seed ?? name);
  const box = { width: size, height: size, borderRadius: size / 2 };
  if (uri && failed !== uri) {
    return (
      <Image
        source={{ uri }}
        style={[box, styles.image]}
        onError={() => setFailed(uri)}
        accessibilityIgnoresInvertColors
      />
    );
  }
  return (
    <View style={[box, styles.fallback, { backgroundColor: tint.bg }]}>
      <Txt
        variant={size >= 44 ? 'heading' : 'label'}
        allowFontScaling={false}
        style={{ color: tint.ink, fontSize: Math.round(size * 0.4), lineHeight: Math.round(size * 0.5) }}
      >
        {initialOf(name)}
      </Txt>
    </View>
  );
}

const styles = StyleSheet.create({
  image: { backgroundColor: AVATAR_TINTS[4].bg },
  fallback: { alignItems: 'center', justifyContent: 'center' },
});
