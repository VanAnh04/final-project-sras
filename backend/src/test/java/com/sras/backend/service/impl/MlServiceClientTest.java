package com.sras.backend.service.impl;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.sras.backend.config.MlServiceProperties;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.test.web.client.MockRestServiceServer;
import org.springframework.web.client.RestTemplate;

import java.util.List;
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.content;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.header;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.method;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.requestTo;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withServerError;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withSuccess;

/**
 * Gọi ml-service: gửi đúng multipart + khóa, đọc đúng kết luận; mọi lỗi trả rỗng để quay về bộ dò từ khóa.
 */
class MlServiceClientTest {

    private static final String DIAGNOSIS_JSON = """
            {"label":"FLAT_TIRE","labelVi":"Thủng / xẹp lốp","confidence":0.9312,"uncertain":false,
             "decidedBy":"TEXT+IMAGE","flags":[],"text":null,"images":[]}
            """;

    private MlServiceProperties props;
    private MockRestServiceServer server;
    private MlServiceClient client;

    @BeforeEach
    void setUp() {
        props = new MlServiceProperties();
        props.setUrl("http://ml.local:8000/");
        props.setApiKey("secret-key");
        RestTemplate restTemplate = new RestTemplate();
        server = MockRestServiceServer.bindTo(restTemplate).build();
        client = new MlServiceClient(props, new ObjectMapper(), restTemplate);
    }

    @Test
    void sendsTextAndImagesWithKeyAndParsesDiagnosis() {
        server.expect(requestTo("http://ml.local:8000/predict/diagnosis"))
                .andExpect(method(HttpMethod.POST))
                .andExpect(header("X-ML-Key", "secret-key"))
                .andExpect(content().string(org.hamcrest.Matchers.containsString("lop xe bi xep")))
                .andExpect(content().string(org.hamcrest.Matchers.containsString("filename=\"a.png\"")))
                .andRespond(withSuccess(DIAGNOSIS_JSON, MediaType.APPLICATION_JSON));

        Optional<MlServiceClient.MlDiagnosis> result = client.diagnose("lop xe bi xep",
                List.of(new MlServiceClient.MlImage("a.png", new byte[]{1, 2, 3})));

        server.verify();
        assertTrue(result.isPresent());
        assertEquals("FLAT_TIRE", result.get().label());
        assertEquals(0.9312, result.get().confidence(), 1e-9);
        assertFalse(result.get().uncertain());
        assertEquals("TEXT+IMAGE", result.get().decidedBy());
        assertTrue(result.get().flags().isEmpty());
    }

    @Test
    void readsFlags() {
        server.expect(requestTo("http://ml.local:8000/predict/diagnosis"))
                .andRespond(withSuccess("""
                        {"label":"DEAD_BATTERY","labelVi":"Hết bình","confidence":0.8,"uncertain":true,
                         "decidedBy":"TEXT","flags":["VAGUE_TEXT","INVALID_IMAGE"]}
                        """, MediaType.APPLICATION_JSON));

        MlServiceClient.MlDiagnosis result = client.diagnose("de khong len", List.of()).orElseThrow();

        assertTrue(result.uncertain());
        assertTrue(result.hasFlag(MlServiceClient.FLAG_VAGUE_TEXT));
        assertTrue(result.hasFlag(MlServiceClient.FLAG_INVALID_IMAGE));
        // ml-service bản cũ chưa trả loại xe / sự cố thứ hai ⇒ không chặn ảnh / mô tả nào
        assertEquals(MlServiceClient.VEHICLE_UNCLEAR, result.imageVehicleType());
        assertEquals(MlServiceClient.NOT_MENTIONED, result.symptomVehicleType());
        assertEquals(null, result.secondaryLabel());
    }

    @Test
    void readsSecondaryLabel() {
        server.expect(requestTo("http://ml.local:8000/predict/diagnosis"))
                .andRespond(withSuccess("""
                        {"label":"DEAD_BATTERY","labelVi":"Hết bình","confidence":0.75,"uncertain":false,
                         "decidedBy":"TEXT+IMAGE","flags":["MULTIPLE_ISSUES"],"secondaryLabel":"FLAT_TIRE"}
                        """, MediaType.APPLICATION_JSON));

        MlServiceClient.MlDiagnosis result = client.diagnose("xe ko de duoc", List.of()).orElseThrow();

        assertTrue(result.hasFlag(MlServiceClient.FLAG_MULTIPLE_ISSUES));
        assertEquals("FLAT_TIRE", result.secondaryLabel());
    }

    @Test
    void readsVehicleTypes() {
        server.expect(requestTo("http://ml.local:8000/predict/diagnosis"))
                .andRespond(withSuccess("""
                        {"label":"FLAT_TIRE","labelVi":"Thủng lốp","confidence":0.93,"uncertain":false,
                         "decidedBy":"TEXT","flags":["IRRELEVANT_TEXT"],
                         "imageVehicleType":"MOTORBIKE","symptomVehicleType":"CAR"}
                        """, MediaType.APPLICATION_JSON));

        MlServiceClient.MlDiagnosis result = client.diagnose("o to thung lop", List.of()).orElseThrow();

        assertEquals("MOTORBIKE", result.imageVehicleType());
        assertEquals("CAR", result.symptomVehicleType());
        assertTrue(result.hasFlag(MlServiceClient.FLAG_IRRELEVANT_TEXT));
    }

    @Test
    void serverErrorReturnsEmpty() {
        server.expect(requestTo("http://ml.local:8000/predict/diagnosis")).andRespond(withServerError());

        assertTrue(client.diagnose("xe chet may", List.of()).isEmpty());
        server.verify();
    }

    @Test
    void responseWithoutLabelReturnsEmpty() {
        server.expect(requestTo("http://ml.local:8000/predict/diagnosis"))
                .andRespond(withSuccess("{\"detail\":\"x\"}", MediaType.APPLICATION_JSON));

        assertTrue(client.diagnose("xe chet may", List.of()).isEmpty());
    }

    @Test
    void disabledOrNothingToSendDoesNotCall() {
        // Không đặt expect nào: có request gửi đi là MockRestServiceServer báo lỗi
        assertTrue(client.diagnose("   ", List.of()).isEmpty());

        props.setUrl("");
        assertFalse(client.isEnabled());
        assertTrue(client.diagnose("xe chet may", List.of()).isEmpty());
        server.verify();
    }

    @Test
    void unreachableServiceReturnsEmpty() {
        props.setUrl("http://127.0.0.1:1");
        props.setConnectTimeoutMs(500);
        MlServiceClient real = new MlServiceClient(props, new ObjectMapper());

        assertTrue(real.diagnose("xe chet may", List.of()).isEmpty());
    }
}
