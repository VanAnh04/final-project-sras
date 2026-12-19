import React, { useCallback, useEffect, useMemo, useState, type ComponentType } from 'react';
import {
  View,
  StyleSheet,
  StatusBar,
  Pressable,
  ScrollView,
  RefreshControl,
  TextInput,
  Modal,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect, useRouter } from 'expo-router';
import {
  ChevronRight,
  Image as ImageIcon,
  MessageCircle,
  PhoneIncoming,
  PhoneMissed,
  PhoneOff,
  PhoneOutgoing,
  Search,
  Users,
  X,
} from 'lucide-react-native';
import { useAuth } from '../contexts/AuthContext';
import { chatApi, ConversationDto, ChatContactDto } from '../api/chatApi';
import { chatSocket } from '../realtime/chatSocket';
import { resolveFileUrl } from '../api/axiosClient';
import * as SecureStore from 'expo-secure-store';
import { C, E, HIT, INPUT_TEXT, MAX_FONT_SCALE, R, S } from '@/theme/tokens';
import { Button, EmptyState, Skeleton, Txt } from '@/components/rescue';
import { PEER_LABEL } from '../utils/call';
import { Avatar, describeCall, isCallMessage } from './chat/chatUi';
import { rescueStatusShort } from '../utils/rescueStatus';

type IconType = ComponentType<{ size?: number; color?: string; strokeWidth?: number }>;

/** Preview tin nhắn mới nhất: chữ + icon (cuộc gọi / ảnh) thay cho emoji. */
const previewOf = (c: ConversationDto): { text: string; icon?: IconType; alert?: boolean } => {
  const content = c.lastContent?.trim();
  if (content) {
    if (isCallMessage(content)) {
      const call = describeCall(content, c.lastFromMe);
      const text = call.detail ? `${call.title} · ${call.detail}` : call.title;
      const icon =
        call.kind === 'missed'
          ? PhoneMissed
          : call.kind === 'incoming'
            ? PhoneIncoming
            : call.kind === 'outgoing'
              ? PhoneOutgoing
              : PhoneOff;
      return { text, icon, alert: call.kind === 'missed' };
    }
    return { text: c.lastFromMe ? `Bạn: ${content}` : content };
  }
  if (c.lastImageUrl) {
    return { text: c.lastFromMe ? 'Bạn: Hình ảnh' : 'Hình ảnh', icon: ImageIcon };
  }
  return { text: 'Bắt đầu trò chuyện' };
};

