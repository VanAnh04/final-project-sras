package com.sras.backend.service;

import com.sras.backend.dto.response.AdminFinanceOverviewResponse;
import com.sras.backend.dto.response.CustomerWalletOverviewResponse;
import com.sras.backend.dto.response.GarageRevenueChartResponse;
import com.sras.backend.dto.response.GarageWalletOverviewResponse;
import com.sras.backend.entity.User;

public interface FinanceService {
    AdminFinanceOverviewResponse getAdminFinanceOverview();
    GarageWalletOverviewResponse getGarageWalletOverview(User user);
    /** Biểu đồ doanh thu: có {@code month} → cột theo ngày của tháng đó; không có → 12 cột theo tháng của năm. */
    GarageRevenueChartResponse getGarageRevenueChart(User user, int year, Integer month);
    CustomerWalletOverviewResponse getCustomerWalletOverview(User user);
    GarageWalletOverviewResponse transferCashToCredit(User user, Long amount);
}
