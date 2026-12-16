import { useCallback, useState } from 'react';
import { useRouter } from 'expo-router';
import { useSSO, useAuth as useClerkAuth, useClerk } from '@clerk/expo';
import { authApi } from '../api/authApi';
import { useAuth } from '../contexts/AuthContext';
import { runClerkSsoFlow, cleanupClerkSession } from '../utils/clerkSso';

/**
 * Đăng nhập Apple qua Clerk (OAuth trên trình duyệt → chạy được cả iOS, Android và Expo Go).
 * Cùng kiểu token-exchange với Google nhưng gọi endpoint riêng `/auth/clerk/apple/exchange`;
 * khách mới đi tiếp màn `google-phone` (SĐT + OTP) với `provider: 'apple'`.
 */
export function useAppleSignIn(onError: (message: string) => void) {
  const router = useRouter();
  const { login } = useAuth();
  const { startSSOFlow } = useSSO();
  const { getToken, signOut: clerkSignOut, isSignedIn: isClerkSignedIn } = useClerkAuth();
  const clerk = useClerk();
  const [isAppleLoading, setIsAppleLoading] = useState(false);

  const signInWithApple = useCallback(async () => {
    try {
      onError('');
      setIsAppleLoading(true);

      // 1. Chạy Apple OAuth qua Clerk an toàn (tránh lỗi "You are signed out" trên iOS)
      const sso = await runClerkSsoFlow({
        strategy: 'oauth_apple',
        startSSOFlow,
        clerk,
        isSignedIn: Boolean(isClerkSignedIn),
        getToken,
        clerkSignOut,
        providerLabel: 'Apple',
      });
      if (!sso) return;

      // 2. Đổi Clerk token lấy JWT của hệ thống (backend tự lấy email từ Clerk, không tin client)
      const result = await authApi.appleExchange(sso.clerkToken);

      if (result.exists && result.auth) {
        await login(result.auth.accessToken, result.auth.refreshToken, result.auth.user);
        const role = result.auth.user?.role?.toUpperCase();
        if (role === 'GARAGE_OWNER') {
          router.replace('/garage-owner');
        } else if (role === 'GARAGE_STAFF') {
          router.replace('/garage-staff/home');
        } else {
          router.replace(result.isNewUser ? ({ pathname: '/customer', params: { welcome: '1' } } as any) : '/customer');
        }
      } else {
        // Khách mới → bổ sung số điện thoại + OTP (dùng chung màn với Google)
        router.push({
          pathname: '/auth/google-phone',
          params: {
            registrationToken: result.registrationToken || '',
            email: result.email,
            fullName: result.fullName,
            avatarUrl: result.avatarUrl || '',
            provider: 'apple',
          },
        });
      }
    } catch (error: any) {
      onError(
        error.response?.data?.message || error.message || 'Đăng nhập Apple thất bại. Vui lòng thử lại.',
      );
    } finally {
      // App chỉ mượn Clerk để xác thực Apple → xong (kể cả lỗi) thì dọn phiên Clerk an toàn
      await cleanupClerkSession(clerk, clerkSignOut);
      setIsAppleLoading(false);
    }
  }, [onError, startSSOFlow, clerk, isClerkSignedIn, getToken, clerkSignOut, login, router]);

  return { signInWithApple, isAppleLoading };
}
