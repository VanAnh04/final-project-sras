import React, { useState, useEffect, useRef } from 'react';
import {
  Modal,
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  TextInput,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  TouchableWithoutFeedback,
  Keyboard,
} from 'react-native';
import { Phone, ShieldCheck, ArrowRight, RefreshCw, X, AlertCircle } from 'lucide-react-native';
import { authApi } from '../api/authApi';
import { useAuth } from '../contexts/AuthContext';

const BRAND = '#ea580c';
const INK = '#0f172a';
const SUB = '#64748b';
const LINE = '#e2e8f0';
const DANGER = '#ef4444';
const BG_MUTED = '#f8fafc';

export interface PhoneVerificationModalProps {
  visible: boolean;
  initialPhone?: string;
  onClose: () => void;
  onSuccess: (verifiedPhone: string) => void;
}

export function PhoneVerificationModal({
  visible,
  initialPhone,
  onClose,
  onSuccess,
}: PhoneVerificationModalProps) {
  const { updateUser } = useAuth();
  const [step, setStep] = useState<'PHONE' | 'OTP'>('PHONE');
  const [phone, setPhone] = useState(initialPhone || '');
  const [otpCode, setOtpCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [countdown, setCountdown] = useState(0);
  const timerRef = useRef<any>(null);

  useEffect(() => {
    if (visible) {
      if (initialPhone && initialPhone.trim().length >= 9) {
        setPhone(initialPhone.trim());
      }
    } else {
      setStep('PHONE');
      setPhone(initialPhone ? initialPhone.trim() : '');
      setOtpCode('');
      setError(null);
      setLoading(false);
      if (timerRef.current) clearInterval(timerRef.current);
    }
  }, [visible, initialPhone]);

  useEffect(() => {
    if (countdown > 0) {
      timerRef.current = setInterval(() => {
        setCountdown((prev) => {
          if (prev <= 1) {
            if (timerRef.current) clearInterval(timerRef.current);
            return 0;
          }
          return prev - 1;
        });
      }, 1000);
    }
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [countdown]);

  const validatePhone = (num: string) => {
    const cleaned = num.trim();
    return /^(0|\+84)[3|5|7|8|9][0-9]{8}$/.test(cleaned);
  };

  const handleSendOtp = async () => {
    setError(null);
    const cleanedPhone = phone.trim();
    if (!cleanedPhone) {
      setError('Vui lòng nhập số điện thoại');
      return;
    }
    if (!validatePhone(cleanedPhone)) {
      setError('Số điện thoại không hợp lệ (VD: 0912345678)');
      return;
    }

    try {
      setLoading(true);
      await authApi.sendPhoneOtp(cleanedPhone);
      setStep('OTP');
      setCountdown(60);
    } catch (e: any) {
      setError(e?.response?.data?.message || e?.message || 'Không thể gửi mã OTP. Vui lòng thử lại.');
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyOtp = async () => {
    setError(null);
    const cleanedOtp = otpCode.trim();
    if (!cleanedOtp || cleanedOtp.length < 4) {
      setError('Vui lòng nhập đầy đủ mã OTP');
      return;
    }

    try {
      setLoading(true);
      const res = await authApi.verifyPhoneOtp(phone.trim(), cleanedOtp);
      const updatedUser = res?.user || res?.data?.user;
      if (updatedUser) {
        await updateUser(updatedUser);
      } else {
        await updateUser({ phone: phone.trim(), isPhoneVerified: true });
      }
      onSuccess(phone.trim());
      onClose();
    } catch (e: any) {
      setError(e?.response?.data?.message || e?.message || 'Mã OTP không chính xác hoặc đã hết hạn.');
    } finally {
      setLoading(false);
    }
  };

  if (!visible) return null;

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <TouchableWithoutFeedback onPress={Keyboard.dismiss}>
        <View style={styles.backdrop}>
          <KeyboardAvoidingView
            behavior={Platform.OS === 'ios' ? 'padding' : undefined}
            style={styles.keyboardView}
          >
            <View style={styles.card}>
              {/* Header Close */}
              <TouchableOpacity style={styles.closeBtn} onPress={onClose} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
                <X size={20} color={SUB} />
              </TouchableOpacity>

              {/* Icon badge */}
              <View style={styles.iconBadge}>
                {step === 'PHONE' ? (
                  <Phone size={28} color={BRAND} />
                ) : (
                  <ShieldCheck size={28} color={BRAND} />
                )}
              </View>

              <Text style={styles.title}>
                {step === 'PHONE' ? 'Xác thực số điện thoại' : 'Nhập mã xác thực OTP'}
              </Text>

              <Text style={styles.description}>
                {step === 'PHONE'
                  ? 'Đội thợ và xe cứu hộ cần liên hệ trực tiếp với bạn khi tiếp cận hiện trường. Vui lòng xác thực SĐT chính chủ.'
                  : `Mã OTP đã được gửi đến số điện thoại ${phone}. Vui lòng nhập mã để hoàn tất xác thực.`}
              </Text>

              {error && (
                <View style={styles.errorBanner}>
                  <AlertCircle size={16} color={DANGER} style={{ marginRight: 6 }} />
                  <Text style={styles.errorText}>{error}</Text>
                </View>
              )}

              {step === 'PHONE' ? (
                <View style={styles.formContainer}>
                  <Text style={styles.label}>Số điện thoại của bạn</Text>
                  <TextInput
                    style={styles.input}
                    placeholder="Ví dụ: 0912345678"
                    placeholderTextColor="#94a3b8"
                    keyboardType="phone-pad"
                    value={phone}
                    onChangeText={(t) => {
                      setPhone(t);
                      if (error) setError(null);
                    }}
                    maxLength={12}
                    autoFocus
                  />

                  <TouchableOpacity
                    style={[styles.primaryBtn, loading && styles.btnDisabled]}
                    onPress={handleSendOtp}
                    disabled={loading}
                    activeOpacity={0.85}
                  >
                    {loading ? (
                      <ActivityIndicator size="small" color="#ffffff" />
                    ) : (
                      <>
                        <Text style={styles.primaryBtnText}>Gửi mã OTP</Text>
                        <ArrowRight size={18} color="#ffffff" style={{ marginLeft: 6 }} />
                      </>
                    )}
                  </TouchableOpacity>
                </View>
              ) : (
                <View style={styles.formContainer}>
                  <Text style={styles.label}>Mã OTP (6 chữ số)</Text>
                  <TextInput
                    style={[styles.input, styles.otpInput]}
                    placeholder="------"
                    placeholderTextColor="#94a3b8"
                    keyboardType="number-pad"
                    value={otpCode}
                    onChangeText={(t) => {
                      setOtpCode(t);
                      if (error) setError(null);
                    }}
                    maxLength={6}
                    autoFocus
                  />

                  <TouchableOpacity
                    style={[styles.primaryBtn, loading && styles.btnDisabled]}
                    onPress={handleVerifyOtp}
                    disabled={loading}
                    activeOpacity={0.85}
                  >
                    {loading ? (
                      <ActivityIndicator size="small" color="#ffffff" />
                    ) : (
                      <Text style={styles.primaryBtnText}>Xác nhận & Đặt cứu hộ</Text>
                    )}
                  </TouchableOpacity>

                  {/* Resend OTP */}
                  <View style={styles.resendRow}>
                    {countdown > 0 ? (
                      <Text style={styles.resendText}>Gửi lại mã sau {countdown}s</Text>
                    ) : (
                      <TouchableOpacity
                        style={styles.resendBtn}
                        onPress={handleSendOtp}
                        disabled={loading}
                      >
                        <RefreshCw size={14} color={BRAND} style={{ marginRight: 4 }} />
                        <Text style={styles.resendLink}>Gửi lại mã OTP</Text>
                      </TouchableOpacity>
                    )}
                    <TouchableOpacity
                      onPress={() => {
                        setStep('PHONE');
                        setOtpCode('');
                        setError(null);
                      }}
                      style={{ marginLeft: 16 }}
                    >
                      <Text style={styles.changePhoneLink}>Đổi SĐT khác</Text>
                    </TouchableOpacity>
                  </View>
                </View>
              )}
            </View>
          </KeyboardAvoidingView>
        </View>
      </TouchableWithoutFeedback>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.65)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  keyboardView: {
    width: '100%',
    maxWidth: 420,
  },
  card: {
    backgroundColor: '#ffffff',
    borderRadius: 24,
    padding: 24,
    alignItems: 'center',
    position: 'relative',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.15,
    shadowRadius: 20,
    elevation: 8,
  },
  closeBtn: {
    position: 'absolute',
    top: 16,
    right: 16,
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: BG_MUTED,
    justifyContent: 'center',
    alignItems: 'center',
  },
  iconBadge: {
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: '#ffedd5',
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 16,
    marginTop: 8,
  },
  title: {
    fontSize: 19,
    fontWeight: '700',
    color: INK,
    marginBottom: 8,
    textAlign: 'center',
  },
  description: {
    fontSize: 13.5,
    color: SUB,
    textAlign: 'center',
    lineHeight: 20,
    marginBottom: 18,
    paddingHorizontal: 8,
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#fee2e2',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    marginBottom: 14,
    width: '100%',
  },
  errorText: {
    fontSize: 12.5,
    color: DANGER,
    flex: 1,
    lineHeight: 18,
  },
  formContainer: {
    width: '100%',
  },
  label: {
    fontSize: 13,
    fontWeight: '600',
    color: INK,
    marginBottom: 6,
  },
  input: {
    height: 48,
    borderWidth: 1.5,
    borderColor: LINE,
    borderRadius: 12,
    paddingHorizontal: 14,
    fontSize: 15,
    color: INK,
    backgroundColor: '#f8fafc',
    marginBottom: 16,
  },
  otpInput: {
    fontSize: 20,
    fontWeight: '700',
    letterSpacing: 8,
    textAlign: 'center',
  },
  primaryBtn: {
    height: 48,
    backgroundColor: BRAND,
    borderRadius: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: BRAND,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.25,
    shadowRadius: 8,
    elevation: 3,
  },
  btnDisabled: {
    opacity: 0.65,
  },
  primaryBtnText: {
    color: '#ffffff',
    fontSize: 15,
    fontWeight: '700',
  },
  resendRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    marginTop: 14,
  },
  resendText: {
    fontSize: 13,
    color: SUB,
  },
  resendBtn: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  resendLink: {
    fontSize: 13,
    fontWeight: '600',
    color: BRAND,
  },
  changePhoneLink: {
    fontSize: 13,
    color: SUB,
    textDecorationLine: 'underline',
  },
});
