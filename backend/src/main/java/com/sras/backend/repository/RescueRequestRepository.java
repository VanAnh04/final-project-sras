package com.sras.backend.repository;

import com.sras.backend.entity.Garage;
import com.sras.backend.entity.GarageStaff;
import com.sras.backend.entity.RescueRequest;
import com.sras.backend.entity.RescueVehicle;
import com.sras.backend.entity.User;
import com.sras.backend.entity.enums.RescueStatus;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.OffsetDateTime;
import java.util.Collection;
import java.util.List;
import java.util.Optional;

@Repository
public interface RescueRequestRepository extends JpaRepository<RescueRequest, Long> {

    Optional<RescueRequest> findByIdAndIsDeletedFalse(Long id);

    List<RescueRequest> findByCustomerAndIsDeletedFalseOrderByCreatedAtDesc(User customer);

    /**
     * Danh sách đơn của khách (tab Hoạt động) kèm JOIN FETCH tất cả quan hệ.
     */
    @Query("""
            SELECT DISTINCT r FROM RescueRequest r
            LEFT JOIN FETCH r.customer
            LEFT JOIN FETCH r.customerVehicle
            LEFT JOIN FETCH r.garage
            LEFT JOIN FETCH r.staff s
            LEFT JOIN FETCH s.user
            LEFT JOIN FETCH r.rescueVehicle
            WHERE r.customer = :customer
              AND r.isDeleted = false
            ORDER BY r.createdAt DESC
            """)
    List<RescueRequest> findCustomerRequestsEager(@Param("customer") User customer);

    List<RescueRequest> findByGarageAndIsDeletedFalseOrderByCreatedAtDesc(Garage garage);

    /**
     * Đơn đang xử lý của gara kèm JOIN FETCH tất cả quan hệ.
     */
    @Query("""
            SELECT DISTINCT r FROM RescueRequest r
            LEFT JOIN FETCH r.customer
            LEFT JOIN FETCH r.customerVehicle
            LEFT JOIN FETCH r.garage
            LEFT JOIN FETCH r.staff s
            LEFT JOIN FETCH s.user
            LEFT JOIN FETCH r.rescueVehicle
            WHERE r.garage = :garage
              AND r.isDeleted = false
              AND r.status IN :statuses
            ORDER BY r.createdAt DESC
            """)
    List<RescueRequest> findGarageActiveEager(
            @Param("garage") Garage garage,
            @Param("statuses") List<RescueStatus> statuses);

    /**
     * Thống kê số lượng đơn đang xử lý gom nhóm theo từng Gara (dành cho AI phân tích tải công việc).
     */
    @Query("""
            SELECT r.garage.id, COUNT(r)
            FROM RescueRequest r
            WHERE r.isDeleted = false
              AND r.status IN :statuses
              AND r.garage IS NOT NULL
            GROUP BY r.garage.id
            """)
    List<Object[]> countActiveRequestsGroupedByGarage(@Param("statuses") List<RescueStatus> statuses);

    List<RescueRequest> findByStaffAndIsDeletedFalseOrderByCreatedAtDesc(GarageStaff staff);

    List<RescueRequest> findByStaffInAndIsDeletedFalseOrderByCreatedAtDesc(Collection<GarageStaff> staffs);

    boolean existsByStaffAndIsDeletedFalseAndStatusIn(GarageStaff staff, Collection<RescueStatus> statuses);

    /** Khách đã từng có đơn ở gara này chưa (luật chat khách ↔ chủ gara). */
    boolean existsByCustomerAndGarageAndIsDeletedFalse(User customer, Garage garage);

    /** Một trong các hồ sơ nhân viên này đã được gán cho đơn của khách chưa (luật chat khách ↔ nhân viên). */
    boolean existsByCustomerAndStaffInAndIsDeletedFalse(User customer, Collection<GarageStaff> staffs);

    boolean existsByStaffInAndIsDeletedFalseAndStatusIn(Collection<GarageStaff> staffs, Collection<RescueStatus> statuses);

    boolean existsByRescueVehicleAndIsDeletedFalseAndStatusIn(RescueVehicle rescueVehicle, Collection<RescueStatus> statuses);

    /**
     * Kiểm tra nhân viên có đang bận cuốc cứu hộ ngoài hiện trường nào khác hay không
     * (loại trừ đơn đã bàn giao về xưởng TOW_TO_GARAGE và đơn kéo về đang chờ thanh toán tại xưởng).
     */
    @Query("""
            SELECT (COUNT(r) > 0) FROM RescueRequest r
            WHERE r.staff = :staff
              AND r.isDeleted = false
              AND (:excludeRequestId IS NULL OR r.id <> :excludeRequestId)
              AND (
                   r.status IN (
                       com.sras.backend.entity.enums.RescueStatus.ASSIGNED,
                       com.sras.backend.entity.enums.RescueStatus.EN_ROUTE,
                       com.sras.backend.entity.enums.RescueStatus.ARRIVED,
                       com.sras.backend.entity.enums.RescueStatus.DIAGNOSED,
                       com.sras.backend.entity.enums.RescueStatus.REPAIRING_ONSITE,
                       com.sras.backend.entity.enums.RescueStatus.TOWING
                   )
                   OR (
                       r.status IN (
                           com.sras.backend.entity.enums.RescueStatus.COMPLETED,
                           com.sras.backend.entity.enums.RescueStatus.AWAITING_PAYMENT
                       )
                       AND UPPER(COALESCE(r.quoteType, '')) <> 'TOW'
                       AND (r.towingFee IS NULL OR r.towingFee <= 0)
                   )
              )
            """)
    boolean existsFieldBusyOrderForStaff(
            @Param("staff") GarageStaff staff,
            @Param("excludeRequestId") Long excludeRequestId);

