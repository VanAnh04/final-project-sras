"""Test API thật: nạp 2 mô hình trong ml/models rồi gọi qua TestClient (không cần chạy uvicorn)."""

import io
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from service.app import Settings, create_app
from sras_ml.image import IMAGE_LABELS

ML_DIR = Path(__file__).resolve().parent.parent
KEY = "khoa-test"


@pytest.fixture(scope="module")
def client() -> TestClient:
    return TestClient(create_app(Settings(api_key=KEY, max_image_mb=1)))


def auth(**extra) -> dict:
    return {"headers": {"X-ML-Key": KEY}, **extra}


def png_bytes(color=(120, 130, 140), size=(300, 200)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", size, color).save(buf, "PNG")
    return buf.getvalue()


def sample_image(label: str, source: str = "") -> bytes:
    """Ảnh đầu tiên (theo tên) của một lớp; source = tiền tố tên file để chọn nguồn (vd. ảnh màu chụp ngoài đời)."""
    files = sorted((ML_DIR / "data/images" / label).glob(f"{source}*.jpg"))
    if not files:
        pytest.skip("Chưa có ml/data/images (chạy scripts/download_datasets.py)")
    return files[0].read_bytes()


def test_health_needs_no_key(client):
    r = client.get("/health")
    assert r.status_code == 200 and r.json()["status"] == "ok"


def test_missing_or_wrong_key_is_rejected(client):
    assert client.post("/predict/text", json={"text": "het xang"}).status_code == 401
    assert client.post("/predict/text", json={"text": "het xang"}, headers={"X-ML-Key": "sai"}).status_code == 401


def test_predict_text(client):
    r = client.post("/predict/text", **auth(json={"text": "xe e đề k lên, chắc hết bình r"}))
    body = r.json()
    assert r.status_code == 200
    assert body["label"] == "DEAD_BATTERY" and body["labelVi"] and len(body["top"]) == 3
    assert {"label", "labelVi", "confidence"} <= body["top"][0].keys()


def test_predict_text_rejects_empty(client):
    assert client.post("/predict/text", **auth(json={"text": ""})).status_code == 422


def test_predict_image_returns_one_of_four_labels(client):
    r = client.post("/predict/image", **auth(files={"file": ("a.png", png_bytes(), "image/png")}))
    assert r.status_code == 200
    assert r.json()["label"] in IMAGE_LABELS and len(r.json()["top"]) == 4


def test_predict_image_real_flat_tire(client):
    r = client.post("/predict/image", **auth(files={"file": ("lop.jpg", sample_image("FLAT_TIRE"), "image/jpeg")}))
    assert r.json()["label"] == "FLAT_TIRE"


def test_not_an_image_is_400(client):
    r = client.post("/predict/image", **auth(files={"file": ("x.jpg", b"khong phai anh", "image/jpeg")}))
    assert r.status_code == 400


def test_too_large_image_is_413(client):
    big = png_bytes(size=(1, 1)) + b"\0" * (1024 * 1024 + 10)
    r = client.post("/predict/image", **auth(files={"file": ("to.png", big, "image/png")}))
    assert r.status_code == 413


def test_diagnosis_text_and_image_agree(client):
    r = client.post("/predict/diagnosis", **auth(
        data={"text": "bánh sau xẹp lép, cán đinh"},
        files=[("images", ("lop.jpg", sample_image("FLAT_TIRE", "ripik_tireflat"), "image/jpeg"))]))
    body = r.json()
    assert r.status_code == 200
    assert body["label"] == "FLAT_TIRE" and body["decidedBy"] == "TEXT+IMAGE"
    assert body["confidence"] >= body["text"]["confidence"]


def test_diagnosis_text_only(client):
    r = client.post("/predict/diagnosis", **auth(data={"text": "kim xăng chỉ E rồi tắt máy"}))
    body = r.json()
    assert body["label"] == "OUT_OF_FUEL" and body["images"] == []
    assert body["imageVehicleType"] == "NO_PHOTO" and body["symptomVehicleType"] == "NOT_MENTIONED"


def test_diagnosis_reports_vehicle_in_description(client):
    body = client.post("/predict/diagnosis", **auth(data={"text": "xe máy của tôi bị thủng lốp"})).json()
    assert body["symptomVehicleType"] == "MOTORBIKE"


def test_diagnosis_flags_off_topic_text(client):
    body = client.post("/predict/diagnosis", **auth(data={"text": "Hôm nay tôi buồn quá"})).json()
    assert "IRRELEVANT_TEXT" in body["flags"] and body["uncertain"]


def test_diagnosis_with_image_reports_image_vehicle_type(client):
    r = client.post("/predict/diagnosis", **auth(
        data={"text": "het xang"}, files=[("images", ("a.png", png_bytes(), "image/png"))]))
    assert r.json()["imageVehicleType"] in {"CAR", "MOTORBIKE", "NOT_VEHICLE", "UNCLEAR"}


def test_predict_vehicle_real_photos(client):
    for label in ("MOTORBIKE", "CAR"):
        files = sorted((ML_DIR / "data/vehicle_images" / label).glob("*.jpg"))
        if not files:
            pytest.skip("Chưa có ml/data/vehicle_images (download_datasets.py --task vehicle)")
        r = client.post("/predict/vehicle", **auth(files={"file": ("xe.jpg", files[0].read_bytes(), "image/jpeg")}))
        assert r.status_code == 200 and r.json()["label"] == label


def test_service_runs_without_vehicle_model():
    c = TestClient(create_app(Settings(api_key=KEY, vehicle_model="khong_co")))
    r = c.post("/predict/diagnosis", **auth(
        data={"text": "het xang"}, files=[("images", ("a.png", png_bytes(), "image/png"))]))
    assert r.status_code == 200 and r.json()["imageVehicleType"] == "UNCLEAR" and r.json()["vehicles"] == []
    assert c.post("/predict/vehicle", **auth(files={"file": ("a.png", png_bytes(), "image/png")})).status_code == 503


def test_diagnosis_needs_text_or_image(client):
    assert client.post("/predict/diagnosis", **auth(data={"text": "  "})).status_code == 400


def test_diagnosis_too_many_images(client):
    files = [("images", (f"{i}.png", png_bytes(), "image/png")) for i in range(6)]
    assert client.post("/predict/diagnosis", **auth(data={"text": "het xang"}, files=files)).status_code == 400


def test_model_info(client):
    body = client.get("/model-info", **auth()).json()
    assert body["text"]["name"] == "text_v2" and body["image"]["name"] == "image_v3"
