import { useRef, useState } from "react";
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ScrollView,
  Image,
  StyleSheet,
  Alert,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  type ScrollViewInstance,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import * as ImagePicker from "expo-image-picker";
import {
  ChevronLeft,
  Camera,
  ImagePlus,
  X,
  Bike,
  Car,
  ArrowRight,
  RotateCcw,
  TriangleAlert,
} from "lucide-react-native";
import { aiApi, AiDiagnosisResponse } from "../../api/aiApi";
import { rescueApi } from "../../api/rescueApi";
import AiConsentModal from "../../components/ui/AiConsentModal";
import { getAiConsentStatus, setAiConsentStatus } from "../../utils/aiConsent";

/*
 * Chẩn đoán cứu hộ bằng AI: khách chụp ảnh + chọn loại xe + mô tả sự cố → POST /ai/diagnose
 * (ml-service tự train trước, không chắc thì Gemini). Có kết quả hợp lệ ⇒ gọi cứu hộ với dữ liệu điền sẵn.
 * Màu sắc theo giao diện chính (cùng bộ màu với rescue-describe): nền ấm, cam thương hiệu cho nút chính và lựa chọn.
 */

type VehicleKey = "MOTORBIKE" | "CAR";
type Phase = "idle" | "uploading" | "analyzing" | "done" | "error";

const MAX_PHOTOS = 3;
const MAX_NOTE = 500;

// Cùng bộ màu với màn tạo yêu cầu cứu hộ (rescue-describe)
const C = {
  ground: "#f7f7f5",
  surface: "#ffffff",
  raised: "#f5f5f4",
  border: "#e7e5e4",
  rule: "#f0efed",
  control: "#d6d3d1",
  text: "#1c1917",
  muted: "#78716c",
  faint: "#a8a29e",
  primary: "#ea580c",
  accent: "#ea580c",
  accentInk: "#c2410c",
  accentSoft: "#fffaf5",
  accentBorder: "#fed7aa",
  negBg: "#fef2f2",
  negInk: "#991b1b",
  warnBg: "#fffbeb",
  warnBorder: "#fde68a",
  warnInk: "#92400e",
};

const VEHICLES: { key: VehicleKey; label: string; Icon: any }[] = [
  { key: "MOTORBIKE", label: "Xe máy", Icon: Bike },
  { key: "CAR", label: "Ô tô", Icon: Car },
];

const QUICK_SYMPTOMS = [
  "Không nổ máy",
  "Thủng lốp",
  "Hết xăng",
  "Đèn báo taplo sáng",
  "Có khói / mùi khét",
  "Kêu lạ khi chạy",
];

const CONFIDENCE_LABEL: Record<AiDiagnosisResponse["confidence"], string> = {
  CAO: "Cao",
  TRUNG_BINH: "Trung bình",
  CAN_KIEM_TRA: "Cần thợ kiểm tra",
};

const IMAGE_LABEL: Record<
  NonNullable<AiDiagnosisResponse["imageVehicleType"]>,
  string
> = {
  CAR: "Ô tô",
  MOTORBIKE: "Xe máy",
  NOT_VEHICLE: "Không phải xe",
  UNCLEAR: "Chưa rõ",
  NO_PHOTO: "Không có ảnh",
};

const isRemote = (uri: string) =>
  /^(https?:\/\/|\/uploads\/|\/api\/upload\/)/.test(uri);

