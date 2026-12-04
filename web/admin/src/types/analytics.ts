export interface CancelReasonStat {
  reason: string;
  count: number;
  percentage: number;
}

export interface FunnelStage {
  created: number;
  accepted: number;
  enRoute: number;
  arrived: number;
  completed: number;
}

export interface CancellationBreakdown {
  byCustomer: number;
  byGarage: number;
  bySystem: number;
  topReasons: CancelReasonStat[];
}

export interface DailyOperationsTrend {
  date: string;
  total: number;
  completed: number;
  cancelled: number;
}

export interface RescueOperationsMetrics {
  totalRequests: number;
  completedRequests: number;
  activeRequests: number;
  cancelledRequests: number;
  successRate: number;
  cancellationRate: number;
  avgArrivalMinutes: number;
  avgHandlingMinutes: number;
  avgDispatchDistanceKm: number;
  funnel: FunnelStage;
  cancellationBreakdown: CancellationBreakdown;
  dailyTrends: DailyOperationsTrend[];
}

export interface FeeBreakdown {
  rescueFee: number;
  towingFee: number;
  serviceFee: number;
  rescueFeePct: number;
  towingFeePct: number;
  serviceFeePct: number;
}

export interface PaymentMethodBreakdown {
  bankTransferAmount: number;
  bankTransferCount: number;
  cashAmount: number;
  cashCount: number;
  cashlessRate: number;
}

export interface DailyFinancialTrend {
  date: string;
  gmv: number;
  commission: number;
  orderCount: number;
}

export interface FinancialAnalyticsMetrics {
  totalGmv: number;
  totalCommission: number;
  garagePayout: number;
  avgOrderValue: number;
  effectiveCommissionRate: number;
  completedOrderCount: number;
  feeBreakdown: FeeBreakdown;
  paymentBreakdown: PaymentMethodBreakdown;
  dailyTrends: DailyFinancialTrend[];
}

export interface VehicleBreakdown {
  carCount: number;
  motorbikeCount: number;
  carPercentage: number;
  motorbikePercentage: number;
}

export interface ResolutionBreakdown {
  onsiteCount: number;
  towCount: number;
  onsitePercentage: number;
  towPercentage: number;
}

export interface HourlyIncidentStat {
  hour: number;
  label: string;
  count: number;
}

export interface IssueTypeStat {
  issueCode: string;
  issueName: string;
  count: number;
  percentage: number;
}

export interface HotspotStat {
  address: string;
  count: number;
}

export interface IncidentMapPoint {
  id: number;
  code: string;
  lat: number;
  lng: number;
  address: string;
  issueCode: string;
  issueName: string;
  vehicleType: string;
  quoteType: string;
  status: string;
  createdAtText: string;
  severity: 'HIGH' | 'MEDIUM' | 'LOW';
  severityLabel: string;
}

export interface RouteHotspotStat {
  routeName: string;
  areaName: string;
  incidentCount: number;
  percentage: number;
  carCount: number;
  motorbikeCount: number;
  topIssueName: string;
  topIssueCount: number;
  topPartName?: string | null;
  topPartQuantity: number;
}

export interface PartUsageStat {
  serviceId?: number | null;
  partName: string;
  unitLabel: string;
  totalQuantityUsed: number;
  usageOrdersCount: number;
  totalRevenue: number;
  usageSharePct: number;
  totalAvailableAcrossGarages: number;
  lowStockGarageCount: number;
  outOfStockGarageCount: number;
}

export interface ServiceUsageStat {
  serviceId?: number | null;
  serviceName: string;
  vehicleType: string;
  usageCount: number;
  totalRevenue: number;
  usageSharePct: number;
}

export interface InventoryRiskSummary {
  totalPartsUsedQty: number;
  totalServicesUsedCount: number;
  totalUniqueRoutes: number;
  garagesAtRiskCount: number;
  criticalSkuCount: number;
  lowStockSkuCount: number;
}

export interface IncidentAnalyticsMetrics {
  totalIncidents: number;
  vehicleBreakdown: VehicleBreakdown;
  resolutionBreakdown: ResolutionBreakdown;
  peakHourLabel: string;
  peakHourCount: number;
  nightIncidentRate: number;
  hourlyDistribution: HourlyIncidentStat[];
  topIssueTypes: IssueTypeStat[];
  topHotspots: HotspotStat[];
  mapPoints?: IncidentMapPoint[];
  topRoutes: RouteHotspotStat[];
  topUsedParts: PartUsageStat[];
  topUsedServices: ServiceUsageStat[];
  inventoryRiskSummary: InventoryRiskSummary;
}

// ==================== TRỤC 4: ĐỐI TÁC GARA & KỸ THUẬT VIÊN ====================

export interface GaragePerformanceStat {
  garageId: number;
  garageName: string;
  phone: string;
  address: string;
  capability: 'CAR' | 'MOTORBIKE' | 'BOTH';
  totalAssigned: number;
  completedJobs: number;
  cancelledJobs: number;
  cancelledByGarage?: number;
  cancelledByCustomer?: number;
  garageCancelRate?: number;
  customerCancelRate?: number;
  completionRate: number;
  totalGmv: number;
  platformCommission: number;
  avgArrivalTimeMinutes: number;
  avgRating: number;
  ratingCount: number;
  complaintCount: number;
  isOnline: boolean;
  rank: number;
  healthBadge: 'EXCELLENT' | 'GOOD' | 'WARNING' | 'INACTIVE';
  healthBadgeLabel: string;
}

