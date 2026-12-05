import { useState, useEffect, useCallback, useRef } from 'react';
import { isAxiosError } from 'axios';
import {
  BarChart3,
  RefreshCw,
  Activity,
  DollarSign,
  Route,
  Users,
  CalendarRange
} from 'lucide-react';
import { analyticsApi } from '../../api/analyticsApi';
import type {
  RescueOperationsMetrics,
  FinancialAnalyticsMetrics,
  IncidentAnalyticsMetrics,
  PartnerAnalyticsMetrics,
  AiAnalyticsInsight,
  TimeRangeFilter
} from '../../types/analytics';
import { AiOperationsInsightsCard } from '../../components/analytics/AiOperationsInsightsCard';
import { AiFinancialInsightsCard } from '../../components/analytics/AiFinancialInsightsCard';
import { AiIncidentInsightsCard } from '../../components/analytics/AiIncidentInsightsCard';
import { AiPartnerInsightsCard } from '../../components/analytics/AiPartnerInsightsCard';
import { OperationsSlaCards } from '../../components/analytics/OperationsSlaCards';
import { RescueFunnelCard } from '../../components/analytics/RescueFunnelCard';
import { CancellationAnalyticsCard } from '../../components/analytics/CancellationAnalyticsCard';
import { DailyTrendChart } from '../../components/analytics/DailyTrendChart';
import { FinancialKpiCards } from '../../components/analytics/FinancialKpiCards';
import { RevenueTrendAreaChart } from '../../components/analytics/RevenueTrendAreaChart';
import { FeeBreakdownDonutChart } from '../../components/analytics/FeeBreakdownDonutChart';
import { PaymentMethodCard } from '../../components/analytics/PaymentMethodCard';
import { IncidentOverviewCards } from '../../components/analytics/IncidentOverviewCards';
import { IncidentHeatmapMap } from '../../components/analytics/IncidentHeatmapMap';
import { PeakHoursBarChart } from '../../components/analytics/PeakHoursBarChart';
import { TopIncidentRoutesCard } from '../../components/analytics/TopIncidentRoutesCard';
import { TopUsedPartsCard } from '../../components/analytics/TopUsedPartsCard';
import { PartnerOverviewCards } from '../../components/analytics/PartnerOverviewCards';
import { TopGaragesTable } from '../../components/analytics/TopGaragesTable';
import { TopTechniciansList } from '../../components/analytics/TopTechniciansList';
import { PartnerRiskWatchlistCard } from '../../components/analytics/PartnerRiskWatchlistCard';

type ActiveTab = 'OPERATIONS' | 'FINANCE' | 'INCIDENTS' | 'PARTNERS';
type PerTab<T> = Record<ActiveTab, T>;

const TABS: ActiveTab[] = ['OPERATIONS', 'FINANCE', 'INCIDENTS', 'PARTNERS'];
const perTab = <T,>(value: T): PerTab<T> => ({
  OPERATIONS: value,
  FINANCE: value,
  INCIDENTS: value,
  PARTNERS: value,
});

const AI_FETCHERS: PerTab<typeof analyticsApi.getOperationsAiInsights> = {
  OPERATIONS: analyticsApi.getOperationsAiInsights,
  FINANCE: analyticsApi.getFinancialAiInsights,
  INCIDENTS: analyticsApi.getIncidentAiInsights,
  PARTNERS: analyticsApi.getPartnerAiInsights,
};

const PILLAR_LOAD_ERROR = 'Chưa tải được số liệu của trục này.';

// Chỉ thử lại khi lỗi mạng hoặc lỗi máy chủ (5xx); lỗi 4xx (kể cả 429 giới hạn tần suất) trả về ngay
const isRetryable = (err: unknown): boolean =>
  !isAxiosError(err) || !err.response || err.response.status >= 500;

const apiErrorMessage = (err: unknown): string | null =>
  isAxiosError<{ message?: string }>(err) ? err.response?.data?.message || null : null;

