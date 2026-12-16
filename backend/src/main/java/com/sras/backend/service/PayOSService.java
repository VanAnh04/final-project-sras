package com.sras.backend.service;

import com.sras.backend.dto.response.CreatePayOSPaymentResponse;
import com.sras.backend.dto.response.RescueRequestResponse;
import com.sras.backend.dto.response.StaffWalletResponse;
import com.sras.backend.entity.User;

import com.sras.backend.dto.response.GarageWalletOverviewResponse;

import java.util.Map;

public interface PayOSService {
    CreatePayOSPaymentResponse createPaymentLink(User customer, Long requestId);

    RescueRequestResponse checkPaymentStatus(User user, Long orderCode);

    /**
     * Gọi trước khi nhân viên/gara chốt tiền mặt: hỏi payOS các link chuyển khoản đang chờ của đơn. Nếu khách
     * thực ra đã chuyển khoản xong (webhook chưa về) thì chốt đơn theo chuyển khoản và trả về đơn đã PAID;
     * ngược lại trả null để luồng tiền mặt chạy tiếp. Tránh thu tiền hai lần.
     */
    RescueRequestResponse fulfillPendingTransferIfPaid(User actor, Long requestId);

    void processWebhook(Map<String, Object> webhookData);

    CreatePayOSPaymentResponse createStaffTopupLink(User staffUser, Long amount);

    StaffWalletResponse checkStaffTopupStatus(User staffUser, Long orderCode);

    CreatePayOSPaymentResponse createGarageTopupLink(User garageUser, Long amount);

    GarageWalletOverviewResponse checkGarageTopupStatus(User garageUser, Long orderCode);
}
