import React, { useState, useCallback } from 'react';
import { View, StyleSheet, ScrollView, StatusBar, Switch } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter, useFocusEffect } from 'expo-router';
import { useUser } from '@clerk/expo';
import { Building2, DoorOpen, History, Lock, LogOut, MapPin, Radio, Trash2, User } from 'lucide-react-native';
import { useAuth } from '../../contexts/AuthContext';
import { authApi } from '../../api/authApi';
import axiosClient, { resolveFileUrl } from '../../api/axiosClient';
import CustomAlert, { AlertType } from '../../components/ui/CustomAlert';
import AvatarPickerModal from '../../components/ui/AvatarPickerModal';
import DeleteAccountConfirmModal from '../../components/ui/DeleteAccountConfirmModal';
import { resolveUserAvatar } from '../../utils/avatar';
import { C, R, S } from '@/theme/tokens';
import { Skeleton, Txt } from '@/components/rescue';
import {
  AccountTitleBar,
  AvatarActionSheet,
  ProfileSummary,
  SettingsGroup,
  SettingsRow,
} from '../../components/account/AccountUi';

export default function GarageStaffProfileScreen() {
  const router = useRouter();
  const { user, logout, updateUser } = useAuth();
  const { user: clerkUser } = useUser();

  const [showAvatarMenu, setShowAvatarMenu] = useState(false);
  const [showAvatarPicker, setShowAvatarPicker] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [garageInfo, setGarageInfo] = useState<{
    garageName: string;
    garageAddress: string;
    garagePhone?: string;
  }>({
    garageName: '',
    garageAddress: '',
  });
  const [loadingGarage, setLoadingGarage] = useState(true);

  // Dữ liệu trạng thái ca thực tế của thợ
  const [dashboardData, setDashboardData] = useState<{
    isOnline: boolean;
    status: 'FREE' | 'BUSY' | string;
    todayCompletedJobs: number;
    walletBalance: number;
  }>({
    isOnline: true,
    status: 'FREE',
    todayCompletedJobs: 0,
    walletBalance: 0,
  });
  const [updatingShiftStatus, setUpdatingShiftStatus] = useState(false);

  // Tải thông tin gara trực thuộc và trạng thái ca
  const fetchStaffGarageInfo = useCallback(async () => {
    setLoadingGarage(true);
    try {
      // 1. Thử lấy dữ liệu thợ cứu hộ từ /garages/staff/me
      const res: any = await axiosClient.get('/garages/staff/me');
      if (res?.data) {
        setGarageInfo({
          garageName: res.data.garageName || 'Gara Cứu Hộ',
          garageAddress:
            res.data.garageAddress ||
            res.data.currentAddress ||
            'Chưa cập nhật địa chỉ cơ sở',
          garagePhone: res.data.garagePhone,
        });
        setDashboardData({
          isOnline: res.data.isOnline !== undefined ? Boolean(res.data.isOnline) : true,
          status: res.data.status || 'FREE',
          todayCompletedJobs: res.data.todayCompletedJobs || 0,
          walletBalance: res.data.walletBalance || 0,
        });
        return;
      }

      // 2. Fallback nếu là tài khoản Chủ Gara đang mở màn hình này
      const ownerRes: any = await axiosClient.get('/garages/me');
      if (ownerRes?.data) {
        setGarageInfo({
          garageName: ownerRes.data.name || 'Gara Cứu Hộ',
          garageAddress: ownerRes.data.address || 'Chưa cập nhật địa chỉ cơ sở',
          garagePhone: ownerRes.data.phone,
        });
        return;
      }
    } catch (e: any) {
      // Nếu /garages/staff/me gặp lỗi (VD: tài khoản là Chủ Gara), thử gọi /garages/me
      try {
        const ownerRes: any = await axiosClient.get('/garages/me');
        if (ownerRes?.data) {
          setGarageInfo({
            garageName: ownerRes.data.name || 'Gara Cứu Hộ',
            garageAddress: ownerRes.data.address || 'Chưa cập nhật địa chỉ cơ sở',
            garagePhone: ownerRes.data.phone,
          });
          return;
        }
      } catch (errOwner: any) {
        console.log('Error fetching garage info:', errOwner.message);
      }
    } finally {
      setLoadingGarage(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      fetchStaffGarageInfo();
    }, [fetchStaffGarageInfo])
  );

  // Custom Alert state
  const [alertConfig, setAlertConfig] = useState<{
    visible: boolean;
    type: AlertType;
    title: string;
    message: string;
    confirmText?: string;
    cancelText?: string;
    onConfirm?: () => void;
    onCancel?: () => void;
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
    onConfirm?: () => void,
    onCancel?: () => void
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
      onCancel: () => {
        setAlertConfig((prev) => ({ ...prev, visible: false }));
        if (onCancel) onCancel();
      },
    });
  };

  // Đổi Avatar nhanh
  const handleUpdateAvatar = async (newAvatarUrl: string) => {
    try {
      if (user) {
        await authApi.updateProfile({
          userId: user.id,
          fullName: user.fullName || '',
          phone: user.phone || '',
          email: user.email,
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

  const openEditProfile = () => {
    setShowAvatarMenu(false);
    router.push('/garage-staff/edit-profile' as any);
  };

  // Thôi việc / Rời khỏi Gara
  const handleLeaveGarage = () => {
    showAlert(
      'Xác nhận rời khỏi Gara',
      'Bạn có chắc chắn muốn thôi việc và rời khỏi Gara hiện tại? Sau khi rời Gara, bạn sẽ trở về tài khoản Khách hàng tự do và có thể gia nhập Gara khác.',
      'warning',
      'Xác nhận rời',
      'Hủy',
      async () => {
        try {
          await axiosClient.post('/garages/staff/leave');
          showAlert(
            'Đã rời Gara',
            'Bạn đã rời Gara thành công. Hệ thống sẽ đăng xuất để cập nhật lại vai trò tài khoản.',
            'success',
            'Đồng ý',
            undefined,
            logout
          );
        } catch (e: any) {
          const msg = e?.response?.data?.message || 'Không thể rời Gara vào lúc này.';
          showAlert('Không thể thực hiện', msg, 'error');
        }
      }
    );
  };

  const handleLogout = () => {
    showAlert(
      'Đăng xuất',
      'Bạn có chắc chắn muốn đăng xuất khỏi tài khoản SRAS trên thiết bị này không?',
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
      const msg = err?.response?.data?.message || err?.message || 'Không thể xóa tài khoản. Vui lòng kiểm tra các đơn cứu hộ đang xử lý.';
      showAlert('Lỗi', msg, 'error');
    } finally {
      setDeletingAccount(false);
    }
  };

  const displayName = user?.fullName || 'Nhân viên gara';
  const avatarUri = resolveUserAvatar(user?.avatarUrl, displayName);

  // Xác định trạng thái ca thực tế
  const isOnline = dashboardData.isOnline;
  const isBusy = dashboardData.status === 'BUSY';

  // Chuyển đổi trạng thái ca (Online <-> Offline)
  const handleToggleShiftStatus = async () => {
    if (isBusy) {
      showAlert(
        'Đang trong ca cứu hộ',
        'Bạn đang thực hiện nhiệm vụ cứu hộ (trạng thái Bận). Vui lòng hoàn thành ca cứu hộ trước khi thay đổi trạng thái ca.',
        'warning'
      );
      return;
    }

    const nextOnline = !isOnline;
    setUpdatingShiftStatus(true);
    try {
      setDashboardData((prev) => ({ ...prev, isOnline: nextOnline }));
      const res: any = await axiosClient.put('/garages/staff/me/status', { isOnline: nextOnline });
      if (res?.data?.isOnline !== undefined) {
        setDashboardData((prev) => ({ ...prev, isOnline: Boolean(res.data.isOnline) }));
      }
      showAlert(
        'Đã đổi trạng thái ca',
        nextOnline
          ? 'Bạn đã bật trạng thái Sẵn sàng nhận cuốc cứu hộ.'
          : 'Bạn đã chuyển sang trạng thái Nghỉ ca (Tạm ngưng nhận cuốc).',
        'success'
      );
    } catch (err: any) {
      setDashboardData((prev) => ({ ...prev, isOnline: !nextOnline }));
      showAlert('Lỗi', err?.response?.data?.message || 'Không thể cập nhật trạng thái ca', 'error');
    } finally {
      setUpdatingShiftStatus(false);
    }
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      <StatusBar barStyle="dark-content" />

      <AccountTitleBar title="Hồ sơ" />

      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        <ProfileSummary
          avatarUri={resolveFileUrl(avatarUri)}
          name={displayName}
          role="Thợ cứu hộ"
          phone={user?.phone}
          email={user?.email}
          onPressAvatar={() => setShowAvatarMenu(true)}
        />

        {/* Ca trực: bật/tắt nhận cuốc ngay tại đây; đang bận thì công tắc khoá và nói lý do */}
        <SettingsGroup title="Ca trực">
          <SettingsRow
            icon={Radio}
            label="Sẵn sàng nhận cuốc"
            detail={
              isBusy
                ? 'Đang làm cuốc cứu hộ — xong cuốc mới đổi được'
                : isOnline
                  ? 'Gara có thể giao cuốc mới cho bạn'
                  : 'Đang nghỉ ca, không nhận cuốc mới'
            }
            trailing={
              <Switch
                value={isOnline}
                onValueChange={handleToggleShiftStatus}
                disabled={updatingShiftStatus}
                trackColor={{ false: C.borderStrong, true: C.positive }}
                thumbColor={C.surface}
                accessibilityLabel="Sẵn sàng nhận cuốc"
              />
            }
          />
          <SettingsRow
            icon={History}
            label="Lịch sử cứu hộ"
            value={`${dashboardData.todayCompletedJobs} ca hôm nay`}
            onPress={() => router.push('/garage-staff/wallet' as any)}
          />
        </SettingsGroup>

        {/* Gara trực thuộc */}
        <View style={styles.garageCard}>
          <Txt variant="label" tone="muted">
            Gara trực thuộc
          </Txt>
          {loadingGarage && !garageInfo.garageName ? (
            <>
              <Skeleton width="60%" height={20} />
              <Skeleton width="85%" height={16} />
            </>
          ) : (
            <>
              <View style={styles.garageLine}>
                <Building2 size={20} color={C.muted} strokeWidth={2} />
                <Txt variant="heading" style={styles.flex1}>
                  {garageInfo.garageName || 'Chưa có thông tin gara'}
                </Txt>
              </View>
              <View style={styles.garageLine}>
                <MapPin size={18} color={C.iconFaint} strokeWidth={2} />
                <Txt variant="meta" tone="muted" numberOfLines={2} style={styles.flex1}>
                  {garageInfo.garageAddress || 'Chưa cập nhật địa chỉ'}
                </Txt>
              </View>
            </>
          )}
        </View>

        <SettingsGroup title="Tài khoản">
          <SettingsRow
            icon={User}
            label="Thông tin cá nhân"
            detail="Họ tên, số điện thoại, email"
            onPress={() => router.push('/garage-staff/edit-profile' as any)}
          />
          <SettingsRow icon={Lock} label="Đổi mật khẩu" onPress={() => router.push('/garage-staff/change-password' as any)} />
        </SettingsGroup>

        <SettingsGroup>
          <SettingsRow
            icon={DoorOpen}
            label="Rời khỏi gara"
            detail="Thôi việc và trở về tài khoản khách hàng"
            tone="danger"
            onPress={handleLeaveGarage}
          />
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
        onEditProfile={openEditProfile}
      />

      {/* Avatar Picker Modal */}
      <AvatarPickerModal
        visible={showAvatarPicker}
        currentAvatarUrl={avatarUri}
        userName={displayName}
        onClose={() => setShowAvatarPicker(false)}
        onSelectAvatar={handleUpdateAvatar}
      />

      {/* Custom Alert */}
      <CustomAlert
        visible={alertConfig.visible}
        type={alertConfig.type}
        title={alertConfig.title}
        message={alertConfig.message}
        confirmText={alertConfig.confirmText}
        cancelText={alertConfig.cancelText}
        onConfirm={alertConfig.onConfirm}
        onCancel={alertConfig.onCancel || (() => setAlertConfig((prev) => ({ ...prev, visible: false })))}
        onClose={() => setAlertConfig((prev) => ({ ...prev, visible: false }))}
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
  scrollContent: { padding: S.lg, paddingBottom: S.xxl, gap: S.xl },
  garageCard: {
    backgroundColor: C.surface,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: R.card,
    padding: S.lg,
    gap: S.sm,
  },
  garageLine: { flexDirection: 'row', alignItems: 'flex-start', gap: S.sm },
});