    /**
     * Kiểm tra danh sách bản ghi nhân viên (của cùng 1 user) có đơn cứu hộ hiện trường nào đang chạy không.
     */
    @Query("""
            SELECT (COUNT(r) > 0) FROM RescueRequest r
            WHERE r.staff IN :staffs
              AND r.isDeleted = false
              AND (
                   r.status IN (
                       com.sras.backend.entity.enums.RescueStatus.ASSIGNED,
                       com.sras.backend.entity.enums.RescueStatus.EN_ROUTE,
                       com.sras.backend.entity.enums.RescueStatus.ARRIVED,
                       com.sras.backend.entity.enums.RescueStatus.DIAGNOSED,
                       com.sras.backend.entity.enums.RescueStatus.REPAIRING_ONSITE,
                       com.sras.backend.entity.enums.RescueStatus.TOWING
                   )
                   OR (
                       r.status IN (
                           com.sras.backend.entity.enums.RescueStatus.COMPLETED,
                           com.sras.backend.entity.enums.RescueStatus.AWAITING_PAYMENT
                       )
                       AND UPPER(COALESCE(r.quoteType, '')) <> 'TOW'
                       AND (r.towingFee IS NULL OR r.towingFee <= 0)
                   )
              )
            """)
    boolean existsFieldBusyOrderForStaffs(@Param("staffs") Collection<GarageStaff> staffs);

    /**
     * Kiểm tra xe cứu hộ có đang bận cuốc cứu hộ ngoài hiện trường nào khác hay không.
     */
    @Query("""
            SELECT (COUNT(r) > 0) FROM RescueRequest r
            WHERE r.rescueVehicle = :vehicle
              AND r.isDeleted = false
              AND (:excludeRequestId IS NULL OR r.id <> :excludeRequestId)
              AND (
                   r.status IN (
                       com.sras.backend.entity.enums.RescueStatus.ASSIGNED,
                       com.sras.backend.entity.enums.RescueStatus.EN_ROUTE,
                       com.sras.backend.entity.enums.RescueStatus.ARRIVED,
                       com.sras.backend.entity.enums.RescueStatus.DIAGNOSED,
                       com.sras.backend.entity.enums.RescueStatus.REPAIRING_ONSITE,
                       com.sras.backend.entity.enums.RescueStatus.TOWING
                   )
                   OR (
                       r.status IN (
                           com.sras.backend.entity.enums.RescueStatus.COMPLETED,
                           com.sras.backend.entity.enums.RescueStatus.AWAITING_PAYMENT
                       )
                       AND UPPER(COALESCE(r.quoteType, '')) <> 'TOW'
                       AND (r.towingFee IS NULL OR r.towingFee <= 0)
                   )
              )
            """)
    boolean existsFieldBusyOrderForVehicle(
            @Param("vehicle") RescueVehicle vehicle,
            @Param("excludeRequestId") Long excludeRequestId);

    /**
     * Danh sách các đơn đã kéo về xưởng đang sửa hoặc chờ khách thanh toán tại xưởng (không khoá Home của thợ).
     */
    @Query("""
            SELECT DISTINCT r FROM RescueRequest r
            LEFT JOIN FETCH r.customer
            LEFT JOIN FETCH r.customerVehicle
            LEFT JOIN FETCH r.garage g
            LEFT JOIN FETCH g.owner
            LEFT JOIN FETCH r.staff s
            LEFT JOIN FETCH s.user
            LEFT JOIN FETCH r.rescueVehicle
            WHERE r.staff IN :staffs
              AND r.isDeleted = false
              AND (
                   r.status = com.sras.backend.entity.enums.RescueStatus.TOW_TO_GARAGE
                   OR (
                       r.status IN (
                           com.sras.backend.entity.enums.RescueStatus.COMPLETED,
                           com.sras.backend.entity.enums.RescueStatus.AWAITING_PAYMENT
                       )
                       AND (UPPER(COALESCE(r.quoteType, '')) = 'TOW' OR (r.towingFee IS NOT NULL AND r.towingFee > 0))
                   )
              )
            ORDER BY r.createdAt DESC
            """)
    List<RescueRequest> findStaffWorkshopOrdersEager(@Param("staffs") Collection<GarageStaff> staffs);

    boolean existsByCode(String code);

    @Query("""
            SELECT DISTINCT r FROM RescueRequest r
            LEFT JOIN FETCH r.customer
            LEFT JOIN FETCH r.customerVehicle
            LEFT JOIN FETCH r.garage g
            LEFT JOIN FETCH g.owner
            LEFT JOIN FETCH r.staff s
            LEFT JOIN FETCH s.user
            LEFT JOIN FETCH r.rescueVehicle
            WHERE r.isDeleted = false
              AND r.status IN :statuses
            ORDER BY r.createdAt DESC
            """)
    List<RescueRequest> findAllActiveForLiveMapEager(@Param("statuses") List<RescueStatus> statuses);

    @Query("""
            SELECT DISTINCT r FROM RescueRequest r
            LEFT JOIN FETCH r.customer
            LEFT JOIN FETCH r.garage
            LEFT JOIN FETCH r.staff s
            LEFT JOIN FETCH s.user
            LEFT JOIN FETCH r.rescueVehicle
            WHERE r.isDeleted = false
            ORDER BY r.createdAt DESC
            """)
    List<RescueRequest> findAllForAdminFinanceEager();

    /**
     * Lịch sử đơn của nhân viên (PAID / COMPLETED / RATED / CANCELLED).
     * JOIN FETCH để tránh LazyInitializationException khi đọc các quan hệ ngoài transaction.
     */
    @Query("""
            SELECT DISTINCT r FROM RescueRequest r
            LEFT JOIN FETCH r.customer
            LEFT JOIN FETCH r.customerVehicle
            LEFT JOIN FETCH r.garage g
            LEFT JOIN FETCH g.owner
            LEFT JOIN FETCH r.staff s
            LEFT JOIN FETCH s.user
            LEFT JOIN FETCH r.rescueVehicle
            WHERE r.staff IN :staffs
              AND r.isDeleted = false
              AND r.status IN :statuses
            ORDER BY r.createdAt DESC
            """)
    List<RescueRequest> findStaffHistoryEager(
            @Param("staffs") Collection<GarageStaff> staffs,
            @Param("statuses") List<RescueStatus> statuses);


