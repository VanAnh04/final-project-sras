import React, { useEffect, useState, useMemo } from 'react';
import {
  View,
  Pressable,
  StyleSheet,
  StatusBar,
  ScrollView,
  ActivityIndicator,
  Alert,
  Image,
  Linking,
  TextInput,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter, useLocalSearchParams } from 'expo-router';
import {
  ChevronLeft,
  Star,
  MapPin,
  Phone,
  ShieldCheck,
  Truck,
  Users,
  Calendar,
  Search,
  ChevronDown,
  ChevronUp,
  X,
} from 'lucide-react-native';
import {
  garageApi,
  GaragePublicProfileDto,
  GarageRatingDto,
  GarageServiceItemDto,
} from '../../api/garageApi';
import { rescueApi, VehicleType } from '../../api/rescueApi';
import { resolveGarageCover } from '../../utils/garageMedia';
import { formatVnd } from '../../utils/rescueFee';
import CustomAlert, { AlertType } from '../../components/ui/CustomAlert';
import { useAuth } from '../../contexts/AuthContext';
import { PhoneVerificationModal } from '../../components/PhoneVerificationModal';
import { C, HIT, INPUT_TEXT, LAYOUT, R, S } from '@/theme/tokens';
import {
  Button,
  EmptyState,
  ErrorState,
  InlineError,
  OptionChip,
  SegmentedControl,
  Skeleton,
  StarRow,
  StatusPill,
  StickyActionBar,
  Txt,
} from '@/components/rescue';

type TabKey = 'SERVICES' | 'REVIEWS' | 'FACILITY';
type ReviewScope = 'ALL' | 'GARAGE' | 'STAFF';