export interface TechnicianPerformanceStat {
  staffId: number;
  staffName: string;
  phone: string;
  garageName: string;
  completedJobs: number;
  avgRating: number;
  ratingCount: number;
  rank: number;
}

export interface CapabilityDistribution {
  capability: string;
  label: string;
  count: number;
  percentage: number;
}

export interface GarageRiskAlert {
  garageId: number;
  garageName: string;
  reason: string;
  severity: 'HIGH' | 'MEDIUM';
  avgRating: number;
  cancelRate: number;
  openComplaints: number;
}

export interface PartnerAnalyticsMetrics {
  totalGarages: number;
  activeGarages: number;
  onlineGarages: number;
  totalTechnicians: number;
  activeTechnicians: number;
  networkFulfillmentRate: number | null; // null khi kỳ chưa có ca giao đối tác
  avgNetworkRating: number | null;       // null khi kỳ chưa có đánh giá
  topGarages: GaragePerformanceStat[];
  topTechnicians: TechnicianPerformanceStat[];
  capabilityBreakdown: CapabilityDistribution[];
  riskWatchlist: GarageRiskAlert[];
}

export type TimeRangeFilter = 'TODAY' | '7_DAYS' | '30_DAYS' | 'THIS_MONTH' | 'CUSTOM';

export interface InsightItem {
  title: string;
  description: string;
  metric: string;
}

export interface AiActionRecommendation {
  id: string;
  title: string;
  priority: 'URGENT' | 'OPTIMIZATION' | 'STRATEGIC';
  category: string;
  problemStatement: string;
  proposedAction: string;
  expectedImpact: string;
}

export interface GarageActionAlert {
  garageId: number;
  garageName: string;
  phone?: string;
  address?: string;
  issueType: 'HIGH_CANCELLATION' | 'LATE_ARRIVAL' | 'BOTH' | 'GARAGE_CANCELLATION' | 'CUSTOMER_CANCELLATION';
  issueSummary: string;
  cancelRate: number;
  cancelledJobs: number;
  cancelledByGarage?: number;
  cancelledByCustomer?: number;
  garageCancelRate?: number;
  customerCancelRate?: number;
  avgArrivalMinutes: number;
  aiDraftNotificationTitle: string;
  aiDraftNotificationBody: string;
  notificationSent?: boolean;
}

export interface GarageFinancialAlert {
  garageId: number;
  garageName: string;
  phone?: string;
  address?: string;
  creditBalance: number;
  cashBalance: number;
  debtAmount: number;
  issueType: 'DEBT' | 'ZERO_BALANCE' | 'LOW_BALANCE';
  issueSummary: string;
  aiDraftNotificationTitle: string;
  aiDraftNotificationBody: string;
  notificationSent?: boolean;
}

export interface RestockPartSuggestion {
  inventoryItemId: number;
  serviceId?: number | null;
  skuCode: string;
  partName: string;
  unitLabel: string;
  serviceEnabled?: boolean;
  inGarageInventory?: boolean;
  onHandQty: number;
  reservedQty: number;
  availableQty: number;
  minStockQty: number;
  usedInPeriod: number;
  platformDemandQty: number;
  platformOrdersCount?: number;
  estimatedDaysLeft?: number | null;
  suggestedImportQty: number;
  urgencyLevel: 'CRITICAL' | 'HIGH' | 'RESTOCK_ADVISED';
  reason: string;
}

export interface GarageRestockAlert {
  garageId: number;
  garageName: string;
  avatarUrl?: string | null;
  phone?: string;
  address?: string;
  proximityRank?: number;
  distanceToHotspotKm?: number | null;
  nearestHotspotName?: string;
  nearestHotspotIncidents?: number;
  enabledHotPartsCount?: number;
  disabledHotPartsCount?: number;
  urgencyLevel: 'CRITICAL' | 'HIGH' | 'RESTOCK_ADVISED';
  issueSummary: string;
  relatedRouteContext?: string;
  suggestedParts: RestockPartSuggestion[];
  aiDraftNotificationTitle: string;
  aiDraftNotificationBody: string;
  notificationSent?: boolean;
}

export interface AiAnalyticsInsight {
  pillar: string;
  timeRange: string;
  generatedAt: string;
  executiveSummary: string;
  overallHealthStatus: 'EXCELLENT' | 'STABLE' | 'WARNING' | 'CRITICAL';
  healthScore: number;
  fromCache?: boolean;
  highlights: InsightItem[];
  bottlenecks: InsightItem[];
  recommendations: AiActionRecommendation[];
  garageActionAlerts?: GarageActionAlert[];
  garageFinancialAlerts?: GarageFinancialAlert[];
  garageRestockAlerts?: GarageRestockAlert[];
}




