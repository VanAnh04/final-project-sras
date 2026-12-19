import React, { useState, useEffect, useCallback } from 'react';
import { View, StyleSheet, ScrollView, StatusBar, Switch, Alert } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useUser } from '@clerk/expo';
import { useAuth } from '../../contexts/AuthContext';
import { useGarageSettings } from '../../contexts/GarageSettingsContext';
import { authApi } from '../../api/authApi';
import axiosClient, { resolveFileUrl } from '../../api/axiosClient';
import { garageApi } from '../../api/garageApi';
import { notificationApi, NotificationDto } from '../../api/notificationApi';
import GarageSystemAlertsModal, { isGarageWarningNotification } from '../../components/GarageSystemAlertsModal';
import CustomAlert, { AlertType } from '../../components/ui/CustomAlert';
import AvatarPickerModal from '../../components/ui/AvatarPickerModal';
import DeleteAccountConfirmModal from '../../components/ui/DeleteAccountConfirmModal';
import { resolveUserAvatar } from '../../utils/avatar';
import {
  Bell,
  Building2,
  Landmark,
  Lock,
  LogOut,
  Package,
  ShieldAlert,
  Star,
  Trash2,
  User,
  Users,
  Zap,
} from 'lucide-react-native';
import { C, MAX_FONT_SCALE, R, S } from '@/theme/tokens';
import { StatusPill, Txt } from '@/components/rescue';
import {
  AccountTitleBar,
  AvatarActionSheet,
  ProfileSummary,
  SettingsGroup,
  SettingsRow,
} from '../../components/account/AccountUi';

