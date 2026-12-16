package com.sras.backend.dto.response;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.util.List;

@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class IncidentAnalyticsResponse {

    // 1. Tổng số sự cố ghi nhận
    private long totalIncidents;

    // 2. Phân loại theo loại phương tiện
    private VehicleBreakdown vehicleBreakdown;

    // 3. Phân loại hình thức xử lý (Sửa tại chỗ vs Kéo xe về xưởng)
    private ResolutionBreakdown resolutionBreakdown;

    // 4. Khung giờ cao điểm & Ca đêm
    private String peakHourLabel;           // Ví dụ: "17:00 - 18:00"
    private long peakHourCount;             // Số ca trong giờ cao điểm
    private double nightIncidentRate;       // Tỷ lệ ca đêm từ 22h - 6h sáng (%)

    // 5. Danh sách 24 giờ trong ngày
    private List<HourlyIncidentStat> hourlyDistribution;

    // 6. Top các loại sự cố thường gặp nhất
    private List<IssueTypeStat> topIssueTypes;

    // 7. Điểm nóng sự cố theo địa bàn / tuyến đường (thô - giữ tương thích)
    private List<HotspotStat> topHotspots;

    // 8. Danh sách tọa độ các điểm sự cố hiển thị bản đồ trực quan
    private List<IncidentMapPoint> mapPoints;

    // 9. Top tuyến đường hay gặp sự cố nhất (đã chuẩn hóa tên đường, kèm sự cố & phụ tùng chủ đạo)
    private List<RouteHotspotStat> topRoutes;

    // 10. Top phụ tùng / vật tư tiêu hao được sử dụng nhiều nhất trong kỳ
    private List<PartUsageStat> topUsedParts;

    // 11. Top dịch vụ công thợ được sử dụng nhiều nhất trong kỳ
    private List<ServiceUsageStat> topUsedServices;

    // 12. Tóm tắt rủi ro tồn kho phụ tùng toàn sàn (liên kết cung - cầu)
    private InventoryRiskSummary inventoryRiskSummary;

    @Data
    @Builder
    @NoArgsConstructor
    @AllArgsConstructor
    public static class IncidentMapPoint {
        private Long id;
        private String code;
        private Double lat;
        private Double lng;
        private String address;
        private String issueCode;
        private String issueName;
        private String vehicleType;     // CAR, MOTORBIKE
        private String quoteType;       // ONSITE, TOW
        private String status;
        private String createdAtText;
        private String severity;        // HIGH (Đỏ), MEDIUM (Cam), LOW (Xanh)
        private String severityLabel;
        private Double rescuerLat;
        private Double rescuerLng;
        private Long rescuerLocationAgeSec;
        private Long garageId;
        private String garageName;
        private Double garageLat;
        private Double garageLng;
        private Long staffId;
        private String staffName;
        private String staffPhone;
        private String rescueVehiclePlate;
    }

    @Data
    @Builder
    @NoArgsConstructor
    @AllArgsConstructor
    public static class RouteHotspotStat {
        private String routeName;         // Tên tuyến đường chuẩn hóa (VD: "Đường Nguyễn Văn Linh")
        private String areaName;          // Khu vực / Quận / Phường phổ biến
        private long incidentCount;       // Số ca sự cố trên tuyến
        private double percentage;        // Tỷ trọng (%) trên tổng số ca sự cố
        private long carCount;            // Số ca ô tô
        private long motorbikeCount;      // Số ca xe máy
        private String topIssueName;      // Loại sự cố hay gặp nhất trên tuyến
        private long topIssueCount;       // Số ca của sự cố chủ đạo
        private String topPartName;       // Phụ tùng tiêu hao nhiều nhất trên tuyến (nếu có)
        private long topPartQuantity;     // Tổng số lượng phụ tùng đó đã dùng trên tuyến
        private Double centerLat;         // Tọa độ tâm trung bình của các ca sự cố trên tuyến
        private Double centerLng;         // Tọa độ tâm trung bình của các ca sự cố trên tuyến
    }

    @Data
    @Builder
    @NoArgsConstructor
    @AllArgsConstructor
    public static class PartUsageStat {
        private Long serviceId;
        private String partName;                  // Tên phụ tùng / vật tư
        private String unitLabel;                 // Đơn vị tính (Cái, Bình, Lít, Bộ...)
        private long totalQuantityUsed;           // Tổng số lượng xuất dùng trong kỳ
        private long usageOrdersCount;            // Số đơn cứu hộ có sử dụng
        private long totalRevenue;                // Tổng doanh thu phát sinh (VNĐ)
        private double usageSharePct;             // Tỷ trọng trên tổng lượng phụ tùng tiêu hao (%)
        private long totalAvailableAcrossGarages; // Tổng tồn khả dụng hiện tại trên toàn sàn
        private int lowStockGarageCount;          // Số gara đang sắp hết hàng (available <= minStock)
        private int outOfStockGarageCount;        // Số gara đã hết hàng (available == 0)
    }

    @Data
    @Builder
    @NoArgsConstructor
    @AllArgsConstructor
    public static class ServiceUsageStat {
        private Long serviceId;
        private String serviceName;       // Tên dịch vụ công thợ
        private String vehicleType;       // CAR / MOTORBIKE / BOTH
        private long usageCount;          // Số lượt thực hiện trong kỳ
        private long totalRevenue;        // Tổng doanh thu dịch vụ (VNĐ)
        private double usageSharePct;     // Tỷ trọng (%)
    }

    @Data
    @Builder
    @NoArgsConstructor
    @AllArgsConstructor
    public static class InventoryRiskSummary {
        private long totalPartsUsedQty;       // Tổng số lượng phụ tùng đã xuất dùng toàn sàn trong kỳ
        private long totalServicesUsedCount;  // Tổng số lượt dịch vụ công thợ trong kỳ
        private int totalUniqueRoutes;        // Tổng số tuyến đường phát sinh sự cố
        private int garagesAtRiskCount;       // Số gara có ít nhất 1 phụ tùng hot sắp hết / hết hàng
        private int criticalSkuCount;         // Số mã phụ tùng tại các gara đang hết hàng (available = 0)
        private int lowStockSkuCount;         // Số mã phụ tùng tại các gara sắp hết hàng (available <= minStock)
    }

    @Data
    @Builder
    @NoArgsConstructor
    @AllArgsConstructor
    public static class VehicleBreakdown {
        private long carCount;
        private long motorbikeCount;
        private double carPercentage;
        private double motorbikePercentage;
    }

    @Data
    @Builder
    @NoArgsConstructor
    @AllArgsConstructor
    public static class ResolutionBreakdown {
        private long onsiteCount;
        private long towCount;
        private double onsitePercentage;
        private double towPercentage;
    }

    @Data
    @Builder
    @NoArgsConstructor
    @AllArgsConstructor
    public static class HourlyIncidentStat {
        private int hour;           // 0..23
        private String label;       // "00:00", "01:00", ...
        private long count;
    }

    @Data
    @Builder
    @NoArgsConstructor
    @AllArgsConstructor
    public static class IssueTypeStat {
        private String issueCode;
        private String issueName;   // Tên tiếng Việt hiển thị
        private long count;
        private double percentage;
    }

    @Data
    @Builder
    @NoArgsConstructor
    @AllArgsConstructor
    public static class HotspotStat {
        private String address;
        private long count;
    }
}
