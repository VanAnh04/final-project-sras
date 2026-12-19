import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  View,
  StyleSheet,
  StatusBar,
  TextInput,
  Pressable,
  ScrollView,
  KeyboardAvoidingView,
  Platform,
  Linking,
  Image,
  Alert,
  ActivityIndicator,
  useWindowDimensions,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';
import * as ImagePicker from 'expo-image-picker';
import * as SecureStore from 'expo-secure-store';
import {
  ChevronLeft,
  Image as ImageIcon,
  MessageCircle,
  Phone,
  PhoneCall,
  PhoneIncoming,
  PhoneMissed,
  PhoneOff,
  PhoneOutgoing,
  Plus,
  SendHorizontal,
} from 'lucide-react-native';
import { useAuth } from '../contexts/AuthContext';
import { chatApi, ChatMessageDto, ChatPeer } from '../api/chatApi';
import { rescueApi, RescueRequestDto } from '../api/rescueApi';
import { chatSocket } from '../realtime/chatSocket';
import { callManager } from '../realtime/callManager';
import { canFreeCall } from '../utils/call';
import { resolveFileUrl } from '../api/axiosClient';
import { C, HIT, INPUT_TEXT, MAX_FONT_SCALE, R, S, T } from '@/theme/tokens';
import { Button, EmptyState, ErrorState, Skeleton, StatusPill, Txt } from '@/components/rescue';
import { Avatar, describeCall, isCallMessage, type CallLogKind } from '../components/chat/chatUi';
import { rescueStatusShort } from '../utils/rescueStatus';

const POLL_MS = 3000;
/** Hai tin liên tiếp của cùng một người, cách nhau dưới 5 phút, được gộp thành một cụm (chỉ hiện giờ ở tin cuối). */
const GROUP_GAP_MS = 5 * 60 * 1000;

/** Gộp danh sách tin nhắn theo id (khử trùng), sắp xếp cũ → mới. */
const mergeMessages = (prev: ChatMessageDto[], incoming: ChatMessageDto[]): ChatMessageDto[] => {
  const map = new Map<number, ChatMessageDto>();
  for (const m of prev) map.set(m.id, m);
  for (const m of incoming) map.set(m.id, m);
  return Array.from(map.values()).sort((a, b) => {
    const t = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
    return t !== 0 ? t : a.id - b.id;
  });
};

/** Định dạng giờ tin nhắn (vd: 14:20). */
const formatMsgTime = (iso?: string): string => {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
};

/** Kiểm tra cùng ngày. */
const isSameDay = (d1: Date, d2: Date) => {
  return (
    d1.getFullYear() === d2.getFullYear() &&
    d1.getMonth() === d2.getMonth() &&
    d1.getDate() === d2.getDate()
  );
};

/** Tiêu đề ngày hiển thị phân đoạn. */
const formatDateDivider = (iso: string) => {
  const d = new Date(iso);
  const now = new Date();
  if (isSameDay(d, now)) return 'Hôm nay';
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (isSameDay(d, yesterday)) return 'Hôm qua';
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  return `${dd}/${mm}/${d.getFullYear()}`;
};

/** Hai tin có thuộc cùng một cụm hiển thị không (cùng người gửi, cùng ngày, sát nhau, không phải nhật ký cuộc gọi). */
const sameCluster = (a?: ChatMessageDto, b?: ChatMessageDto): boolean => {
  if (!a || !b) return false;
  if (Number(a.senderId) !== Number(b.senderId)) return false;
  if (isCallMessage(a.content) || isCallMessage(b.content)) return false;
  const ta = new Date(a.createdAt);
  const tb = new Date(b.createdAt);
  return isSameDay(ta, tb) && Math.abs(tb.getTime() - ta.getTime()) < GROUP_GAP_MS;
};

const CALL_ICON: Record<CallLogKind, { icon: typeof Phone; color: string }> = {
  outgoing: { icon: PhoneOutgoing, color: C.ink },
  incoming: { icon: PhoneIncoming, color: C.positive },
  missed: { icon: PhoneMissed, color: C.negative },
  unanswered: { icon: PhoneOff, color: C.muted },
  declined: { icon: PhoneOff, color: C.muted },
  failed: { icon: PhoneOff, color: C.muted },
};

