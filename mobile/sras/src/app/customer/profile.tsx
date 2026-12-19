import React, { useState, useCallback, useRef } from 'react';
import {
  View,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Modal,
  RefreshControl,
  TextInput,
  KeyboardAvoidingView,
  Platform,
  Alert,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter, useFocusEffect } from 'expo-router';
import { useUser } from '@clerk/expo';
import { useAuth } from '../../contexts/AuthContext';
import { authApi } from '../../api/authApi';
import axiosClient, { resolveFileUrl } from '../../api/axiosClient';
import CustomAlert, { AlertType } from '../../components/ui/CustomAlert';
import AvatarPickerModal from '../../components/ui/AvatarPickerModal';
import DeleteAccountConfirmModal from '../../components/ui/DeleteAccountConfirmModal';
import { resolveUserAvatar } from '../../utils/avatar';
import {
  ArrowLeft,
  Bell,
  Bike,
  Building2,
  Car,
  Check,
  History,
  Lock,
  LogOut,
  Plus,
  ShieldCheck,
  Trash2,
  User,
  X,
} from 'lucide-react-native';
import { customerVehicleApi, CustomerVehicleDto } from '../../api/customerVehicleApi';
import { rescueApi, RescueRequestDto } from '../../api/rescueApi';
import { rescueStatusShort } from '../../utils/rescueStatus';
import { C, HIT, INPUT_TEXT, MAX_FONT_SCALE, R, S } from '@/theme/tokens';
import { Button, EmptyState, OptionChip, StatusPill, Txt } from '@/components/rescue';
import {
  AccountTitleBar,
  AvatarActionSheet,
  ProfileSummary,
  SettingsGroup,
  SettingsRow,
  StatStrip,
} from '../../components/account/AccountUi';

const MOTORBIKE_BRANDS = ['Honda', 'Yamaha', 'Piaggio', 'Vespa', 'VinFast', 'Suzuki', 'SYM'];
const CAR_BRANDS = ['Toyota', 'Hyundai', 'Kia', 'Mazda', 'Honda', 'Ford', 'VinFast', 'Mitsubishi'];
const COMMON_COLORS = ['Trắng', 'Đen', 'Đỏ', 'Xám / Ghi', 'Xanh lam', 'Bạc'];

