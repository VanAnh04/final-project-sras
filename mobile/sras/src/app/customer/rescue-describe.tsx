import { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import {
  View,
  Text,
  Pressable,
  TextInput,
  StyleSheet,
  StatusBar,
  ScrollView,
  Alert,
  Image,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Modal,
  Linking,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter, useLocalSearchParams, useFocusEffect } from 'expo-router';
import * as ImagePicker from 'expo-image-picker';
import { rescueApi, CheckDepositStatusDto } from '../../api/rescueApi';
import { customerVehicleApi, CustomerVehicleDto } from '../../api/customerVehicleApi';
import { aiApi, AiDiagnosisResponse } from '../../api/aiApi';
import { useAuth } from '../../contexts/AuthContext';
import AiConsentModal from '../../components/ui/AiConsentModal';
import CustomAlert, { AlertType } from '../../components/ui/CustomAlert';
import { PhoneVerificationModal } from '../../components/PhoneVerificationModal';
import { getAiConsentStatus, setAiConsentStatus } from '../../utils/aiConsent';
import {
  ChevronRight,
  ChevronDown,
  ChevronUp,
  Car,
  Bike,
  Fuel,
  Disc3,
  BatteryWarning,
  Wrench,
  AlertTriangle,
  AlertCircle,
  MoreHorizontal,
  PhoneCall,
  Phone,
  Camera,
  X,
  Siren,
  Sparkles,
  ShieldAlert,
  CheckCircle2,
  Mic,
  MicOff,
  Plus,
  Store,
} from 'lucide-react-native';
import AddVehicleModal from '../../components/vehicle/AddVehicleModal';
import { C, E, HIT, INPUT_TEXT, LAYOUT, NUM, R, S } from '@/theme/tokens';
import {
  Button,
  DepositNotice,
  Notice,
  Radio,
  SelectableCard,
  StatusPill,
  StepHeader,
  StickyActionBar,
  Txt,
  rescueStepTotal,
} from '@/components/rescue';

const MAX_RECORDING_SECONDS = 60;
const NOTE_MAX = 200;
const MAX_PHOTOS = 3;

type VehicleKey = 'CAR' | 'MOTORBIKE';
type IssueKey = 'OUT_OF_FUEL' | 'FLAT_TIRE' | 'DEAD_BATTERY' | 'ENGINE_FAILURE' | 'ACCIDENT' | 'OTHER';
type PhotoStatus = 'idle' | 'uploading' | 'done' | 'error';

const VEHICLES: { key: VehicleKey; label: string; Icon: any }[] = [
  { key: 'MOTORBIKE', label: 'Xe máy', Icon: Bike },
  { key: 'CAR', label: 'Ô tô', Icon: Car },
];

const ISSUES: { key: IssueKey; label: string; Icon: any; danger?: boolean }[] = [
  { key: 'OUT_OF_FUEL', label: 'Hết xăng', Icon: Fuel },
  { key: 'FLAT_TIRE', label: 'Thủng lốp', Icon: Disc3 },
  { key: 'DEAD_BATTERY', label: 'Hết ắc quy', Icon: BatteryWarning },
  { key: 'ENGINE_FAILURE', label: 'Chết máy', Icon: Wrench },
  { key: 'ACCIDENT', label: 'Tai nạn', Icon: AlertTriangle, danger: true },
  { key: 'OTHER', label: 'Sự cố khác', Icon: MoreHorizontal },
];

export default function RescueDescribeScreen() {
  const router = useRouter();
  const { user } = useAuth();
  const params = useLocalSearchParams<{
    lat?: string;
    lng?: string;
    address?: string;
    mode?: string;
    resetKey?: string;
    prefilledVehicle?: string;
    prefilledVehicleId?: string; // xe đã lưu khách chọn ở màn chẩn đoán AI
    prefilledModel?: string; // tên xe khách gõ ở màn chẩn đoán AI
    prefilledIssue?: string;
    prefilledNote?: string;
    prefilledSymptom?: string; // mô tả gốc khách gõ ở màn chẩn đoán AI
    prefilledAi?: string; // JSON AiDiagnosisResponse — giữ khung kết quả chẩn đoán
    prefilledPhotos?: string; // JSON [{ uri, url }]: ảnh local + URL đã tải lên lúc chẩn đoán
    garageId?: string;
    garageName?: string;
  }>();
  const isPickGarageMode = params.mode === 'PICK_GARAGE';

  const [vehicle, setVehicle] = useState<VehicleKey | null>(null);
  const [savedVehicles, setSavedVehicles] = useState<CustomerVehicleDto[]>([]);
  const [vehLoading, setVehLoading] = useState(true);
  const [vehError, setVehError] = useState(false);
  const [selectedVehicleId, setSelectedVehicleId] = useState<number | null>(null);
  const [plate, setPlate] = useState('');
  const [customModel, setCustomModel] = useState('');
  const [photos, setPhotos] = useState<string[]>([]);
  const [photoStatus, setPhotoStatus] = useState<Record<string, PhotoStatus>>({});
  // Ảnh local → URL đã tải lên (lúc chẩn đoán AI), để chẩn đoán lại / gửi đơn không phải tải ảnh lên lần nữa
  const uploadedRef = useRef<Record<string, string>>({});
  const [issue, setIssue] = useState<IssueKey | null>(null);
  const [phone, setPhone] = useState(user?.phone ?? '');
  const [showPhoneVerifyModal, setShowPhoneVerifyModal] = useState(false);
  const [note, setNote] = useState('');
  const [sending, setSending] = useState(false);

  // Trợ lý AI chẩn đoán sự cố
  const [aiSymptom, setAiSymptom] = useState('');
  const [aiLoading, setAiLoading] = useState(false);
  const [aiResult, setAiResult] = useState<AiDiagnosisResponse | null>(null);
  // Backend (Gemini hoặc mô hình tự train) từ chối chẩn đoán: ảnh / mô tả không hợp lệ hoặc mô tả không liên quan
  const aiRejected = Boolean(
    aiResult?.invalidImage ||
    aiResult?.invalidDescription ||
    aiResult?.diagnosedIssue?.toLowerCase().includes('không liên quan'),
  );
  const [isRecordingVoice, setIsRecordingVoice] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [isTranscribingVoice, setIsTranscribingVoice] = useState(false);
  const [aiAppliedModal, setAiAppliedModal] = useState<{ visible: boolean; label: string }>({ visible: false, label: '' });

  const [showConsentModal, setShowConsentModal] = useState(false);
  const pendingAiActionRef = useRef<(() => void) | null>(null);

  const checkConsentAndProceed = async (action: () => void) => {
    const hasConsent = await getAiConsentStatus();
    if (hasConsent) {
      action();
    } else {
      pendingAiActionRef.current = action;
      setShowConsentModal(true);
    }
  };

  const handleAcceptConsent = async () => {
    await setAiConsentStatus(true);
    setShowConsentModal(false);
    if (pendingAiActionRef.current) {
      const act = pendingAiActionRef.current;
      pendingAiActionRef.current = null;
      act();
    }
  };

  const handleDeclineConsent = async () => {
    await setAiConsentStatus(false);
    setShowConsentModal(false);
    pendingAiActionRef.current = null;
    Alert.alert(
      'Từ chối chia sẻ dữ liệu',
      'Bạn đã chọn không gửi dữ liệu tới AI. Bạn vẫn có thể nhập mô tả và chọn loại sự cố xe thủ công.',
      [{ text: 'Đã hiểu' }]
    );
  };

  const recorderRef = useRef<any>(null);
  const recordingStartTimeRef = useRef<number>(0);
  const recordingTimerRef = useRef<any>(null);
  const isRecordingVoiceRef = useRef(false);
  const stopVoiceRecordingRef = useRef<(autoStopped?: boolean) => Promise<void>>(async () => {});
  const isGoingNextStepRef = useRef(false);
  const lastResetKeyRef = useRef<string | null>(null);
  const [confirmModal, setConfirmModal] = useState<{
    visible: boolean;
    type: AlertType;
    title: string;
    message: string;
    confirmText?: string;
    cancelText?: string;
    onConfirm?: () => void;
  }>({
    visible: false,
    type: 'info',
    title: '',
    message: '',
  });
  const closeConfirmModal = () => setConfirmModal((prev) => ({ ...prev, visible: false }));

  // Hàm dọn sạch toàn bộ form về trạng thái trống ban đầu
  const resetAll = useCallback(() => {
    setVehicle(null);
    setSelectedVehicleId(null);
    setPlate('');
    setCustomModel('');
    setPhotos([]);
    setPhotoStatus({});
    uploadedRef.current = {};
    setIssue(null);
    setNote('');
    setAiSymptom('');
    setAiResult(null);
    if (recordingTimerRef.current) {
      clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = null;
    }
    isRecordingVoiceRef.current = false;
    setRecordingSeconds(0);
    setIsRecordingVoice(false);
    setIsTranscribingVoice(false);
    setAiAppliedModal({ visible: false, label: '' });
  }, []);

  useEffect(() => {
    return () => {
      if (recordingTimerRef.current) {
        clearInterval(recordingTimerRef.current);
        recordingTimerRef.current = null;
      }
      isRecordingVoiceRef.current = false;
      if (recorderRef.current) {
        try {
          recorderRef.current.stop?.();
        } catch {}
        recorderRef.current = null;
      }
    };
  }, []);

  // Khi có resetKey mới từ luồng đặt cứu hộ -> tự động dọn sạch form hoặc điền dữ liệu từ AI
  useEffect(() => {
    if (params.resetKey && params.resetKey !== lastResetKeyRef.current) {
      lastResetKeyRef.current = params.resetKey;
      resetAll();

      if (params.prefilledVehicle === 'CAR' || params.prefilledVehicle === 'MOTORBIKE') {
        setVehicle(params.prefilledVehicle);
        const vehId = params.prefilledVehicleId ? parseInt(params.prefilledVehicleId, 10) : NaN;
        if (!Number.isNaN(vehId)) {
          setSelectedVehicleId(vehId);
        } else if (params.prefilledModel) {
          setCustomModel(params.prefilledModel);
        }
      }
      if (params.prefilledIssue) {
        // AI có thể trả mã ngoài danh sách -> rơi về "Khác" thay vì để trống
        const known = ISSUES.some((i) => i.key === params.prefilledIssue);
        setIssue(known ? (params.prefilledIssue as IssueKey) : 'OTHER');
      }
      if (params.prefilledNote) {
        setNote(params.prefilledNote);
      }
      // Ô mô tả cho AI: mô tả gốc của khách (màn chẩn đoán AI), không có thì lấy ghi chú (trợ lý chat)
      const symptom = params.prefilledSymptom ?? params.prefilledNote;
      if (symptom) {
        setAiSymptom(symptom);
      }
      // Từ màn chẩn đoán AI: giữ nguyên ảnh + khung kết quả chẩn đoán
      try {
        const prefilledPhotos: { uri: string; url: string }[] = params.prefilledPhotos
          ? JSON.parse(params.prefilledPhotos)
          : [];
        prefilledPhotos.forEach((p) => {
          uploadedRef.current[p.uri] = p.url;
        });
        if (prefilledPhotos.length > 0) {
          setPhotos(prefilledPhotos.map((p) => p.uri).slice(0, MAX_PHOTOS));
        }
        if (params.prefilledAi) {
          setAiResult(JSON.parse(params.prefilledAi) as AiDiagnosisResponse);
        }
      } catch (e) {
        console.warn('[rescue-describe] Không đọc được kết quả chẩn đoán AI chuyển sang:', e);
      }
    }
  }, [
    params.resetKey,
    params.prefilledVehicle,
    params.prefilledVehicleId,
    params.prefilledModel,
    params.prefilledIssue,
    params.prefilledNote,
    params.prefilledSymptom,
    params.prefilledAi,
    params.prefilledPhotos,
    resetAll,
  ]);

  // Khi người dùng thoát ra trang chủ hoặc rời khỏi màn hình này -> tự động làm sạch form
  useFocusEffect(
    useCallback(() => {
      isGoingNextStepRef.current = false;
      return () => {
        // Chỉ dọn dẹp nếu người dùng KHÔNG chuyển tiếp sang bước 3 (chọn gara)
        if (!isGoingNextStepRef.current) {
          resetAll();
        }
      };
    }, [resetAll])
  );

  const handleBack = () => {
    resetAll();
    router.back();
  };

  const stopVoiceRecording = async (autoStopped = false) => {
    if (!isRecordingVoiceRef.current) return;
    isRecordingVoiceRef.current = false;

    if (recordingTimerRef.current) {
      clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = null;
    }

    if (autoStopped) {
      Alert.alert(
        'Đã đạt giới hạn 60 giây',
        'Hệ thống đã tự động dừng ghi âm và đang nhận diện đoạn thoại vừa thu.'
      );
    }

    try {
      const duration = Date.now() - (recordingStartTimeRef.current || 0);
      setIsTranscribingVoice(true);
      setIsRecordingVoice(false);
      setRecordingSeconds(0);
      const rec = recorderRef.current;
      if (rec) {
        await rec.stop();
        const uri = rec.uri;
        recorderRef.current = null;

        // Khôi phục audio mode sau khi ghi âm
        try {
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          const expoAudio = require('expo-audio');
          const setAudioModeFn = expoAudio?.setAudioModeAsync || expoAudio?.AudioModule?.setAudioModeAsync;
          if (setAudioModeFn) {
            await setAudioModeFn({ allowsRecording: false });
          }
        } catch (modeErr) {}

        // Nếu bấm quá nhanh (< 1.2 giây), không gửi lên server để tránh gửi file rỗng / tiếng ồn
        if (duration < 1200) {
          setIsTranscribingVoice(false);
          Alert.alert(
            'Chưa nghe rõ giọng nói',
            'Thời gian ghi âm quá ngắn. Bạn vui lòng bấm mic, nói rõ tình trạng xe rồi bấm dừng nhé.'
          );
          return;
        }

        if (uri) {
          const text = await aiApi.transcribeVoice(uri);
          if (text && text.trim()) {
            // Ghi âm lần mới sẽ thay thế nội dung cũ để tránh cộng dồn câu nói nhầm trước đó vào prompt AI
            setAiSymptom(text.trim());
            setAiResult(null);
          } else {
            Alert.alert(
              'Không nhận diện được',
              'Chưa nghe rõ giọng nói của bạn. Vui lòng nói to, rõ ràng hơn và thử lại nhé.'
            );
          }
        }
      }
    } catch (e: any) {
      console.error('Lỗi nhận diện giọng nói:', e);
      Alert.alert(
        'Lỗi nhận diện giọng nói',
        e?.response?.data?.message || e?.message || 'Không thể chuyển giọng nói thành văn bản. Vui lòng thử lại.'
      );
    } finally {
      setIsTranscribingVoice(false);
      setRecordingSeconds(0);
    }
  };
  stopVoiceRecordingRef.current = stopVoiceRecording;

  const toggleVoiceRecording = async () => {
    if (isTranscribingVoice) return;
    if (isRecordingVoiceRef.current) {
      await stopVoiceRecording(false);
    } else {
      checkConsentAndProceed(async () => {
        try {
          // Tải động expo-audio an toàn
          let expoAudio: any = null;
          try {
            // eslint-disable-next-line @typescript-eslint/no-require-imports
            expoAudio = require('expo-audio');
          } catch (loadErr) {
            console.warn('Không tải được expo-audio:', loadErr);
          }

          const requestPermFn =
            expoAudio?.requestRecordingPermissionsAsync ||
            expoAudio?.AudioModule?.requestRecordingPermissionsAsync;

          if (requestPermFn) {
            const perm = await requestPermFn();
            if (perm && !perm.granted) {
              Alert.alert('Cần quyền Micro', 'Vui lòng cho phép quyền truy cập Micro trong Cài đặt để nói sự cố xe.');
              return;
            }
          }

          // BẮT BUỘC TRÊN iOS: Kích hoạt allowsRecording trước khi gọi record()
          const setAudioModeFn = expoAudio?.setAudioModeAsync || expoAudio?.AudioModule?.setAudioModeAsync;
          if (setAudioModeFn) {
            await setAudioModeFn({
              allowsRecording: true,
              playsInSilentMode: true,
            });
          }

          const preset = expoAudio?.RecordingPresets?.HIGH_QUALITY || {};
          const AudioRecorderCls =
            expoAudio?.AudioModule?.AudioRecorder ||
            expoAudio?.AudioRecorder ||
            expoAudio?.default?.AudioModule?.AudioRecorder;

          if (!AudioRecorderCls) {
            Alert.alert(
              'Nhập bằng giọng nói',
              'Không tìm thấy mô-đun ghi âm trên thiết bị này. Bạn có thể chọn nhanh các mẫu câu gợi ý hoặc nhập văn bản.'
            );
            return;
          }

          const rec = new AudioRecorderCls(preset);
          if (rec.prepareToRecordAsync) {
            await rec.prepareToRecordAsync();
          }
          rec.record();
          recorderRef.current = rec;
          recordingStartTimeRef.current = Date.now();
          isRecordingVoiceRef.current = true;
          setRecordingSeconds(0);
          setIsRecordingVoice(true);

          // Tự động dừng và nhận diện khi chạm giới hạn 60 giây
          if (recordingTimerRef.current) clearInterval(recordingTimerRef.current);
          recordingTimerRef.current = setInterval(() => {
            setRecordingSeconds((prev) => {
              const next = prev + 1;
              if (next >= MAX_RECORDING_SECONDS) {
                if (recordingTimerRef.current) {
                  clearInterval(recordingTimerRef.current);
                  recordingTimerRef.current = null;
                }
                setTimeout(() => {
                  stopVoiceRecordingRef.current(true);
                }, 0);
                return MAX_RECORDING_SECONDS;
              }
              return next;
            });
          }, 1000);
        } catch (e: any) {
          console.error('Lỗi khởi động ghi âm:', e);
          Alert.alert('Không thể ghi âm', e?.message || 'Vui lòng kiểm tra quyền micro trên thiết bị hoặc thử lại.');
        }
      });
    }
  };

  // Nạp xe đã lưu của khách (kèm ảnh thật). Chưa có → chỉ hiện ô nhập nhanh.
  const loadVehicles = async () => {
    try {
      setVehLoading(true);
      setVehError(false);
      const list = await customerVehicleApi.mine();
      console.log('[customer-vehicles] loaded', list.length, list);
      setSavedVehicles(list);
    } catch (e: any) {
      console.warn('[customer-vehicles] load failed', e?.response?.status, e?.message);
      setVehError(true);
    } finally {
      setVehLoading(false);
    }
  };

  useEffect(() => {
    loadVehicles();
    rescueApi
      .checkDepositRequirement()
      .then((res) => setDepositCheck(res))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [depositCheck, setDepositCheck] = useState<CheckDepositStatusDto | null>(null);
  const [showAddVehicleModal, setShowAddVehicleModal] = useState(false);

  const savedList = vehicle ? savedVehicles.filter((v) => v.vehicleType === vehicle) : [];

  const pickVehicleType = (key: VehicleKey) => {
    setVehicle(key);
    // Tự động chọn xe mặc định của loại đó nếu có
    const matching = savedVehicles.filter((v) => v.vehicleType === key);
    const defaultVeh = matching.find((v) => v.isDefault);
    setSelectedVehicleId(defaultVeh ? defaultVeh.id : null);
    setCustomModel('');
    setAiResult(null);
  };

  const pickSavedVehicle = (id: number) => {
    setSelectedVehicleId((cur) => (cur === id ? null : id));
    setPlate('');
    setCustomModel('');
    setAiResult(null);
  };

  const handleVehicleAdded = (newV: CustomerVehicleDto) => {
    setSavedVehicles((prev) => [newV, ...prev]);
    if (vehicle === newV.vehicleType) {
      setSelectedVehicleId(newV.id);
    } else {
      setVehicle(newV.vehicleType);
      setSelectedVehicleId(newV.id);
    }
    setCustomModel('');
    setAiResult(null);
  };

  // Kích hoạt AI phân tích sự cố
  const runAiDiagnosis = async () => {
    if (!vehicle) {
      Alert.alert('Chưa chọn loại xe', 'Vui lòng chọn loại xe (Xe máy hoặc Ô tô) trước khi chẩn đoán.');
      return;
    }
    const promptSymptom = aiSymptom.trim() || note.trim();
    if (!promptSymptom && photos.length === 0) {
      Alert.alert('Cần thêm thông tin', 'Vui lòng nhập mô tả triệu chứng hoặc thêm ít nhất 1 ảnh xe / đèn taplo để AI phân tích.');
      return;
    }

    checkConsentAndProceed(async () => {
      const selectedVeh = savedList.find((v) => v.id === selectedVehicleId);
      const modelName = selectedVeh
        ? [selectedVeh.brand, selectedVeh.model].filter(Boolean).join(' ')
        : customModel.trim() || (vehicle === 'CAR' ? 'Ô tô' : 'Xe máy');

      try {
        setAiLoading(true);

        // Đảm bảo ảnh được tải lên máy chủ trước để Backend nạp dữ liệu ảnh thật cho Gemini phân tích
        const uploadedUrls: string[] = [];
        for (const uri of photos) {
          if (uri.startsWith('http://') || uri.startsWith('https://') || uri.startsWith('/uploads/') || uri.startsWith('/api/upload/')) {
            uploadedUrls.push(uri);
          } else if (uploadedRef.current[uri]) {
            uploadedUrls.push(uploadedRef.current[uri]);
          } else {
            try {
              setPhotoStatus((s) => ({ ...s, [uri]: 'uploading' }));
              const uploadedUrl = await rescueApi.uploadPhoto(uri);
              if (uploadedUrl) {
                uploadedRef.current[uri] = uploadedUrl;
                uploadedUrls.push(uploadedUrl);
                setPhotoStatus((s) => ({ ...s, [uri]: 'done' }));
              }
            } catch (uploadErr) {
              console.warn('[AI Diagnosis] Lỗi upload ảnh:', uploadErr);
              setPhotoStatus((s) => ({ ...s, [uri]: 'error' }));
            }
          }
        }

        const res = await aiApi.diagnose({
          vehicleType: vehicle,
          vehicleModel: modelName,
          customerVehicleId: selectedVehicleId || undefined,
          lat: params?.lat ? parseFloat(params.lat) : undefined,
          lng: params?.lng ? parseFloat(params.lng) : undefined,
          address: params?.address,
          symptomDescription: promptSymptom,
          photoUrls: uploadedUrls,
        });
        setAiResult(res);
      } catch (e: any) {
        Alert.alert('Chẩn đoán AI', e?.response?.data?.message || 'Không thể kết nối AI. Vui lòng thử lại.');
      } finally {
        setAiLoading(false);
      }
    });
  };

  // Áp dụng kết quả chẩn đoán vào đơn cứu hộ
  const applyAiDiagnosis = () => {
    if (!aiResult) return;
    if (aiResult.suggestedIssueType) {
      setIssue(aiResult.suggestedIssueType as IssueKey);
    }
    if (aiResult.autoFilledNote) {
      setNote(aiResult.autoFilledNote);
    }
    const matchedLabel = ISSUES.find((i) => i.key === aiResult.suggestedIssueType)?.label || aiResult.diagnosedIssue;
    setAiAppliedModal({ visible: true, label: matchedLabel });
  };

  const isAccident = issue === 'ACCIDENT';
  const phoneOk = phone.trim().replace(/\D/g, '').length >= 9;
  const canSend = vehicle !== null && issue !== null && phoneOk;

  const summary = useMemo(() => {
    if (!vehicle || !issue) return 'Chọn loại xe và sự cố để gửi yêu cầu';
    const v = VEHICLES.find((x) => x.key === vehicle)?.label;
    const i = ISSUES.find((x) => x.key === issue)?.label;
    return `${v} · ${i}`;
  }, [vehicle, issue]);

  const takePhoto = async () => {
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) {
      Alert.alert('Cần quyền camera', 'Hãy cấp quyền camera để chụp ảnh xe.');
      return;
    }
    const res = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.6 });
    if (!res.canceled) {
      setPhotos((p) => [...p, res.assets[0].uri].slice(0, MAX_PHOTOS));
      setAiResult(null);
    }
  };

  const pickPhoto = async () => {
    const res = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      quality: 0.6,
      allowsMultipleSelection: true,
      selectionLimit: MAX_PHOTOS - photos.length,
    });
    if (!res.canceled) {
      setPhotos((p) => [...p, ...res.assets.map((a) => a.uri)].slice(0, MAX_PHOTOS));
      setAiResult(null);
    }
  };

  const addPhoto = () => {
    if (photos.length >= MAX_PHOTOS) return;
    Alert.alert('Thêm ảnh xe', 'Chọn nguồn ảnh', [
      { text: 'Chụp ảnh', onPress: takePhoto },
      { text: 'Chọn từ thư viện', onPress: pickPhoto },
      { text: 'Hủy', style: 'cancel' },
    ]);
  };

  const removePhoto = (uri: string) => {
    if (sending) return;
    setPhotos((p) => p.filter((x) => x !== uri));
    setAiResult(null);
  };

  const submit = async () => {
    const lat = params.lat ? parseFloat(params.lat) : NaN;
    const lng = params.lng ? parseFloat(params.lng) : NaN;
    if (Number.isNaN(lat) || Number.isNaN(lng)) {
      Alert.alert('Thiếu vị trí', 'Chưa xác định được vị trí cứu hộ. Vui lòng quay lại bước chọn vị trí.', [
        { text: 'Quay lại', onPress: () => router.back() },
      ]);
      return;
    }
    const urls: string[] = [];
    try {
      setSending(true);

      // Upload từng ảnh, cập nhật trạng thái để hiện tiến trình trên từng ảnh. Ảnh đã tải lên lúc chẩn đoán AI thì dùng lại.
      for (const uri of photos) {
        const cached = uploadedRef.current[uri];
        if (cached) {
          urls.push(cached);
          continue;
        }
        setPhotoStatus((s) => ({ ...s, [uri]: 'uploading' }));
        try {
          const url = await rescueApi.uploadPhoto(uri);
          uploadedRef.current[uri] = url;
          urls.push(url);
          setPhotoStatus((s) => ({ ...s, [uri]: 'done' }));
        } catch {
          setPhotoStatus((s) => ({ ...s, [uri]: 'error' }));
        }
      }

      const issueLabel = ISSUES.find((x) => x.key === issue)?.label ?? '';
      const customVehPart = !selectedVehicleId && customModel.trim() ? ` · Hãng xe: ${customModel.trim()}` : '';
      const notePart = note.trim() ? ` - ${note.trim()}` : '';
      const symptom = `${issueLabel}${customVehPart}${notePart}`.trim();

      if (isPickGarageMode) {
        isGoingNextStepRef.current = true;
        router.push({
          pathname: '/customer/rescue-garage-select',
          params: {
            lat: String(lat),
            lng: String(lng),
            address: params.address || '',
            vehicleType: vehicle!,
            symptom,
            issueType: issue!,
            contactPhone: phone.trim(),
            customerVehicleId: selectedVehicleId ? String(selectedVehicleId) : '',
            photoUrls: JSON.stringify(urls),
          },
        } as any);
        return;
      }

      if (!isPickGarageMode && (!user?.phone || !user?.isPhoneVerified)) {
        setShowPhoneVerifyModal(true);
        return;
      }

      const chosenGarageId = params.garageId ? parseInt(String(params.garageId), 10) : undefined;
      const res = await rescueApi.create({
        vehicleType: vehicle!,
        symptom,
        pickupLat: lat,
        pickupLng: lng,
        pickupAddress: params.address || undefined,
        issueType: issue!,
        contactPhone: phone.trim() || user?.phone || undefined,
        customerVehicleId: selectedVehicleId ?? undefined,
        photoUrls: urls,
        garageId: chosenGarageId,
      });

      resetAll();
      router.replace({ pathname: '/customer/rescue-tracking', params: { id: String(res.id) } } as any);
    } catch (e: any) {
      // Rollback: Xóa các file đã upload nếu lưu đơn thất bại để tránh ảnh mồ côi
      for (const u of urls) {
        rescueApi.deletePhoto(u).catch(() => {});
      }
      uploadedRef.current = {}; // ảnh đã xoá trên máy chủ ⇒ lần gửi lại phải tải lên lại
      const msg = e?.response?.data?.message || e?.message || '';
      if (msg.includes('xác thực số điện thoại')) {
        setShowPhoneVerifyModal(true);
        return;
      }
      // Giữ nguyên nội dung đã nhập, cho thử lại.
      Alert.alert('Không gửi được yêu cầu', msg || 'Vui lòng thử lại.');
    } finally {
      setSending(false);
    }
  };

  const onSend = () => {
    if (!canSend || sending) return;
    if (isPickGarageMode) {
      submit();
      return;
    }
    if (params.garageName) {
      setConfirmModal({
        visible: true,
        type: 'info',
        title: 'Gửi yêu cầu cứu hộ?',
        message: `Yêu cầu sẽ được gửi trực tiếp đến "${params.garageName}". Gara sẽ nhận thông báo và điều thợ tới hỗ trợ bạn ngay.`,
        cancelText: 'Kiểm tra lại',
        confirmText: 'Gửi cho gara',
        onConfirm: submit,
      });
      return;
    }
    setConfirmModal({
      visible: true,
      type: 'info',
      title: 'Gửi yêu cầu cứu hộ?',
      message: 'Hệ thống sẽ tìm gara gần nhất và điều tới vị trí của bạn.',
      cancelText: 'Kiểm tra lại',
      confirmText: 'Gửi ngay',
      onConfirm: submit,
    });
  };

  const stepTotal = rescueStepTotal(params.mode);
  // Khối AI thu gọn mặc định; tự mở khi đã có nội dung (kết quả chuyển từ màn chẩn đoán AI, đang ghi âm...).
  const [aiOpen, setAiOpen] = useState(false);
  const aiExpanded =
    aiOpen || !!aiResult || aiSymptom.trim().length > 0 || isRecordingVoice || isTranscribingVoice || aiLoading;
  // SĐT đã có sẵn từ hồ sơ → thu gọn thành 1 dòng, bấm "Sửa" mới mở ô nhập.
  const [phoneEditing, setPhoneEditing] = useState(false);
  const phoneCollapsed = !phoneEditing && phoneOk && phone.trim() === (user?.phone ?? '').trim();

  // Lý do nút gửi đang khoá — luôn nói rõ cần làm gì tiếp (DS-CMP-02).
  const sendHint = !vehicle
    ? 'Chọn loại xe để tiếp tục'
    : !issue
    ? 'Chọn sự cố để tiếp tục'
    : !phoneOk
    ? 'Nhập số điện thoại để thợ liên lạc với bạn'
    : summary;

  const sendLabel = isPickGarageMode
    ? 'Tiếp theo: chọn gara'
    : params.garageName
    ? `Gửi yêu cầu cho ${params.garageName}`
    : 'Gửi yêu cầu cứu hộ';

  return (
    <View style={styles.root}>
      <StatusBar barStyle="dark-content" />

      <SafeAreaView edges={['top']} style={styles.headerSafe}>
        <StepHeader step={2} total={stepTotal} title="Xe gặp sự cố gì?" onBack={handleBack} backDisabled={sending} />
      </SafeAreaView>

      <KeyboardAvoidingView style={styles.flex1} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView
          contentContainerStyle={styles.body}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        >
          <DepositNotice check={depositCheck} />

          {params.garageName ? (
            <Notice tone="neutral" icon={Store} title={`Gửi thẳng tới gara ${params.garageName}`}>
              Gara nhận thông báo ngay khi bạn gửi yêu cầu.
            </Notice>
          ) : null}

          {/* Loại xe */}
          <View style={styles.section}>
            <Txt variant="heading" accessibilityRole="header">
              Loại xe
            </Txt>
            <View style={styles.vehicleRow}>
              {VEHICLES.map(({ key, label, Icon }) => {
                const active = vehicle === key;
                return (
                  <SelectableCard
                    key={key}
                    selected={active}
                    onPress={() => pickVehicleType(key)}
                    disabled={sending}
                    style={styles.vehicleCard}
                    accessibilityLabel={label}
                  >
                    <Icon size={28} color={active ? C.accent : C.muted} strokeWidth={2} />
                    <Txt variant="heading" style={active ? styles.accentInk : null}>
                      {label}
                    </Txt>
                    <Txt variant="meta" tone="muted">
                      {key === 'MOTORBIKE' ? 'Xe số, tay ga, PKL' : '4–7 chỗ, bán tải'}
                    </Txt>
                  </SelectableCard>
                );
              })}
            </View>
          </View>

          {/* Xe của bạn (xe đã lưu / nhập dòng xe) */}
          {vehicle && (
            <View style={styles.section}>
              <View style={styles.sectionHeadRow}>
                <Txt variant="heading" accessibilityRole="header">
                  Xe của bạn
                </Txt>
                <Button
                  label="Thêm xe"
                  icon={Plus}
                  variant="ghost"
                  size="md"
                  fullWidth={false}
                  onPress={() => setShowAddVehicleModal(true)}
                  disabled={sending}
                />
              </View>

              {vehLoading && (
                <View style={styles.vehStateRow}>
                  <ActivityIndicator size="small" color={C.accent} />
                  <Txt variant="meta" tone="muted">
                    Đang tải xe đã lưu...
                  </Txt>
                </View>
              )}
              {!vehLoading && vehError && (
                <Notice
                  tone="negative"
                  icon={AlertCircle}
                  title="Không tải được xe đã lưu"
                  action={{ label: 'Thử lại', onPress: loadVehicles }}
                />
              )}
              {!vehLoading && !vehError && savedList.length === 0 && (
                <Txt variant="meta" tone="muted">
                  Chưa có {vehicle === 'CAR' ? 'ô tô' : 'xe máy'} đã lưu. Thêm xe để lần sau không phải nhập lại.
                </Txt>
              )}

              {savedList.map((v) => {
                const active = selectedVehicleId === v.id;
                const name = [v.brand, v.model].filter(Boolean).join(' ') || 'Xe của tôi';
                const meta =
                  [v.color ? `Màu ${v.color}` : null, v.year ? `Đời ${v.year}` : null].filter(Boolean).join(' · ') ||
                  'Xe đã lưu';
                return (
                  <SelectableCard
                    key={v.id}
                    selected={active}
                    onPress={() => pickSavedVehicle(v.id)}
                    disabled={sending}
                    style={styles.savedItem}
                    accessibilityLabel={`${name}${v.licensePlate ? `, biển số ${v.licensePlate}` : ''}`}
                  >
                    {v.licensePlate ? (
                      <View style={styles.plate}>
                        <Txt variant="label" num>
                          {v.licensePlate}
                        </Txt>
                      </View>
                    ) : null}
                    <View style={styles.flex1}>
                      <View style={styles.savedNameRow}>
                        <Txt variant="body" numberOfLines={1} style={[styles.semibold, styles.flexShrink]}>
                          {name}
                        </Txt>
                        {v.isDefault ? <StatusPill label="Mặc định" /> : null}
                      </View>
                      <Txt variant="meta" tone="muted" numberOfLines={1}>
                        {meta}
                      </Txt>
                    </View>
                    <Radio selected={active} />
                  </SelectableCard>
                );
              })}

              {selectedVehicleId === null && (
                <View style={styles.fieldGroup}>
                  <Txt variant="label" tone="muted">
                    {savedList.length > 0 ? 'Hoặc nhập dòng xe khác' : 'Dòng xe (không bắt buộc)'}
                  </Txt>
                  <TextInput
                    placeholder={vehicle === 'CAR' ? 'Ví dụ: Toyota Vios, Mazda 3' : 'Ví dụ: Honda Vision, Wave'}
                    placeholderTextColor={C.faint}
                    value={customModel}
                    editable={!sending}
                    onChangeText={(text) => {
                      setCustomModel(text);
                      if (aiResult) setAiResult(null);
                    }}
                    style={styles.input}
                    accessibilityLabel="Dòng xe"
                  />
                </View>
              )}
            </View>
          )}

          {/* Sự cố */}
          <View style={styles.section}>
            <Txt variant="heading" accessibilityRole="header">
              Sự cố
            </Txt>
            <View style={styles.issueGrid} accessibilityRole="radiogroup">
              {ISSUES.map(({ key, label, Icon, danger }) => {
                const active = issue === key;
                const iconColor = active ? (danger ? C.negative : C.accent) : C.muted;
                return (
                  <SelectableCard
                    key={key}
                    selected={active}
                    danger={danger}
                    onPress={() => setIssue(key)}
                    disabled={sending}
                    style={styles.issueChip}
                    accessibilityLabel={label}
                  >
                    <Icon size={22} color={iconColor} strokeWidth={2.2} />
                    <Txt
                      variant="body"
                      numberOfLines={1}
                      style={[
                        styles.semibold,
                        styles.flexShrink,
                        active ? (danger ? styles.negativeInk : styles.accentInk) : null,
                      ]}
                    >
                      {label}
                    </Txt>
                  </SelectableCard>
                );
              })}
            </View>

            {isAccident && (
              <Notice
                tone="negative"
                icon={AlertTriangle}
                title="Có người bị thương?"
                action={{ label: 'Gọi cấp cứu 115', icon: PhoneCall, onPress: () => Linking.openURL('tel:115') }}
              >
                Hãy gọi cấp cứu 115 ngay, trước khi chờ cứu hộ.
              </Notice>
            )}
          </View>

          {/* Số điện thoại liên hệ */}
          <View style={styles.section}>
            <Txt variant="heading" accessibilityRole="header">
              Số điện thoại liên hệ
            </Txt>
            {phoneCollapsed ? (
              <View style={styles.phoneRow}>
                <Phone size={20} color={C.muted} strokeWidth={2.2} />
                <Txt variant="heading" num style={styles.flex1}>
                  {phone}
                </Txt>
                <Button
                  label="Sửa"
                  variant="ghost"
                  size="md"
                  fullWidth={false}
                  onPress={() => setPhoneEditing(true)}
                  disabled={sending}
                  accessibilityLabel="Sửa số điện thoại liên hệ"
                />
              </View>
            ) : (
              <View style={[styles.phoneField, !phoneOk && phone.length > 0 && styles.fieldError]}>
                <Phone size={20} color={C.muted} strokeWidth={2.2} />
                <TextInput
                  placeholder="Số điện thoại để thợ gọi cho bạn"
                  placeholderTextColor={C.faint}
                  value={phone}
                  onChangeText={setPhone}
                  editable={!sending}
                  style={styles.phoneInput}
                  keyboardType="phone-pad"
                  accessibilityLabel="Số điện thoại liên hệ"
                />
              </View>
            )}
          </View>

          {/* Ảnh hiện trường — gửi kèm yêu cầu, AI cũng dùng để chẩn đoán */}
          <View style={styles.section}>
            <View style={styles.sectionHeadRow}>
              <Txt variant="heading" accessibilityRole="header">
                Ảnh hiện trường
              </Txt>
              <Txt variant="meta" tone="muted" num>
                {photos.length > 0 ? `${photos.length}/${MAX_PHOTOS} ảnh` : 'Không bắt buộc'}
              </Txt>
            </View>
            <View style={styles.photosRow}>
              {photos.map((uri) => {
                const st = photoStatus[uri];
                return (
                  <View key={uri} style={[styles.thumbWrap, st === 'error' && styles.thumbError]}>
                    <Image source={{ uri }} style={styles.thumb} />
                    {st === 'uploading' && (
                      <View style={styles.thumbOverlay}>
                        <ActivityIndicator color={C.onFill} />
                      </View>
                    )}
                    {st === 'error' && (
                      <View style={styles.thumbErrorTag}>
                        <Txt variant="label" style={styles.negativeInk}>
                          Lỗi tải
                        </Txt>
                      </View>
                    )}
                    <Pressable
                      style={styles.thumbRemove}
                      onPress={() => removePhoto(uri)}
                      disabled={sending}
                      hitSlop={12}
                      accessibilityRole="button"
                      accessibilityLabel="Xóa ảnh"
                    >
                      <X size={14} color={C.onFill} strokeWidth={3} />
                    </Pressable>
                  </View>
                );
              })}
              {photos.length < MAX_PHOTOS && (
                <Pressable
                  style={({ pressed }) => [styles.addPhoto, pressed && styles.pressed]}
                  onPress={addPhoto}
                  disabled={sending}
                  accessibilityRole="button"
                  accessibilityLabel="Chụp hoặc thêm ảnh xe"
                >
                  <Camera size={22} color={C.muted} strokeWidth={2.2} />
                  <Txt variant="label" tone="muted">
                    Thêm ảnh
                  </Txt>
                </Pressable>
              )}
            </View>
          </View>

          {/* Nhờ AI đoán lỗi — thu gọn mặc định */}
          <View style={styles.aiCard}>
            <Pressable
              onPress={() => setAiOpen((o) => !o)}
              style={styles.aiHead}
              accessibilityRole="button"
              accessibilityState={{ expanded: aiExpanded }}
              accessibilityLabel="Chưa rõ xe hỏng gì? Nhờ AI đoán"
            >
              <Sparkles size={22} color={C.accent} strokeWidth={2.2} />
              <View style={styles.flex1}>
                <Txt variant="heading">Chưa rõ xe hỏng gì?</Txt>
                <Txt variant="meta" tone="muted">
                  Nói hoặc gõ triệu chứng, AI đoán lỗi giúp bạn
                </Txt>
              </View>
              {aiExpanded ? (
                <ChevronUp size={22} color={C.muted} strokeWidth={2.2} />
              ) : (
                <ChevronDown size={22} color={C.muted} strokeWidth={2.2} />
              )}
            </Pressable>

            {aiExpanded && (
              <View style={styles.aiBody}>
                <Button
                  label={
                    isTranscribingVoice
                      ? 'Đang nhận diện giọng nói...'
                      : isRecordingVoice
                      ? `Dừng ghi âm (${recordingSeconds}/${MAX_RECORDING_SECONDS} giây)`
                      : 'Nói triệu chứng'
                  }
                  icon={isRecordingVoice ? MicOff : Mic}
                  variant={isRecordingVoice ? 'danger' : 'secondary'}
                  busy={isTranscribingVoice}
                  onPress={toggleVoiceRecording}
                  disabled={sending}
                />

                <View>
                  <TextInput
                    placeholder="Ví dụ: bấm đề tạch tạch rồi tắt, còi yếu"
                    placeholderTextColor={C.faint}
                    value={aiSymptom}
                    editable={!sending}
                    onChangeText={(text) => {
                      setAiSymptom(text);
                      if (aiResult) setAiResult(null);
                    }}
                    style={[styles.input, styles.multiline, aiSymptom.trim().length > 0 && styles.inputWithClear]}
                    multiline
                    textAlignVertical="top"
                    accessibilityLabel="Mô tả triệu chứng cho AI"
                  />
                  {aiSymptom.trim().length > 0 && (
                    <Pressable
                      onPress={() => {
                        setAiSymptom('');
                        if (aiResult) setAiResult(null);
                      }}
                      hitSlop={10}
                      style={styles.clearBtn}
                      accessibilityRole="button"
                      accessibilityLabel="Xóa mô tả triệu chứng"
                    >
                      <X size={18} color={C.muted} strokeWidth={2.4} />
                    </Pressable>
                  )}
                </View>

                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.sampleRow}
                  keyboardShouldPersistTaps="handled"
                >
                  {[
                    'Chết máy, bấm đề tạch tạch',
                    'Cán đinh, xì hết hơi',
                    'Bốc khói, có mùi khét',
                    'Hết xăng, xe khựng tắt máy',
                  ].map((phrase) => (
                    <Pressable
                      key={phrase}
                      style={({ pressed }) => [styles.sampleChip, pressed && styles.pressed]}
                      onPress={() => {
                        setAiSymptom(phrase);
                        if (aiResult) setAiResult(null);
                      }}
                      accessibilityRole="button"
                    >
                      <Txt variant="label">{phrase}</Txt>
                    </Pressable>
                  ))}
                </ScrollView>

                <Button
                  label="Chẩn đoán với AI"
                  icon={Sparkles}
                  variant="secondary"
                  busy={aiLoading}
                  busyLabel="AI đang phân tích..."
                  onPress={runAiDiagnosis}
                  disabled={isRecordingVoice || sending}
                />

                {aiResult && (
                  <View style={styles.aiResult}>
                    <View style={styles.aiResultHead}>
                      <View style={styles.flex1}>
                        <Txt variant="meta" tone="muted">
                          AI dự đoán
                        </Txt>
                        <Txt variant="heading">{aiResult.diagnosedIssue}</Txt>
                      </View>
                      <StatusPill
                        tone={
                          aiResult.severity === 'NGUY_HIEM'
                            ? 'negative'
                            : aiResult.severity === 'CANH_BAO'
                            ? 'warning'
                            : 'positive'
                        }
                        label={
                          aiResult.severity === 'NGUY_HIEM'
                            ? 'Nguy hiểm'
                            : aiResult.severity === 'CANH_BAO'
                            ? 'Cảnh báo'
                            : 'Sự cố nhẹ'
                        }
                      />
                    </View>

                    <View style={styles.confWrap}>
                      <View style={styles.confRow}>
                        <Txt variant="meta" tone="muted" num>
                          Độ tin cậy {aiResult.confidenceScore ?? 85}%
                        </Txt>
                        {aiResult.suggestedService ? (
                          <Txt variant="meta" tone="muted" numberOfLines={1} style={styles.flexShrink}>
                            Gợi ý: {aiResult.suggestedService}
                          </Txt>
                        ) : null}
                      </View>
                      <View style={styles.confTrack}>
                        <View
                          style={[
                            styles.confFill,
                            { width: `${Math.min(100, Math.max(10, aiResult.confidenceScore ?? 85))}%` },
                          ]}
                        />
                      </View>
                    </View>

                    {/* Ảnh / mô tả không liên quan hoặc độ tin cậy < 40% → chỉ hiện 1 ô cảnh báo và ẩn nút Áp dụng */}
                    {(() => {
                      const issueLower = (aiResult.diagnosedIssue || '').toLowerCase();
                      const isLowConfidenceOrInvalid =
                        aiRejected ||
                        Boolean(aiResult.invalidImage) ||
                        Boolean(aiResult.invalidDescription) ||
                        Boolean(aiResult.multipleVehicleTypesInPhotos) ||
                        Boolean(aiResult.hasIrrelevantPhotoInBatch) ||
                        (aiResult.confidenceScore != null && aiResult.confidenceScore < 40) ||
                        issueLower.includes('không liên quan') ||
                        issueLower.includes('không hợp lệ') ||
                        issueLower.includes('không gửi ảnh khác') ||
                        issueLower.includes('không phát hiện dấu hiệu hư hỏng');

                      return (
                        <>
                          {isLowConfidenceOrInvalid ? (
                            <Notice
                              tone="warning"
                              icon={AlertTriangle}
                              title={
                                issueLower.includes('tạm bận')
                                  ? 'AI đọc ảnh tạm bận'
                                  : issueLower.includes('ảnh và mô tả không khớp')
                                  ? 'Ảnh và mô tả không khớp cùng một loại xe'
                                  : aiResult.hasIrrelevantPhotoInBatch || issueLower.includes('không gửi ảnh khác')
                                  ? 'Chỉ gửi ảnh xe đang gặp sự cố'
                                  : aiResult.multipleVehicleTypesInPhotos
                                  ? 'Chỉ gửi ảnh của một xe'
                                  : aiResult.noDamageDetectedInPhoto && aiResult.invalidImage
                                  ? 'Chưa thấy dấu hiệu hư hỏng trong ảnh'
                                  : aiResult.invalidImage
                                  ? 'Ảnh không hợp lệ'
                                  : aiResult.invalidDescription
                                  ? 'Mô tả không hợp lệ'
                                  : 'AI chưa chắc xe gặp sự cố gì'
                              }
                            >
                              {/* Ca bị từ chối có sẵn lời nhắc chụp lại / sửa mô tả. ML chỉ "chưa chắc" thì lời khuyên là
                                  của nhãn sự cố, không hợp ô này → dùng câu mặc định */}
                              {`${
                                ((aiRejected || aiResult.diagnosisSource !== 'ML') && aiResult.emergencyAdvice) ||
                                'Chụp cận cảnh bộ phận bị hỏng hoặc mô tả rõ triệu chứng hơn.'
                              } Bạn cũng có thể tự chọn sự cố ở phía trên.`}
                            </Notice>
                          ) : aiResult.emergencyAdvice ? (
                            <Notice tone={aiResult.severity === 'NGUY_HIEM' ? 'negative' : 'neutral'} icon={ShieldAlert}>
                              {aiResult.emergencyAdvice}
                            </Notice>
                          ) : null}

                          {aiResult.troubleshootingSteps && aiResult.troubleshootingSteps.length > 0 ? (
                            <View style={styles.stepsBox}>
                              <Txt variant="label">Kiểm tra nhanh tại chỗ</Txt>
                              {aiResult.troubleshootingSteps.map((step, idx) => (
                                <View key={idx} style={styles.stepRow}>
                                  <CheckCircle2 size={16} color={C.muted} strokeWidth={2.2} style={styles.stepIcon} />
                                  <Txt variant="meta" style={styles.flex1}>
                                    {step}
                                  </Txt>
                                </View>
                              ))}
                            </View>
                          ) : null}

                          {!isLowConfidenceOrInvalid && (
                            <Button
                              label="Áp dụng vào yêu cầu"
                              icon={CheckCircle2}
                              variant="secondary"
                              onPress={applyAiDiagnosis}
                              disabled={sending}
                            />
                          )}
                        </>
                      );
                    })()}
                  </View>
                )}
              </View>
            )}
          </View>

          {/* Ghi chú cho thợ */}
          <View style={styles.section}>
            <View style={styles.sectionHeadRow}>
              <Txt variant="heading" accessibilityRole="header">
                Ghi chú cho thợ
              </Txt>
              <Txt variant="meta" tone="muted" num>
                {note.length}/{NOTE_MAX}
              </Txt>
            </View>
            <TextInput
              placeholder="Ví dụ: xe ở ngã tư, đã dắt vào lề, cần mang kích nâng"
              placeholderTextColor={C.faint}
              value={note}
              editable={!sending}
              onChangeText={(t) => t.length <= NOTE_MAX && setNote(t)}
              style={[styles.input, styles.multiline]}
              multiline
              textAlignVertical="top"
              accessibilityLabel="Ghi chú cho thợ cứu hộ"
            />
          </View>
        </ScrollView>
      </KeyboardAvoidingView>

      <StickyActionBar hint={sendHint} hintTone={canSend ? 'muted' : 'warning'}>
        <Button
          label={sendLabel}
          icon={isPickGarageMode ? undefined : Siren}
          iconRight={isPickGarageMode ? ChevronRight : undefined}
          onPress={onSend}
          disabled={!canSend}
          busy={sending}
          busyLabel={isPickGarageMode ? 'Đang chuẩn bị...' : 'Đang gửi...'}
        />
      </StickyActionBar>

      {/* Thông báo đã áp dụng chẩn đoán AI */}
      <Modal
        visible={aiAppliedModal.visible}
        transparent
        animationType="fade"
        onRequestClose={() => setAiAppliedModal({ visible: false, label: '' })}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <CheckCircle2 size={32} color={C.positive} strokeWidth={2.2} />
            <Txt variant="title" align="center">
              Đã áp dụng chẩn đoán AI
            </Txt>
            <Txt variant="body" tone="muted" align="center">
              Đã chọn sự cố <Text style={styles.modalHighlight}>{aiAppliedModal.label}</Text> và cập nhật ghi chú cho thợ
              cứu hộ.
            </Txt>
            <Button label="Đã hiểu" onPress={() => setAiAppliedModal({ visible: false, label: '' })} />
          </View>
        </View>
      </Modal>

      {/* Modal Thêm phương tiện mới trực tiếp khi tạo đơn */}
      <AddVehicleModal
        visible={showAddVehicleModal}
        onClose={() => setShowAddVehicleModal(false)}
        onSuccess={handleVehicleAdded}
        initialVehicleType={vehicle || 'MOTORBIKE'}
      />

      {/* MODAL XIN PHÉP CHIA SẺ DỮ LIỆU VỚI AI (Apple Guideline 5.1.1 & 5.1.2) */}
      <AiConsentModal
        visible={showConsentModal}
        onAccept={handleAcceptConsent}
        onDecline={handleDeclineConsent}
        onViewPrivacyPolicy={() => {
          setShowConsentModal(false);
          router.push('/privacy-policy' as any);
        }}
      />

      <CustomAlert
        visible={confirmModal.visible}
        type={confirmModal.type}
        title={confirmModal.title}
        message={confirmModal.message}
        confirmText={confirmModal.confirmText}
        cancelText={confirmModal.cancelText}
        onCancel={closeConfirmModal}
        onClose={closeConfirmModal}
        onConfirm={() => {
          const action = confirmModal.onConfirm;
          closeConfirmModal();
          action?.();
        }}
      />

      <PhoneVerificationModal
        visible={showPhoneVerifyModal}
        initialPhone={phone.trim()}
        onClose={() => setShowPhoneVerifyModal(false)}
        onSuccess={() => {
          setShowPhoneVerifyModal(false);
          submit();
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.ground },
  flex1: { flex: 1 },
  flexShrink: { flexShrink: 1 },
  semibold: { fontWeight: '600' },
  accentInk: { color: C.accentInk },
  negativeInk: { color: C.negativeInk },
  pressed: { backgroundColor: C.sunken },

  headerSafe: { backgroundColor: C.surface },
  body: { padding: LAYOUT.gutter, paddingBottom: S.xxl, gap: LAYOUT.sectionGap },
  section: { gap: S.md },
  sectionHeadRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: S.sm,
    minHeight: HIT.min,
  },

  /* Loại xe */
  vehicleRow: { flexDirection: 'row', gap: S.md },
  vehicleCard: { flex: 1, gap: S.xs, paddingVertical: S.lg },

  /* Xe đã lưu */
  vehStateRow: { flexDirection: 'row', alignItems: 'center', gap: S.sm, minHeight: HIT.min },
  savedItem: { flexDirection: 'row', alignItems: 'center', gap: S.md, minHeight: 64 },
  plate: {
    borderWidth: 1.5,
    borderColor: C.ink,
    borderRadius: 6,
    paddingHorizontal: S.sm,
    paddingVertical: 2,
    backgroundColor: C.surface,
  },
  savedNameRow: { flexDirection: 'row', alignItems: 'center', gap: S.sm },
  fieldGroup: { gap: S.sm },
  input: {
    ...INPUT_TEXT,
    backgroundColor: C.surface,
    borderWidth: 1.5,
    borderColor: C.border,
    borderRadius: R.field,
    paddingHorizontal: S.md,
    paddingVertical: S.md,
    minHeight: 52,
  },
  multiline: { minHeight: 96 },
  inputWithClear: { paddingRight: HIT.min },
  clearBtn: {
    position: 'absolute',
    top: S.xs,
    right: S.xs,
    width: HIT.min,
    height: HIT.min,
    alignItems: 'center',
    justifyContent: 'center',
  },

  /* Sự cố */
  issueGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: S.sm + 2 },
  issueChip: {
    flexGrow: 1,
    flexBasis: '45%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.sm + 2,
    minHeight: 56,
  },

  /* SĐT */
  phoneRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.md,
    backgroundColor: C.surface,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: R.field,
    paddingLeft: S.md,
    paddingRight: S.xs,
    minHeight: 56,
  },
  phoneField: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: S.md,
    backgroundColor: C.surface,
    borderWidth: 1.5,
    borderColor: C.border,
    borderRadius: R.field,
    paddingHorizontal: S.md,
    minHeight: 56,
  },
  fieldError: { borderColor: C.negative },
  phoneInput: { flex: 1, ...INPUT_TEXT, ...NUM, paddingVertical: S.md },

  /* Ảnh */
  photosRow: { flexDirection: 'row', flexWrap: 'wrap', gap: S.md },
  thumbWrap: {
    width: 88,
    height: 88,
    borderRadius: R.field,
    overflow: 'hidden',
    borderWidth: 1.5,
    borderColor: C.border,
  },
  thumbError: { borderColor: C.negative },
  thumb: { width: '100%', height: '100%' },
  thumbOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: C.scrim,
    alignItems: 'center',
    justifyContent: 'center',
  },
  thumbErrorTag: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: C.negativeBg,
    alignItems: 'center',
    paddingVertical: 2,
  },
  thumbRemove: {
    position: 'absolute',
    top: S.xs,
    right: S.xs,
    width: 28,
    height: 28,
    borderRadius: R.pill,
    backgroundColor: C.scrim,
    alignItems: 'center',
    justifyContent: 'center',
  },
  addPhoto: {
    width: 88,
    height: 88,
    borderRadius: R.field,
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: C.borderStrong,
    backgroundColor: C.surface,
    alignItems: 'center',
    justifyContent: 'center',
    gap: S.xs,
  },

  /* AI */
  aiCard: { backgroundColor: C.surface, borderWidth: 1, borderColor: C.border, borderRadius: R.card },
  aiHead: { flexDirection: 'row', alignItems: 'center', gap: S.md, padding: LAYOUT.cardPad, minHeight: 64 },
  aiBody: { gap: S.md, paddingHorizontal: LAYOUT.cardPad, paddingBottom: LAYOUT.cardPad },
  sampleRow: { gap: S.sm },
  sampleChip: {
    minHeight: HIT.min,
    justifyContent: 'center',
    paddingHorizontal: S.md,
    borderRadius: R.pill,
    borderWidth: 1.5,
    borderColor: C.border,
    backgroundColor: C.surface,
  },
  aiResult: { gap: S.md, backgroundColor: C.ground, borderRadius: R.field, padding: S.md },
  aiResultHead: { flexDirection: 'row', alignItems: 'flex-start', gap: S.sm },
  confWrap: { gap: S.xs + 2 },
  confRow: { flexDirection: 'row', justifyContent: 'space-between', gap: S.sm },
  confTrack: { height: 6, borderRadius: R.pill, backgroundColor: C.border, overflow: 'hidden' },
  confFill: { height: '100%', borderRadius: R.pill, backgroundColor: C.accent },
  stepsBox: { gap: S.sm },
  stepRow: { flexDirection: 'row', alignItems: 'flex-start', gap: S.sm },
  stepIcon: { marginTop: 1 },

  /* Modal áp dụng AI */
  modalOverlay: { flex: 1, backgroundColor: C.scrim, alignItems: 'center', justifyContent: 'center', padding: S.xl },
  modalCard: {
    width: '100%',
    maxWidth: 380,
    backgroundColor: C.surface,
    borderRadius: R.sheet,
    padding: S.xl,
    alignItems: 'center',
    gap: S.md,
    ...E.e3,
  },
  modalHighlight: { fontWeight: '700', color: C.ink },
});
