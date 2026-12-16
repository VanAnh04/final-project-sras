package com.sras.backend.dto.request;

import jakarta.validation.constraints.NotNull;
import lombok.Getter;
import lombok.Setter;

import java.time.OffsetDateTime;

@Getter
@Setter
public class UpdateEstimatedCompletionRequest {

    @NotNull(message = "Thời gian dự kiến không được để trống")
    private OffsetDateTime estimatedCompletionAt;
}
