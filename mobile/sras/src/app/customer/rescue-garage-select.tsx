import { useEffect, useState, useMemo } from 'react';
import {
  View,
  Pressable,
  StyleSheet,
  StatusBar,
  ScrollView,
  ActivityIndicator,
  Alert,
  RefreshControl,
  Modal,
  TextInput,
  KeyboardAvoidingView,
  Platform,
  Image,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { ChevronDown, MapPin, Star, Siren, SlidersHorizontal, X, SearchX } from 'lucide-react-native';
import { garageApi, NearbyGarageDto } from '../../api/garageApi';
import { rescueApi, VehicleType, CheckDepositStatusDto } from '../../api/rescueApi';
import { resolveGarageCover } from '../../utils/garageMedia';
import { formatVnd } from '../../utils/rescueFee';
import CustomAlert, { AlertType } from '../../components/ui/CustomAlert';
import { useAuth } from '../../contexts/AuthContext';
import { PhoneVerificationModal } from '../../components/PhoneVerificationModal';
import { C, E, HIT, INPUT_TEXT, LAYOUT, NUM, R, S } from '@/theme/tokens';
import {
  Button,
  DepositNotice,
  EmptyState,
  ErrorState,
  OptionChip,
  Radio,
  SelectableCard,
  Skeleton,
  StaleBanner,
  StatusPill,
  StepHeader,
  Txt,
} from '@/components/rescue';

const RADIUS_PRESETS = [
  { km: 5, label: '5 km', desc: 'Rất gần' },
  { km: 10, label: '10 km', desc: 'Gần, khoảng 15–20 phút' },
  { km: 15, label: '15 km', desc: 'Phổ biến trong thành phố' },
  { km: 20, label: '20 km', desc: 'Mặc định' },
  { km: 30, label: '30 km', desc: 'Mở rộng ra ngoại thành' },
  { km: 50, label: '50 km', desc: 'Xa nhất có thể' },
];

type SortOption = 'RECOMMENDED' | 'NEAREST' | 'TOP_RATED' | 'BEST_PRICE';

export default function RescueGarageSelectScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{
    lat?: string;
    lng?: string;
    address?: string;
    vehicleType?: string;
    symptom?: string;
    issueType?: string;
    contactPhone?: string;
    paymentMethod?: string;
    customerVehicleId?: string;
    photoUrls?: string;
  }>();

  const lat = params.lat ? parseFloat(params.lat) : NaN;
  const lng = params.lng ? parseFloat(params.lng) : NaN;
  const vehicleType = (params.vehicleType as VehicleType) || 'MOTORBIKE';

  const [garages, setGarages] = useState<NearbyGarageDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  // Lỗi tải danh sách: tách khỏi trạng thái "không có gara" (DS-STA-02).
  const [loadError, setLoadError] = useState(false);
  const [lastLoadedAt, setLastLoadedAt] = useState<Date | null>(null);
  const insets = useSafeAreaInsets();
  const [depositCheck, setDepositCheck] = useState<CheckDepositStatusDto | null>(null);
  const { user } = useAuth();
  const [showPhoneVerifyModal, setShowPhoneVerifyModal] = useState(false);
  const [pendingAction, setPendingAction] = useState<(() => void) | null>(null);
  const [confirmModal, setConfirmModal] = useState<{
    visible: boolean;
    type: AlertType;
    title: string;
    message: string;
    confirmText?: string;
    cancelText?: string;
    onConfirm?: () => void;
  }>({
    visible: false,
    type: 'info',
    title: '',
    message: '',
  });
  const closeConfirmModal = () => setConfirmModal((prev) => ({ ...prev, visible: false }));

  useEffect(() => {
    rescueApi
      .checkDepositRequirement()
      .then((res) => setDepositCheck(res))
      .catch(() => {});
  }, []);

  // Bộ lọc sắp xếp
  const [sortBy, setSortBy] = useState<SortOption>('RECOMMENDED');

  // Bán kính lọc
  const [selectedRadius, setSelectedRadius] = useState<number>(20);
  const [filterModalVisible, setFilterModalVisible] = useState(false);
  const [tempRadius, setTempRadius] = useState<number>(20);
  const [customRadiusInput, setCustomRadiusInput] = useState<string>('');

  const parsedPhotoUrls = useMemo<string[]>(() => {
    if (!params.photoUrls) return [];
    try {
      return JSON.parse(params.photoUrls);
    } catch {
      return [];
    }
  }, [params.photoUrls]);

  const loadGarages = async (radius = selectedRadius) => {
    if (Number.isNaN(lat) || Number.isNaN(lng)) {
      setLoading(false);
      return;
    }
    try {
      setLoading(true);
      const data = await garageApi.listNearby(lat, lng, vehicleType, radius);
      const sorted = [...data].sort((a, b) => {
        const scoreA = a.score ?? 0;
        const scoreB = b.score ?? 0;
        if (scoreB !== scoreA) return scoreB - scoreA;
        return (a.distanceKm ?? 999) - (b.distanceKm ?? 999);
      });
      setGarages(sorted);
      setLoadError(false);
      setLastLoadedAt(new Date());
    } catch (e: any) {
      console.warn('[rescue-garage-select] fetch error', e?.message);
      setLoadError(true);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    loadGarages(selectedRadius);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedRadius]);

  // Sắp xếp danh sách theo tiêu chí
  const sortedGarages = useMemo(() => {
    const list = [...garages];
    switch (sortBy) {
      case 'NEAREST':
        return list.sort((a, b) => a.distanceKm - b.distanceKm);
      case 'TOP_RATED':
        return list.sort((a, b) => (b.avgRating || 0) - (a.avgRating || 0));
      case 'BEST_PRICE':
        return list.sort((a, b) => (a.estimatedRescueFee || 0) - (b.estimatedRescueFee || 0));
      case 'RECOMMENDED':
      default:
        // Đề xuất: sắp xếp theo Điểm số hệ thống (WSM Dispatch Score [0-100]) cao nhất lên đầu
        return list.sort((a, b) => {
          if (a.score != null && b.score != null) {
            const diff = b.score - a.score;
            if (Math.abs(diff) > 0.01) return diff;
          }
          if (a.available !== b.available) return a.available ? -1 : 1;
          return a.distanceKm - b.distanceKm;
        });
    }
  }, [garages, sortBy]);

  const openFilterModal = () => {
    setTempRadius(selectedRadius);
    const isPreset = RADIUS_PRESETS.some((p) => p.km === selectedRadius);
    setCustomRadiusInput(isPreset ? '' : String(selectedRadius));
    setFilterModalVisible(true);
  };

  const applyFilter = () => {
    let finalKm = tempRadius;
    if (customRadiusInput.trim()) {
      const parsed = parseInt(customRadiusInput.trim(), 10);
      if (!Number.isNaN(parsed) && parsed > 0) {
        finalKm = Math.min(50, Math.max(1, parsed));
      }
    }
    setSelectedRadius(finalKm);
    setFilterModalVisible(false);
  };

  // Mở màn hình xem chi tiết Profile Gara
  const handleOpenGarageDetail = (garage: NearbyGarageDto) => {
    router.push({
      pathname: '/customer/garage-detail',
      params: {
        garageId: String(garage.id),
        lat: !Number.isNaN(lat) ? String(lat) : '',
        lng: !Number.isNaN(lng) ? String(lng) : '',
        address: params.address || '',
        vehicleType,
        symptom: params.symptom || '',
        issueType: params.issueType || '',
        contactPhone: params.contactPhone || '',
        paymentMethod: params.paymentMethod || 'CASH',
        customerVehicleId: params.customerVehicleId || '',
        photoUrls: params.photoUrls || '',
        garagePhone: (garage.phone || '').trim(),
        garageName: garage.name || '',
        garageAddress: garage.address || '',
        distanceKm: garage.distanceKm != null ? String(garage.distanceKm) : '',
        estimatedRescueFee: garage.estimatedRescueFee != null ? String(garage.estimatedRescueFee) : '',
        estimatedEtaMin: garage.estimatedEtaMin != null ? String(garage.estimatedEtaMin) : '',
        avgRating: garage.avgRating != null ? String(garage.avgRating) : '',
        ratingCount: garage.ratingCount != null ? String(garage.ratingCount) : '',
        coverImageUrl: garage.coverImageUrl || '',
        availabilityStatus: garage.availabilityStatus || 'READY',
        available: garage.available ? '1' : '0',
        activeRescueVehicleCount: garage.activeRescueVehicleCount != null ? String(garage.activeRescueVehicleCount) : '',
        totalOrders: garage.totalOrders != null ? String(garage.totalOrders) : '0',
        score: garage.score != null ? String(garage.score) : '',
        badges: JSON.stringify(garage.badges || []),
      },
    } as any);
  };

  const handleSelectGarage = (garage: NearbyGarageDto) => {
    if (submitting) return;

    const feeText = garage.estimatedRescueFee ? formatVnd(garage.estimatedRescueFee) : 'Theo bảng giá gara';

    if (!garage.available) {
      if (garage.availabilityStatus === 'LOW_BALANCE') {
        setConfirmModal({
          visible: true,
          type: 'warning',
          title: 'Gara chưa sẵn sàng tiếp nhận',
          message: `${garage.name} hiện chưa đủ điều kiện tiếp nhận ca cứu hộ mới. Vui lòng chọn gara khác đang sẵn sàng.`,
          confirmText: 'Đã hiểu',
        });
        return;
      }

      const reason =
        garage.availabilityStatus === 'NO_STAFF'
          ? 'hiện đang hết thợ rảnh (các thợ đang bận ca khác)'
          : garage.availabilityStatus === 'NO_VEHICLE'
            ? 'hiện đang hết xe cứu hộ rảnh phù hợp với phương tiện của bạn'
            : 'hiện đang bận phục vụ';

      setConfirmModal({
        visible: true,
        type: 'warning',
        title: 'Gara đang bận phục vụ',
        message: `${garage.name} ${reason}.\n\nThời gian tiếp nhận có thể lâu hơn hoặc gara có thể từ chối ca này. Bạn vẫn muốn gửi yêu cầu tới gara?`,
        cancelText: 'Chọn gara khác',
        confirmText: 'Vẫn gửi yêu cầu',
        onConfirm: () => confirmSubmit(garage.id),
      });
      return;
    }

    setConfirmModal({
      visible: true,
      type: 'info',
      title: 'Gửi yêu cầu tới gara?',
      message: `Bạn đang chọn ${garage.name}.\nGara đang sẵn sàng cả thợ và xe cứu hộ, sẽ có 90 giây để phản hồi.\n\nPhí di chuyển & kiểm tra: ${feeText}`,
      cancelText: 'Chọn lại',
      confirmText: 'Xác nhận gửi',
      onConfirm: () => confirmSubmit(garage.id),
    });
  };

  const confirmSubmit = async (garageId: number) => {
    if (!user?.phone || !user?.isPhoneVerified) {
      setPendingAction(() => () => confirmSubmit(garageId));
      setShowPhoneVerifyModal(true);
      return;
    }
    try {
      setSubmitting(true);
      const res = await rescueApi.create({
        vehicleType,
        symptom: params.symptom || 'Cần cứu hộ khẩn cấp',
        pickupLat: lat,
        pickupLng: lng,
        pickupAddress: params.address || undefined,
        issueType: params.issueType || undefined,
        contactPhone: params.contactPhone || user?.phone || undefined,
        paymentMethod: (params.paymentMethod as any) || 'CASH',
        customerVehicleId: params.customerVehicleId ? parseInt(params.customerVehicleId, 10) : undefined,
        photoUrls: parsedPhotoUrls,
        garageId,
      });

      router.replace({
        pathname: '/customer/rescue-tracking',
        params: { id: String(res.id) },
      } as any);
    } catch (e: any) {
      const msg = e?.response?.data?.message || e?.message || '';
      if (msg.includes('xác thực số điện thoại')) {
        setPendingAction(() => () => confirmSubmit(garageId));
        setShowPhoneVerifyModal(true);
        return;
      }
      Alert.alert(
        'Không thể gửi yêu cầu',
        msg || 'Vui lòng thử lại sau.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const executeEmergencySubmit = async () => {
    if (!user?.phone || !user?.isPhoneVerified) {
      setPendingAction(() => () => executeEmergencySubmit());
      setShowPhoneVerifyModal(true);
      return;
    }
    try {
      setSubmitting(true);
      const res = await rescueApi.create({
        vehicleType,
        symptom: params.symptom || 'Cần cứu hộ khẩn cấp',
        pickupLat: lat,
        pickupLng: lng,
        pickupAddress: params.address || undefined,
        issueType: params.issueType || undefined,
        contactPhone: params.contactPhone || user?.phone || undefined,
        paymentMethod: (params.paymentMethod as any) || 'CASH',
        customerVehicleId: params.customerVehicleId ? parseInt(params.customerVehicleId, 10) : undefined,
        photoUrls: parsedPhotoUrls,
      });
      router.replace({
        pathname: '/customer/rescue-tracking',
        params: { id: String(res.id) },
      } as any);
    } catch (err: any) {
      const msg = err?.response?.data?.message || err?.message || '';
      if (msg.includes('xác thực số điện thoại')) {
        setPendingAction(() => () => executeEmergencySubmit());
        setShowPhoneVerifyModal(true);
        return;
      }
      Alert.alert('Không thể gửi yêu cầu', msg || 'Kiểm tra kết nối mạng rồi thử lại.');
    } finally {
      setSubmitting(false);
    }
  };

  const goEmergencyFallback = () => {
    Alert.alert(
      'Chuyển sang cứu hộ khẩn cấp?',
      'Hệ thống sẽ tìm trong bán kính rộng hơn và điều gara gần nhất tới bạn.',
      [
        { text: 'Hủy', style: 'cancel' },
        {
          text: 'Gửi cứu hộ khẩn cấp',
          onPress: () => executeEmergencySubmit(),
        },
      ]
    );
  };

  const handlePhoneVerified = () => {
    setShowPhoneVerifyModal(false);
    if (pendingAction) {
      const act = pendingAction;
      setPendingAction(null);
      act();
    }
  };

  const hasCoords = !Number.isNaN(lat) && !Number.isNaN(lng);
  const addressLine = params.address || (hasCoords ? `${lat.toFixed(4)}, ${lng.toFixed(4)}` : 'Vị trí bạn đã chọn');

  const statusPill = (item: NearbyGarageDto) => {
    if (item.availabilityStatus === 'LOW_BALANCE') return <StatusPill tone="neutral" label="Chưa sẵn sàng" />;
    if (item.availabilityStatus === 'NO_STAFF') return <StatusPill tone="warning" label="Hết thợ rảnh" />;
    if (item.availabilityStatus === 'NO_VEHICLE') return <StatusPill tone="warning" label="Hết xe cứu hộ" />;
    if (item.available) return <StatusPill tone="positive" label="Sẵn sàng" />;
    return <StatusPill tone="warning" label="Tạm bận" />;
  };

  const sendLabel = (item: NearbyGarageDto) =>
    item.available
      ? 'Gửi yêu cầu'
      : item.availabilityStatus === 'LOW_BALANCE'
      ? 'Chưa sẵn sàng'
      : 'Bận · Vẫn gửi';

  // Tối đa 1 nhãn đề xuất mỗi thẻ (DS-COL-05).
  const badgeLabel = (badges: string[]) =>
    badges.includes('TOP_RATED')
      ? 'Đánh giá cao'
      : badges.includes('FASTEST')
      ? 'Đến nhanh nhất'
      : badges.includes('BEST_PRICE')
      ? 'Giá tốt'
      : null;

  const SORTS: { key: SortOption; label: string }[] = [
    { key: 'RECOMMENDED', label: 'Đề xuất' },
    { key: 'NEAREST', label: 'Gần nhất' },
    { key: 'TOP_RATED', label: 'Đánh giá cao' },
    { key: 'BEST_PRICE', label: 'Giá thấp' },
  ];

  return (
    <View style={styles.root}>
      <StatusBar barStyle="dark-content" />

      <SafeAreaView edges={['top']} style={styles.headerSafe}>
        <StepHeader step={3} total={3} title="Chọn gara" onBack={() => router.back()} backDisabled={submitting} />

        {/* Bán kính + sắp xếp: 1 hàng chip cuộn ngang */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.chipRow}
          style={styles.chipBar}
        >
          <Pressable
            style={({ pressed }) => [styles.radiusChip, pressed && styles.pressed]}
            onPress={openFilterModal}
            accessibilityRole="button"
            accessibilityLabel={`Bán kính tìm kiếm ${selectedRadius} ki lô mét, bấm để đổi`}
          >
            <SlidersHorizontal size={16} color={C.ink} strokeWidth={2.2} />
            <Txt variant="label" num>
              Trong {selectedRadius} km
            </Txt>
            <ChevronDown size={16} color={C.muted} strokeWidth={2.2} />
          </Pressable>
          {SORTS.map((s) => (
            <OptionChip key={s.key} label={s.label} selected={sortBy === s.key} onPress={() => setSortBy(s.key)} />
          ))}
        </ScrollView>
      </SafeAreaView>

      <ScrollView
        contentContainerStyle={styles.listContent}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              setRefreshing(true);
              loadGarages(selectedRadius);
            }}
            tintColor={C.accent}
          />
        }
      >
        <View style={styles.addressRow}>
          <MapPin size={18} color={C.accent} strokeWidth={2.4} />
          <Txt variant="meta" tone="muted" numberOfLines={1} style={styles.flex1}>
            {addressLine}
          </Txt>
        </View>

        <DepositNotice check={depositCheck} />

        {loadError && garages.length > 0 && !loading ? (
          <StaleBanner lastUpdatedAt={lastLoadedAt} onRetry={() => loadGarages(selectedRadius)} />
        ) : null}

        {!loading && !(loadError && garages.length === 0) ? (
          <View>
            <Txt variant="title" accessibilityRole="header">
              {sortedGarages.length > 0 ? `${sortedGarages.length} gara gần bạn` : 'Chưa có gara gần bạn'}
            </Txt>
            <Txt variant="meta" tone="muted">
              Hỗ trợ {vehicleType === 'CAR' ? 'ô tô' : 'xe máy'}, trong bán kính {selectedRadius} km
            </Txt>
          </View>
        ) : null}

        {loading ? (
          <View style={styles.cards} accessibilityLabel="Đang tìm gara gần bạn">
            {[0, 1, 2].map((i) => (
              <View key={i} style={styles.card}>
                <View style={styles.cardTop}>
                  <Skeleton width={56} height={56} radius={R.field} />
                  <View style={styles.skelCol}>
                    <Skeleton width="70%" height={17} />
                    <Skeleton width="90%" height={13} />
                  </View>
                </View>
                <Skeleton width="60%" height={13} />
                <Skeleton height={52} radius={R.pill} />
              </View>
            ))}
          </View>
        ) : loadError && garages.length === 0 ? (
          <ErrorState
            title="Không tải được danh sách gara"
            onRetry={() => loadGarages(selectedRadius)}
          />
        ) : sortedGarages.length === 0 ? (
          <EmptyState
            icon={SearchX}
            title="Không có gara phù hợp trong bán kính này"
            body={`Chưa có gara hỗ trợ ${vehicleType === 'CAR' ? 'ô tô' : 'xe máy'} đang trực tuyến trong ${selectedRadius} km.`}
          >
            <Button label="Mở rộng bán kính" icon={SlidersHorizontal} variant="secondary" onPress={openFilterModal} />
            <Button label="Gửi cứu hộ khẩn cấp" icon={Siren} onPress={goEmergencyFallback} />
          </EmptyState>
        ) : (
          <View style={styles.cards}>
            {sortedGarages.map((item) => {
              const badge = badgeLabel(item.badges || []);
              const ratingText = item.avgRating ? item.avgRating.toFixed(1).replace('.', ',') : 'Chưa có đánh giá';
              return (
                <Pressable
                  key={item.id}
                  style={({ pressed }) => [styles.card, pressed && styles.cardPressed]}
                  onPress={() => handleOpenGarageDetail(item)}
                  accessibilityRole="button"
                  accessibilityLabel={`Xem chi tiết ${item.name}`}
                >
                  <View style={styles.cardTop}>
                    <Image
                      source={{ uri: resolveGarageCover(item.coverImageUrl, item.id, item.capability) }}
                      style={styles.thumb}
                      resizeMode="cover"
                    />
                    <View style={styles.flex1}>
                      <Txt variant="heading" numberOfLines={1}>
                        {item.name}
                      </Txt>
                      <Txt variant="meta" tone="muted" numberOfLines={1}>
                        {item.address}
                      </Txt>
                    </View>
                  </View>

                  <View style={styles.pillRow}>
                    {statusPill(item)}
                    {badge ? <StatusPill tone="neutral" label={badge} /> : null}
                  </View>

                  <View style={styles.metaRow}>
                    <Star size={15} color={C.star} fill={C.star} strokeWidth={1.5} />
                    <Txt variant="meta" num>
                      {ratingText}
                      {item.ratingCount ? ` (${item.ratingCount})` : ''}
                      {` · ${String(item.distanceKm).replace('.', ',')} km · ~${item.estimatedEtaMin} phút`}
                      {item.score != null ? ` · ${Math.round(item.score)} điểm` : ''}
                    </Txt>
                  </View>

                  <View style={styles.feeRow}>
                    <Txt variant="meta" tone="muted">
                      Phí di chuyển & kiểm tra
                    </Txt>
                    <Txt variant="heading" num>
                      {item.estimatedRescueFee ? formatVnd(item.estimatedRescueFee) : 'Theo bảng giá gara'}
                    </Txt>
                  </View>

                  <View style={styles.actionRow}>
                    <Button
                      label="Chi tiết"
                      variant="secondary"
                      onPress={() => handleOpenGarageDetail(item)}
                      fullWidth={false}
                      style={styles.detailBtn}
                      accessibilityLabel={`Xem chi tiết ${item.name}`}
                    />
                    <Button
                      label={sendLabel(item)}
                      variant={item.available ? 'primary' : 'secondary'}
                      onPress={() => handleSelectGarage(item)}
                      disabled={submitting}
                      style={styles.flex1}
                      accessibilityLabel={`${sendLabel(item)} tới ${item.name}`}
                    />
                  </View>
                </Pressable>
              );
            })}
          </View>
        )}
      </ScrollView>

      {/* Bottom sheet chọn bán kính */}
      <Modal
        visible={filterModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setFilterModalVisible(false)}
      >
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.modalBackdrop}>
          <Pressable
            style={styles.flex1}
            onPress={() => setFilterModalVisible(false)}
            accessibilityRole="button"
            accessibilityLabel="Đóng"
          />

          <View style={[styles.sheet, { paddingBottom: insets.bottom + S.lg }]}>
            <View style={styles.sheetHead}>
              <Txt variant="title" style={styles.flex1}>
                Tìm gara trong bán kính
              </Txt>
              <Pressable
                style={styles.closeBtn}
                onPress={() => setFilterModalVisible(false)}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel="Đóng"
              >
                <X size={22} color={C.ink} strokeWidth={2.2} />
              </Pressable>
            </View>

            <View style={styles.presetList}>
              {RADIUS_PRESETS.map((p) => {
                const active = tempRadius === p.km && !customRadiusInput;
                return (
                  <SelectableCard
                    key={p.km}
                    selected={active}
                    onPress={() => {
                      setTempRadius(p.km);
                      setCustomRadiusInput('');
                    }}
                    style={styles.presetItem}
                    accessibilityLabel={`${p.km} ki lô mét, ${p.desc}`}
                  >
                    <Radio selected={active} />
                    <Txt variant="body" num style={styles.presetKm}>
                      {p.label}
                    </Txt>
                    <Txt variant="meta" tone="muted" style={styles.flex1}>
                      {p.desc}
                    </Txt>
                  </SelectableCard>
                );
              })}
            </View>

            <View style={styles.customRow}>
              <Txt variant="label" tone="muted" style={styles.flex1}>
                Hoặc nhập số km (tối đa 50)
              </Txt>
              <View style={styles.customInputWrap}>
                <TextInput
                  style={styles.customInput}
                  keyboardType="numeric"
                  placeholder="12"
                  placeholderTextColor={C.faint}
                  value={customRadiusInput}
                  onChangeText={(val) => {
                    setCustomRadiusInput(val);
                    const n = parseInt(val, 10);
                    if (!Number.isNaN(n) && n > 0) {
                      setTempRadius(Math.min(50, n));
                    }
                  }}
                  maxLength={2}
                  accessibilityLabel="Bán kính tự nhập, đơn vị ki lô mét"
                />
                <Txt variant="body" tone="muted">
                  km
                </Txt>
              </View>
            </View>

            <View style={styles.sheetFooter}>
              <Button label="Hủy" variant="secondary" fullWidth={false} onPress={() => setFilterModalVisible(false)} />
              <Button
                label={`Áp dụng ${customRadiusInput.trim() || tempRadius} km`}
                onPress={applyFilter}
                style={styles.flex1}
              />
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Lớp phủ khi đang gửi */}
      {submitting && (
        <View style={styles.overlay} accessibilityLiveRegion="polite">
          <View style={styles.overlayBox}>
            <ActivityIndicator size="large" color={C.accent} />
            <Txt variant="heading" align="center">
              Đang gửi yêu cầu tới gara...
            </Txt>
          </View>
        </View>
      )}

      <CustomAlert
        visible={confirmModal.visible}
        type={confirmModal.type}
        title={confirmModal.title}
        message={confirmModal.message}
        confirmText={confirmModal.confirmText}
        cancelText={confirmModal.cancelText}
        onCancel={closeConfirmModal}
        onClose={closeConfirmModal}
        onConfirm={() => {
          const action = confirmModal.onConfirm;
          closeConfirmModal();
          action?.();
        }}
      />

      <PhoneVerificationModal
        visible={showPhoneVerifyModal}
        initialPhone={params.contactPhone ? String(params.contactPhone).trim() : undefined}
        onClose={() => {
          setShowPhoneVerifyModal(false);
          setPendingAction(null);
        }}
        onSuccess={handlePhoneVerified}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.ground },
  flex1: { flex: 1 },
  pressed: { backgroundColor: C.sunken },

  headerSafe: { backgroundColor: C.surface, borderBottomWidth: 1, borderBottomColor: C.border },
  chipBar: { flexGrow: 0 },
  chipRow: { gap: S.sm, paddingHorizontal: LAYOUT.gutter, paddingVertical: S.sm + 2 },
  radiusChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.xs + 2,
    minHeight: HIT.min,
    paddingHorizontal: S.md,
    borderRadius: R.pill,
    borderWidth: 1.5,
    borderColor: C.ink,
    backgroundColor: C.surface,
  },

  listContent: { padding: LAYOUT.gutter, paddingBottom: S.xxl + S.xl, gap: S.lg },
  addressRow: { flexDirection: 'row', alignItems: 'center', gap: S.sm },

  cards: { gap: S.md },
  card: {
    backgroundColor: C.surface,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: R.card,
    padding: LAYOUT.cardPad,
    gap: S.md,
  },
  cardPressed: { backgroundColor: C.ground },
  cardTop: { flexDirection: 'row', alignItems: 'center', gap: S.md },
  skelCol: { flex: 1, gap: S.sm },
  thumb: { width: 56, height: 56, borderRadius: R.field, backgroundColor: C.sunken },
  pillRow: { flexDirection: 'row', flexWrap: 'wrap', gap: S.sm },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: S.xs + 2 },
  feeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: S.md,
    paddingTop: S.md,
    borderTopWidth: 1,
    borderTopColor: C.rule,
  },
  actionRow: { flexDirection: 'row', gap: S.sm + 2 },
  detailBtn: { paddingHorizontal: S.xl },

  /* Bottom sheet bán kính */
  modalBackdrop: { flex: 1, backgroundColor: C.scrim, justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: C.surface,
    borderTopLeftRadius: R.sheet,
    borderTopRightRadius: R.sheet,
    paddingHorizontal: LAYOUT.gutter,
    paddingTop: S.lg,
    gap: S.lg,
    ...E.e3,
  },
  sheetHead: { flexDirection: 'row', alignItems: 'center', gap: S.sm },
  closeBtn: { width: HIT.min, height: HIT.min, alignItems: 'center', justifyContent: 'center' },
  presetList: { gap: S.sm },
  presetItem: { flexDirection: 'row', alignItems: 'center', gap: S.md, minHeight: 52, paddingVertical: S.sm },
  presetKm: { fontWeight: '600', width: 52 },
  customRow: { flexDirection: 'row', alignItems: 'center', gap: S.md },
  customInputWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.sm,
    borderWidth: 1.5,
    borderColor: C.border,
    borderRadius: R.field,
    paddingHorizontal: S.md,
    minHeight: 52,
  },
  customInput: { ...INPUT_TEXT, ...NUM, width: 40, textAlign: 'right', paddingVertical: S.sm },
  sheetFooter: { flexDirection: 'row', gap: S.sm + 2 },

  /* Lớp phủ khi gửi */
  overlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: C.scrim,
    alignItems: 'center',
    justifyContent: 'center',
    padding: S.xl,
  },
  overlayBox: {
    backgroundColor: C.surface,
    borderRadius: R.card,
    padding: S.xl,
    alignItems: 'center',
    gap: S.md,
    minWidth: 240,
    ...E.e3,
  },
});
