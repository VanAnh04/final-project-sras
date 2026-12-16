package com.sras.backend.service.impl;

import com.sras.backend.dto.response.IncidentAnalyticsResponse;
import com.sras.backend.dto.response.RescueOperationsMetricsResponse;
import com.sras.backend.dto.response.RescueOperationsMetricsResponse.*;
import com.sras.backend.entity.GarageInventoryItem;
import com.sras.backend.entity.RescueRequestItem;
import com.sras.backend.entity.enums.GarageStatus;
import com.sras.backend.entity.enums.InventoryItemType;
import com.sras.backend.repository.GarageInventoryItemRepository;
import com.sras.backend.repository.RescueRequestItemRepository;
import com.sras.backend.repository.RescueRequestRepository;
import com.sras.backend.service.AdminAnalyticsService;
import com.sras.backend.service.InventoryService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDate;
import java.time.LocalTime;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.format.DateTimeParseException;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

@Slf4j
@Service
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class AdminAnalyticsServiceImpl implements AdminAnalyticsService {

    private static final ZoneId VIETNAM_ZONE = ZoneId.of("Asia/Ho_Chi_Minh");
    static final int MAX_CUSTOM_RANGE_DAYS = 366;
    private static final Pattern LEADING_HOUSE_NUMBER = Pattern.compile(
            "^(?i)(số\\s+|lô\\s+|tổ\\s+\\d+[\\w/-]*\\s+|k\\d+[\\w/-]*\\s+|hẻm\\s+[\\w/-]+\\s+|ngõ\\s+[\\w/-]+\\s+|kiệt\\s+[\\w/-]+\\s+)?\\d+[\\w/-]*\\s+"
    );

    private final RescueRequestRepository rescueRequestRepository;
    private final RescueRequestItemRepository rescueRequestItemRepository;
    private final GarageInventoryItemRepository garageInventoryItemRepository;
    private final InventoryService inventoryService;
    private final com.sras.backend.repository.GarageRepository garageRepository;
    private final com.sras.backend.repository.GarageStaffRepository garageStaffRepository;

    @Override
    public RescueOperationsMetricsResponse getOperationsMetrics(String range, String from, String to) {
        OffsetDateTime[] dateRange = resolveDateRange(range, from, to);
        OffsetDateTime fromDateTime = dateRange[0];
        OffsetDateTime toDateTime = dateRange[1];

        // 1. Chỉ số tổng quan (Total, Completed, Active, Cancelled)
        long total = 0;
        long completed = 0;
        long active = 0;
        long cancelled = 0;

        List<Object[]> summaryList = rescueRequestRepository.getOperationsCountSummary(fromDateTime, toDateTime);
        if (summaryList != null && !summaryList.isEmpty() && summaryList.get(0) != null) {
            Object[] row = summaryList.get(0);
            total = parseLong(row[0]);
            completed = parseLong(row[1]);
            active = parseLong(row[2]);
            cancelled = parseLong(row[3]);
        }

        double successRate = total > 0 ? roundDouble((completed * 100.0) / total) : 0.0;
        double cancellationRate = total > 0 ? roundDouble((cancelled * 100.0) / total) : 0.0;

        // 2. Chỉ số SLA thời gian & khoảng cách
        double avgArrivalMinutes = 0.0;
        double avgHandlingMinutes = 0.0;
        double avgDispatchDistanceKm = 0.0;

        List<Object[]> slaList = rescueRequestRepository.getOperationsSlaAverages(fromDateTime, toDateTime);
        if (slaList != null && !slaList.isEmpty() && slaList.get(0) != null) {
            Object[] row = slaList.get(0);
            avgArrivalMinutes = roundDouble(parseDouble(row[0]));
            avgHandlingMinutes = roundDouble(parseDouble(row[1]));
            avgDispatchDistanceKm = roundDouble(parseDouble(row[2]));
        }

        // 3. Phễu chuyển đổi (Rescue Funnel)
        FunnelStage funnel = FunnelStage.builder()
                .created(total)
                .accepted(0)
                .enRoute(0)
                .arrived(0)
                .completed(completed)
                .build();

        List<Object[]> funnelList = rescueRequestRepository.getOperationsFunnel(fromDateTime, toDateTime);
        if (funnelList != null && !funnelList.isEmpty() && funnelList.get(0) != null) {
            Object[] row = funnelList.get(0);
            funnel = FunnelStage.builder()
                    .created(parseLong(row[0]))
                    .accepted(parseLong(row[1]))
                    .enRoute(parseLong(row[2]))
                    .arrived(parseLong(row[3]))
                    .completed(parseLong(row[4]))
                    .build();
        }

        // 4. Phân tích hủy cuốc (Bên hủy & Top lý do)
        long cancelledByCustomer = 0;
        long cancelledByGarage = 0;
        long cancelledBySystem = 0;

        List<Object[]> byRoleList = rescueRequestRepository.getCancellationByRole(fromDateTime, toDateTime);
        if (byRoleList != null) {
            for (Object[] r : byRoleList) {
                String role = String.valueOf(r[0]);
                long count = parseLong(r[1]);
                if ("CUSTOMER".equalsIgnoreCase(role)) {
                    cancelledByCustomer = count;
                } else if ("GARAGE".equalsIgnoreCase(role)) {
                    cancelledByGarage = count;
                } else if ("SYSTEM".equalsIgnoreCase(role)) {
                    cancelledBySystem = count;
                }
            }
        }

        List<CancelReasonStat> topReasons = new ArrayList<>();
        List<Object[]> reasonList = rescueRequestRepository.getTopCancellationReasons(fromDateTime, toDateTime);
        if (reasonList != null) {
            for (Object[] r : reasonList) {
                String reason = String.valueOf(r[0]);
                long count = parseLong(r[1]);
                double pct = cancelled > 0 ? roundDouble((count * 100.0) / cancelled) : 0.0;
                topReasons.add(CancelReasonStat.builder()
                        .reason(reason)
                        .count(count)
                        .percentage(pct)
                        .build());
            }
        }

        CancellationBreakdown cancellationBreakdown = CancellationBreakdown.builder()
                .byCustomer(cancelledByCustomer)
                .byGarage(cancelledByGarage)
                .bySystem(cancelledBySystem)
                .topReasons(topReasons)
                .build();

        // 5. Xu hướng theo ngày
        List<DailyOperationsTrend> dailyTrends = new ArrayList<>();
        Map<String, Object[]> trendByDay = indexByDay(
                rescueRequestRepository.getDailyOperationsTrends(fromDateTime, toDateTime));
        for (String day : daysInRange(fromDateTime, toDateTime)) {
            Object[] r = trendByDay.get(day);
            dailyTrends.add(DailyOperationsTrend.builder()
                    .date(day)
                    .total(r != null ? parseLong(r[1]) : 0L)
                    .completed(r != null ? parseLong(r[2]) : 0L)
                    .cancelled(r != null ? parseLong(r[3]) : 0L)
                    .build());
        }

        return RescueOperationsMetricsResponse.builder()
                .totalRequests(total)
                .completedRequests(completed)
                .activeRequests(active)
                .cancelledRequests(cancelled)
                .successRate(successRate)
                .cancellationRate(cancellationRate)
                .avgArrivalMinutes(avgArrivalMinutes)
                .avgHandlingMinutes(avgHandlingMinutes)
                .avgDispatchDistanceKm(avgDispatchDistanceKm)
                .funnel(funnel)
                .cancellationBreakdown(cancellationBreakdown)
                .dailyTrends(dailyTrends)
                .build();
    }

    @Override
    public com.sras.backend.dto.response.FinancialAnalyticsResponse getFinancialAnalytics(String range, String from, String to) {
        OffsetDateTime[] dateRange = resolveDateRange(range, from, to);
        OffsetDateTime fromDateTime = dateRange[0];
        OffsetDateTime toDateTime = dateRange[1];

        // 1. Chỉ số tổng quan (Total GMV, Commission, Completed count)
        long totalGmv = 0;
        long totalCommission = 0;
        long completedCount = 0;

        List<Object[]> summaryList = rescueRequestRepository.getFinancialSummary(fromDateTime, toDateTime);
        if (summaryList != null && !summaryList.isEmpty() && summaryList.get(0) != null) {
            Object[] row = summaryList.get(0);
            totalGmv = parseLong(row[0]);
            totalCommission = parseLong(row[1]);
            completedCount = parseLong(row[2]);
        }

        long garagePayout = Math.max(0, totalGmv - totalCommission);
        long avgOrderValue = completedCount > 0 ? (totalGmv / completedCount) : 0L;
        double effectiveCommissionRate = totalGmv > 0 ? roundDouble((totalCommission * 100.0) / totalGmv) : 0.0;

        // 2. Cơ cấu các loại phí (Fee Breakdown)
        long rescueFee = 0;
        long towingFee = 0;
        long serviceFee = 0;

        List<Object[]> feeList = rescueRequestRepository.getFinancialFeeBreakdown(fromDateTime, toDateTime);
        if (feeList != null && !feeList.isEmpty() && feeList.get(0) != null) {
            Object[] row = feeList.get(0);
            rescueFee = parseLong(row[0]);
            towingFee = parseLong(row[1]);
            serviceFee = parseLong(row[2]);
        }

        long totalFeeSum = rescueFee + towingFee + serviceFee;
        double rescueFeePct = totalFeeSum > 0 ? roundDouble((rescueFee * 100.0) / totalFeeSum) : 0.0;
        double towingFeePct = totalFeeSum > 0 ? roundDouble((towingFee * 100.0) / totalFeeSum) : 0.0;
        double serviceFeePct = totalFeeSum > 0 ? roundDouble((serviceFee * 100.0) / totalFeeSum) : 0.0;

        com.sras.backend.dto.response.FinancialAnalyticsResponse.FeeBreakdown feeBreakdown = 
                com.sras.backend.dto.response.FinancialAnalyticsResponse.FeeBreakdown.builder()
                        .rescueFee(rescueFee)
                        .towingFee(towingFee)
                        .serviceFee(serviceFee)
                        .rescueFeePct(rescueFeePct)
                        .towingFeePct(towingFeePct)
                        .serviceFeePct(serviceFeePct)
                        .build();

        // 3. Cơ cấu phương thức thanh toán
        long bankTransferAmount = 0;
        long bankTransferCount = 0;
        long cashAmount = 0;
        long cashCount = 0;

        List<Object[]> paymentList = rescueRequestRepository.getFinancialPaymentMethodBreakdown(fromDateTime, toDateTime);
        if (paymentList != null) {
            for (Object[] r : paymentList) {
                String method = String.valueOf(r[0]);
                long count = parseLong(r[1]);
                long amount = parseLong(r[2]);
                if ("BANK_TRANSFER".equalsIgnoreCase(method)) {
                    bankTransferCount = count;
                    bankTransferAmount = amount;
                } else {
                    cashCount = count;
                    cashAmount = amount;
                }
            }
        }

        long totalPaymentsCount = bankTransferCount + cashCount;
        double cashlessRate = totalPaymentsCount > 0 ? roundDouble((bankTransferCount * 100.0) / totalPaymentsCount) : 0.0;

        com.sras.backend.dto.response.FinancialAnalyticsResponse.PaymentMethodBreakdown paymentBreakdown = 
                com.sras.backend.dto.response.FinancialAnalyticsResponse.PaymentMethodBreakdown.builder()
                        .bankTransferAmount(bankTransferAmount)
                        .bankTransferCount(bankTransferCount)
                        .cashAmount(cashAmount)
                        .cashCount(cashCount)
                        .cashlessRate(cashlessRate)
                        .build();

        // 4. Xu hướng doanh thu theo ngày
        List<com.sras.backend.dto.response.FinancialAnalyticsResponse.DailyFinancialTrend> dailyTrends = new ArrayList<>();
        Map<String, Object[]> trendByDay = indexByDay(
                rescueRequestRepository.getDailyFinancialTrends(fromDateTime, toDateTime));
        for (String day : daysInRange(fromDateTime, toDateTime)) {
            Object[] r = trendByDay.get(day);
            dailyTrends.add(com.sras.backend.dto.response.FinancialAnalyticsResponse.DailyFinancialTrend.builder()
                    .date(day)
                    .gmv(r != null ? parseLong(r[1]) : 0L)
                    .commission(r != null ? parseLong(r[2]) : 0L)
                    .orderCount(r != null ? parseLong(r[3]) : 0L)
                    .build());
        }

        return com.sras.backend.dto.response.FinancialAnalyticsResponse.builder()
                .totalGmv(totalGmv)
                .totalCommission(totalCommission)
                .garagePayout(garagePayout)
                .avgOrderValue(avgOrderValue)
                .effectiveCommissionRate(effectiveCommissionRate)
                .completedOrderCount(completedCount)
                .feeBreakdown(feeBreakdown)
                .paymentBreakdown(paymentBreakdown)
                .dailyTrends(dailyTrends)
                .build();
    }

    @Override
    public com.sras.backend.dto.response.IncidentAnalyticsResponse getIncidentAnalytics(String range, String from, String to) {
        OffsetDateTime[] dateRange = resolveDateRange(range, from, to);
        OffsetDateTime fromDateTime = dateRange[0];
        OffsetDateTime toDateTime = dateRange[1];

        // 1. Phân loại theo loại phương tiện (Car vs Motorbike)
        long carCount = 0;
        long motorbikeCount = 0;
        List<Object[]> vList = rescueRequestRepository.getVehicleBreakdown(fromDateTime, toDateTime);
        if (vList != null) {
            for (Object[] r : vList) {
                String type = String.valueOf(r[0]);
                long count = parseLong(r[1]);
                if ("CAR".equalsIgnoreCase(type)) {
                    carCount = count;
                } else {
                    motorbikeCount = count;
                }
            }
        }
        long totalVehicles = carCount + motorbikeCount;
        double carPct = totalVehicles > 0 ? roundDouble((carCount * 100.0) / totalVehicles) : 0.0;
        double motorbikePct = totalVehicles > 0 ? roundDouble((motorbikeCount * 100.0) / totalVehicles) : 0.0;

        com.sras.backend.dto.response.IncidentAnalyticsResponse.VehicleBreakdown vehicleBreakdown =
                com.sras.backend.dto.response.IncidentAnalyticsResponse.VehicleBreakdown.builder()
                        .carCount(carCount)
                        .motorbikeCount(motorbikeCount)
                        .carPercentage(carPct)
                        .motorbikePercentage(motorbikePct)
                        .build();

        // 2. Phân loại hình thức xử lý (Onsite vs Tow)
        long onsiteCount = 0;
        long towCount = 0;
        List<Object[]> qList = rescueRequestRepository.getResolutionBreakdown(fromDateTime, toDateTime);
        if (qList != null) {
            for (Object[] r : qList) {
                String type = String.valueOf(r[0]);
                long count = parseLong(r[1]);
                if ("TOW".equalsIgnoreCase(type) || "TOWING".equalsIgnoreCase(type) || "TOW_TO_GARAGE".equalsIgnoreCase(type)) {
                    towCount += count;
                } else {
                    onsiteCount += count;
                }
            }
        }
        long totalResolutions = onsiteCount + towCount;
        double onsitePct = totalResolutions > 0 ? roundDouble((onsiteCount * 100.0) / totalResolutions) : 0.0;
        double towPct = totalResolutions > 0 ? roundDouble((towCount * 100.0) / totalResolutions) : 0.0;

        com.sras.backend.dto.response.IncidentAnalyticsResponse.ResolutionBreakdown resolutionBreakdown =
                com.sras.backend.dto.response.IncidentAnalyticsResponse.ResolutionBreakdown.builder()
                        .onsiteCount(onsiteCount)
                        .towCount(towCount)
                        .onsitePercentage(onsitePct)
                        .towPercentage(towPct)
                        .build();

        // 3. Phân bố 24 giờ & Giờ cao điểm
        long[] hourlyCounts = new long[24];
        List<Object[]> hList = rescueRequestRepository.getHourlyDistribution(fromDateTime, toDateTime);
        if (hList != null) {
            for (Object[] r : hList) {
                int hour = (int) parseLong(r[0]);
                long count = parseLong(r[1]);
                if (hour >= 0 && hour < 24) {
                    hourlyCounts[hour] = count;
                }
            }
        }

        List<com.sras.backend.dto.response.IncidentAnalyticsResponse.HourlyIncidentStat> hourlyDistribution = new ArrayList<>();
        int peakHour = 0;
        long maxCountInHour = 0;
        long nightIncidentCount = 0;
        long totalHourIncidents = 0;

        for (int h = 0; h < 24; h++) {
            long count = hourlyCounts[h];
            totalHourIncidents += count;
            if (count > maxCountInHour) {
                maxCountInHour = count;
                peakHour = h;
            }
            // Ca đêm: 22h -> 06h
            if (h >= 22 || h < 6) {
                nightIncidentCount += count;
            }

            hourlyDistribution.add(com.sras.backend.dto.response.IncidentAnalyticsResponse.HourlyIncidentStat.builder()
                    .hour(h)
                    .label(String.format("%02d:00", h))
                    .count(count)
                    .build());
        }

        String peakHourLabel = String.format("%02d:00 - %02d:00", peakHour, (peakHour + 1) % 24);
        double nightIncidentRate = totalHourIncidents > 0 ? roundDouble((nightIncidentCount * 100.0) / totalHourIncidents) : 0.0;

        // 4. Top loại sự cố
        List<com.sras.backend.dto.response.IncidentAnalyticsResponse.IssueTypeStat> topIssueTypes = new ArrayList<>();
        List<Object[]> issueList = rescueRequestRepository.getTopIssueTypes(fromDateTime, toDateTime);
        if (issueList != null) {
            for (Object[] r : issueList) {
                String code = String.valueOf(r[0]);
                long count = parseLong(r[1]);
                double pct = totalHourIncidents > 0 ? roundDouble((count * 100.0) / totalHourIncidents) : 0.0;
                topIssueTypes.add(com.sras.backend.dto.response.IncidentAnalyticsResponse.IssueTypeStat.builder()
                        .issueCode(code)
                        .issueName(translateIssueName(code))
                        .count(count)
                        .percentage(pct)
                        .build());
            }
        }

        // 5. Top điểm nóng địa bàn (Hotspots)
        List<com.sras.backend.dto.response.IncidentAnalyticsResponse.HotspotStat> topHotspots = new ArrayList<>();
        List<Object[]> spotList = rescueRequestRepository.getTopIncidentHotspots(fromDateTime, toDateTime);
        if (spotList != null) {
            for (Object[] r : spotList) {
                topHotspots.add(com.sras.backend.dto.response.IncidentAnalyticsResponse.HotspotStat.builder()
                        .address(String.valueOf(r[0]))
                        .count(parseLong(r[1]))
                        .build());
            }
        }

        // 6. Thống kê Phụ tùng & Dịch vụ hay được sử dụng nhất (từ rescue_request_items đã duyệt)
        List<RescueRequestItem> approvedItems = rescueRequestItemRepository.findApprovedItemsInDateRange(fromDateTime, toDateTime);
        List<GarageInventoryItem> allInventoryItems = garageInventoryItemRepository.findAllActiveWithGarageAndService();

        // Lọc kho của các gara đang hoạt động (APPROVED, chưa xoá)
        List<GarageInventoryItem> activeGarageInv = allInventoryItems.stream()
                .filter(gi -> gi.getGarage() != null
                        && !Boolean.TRUE.equals(gi.getGarage().getIsDeleted())
                        && gi.getGarage().getStatus() == GarageStatus.APPROVED
                        && !Boolean.FALSE.equals(gi.getIsActive()))
                .toList();

        // Map lưu phụ tùng tiêu thụ theo từng requestId (để ghép với tuyến đường)
        Map<Long, List<RescueRequestItem>> partsByRequestId = new HashMap<>();

        // Gom nhóm phụ tùng (PART) & dịch vụ công thợ (LABOR)
        class PartAgg {
            Long serviceId;
            String partName;
            String unitLabel;
            long totalQty = 0;
            Set<Long> orderIds = new HashSet<>();
            long totalRevenue = 0;
        }
        class ServiceAgg {
            Long serviceId;
            String serviceName;
            String vehicleType;
            long usageCount = 0;
            long totalRevenue = 0;
        }

        Map<String, PartAgg> partAggMap = new HashMap<>();
        Map<String, ServiceAgg> serviceAggMap = new HashMap<>();
        long grandTotalPartsQty = 0;
        long grandTotalServicesCount = 0;

        for (RescueRequestItem item : approvedItems) {
            if (item == null || item.getRequest() == null) continue;
            com.sras.backend.entity.Service svc = item.getService();
            String itemName = item.getNameSnapshot() != null && !item.getNameSnapshot().isBlank()
                    ? item.getNameSnapshot().trim()
                    : (svc != null ? svc.getName() : "Hạng mục sửa chữa");
            long qty = item.getQuantity() != null && item.getQuantity() > 0 ? item.getQuantity() : 1L;
            long amount = item.getAmount() != null ? item.getAmount() : 0L;

            boolean isPart = item.getInventoryItem() != null
                    || (svc != null && svc.getItemType() == InventoryItemType.PART)
                    || (inventoryService != null && inventoryService.isPhysicalPart(svc, itemName));

            if (isPart) {
                grandTotalPartsQty += qty;
                partsByRequestId.computeIfAbsent(item.getRequest().getId(), k -> new ArrayList<>()).add(item);

                String key = svc != null && svc.getId() != null
                        ? "SVC:" + svc.getId()
                        : "NAME:" + itemName.toLowerCase(Locale.ROOT);
                PartAgg agg = partAggMap.computeIfAbsent(key, k -> {
                    PartAgg p = new PartAgg();
                    p.serviceId = svc != null ? svc.getId() : null;
                    p.partName = svc != null && svc.getName() != null ? svc.getName() : itemName;
                    if (item.getInventoryItem() != null && item.getInventoryItem().getUnitLabel() != null) {
                        p.unitLabel = item.getInventoryItem().getUnitLabel();
                    } else if (inventoryService != null) {
                        p.unitLabel = inventoryService.resolveUnitLabel(svc);
                    } else {
                        p.unitLabel = "Cái";
                    }
                    return p;
                });
                agg.totalQty += qty;
                agg.orderIds.add(item.getRequest().getId());
                agg.totalRevenue += amount;
            } else {
                grandTotalServicesCount += qty;
                String key = svc != null && svc.getId() != null
                        ? "SVC:" + svc.getId()
                        : "NAME:" + itemName.toLowerCase(Locale.ROOT);
                ServiceAgg agg = serviceAggMap.computeIfAbsent(key, k -> {
                    ServiceAgg s = new ServiceAgg();
                    s.serviceId = svc != null ? svc.getId() : null;
                    s.serviceName = svc != null && svc.getName() != null ? svc.getName() : itemName;
                    if (svc != null && svc.getCategory() != null && svc.getCategory().getVehicleType() != null) {
                        s.vehicleType = svc.getCategory().getVehicleType().name();
                    } else {
                        s.vehicleType = item.getRequest().getVehicleType() != null
                                ? item.getRequest().getVehicleType().name()
                                : "BOTH";
                    }
                    return s;
                });
                agg.usageCount += qty;
                agg.totalRevenue += amount;
            }
        }

        // Xây dựng Top Phụ tùng (tối đa 10) kèm đối chiếu tồn kho toàn sàn
        final long finalTotalPartsQty = grandTotalPartsQty;
        List<IncidentAnalyticsResponse.PartUsageStat> topUsedParts = partAggMap.values().stream()
                .sorted(Comparator.comparingLong((PartAgg a) -> a.totalQty).reversed()
                        .thenComparing(Comparator.comparingLong((PartAgg a) -> a.totalRevenue).reversed()))
                .limit(10)
                .map(agg -> {
                    long totalAvail = 0;
                    int lowCount = 0;
                    int outCount = 0;
                    String aggNameLower = agg.partName != null ? agg.partName.toLowerCase(Locale.ROOT) : "";

                    for (GarageInventoryItem gi : activeGarageInv) {
                        boolean matched = (agg.serviceId != null && gi.getService() != null && agg.serviceId.equals(gi.getService().getId()))
                                || (gi.getName() != null && gi.getName().trim().toLowerCase(Locale.ROOT).equals(aggNameLower));
                        if (!matched) continue;
                        int avail = gi.getAvailableQty();
                        int minStock = gi.getMinStockQty() != null ? gi.getMinStockQty() : 3;
                        totalAvail += avail;
                        if (avail <= 0) {
                            outCount++;
                        } else if (avail <= minStock) {
                            lowCount++;
                        }
                    }

                    double sharePct = finalTotalPartsQty > 0 ? roundDouble((agg.totalQty * 100.0) / finalTotalPartsQty) : 0.0;
                    return IncidentAnalyticsResponse.PartUsageStat.builder()
                            .serviceId(agg.serviceId)
                            .partName(agg.partName)
                            .unitLabel(agg.unitLabel)
                            .totalQuantityUsed(agg.totalQty)
                            .usageOrdersCount(agg.orderIds.size())
                            .totalRevenue(agg.totalRevenue)
                            .usageSharePct(sharePct)
                            .totalAvailableAcrossGarages(totalAvail)
                            .lowStockGarageCount(lowCount)
                            .outOfStockGarageCount(outCount)
                            .build();
                })
                .toList();

        // Xây dựng Top Dịch vụ công thợ (tối đa 10)
        final long finalTotalServicesCount = grandTotalServicesCount;
        List<IncidentAnalyticsResponse.ServiceUsageStat> topUsedServices = serviceAggMap.values().stream()
                .sorted(Comparator.comparingLong((ServiceAgg a) -> a.usageCount).reversed()
                        .thenComparing(Comparator.comparingLong((ServiceAgg a) -> a.totalRevenue).reversed()))
                .limit(10)
                .map(agg -> {
                    double sharePct = finalTotalServicesCount > 0 ? roundDouble((agg.usageCount * 100.0) / finalTotalServicesCount) : 0.0;
                    return IncidentAnalyticsResponse.ServiceUsageStat.builder()
                            .serviceId(agg.serviceId)
                            .serviceName(agg.serviceName)
                            .vehicleType(agg.vehicleType)
                            .usageCount(agg.usageCount)
                            .totalRevenue(agg.totalRevenue)
                            .usageSharePct(sharePct)
                            .build();
                })
                .toList();

        // 7. Phân tích các Tuyến đường hay gặp sự cố nhất (chuẩn hóa tên đường + sự cố & phụ tùng chủ đạo trên tuyến)
        class RouteAgg {
            String displayName;
            Map<String, Long> areaCounts = new HashMap<>();
            long incidentCount = 0;
            long carCount = 0;
            long motorbikeCount = 0;
            Map<String, Long> issueCounts = new HashMap<>();
            Map<String, Long> partQtyCounts = new HashMap<>();
            double latSum = 0.0;
            double lngSum = 0.0;
            long coordCount = 0;
        }

        Map<String, RouteAgg> routeAggMap = new HashMap<>();
        List<Object[]> rawRoutes = rescueRequestRepository.findIncidentRoutesRaw(fromDateTime, toDateTime);
        long totalRoutesIncidents = 0;
        if (rawRoutes != null) {
            for (Object[] r : rawRoutes) {
                Long reqId = parseLong(r[0]);
                String rawAddr = r[1] != null ? String.valueOf(r[1]) : "";
                String vType = r[2] != null ? String.valueOf(r[2]) : "MOTORBIKE";
                String issueCode = r[3] != null ? String.valueOf(r[3]) : "OTHER";
                Double pLat = r.length > 5 && r[5] != null ? parseDouble(r[5]) : null;
                Double pLng = r.length > 6 && r[6] != null ? parseDouble(r[6]) : null;

                String[] parsed = extractRouteAndArea(rawAddr);
                String routeName = parsed[0];
                String areaName = parsed[1];
                String routeKey = routeName.toLowerCase(Locale.ROOT);

                totalRoutesIncidents++;
                RouteAgg agg = routeAggMap.computeIfAbsent(routeKey, k -> {
                    RouteAgg ra = new RouteAgg();
                    ra.displayName = routeName;
                    return ra;
                });
                agg.incidentCount++;
                if (pLat != null && pLng != null && pLat != 0.0 && pLng != 0.0) {
                    agg.latSum += pLat;
                    agg.lngSum += pLng;
                    agg.coordCount++;
                }
                if (areaName != null && !areaName.isBlank()) {
                    agg.areaCounts.merge(areaName, 1L, Long::sum);
                }
                if ("CAR".equalsIgnoreCase(vType)) {
                    agg.carCount++;
                } else {
                    agg.motorbikeCount++;
                }
                String translatedIssue = translateIssueName(issueCode);
                agg.issueCounts.merge(translatedIssue, 1L, Long::sum);

                List<RescueRequestItem> reqParts = partsByRequestId.get(reqId);
                if (reqParts != null) {
                    for (RescueRequestItem pi : reqParts) {
                        String pName = pi.getService() != null && pi.getService().getName() != null
                                ? pi.getService().getName()
                                : (pi.getNameSnapshot() != null ? pi.getNameSnapshot().trim() : "Phụ tùng");
                        long pQty = pi.getQuantity() != null && pi.getQuantity() > 0 ? pi.getQuantity() : 1L;
                        agg.partQtyCounts.merge(pName, pQty, Long::sum);
                    }
                }
            }
        }

        final long finalTotalRouteIncidents = totalRoutesIncidents > 0 ? totalRoutesIncidents : totalHourIncidents;
        List<IncidentAnalyticsResponse.RouteHotspotStat> topRoutes = routeAggMap.values().stream()
                .sorted(Comparator.comparingLong((RouteAgg a) -> a.incidentCount).reversed())
                .limit(10)
                .map(agg -> {
                    String bestArea = agg.areaCounts.entrySet().stream()
                            .max(Map.Entry.comparingByValue())
                            .map(Map.Entry::getKey)
                            .orElse("Nội thành");
                    Map.Entry<String, Long> bestIssue = agg.issueCounts.entrySet().stream()
                            .max(Map.Entry.comparingByValue())
                            .orElse(null);
                    Map.Entry<String, Long> bestPart = agg.partQtyCounts.entrySet().stream()
                            .max(Map.Entry.comparingByValue())
                            .orElse(null);
                    double pct = finalTotalRouteIncidents > 0
                            ? roundDouble((agg.incidentCount * 100.0) / finalTotalRouteIncidents)
                            : 0.0;
                    return IncidentAnalyticsResponse.RouteHotspotStat.builder()
                            .routeName(agg.displayName)
                            .areaName(bestArea)
                            .incidentCount(agg.incidentCount)
                            .percentage(pct)
                            .carCount(agg.carCount)
                            .motorbikeCount(agg.motorbikeCount)
                            .topIssueName(bestIssue != null ? bestIssue.getKey() : "Chưa phân loại")
                            .topIssueCount(bestIssue != null ? bestIssue.getValue() : 0L)
                            .topPartName(bestPart != null ? bestPart.getKey() : null)
                            .topPartQuantity(bestPart != null ? bestPart.getValue() : 0L)
                            .centerLat(agg.coordCount > 0 ? agg.latSum / agg.coordCount : null)
                            .centerLng(agg.coordCount > 0 ? agg.lngSum / agg.coordCount : null)
                            .build();
                })
                .toList();

        // 8. Tóm tắt rủi ro tồn kho toàn sàn
        Set<Long> garagesAtRisk = new HashSet<>();
        int criticalSkuCount = 0;
        int lowStockSkuCount = 0;
        for (GarageInventoryItem gi : activeGarageInv) {
            int avail = gi.getAvailableQty();
            int minStock = gi.getMinStockQty() != null ? gi.getMinStockQty() : 3;
            if (avail <= 0) {
                criticalSkuCount++;
                garagesAtRisk.add(gi.getGarage().getId());
            } else if (avail <= minStock) {
                lowStockSkuCount++;
                garagesAtRisk.add(gi.getGarage().getId());
            }
        }

        IncidentAnalyticsResponse.InventoryRiskSummary inventoryRiskSummary =
                IncidentAnalyticsResponse.InventoryRiskSummary.builder()
                        .totalPartsUsedQty(grandTotalPartsQty)
                        .totalServicesUsedCount(grandTotalServicesCount)
                        .totalUniqueRoutes(routeAggMap.size())
                        .garagesAtRiskCount(garagesAtRisk.size())
                        .criticalSkuCount(criticalSkuCount)
                        .lowStockSkuCount(lowStockSkuCount)
                        .build();

        // 9. Tọa độ các điểm sự cố hiển thị bản đồ trực quan
        List<IncidentAnalyticsResponse.IncidentMapPoint> mapPoints = new ArrayList<>();
        List<Object[]> pointList = rescueRequestRepository.getIncidentMapPoints(fromDateTime, toDateTime);
        if (pointList != null) {
            for (Object[] r : pointList) {
                Long id = parseLong(r[0]);
                String code = String.valueOf(r[1]);
                Double lat = parseDouble(r[2]);
                Double lng = parseDouble(r[3]);
                String address = String.valueOf(r[4]);
                String issueCode = String.valueOf(r[5]);
                String vType = String.valueOf(r[6]);
                String qType = String.valueOf(r[7]);
                String status = String.valueOf(r[8]);
                String createdAtText = String.valueOf(r[9]);

                String severity = "LOW";
                String severityLabel = "Mức độ Nhẹ";

                String upperIssue = issueCode != null ? issueCode.toUpperCase() : "";
                String upperQuote = qType != null ? qType.toUpperCase() : "";

                if (upperIssue.contains("ACCIDENT") || upperIssue.contains("ENGINE") || upperQuote.contains("TOW")) {
                    severity = "HIGH";
                    severityLabel = "Mức độ Cao (Nghiêm trọng)";
                } else if (upperIssue.contains("TIRE") || upperIssue.contains("BATTERY") || upperIssue.contains("OVERHEAT")) {
                    severity = "MEDIUM";
                    severityLabel = "Mức độ Trung bình";
                }

                mapPoints.add(IncidentAnalyticsResponse.IncidentMapPoint.builder()
                        .id(id)
                        .code(code)
                        .lat(lat)
                        .lng(lng)
                        .address(address)
                        .issueCode(issueCode)
                        .issueName(translateIssueName(issueCode))
                        .vehicleType(vType)
                        .quoteType(qType)
                        .status(status)
                        .createdAtText(createdAtText)
                        .severity(severity)
                        .severityLabel(severityLabel)
                        .rescuerLat(r.length > 10 && r[10] != null ? parseDouble(r[10]) : null)
                        .rescuerLng(r.length > 11 && r[11] != null ? parseDouble(r[11]) : null)
                        .rescuerLocationAgeSec(r.length > 12 && r[12] != null ? parseLong(r[12]) : null)
                        .garageId(r.length > 13 && r[13] != null ? parseLong(r[13]) : null)
                        .garageName(r.length > 14 && r[14] != null ? String.valueOf(r[14]) : null)
                        .garageLat(r.length > 15 && r[15] != null ? parseDouble(r[15]) : null)
                        .garageLng(r.length > 16 && r[16] != null ? parseDouble(r[16]) : null)
                        .staffId(r.length > 17 && r[17] != null ? parseLong(r[17]) : null)
                        .staffName(r.length > 18 && r[18] != null ? String.valueOf(r[18]) : null)
                        .staffPhone(r.length > 19 && r[19] != null ? String.valueOf(r[19]) : null)
                        .rescueVehiclePlate(r.length > 20 && r[20] != null ? String.valueOf(r[20]) : null)
                        .build());
            }
        }

        return IncidentAnalyticsResponse.builder()
                .totalIncidents(totalHourIncidents)
                .vehicleBreakdown(vehicleBreakdown)
                .resolutionBreakdown(resolutionBreakdown)
                .peakHourLabel(peakHourLabel)
                .peakHourCount(maxCountInHour)
                .nightIncidentRate(nightIncidentRate)
                .hourlyDistribution(hourlyDistribution)
                .topIssueTypes(topIssueTypes)
                .topHotspots(topHotspots)
                .mapPoints(mapPoints)
                .topRoutes(topRoutes)
                .topUsedParts(topUsedParts)
                .topUsedServices(topUsedServices)
                .inventoryRiskSummary(inventoryRiskSummary)
                .build();
    }

    /**
     * Tách tên tuyến đường chuẩn hóa và khu vực (Quận/Phường) từ địa chỉ đón cứu hộ.
     * Ví dụ: "123/4 Nguyễn Văn Linh, Hải Châu, Đà Nẵng" -> ["Đường Nguyễn Văn Linh", "Hải Châu, Đà Nẵng"].
     */
    private String[] extractRouteAndArea(String rawAddress) {
        if (rawAddress == null || rawAddress.isBlank()) {
            return new String[]{"Khu vực chưa xác định", "Chưa xác định"};
        }
        String[] segments = rawAddress.split(",");
        List<String> cleaned = new ArrayList<>();
        for (String seg : segments) {
            String t = seg.trim();
            if (!t.isEmpty()
                    && !t.equalsIgnoreCase("Việt Nam")
                    && !t.equalsIgnoreCase("Vietnam")
                    && !t.matches("^\\d{5,6}$")) {
                cleaned.add(t);
            }
        }
        if (cleaned.isEmpty()) {
            return new String[]{"Khu vực chưa xác định", "Chưa xác định"};
        }

        String candidate = cleaned.get(0);
        // Loại bỏ số nhà / ngõ / kiệt ở đầu chuỗi
        String stripped = LEADING_HOUSE_NUMBER.matcher(candidate).replaceFirst("").trim();
        if (stripped.isEmpty() || stripped.matches("^\\d+[\\w/-]*$")) {
            if (cleaned.size() > 1) {
                stripped = LEADING_HOUSE_NUMBER.matcher(cleaned.get(1)).replaceFirst("").trim();
            }
            if (stripped.isEmpty()) {
                stripped = candidate;
            }
        }

        // Chuẩn hóa tiền tố viết tắt phổ biến
        if (stripped.matches("(?i)^đ\\.\\s*.*")) {
            stripped = "Đường " + stripped.substring(2).trim();
        } else if (stripped.matches("(?i)^ql\\.?\\s*\\d+.*")) {
            stripped = "Quốc lộ " + stripped.replaceFirst("(?i)^ql\\.?\\s*", "").trim();
        } else if (!stripped.matches("(?i)^(đường|quốc lộ|tỉnh lộ|cao tốc|cầu|ngã tư|ngã ba|vòng xoay|đại lộ|phố|khu vực|kđt|kcn|sân bay|bến xe)\\b.*")) {
            stripped = "Đường " + stripped;
        }
        // Xóa khoảng trắng dư
        stripped = stripped.replaceAll("\\s+", " ").trim();

        String area = "Nội thành";
        if (cleaned.size() >= 3) {
            area = cleaned.get(1) + ", " + cleaned.get(2);
        } else if (cleaned.size() == 2) {
            area = cleaned.get(1);
        }

        return new String[]{stripped, area};
    }

    @Override
    public com.sras.backend.dto.response.PartnerAnalyticsResponse getPartnerAnalytics(String range, String from, String to) {
        OffsetDateTime[] dateRange = resolveDateRange(range, from, to);
        OffsetDateTime fromDateTime = dateRange[0];
        OffsetDateTime toDateTime = dateRange[1];

        // 1. Số liệu tổng quan mạng lưới
        long totalGarages = garageRepository.countByIsDeletedFalse();
        long activeGarages = garageRepository.countByStatusAndIsDeletedFalse(GarageStatus.APPROVED);
        long onlineGarages = garageRepository.findByStatusAndIsOnlineTrueAndIsDeletedFalse(GarageStatus.APPROVED).size();
        long totalTechnicians = garageStaffRepository.countByIsDeletedFalse();
        long activeTechnicians = garageStaffRepository.countByIsDeletedFalseAndIsActiveTrue();

        // 2. Thống kê khiếu nại theo gara
        java.util.Map<Long, Integer> complaintMap = new java.util.HashMap<>();
        List<Object[]> complaintList = rescueRequestRepository.getGarageComplaintCounts(fromDateTime, toDateTime);
        if (complaintList != null) {
            for (Object[] r : complaintList) {
                Long gId = parseLong(r[0]);
                int cCount = (int) parseLong(r[1]);
                complaintMap.put(gId, cCount);
            }
        }

        // 3. Bảng xếp hạng Gara (Leaderboard)
        List<com.sras.backend.dto.response.PartnerAnalyticsResponse.GaragePerformanceStat> topGarages = new ArrayList<>();
        List<com.sras.backend.dto.response.PartnerAnalyticsResponse.GarageRiskAlert> riskWatchlist = new ArrayList<>();

        List<Object[]> garageRows = rescueRequestRepository.getGaragePerformanceLeaderboard(fromDateTime, toDateTime);
        long totalAssignedAll = 0;
        long totalCompletedAll = 0;
        double sumRating = 0.0;
        int ratingCountTotal = 0;

        if (garageRows != null) {
            int rank = 1;
            for (Object[] r : garageRows) {
                Long gId = parseLong(r[0]);
                String name = String.valueOf(r[1]);
                String phone = String.valueOf(r[2]);
                String addr = String.valueOf(r[3]);
                String cap = String.valueOf(r[4]);
                double avgRating = roundDouble(parseDouble(r[5]));
                int ratingCount = (int) parseLong(r[6]);
                boolean isOnline = Boolean.parseBoolean(String.valueOf(r[7]));
                long assigned = parseLong(r[8]);
                long completed = parseLong(r[9]);
                long cancelled = parseLong(r[10]);
                long gmv = parseLong(r[11]);
                long commission = parseLong(r[12]);
                double rawArrival = parseDouble(r[13]);
                long arrivalMin = rawArrival > 0 ? Math.max(1L, Math.round(rawArrival)) : 0L;
                long cancelledByGarage = r.length > 14 ? parseLong(r[14]) : 0L;
                long cancelledByCustomer = r.length > 15 ? parseLong(r[15]) : 0L;
                int complaintCount = complaintMap.getOrDefault(gId, 0);

                totalAssignedAll += assigned;
                totalCompletedAll += completed;
                if (ratingCount > 0) {
                    sumRating += (avgRating * ratingCount);
                    ratingCountTotal += ratingCount;
                }

                double completionRate = assigned > 0 ? roundDouble((completed * 100.0) / assigned) : 0.0;
                double cancelRate = assigned > 0 ? roundDouble((cancelled * 100.0) / assigned) : 0.0;
                double garageCancelRate = assigned > 0 ? roundDouble((cancelledByGarage * 100.0) / assigned) : 0.0;
                double customerCancelRate = assigned > 0 ? roundDouble((cancelledByCustomer * 100.0) / assigned) : 0.0;

                String healthBadge = "GOOD";
                String healthLabel = "Tốt";

                if (assigned == 0) {
                    healthBadge = "INACTIVE";
                    healthLabel = "Chưa có ca";
                } else if (isGarageAtRisk(complaintCount, assigned, completionRate, ratingCount, avgRating, garageCancelRate)) {
                    // Xét cảnh báo TRƯỚC huy hiệu Xuất sắc để gara top đầu có khiếu nại / tự hủy vẫn vào danh sách rủi ro
                    healthBadge = "WARNING";
                    healthLabel = "⚠️ Cần cải thiện";

                    boolean lowRating = ratingCount >= 2 && avgRating < 3.5;
                    String reason = "Hiệu suất SLA thấp";
                    if (garageCancelRate >= 20.0 && cancelledByGarage > 0) {
                        reason = "Gara tự hủy " + cancelledByGarage + " ca (" + garageCancelRate + "%)";
                    } else if (complaintCount >= 2) {
                        reason = complaintCount + " khiếu nại phát sinh";
                    } else if (lowRating) {
                        reason = "Đánh giá thấp (" + avgRating + "⭐)";
                    } else if (cancelRate > 30.0) {
                        reason = "Tỷ lệ hủy cao (" + cancelRate + "%)";
                    }

                    boolean veryLowRating = ratingCount >= 2 && avgRating < 3.0;
                    riskWatchlist.add(com.sras.backend.dto.response.PartnerAnalyticsResponse.GarageRiskAlert.builder()
                            .garageId(gId)
                            .garageName(name)
                            .reason(reason)
                            .severity(complaintCount >= 2 || veryLowRating || garageCancelRate >= 30.0 ? "HIGH" : "MEDIUM")
                            .avgRating(avgRating)
                            .cancelRate(cancelRate)
                            .openComplaints(complaintCount)
                            .build());
                } else if (rank <= 3 && completed >= 3 && avgRating >= 4.5 && completionRate >= 80.0) {
                    healthBadge = "EXCELLENT";
                    healthLabel = "🏆 Xuất sắc (Top " + rank + ")";
                }

                topGarages.add(com.sras.backend.dto.response.PartnerAnalyticsResponse.GaragePerformanceStat.builder()
                        .garageId(gId)
                        .garageName(name)
                        .phone(phone)
                        .address(addr)
                        .capability(cap)
                        .totalAssigned(assigned)
                        .completedJobs(completed)
                        .cancelledJobs(cancelled)
                        .cancelledByGarage(cancelledByGarage)
                        .cancelledByCustomer(cancelledByCustomer)
                        .garageCancelRate(garageCancelRate)
                        .customerCancelRate(customerCancelRate)
                        .completionRate(completionRate)
                        .totalGmv(gmv)
                        .platformCommission(commission)
                        .avgArrivalTimeMinutes(arrivalMin)
                        .avgRating(avgRating)
                        .ratingCount(ratingCount)
                        .complaintCount(complaintCount)
                        .isOnline(isOnline)
                        .rank(rank++)
                        .healthBadge(healthBadge)
                        .healthBadgeLabel(healthLabel)
                        .build());
            }
        }

        // 4. Bảng xếp hạng Kỹ thuật viên
        List<com.sras.backend.dto.response.PartnerAnalyticsResponse.TechnicianPerformanceStat> topTechnicians = new ArrayList<>();
        List<Object[]> techRows = rescueRequestRepository.getTechnicianLeaderboard(fromDateTime, toDateTime);
        if (techRows != null) {
            int techRank = 1;
            for (Object[] r : techRows) {
                topTechnicians.add(com.sras.backend.dto.response.PartnerAnalyticsResponse.TechnicianPerformanceStat.builder()
                        .staffId(parseLong(r[0]))
                        .staffName(String.valueOf(r[1]))
                        .phone(String.valueOf(r[2]))
                        .garageName(String.valueOf(r[3]))
                        .completedJobs(parseLong(r[4]))
                        .avgRating(roundDouble(parseDouble(r[5])))
                        .ratingCount((int) parseLong(r[6]))
                        .rank(techRank++)
                        .build());
            }
        }

        // 5. Cơ cấu năng lực phục vụ
        List<com.sras.backend.dto.response.PartnerAnalyticsResponse.CapabilityDistribution> capabilityBreakdown = new ArrayList<>();
        List<Object[]> capRows = rescueRequestRepository.getGarageCapabilityBreakdown();
        java.util.Map<String, Long> capMap = new java.util.LinkedHashMap<>();
        capMap.put("BOTH", 0L);
        capMap.put("CAR", 0L);
        capMap.put("MOTORBIKE", 0L);

        long totalCapCount = 0;
        if (capRows != null) {
            for (Object[] r : capRows) {
                String capKey = String.valueOf(r[0]).toUpperCase();
                long count = parseLong(r[1]);
                capMap.put(capKey, count);
                totalCapCount += count;
            }
        }

        for (java.util.Map.Entry<String, Long> entry : capMap.entrySet()) {
            String cap = entry.getKey();
            long count = entry.getValue();
            double pct = totalCapCount > 0 ? roundDouble((count * 100.0) / totalCapCount) : 0.0;
            String capLabel = switch (cap) {
                case "CAR" -> "Chỉ Ô tô";
                case "MOTORBIKE" -> "Chỉ Xe máy";
                default -> "Cả Ô tô & Xe máy";
            };
            capabilityBreakdown.add(com.sras.backend.dto.response.PartnerAnalyticsResponse.CapabilityDistribution.builder()
                    .capability(cap)
                    .label(capLabel)
                    .count(count)
                    .percentage(pct)
                    .build());
        }

        // Chưa có ca / chưa có đánh giá trong kỳ -> null (UI hiển thị "Chưa có dữ liệu"), không tự đặt số giả
        Double networkFulfillmentRate = totalAssignedAll > 0 ? roundDouble((totalCompletedAll * 100.0) / totalAssignedAll) : null;
        Double avgNetworkRating = ratingCountTotal > 0 ? roundDouble(sumRating / ratingCountTotal) : null;

        return com.sras.backend.dto.response.PartnerAnalyticsResponse.builder()
                .totalGarages(totalGarages)
                .activeGarages(activeGarages)
                .onlineGarages(onlineGarages)
                .totalTechnicians(totalTechnicians)
                .activeTechnicians(activeTechnicians)
                .networkFulfillmentRate(networkFulfillmentRate)
                .avgNetworkRating(avgNetworkRating)
                .topGarages(topGarages)
                .topTechnicians(topTechnicians)
                .capabilityBreakdown(capabilityBreakdown)
                .riskWatchlist(riskWatchlist)
                .build();
    }


    private String translateIssueName(String code) {
        if (code == null) return "Sự cố khác";
        return switch (code.toUpperCase().trim()) {
            case "FLAT_TIRE" -> "Thủng / Nổ lốp xe";
            case "DEAD_BATTERY" -> "Hết bình Ắc quy";
            case "OUT_OF_FUEL" -> "Hết nhiên liệu / Xăng";
            case "ENGINE_BREAKDOWN" -> "Hỏng động cơ / Chết máy";
            case "ACCIDENT" -> "Tai nạn / Va chạm giao thông";
            case "OVERHEAT" -> "Nóng máy / Rò rỉ nước làm mát";
            case "LOCKOUT" -> "Quên chìa khóa trong xe";
            case "BRAKE_ISSUE" -> "Hỏng phanh / Thắng xe";
            default -> "Sự cố khác (" + code + ")";
        };
    }

    private OffsetDateTime[] resolveDateRange(String range, String fromStr, String toStr) {
        LocalDate today = LocalDate.now(VIETNAM_ZONE);
        OffsetDateTime fromDateTime;
        OffsetDateTime toDateTime = today.atTime(LocalTime.MAX).atZone(VIETNAM_ZONE).toOffsetDateTime();

        if ("CUSTOM".equalsIgnoreCase(range) && fromStr != null && toStr != null) {
            LocalDate f;
            LocalDate t;
            try {
                f = LocalDate.parse(fromStr);
                t = LocalDate.parse(toStr);
            } catch (DateTimeParseException e) {
                throw new IllegalArgumentException("Ngày không hợp lệ, vui lòng chọn theo định dạng YYYY-MM-DD");
            }
            if (f.isAfter(t)) {
                throw new IllegalArgumentException("Ngày bắt đầu phải trước hoặc bằng ngày kết thúc");
            }
            if (ChronoUnit.DAYS.between(f, t) + 1 > MAX_CUSTOM_RANGE_DAYS) {
                throw new IllegalArgumentException("Khoảng thời gian tùy chọn tối đa " + MAX_CUSTOM_RANGE_DAYS + " ngày");
            }
            fromDateTime = f.atStartOfDay(VIETNAM_ZONE).toOffsetDateTime();
            toDateTime = t.atTime(LocalTime.MAX).atZone(VIETNAM_ZONE).toOffsetDateTime();
            return new OffsetDateTime[]{fromDateTime, toDateTime};
        }

        if ("TODAY".equalsIgnoreCase(range)) {
            fromDateTime = today.atStartOfDay(VIETNAM_ZONE).toOffsetDateTime();
        } else if ("30_DAYS".equalsIgnoreCase(range)) {
            fromDateTime = today.minusDays(29).atStartOfDay(VIETNAM_ZONE).toOffsetDateTime();
        } else if ("THIS_MONTH".equalsIgnoreCase(range)) {
            fromDateTime = today.withDayOfMonth(1).atStartOfDay(VIETNAM_ZONE).toOffsetDateTime();
        } else {
            // Mặc định: 7_DAYS
            fromDateTime = today.minusDays(6).atStartOfDay(VIETNAM_ZONE).toOffsetDateTime();
        }

        return new OffsetDateTime[]{fromDateTime, toDateTime};
    }

    /** Gara có dấu hiệu cần cảnh báo: khiếu nại, hoàn thành thấp, đánh giá thấp hoặc tự hủy nhiều. */
    static boolean isGarageAtRisk(int complaintCount, long assigned, double completionRate,
                                  int ratingCount, double avgRating, double garageCancelRate) {
        return complaintCount >= 2
                || (assigned >= 3 && completionRate < 50.0)
                || (ratingCount >= 2 && avgRating < 3.5)
                || garageCancelRate >= 20.0;
    }

    /** Gom các dòng thống kê theo ngày (cột đầu là "YYYY-MM-DD") để tra cứu nhanh. */
    private Map<String, Object[]> indexByDay(List<Object[]> rows) {
        Map<String, Object[]> byDay = new HashMap<>();
        if (rows != null) {
            for (Object[] r : rows) {
                byDay.put(String.valueOf(r[0]), r);
            }
        }
        return byDay;
    }

    /** Liệt kê mọi ngày (giờ Việt Nam) trong kỳ để biểu đồ không bỏ sót ngày 0 đơn. */
    static List<String> daysInRange(OffsetDateTime fromDateTime, OffsetDateTime toDateTime) {
        LocalDate start = fromDateTime.atZoneSameInstant(VIETNAM_ZONE).toLocalDate();
        LocalDate end = toDateTime.atZoneSameInstant(VIETNAM_ZONE).toLocalDate();
        List<String> days = new ArrayList<>();
        for (LocalDate d = start; !d.isAfter(end); d = d.plusDays(1)) {
            days.add(d.toString());
        }
        return days;
    }

    private long parseLong(Object obj) {
        if (obj == null) return 0L;
        if (obj instanceof Number) return ((Number) obj).longValue();
        try {
            return Long.parseLong(obj.toString());
        } catch (Exception e) {
            return 0L;
        }
    }

    private double parseDouble(Object obj) {
        if (obj == null) return 0.0;
        if (obj instanceof Number) return ((Number) obj).doubleValue();
        try {
            return Double.parseDouble(obj.toString());
        } catch (Exception e) {
            return 0.0;
        }
    }

    private double roundDouble(double val) {
        return Math.round(val * 10.0) / 10.0;
    }
}
