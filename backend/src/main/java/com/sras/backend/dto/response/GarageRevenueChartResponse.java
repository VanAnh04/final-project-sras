package com.sras.backend.dto.response;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.util.List;

/** Biểu đồ doanh thu gara theo tháng (mỗi điểm = 1 ngày) hoặc theo năm (mỗi điểm = 1 tháng, month = null). */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class GarageRevenueChartResponse {
    private Integer year;
    private Integer month;
    private Long total;
    private List<GarageWalletOverviewResponse.DailyRevenuePoint> points;
}
