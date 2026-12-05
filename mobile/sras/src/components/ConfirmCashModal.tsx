import React, { useState, useEffect } from "react";
import {
  Modal,
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  Alert,
} from "react-native";
import { Banknote, AlertCircle } from "lucide-react-native";
import { rescueApi, RescueRequestDto } from "../api/rescueApi";
import { formatVnd } from "../utils/rescueFee";
import SlideToConfirm from "./SlideToConfirm";

const GREEN = "#16a34a";
const BRAND = "#ea580c";
const INK = "#0f172a";
const SUB = "#64748b";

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
          <View style={styles.iconCircle}>
            <Banknote size={32} color={GREEN} strokeWidth={2.2} />
          </View>

          <Text style={styles.title}>Xác nhận đã thu tiền mặt</Text>
          <Text style={styles.desc}>
            Xác nhận khách hàng đã thanh toán đủ tiền mặt cho đơn{" "}
            <Text style={styles.codeHighlight}>#{orderCode || requestId}</Text>?
          </Text>

          {amount > 0 && (
            <View style={styles.amountPill}>
              <Text style={styles.amountLabel}>Số tiền cần thu</Text>
              <Text style={styles.amountVal}>{formatVnd(amount)}</Text>
            </View>
          )}

          {!!error && (
            <View style={styles.errorBox}>
              <AlertCircle size={15} color="#dc2626" />
              <Text style={styles.errorText}>{error}</Text>
            </View>
          )}

          {/* Trượt để xác nhận (tránh bấm nhầm) — giống thanh trượt ở trang chủ nhân viên */}
          <View style={{ width: "100%" }}>
            <SlideToConfirm
              label="đã nhận tiền mặt"
              color={GREEN}
              onConfirm={handleConfirm}
              busy={submitting}
            />
          </View>

          <TouchableOpacity
            style={[
              styles.cancelBtn,
              { marginTop: 10, alignSelf: "stretch", flex: 0 },
            ]}
            onPress={onClose}
            disabled={submitting}
            activeOpacity={0.8}
          >
            <Text style={styles.cancelText}>Huỷ</Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: "rgba(15, 23, 42, 0.55)",
    justifyContent: "center",
    alignItems: "center",
    padding: 24,
  },
  box: {
    width: "100%",
    maxWidth: 340,
    backgroundColor: "#ffffff",
    borderRadius: 22,
    padding: 22,
    alignItems: "center",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.18,
    shadowRadius: 20,
    elevation: 12,
  },
  iconCircle: {
    width: 62,
    height: 62,
    borderRadius: 31,
    backgroundColor: "#f0fdf4",
    borderWidth: 1.5,
    borderColor: "#bbf7d0",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 14,
  },
  title: {
    fontSize: 17,
    fontWeight: "800",
    color: INK,
    textAlign: "center",
    marginBottom: 6,
  },
  desc: {
    fontSize: 13.5,
    color: SUB,
    textAlign: "center",
    lineHeight: 20,
    marginBottom: 14,
  },
  codeHighlight: {
    fontWeight: "800",
    color: INK,
  },
  amountPill: {
    width: "100%",
    backgroundColor: "#fff7ed",
    borderWidth: 1,
    borderColor: "#fed7aa",
    borderRadius: 12,
    paddingVertical: 10,
    paddingHorizontal: 14,
    alignItems: "center",
    marginBottom: 14,
  },
  amountLabel: {
    fontSize: 11.5,
    color: "#9a3412",
    fontWeight: "600",
  },
  amountVal: {
    fontSize: 20,
    fontWeight: "900",
    color: BRAND,
    marginTop: 2,
  },
  errorBox: {
    width: "100%",
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: "#fef2f2",
    borderWidth: 1,
    borderColor: "#fecaca",
    borderRadius: 10,
    padding: 10,
    marginBottom: 14,
  },
  errorText: {
    flex: 1,
    fontSize: 12,
    color: "#dc2626",
    fontWeight: "600",
  },
  btnRow: {
    flexDirection: "row",
    gap: 10,
    width: "100%",
  },
  cancelBtn: {
    flex: 1,
    height: 44,
    borderRadius: 12,
    backgroundColor: "#f1f5f9",
    alignItems: "center",
    justifyContent: "center",
  },
  cancelText: {
    fontSize: 14,
    fontWeight: "700",
    color: "#475569",
  },
  confirmBtn: {
    flex: 1.3,
    height: 44,
    borderRadius: 12,
    backgroundColor: GREEN,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  confirmText: {
    fontSize: 14,
    fontWeight: "800",
    color: "#ffffff",
  },
});
