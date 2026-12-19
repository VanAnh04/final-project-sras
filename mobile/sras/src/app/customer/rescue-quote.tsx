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
  Clock,
  AlertCircle,
  Check,
  Wrench,
  CheckCircle2,
  Truck,
} from 'lucide-react-native';
import { rescueApi, RescueRequestDto } from '../../api/rescueApi';
import { chatApi } from '../../api/chatApi';
import { resolveFileUrl } from '../../api/axiosClient';
import { formatVnd } from '../../utils/rescueFee';
import { C, E, HIT, LAYOUT, R, S, type Tone } from '@/theme/tokens';
import {
  Button,
  ErrorState,
  FeeBreakdown,
  Notice,
  StaleBanner,
  StatusPill,
  StickyActionBar,
  Txt,
  type MoneyLine,
} from '@/components/rescue';

export default function RescueQuoteScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ id?: string; from?: string }>();
  const requestId = params.id ? parseInt(params.id, 10) : NaN;

  const [data, setData] = useState<RescueRequestDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [evidenceIdx, setEvidenceIdx] = useState(0);
  const [rejectModalVisible, setRejectModalVisible] = useState(false);
  const [approveModalVisible, setApproveModalVisible] = useState(false);
  const [errorModalMsg, setErrorModalMsg] = useState<string | null>(null);
  const [actionLoading, setActionLoading] = useState(false);
  // Trạng thái mạng: poll lỗi khi đã có dữ liệu → báo "mất kết nối" kèm giờ cập nhật cuối (DS-STA-03).
  const [pollError, setPollError] = useState(false);
  const [lastOkAt, setLastOkAt] = useState<Date | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const insets = useSafeAreaInsets();
  const reload = () => {
    setLoading(true);
    setReloadKey((k) => k + 1);
  };

  const handleBack = () => {
    if (params.from) {
      router.replace(params.from as any);
      return;
    }
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.replace('/customer/notifications' as any);
  };

  useEffect(() => {
    if (Number.isNaN(requestId)) {
      setLoading(false);
      return;
    }
    let alive = true;
    (async () => {
      try {
        const res = await rescueApi.getOne(requestId);
        if (alive) {
          setData(res);
          setPollError(false);
          setLastOkAt(new Date());
        }
      } catch (err) {
        console.warn('Lỗi nạp thông tin đơn báo giá:', err);
        if (alive) setPollError(true);
      } finally {
        if (alive) setLoading(false);
      }
    })();

    // Tự động kiểm tra mỗi 2.5s để cập nhật ngay khi thợ gửi báo giá
    const pollTimer = setInterval(async () => {
      try {
        const res = await rescueApi.getOne(requestId);
        if (alive) {
          setData(res);
          setPollError(false);
          setLastOkAt(new Date());
        }
      } catch {
        if (alive) setPollError(true);
      }
    }, 2500);

    return () => {
      alive = false;
      clearInterval(pollTimer);
    };
  }, [requestId, reloadKey]);

  // Phí di chuyển / kiểm tra tối thiểu bắt buộc của thợ
  const inspectionFee = data?.inspectionFee ?? data?.rescueFee ?? (data?.minPayableAmount ?? 50000);
  const rawTowingFee = data?.towingFee ?? 0;

  // Đề xuất kéo về garage
  const isTow = data?.quoteType === 'TOW' || data?.isTowing === true || (rawTowingFee > 0 && !!data?.towingReason);
  const towingFee = isTow ? rawTowingFee : 0;

  // Danh sách các dịch vụ/phụ tùng thợ đề xuất sau khi kiểm tra
  const repairItems = data?.repairItems && data.repairItems.length > 0
    ? data.repairItems
    : [];

  const repairItemsSum = repairItems.reduce((acc, item) => {
    const qty = item.quantity || 1;
    const price = item.price ?? 0;
    const amount = item.amount != null ? item.amount : price * qty;
    return acc + amount;
  }, 0);

  const repairTotal = repairItems.length > 0
    ? repairItemsSum
    : (data?.repairFee ?? data?.serviceFee ?? 0);

  // Tổng dự kiến khi sửa = Phí kiểm tra + Phí kéo xe (nếu có) + Toàn bộ phí sửa chữa/phụ tùng
  const grossGrandTotal = inspectionFee + towingFee + repairTotal;
  const hasPaidDeposit = Boolean(
    data?.depositRequired &&
    (data?.depositStatus === 'PAID' || data?.depositStatus === 'TRANSFERRED_TO_GARAGE')
  );
  const depositDeduction = hasPaidDeposit ? (data?.depositAmount || 50000) : 0;
  const grandTotal = Math.max(0, grossGrandTotal - depositDeduction);
  const rejectPayable = Math.max(0, inspectionFee - depositDeduction);

  // Lấy ảnh minh chứng hiện trường do thợ chụp gửi qua (không lấy nhầm ảnh khách gửi ban đầu)
  const evidencePhotos = (data?.diagnosisPhotos || [])
    .map((p) => resolveFileUrl(p))
    .filter((u): u is string => !!u);
  const evidencePhoto = evidencePhotos[Math.min(evidenceIdx, evidencePhotos.length - 1)] ?? null;

  const staffName = data?.staff?.name || data?.garage?.name || 'Thợ cứu hộ SRAS';
  const staffPhone = data?.staff?.phone || data?.garage?.phone || '';

  const handleCall = () => {
    if (!staffPhone) {
      Alert.alert('Chưa có số điện thoại', 'Không tìm thấy số điện thoại của thợ cứu hộ.');
      return;
    }
    Linking.openURL(`tel:${staffPhone}`).catch(() => {
      Alert.alert('Không thể gọi', `Vui lòng quay số trực tiếp: ${staffPhone}`);
    });
  };

  const activeRequestId = Number.isFinite(requestId) ? requestId : (data?.id ? Number(data.id) : NaN);

  const handleChat = async () => {
    const targetId = Number.isFinite(activeRequestId) ? activeRequestId : (data?.id ? Number(data.id) : NaN);
    if (!Number.isFinite(targetId)) {
      Alert.alert('Chưa có thông tin', 'Không tìm thấy thông tin đơn cứu hộ để mở tin nhắn.');
      return;
    }

    let resolvedPeer: 'STAFF' | 'GARAGE' = data?.staff ? 'STAFF' : 'GARAGE';
    let resolvedPeerName = staffName;
    let resolvedPeerPhone = staffPhone;
    let resolvedPeerRole = data?.staff ? 'Thợ cứu hộ SRAS' : 'Đối tác Gara SRAS';
    let resolvedAvatar = '';

    try {
      const convos = await chatApi.getConversations();
      const existing = convos.find((c) => c.rescueRequestId === targetId);
      if (existing) {
        resolvedPeer = existing.peerRole as 'STAFF' | 'GARAGE';
        resolvedPeerName = existing.peerName || resolvedPeerName;
        resolvedPeerPhone = existing.peerPhone || resolvedPeerPhone;
        resolvedPeerRole = existing.peerRole === 'STAFF' ? 'Thợ cứu hộ SRAS' : 'Đối tác Gara SRAS';
        resolvedAvatar = existing.peerAvatarUrl || '';
      }
    } catch (err) {
      console.warn('Lỗi kiểm tra hội thoại đã có:', err);
    }

    router.push({
      pathname: '/chat',
      params: {
        requestId: String(targetId),
        peer: resolvedPeer,
        peerName: resolvedPeerName,
        peerPhone: resolvedPeerPhone || '',
        peerRole: resolvedPeerRole,
        peerAvatar: resolvedAvatar,
      },
    } as any);
  };

  // Khách bấm Chấp nhận báo giá -> mở modal xác nhận đẹp
  const handleApproveQuote = () => {
    setApproveModalVisible(true);
  };

  const executeApproveQuote = async () => {
    try {
      setActionLoading(true);
      const targetId = Number.isFinite(activeRequestId) ? activeRequestId : (data?.id ? Number(data.id) : NaN);
      if (Number.isFinite(targetId)) {
        // Lỗi thì báo để khách bấm lại — không tự đổi trạng thái đơn (khách không có quyền /status phía gara)
        await rescueApi.acceptQuote(targetId);
      }
      setApproveModalVisible(false);
      router.replace({
        pathname: '/customer/rescue-tracking',
        params: { id: String(targetId) },
      });
    } catch (err: any) {
      setApproveModalVisible(false);
      setErrorModalMsg(err?.message || 'Không thể duyệt báo giá lúc này. Vui lòng thử lại sau giây lát.');
    } finally {
      setActionLoading(false);
    }
  };

  // Khách xác nhận Từ chối báo giá (chỉ trả phí kiểm tra)
  const handleConfirmReject = async () => {
    try {
      setActionLoading(true);
      setRejectModalVisible(false);
      if (Number.isFinite(requestId)) {
        try {
          await rescueApi.declineQuote(requestId);
        } catch (e) {
          console.warn('Lỗi gọi declineQuote API:', e);
        }
      }
      router.replace({
        pathname: '/customer/payment',
        params: {
          id: String(requestId),
          amount: String(rejectPayable),
          rejectQuote: '1',
        },
      });
    } catch (err: any) {
      setErrorModalMsg(err?.message || 'Không thể cập nhật từ chối báo giá.');
    } finally {
      setActionLoading(false);
    }
  };

  const getHeaderBadge = (): { text: string; tone: Tone } => {
    if (data?.status === 'PAID' || data?.status === 'RATED') {
      return { text: 'Đã thanh toán', tone: 'positive' };
    }
    if (data?.status === 'COMPLETED' || data?.status === 'AWAITING_PAYMENT') {
      return { text: 'Chờ thanh toán', tone: 'warning' };
    }
    if (data?.quoteStatus === 'DECLINED' || data?.status === 'DECLINED') {
      return { text: 'Đã từ chối', tone: 'negative' };
    }
    if (
      data?.quoteStatus === 'APPROVED' ||
      data?.status === 'REPAIRING_ONSITE' ||
      data?.status === 'TOW_TO_GARAGE' ||
      data?.status === 'TOWING'
    ) {
      return { text: 'Đã đồng ý', tone: 'positive' };
    }
    return { text: 'Chờ bạn duyệt', tone: 'warning' };
  };
  const headerBadge = getHeaderBadge();

  const isWaitingForQuote =
    Boolean(data) &&
    (data?.status === 'ARRIVED' ||
      (data?.status === 'DIAGNOSED' &&
        (!data?.repairItems || data.repairItems.length === 0) &&
        data?.quoteStatus !== 'PENDING' &&
        data?.quoteStatus !== 'APPROVED' &&
        data?.quoteStatus !== 'DECLINED'));

  const showActions =
    !loading &&
    (data?.status === 'DIAGNOSED' || data?.quoteStatus === 'PENDING') &&
    data?.status !== 'COMPLETED' &&
    data?.status !== 'PAID' &&
    data?.status !== 'RATED' &&
    data?.status !== 'AWAITING_PAYMENT' &&
    data?.status !== 'CANCELLED' &&
    data?.quoteStatus !== 'APPROVED' &&
    data?.quoteStatus !== 'DECLINED';

  // Bảng tiền: không đánh số dòng, khoản trừ cọc hiện dấu − (DS-CMP-15).
  const repairLabel = isTow ? 'Sửa chữa (dự kiến)' : 'Sửa chữa tại chỗ';
  const moneyLines: MoneyLine[] = [
    { label: 'Phí di chuyển & kiểm tra', sub: 'Thợ đến hiện trường và kiểm tra xe', amount: inspectionFee },
    ...(towingFee > 0 ? [{ label: 'Phí kéo xe về gara', amount: towingFee }] : []),
    {
      label: repairLabel,
      sub: repairItems.length > 0 ? `${repairItems.length} hạng mục phụ tùng & công thợ` : 'Thợ không đề xuất thêm hạng mục',
      amount: repairTotal,
    },
    ...repairItems.map((item) => {
      const qty = item.quantity || 1;
      const price = item.price ?? 0;
      return {
        label: item.name,
        sub: qty > 1 ? `${formatVnd(price)} × ${qty}` : null,
        amount: item.amount != null ? item.amount : price * qty,
        child: true,
      };
    }),
    ...(hasPaidDeposit
      ? [
          {
            label: 'Trừ tiền cọc đã đặt',
            sub: `Tổng giá trị đơn ${formatVnd(grossGrandTotal)}`,
            amount: depositDeduction,
            deduct: true,
          },
        ]
      : []),
  ];
  const totalLabel = hasPaidDeposit
    ? isTow
      ? 'Cần trả thêm (dự kiến)'
      : 'Cần trả thêm'
    : isTow
    ? 'Tổng dự kiến'
    : 'Tổng chi phí';

  const goTracking = () =>
    router.replace({
      pathname: '/customer/rescue-tracking',
      params: { id: String(requestId), from: params.from || '/customer/notifications' },
    });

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
            Báo giá sửa chữa
          </Txt>
          {data?.code || Number.isFinite(requestId) ? (
            <Txt variant="meta" tone="muted" num>
              Đơn #{data?.code || requestId}
            </Txt>
          ) : null}
        </View>
        {data ? <StatusPill tone={headerBadge.tone} label={headerBadge.text} /> : null}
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
      ) : isWaitingForQuote ? (
        <View style={styles.centerBox}>
          {pollError ? <StaleBanner lastUpdatedAt={lastOkAt} style={styles.staleTop} /> : null}
          <Wrench size={32} color={C.muted} strokeWidth={2} />
          <Txt variant="title" align="center">
            Thợ đang kiểm tra xe
          </Txt>
          <Txt variant="body" tone="muted" align="center">
            Thợ đang kiểm tra tại hiện trường và lập báo giá. Màn hình tự cập nhật khi có báo giá.
          </Txt>
          <View style={styles.waitingRow}>
            <ActivityIndicator size="small" color={C.accent} />
            <Txt variant="label" tone="muted">
              Đang chờ báo giá
            </Txt>
          </View>
        </View>
      ) : (
        <ScrollView
          style={styles.container}
          contentContainerStyle={[styles.content, { paddingBottom: showActions ? S.xl : insets.bottom + S.xl }]}
        >
          {pollError ? <StaleBanner lastUpdatedAt={lastOkAt} /> : null}

          {/* Trạng thái báo giá */}
          {data.status === 'PAID' || data.status === 'RATED' ? (
            <Notice
              tone="positive"
              icon={CheckCircle2}
              title="Đã hoàn thành và thanh toán"
              action={{ label: 'Xem biên nhận & đánh giá', onPress: goTracking }}
            >
              Các hạng mục dưới đây đã được thanh toán đầy đủ.
            </Notice>
          ) : data.status === 'AWAITING_PAYMENT' ? (
            <Notice
              tone="warning"
              icon={AlertCircle}
              title="Đã sửa xong · Chờ thanh toán"
              action={{
                label: 'Xem hóa đơn',
                onPress: () =>
                  router.replace({
                    pathname: '/customer/payment',
                    params: { id: String(requestId), from: params.from || '/customer/notifications' },
                  }),
              }}
            >
              Thanh toán chi phí cứu hộ cho thợ.
            </Notice>
          ) : data.quoteStatus === 'DECLINED' || data.status === 'DECLINED' ? (
            <Notice
              tone="negative"
              icon={AlertCircle}
              title="Bạn đã từ chối báo giá"
              action={{
                label: 'Xem khoản cần trả',
                onPress: () =>
                  router.replace({
                    pathname: '/customer/payment',
                    params: { id: String(requestId), rejectQuote: '1', from: params.from || '/customer/notifications' },
                  }),
              }}
            >
              Bạn chỉ cần trả phí di chuyển & kiểm tra.
            </Notice>
          ) : data.quoteStatus === 'APPROVED' ? (
            <Notice
              tone="positive"
              icon={CheckCircle2}
              title="Đã đồng ý báo giá · Thợ đang xử lý"
              action={{ label: 'Theo dõi tiến độ', onPress: goTracking }}
            >
              Thợ đang làm theo các hạng mục đã thống nhất.
            </Notice>
          ) : (
            <Notice tone="warning" icon={isTow ? Truck : Clock} title={isTow ? 'Thợ đề xuất kéo xe về gara' : 'Thợ đã gửi báo giá'}>
              {isTow
                ? 'Xe không sửa được tại chỗ. Xem lý do và chi phí dự kiến bên dưới trước khi quyết định.'
                : 'Xem kỹ các hạng mục và tổng tiền trước khi đồng ý.'}
            </Notice>
          )}

          {/* Đề xuất kéo xe về gara */}
          {isTow && (
            <View style={styles.card}>
              <View style={styles.rowCenter}>
                <Truck size={22} color={C.info} strokeWidth={2.2} />
                <View style={styles.flex1}>
                  <Txt variant="heading">Kéo xe về gara</Txt>
                  <Txt variant="meta" tone="muted">
                    {data.garage?.name || 'Gara'} tiếp nhận sửa chữa
                  </Txt>
                </View>
              </View>
              <View style={styles.reasonBox}>
                <Txt variant="label" tone="muted">
                  Lý do thợ đề xuất
                </Txt>
                <Txt variant="body">
                  {data.towingReason || 'Xe hư hỏng phức tạp, không khắc phục được tại hiện trường.'}
                </Txt>
              </View>
              <View style={styles.rowBetween}>
                <Txt variant="body" tone="muted">
                  Phí kéo xe về gara
                </Txt>
                <Txt variant="heading" num>
                  {formatVnd(towingFee)}
                </Txt>
              </View>
            </View>
          )}

          {/* Bảng tiền — câu trả lời chính của màn */}
          <View style={styles.card}>
            <Txt variant="heading" accessibilityRole="header">
              Chi phí
            </Txt>
            <FeeBreakdown
              lines={moneyLines}
              total={{
                label: totalLabel,
                amount: grandTotal,
                hint: hasPaidDeposit ? `Đã trừ tiền cọc ${formatVnd(depositDeduction)}` : undefined,
              }}
            />
            {repairTotal > 0 ? (
              <Txt variant="meta" tone="muted">
                {isTow
                  ? 'Chi phí sửa chữa là dự kiến. Nếu về gara phát hiện thêm hư hỏng, gara sẽ báo bạn trước khi làm.'
                  : 'Thợ sửa tại chỗ đúng các hạng mục và mức giá trên.'}
              </Txt>
            ) : null}
          </View>

          {/* Ảnh thợ chụp khi kiểm tra */}
          <View style={styles.card}>
            <Txt variant="heading" accessibilityRole="header">
              Ảnh thợ chụp khi kiểm tra
            </Txt>
            {evidencePhoto ? (
              <>
                <Image source={{ uri: evidencePhoto }} style={styles.evidenceImage} resizeMode="cover" />
                {evidencePhotos.length > 1 ? (
                  <View style={styles.evidenceThumbs}>
                    {evidencePhotos.map((uri, i) => (
                      <Pressable
                        key={uri}
                        onPress={() => setEvidenceIdx(i)}
                        accessibilityRole="button"
                        accessibilityLabel={`Xem ảnh ${i + 1}`}
                        accessibilityState={{ selected: uri === evidencePhoto }}
                        style={[styles.evidenceThumb, uri === evidencePhoto && styles.evidenceThumbOn]}
                      >
                        <Image source={{ uri }} style={styles.evidenceThumbImg} resizeMode="cover" />
                      </Pressable>
                    ))}
                  </View>
                ) : null}
              </>
            ) : (
              <Txt variant="body" tone="muted">
                Thợ chưa gửi ảnh.
              </Txt>
            )}
            {data.locationNote ? (
              <Txt variant="meta" tone="muted">
                Ghi chú: {data.locationNote}
              </Txt>
            ) : null}
          </View>

          {/* Người báo giá + liên hệ */}
          <View style={styles.card}>
            <View style={styles.rowCenter}>
              <View style={styles.avatar}>
                <Txt variant="heading">{(staffName[0] || 'T').toUpperCase()}</Txt>
              </View>
              <View style={styles.flex1}>
                <Txt variant="meta" tone="muted">
                  {data.staff ? 'Thợ cứu hộ' : 'Gara'}
                </Txt>
                <Txt variant="heading" numberOfLines={1}>
                  {staffName}
                </Txt>
                <Txt variant="meta" tone="muted" numberOfLines={2}>
                  {data.vehicleType === 'CAR' ? 'Ô tô' : 'Xe máy'} · {data.symptom || 'Cứu hộ khẩn cấp'}
                </Txt>
              </View>
            </View>
            <View style={styles.contactRow}>
              <Button label="Gọi điện" icon={Phone} variant="secondary" onPress={handleCall} style={styles.flex1} />
              <Button label="Nhắn tin" icon={MessageSquare} variant="secondary" onPress={handleChat} style={styles.flex1} />
            </View>
          </View>
        </ScrollView>
      )}

      {/* Duyệt / từ chối — chỉ khi báo giá đang chờ khách quyết định */}
      {showActions && (
        <StickyActionBar>
          <Button
            label={`${isTow ? 'Đồng ý kéo xe' : 'Đồng ý sửa'} · ${formatVnd(grandTotal)}`}
            icon={isTow ? Truck : Check}
            onPress={handleApproveQuote}
            disabled={actionLoading}
          />
          <Button
            label={`${isTow ? 'Không kéo xe' : 'Từ chối'} · chỉ trả ${formatVnd(rejectPayable)}`}
            variant="dangerGhost"
            size="md"
            onPress={() => setRejectModalVisible(true)}
            disabled={actionLoading}
          />
        </StickyActionBar>
      )}

      {/* Xác nhận đồng ý báo giá / kéo xe */}
      <Modal
        visible={approveModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => {
          if (!actionLoading) setApproveModalVisible(false);
        }}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalBox}>
            <Txt variant="title">{isTow ? 'Đồng ý kéo xe về gara?' : 'Đồng ý báo giá?'}</Txt>
            <Txt variant="body" tone="muted">
              {isTow
                ? 'Thợ sẽ kéo xe của bạn về gara để sửa chữa.'
                : 'Thợ sẽ bắt đầu sửa xe ngay khi bạn đồng ý.'}
            </Txt>

            <View style={styles.summaryBox}>
              <FeeBreakdown
                lines={[
                  { label: 'Phí di chuyển & kiểm tra', amount: inspectionFee },
                  ...(towingFee > 0 ? [{ label: 'Phí kéo xe về gara', amount: towingFee }] : []),
                  { label: repairLabel, amount: repairTotal },
                  ...(hasPaidDeposit ? [{ label: 'Trừ tiền cọc', amount: depositDeduction, deduct: true }] : []),
                ]}
                total={{ label: totalLabel, amount: grandTotal }}
              />
            </View>

            {isTow ? (
              <Notice tone="warning">
                Chi phí sửa chữa là dự kiến. Nếu phát sinh hư hỏng khi kiểm tra ở gara, gara sẽ báo bạn trước khi làm.
              </Notice>
            ) : null}

            <View style={styles.modalActionRow}>
              <Button
                label="Xem lại"
                variant="secondary"
                onPress={() => setApproveModalVisible(false)}
                disabled={actionLoading}
                style={styles.flex1}
              />
              <Button
                label={isTow ? 'Đồng ý kéo xe' : 'Đồng ý sửa'}
                onPress={executeApproveQuote}
                busy={actionLoading}
                style={styles.flex1}
              />
            </View>
          </View>
        </View>
      </Modal>

      {/* Xác nhận từ chối báo giá */}
      <Modal
        visible={rejectModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => {
          if (!actionLoading) setRejectModalVisible(false);
        }}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalBox}>
            <Txt variant="title">{isTow ? 'Không kéo xe về gara?' : 'Từ chối sửa chữa?'}</Txt>
            <Txt variant="body" tone="muted">
              Thợ sẽ không sửa hay thay linh kiện trên xe của bạn. Bạn chỉ cần trả phí di chuyển & kiểm tra.
            </Txt>

            <View style={[styles.summaryBox, styles.rowBetween]}>
              <Txt variant="body" style={styles.flex1}>
                {hasPaidDeposit ? `Cần trả thêm (đã trừ cọc ${formatVnd(depositDeduction)})` : 'Phí di chuyển & kiểm tra'}
              </Txt>
              <Txt variant="title" num>
                {formatVnd(rejectPayable)}
              </Txt>
            </View>

            <View style={styles.modalActionRow}>
              <Button
                label="Quay lại"
                variant="secondary"
                onPress={() => setRejectModalVisible(false)}
                disabled={actionLoading}
                style={styles.flex1}
              />
              <Button
                label="Xác nhận từ chối"
                variant="danger"
                onPress={handleConfirmReject}
                busy={actionLoading}
                style={styles.flex1}
              />
            </View>
          </View>
        </View>
      </Modal>

      {/* Báo lỗi thao tác */}
      <Modal
        visible={Boolean(errorModalMsg)}
        transparent
        animationType="fade"
        onRequestClose={() => setErrorModalMsg(null)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalBox}>
            <AlertCircle size={28} color={C.negative} strokeWidth={2.2} />
            <Txt variant="title">Chưa thực hiện được</Txt>
            <Txt variant="body" tone="muted">
              {errorModalMsg}
            </Txt>
            <Button label="Đã hiểu" onPress={() => setErrorModalMsg(null)} />
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: C.ground },
  container: { flex: 1 },
  flex1: { flex: 1 },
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
  staleTop: { alignSelf: 'stretch', marginBottom: S.lg },
  waitingRow: { flexDirection: 'row', alignItems: 'center', gap: S.sm, marginTop: S.sm },

  card: {
    backgroundColor: C.surface,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: R.card,
    padding: LAYOUT.cardPad,
    gap: S.md,
  },
  rowCenter: { flexDirection: 'row', alignItems: 'center', gap: S.md },
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: S.md },
  reasonBox: { backgroundColor: C.sunken, borderRadius: R.field, padding: S.md, gap: S.xs },
  evidenceImage: { width: '100%', height: 200, borderRadius: R.field, backgroundColor: C.sunken },
  evidenceThumbs: { flexDirection: 'row', gap: S.sm },
  evidenceThumb: {
    width: 64,
    height: 64,
    borderRadius: R.field,
    overflow: 'hidden',
    borderWidth: 2,
    borderColor: 'transparent',
    backgroundColor: C.sunken,
  },
  evidenceThumbOn: { borderColor: C.primary },
  evidenceThumbImg: { width: '100%', height: '100%' },
  avatar: {
    width: 48,
    height: 48,
    borderRadius: R.pill,
    backgroundColor: C.sunken,
    alignItems: 'center',
    justifyContent: 'center',
  },
  contactRow: { flexDirection: 'row', gap: S.sm + 2 },

  modalOverlay: { flex: 1, backgroundColor: C.scrim, justifyContent: 'center', padding: LAYOUT.gutter },
  modalBox: {
    backgroundColor: C.surface,
    borderRadius: R.sheet,
    padding: S.xl,
    gap: S.md,
    ...E.e3,
  },
  summaryBox: { backgroundColor: C.ground, borderRadius: R.field, padding: S.md },
  modalActionRow: { flexDirection: 'row', gap: S.sm + 2, marginTop: S.xs },
});
