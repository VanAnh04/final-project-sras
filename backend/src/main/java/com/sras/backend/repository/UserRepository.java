package com.sras.backend.repository;

import com.sras.backend.entity.User;
import com.sras.backend.entity.enums.UserRole;
import com.sras.backend.entity.enums.UserStatus;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.JpaSpecificationExecutor;
import org.springframework.stereotype.Repository;

import java.util.Collection;
import java.util.List;
import java.util.Optional;

@Repository
public interface UserRepository extends JpaRepository<User, Long>, JpaSpecificationExecutor<User> {
    
    Optional<User> findByPhone(String phone);
    
    Optional<User> findByEmail(String email);

    default Optional<User> findByIdentifier(String identifier) {
        if (identifier == null || identifier.isBlank()) {
            return Optional.empty();
        }
        String trimmed = identifier.trim();
        if (trimmed.contains("@")) {
            return findByEmail(trimmed.toLowerCase());
        }
        return findFirstByPhoneIn(com.sras.backend.util.PhoneUtils.phoneVariants(trimmed))
                .or(() -> findByPhone(trimmed))
                .or(() -> findByEmail(trimmed.toLowerCase()));
    }
    
    boolean existsByPhone(String phone);

    boolean existsByPhoneIn(Collection<String> phones);

    Optional<User> findFirstByPhoneIn(Collection<String> phones);

    boolean existsByEmail(String email);

    List<User> findByStatus(UserStatus status);

    List<User> findByRole(UserRole role);

    List<User> findByStatusAndRole(UserStatus status, UserRole role);

    Page<User> findByStatus(UserStatus status, Pageable pageable);

    Page<User> findByRole(UserRole role, Pageable pageable);
}