    /**
     * Lịch sử đơn của gara (PAID / COMPLETED / RATED / CANCELLED / DECLINED).
     */
    @Query("""
            SELECT DISTINCT r FROM RescueRequest r
            LEFT JOIN FETCH r.customer
            LEFT JOIN FETCH r.customerVehicle
            LEFT JOIN FETCH r.garage
            LEFT JOIN FETCH r.staff s
            LEFT JOIN FETCH s.user
            LEFT JOIN FETCH r.rescueVehicle
            WHERE r.garage = :garage
              AND r.isDeleted = false
              AND r.status IN :statuses
            ORDER BY r.createdAt DESC
            """)
    List<RescueRequest> findGarageHistoryEager(
            @Param("garage") Garage garage,
            @Param("statuses") List<RescueStatus> statuses);

    @Query("""
            SELECT COUNT(r) FROM RescueRequest r
            WHERE r.staff = :staff
              AND r.isDeleted = false
              AND r.status IN (
                    com.sras.backend.entity.enums.RescueStatus.COMPLETED,
                    com.sras.backend.entity.enums.RescueStatus.AWAITING_PAYMENT,
                    com.sras.backend.entity.enums.RescueStatus.PAID,
                    com.sras.backend.entity.enums.RescueStatus.RATED
              )
              AND r.createdAt >= :startOfDay
            """)
    long countTodayCompletedJobs(
            @Param("staff") GarageStaff staff,
            @Param("startOfDay") java.time.OffsetDateTime startOfDay);

    @Query("""
            SELECT COUNT(r) FROM RescueRequest r
            WHERE r.staff = :staff
              AND r.isDeleted = false
              AND r.status IN (
                    com.sras.backend.entity.enums.RescueStatus.ASSIGNED,
                    com.sras.backend.entity.enums.RescueStatus.EN_ROUTE,
                    com.sras.backend.entity.enums.RescueStatus.ARRIVED,
                    com.sras.backend.entity.enums.RescueStatus.DIAGNOSED,
                    com.sras.backend.entity.enums.RescueStatus.REPAIRING_ONSITE,
                    com.sras.backend.entity.enums.RescueStatus.TOWING
              )
            """)
    long countActiveJobs(@Param("staff") GarageStaff staff);

    @Query("""
            SELECT COALESCE(SUM(COALESCE(r.totalAmount, r.rescueFee, 0)), 0) FROM RescueRequest r
            WHERE r.staff = :staff
              AND r.isDeleted = false
              AND r.paymentMethod = com.sras.backend.entity.enums.RequestPaymentMethod.CASH
              AND r.status IN (
                    com.sras.backend.entity.enums.RescueStatus.PAID,
                    com.sras.backend.entity.enums.RescueStatus.RATED
              )
              AND (r.cashSettled IS NULL OR r.cashSettled = false)
            """)
    long sumUnsettledCashByStaff(@Param("staff") GarageStaff staff);

    @Query("""
            SELECT COUNT(r) FROM RescueRequest r
            WHERE r.staff = :staff
              AND r.isDeleted = false
              AND r.paymentMethod = com.sras.backend.entity.enums.RequestPaymentMethod.CASH
              AND r.status IN (
                    com.sras.backend.entity.enums.RescueStatus.PAID,
                    com.sras.backend.entity.enums.RescueStatus.RATED
              )
              AND (r.cashSettled IS NULL OR r.cashSettled = false)
            """)
    int countUnsettledCashOrdersByStaff(@Param("staff") GarageStaff staff);

    @Query("""
            SELECT r FROM RescueRequest r
            WHERE r.staff = :staff
              AND r.isDeleted = false
              AND r.paymentMethod = com.sras.backend.entity.enums.RequestPaymentMethod.CASH
              AND r.status IN (
                    com.sras.backend.entity.enums.RescueStatus.PAID,
                    com.sras.backend.entity.enums.RescueStatus.RATED
              )
              AND (r.cashSettled IS NULL OR r.cashSettled = false)
            ORDER BY r.createdAt DESC
            """)
    List<RescueRequest> findUnsettledCashOrdersByStaff(@Param("staff") GarageStaff staff);

    @Modifying
    @Query("""
            UPDATE RescueRequest r
            SET r.cashSettled = true, r.cashSettledAt = :now
            WHERE r.staff = :staff
              AND r.isDeleted = false
              AND r.paymentMethod = com.sras.backend.entity.enums.RequestPaymentMethod.CASH
              AND r.status IN (
                    com.sras.backend.entity.enums.RescueStatus.PAID,
                    com.sras.backend.entity.enums.RescueStatus.RATED
              )
              AND (r.cashSettled IS NULL OR r.cashSettled = false)
            """)
    int settleAllCashOrdersForStaff(
            @Param("staff") GarageStaff staff,
            @Param("now") java.time.OffsetDateTime now);

    @Modifying
    @Query("""
            UPDATE RescueRequest r
            SET r.cashSettled = true, r.cashSettledAt = :now
            WHERE r.id IN :orderIds
              AND r.staff = :staff
              AND r.isDeleted = false
              AND r.paymentMethod = com.sras.backend.entity.enums.RequestPaymentMethod.CASH
              AND r.status IN (
                    com.sras.backend.entity.enums.RescueStatus.PAID,
                    com.sras.backend.entity.enums.RescueStatus.RATED
              )
              AND (r.cashSettled IS NULL OR r.cashSettled = false)
            """)
    int settleSpecificCashOrdersForStaff(
            @Param("staff") GarageStaff staff,
            @Param("orderIds") List<Long> orderIds,
            @Param("now") java.time.OffsetDateTime now);

