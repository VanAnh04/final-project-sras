package com.sras.backend.controller;

import com.sras.backend.dto.request.AddGarageStaffRequest;
import com.sras.backend.dto.response.ApiResponse;
import com.sras.backend.dto.response.CreatePayOSPaymentResponse;
import com.sras.backend.dto.response.GarageStaffResponse;
import com.sras.backend.dto.response.RescueRequestResponse;
import com.sras.backend.dto.response.StaffDashboardResponse;
import com.sras.backend.dto.response.StaffWalletResponse;
import com.sras.backend.entity.User;
import com.sras.backend.exception.UnauthorizedException;
import com.sras.backend.repository.UserRepository;
import com.sras.backend.service.GarageStaffService;
import com.sras.backend.service.PayOSService;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.Map;

@RestController
@RequestMapping("/api/garages")
@RequiredArgsConstructor
public class GarageStaffController {

    private final GarageStaffService garageStaffService;
    private final PayOSService payOSService;
    private final UserRepository userRepository;

    // ── Phía Chủ Gara (GARAGE_OWNER) ───────────────────────────────────

    @GetMapping("/me/staff")
    public ResponseEntity<ApiResponse<List<GarageStaffResponse>>> getStaffList(Authentication authentication) {
        User user = getCurrentUser(authentication);
        List<GarageStaffResponse> response = garageStaffService.getStaffList(user);
        return ResponseEntity.ok(ApiResponse.success("Lấy danh sách nhân viên thành công", response));
    }

    @PostMapping("/me/staff")
    public ResponseEntity<ApiResponse<GarageStaffResponse>> addStaff(
            Authentication authentication,
            @Valid @RequestBody AddGarageStaffRequest request) {
        User user = getCurrentUser(authentication);
        GarageStaffResponse response = garageStaffService.addStaff(user, request);
        return ResponseEntity.ok(ApiResponse.success("Thêm nhân viên vào Gara thành công!", response));
    }

    @PatchMapping("/me/staff/{id}/toggle-active")
    public ResponseEntity<ApiResponse<GarageStaffResponse>> toggleStaffActive(
            Authentication authentication,
            @PathVariable Long id) {
        User user = getCurrentUser(authentication);
        GarageStaffResponse response = garageStaffService.toggleStaffActive(user, id);
        String msg = Boolean.TRUE.equals(response.getIsActive())
                ? "Đã kích hoạt nhân viên làm việc lại"
                : "Đã cho nhân viên tạm nghỉ ca";
        return ResponseEntity.ok(ApiResponse.success(msg, response));
    }

    @DeleteMapping("/me/staff/{id}")
    public ResponseEntity<ApiResponse<Void>> removeStaff(
            Authentication authentication,
            @PathVariable Long id) {
        User user = getCurrentUser(authentication);
        garageStaffService.removeStaff(user, id);
        return ResponseEntity.ok(ApiResponse.success("Đã xoá nhân viên / thu hồi lời mời khỏi Gara", null));
    }

    /**
     * Chủ Gara xem danh sách các đơn tiền mặt thợ đang giữ chưa nộp.
     */
    @GetMapping("/me/staff/{staffId}/unsettled-cash-orders")
    public ResponseEntity<ApiResponse<List<RescueRequestResponse>>> getUnsettledCashOrders(
            Authentication authentication,
            @PathVariable Long staffId) {
        User user = getCurrentUser(authentication);
        List<RescueRequestResponse> orders = garageStaffService.getUnsettledCashOrders(user, staffId);
        return ResponseEntity.ok(ApiResponse.success("Lấy danh sách đơn tiền mặt chưa nộp thành công", orders));
    }

    /**
     * Chủ Gara xác nhận đã thu tiền mặt từ thợ (toàn bộ hoặc theo danh sách orderIds cụ thể).
     */
    @PostMapping("/me/staff/{staffId}/settle-cash")
    public ResponseEntity<ApiResponse<Map<String, Object>>> settleStaffCash(
            Authentication authentication,
            @PathVariable Long staffId,
            @RequestBody(required = false) Map<String, Object> body) {
        User user = getCurrentUser(authentication);
        List<Long> orderIds = null;
        if (body != null && body.containsKey("orderIds") && body.get("orderIds") != null) {
            Object raw = body.get("orderIds");
            if (raw instanceof List<?> list) {
                orderIds = list.stream()
                        .filter(java.util.Objects::nonNull)
                        .map(item -> ((Number) item).longValue())
                        .toList();
            }
        }
        Map<String, Object> result = garageStaffService.settleStaffCash(user, staffId, orderIds);
        return ResponseEntity.ok(ApiResponse.success("Xác nhận đã thu tiền mặt từ thợ thành công!", result));
    }

    // ── LỜI MỜI GIA NHẬP ĐỘI CỨU HỘ (DÀNH CHO NGƯỜI DÙNG ĐƯỢC MỜI) ──────

