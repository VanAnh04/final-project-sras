import { useEffect, useState, useCallback } from 'react';
import { View, StyleSheet, StatusBar, Pressable, ActivityIndicator, ScrollView, RefreshControl } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter, useLocalSearchParams, useFocusEffect } from 'expo-router';
import { ChevronLeft, ChevronRight, CheckCircle2, AlertCircle, Clock, Receipt } from 'lucide-react-native';
import { rescueApi, RescueRequestDto } from '../../api/rescueApi';
import { formatVnd } from '../../utils/rescueFee';
import { C, HIT, LAYOUT, R, S } from '@/theme/tokens';
import {
  Button,
  EmptyState,
  ErrorState,
  FeeBreakdown,
  Notice,
  SegmentedControl,
  Skeleton,
  StaleBanner,
  StatusHero,
  StatusPill,
  Txt,
  type MoneyLine,
} from '@/components/rescue';

function formatDateTime(isoString?: string): string {
  if (!isoString) return '';
  try {
    const d = new Date(isoString);
    if (Number.isNaN(d.getTime())) return isoString;
    const day = String(d.getDate()).padStart(2, '0');
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const year = d.getFullYear();
    const hours = String(d.getHours()).padStart(2, '0');
    const minutes = String(d.getMinutes()).padStart(2, '0');
    return `${hours}:${minutes} · ${day}/${month}/${year}`;
  } catch {
    return isoString;
  }
}