/** Giờ/ngày gọn cho danh sách hội thoại. */
const fmtTime = (iso?: string | null): string => {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const p = (n: number) => String(n).padStart(2, '0');
  if (sameDay) return `${p(d.getHours())}:${p(d.getMinutes())}`;
  if (d.toDateString() === yesterday.toDateString()) return 'Hôm qua';
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}`;
};

export default function ChatInbox() {
  const router = useRouter();
  const { user } = useAuth();
  const insets = useSafeAreaInsets();

  const isCustomer = user?.role === 'CUSTOMER';
  const isGarageOwner = user?.role === 'GARAGE_OWNER';
  const isGarageStaff = user?.role === 'GARAGE_STAFF';

  const [items, setItems] = useState<ConversationDto[]>([]);
  const [contacts, setContacts] = useState<ChatContactDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  const [showStaffModal, setShowStaffModal] = useState(false);
  const [staffSearchQuery, setStaffSearchQuery] = useState('');
  const [readMap, setReadMap] = useState<Record<string, string>>({});

  const getConvoKey = useCallback((c: ConversationDto) => {
    return c.peerId ? `peer_${c.peerId}` : `req_${c.rescueRequestId}_${c.peerName}`;
  }, []);

  const isConversationUnread = useCallback(
    (c: ConversationDto) => {
      // Nếu không có tin nhắn nào -> không phải chưa đọc
      if (!c.lastContent && !c.lastImageUrl) return false;
      // Nếu tin nhắn cuối do chính mình gửi đi -> ĐÃ ĐỌC (không bao giờ hiển thị chưa đọc cho tin mình gửi)
      if (c.lastFromMe) return false;
      // Nếu không có mốc thời gian -> coi như đã đọc
      if (!c.lastAt) return false;

      const key = getConvoKey(c);
      const lastReadAt = readMap[key];
      if (!lastReadAt) {
        // Có tin nhắn từ người khác gửi đến mà chưa từng mở -> CHƯA ĐỌC
        return true;
      }
      return new Date(c.lastAt).getTime() > new Date(lastReadAt).getTime();
    },
    [readMap, getConvoKey]
  );

  const markConvoAsRead = useCallback(
    (c: ConversationDto) => {
      const key = getConvoKey(c);
      const nowIso = new Date().toISOString();
      setReadMap((prev) => {
        const next = { ...prev, [key]: nowIso };
        SecureStore.setItemAsync(`chat_last_read_${user?.id || 'default'}`, JSON.stringify(next)).catch(() => {});
        return next;
      });
    },
    [getConvoKey, user?.id]
  );

  const load = useCallback(async () => {
    try {
      const [convoData, contactData] = await Promise.all([
        chatApi.getConversations().catch(() => []),
        chatApi.getSuggestedContacts().catch(() => []),
      ]);
      setItems(convoData);
      setContacts(contactData);
    } catch {
      // Giữ danh sách cũ khi lỗi mạng tạm thời
    } finally {
      setLoading(false);
    }
  }, []);

  // 1. Toàn bộ nhân viên của gara dành cho Chủ gara (dùng cho popup & tìm kiếm)
  const garageStaffList = useMemo(() => {
    return contacts.filter((c) => c.role === 'STAFF');
  }, [contacts]);

  // 2. Thông tin Chủ gara dành cho Nhân viên
  const garageOwnerContact = useMemo(() => {
    return contacts.find((c) => c.role === 'GARAGE');
  }, [contacts]);

  // 3. Khử trùng danh sách hội thoại và lọc chặt chẽ theo yêu cầu:
  // - Khách hàng: CHỈ list những người TỪNG nhắn tin
  // - Nhân viên: CHỈ list những khách hàng TỪNG nhắn tin VÀ Chủ gara
  // - Chủ gara: CHỈ list những người TỪNG nhắn tin (kèm popup riêng để nhắn cho nhân viên)
  const deduplicatedItems = useMemo(() => {
    const map = new Map<number | string, ConversationDto>();

    for (const c of items) {
      // Khách hàng: TUYỆT ĐỐI không chat với khách hàng khác, chỉ hiện những ai từng nhắn tin (GARA, STAFF)
      if (isCustomer && c.peerRole === 'CUSTOMER') continue;

      // Chủ gara: Không hiển thị chủ gara khác
      if (isGarageOwner && c.peerRole === 'GARAGE') continue;

      // Nhân viên: "chỉ list những khách hàng từng nhắn tin và chủ gara"
      if (isGarageStaff && c.peerRole !== 'CUSTOMER' && c.peerRole !== 'GARAGE') continue;

      const key = c.peerId ? `id:${c.peerId}` : c.peerPhone ? `phone:${c.peerPhone}` : `${c.rescueRequestId}:${c.peerName}`;
      const existing = map.get(key);
      if (!existing) {
        map.set(key, c);
      } else {
        const existingTime = existing.lastAt ? new Date(existing.lastAt).getTime() : 0;
        const curTime = c.lastAt ? new Date(c.lastAt).getTime() : 0;
        if (curTime > existingTime) {
          map.set(key, c);
        }
      }
    }

    const list = Array.from(map.values()).sort((a, b) => {
      const tA = a.lastAt ? new Date(a.lastAt).getTime() : 0;
      const tB = b.lastAt ? new Date(b.lastAt).getTime() : 0;
      return tB - tA;
    });

    // Đối với Nhân viên: Luôn luôn có Chủ gara để tiện liên hệ trao đổi
    if (isGarageStaff && garageOwnerContact) {
      const hasOwner = list.some((c) => c.peerRole === 'GARAGE' || c.peerId === garageOwnerContact.userId);
      if (!hasOwner) {
        const ownerItem: ConversationDto = {
          rescueRequestId: garageOwnerContact.rescueRequestId || 0,
          rescueCode: garageOwnerContact.rescueCode,
          peerId: garageOwnerContact.userId,
          peerRole: 'GARAGE',
          peerName: garageOwnerContact.name,
          peerPhone: garageOwnerContact.phone,
          peerAvatarUrl: garageOwnerContact.avatarUrl,
          lastContent: 'Bắt đầu trò chuyện với chủ gara',
          lastAt: undefined,
          lastFromMe: false,
        };
        list.unshift(ownerItem);
      }
    }

    return list;
  }, [items, isCustomer, isGarageOwner, isGarageStaff, garageOwnerContact]);

  const totalUnreadCount = useMemo(() => {
    return deduplicatedItems.filter((c) => isConversationUnread(c)).length;
  }, [deduplicatedItems, isConversationUnread]);

  useFocusEffect(
    useCallback(() => {
      let alive = true;
      (async () => {
        try {
          const stored = await SecureStore.getItemAsync(`chat_last_read_${user?.id || 'default'}`);
          if (stored && alive) {
            setReadMap(JSON.parse(stored));
          }
        } catch {}
        await load();
        if (!alive) return;
      })();
      return () => {
        alive = false;
      };
    }, [load, user?.id]),
  );

  useEffect(() => {
    const unsub = chatSocket.onAnyMessage(() => {
      load();
    });
    return unsub;
  }, [load]);

  const onRefresh = async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };

  // Mở màn chat từ conversation
  const openChatFromConvo = (c: ConversationDto) => {
    markConvoAsRead(c);
    router.push({
      pathname: '/chat',
      params: {
        requestId: String(c.rescueRequestId),
        peer: c.peerRole,
        peerId: String(c.peerId),
        peerName: c.peerName,
        peerPhone: c.peerPhone || '',
        peerRole: PEER_LABEL[c.peerRole] || 'Đội cứu hộ',
        peerAvatar: c.peerAvatarUrl || '',
      },
    } as any);
  };

  // Mở màn chat từ gợi ý contact
  const openChatFromContact = (cnt: ChatContactDto) => {
    const existing = deduplicatedItems.find((c) => c.peerId === cnt.userId);
    if (existing) {
      markConvoAsRead(existing);
    } else {
      const key = `peer_${cnt.userId}`;
      const nowIso = new Date().toISOString();
      setReadMap((prev) => {
        const next = { ...prev, [key]: nowIso };
        SecureStore.setItemAsync(`chat_last_read_${user?.id || 'default'}`, JSON.stringify(next)).catch(() => {});
        return next;
      });
    }
    const reqId = cnt.rescueRequestId || existing?.rescueRequestId || 0;

    router.push({
      pathname: '/chat',
      params: {
        requestId: String(reqId),
        peer: cnt.role,
        peerId: String(cnt.userId),
        peerName: cnt.name,
        peerPhone: cnt.phone || '',
        peerRole: cnt.roleLabel || PEER_LABEL[cnt.role],
        peerAvatar: cnt.avatarUrl || '',
      },
    } as any);
  };

  // Lọc danh sách hội thoại theo ô tìm kiếm
  const filteredConversations = useMemo(() => {
    if (!searchQuery.trim()) return deduplicatedItems;
    const q = searchQuery.toLowerCase().trim();
    return deduplicatedItems.filter((c) => {
      const matchName = (c.peerName || '').toLowerCase().includes(q);
      const matchPhone = (c.peerPhone || '').toLowerCase().includes(q);
      const matchCode = (c.rescueCode || '').toLowerCase().includes(q);
      const matchRole = (PEER_LABEL[c.peerRole] || '').toLowerCase().includes(q);
      return matchName || matchPhone || matchCode || matchRole;
    });
  }, [deduplicatedItems, searchQuery]);

  // Lọc danh sách nhân viên trong modal của Chủ gara
  const filteredStaffInModal = useMemo(() => {
    if (!staffSearchQuery.trim()) return garageStaffList;
    const q = staffSearchQuery.toLowerCase().trim();
    return garageStaffList.filter((s) => {
      const matchName = (s.name || '').toLowerCase().includes(q);
      const matchPhone = (s.phone || '').toLowerCase().includes(q);
      return matchName || matchPhone;
    });
  }, [garageStaffList, staffSearchQuery]);

  const searching = searchQuery.trim().length > 0;
  const searchPlaceholder = isCustomer
    ? 'Tìm gara, thợ cứu hộ, mã đơn'
    : isGarageOwner
      ? 'Tìm khách, thợ, mã đơn'
      : 'Tìm khách, chủ gara, mã đơn';

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <StatusBar barStyle="dark-content" />

      {/* Tiêu đề + số hội thoại chưa đọc + tìm kiếm */}
      <View style={styles.header}>
        <View style={styles.titleRow}>
          <Txt variant="title" accessibilityRole="header">
            Tin nhắn
          </Txt>
          {totalUnreadCount > 0 && (
            <View style={styles.unreadPill} accessibilityLabel={`${totalUnreadCount} cuộc trò chuyện chưa đọc`}>
              <Txt variant="label" num maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: C.accentInk }}>
                {totalUnreadCount} chưa đọc
              </Txt>
            </View>
          )}
        </View>

        <View style={styles.searchField}>
          <Search size={18} color={C.muted} strokeWidth={2.2} />
          <TextInput
            style={styles.searchInput}
            placeholder={searchPlaceholder}
            placeholderTextColor={C.faint}
            value={searchQuery}
            onChangeText={setSearchQuery}
            returnKeyType="search"
            accessibilityLabel="Tìm cuộc trò chuyện"
          />
          {searchQuery.length > 0 && (
            <Pressable
              onPress={() => setSearchQuery('')}
              hitSlop={12}
              accessibilityRole="button"
              accessibilityLabel="Xóa tìm kiếm"
              style={styles.clearBtn}
            >
              <X size={18} color={C.muted} strokeWidth={2.2} />
            </Pressable>
          )}
        </View>
      </View>

      {loading ? (
        <View accessibilityLabel="Đang tải tin nhắn">
          {[0, 1, 2, 3, 4].map((i) => (
            <View key={i} style={styles.row}>
              <Skeleton width={48} height={48} radius={24} />
              <View style={styles.rowBody}>
                <Skeleton width="55%" height={16} />
                <Skeleton width="80%" height={14} style={{ marginTop: S.sm }} />
                <Skeleton width="40%" height={12} style={{ marginTop: S.sm }} />
              </View>
            </View>
          ))}
        </View>
      ) : (
        <ScrollView
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{ paddingBottom: S.xxl }}
          keyboardShouldPersistTaps="handled"
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={C.accent} />}
        >
          {/* Chủ gara: lối vào nhắn cho nhân viên của gara */}
          {isGarageOwner && !searching && (
            <Pressable
              style={({ pressed }) => [styles.staffEntry, pressed && styles.pressed]}
              onPress={() => setShowStaffModal(true)}
              accessibilityRole="button"
              accessibilityLabel={`Nhắn tin cho nhân viên của gara, ${garageStaffList.length} người`}
            >
              <Users size={20} color={C.ink} strokeWidth={2} />
              <View style={styles.flex}>
                <Txt variant="label">Nhắn cho nhân viên của gara</Txt>
                <Txt variant="meta" tone="muted" num>
                  {garageStaffList.length} nhân viên
                </Txt>
              </View>
              <ChevronRight size={20} color={C.iconFaint} strokeWidth={2} />
            </Pressable>
          )}

          {searching && (
            <Txt variant="meta" tone="muted" num style={styles.resultCount}>
              {filteredConversations.length} kết quả cho “{searchQuery.trim()}”
            </Txt>
          )}

          {filteredConversations.length === 0 ? (
            searching ? (
              <EmptyState
                icon={Search}
                title="Không có cuộc trò chuyện phù hợp"
                body="Thử tìm theo tên, số điện thoại hoặc mã đơn khác."
              >
                <Button label="Xóa tìm kiếm" variant="secondary" size="md" onPress={() => setSearchQuery('')} />
              </EmptyState>
            ) : (
              <EmptyState
                icon={MessageCircle}
                title="Chưa có cuộc trò chuyện"
                body={
                  isCustomer
                    ? 'Khi gara nhận yêu cầu cứu hộ, bạn có thể nhắn với gara và thợ cứu hộ tại đây.'
                    : isGarageOwner
                      ? 'Tin nhắn với khách và thợ cứu hộ theo từng đơn sẽ hiện ở đây.'
                      : 'Tin nhắn với khách và chủ gara theo từng đơn sẽ hiện ở đây.'
                }
              >
                {isGarageOwner && garageStaffList.length > 0 ? (
                  <Button
                    label="Nhắn cho nhân viên"
                    icon={Users}
                    variant="secondary"
                    size="md"
                    onPress={() => setShowStaffModal(true)}
                  />
                ) : null}
              </EmptyState>
            )
          ) : (
            filteredConversations.map((c, idx) => {
              const avatar = resolveFileUrl(c.peerAvatarUrl);
              const unread = isConversationUnread(c);
              const preview = previewOf(c);
              const PreviewIcon = preview.icon;
              const status = rescueStatusShort(c.rescueStatus);
              const meta = [PEER_LABEL[c.peerRole], c.rescueCode ? `#${c.rescueCode}` : null, status?.label]
                .filter(Boolean)
                .join(' · ');
              const time = fmtTime(c.lastAt);
              const previewColor = preview.alert ? C.negative : unread ? C.ink : C.muted;

              return (
                <View key={c.peerId ? `peer-${c.peerId}` : `${c.rescueRequestId}:${c.peerName}`}>
                  <Pressable
                    style={({ pressed }) => [styles.row, pressed && styles.pressed]}
                    onPress={() => openChatFromConvo(c)}
                    accessibilityRole="button"
                    accessibilityLabel={`${c.peerName}, ${PEER_LABEL[c.peerRole]}${unread ? ', chưa đọc' : ''}. ${preview.text}. ${time}`}
                  >
                    <Avatar name={c.peerName} uri={avatar} seed={c.peerId || c.peerName} size={48} />
                    <View style={styles.rowBody}>
                      <View style={styles.line}>
                        <Txt
                          variant="body"
                          numberOfLines={1}
                          style={[styles.flex, { fontWeight: unread ? '700' : '600' }]}
                        >
                          {c.peerName}
                        </Txt>
                        {!!time && (
                          <Txt
                            variant="meta"
                            num
                            style={{ color: unread ? C.accentInk : C.faint, fontWeight: unread ? '600' : '400' }}
                          >
                            {time}
                          </Txt>
                        )}
                      </View>

                      <View style={[styles.line, styles.lineGap]}>
                        {PreviewIcon ? <PreviewIcon size={15} color={previewColor} strokeWidth={2.2} /> : null}
                        <Txt
                          variant="body"
                          numberOfLines={1}
                          style={[styles.flex, { color: previewColor, fontWeight: unread ? '600' : '400' }]}
                        >
                          {preview.text}
                        </Txt>
                        {unread && <View style={styles.unreadDot} />}
                      </View>

                      {!!meta && (
                        <Txt variant="meta" tone="faint" numberOfLines={1} style={styles.lineGap}>
                          {meta}
                        </Txt>
                      )}
                    </View>
                  </Pressable>
                  {idx < filteredConversations.length - 1 && <View style={styles.rule} />}
                </View>
              );
            })
          )}
        </ScrollView>
      )}

      {/* Sheet chọn nhân viên để nhắn (chủ gara) */}
      <Modal
        visible={showStaffModal}
        animationType="slide"
        transparent={true}
        onRequestClose={() => setShowStaffModal(false)}
      >
        <View style={styles.backdrop}>
          <Pressable
            style={styles.flex}
            onPress={() => setShowStaffModal(false)}
            accessibilityRole="button"
            accessibilityLabel="Đóng danh sách nhân viên"
          />
          <View style={[styles.sheet, { paddingBottom: insets.bottom + S.lg }]}>
            <View style={styles.handle} />

            <View style={styles.sheetHeader}>
              <View style={styles.flex}>
                <Txt variant="heading" accessibilityRole="header">
                  Nhắn cho nhân viên
                </Txt>
                <Txt variant="meta" tone="muted" num>
                  {garageStaffList.length} nhân viên của gara
                </Txt>
              </View>
              <Pressable
                style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}
                onPress={() => setShowStaffModal(false)}
                accessibilityRole="button"
                accessibilityLabel="Đóng"
              >
                <X size={22} color={C.ink} strokeWidth={2.2} />
              </Pressable>
            </View>

            <View style={[styles.searchField, styles.sheetSearch]}>
              <Search size={18} color={C.muted} strokeWidth={2.2} />
              <TextInput
                style={styles.searchInput}
                placeholder="Tên hoặc số điện thoại"
                placeholderTextColor={C.faint}
                value={staffSearchQuery}
                onChangeText={setStaffSearchQuery}
                returnKeyType="search"
                accessibilityLabel="Tìm nhân viên"
              />
              {staffSearchQuery.length > 0 && (
                <Pressable
                  onPress={() => setStaffSearchQuery('')}
                  hitSlop={12}
                  accessibilityRole="button"
                  accessibilityLabel="Xóa tìm kiếm"
                  style={styles.clearBtn}
                >
                  <X size={18} color={C.muted} strokeWidth={2.2} />
                </Pressable>
              )}
            </View>

            <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
              {filteredStaffInModal.length === 0 ? (
                staffSearchQuery ? (
                  <EmptyState icon={Search} title="Không tìm thấy nhân viên" body="Thử tên hoặc số điện thoại khác.">
                    <Button label="Xóa tìm kiếm" variant="secondary" size="md" onPress={() => setStaffSearchQuery('')} />
                  </EmptyState>
                ) : (
                  <EmptyState
                    icon={Users}
                    title="Gara chưa có nhân viên"
                    body="Thêm nhân viên ở mục Quản lý nhân viên để nhắn tin và gán đơn."
                  />
                )
              ) : (
                filteredStaffInModal.map((staff, idx) => (
                  <View key={`modal-staff-${staff.userId}`}>
                    <Pressable
                      style={({ pressed }) => [styles.staffRow, pressed && styles.pressed]}
                      onPress={() => {
                        setShowStaffModal(false);
                        openChatFromContact(staff);
                      }}
                      accessibilityRole="button"
                      accessibilityLabel={`Nhắn tin cho ${staff.name}`}
                    >
                      <Avatar name={staff.name} uri={resolveFileUrl(staff.avatarUrl)} seed={staff.userId} size={44} />
                      <View style={styles.flex}>
                        <Txt variant="body" numberOfLines={1} style={{ fontWeight: '600' }}>
                          {staff.name}
                        </Txt>
                        {!!staff.phone && (
                          <Txt variant="meta" tone="muted" num>
                            {staff.phone}
                          </Txt>
                        )}
                      </View>
                      <MessageCircle size={20} color={C.ink} strokeWidth={2} />
                    </Pressable>
                    {idx < filteredStaffInModal.length - 1 && <View style={[styles.rule, styles.sheetRule]} />}
                  </View>
                ))
              )}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const AVATAR = 48;

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: C.surface },
  flex: { flex: 1, minWidth: 0 },
  pressed: { backgroundColor: C.sunken },

  header: {
    paddingHorizontal: S.lg,
    paddingTop: S.sm,
    paddingBottom: S.md,
    gap: S.md,
    borderBottomWidth: 1,
    borderBottomColor: C.border,
  },
  titleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: S.sm },
  unreadPill: {
    backgroundColor: C.accentSoft,
    borderColor: C.accentBorder,
    borderWidth: 1,
    borderRadius: R.pill,
    paddingHorizontal: S.sm + 2,
    minHeight: 26,
    justifyContent: 'center',
    flexShrink: 0,
  },

  searchField: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.sm,
    backgroundColor: C.sunken,
    borderRadius: R.field,
    paddingLeft: S.md,
    paddingRight: S.xs,
    minHeight: HIT.min,
  },
  searchInput: { ...INPUT_TEXT, flex: 1, paddingVertical: S.sm },
  clearBtn: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },

  staffEntry: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.md,
    marginHorizontal: S.lg,
    marginTop: S.md,
    marginBottom: S.xs,
    paddingHorizontal: S.lg,
    minHeight: 60,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: R.card,
  },
  resultCount: { paddingHorizontal: S.lg, paddingTop: S.md, paddingBottom: S.xs },

  // Hàng hội thoại 2–3 dòng: avatar 48 + 12 → cột chữ bắt đầu ở 76 (đường kẻ cũng bắt đầu ở đó).
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.md,
    paddingHorizontal: S.lg,
    paddingVertical: S.md,
    minHeight: 76,
  },
  rowBody: { flex: 1, minWidth: 0 },
  line: { flexDirection: 'row', alignItems: 'center', gap: S.sm },
  lineGap: { marginTop: 2 },
  unreadDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: C.accent, flexShrink: 0 },
  rule: { height: 1, backgroundColor: C.rule, marginLeft: S.lg + AVATAR + S.md },

  // Sheet nhân viên
  backdrop: { flex: 1, backgroundColor: C.scrim, justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: C.surface,
    borderTopLeftRadius: R.sheet,
    borderTopRightRadius: R.sheet,
    maxHeight: '82%',
    ...E.e3,
  },
  handle: {
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: C.borderStrong,
    alignSelf: 'center',
    marginTop: S.sm,
  },
  sheetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.sm,
    paddingLeft: S.lg,
    paddingRight: S.sm,
    paddingTop: S.md,
  },
  iconBtn: {
    width: HIT.min,
    height: HIT.min,
    borderRadius: R.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sheetSearch: { marginHorizontal: S.lg, marginTop: S.md, marginBottom: S.sm },
  staffRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.md,
    paddingHorizontal: S.lg,
    minHeight: 68,
  },
  sheetRule: { marginLeft: S.lg + 44 + S.md },
});