export default function GarageDetailScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{
    garageId?: string;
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
    garagePhone?: string;
    garageName?: string;
    garageAddress?: string;
    distanceKm?: string;
    estimatedRescueFee?: string;
    estimatedEtaMin?: string;
    avgRating?: string;
    ratingCount?: string;
    coverImageUrl?: string;
    availabilityStatus?: string;
    available?: string;
    activeRescueVehicleCount?: string;
    totalOrders?: string;
    score?: string;
    badges?: string;
  }>();

  const garageId = params.garageId ? parseInt(params.garageId, 10) : NaN;
  const lat = params.lat ? parseFloat(params.lat) : NaN;
  const lng = params.lng ? parseFloat(params.lng) : NaN;
  const vehicleType = (params.vehicleType as VehicleType) || 'MOTORBIKE';

  const passedBadges = useMemo<string[]>(() => {
    if (!params.badges) return [];
    try {
      const parsed = JSON.parse(params.badges);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }, [params.badges]);

  // Khởi tạo ngay lập tức từ dữ liệu truyền sang (Optimistic / Instant hydration) để màn hình mở 0ms không phải chờ
  const initialProfile = useMemo<GaragePublicProfileDto | null>(() => {
    if (!params.garageName) return null;
    return {
      id: garageId,
      name: String(params.garageName),
      phone: String(params.garagePhone || ''),
      address: String(params.garageAddress || ''),
      lat: !Number.isNaN(lat) ? lat : 0,
      lng: !Number.isNaN(lng) ? lng : 0,
      capability: 'BOTH',
      isOnline: true,
      autoAccept: false,
      available: params.available !== '0',
      availabilityStatus: (params.availabilityStatus as any) || 'READY',
      avgRating: params.avgRating ? parseFloat(String(params.avgRating)) : null,
      ratingCount: params.ratingCount ? parseInt(String(params.ratingCount), 10) : 0,
      totalOrders: params.totalOrders ? parseInt(String(params.totalOrders), 10) : 0,
      score: params.score ? parseFloat(String(params.score)) : undefined,
      distanceKm: params.distanceKm ? parseFloat(String(params.distanceKm)) : undefined,
      estimatedEtaMin: params.estimatedEtaMin ? parseInt(String(params.estimatedEtaMin), 10) : undefined,
      estimatedRescueFee: params.estimatedRescueFee ? parseInt(String(params.estimatedRescueFee), 10) : undefined,
      badges: Array.from(new Set(['VERIFIED', ...passedBadges])),
      coverImageUrl: String(params.coverImageUrl || ''),
      photos: params.coverImageUrl ? [String(params.coverImageUrl)] : [],
      services: [],
      specialties: [],
      activeRescueVehicleCount: params.activeRescueVehicleCount
        ? parseInt(String(params.activeRescueVehicleCount), 10)
        : undefined,
    };
  }, [params, garageId, lat, lng, passedBadges]);

  const [profile, setProfile] = useState<GaragePublicProfileDto | null>(initialProfile);
  const [loading, setLoading] = useState(!initialProfile);
  const [activeTab, setActiveTab] = useState<TabKey>('SERVICES');
  const [submitting, setSubmitting] = useState(false);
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
  const { user } = useAuth();
  const [showPhoneVerifyModal, setShowPhoneVerifyModal] = useState(false);

  // Đánh giá
  const [ratings, setRatings] = useState<GarageRatingDto[]>([]);
  const [ratingsLoading, setRatingsLoading] = useState(false);
  // Lỗi tải đánh giá hiển thị riêng, không giả làm "chưa có đánh giá" (DS-STA-02).
  const [ratingsError, setRatingsError] = useState(false);
  const [ratingsReloadKey, setRatingsReloadKey] = useState(0);
  const reloadRatings = () => setRatingsReloadKey((k) => k + 1);
  const [selectedStarFilter, setSelectedStarFilter] = useState<number | null>(null);
  const [reviewScope, setReviewScope] = useState<ReviewScope>('ALL');

  // Tìm kiếm dịch vụ & Quản lý đóng/mở danh mục dạng Accordion
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedCategories, setExpandedCategories] = useState<{ [cat: string]: boolean }>({});

  const toggleCategory = (catName: string) => {
    setExpandedCategories((prev) => ({
      ...prev,
      [catName]: !prev[catName],
    }));
  };

  // Nhóm các dịch vụ theo danh mục, hỗ trợ tìm kiếm theo tên dịch vụ hoặc tên danh mục
  const groupedServices = useMemo<{ categoryName: string; items: GarageServiceItemDto[]; totalInCategory: number }[]>(() => {
    if (!profile?.services || profile.services.length === 0) return [];
    const query = searchQuery.trim().toLowerCase();

    const fullGroups: { [cat: string]: GarageServiceItemDto[] } = {};
    for (const s of profile.services) {
      const cat = s.categoryName ? s.categoryName.trim() : 'Dịch vụ khác';
      if (!fullGroups[cat]) fullGroups[cat] = [];
      fullGroups[cat].push(s);
    }

    return Object.entries(fullGroups)
      .map(([categoryName, allItems]) => {
        const filteredItems = !query
          ? allItems
          : allItems.filter((s) => {
              const sName = (s.serviceName || '').toLowerCase();
              const cName = categoryName.toLowerCase();
              return sName.includes(query) || cName.includes(query);
            });

        return {
          categoryName,
          items: filteredItems,
          totalInCategory: allItems.length,
        };
      })
      .filter((group) => {
        if (query) {
          return group.items.length > 0;
        }
        return true;
      });
  }, [profile?.services, searchQuery]);

  // Tự động mở rộng danh mục khi người dùng đang nhập từ khóa tìm kiếm
  const isCategoryExpanded = (catName: string) => {
    if (searchQuery.trim().length > 0) {
      return true;
    }
    return !!expandedCategories[catName];
  };

  // Kiểm tra xem tất cả danh mục hiện có đã mở hay chưa
  const allExpanded = useMemo(() => {
    if (groupedServices.length === 0) return false;
    return groupedServices.every((g) => expandedCategories[g.categoryName]);
  }, [groupedServices, expandedCategories]);

  const toggleAllCategories = () => {
    const nextState = !allExpanded;
    const nextMap: { [cat: string]: boolean } = {};
    for (const g of groupedServices) {
      nextMap[g.categoryName] = nextState;
    }
    setExpandedCategories(nextMap);
  };

  const parsedPhotoUrls = useMemo<string[]>(() => {
    if (!params.photoUrls) return [];
    try {
      return JSON.parse(params.photoUrls);
    } catch {
      return [];
    }
  }, [params.photoUrls]);

  // Ngay khi đổi sang Gara khác (Gara A -> Gara B): lập tức xóa cache Gara cũ, cập nhật sang Gara mới ngay 0ms
  useEffect(() => {
    setProfile(initialProfile);
    setLoading(true);
    setRatings([]);
    setActiveTab('SERVICES');
    setSelectedStarFilter(null);
    setSearchQuery('');
    setExpandedCategories({});
  }, [garageId, params.garageName]);

  useEffect(() => {
    if (Number.isNaN(garageId)) {
      Alert.alert('Lỗi', 'Không tìm thấy thông tin gara.');
      router.back();
      return;
    }

    let isCurrent = true;

    const loadData = async () => {
      try {
        setLoading(true);
        const data = await garageApi.getPublicProfile(
          garageId,
          !Number.isNaN(lat) ? lat : undefined,
          !Number.isNaN(lng) ? lng : undefined,
          vehicleType
        );
        if (isCurrent) {
          const combinedBadges = Array.from(new Set([...(data.badges || []), ...passedBadges]));
          setProfile({
            ...data,
            badges: combinedBadges,
          });
        }
      } catch (err: any) {
        if (isCurrent && !initialProfile) {
          Alert.alert('Không tải được thông tin gara', err?.message || 'Kiểm tra kết nối mạng rồi thử lại.');
        }
      } finally {
        if (isCurrent) {
          setLoading(false);
        }
      }
    };

    loadData();

    return () => {
      isCurrent = false;
    };
  }, [garageId, lat, lng, vehicleType]);

  // Tải danh sách đánh giá thật từ hệ thống khi chuyển qua tab REVIEWS
  useEffect(() => {
    if (activeTab === 'REVIEWS' && !Number.isNaN(garageId)) {
      const loadReviews = async () => {
        try {
          setRatingsLoading(true);
          setRatingsError(false);
          const res = await garageApi.getGarageRatings(garageId, 0, 50);
          setRatings(res.content || []);
        } catch (err) {
          console.warn('Lỗi tải đánh giá thật:', err);
          setRatings([]);
          setRatingsError(true);
        } finally {
          setRatingsLoading(false);
        }
      };
      loadReviews();
    }
  }, [activeTab, garageId, ratingsReloadKey]);

  // Số xe cứu hộ rảnh sẵn sàng phục vụ
  const readyVehicleCount = useMemo(() => {
    if (profile?.activeRescueVehicleCount != null) {
      return profile.activeRescueVehicleCount;
    }
    const total = profile?.rescueVehicleCount || 0;
    if (profile?.availabilityStatus === 'NO_VEHICLE') {
      return 0;
    }
    if (profile?.available) {
      return total > 0 ? total : 1;
    }
    return Math.max(0, total - 1);
  }, [
    profile?.activeRescueVehicleCount,
    profile?.available,
    profile?.availabilityStatus,
    profile?.rescueVehicleCount,
  ]);


  // Danh sách đánh giá thật sau khi áp dụng bộ lọc sao và phạm vi
  const filteredRatings = useMemo(() => {
    return ratings.filter((r) => {
      // Lọc theo sao
      if (selectedStarFilter !== null) {
        const targetStars = reviewScope === 'STAFF' ? (r.staffStars || r.stars) : r.stars;
        if (targetStars !== selectedStarFilter) return false;
      }
      // Lọc theo phạm vi (Đánh giá thợ phải có tên thợ hoặc nhận xét thợ)
      if (reviewScope === 'STAFF') {
        return !!(r.staffName || r.staffComment || r.staffStars);
      }
      return true;
    });
  }, [ratings, selectedStarFilter, reviewScope]);

  // Điểm trung bình Thợ tính từ các đánh giá thật
  const staffAvgRating = useMemo(() => {
    const list = ratings.filter((r) => r.staffStars != null);
    if (list.length === 0) return null;
    const total = list.reduce((sum, r) => sum + (r.staffStars || 5), 0);
    return Math.round((total / list.length) * 10) / 10;
  }, [ratings]);

  const garagePhone = (profile?.phone || params.garagePhone || '').trim();

  const handleCallHotline = () => {
    if (!garagePhone) {
      Alert.alert(
        'Chưa có số liên hệ',
        `${profile?.name || 'Gara này'} chưa cập nhật số điện thoại liên hệ.`
      );
      return;
    }
    Linking.openURL(`tel:${garagePhone}`).catch(() => {
      Alert.alert('Không thể thực hiện cuộc gọi', `Không thể quay số tới: ${garagePhone}`);
    });
  };

  const handleSelectAndOrder = () => {
    if (!profile || submitting) return;

    const feeText = profile.estimatedRescueFee ? formatVnd(profile.estimatedRescueFee) : 'Theo bảng giá gara';

    if (!profile.available) {
      if (profile.availabilityStatus === 'LOW_BALANCE') {
        setConfirmModal({
          visible: true,
          type: 'warning',
          title: 'Gara chưa sẵn sàng tiếp nhận',
          message: `${profile.name} hiện chưa đủ điều kiện tiếp nhận ca cứu hộ mới. Vui lòng chọn gara khác đang sẵn sàng.`,
          confirmText: 'Đã hiểu',
        });
        return;
      }

      const reason =
        profile.availabilityStatus === 'NO_STAFF'
          ? 'hiện đang hết thợ rảnh'
          : profile.availabilityStatus === 'NO_VEHICLE'
            ? 'hiện đang hết xe cứu hộ rảnh phù hợp'
            : 'hiện đang bận phục vụ';

      setConfirmModal({
        visible: true,
        type: 'warning',
        title: 'Gara đang bận phục vụ',
        message: `${profile.name} ${reason}.\n\nThời gian tiếp nhận có thể lâu hơn hoặc gara có thể từ chối ca này. Bạn vẫn muốn gửi yêu cầu tới gara?`,
        cancelText: 'Chọn gara khác',
        confirmText: 'Vẫn gửi yêu cầu',
        onConfirm: executeBooking,
      });
      return;
    }

    setConfirmModal({
      visible: true,
      type: 'info',
      title: 'Gửi yêu cầu tới gara?',
      message: `Bạn đang chọn ${profile.name}.\nGara sẽ có 90 giây để phản hồi.\n\nPhí di chuyển & kiểm tra: ${feeText}`,
      cancelText: 'Suy nghĩ lại',
      confirmText: 'Xác nhận gửi',
      onConfirm: executeBooking,
    });
  };

  const executeBooking = async () => {
    if (!profile) return;
    if (!user?.phone || !user?.isPhoneVerified) {
      setShowPhoneVerifyModal(true);
      return;
    }
    try {
      setSubmitting(true);
      const res = await rescueApi.create({
        vehicleType,
        symptom: params.symptom || 'Cần cứu hộ xe',
        pickupLat: lat,
        pickupLng: lng,
        pickupAddress: params.address || undefined,
        issueType: params.issueType || undefined,
        contactPhone: params.contactPhone || user?.phone || undefined,
        paymentMethod: (params.paymentMethod as any) || 'CASH',
        customerVehicleId: params.customerVehicleId ? parseInt(params.customerVehicleId, 10) : undefined,
        photoUrls: parsedPhotoUrls,
        garageId: profile.id,
      });

      router.replace({
        pathname: '/customer/rescue-tracking',
        params: { id: String(res.id) },
      } as any);
    } catch (e: any) {
      const msg = e?.response?.data?.message || e?.message || '';
      if (msg.includes('xác thực số điện thoại')) {
        setShowPhoneVerifyModal(true);
        return;
      }
      Alert.alert('Không thể gửi yêu cầu', msg || 'Kiểm tra kết nối mạng rồi thử lại.');
    } finally {
      setSubmitting(false);
    }
  };

  // Chỉ chặn toàn màn hình khi HOÀN TOÀN CHƯA CÓ profile (tránh hiện tượng xoay vòng mấy giây gây khó chịu)
  if (loading && !profile) {
    return (
      <View style={styles.centerContainer}>
        <StatusBar barStyle="dark-content" />
        <ActivityIndicator size="large" color={C.accent} />
        <Txt variant="body" tone="muted">
          Đang tải hồ sơ gara...
        </Txt>
      </View>
    );
  }

  if (!profile) {
    return (
      <View style={styles.centerContainer}>
        <StatusBar barStyle="dark-content" />
        <ErrorState title="Không tải được hồ sơ gara" offline={false} body="Gara có thể đã ngừng hoạt động hoặc mạng đang yếu.">
          <Button label="Quay lại" variant="ghost" onPress={() => router.back()} />
        </ErrorState>
      </View>
    );
  }

  const isAvail = profile.available;
  const badges = profile.badges || [];
  const coverImageUri = resolveGarageCover(profile.coverImageUrl, profile.id, profile.capability);
  const feeText = profile.estimatedRescueFee ? formatVnd(profile.estimatedRescueFee) : 'Theo bảng giá gara';
  const lowBalance = profile.availabilityStatus === 'LOW_BALANCE';
  const km = (n: number) => String(n).replace('.', ',');
  const capabilityText =
    profile.capability === 'BOTH'
      ? 'Cứu hộ ô tô và xe máy'
      : profile.capability === 'CAR'
      ? 'Chuyên cứu hộ ô tô'
      : 'Chuyên cứu hộ xe máy';
  const badge = badges.includes('TOP_RATED')
    ? 'Đánh giá cao'
    : badges.includes('FASTEST')
    ? 'Đến nhanh nhất'
    : badges.includes('BEST_PRICE')
    ? 'Giá tốt'
    : null;
  const reviewFiltered = selectedStarFilter !== null || reviewScope !== 'ALL';
  const hasVehicleCount = profile.activeRescueVehicleCount != null || profile.rescueVehicleCount != null;

  const availabilityPill = !profile.isOnline ? (
    <StatusPill tone="neutral" label="Tạm đóng cửa" />
  ) : lowBalance ? (
    <StatusPill tone="neutral" label="Chưa sẵn sàng" />
  ) : profile.availabilityStatus === 'NO_STAFF' ? (
    <StatusPill tone="warning" label="Hết thợ rảnh" />
  ) : profile.availabilityStatus === 'NO_VEHICLE' ? (
    <StatusPill tone="warning" label="Hết xe cứu hộ" />
  ) : isAvail ? (
    <StatusPill tone="positive" label="Sẵn sàng" />
  ) : (
    <StatusPill tone="warning" label="Tạm bận" />
  );

  const ctaLabel = isAvail
    ? 'Gửi yêu cầu'
    : lowBalance
    ? 'Chưa sẵn sàng'
    : profile.availabilityStatus === 'NO_STAFF'
    ? 'Hết thợ · Vẫn gửi'
    : profile.availabilityStatus === 'NO_VEHICLE'
    ? 'Hết xe · Vẫn gửi'
    : 'Gara bận · Vẫn gửi';

  return (
    <View style={styles.root}>
      <StatusBar barStyle="dark-content" />

      <SafeAreaView edges={['top']} style={styles.safeHeader}>
        <View style={styles.header}>
          <Pressable
            style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}
            onPress={() => router.back()}
            disabled={submitting}
            accessibilityRole="button"
            accessibilityLabel="Quay lại"
          >
            <ChevronLeft size={24} color={C.ink} strokeWidth={2.2} />
          </Pressable>
          <Txt variant="heading" numberOfLines={1} style={styles.flex1}>
            Hồ sơ gara
          </Txt>
          <Pressable
            style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}
            onPress={handleCallHotline}
            accessibilityRole="button"
            accessibilityLabel={garagePhone ? `Gọi gara ${garagePhone}` : 'Gara chưa có số điện thoại'}
          >
            <Phone size={22} color={C.primary} strokeWidth={2.2} />
          </Pressable>
        </View>
      </SafeAreaView>

      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        <Image source={{ uri: coverImageUri }} style={styles.cover} resizeMode="cover" accessibilityIgnoresInvertColors />

        {/* Thông tin chính */}
        <View style={styles.infoBlock}>
          <Txt variant="title" accessibilityRole="header">
            {profile.name}
          </Txt>
          <View style={styles.pillRow}>
            {availabilityPill}
            {badge ? <StatusPill tone="neutral" label={badge} /> : null}
            {profile.score != null ? <StatusPill tone="neutral" label={`${Math.round(profile.score)} điểm đề xuất`} /> : null}
          </View>
          <View style={styles.addressRow}>
            <MapPin size={18} color={C.muted} strokeWidth={2.2} style={styles.addressIcon} />
            <Txt variant="body" tone="muted" style={styles.flex1}>
              {profile.address}
              {'\n'}
              {capabilityText}
            </Txt>
          </View>

          {/* Chỉ số nhanh: 1 khối chia 4 ô */}
          <View style={styles.kpiBox}>
            <View style={styles.kpiRow}>
              <View style={styles.kpiCell}>
                <Txt variant="heading" num>
                  {profile.estimatedEtaMin != null ? `~${profile.estimatedEtaMin} phút` : '—'}
                </Txt>
                <Txt variant="meta" tone="muted">
                  Thời gian tới
                </Txt>
              </View>
              <View style={[styles.kpiCell, styles.kpiCellRight]}>
                <Txt variant="heading" num>
                  {profile.distanceKm != null ? `${km(profile.distanceKm)} km` : '—'}
                </Txt>
                <Txt variant="meta" tone="muted">
                  Khoảng cách
                </Txt>
              </View>
            </View>
            <View style={[styles.kpiRow, styles.kpiRowBottom]}>
              <View style={styles.kpiCell}>
                <View style={styles.inlineRow}>
                  {profile.avgRating ? <Star size={16} color={C.star} fill={C.star} strokeWidth={1.5} /> : null}
                  <Txt variant="heading" num>
                    {profile.avgRating ? km(Number(profile.avgRating.toFixed(1))) : '—'}
                  </Txt>
                </View>
                <Txt variant="meta" tone="muted">
                  {profile.ratingCount ? `${profile.ratingCount} đánh giá` : 'Chưa có đánh giá'}
                </Txt>
              </View>
              <View style={[styles.kpiCell, styles.kpiCellRight]}>
                <Txt variant="heading" num>
                  {profile.totalOrders ?? 0}
                </Txt>
                <Txt variant="meta" tone="muted">
                  Ca cứu hộ đã làm
                </Txt>
              </View>
            </View>
          </View>
        </View>

        <View style={styles.tabsWrap}>
          <SegmentedControl<TabKey>
            value={activeTab}
            onChange={setActiveTab}
            options={[
              { key: 'SERVICES', label: 'Bảng giá' },
              {
                key: 'REVIEWS',
                label: 'Đánh giá',
                count: (profile.ratingCount || ratings.length) > 0 ? profile.ratingCount || ratings.length : undefined,
              },
              { key: 'FACILITY', label: 'Năng lực' },
            ]}
          />
        </View>

        <View style={styles.tabContent}>
          {/* TAB 1: BẢNG GIÁ */}
          {activeTab === 'SERVICES' && (
            <>
              <View style={styles.card}>
                <View style={styles.feeRow}>
                  <View style={styles.flex1}>
                    <Txt variant="body" style={styles.semibold}>
                      Phí di chuyển & kiểm tra
                    </Txt>
                    <Txt variant="meta" tone="muted">
                      {profile.distanceKm != null
                        ? `Theo quãng đường thực tế (${km(profile.distanceKm)} km)`
                        : 'Theo quãng đường thực tế'}
                    </Txt>
                  </View>
                  <Txt variant="heading" num>
                    {feeText}
                  </Txt>
                </View>
                <View style={styles.inlineRow}>
                  <ShieldCheck size={16} color={C.positive} strokeWidth={2.2} />
                  <Txt variant="meta" tone="muted" style={styles.flex1}>
                    Chi phí sửa chữa được thợ báo trước, bạn duyệt rồi mới làm.
                  </Txt>
                </View>
              </View>

              <View style={styles.searchBar}>
                <Search size={20} color={C.muted} strokeWidth={2.2} />
                <TextInput
                  style={styles.searchInput}
                  placeholder="Tìm dịch vụ, phụ tùng..."
                  placeholderTextColor={C.faint}
                  value={searchQuery}
                  onChangeText={setSearchQuery}
                  returnKeyType="search"
                  clearButtonMode="never"
                  autoCorrect={false}
                  accessibilityLabel="Tìm trong bảng giá"
                />
                {searchQuery.trim().length > 0 && (
                  <Pressable
                    style={styles.iconBtn}
                    onPress={() => setSearchQuery('')}
                    accessibilityRole="button"
                    accessibilityLabel="Xóa nội dung tìm kiếm"
                  >
                    <X size={18} color={C.muted} strokeWidth={2.4} />
                  </Pressable>
                )}
              </View>

              <View style={styles.sectionHeadRow}>
                <View style={styles.flex1}>
                  <Txt variant="heading" accessibilityRole="header">
                    Bảng giá dịch vụ
                  </Txt>
                  <Txt variant="meta" tone="muted">
                    {searchQuery.trim()
                      ? `Tìm thấy ${groupedServices.reduce((sum, g) => sum + g.items.length, 0)} dịch vụ`
                      : `${groupedServices.length} nhóm · ${profile.services?.length || 0} dịch vụ`}
                  </Txt>
                </View>
                {!searchQuery.trim() && groupedServices.length > 0 && (
                  <Button
                    label={allExpanded ? 'Thu gọn' : 'Mở tất cả'}
                    variant="ghost"
                    size="md"
                    fullWidth={false}
                    onPress={toggleAllCategories}
                  />
                )}
              </View>

              {loading && (!profile.services || profile.services.length === 0) ? (
                <View style={styles.cardList}>
                  {[0, 1, 2].map((i) => (
                    <Skeleton key={i} height={56} radius={R.card} />
                  ))}
                </View>
              ) : groupedServices.length > 0 ? (
                <View style={styles.cardList}>
                  {groupedServices.map((group) => {
                    const expanded = isCategoryExpanded(group.categoryName);
                    return (
                      <View key={group.categoryName} style={styles.accordion}>
                        <Pressable
                          style={({ pressed }) => [styles.accordionHead, pressed && styles.pressed]}
                          onPress={() => toggleCategory(group.categoryName)}
                          accessibilityRole="button"
                          accessibilityState={{ expanded }}
                        >
                          <View style={styles.flex1}>
                            <Txt variant="body" numberOfLines={1} style={styles.semibold}>
                              {group.categoryName}
                            </Txt>
                            <Txt variant="meta" tone="muted">
                              {group.items.length} dịch vụ
                            </Txt>
                          </View>
                          {expanded ? (
                            <ChevronUp size={22} color={C.muted} strokeWidth={2.2} />
                          ) : (
                            <ChevronDown size={22} color={C.muted} strokeWidth={2.2} />
                          )}
                        </Pressable>

                        {expanded && (
                          <View style={styles.accordionBody}>
                            {group.items.map((item, idx) => (
                              <View
                                key={item.serviceId || idx}
                                style={[styles.serviceRow, idx > 0 && styles.serviceRowRule]}
                              >
                                <View style={styles.flex1}>
                                  <Txt variant="body">{item.serviceName}</Txt>
                                  {item.unit ? (
                                    <Txt variant="meta" tone="muted">
                                      Đơn vị: {item.unit}
                                    </Txt>
                                  ) : null}
                                  {!item.isActive ? <StatusPill tone="neutral" label="Tạm dừng" /> : null}
                                </View>
                                <Txt variant="body" num style={styles.price}>
                                  {item.price
                                    ? formatVnd(item.price)
                                    : item.minPrice && item.maxPrice
                                    ? `${formatVnd(item.minPrice)} – ${formatVnd(item.maxPrice)}`
                                    : 'Báo giá khi kiểm tra'}
                                </Txt>
                              </View>
                            ))}
                          </View>
                        )}
                      </View>
                    );
                  })}
                </View>
              ) : searchQuery.trim() ? (
                <EmptyState title={`Không có dịch vụ khớp "${searchQuery.trim()}"`}>
                  <Button label="Xóa tìm kiếm" variant="secondary" onPress={() => setSearchQuery('')} />
                </EmptyState>
              ) : (
                <EmptyState
                  title="Gara chưa niêm yết bảng giá"
                  body="Gara áp dụng biểu phí chuẩn của hệ thống. Thợ sẽ báo giá sau khi kiểm tra xe."
                />
              )}
            </>
          )}

          {/* TAB 2: ĐÁNH GIÁ */}
          {activeTab === 'REVIEWS' && (
            <>
              <View style={[styles.card, styles.scoreRow]}>
                <View style={styles.scoreCol}>
                  <Txt variant="meta" tone="muted">
                    Gara và dịch vụ
                  </Txt>
                  <Txt variant="title" num>
                    {profile.avgRating ? km(Number(profile.avgRating.toFixed(1))) : '—'}
                  </Txt>
                  <StarRow value={profile.avgRating || 0} />
                </View>
                <View style={styles.scoreDivider} />
                <View style={styles.scoreCol}>
                  <Txt variant="meta" tone="muted">
                    Thợ cứu hộ
                  </Txt>
                  <Txt variant="title" num>
                    {staffAvgRating !== null ? km(Number(staffAvgRating.toFixed(1))) : '—'}
                  </Txt>
                  <StarRow value={staffAvgRating || 0} />
                </View>
              </View>

              <SegmentedControl<ReviewScope>
                value={reviewScope}
                onChange={setReviewScope}
                options={[
                  { key: 'ALL', label: 'Tất cả', count: ratings.length },
                  { key: 'GARAGE', label: 'Về gara' },
                  { key: 'STAFF', label: 'Về thợ' },
                ]}
              />

              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>
                <OptionChip label="Mọi số sao" selected={selectedStarFilter === null} onPress={() => setSelectedStarFilter(null)} />
                {[5, 4, 3, 2, 1].map((s) => (
                  <OptionChip
                    key={s}
                    label={`${s} sao`}
                    icon={Star}
                    selected={selectedStarFilter === s}
                    onPress={() => setSelectedStarFilter(selectedStarFilter === s ? null : s)}
                  />
                ))}
              </ScrollView>

              {ratingsLoading ? (
                <View style={styles.cardList}>
                  {[0, 1].map((i) => (
                    <Skeleton key={i} height={120} radius={R.card} />
                  ))}
                </View>
              ) : ratingsError ? (
                <InlineError message="Không tải được đánh giá." onRetry={reloadRatings} />
              ) : filteredRatings.length === 0 ? (
                reviewFiltered && ratings.length > 0 ? (
                  <EmptyState title="Không có đánh giá khớp bộ lọc">
                    <Button
                      label="Bỏ lọc"
                      variant="secondary"
                      onPress={() => {
                        setSelectedStarFilter(null);
                        setReviewScope('ALL');
                      }}
                    />
                  </EmptyState>
                ) : (
                  <EmptyState
                    icon={Star}
                    title="Chưa có đánh giá nào"
                    body="Đánh giá thật sẽ hiện ở đây sau khi khách hoàn tất ca cứu hộ."
                  />
                )
              ) : (
                <View style={styles.cardList}>
                  {filteredRatings.map((r, index) => {
                    const hasStaff = !!(r.staffName || r.staffComment || r.staffStars != null);
                    return (
                      <View key={r.id || index} style={styles.card}>
                        <View style={styles.reviewHead}>
                          <View style={styles.avatar}>
                            <Txt variant="label">{(r.raterName || 'K')[0].toUpperCase()}</Txt>
                          </View>
                          <View style={styles.flex1}>
                            <Txt variant="body" style={styles.semibold}>
                              {r.raterName || 'Khách hàng'}
                            </Txt>
                            <Txt variant="meta" tone="muted">
                              {r.createdAt ? new Date(r.createdAt).toLocaleDateString('vi-VN') : 'Gần đây'}
                              {r.requestCode ? ` · Đơn #${r.requestCode}` : ''}
                            </Txt>
                          </View>
                        </View>

                        {(reviewScope === 'ALL' || reviewScope === 'GARAGE') && (
                          <View style={styles.reviewPart}>
                            <View style={styles.inlineRow}>
                              <Txt variant="label" tone="muted">
                                Gara
                              </Txt>
                              <StarRow value={r.stars} size={14} />
                            </View>
                            {r.comment ? <Txt variant="body">{r.comment}</Txt> : null}
                          </View>
                        )}

                        {(reviewScope === 'ALL' || reviewScope === 'STAFF') && hasStaff && (
                          <View style={styles.reviewPart}>
                            <View style={styles.inlineRow}>
                              <Txt variant="label" tone="muted">
                                Thợ{r.staffName ? ` ${r.staffName}` : ''}
                              </Txt>
                              {r.staffStars != null ? <StarRow value={r.staffStars} size={14} /> : null}
                            </View>
                            {r.staffComment ? <Txt variant="body">{r.staffComment}</Txt> : null}
                          </View>
                        )}
                      </View>
                    );
                  })}
                </View>
              )}
            </>
          )}

          {/* TAB 3: NĂNG LỰC */}
          {activeTab === 'FACILITY' && (
            <>
              <View style={styles.card}>
                <View style={styles.facilityRow}>
                  <Users size={20} color={C.muted} strokeWidth={2.2} />
                  <Txt variant="body" style={styles.flex1}>
                    Thợ sẵn sàng
                  </Txt>
                  <Txt variant="heading" num>
                    {profile.activeStaffCount != null
                      ? `${profile.activeStaffCount}${profile.totalStaffCount != null ? ` / ${profile.totalStaffCount}` : ''}`
                      : '—'}
                  </Txt>
                </View>
                <View style={[styles.facilityRow, styles.serviceRowRule]}>
                  <Truck size={20} color={C.muted} strokeWidth={2.2} />
                  <Txt variant="body" style={styles.flex1}>
                    Xe cứu hộ sẵn sàng
                  </Txt>
                  <Txt variant="heading" num>
                    {hasVehicleCount
                      ? `${readyVehicleCount}${profile.rescueVehicleCount != null ? ` / ${profile.rescueVehicleCount}` : ''}`
                      : '—'}
                  </Txt>
                </View>
                <View style={[styles.facilityRow, styles.serviceRowRule]}>
                  <Calendar size={20} color={C.muted} strokeWidth={2.2} />
                  <Txt variant="body" style={styles.flex1}>
                    Tham gia SRAS từ
                  </Txt>
                  <Txt variant="heading" num>
                    {profile.memberSince ? new Date(profile.memberSince).toLocaleDateString('vi-VN') : '—'}
                  </Txt>
                </View>
              </View>

              <View style={styles.card}>
                <Txt variant="heading">Cần hỏi gara trước khi gửi?</Txt>
                <Txt variant="body" tone="muted">
                  Gọi trực tiếp để trao đổi về tình trạng xe của bạn.
                </Txt>
                <Button
                  label={garagePhone ? `Gọi ${garagePhone}` : 'Gara chưa có số điện thoại'}
                  icon={Phone}
                  variant="secondary"
                  onPress={handleCallHotline}
                  disabled={!garagePhone}
                />
              </View>
            </>
          )}
        </View>
      </ScrollView>

      <StickyActionBar
        hint={
          lowBalance
            ? 'Gara chưa đủ điều kiện nhận ca mới. Hãy chọn gara khác.'
            : `Phí di chuyển & kiểm tra: ${feeText}`
        }
        hintTone={lowBalance ? 'warning' : 'muted'}
      >
        <Button
          label={ctaLabel}
          variant={isAvail ? 'primary' : 'secondary'}
          onPress={handleSelectAndOrder}
          disabled={lowBalance}
          busy={submitting}
          busyLabel="Đang gửi..."
        />
      </StickyActionBar>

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
        onClose={() => setShowPhoneVerifyModal(false)}
        onSuccess={() => {
          setShowPhoneVerifyModal(false);
          executeBooking();
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.ground },
  flex1: { flex: 1 },
  semibold: { fontWeight: '600' },
  pressed: { backgroundColor: C.sunken },
  centerContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: S.md,
    backgroundColor: C.ground,
    padding: LAYOUT.gutter,
  },

  safeHeader: { backgroundColor: C.surface, borderBottomWidth: 1, borderBottomColor: C.border },
  header: { flexDirection: 'row', alignItems: 'center', gap: S.sm, paddingHorizontal: S.sm, minHeight: 56 },
  iconBtn: {
    width: HIT.min,
    height: HIT.min,
    borderRadius: R.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },

  scrollContent: { paddingBottom: S.xxl },
  cover: { width: '100%', height: 180, backgroundColor: C.sunken },

  infoBlock: { padding: LAYOUT.gutter, gap: S.md, backgroundColor: C.surface },
  pillRow: { flexDirection: 'row', flexWrap: 'wrap', gap: S.sm },
  addressRow: { flexDirection: 'row', alignItems: 'flex-start', gap: S.sm },
  addressIcon: { marginTop: 2 },
  inlineRow: { flexDirection: 'row', alignItems: 'center', gap: S.xs + 2 },

  kpiBox: { borderWidth: 1, borderColor: C.border, borderRadius: R.card },
  kpiRow: { flexDirection: 'row' },
  kpiRowBottom: { borderTopWidth: 1, borderTopColor: C.border },
  kpiCell: { flex: 1, paddingVertical: S.md, paddingHorizontal: S.lg, gap: 2 },
  kpiCellRight: { borderLeftWidth: 1, borderLeftColor: C.border },

  tabsWrap: { paddingHorizontal: LAYOUT.gutter, paddingTop: S.lg, paddingBottom: S.sm },
  tabContent: { paddingHorizontal: LAYOUT.gutter, paddingTop: S.sm, gap: S.lg },

  card: {
    backgroundColor: C.surface,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: R.card,
    padding: LAYOUT.cardPad,
    gap: S.md,
  },
  cardList: { gap: S.md },
  feeRow: { flexDirection: 'row', alignItems: 'center', gap: S.md },

  searchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.sm,
    backgroundColor: C.surface,
    borderWidth: 1.5,
    borderColor: C.border,
    borderRadius: R.field,
    paddingLeft: S.md,
    paddingRight: S.xs,
    minHeight: 52,
  },
  searchInput: { flex: 1, ...INPUT_TEXT, paddingVertical: S.sm },
  sectionHeadRow: { flexDirection: 'row', alignItems: 'center', gap: S.sm },

  accordion: { backgroundColor: C.surface, borderWidth: 1, borderColor: C.border, borderRadius: R.card, overflow: 'hidden' },
  accordionHead: { flexDirection: 'row', alignItems: 'center', gap: S.md, paddingHorizontal: LAYOUT.cardPad, minHeight: 60 },
  accordionBody: { paddingHorizontal: LAYOUT.cardPad, paddingBottom: S.sm, borderTopWidth: 1, borderTopColor: C.rule },
  serviceRow: { flexDirection: 'row', alignItems: 'flex-start', gap: S.md, paddingVertical: S.md },
  serviceRowRule: { borderTopWidth: 1, borderTopColor: C.rule },
  price: { fontWeight: '600', textAlign: 'right', maxWidth: '45%' },

  scoreRow: { flexDirection: 'row', alignItems: 'stretch' },
  scoreCol: { flex: 1, alignItems: 'center', gap: S.xs },
  scoreDivider: { width: 1, backgroundColor: C.border },
  chipRow: { gap: S.sm },

  reviewHead: { flexDirection: 'row', alignItems: 'center', gap: S.md },
  avatar: {
    width: 40,
    height: 40,
    borderRadius: R.pill,
    backgroundColor: C.sunken,
    alignItems: 'center',
    justifyContent: 'center',
  },
  reviewPart: { gap: S.xs },

  facilityRow: { flexDirection: 'row', alignItems: 'center', gap: S.md, minHeight: 48 },
});
