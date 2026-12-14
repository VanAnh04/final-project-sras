package com.sras.backend.service.impl;

import com.sras.backend.config.PayoutProperties;
import com.sras.backend.service.WithdrawalService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * Job đối soát lệnh rút AUTO còn dở dang (chỉ chạy khi {@code app.payout.auto-reconcile-enabled=true}
 * và giới hạn số lần thử để không đốt quota static IP proxy).
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class WithdrawalPayoutReconciler {

    private final WithdrawalService withdrawalService;
    private final PayoutProperties props;

    @Scheduled(fixedDelayString = "${app.payout.reconcile-interval-ms:60000}",
            initialDelayString = "${app.payout.reconcile-initial-delay-ms:15000}")
    public void sweep() {
        if (!props.isAutoReconcileEnabled()) {
            return;
        }
        for (Long id : withdrawalService.findIdsToReconcile()) {
            try {
                withdrawalService.reconcile(id);
            } catch (Exception e) {
                log.error("Đối soát lệnh rút id={} lỗi: {}", id, e.getMessage(), e);
            }
        }
    }
}
