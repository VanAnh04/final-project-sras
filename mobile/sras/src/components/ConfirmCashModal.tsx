import React, { useState, useEffect } from "react";
import { Modal, View, StyleSheet, Alert } from "react-native";
import { Banknote } from "lucide-react-native";
import { rescueApi, RescueRequestDto } from "../api/rescueApi";
import { formatVnd } from "../utils/rescueFee";
import SlideToConfirm from "./SlideToConfirm";
import { Button, InlineError, Txt } from "./rescue";
import { C, E, R, S } from "../theme/tokens";

interface ConfirmCashModalProps {
  visible: boolean;
  requestId: number | null;
  orderCode?: string;
  amount?: number;
  onClose: () => void;
  onConfirmed: (updated: RescueRequestDto) => void;
}

/**
 * Custom Modal xác nhận đã thu đủ tiền mặt (thay thế Alert.alert mặc định của hệ điều hành).
 */
export default function ConfirmCashModal({
  visible,
  requestId,
  orderCode,
  amount = 0,
  onClose,
  onConfirmed,
}: ConfirmCashModalProps) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!visible) {
      setSubmitting(false);
      setError(null);
    }
  }, [visible]);

  const handleConfirm = async () => {
    if (!requestId || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const updated = await rescueApi.confirmCash(requestId);
      if (updated?.paymentMethod === "BANK_TRANSFER") {
        // Backend phát hiện khách đã chuyển khoản qua QR (webhook payOS chưa kịp về) -> không thu tiền mặt
        Alert.alert(
          "Khách đã chuyển khoản",
          "Khách đã thanh toán thành công qua mã QR. Đơn đã hoàn tất — KHÔNG thu thêm tiền mặt của khách.",
        );
      }
      onConfirmed(updated);
      onClose();
    } catch (err: any) {
      setError(
        err?.response?.data?.message ||
          err?.message ||
          "Không thể xác nhận thanh toán tiền mặt. Vui lòng thử lại.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={() => {
        if (!submitting) onClose();
      }}
    >
      <View style={styles.overlay}>
        <View style={styles.box}>
          <Banknote size={28} color={C.positive} strokeWidth={2.2} />
          <Txt variant="title" style={styles.title}>
            Xác nhận đã thu tiền mặt
          </Txt>
          <Txt variant="body" tone="muted">
            Đơn #{orderCode || requestId}. Chỉ trượt khi khách đã đưa đủ tiền.
          </Txt>

          {amount > 0 && (
            <View style={styles.amount}>
              <Txt variant="meta" tone="muted">
                Số tiền cần thu
              </Txt>
              <Txt variant="figure" num>
                {formatVnd(amount)}
              </Txt>
            </View>
          )}

          {!!error && <InlineError message={error} />}

          {/* Trượt để xác nhận (tránh bấm nhầm) — cùng thanh trượt với trang chủ nhân viên, tone positive (DS-STF-01) */}
          <View style={styles.slide}>
            <SlideToConfirm
              label={
                amount > 0 ? `Đã nhận ${formatVnd(amount)}` : "Đã nhận đủ tiền"
              }
              tone="positive"
              onConfirm={handleConfirm}
              busy={submitting}
            />
          </View>

          <Button
            label="Để sau"
            variant="ghost"
            onPress={onClose}
            disabled={submitting}
          />
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: C.scrim,
    justifyContent: "center",
    alignItems: "center",
    padding: S.xl,
  },
  box: {
    width: "100%",
    maxWidth: 360,
    backgroundColor: C.surface,
    borderRadius: R.sheet,
    padding: S.xl,
    gap: S.md,
    ...E.e3,
  },
  title: { marginTop: S.xs },
  amount: {
    backgroundColor: C.sunken,
    borderRadius: R.field,
    paddingVertical: S.md,
    paddingHorizontal: S.lg,
    gap: 2,
  },
  slide: { marginTop: S.xs },
});