    @GetMapping("/staff-invitation/pending")
    public ResponseEntity<ApiResponse<GarageStaffResponse>> getPendingStaffInvitation(Authentication authentication) {
        User user = getCurrentUser(authentication);
        GarageStaffResponse response = garageStaffService.getPendingStaffInvitation(user);
        return ResponseEntity.ok(ApiResponse.success("Lấy thông tin lời mời gia nhập thành công", response));
    }

    @PostMapping("/staff-invitation/{id}/accept")
    public ResponseEntity<ApiResponse<Void>> acceptStaffInvitation(
            Authentication authentication,
            @PathVariable Long id,
            @RequestBody(required = false) com.sras.backend.dto.request.AcceptStaffInvitationRequest request) {
        User user = getCurrentUser(authentication);
        garageStaffService.acceptStaffInvitation(user, id, request);
        return ResponseEntity.ok(ApiResponse.success("Đã đồng ý gia nhập Gara thành công", null));
    }

    @PostMapping("/staff-invitation/{id}/reject")
    public ResponseEntity<ApiResponse<Void>> rejectStaffInvitation(
            Authentication authentication,
            @PathVariable Long id) {
        User user = getCurrentUser(authentication);
        garageStaffService.rejectStaffInvitation(user, id);
        return ResponseEntity.ok(ApiResponse.success("Đã từ chối lời mời gia nhập Gara", null));
    }

    // ── Phía Thợ Cứu hộ (GARAGE_STAFF) ──────────────────────────────────

    @GetMapping("/staff/me")
    public ResponseEntity<ApiResponse<StaffDashboardResponse>> getStaffDashboard(Authentication authentication) {
        User user = getCurrentUser(authentication);
        StaffDashboardResponse response = garageStaffService.getStaffDashboard(user);
        return ResponseEntity.ok(ApiResponse.success("Lấy dữ liệu thợ cứu hộ thành công", response));
    }

    @PutMapping("/staff/me/status")
    public ResponseEntity<ApiResponse<StaffDashboardResponse>> updateOnlineStatus(
            Authentication authentication,
            @RequestBody Map<String, Boolean> body) {
        User user = getCurrentUser(authentication);
        boolean isOnline = body.getOrDefault("isOnline", false);
        StaffDashboardResponse response = garageStaffService.updateStaffOnlineStatus(user, isOnline);
        return ResponseEntity.ok(ApiResponse.success("Cập nhật trạng thái trực tuyến thành công", response));
    }

    @PostMapping("/staff/leave")
    public ResponseEntity<ApiResponse<Void>> staffLeaveGarage(Authentication authentication) {
        User user = getCurrentUser(authentication);
        garageStaffService.staffLeaveGarage(user);
        return ResponseEntity.ok(ApiResponse.success("Bạn đã rời khỏi Gara thành công", null));
    }

    // ── VÍ THỢ CỨU HỘ (EMPLOYEE WALLET) ────────────────────────────────

    @GetMapping("/staff/me/wallet")
    public ResponseEntity<ApiResponse<StaffWalletResponse>> getStaffWallet(Authentication authentication) {
        User user = getCurrentUser(authentication);
        StaffWalletResponse res = garageStaffService.getStaffWallet(user);
        return ResponseEntity.ok(ApiResponse.success("Lấy thông tin ví nhân viên thành công", res));
    }

    @PostMapping("/staff/me/wallet/topup")
    public ResponseEntity<ApiResponse<CreatePayOSPaymentResponse>> createStaffTopup(
            Authentication authentication,
            @RequestBody Map<String, Long> body) {
        User user = getCurrentUser(authentication);
        Long amount = body != null ? body.get("amount") : null;
        CreatePayOSPaymentResponse res = payOSService.createStaffTopupLink(user, amount);
        return ResponseEntity.ok(ApiResponse.success("Tạo link nạp tiền ví thành công", res));
    }

    @GetMapping("/staff/me/wallet/topup/status/{orderCode}")
    public ResponseEntity<ApiResponse<StaffWalletResponse>> checkStaffTopupStatus(
            Authentication authentication,
            @PathVariable Long orderCode) {
        User user = getCurrentUser(authentication);
        StaffWalletResponse res = payOSService.checkStaffTopupStatus(user, orderCode);
        return ResponseEntity.ok(ApiResponse.success("Kiểm tra trạng thái nạp tiền thành công", res));
    }

    private User getCurrentUser(Authentication authentication) {
        if (authentication == null || authentication.getName() == null) {
            throw new UnauthorizedException("Vui lòng đăng nhập để tiếp tục");
        }
        return userRepository.findByIdentifier(authentication.getName())
                .orElseThrow(() -> new UnauthorizedException("Không tìm thấy thông tin người dùng"));
    }
}
