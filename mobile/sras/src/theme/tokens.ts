// Design token cho luồng cứu hộ của khách — nguồn duy nhất cho màu, chữ, khoảng cách, bo góc, độ nổi.
// Quy tắc đầy đủ & lý do: docs/design-system.md. Tỉ lệ tương phản ghi kèm đã đo theo WCAG 2.1.
// Chỉ giao diện sáng: luồng dùng ngoài trời nên cần tương phản cao; tên token theo vai trò để thêm dark sau.
import type { TextStyle, ViewStyle } from 'react-native';

export const C = {
  // Nền & bề mặt
  ground: '#f8fafc', // nền màn
  surface: '#ffffff', // thẻ, sheet, thanh nút
  sunken: '#f1f5f9', // ô nhập, vùng lõm, skeleton nền
  skeleton: '#e2e8f0',
  // Đường
  border: '#e2e8f0', // viền thẻ / ô nhập
  borderStrong: '#cbd5e1', // viền điều khiển (chip, nút phụ)
  rule: '#f1f5f9', // kẻ dòng trong danh sách
  // Chữ (trên nền trắng)
  ink: '#0f172a', // 17.9:1
  muted: '#475569', // 7.6:1 — chữ phụ
  faint: '#64748b', // 4.8:1 — chỉ meta >= 13px
  iconFaint: '#94a3b8', // chỉ cho icon/trang trí, KHÔNG dùng cho chữ
  onFill: '#ffffff', // chữ trên nút đặc (primary/negative/info/ink)
  // Cam thương hiệu
  accent: '#ea580c', // điểm nhấn: ghim, viền đang chọn, tiến trình, dữ liệu
  accentSoft: '#fff7ed', // nền mục đang chọn
  accentBorder: '#fdba74',
  accentInk: '#9a3412', // chữ cam trên accentSoft (6.9:1)
  // Nền nút chính: cam thương hiệu (chọn theo thẩm mỹ). Chữ trắng 3.6:1 — chỉ đạt chuẩn chữ lớn,
  // nên nhãn nút luôn 17px đậm 700; không dùng màu này làm nền cho chữ nhỏ.
  primary: '#ea580c',
  primaryPressed: '#c2410c',
  // Trạng thái: nền / chữ / viền / màu đặc
  positive: '#15803d',
  positiveBg: '#dcfce7',
  positiveInk: '#14532d',
  positiveBorder: '#86efac',
  negative: '#b91c1c',
  negativeBg: '#fee2e2',
  negativeInk: '#991b1b',
  negativeBorder: '#fca5a5',
  warning: '#b45309',
  warningBg: '#fffbeb',
  warningInk: '#92400e',
  warningBorder: '#fde68a',
  info: '#1d4ed8', // xanh dương duy nhất của luồng: "đang di chuyển", dẫn đường
  infoBg: '#eff6ff',
  infoInk: '#1e3a8a',
  infoBorder: '#bfdbfe',
  star: '#b45309', // sao đánh giá đã tô (đọc được cả khi là chữ)
  starEmpty: '#cbd5e1',
  // Điều khiển bị khóa: vẫn đọc được (6.2:1) nhưng rõ là không bấm được
  disabledBg: '#e2e8f0',
  disabledInk: '#475569',
  scrim: 'rgba(15,23,42,0.5)',
  shadow: '#000000',
} as const;

export type Tone = 'neutral' | 'accent' | 'info' | 'positive' | 'warning' | 'negative';

/** Bộ màu theo tone cho banner, pill, hero. `solid` = màu icon / chữ nhấn trên nền trắng. */
export const TONE: Record<Tone, { bg: string; ink: string; border: string; solid: string }> = {
  neutral: { bg: C.sunken, ink: C.ink, border: C.border, solid: C.muted },
  accent: { bg: C.accentSoft, ink: C.accentInk, border: C.accentBorder, solid: C.primary },
  info: { bg: C.infoBg, ink: C.infoInk, border: C.infoBorder, solid: C.info },
  positive: { bg: C.positiveBg, ink: C.positiveInk, border: C.positiveBorder, solid: C.positive },
  warning: { bg: C.warningBg, ink: C.warningInk, border: C.warningBorder, solid: C.warning },
  negative: { bg: C.negativeBg, ink: C.negativeInk, border: C.negativeBorder, solid: C.negative },
};

