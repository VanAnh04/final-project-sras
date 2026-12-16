package com.sras.backend.repository;

import com.sras.backend.entity.Service;
import com.sras.backend.entity.ServiceCategory;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.Collection;
import java.util.List;
import java.util.Optional;

@Repository
public interface ServiceRepository extends JpaRepository<Service, Long> {
    Optional<Service> findByCode(String code);
    boolean existsByCode(String code);
    boolean existsByNameIgnoreCase(String name);
    boolean existsByNameIgnoreCaseAndIdNot(String name, Long id);
    boolean existsByCodeIgnoreCaseAndIdNot(String code, Long id);
    List<Service> findByCategory(ServiceCategory category);
    List<Service> findByCategoryId(Long categoryId);

    @Query("SELECT s FROM Service s JOIN FETCH s.category c WHERE s.isActive = true AND c.id IN :categoryIds")
    List<Service> findActiveByCategoryIdsWithCategory(@Param("categoryIds") Collection<Long> categoryIds);
}