    @Query("""
            SELECT COALESCE(SUM(COALESCE(r.totalAmount, r.rescueFee, 0)), 0) FROM RescueRequest r
            WHERE r.id IN :orderIds
              AND r.staff = :staff
              AND r.isDeleted = false
              AND r.paymentMethod = com.sras.backend.entity.enums.RequestPaymentMethod.CASH
              AND r.status IN (
                    com.sras.backend.entity.enums.RescueStatus.PAID,
                    com.sras.backend.entity.enums.RescueStatus.RATED
              )
              AND (r.cashSettled IS NULL OR r.cashSettled = false)
            """)
    long sumUnsettledCashByStaffAndOrders(
            @Param("staff") GarageStaff staff,
            @Param("orderIds") List<Long> orderIds);

    @Modifying(clearAutomatically = true)
    @Query("""
            UPDATE RescueRequest r
            SET r.rescuerLat = :lat,
                r.rescuerLng = :lng,
                r.rescuerLocationAt = :at
            WHERE r.id = :id
            """)
    int updateRescuerLocationQuick(
            @Param("id") Long id,
            @Param("lat") Double lat,
            @Param("lng") Double lng,
            @Param("at") OffsetDateTime at);

    @Query("""
            SELECT r.garage.id, COUNT(r) FROM RescueRequest r
            WHERE r.garage.id IN :garageIds
              AND r.isDeleted = false
              AND r.status NOT IN (
                    com.sras.backend.entity.enums.RescueStatus.CANCELLED,
                    com.sras.backend.entity.enums.RescueStatus.DECLINED,
                    com.sras.backend.entity.enums.RescueStatus.NO_GARAGE_FOUND
              )
              AND r.createdAt >= :startOfDay
            GROUP BY r.garage.id
            """)
    List<Object[]> countOrdersTodayBatch(
            @Param("garageIds") java.util.Collection<Long> garageIds,
            @Param("startOfDay") OffsetDateTime startOfDay);

    // ==========================================
    // CÁC TRUY VẤN ANALYTICS (TRỤC 1: SLA & VẬN HÀNH)
    // ==========================================

    @Query(value = """
            SELECT 
                COUNT(r.id) AS total,
                COALESCE(SUM(CASE WHEN r.status IN ('COMPLETED', 'AWAITING_PAYMENT', 'PAID', 'RATED') THEN 1 ELSE 0 END), 0) AS completed,
                COALESCE(SUM(CASE WHEN r.status IN ('SEARCHING', 'PENDING_GARAGE', 'ACCEPTED', 'ASSIGNED', 'EN_ROUTE', 'ARRIVED', 'DIAGNOSED', 'REPAIRING_ONSITE', 'TOWING', 'TOW_TO_GARAGE') THEN 1 ELSE 0 END), 0) AS active,
                COALESCE(SUM(CASE WHEN r.status IN ('CANCELLED', 'DECLINED', 'NO_GARAGE_FOUND') THEN 1 ELSE 0 END), 0) AS cancelled
            FROM rescue_requests r
            WHERE r.is_deleted = false
              AND r.created_at >= :from AND r.created_at <= :to
            """, nativeQuery = true)
    List<Object[]> getOperationsCountSummary(
            @Param("from") OffsetDateTime from,
            @Param("to") OffsetDateTime to);

    @Query(value = """
            SELECT 
                COALESCE(AVG(CASE 
                    WHEN r.arrived_at IS NOT NULL AND r.en_route_at IS NOT NULL AND r.arrived_at >= r.en_route_at 
                    THEN EXTRACT(EPOCH FROM (r.arrived_at - r.en_route_at)) / 60.0 
                    ELSE NULL END), 0.0) AS avg_arrival_minutes,
                COALESCE(AVG(CASE 
                    WHEN r.completed_at IS NOT NULL AND r.arrived_at IS NOT NULL AND r.completed_at >= r.arrived_at 
                    THEN EXTRACT(EPOCH FROM (r.completed_at - r.arrived_at)) / 60.0 
                    ELSE NULL END), 0.0) AS avg_handling_minutes,
                COALESCE(AVG(CASE 
                    WHEN r.dispatch_distance_km IS NOT NULL 
                    THEN CAST(r.dispatch_distance_km AS DOUBLE PRECISION) 
                    ELSE NULL END), 0.0) AS avg_dispatch_distance_km
            FROM rescue_requests r
            WHERE r.is_deleted = false
              AND r.created_at >= :from AND r.created_at <= :to
            """, nativeQuery = true)
    List<Object[]> getOperationsSlaAverages(
            @Param("from") OffsetDateTime from,
            @Param("to") OffsetDateTime to);

    @Query(value = """
            SELECT 
                COUNT(r.id) AS step_created,
                COALESCE(SUM(CASE WHEN r.status NOT IN ('DRAFT', 'SEARCHING', 'NO_GARAGE_FOUND') THEN 1 ELSE 0 END), 0) AS step_accepted,
                COALESCE(SUM(CASE WHEN r.en_route_at IS NOT NULL OR r.status IN ('EN_ROUTE', 'ARRIVED', 'DIAGNOSED', 'REPAIRING_ONSITE', 'TOWING', 'TOW_TO_GARAGE', 'COMPLETED', 'AWAITING_PAYMENT', 'PAID', 'RATED') THEN 1 ELSE 0 END), 0) AS step_en_route,
                COALESCE(SUM(CASE WHEN r.arrived_at IS NOT NULL OR r.status IN ('ARRIVED', 'DIAGNOSED', 'REPAIRING_ONSITE', 'TOWING', 'TOW_TO_GARAGE', 'COMPLETED', 'AWAITING_PAYMENT', 'PAID', 'RATED') THEN 1 ELSE 0 END), 0) AS step_arrived,
                COALESCE(SUM(CASE WHEN r.status IN ('COMPLETED', 'AWAITING_PAYMENT', 'PAID', 'RATED') THEN 1 ELSE 0 END), 0) AS step_completed
            FROM rescue_requests r
            WHERE r.is_deleted = false
              AND r.created_at >= :from AND r.created_at <= :to
            """, nativeQuery = true)
    List<Object[]> getOperationsFunnel(
            @Param("from") OffsetDateTime from,
            @Param("to") OffsetDateTime to);

