import { useCallback, useEffect, useState } from 'react';
import {
  View,
  StyleSheet,
  StatusBar,
  Linking,
  ScrollView,
  Image,
  Modal,
  BackHandler,
  AppState,
  Pressable,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter, useLocalSearchParams, useFocusEffect } from 'expo-router';
import {
  ChevronLeft,
  MapPin,
  Clock,
  Banknote,
  CheckCircle2,
  XCircle,
  Wrench,
  X,
  Home,
  QrCode,
  SearchX,
} from 'lucide-react-native';
import { rescueApi, RescueRequestDto } from '../../api/rescueApi';
import { resolveFileUrl } from '../../api/axiosClient';
import { formatVnd } from '../../utils/rescueFee';
import { rescueStatusShort } from '../../utils/rescueStatus';
import PayOSQrModal from '../../components/PayOSQrModal';
import ConfirmCashModal from '../../components/ConfirmCashModal';
import {
  Button,
  ContactActions,
  EmptyState,
  ErrorState,
  FeeBreakdown,
  KeyValueRow,
  Notice,
  PeerCard,
  SectionHeader,
  Skeleton,
  StaleBanner,
  StatusHero,
  StickyActionBar,
  TripProgress,
  Txt,
  type MoneyLine,
} from '../../components/rescue';
import type { TextTone } from '../../components/rescue/Txt';
import { C, E, HIT, LAYOUT, R, S } from '../../theme/tokens';

const POLL_MS = 5000;
// Đơn đã chốt thì không cần poll nữa.
const TERMINAL_STATUSES = ['PAID', 'RATED', 'CANCELLED', 'DECLINED'];

const VEHICLE_LABEL: Record<string, string> = {
  CAR: 'Ô tô',
  MOTORBIKE: 'Xe máy',
  MOTORCYCLE: 'Xe máy',
  TRUCK: 'Xe tải',
};

// Banner khi đơn còn đang xử lý: tiêu đề viết thường câu + một câu nói rõ bước tiếp theo.
const PENDING_BANNER: Record<string, { title: string; sub: string }> = {
  ACCEPTED: { title: 'Bạn được giao đơn này', sub: 'Trượt "Bắt đầu di chuyển" ở trang chủ khi lên đường.' },
  ASSIGNED: { title: 'Bạn được giao đơn này', sub: 'Trượt "Bắt đầu di chuyển" ở trang chủ khi lên đường.' },
  EN_ROUTE: { title: 'Đang di chuyển tới khách', sub: 'Trượt "Đã đến nơi" ở trang chủ khi gặp khách.' },
  ARRIVED: { title: 'Đã đến chỗ khách', sub: 'Kiểm tra xe rồi lập báo giá: sửa tại chỗ hoặc kéo về gara.' },
  DIAGNOSED: { title: 'Đã gửi báo giá', sub: 'Đang chờ khách duyệt trên ứng dụng.' },
  REPAIRING_ONSITE: { title: 'Đang sửa tại chỗ', sub: 'Cập nhật tiến độ và báo hoàn thành khi sửa xong.' },
  TOWING: { title: 'Đang kéo xe về gara', sub: 'Bấm "Xe đã tới gara" ở trang chủ khi đến nơi.' },
  TOW_TO_GARAGE: { title: 'Xe đang sửa tại gara', sub: 'Hạng mục phát sinh cần khách duyệt trước khi làm.' },
  COMPLETED: { title: 'Chờ khách thanh toán', sub: '' },
  AWAITING_PAYMENT: { title: 'Chờ khách thanh toán', sub: '' },
};
const PENDING_BANNER_FALLBACK = { title: 'Đang xử lý', sub: 'Đơn đang được xử lý.' };

function formatDateTime(iso?: string) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const MM = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  return `${hh}:${mm} - ${dd}/${MM}/${yyyy}`;
}

