package com.sras.backend.repository;

import com.sras.backend.entity.Garage;
import com.sras.backend.entity.GarageServicePrice;
import com.sras.backend.entity.Service;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.Collection;
import java.util.List;
import java.util.Optional;

@Repository
public interface GarageServicePriceRepository extends JpaRepository<GarageServicePrice, Long> {
    List<GarageServicePrice> findByGarage(Garage garage);
    List<GarageServicePrice> findByGarageId(Long garageId);
    Optional<GarageServicePrice> findByGarageAndService(Garage garage, Service service);
    Optional<GarageServicePrice> findByGarageIdAndServiceId(Long garageId, Long serviceId);

    @Query("SELECT gsp FROM GarageServicePrice gsp JOIN FETCH gsp.garage g JOIN FETCH gsp.service s")
    List<GarageServicePrice> findAllWithGarageAndService();

    @Query("SELECT gsp FROM GarageServicePrice gsp JOIN FETCH gsp.service s JOIN FETCH s.category c "
            + "WHERE gsp.garage.id IN :garageIds AND gsp.isActive = true AND c.id IN :categoryIds")
    List<GarageServicePrice> findActiveByGarageIdsAndCategoryIds(@Param("garageIds") Collection<Long> garageIds,
                                                                 @Param("categoryIds") Collection<Long> categoryIds);
}
