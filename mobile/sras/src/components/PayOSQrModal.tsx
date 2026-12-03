import React, { useEffect, useState, useCallback } from 'react';
import {
  Modal,
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  ScrollView,
  Image,
  Alert,
} from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { QrCode, X, Copy, RefreshCw, CheckCircle2, AlertCircle } from 'lucide-react-native';
import { paymentApi, PayOSPaymentLinkDto } from '../api/paymentApi';
import { rescueApi, RescueRequestDto } from '../api/rescueApi';
import { formatVnd } from '../utils/rescueFee';

const BRAND = '#ea580c';
const BLUE = '#2563eb';
const GREEN = '#16a34a';
const INK = '#0f172a';
const SUB = '#64748b';

interface PayOSQrModalProps {
  visible: boolean;
  requestId: number | null;
  orderCodeLabel?: string;
  fallbackAmount?: number;
  onClose: () => void;
  onPaid: (updated: RescueRequestDto) => void;
}

/**
 * Modal hiển thị mã QR VietQR (PayOS) cho Nhân viên / Chủ gara đưa khách quét trực tiếp.
 * Tự động kiểm tra trạng thái thanh toán mỗi 3 giây và tự đóng khi đơn chuyển sang PAID.
 */
export default function PayOSQrModal({
  visible,
  requestId,
  orderCodeLabel,
  fallbackAmount = 0,
  onClose,
  onPaid,
}: PayOSQrModalProps) {
  const [loading, setLoading] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [payOSData, setPayOSData] = useState<PayOSPaymentLinkDto | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  const loadQr = useCallback(async () => {
    if (!requestId) return;
    setLoading(true);
    setError(null);
    setPayOSData(null);
    try {
      const data = await paymentApi.createPayOSLink(requestId);
      setPayOSData(data);
    } catch (e: any) {
      const msg = e?.response?.data?.message || e?.message || 'Không thể tạo mã QR thanh toán';
      // Nếu đơn đã thanh toán từ trước → đồng bộ lại đơn và báo thành công
      if (String(msg).toLowerCase().includes('đã hoàn tất thanh toán')) {
        try {
          const fresh = await rescueApi.getOne(requestId);
          onPaid(fresh);
          onClose();
          Alert.alert('Đã thanh toán', 'Đơn cứu hộ này đã hoàn tất thanh toán trước đó.');
          return;
        } catch {}
      }
      setError(msg);
    } finally {
      setLoading(false);
    }
  }, [requestId, onPaid, onClose]);

  useEffect(() => {
    if (visible && requestId) {
      loadQr();
    } else if (!visible) {
      setPayOSData(null);
      setError(null);
      setCopiedField(null);
    }
  }, [visible, requestId, loadQr]);

  const checkStatus = useCallback(
    async (silent = true) => {
      if (!payOSData?.orderCode) return;
      if (!silent) setChecking(true);
      try {
        const res = await paymentApi.checkPayOSStatus(payOSData.orderCode);
        if (res && (res.status === 'PAID' || res.status === 'RATED')) {
          onPaid(res);
          onClose();
        } else if (!silent) {
          Alert.alert('Chưa nhận được giao dịch', 'Hệ thống chưa ghi nhận tiền về. Vui lòng đợi vài giây rồi thử lại.');
        }
      } catch (e: any) {
        if (!silent) {
          Alert.alert('Lỗi kiểm tra', e?.response?.data?.message || e?.message || 'Không thể kiểm tra trạng thái.');
        }
      } finally {
        if (!silent) setChecking(false);
      }
    },
    [payOSData?.orderCode, orderCodeLabel, onPaid, onClose],
  );

  // Tự động kiểm tra trạng thái thanh toán mỗi 3 giây khi đang mở QR
  useEffect(() => {
    if (!visible || !payOSData?.orderCode) return;
    const timer = setInterval(() => {
      checkStatus(true);
    }, 3000);
    return () => clearInterval(timer);
  }, [visible, payOSData?.orderCode, checkStatus]);

  const copyValue = async (text: string, field: string) => {
    try {
      await Clipboard.setStringAsync(text);
      setCopiedField(field);
      setTimeout(() => setCopiedField((prev) => (prev === field ? null : prev)), 2000);
    } catch {}
  };

  const qrUri = payOSData
    ? payOSData.bin && payOSData.accountNumber
      ? `https://img.vietqr.io/image/${payOSData.bin}-${payOSData.accountNumber}-compact2.png?amount=${payOSData.amount}&addInfo=${encodeURIComponent(payOSData.description)}&accountName=${encodeURIComponent(payOSData.accountName || '')}`
      : `https://api.qrserver.com/v1/create-qr-code/?size=280x280&data=${encodeURIComponent(payOSData.qrCode || payOSData.checkoutUrl)}`
    : null;

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.overlay}>
        <View style={styles.sheet}>
          {/* Header */}
          <View style={styles.header}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <View style={styles.headerIcon}>
                <QrCode size={19} color="#ffffff" />
              </View>
              <View>
                <Text style={styles.headerTitle}>Mã QR Thanh Toán PayOS</Text>
                <Text style={styles.headerSub}>
                  Đưa mã này cho khách quét · Đơn #{orderCodeLabel || requestId}
                </Text>
              </View>
            </View>
            <TouchableOpacity style={styles.closeBtn} onPress={onClose} activeOpacity={0.75}>
              <X size={20} color={BRAND} />
            </TouchableOpacity>
          </View>

          <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.body}>
            {loading ? (
              <View style={styles.centerBox}>
                <ActivityIndicator size="large" color={BRAND} />
                <Text style={styles.loadingText}>Đang tạo mã QR VietQR…</Text>
              </View>
            ) : error ? (
              <View style={styles.centerBox}>
                <AlertCircle size={40} color="#ef4444" />
                <Text style={styles.errorText}>{error}</Text>
                <TouchableOpacity style={styles.retryBtn} onPress={loadQr} activeOpacity={0.85}>
                  <RefreshCw size={15} color="#ffffff" />
                  <Text style={styles.retryText}>Tạo lại mã QR</Text>
                </TouchableOpacity>
              </View>
            ) : payOSData ? (
              <>
                <View style={styles.amountBox}>
                  <Text style={styles.amountLabel}>Số tiền khách cần thanh toán</Text>
                  <Text style={styles.amountValue}>{formatVnd(payOSData.amount || fallbackAmount)}</Text>
                </View>

                <View style={styles.qrCard}>
                  <Text style={styles.qrHint}>Khách mở app ngân hàng bất kỳ để quét mã:</Text>
                  <View style={styles.qrWrap}>
                    {qrUri && <Image source={{ uri: qrUri }} style={styles.qrImage} resizeMode="contain" />}
                  </View>
                  <View style={styles.waitingRow}>
                    <ActivityIndicator size="small" color={GREEN} />
                    <Text style={styles.waitingText}>Đang tự động chờ tiền về…</Text>
                  </View>
                </View>

                <View style={styles.infoCard}>
                  {!!payOSData.accountName && (
                    <View style={styles.infoRow}>
                      <Text style={styles.infoLabel}>Người nhận:</Text>
                      <Text style={styles.infoVal}>{payOSData.accountName}</Text>
                    </View>
                  )}
                  {!!payOSData.accountNumber && (
                    <View style={styles.infoRow}>
                      <Text style={styles.infoLabel}>Số tài khoản:</Text>
                      <TouchableOpacity
                        style={styles.copyBtn}
                        onPress={() => copyValue(payOSData.accountNumber!, 'acc')}
                        activeOpacity={0.7}
                      >
                        <Text style={styles.infoMono}>{payOSData.accountNumber}</Text>
                        <Copy size={13} color={copiedField === 'acc' ? GREEN : BRAND} />
                      </TouchableOpacity>
                    </View>
                  )}
                  <View style={styles.infoRow}>
                    <Text style={styles.infoLabel}>Nội dung CK:</Text>
                    <TouchableOpacity
                      style={styles.copyBtn}
                      onPress={() => copyValue(payOSData.description || 'SRAS chuyen tien sua xe', 'desc')}
                      activeOpacity={0.7}
                    >
                      <Text style={styles.infoVal} numberOfLines={1}>
                        {payOSData.description}
                      </Text>
                      <Copy size={13} color={copiedField === 'desc' ? GREEN : BRAND} />
                    </TouchableOpacity>
                  </View>
                </View>

                <TouchableOpacity
                  style={[styles.checkBtn, checking && { opacity: 0.7 }]}
                  onPress={() => checkStatus(false)}
                  disabled={checking}
                  activeOpacity={0.85}
                >
                  {checking ? (
                    <ActivityIndicator size="small" color="#ffffff" />
                  ) : (
                    <>
                      <CheckCircle2 size={17} color="#ffffff" />
                      <Text style={styles.checkBtnText}>Kiểm tra giao dịch ngay</Text>
                    </>
                  )}
                </TouchableOpacity>
              </>
            ) : null}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.55)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: '#ffffff',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    maxHeight: '90%',
    paddingBottom: 24,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: '#f1f5f9',
  },
  headerIcon: {
    width: 36,
    height: 36,
    borderRadius: 10,
    backgroundColor: BLUE,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: { fontSize: 15.5, fontWeight: '800', color: INK },
  headerSub: { fontSize: 12, color: SUB, marginTop: 1 },
  closeBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: '#fff7ed',
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: { padding: 18, gap: 14 },
  centerBox: { paddingVertical: 40, alignItems: 'center', gap: 12 },
  loadingText: { fontSize: 13.5, color: SUB, fontWeight: '600' },
  errorText: { fontSize: 13.5, color: '#dc2626', textAlign: 'center', lineHeight: 20 },
  retryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: BRAND,
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 10,
  },
  retryText: { color: '#ffffff', fontWeight: '700', fontSize: 13.5 },
  amountBox: {
    backgroundColor: '#fff7ed',
    borderWidth: 1,
    borderColor: '#fed7aa',
    borderRadius: 14,
    paddingVertical: 12,
    paddingHorizontal: 16,
    alignItems: 'center',
  },
  amountLabel: { fontSize: 12, color: '#9a3412', fontWeight: '600' },
  amountValue: { fontSize: 24, fontWeight: '900', color: BRAND, marginTop: 2 },
  qrCard: {
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    borderRadius: 16,
    padding: 14,
    alignItems: 'center',
    gap: 10,
  },
  qrHint: { fontSize: 12.5, color: '#334155', fontWeight: '600' },
  qrWrap: {
    backgroundColor: '#ffffff',
    padding: 10,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  qrImage: { width: 230, height: 230 },
  waitingRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  waitingText: { fontSize: 12.5, color: '#15803d', fontWeight: '700' },
  infoCard: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    borderRadius: 14,
    padding: 14,
    gap: 10,
  },
  infoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  infoLabel: { fontSize: 12.5, color: SUB },
  infoVal: { fontSize: 13, fontWeight: '700', color: INK, flexShrink: 1, textAlign: 'right' },
  infoMono: { fontSize: 13.5, fontWeight: '800', color: INK, letterSpacing: 0.4 },
  copyBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1 },
  checkBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: BLUE,
    borderRadius: 12,
    paddingVertical: 13,
  },
  checkBtnText: { color: '#ffffff', fontSize: 14, fontWeight: '800' },
});