export default function StaffOrderDetailScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ id?: string; from?: string }>();
  const requestId = params.id ? parseInt(params.id, 10) : NaN;

  const [data, setData] = useState<RescueRequestDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [viewPhoto, setViewPhoto] = useState<string | null>(null);
  const [qrModalVisible, setQrModalVisible] = useState(false);
  const [cashModalVisible, setCashModalVisible] = useState(false);
  // Chỉ để hiển thị (DS-STA-02/03): lỗi tải gần nhất và giờ cập nhật thành công cuối.
  const [loadError, setLoadError] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<Date | null>(null);
  const [retrying, setRetrying] = useState(false);

  const handleBack = () => {
    if (params.from === 'workshop') {
      router.replace({ pathname: '/garage-staff/tasks', params: { tab: 'WORKSHOP' } } as any);
      return;
    }
    if (params.from === 'wallet') {
      router.replace('/garage-staff/wallet');
      return;
    }
    if (params.from === 'tasks') {
      router.replace('/garage-staff/tasks');
      return;
    }
    if (params.from === 'home') {
      router.replace('/garage-staff/home');
      return;
    }
    if (params.from === 'notifications') {
      router.replace('/garage-staff/notifications');
      return;
    }
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/garage-staff/tasks');
    }
  };

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      handleBack();
      return true;
    });
    return () => sub.remove();
  }, [params.from]);

  // Màn nằm trong Tabs nên không unmount khi rời đi: phải nạp lại mỗi lần quay lại màn, và poll khi đơn còn
  // đang xử lý — nếu không sẽ giữ bản cũ (vd. bản lúc ARRIVED chỉ có phí kiểm tra) dù đơn đã báo giá kéo xe.
  useFocusEffect(
    useCallback(() => {
      if (Number.isNaN(requestId)) {
        setLoading(false);
        return;
      }
      let alive = true;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const tick = async () => {
        if (AppState.currentState !== 'active') {
          timer = setTimeout(tick, POLL_MS);
          return;
        }
        let status: string | undefined;
        try {
          const res = await rescueApi.getOne(requestId);
          if (!alive) return;
          setData(res);
          status = res?.status;
          setLoadError(false);
          setLastUpdatedAt(new Date());
        } catch (err) {
          console.warn('Lỗi lấy chi tiết đơn nhân viên:', err);
          if (alive) setLoadError(true);
        } finally {
          if (alive) setLoading(false);
        }
        if (alive && !(status && TERMINAL_STATUSES.includes(status))) {
          timer = setTimeout(tick, POLL_MS);
        }
      };
      tick();
      return () => {
        alive = false;
        if (timer) clearTimeout(timer);
      };
    }, [requestId])
  );

  // Nút "Thử lại": gọi đúng API chi tiết đơn một lần; vòng poll vẫn chạy như cũ.
  const reload = async () => {
    if (Number.isNaN(requestId) || retrying) return;
    setRetrying(true);
    try {
      const res = await rescueApi.getOne(requestId);
      setData(res);
      setLoadError(false);
      setLastUpdatedAt(new Date());
    } catch {
      setLoadError(true);
    } finally {
      setRetrying(false);
    }
  };

  const callCustomer = (phone?: string) => {
    if (phone) Linking.openURL(`tel:${phone.replace(/\s+/g, '')}`);
  };

  const openChat = () => {
    if (!data) return;
    router.push({
      pathname: '/chat',
      params: {
        requestId: String(data.id),
        peer: 'CUSTOMER',
        peerName: data.customer?.name || 'Khách hàng',
        peerPhone: data.customer?.phone || '',
        peerRole: 'Khách hàng',
      },
    } as any);
  };

  const isCancelled = data?.status === 'CANCELLED' || data?.status === 'DECLINED';
  const cancelledByLabel =
    data?.cancelledBy === 'CUSTOMER'
      ? 'Khách hàng'
      : data?.cancelledBy === 'GARAGE'
      ? 'Gara'
      : data?.cancelledBy
      ? 'Hệ thống'
      : '—';
  const isPaid = data?.status === 'PAID' || data?.status === 'RATED';
  const isBankTransfer = isPaid && data?.paymentMethod === 'BANK_TRANSFER';
  const isCash = isPaid && !isBankTransfer;
  const isTowOrder =
    data?.quoteType === 'TOW' || data?.isTowing === true || (data?.towingFee ?? 0) > 0;
  const cashMethodLabel = isTowOrder ? 'Tiền mặt tại gara' : 'Tiền mặt tại hiện trường';
  const paymentMethodLabel = !isPaid
    ? 'Chưa thanh toán'
    : isBankTransfer
    ? 'Chuyển khoản (QR)'
    : cashMethodLabel;
  const paymentMethodTone: TextTone = !isPaid ? 'muted' : isBankTransfer ? 'info' : 'positive';
  const isDeclined =
    data?.quoteStatus === 'DECLINED' ||
    (!data?.repairFee && !data?.serviceFee && (data?.status === 'AWAITING_PAYMENT' || (isPaid && (data?.totalAmount ?? 0) <= (data?.inspectionFee ?? data?.rescueFee ?? 0))));
  const inspectionFee = data?.inspectionFee ?? (data?.rescueFee ?? 100000);
  const towingFee = isDeclined ? 0 : (data?.towingFee ?? 0);
  const repairItems = isDeclined
    ? []
    : (data?.repairItems?.filter((item) => item.status !== 'REJECTED') || []);
  const repairTotal = isDeclined
    ? 0
    : (data?.repairFee ?? (data?.serviceFee ?? repairItems.reduce((acc, item) => acc + (item.price ?? 0), 0)));
  const hasPaidDeposit = Boolean(
    data?.depositRequired &&
      (data?.depositStatus === 'PAID' || data?.depositStatus === 'TRANSFERRED_TO_GARAGE')
  );
  const depositDeduction = hasPaidDeposit ? (data?.depositAmount || 50000) : 0;
  const grossTotal = isDeclined ? inspectionFee : (inspectionFee + towingFee + repairTotal);
  const grandTotal = isDeclined
    ? Math.max(0, inspectionFee - depositDeduction)
    : (data?.totalAmount ?? Math.max(0, grossTotal - depositDeduction));

  const status = data?.status;
  const statusTone = rescueStatusShort(status)?.tone ?? 'neutral';
  const isAwaitingPayment = status === 'COMPLETED' || status === 'AWAITING_PAYMENT';
  const customerPhone = data?.customer?.phone || data?.contactPhone || '';

  const feeLines: MoneyLine[] = [{ label: 'Phí di chuyển & kiểm tra', amount: inspectionFee }];
  if (!isDeclined && towingFee > 0) feeLines.push({ label: 'Phí kéo xe', sub: 'Chở xe về gara', amount: towingFee });
  if (!isDeclined) {
    repairItems.forEach((item) => {
      // Phát sinh tại gara còn chờ khách duyệt thì backend chưa cộng vào tổng.
      const pendingAtGarage = item.status === 'PENDING' && item.phase === 'AT_GARAGE';
      const qty = item.quantity && item.quantity > 1 ? `Số lượng ${item.quantity}` : null;
      feeLines.push({
        label: item.name,
        sub: [qty, pendingAtGarage ? 'Chờ khách duyệt, chưa tính vào hóa đơn' : null].filter(Boolean).join(' · ') || null,
        amount: item.amount || item.price || 0,
      });
    });
  }
  if (hasPaidDeposit) {
    feeLines.push({ label: 'Tạm tính', sub: 'Gara nhận đủ số này', amount: grossTotal });
    feeLines.push({
      label: 'Tiền cọc khách đã đặt',
      sub:
        data?.depositStatus === 'TRANSFERRED_TO_GARAGE'
          ? `Đã chuyển ${formatVnd(depositDeduction)} về ví tiền mặt của gara`
          : `Sẽ chuyển ${formatVnd(depositDeduction)} về ví tiền mặt của gara khi xong đơn`,
      amount: depositDeduction,
      deduct: true,
    });
  }
  const totalLabel = hasPaidDeposit
    ? isPaid
      ? 'Khách đã trả thêm'
      : 'Khách cần trả thêm'
    : isPaid
    ? 'Đã thanh toán'
    : 'Cần thu';

  const custPhotos = data
    ? Array.isArray(data.customerPhotos)
      ? data.customerPhotos
      : (data.photos || []).filter((p) => !(data.diagnosisPhotos || []).includes(p))
    : [];
  const diagPhotos = data && Array.isArray(data.diagnosisPhotos) ? data.diagnosisPhotos : [];

  const renderPhotos = (title: string, list: string[], prefix: string) =>
    list.length > 0 ? (
      <View style={styles.block}>
        <SectionHeader title={title} aside={`${list.length} ảnh`} />
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.photoRow}>
          {list.map((uri, idx) => (
            <Pressable
              key={`${prefix}-${uri}-${idx}`}
              onPress={() => setViewPhoto(resolveFileUrl(uri) || null)}
              accessibilityRole="imagebutton"
              accessibilityLabel={`${title}, ảnh ${idx + 1}`}
            >
              <Image source={{ uri: resolveFileUrl(uri) }} style={styles.photoThumb} />
            </Pressable>
          ))}
        </ScrollView>
      </View>
    ) : null;

  const isLoadingView = loading || (data != null && data.id !== requestId);

  return (
    <View style={styles.root}>
      <StatusBar barStyle="dark-content" />
      <SafeAreaView edges={['top']} style={styles.headerSafe}>
        <View style={styles.header}>
          <Pressable
            style={({ pressed }) => [styles.backBtn, pressed && { backgroundColor: C.sunken }]}
            onPress={handleBack}
            accessibilityRole="button"
            accessibilityLabel="Quay lại"
          >
            <ChevronLeft size={24} color={C.ink} strokeWidth={2.4} />
          </Pressable>
          {/* Mã đơn tách thành dòng phụ: gộp chung tiêu đề thì mã bị cắt "…" trên máy hẹp */}
          <View style={styles.headerTitleWrap}>
            <Txt variant="heading" numberOfLines={1} accessibilityRole="header">
              Chi tiết đơn
            </Txt>
            <Txt variant="meta" tone="muted" num numberOfLines={1}>
              #{data?.code || requestId}
            </Txt>
          </View>
          <View style={styles.backBtn} />
        </View>
      </SafeAreaView>

      {isLoadingView ? (
        <View style={styles.body} accessibilityLabel="Đang tải chi tiết đơn">
          <Skeleton height={4} />
          <Skeleton width="60%" height={28} />
          <Skeleton width="85%" height={18} />
          <Skeleton height={120} radius={R.card} style={styles.skelGap} />
          <Skeleton height={180} radius={R.card} />
        </View>
      ) : !data ? (
        loadError ? (
          <ErrorState title="Không tải được đơn" onRetry={reload} retrying={retrying} />
        ) : (
          <EmptyState icon={SearchX} title="Không tìm thấy đơn này" body="Đơn có thể đã bị xóa hoặc không còn giao cho bạn.">
            <Button label="Về trang chủ" variant="secondary" onPress={() => router.replace('/garage-staff/home')} />
          </EmptyState>
        )
      ) : (
        <>
          <ScrollView style={styles.scroll} contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
            {loadError ? <StaleBanner lastUpdatedAt={lastUpdatedAt} onRetry={reload} /> : null}

            {/* Trạng thái đơn: câu trả lời cho "đơn đang ở bước nào, tiền bao nhiêu?" */}
            {isCancelled ? (
              <View style={styles.block}>
                <StatusHero tone="negative" icon={XCircle} title="Đơn đã hủy" body="Đơn này không còn được xử lý." />
                <View>
                  <KeyValueRow label="Người hủy" value={cancelledByLabel} />
                  <KeyValueRow label="Thời gian hủy" value={formatDateTime(data.cancelledAt || undefined)} num />
                  {data.cancelReason ? <KeyValueRow label="Lý do" value={data.cancelReason} /> : null}
                </View>
              </View>
            ) : (
              <View style={styles.block}>
                <TripProgress status={status} towing={isTowOrder} />
                {isPaid ? (
                  <StatusHero
                    tone="positive"
                    icon={CheckCircle2}
                    title="Đã thanh toán"
                    figure={{ value: formatVnd(grandTotal) }}
                    body={`${paymentMethodLabel} · ${formatDateTime(data.completedAt || data.createdAt)}`}
                  />
                ) : isAwaitingPayment ? (
                  <StatusHero
                    tone={statusTone}
                    icon={Clock}
                    title="Chờ khách thanh toán"
                    figure={{ value: formatVnd(grandTotal) }}
                    body={isTowOrder ? 'Xe đã sửa xong tại gara.' : 'Đã sửa xong tại chỗ.'}
                  />
                ) : (
                  <StatusHero
                    tone={statusTone}
                    icon={Clock}
                    title={(PENDING_BANNER[data.status] || PENDING_BANNER_FALLBACK).title}
                    body={(PENDING_BANNER[data.status] || PENDING_BANNER_FALLBACK).sub || undefined}
                  />
                )}
              </View>
            )}

            {/* Khách hàng */}
            <PeerCard
              role="Khách hàng"
              name={data.customer?.name || 'Khách hàng'}
              avatarUrl={data.customer?.avatarUrl}
              lines={[customerPhone || 'Chưa có số điện thoại']}
              actions={
                <ContactActions
                  onMessage={openChat}
                  onCall={() => callCustomer(customerPhone)}
                  phone={customerPhone}
                />
              }
            />

            {/* Xe & sự cố */}
            <View style={styles.card}>
              <SectionHeader title="Xe & sự cố" />
              <View>
                <KeyValueRow label="Loại xe" value={VEHICLE_LABEL[data.vehicleType] || data.vehicleType} />
                {data.customerVehicle?.licensePlate ? (
                  <KeyValueRow label="Biển số" value={data.customerVehicle.licensePlate} num strong />
                ) : null}
                {data.customerVehicle?.brand ? (
                  <KeyValueRow
                    label="Hãng / dòng xe"
                    value={[data.customerVehicle.brand, data.customerVehicle.model].filter(Boolean).join(' ')}
                  />
                ) : null}
                {data.customerVehicle?.color ? <KeyValueRow label="Màu" value={data.customerVehicle.color} /> : null}
                {data.dispatchDistanceKm ? (
                  <KeyValueRow label="Khoảng cách" value={`${data.dispatchDistanceKm.toFixed(1)} km`} num />
                ) : null}
              </View>
              <View style={styles.symptom}>
                <Txt variant="meta" tone="muted">
                  Sự cố khách mô tả
                </Txt>
                <Txt variant="body">{data.symptom || '—'}</Txt>
              </View>
              {(data.pickupAddress || data.locationNote) && (
                <View style={styles.address}>
                  <MapPin size={18} color={C.muted} strokeWidth={2.2} />
                  <View style={styles.flex}>
                    {data.pickupAddress ? <Txt variant="body">{data.pickupAddress}</Txt> : null}
                    {data.locationNote ? (
                      <Txt variant="meta" tone="muted">
                        Ghi chú vị trí: {data.locationNote}
                      </Txt>
                    ) : null}
                  </View>
                </View>
              )}
            </View>

            {/* Tiền mặt thợ đang giữ / đã nộp cho chủ gara */}
            {isCash && isPaid && (
              <Notice
                tone={data.cashSettled ? 'positive' : 'warning'}
                icon={data.cashSettled ? CheckCircle2 : Banknote}
                title={data.cashSettled ? 'Đã nộp tiền cho chủ gara' : `Bạn đang giữ ${formatVnd(grandTotal)} tiền mặt`}
              >
                {data.cashSettled
                  ? `Chủ gara đã xác nhận nhận đủ lúc ${formatDateTime(data.cashSettledAt)}.`
                  : 'Nộp lại cho chủ gara khi hết ca để quyết toán đơn này.'}
              </Notice>
            )}

            {/* Chi phí (đơn đã hủy không phát sinh hóa đơn) */}
            {!isCancelled && (
              <View style={styles.card}>
                <SectionHeader title="Chi phí" />
                {isDeclined ? (
                  <Notice tone="negative">
                    Khách từ chối báo giá. Chỉ thu phí di chuyển & kiểm tra, không có phí kéo xe hay sửa chữa.
                  </Notice>
                ) : null}
                <FeeBreakdown
                  lines={feeLines}
                  total={{ label: totalLabel, amount: grandTotal, size: 'title' }}
                  footer={
                    <KeyValueRow
                      label="Hình thức thanh toán"
                      value={paymentMethodLabel}
                      valueTone={paymentMethodTone}
                      style={styles.payRow}
                    />
                  }
                />
              </View>
            )}

            {/* Mốc thời gian */}
            <View style={styles.card}>
              <SectionHeader title="Mốc thời gian" />
              <View>
                <KeyValueRow label="Khách gửi yêu cầu" value={formatDateTime(data.createdAt)} num />
                {data.enRouteAt ? <KeyValueRow label="Bắt đầu di chuyển" value={formatDateTime(data.enRouteAt)} num /> : null}
                {data.arrivedAt ? <KeyValueRow label="Đến chỗ khách" value={formatDateTime(data.arrivedAt)} num /> : null}
                {data.completedAt ? (
                  <KeyValueRow
                    label={isTowOrder ? 'Gara sửa xong' : 'Sửa xong'}
                    value={formatDateTime(data.completedAt)}
                    num
                    strong
                  />
                ) : null}
                {isCancelled && data.cancelledAt ? (
                  <KeyValueRow label="Đơn bị hủy" value={formatDateTime(data.cancelledAt)} num valueTone="negative" />
                ) : null}
              </View>
            </View>

            {/* Ảnh khách gửi & ảnh hiện trường của thợ (tách riêng) */}
            {custPhotos.length > 0 || diagPhotos.length > 0 ? (
              <View style={styles.card}>
                {renderPhotos('Ảnh khách gửi', custPhotos, 'cust')}
                {renderPhotos('Ảnh hiện trường', diagPhotos, 'diag')}
              </View>
            ) : null}
          </ScrollView>

          {/* Hành động: một nút chính theo trạng thái, luôn trong vùng ngón cái (DS-LAY-02) */}
          <StickyActionBar>
            {data.status === 'ARRIVED' && (
              <Button
                label="Lập báo giá"
                icon={Wrench}
                onPress={() => router.push({
                  pathname: '/garage-staff/create-quote',
                  params: { id: String(data.id) },
                })}
              />
            )}
            {(data.status === 'REPAIRING_ONSITE' || data.status === 'TOW_TO_GARAGE') && (
              <Button
                label="Mở tiến độ sửa"
                icon={Wrench}
                onPress={() => router.push({
                  pathname: '/garage-staff/repair-progress',
                  params: {
                    id: String(data.id),
                    selectedServices: JSON.stringify(data.repairItems || []),
                  },
                })}
              />
            )}
            {isAwaitingPayment && (
              <>
                <Button label="Khách trả tiền mặt" icon={Banknote} onPress={() => setCashModalVisible(true)} />
                <Button
                  label="Mở mã QR cho khách"
                  icon={QrCode}
                  variant="secondary"
                  onPress={() => setQrModalVisible(true)}
                />
              </>
            )}
            <Button
              label="Về trang chủ"
              icon={Home}
              variant="ghost"
              size="md"
              onPress={() => router.replace('/garage-staff/home')}
            />
          </StickyActionBar>
        </>
      )}

      {/* Xem ảnh phóng to */}
      <Modal visible={!!viewPhoto} transparent animationType="fade" onRequestClose={() => setViewPhoto(null)}>
        <Pressable style={styles.lightbox} onPress={() => setViewPhoto(null)} accessibilityLabel="Đóng ảnh">
          <Pressable
            style={styles.lightboxClose}
            onPress={() => setViewPhoto(null)}
            accessibilityRole="button"
            accessibilityLabel="Đóng"
          >
            <X size={24} color={C.onFill} strokeWidth={2.6} />
          </Pressable>
          {!!viewPhoto && <Image source={{ uri: viewPhoto }} style={styles.lightboxImg} resizeMode="contain" />}
        </Pressable>
      </Modal>

      <PayOSQrModal
        visible={qrModalVisible}
        requestId={data?.id ?? null}
        orderCodeLabel={data?.code}
        fallbackAmount={grandTotal}
        onClose={() => setQrModalVisible(false)}
        onPaid={(updated) => setData(updated)}
      />

      <ConfirmCashModal
        visible={cashModalVisible}
        requestId={data?.id ?? null}
        orderCode={data?.code}
        amount={grandTotal}
        onClose={() => setCashModalVisible(false)}
        onConfirmed={(updated) => setData(updated)}
      />
    </View>
  );
}

