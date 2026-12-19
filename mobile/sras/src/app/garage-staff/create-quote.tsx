import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  View,
  StyleSheet,
  ScrollView,
  Image,
  TextInput,
  ActivityIndicator,
  Platform,
  Alert,
  StatusBar,
  Pressable,
  KeyboardAvoidingView,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter, useLocalSearchParams } from 'expo-router';
import * as ImagePicker from 'expo-image-picker';
import {
  Search,
  Camera,
  Check,
  ChevronLeft,
  ChevronDown,
  ChevronUp,
  AlertCircle,
  X,
  ShieldCheck,
  FileText,
  RotateCcw,
  Bike,
  Car,
  Send,
  SearchX,
} from 'lucide-react-native';
import { rescueApi, RescueRequestDto } from '../../api/rescueApi';
import { garageApi } from '../../api/garageApi';
import { resolveFileUrl } from '../../api/axiosClient';
import { formatVnd } from '../../utils/rescueFee';
import {
  Button,
  Dialog,
  EmptyState,
  ErrorState,
  FeeBreakdown,
  Notice,
  OptionChip,
  QuantityStepper,
  SectionHeader,
  Skeleton,
  StatusPill,
  StickyActionBar,
  TripProgress,
  Txt,
  type MoneyLine,
} from '../../components/rescue';
import { C, HIT, INPUT_TEXT, LAYOUT, R, S } from '../../theme/tokens';

// Số ảnh hiện trường tối đa cho một báo giá (backend cũng chặn ở MAX_QUOTE_PHOTOS).
const MAX_QUOTE_PHOTOS = 3;

/** Ảnh hiện trường: uri để hiển thị; url là đường dẫn trên server (có sau khi tải lên xong). */
type QuotePhoto = { key: string; uri: string; url?: string; uploading?: boolean };

const toQuotePhotos = (paths?: string[] | null): QuotePhoto[] =>
  (paths || []).slice(0, MAX_QUOTE_PHOTOS).map((p) => ({ key: p, uri: resolveFileUrl(p) ?? p, url: p }));

// Hiện số tiền đang gõ có dấu chấm phân cách (300000 → 300.000) để thợ đọc đúng trước khi gửi khách.
const groupThousands = (digits: string) => digits.replace(/\B(?=(\d{3})+(?!\d))/g, '.');

export interface ServiceItem {
  id: number;
  name: string;
  price: number;
  minPrice?: number;
  maxPrice?: number;
  selected: boolean;
  quantity?: number;
  code?: string;
  categoryId?: number;
  categoryName?: string;
  categoryVehicleType?: string;
  unit?: string;
  itemType?: 'LABOR' | 'PART' | string;
  unitLabel?: string;
  availableQty?: number | null;
  onHandQty?: number | null;
  reservedQty?: number | null;
  minStockQty?: number | null;
  lowStock?: boolean;
  outOfStock?: boolean;
}

export interface CategoryGroup {
  id: number;
  name: string;
  code?: string;
  services: ServiceItem[];
  selectedCount: number;
}

// Gợi ý giá nhanh cho mục sửa chữa đơn giản tại chỗ
const QUICK_PRICES = [30000, 50000, 100000, 150000, 200000];