export default function CustomerProfileScreen() {
  const router = useRouter();
  const { user, logout, updateUser } = useAuth();
  const { user: clerkUser } = useUser();

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [showAvatarMenu, setShowAvatarMenu] = useState(false);
  const [showAvatarPicker, setShowAvatarPicker] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [deletingAccount, setDeletingAccount] = useState(false);

  // Dữ liệu tổng quan của Khách hàng
  const [walletData, setWalletData] = useState<{
    totalSpent: number;
    completedOrdersCount: number;
  }>({
    totalSpent: 0,
    completedOrdersCount: 0,
  });

  const [vehicles, setVehicles] = useState<CustomerVehicleDto[]>([]);
  const [activeRequest, setActiveRequest] = useState<RescueRequestDto | null>(null);
  const [showVehiclesModal, setShowVehiclesModal] = useState(false);
  const [vehicleModalView, setVehicleModalView] = useState<'LIST' | 'ADD'>('LIST');

  // Form thêm xe mới trực tiếp trong cùng modal (tránh lồng modal gây treo đơ)
  const [newVehType, setNewVehType] = useState<'CAR' | 'MOTORBIKE'>('MOTORBIKE');
  const [newVehBrand, setNewVehBrand] = useState('');
  const [newVehModel, setNewVehModel] = useState('');
  const [newVehPlate, setNewVehPlate] = useState('');
  const [newVehColor, setNewVehColor] = useState('');
  const [newVehYear, setNewVehYear] = useState('');
  const [newVehDefault, setNewVehDefault] = useState(false);
  const [newVehSubmitting, setNewVehSubmitting] = useState(false);

  // Custom Alert state
  const [alertConfig, setAlertConfig] = useState<{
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

  const showAlert = (
    title: string,
    message: string,
    type: AlertType = 'info',
    confirmText?: string,
    cancelText?: string,
    onConfirm?: () => void
  ) => {
    setAlertConfig({
      visible: true,
      type,
      title,
      message,
      confirmText,
      cancelText,
      onConfirm: () => {
        setAlertConfig((prev) => ({ ...prev, visible: false }));
        if (onConfirm) onConfirm();
      },
    });
  };

  const fetchVersionRef = useRef(0);
  const deletedVehicleIdsRef = useRef<Set<number>>(new Set());

  const fetchCustomerOverview = useCallback(async () => {
    const reqVer = ++fetchVersionRef.current;
    try {
      const [walletRes, vehicleList, requestsRes]: any = await Promise.allSettled([
        axiosClient.get('/customer/me/wallet/overview'),
        customerVehicleApi.mine(),
        rescueApi.mine(),
      ]);

      if (reqVer !== fetchVersionRef.current) return;

      if (walletRes.status === 'fulfilled' && walletRes.value?.data) {
        setWalletData({
          totalSpent: walletRes.value.data.totalSpent ?? 0,
          completedOrdersCount: walletRes.value.data.completedOrdersCount ?? 0,
        });
      }

      if (vehicleList.status === 'fulfilled' && Array.isArray(vehicleList.value)) {
        setVehicles(vehicleList.value.filter((v: any) => !deletedVehicleIdsRef.current.has(v.id)));
      }

      if (requestsRes.status === 'fulfilled' && Array.isArray(requestsRes.value)) {
        const ongoingStatuses = [
          'SEARCHING', 'PENDING_GARAGE', 'ACCEPTED', 'ASSIGNED', 'EN_ROUTE',
          'ARRIVED', 'DIAGNOSED', 'REPAIRING_ONSITE', 'TOWING', 'AWAITING_PAYMENT'
        ];
        const active = requestsRes.value.find((r: any) => ongoingStatuses.includes(r.status));
        setActiveRequest(active || null);
      } else {
        setActiveRequest(null);
      }
    } catch (e) {
      // silent
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  const handleDeleteVehicle = (vehicleId: number, name: string) => {
    Alert.alert(
      'Xóa phương tiện',
      `Bạn có chắc chắn muốn xóa "${name}" khỏi danh sách xe không?`,
      [
        { text: 'Hủy', style: 'cancel' },
        {
          text: 'Xóa',
          style: 'destructive',
          onPress: async () => {
            try {
              fetchVersionRef.current += 1;
              await customerVehicleApi.delete(vehicleId);
              fetchVersionRef.current += 1;
              deletedVehicleIdsRef.current.add(vehicleId);
              setVehicles((prev) => prev.filter((v) => v.id !== vehicleId));
            } catch (err: any) {
              console.error('[Delete Vehicle] error:', err);
              Alert.alert('Lỗi', err?.response?.data?.message || err?.message || 'Không thể xóa phương tiện.');
            }
          },
        },
      ]
    );
  };

  const handleCreateVehicleInProfile = async () => {
    if (!newVehBrand.trim()) {
      showAlert('Thiếu thông tin', 'Vui lòng nhập hoặc chọn hãng xe (ví dụ: Honda, Toyota, Yamaha...)', 'warning');
      return;
    }

    try {
      setNewVehSubmitting(true);
      const created = await customerVehicleApi.create({
        vehicleType: newVehType,
        brand: newVehBrand.trim(),
        model: newVehModel.trim() || undefined,
        licensePlate: newVehPlate.trim().toUpperCase() || undefined,
        color: newVehColor.trim() || undefined,
        year: newVehYear.trim() ? parseInt(newVehYear.trim(), 10) : undefined,
        isDefault: newVehDefault,
      });

      if (newVehDefault) {
        setVehicles((prev) => [created, ...prev.map((v) => ({ ...v, isDefault: false }))]);
      } else {
        setVehicles((prev) => [created, ...prev]);
      }

      // Reset form
      setNewVehBrand('');
      setNewVehModel('');
      setNewVehPlate('');
      setNewVehColor('');
      setNewVehYear('');
      setNewVehDefault(false);
      setVehicleModalView('LIST');
      showAlert('Thành công', 'Đã thêm phương tiện mới vào gara của bạn!', 'success');
    } catch (err: any) {
      console.error('[Profile Add Vehicle] error:', err);
      showAlert('Lỗi', err?.response?.data?.message || err?.message || 'Không thể thêm phương tiện.', 'error');
    } finally {
      setNewVehSubmitting(false);
    }
  };

  useFocusEffect(
    useCallback(() => {
      fetchCustomerOverview();
    }, [fetchCustomerOverview])
  );

  const onRefresh = () => {
    setRefreshing(true);
    fetchCustomerOverview();
  };

  const handleLogout = () => {
    showAlert(
      'Đăng xuất',
      'Bạn có chắc chắn muốn đăng xuất khỏi tài khoản SRAS không?',
      'warning',
      'Đăng xuất',
      'Hủy',
      logout
    );
  };

  const handleDeleteAccount = () => {
    setShowDeleteModal(true);
  };

  const executeDeleteAccount = async () => {
    try {
      setDeletingAccount(true);
      setLoading(true);
      await authApi.deleteAccount();
      if (clerkUser) {
        try {
          await clerkUser.delete();
        } catch (clerkErr) {
          console.warn('[Clerk] Delete user warning:', clerkErr);
        }
      }
      setShowDeleteModal(false);
      await logout();
      router.replace('/auth/login' as any);
    } catch (err: any) {
      setShowDeleteModal(false);
      const msg = err?.response?.data?.message || err?.message || 'Không thể xóa tài khoản. Vui lòng thử lại sau.';
      showAlert('Lỗi', msg, 'error');
    } finally {
      setDeletingAccount(false);
      setLoading(false);
    }
  };

  const handlePartnerRegister = () => {
    router.push('/customer/register-partner' as any);
  };

  const handleUpdateAvatar = async (newAvatarUrl: string) => {
    try {
      if (user) {
        await authApi.updateProfile({
          userId: user.id,
          fullName: user.fullName || '',
          phone: user.phone || '',
          email: user.email || '',
          avatarUrl: newAvatarUrl,
        });
        await updateUser({ avatarUrl: newAvatarUrl });
        showAlert('Thành công', 'Ảnh đại diện của bạn đã được cập nhật thành công!', 'success');
      }
    } catch (err: any) {
      const msg = err?.response?.data?.message || 'Không thể cập nhật ảnh đại diện.';
      showAlert('Lỗi', msg, 'error');
    }
  };

  const formatVnd = (val: number) => {
    if (!val || val <= 0) return '0đ';
    if (val >= 1000000) {
      return (val / 1000000).toFixed(1).replace('.0', '') + 'tr đ';
    }
    return val.toLocaleString('vi-VN') + 'đ';
  };

  // Avatar url or placeholder
  const avatarUri = resolveUserAvatar(user?.avatarUrl, user?.fullName);
  const displayName = user?.fullName || 'Khách hàng';

  const insets = useSafeAreaInsets();
  const activeStatus = activeRequest ? rescueStatusShort(activeRequest.status) : null;
  const closeVehicles = () => {
    setShowVehiclesModal(false);
    setVehicleModalView('LIST');
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      <StatusBar barStyle="dark-content" />

      <AccountTitleBar
        title="Tài khoản"
        action={{ icon: Bell, label: 'Thông báo', onPress: () => router.push('/customer/notifications' as any) }}
      />

      <ScrollView
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={[C.accent]} />}
      >
        <ProfileSummary
          avatarUri={resolveFileUrl(avatarUri)}
          name={displayName}
          role="Khách hàng"
          phone={user?.phone}
          email={user?.email}
          onPressAvatar={() => setShowAvatarMenu(true)}
        />

        <StatStrip
          items={[
            { label: 'Xe đã lưu', value: loading ? '—' : `${vehicles.length} xe`, onPress: () => setShowVehiclesModal(true) },
            {
              label: 'Đã cứu hộ',
              value: loading ? '—' : `${walletData.completedOrdersCount} chuyến`,
              onPress: () =>
                router.push({ pathname: '/customer/activity', params: { filter: 'DONE', ts: String(Date.now()) } } as any),
            },
            {
              label: 'Đã chi',
              value: loading ? '—' : formatVnd(walletData.totalSpent),
              onPress: () => router.push('/customer/wallet' as any),
            },
          ]}
        />

        {/* Đơn đang xử lý — chỉ khi có, đặt trước các mục cài đặt vì là việc cần theo dõi */}
        {activeRequest && (
          <SettingsGroup title="Đang diễn ra">
            <SettingsRow
              icon={History}
              label={`Đơn #${activeRequest.code || activeRequest.id}`}
              detail="Xem tiến độ và vị trí thợ cứu hộ"
              badge={activeStatus ? <StatusPill tone={activeStatus.tone} label={activeStatus.label} /> : undefined}
              onPress={() =>
                router.push({ pathname: '/customer/rescue-tracking', params: { id: String(activeRequest.id) } } as any)
              }
            />
          </SettingsGroup>
        )}

        <SettingsGroup title="Xe & cứu hộ">
          <SettingsRow
            icon={Car}
            label="Xe của bạn"
            detail="Biển số, dòng xe để thợ nhận đúng xe"
            value={vehicles.length > 0 ? `${vehicles.length} xe` : 'Thêm xe'}
            onPress={() => setShowVehiclesModal(true)}
          />
          <SettingsRow
            icon={History}
            label="Lịch sử cứu hộ"
            detail="Hóa đơn, chi phí và lộ trình các lần cứu hộ"
            onPress={() =>
              router.push({ pathname: '/customer/activity', params: { filter: 'ALL', ts: String(Date.now()) } } as any)
            }
          />
        </SettingsGroup>

        <SettingsGroup title="Tài khoản">
          <SettingsRow
            icon={User}
            label="Thông tin cá nhân"
            detail="Họ tên, số điện thoại, email, địa chỉ"
            onPress={() => router.push('/customer/edit-profile')}
          />
          <SettingsRow icon={Lock} label="Đổi mật khẩu" onPress={() => router.push('/customer/change-password' as any)} />
          <SettingsRow icon={ShieldCheck} label="Quyền riêng tư" onPress={() => router.push('/privacy-policy' as any)} />
        </SettingsGroup>

        {/* Lối vào đăng ký gara: thẻ trung tính, nút phụ — không lấn các mục chính */}
        <View style={styles.partnerCard}>
          <View style={styles.partnerTop}>
            <Building2 size={24} color={C.accent} strokeWidth={2} />
            <View style={styles.flex1}>
              <Txt variant="heading">Bạn có gara?</Txt>
              <Txt variant="meta" tone="muted">
                Đăng ký làm đối tác để nhận yêu cầu cứu hộ quanh gara và quản lý thợ trên SRAS.
              </Txt>
            </View>
          </View>
          <Button label="Đăng ký gara đối tác" variant="secondary" size="md" onPress={handlePartnerRegister} />
        </View>

        <SettingsGroup>
          <SettingsRow icon={LogOut} label="Đăng xuất" tone="danger" onPress={handleLogout} />
          <SettingsRow
            icon={Trash2}
            label="Xóa tài khoản"
            detail="Xóa vĩnh viễn tài khoản và toàn bộ dữ liệu"
            tone="danger"
            onPress={handleDeleteAccount}
          />
        </SettingsGroup>
      </ScrollView>

      <AvatarActionSheet
        visible={showAvatarMenu}
        onClose={() => setShowAvatarMenu(false)}
        onPickAvatar={() => {
          setShowAvatarMenu(false);
          setShowAvatarPicker(true);
        }}
        onEditProfile={() => {
          setShowAvatarMenu(false);
          router.push('/customer/edit-profile');
        }}
      />

      {/* Sheet xe của bạn: danh sách và form thêm xe trong cùng một modal (tránh lồng modal gây treo) */}
      <Modal visible={showVehiclesModal} transparent animationType="slide" onRequestClose={closeVehicles}>
        <KeyboardAvoidingView style={styles.backdrop} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <Pressable style={styles.flex1} onPress={closeVehicles} accessibilityRole="button" accessibilityLabel="Đóng" />
          <View style={[styles.sheet, { paddingBottom: insets.bottom + S.lg }, vehicleModalView === 'ADD' && styles.sheetTall]}>
            <View style={styles.handle} />
            <View style={styles.sheetHeader}>
              {vehicleModalView === 'ADD' ? (
                <Pressable
                  onPress={() => setVehicleModalView('LIST')}
                  disabled={newVehSubmitting}
                  accessibilityRole="button"
                  accessibilityLabel="Quay lại danh sách xe"
                  style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}
                >
                  <ArrowLeft size={24} color={C.ink} strokeWidth={2.2} />
                </Pressable>
              ) : null}
              <View style={styles.flex1}>
                <Txt variant="heading" accessibilityRole="header">
                  {vehicleModalView === 'ADD' ? 'Thêm xe' : 'Xe của bạn'}
                </Txt>
                {vehicleModalView === 'LIST' ? (
                  <Txt variant="meta" tone="muted" num>
                    {vehicles.length} xe đã lưu
                  </Txt>
                ) : null}
              </View>
              <Pressable
                onPress={closeVehicles}
                accessibilityRole="button"
                accessibilityLabel="Đóng"
                style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}
              >
                <X size={24} color={C.ink} strokeWidth={2.2} />
              </Pressable>
            </View>

            {vehicleModalView === 'LIST' ? (
              <>
                {vehicles.length === 0 ? (
                  <EmptyState
                    icon={Car}
                    title="Chưa lưu xe nào"
                    body="Lưu biển số và dòng xe để thợ cứu hộ nhận ra đúng xe của bạn khi gặp sự cố."
                  />
                ) : (
                  <ScrollView style={styles.vehicleList} showsVerticalScrollIndicator={false}>
                    {vehicles.map((v, idx) => {
                      const isCar = v.vehicleType === 'CAR';
                      const VIcon = isCar ? Car : Bike;
                      const vName = [v.brand, v.model].filter(Boolean).join(' ') || 'Phương tiện';
                      const meta = [isCar ? 'Ô tô' : 'Xe máy', v.color ? `Màu ${v.color}` : null, v.year ? `Đời ${v.year}` : null]
                        .filter(Boolean)
                        .join(' · ');
                      return (
                        <View key={v.id} style={[styles.vehicleRow, idx > 0 && styles.vehicleDivider]}>
                          <VIcon size={22} color={C.accent} strokeWidth={2} />
                          <View style={styles.flex1}>
                            <View style={styles.vehicleNameLine}>
                              <Txt variant="body" numberOfLines={1} style={styles.vehicleName}>
                                {vName}
                              </Txt>
                              {v.isDefault ? <StatusPill tone="neutral" label="Mặc định" /> : null}
                            </View>
                            <Txt variant="meta" tone="muted" num>
                              {meta}
                            </Txt>
                          </View>
                          {v.licensePlate ? (
                            <View style={styles.plate} accessibilityLabel={`Biển số ${v.licensePlate}`}>
                              <Txt variant="label" num maxFontSizeMultiplier={MAX_FONT_SCALE}>
                                {v.licensePlate}
                              </Txt>
                            </View>
                          ) : null}
                          <Pressable
                            onPress={() => handleDeleteVehicle(v.id, vName)}
                            accessibilityRole="button"
                            accessibilityLabel={`Xóa ${vName}`}
                            style={({ pressed }) => [styles.iconBtn, pressed && styles.pressedDanger]}
                          >
                            <Trash2 size={20} color={C.negative} strokeWidth={2} />
                          </Pressable>
                        </View>
                      );
                    })}
                  </ScrollView>
                )}
                <Button label="Thêm xe" icon={Plus} onPress={() => setVehicleModalView('ADD')} />
              </>
            ) : (
              <>
                <ScrollView style={styles.form} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
                  <Txt variant="label" style={styles.fieldLabel}>
                    Loại xe
                  </Txt>
                  <View style={styles.chipRow}>
                    <OptionChip
                      label="Xe máy"
                      icon={Bike}
                      selected={newVehType === 'MOTORBIKE'}
                      onPress={() => setNewVehType('MOTORBIKE')}
                    />
                    <OptionChip label="Ô tô" icon={Car} selected={newVehType === 'CAR'} onPress={() => setNewVehType('CAR')} />
                  </View>

                  <Txt variant="label" style={styles.fieldLabel}>
                    Hãng xe
                  </Txt>
                  <TextInput
                    style={styles.input}
                    placeholder={newVehType === 'MOTORBIKE' ? 'Honda, Yamaha, VinFast…' : 'Toyota, Mazda, Hyundai…'}
                    placeholderTextColor={C.faint}
                    value={newVehBrand}
                    onChangeText={setNewVehBrand}
                    editable={!newVehSubmitting}
                  />
                  <View style={styles.chipWrap}>
                    {(newVehType === 'MOTORBIKE' ? MOTORBIKE_BRANDS : CAR_BRANDS).map((b) => (
                      <OptionChip
                        key={b}
                        label={b}
                        selected={newVehBrand.toLowerCase() === b.toLowerCase()}
                        onPress={() => setNewVehBrand(b)}
                      />
                    ))}
                  </View>

                  <Txt variant="label" style={styles.fieldLabel}>
                    Dòng xe <Txt variant="meta" tone="muted">(không bắt buộc)</Txt>
                  </Txt>
                  <TextInput
                    style={styles.input}
                    placeholder={newVehType === 'MOTORBIKE' ? 'Wave Alpha, SH 150i, Vision…' : 'Vios, CX-5, Accent…'}
                    placeholderTextColor={C.faint}
                    value={newVehModel}
                    onChangeText={setNewVehModel}
                    editable={!newVehSubmitting}
                  />

                  <Txt variant="label" style={styles.fieldLabel}>
                    Biển số <Txt variant="meta" tone="muted">(giúp thợ tìm đúng xe)</Txt>
                  </Txt>
                  <TextInput
                    style={[styles.input, styles.plateInput]}
                    placeholder="29A-123.45"
                    placeholderTextColor={C.faint}
                    value={newVehPlate}
                    onChangeText={(t) => setNewVehPlate(t.toUpperCase())}
                    autoCapitalize="characters"
                    maxLength={15}
                    editable={!newVehSubmitting}
                  />

                  <Txt variant="label" style={styles.fieldLabel}>
                    Màu xe <Txt variant="meta" tone="muted">(không bắt buộc)</Txt>
                  </Txt>
                  <TextInput
                    style={styles.input}
                    placeholder="Trắng, Đen, Đỏ…"
                    placeholderTextColor={C.faint}
                    value={newVehColor}
                    onChangeText={setNewVehColor}
                    editable={!newVehSubmitting}
                  />
                  <View style={styles.chipWrap}>
                    {COMMON_COLORS.map((c) => (
                      <OptionChip
                        key={c}
                        label={c}
                        selected={newVehColor.toLowerCase() === c.toLowerCase()}
                        onPress={() => setNewVehColor(c)}
                      />
                    ))}
                  </View>

                  <Txt variant="label" style={styles.fieldLabel}>
                    Năm sản xuất <Txt variant="meta" tone="muted">(không bắt buộc)</Txt>
                  </Txt>
                  <TextInput
                    style={styles.input}
                    placeholder="2022"
                    placeholderTextColor={C.faint}
                    value={newVehYear}
                    onChangeText={setNewVehYear}
                    keyboardType="numeric"
                    maxLength={4}
                    editable={!newVehSubmitting}
                  />

                  <Pressable
                    style={({ pressed }) => [styles.checkRow, pressed && styles.pressed]}
                    onPress={() => setNewVehDefault((prev) => !prev)}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: newVehDefault }}
                  >
                    <View style={[styles.checkbox, newVehDefault && styles.checkboxOn]}>
                      {newVehDefault && <Check size={16} color={C.onFill} strokeWidth={3} />}
                    </View>
                    <View style={styles.flex1}>
                      <Txt variant="label">Đặt làm xe mặc định</Txt>
                      <Txt variant="meta" tone="muted">
                        Tự chọn xe này khi bạn gửi yêu cầu cứu hộ
                      </Txt>
                    </View>
                  </Pressable>
                </ScrollView>

                <View style={styles.formActions}>
                  <Button
                    label="Quay lại"
                    variant="secondary"
                    fullWidth={false}
                    style={styles.flex1}
                    disabled={newVehSubmitting}
                    onPress={() => setVehicleModalView('LIST')}
                  />
                  <Button
                    label="Lưu xe"
                    fullWidth={false}
                    style={styles.flex1}
                    busy={newVehSubmitting}
                    busyLabel="Đang lưu"
                    onPress={handleCreateVehicleInProfile}
                  />
                </View>
              </>
            )}
          </View>
        </KeyboardAvoidingView>
      </Modal>

      <AvatarPickerModal
        visible={showAvatarPicker}
        currentAvatarUrl={avatarUri}
        userName={displayName}
        onClose={() => setShowAvatarPicker(false)}
        onSelectAvatar={handleUpdateAvatar}
      />

      <CustomAlert
        visible={alertConfig.visible}
        type={alertConfig.type}
        title={alertConfig.title}
        message={alertConfig.message}
        confirmText={alertConfig.confirmText}
        cancelText={alertConfig.cancelText}
        onConfirm={alertConfig.onConfirm}
        onCancel={() => setAlertConfig((prev) => ({ ...prev, visible: false }))}
      />

      <DeleteAccountConfirmModal
        visible={showDeleteModal}
        loading={deletingAccount}
        onCancel={() => setShowDeleteModal(false)}
        onConfirm={executeDeleteAccount}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: C.ground },
  flex1: { flex: 1, minWidth: 0 },
  pressed: { backgroundColor: C.sunken },
  pressedDanger: { backgroundColor: C.negativeBg },
  scrollContent: { padding: S.lg, paddingBottom: S.xxl, gap: S.xl },

  partnerCard: {
    backgroundColor: C.surface,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: R.card,
    padding: S.lg,
    gap: S.md,
  },
  partnerTop: { flexDirection: 'row', alignItems: 'flex-start', gap: S.md },

  // ── Sheet xe ──
  backdrop: { flex: 1, backgroundColor: C.scrim, justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: C.surface,
    borderTopLeftRadius: R.sheet,
    borderTopRightRadius: R.sheet,
    paddingHorizontal: S.lg,
    gap: S.md,
    maxHeight: '86%',
  },
  sheetTall: { maxHeight: '94%' },
  handle: { width: 40, height: 4, borderRadius: 2, backgroundColor: C.borderStrong, alignSelf: 'center', marginTop: S.sm },
  sheetHeader: { flexDirection: 'row', alignItems: 'center', gap: S.xs, marginRight: -S.sm },
  iconBtn: { width: HIT.min, height: HIT.min, borderRadius: R.pill, alignItems: 'center', justifyContent: 'center' },
  vehicleList: { maxHeight: 380 },
  vehicleRow: { flexDirection: 'row', alignItems: 'center', gap: S.md, minHeight: 64, paddingVertical: S.sm },
  vehicleDivider: { borderTopWidth: 1, borderTopColor: C.rule },
  vehicleNameLine: { flexDirection: 'row', alignItems: 'center', gap: S.sm },
  vehicleName: { fontWeight: '600', flexShrink: 1 },
  // Biển số như biển thật: viền mực, số tabular (DS-CMP-13).
  plate: {
    borderWidth: 1.5,
    borderColor: C.ink,
    borderRadius: 6,
    paddingHorizontal: S.sm,
    paddingVertical: 2,
    flexShrink: 0,
  },

  // ── Form thêm xe ──
  form: { flexGrow: 0 },
  fieldLabel: { marginTop: S.lg, marginBottom: S.sm },
  input: {
    ...INPUT_TEXT,
    minHeight: 48,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: R.field,
    paddingHorizontal: S.md,
    backgroundColor: C.surface,
  },
  plateInput: { fontWeight: '600', letterSpacing: 0.5 },
  chipRow: { flexDirection: 'row', gap: S.sm },
  chipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: S.sm, marginTop: S.sm },
  checkRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.md,
    marginTop: S.xl,
    marginBottom: S.sm,
    padding: S.md,
    borderRadius: R.field,
    borderWidth: 1,
    borderColor: C.border,
  },
  checkbox: {
    width: 24,
    height: 24,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: C.borderStrong,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkboxOn: { backgroundColor: C.ink, borderColor: C.ink },
  formActions: { flexDirection: 'row', gap: S.sm },
});
