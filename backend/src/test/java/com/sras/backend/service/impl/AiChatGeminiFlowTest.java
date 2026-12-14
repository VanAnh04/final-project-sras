package com.sras.backend.service.impl;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.sras.backend.config.GeminiApiKeyProvider;
import com.sras.backend.dto.request.AiChatRequest;
import com.sras.backend.dto.response.AiChatResponse;
import com.sras.backend.repository.CustomerVehicleRepository;
import com.sras.backend.repository.GarageRepository;
import com.sras.backend.repository.GarageServicePriceRepository;
import com.sras.backend.repository.GarageStaffRepository;
import com.sras.backend.repository.RatingRepository;
import com.sras.backend.repository.RescueRequestRepository;
import com.sras.backend.repository.ServiceRepository;
import com.sras.backend.service.FileStorageService;
import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.transaction.PlatformTransactionManager;

import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.Executors;
import java.util.function.Function;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Luồng chat qua một Gemini giả (HTTP server cục bộ): lọc mã tiếng Anh, số lần thử model, ngân sách thời gian, fallback.
 */
class AiChatGeminiFlowTest {

    private static final String GROUNDING = "=== DU LIEU GARA GIA LAP CHO TEST ===";

    /** model → (status, body, delayMs) */
    private record Reply(int status, String body, long delayMs) {}

    private HttpServer server;
    private final List<String> calledModels = new CopyOnWriteArrayList<>();
    private final List<String> requestBodies = new CopyOnWriteArrayList<>();
    private volatile Function<String, Reply> behaviour;

    private AiChatGroundingBuilder groundingBuilder;
    private PlatformTransactionManager txManager;

