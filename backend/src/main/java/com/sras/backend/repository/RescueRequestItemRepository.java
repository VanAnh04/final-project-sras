package com.sras.backend.repository;

import com.sras.backend.entity.RescueRequest;
import com.sras.backend.entity.RescueRequestItem;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.OffsetDateTime;
import java.util.Collection;
import java.util.List;

@Repository
public interface RescueRequestItemRepository extends JpaRepository<RescueRequestItem, Long> {

    List<RescueRequestItem> findByRequestOrderByIdAsc(RescueRequest request);
    List<RescueRequestItem> findByRequestInOrderByIdAsc(List<RescueRequest> requests);

    @Query("SELECT i FROM RescueRequestItem i WHERE i.request.id IN :requestIds ORDER BY i.id ASC")
    List<RescueRequestItem> findByRequestIdIn(@Param("requestIds") Collection<Long> requestIds);

    @Query("SELECT i FROM RescueRequestItem i " +
           "JOIN FETCH i.request r " +
           "LEFT JOIN FETCH i.service s " +
           "LEFT JOIN FETCH i.inventoryItem gi " +
           "WHERE r.garage.id = :garageId AND r.isDeleted = false " +
           "ORDER BY i.id ASC")
    List<RescueRequestItem> findAllByGarageIdWithDetails(@Param("garageId") Long garageId);

    /**
     * Lấy toàn bộ các hạng mục dịch vụ/phụ tùng đã được khách duyệt trong khoảng thời gian (phục vụ Báo cáo Trục 3).
     */
    @Query("SELECT i FROM RescueRequestItem i " +
           "JOIN FETCH i.request r " +
           "LEFT JOIN FETCH r.garage g " +
           "LEFT JOIN FETCH i.service s " +
           "LEFT JOIN FETCH s.category c " +
           "LEFT JOIN FETCH i.inventoryItem gi " +
           "WHERE r.isDeleted = false " +
           "  AND r.createdAt >= :from AND r.createdAt <= :to " +
           "  AND i.status = com.sras.backend.entity.enums.ItemStatus.APPROVED " +
           "  AND r.status NOT IN (" +
           "      com.sras.backend.entity.enums.RescueStatus.CANCELLED, " +
           "      com.sras.backend.entity.enums.RescueStatus.NO_GARAGE_FOUND, " +
           "      com.sras.backend.entity.enums.RescueStatus.DECLINED" +
           "  )")
    List<RescueRequestItem> findApprovedItemsInDateRange(
            @Param("from") OffsetDateTime from,
            @Param("to") OffsetDateTime to);

    void deleteByRequest(RescueRequest request);
}