// Ảnh phóng to: nền gần đen để ảnh nổi; đây là ngoại lệ duy nhất ngoài token (lớp phủ xem ảnh).
const LIGHTBOX_BG = 'rgba(0,0,0,0.92)';
const LIGHTBOX_BTN = 'rgba(255,255,255,0.16)';

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.ground },
  headerSafe: { backgroundColor: C.surface, borderBottomWidth: 1, borderBottomColor: C.border },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: S.sm, paddingVertical: S.xs, gap: S.xs },
  backBtn: {
    width: HIT.min,
    height: HIT.min,
    borderRadius: R.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitleWrap: { flex: 1, alignItems: 'center' },
  scroll: { flex: 1 },
  body: { padding: LAYOUT.gutter, gap: LAYOUT.sectionGap - S.sm, paddingBottom: S.xxl },
  skelGap: { marginTop: S.sm },
  block: { gap: S.md },
  card: {
    backgroundColor: C.surface,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: R.card,
    padding: LAYOUT.cardPad,
    gap: S.md,
  },
  symptom: { gap: 2 },
  address: {
    flexDirection: 'row',
    gap: S.sm,
    alignItems: 'flex-start',
    backgroundColor: C.sunken,
    borderRadius: R.field,
    padding: S.md,
  },
  flex: { flex: 1 },
  payRow: { marginTop: S.sm },
  photoRow: { gap: S.sm },
  photoThumb: { width: 88, height: 88, borderRadius: R.field, backgroundColor: C.sunken },
  lightbox: { flex: 1, backgroundColor: LIGHTBOX_BG, justifyContent: 'center', alignItems: 'center' },
  lightboxClose: {
    position: 'absolute',
    top: 48,
    right: S.lg,
    zIndex: 2,
    width: HIT.min,
    height: HIT.min,
    borderRadius: R.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: LIGHTBOX_BTN,
    ...E.e1,
  },
  lightboxImg: { width: '100%', height: '80%' },
});