    @Query(value = """
            SELECT
                CASE
                    WHEN r.status = 'DECLINED' OR (r.status = 'CANCELLED' AND r.cancelled_by = 'GARAGE') THEN 'GARAGE'
                    WHEN r.status = 'CANCELLED' AND r.cancelled_by = 'CUSTOMER' THEN 'CUSTOMER'
                    ELSE 'SYSTEM'
                END AS cancelled_by,
                COUNT(r.id) AS count
            FROM rescue_requests r
            WHERE r.is_deleted = false
              AND r.status IN ('CANCELLED', 'DECLINED', 'NO_GARAGE_FOUND')
              AND r.created_at >= :from AND r.created_at <= :to
            GROUP BY 1
            """, nativeQuery = true)
    List<Object[]> getCancellationByRole(
            @Param("from") OffsetDateTime from,
            @Param("to") OffsetDateTime to);

    @Query(value = """
            SELECT 
                CASE
                    WHEN r.status = 'DECLINED' THEN 'Gara không phản hồi / từ chối'
                    WHEN r.status = 'NO_GARAGE_FOUND' THEN 'Không tìm được gara phù hợp'
                    ELSE COALESCE(NULLIF(TRIM(r.cancel_reason), ''), 'Không nêu lý do')
                END AS reason,
                COUNT(r.id) AS count
            FROM rescue_requests r
            WHERE r.is_deleted = false
              AND r.status IN ('CANCELLED', 'DECLINED', 'NO_GARAGE_FOUND')
              AND r.created_at >= :from AND r.created_at <= :to
            GROUP BY 1
            ORDER BY count DESC
            LIMIT 5
            """, nativeQuery = true)
    List<Object[]> getTopCancellationReasons(
            @Param("from") OffsetDateTime from,
            @Param("to") OffsetDateTime to);

    @Query(value = """
            SELECT 
                TO_CHAR(r.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD') AS day,
                COUNT(r.id) AS total,
                COALESCE(SUM(CASE WHEN r.status IN ('COMPLETED', 'AWAITING_PAYMENT', 'PAID', 'RATED') THEN 1 ELSE 0 END), 0) AS completed,
                COALESCE(SUM(CASE WHEN r.status IN ('CANCELLED', 'DECLINED', 'NO_GARAGE_FOUND') THEN 1 ELSE 0 END), 0) AS cancelled
            FROM rescue_requests r
            WHERE r.is_deleted = false
              AND r.created_at >= :from AND r.created_at <= :to
            GROUP BY day
            ORDER BY day ASC
            """, nativeQuery = true)
    List<Object[]> getDailyOperationsTrends(
            @Param("from") OffsetDateTime from,
            @Param("to") OffsetDateTime to);

    // ==========================================
    // CÁC TRUY VẤN ANALYTICS (TRỤC 2: TÀI CHÍNH & DOANH THU)
    // ==========================================

    @Query(value = """
            SELECT 
                COALESCE(SUM(COALESCE(r.total_amount, r.rescue_fee, 0)), 0) AS total_gmv,
                COALESCE(SUM(COALESCE(r.commission_amount, 0)), 0) AS total_commission,
                COUNT(r.id) AS completed_count
            FROM rescue_requests r
            WHERE r.is_deleted = false
              AND r.status IN ('COMPLETED', 'AWAITING_PAYMENT', 'PAID', 'RATED')
              AND r.created_at >= :from AND r.created_at <= :to
            """, nativeQuery = true)
    List<Object[]> getFinancialSummary(
            @Param("from") OffsetDateTime from,
            @Param("to") OffsetDateTime to);

    @Query(value = """
            SELECT 
                COALESCE(SUM(COALESCE(r.rescue_fee, 0)), 0) AS rescue_fee,
                COALESCE(SUM(COALESCE(r.towing_fee, 0)), 0) AS towing_fee,
                COALESCE(SUM(COALESCE(r.service_fee, 0)), 0) AS service_fee
            FROM rescue_requests r
            WHERE r.is_deleted = false
              AND r.status IN ('COMPLETED', 'AWAITING_PAYMENT', 'PAID', 'RATED')
              AND r.created_at >= :from AND r.created_at <= :to
            """, nativeQuery = true)
    List<Object[]> getFinancialFeeBreakdown(
            @Param("from") OffsetDateTime from,
            @Param("to") OffsetDateTime to);

    @Query(value = """
            SELECT 
                COALESCE(r.payment_method, 'CASH') AS method,
                COUNT(r.id) AS count,
                COALESCE(SUM(COALESCE(r.total_amount, r.rescue_fee, 0)), 0) AS amount
            FROM rescue_requests r
            WHERE r.is_deleted = false
              AND r.status IN ('COMPLETED', 'AWAITING_PAYMENT', 'PAID', 'RATED')
              AND r.created_at >= :from AND r.created_at <= :to
            GROUP BY r.payment_method
            """, nativeQuery = true)
    List<Object[]> getFinancialPaymentMethodBreakdown(
            @Param("from") OffsetDateTime from,
            @Param("to") OffsetDateTime to);

