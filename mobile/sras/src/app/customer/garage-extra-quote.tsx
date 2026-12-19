import React, { useEffect, useState } from 'react';
import {
  View,
  StyleSheet,
  ScrollView,
  Pressable,
  Image,
  Alert,
  Modal,
  ActivityIndicator,
  Linking,
  StatusBar,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter, useLocalSearchParams } from 'expo-router';
import {
  ChevronLeft,
  Phone,
  MessageSquare,
  AlertTriangle,
  AlertCircle,
  Check,
  CheckCircle2,
  Wrench,
  X,
} from 'lucide-react-native';
import { rescueApi, RescueRequestDto, RescueRequestItemDto } from '../../api/rescueApi';
import { resolveFileUrl } from '../../api/axiosClient';
import { formatVnd } from '../../utils/rescueFee';
import { C, HIT, LAYOUT, R, S } from '@/theme/tokens';
import {
  Button,
  Dialog,
  ErrorState,
  FeeBreakdown,
  Notice,
  StaleBanner,
  StatusPill,
  StickyActionBar,
  Txt,
  type MoneyLine,
} from '@/components/rescue';

// Màn duyệt báo giá phát sinh tại gara (xe đã kéo về, tổng phát sinh ≥ 500.000đ) — cùng khuôn với
// màn báo giá tại chỗ (rescue-quote): trạng thái → hạng mục → bảng tiền → người báo giá → nút duyệt dính đáy.

const itemAmount = (item: RescueRequestItemDto) =>
  item.amount != null ? item.amount : (item.price ?? 0) * (item.quantity || 1);

