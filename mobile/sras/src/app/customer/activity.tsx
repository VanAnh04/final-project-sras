import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, StyleSheet, StatusBar, ScrollView, FlatList, Pressable, RefreshControl, TextInput } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter, useFocusEffect, useLocalSearchParams } from 'expo-router';
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  ChevronRight,
  MapPin,
  MessageSquare,
  PhoneCall,
  Search,
  ShieldAlert,
  Star,
  X,
} from 'lucide-react-native';
import { rescueApi, RescueRequestDto, RescueStatus } from '../../api/rescueApi';
import { resolveFileUrl } from '../../api/axiosClient';
import { callManager } from '../../realtime/callManager';
import { canFreeCall } from '../../utils/call';
import { formatVnd } from '../../utils/rescueFee';
import { rescueStatusShort } from '../../utils/rescueStatus';
import { C, HIT, INPUT_TEXT, MAX_FONT_SCALE, R, S } from '@/theme/tokens';
import {
  Button,
  EmptyState,
  ErrorState,
  OptionChip,
  Skeleton,
  StaleBanner,
  StatusPill,
  Txt,
} from '@/components/rescue';
import { Avatar } from '../../components/chat/chatUi';

const VEHICLE_LABEL: Record<string, string> = { CAR: 'Ô tô', MOTORBIKE: 'Xe máy' };

// Trạng thái đang diễn ra (chưa thanh toán xong hoặc đang xử lý)
const ONGOING: RescueStatus[] = [
  'SEARCHING', 'PENDING_GARAGE', 'ACCEPTED', 'ASSIGNED', 'EN_ROUTE', 'ARRIVED',
  'DIAGNOSED', 'REPAIRING_ONSITE', 'TOWING', 'TOW_TO_GARAGE', 'AWAITING_PAYMENT', 'COMPLETED',
];

const PROGRESS_STEPS = ['Nhận đơn', 'Đang tới', 'Sửa chữa', 'Thanh toán'];

function formatDateTime(iso?: string) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const MM = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  return `${hh}:${mm} · ${dd}/${MM}/${yyyy}`;
}

/** Câu nói việc đang xảy ra với đơn đang chạy (thuật ngữ theo design-system §8). */
function getHeroStatusDesc(status: RescueStatus) {
  switch (status) {
    case 'SEARCHING':
    case 'PENDING_GARAGE':
      return 'Đang kết nối gara cứu hộ gần bạn nhất.';
    case 'ACCEPTED':
    case 'ASSIGNED':
      return 'Gara đã nhận đơn, thợ cứu hộ đang chuẩn bị xuất phát.';
    case 'EN_ROUTE':
      return 'Thợ cứu hộ đang tới chỗ bạn. Giữ điện thoại bên mình.';
    case 'ARRIVED':
      return 'Thợ cứu hộ đã có mặt tại chỗ bạn.';
    case 'DIAGNOSED':
      return 'Thợ đã kiểm tra xe. Xem và duyệt báo giá để bắt đầu sửa.';
    case 'REPAIRING_ONSITE':
      return 'Thợ đang sửa xe tại chỗ.';
    case 'TOWING':
    case 'TOW_TO_GARAGE':
      return 'Xe của bạn đang được kéo về gara.';
    case 'AWAITING_PAYMENT':
    case 'COMPLETED':
      return 'Đã sửa xong. Thanh toán trực tiếp cho thợ cứu hộ.';
    default:
      return 'Yêu cầu cứu hộ đang được xử lý.';
  }
}

function getProgressStep(status: RescueStatus): number {
  switch (status) {
    case 'SEARCHING':
    case 'PENDING_GARAGE':
      return 1;
    case 'ACCEPTED':
    case 'ASSIGNED':
      return 1;
    case 'EN_ROUTE':
    case 'ARRIVED':
      return 2;
    case 'DIAGNOSED':
    case 'REPAIRING_ONSITE':
    case 'TOWING':
    case 'TOW_TO_GARAGE':
      return 3;
    case 'AWAITING_PAYMENT':
    case 'COMPLETED':
    case 'PAID':
    case 'RATED':
      return 4;
    default:
      return 1;
  }
}