    @Query(value = """
            SELECT 
                TO_CHAR(r.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD') AS day,
                COALESCE(SUM(COALESCE(r.total_amount, r.rescue_fee, 0)), 0) AS gmv,
                COALESCE(SUM(COALESCE(r.commission_amount, 0)), 0) AS commission,
                COUNT(r.id) AS order_count
            FROM rescue_requests r
            WHERE r.is_deleted = false
              AND r.status IN ('COMPLETED', 'AWAITING_PAYMENT', 'PAID', 'RATED')
              AND r.created_at >= :from AND r.created_at <= :to
            GROUP BY day
            ORDER BY day ASC
            """, nativeQuery = true)
    List<Object[]> getDailyFinancialTrends(
            @Param("from") OffsetDateTime from,
            @Param("to") OffsetDateTime to);

    // ==========================================
    // CÁC TRUY VẤN ANALYTICS (TRỤC 3: SỰ CỐ & ĐỊA BÀN)
    // ==========================================

    @Query(value = """
            SELECT 
                COALESCE(r.vehicle_type, 'CAR') AS v_type,
                COUNT(r.id) AS count
            FROM rescue_requests r
            WHERE r.is_deleted = false
              AND r.created_at >= :from AND r.created_at <= :to
            GROUP BY r.vehicle_type
            """, nativeQuery = true)
    List<Object[]> getVehicleBreakdown(
            @Param("from") OffsetDateTime from,
            @Param("to") OffsetDateTime to);

    @Query(value = """
            SELECT 
                COALESCE(r.quote_type, 'ONSITE') AS q_type,
                COUNT(r.id) AS count
            FROM rescue_requests r
            WHERE r.is_deleted = false
              AND r.created_at >= :from AND r.created_at <= :to
            GROUP BY r.quote_type
            """, nativeQuery = true)
    List<Object[]> getResolutionBreakdown(
            @Param("from") OffsetDateTime from,
            @Param("to") OffsetDateTime to);

    @Query(value = """
            SELECT 
                CAST(EXTRACT(HOUR FROM (r.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')) AS INTEGER) AS hr,
                COUNT(r.id) AS count
            FROM rescue_requests r
            WHERE r.is_deleted = false
              AND r.created_at >= :from AND r.created_at <= :to
            GROUP BY hr
            ORDER BY hr ASC
            """, nativeQuery = true)
    List<Object[]> getHourlyDistribution(
            @Param("from") OffsetDateTime from,
            @Param("to") OffsetDateTime to);

    @Query(value = """
            SELECT 
                COALESCE(NULLIF(TRIM(r.issue_type), ''), 'OTHER') AS issue,
                COUNT(r.id) AS count
            FROM rescue_requests r
            WHERE r.is_deleted = false
              AND r.created_at >= :from AND r.created_at <= :to
            GROUP BY 1
            ORDER BY count DESC
            LIMIT 8
            """, nativeQuery = true)
    List<Object[]> getTopIssueTypes(
            @Param("from") OffsetDateTime from,
            @Param("to") OffsetDateTime to);

    @Query(value = """
            SELECT 
                COALESCE(NULLIF(TRIM(r.pickup_address), ''), 'Khu vực không xác định') AS addr,
                COUNT(r.id) AS count
            FROM rescue_requests r
            WHERE r.is_deleted = false
              AND r.created_at >= :from AND r.created_at <= :to
            GROUP BY 1
            ORDER BY count DESC
            LIMIT 6
            """, nativeQuery = true)
    List<Object[]> getTopIncidentHotspots(
            @Param("from") OffsetDateTime from,
            @Param("to") OffsetDateTime to);

    /**
     * Lấy danh sách tọa độ các điểm sự cố hiển thị bản đồ trực quan trên Trục 3.
     */
    @Query(value = """
            SELECT
                r.id,
                r.code,
                r.pickup_lat,
                r.pickup_lng,
                COALESCE(r.pickup_address, 'Chưa xác định'),
                COALESCE(r.issue_type, 'OTHER'),
                COALESCE(r.vehicle_type, 'CAR'),
                COALESCE(r.quote_type, 'ONSITE'),
                r.status,
                TO_CHAR(r.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'HH24:MI DD/MM/YYYY'),
                r.rescuer_lat,
                r.rescuer_lng,
                CASE WHEN r.rescuer_location_at IS NOT NULL
                     THEN GREATEST(0, CAST(EXTRACT(EPOCH FROM (NOW() - r.rescuer_location_at)) AS BIGINT))
                     ELSE NULL END AS rescuer_age_sec,
                r.garage_id,
                g.name AS garage_name,
                g.lat AS garage_lat,
                g.lng AS garage_lng,
                r.staff_id,
                u.full_name AS staff_name,
                u.phone AS staff_phone,
                rv.license_plate AS vehicle_plate
            FROM rescue_requests r
            LEFT JOIN garages g ON r.garage_id = g.id
            LEFT JOIN garage_staff gs ON r.staff_id = gs.id
            LEFT JOIN users u ON gs.user_id = u.id
            LEFT JOIN rescue_vehicles rv ON r.rescue_vehicle_id = rv.id
            WHERE r.is_deleted = false
              AND r.pickup_lat IS NOT NULL
              AND r.pickup_lng IS NOT NULL
              AND r.created_at >= :from AND r.created_at <= :to
            ORDER BY r.created_at DESC
            LIMIT 150
            """, nativeQuery = true)
    List<Object[]> getIncidentMapPoints(
            @Param("from") OffsetDateTime from,
            @Param("to") OffsetDateTime to);