export default function PaymentScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ id?: string; amount?: string; rejectQuote?: string }>();
  const initialRequestId = params.id ? parseInt(params.id, 10) : NaN;
  const isRejectQuote = params.rejectQuote === '1';

  // ID của hoá đơn đang được xem chi tiết (nếu null thì đang ở màn hình danh sách hoá đơn)
  const [viewingDetailId, setViewingDetailId] = useState<number | null>(
    Number.isFinite(initialRequestId) ? initialRequestId : null
  );

  const [allRequests, setAllRequests] = useState<RescueRequestDto[]>([]);
  const [data, setData] = useState<RescueRequestDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [activeTab, setActiveTab] = useState<'PENDING' | 'PAID'>('PENDING');

  // Trạng thái mạng (DS-STA-02/03): lỗi tải danh sách / poll hóa đơn đang chờ.
  const [loadError, setLoadError] = useState(false);
  const [pollError, setPollError] = useState(false);
  const [lastOkAt, setLastOkAt] = useState<Date | null>(null);

  // Cập nhật viewingDetailId khi params.id thay đổi từ bên ngoài
  useEffect(() => {
    if (params.id) {
      const pid = parseInt(params.id, 10);
      if (Number.isFinite(pid)) {
        setViewingDetailId(pid);
      }
    }
  }, [params.id]);

  // Nạp dữ liệu
  const loadData = useCallback(async (forceLoading = false) => {
    try {
      if (forceLoading || allRequests.length === 0) {
        setLoading(true);
      }
      const list = await rescueApi.mine();
      const safeList = Array.isArray(list) ? list : (list as any)?.data || [];
      setAllRequests(safeList);
      setLoadError(false);
      setLastOkAt(new Date());

      const pending = safeList.filter(
        (r: RescueRequestDto) => r.status === 'COMPLETED' || r.status === 'AWAITING_PAYMENT'
      );
      const paid = safeList.filter(
        (r: RescueRequestDto) => r.status === 'PAID' || r.status === 'RATED'
      );

      // Nếu không chỉ định xem chi tiết đơn nào, tự động chọn tab phù hợp
      if (viewingDetailId == null) {
        if (pending.length === 0 && paid.length > 0) {
          setActiveTab('PAID');
        }
      } else {
        // Nạp chi tiết đơn đang xem
        const current = safeList.find((r: RescueRequestDto) => r.id === viewingDetailId);
        if (current) {
          setData(current);
        } else {
          // Fallback gọi getOne
          try {
            const single = await rescueApi.getOne(viewingDetailId);
            setData(single);
          } catch (err) {
            console.warn('Lỗi lấy đơn đơn lẻ:', err);
          }
        }
      }
    } catch (e) {
      console.warn('Lỗi nạp danh sách cứu hộ / hoá đơn:', e);
      setLoadError(true);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [viewingDetailId, allRequests.length]);

  useFocusEffect(
    useCallback(() => {
      loadData(allRequests.length === 0);
    }, [loadData, allRequests.length])
  );

  // Đang xem hoá đơn chờ thanh toán -> tự cập nhật để chuyển sang "Đã thanh toán"
  // ngay khi nhân viên xác nhận tiền mặt hoặc payOS báo khách đã chuyển khoản.
  const waitingPayment = data?.status === 'COMPLETED' || data?.status === 'AWAITING_PAYMENT';
  useEffect(() => {
    if (viewingDetailId == null || !waitingPayment) return;
    const timer = setInterval(async () => {
      try {
        const fresh = await rescueApi.getOne(viewingDetailId);
        if (fresh) setData(fresh);
        setPollError(false);
        setLastOkAt(new Date());
      } catch {
        /* lỗi mạng -> thử lại ở lượt sau, báo "mất kết nối" trên màn */
        setPollError(true);
      }
    }, 3000);
    return () => clearInterval(timer);
  }, [viewingDetailId, waitingPayment]);

  const onRefresh = () => {
    setRefreshing(true);
    loadData();
  };

  const pendingList = allRequests.filter(
    (r) => r.status === 'COMPLETED' || r.status === 'AWAITING_PAYMENT'
  );
  const paidList = allRequests.filter((r) => r.status === 'PAID' || r.status === 'RATED');

  // Khi chọn một đơn trong danh sách để xem chi tiết
  const handleSelectInvoice = (item: RescueRequestDto) => {
    setData(item);
    setViewingDetailId(item.id);
  };

  // Quay lại màn hình trước hoặc quay về danh sách hoá đơn
  const handleBack = () => {
    if (viewingDetailId != null) {
      if (Number.isFinite(initialRequestId) && params.id) {
        // Vào từ màn hình theo dõi cứu hộ -> quay lại màn hình đó
        router.back();
      } else {
        // Vào từ danh sách tab Thanh toán -> quay lại danh sách
        setViewingDetailId(null);
        setData(null);
      }
    } else {
      router.back();
    }
  };

  // Tính toán phí
  const inspectionFee = data?.inspectionFee ?? (data?.rescueFee ?? 100000);
  const isDeclined = data?.quoteStatus === 'DECLINED' || isRejectQuote;
  const towingFee = isDeclined ? 0 : (data?.towingFee ?? 0);
  const isTow = !isDeclined && (data?.quoteType === 'TOW' || data?.isTowing || towingFee > 0);
  const repairItems = !isDeclined && data?.repairItems && data.repairItems.length > 0
    ? data.repairItems.filter((item) => item.status !== 'REJECTED')
    : [];
  const repairTotal = !isDeclined
    ? (data?.repairFee ?? repairItems.reduce((acc, item) => acc + (item.price ?? 0), 0))
    : 0;
  const hasPaidDeposit =
    Boolean(data?.depositRequired) &&
    (data?.depositStatus === 'PAID' || data?.depositStatus === 'TRANSFERRED_TO_GARAGE');
  const depositDeduction = hasPaidDeposit ? (data?.depositAmount || 50000) : 0;
  const grandTotal = isDeclined
    ? (data?.totalAmount ?? Math.max(0, inspectionFee - depositDeduction))
    : (data?.totalAmount ?? Math.max(0, inspectionFee + towingFee + repairTotal - depositDeduction));

  const isPaid = data?.status === 'PAID' || data?.status === 'RATED';
  const showTowLine = !isDeclined && (towingFee > 0 || isTow);
  const methodText = (r?: RescueRequestDto | null) =>
    r?.paymentMethod === 'BANK_TRANSFER'
      ? 'Chuyển khoản (QR)'
      : r?.quoteType === 'TOW' || r?.isTowing || (r?.towingFee ?? 0) > 0
      ? 'Tiền mặt tại gara'
      : 'Tiền mặt tại hiện trường';
  const listFee = (item: RescueRequestDto) =>
    item.totalAmount ?? (item.inspectionFee ?? item.rescueFee ?? 0) + (item.towingFee ?? 0) + (item.repairFee ?? 0);

  // Bảng tiền: không đánh số dòng (DS-CMP-15).
  const invoiceLines: MoneyLine[] = [
    { label: 'Phí di chuyển & kiểm tra', sub: 'Thợ đến hiện trường và kiểm tra xe', amount: inspectionFee },
    ...(showTowLine
      ? [{ label: 'Phí kéo xe về gara', sub: data?.towingReason ? `Lý do: ${data.towingReason}` : null, amount: towingFee }]
      : []),
    ...repairItems.map((item) => ({
      label: item.name,
      sub: item.quantity && item.quantity > 1 ? `Số lượng ${item.quantity}` : null,
      amount: item.amount || item.price || 0,
    })),
    ...(hasPaidDeposit ? [{ label: 'Trừ tiền cọc đã đặt', amount: depositDeduction, deduct: true }] : []),
  ];

  const backToList = () => {
    setViewingDetailId(null);
    setData(null);
  };

  return (
    <SafeAreaView style={styles.root} edges={['top']}>
      <StatusBar barStyle="dark-content" />

      <View style={styles.header}>
        <Pressable
          style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}
          onPress={handleBack}
          accessibilityRole="button"
          accessibilityLabel={viewingDetailId != null && !params.id ? 'Về danh sách hóa đơn' : 'Quay lại'}
        >
          <ChevronLeft size={24} color={C.ink} strokeWidth={2.2} />
        </Pressable>
        <Txt variant="heading" numberOfLines={1} style={styles.flex1} num>
          {viewingDetailId != null ? `Hóa đơn #${data?.code || viewingDetailId}` : 'Hóa đơn'}
        </Txt>
      </View>

      {loading ? (
        <View style={styles.listBody}>
          {[0, 1].map((i) => (
            <Skeleton key={i} height={132} radius={R.card} />
          ))}
        </View>
      ) : viewingDetailId != null && !data ? (
        /* Không tải được hóa đơn đang xem — không rơi về danh sách (DS-STA-02) */
        <View style={styles.center}>
          <ErrorState title="Không tải được hóa đơn" onRetry={() => loadData(true)}>
            {!params.id ? <Button label="Về danh sách hóa đơn" variant="ghost" onPress={backToList} /> : null}
          </ErrorState>
        </View>
      ) : viewingDetailId != null && data ? (
        /* ════════════════ CHI TIẾT HÓA ĐƠN ════════════════ */
        <ScrollView
          style={styles.container}
          contentContainerStyle={styles.body}
          showsVerticalScrollIndicator={false}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={[C.accent]} />}
        >
          {pollError && !isPaid ? <StaleBanner lastUpdatedAt={lastOkAt} /> : null}

          {/* Câu trả lời của màn: đã trả chưa, bao nhiêu */}
          <View style={styles.card}>
            {isPaid ? (
              <StatusHero
                tone="positive"
                icon={CheckCircle2}
                title="Đã thanh toán"
                figure={{ value: formatVnd(grandTotal) }}
                body={`${methodText(data)}${data.completedAt ? ` · ${formatDateTime(data.completedAt)}` : ''}`}
              />
            ) : (
              <StatusHero
                tone="warning"
                icon={Clock}
                // Số tiền đã nằm ở dòng tổng của bảng kê bên dưới → khối này chỉ nói trạng thái, không lặp số.
                title="Đang chờ thanh toán"
                body={
                  isTow
                    ? 'Trả cho nhân viên gara khi bạn đến nhận xe, bằng tiền mặt hoặc quét mã QR nhân viên đưa.'
                    : 'Trả trực tiếp cho thợ cứu hộ, bằng tiền mặt hoặc quét mã QR thợ đưa.'
                }
              >
                <View style={styles.waitingRow} accessibilityLiveRegion="polite">
                  <ActivityIndicator size="small" color={C.warning} />
                  <Txt variant="label" tone="warning" style={styles.flex1}>
                    Hóa đơn tự cập nhật khi thợ xác nhận đã nhận tiền
                  </Txt>
                </View>
              </StatusHero>
            )}
          </View>

          {isDeclined && (
            <Notice tone="negative" icon={AlertCircle} title="Bạn đã từ chối báo giá">
              Chỉ trả phí di chuyển & kiểm tra, không tính phí kéo xe hay sửa chữa.
            </Notice>
          )}

          {/* Bảng kê */}
          <View style={styles.card}>
            <Txt variant="heading" accessibilityRole="header">
              Chi tiết
            </Txt>
            <View>
              <View style={styles.metaRow}>
                <Txt variant="meta" tone="muted">
                  Mã đơn
                </Txt>
                <Txt variant="meta" num>
                  #{data.code || data.id}
                </Txt>
              </View>
              <View style={styles.metaRow}>
                <Txt variant="meta" tone="muted">
                  Loại xe
                </Txt>
                <Txt variant="meta">{data.vehicleType === 'CAR' ? 'Ô tô' : 'Xe máy'}</Txt>
              </View>
              {data.garage?.name ? (
                <View style={styles.metaRow}>
                  <Txt variant="meta" tone="muted">
                    Gara
                  </Txt>
                  <Txt variant="meta" style={styles.metaValue}>
                    {data.garage.name}
                  </Txt>
                </View>
              ) : null}
              {isTow && data.garage?.address ? (
                <View style={styles.metaRow}>
                  <Txt variant="meta" tone="muted">
                    Nhận xe tại
                  </Txt>
                  <Txt variant="meta" style={styles.metaValue}>
                    {data.garage.address}
                  </Txt>
                </View>
              ) : null}
            </View>
            <View style={styles.rule} />
            <FeeBreakdown
              lines={invoiceLines}
              total={{
                label: hasPaidDeposit ? 'Còn cần thanh toán' : isPaid ? 'Tổng đã thanh toán' : 'Tổng cần thanh toán',
                amount: grandTotal,
              }}
            />
          </View>

        </ScrollView>
      ) : (
        /* ════════════════ DANH SÁCH HÓA ĐƠN ════════════════ */
        <View style={styles.container}>
          <View style={styles.tabsWrap}>
            <SegmentedControl<'PENDING' | 'PAID'>
              value={activeTab}
              onChange={setActiveTab}
              options={[
                { key: 'PENDING', label: 'Chờ thanh toán', count: pendingList.length || undefined },
                { key: 'PAID', label: 'Đã thanh toán', count: paidList.length || undefined },
              ]}
            />
          </View>

          <ScrollView
            style={styles.container}
            contentContainerStyle={styles.listBody}
            showsVerticalScrollIndicator={false}
            refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={[C.accent]} />}
          >
            {loadError && allRequests.length === 0 ? (
              <ErrorState title="Không tải được hóa đơn" onRetry={() => loadData(true)} />
            ) : (
              <>
                {loadError ? <StaleBanner lastUpdatedAt={lastOkAt} onRetry={() => loadData(true)} /> : null}
                {activeTab === 'PENDING' ? (
                  pendingList.length === 0 ? (
                    <EmptyState
                      icon={CheckCircle2}
                      title="Không có khoản cần thanh toán"
                      body="Bạn không có đơn cứu hộ nào đang chờ thanh toán."
                    >
                      {paidList.length > 0 ? (
                        <Button
                          label={`Xem hóa đơn đã thanh toán (${paidList.length})`}
                          variant="secondary"
                          onPress={() => setActiveTab('PAID')}
                        />
                      ) : null}
                    </EmptyState>
                  ) : (
                    pendingList.map((item) => (
                      <Pressable
                        key={item.id}
                        style={({ pressed }) => [styles.card, pressed && styles.cardPressed]}
                        onPress={() => handleSelectInvoice(item)}
                        accessibilityRole="button"
                        accessibilityLabel={`Hóa đơn ${item.code || item.id}, cần trả ${formatVnd(listFee(item))}`}
                      >
                        <View style={styles.cardTop}>
                          <StatusPill tone="warning" label="Chờ thanh toán" />
                          <Txt variant="meta" tone="muted" num>
                            #{item.code || item.id}
                          </Txt>
                        </View>
                        <View>
                          <Txt variant="body" numberOfLines={2}>
                            {item.vehicleType === 'CAR' ? 'Ô tô' : 'Xe máy'} · {item.symptom || 'Cứu hộ giao thông'}
                          </Txt>
                          {item.garage?.name ? (
                            <Txt variant="meta" tone="muted">
                              Gara {item.garage.name}
                            </Txt>
                          ) : null}
                        </View>
                        <View style={styles.cardBottom}>
                          <View>
                            <Txt variant="meta" tone="muted">
                              Cần trả
                            </Txt>
                            <Txt variant="title" num>
                              {formatVnd(listFee(item))}
                            </Txt>
                          </View>
                          <View style={styles.linkRow}>
                            <Txt variant="label" tone="accent">
                              Xem hóa đơn
                            </Txt>
                            <ChevronRight size={18} color={C.accentInk} strokeWidth={2.2} />
                          </View>
                        </View>
                      </Pressable>
                    ))
                  )
                ) : paidList.length === 0 ? (
                  <EmptyState
                    icon={Receipt}
                    title="Chưa có hóa đơn đã thanh toán"
                    body="Các lần thanh toán cứu hộ của bạn sẽ hiện ở đây."
                  />
                ) : (
                  paidList.map((item) => (
                    <Pressable
                      key={item.id}
                      style={({ pressed }) => [styles.card, pressed && styles.cardPressed]}
                      onPress={() => handleSelectInvoice(item)}
                      accessibilityRole="button"
                      accessibilityLabel={`Hóa đơn ${item.code || item.id}, đã trả ${formatVnd(listFee(item))}`}
                    >
                      <View style={styles.cardTop}>
                        <StatusPill tone="positive" label="Đã thanh toán" />
                        <Txt variant="meta" tone="muted" num>
                          #{item.code || item.id}
                        </Txt>
                      </View>
                      <View>
                        <Txt variant="body" numberOfLines={2}>
                          {item.vehicleType === 'CAR' ? 'Ô tô' : 'Xe máy'} · {item.symptom || 'Cứu hộ giao thông'}
                        </Txt>
                        {item.garage?.name ? (
                          <Txt variant="meta" tone="muted">
                            Gara {item.garage.name}
                          </Txt>
                        ) : null}
                      </View>
                      <View style={styles.cardBottom}>
                        <View style={styles.flex1}>
                          <Txt variant="heading" num>
                            {formatVnd(listFee(item))}
                          </Txt>
                          <Txt variant="meta" tone="muted" num>
                            {item.paymentMethod !== 'BANK_TRANSFER' ? 'Tiền mặt' : 'Chuyển khoản (QR)'} ·{' '}
                            {formatDateTime(item.completedAt || item.createdAt)}
                          </Txt>
                        </View>
                        <ChevronRight size={20} color={C.muted} strokeWidth={2.2} />
                      </View>
                    </Pressable>
                  ))
                )}
              </>
            )}
          </ScrollView>
        </View>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.ground },
  container: { flex: 1 },
  flex1: { flex: 1 },
  pressed: { backgroundColor: C.sunken },
  center: { flex: 1, justifyContent: 'center', padding: LAYOUT.gutter },

  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.sm,
    paddingHorizontal: S.sm,
    paddingRight: LAYOUT.gutter,
    minHeight: 56,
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

  body: { padding: LAYOUT.gutter, paddingBottom: S.xxl, gap: S.lg },
  card: {
    backgroundColor: C.surface,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: R.card,
    padding: LAYOUT.cardPad,
    gap: S.md,
  },
  cardPressed: { backgroundColor: C.ground },
  waitingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.sm,
    backgroundColor: C.warningBg,
    borderRadius: R.field,
    paddingHorizontal: S.md,
    minHeight: 48,
    marginTop: S.xs,
  },
  metaRow: { flexDirection: 'row', justifyContent: 'space-between', gap: S.md, paddingVertical: S.xs },
  metaValue: { flex: 1, textAlign: 'right' },
  rule: { height: 1, backgroundColor: C.rule },

  tabsWrap: { paddingHorizontal: LAYOUT.gutter, paddingTop: S.md, paddingBottom: S.xs },
  listBody: { padding: LAYOUT.gutter, paddingBottom: S.xxl, gap: S.md },
  cardTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: S.sm },
  cardBottom: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    gap: S.md,
    paddingTop: S.md,
    borderTopWidth: 1,
    borderTopColor: C.rule,
  },
  linkRow: { flexDirection: 'row', alignItems: 'center', gap: 2, minHeight: HIT.min },
});
