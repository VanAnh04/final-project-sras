import React from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { Tabs } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LayoutDashboard, Wrench, Wallet, MessageCircle, User, Compass } from 'lucide-react-native';
import IncomingRescueModal from '../../components/IncomingRescueModal';
import { GarageSettingsProvider } from '../../contexts/GarageSettingsContext';
import { GarageOrdersProvider } from '../../contexts/GarageOrdersContext';

function CustomGarageTabBar({ state, descriptors, navigation, emitter, navigateToTab }: any) {
  const insets = useSafeAreaInsets();

  const tabConfig: Record<string, { label: string; icon: (props: { color: string; size: number }) => React.ReactNode }> = {
    index: {
      label: 'Tổng quan',
      icon: ({ color, size }) => <LayoutDashboard size={size} color={color} />,
    },
    orders: {
      label: 'Đơn cứu hộ',
      icon: ({ color, size }) => <Wrench size={size} color={color} />,
    },
    wallet: {
      label: 'Ví tiền',
      icon: ({ color, size }) => <Wallet size={size} color={color} />,
    },
    messages: {
      label: 'Tin nhắn',
      icon: ({ color, size }) => <MessageCircle size={size} color={color} />,
    },
    settings: {
      label: 'Tài khoản',
      icon: ({ color, size }) => <User size={size} color={color} strokeWidth={2.3} />,
    },
  };

  // Only render main 5 tabs in bottom bar
  const mainTabNames = ['index', 'orders', 'wallet', 'messages', 'settings'];
  const currentRoute = state.routes[state.index];
  const currentRouteName = currentRoute?.name;
  const currentOptions = descriptors[currentRoute?.key]?.options;
  if ((currentOptions?.tabBarStyle as any)?.display === 'none' || !mainTabNames.includes(currentRouteName)) {
    return null; // Ẩn thanh tab ở các màn phụ (chỉnh sửa, đổi mật khẩu, thêm nhân viên/xe, chi tiết hồ sơ, rút tiền...)
  }

  const visibleRoutes = state.routes.filter((r: any) => mainTabNames.includes(r.name));

  return (
    <View style={[styles.tabBarWrapper, { paddingBottom: Math.max(insets.bottom, 8) }]}>
      <View style={styles.tabBarContainer}>
        {visibleRoutes.map((route: any) => {
          const routeIndex = state.routes.findIndex((r: any) => r.key === route.key);
          const { options } = descriptors[route.key];
          const isFocused = state.index === routeIndex;
          const config = tabConfig[route.name] || {
            label: options.title || route.name,
            icon: ({ color, size }: any) => <Compass size={size} color={color} />,
          };

          const onPress = () => {
            const event = emitter
              ? emitter.emit({
                  type: 'tabPress',
                  target: route.key,
                  canPreventDefault: true,
                })
              : navigation?.emit
              ? navigation.emit({
                  type: 'tabPress',
                  target: route.key,
                  canPreventDefault: true,
                })
              : { defaultPrevented: false };

            if (!isFocused && !event?.defaultPrevented) {
              if (navigateToTab) {
                navigateToTab(route.key);
              } else if (navigation?.navigate) {
                navigation.navigate(route.name);
              }
            }
          };

          const onLongPress = () => {
            if (emitter) {
              emitter.emit({ type: 'tabLongPress', target: route.key });
            } else if (navigation?.emit) {
              navigation.emit({ type: 'tabLongPress', target: route.key });
            }
          };

          // Giống thanh tab của nhân viên: tab đang chọn sáng icon + chữ màu cam, tab khác xám.
          const color = isFocused ? '#ea580c' : '#64748b';

          return (
            <TouchableOpacity
              key={route.key}
              accessibilityRole="button"
              accessibilityState={isFocused ? { selected: true } : {}}
              onPress={onPress}
              onLongPress={onLongPress}
              activeOpacity={0.7}
              style={styles.tabItem}
            >
              <View style={styles.iconWrapper}>{config.icon({ color, size: 22 })}</View>
              <Text style={[styles.tabLabel, isFocused && styles.tabLabelActive]}>
                {config.label}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>
    </View>
  );
}

export default function GarageOwnerTabsLayout() {
  return (
    <GarageSettingsProvider>
      <GarageOrdersProvider>
        {/* Popup "cuốc cứu hộ mới" kiểu Grab — hiện ở mọi tab của gara */}
        <IncomingRescueModal />
        <Tabs
          backBehavior="history"
          tabBar={(props) => <CustomGarageTabBar {...props} />}
          screenOptions={{
            headerShown: false,
          }}
        >
          <Tabs.Screen
            name="index"
            options={{
              title: 'Tổng quan',
            }}
          />
          <Tabs.Screen
            name="orders"
            options={{
              title: 'Đơn cứu hộ',
            }}
          />
          <Tabs.Screen
            name="wallet"
            options={{
              title: 'Ví tiền',
            }}
          />
          <Tabs.Screen
            name="messages"
            options={{
              title: 'Tin nhắn',
            }}
          />
          {/* Màn phụ: không dùng `href: null` — từ expo-router SDK 58, tab ẩn khi được mở sẽ bị replace
              về tab đầu (trang home). CustomGarageTabBar đã tự lọc theo mainTabNames. */}
          <Tabs.Screen
            name="settings"
            options={{
              title: 'Tài khoản',
            }}
          />
          <Tabs.Screen
            name="staff"
            options={{
              title: 'Nhân viên',
              tabBarStyle: { display: 'none' },
            }}
          />
          <Tabs.Screen
            name="garage-profile"
            options={{
              title: 'Hồ sơ Gara',
              tabBarStyle: { display: 'none' },
            }}
          />
          <Tabs.Screen
            name="inventory"
            options={{
              title: 'Dịch vụ & Kho Phụ tùng',
              tabBarStyle: { display: 'none' },
            }}
          />
          <Tabs.Screen
            name="service-pricing"
            options={{
              title: 'Thiết lập bảng giá',
              tabBarStyle: { display: 'none' },
            }}
          />
          <Tabs.Screen
            name="edit-profile"
            options={{
              title: 'Chỉnh sửa hồ sơ',
              tabBarStyle: { display: 'none' },
            }}
          />
          <Tabs.Screen
            name="change-password"
            options={{
              title: 'Đặt lại mật khẩu',
              tabBarStyle: { display: 'none' },
            }}
          />
          <Tabs.Screen
            name="order-detail"
            options={{
              title: 'Chi tiết cứu hộ',
              tabBarStyle: { display: 'none' },
            }}
          />
          <Tabs.Screen
            name="repair-progress"
            options={{
              title: 'Tiến độ sửa chữa tại xưởng',
              tabBarStyle: { display: 'none' },
            }}
          />
          <Tabs.Screen
            name="add-vehicle"
            options={{
              title: 'Thêm xe cứu hộ',
              tabBarStyle: { display: 'none' },
            }}
          />
          <Tabs.Screen
            name="withdraw"
            options={{
              title: 'Rút tiền',
              tabBarStyle: { display: 'none' },
            }}
          />
          <Tabs.Screen
            name="bank-account"
            options={{
              title: 'Tài khoản nhận tiền',
              tabBarStyle: { display: 'none' },
            }}
          />
          <Tabs.Screen
            name="withdrawals"
            options={{
              title: 'Lịch sử rút tiền',
              tabBarStyle: { display: 'none' },
            }}
          />
          <Tabs.Screen
            name="reviews"
            options={{
              title: 'Quản lý đánh giá',
            }}
          />
        </Tabs>
      </GarageOrdersProvider>
    </GarageSettingsProvider>
  );
}

const styles = StyleSheet.create({
  tabBarWrapper: {
    backgroundColor: '#ffffff',
    borderTopWidth: 1,
    borderTopColor: '#f1f5f9',
  },
  tabBarContainer: {
    flexDirection: 'row',
    paddingVertical: 8,
    paddingHorizontal: 4,
    justifyContent: 'space-around',
  },
  tabItem: {
    alignItems: 'center',
    gap: 4,
    flex: 1,
  },
  iconWrapper: {
    height: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabLabel: {
    fontSize: 11,
    fontWeight: '600',
    color: '#64748b',
  },
  tabLabelActive: {
    color: '#ea580c',
    fontWeight: '800',
  },
});