const runWithRetry = async <T,>(fn: () => Promise<T>, isStale: () => boolean): Promise<T> => {
  try {
    return await fn();
  } catch (firstErr) {
    if (isStale() || !isRetryable(firstErr)) throw firstErr;
    await new Promise((resolve) => setTimeout(resolve, 900));
    if (isStale()) throw firstErr;
    return await fn();
  }
};

const todayIso = (): string => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

// Khung trung tính thay cho phần số liệu khi tải lỗi (không dùng banner đỏ)
function LoadFailedNotice({ message, onRetry, disabled }: { message: string; onRetry: () => void; disabled?: boolean }) {
  return (
    <div className="bg-white p-12 rounded-2xl text-center border border-gray-100 flex flex-col items-center gap-3">
      <p className="text-gray-400">{message}</p>
      <button
        type="button"
        onClick={onRetry}
        disabled={disabled}
        className="px-4 py-2 rounded-xl bg-gray-50 border border-gray-200 text-xs font-bold text-gray-600 hover:text-orange-600 hover:bg-orange-50 transition-colors flex items-center gap-2 disabled:opacity-50"
      >
        <RefreshCw className="w-3.5 h-3.5" />
        Tải lại
      </button>
    </div>
  );
}

export default function ReportsPage() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('OPERATIONS');
  const [timeRange, setTimeRange] = useState<TimeRangeFilter>('30_DAYS');
  const [customFrom, setCustomFrom] = useState<string>('');
  const [customTo, setCustomTo] = useState<string>('');

  const [loading, setLoading] = useState<boolean>(true);
  const [pillarErrors, setPillarErrors] = useState<PerTab<string | null>>(perTab(null));
  const [operationsData, setOperationsData] = useState<RescueOperationsMetrics | null>(null);
  const [financialData, setFinancialData] = useState<FinancialAnalyticsMetrics | null>(null);
  const [incidentData, setIncidentData] = useState<IncidentAnalyticsMetrics | null>(null);
  const [partnerData, setPartnerData] = useState<PartnerAnalyticsMetrics | null>(null);

  // Đề xuất AI của 4 trục
  const [aiInsights, setAiInsights] = useState<PerTab<AiAnalyticsInsight | null>>(perTab(null));
  const [aiLoading, setAiLoading] = useState<PerTab<boolean>>(perTab(true));
  const [aiErrors, setAiErrors] = useState<PerTab<boolean>>(perTab(false));

  // Chống ghi đè state nếu người dùng đổi bộ lọc liên tục
  const requestVersionRef = useRef<number>(0);
  const activeTabRef = useRef<ActiveTab>(activeTab);
  useEffect(() => {
    activeTabRef.current = activeTab;
  }, [activeTab]);

  // Bộ lọc "Tùy chọn" chưa đủ / sai thứ tự ngày thì không gọi API
  const customRangeIssue: string | null =
    timeRange !== 'CUSTOM'
      ? null
      : !customFrom || !customTo
        ? 'Chọn ngày bắt đầu và ngày kết thúc để xem báo cáo.'
        : customFrom > customTo
          ? 'Ngày bắt đầu phải trước hoặc bằng ngày kết thúc.'
          : null;

  const anyAiLoading = TABS.some((tab) => aiLoading[tab]);

  const fetchAiInsights = useCallback(async (tab: ActiveTab, forceRefresh: boolean = false, version?: number) => {
    const reqVersion = version ?? requestVersionRef.current;
    const isStale = () => reqVersion !== requestVersionRef.current;
    setAiLoading((prev) => ({ ...prev, [tab]: true }));
    setAiErrors((prev) => ({ ...prev, [tab]: false }));
    try {
      const data = await runWithRetry(
        () =>
          AI_FETCHERS[tab](
            timeRange,
            timeRange === 'CUSTOM' ? customFrom : undefined,
            timeRange === 'CUSTOM' ? customTo : undefined,
            forceRefresh
          ),
        isStale
      );
      if (!isStale()) {
        setAiInsights((prev) => ({ ...prev, [tab]: data }));
      }
    } catch (err) {
      console.warn(`Lỗi tải đề xuất AI (${tab}):`, err);
      if (!isStale()) {
        // Không giữ lại nhận định của kỳ trước khi kỳ hiện tại phân tích lỗi
        setAiInsights((prev) => ({ ...prev, [tab]: null }));
        setAiErrors((prev) => ({ ...prev, [tab]: true }));
      }
    } finally {
      if (!isStale()) {
        setAiLoading((prev) => ({ ...prev, [tab]: false }));
      }
    }
  }, [timeRange, customFrom, customTo]);

  // Tải số liệu + tự động phân tích AI cho cả 4 trục ngay khi chọn xong bộ lọc thời gian.
  // Tải 4 số liệu trước, sau đó chạy AI lần lượt (ưu tiên trục đang xem trước) để tránh nghẽn
  // pool kết nối Supabase và giới hạn tần suất (rate-limit) của Gemini API.
  const fetchAllPillars = useCallback(async (forceAiRefresh: boolean = false) => {
    // Tăng version để mọi request đang chạy của bộ lọc cũ bị bỏ qua
    const reqVersion = ++requestVersionRef.current;
    const isStale = () => reqVersion !== requestVersionRef.current;

    if (customRangeIssue) {
      // Không hiển thị số liệu của kỳ trước khi bộ lọc Tùy chọn chưa hợp lệ
      setOperationsData(null);
      setFinancialData(null);
      setIncidentData(null);
      setPartnerData(null);
      setPillarErrors(perTab(null));
      setAiInsights(perTab(null));
      setAiErrors(perTab(false));
      setAiLoading(perTab(false));
      setLoading(false);
      return;
    }

    const fromParam = timeRange === 'CUSTOM' ? customFrom : undefined;
    const toParam = timeRange === 'CUSTOM' ? customTo : undefined;

    setLoading(true);
    setPillarErrors(perTab(null));
    setAiLoading(perTab(true));
    setAiErrors(perTab(false));

    // Bước 1: Tải số liệu biểu đồ / bảng của cả 4 trục (nhẹ, không đụng giới hạn kết nối)
    const failedTabs = new Set<ActiveTab>();
    try {
      const results = await Promise.allSettled([
        analyticsApi.getOperationsMetrics(timeRange, fromParam, toParam),
        analyticsApi.getFinancialAnalytics(timeRange, fromParam, toParam),
        analyticsApi.getIncidentAnalytics(timeRange, fromParam, toParam),
        analyticsApi.getPartnerAnalytics(timeRange, fromParam, toParam),
      ]);

      if (isStale()) return;

      const [opsRes, finRes, incRes, partRes] = results;
      // Trục lỗi -> xoá số liệu cũ thay vì hiển thị số của kỳ trước
      setOperationsData(opsRes.status === 'fulfilled' ? opsRes.value : null);
      setFinancialData(finRes.status === 'fulfilled' ? finRes.value : null);
      setIncidentData(incRes.status === 'fulfilled' ? incRes.value : null);
      setPartnerData(partRes.status === 'fulfilled' ? partRes.value : null);

      const errors = perTab<string | null>(null);
      results.forEach((res, idx) => {
        if (res.status === 'rejected') {
          const tab = TABS[idx];
          failedTabs.add(tab);
          errors[tab] = apiErrorMessage(res.reason) || PILLAR_LOAD_ERROR;
          console.warn(`Tải số liệu trục ${tab} lỗi:`, res.reason);
        }
      });
      setPillarErrors(errors);
    } finally {
      if (!isStale()) {
        setLoading(false);
      }
    }

    if (isStale()) return;

    // Bước 2: Chạy AI phân tích tuần tự, ưu tiên trục đang mở trước; bỏ qua trục không tải được số liệu
    const currentTab = activeTabRef.current;
    const orderedTabs: ActiveTab[] = [currentTab, ...TABS.filter((t) => t !== currentTab)];
    const skippedTabs = orderedTabs.filter((t) => failedTabs.has(t));
    if (skippedTabs.length > 0) {
      setAiLoading((prev) => {
        const next = { ...prev };
        skippedTabs.forEach((t) => { next[t] = false; });
        return next;
      });
    }

    for (const tab of orderedTabs) {
      if (isStale()) return;
      if (failedTabs.has(tab)) continue;
      await fetchAiInsights(tab, forceAiRefresh, reqVersion);
    }
  }, [timeRange, customFrom, customTo, customRangeIssue, fetchAiInsights]);

  // Chỉ gọi lại khi thay đổi bộ lọc thời gian — chuyển qua lại 4 trục hiển thị ngay lập tức
  useEffect(() => {
    fetchAllPillars(false);
  }, [fetchAllPillars]);

  // Đang tải số liệu hoặc AI còn đang phân tích thì không cho làm mới để tránh gọi Gemini trùng
  const refreshBusy = loading || anyAiLoading;

  const handleRefresh = () => {
    if (refreshBusy) return;
    fetchAllPillars(true);
  };

  const today = todayIso();

  // Trục tải số liệu lỗi: khung trung tính + nút Tải lại; còn lại là khung "không có dữ liệu"
  const renderNoData = (tab: ActiveTab, emptyMessage: string) =>
    pillarErrors[tab] ? (
      <LoadFailedNotice message={pillarErrors[tab]!} onRetry={() => fetchAllPillars(false)} disabled={refreshBusy} />
    ) : (
      <div className="bg-white p-12 rounded-2xl text-center border border-gray-100">
        <p className="text-gray-400">{emptyMessage}</p>
      </div>
    );

  return (
    <div className="space-y-6 w-full max-w-[1600px] mx-auto pb-12">
      {/* 1. Header & Controls */}
      <div className="bg-white p-6 rounded-2xl border border-gray-100 shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-xl bg-orange-500 text-white flex items-center justify-center shadow-sm shadow-orange-200">
              <BarChart3 className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-xl font-extrabold text-gray-900 tracking-tight">
                Trung tâm Phân tích Dữ liệu Hệ thống
              </h1>
              <p className="text-xs text-gray-400 mt-0.5">
                Báo cáo chuyên sâu về vận hành cứu hộ, tốc độ phản hồi, tài chính và mạng lưới đối tác
              </p>
            </div>
          </div>
        </div>

        {/* Filter Controls */}
        <div className="flex flex-wrap items-center gap-2.5">
          {/* Preset Buttons */}
          <div className="flex bg-gray-100 p-1 rounded-xl">
            <button
              onClick={() => setTimeRange('TODAY')}
              className={`px-3 py-1.5 text-xs font-bold rounded-lg transition-all ${
                timeRange === 'TODAY'
                  ? 'bg-white text-orange-600 shadow-xs'
                  : 'text-gray-500 hover:text-gray-900'
              }`}
            >
              Hôm nay
            </button>
            <button
              onClick={() => setTimeRange('7_DAYS')}
              className={`px-3 py-1.5 text-xs font-bold rounded-lg transition-all ${
                timeRange === '7_DAYS'
                  ? 'bg-white text-orange-600 shadow-xs'
                  : 'text-gray-500 hover:text-gray-900'
              }`}
            >
              7 ngày qua
            </button>
            <button
              onClick={() => setTimeRange('30_DAYS')}
              className={`px-3 py-1.5 text-xs font-bold rounded-lg transition-all ${
                timeRange === '30_DAYS'
                  ? 'bg-white text-orange-600 shadow-xs'
                  : 'text-gray-500 hover:text-gray-900'
              }`}
            >
              30 ngày qua
            </button>
            <button
              onClick={() => setTimeRange('THIS_MONTH')}
              className={`px-3 py-1.5 text-xs font-bold rounded-lg transition-all ${
                timeRange === 'THIS_MONTH'
                  ? 'bg-white text-orange-600 shadow-xs'
                  : 'text-gray-500 hover:text-gray-900'
              }`}
            >
              Tháng này
            </button>
            <button
              onClick={() => setTimeRange('CUSTOM')}
              className={`px-3 py-1.5 text-xs font-bold rounded-lg transition-all ${
                timeRange === 'CUSTOM'
                  ? 'bg-white text-orange-600 shadow-xs'
                  : 'text-gray-500 hover:text-gray-900'
              }`}
            >
              Tùy chọn
            </button>
          </div>

          {/* Custom Date Pickers */}
          {timeRange === 'CUSTOM' && (
            <div className="flex items-center gap-2 bg-gray-50 p-1.5 rounded-xl border border-gray-200">
              <input
                type="date"
                value={customFrom}
                max={customTo || today}
                onChange={(e) => setCustomFrom(e.target.value)}
                className="text-xs bg-white border border-gray-200 rounded-lg px-2 py-1 font-medium text-gray-700 outline-none"
              />
              <span className="text-gray-400 text-xs">-</span>
              <input
                type="date"
                value={customTo}
                min={customFrom || undefined}
                max={today}
                onChange={(e) => setCustomTo(e.target.value)}
                className="text-xs bg-white border border-gray-200 rounded-lg px-2 py-1 font-medium text-gray-700 outline-none"
              />
            </div>
          )}

          {/* Refresh Button */}
          <button
            onClick={handleRefresh}
            disabled={refreshBusy || !!customRangeIssue}
            className="p-2 bg-gray-50 text-gray-600 hover:text-orange-600 hover:bg-orange-50 border border-gray-200 rounded-xl transition-all disabled:opacity-50"
            title={refreshBusy ? 'Đang tải / phân tích dữ liệu...' : 'Làm mới dữ liệu'}
          >
            <RefreshCw className={`w-4 h-4 ${refreshBusy ? 'animate-spin text-orange-500' : ''}`} />
          </button>
        </div>
      </div>

      {/* 2. Navigation Tabs (Các trục phân tích) */}
      <div className="flex border-b border-gray-200 gap-2 overflow-x-auto">
        <button
          onClick={() => setActiveTab('OPERATIONS')}
          className={`flex items-center gap-2 px-5 py-3 border-b-2 font-bold text-sm transition-all whitespace-nowrap ${
            activeTab === 'OPERATIONS'
              ? 'border-orange-500 text-orange-600 bg-orange-50/50 rounded-t-xl'
              : 'border-transparent text-gray-500 hover:text-gray-800'
          }`}
        >
          <Activity className="w-4 h-4" />
          Trục 1: Vận hành & Tốc độ phản hồi
        </button>

        <button
          onClick={() => setActiveTab('FINANCE')}
          className={`flex items-center gap-2 px-5 py-3 border-b-2 font-bold text-sm transition-all whitespace-nowrap ${
            activeTab === 'FINANCE'
              ? 'border-orange-500 text-orange-600 bg-orange-50/50 rounded-t-xl'
              : 'border-transparent text-gray-500 hover:text-gray-800'
          }`}
        >
          <DollarSign className="w-4 h-4" />
          Trục 2: Tài chính & Doanh thu Sàn
        </button>

        <button
          onClick={() => setActiveTab('INCIDENTS')}
          className={`flex items-center gap-2 px-5 py-3 border-b-2 font-bold text-sm transition-all whitespace-nowrap ${
            activeTab === 'INCIDENTS'
              ? 'border-orange-500 text-orange-600 bg-orange-50/50 rounded-t-xl'
              : 'border-transparent text-gray-500 hover:text-gray-800'
          }`}
        >
          <Route className="w-4 h-4" />
          Trục 3: Tuyến đường & Phụ tùng
        </button>

        <button
          onClick={() => setActiveTab('PARTNERS')}
          className={`flex items-center gap-2 px-5 py-3 border-b-2 font-bold text-sm transition-all whitespace-nowrap ${
            activeTab === 'PARTNERS'
              ? 'border-orange-500 text-orange-600 bg-orange-50/50 rounded-t-xl'
              : 'border-transparent text-gray-500 hover:text-gray-800'
          }`}
        >
          <Users className="w-4 h-4" />
          Trục 4: Đối tác & Đội ngũ thợ
        </button>
      </div>

      {/* Bộ lọc Tùy chọn chưa hợp lệ: hướng dẫn chọn ngày thay cho số liệu */}
      {customRangeIssue && (
        <div className="bg-white p-12 rounded-2xl text-center border border-gray-100 flex flex-col items-center gap-3">
          <div className="w-12 h-12 rounded-2xl bg-orange-50 border border-orange-100 flex items-center justify-center text-orange-500">
            <CalendarRange className="w-6 h-6" />
          </div>
          <p className="text-sm font-semibold text-gray-600">{customRangeIssue}</p>
        </div>
      )}

      {/* 3. Main Content: Trục 1 - Vận hành & SLA */}
      {!customRangeIssue && activeTab === 'OPERATIONS' && (
        <div className="space-y-6">
          {/* AI Operations Insights & SLA Action Recommendations */}
          <AiOperationsInsightsCard
            insight={aiInsights.OPERATIONS}
            loading={aiLoading.OPERATIONS}
            failed={aiErrors.OPERATIONS}
            onRefresh={() => fetchAiInsights('OPERATIONS', true)}
          />

          {loading ? (
            <div className="py-24 flex flex-col items-center justify-center space-y-3">
              <div className="w-10 h-10 border-4 border-orange-500 border-t-transparent rounded-full animate-spin"></div>
              <p className="text-sm font-semibold text-gray-500">Đang tổng hợp chỉ số vận hành & tốc độ phản hồi cứu hộ...</p>
            </div>
          ) : operationsData ? (
            <>
              {/* Row 1: Thẻ KPI SLA */}
              <OperationsSlaCards metrics={operationsData} />

              {/* Row 2: Phễu cứu hộ 5 bước */}
              <RescueFunnelCard funnel={operationsData.funnel} />

              {/* Row 3: Biểu đồ xu hướng ngày & Phân tích hủy */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <DailyTrendChart dailyTrends={operationsData.dailyTrends} />
                <CancellationAnalyticsCard
                  breakdown={operationsData.cancellationBreakdown}
                  totalCancelled={operationsData.cancelledRequests}
                />
              </div>
            </>
          ) : (
            renderNoData('OPERATIONS', 'Không tìm thấy dữ liệu vận hành trong chu kỳ này.')
          )}
        </div>
      )}

      {/* 4. Main Content: Trục 2 - Tài chính & Doanh thu Sàn */}
      {!customRangeIssue && activeTab === 'FINANCE' && (
        <div className="space-y-6">
          {/* AI Financial Insights & Cash Flow Recommendations */}
          <AiFinancialInsightsCard
            insight={aiInsights.FINANCE}
            loading={aiLoading.FINANCE}
            failed={aiErrors.FINANCE}
            onRefresh={() => fetchAiInsights('FINANCE', true)}
          />

          {loading ? (
            <div className="py-24 flex flex-col items-center justify-center space-y-3">
              <div className="w-10 h-10 border-4 border-orange-500 border-t-transparent rounded-full animate-spin"></div>
              <p className="text-sm font-semibold text-gray-500">Đang phân tích dòng tiền và hoa hồng nền tảng...</p>
            </div>
          ) : financialData ? (
            <>
              {/* Row 1: Thẻ KPI Tài chính */}
              <FinancialKpiCards metrics={financialData} />

              {/* Row 2: Biểu đồ miền Dòng tiền vs Hoa hồng sàn */}
              <RevenueTrendAreaChart dailyTrends={financialData.dailyTrends} />

              {/* Row 3: Cơ cấu nguồn thu & Phương thức thanh toán */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <FeeBreakdownDonutChart feeBreakdown={financialData.feeBreakdown} />
                <PaymentMethodCard paymentBreakdown={financialData.paymentBreakdown} />
              </div>
            </>
          ) : (
            renderNoData('FINANCE', 'Không tìm thấy dữ liệu tài chính trong chu kỳ này.')
          )}
        </div>
      )}

      {/* 5. Main Content: Trục 3 - Tuyến đường sự cố, Dịch vụ & Phụ tùng */}
      {!customRangeIssue && activeTab === 'INCIDENTS' && (
        <div className="space-y-6">
          {loading ? (
            <div className="py-24 flex flex-col items-center justify-center space-y-3">
              <div className="w-10 h-10 border-4 border-orange-500 border-t-transparent rounded-full animate-spin"></div>
              <p className="text-sm font-semibold text-gray-500">Đang phân tích tuyến đường sự cố, dịch vụ & phụ tùng tiêu hao...</p>
            </div>
          ) : incidentData ? (
            <>
              {/* Phần Trục 3 cũ (hiển thị phía trên): KPI Sự cố & Phương tiện, Bản đồ Sự cố, 24h cao điểm, Top sự cố & Điểm nóng */}
              <IncidentOverviewCards metrics={incidentData} />

              <IncidentHeatmapMap mapPoints={incidentData.mapPoints || []} />

              <PeakHoursBarChart
                hourlyDistribution={incidentData.hourlyDistribution}
                peakHourLabel={incidentData.peakHourLabel}
              />

              {/* Phần mới (hiển thị phía dưới): Top Phụ tùng (trái) & Tuyến đường sự cố (phải) */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <TopUsedPartsCard topUsedParts={incidentData.topUsedParts || []} />
                <TopIncidentRoutesCard
                  topRoutes={incidentData.topRoutes || []}
                  totalIncidents={incidentData.totalIncidents || 0}
                />
              </div>
            </>
          ) : (
            renderNoData('INCIDENTS', 'Không tìm thấy dữ liệu tuyến đường và phụ tùng trong chu kỳ này.')
          )}

          {/* Row 3: AI Phân tích nhu cầu & Gợi ý nhập kho phụ tùng cho Gara */}
          <AiIncidentInsightsCard
            insight={aiInsights.INCIDENTS}
            loading={aiLoading.INCIDENTS}
            failed={aiErrors.INCIDENTS}
            onRefresh={() => fetchAiInsights('INCIDENTS', true)}
          />
        </div>
      )}

      {/* 6. Main Content: Trục 4 - Đối tác Gara & Đội ngũ Kỹ thuật viên */}
      {!customRangeIssue && activeTab === 'PARTNERS' && (
        <div className="space-y-6">
          {loading ? (
            <div className="py-24 flex flex-col items-center justify-center space-y-3">
              <div className="w-10 h-10 border-4 border-orange-500 border-t-transparent rounded-full animate-spin"></div>
              <p className="text-sm font-semibold text-gray-500">Đang phân tích hiệu suất đối tác gara và kỹ thuật viên...</p>
            </div>
          ) : partnerData ? (
            <>
              {/* Row 0: Đề xuất & Nhận định AI Trục 4 */}
              <AiPartnerInsightsCard
                insight={aiInsights.PARTNERS}
                loading={aiLoading.PARTNERS}
                failed={aiErrors.PARTNERS}
                onRefresh={() => fetchAiInsights('PARTNERS', true)}
              />

              {/* Row 1: Thẻ KPI Tổng quan Đối tác */}
              <PartnerOverviewCards metrics={partnerData} />

              {/* Row 2: Bảng xếp hạng Gara */}
              <TopGaragesTable garages={partnerData.topGarages || []} />

              {/* Row 3: Top Kỹ thuật viên & Cảnh báo rủi ro / Năng lực */}
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                <div className="lg:col-span-1">
                  <TopTechniciansList technicians={partnerData.topTechnicians || []} />
                </div>
                <div className="lg:col-span-2">
                  <PartnerRiskWatchlistCard
                    watchlist={partnerData.riskWatchlist || []}
                    capabilities={partnerData.capabilityBreakdown || []}
                  />
                </div>
              </div>
            </>
          ) : (
            renderNoData('PARTNERS', 'Không tìm thấy dữ liệu đối tác trong chu kỳ này.')
          )}
        </div>
      )}
    </div>
  );
}
