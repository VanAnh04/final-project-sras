package com.sras.backend.repository;

import com.sras.backend.entity.Garage;
import com.sras.backend.entity.GarageDocument;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.List;

@Repository
public interface GarageDocumentRepository extends JpaRepository<GarageDocument, Long> {
    List<GarageDocument> findByGarage(Garage garage);
    List<GarageDocument> findByGarageId(Long garageId);
    List<GarageDocument> findByGarageIdIn(java.util.Collection<Long> garageIds);

    @Query("SELECT d.garage.id, d.fileUrl FROM GarageDocument d " +
           "WHERE d.garage.id IN :garageIds " +
           "  AND d.docType = com.sras.backend.entity.enums.GarageDocType.GARAGE_PHOTO " +
           "  AND d.isDeleted = false " +
           "ORDER BY d.id ASC")
    List<Object[]> findGaragePhotoUrlsByGarageIds(@Param("garageIds") java.util.Collection<Long> garageIds);
}