/** Nút chỉ có icon, vùng chạm 44pt, nền trung tính khi nhấn. */
function IconButton({
  label,
  hint,
  onPress,
  disabled,
  children,
}: {
  label: string;
  hint?: string;
  onPress: () => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={{ disabled: !!disabled }}
      style={({ pressed }) => [styles.iconBtn, pressed && !disabled && styles.iconBtnPressed]}
    >
      {children}
    </Pressable>
  );
}

export default function ChatScreen() {
  const router = useRouter();
  const { user } = useAuth();
  const params = useLocalSearchParams<{
    requestId?: string;
    peer?: string;
    peerId?: string;
    peerName?: string;
    peerPhone?: string;
    peerRole?: string;
    peerAvatar?: string;
  }>();

  const requestId = params.requestId ? Number(params.requestId) : NaN;
  const peer = (params.peer || '').toUpperCase() as ChatPeer;
  const peerId = params.peerId ? Number(params.peerId) : undefined;
  const peerName = params.peerName || 'Người dùng';
  const peerPhone = params.peerPhone;
  const rawRole = params.peerRole || 'Đội cứu hộ';

  const hasThread = Number.isFinite(requestId) && requestId > 0 && (peer === 'CUSTOMER' || peer === 'GARAGE' || peer === 'STAFF');

  const scrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const [messages, setMessages] = useState<ChatMessageDto[]>([]);
  const [rescueReq, setRescueReq] = useState<RescueRequestDto | null>(null);
  const [text, setText] = useState('');
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [connected, setConnected] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Gợi ý tin nhắn nhanh phù hợp theo ngữ cảnh role
  const quickReplies = useMemo(() => {
    if (user?.role === 'GARAGE_STAFF') {
      return [
        'Chào bạn, tôi đã nhận được thông tin.',
        'Tôi đang trên đường tới, khoảng 15 phút nữa sẽ có mặt.',
        'Bạn vui lòng bật đèn khẩn cấp giúp tôi nhé.',
        'Tôi đã đến nơi, bạn đang đứng ở vị trí nào?',
      ];
    }
    if (user?.role === 'GARAGE_OWNER') {
      return [
        'Gara đã tiếp nhận yêu cầu của bạn.',
        'Chúng tôi đang phân công nhân viên cứu hộ tới hỗ trợ ngay.',
        'Bạn giữ máy để nhân viên liên hệ nhé.',
      ];
    }
    // Customer
    return [
      'Chào bạn, xe tôi đang gặp sự cố, bạn qua kiểm tra giúp được không?',
      'Tôi đang ở đây, bạn tới nhanh nhé!',
      'Bạn còn bao xa nữa?',
      'Tôi đang gửi vị trí và ảnh chụp sự cố.',
    ];
  }, [user?.role]);

  const scrollToEnd = useCallback(() => {
    setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 60);
  }, []);

  const handleMakeCall = useCallback(() => {
    if (rescueReq?.status && !canFreeCall(rescueReq.status)) {
      Alert.alert(
        'Không thể gọi lúc này',
        'Cuộc gọi trong ứng dụng chỉ khả dụng khi đơn đang được tiếp nhận và xử lý.'
      );
      return;
    }
    callManager.startCall({
      rescueRequestId: requestId,
      peer,
      peerName,
      peerAvatarUrl: params.peerAvatar || null,
      peerUserId: peerId,
    });
  }, [rescueReq?.status, requestId, peer, peerName, params.peerAvatar, peerId]);

  // Lấy chi tiết đơn để hiển thị subtitle (loại xe • biển số hoặc vai trò)
  useEffect(() => {
    if (!Number.isFinite(requestId)) return;
    let alive = true;
    (async () => {
      try {
        const req = await rescueApi.getOne(requestId);
        if (alive) setRescueReq(req);
      } catch { }
    })();
    return () => {
      alive = false;
    };
  }, [requestId]);

  // Nạp tin nhắn chính xác theo đối tượng đang trò chuyện (đúng người nếu có peerId). Lỗi thì ném ra cho nơi gọi xử lý.
  const fetchThreadMessages = useCallback(async (): Promise<ChatMessageDto[]> => {
    const list = await chatApi.getThread(requestId, peer, peerId);
    return Array.isArray(list) ? list : [];
  }, [requestId, peer, peerId]);

  // Đánh dấu hội thoại này đã đọc trong SecureStore để ChatInbox hiển thị chính xác
  const markThreadReadInStore = useCallback(async () => {
    if (!user?.id) return;
    const storeKey = `chat_last_read_${user.id}`;
    const convoKey = peerId ? `peer_${peerId}` : `req_${requestId}_${peerName}`;
    try {
      const raw = await SecureStore.getItemAsync(storeKey);
      const map: Record<string, string> = raw ? JSON.parse(raw) : {};
      map[convoKey] = new Date().toISOString();
      await SecureStore.setItemAsync(storeKey, JSON.stringify(map));
    } catch {}
  }, [user?.id, peerId, requestId, peerName]);

  // Nạp lịch sử chat + đăng ký realtime
  useEffect(() => {
    if (!hasThread) return;
    let alive = true;

    (async () => {
      try {
        const history = await fetchThreadMessages();
        if (!alive) return;
        setLoadError(null);
        setMessages(history);
        scrollToEnd();
        markThreadReadInStore();
      } catch (e: any) {
        // Vd. không còn quyền nhắn với người này → báo rõ thay vì để khung chat trống.
        if (alive) setLoadError(e?.response?.data?.message || 'Không tải được tin nhắn, vui lòng thử lại.');
      } finally {
        if (alive) setLoading(false);
      }
    })();

    const unsub = chatSocket.subscribe(requestId, peer, (msg) => {
      setMessages((prev) => mergeMessages(prev, [msg]));
      scrollToEnd();
      markThreadReadInStore();
    }, peerId);

    const unsubStatus = chatSocket.onStatus((c) => alive && setConnected(c));

    return () => {
      alive = false;
      unsub();
      unsubStatus();
    };
  }, [hasThread, requestId, peer, peerId, fetchThreadMessages, scrollToEnd, markThreadReadInStore]);

  // Fallback polling khi WebSocket chưa kết nối
  useEffect(() => {
    if (!hasThread || connected) return;
    let alive = true;
    const timer = setInterval(async () => {
      try {
        const history = await fetchThreadMessages();
        if (alive && history.length > 0) {
          setMessages((prev) => mergeMessages(prev, history));
          markThreadReadInStore();
        }
      } catch { }
    }, POLL_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [hasThread, connected, fetchThreadMessages, markThreadReadInStore]);

  const doSend = useCallback(
    async (payload: { content?: string; imageUrl?: string }) => {
      if (sending) return;
      setSending(true);
      try {
        const saved = await chatApi.send(requestId, { peer, peerUserId: peerId, ...payload });
        setMessages((prev) => mergeMessages(prev, [saved]));
        scrollToEnd();
        markThreadReadInStore();
      } catch (e: any) {
        Alert.alert('Không gửi được', e?.response?.data?.message || e?.message || 'Vui lòng thử lại.');
      } finally {
        setSending(false);
      }
    },
    [sending, requestId, peer, peerId, scrollToEnd, markThreadReadInStore],
  );

  const sendText = (content?: string) => {
    const body = (content ?? text).trim();
    if (!body) return;
    setText('');
    doSend({ content: body });
  };

  const pickImage = async (useCamera = false) => {
    try {
      if (useCamera) {
        const perm = await ImagePicker.requestCameraPermissionsAsync();
        if (!perm.granted) {
          Alert.alert('Cần quyền chụp ảnh', 'Vui lòng cấp quyền camera để chụp ảnh gửi tin nhắn.');
          return;
        }
        const res = await ImagePicker.launchCameraAsync({ quality: 0.7 });
        if (res.canceled || !res.assets?.[0]?.uri) return;
        setUploading(true);
        const url = await chatApi.uploadImage(res.assets[0].uri);
        await doSend({ imageUrl: url, content: text.trim() || undefined });
        setText('');
      } else {
        const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (!perm.granted) {
          Alert.alert('Cần quyền truy cập ảnh', 'Vui lòng cấp quyền thư viện để gửi ảnh.');
          return;
        }
        const res = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.7 });
        if (res.canceled || !res.assets?.[0]?.uri) return;
        setUploading(true);
        const url = await chatApi.uploadImage(res.assets[0].uri);
        await doSend({ imageUrl: url, content: text.trim() || undefined });
        setText('');
      }
    } catch (e: any) {
      Alert.alert('Không gửi được ảnh', e?.response?.data?.message || e?.message || 'Vui lòng thử lại.');
    } finally {
      setUploading(false);
    }
  };

  const onPlusPress = () => {
    Alert.alert('Đính kèm', 'Chọn phương thức gửi hình ảnh:', [
      { text: 'Chụp ảnh mới', onPress: () => pickImage(true) },
      { text: 'Chọn từ thư viện', onPress: () => pickImage(false) },
      { text: 'Huỷ', style: 'cancel' },
    ]);
  };

  const myId = user?.id;

  const handleBack = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      if (user?.role === 'CUSTOMER') {
        router.replace('/customer/messages');
      } else if (user?.role === 'GARAGE_STAFF') {
        router.replace('/garage-staff/messages');
      } else if (user?.role === 'GARAGE_OWNER') {
        router.replace('/garage-owner/messages');
      } else {
        router.replace('/');
      }
    }
  };

  // Subtitle hiển thị đẹp dưới tên (vd: VinFast VF8 • 29A-888.88 hoặc Khách cần cứu hộ)
  const headerSubtitle = useMemo(() => {
    if (peer === 'GARAGE') {
      return rescueReq?.garage?.name || rawRole || 'Chủ gara';
    }
    if (peer === 'STAFF') {
      if (rescueReq?.rescueVehicle?.licensePlate && rescueReq?.rescueVehicle?.vehicleKind) {
        return `${rescueReq.rescueVehicle.vehicleKind} • ${rescueReq.rescueVehicle.licensePlate}`;
      }
      if (rescueReq?.rescueVehicle?.licensePlate) {
        return `Xe cứu hộ • ${rescueReq.rescueVehicle.licensePlate}`;
      }
      return rawRole || 'Nhân viên cứu hộ';
    }
    return rawRole;
  }, [peer, rescueReq, rawRole]);

  const { width } = useWindowDimensions();
  const imageWidth = Math.min(260, Math.round(width * 0.64));
  // Trạng thái đơn không cho gọi miễn phí: icon mờ đi (bấm vẫn hiện lý do như cũ).
  const freeCallDimmed = !!rescueReq?.status && !canFreeCall(rescueReq.status);
  const orderStatus = rescueStatusShort(rescueReq?.status);
  const busy = uploading || sending;
  const canSend = !!text.trim() && !sending;

  if (!hasThread) {
    return (
      <SafeAreaView style={styles.container} edges={['top', 'bottom']}>
        <StatusBar barStyle="dark-content" />
        <View style={styles.header}>
          <IconButton label="Quay lại" onPress={handleBack}>
            <ChevronLeft size={26} color={C.ink} strokeWidth={2.2} />
          </IconButton>
          <Txt variant="heading" accessibilityRole="header">
            Tin nhắn
          </Txt>
        </View>
        <View style={styles.centerFill}>
          <ErrorState
            offline={false}
            title="Không mở được cuộc trò chuyện"
            body="Cuộc trò chuyện này thiếu thông tin đơn cứu hộ. Hãy mở lại từ danh sách tin nhắn."
          >
            <Button label="Về danh sách tin nhắn" variant="secondary" onPress={handleBack} />
          </ErrorState>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.container} edges={['top', 'bottom']}>
      <StatusBar barStyle="dark-content" />

      {/* Đầu màn: ai đang nói chuyện với bạn + 2 cách gọi */}
      <View style={styles.header}>
        <IconButton label="Quay lại" onPress={handleBack}>
          <ChevronLeft size={26} color={C.ink} strokeWidth={2.2} />
        </IconButton>

        <Avatar name={peerName} uri={resolveFileUrl(params.peerAvatar)} seed={peerId ?? peerName} size={40} />

        <View style={styles.peerInfo}>
          <Txt variant="heading" numberOfLines={1} accessibilityRole="header">
            {peerName}
          </Txt>
          {!!headerSubtitle && (
            <Txt variant="meta" tone="muted" numberOfLines={1}>
              {headerSubtitle}
            </Txt>
          )}
        </View>

        <IconButton
          label="Gọi miễn phí qua ứng dụng"
          hint={freeCallDimmed ? 'Chỉ gọi được khi đơn đang được xử lý' : undefined}
          onPress={handleMakeCall}
        >
          <PhoneCall size={22} color={freeCallDimmed ? C.iconFaint : C.ink} strokeWidth={2} />
        </IconButton>
        {!!peerPhone && (
          <IconButton label={`Gọi số ${peerPhone}`} onPress={() => Linking.openURL(`tel:${peerPhone}`)}>
            <Phone size={22} color={C.ink} strokeWidth={2} />
          </IconButton>
        )}
      </View>

      {/* Ngữ cảnh: cuộc trò chuyện này thuộc đơn nào, đơn đang ở đâu */}
      {!!rescueReq && (
        <View style={styles.context}>
          <Txt variant="meta" tone="muted" num numberOfLines={1} style={styles.contextCode}>
            Đơn #{rescueReq.code}
          </Txt>
          {orderStatus ? <StatusPill tone={orderStatus.tone} label={orderStatus.label} /> : null}
        </View>
      )}

      <KeyboardAvoidingView
        style={styles.body}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        keyboardVerticalOffset={Platform.OS === 'ios' ? 8 : 0}
      >
        <ScrollView
          ref={scrollRef}
          contentContainerStyle={styles.msgList}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        >
          {loading && (
            <View accessibilityLabel="Đang tải tin nhắn">
              <Skeleton width="58%" height={44} radius={18} style={styles.skelTheirs} />
              <Skeleton width="46%" height={44} radius={18} style={styles.skelMine} />
              <Skeleton width="64%" height={64} radius={18} style={styles.skelTheirs} />
            </View>
          )}

          {!loading && messages.length === 0 && !!loadError && (
            <View style={styles.centerFill}>
              <ErrorState offline={false} title="Không tải được tin nhắn" body={loadError} />
            </View>
          )}

          {!loading && messages.length === 0 && !loadError && (
            <View style={styles.centerFill}>
              <EmptyState
                icon={MessageCircle}
                title={`Bắt đầu trò chuyện với ${peerName}`}
                body="Gõ tin nhắn hoặc chọn một câu trả lời nhanh bên dưới."
              />
            </View>
          )}

          {messages.map((m, index) => {
            const mine = myId != null && Number(m.senderId) === Number(myId);
            const img = resolveFileUrl(m.imageUrl);
            const timeStr = formatMsgTime(m.createdAt);
            const prev = messages[index - 1];
            const next = messages[index + 1];
            const showDateDivider = !prev || !isSameDay(new Date(m.createdAt), new Date(prev.createdAt));
            const joinPrev = !showDateDivider && sameCluster(prev, m);
            const joinNext = sameCluster(m, next);
            const isCall = isCallMessage(m.content);

            let bubble: React.ReactNode;
            if (isCall) {
              const call = describeCall(m.content || '', mine);
              const { icon: CallIcon, color } = CALL_ICON[call.kind];
              const missed = call.kind === 'missed';
              bubble = (
                <Pressable
                  onPress={handleMakeCall}
                  accessibilityRole="button"
                  accessibilityLabel={`${call.title}${call.detail ? `, ${call.detail}` : ''}. Gọi lại`}
                  style={({ pressed }) => [styles.callCard, missed && styles.callCardMissed, pressed && styles.callCardPressed]}
                >
                  <CallIcon size={20} color={color} strokeWidth={2.2} />
                  <View style={styles.callText}>
                    <Txt variant="label" style={{ color: missed ? C.negativeInk : C.ink }}>
                      {call.title}
                    </Txt>
                    {!!call.detail && (
                      <Txt variant="meta" tone="muted" num>
                        {call.detail}
                      </Txt>
                    )}
                  </View>
                  <Txt variant="label" maxFontSizeMultiplier={MAX_FONT_SCALE} style={styles.callBack}>
                    Gọi lại
                  </Txt>
                </Pressable>
              );
            } else {
              // Góc phía người gửi bo nhỏ khi nối với tin trước / sau trong cùng cụm.
              const corners = (top: boolean, bottom: boolean) =>
                mine
                  ? { borderTopRightRadius: top ? 6 : 18, borderBottomRightRadius: bottom ? 6 : 18 }
                  : { borderTopLeftRadius: top ? 6 : 18, borderBottomLeftRadius: bottom ? 6 : 18 };
              const hasText = !!m.content;
              // Ảnh đứng riêng, không nằm trong nền bong bóng (tránh khung đen/trắng quanh ảnh); chữ kèm ảnh là bong bóng ngay dưới.
              bubble = (
                <>
                  {!!img && (
                    <Image
                      source={{ uri: img }}
                      style={[
                        styles.bubbleImage,
                        { width: imageWidth, height: Math.round(imageWidth * 0.72) },
                        corners(joinPrev, joinNext || hasText),
                      ]}
                      resizeMode="cover"
                      accessibilityLabel="Ảnh đính kèm"
                    />
                  )}
                  {hasText && (
                    <View
                      style={[
                        styles.bubble,
                        mine ? styles.bubbleMine : styles.bubbleTheirs,
                        corners(joinPrev || !!img, joinNext),
                        !!img && styles.captionGap,
                      ]}
                    >
                      <Txt variant="body" selectable style={mine ? styles.textMine : styles.textTheirs}>
                        {m.content}
                      </Txt>
                    </View>
                  )}
                </>
              );
            }

            return (
              <View key={m.id}>
                {showDateDivider && (
                  <Txt variant="label" tone="faint" align="center" style={styles.dateDivider}>
                    {formatDateDivider(m.createdAt)}
                  </Txt>
                )}
                <View style={[mine ? styles.rowMine : styles.rowTheirs, { marginTop: joinPrev ? 2 : S.md }]}>
                  {bubble}
                  {!joinNext && !!timeStr && (
                    <Txt variant="meta" tone="faint" num style={mine ? styles.timeMine : styles.timeTheirs}>
                      {timeStr}
                    </Txt>
                  )}
                </View>
              </View>
            );
          })}
        </ScrollView>

        {/* Câu trả lời nhanh — ẩn khi đang gõ để khung chat thoáng */}
        {quickReplies.length > 0 && !text && !loading && (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={styles.quickBar}
            contentContainerStyle={styles.quickContent}
            keyboardShouldPersistTaps="handled"
          >
            {quickReplies.map((q) => (
              <Pressable
                key={q}
                onPress={() => sendText(q)}
                disabled={sending}
                accessibilityRole="button"
                accessibilityLabel={`Gửi nhanh: ${q}`}
                style={({ pressed }) => [styles.quickChip, pressed && styles.quickChipPressed]}
              >
                <Txt variant="label" numberOfLines={1} maxFontSizeMultiplier={MAX_FONT_SCALE}>
                  {q}
                </Txt>
              </Pressable>
            ))}
          </ScrollView>
        )}

        {/* Ô soạn tin */}
        <View style={styles.composer}>
          <IconButton label="Đính kèm ảnh" hint="Chụp ảnh mới hoặc chọn từ thư viện" onPress={onPlusPress} disabled={busy}>
            <Plus size={24} color={busy ? C.iconFaint : C.ink} strokeWidth={2.2} />
          </IconButton>

          <View style={styles.field}>
            <TextInput
              style={styles.input}
              placeholder="Nhắn tin"
              placeholderTextColor={C.faint}
              value={text}
              onChangeText={setText}
              multiline
              maxLength={1000}
              accessibilityLabel={`Nhắn tin cho ${peerName}`}
            />
            <Pressable
              onPress={() => pickImage(false)}
              disabled={busy}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={uploading ? 'Đang gửi ảnh' : 'Gửi ảnh từ thư viện'}
              accessibilityState={{ disabled: busy, busy: uploading }}
              style={styles.fieldIcon}
            >
              {uploading ? (
                <ActivityIndicator size="small" color={C.muted} />
              ) : (
                <ImageIcon size={22} color={busy ? C.iconFaint : C.muted} strokeWidth={2} />
              )}
            </Pressable>
          </View>

          <Pressable
            onPress={() => sendText()}
            disabled={!canSend}
            accessibilityRole="button"
            accessibilityLabel="Gửi tin nhắn"
            accessibilityState={{ disabled: !canSend, busy: sending }}
            style={({ pressed }) => [
              styles.send,
              !canSend && styles.sendOff,
              pressed && canSend && styles.sendPressed,
            ]}
          >
            {sending ? (
              <ActivityIndicator size="small" color={C.disabledInk} />
            ) : (
              <SendHorizontal size={22} color={canSend ? C.onFill : C.disabledInk} strokeWidth={2.2} />
            )}
          </Pressable>
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const BUBBLE_MAX = '80%';

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: C.surface },
  body: { flex: 1, backgroundColor: C.ground },
  centerFill: { flexGrow: 1, justifyContent: 'center' },

  // ── Đầu màn ──
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.sm,
    paddingLeft: S.xs,
    paddingRight: S.xs,
    minHeight: 60,
    backgroundColor: C.surface,
    borderBottomWidth: 1,
    borderBottomColor: C.border,
  },
  peerInfo: { flex: 1, minWidth: 0, marginLeft: S.xs },
  iconBtn: {
    width: HIT.min,
    height: HIT.min,
    borderRadius: R.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconBtnPressed: { backgroundColor: C.sunken },

  context: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.sm,
    paddingHorizontal: S.lg,
    paddingVertical: S.sm,
    backgroundColor: C.surface,
    borderBottomWidth: 1,
    borderBottomColor: C.border,
  },
  contextCode: { flexShrink: 1 },

  // ── Danh sách tin ──
  msgList: { paddingHorizontal: S.lg, paddingTop: S.xs, paddingBottom: S.lg, flexGrow: 1 },
  dateDivider: { marginTop: S.xl, marginBottom: S.xs },
  skelTheirs: { marginTop: S.md },
  skelMine: { marginTop: S.md, alignSelf: 'flex-end' },

  rowMine: { alignSelf: 'flex-end', alignItems: 'flex-end', maxWidth: BUBBLE_MAX },
  rowTheirs: { alignSelf: 'flex-start', alignItems: 'flex-start', maxWidth: BUBBLE_MAX },

  // Tin của tôi: nền mực, chữ trắng (17.9:1) — đọc rõ dưới nắng, không tranh màu với nút gửi.
  bubble: { borderRadius: 18, paddingHorizontal: S.md + 2, paddingVertical: S.sm + 2 },
  bubbleMine: { backgroundColor: C.ink },
  bubbleTheirs: { backgroundColor: C.surface, borderWidth: 1, borderColor: C.border },
  bubbleImage: { borderRadius: 18, backgroundColor: C.sunken },
  captionGap: { marginTop: 2 },
  textMine: { color: C.onFill },
  textTheirs: { color: C.ink },
  timeMine: { marginTop: S.xs, marginRight: S.xs },
  timeTheirs: { marginTop: S.xs, marginLeft: S.xs },

  // Nhật ký cuộc gọi: thẻ trung tính, chỉ cuộc gọi nhỡ mang màu cảnh báo.
  callCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.md,
    minHeight: 60,
    paddingLeft: S.md + 2,
    paddingRight: S.lg,
    paddingVertical: S.sm + 2,
    borderRadius: R.card,
    backgroundColor: C.surface,
    borderWidth: 1,
    borderColor: C.border,
  },
  callCardMissed: { backgroundColor: C.negativeBg, borderColor: C.negativeBorder },
  callCardPressed: { backgroundColor: C.sunken },
  callText: { flexShrink: 1 },
  callBack: { color: C.ink, textDecorationLine: 'underline', marginLeft: S.xs },

  // ── Câu trả lời nhanh ──
  quickBar: { flexGrow: 0 },
  // Có padding trên + dưới: viền chip không chạm mép ScrollView ngang (mép đó cắt mất viền 1px).
  quickContent: { paddingHorizontal: S.lg, paddingVertical: S.sm, gap: S.sm, alignItems: 'center' },
  quickChip: {
    minHeight: 40,
    maxWidth: 280,
    justifyContent: 'center',
    paddingHorizontal: S.md + 2,
    borderRadius: R.pill,
    borderWidth: 1,
    borderColor: C.borderStrong,
    backgroundColor: C.surface,
  },
  quickChipPressed: { backgroundColor: C.sunken },

  // ── Ô soạn tin ──
  composer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: S.xs,
    paddingLeft: S.xs,
    paddingRight: S.sm,
    paddingVertical: S.sm,
    backgroundColor: C.surface,
    borderTopWidth: 1,
    borderTopColor: C.border,
  },
  field: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'flex-end',
    minHeight: HIT.min,
    borderRadius: 22,
    backgroundColor: C.sunken,
    paddingLeft: S.lg,
    paddingRight: S.xs,
  },
  input: {
    ...INPUT_TEXT,
    flex: 1,
    maxHeight: T.body.lineHeight * 5,
    paddingTop: (HIT.min - INPUT_TEXT.lineHeight!) / 2,
    paddingBottom: (HIT.min - INPUT_TEXT.lineHeight!) / 2,
  },
  fieldIcon: { width: 36, height: HIT.min, alignItems: 'center', justifyContent: 'center' },
  send: {
    width: HIT.min,
    height: HIT.min,
    borderRadius: R.pill,
    backgroundColor: C.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sendPressed: { backgroundColor: C.primaryPressed },
  sendOff: { backgroundColor: C.disabledBg },
});