/** Tên gara của đơn; chưa có gara thì nói đúng tình trạng thay vì một tên chung chung. */
function garageTitle(req: RescueRequestDto) {
  if (req.garage?.name) return req.garage.name;
  if (req.status === 'SEARCHING' || req.status === 'PENDING_GARAGE') return 'Đang tìm gara';
  return 'Chưa có gara nhận';
}

/** Số tiền của đơn (tổng sau báo giá, chưa có thì phí cứu hộ). Không có dữ liệu → "—" (DS-STA-07). */
function amountText(req: RescueRequestDto) {
  const v = req.totalAmount && req.totalAmount > 0 ? req.totalAmount : req.rescueFee;
  return v == null ? '—' : formatVnd(v);
}

type FilterStatusType = 'ALL' | 'ONGOING' | 'DONE' | 'CANCELLED';
type FilterVehicleType = 'ALL' | 'MOTORBIKE' | 'CAR';

interface HistoryCardItemProps {
  req: RescueRequestDto;
  onOpenDetail: (req: RescueRequestDto) => void;
  onOpenChat: (req: RescueRequestDto) => void;
}

/** Thẻ một đơn trong lịch sử: gara + trạng thái → sự cố → xe · giờ · mã → địa điểm → số tiền + nhắn tin. */
const HistoryCardItem = React.memo(({ req, onOpenDetail, onOpenChat }: HistoryCardItemProps) => {
  const status = rescueStatusShort(req.status);
  const address = req.pickupAddress || req.locationNote;
  const meta = [VEHICLE_LABEL[req.vehicleType] || req.vehicleType, formatDateTime(req.createdAt), `#${req.code}`]
    .filter(Boolean)
    .join(' · ');

  return (
    <Pressable
      style={({ pressed }) => [styles.card, pressed && styles.cardPressed]}
      onPress={() => onOpenDetail(req)}
      accessibilityRole="button"
      accessibilityLabel={`Đơn ${req.code}, ${garageTitle(req)}, ${status?.label ?? req.status}. Xem chi tiết`}
    >
      <View style={styles.cardTop}>
        <Txt variant="heading" numberOfLines={1} style={styles.flex1}>
          {garageTitle(req)}
        </Txt>
        {status ? <StatusPill tone={status.tone} label={status.label} /> : null}
      </View>

      <Txt variant="body" numberOfLines={2}>
        {req.symptom || 'Cứu hộ khẩn cấp'}
      </Txt>
      <Txt variant="meta" tone="faint" num numberOfLines={1}>
        {meta}
      </Txt>
      {!!address && (
        <View style={styles.addressRow}>
          <MapPin size={16} color={C.iconFaint} strokeWidth={2} />
          <Txt variant="meta" tone="muted" numberOfLines={1} style={styles.flex1}>
            {address}
          </Txt>
        </View>
      )}

      <View style={styles.cardFoot}>
        <View style={styles.flex1}>
          <Txt variant="meta" tone="muted">
            Tổng tiền
          </Txt>
          <Txt variant="heading" num>
            {amountText(req)}
          </Txt>
        </View>
        {/* Chưa có gara thì chưa có ai để nhắn → ẩn nút */}
        {!!req.garage && (
          <Pressable
            onPress={() => onOpenChat(req)}
            hitSlop={4}
            accessibilityRole="button"
            accessibilityLabel={`Nhắn tin về đơn ${req.code}`}
            style={({ pressed }) => [styles.chatBtn, pressed && styles.cardPressed]}
          >
            <MessageSquare size={18} color={C.ink} strokeWidth={2} />
            <Txt variant="label" maxFontSizeMultiplier={MAX_FONT_SCALE}>
              Nhắn tin
            </Txt>
          </Pressable>
        )}
        <ChevronRight size={22} color={C.iconFaint} strokeWidth={2} />
      </View>
    </Pressable>
  );
});
HistoryCardItem.displayName = 'HistoryCardItem';

