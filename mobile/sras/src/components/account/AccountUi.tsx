import { Children, cloneElement, isValidElement, type ComponentType, type ReactElement, type ReactNode } from 'react';
import { Image, Modal, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Camera, ChevronRight, Mail, Pencil, Phone } from 'lucide-react-native';
import { C, E, HIT, MAX_FONT_SCALE, R, S } from '@/theme/tokens';
import { Txt } from '@/components/rescue';

// Khối giao diện dùng chung cho màn Tài khoản / Hồ sơ của 3 vai trò (khách, thợ cứu hộ, chủ gara).
// Chỉ trình bày — mọi hành động truyền vào qua props, không gọi API ở đây.

type IconType = ComponentType<{ size?: number; color?: string; strokeWidth?: number }>;

/** Đầu màn: tên màn (khớp nhãn tab) + 1 nút icon bên phải nếu có (thông báo). */
export function AccountTitleBar({
  title,
  action,
}: {
  title: string;
  action?: { icon: IconType; label: string; onPress: () => void; dot?: boolean };
}) {
  const ActionIcon = action?.icon;
  return (
    <View style={styles.titleBar}>
      <Txt variant="title" accessibilityRole="header" style={styles.flex1}>
        {title}
      </Txt>
      {action && ActionIcon ? (
        <Pressable
          onPress={action.onPress}
          accessibilityRole="button"
          accessibilityLabel={action.dot ? `${action.label}, có mục mới` : action.label}
          style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}
        >
          <ActionIcon size={24} color={C.ink} strokeWidth={2} />
          {action.dot ? <View style={styles.dot} /> : null}
        </Pressable>
      ) : null}
    </View>
  );
}

/** Ai đang đăng nhập: ảnh (chạm để đổi), tên, vai trò, số điện thoại, email. Thiếu dữ liệu thì nói thật. */
export function ProfileSummary({
  avatarUri,
  name,
  role,
  phone,
  email,
  onPressAvatar,
  children,
}: {
  avatarUri?: string | null;
  name: string;
  role: string;
  phone?: string | null;
  email?: string | null;
  onPressAvatar: () => void;
  children?: ReactNode;
}) {
  return (
    <View style={styles.card}>
      <View style={styles.profileTop}>
        <Pressable
          onPress={onPressAvatar}
          accessibilityRole="button"
          accessibilityLabel="Đổi ảnh đại diện"
          style={styles.avatarWrap}
        >
          {avatarUri ? <Image source={{ uri: avatarUri }} style={styles.avatar} /> : <View style={styles.avatar} />}
          <View style={styles.avatarBadge}>
            <Camera size={14} color={C.onFill} strokeWidth={2.2} />
          </View>
        </Pressable>
        <View style={styles.flex1}>
          <Txt variant="title" numberOfLines={2}>
            {name}
          </Txt>
          <Txt variant="meta" tone="muted">
            {role}
          </Txt>
        </View>
      </View>
      <View style={styles.contactLines}>
        <View style={styles.contactLine}>
          <Phone size={16} color={C.iconFaint} strokeWidth={2} />
          <Txt variant="meta" num tone={phone ? 'ink' : 'faint'} style={styles.flex1}>
            {phone || 'Chưa có số điện thoại'}
          </Txt>
        </View>
        {email ? (
          <View style={styles.contactLine}>
            <Mail size={16} color={C.iconFaint} strokeWidth={2} />
            <Txt variant="meta" numberOfLines={1} style={styles.flex1}>
              {email}
            </Txt>
          </View>
        ) : null}
      </View>
      {children}
    </View>
  );
}