export default function CreateQuoteScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ id?: string }>();
  const requestId = params.id ? parseInt(params.id, 10) : NaN;

  const [job, setJob] = useState<RescueRequestDto | null>(null);
  const [loading, setLoading] = useState(true);
  // Chỉ để hiển thị (DS-STA-02): tải đơn lỗi thì hiện "Thử lại" thay vì dữ liệu mặc định.
  const [loadError, setLoadError] = useState(false);
  const [loadingServices, setLoadingServices] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedFilterChip, setSelectedFilterChip] = useState<'ALL' | 'SELECTED' | number>('ALL');

  // Ảnh minh chứng hiện trường
  const [photos, setPhotos] = useState<QuotePhoto[]>([]);
  const uploadingPhoto = photos.some((p) => p.uploading);
  const canAddPhoto = photos.length < MAX_QUOTE_PHOTOS;

  // Mốc tính giờ ở hiện trường khi đơn chưa có arrivedAt
  const [mountedAt] = useState<number>(() => Date.now());

  // Danh sách danh mục & dịch vụ
  const [categories, setCategories] = useState<any[]>([]);
  const [services, setServices] = useState<ServiceItem[]>([]);
  // Lưu trạng thái đóng/mở từng danh mục (mặc định mở tất cả hoặc danh mục đầu)
  const [expandedCats, setExpandedCats] = useState<Record<number, boolean>>({});

  // ── PHẦN SỬA CHỮA ĐƠN GIẢN / NGOÀI DANH MỤC ──
  const [hasCustomRepair, setHasCustomRepair] = useState(false);
  const [customName, setCustomName] = useState('');
  const [customPrice, setCustomPrice] = useState('');
  const [customNote, setCustomNote] = useState('');

  // ── ĐỀ XUẤT KÉO XE VỀ GARAGE ──
  const [isTowing, setIsTowing] = useState(false);
  const [towingFeeInput, setTowingFeeInput] = useState('');
  const [towingReason, setTowingReason] = useState('');

  // Gợi ý phí kéo xe nhanh
  const QUICK_TOWING_PRICES = [200000, 300000, 400000, 500000];

  // ── MODAL POPUP XÁC NHẬN / THÔNG BÁO THẨM MỸ CAO ──
  const [confirmQuoteModalVisible, setConfirmQuoteModalVisible] = useState(false);
  const [warnModal, setWarnModal] = useState<{
    visible: boolean;
    title: string;
    message: string;
    type?: 'warn' | 'error';
  }>({ visible: false, title: '', message: '' });
  const [preparedItems, setPreparedItems] = useState<any[]>([]);

  const formatTimeSmart = (dateStr?: string | null): string => {
    if (!dateStr) return '';
    try {
      const d = new Date(dateStr);
      if (isNaN(d.getTime())) return '';
      const hours = String(d.getHours()).padStart(2, '0');
      const minutes = String(d.getMinutes()).padStart(2, '0');
      const curr = new Date();
      const isSameDay =
        d.getDate() === curr.getDate() &&
        d.getMonth() === curr.getMonth() &&
        d.getFullYear() === curr.getFullYear();
      if (isSameDay) {
        return `${hours}:${minutes}`;
      }
      const day = String(d.getDate()).padStart(2, '0');
      const month = String(d.getMonth() + 1).padStart(2, '0');
      return `${hours}:${minutes} (${day}/${month})`;
    } catch {
      return '';
    }
  };

  // Ref lưu ID đơn trước đó để phát hiện khi chuyển đơn mới
  const lastLoadedRequestIdRef = useRef<number | null>(null);

  // Hàm làm mới toàn bộ bảng biểu báo giá sạch sẽ
  const resetQuoteForm = useCallback(() => {
    // 1. Reset mảng dịch vụ: bỏ chọn tất cả và khôi phục giá mặc định
    setServices((prev) =>
      prev.map((s) => ({
        ...s,
        selected: false,
        price: s.minPrice || s.price,
      }))
    );
    // 2. Reset phần sửa chữa ngoài danh mục
    setHasCustomRepair(false);
    setCustomName('');
    setCustomPrice('');
    setCustomNote('');
    // 3. Reset đề xuất kéo xe về garage
    setIsTowing(false);
    setTowingFeeInput('');
    setTowingReason('');
    // 4. Reset ảnh minh chứng hiện trường
    setPhotos([]);
    // 5. Reset tìm kiếm & các mục chuẩn bị
    setSearchQuery('');
    setSelectedFilterChip('ALL');
    setPreparedItems([]);
    // 6. Reset các modal
    setConfirmQuoteModalVisible(false);
    setWarnModal({ visible: false, title: '', message: '' });
  }, []);

  // Xác nhận làm mới bằng Alert
  const handleConfirmResetForm = () => {
    Alert.alert(
      'Làm mới biểu mẫu',
      'Bạn có chắc chắn muốn xóa trắng toàn bộ lựa chọn và thông tin báo giá hiện tại để nhập lại từ đầu không?',
      [
        { text: 'Hủy', style: 'cancel' },
        { text: 'Xóa trắng', style: 'destructive', onPress: resetQuoteForm },
      ]
    );
  };

  // 1. Tải thông tin đơn cứu hộ & TỰ ĐỘNG RESET BẢNG BIỂU KHI VÀO ĐƠN MỚI
  useEffect(() => {
    if (Number.isNaN(requestId)) {
      setLoading(false);
      return;
    }

    // Nếu ID đơn khác ID đơn trước đó (chuyển đơn mới trong cùng phiên đăng nhập) -> Xóa trắng form ngay
    if (lastLoadedRequestIdRef.current !== requestId) {
      resetQuoteForm();
      lastLoadedRequestIdRef.current = requestId;
    }

    let alive = true;
    (async () => {
      try {
        setLoading(true);
        const res = await rescueApi.getOne(requestId);
        if (alive) {
          setJob(res);
          setLoadError(false);
          // Chỉ lấy ảnh minh chứng do nhân viên đã chụp tại hiện trường (diagnosisPhotos),
          // KHÔNG lấy ảnh sự cố khách gửi ban đầu / gửi AI phân tích (res.photos / res.customerPhotos).
          setPhotos(toQuotePhotos(res?.diagnosisPhotos));
        }
      } catch (e) {
        console.warn('Lỗi tải thông tin ca cứu hộ:', e);
        if (alive) setLoadError(true);
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
      // Dọn dẹp reset form khi rời khỏi màn hình
      resetQuoteForm();
    };
  }, [requestId, resetQuoteForm]);

  // Nút "Thử lại" khi tải đơn lỗi: gọi lại đúng API chi tiết đơn, nạp lại ảnh hiện trường như lần đầu.
  const reloadJob = async () => {
    if (Number.isNaN(requestId)) return;
    try {
      setLoading(true);
      const res = await rescueApi.getOne(requestId);
      setJob(res);
      setLoadError(false);
      setPhotos(toQuotePhotos(res?.diagnosisPhotos));
    } catch {
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  };

  // 2. Tải Danh mục và Dịch vụ từ hệ thống
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        setLoadingServices(true);

        const garageId = job?.garage?.id;

        // Tải danh mục và dịch vụ của gara
        const [catsRes, srvRes, garageSrvRes] = await Promise.all([
          garageApi.listCategories().catch(() => []),
          garageApi.listServices().catch(() => []),
          garageId
            ? garageApi.getPublicServices(garageId).catch(() => [])
            : garageApi.listGarageServices().catch(() => []),
        ]);

        if (!alive) return;

        const rawCategories: any[] = Array.isArray(catsRes) ? catsRes : [];
        const rawServices: any[] = (Array.isArray(garageSrvRes) && garageSrvRes.length > 0)
          ? garageSrvRes
          : (Array.isArray(srvRes) ? srvRes : []);

        const targetVeh = job?.vehicleType ? String(job.vehicleType).toUpperCase() : null;

        // Lọc danh mục theo loại xe của khách:
        // Nếu là MOTORBIKE: loại bỏ các danh mục dành riêng cho Ô tô (CAR hoặc tên có "(Ô Tô)", "(Ô tô)")
        // Nếu là CAR: loại bỏ các danh mục dành riêng cho Xe máy (MOTORBIKE hoặc tên có "(Xe máy)")
        const filteredCategories = rawCategories.filter((cat: any) => {
          if (cat.isActive === false) return false;
          const catVeh = cat.vehicleType ? String(cat.vehicleType).toUpperCase() : null;
          const catNameLower = (cat.name || '').toLowerCase();

          if (targetVeh === 'MOTORBIKE') {
            if (catVeh === 'CAR') return false;
            if (catNameLower.includes('(ô tô)') || catNameLower.includes('(ô to)') || catNameLower.includes('(xe hơi)') || catNameLower.includes('(xe tải)')) return false;
          } else if (targetVeh === 'CAR') {
            if (catVeh === 'MOTORBIKE') return false;
            if (catNameLower.includes('(xe máy)') || catNameLower.includes('(xe may)') || catNameLower.includes('(xe mô tô)')) return false;
          }
          return true;
        });

        setCategories(filteredCategories);

        if (rawServices.length > 0) {
          // CHỈ LẤY DỊCH VỤ GARA ĐÃ BẬT (isActive !== false)
          // VÀ PHÙ HỢP VỚI LOẠI XE CỦA KHÁCH
          const activeServices = rawServices.filter((item: any) => {
            // Chỉ lấy dịch vụ đang bật
            if (item.isActive === false) return false;

            const nameLower = (item.serviceName || item.name || '').toLowerCase();
            const srvVeh = (item.categoryVehicleType || item.vehicleType || '').toUpperCase();

            if (targetVeh === 'MOTORBIKE') {
              if (srvVeh === 'CAR') return false;
              if (nameLower.includes('(ô tô)') || nameLower.includes('(ô to)') || nameLower.includes('(xe hơi)') || nameLower.includes('(xe tải)')) return false;
            } else if (targetVeh === 'CAR') {
              if (srvVeh === 'MOTORBIKE') return false;
              if (nameLower.includes('(xe máy)') || nameLower.includes('(xe may)') || nameLower.includes('(xe mô tô)')) return false;
            }

            return true;
          });

          const mapped: ServiceItem[] = activeServices.map((item: any) => {
            const name = item.serviceName || item.name || 'Dịch vụ sửa chữa';
            const price = item.price || item.minPrice || item.maxPrice || 200000;
            return {
              id: item.serviceId || item.id,
              name,
              price,
              minPrice: item.minPrice,
              maxPrice: item.maxPrice,
              selected: false,
              quantity: 1,
              code: item.serviceCode || item.code,
              categoryId: item.categoryId || (item.category ? item.category.id : undefined),
              categoryName: item.categoryName || (item.category ? item.category.name : undefined),
              categoryVehicleType: item.categoryVehicleType,
              unit: item.unit,
              itemType: item.itemType || 'LABOR',
              unitLabel: item.unitLabel || 'Cái',
              availableQty: item.availableQty,
              onHandQty: item.onHandQty,
              reservedQty: item.reservedQty,
              minStockQty: item.minStockQty,
              lowStock: item.lowStock,
              outOfStock: item.outOfStock,
            };
          });

          setServices(mapped);
        } else {
          setServices([]);
        }
      } catch (err) {
        console.warn('Lỗi tải danh mục/dịch vụ:', err);
      } finally {
        if (alive) setLoadingServices(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [job?.garage?.id, job?.vehicleType]);

  // Toggle chọn dịch vụ (có kiểm tra tồn kho khả dụng đối với Phụ tùng)
  const toggleService = (id: number) => {
    const target = services.find((s) => s.id === id);
    if (
      target &&
      !target.selected &&
      target.itemType === 'PART' &&
      (target.outOfStock || (target.availableQty !== null && target.availableQty !== undefined && target.availableQty <= 0))
    ) {
      setWarnModal({
        visible: true,
        title: 'Phụ tùng đã hết trong kho gara',
        message: `Mặt hàng "${target.name}" hiện đã hết tồn kho khả dụng (Tồn thực tế: ${target.onHandQty ?? 0}, Đang giữ cho đơn khác: ${target.reservedQty ?? 0}). Báo chủ gara nhập kho trước khi báo giá hạng mục này.`,
        type: 'error',
      });
      return;
    }

    setServices((prev) =>
      prev.map((s) => (s.id === id ? { ...s, selected: !s.selected, quantity: 1 } : s))
    );
  };

  // Tăng / giảm số lượng phụ tùng (giới hạn không vượt quá tồn kho khả dụng)
  const changeServiceQuantity = (id: number, delta: number) => {
    setServices((prev) =>
      prev.map((s) => {
        if (s.id !== id) return s;
        const curQty = s.quantity || 1;
        const maxQty =
          s.itemType === 'PART' && s.availableQty != null && s.availableQty > 0
            ? s.availableQty
            : 20;
        const nextQty = Math.max(1, Math.min(maxQty, curQty + delta));
        if (curQty + delta > maxQty) {
          setWarnModal({
            visible: true,
            title: 'Vượt quá số lượng tồn kho',
            message: `Kho gara hiện chỉ còn tối đa ${maxQty} ${s.unitLabel || 'Cái'} "${s.name}" khả dụng.`,
            type: 'warn',
          });
        }
        return { ...s, quantity: nextQty };
      })
    );
  };

  // Toggle mở/thu gọn danh mục
  const toggleCategory = (catId: number) => {
    setExpandedCats((prev) => ({
      ...prev,
      [catId]: !prev[catId],
    }));
  };

  // Mở/thu gọn tất cả
  const toggleAllCategories = (open: boolean) => {
    const next: Record<number, boolean> = {};
    categoryGroups.forEach((g) => {
      next[g.id] = open;
    });
    setExpandedCats(next);
  };

  // Gom nhóm danh sách dịch vụ theo Category
  const categoryGroups = useMemo<CategoryGroup[]>(() => {
    const groupsMap = new Map<number, CategoryGroup>();

    // 1. Khởi tạo nhóm từ categories có sẵn
    if (categories.length > 0) {
      categories.forEach((c: any) => {
        groupsMap.set(c.id, {
          id: c.id,
          name: c.name || 'Danh mục',
          code: c.code,
          services: [],
          selectedCount: 0,
        });
      });
    }

    // 2. Gom dịch vụ vào các nhóm
    const uncatServices: ServiceItem[] = [];
    services.forEach((s) => {
      if (s.categoryId && groupsMap.has(s.categoryId)) {
        const group = groupsMap.get(s.categoryId)!;
        group.services.push(s);
        if (s.selected) group.selectedCount += 1;
      } else if (s.categoryName) {
        // Nhóm theo tên nếu chưa có ID
        const syntheticId = Math.abs(s.categoryName.split('').reduce((acc, c) => acc + c.charCodeAt(0), 0));
        if (!groupsMap.has(syntheticId)) {
          groupsMap.set(syntheticId, {
            id: syntheticId,
            name: s.categoryName,
            services: [],
            selectedCount: 0,
          });
        }
        const g = groupsMap.get(syntheticId)!;
        g.services.push(s);
        if (s.selected) g.selectedCount += 1;
      } else {
        uncatServices.push(s);
      }
    });

    // 3. Nếu có dịch vụ không thuộc danh mục nào, thêm nhóm "Dịch vụ khác"
    if (uncatServices.length > 0) {
      groupsMap.set(9999, {
        id: 9999,
        name: 'Dịch vụ khác',
        services: uncatServices,
        selectedCount: uncatServices.filter((s) => s.selected).length,
      });
    }

    // CHỈ GIỮ CÁC NHÓM CÓ ÍT NHẤT 1 DỊCH VỤ ĐÃ BẬT
    return Array.from(groupsMap.values()).filter((g) => g.services.length > 0);
  }, [categories, services]);

  // Tự động mở danh mục liên quan đến triệu chứng hoặc danh mục đầu tiên
  useEffect(() => {
    if (categoryGroups.length > 0) {
      const initial: Record<number, boolean> = {};
      const symptomLower = (job?.symptom || '').toLowerCase();

      let matchedAny = false;
      categoryGroups.forEach((g) => {
        const catNameLower = g.name.toLowerCase();
        const isMatchedSymptom =
          (symptomLower.includes('bình') || symptomLower.includes('ắc quy') || symptomLower.includes('đề')) &&
          (catNameLower.includes('ắc quy') || catNameLower.includes('điện')) ||
          (symptomLower.includes('lốp') || symptomLower.includes('bánh') || symptomLower.includes('thủng') || symptomLower.includes('xẹp') || symptomLower.includes('ruột')) &&
          (catNameLower.includes('lốp') || catNameLower.includes('bánh') || catNameLower.includes('ruột')) ||
          (symptomLower.includes('xăng') || symptomLower.includes('chết máy') || symptomLower.includes('động cơ')) &&
          (catNameLower.includes('động cơ') || catNameLower.includes('máy') || catNameLower.includes('nhiên liệu'));

        if (isMatchedSymptom) {
          initial[g.id] = true;
          matchedAny = true;
        } else {
          initial[g.id] = g.selectedCount > 0;
        }
      });

      if (!matchedAny && categoryGroups.length > 0) {
        initial[categoryGroups[0].id] = true;
      }
      setExpandedCats(initial);
    }
  }, [categoryGroups, job?.symptom]);

  // Lọc theo bộ lọc chip & từ khoá tìm kiếm
  const filteredGroups = useMemo(() => {
    let result = categoryGroups;

    // 1. Lọc theo Chip filter
    if (selectedFilterChip === 'SELECTED') {
      result = result
        .map((group) => ({
          ...group,
          services: group.services.filter((s) => s.selected),
        }))
        .filter((g) => g.services.length > 0);
    } else if (typeof selectedFilterChip === 'number') {
      result = result.filter((g) => g.id === selectedFilterChip);
    }

    // 2. Lọc theo Từ khoá tìm kiếm
    const q = searchQuery.trim().toLowerCase();
    if (q) {
      result = result
        .map((group) => {
          const matchServices = group.services.filter(
            (s) =>
              s.name.toLowerCase().includes(q) ||
              (s.code && s.code.toLowerCase().includes(q))
          );
          return {
            ...group,
            services: matchServices,
          };
        })
        .filter((g) => g.services.length > 0);
    }

    return result;
  }, [categoryGroups, selectedFilterChip, searchQuery]);

  // Kiểm tra xem tất cả danh mục đang mở hay không
  const isAllExpanded = useMemo(() => {
    if (!filteredGroups || filteredGroups.length === 0) return false;
    return filteredGroups.every((g) => !!expandedCats[g.id]);
  }, [filteredGroups, expandedCats]);

  // Chụp ảnh trực tiếp bằng Camera
  const handleTakePhoto = async () => {
    if (!canAddPhoto) {
      Alert.alert('Đủ ảnh rồi', `Mỗi báo giá gửi tối đa ${MAX_QUOTE_PHOTOS} ảnh. Xoá bớt một ảnh để chụp ảnh khác.`);
      return;
    }
    try {
      const { status } = await ImagePicker.requestCameraPermissionsAsync();
      if (status !== 'granted') {
        Alert.alert(
          'Cần quyền máy ảnh',
          'Vui lòng cấp quyền truy cập Camera để chụp ảnh minh chứng hiện trường trực tiếp.'
        );
        return;
      }
      const res = await ImagePicker.launchCameraAsync({
        allowsEditing: true,
        quality: 0.8,
      });
      if (!res.canceled && res.assets[0]?.uri) {
        const uri = res.assets[0].uri;
        const key = uri;
        setPhotos((prev) =>
          prev.length >= MAX_QUOTE_PHOTOS ? prev : [...prev, { key, uri, uploading: true }]
        );
        uploadEvidencePhoto(key, uri);
      }
    } catch (err) {
      console.warn('Lỗi khi mở camera:', err);
      Alert.alert('Lỗi máy ảnh', 'Không thể khởi động camera. Vui lòng thử lại.');
    }
  };

  // Tải ảnh lên ngay khi chụp; lỗi thì để trống url, lúc gửi báo giá sẽ thử tải lại.
  const uploadEvidencePhoto = async (key: string, uri: string) => {
    let url: string | undefined;
    try {
      url = await rescueApi.uploadPhoto(uri);
    } catch (err) {
      console.warn('Lỗi tải ảnh lên server:', err);
    }
    setPhotos((prev) => prev.map((p) => (p.key === key ? { ...p, url, uploading: false } : p)));
  };

  const removePhoto = (key: string) => setPhotos((prev) => prev.filter((p) => p.key !== key));

  // Loại phương tiện của khách yêu cầu
  const isMotorbike = job?.vehicleType ? String(job.vehicleType).toUpperCase() === 'MOTORBIKE' : false;
  const isCar = job?.vehicleType ? String(job.vehicleType).toUpperCase() === 'CAR' : false;

  // Tính tổng chi phí
  const selectedServices = services.filter((s) => s.selected);
  const totalCatalogPrice = selectedServices.reduce((acc, s) => acc + s.price * (s.quantity || 1), 0);

  // Phí sửa chữa đơn giản ngoài danh mục
  const customPriceNum = hasCustomRepair && customPrice.trim()
    ? parseInt(customPrice.replace(/\D/g, ''), 10) || 0
    : 0;

  const totalRepairPrice = totalCatalogPrice + customPriceNum;

  // Phí kéo xe về garage (chỉ tính khi nhân viên chọn đề xuất kéo về garage; sửa tại chỗ luôn = 0)
  const towingFeeNum = isTowing
    ? (parseInt(towingFeeInput.replace(/\D/g, ''), 10) || 0)
    : 0;

  // Phí kiểm tra / cứu hộ ban đầu và tổng chi phí dự kiến
  const baseRescueFee = job?.rescueFee ?? (job?.vehicleType === 'CAR' ? 50000 : 30000);
  const grandTotal = baseRescueFee + towingFeeNum + totalRepairPrice;
  const hasPaidDeposit = Boolean(
    job?.depositRequired &&
      (job?.depositStatus === 'PAID' || job?.depositStatus === 'TRANSFERRED_TO_GARAGE')
  );
  const depositDeduction = hasPaidDeposit ? (job?.depositAmount || 50000) : 0;
  const payableTotal = Math.max(0, grandTotal - depositDeduction);

  // Gửi báo giá tới khách hàng
  const handleSendQuote = async () => {
    if (uploadingPhoto) {
      setWarnModal({
        visible: true,
        title: 'Ảnh đang tải lên',
        message: 'Chờ ảnh hiện trường tải xong rồi gửi báo giá.',
        type: 'warn',
      });
      return;
    }
    if (photos.length === 0) {
      setWarnModal({
        visible: true,
        title: 'Chưa có ảnh minh chứng',
        message: 'Chụp ảnh xe của khách trước khi gửi báo giá.',
        type: 'warn',
      });
      return;
    }

    // Kiểm tra tính hợp lệ khi đề xuất kéo xe về garage
    if (isTowing) {
      if (!towingReason.trim()) {
        setWarnModal({
          visible: true,
          title: 'Thiếu lý do kéo xe',
          message: 'Nhập lý do vì sao xe cần kéo về gara để khách hiểu trước khi đồng ý.',
          type: 'warn',
        });
        return;
      }
      if (towingFeeNum <= 0) {
        setWarnModal({
          visible: true,
          title: 'Thiếu phí kéo xe',
          message: 'Nhập phí kéo xe về gara.',
          type: 'warn',
        });
        return;
      }
    }

    // Chuẩn bị danh sách dịch vụ
    const finalItems: any[] = [...selectedServices];
    if (hasCustomRepair && (customName.trim() || customPriceNum > 0)) {
      finalItems.push({
        id: 0,
        name: customName.trim() || 'Sửa chữa / Xử lý tại chỗ',
        price: customPriceNum,
        quantity: 1,
        amount: customPriceNum,
        note: customNote.trim() || undefined,
      });
    }
    setPreparedItems(finalItems);
    setConfirmQuoteModalVisible(true);
  };

  const executeSendQuote = async () => {
    try {
      setSubmitting(true);
      // Ảnh nào tải lên lỗi lúc chụp thì tải lại; vẫn lỗi thì dừng để thợ không gửi thiếu ảnh.
      const photoUrls: string[] = [];
      for (const p of photos) {
        if (p.url) {
          photoUrls.push(p.url);
          continue;
        }
        try {
          const url = await rescueApi.uploadPhoto(p.uri);
          setPhotos((prev) => prev.map((x) => (x.key === p.key ? { ...x, url } : x)));
          photoUrls.push(url);
        } catch (upErr) {
          console.warn('Lỗi upload ảnh minh chứng:', upErr);
          setConfirmQuoteModalVisible(false);
          setWarnModal({
            visible: true,
            title: 'Không tải được ảnh',
            message: 'Có ảnh hiện trường chưa tải lên được. Kiểm tra mạng rồi gửi lại.',
            type: 'warn',
          });
          return;
        }
      }

      const finalItems = preparedItems.length > 0 ? preparedItems : [...selectedServices];

      if (Number.isFinite(requestId)) {
        await rescueApi.submitQuote(requestId, {
          photoUrls,
          repairFee: totalRepairPrice,
          inspectionFee: baseRescueFee,
          rescueFee: baseRescueFee,
          towingFee: towingFeeNum,
          quoteType: isTowing ? 'TOW' : 'ONSITE',
          isTowing: isTowing,
          towingReason: isTowing ? towingReason.trim() : undefined,
          repairItems: finalItems,
        });
      }

      setConfirmQuoteModalVisible(false);
      resetQuoteForm();
      router.replace('/garage-staff/home');
    } catch (e: any) {
      setConfirmQuoteModalVisible(false);
      setWarnModal({
        visible: true,
        title: 'Lỗi gửi báo giá',
        message: e?.message || 'Chưa gửi được báo giá. Kiểm tra kết nối mạng rồi thử lại.',
        type: 'error',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const vehicleLabel = isMotorbike ? 'Xe máy' : isCar ? 'Ô tô' : 'Xe';
  const vehicleNoun = isMotorbike ? 'xe máy' : isCar ? 'ô tô' : 'xe này';
  const arrivedStartMs = job?.arrivedAt ? new Date(job.arrivedAt).getTime() : mountedAt;
  const goBack = () => {
    resetQuoteForm();
    router.back();
  };

  // Bảng tiền (DS-CMP-15): không đánh số dòng, tổng là số to nhất của khối.
  const feeLines: MoneyLine[] = [{ label: 'Phí di chuyển & kiểm tra', amount: baseRescueFee }];
  if (towingFeeNum > 0) feeLines.push({ label: 'Phí kéo xe về gara', amount: towingFeeNum });
  if (totalCatalogPrice > 0) {
    feeLines.push({
      label: isTowing ? 'Dịch vụ sửa chữa (dự kiến)' : 'Dịch vụ sửa chữa',
      sub: `${selectedServices.length} hạng mục`,
      amount: totalCatalogPrice,
    });
  }
  if (customPriceNum > 0) {
    feeLines.push({
      label: customName.trim() || (isTowing ? 'Hạng mục bổ sung (dự kiến)' : 'Xử lý tại chỗ'),
      amount: customPriceNum,
    });
  }
  if (hasPaidDeposit) {
    feeLines.push({ label: 'Tạm tính', sub: 'Gara nhận đủ số này', amount: grandTotal });
    feeLines.push({ label: 'Tiền cọc khách đã đặt', amount: depositDeduction, deduct: true });
  }
  const totalLabel = hasPaidDeposit ? 'Khách cần trả thêm' : isTowing ? 'Tổng dự kiến' : 'Tổng khách trả';

  // Bảng tóm tắt trong hộp xác nhận: gộp sửa chữa thành một dòng như phiếu khách nhận.
  const confirmLines: MoneyLine[] = [{ label: 'Phí di chuyển & kiểm tra', amount: baseRescueFee }];
  if (towingFeeNum > 0) confirmLines.push({ label: 'Phí kéo xe về gara', amount: towingFeeNum });
  confirmLines.push({
    label: isTowing ? 'Sửa chữa & phụ tùng (dự kiến)' : 'Sửa chữa & phụ tùng',
    amount: totalRepairPrice,
  });
  if (hasPaidDeposit) {
    confirmLines.push({ label: 'Tổng giá trị đơn', amount: grandTotal });
    confirmLines.push({ label: 'Tiền cọc khách đã đặt', amount: depositDeduction, deduct: true });
  }

  const header = (
    <SafeAreaView edges={['top']} style={styles.headerSafe}>
      <View style={styles.header}>
        <Pressable
          onPress={goBack}
          style={({ pressed }) => [styles.iconBtn, pressed && { backgroundColor: C.sunken }]}
          accessibilityRole="button"
          accessibilityLabel="Quay lại"
        >
          <ChevronLeft size={24} color={C.ink} strokeWidth={2.4} />
        </Pressable>
        <View style={styles.flex}>
          <Txt variant="heading" accessibilityRole="header">
            Lập báo giá
          </Txt>
          <Txt variant="meta" tone="muted" num numberOfLines={1}>
            {job?.code ? `Đơn #${job.code}` : `Đơn #${requestId || '—'}`}
          </Txt>
        </View>
        <Button label="Làm lại" icon={RotateCcw} variant="ghost" size="md" fullWidth={false} onPress={handleConfirmResetForm} />
      </View>
    </SafeAreaView>
  );

  // Đang tải đơn: giữ khung, không hiện dữ liệu mặc định giả (DS-STF-07)
  if (loading && !job) {
    return (
      <View style={styles.root}>
        <StatusBar barStyle="dark-content" />
        {header}
        <View style={styles.body} accessibilityLabel="Đang tải đơn">
          <Skeleton height={96} radius={R.card} />
          <Skeleton width="45%" height={20} />
          <Skeleton height={180} radius={R.field} />
          <Skeleton height={140} radius={R.card} />
        </View>
      </View>
    );
  }

  if (!job && loadError) {
    return (
      <View style={styles.root}>
        <StatusBar barStyle="dark-content" />
        {header}
        <ErrorState title="Không tải được đơn" onRetry={reloadJob} retrying={loading} />
      </View>
    );
  }

  return (
    <View style={styles.root}>
      <StatusBar barStyle="dark-content" />
      {header}

      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView
          style={styles.flex}
          contentContainerStyle={styles.body}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {/* Xe & hiện trường */}
          <View style={styles.card}>
            <TripProgress status={job?.status} towing={isTowing} />
            <View style={styles.rowCenter}>
              {isMotorbike ? (
                <Bike size={20} color={C.muted} strokeWidth={2.2} />
              ) : (
                <Car size={20} color={C.muted} strokeWidth={2.2} />
              )}
              <Txt variant="heading" style={styles.flex}>
                {vehicleLabel}
                {job?.customerVehicle?.licensePlate ? ` · ${job.customerVehicle.licensePlate}` : ''}
              </Txt>
            </View>
            <Txt variant="body" tone="muted" numberOfLines={2}>
              {job?.pickupAddress || '—'}
            </Txt>
            <View style={styles.rowCenter}>
              <Txt variant="meta" tone="muted">
                {job?.arrivedAt ? `Đến lúc ${formatTimeSmart(job.arrivedAt)} · ở hiện trường ` : 'Ở hiện trường '}
              </Txt>
              <ElapsedSince startMs={arrivedStartMs} />
            </View>
          </View>

          {hasPaidDeposit && (
            <Notice tone="positive" icon={ShieldCheck} title={`Khách đã đặt cọc ${formatVnd(depositDeduction)}`}>
              Cứ báo giá đủ theo thực tế. Hệ thống tự trừ tiền cọc trên hóa đơn của khách và chuyển về ví gara khi xong đơn.
            </Notice>
          )}

          {/* Ảnh hiện trường (bắt buộc, tối đa MAX_QUOTE_PHOTOS ảnh) */}
          <View style={styles.section}>
            <SectionHeader
              title="Ảnh hiện trường"
              aside={photos.length > 0 ? `${photos.length}/${MAX_QUOTE_PHOTOS} ảnh` : 'Bắt buộc'}
              asideTone={photos.length > 0 ? 'muted' : 'warning'}
              action={canAddPhoto ? { label: 'Chụp ảnh', onPress: handleTakePhoto } : undefined}
            />
            {photos.length === 0 ? (
              <Pressable
                style={({ pressed }) => [styles.photoBox, styles.photoBoxEmpty, pressed && { opacity: 0.9 }]}
                onPress={handleTakePhoto}
                accessibilityRole="button"
                accessibilityLabel="Chụp ảnh hiện trường"
              >
                <View style={styles.photoState}>
                  <Camera size={28} color={C.muted} strokeWidth={2.2} />
                  <Txt variant="label">Chạm để chụp ảnh xe của khách</Txt>
                  <Txt variant="meta" tone="muted" align="center">
                    {`Chụp tối đa ${MAX_QUOTE_PHOTOS} ảnh. Khách xem các ảnh này khi duyệt giá.`}
                  </Txt>
                </View>
              </Pressable>
            ) : (
              <View style={styles.photoGrid}>
                {photos.map((p, i) => (
                  <View key={p.key} style={styles.photoTile}>
                    <Image source={{ uri: p.uri }} style={styles.photo} resizeMode="cover" />
                    {p.uploading ? (
                      <View style={styles.photoOverlay}>
                        <ActivityIndicator color="#FFFFFF" />
                      </View>
                    ) : null}
                    <Pressable
                      onPress={() => removePhoto(p.key)}
                      disabled={submitting}
                      hitSlop={8}
                      style={styles.photoRemove}
                      accessibilityRole="button"
                      accessibilityLabel={`Xoá ảnh hiện trường ${i + 1}`}
                    >
                      <X size={14} color="#FFFFFF" strokeWidth={2.6} />
                    </Pressable>
                  </View>
                ))}
                {canAddPhoto ? (
                  <Pressable
                    style={({ pressed }) => [styles.photoTile, styles.photoBoxEmpty, pressed && { opacity: 0.9 }]}
                    onPress={handleTakePhoto}
                    accessibilityRole="button"
                    accessibilityLabel="Chụp thêm ảnh hiện trường"
                  >
                    <View style={styles.photoState}>
                      <Camera size={22} color={C.muted} strokeWidth={2.2} />
                      <Txt variant="meta" tone="muted">
                        Thêm ảnh
                      </Txt>
                    </View>
                  </Pressable>
                ) : null}
              </View>
            )}
          </View>

          {/* Dịch vụ của gara */}
          <View style={styles.section}>
            <SectionHeader
              title="Dịch vụ"
              aside={services.length > 0 ? `${services.length} dịch vụ cho ${vehicleNoun}` : undefined}
              action={
                categoryGroups.length > 0
                  ? { label: isAllExpanded ? 'Thu gọn' : 'Mở tất cả', onPress: () => toggleAllCategories(!isAllExpanded) }
                  : undefined
              }
            />

            <View style={styles.search}>
              <Search size={20} color={C.muted} strokeWidth={2.2} />
              <TextInput
                style={styles.searchInput}
                placeholder="Tìm theo tên hoặc mã dịch vụ"
                placeholderTextColor={C.faint}
                value={searchQuery}
                onChangeText={setSearchQuery}
                accessibilityLabel="Tìm dịch vụ"
              />
              {searchQuery.length > 0 && (
                <Pressable
                  onPress={() => setSearchQuery('')}
                  style={styles.iconBtn}
                  accessibilityRole="button"
                  accessibilityLabel="Xóa từ khóa"
                >
                  <X size={18} color={C.muted} strokeWidth={2.2} />
                </Pressable>
              )}
            </View>

            {categoryGroups.length > 0 && (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
                <OptionChip
                  label={`Tất cả ${services.length}`}
                  selected={selectedFilterChip === 'ALL'}
                  onPress={() => setSelectedFilterChip('ALL')}
                />
                {selectedServices.length > 0 && (
                  <OptionChip
                    label={`Đã chọn ${selectedServices.length}`}
                    icon={Check}
                    selected={selectedFilterChip === 'SELECTED'}
                    onPress={() => setSelectedFilterChip(selectedFilterChip === 'SELECTED' ? 'ALL' : 'SELECTED')}
                  />
                )}
                {categoryGroups.map((g) => {
                  const isActive = selectedFilterChip === g.id;
                  return (
                    <OptionChip
                      key={g.id}
                      label={`${g.name} ${g.services.length}${g.selectedCount > 0 ? ` · chọn ${g.selectedCount}` : ''}`}
                      selected={isActive}
                      onPress={() => setSelectedFilterChip(isActive ? 'ALL' : g.id)}
                    />
                  );
                })}
              </ScrollView>
            )}

            {loadingServices ? (
              <View style={styles.section} accessibilityLabel="Đang tải bảng giá">
                <Skeleton height={56} radius={R.field} />
                <Skeleton height={56} radius={R.field} />
                <Skeleton height={56} radius={R.field} />
              </View>
            ) : filteredGroups.length === 0 ? (
              <View style={styles.card}>
                <EmptyState
                  icon={SearchX}
                  title={
                    selectedFilterChip === 'SELECTED'
                      ? 'Bạn chưa chọn dịch vụ nào'
                      : searchQuery.length > 0
                      ? `Không có dịch vụ khớp "${searchQuery}"`
                      : `Gara chưa bật dịch vụ nào cho ${vehicleNoun}`
                  }
                  body={
                    selectedFilterChip === 'SELECTED'
                      ? 'Chọn "Tất cả" để xem các hạng mục.'
                      : 'Bạn vẫn có thể tự ghi việc và giá ở mục "Sửa chữa ngoài danh mục" bên dưới.'
                  }
                >
                  {selectedFilterChip !== 'ALL' || searchQuery.length > 0 ? (
                    <Button
                      label="Bỏ lọc"
                      variant="secondary"
                      size="md"
                      fullWidth={false}
                      onPress={() => {
                        setSelectedFilterChip('ALL');
                        setSearchQuery('');
                      }}
                    />
                  ) : null}
                </EmptyState>
              </View>
            ) : (
              filteredGroups.map((group) => {
                const isExpanded = !!expandedCats[group.id] || searchQuery.length > 0;
                return (
                  <View key={group.id} style={styles.groupCard}>
                    <Pressable
                      style={({ pressed }) => [styles.groupHeader, pressed && { backgroundColor: C.sunken }]}
                      onPress={() => toggleCategory(group.id)}
                      accessibilityRole="button"
                      accessibilityState={{ expanded: isExpanded }}
                    >
                      <View style={styles.flex}>
                        <Txt variant="heading">{group.name}</Txt>
                        <Txt variant="meta" tone={group.selectedCount > 0 ? 'accent' : 'muted'}>
                          {group.services.length} hạng mục
                          {group.selectedCount > 0 ? ` · đã chọn ${group.selectedCount}` : ''}
                        </Txt>
                      </View>
                      {isExpanded ? (
                        <ChevronUp size={22} color={C.muted} strokeWidth={2.2} />
                      ) : (
                        <ChevronDown size={22} color={C.muted} strokeWidth={2.2} />
                      )}
                    </Pressable>

                    {isExpanded &&
                      group.services.map((service) => {
                        const isPart = service.itemType === 'PART';
                        const isOut =
                          isPart &&
                          (service.outOfStock ||
                            (service.availableQty !== null &&
                              service.availableQty !== undefined &&
                              service.availableQty <= 0));
                        const isLow = isPart && !isOut && service.lowStock;
                        const qty = service.quantity || 1;
                        const metaLine = [
                          service.code ? `Mã ${service.code}` : null,
                          service.unit ? `Đơn vị ${service.unit}` : null,
                        ]
                          .filter(Boolean)
                          .join(' · ');

                        return (
                          <Pressable
                            key={service.id}
                            style={({ pressed }) => [
                              styles.serviceRow,
                              service.selected && styles.serviceRowOn,
                              pressed && !service.selected && { backgroundColor: C.sunken },
                            ]}
                            onPress={() => toggleService(service.id)}
                            accessibilityRole="checkbox"
                            accessibilityState={{ checked: service.selected }}
                            accessibilityLabel={`${service.name}, ${formatVnd(service.price * qty)}${isOut ? ', hết hàng' : ''}`}
                          >
                            <View style={[styles.checkbox, service.selected && styles.checkboxOn]}>
                              {service.selected && <Check size={16} color={C.onFill} strokeWidth={3} />}
                            </View>
                            <View style={styles.serviceInfo}>
                              <Txt variant="body" style={service.selected ? styles.strong : undefined}>
                                {service.name}
                              </Txt>
                              {metaLine ? (
                                <Txt variant="meta" tone="muted" numberOfLines={1}>
                                  {metaLine}
                                </Txt>
                              ) : null}
                              {isPart && service.availableQty !== null && service.availableQty !== undefined ? (
                                <StatusPill
                                  tone={isOut ? 'negative' : isLow ? 'warning' : 'neutral'}
                                  label={
                                    isOut
                                      ? 'Hết hàng'
                                      : `Kho còn ${service.availableQty} ${service.unitLabel || service.unit || 'cái'}`
                                  }
                                />
                              ) : null}
                            </View>
                            <View style={styles.serviceRight}>
                              <Txt variant="body" num style={service.selected ? styles.strong : undefined}>
                                {formatVnd(service.price * qty)}
                              </Txt>
                              {service.selected && isPart && (
                                <QuantityStepper
                                  value={qty}
                                  itemLabel={service.name}
                                  decrementDisabled={qty <= 1}
                                  onDecrement={() => changeServiceQuantity(service.id, -1)}
                                  onIncrement={() => changeServiceQuantity(service.id, 1)}
                                />
                              )}
                            </View>
                          </Pressable>
                        );
                      })}
                  </View>
                );
              })
            )}
          </View>

          {/* Sửa chữa ngoài danh mục (tự ghi giá) */}
          <View style={[styles.optionCard, hasCustomRepair && styles.optionCardOn]}>
            <Pressable
              style={styles.optionHeader}
              onPress={() => setHasCustomRepair(!hasCustomRepair)}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: hasCustomRepair }}
            >
              <View style={[styles.checkbox, hasCustomRepair && styles.checkboxOn]}>
                {hasCustomRepair && <Check size={16} color={C.onFill} strokeWidth={3} />}
              </View>
              <View style={styles.flex}>
                <Txt variant="heading">Sửa chữa ngoài danh mục</Txt>
                <Txt variant="meta" tone="muted">
                  Lỗi nhẹ xử lý tại chỗ hoặc việc không có trong bảng giá.
                </Txt>
              </View>
            </Pressable>

            {hasCustomRepair && (
              <View style={styles.optionBody}>
                <View style={styles.field}>
                  <Txt variant="label">Việc đã làm</Txt>
                  <TextInput
                    style={styles.input}
                    placeholder="VD: Siết ốc cổ pô, chỉnh dây ga"
                    placeholderTextColor={C.faint}
                    value={customName}
                    onChangeText={setCustomName}
                  />
                </View>

                <View style={styles.field}>
                  <Txt variant="label">Chi phí</Txt>
                  <TextInput
                    style={[styles.input, styles.moneyInput]}
                    placeholder="VD: 50.000"
                    placeholderTextColor={C.faint}
                    keyboardType="numeric"
                    value={groupThousands(customPrice)}
                    onChangeText={(val) => {
                      const cleaned = val.replace(/\D/g, '');
                      setCustomPrice(cleaned);
                    }}
                    accessibilityLabel="Chi phí sửa chữa, đồng"
                  />
                  <View style={styles.wrapRow}>
                    {QUICK_PRICES.map((p) => (
                      <OptionChip
                        key={p}
                        label={formatVnd(p)}
                        selected={customPrice === String(p)}
                        onPress={() => setCustomPrice(String(p))}
                      />
                    ))}
                  </View>
                </View>

                <View style={styles.field}>
                  <Txt variant="label">Ghi chú cho khách (không bắt buộc)</Txt>
                  <TextInput
                    style={[styles.input, styles.textArea]}
                    placeholder="VD: Đã xử lý tạm. Nên mang xe tới gara kiểm tra kỹ."
                    placeholderTextColor={C.faint}
                    multiline
                    numberOfLines={3}
                    value={customNote}
                    onChangeText={setCustomNote}
                  />
                </View>
              </View>
            )}
          </View>

          {/* Đề xuất kéo xe về gara */}
          <View style={[styles.optionCard, isTowing && styles.optionCardOn]}>
            <Pressable
              style={styles.optionHeader}
              onPress={() => setIsTowing(!isTowing)}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: isTowing }}
            >
              <View style={[styles.checkbox, isTowing && styles.checkboxOn]}>
                {isTowing && <Check size={16} color={C.onFill} strokeWidth={3} />}
              </View>
              <View style={styles.flex}>
                <Txt variant="heading">Đề xuất kéo xe về gara</Txt>
                <Txt variant="meta" tone="muted">
                  Chọn khi xe không sửa được tại chỗ.
                </Txt>
              </View>
            </Pressable>

            {isTowing && (
              <View style={styles.optionBody}>
                <View style={styles.field}>
                  <Txt variant="label">
                    Phí kéo xe <Txt variant="meta" tone="muted">(bắt buộc)</Txt>
                  </Txt>
                  <TextInput
                    style={[styles.input, styles.moneyInput]}
                    placeholder="VD: 300.000"
                    placeholderTextColor={C.faint}
                    keyboardType="numeric"
                    value={groupThousands(towingFeeInput)}
                    onChangeText={(val) => {
                      const cleaned = val.replace(/\D/g, '');
                      setTowingFeeInput(cleaned);
                    }}
                    accessibilityLabel="Phí kéo xe, đồng"
                  />
                  <View style={styles.wrapRow}>
                    {QUICK_TOWING_PRICES.map((p) => (
                      <OptionChip
                        key={p}
                        label={formatVnd(p)}
                        selected={towingFeeInput === String(p)}
                        onPress={() => setTowingFeeInput(String(p))}
                      />
                    ))}
                  </View>
                </View>

                <View style={styles.field}>
                  <Txt variant="label">
                    Lý do kéo xe <Txt variant="meta" tone="muted">(bắt buộc)</Txt>
                  </Txt>
                  <TextInput
                    style={[styles.input, styles.textArea]}
                    placeholder="VD: Gãy càng A, hỏng máy nặng, không sửa được tại chỗ"
                    placeholderTextColor={C.faint}
                    multiline
                    numberOfLines={3}
                    value={towingReason}
                    onChangeText={setTowingReason}
                  />
                  <Txt variant="meta" tone="muted">
                    Khách đọc nguyên văn lý do này trước khi đồng ý kéo xe.
                  </Txt>
                </View>
              </View>
            )}
          </View>

          {/* Chi phí */}
          <View style={styles.card}>
            <SectionHeader title={isTowing ? 'Chi phí dự kiến' : 'Chi phí'} />
            <FeeBreakdown
              lines={feeLines}
              total={{ label: totalLabel, amount: payableTotal, size: 'title' }}
              footer={
                isTowing && totalRepairPrice > 0 ? (
                  <Notice tone="warning" style={styles.footNotice}>
                    Phí sửa là dự kiến. Về gara kiểm tra kỹ nếu phát sinh thêm, khách sẽ được báo để duyệt.
                  </Notice>
                ) : undefined
              }
            />
          </View>
        </ScrollView>

        {/* Nút gửi luôn trong vùng ngón cái; lý do còn thiếu nằm ngay trên nút (DS-CMP-02) */}
        <StickyActionBar
          hint={
            photos.length === 0
              ? 'Cần chụp ảnh hiện trường trước khi gửi.'
              : uploadingPhoto
                ? 'Đang tải ảnh hiện trường lên…'
                : undefined
          }
          hintTone="warning"
        >
          <Button
            label={`Gửi báo giá · ${formatVnd(payableTotal)}`}
            icon={Send}
            onPress={handleSendQuote}
            busy={submitting}
          />
        </StickyActionBar>
      </KeyboardAvoidingView>

      {/* Xác nhận gửi báo giá */}
      <Dialog
        visible={confirmQuoteModalVisible}
        onRequestClose={() => {
          if (!submitting) setConfirmQuoteModalVisible(false);
        }}
        tone="accent"
        icon={FileText}
        title={isTowing ? 'Gửi đề xuất kéo xe?' : 'Gửi báo giá cho khách?'}
        body={
          isTowing
            ? 'Khách nhận đề xuất kéo xe về gara cùng chi phí sửa dự kiến.'
            : 'Khách nhận báo giá trên ứng dụng. Khách duyệt xong bạn bắt đầu sửa.'
        }
      >
        <View style={styles.confirmSummary}>
          <FeeBreakdown
            lines={confirmLines}
            total={{ label: hasPaidDeposit ? 'Khách cần trả thêm' : isTowing ? 'Tổng dự kiến' : 'Tổng', amount: payableTotal, size: 'title' }}
          />
        </View>
        {isTowing && towingReason.trim() ? (
          <Notice tone="info" title="Lý do kéo xe">
            {towingReason.trim()}
          </Notice>
        ) : null}
        {preparedItems.length === 0 ? (
          <Notice tone="neutral">Báo giá chỉ có phí di chuyển & kiểm tra, không có sửa chữa.</Notice>
        ) : null}
        <Button label="Gửi cho khách" icon={Send} onPress={executeSendQuote} busy={submitting} />
        <Button
          label="Kiểm tra lại"
          variant="ghost"
          onPress={() => setConfirmQuoteModalVisible(false)}
          disabled={submitting}
        />
      </Dialog>

      {/* Cảnh báo / lỗi */}
      <Dialog
        visible={warnModal.visible}
        onRequestClose={() => setWarnModal((prev) => ({ ...prev, visible: false }))}
        tone={warnModal.type === 'error' ? 'negative' : 'warning'}
        icon={AlertCircle}
        title={warnModal.title}
        body={warnModal.message}
      >
        <Button label="Đã hiểu" variant="secondary" onPress={() => setWarnModal((prev) => ({ ...prev, visible: false }))} />
      </Dialog>
    </View>
  );
}

/**
 * Đồng hồ "đã ở hiện trường" chạy từng giây. Tách riêng để mỗi giây chỉ component này vẽ lại,
 * không phải cả form báo giá (DS-STF-05).
 */
function ElapsedSince({ startMs }: { startMs: number }) {
  const [now, setNow] = useState<number>(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const diffSec = Math.max(0, Math.floor((now - startMs) / 1000));
  const h = Math.floor(diffSec / 3600);
  const m = Math.floor((diffSec % 3600) / 60);
  const s = String(diffSec % 60).padStart(2, '0');
  const text = h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
  return (
    <Txt variant="label" num accessibilityLabel={`${h > 0 ? `${h} giờ ` : ''}${m} phút ${Number(s)} giây`}>
      {text}
    </Txt>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.ground },
  flex: { flex: 1 },
  strong: { fontWeight: '600' },
  headerSafe: { backgroundColor: C.surface, borderBottomWidth: 1, borderBottomColor: C.border },
  header: { flexDirection: 'row', alignItems: 'center', gap: S.xs, paddingHorizontal: S.sm, paddingVertical: S.xs },
  iconBtn: {
    width: HIT.min,
    height: HIT.min,
    borderRadius: R.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: { padding: LAYOUT.gutter, gap: LAYOUT.sectionGap, paddingBottom: S.xxl },
  section: { gap: S.md },
  card: {
    backgroundColor: C.surface,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: R.card,
    padding: LAYOUT.cardPad,
    gap: S.md,
  },
  rowCenter: { flexDirection: 'row', alignItems: 'center', gap: S.sm },
  photoBox: {
    height: 200,
    borderRadius: R.field,
    overflow: 'hidden',
    backgroundColor: C.sunken,
  },
  photoBoxEmpty: {
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: C.borderStrong,
    backgroundColor: C.surface,
  },
  photo: { width: '100%', height: '100%' },
  photoGrid: { flexDirection: 'row', gap: S.sm },
  photoTile: {
    flex: 1,
    maxWidth: '33%',
    aspectRatio: 1,
    borderRadius: R.field,
    overflow: 'hidden',
    backgroundColor: C.sunken,
  },
  photoOverlay: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.35)',
  },
  photoRemove: {
    position: 'absolute',
    top: 6,
    right: 6,
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.6)',
  },
  photoState: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: S.sm, padding: S.lg },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.sm,
    minHeight: 48,
    paddingLeft: S.md,
    borderWidth: 1,
    borderColor: C.borderStrong,
    borderRadius: R.field,
    backgroundColor: C.surface,
  },
  searchInput: { ...INPUT_TEXT, flex: 1, paddingVertical: S.sm },
  chips: { gap: S.sm, paddingRight: S.lg },
  groupCard: {
    backgroundColor: C.surface,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: R.card,
    overflow: 'hidden',
  },
  groupHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.md,
    minHeight: 56,
    paddingHorizontal: LAYOUT.cardPad,
    paddingVertical: S.md,
  },
  serviceRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: S.md,
    minHeight: 56,
    paddingHorizontal: LAYOUT.cardPad,
    paddingVertical: S.md,
    borderTopWidth: 1,
    borderTopColor: C.rule,
  },
  serviceRowOn: { backgroundColor: C.accentSoft },
  checkbox: {
    width: 24,
    height: 24,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: C.borderStrong,
    backgroundColor: C.surface,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 1,
  },
  checkboxOn: { backgroundColor: C.accent, borderColor: C.accent },
  serviceInfo: { flex: 1, gap: S.xs },
  serviceRight: { alignItems: 'flex-end', gap: S.sm },
  optionCard: {
    backgroundColor: C.surface,
    borderWidth: 1.5,
    borderColor: C.border,
    borderRadius: R.card,
    overflow: 'hidden',
  },
  optionCardOn: { borderColor: C.accentBorder },
  optionHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: S.md,
    minHeight: 56,
    padding: LAYOUT.cardPad,
  },
  optionBody: {
    gap: S.lg,
    paddingHorizontal: LAYOUT.cardPad,
    paddingBottom: LAYOUT.cardPad,
  },
  field: { gap: S.sm },
  input: {
    ...INPUT_TEXT,
    minHeight: 48,
    borderWidth: 1,
    borderColor: C.borderStrong,
    borderRadius: R.field,
    paddingHorizontal: S.md,
    paddingVertical: S.sm,
    backgroundColor: C.surface,
  },
  moneyInput: { fontWeight: '600', fontVariant: ['tabular-nums'] },
  textArea: { minHeight: 88, textAlignVertical: 'top', paddingTop: S.md },
  wrapRow: { flexDirection: 'row', flexWrap: 'wrap', gap: S.sm },
  footNotice: { marginTop: S.md },
  confirmSummary: {
    backgroundColor: C.sunken,
    borderRadius: R.field,
    paddingHorizontal: S.md,
    paddingBottom: S.sm,
  },
});