/** Thang chữ — 6 vai trò, tối thiểu 13px, chỉ 400/600/700. */
export const T = {
  figure: { fontSize: 32, lineHeight: 38, fontWeight: '700', letterSpacing: -0.5 },
  title: { fontSize: 22, lineHeight: 28, fontWeight: '700', letterSpacing: -0.2 },
  heading: { fontSize: 17, lineHeight: 22, fontWeight: '600' },
  body: { fontSize: 15, lineHeight: 22, fontWeight: '400' },
  label: { fontSize: 13, lineHeight: 18, fontWeight: '600' },
  meta: { fontSize: 13, lineHeight: 18, fontWeight: '400' },
} as const satisfies Record<string, TextStyle>;

export type TextVariant = keyof typeof T;

/** Ô nhập dùng 16px để dễ đọc ngoài trời. */
export const INPUT_TEXT: TextStyle = { fontSize: 16, lineHeight: 22, color: C.ink };

/** Khoảng cách — thang 4. */
export const S = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 } as const;

/** Lề màn, padding thẻ, khoảng cách giữa khối. */
export const LAYOUT = { gutter: 16, cardPad: 16, sectionGap: 24 } as const;

/** Vùng chạm: tối thiểu 44, nút chính 52, nút liên hệ 48. */
export const HIT = { min: 44, contact: 48, primary: 52 } as const;

/** Bo góc — chỉ các giá trị này. */
export const R = { field: 12, card: 16, sheet: 24, pill: 999 } as const;

/**
 * Màu nhận diện người cho avatar chữ cái (tin nhắn, cuộc gọi): nền nhạt + chữ đậm cùng sắc (≥ 6.5:1), các sắc cách
 * nhau ≥ 50°. Chỉ là nhận diện — không dùng làm màu dữ liệu/trạng thái.
 */
export const AVATAR_TINTS = [
  { bg: '#e0f2fe', ink: '#075985' }, // sky
  { bg: '#dcfce7', ink: '#166534' }, // xanh lá
  { bg: '#fef3c7', ink: '#92400e' }, // hổ phách
  { bg: '#ffe4e6', ink: '#9f1239' }, // hồng
  { bg: '#e2e8f0', ink: '#334155' }, // xám
] as const;

/**
 * Màn gọi thoại: nền tối trung tính phẳng (không gradient, không navy) để avatar, tên và đồng hồ nổi bật;
 * màu chỉ nằm trên nút Nghe / Từ chối / Kết thúc và chấm "đang gọi".
 */
export const CALL = {
  ground: '#111111',
  raised: '#262626', // nút tròn phụ (mic, thu nhỏ), nền avatar
  raisedPressed: '#3a3a3a',
  text: '#ffffff',
  muted: '#b4b4b4', // 9.6:1 trên ground
  accept: '#16a34a',
  acceptPressed: '#15803d',
  decline: '#dc2626',
  declinePressed: '#b91c1c',
  live: '#4ade80', // chấm "đang trong cuộc gọi"
  warn: '#fbbf24', // "Đang kết nối lại…" (11:1 trên ground)
} as const;

/** Độ nổi: thẻ đứng yên không đổ bóng. Chỉ thứ thực sự nổi mới có bóng (đen, không màu). */
export const E: Record<'e1' | 'e2' | 'e3', ViewStyle> = {
  e1: { shadowColor: C.shadow, shadowOpacity: 0.12, shadowRadius: 8, shadowOffset: { width: 0, height: 2 }, elevation: 4 }, // nút nổi trên bản đồ
  e2: { shadowColor: C.shadow, shadowOpacity: 0.1, shadowRadius: 12, shadowOffset: { width: 0, height: -2 }, elevation: 12 }, // sheet, thanh nút cố định
  e3: { shadowColor: C.shadow, shadowOpacity: 0.18, shadowRadius: 24, shadowOffset: { width: 0, height: 8 }, elevation: 20 }, // modal
};

/** Chuyển động (ms). Chỉ animate transform/opacity. */
export const MOTION = { press: 120, state: 200, sheet: 280 } as const;

export const NUM: TextStyle = { fontVariant: ['tabular-nums'] };

/** Trần phóng chữ hệ thống cho chỗ chật (nhãn nút, pill). */
export const MAX_FONT_SCALE = 1.4;