/** Dải số liệu thật trong 1 khung chia bằng vạch mảnh — không ô màu, không icon. */
export function StatStrip({ items }: { items: { label: string; value: string; onPress?: () => void }[] }) {
  return (
    <View style={styles.statStrip}>
      {items.map((it, i) => {
        const body = (
          <>
            <Txt variant="heading" num numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>
              {it.value}
            </Txt>
            <Txt variant="meta" tone="muted" numberOfLines={1}>
              {it.label}
            </Txt>
          </>
        );
        return (
          <View key={it.label} style={[styles.statCell, i > 0 && styles.statDivider]}>
            {it.onPress ? (
              <Pressable
                onPress={it.onPress}
                accessibilityRole="button"
                accessibilityLabel={`${it.label}: ${it.value}`}
                style={({ pressed }) => [styles.statPress, pressed && styles.pressed]}
              >
                {body}
              </Pressable>
            ) : (
              <View style={styles.statPress}>{body}</View>
            )}
          </View>
        );
      })}
    </View>
  );
}

type RowProps = {
  icon: IconType;
  label: string;
  detail?: string;
  /** Giá trị ngắn bên phải (vd. "2 xe"). */
  value?: string;
  /** Phần tử cạnh nhãn (pill trạng thái / số mới). */
  badge?: ReactNode;
  /** Thay mũi tên bằng phần tử khác (vd. Switch). Không có onPress thì hàng không bấm được. */
  trailing?: ReactNode;
  onPress?: () => void;
  tone?: 'default' | 'danger';
  disabled?: boolean;
  /** Do SettingsGroup tự gán. */
  divider?: boolean;
};

/** Một hàng menu: icon trần + nhãn (+ dòng phụ) + giá trị + mũi tên. Cao ≥ 56. */
export function SettingsRow({ icon: Icon, label, detail, value, badge, trailing, onPress, tone = 'default', disabled, divider }: RowProps) {
  const danger = tone === 'danger';
  const content = (
    <>
      <Icon size={22} color={danger ? C.negative : C.muted} strokeWidth={2} />
      <View style={[styles.rowBody, divider && styles.rowDivider]}>
        <View style={styles.flex1}>
          <View style={styles.rowLabelLine}>
            <Txt variant="body" style={[styles.rowLabel, danger && { color: C.negative }]} numberOfLines={1}>
              {label}
            </Txt>
            {badge}
          </View>
          {detail ? (
            <Txt variant="meta" tone="muted" numberOfLines={2}>
              {detail}
            </Txt>
          ) : null}
        </View>
        {value ? (
          <Txt variant="meta" tone="muted" num maxFontSizeMultiplier={MAX_FONT_SCALE}>
            {value}
          </Txt>
        ) : null}
        {trailing ?? (onPress ? <ChevronRight size={20} color={C.iconFaint} strokeWidth={2} /> : null)}
      </View>
    </>
  );
  if (!onPress) return <View style={styles.row}>{content}</View>;
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={[label, detail, value].filter(Boolean).join(', ')}
      accessibilityState={{ disabled: !!disabled }}
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}
    >
      {content}
    </Pressable>
  );
}

/** Nhóm hàng trong 1 thẻ, tiêu đề nhóm chữ thường màu xám phía trên; vạch ngăn bắt đầu từ cột chữ. */
export function SettingsGroup({ title, children }: { title?: string; children: ReactNode }) {
  const rows = Children.toArray(children).filter(isValidElement) as ReactElement<RowProps>[];
  return (
    <View style={styles.group}>
      {title ? (
        <Txt variant="label" tone="muted" accessibilityRole="header" style={styles.groupTitle}>
          {title}
        </Txt>
      ) : null}
      <View style={styles.groupCard}>{rows.map((r, i) => cloneElement(r, { divider: i > 0 }))}</View>
    </View>
  );
}

