import { Platform } from 'react-native';
import Constants, { ExecutionEnvironment } from 'expo-constants';
import * as AuthSession from 'expo-auth-session';
import * as WebBrowser from 'expo-web-browser';

WebBrowser.maybeCompleteAuthSession();

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Tạo redirectUrl chuẩn cho Clerk SSO:
 * - Bản build App Store / TestFlight / Dev Build: `customer://oauth-native-callback`
 *   (khớp chính xác với Allowlist trên Clerk Production và tránh lỗi parse URL trần `customer://`).
 * - Expo Go: giữ mặc định `exp://...` để không hỏng luồng dev.
 */
export function getClerkRedirectUrl(): string {
  const isExpoGo = Constants.executionEnvironment === ExecutionEnvironment.StoreClient;
  if (isExpoGo) {
    return AuthSession.makeRedirectUri();
  }
  return AuthSession.makeRedirectUri({ path: 'oauth-native-callback' });
}

function isAlreadySignedInError(error: any): boolean {
  const msg = String(error?.errors?.[0]?.message || error?.message || '').toLowerCase();
  const code = String(error?.errors?.[0]?.code || '').toLowerCase();
  return code === 'session_exists' || msg.includes('already signed in');
}

function isSignedOutError(error: any): boolean {
  const msg = String(error?.errors?.[0]?.message || error?.message || '').toLowerCase();
  const code = String(error?.errors?.[0]?.code || '').toLowerCase();
  return code === 'signed_out' || msg.includes('you are signed out');
}

export interface ClerkSsoRunParams {
  strategy: 'oauth_google' | 'oauth_apple';
  startSSOFlow: (params: any) => Promise<any>;
  clerk: any;
  isSignedIn?: boolean;
  getToken: () => Promise<string | null>;
  clerkSignOut: () => Promise<void>;
  providerLabel: string;
}

export interface ClerkSsoResult {
  clerkToken: string;
  email?: string;
  fullName?: string;
  avatarUrl?: string;
}

/**
 * Chạy luồng OAuth qua Clerk an toàn trên iOS App Store & Android:
 * 1. Chỉ signOut trước khi bắt đầu nếu thực sự đang có phiên Clerk tồn tại (tránh gọi bừa làm lệch tokenCache).
 * 2. Bật `preferEphemeralSession: true` trên iOS để ASWebAuthenticationSession luôn mở phiên sạch,
 *    tránh dính cookie phiên cũ của `clerk.sras.vn` đã bị signOut gây lỗi "You are signed out".
 * 3. Lấy token trực tiếp từ `clerk.session.getToken()` (kèm retry ngắn) ngay sau `setActive()`.
 */
export async function runClerkSsoFlow({
  strategy,
  startSSOFlow,
  clerk,
  isSignedIn,
  getToken,
  clerkSignOut,
  providerLabel,
}: ClerkSsoRunParams): Promise<ClerkSsoResult | null> {
  // 1. Chỉ thoát phiên Clerk cũ nếu thực sự đang còn phiên active
  if (isSignedIn || clerk?.session) {
    await clerkSignOut().catch(() => {});
    await sleep(200);
  }

  const redirectUrl = getClerkRedirectUrl();
  const ssoParams: any = {
    strategy,
    redirectUrl,
    // Trên iOS, dùng phiên ephemeral tránh ASWebAuthenticationSession mang cookie phiên Clerk cũ đã bị signOut
    ...(Platform.OS === 'ios' ? { authSessionOptions: { preferEphemeralSession: true } } : {}),
  };

  let ssoResult: any;
  try {
    ssoResult = await startSSOFlow(ssoParams);
  } catch (err: any) {
    // Nếu cache vừa kịp load ra phiên cũ sau khi kiểm tra → signOut sạch rồi thử lại 1 lần
    if (isAlreadySignedInError(err)) {
      await clerkSignOut().catch(() => {});
      await sleep(250);
      ssoResult = await startSSOFlow(ssoParams);
    } else if (isSignedOutError(err)) {
      await clerkSignOut().catch(() => {});
      throw new Error(`Phiên đăng nhập ${providerLabel} đã hết hạn. Vui lòng thử đăng nhập lại.`);
    } else {
      throw err;
    }
  }

  const { createdSessionId, setActive, authSessionResult, signIn, signUp } = ssoResult || {};

  // Người dùng bấm Huỷ hoặc đóng cửa sổ trình duyệt → thoát im lặng
  if (!createdSessionId) {
    if (authSessionResult && authSessionResult.type !== 'success') {
      return null;
    }
    const missing = signUp?.missingFields?.length
      ? ` (thiếu thông tin: ${signUp.missingFields.join(', ')})`
      : '';
    if (signUp?.status === 'missing_requirements' || signIn?.status === 'needs_second_factor') {
      throw new Error(`Tài khoản ${providerLabel} cần hoàn tất xác minh bổ sung${missing}.`);
    }
    return null;
  }

  // 2. Kích hoạt session vừa tạo
  const activate = setActive || clerk?.setActive;
  if (activate) {
    await activate({ session: createdSessionId });
  }

  // 3. Lấy Clerk JWT an toàn (ưu tiên đọc trực tiếp từ clerk.session mới nhất + retry ngắn)
  let clerkToken: string | null = null;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      clerkToken = (await clerk?.session?.getToken?.()) || (await getToken());
    } catch {
      clerkToken = null;
    }
    if (clerkToken) break;
    await sleep(150);
  }

  if (!clerkToken) {
    await cleanupClerkSession(clerk, clerkSignOut);
    throw new Error(`Không lấy được phiên đăng nhập ${providerLabel}. Vui lòng thử lại.`);
  }

  const activeUser = clerk?.user;
  const email = activeUser?.primaryEmailAddress?.emailAddress || undefined;
  const fullName =
    activeUser?.fullName ||
    `${activeUser?.firstName || ''} ${activeUser?.lastName || ''}`.trim() ||
    undefined;
  const avatarUrl = activeUser?.imageUrl || undefined;

  return { clerkToken, email, fullName, avatarUrl };
}

/**
 * Dọn phiên Clerk an toàn sau khi đã đổi sang JWT của backend SRAS.
 */
export async function cleanupClerkSession(
  clerk: any,
  clerkSignOut: () => Promise<void>,
): Promise<void> {
  if (clerk?.session) {
    await clerkSignOut().catch(() => {});
  }
}