export default function GarageExtraQuoteScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ id?: string; from?: string }>();
  const requestId = params.id ? parseInt(params.id, 10) : NaN;
  const insets = useSafeAreaInsets();

  const [data, setData] = useState<RescueRequestDto | null>(null);
  const [loading, setLoading] = useState(() => !Number.isNaN(requestId));
  const [pollError, setPollError] = useState(false);
  const [lastOkAt, setLastOkAt] = useState<Date | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [confirm, setConfirm] = useState<'APPROVE' | 'REJECT' | null>(null);
  const [actionLoading, setActionLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [previewPhoto, setPreviewPhoto] = useState<string | null>(null);

  const reload = () => {
    setLoading(true);
    setReloadKey((k) => k + 1);
  };

  useEffect(() => {
    if (Number.isNaN(requestId)) return;
    let alive = true;
    const fetchOnce = async () => {
      try {
        const res = await rescueApi.getOne(requestId);
        if (alive) {
          setData(res);
          setPollError(false);
          setLastOkAt(new Date());
        }
      } catch {
        if (alive) setPollError(true);
      } finally {
        if (alive) setLoading(false);
      }
    };
    fetchOnce();
    // Gara có thể sửa / thu hồi đề xuất trong lúc khách đang xem → làm mới định kỳ.
    const timer = setInterval(fetchOnce, 4000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [requestId, reloadKey]);

  const goTracking = () =>
    router.replace({
      pathname: '/customer/rescue-tracking',
      params: { id: String(requestId), ...(params.from ? { from: params.from } : {}) },
    });

  const handleBack = () => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    goTracking();
  };

  const garageItems = (data?.repairItems || []).filter((it) => it.phase === 'AT_GARAGE');
  const pendingItems = garageItems.filter((it) => it.status === 'PENDING');
  const pendingTotal = pendingItems.reduce((sum, it) => sum + itemAmount(it), 0);
  // totalAmount phía backend chưa cộng các hạng mục đang chờ duyệt.
  const currentTotal = data?.totalAmount ?? 0;
  const totalIfApproved = currentTotal + pendingTotal;

  const garageName = data?.garage?.name || 'Gara';
  const garagePhone = data?.garage?.phone || '';

  const handleCall = () => {
    if (!garagePhone) {
      Alert.alert('Chưa có số điện thoại', 'Không tìm thấy số điện thoại của gara.');
      return;
    }
    Linking.openURL(`tel:${garagePhone}`).catch(() => {
      Alert.alert('Không thể gọi', `Vui lòng quay số trực tiếp: ${garagePhone}`);
    });
  };

  const handleChat = () => {
    if (!Number.isFinite(requestId)) return;
    router.push({
      pathname: '/chat',
      params: {
        requestId: String(requestId),
        peer: 'GARAGE',
        peerName: garageName,
        peerPhone: garagePhone,
        peerRole: 'Gara',
      },
    } as any);
  };

  const executeConfirm = async () => {
    if (!confirm || Number.isNaN(requestId)) return;
    try {
      setActionLoading(true);
      const updated =
        confirm === 'APPROVE'
          ? await rescueApi.approveAllRepairItems(requestId)
          : await rescueApi.rejectAllRepairItems(requestId);
      if (updated) setData(updated);
      setConfirm(null);
    } catch (e: any) {
      setConfirm(null);
      setErrorMsg(e?.response?.data?.message || 'Không thể thực hiện thao tác lúc này. Vui lòng thử lại.');
    } finally {
      setActionLoading(false);
    }
  };

  const hasPending = pendingItems.length > 0;
  const showActions = !loading && hasPending;

  const moneyLines: MoneyLine[] = [
    {
      label: 'Chi phí đã thống nhất',
      sub: 'Kiểm tra, kéo xe và các hạng mục bạn đã đồng ý',
      amount: currentTotal,
    },
    {
      label: 'Phát sinh đề xuất',
      sub: `${pendingItems.length} hạng mục phụ tùng & công thợ`,
      amount: pendingTotal,
    },
    ...pendingItems.map((item) => {
      const qty = item.quantity || 1;
      return {
        label: item.name,
        sub: qty > 1 ? `${formatVnd(item.price ?? 0)} × ${qty}` : null,
        amount: itemAmount(item),
        child: true,
      };
    }),
  ];

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      <StatusBar barStyle="dark-content" />

      <View style={styles.header}>
        <Pressable
          onPress={handleBack}
          style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}
          accessibilityRole="button"
          accessibilityLabel="Quay lại"
        >
          <ChevronLeft size={24} color={C.ink} strokeWidth={2.2} />
        </Pressable>
        <View style={styles.flex1}>
          <Txt variant="heading" numberOfLines={1}>
            Báo giá phát sinh
          </Txt>
          {data?.code || Number.isFinite(requestId) ? (
            <Txt variant="meta" tone="muted" num>
              Đơn #{data?.code || requestId}
            </Txt>
          ) : null}
        </View>
        {data ? (
          <StatusPill
            tone={hasPending ? 'warning' : 'positive'}
            label={hasPending ? 'Chờ bạn duyệt' : 'Đã xử lý'}
          />
        ) : null}
      </View>

      {loading ? (
        <View style={styles.centerBox}>
          <ActivityIndicator size="large" color={C.accent} />
          <Txt variant="body" tone="muted">
            Đang tải báo giá...
          </Txt>
        </View>
      ) : !data ? (
        <View style={styles.centerBox}>
          <ErrorState title="Không tải được báo giá" onRetry={reload} />
        </View>
      ) : !hasPending ? (
        <View style={styles.centerBox}>
          <CheckCircle2 size={32} color={C.positive} strokeWidth={2} />
          <Txt variant="title" align="center">
            Không còn hạng mục chờ duyệt
          </Txt>
          <Txt variant="body" tone="muted" align="center">
            Các hạng mục phát sinh đã được xử lý. Gara tiếp tục sửa xe theo những gì đã thống nhất.
          </Txt>
          <Button label="Theo dõi tiến độ" onPress={goTracking} style={styles.selfStretch} />
        </View>
      ) : (
        <ScrollView
          style={styles.flex1}
          contentContainerStyle={[styles.content, { paddingBottom: showActions ? S.xl : insets.bottom + S.xl }]}
        >
          {pollError ? <StaleBanner lastUpdatedAt={lastOkAt} /> : null}

          <Notice tone="warning" icon={AlertTriangle} title="Gara đề xuất làm thêm hạng mục">
            Gara kiểm tra thực tế tại xưởng và phát hiện cần làm thêm. Tổng phát sinh từ 500.000đ nên cần bạn đồng ý
            trước khi gara thực hiện.
          </Notice>

          {/* Từng hạng mục kèm ghi chú và ảnh gara chụp */}
          <View style={styles.card}>
            <Txt variant="heading" accessibilityRole="header">
              Hạng mục đề xuất
            </Txt>
            {pendingItems.map((item, idx) => {
              const qty = item.quantity || 1;
              const photo = item.evidencePhotoUrl ? resolveFileUrl(item.evidencePhotoUrl) : null;
              return (
                <View key={item.id} style={[styles.itemRow, idx > 0 && styles.itemDivider]}>
                  {photo ? (
                    <Pressable
                      onPress={() => setPreviewPhoto(photo)}
                      accessibilityRole="imagebutton"
                      accessibilityLabel={`Xem ảnh ${item.name}`}
                    >
                      <Image source={{ uri: photo }} style={styles.thumb} />
                    </Pressable>
                  ) : (
                    <View style={[styles.thumb, styles.thumbEmpty]}>
                      <Wrench size={20} color={C.muted} strokeWidth={2} />
                    </View>
                  )}
                  <View style={styles.flex1}>
                    <Txt variant="body" style={styles.itemName}>
                      {item.name}
                    </Txt>
                    {qty > 1 ? (
                      <Txt variant="meta" tone="muted" num>
                        {formatVnd(item.price ?? 0)} × {qty}
                      </Txt>
                    ) : null}
                    {item.note ? (
                      <Txt variant="meta" tone="muted">
                        {item.note}
                      </Txt>
                    ) : null}
                    {photo ? (
                      <Txt variant="meta" tone="accent">
                        Chạm ảnh để xem lớn
                      </Txt>
                    ) : null}
                  </View>
                  <Txt variant="body" num style={styles.itemPrice}>
                    {formatVnd(itemAmount(item))}
                  </Txt>
                </View>
              );
            })}
          </View>

          {/* Bảng tiền — câu trả lời chính của màn */}
          <View style={styles.card}>
            <Txt variant="heading" accessibilityRole="header">
              Chi phí
            </Txt>
            <FeeBreakdown
              lines={moneyLines}
              total={{ label: 'Tổng nếu đồng ý', amount: totalIfApproved }}
            />
            <Txt variant="meta" tone="muted">
              Nếu từ chối, gara giữ nguyên linh kiện cũ và bạn chỉ trả {formatVnd(currentTotal)} như đã thống nhất.
            </Txt>
          </View>

          {/* Gara báo giá + liên hệ */}
          <View style={styles.card}>
            <View style={styles.rowCenter}>
              <View style={styles.avatar}>
                <Txt variant="heading">{(garageName[0] || 'G').toUpperCase()}</Txt>
              </View>
              <View style={styles.flex1}>
                <Txt variant="meta" tone="muted">
                  Gara sửa chữa
                </Txt>
                <Txt variant="heading" numberOfLines={1}>
                  {garageName}
                </Txt>
                {data.garage?.address ? (
                  <Txt variant="meta" tone="muted" numberOfLines={2}>
                    {data.garage.address}
                  </Txt>
                ) : null}
              </View>
            </View>
            <Txt variant="meta" tone="muted">
              Chưa rõ hạng mục nào? Hỏi gara trước khi quyết định.
            </Txt>
            <View style={styles.contactRow}>
              <Button label="Gọi điện" icon={Phone} variant="secondary" onPress={handleCall} style={styles.flex1} />
              <Button label="Nhắn tin" icon={MessageSquare} variant="secondary" onPress={handleChat} style={styles.flex1} />
            </View>
          </View>
        </ScrollView>
      )}

      {showActions && (
        <StickyActionBar>
          <Button
            label={`Đồng ý làm thêm · +${formatVnd(pendingTotal)}`}
            icon={Check}
            onPress={() => setConfirm('APPROVE')}
            disabled={actionLoading}
          />
          <Button
            label="Không làm thêm"
            variant="dangerGhost"
            size="md"
            onPress={() => setConfirm('REJECT')}
            disabled={actionLoading}
          />
        </StickyActionBar>
      )}

      {/* Xác nhận đồng ý / từ chối */}
      <Dialog
        visible={confirm !== null}
        onRequestClose={() => {
          if (!actionLoading) setConfirm(null);
        }}
        tone={confirm === 'APPROVE' ? 'positive' : 'negative'}
        icon={confirm === 'APPROVE' ? CheckCircle2 : AlertTriangle}
        title={confirm === 'APPROVE' ? 'Đồng ý làm thêm?' : 'Không làm thêm?'}
        body={
          confirm === 'APPROVE'
            ? `Gara sẽ làm ${pendingItems.length} hạng mục phát sinh. Chi phí cộng vào hóa đơn khi gara hoàn tất.`
            : 'Gara giữ nguyên linh kiện cũ và không tính các hạng mục này.'
        }
      >
        <View style={styles.summaryBox}>
          <FeeBreakdown
            lines={[
              { label: 'Đã thống nhất', amount: currentTotal },
              ...(confirm === 'APPROVE' ? [{ label: 'Phát sinh', amount: pendingTotal }] : []),
            ]}
            total={{
              label: confirm === 'APPROVE' ? 'Tổng mới' : 'Tổng giữ nguyên',
              amount: confirm === 'APPROVE' ? totalIfApproved : currentTotal,
              size: 'title',
            }}
          />
        </View>
        <View style={styles.contactRow}>
          <Button
            label="Xem lại"
            variant="secondary"
            onPress={() => setConfirm(null)}
            disabled={actionLoading}
            style={styles.flex1}
          />
          <Button
            label={confirm === 'APPROVE' ? 'Đồng ý' : 'Xác nhận'}
            variant={confirm === 'APPROVE' ? 'primary' : 'danger'}
            onPress={executeConfirm}
            busy={actionLoading}
            style={styles.flex1}
          />
        </View>
      </Dialog>

      {/* Báo lỗi thao tác */}
      <Dialog
        visible={Boolean(errorMsg)}
        onRequestClose={() => setErrorMsg(null)}
        tone="negative"
        icon={AlertCircle}
        title="Chưa thực hiện được"
        body={errorMsg ?? undefined}
      >
        <Button label="Đã hiểu" onPress={() => setErrorMsg(null)} />
      </Dialog>

      {/* Xem ảnh hạng mục */}
      <Modal visible={!!previewPhoto} transparent animationType="fade" onRequestClose={() => setPreviewPhoto(null)}>
        <View style={styles.photoOverlay}>
          <Pressable
            onPress={() => setPreviewPhoto(null)}
            style={[styles.photoClose, { top: insets.top + S.md }]}
            accessibilityRole="button"
            accessibilityLabel="Đóng ảnh"
          >
            <X size={24} color={C.surface} strokeWidth={2.4} />
          </Pressable>
          {previewPhoto ? <Image source={{ uri: previewPhoto }} style={styles.photoFull} resizeMode="contain" /> : null}
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: C.ground },
  flex1: { flex: 1 },
  selfStretch: { alignSelf: 'stretch' },
  pressed: { backgroundColor: C.sunken },
  content: { padding: LAYOUT.gutter, gap: S.lg },

  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.sm,
    paddingHorizontal: S.sm,
    paddingRight: LAYOUT.gutter,
    minHeight: 60,
    backgroundColor: C.surface,
    borderBottomWidth: 1,
    borderBottomColor: C.border,
  },
  iconBtn: {
    width: HIT.min,
    height: HIT.min,
    borderRadius: R.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },

  centerBox: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: S.md, padding: S.xl },

  card: {
    backgroundColor: C.surface,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: R.card,
    padding: LAYOUT.cardPad,
    gap: S.md,
  },
  itemRow: { flexDirection: 'row', alignItems: 'flex-start', gap: S.md },
  itemDivider: { paddingTop: S.md, borderTopWidth: 1, borderTopColor: C.border },
  itemName: { fontWeight: '600' },
  itemPrice: { fontWeight: '600', textAlign: 'right', flexShrink: 0 },
  thumb: { width: 56, height: 56, borderRadius: R.field, backgroundColor: C.sunken },
  thumbEmpty: { alignItems: 'center', justifyContent: 'center' },

  rowCenter: { flexDirection: 'row', alignItems: 'center', gap: S.md },
  avatar: {
    width: 48,
    height: 48,
    borderRadius: R.pill,
    backgroundColor: C.sunken,
    alignItems: 'center',
    justifyContent: 'center',
  },
  contactRow: { flexDirection: 'row', gap: S.sm + 2 },
  summaryBox: { backgroundColor: C.ground, borderRadius: R.field, padding: S.md },

  photoOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.92)', justifyContent: 'center' },
  photoClose: {
    position: 'absolute',
    right: S.md,
    zIndex: 1,
    width: HIT.min,
    height: HIT.min,
    alignItems: 'center',
    justifyContent: 'center',
  },
  photoFull: { width: '100%', height: '80%' },
});
