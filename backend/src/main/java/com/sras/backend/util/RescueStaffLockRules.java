package com.sras.backend.util;

import com.sras.backend.entity.RescueRequest;
import com.sras.backend.entity.enums.RescueStatus;

import java.util.List;

/**
 * Quy tắc tập trung phân định trạng thái khoá (BUSY) và giải phóng (FREE)
 * cho Nhân viên cứu hộ (GarageStaff) và Xe cứu hộ (RescueVehicle).
 *
 * <p>Nguyên tắc tách 2 giai đoạn:
 * <ul>
 *   <li><b>Đơn sửa tại chỗ (ONSITE):</b> giữ BUSY xuyên suốt từ ASSIGNED cho tới PAID / CANCELLED.</li>
 *   <li><b>Đơn kéo về gara (TOW):</b> giữ BUSY khi đang ngoài hiện trường (ASSIGNED → TOWING);
 *       ngay khi bàn giao xe tới xưởng ({@link RescueStatus#TOW_TO_GARAGE}) thì giải phóng FREE
 *       để thợ và xe cứu hộ nhận cuốc mới. Phần sửa chữa & thanh toán tại xưởng (TOW_TO_GARAGE →
 *       COMPLETED → AWAITING_PAYMENT → PAID) không khoá ngược lại trạng thái làm việc.</li>
 * </ul>
 */
public final class RescueStaffLockRules {

    private RescueStaffLockRules() {
    }

    /** Các trạng thái luôn khoá nhân viên & xe cứu hộ ngoài hiện trường. */
    public static final List<RescueStatus> FIELD_BUSY_STATUSES = List.of(
            RescueStatus.ASSIGNED,
            RescueStatus.EN_ROUTE,
            RescueStatus.ARRIVED,
            RescueStatus.DIAGNOSED,
            RescueStatus.REPAIRING_ONSITE,
            RescueStatus.TOWING
    );

    /** Các trạng thái chờ thanh toán sau khi sửa xong (chỉ khoá nếu là đơn sửa tại chỗ). */
    public static final List<RescueStatus> POST_REPAIR_PAYMENT_STATUSES = List.of(
            RescueStatus.COMPLETED,
            RescueStatus.AWAITING_PAYMENT
    );

    /** Các trạng thái có thể hiển thị trong danh sách "Đang sửa tại xưởng" của nhân viên. */
    public static final List<RescueStatus> WORKSHOP_CANDIDATE_STATUSES = List.of(
            RescueStatus.TOW_TO_GARAGE,
            RescueStatus.COMPLETED,
            RescueStatus.AWAITING_PAYMENT
    );

    /**
     * Xác định đơn có thuộc diện kéo xe về xưởng gara hay không.
     */
    public static boolean isTowedToWorkshopOrder(RescueRequest req) {
        if (req == null) {
            return false;
        }
        if (req.getStatus() == RescueStatus.TOW_TO_GARAGE) {
            return true;
        }
        if ("TOW".equalsIgnoreCase(req.getQuoteType())) {
            return true;
        }
        return req.getTowingFee() != null && req.getTowingFee() > 0L;
    }

    /**
     * Đơn hiện tại có đang chiếm dụng trực tiếp nhân viên / xe cứu hộ ngoài hiện trường hay không.
     * Nếu trả về {@code true}: nhân viên và xe cứu hộ phải ở trạng thái BUSY.
     */
    public static boolean isBlockingFieldResource(RescueRequest req) {
        if (req == null || req.getStatus() == null) {
            return false;
        }
        RescueStatus s = req.getStatus();
        if (FIELD_BUSY_STATUSES.contains(s)) {
            return true;
        }
        if (POST_REPAIR_PAYMENT_STATUSES.contains(s)) {
            return !isTowedToWorkshopOrder(req);
        }
        return false;
    }

    /**
     * Đơn đang ở giai đoạn sửa chữa / chờ khách lấy xe & thanh toán tại xưởng (không khoá Home của thợ).
     */
    public static boolean isWorkshopManagedOrder(RescueRequest req) {
        if (req == null || req.getStatus() == null) {
            return false;
        }
        RescueStatus s = req.getStatus();
        if (s == RescueStatus.TOW_TO_GARAGE) {
            return true;
        }
        return POST_REPAIR_PAYMENT_STATUSES.contains(s) && isTowedToWorkshopOrder(req);
    }
}