export default function ActivityScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ filter?: string; tab?: string; subTab?: string; ts?: string }>();
  const [items, setItems] = useState<RescueRequestDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hasLoadedRef = useRef(false);

  // Bộ lọc
  const [statusFilter, setStatusFilter] = useState<FilterStatusType>('ALL');
  const [vehicleFilter, setVehicleFilter] = useState<FilterVehicleType>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [isSearchOpen, setIsSearchOpen] = useState(false);

  useEffect(() => {
    if (params.filter === 'DONE' || params.subTab === 'COMPLETED') {
      setStatusFilter('DONE');
    } else if (params.filter === 'CANCELLED' || params.subTab === 'CANCELLED') {
      setStatusFilter('CANCELLED');
    } else if (params.filter === 'ONGOING' || params.tab === 'ACTIVE') {
      setStatusFilter('ONGOING');
    } else if (params.filter === 'ALL' || params.tab === 'HISTORY') {
      setStatusFilter('ALL');
    }
  }, [params.filter, params.tab, params.subTab, params.ts]);

  const handleBack = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/customer' as any);
    }
  }, [router]);

  const load = useCallback(async (isInitial = false) => {
    try {
      if (isInitial && !hasLoadedRef.current) {
        setLoading(true);
      }
      setError(null);
      const list = await rescueApi.mine();
      hasLoadedRef.current = true;
      setItems(list || []);
    } catch (err: any) {
      console.warn('Lỗi tải hoạt động cứu hộ:', err);
      setError(err?.message || 'Không thể tải dữ liệu cứu hộ');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      load(!hasLoadedRef.current);
    }, [load])
  );

  const handleRefresh = useCallback(() => {
    setRefreshing(true);
    load(false);
  }, [load]);

  const openDetail = useCallback((req: RescueRequestDto) => {
    router.push({ pathname: '/customer/rescue-tracking', params: { id: String(req.id), from: '/customer/activity' } } as any);
  }, [router]);

  const openChat = useCallback((req: RescueRequestDto) => {
    const isStaff = !!req.staff;
    const peer = isStaff ? 'STAFF' : 'GARAGE';
    const peerName = isStaff
      ? (req.staff?.name || 'Nhân viên cứu hộ')
      : (req.garage?.name || 'Gara cứu hộ');
    const peerPhone = isStaff
      ? (req.staff?.phone || req.garage?.phone || '')
      : (req.garage?.phone || '');
    const peerRole = isStaff ? 'Nhân viên cứu hộ' : 'Gara cứu hộ';

    router.push({
      pathname: '/chat',
      params: {
        requestId: String(req.id),
        peer,
        peerName,
        peerPhone,
        peerRole,
      },
    } as any);
  }, [router]);

  const handleFreeCall = (req: RescueRequestDto) => {
    if (!canFreeCall(req.status)) return;
    const isStaff = !!req.staff;
    const peer: 'GARAGE' | 'STAFF' = isStaff ? 'STAFF' : 'GARAGE';
    const peerName = isStaff
      ? (req.staff?.name || 'Nhân viên cứu hộ')
      : (req.garage?.name || 'Gara cứu hộ');
    callManager.startCall({ rescueRequestId: req.id, peer, peerName });
  };

  // Đơn đang diễn ra & đơn lịch sử
  const ongoingOrders = useMemo(() => items.filter((r) => ONGOING.includes(r.status)), [items]);
  const heroOrder = ongoingOrders.length > 0 ? ongoingOrders[0] : null;

  // Thống kê số lượng cho filter badge
  const doneCount = useMemo(() => items.filter((r) => r.status === 'PAID' || r.status === 'RATED').length, [items]);
  const cancelledCount = useMemo(
    () => items.filter((r) => r.status === 'CANCELLED' || r.status === 'DECLINED' || r.status === 'NO_GARAGE_FOUND').length,
    [items]
  );

  // Lọc danh sách lịch sử bên dưới
  const filteredList = useMemo(() => {
    let result = items;

    // Nếu đang có heroOrder và đang ở tab "Tất cả", không lặp lại heroOrder ở danh sách dưới
    if (heroOrder && statusFilter === 'ALL' && !searchQuery.trim()) {
      result = result.filter((r) => r.id !== heroOrder.id);
    }

    // 1. Lọc theo trạng thái
    if (statusFilter === 'ONGOING') {
      result = result.filter((r) => ONGOING.includes(r.status));
    } else if (statusFilter === 'DONE') {
      result = result.filter((r) => r.status === 'PAID' || r.status === 'RATED');
    } else if (statusFilter === 'CANCELLED') {
      result = result.filter((r) => r.status === 'CANCELLED' || r.status === 'DECLINED' || r.status === 'NO_GARAGE_FOUND');
    }

    // 2. Lọc theo phương tiện
    if (vehicleFilter === 'MOTORBIKE') {
      result = result.filter((r) => r.vehicleType === 'MOTORBIKE');
    } else if (vehicleFilter === 'CAR') {
      result = result.filter((r) => r.vehicleType === 'CAR');
    }

    // 3. Tìm kiếm theo từ khoá
    const q = searchQuery.trim().toLowerCase();
    if (q) {
      result = result.filter((r) => {
        const code = (r.code || '').toLowerCase();
        const symptom = (r.symptom || '').toLowerCase();
        const garageName = (r.garage?.name || '').toLowerCase();
        const address = (r.pickupAddress || r.locationNote || '').toLowerCase();
        return code.includes(q) || symptom.includes(q) || garageName.includes(q) || address.includes(q);
      });
    }

    return result;
  }, [items, heroOrder, statusFilter, vehicleFilter, searchQuery]);

  const renderHistoryItem = useCallback(
    ({ item }: { item: RescueRequestDto }) => (
      <HistoryCardItem req={item} onOpenDetail={openDetail} onOpenChat={openChat} />
    ),
    [openDetail, openChat]
  );

  const filtersActive = statusFilter !== 'ALL' || vehicleFilter !== 'ALL' || !!searchQuery;
  const resetFilters = () => {
    setStatusFilter('ALL');
    setVehicleFilter('ALL');
    setSearchQuery('');
  };

  const listTitle =
    statusFilter === 'ONGOING'
      ? 'Đang diễn ra'
      : statusFilter === 'DONE'
        ? 'Đã hoàn tất'
        : statusFilter === 'CANCELLED'
          ? 'Đã hủy'
          : heroOrder
            ? 'Các đơn khác'
            : 'Tất cả đơn';

  const heroStep = heroOrder ? getProgressStep(heroOrder.status) : 0;
  const heroStatus = heroOrder ? rescueStatusShort(heroOrder.status) : null;
  const heroPartnerName = heroOrder ? heroOrder.staff?.name || heroOrder.garage?.name : undefined;

  const listHeader = (
    <>
      {error && items.length > 0 ? <StaleBanner lastUpdatedAt={null} onRetry={handleRefresh} style={styles.stale} /> : null}

      {/* 1. Đơn đang chạy — câu hỏi đầu tiên của màn: "đơn của tôi đang tới đâu?" */}
      {heroOrder ? (
        <View style={styles.section}>
          <Txt variant="heading" accessibilityRole="header">
            Đang diễn ra
          </Txt>
          <View style={[styles.card, styles.heroCard]}>
            <View style={styles.cardTop}>
              {heroStatus ? <StatusPill tone={heroStatus.tone} label={heroStatus.label} /> : null}
              <Txt variant="meta" tone="faint" num numberOfLines={1} style={styles.heroCode}>
                #{heroOrder.code}
              </Txt>
            </View>

            <Txt variant="heading" numberOfLines={2}>
              {VEHICLE_LABEL[heroOrder.vehicleType] || heroOrder.vehicleType}
              {heroOrder.symptom ? ` · ${heroOrder.symptom}` : ''}
            </Txt>
            <Txt variant="body" tone="muted" accessibilityLiveRegion="polite">
              {getHeroStatusDesc(heroOrder.status)}
            </Txt>

            {/* Tiến trình 4 bước: thanh liền nhau, bước hiện tại chữ đậm */}
            <View
              style={styles.progress}
              accessibilityLabel={`Bước ${heroStep} trên ${PROGRESS_STEPS.length}: ${PROGRESS_STEPS[heroStep - 1]}`}
            >
              {PROGRESS_STEPS.map((label, idx) => {
                const done = heroStep >= idx + 1;
                const current = heroStep === idx + 1;
                return (
                  <View key={label} style={styles.progressItem}>
                    <View style={[styles.progressBar, done && styles.progressBarDone]} />
                    <Txt
                      variant="meta"
                      numberOfLines={1}
                      maxFontSizeMultiplier={MAX_FONT_SCALE}
                      style={{ color: current ? C.ink : done ? C.muted : C.faint, fontWeight: current ? '600' : '400' }}
                    >
                      {label}
                    </Txt>
                  </View>
                );
              })}
            </View>

            {!!heroPartnerName && (
              <View style={styles.partnerRow}>
                <Avatar
                  name={heroPartnerName}
                  uri={resolveFileUrl(heroOrder.staff?.avatarUrl || heroOrder.garage?.avatarUrl)}
                  seed={heroOrder.staff?.id ?? heroOrder.garage?.id ?? heroPartnerName}
                  size={44}
                />
                <View style={styles.flex1}>
                  <Txt variant="meta" tone="muted">
                    {heroOrder.staff ? 'Thợ cứu hộ' : 'Gara tiếp nhận'}
                  </Txt>
                  <Txt variant="body" numberOfLines={1} style={styles.semibold}>
                    {heroPartnerName}
                  </Txt>
                  {(heroOrder.staff && heroOrder.garage?.name) || heroOrder.garage?.avgRating ? (
                    <View style={styles.ratingRow}>
                      {heroOrder.staff && heroOrder.garage?.name ? (
                        <Txt variant="meta" tone="muted" numberOfLines={1} style={styles.flexShrink}>
                          {heroOrder.garage.name}
                        </Txt>
                      ) : null}
                      {heroOrder.garage?.avgRating ? (
                        <>
                          <Star size={14} color={C.star} fill={C.star} strokeWidth={2} />
                          <Txt variant="meta" num>
                            {heroOrder.garage.avgRating.toFixed(1)}
                          </Txt>
                        </>
                      ) : null}
                    </View>
                  ) : null}
                </View>
              </View>
            )}

            {(heroOrder.staff || heroOrder.garage) && (
              <View style={styles.heroActions}>
                <Button
                  label="Nhắn tin"
                  icon={MessageSquare}
                  variant="secondary"
                  size="md"
                  fullWidth={false}
                  style={styles.flex1}
                  onPress={() => openChat(heroOrder)}
                />
                {canFreeCall(heroOrder.status) && (
                  <Button
                    label="Gọi miễn phí"
                    icon={PhoneCall}
                    variant="secondary"
                    size="md"
                    fullWidth={false}
                    style={styles.flex1}
                    onPress={() => handleFreeCall(heroOrder)}
                  />
                )}
              </View>
            )}

            <Button label="Theo dõi trên bản đồ" iconRight={ArrowRight} onPress={() => openDetail(heroOrder)} />
          </View>
        </View>
      ) : (
        /* Không có đơn đang chạy: lối tắt gọi cứu hộ, nhỏ, không lấn danh sách */
        <Pressable
          style={({ pressed }) => [styles.card, styles.rescueEntry, pressed && styles.cardPressed]}
          onPress={() => router.push('/customer' as any)}
          accessibilityRole="button"
          accessibilityLabel="Gọi cứu hộ"
        >
          <ShieldAlert size={22} color={C.accent} strokeWidth={2.2} />
          <View style={styles.flex1}>
            <Txt variant="label">Xe gặp sự cố trên đường?</Txt>
            <Txt variant="meta" tone="muted">
              Gửi yêu cầu, gara gần nhất sẽ nhận và cử thợ tới.
            </Txt>
          </View>
          <Txt variant="label" tone="accent" maxFontSizeMultiplier={MAX_FONT_SCALE}>
            Gọi cứu hộ
          </Txt>
          <ChevronRight size={18} color={C.accentInk} strokeWidth={2.2} />
        </Pressable>
      )}

      {/* 2. Bộ lọc: một hàng cuộn ngang — trạng thái, rồi loại xe (chạm lần nữa để bỏ) */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.filterRow}
        style={styles.filterScroll}
        keyboardShouldPersistTaps="handled"
      >
        <OptionChip label={`Tất cả · ${items.length}`} selected={statusFilter === 'ALL'} onPress={() => setStatusFilter('ALL')} />
        <OptionChip
          label={`Đang diễn ra · ${ongoingOrders.length}`}
          selected={statusFilter === 'ONGOING'}
          onPress={() => setStatusFilter('ONGOING')}
        />
        <OptionChip label={`Hoàn tất · ${doneCount}`} selected={statusFilter === 'DONE'} onPress={() => setStatusFilter('DONE')} />
        <OptionChip
          label={`Đã hủy · ${cancelledCount}`}
          selected={statusFilter === 'CANCELLED'}
          onPress={() => setStatusFilter('CANCELLED')}
        />
        <View style={styles.filterDivider} />
        <OptionChip
          label="Xe máy"
          selected={vehicleFilter === 'MOTORBIKE'}
          onPress={() => setVehicleFilter(vehicleFilter === 'MOTORBIKE' ? 'ALL' : 'MOTORBIKE')}
        />
        <OptionChip
          label="Ô tô"
          selected={vehicleFilter === 'CAR'}
          onPress={() => setVehicleFilter(vehicleFilter === 'CAR' ? 'ALL' : 'CAR')}
        />
      </ScrollView>

      {/* 3. Tiêu đề danh sách + số đơn đang thấy */}
      <View style={styles.listHead}>
        <Txt variant="heading" accessibilityRole="header">
          {listTitle}
        </Txt>
        <Txt variant="meta" tone="muted" num>
          {filteredList.length} đơn
        </Txt>
      </View>
    </>
  );

  const listEmpty = filtersActive ? (
    <EmptyState icon={Search} title="Không có đơn phù hợp" body="Thử đổi bộ lọc hoặc từ khóa tìm kiếm.">
      <Button label="Bỏ lọc" variant="secondary" size="md" onPress={resetFilters} />
    </EmptyState>
  ) : (
    <EmptyState icon={Activity} title="Không có đơn nào khác" body="Đơn cứu hộ đã xong hoặc đã hủy sẽ hiện ở đây." />
  );

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <StatusBar barStyle="dark-content" />

      {/* Đầu màn: tên màn + tìm kiếm */}
      <View style={styles.header}>
        <View style={styles.headerRow}>
          <Pressable
            style={({ pressed }) => [styles.iconBtn, pressed && styles.cardPressed]}
            onPress={handleBack}
            accessibilityRole="button"
            accessibilityLabel="Quay lại"
          >
            <ArrowLeft size={24} color={C.ink} strokeWidth={2.2} />
          </Pressable>
          <Txt variant="title" accessibilityRole="header" style={styles.flex1}>
            Hoạt động
          </Txt>
          <Pressable
            style={({ pressed }) => [styles.iconBtn, (pressed || isSearchOpen) && styles.cardPressed]}
            onPress={() => {
              setIsSearchOpen((prev) => !prev);
              if (isSearchOpen) setSearchQuery('');
            }}
            accessibilityRole="button"
            accessibilityLabel={isSearchOpen ? 'Đóng tìm kiếm' : 'Tìm đơn'}
            accessibilityState={{ expanded: isSearchOpen }}
          >
            {isSearchOpen ? <X size={22} color={C.ink} strokeWidth={2.2} /> : <Search size={22} color={C.ink} strokeWidth={2.2} />}
          </Pressable>
        </View>

        {isSearchOpen && (
          <View style={styles.searchField}>
            <Search size={18} color={C.muted} strokeWidth={2.2} />
            <TextInput
              style={styles.searchInput}
              placeholder="Mã đơn, tên gara, sự cố, địa chỉ"
              placeholderTextColor={C.faint}
              value={searchQuery}
              onChangeText={setSearchQuery}
              autoFocus
              returnKeyType="search"
              accessibilityLabel="Tìm đơn cứu hộ"
            />
            {!!searchQuery && (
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
        )}
      </View>

      {loading ? (
        <View style={styles.scroll} accessibilityLabel="Đang tải hoạt động">
          {[0, 1].map((i) => (
            <View key={i} style={[styles.card, styles.skeletonCard]}>
              <Skeleton width="60%" height={20} />
              <Skeleton width="90%" height={16} />
              <Skeleton width="50%" height={14} />
              <Skeleton width="35%" height={22} style={{ marginTop: S.sm }} />
            </View>
          ))}
        </View>
      ) : error && items.length === 0 ? (
        <View style={styles.centerFill}>
          <ErrorState
            title="Không tải được hoạt động"
            onRetry={() => {
              setLoading(true);
              load();
            }}
          />
        </View>
      ) : items.length === 0 ? (
        /* Tài khoản chưa từng có đơn nào */
        <View style={styles.centerFill}>
          <EmptyState
            icon={Activity}
            title="Chưa có hoạt động nào"
            body="Khi bạn gửi yêu cầu cứu hộ, tiến trình và lịch sử xử lý sẽ hiện ở đây."
          >
            <Button label="Gọi cứu hộ" icon={ShieldAlert} onPress={() => router.push('/customer' as any)} />
          </EmptyState>
        </View>
      ) : (
        <FlatList
          data={filteredList}
          keyExtractor={(item) => String(item.id)}
          renderItem={renderHistoryItem}
          ListHeaderComponent={listHeader}
          ListEmptyComponent={listEmpty}
          ItemSeparatorComponent={ListGap}
          contentContainerStyle={styles.scroll}
          showsVerticalScrollIndicator={false}
          initialNumToRender={8}
          maxToRenderPerBatch={8}
          windowSize={5}
          removeClippedSubviews={true}
          keyboardShouldPersistTaps="handled"
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={handleRefresh} tintColor={C.accent} />}
        />
      )}
    </SafeAreaView>
  );
}