    /**
     * Lấy danh sách sự cố trong kỳ để chuẩn hóa tên tuyến đường và phân tích mật độ tuyến đường nóng.
     */
    @Query(value = """
            SELECT 
                r.id,
                COALESCE(NULLIF(TRIM(r.pickup_address), ''), 'Khu vực chưa xác định') AS pickup_address,
                COALESCE(r.vehicle_type, 'MOTORBIKE') AS vehicle_type,
                COALESCE(r.issue_type, 'OTHER') AS issue_type,
                r.garage_id,
                r.pickup_lat,
                r.pickup_lng
            FROM rescue_requests r
            WHERE r.is_deleted = false
              AND r.created_at >= :from AND r.created_at <= :to
            ORDER BY r.created_at DESC
            """, nativeQuery = true)
    List<Object[]> findIncidentRoutesRaw(
            @Param("from") OffsetDateTime from,
            @Param("to") OffsetDateTime to);

    /**
     * Bảng xếp hạng Gara trong kỳ (total assigned, completed, cancelled, gmv, commission, avg arrival minutes).
     */
    @Query(value = """
            SELECT 
                g.id AS garage_id,
                g.name AS garage_name,
                g.phone AS phone,
                g.address AS address,
                g.capability AS capability,
                COALESCE(g_rt.avg_rating, CASE WHEN g.rating_count > 0 THEN g.avg_rating ELSE 0.0 END) AS avg_rating,
                COALESCE(g_rt.rating_count, g.rating_count, 0) AS rating_count,
                g.is_online AS is_online,
                COUNT(r.id) AS total_assigned,
                COUNT(CASE WHEN r.status IN ('COMPLETED', 'AWAITING_PAYMENT', 'PAID', 'RATED') THEN 1 END) AS completed_jobs,
                COUNT(CASE WHEN r.status IN ('CANCELLED', 'DECLINED') THEN 1 END) AS cancelled_jobs,
                COALESCE(SUM(CASE WHEN r.status IN ('COMPLETED', 'AWAITING_PAYMENT', 'PAID', 'RATED') THEN COALESCE(r.total_amount, r.rescue_fee, 0) ELSE 0 END), 0) AS total_gmv,
                COALESCE(SUM(CASE WHEN r.status IN ('COMPLETED', 'AWAITING_PAYMENT', 'PAID', 'RATED') THEN COALESCE(r.commission_amount, 0) ELSE 0 END), 0) AS commission,
                COALESCE(AVG(CASE WHEN r.status IN ('COMPLETED', 'AWAITING_PAYMENT', 'PAID', 'RATED') AND r.arrived_at IS NOT NULL 
                                 THEN EXTRACT(EPOCH FROM (r.arrived_at - COALESCE(r.en_route_at, r.created_at))) / 60.0 END), 0) AS avg_arrival_minutes,
                COUNT(CASE WHEN r.status = 'DECLINED' OR (r.status = 'CANCELLED' AND r.cancelled_by = 'GARAGE') THEN 1 END) AS cancelled_by_garage,
                COUNT(CASE WHEN r.status = 'CANCELLED' AND r.cancelled_by = 'CUSTOMER' THEN 1 END) AS cancelled_by_customer
            FROM garages g
            LEFT JOIN (
                SELECT 
                    req.garage_id,
                    ROUND(CAST(AVG(rt.stars) AS numeric), 1) AS avg_rating,
                    COUNT(rt.id) AS rating_count
                FROM ratings rt
                JOIN rescue_requests req ON rt.request_id = req.id
                WHERE rt.direction = 'CUSTOMER_TO_GARAGE'
                  AND rt.is_deleted = false
                GROUP BY req.garage_id
            ) g_rt ON g_rt.garage_id = g.id
            LEFT JOIN rescue_requests r ON r.garage_id = g.id 
                 AND r.is_deleted = false 
                 AND r.created_at >= :from AND r.created_at <= :to
            WHERE g.is_deleted = false AND g.status = 'APPROVED'
            GROUP BY g.id, g.name, g.phone, g.address, g.capability, g.avg_rating, g.rating_count, g_rt.avg_rating, g_rt.rating_count, g.is_online
            ORDER BY completed_jobs DESC, total_gmv DESC
            LIMIT 50
            """, nativeQuery = true)
    List<Object[]> getGaragePerformanceLeaderboard(
            @Param("from") OffsetDateTime from,
            @Param("to") OffsetDateTime to);

    /**
     * Số khiếu nại phát sinh theo từng Gara trong kỳ.
     */
    @Query(value = """
            SELECT 
                r.garage_id,
                COUNT(c.id) AS complaint_count
            FROM complaints c
            JOIN rescue_requests r ON c.request_id = r.id
            WHERE c.is_deleted = false 
              AND r.is_deleted = false
              AND r.garage_id IS NOT NULL
              AND c.created_at >= :from AND c.created_at <= :to
            GROUP BY r.garage_id
            """, nativeQuery = true)
    List<Object[]> getGarageComplaintCounts(
            @Param("from") OffsetDateTime from,
            @Param("to") OffsetDateTime to);

    /**
     * Bảng xếp hạng Kỹ thuật viên (Thợ cứu hộ) trong kỳ.
     */
    @Query(value = """
            SELECT 
                s.id AS staff_id,
                COALESCE(u.full_name, 'Kỹ thuật viên') AS staff_name,
                COALESCE(u.phone, '') AS phone,
                g.name AS garage_name,
                COUNT(r.id) AS completed_jobs,
                COALESCE(ROUND(CAST(AVG(rt.staff_stars) AS numeric), 1), 0.0) AS avg_rating,
                COUNT(rt.id) AS rating_count
            FROM garage_staff s
            JOIN users u ON s.user_id = u.id
            JOIN garages g ON s.garage_id = g.id
            JOIN rescue_requests r ON r.staff_id = s.id 
                 AND r.is_deleted = false 
                 AND r.status IN ('COMPLETED', 'AWAITING_PAYMENT', 'PAID', 'RATED')
                 AND r.created_at >= :from AND r.created_at <= :to
            LEFT JOIN ratings rt ON rt.request_id = r.id AND rt.staff_stars IS NOT NULL AND rt.is_deleted = false
            WHERE s.is_deleted = false
            GROUP BY s.id, u.full_name, u.phone, g.name
            ORDER BY completed_jobs DESC, avg_rating DESC
            LIMIT 20
            """, nativeQuery = true)
    List<Object[]> getTechnicianLeaderboard(
            @Param("from") OffsetDateTime from,
            @Param("to") OffsetDateTime to);

