import { useState, type ReactNode } from 'react';
import { Image, Pressable, StyleSheet, View } from 'react-native';
import { MessageCircle, Phone, PhoneCall, Star } from 'lucide-react-native';
import { resolveFileUrl } from '@/api/axiosClient';
import { C, HIT, MAX_FONT_SCALE, R, S } from '@/theme/tokens';
import { Txt } from './Txt';

// Thẻ người liên quan tới đơn (thợ cứu hộ / gara) + hàng liên hệ (DS-CMP-13, DS-CMP-14).

function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  return parts[parts.length - 1][0].toUpperCase();
}

type Props = {
  name: string;
  /** "Thợ cứu hộ", "Gara tiếp nhận"... */
  role: string;
  /** Ảnh đại diện (URL tuyệt đối hoặc /uploads/...); trống hoặc lỗi tải thì hiện chữ cái đầu. */
  avatarUrl?: string | null;
  rating?: number | null;
  /** Biển số xe cứu hộ — hiển thị như biển số thật, đủ to để đối chiếu từ xa. */
  plate?: string | null;
  /** Dòng phụ: loại xe, địa chỉ... */
  lines?: (string | null | undefined)[];
  actions?: ReactNode;
  children?: ReactNode;
};

export function PeerCard({ name, role, avatarUrl, rating, plate, lines, actions, children }: Props) {
  const uri = avatarUrl?.trim() ? resolveFileUrl(avatarUrl.trim()) : null;
  // Nhớ URL tải lỗi (không dùng cờ boolean) để đổi sang ảnh khác thì tự thử tải lại.
  const [failedUri, setFailedUri] = useState<string | null>(null);

  return (
    <View style={styles.card}>
      <View style={styles.top}>
        <View style={styles.avatar}>
          {uri && uri !== failedUri ? (
            <Image
              source={{ uri }}
              style={styles.avatarImg}
              onError={() => setFailedUri(uri)}
              accessibilityIgnoresInvertColors
            />
          ) : (
            <Txt variant="heading">{initials(name)}</Txt>
          )}
        </View>
        <View style={styles.info}>
          <Txt variant="meta" tone="muted">
            {role}
          </Txt>
          <Txt variant="heading" numberOfLines={1}>
            {name}
          </Txt>
          {rating != null && rating > 0 ? (
            <View style={styles.rating}>
              <Star size={14} color={C.star} fill={C.star} strokeWidth={2} />
              <Txt variant="meta" num>
                {rating.toFixed(1)}
              </Txt>
            </View>
          ) : null}
        </View>
        {plate ? (
          <View style={styles.plate} accessibilityLabel={`Biển số ${plate}`}>
            <Txt variant="heading" num maxFontSizeMultiplier={MAX_FONT_SCALE}>
              {plate}
            </Txt>
          </View>
        ) : null}
      </View>
      {lines?.filter(Boolean).map((l, i) => (
        <Txt key={i} variant="meta" tone="muted">
          {l}
        </Txt>
      ))}
      {children}
      {actions}
    </View>
  );
}

/** Nhắn tin / Gọi miễn phí (trong app, không lộ số) / Gọi điện — mỗi nút 48pt. */
export function ContactActions({
  onMessage,
  onFreeCall,
  freeCallDisabled,
  onCall,
  phone,
}: {
  onMessage: () => void;
  /** Bỏ trống thì ẩn nút "Gọi miễn phí" (màn không có gọi trong app). */
  onFreeCall?: () => void;
  freeCallDisabled?: boolean;
  onCall: () => void;
  phone?: string | null;
}) {
  return (
    <View style={styles.actions}>
      <ContactButton label="Nhắn tin" icon={MessageCircle} onPress={onMessage} />
      {onFreeCall ? (
        <ContactButton label="Gọi miễn phí" icon={PhoneCall} onPress={onFreeCall} disabled={freeCallDisabled} />
      ) : null}
      <ContactButton label="Gọi điện" icon={Phone} onPress={onCall} disabled={!phone} />
    </View>
  );
}

function ContactButton({
  label,
  icon: Icon,
  onPress,
  disabled,
}: {
  label: string;
  icon: typeof Phone;
  onPress: () => void;
  disabled?: boolean;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      style={({ pressed }) => [styles.contact, pressed && !disabled && styles.contactPressed, disabled && styles.contactOff]}
    >
      <Icon size={18} color={disabled ? C.iconFaint : C.primary} strokeWidth={2.2} />
      <Txt
        variant="label"
        maxFontSizeMultiplier={MAX_FONT_SCALE}
        numberOfLines={1}
        style={{ color: disabled ? C.faint : C.ink }}
      >
        {label}
      </Txt>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: C.surface,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: R.card,
    padding: S.lg,
    gap: S.sm,
  },
  top: { flexDirection: 'row', alignItems: 'center', gap: S.md },
  avatar: {
    width: 48,
    height: 48,
    borderRadius: R.pill,
    backgroundColor: C.sunken,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  avatarImg: { width: '100%', height: '100%' },
  info: { flex: 1, minWidth: 0 },
  rating: { flexDirection: 'row', alignItems: 'center', gap: S.xs, marginTop: 2 },
  plate: {
    borderWidth: 1.5,
    borderColor: C.ink,
    borderRadius: 6,
    paddingHorizontal: S.sm,
    paddingVertical: 2,
    backgroundColor: C.surface,
  },
  actions: { flexDirection: 'row', gap: S.sm, marginTop: S.xs },
  contact: {
    flex: 1,
    minHeight: HIT.contact,
    borderRadius: R.field,
    borderWidth: 1.5,
    borderColor: C.borderStrong,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
    paddingHorizontal: S.xs,
    paddingVertical: S.xs + 2,
  },
  contactPressed: { backgroundColor: C.sunken },
  contactOff: { borderColor: C.border },
});