/** Sheet chạm vào ảnh đại diện: đổi ảnh / sửa thông tin cá nhân. */
export function AvatarActionSheet({
  visible,
  onClose,
  onPickAvatar,
  onEditProfile,
}: {
  visible: boolean;
  onClose: () => void;
  onPickAvatar: () => void;
  onEditProfile: () => void;
}) {
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <Pressable style={styles.flex1} onPress={onClose} accessibilityRole="button" accessibilityLabel="Đóng" />
        <View style={[styles.sheet, { paddingBottom: insets.bottom + S.lg }]}>
          <View style={styles.handle} />
          <Txt variant="heading" accessibilityRole="header" style={styles.sheetTitle}>
            Ảnh đại diện
          </Txt>
          <SettingsGroup>
            <SettingsRow icon={Camera} label="Đổi ảnh đại diện" onPress={onPickAvatar} />
            <SettingsRow icon={Pencil} label="Sửa thông tin cá nhân" onPress={onEditProfile} />
          </SettingsGroup>
          <Pressable
            onPress={onClose}
            accessibilityRole="button"
            style={({ pressed }) => [styles.cancel, pressed && styles.pressed]}
          >
            <Txt variant="heading">Hủy</Txt>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const AVATAR = 64;

const styles = StyleSheet.create({
  flex1: { flex: 1, minWidth: 0 },
  pressed: { backgroundColor: C.sunken },

  titleBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.sm,
    paddingLeft: S.lg,
    paddingRight: S.sm,
    minHeight: 56,
    backgroundColor: C.surface,
    borderBottomWidth: 1,
    borderBottomColor: C.border,
  },
  iconBtn: { width: HIT.min, height: HIT.min, borderRadius: R.pill, alignItems: 'center', justifyContent: 'center' },
  dot: {
    position: 'absolute',
    top: 10,
    right: 10,
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: C.negative,
    borderWidth: 2,
    borderColor: C.surface,
  },

  card: {
    backgroundColor: C.surface,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: R.card,
    padding: S.lg,
    gap: S.md,
  },
  profileTop: { flexDirection: 'row', alignItems: 'center', gap: S.lg },
  avatarWrap: { width: AVATAR, height: AVATAR },
  avatar: { width: AVATAR, height: AVATAR, borderRadius: AVATAR / 2, backgroundColor: C.sunken },
  avatarBadge: {
    position: 'absolute',
    right: -2,
    bottom: -2,
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: C.ink,
    borderWidth: 2,
    borderColor: C.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  contactLines: { gap: S.xs + 2 },
  contactLine: { flexDirection: 'row', alignItems: 'center', gap: S.sm },

  statStrip: {
    flexDirection: 'row',
    backgroundColor: C.surface,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: R.card,
    overflow: 'hidden',
  },
  statCell: { flex: 1 },
  statDivider: { borderLeftWidth: 1, borderLeftColor: C.border },
  statPress: { paddingVertical: S.md, paddingHorizontal: S.md, minHeight: 64, justifyContent: 'center' },

  group: { gap: S.sm },
  groupTitle: { paddingHorizontal: S.xs },
  groupCard: {
    backgroundColor: C.surface,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: R.card,
    overflow: 'hidden',
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: S.md, paddingLeft: S.lg },
  rowBody: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.sm,
    minHeight: 56,
    paddingVertical: S.sm + 2,
    paddingRight: S.md,
  },
  rowDivider: { borderTopWidth: 1, borderTopColor: C.rule },
  rowLabelLine: { flexDirection: 'row', alignItems: 'center', gap: S.sm },
  rowLabel: { flexShrink: 1 },

  backdrop: { flex: 1, backgroundColor: C.scrim, justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: C.ground,
    borderTopLeftRadius: R.sheet,
    borderTopRightRadius: R.sheet,
    paddingHorizontal: S.lg,
    gap: S.md,
    ...E.e3,
  },
  handle: { width: 40, height: 4, borderRadius: 2, backgroundColor: C.borderStrong, alignSelf: 'center', marginTop: S.sm },
  sheetTitle: { paddingHorizontal: S.xs },
  cancel: {
    minHeight: HIT.primary,
    borderRadius: R.card,
    backgroundColor: C.surface,
    borderWidth: 1,
    borderColor: C.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