    /**
     * Cơ cấu năng lực đối tác (Capability breakdown: CAR, MOTORBIKE, BOTH).
     */
    @Query(value = """
            SELECT 
                COALESCE(capability, 'BOTH') AS cap,
                COUNT(id) AS count
            FROM garages
            WHERE is_deleted = false AND status = 'APPROVED'
            GROUP BY capability
            """, nativeQuery = true)
    List<Object[]> getGarageCapabilityBreakdown();

    /**
     * Đếm tổng số ca cứu hộ thực tế đã hoàn thành của một garage (COMPLETED, AWAITING_PAYMENT, PAID, RATED).
     */
    @Query("""
            SELECT COUNT(r) FROM RescueRequest r
            WHERE r.garage.id = :garageId
              AND r.isDeleted = false
              AND r.status IN (
                    com.sras.backend.entity.enums.RescueStatus.COMPLETED,
                    com.sras.backend.entity.enums.RescueStatus.AWAITING_PAYMENT,
                    com.sras.backend.entity.enums.RescueStatus.PAID,
                    com.sras.backend.entity.enums.RescueStatus.RATED
              )
            """)
    long countCompletedByGarageId(@Param("garageId") Long garageId);

    /**
     * Đếm theo batch tổng số ca cứu hộ thực tế đã hoàn thành cho danh sách garage.
     */
    @Query("""
            SELECT r.garage.id, COUNT(r) FROM RescueRequest r
            WHERE r.garage.id IN :garageIds
              AND r.isDeleted = false
              AND r.status IN (
                    com.sras.backend.entity.enums.RescueStatus.COMPLETED,
                    com.sras.backend.entity.enums.RescueStatus.AWAITING_PAYMENT,
                    com.sras.backend.entity.enums.RescueStatus.PAID,
                    com.sras.backend.entity.enums.RescueStatus.RATED
              )
            GROUP BY r.garage.id
            """)
    List<Object[]> countCompletedBatch(@Param("garageIds") java.util.Collection<Long> garageIds);

    /**
     * Đếm số lần Gara đã được tự động bồi hoàn xăng xe trong tháng hiện tại (hạn mức tối đa 2 lần/tháng).
     */
    @Query("""
            SELECT COUNT(r) FROM RescueRequest r
            WHERE r.garage = :garage
              AND r.isDeleted = false
              AND r.gasCompensationStatus = 'AUTO_CREDITED'
              AND r.updatedAt >= :startOfMonth
            """)
    long countAutoCompensationsThisMonth(
            @Param("garage") Garage garage,
            @Param("startOfMonth") OffsetDateTime startOfMonth);

    /** Có điều kiện theo trạng thái để nhịp gửi chậm không ghi lại vị trí sau khi xe đã tới nơi. */
    @Modifying(clearAutomatically = true)
    @Query("""
            UPDATE RescueRequest r
            SET r.customerLat = :lat,
                r.customerLng = :lng,
                r.customerLocationAt = :at,
                r.meetLat = :meetLat,
                r.meetLng = :meetLng
            WHERE r.id = :id AND r.status IN :statuses
            """)
    int updateCustomerLocationQuick(
            @Param("id") Long id,
            @Param("lat") Double lat,
            @Param("lng") Double lng,
            @Param("at") OffsetDateTime at,
            @Param("meetLat") Double meetLat,
            @Param("meetLng") Double meetLng,
            @Param("statuses") List<RescueStatus> statuses);

    /** Trả 1 đúng một lần cho mỗi đơn, kể cả khi hai lần đẩy vị trí tới cùng lúc. */
    @Modifying(clearAutomatically = true)
    @Query("""
            UPDATE RescueRequest r
            SET r.customerShareNotified = true
            WHERE r.id = :id AND (r.customerShareNotified IS NULL OR r.customerShareNotified = false)
            """)
    int markCustomerShareNotified(@Param("id") Long id);

    /**
     * Truy xuất toàn bộ lịch sử đơn cứu hộ theo Tài khoản khách HOẶC theo Mã máy / IP (sắp xếp theo thứ tự thời gian tăng dần)
     * để kiểm tra chu trình: Boom 2 đơn (Admin duyệt) -> Bắt cọc 50k từ đơn thứ 3 -> Hoàn thành đơn 3 & đơn 4 -> Đơn 5 bỏ cọc.
     */
    @Query("""
            SELECT r FROM RescueRequest r
            WHERE r.isDeleted = false
              AND (r.customer.id = :customerId OR r.customerIpAddress = :deviceId)
            ORDER BY r.createdAt ASC, r.id ASC
            """)
    List<RescueRequest> findHistoryByAccountOrDevice(
            @Param("customerId") Long customerId,
            @Param("deviceId") String deviceId);

    /**
     * Đếm số đơn boom đã được Ban quản trị (Admin) phê duyệt (theo Tài khoản khách HOẶC theo Mã máy / IP).
     */
    @Query("""
            SELECT COUNT(DISTINCT r.id) FROM RescueRequest r
            WHERE r.isDeleted = false
              AND r.bomReportedAt IS NOT NULL
              AND r.gasCompensationStatus = 'APPROVED'
              AND (r.customer.id = :customerId OR r.customerIpAddress = :deviceId)
            """)
    long countApprovedBomOrders(
            @Param("customerId") Long customerId,
            @Param("deviceId") String deviceId);
}