export default function GarageSettingsScreen() {
  const router = useRouter();
  const { user, logout, updateUser } = useAuth();
  const { user: clerkUser } = useUser();
  const { autoAccept, setAutoAccept } = useGarageSettings();

  const [showAvatarMenu, setShowAvatarMenu] = useState(false);
  const [showAvatarPicker, setShowAvatarPicker] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [notifications, setNotifications] = useState<NotificationDto[]>([]);
  const [showAlertsModal, setShowAlertsModal] = useState(false);
  const isReceivingOrders = autoAccept;

  const settingsParams = useLocalSearchParams<{ openNotif?: string }>();

  useEffect(() => {
    if (settingsParams.openNotif === '1') {
      setShowAlertsModal(true);
      router.setParams({ openNotif: undefined });
    }
  }, [settingsParams.openNotif]);

  const [garageInfo, setGarageInfo] = useState<{
    name: string;
    address: string;
    phone: string;
    status: string;
  }>({
    name: 'Gara Cứu Hộ',
    address: 'Đang tải địa chỉ cơ sở...',
    phone: user?.phone || '',
    status: 'Đang hoạt động',
  });

  const fetchNotifications = useCallback(async () => {
    try {
      const list = await notificationApi.getRecent();
      if (Array.isArray(list)) {
        setNotifications(list);
      }
    } catch {}
  }, []);

  const handleMarkNotificationRead = async (id: number) => {
    setNotifications((prev) =>
      prev.map((n) => (n.id === id ? { ...n, isRead: true } : n))
    );
    try {
      await notificationApi.markRead(id);
    } catch {}
  };

  const handleMarkAllNotificationsRead = async () => {
    setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
    try {
      await notificationApi.markAllRead();
    } catch {}
  };

  const unreadCount = notifications.filter((n) => !n.isRead).length;
  const warningCount = notifications.filter((n) => isGarageWarningNotification(n)).length;

  const fetchGarage = useCallback(async () => {
    try {
      fetchNotifications();
      const res: any = await axiosClient.get('/garages/me');
      if (res?.data) {
        setGarageInfo({
          name: res.data.name || 'Gara Cứu Hộ',
          address: res.data.address || 'Chưa cập nhật địa chỉ cơ sở',
          phone: res.data.phone || user?.phone || '',
          status: res.data.status === 'APPROVED' ? 'Đã xác thực & cấp phép hoạt động' : 'Đang hoạt động',
        });
      }
    } catch (e: any) {
      console.log('Error fetching garage owner info:', e.message);
    }
  }, [user, fetchNotifications]);

  useFocusEffect(
    useCallback(() => {
      fetchGarage();
    }, [fetchGarage])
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

  const handleLogout = () => {
    showAlert(
      'Đăng xuất',
      'Bạn có chắc chắn muốn đăng xuất khỏi tài khoản Quản trị Gara không?',
      'warning',
      'Đăng xuất',
      'Hủy',
      async () => {
        // Tắt trạng thái nhận đơn trước khi đăng xuất (best-effort, không chặn logout nếu lỗi mạng).
        try {
          await garageApi.setOnline(false);
        } catch {}
        await logout();
      }
    );
  };

  const handleDeleteAccount = () => {
    setShowDeleteModal(true);
  };

  const executeDeleteAccount = async () => {
    try {
      setDeletingAccount(true);
      try {
        await garageApi.setOnline(false);
      } catch {}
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

  const handleUpdateAvatar = async (newAvatarUrl: string) => {
    try {
      if (user) {
        await authApi.updateProfile({
          userId: user.id,
          fullName: user.fullName || '',
          phone: user.phone || '',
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
    router.push('/garage-owner/edit-profile' as any);
  };

  const avatarUri = resolveUserAvatar(user?.avatarUrl, user?.fullName || 'Chủ cơ sở Gara');
  const displayName = user?.fullName || 'Chủ cơ sở Gara';

  // `garageInfo.status` chỉ mang câu "Đã xác thực…" khi backend trả APPROVED → chỉ khi đó mới hiện pill xác thực.
  const garageVerified = garageInfo.status.startsWith('Đã xác thực');

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <StatusBar barStyle="dark-content" />

      <AccountTitleBar
        title="Tài khoản"
        action={{ icon: Bell, label: 'Thông báo hệ thống', onPress: () => setShowAlertsModal(true), dot: unreadCount > 0 }}
      />

      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        <ProfileSummary
          avatarUri={resolveFileUrl(avatarUri)}
          name={displayName}
          role="Chủ gara"
          phone={user?.phone}
          email={user?.email}
          onPressAvatar={() => setShowAvatarMenu(true)}
        />

        {/* Nhận đơn: việc vận hành quan trọng nhất của màn — công tắc nằm ngay đầu */}
        <SettingsGroup title="Nhận đơn">
          <SettingsRow
            icon={Zap}
            label="Tự động nhận đơn"
            detail={
              isReceivingOrders ? 'Đang sẵn sàng nhận yêu cầu cứu hộ mới' : 'Đang tạm dừng nhận yêu cầu cứu hộ mới'
            }
            trailing={
              <Switch
                value={isReceivingOrders}
                accessibilityLabel="Tự động nhận đơn"
                onValueChange={async (val) => {
                  if (val) {
                    try {
                      const g = await garageApi.getMyGarage();
                      const credit = g?.creditBalance ?? 0;
                      if (credit < 500000) {
                        Alert.alert(
                          'Số dư ví không đủ điều kiện',
                          `Ví tín dụng hiện có ${credit.toLocaleString('vi-VN')}đ. Quy định hệ thống yêu cầu số dư tối thiểu 500.000đ để bật nhận đơn tự động.`,
                          [
                            { text: 'Đóng', style: 'cancel' },
                            { text: 'Nạp tiền ngay', onPress: () => router.push('/garage-owner/wallet' as any) },
                          ]
                        );
                        return;
                      }
                    } catch {}
                  }
                  setAutoAccept(val);
                  showAlert(
                    val ? 'Đã bật nhận đơn' : 'Đã tạm dừng nhận đơn',
                    val
                      ? 'Gara của bạn hiện đang ở trạng thái trực chiến và sẽ nhận được thông báo cứu hộ tức thì.'
                      : 'Gara của bạn đã tạm dừng nhận đơn mới. Các đơn đang xử lý vẫn tiếp tục bình thường.',
                    val ? 'success' : 'info'
                  );
                }}
                trackColor={{ false: C.borderStrong, true: C.positive }}
                thumbColor={C.surface}
              />
            }
          />
        </SettingsGroup>

        <SettingsGroup title="Gara">
          <SettingsRow
            icon={Building2}
            label="Hồ sơ gara"
            detail={`${garageInfo.name} · ${garageInfo.address}`}
            badge={garageVerified ? <StatusPill tone="positive" label="Đã xác thực" /> : undefined}
            onPress={() => router.push('/garage-owner/garage-profile')}
          />
          <SettingsRow
            icon={Users}
            label="Nhân viên"
            detail="Thợ cứu hộ, phân công và trạng thái ca"
            onPress={() => router.push({ pathname: '/garage-owner/staff', params: { from: 'settings' } })}
          />
          <SettingsRow
            icon={Package}
            label="Dịch vụ & kho phụ tùng"
            detail="Bảng giá dịch vụ, tồn kho phụ tùng"
            onPress={() => router.push('/garage-owner/inventory')}
          />
          <SettingsRow
            icon={Star}
            label="Đánh giá"
            detail="Điểm sao và nhận xét về gara, thợ"
            onPress={() => router.push({ pathname: '/garage-owner/reviews', params: { from: 'settings' } })}
          />
          <SettingsRow
            icon={Landmark}
            label="Tài khoản nhận tiền"
            detail="Ngân hàng nhận tiền rút từ ví"
            onPress={() => router.push('/garage-owner/bank-account' as any)}
          />
          <SettingsRow
            icon={ShieldAlert}
            label="Cảnh báo từ hệ thống"
            detail={warningCount > 0 ? `${warningCount} đề xuất khắc phục cho gara` : 'Nhận xét vận hành và hướng khắc phục'}
            badge={
              unreadCount > 0 ? (
                <View style={styles.newBadge}>
                  <Txt variant="label" num maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: C.negativeInk }}>
                    {unreadCount} mới
                  </Txt>
                </View>
              ) : undefined
            }
            onPress={() => setShowAlertsModal(true)}
          />
        </SettingsGroup>

        <SettingsGroup title="Tài khoản">
          <SettingsRow
            icon={User}
            label="Thông tin cá nhân"
            detail="Họ tên, số điện thoại, email"
            onPress={() => router.push('/garage-owner/edit-profile' as any)}
          />
          <SettingsRow icon={Lock} label="Đổi mật khẩu" onPress={() => router.push('/garage-owner/change-password')} />
        </SettingsGroup>

        <SettingsGroup>
          <SettingsRow icon={LogOut} label="Đăng xuất" detail="Gara sẽ tự tắt nhận đơn" tone="danger" onPress={handleLogout} />
          <SettingsRow
            icon={Trash2}
            label="Xóa tài khoản"
            detail="Xóa vĩnh viễn tài khoản gara và toàn bộ dữ liệu"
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

      {/* Modern Avatar Picker Modal */}
      <AvatarPickerModal
        visible={showAvatarPicker}
        currentAvatarUrl={avatarUri}
        userName={displayName}
        onClose={() => setShowAvatarPicker(false)}
        onSelectAvatar={handleUpdateAvatar}
      />

      {/* Modern Custom Alert */}
      <CustomAlert
        visible={alertConfig.visible}
        type={alertConfig.type}
        title={alertConfig.title}
        message={alertConfig.message}
        confirmText={alertConfig.confirmText}
        cancelText={alertConfig.cancelText}
        onConfirm={alertConfig.onConfirm}
        onClose={() => setAlertConfig((prev) => ({ ...prev, visible: false }))}
      />

      <GarageSystemAlertsModal
        visible={showAlertsModal}
        from="settings"
        onClose={() => setShowAlertsModal(false)}
        notifications={notifications}
        onMarkRead={handleMarkNotificationRead}
        onMarkAllRead={handleMarkAllNotificationsRead}
        onRefresh={fetchNotifications}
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
  container: { flex: 1, backgroundColor: C.ground },
  scrollContent: { padding: S.lg, paddingBottom: S.xxl, gap: S.xl },
  newBadge: {
    backgroundColor: C.negativeBg,
    borderColor: C.negativeBorder,
    borderWidth: 1,
    borderRadius: R.pill,
    paddingHorizontal: S.sm,
    minHeight: 24,
    justifyContent: 'center',
    flexShrink: 0,
  },
});