export default function AiDiagnoseScreen() {
  const router = useRouter();
  const scrollRef = useRef<ScrollViewInstance>(null);
  const resultY = useRef(0);

  const [photos, setPhotos] = useState<string[]>([]);
  // Ảnh local → URL đã upload, để chẩn đoán lại không phải tải ảnh lên lần nữa
  const uploadedRef = useRef<Record<string, string>>({});
  const [vehicle, setVehicle] = useState<VehicleKey | null>(null);
  const [note, setNote] = useState("");

  const [phase, setPhase] = useState<Phase>("idle");
  const [uploadIndex, setUploadIndex] = useState(0);
  const [result, setResult] = useState<AiDiagnosisResponse | null>(null);
  const [errorAt, setErrorAt] = useState("");

  const [showConsent, setShowConsent] = useState(false);
  const pendingRef = useRef<(() => void) | null>(null);

  const busy = phase === "uploading" || phase === "analyzing";
  const hasInput = photos.length > 0 || note.trim().length > 0;
  const canDiagnose = vehicle !== null && hasInput && !busy;
  const missingHint = !vehicle
    ? "Chọn loại xe để bắt đầu chẩn đoán"
    : !hasInput
      ? "Thêm ít nhất 1 ảnh hoặc mô tả sự cố"
      : "";

  const rejected = Boolean(
    result?.invalidImage ||
    result?.invalidDescription ||
    result?.diagnosedIssue?.toLowerCase().includes("không liên quan"),
  );

  // Đổi dữ liệu đầu vào ⇒ kết quả cũ không còn đúng
  const invalidate = () => {
    if (phase === "done" || phase === "error") {
      setResult(null);
      setPhase("idle");
    }
  };

  const takePhoto = async () => {
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) {
      Alert.alert("Cần quyền camera", "Hãy cấp quyền camera để chụp ảnh xe.");
      return;
    }
    const res = await ImagePicker.launchCameraAsync({
      mediaTypes: ["images"],
      quality: 0.6,
    });
    if (!res.canceled) {
      setPhotos((p) => [...p, res.assets[0].uri].slice(0, MAX_PHOTOS));
      invalidate();
    }
  };

  const pickPhoto = async () => {
    const res = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["images"],
      quality: 0.6,
      allowsMultipleSelection: true,
      selectionLimit: MAX_PHOTOS - photos.length,
    });
    if (!res.canceled) {
      setPhotos((p) =>
        [...p, ...res.assets.map((a) => a.uri)].slice(0, MAX_PHOTOS),
      );
      invalidate();
    }
  };

  const removePhoto = (uri: string) => {
    if (busy) return;
    setPhotos((p) => p.filter((x) => x !== uri));
    invalidate();
  };

  const pickVehicle = (key: VehicleKey) => {
    if (busy || key === vehicle) return;
    setVehicle(key);
    invalidate();
  };

  const changeNote = (text: string) => {
    setNote(text.slice(0, MAX_NOTE));
    invalidate();
  };

  const addSymptom = (s: string) => {
    if (busy) return;
    const cur = note.trim();
    if (cur.toLowerCase().includes(s.toLowerCase())) return;
    changeNote(cur ? `${cur}, ${s.toLowerCase()}` : s);
  };

  const runDiagnosis = async () => {
    if (!vehicle) return;
    setResult(null);
    try {
      const urls: string[] = [];
      setPhase("uploading");
      for (let i = 0; i < photos.length; i++) {
        const uri = photos[i];
        setUploadIndex(i + 1);
        if (isRemote(uri)) {
          urls.push(uri);
        } else if (uploadedRef.current[uri]) {
          urls.push(uploadedRef.current[uri]);
        } else {
          const url = await rescueApi.uploadPhoto(uri);
          uploadedRef.current[uri] = url;
          urls.push(url);
        }
      }

      setPhase("analyzing");
      const res = await aiApi.diagnose({
        vehicleType: vehicle,
        vehicleModel: vehicle === "CAR" ? "Ô tô" : "Xe máy",
        symptomDescription: note.trim() || undefined,
        photoUrls: urls,
      });
      setResult(res);
      setPhase("done");
      setTimeout(
        () =>
          scrollRef.current?.scrollTo({
            y: Math.max(0, resultY.current - 12),
            animated: true,
          }),
        120,
      );
    } catch (e: any) {
      const d = new Date();
      setErrorAt(
        `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`,
      );
      console.warn(
        "[AI Diagnose] Lỗi:",
        e?.response?.data?.message || e?.message,
      );
      setPhase("error");
    }
  };

  const onDiagnose = async () => {
    if (!canDiagnose) return;
    if (await getAiConsentStatus()) {
      runDiagnosis();
    } else {
      pendingRef.current = runDiagnosis;
      setShowConsent(true);
    }
  };

  const acceptConsent = async () => {
    await setAiConsentStatus(true);
    setShowConsent(false);
    const act = pendingRef.current;
    pendingRef.current = null;
    act?.();
  };

  const declineConsent = async () => {
    await setAiConsentStatus(false);
    setShowConsent(false);
    pendingRef.current = null;
    Alert.alert(
      "Chưa gửi dữ liệu tới AI",
      "Bạn vẫn có thể gọi cứu hộ và tự chọn loại sự cố ở bước sau.",
      [{ text: "Đã hiểu" }],
    );
  };

  // Mang kết quả chẩn đoán sang luồng gọi cứu hộ: chọn vị trí → form đã điền sẵn loại xe, sự cố, ghi chú,
  // kèm khung kết quả, mô tả gốc và ảnh (đã tải lên lúc chẩn đoán ⇒ gửi đơn không phải tải lại)
  const callRescue = () => {
    if (!result || !vehicle) return;
    const uploadedPhotos = photos
      .map((uri) => ({
        uri,
        url: uploadedRef.current[uri] ?? (isRemote(uri) ? uri : undefined),
      }))
      .filter((p) => p.url);
    router.push({
      pathname: "/customer/rescue-emergency",
      params: {
        mode: "EMERGENCY",
        prefilledVehicle: vehicle,
        prefilledIssue: result.suggestedIssueType,
        prefilledNote: result.autoFilledNote || note.trim(),
        prefilledSymptom: note.trim(),
        prefilledAi: JSON.stringify(result),
        prefilledPhotos: JSON.stringify(uploadedPhotos),
      },
    } as any);
  };

  const resetAll = () => {
    setPhotos([]);
    setVehicle(null);
    setNote("");
    setResult(null);
    setPhase("idle");
    scrollRef.current?.scrollTo({ y: 0, animated: true });
  };

  const showResultBlock = phase !== "idle";

  return (
    <View style={styles.root}>
      <SafeAreaView edges={["top"]} style={styles.headerSafe}>
        <View style={styles.header}>
          <View style={{ width: 60 }}>
            <TouchableOpacity
              onPress={() => router.back()}
              style={styles.backBtn}
              accessibilityLabel="Quay lại"
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <ChevronLeft size={22} color={C.text} strokeWidth={2.2} />
            </TouchableOpacity>
          </View>
          <Text style={styles.headerTitle}>Chẩn đoán bằng AI</Text>
          {phase === "done" ? (
            <TouchableOpacity
              onPress={resetAll}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <Text style={styles.headerAction}>Làm mới</Text>
            </TouchableOpacity>
          ) : (
            <View style={{ width: 60 }} />
          )}
        </View>
      </SafeAreaView>

      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <ScrollView
          ref={scrollRef}
          contentContainerStyle={styles.scroll}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <Text style={styles.lead}>
            Gửi ảnh, loại xe và triệu chứng. AI cho biết xe có thể bị gì và bạn
            nên làm gì ngay tại chỗ.
          </Text>

          {/* ẢNH XE */}
          <View style={styles.card}>
            <View style={styles.cardHead}>
              <Text style={styles.cardTitle}>Ảnh xe</Text>
              <Text style={styles.cardMeta}>
                {photos.length}/{MAX_PHOTOS} ảnh
              </Text>
            </View>
            <Text style={styles.cardHint}>
              Chụp cận cảnh chỗ hỏng hoặc đèn báo trên taplo.
            </Text>

            <View style={styles.photoRow}>
              {photos.map((uri, idx) => (
                <View key={uri} style={styles.photoBox}>
                  <Image source={{ uri }} style={styles.photo} />
                  {phase === "uploading" && uploadIndex === idx + 1 && (
                    <View style={styles.photoBusy}>
                      <ActivityIndicator color="#ffffff" size="small" />
                    </View>
                  )}
                  {!busy && (
                    <TouchableOpacity
                      style={styles.photoRemove}
                      onPress={() => removePhoto(uri)}
                      accessibilityLabel={`Xoá ảnh ${idx + 1}`}
                      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                    >
                      <X size={13} color="#ffffff" strokeWidth={2.8} />
                    </TouchableOpacity>
                  )}
                </View>
              ))}
              {photos.length < MAX_PHOTOS && (
                <>
                  <TouchableOpacity
                    style={styles.photoAdd}
                    onPress={takePhoto}
                    disabled={busy}
                    activeOpacity={0.7}
                  >
                    <Camera size={22} color={C.accent} strokeWidth={2} />
                    <Text style={styles.photoAddText}>Chụp ảnh</Text>
                  </TouchableOpacity>
                  {photos.length < MAX_PHOTOS - 1 && (
                    <TouchableOpacity
                      style={styles.photoAdd}
                      onPress={pickPhoto}
                      disabled={busy}
                      activeOpacity={0.7}
                    >
                      <ImagePlus size={22} color={C.accent} strokeWidth={2} />
                      <Text style={styles.photoAddText}>Thư viện</Text>
                    </TouchableOpacity>
                  )}
                </>
              )}
            </View>
          </View>

          {/* LOẠI XE */}
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Loại xe</Text>
            <View style={styles.segment} accessibilityRole="radiogroup">
              {VEHICLES.map(({ key, label, Icon }) => {
                const active = vehicle === key;
                return (
                  <TouchableOpacity
                    key={key}
                    style={[
                      styles.segmentItem,
                      active && styles.segmentItemActive,
                    ]}
                    onPress={() => pickVehicle(key)}
                    activeOpacity={0.8}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: active }}
                  >
                    <Icon
                      size={20}
                      color={active ? C.accent : C.muted}
                      strokeWidth={active ? 2.4 : 2}
                    />
                    <Text
                      style={[
                        styles.segmentText,
                        active && styles.segmentTextActive,
                      ]}
                    >
                      {label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>

          {/* MÔ TẢ SỰ CỐ */}
          <View style={styles.card}>
            <View style={styles.cardHead}>
              <Text style={styles.cardTitle}>Mô tả sự cố</Text>
              <Text style={styles.cardMeta}>
                {note.length}/{MAX_NOTE}
              </Text>
            </View>
            <TextInput
              value={note}
              onChangeText={changeNote}
              editable={!busy}
              multiline
              placeholder="Ví dụ: Đề không nổ, đèn taplo nháy, sáng nay vẫn chạy bình thường"
              placeholderTextColor={C.faint}
              style={styles.input}
              textAlignVertical="top"
              accessibilityLabel="Mô tả sự cố"
            />
            <View style={styles.chipRow}>
              {QUICK_SYMPTOMS.map((s) => (
                <TouchableOpacity
                  key={s}
                  style={styles.chip}
                  onPress={() => addSymptom(s)}
                  activeOpacity={0.7}
                >
                  <Text style={styles.chipText}>{s}</Text>
                </TouchableOpacity>
              ))}
            </View>
          </View>

          {/* NÚT CHẨN ĐOÁN — nút chính cho tới khi có kết quả, sau đó nhường cho "Gọi cứu hộ" */}
          {phase === "done" && !rejected ? (
            <TouchableOpacity
              style={styles.secondaryBtn}
              onPress={onDiagnose}
              disabled={!canDiagnose}
              activeOpacity={0.8}
            >
              <RotateCcw size={16} color={C.accent} strokeWidth={2.2} />
              <Text style={styles.secondaryBtnText}>Chẩn đoán lại</Text>
            </TouchableOpacity>
          ) : (
            <>
              <TouchableOpacity
                style={[
                  styles.primaryBtn,
                  !canDiagnose && styles.primaryBtnDisabled,
                ]}
                onPress={onDiagnose}
                disabled={!canDiagnose}
                activeOpacity={0.85}
              >
                {busy ? (
                  <ActivityIndicator color="#ffffff" size="small" />
                ) : (
                  <Text
                    style={[
                      styles.primaryBtnText,
                      !canDiagnose && styles.primaryBtnTextDisabled,
                    ]}
                  >
                    {phase === "done" ? "Chẩn đoán lại" : "Chẩn đoán"}
                  </Text>
                )}
              </TouchableOpacity>
              {!!missingHint && !busy && (
                <Text style={styles.btnHint}>{missingHint}</Text>
              )}
            </>
          )}

          {/* KẾT QUẢ */}
          {showResultBlock && (
            <View
              style={styles.resultCard}
              onLayout={(e) => {
                resultY.current = e.nativeEvent.layout.y;
              }}
            >
              <Text style={styles.resultLabel}>Kết quả chẩn đoán</Text>

              {busy && (
                <View style={styles.progressBox}>
                  <ActivityIndicator color={C.accent} size="small" />
                  <Text style={styles.progressText}>
                    {phase === "uploading"
                      ? `Đang tải ảnh ${uploadIndex}/${photos.length} lên`
                      : "AI đang phân tích ảnh và mô tả"}
                  </Text>
                </View>
              )}

              {phase === "error" && (
                <View style={styles.errorBox}>
                  <Text style={styles.errorText}>
                    Không kết nối được AI lúc {errorAt}. Kiểm tra mạng rồi thử
                    lại.
                  </Text>
                  <TouchableOpacity
                    onPress={onDiagnose}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  >
                    <Text style={styles.textAction}>Thử lại</Text>
                  </TouchableOpacity>
                </View>
              )}

              {phase === "done" && result && rejected && (
                <View style={styles.notice}>
                  <TriangleAlert
                    size={16}
                    color={C.warnInk}
                    strokeWidth={2.2}
                    style={{ marginTop: 2 }}
                  />
                  <View style={{ flex: 1 }}>
                    <Text style={styles.noticeTitle}>
                      {result.invalidImage
                        ? "Ảnh chưa khớp với loại xe hoặc không phải ảnh xe"
                        : result.invalidDescription
                          ? "Mô tả đang nói về loại xe khác"
                          : "Chưa thấy sự cố xe trong ảnh và mô tả"}
                    </Text>
                    <Text style={styles.noticeBody}>
                      {result.emergencyAdvice ||
                        "Chụp lại cận cảnh bộ phận bị hỏng hoặc mô tả rõ triệu chứng, rồi bấm Chẩn đoán lại."}
                    </Text>
                  </View>
                </View>
              )}

              {phase === "done" && result && !rejected && (
                <>
                  <View style={styles.issueRow}>
                    <Text style={styles.issueTitle}>
                      {result.diagnosedIssue}
                    </Text>
                    <SeverityPill severity={result.severity} />
                  </View>

                  <View style={styles.confRow}>
                    <Text style={styles.confLabel}>
                      Độ tin cậy · {CONFIDENCE_LABEL[result.confidence] ?? "—"}
                    </Text>
                    <Text style={styles.confValue}>
                      {result.confidenceScore != null
                        ? `${Math.round(result.confidenceScore)}%`
                        : "—"}
                    </Text>
                  </View>
                  <View style={styles.confTrack}>
                    <View
                      style={[
                        styles.confFill,
                        {
                          width: `${Math.min(100, Math.max(0, result.confidenceScore ?? 0))}%`,
                        },
                      ]}
                    />
                  </View>

                  {!!result.emergencyAdvice && (
                    <View
                      style={[
                        styles.adviceBox,
                        result.severity === "NGUY_HIEM" && styles.adviceDanger,
                      ]}
                    >
                      <Text
                        style={[
                          styles.adviceTitle,
                          result.severity === "NGUY_HIEM" && {
                            color: C.negInk,
                          },
                        ]}
                      >
                        Làm ngay
                      </Text>
                      <Text
                        style={[
                          styles.adviceText,
                          result.severity === "NGUY_HIEM" && {
                            color: C.negInk,
                          },
                        ]}
                      >
                        {result.emergencyAdvice}
                      </Text>
                    </View>
                  )}

                  {!!result.troubleshootingSteps?.length && (
                    <View style={styles.stepsBox}>
                      <Text style={styles.sectionTitle}>
                        Kiểm tra nhanh tại chỗ
                      </Text>
                      {result.troubleshootingSteps.map((step, i) => (
                        <View key={i} style={styles.stepRow}>
                          <View style={styles.stepDot} />
                          <Text style={styles.stepText}>{step}</Text>
                        </View>
                      ))}
                    </View>
                  )}

                  <View style={styles.ledger}>
                    <LedgerRow
                      label="Dịch vụ gợi ý"
                      value={result.suggestedService || "—"}
                      last={photos.length === 0}
                    />
                    {photos.length > 0 && (
                      <LedgerRow
                        label="Ảnh nhận diện"
                        value={
                          result.imageVehicleType
                            ? IMAGE_LABEL[result.imageVehicleType]
                            : "—"
                        }
                        last
                      />
                    )}
                  </View>

                  {!!result.personalizationNote && (
                    <Text style={styles.personalNote}>
                      {result.personalizationNote}
                    </Text>
                  )}

                  <TouchableOpacity
                    style={styles.primaryBtn}
                    onPress={callRescue}
                    activeOpacity={0.85}
                  >
                    <Text style={styles.primaryBtnText}>
                      Gọi cứu hộ với chẩn đoán này
                    </Text>
                    <ArrowRight size={17} color="#ffffff" strokeWidth={2.4} />
                  </TouchableOpacity>
                  <Text style={styles.btnHint}>
                    Kết quả chẩn đoán, ảnh, loại xe và sự cố được mang sang yêu cầu.
                  </Text>
                </>
              )}
            </View>
          )}

          <Text style={styles.disclaimer}>
            Kết quả AI chỉ để tham khảo. Thợ cứu hộ sẽ kiểm tra lại khi tới nơi.
            Có người bị thương, hãy gọi 115.
          </Text>
        </ScrollView>
      </KeyboardAvoidingView>

      <AiConsentModal
        visible={showConsent}
        onAccept={acceptConsent}
        onDecline={declineConsent}
        onViewPrivacyPolicy={() => {
          setShowConsent(false);
          router.push("/privacy-policy" as any);
        }}
      />
    </View>
  );
}

function SeverityPill({
  severity,
}: {
  severity: AiDiagnosisResponse["severity"];
}) {
  const map = {
    NGUY_HIEM: { label: "Nguy hiểm", bg: C.negBg, ink: C.negInk },
    CANH_BAO: { label: "Cảnh báo", bg: C.warnBg, ink: C.warnInk },
    NHE: { label: "Sự cố nhẹ", bg: C.raised, ink: C.muted },
  } as const;
  const s = map[severity] ?? map.NHE;
  return (
    <View style={[styles.pill, { backgroundColor: s.bg }]}>
      <Text style={[styles.pillText, { color: s.ink }]}>{s.label}</Text>
    </View>
  );
}

function LedgerRow({
  label,
  value,
  last,
}: {
  label: string;
  value: string;
  last?: boolean;
}) {
  return (
    <View style={[styles.ledgerRow, !last && styles.ledgerRowRule]}>
      <Text style={styles.ledgerLabel}>{label}</Text>
      <Text style={styles.ledgerValue} numberOfLines={2}>
        {value}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.ground },
  headerSafe: {
    backgroundColor: C.surface,
    borderBottomWidth: 1,
    borderBottomColor: C.border,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  backBtn: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: C.ground,
    borderWidth: 1,
    borderColor: C.border,
    alignItems: "center",
    justifyContent: "center",
  },
  headerTitle: {
    fontSize: 17,
    fontWeight: "800",
    color: C.text,
    letterSpacing: -0.3,
  },
  headerAction: {
    width: 60,
    textAlign: "right",
    fontSize: 14,
    fontWeight: "700",
    color: C.accent,
  },

  scroll: { paddingHorizontal: 16, paddingTop: 16, paddingBottom: 40, gap: 14 },
  lead: { fontSize: 14, lineHeight: 20, color: C.muted, marginBottom: 4 },

  card: {
    backgroundColor: C.surface,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: C.border,
    padding: 16,
  },
  cardHead: {
    flexDirection: "row",
    alignItems: "baseline",
    justifyContent: "space-between",
  },
  cardTitle: {
    fontSize: 16,
    fontWeight: "800",
    color: C.text,
    letterSpacing: -0.2,
  },
  cardMeta: { fontSize: 12, color: C.muted, fontVariant: ["tabular-nums"] },
  cardHint: { fontSize: 13, lineHeight: 18, color: C.muted, marginTop: 4 },

  photoRow: { flexDirection: "row", gap: 8, marginTop: 12 },
  photoBox: {
    width: 96,
    height: 96,
    borderRadius: 12,
    overflow: "hidden",
    backgroundColor: C.raised,
  },
  photo: { width: "100%", height: "100%" },
  photoBusy: {
    ...StyleSheet.absoluteFill,
    backgroundColor: "rgba(17,17,17,0.45)",
    alignItems: "center",
    justifyContent: "center",
  },
  photoRemove: {
    position: "absolute",
    top: 6,
    right: 6,
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: "rgba(17,17,17,0.7)",
    alignItems: "center",
    justifyContent: "center",
  },
  photoAdd: {
    width: 96,
    height: 96,
    borderRadius: 12,
    borderWidth: 1.5,
    borderStyle: "dashed",
    borderColor: C.accentBorder,
    backgroundColor: C.accentSoft,
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  photoAddText: { fontSize: 13, fontWeight: "700", color: C.accentInk },

  segment: {
    flexDirection: "row",
    gap: 10,
    marginTop: 12,
  },
  segmentItem: {
    flex: 1,
    height: 52,
    borderRadius: 14,
    borderWidth: 1.5,
    borderColor: C.border,
    backgroundColor: C.surface,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  segmentItemActive: { backgroundColor: C.accentSoft, borderColor: C.accent },
  segmentText: { fontSize: 15, fontWeight: "600", color: C.muted },
  segmentTextActive: { color: C.accentInk, fontWeight: "800" },

  input: {
    minHeight: 104,
    marginTop: 12,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingTop: 10,
    paddingBottom: 10,
    fontSize: 15,
    lineHeight: 21,
    color: C.text,
    backgroundColor: C.ground,
  },
  chipRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 12 },
  chip: {
    height: 32,
    paddingHorizontal: 12,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: C.accentBorder,
    backgroundColor: C.accentSoft,
    justifyContent: "center",
  },
  chipText: { fontSize: 13, fontWeight: "600", color: C.accentInk },

  primaryBtn: {
    height: 52,
    borderRadius: 16,
    backgroundColor: C.primary,
    shadowColor: C.primary,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.35,
    shadowRadius: 10,
    elevation: 5,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    marginTop: 4,
  },
  primaryBtnDisabled: {
    backgroundColor: "#e7e5e4",
    shadowOpacity: 0,
    elevation: 0,
  },
  primaryBtnText: {
    fontSize: 15,
    fontWeight: "800",
    color: "#ffffff",
    letterSpacing: -0.2,
  },
  primaryBtnTextDisabled: { color: "#57534e" },
  secondaryBtn: {
    height: 50,
    borderRadius: 16,
    borderWidth: 1.5,
    borderColor: C.accent,
    backgroundColor: C.surface,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  secondaryBtnText: { fontSize: 15, fontWeight: "800", color: C.accentInk },
  btnHint: { fontSize: 13, color: C.muted, textAlign: "center", marginTop: -2 },

  resultCard: {
    backgroundColor: C.surface,
    borderRadius: 16,
    borderWidth: 1.5,
    borderColor: C.accentBorder,
    padding: 16,
    gap: 12,
  },
  resultLabel: { fontSize: 13, fontWeight: "700", color: C.accentInk },
  progressBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 8,
  },
  progressText: { flex: 1, fontSize: 14, lineHeight: 20, color: C.text },
  errorBox: { gap: 8 },
  errorText: { fontSize: 14, lineHeight: 20, color: C.text },
  textAction: { fontSize: 14, fontWeight: "800", color: C.accentInk },

  notice: {
    flexDirection: "row",
    gap: 10,
    backgroundColor: C.warnBg,
    borderWidth: 1,
    borderColor: C.warnBorder,
    borderRadius: 12,
    padding: 12,
  },
  noticeTitle: { fontSize: 14, fontWeight: "600", color: C.warnInk },
  noticeBody: { fontSize: 13, lineHeight: 19, color: C.warnInk, marginTop: 4 },

  issueRow: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
  issueTitle: {
    flex: 1,
    fontSize: 22,
    lineHeight: 28,
    fontWeight: "800",
    color: C.text,
    letterSpacing: -0.3,
  },
  pill: {
    height: 24,
    paddingHorizontal: 10,
    borderRadius: 12,
    justifyContent: "center",
    marginTop: 4,
  },
  pillText: { fontSize: 12, fontWeight: "600" },

  confRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "baseline",
  },
  confLabel: { fontSize: 13, color: C.muted },
  confValue: {
    fontSize: 16,
    fontWeight: "800",
    color: C.accentInk,
    fontVariant: ["tabular-nums"],
  },
  confTrack: {
    height: 8,
    borderRadius: 4,
    backgroundColor: C.raised,
    overflow: "hidden",
    marginTop: -6,
  },
  confFill: { height: "100%", borderRadius: 4, backgroundColor: C.accent },

  adviceBox: { backgroundColor: C.accentSoft, borderRadius: 12, padding: 12 },
  adviceDanger: { backgroundColor: C.negBg },
  adviceTitle: { fontSize: 13, fontWeight: "800", color: C.accentInk },
  adviceText: { fontSize: 14, lineHeight: 20, color: C.text, marginTop: 4 },

  stepsBox: { gap: 8 },
  sectionTitle: { fontSize: 14, fontWeight: "600", color: C.text },
  stepRow: { flexDirection: "row", gap: 10, alignItems: "flex-start" },
  stepDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: C.accent,
    marginTop: 7,
  },
  stepText: { flex: 1, fontSize: 14, lineHeight: 20, color: C.text },

  ledger: { borderTopWidth: 1, borderTopColor: C.rule },
  ledgerRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: 12,
    paddingVertical: 10,
  },
  ledgerRowRule: { borderBottomWidth: 1, borderBottomColor: C.rule },
  ledgerLabel: { fontSize: 13, color: C.muted },
  ledgerValue: {
    flex: 1,
    textAlign: "right",
    fontSize: 14,
    fontWeight: "500",
    color: C.text,
  },
  personalNote: { fontSize: 13, lineHeight: 19, color: C.muted },

  disclaimer: {
    fontSize: 12,
    lineHeight: 17,
    color: C.muted,
    textAlign: "center",
    marginTop: 8,
  },
});