    @BeforeEach
    void startFakeGemini() throws Exception {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.setExecutor(Executors.newFixedThreadPool(8));
        server.createContext("/v1beta/models/", ex -> {
            String path = ex.getRequestURI().getPath();
            String model = path.substring("/v1beta/models/".length(), path.indexOf(':'));
            calledModels.add(model);
            requestBodies.add(new String(ex.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
            Reply r = behaviour.apply(model);
            try {
                if (r.delayMs() > 0) Thread.sleep(r.delayMs());
                byte[] out = r.body().getBytes(StandardCharsets.UTF_8);
                ex.getResponseHeaders().add("Content-Type", "application/json");
                ex.sendResponseHeaders(r.status(), out.length);
                try (OutputStream os = ex.getResponseBody()) {
                    os.write(out);
                }
            } catch (Exception ignored) {
                // client đã timeout và đóng kết nối
            } finally {
                ex.close();
            }
        });
        server.start();
    }

    @AfterEach
    void stopFakeGemini() {
        server.stop(0);
    }

    private GeminiAiDiagnosisServiceImpl service(String keys) {
        groundingBuilder = mock(AiChatGroundingBuilder.class);
        when(groundingBuilder.build(any(), any(), any(), any())).thenReturn(GROUNDING);
        txManager = mock(PlatformTransactionManager.class);
        GarageRepository garageRepository = mock(GarageRepository.class);
        when(garageRepository.findByStatusAndIsDeletedFalse(any())).thenReturn(List.of());
        return new GeminiAiDiagnosisServiceImpl(
                mock(FileStorageService.class), new ObjectMapper(), garageRepository,
                mock(GarageServicePriceRepository.class), mock(ServiceRepository.class),
                mock(RescueRequestRepository.class), mock(CustomerVehicleRepository.class),
                mock(RatingRepository.class), mock(GarageStaffRepository.class),
                new GeminiApiKeyProvider(keys, "http://127.0.0.1:" + server.getAddress().getPort()),
                groundingBuilder, txManager, mock(MlServiceClient.class));
    }

    private static AiChatRequest ask(String text) {
        return AiChatRequest.builder()
                .messages(List.of(AiChatRequest.ChatMessage.builder().role("user").content(text).build()))
                .lat(10.73).lng(106.71).userLocation("Quận 7")
                .build();
    }

    private static String geminiOk(String chatJson) throws Exception {
        return new ObjectMapper().writeValueAsString(Map.of("candidates", List.of(Map.of(
                "content", Map.of("parts", List.of(Map.of("text", chatJson)))))));
    }

    private static final String OK_JSON = """
            {"reply":"Xe máy bị thủng lốp là sự cố **FLAT_TIRE**, gara **Gara Hòa Quý** sẵn sàng đến.",
             "isRescueProposal":true,
             "proposedOrder":{"garageId":10,"garageName":"Gara Hòa Quý","vehicleType":"MOTORBIKE","issueType":"TOWING",
                              "title":"Cứu hộ TOWING cho MOTORBIKE","description":"Lốp FLAT_TIRE","lat":10.73,"lng":106.71}}
            """;

    @Test
    void successReplyIsCleanedAndGroundingSentOnce() throws Exception {
        String body = geminiOk(OK_JSON);
        behaviour = m -> new Reply(200, body, 0);

        AiChatResponse r = service("k1").chat(ask("xe máy tôi thủng lốp, gọi cứu hộ"));

        assertEquals(1, calledModels.size());
        assertTrue(r.getReply().contains("sự cố **thủng lốp**"), r.getReply());
        assertEquals("OTHER", r.getProposedOrder().getIssueType(), "TOWING không có trên app → OTHER");
        assertEquals("Cứu hộ kéo xe cho xe máy", r.getProposedOrder().getTitle());
        assertEquals("Lốp thủng lốp", r.getProposedOrder().getDescription());
        assertEquals("MOTORBIKE", r.getProposedOrder().getVehicleType(), "trường mã cho app giữ nguyên");
        assertTrue(requestBodies.get(0).contains(GROUNDING), "prompt có dữ liệu gara từ builder");
        verify(groundingBuilder, times(1)).build(10.73, 106.71, null, "xe máy tôi thủng lốp, gọi cứu hộ");
        verify(txManager, never()).getTransaction(any());
    }

    @Test
    void secondModelUsedWhenFirstOverloadedAndGroundingNotRebuilt() throws Exception {
        String ok = geminiOk(OK_JSON);
        behaviour = m -> calledModels.size() == 1
                ? new Reply(503, "{\"error\":{\"code\":503,\"message\":\"high demand\"}}", 0)
                : new Reply(200, ok, 0);

        AiChatResponse r = service("k1").chat(ask("xe máy tôi thủng lốp"));

        assertEquals(2, calledModels.size());
        assertNotEquals(calledModels.get(0), calledModels.get(1), "thử sang model khác");
        assertTrue(r.getIsRescueProposal());
        assertTrue(r.getReply().contains("Gara Hòa Quý"));
        verify(groundingBuilder, times(1)).build(any(), any(), any(), any());
    }

    @Test
    void triesAtMostTwoModelsPerKeyThenFallbackInItsOwnTransaction() {
        behaviour = m -> new Reply(503, "{\"error\":{\"code\":503}}", 0);

        AiChatResponse r = service("k1").chat(ask("xe máy tôi bị thủng lốp, cứu tôi"));

        assertEquals(2, calledModels.size(), "trước đây thử tới 5 model");
        assertEquals("FLAT_TIRE", r.getProposedOrder().getIssueType(), "fallback theo từ khoá vẫn trả lời được");
        assertTrue(r.getReply().contains("thủng lốp"));
        verify(txManager, times(1)).getTransaction(any());
    }

    @Test
    void slowGeminiStopsWithinTimeBudgetEvenWithManyKeys() {
        // Gemini treo lâu hơn read timeout ở mọi lần gọi; 3 key × 2 model = 6 lần nếu không có ngân sách thời gian
        behaviour = m -> new Reply(200, "{}", GeminiAiDiagnosisServiceImpl.CHAT_READ_TIMEOUT_MS + 1_000);

        long start = System.currentTimeMillis();
        AiChatResponse r = service("k1,k2,k3").chat(ask("xe máy hết xăng giữa đường"));
        long elapsed = System.currentTimeMillis() - start;

        assertTrue(elapsed < GeminiAiDiagnosisServiceImpl.CHAT_TIME_BUDGET_MS + 5_000,
                "phải trả lời trước timeout 60s của app, thực tế " + elapsed + "ms");
        assertTrue(calledModels.size() < 6, "dừng thử khi hết ngân sách, đã gọi " + calledModels.size());
        assertEquals("OUT_OF_FUEL", r.getProposedOrder().getIssueType(), "trả lời bằng fallback");
    }

    @Test
    void emptyGeminiAnswerIsTreatedAsFailureNotSentToCustomer() throws Exception {
        String empty = geminiOk("{\"reply\":\"\",\"isRescueProposal\":false}");
        String ok = geminiOk(OK_JSON);
        behaviour = m -> calledModels.size() == 1 ? new Reply(200, empty, 0) : new Reply(200, ok, 0);

        AiChatResponse r = service("k1").chat(ask("xe máy tôi thủng lốp"));

        assertEquals(2, calledModels.size(), "câu rỗng → thử model kế tiếp");
        assertTrue(r.getReply().contains("Gara Hòa Quý"));
    }

    @Test
    void emptyHistoryGreetsWithoutCallingGemini() {
        behaviour = m -> new Reply(500, "{}", 0);
        AiChatResponse r = service("k1").chat(AiChatRequest.builder().messages(List.of()).build());
        assertTrue(r.getReply().contains("Trợ lý cứu hộ SRAS"));
        assertFalse(Boolean.TRUE.equals(r.getIsRescueProposal()));
        assertTrue(calledModels.isEmpty());
    }
}