function ListGap() {
  return <View style={{ height: S.md }} />;
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: C.ground },
  flex1: { flex: 1, minWidth: 0 },
  flexShrink: { flexShrink: 1 },
  semibold: { fontWeight: '600' },
  centerFill: { flex: 1, justifyContent: 'center', paddingHorizontal: S.lg },

  // ── Đầu màn ──
  header: {
    backgroundColor: C.surface,
    paddingHorizontal: S.sm,
    paddingBottom: S.sm,
    borderBottomWidth: 1,
    borderBottomColor: C.border,
    gap: S.sm,
  },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: S.xs, minHeight: 52 },
  iconBtn: {
    width: HIT.min,
    height: HIT.min,
    borderRadius: R.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  searchField: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.sm,
    marginHorizontal: S.sm,
    backgroundColor: C.sunken,
    borderRadius: R.field,
    paddingLeft: S.md,
    paddingRight: S.xs,
    minHeight: HIT.min,
  },
  searchInput: { ...INPUT_TEXT, flex: 1, paddingVertical: S.sm },
  clearBtn: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },

  // ── Danh sách ──
  scroll: { padding: S.lg, paddingBottom: S.xxl },
  stale: { marginBottom: S.lg },
  section: { gap: S.sm, marginBottom: S.xl },
  filterScroll: { marginHorizontal: -S.lg },
  filterRow: { paddingHorizontal: S.lg, gap: S.sm, alignItems: 'center' },
  filterDivider: { width: 1, height: 24, backgroundColor: C.borderStrong, marginHorizontal: S.xs },
  listHead: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    marginTop: S.xl,
    marginBottom: S.md,
  },

  // ── Thẻ đơn ──
  card: {
    backgroundColor: C.surface,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: R.card,
    padding: S.lg,
    gap: S.xs + 2,
  },
  cardPressed: { backgroundColor: C.sunken },
  cardTop: { flexDirection: 'row', alignItems: 'center', gap: S.sm, marginBottom: 2 },
  addressRow: { flexDirection: 'row', alignItems: 'center', gap: S.xs + 2 },
  cardFoot: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.sm,
    marginTop: S.sm,
    paddingTop: S.md,
    borderTopWidth: 1,
    borderTopColor: C.rule,
  },
  chatBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.xs + 2,
    minHeight: 40,
    paddingHorizontal: S.md + 2,
    borderRadius: R.pill,
    borderWidth: 1.5,
    borderColor: C.borderStrong,
  },
  skeletonCard: { gap: S.sm, marginBottom: S.md },

  // ── Đơn đang chạy ──
  heroCard: { gap: S.sm, borderColor: C.accentBorder },
  heroCode: { flex: 1, textAlign: 'right' },
  progress: { flexDirection: 'row', gap: S.xs, marginTop: S.xs },
  progressItem: { flex: 1, gap: S.xs + 2 },
  progressBar: { height: 4, borderRadius: R.pill, backgroundColor: C.border },
  progressBarDone: { backgroundColor: C.accent },
  partnerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.md,
    marginTop: S.xs,
    paddingTop: S.md,
    borderTopWidth: 1,
    borderTopColor: C.rule,
  },
  ratingRow: { flexDirection: 'row', alignItems: 'center', gap: S.xs },
  heroActions: { flexDirection: 'row', gap: S.sm, marginTop: S.xs },
  rescueEntry: { flexDirection: 'row', alignItems: 'center', gap: S.md, marginBottom: S.xl },
});
