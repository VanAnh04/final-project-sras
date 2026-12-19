package com.sras.backend.service.impl;

import com.sras.backend.dto.response.RescueRequestResponse;
import com.sras.backend.entity.Garage;
import com.sras.backend.entity.RescueRequest;
import com.sras.backend.entity.enums.RescueStatus;
import org.junit.jupiter.api.Test;

import java.math.BigDecimal;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;

/** Phí sử dụng ứng dụng hiển thị cho gara: quy đổi đơn vị tỉ lệ, chỉ hiện khi chuyến đã xong. */
class CommissionDisplayTest {

    private static RescueRequestResponse apply(RescueRequest r, long orderValue) {
        RescueRequestResponse.RescueRequestResponseBuilder b = RescueRequestResponse.builder();
        RescueRequestServiceImpl.applyCommission(b, r, orderValue);
        return b.build();
    }

    private static RescueRequest order(RescueStatus status, String rate, Long storedCommission) {
        RescueRequest r = new RescueRequest();
        r.setStatus(status);
        r.setCommissionRate(rate != null ? new BigDecimal(rate) : null);
        r.setCommissionAmount(storedCommission);
        return r;
    }

    @Test
    void fractionRateFromAcceptOrPayOSIsShownAsPercent() {
        RescueRequestResponse res = apply(order(RescueStatus.AWAITING_PAYMENT, "0.150", null), 300_000L);
        assertEquals(0, new BigDecimal("15").compareTo(res.getCommissionPercent()));
        assertEquals(45_000L, res.getCommissionAmount());
        assertEquals(255_000L, res.getGarageNetAmount());
    }

    @Test
    void percentRateFromCashConfirmIsNotMultipliedAgain() {
        RescueRequestResponse res = apply(order(RescueStatus.PAID, "15.000", 45_000L), 300_000L);
        assertEquals(0, new BigDecimal("15").compareTo(res.getCommissionPercent()));
        assertEquals(45_000L, res.getCommissionAmount());
        assertEquals(255_000L, res.getGarageNetAmount());
    }

    @Test
    void paidOrderUsesCommissionActuallyDeducted() {
        RescueRequestResponse res = apply(order(RescueStatus.RATED, "0.150", 44_000L), 300_000L);
        assertEquals(44_000L, res.getCommissionAmount());
        assertEquals(256_000L, res.getGarageNetAmount());
    }

    @Test
    void missingRateFallsBackToGarageThenDefault() {
        RescueRequest r = order(RescueStatus.COMPLETED, null, null);
        Garage g = new Garage();
        g.setCommissionRate(new BigDecimal("10.0"));
        r.setGarage(g);
        assertEquals(20_000L, apply(r, 200_000L).getCommissionAmount());

        assertEquals(30_000L, apply(order(RescueStatus.COMPLETED, null, null), 200_000L).getCommissionAmount());
    }

    @Test
    void hiddenBeforeTripEndsAndForCancelledOrders() {
        for (RescueStatus s : new RescueStatus[] { RescueStatus.EN_ROUTE, RescueStatus.DIAGNOSED, RescueStatus.CANCELLED }) {
            RescueRequestResponse res = apply(order(s, "0.150", 45_000L), 300_000L);
            assertNull(res.getCommissionPercent(), s.name());
            assertNull(res.getCommissionAmount(), s.name());
            assertNull(res.getGarageNetAmount(), s.name());
        }
    }
}
