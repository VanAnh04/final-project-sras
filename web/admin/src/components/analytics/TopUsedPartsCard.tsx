import React from 'react';
import { Package } from 'lucide-react';
import type { PartUsageStat } from '../../types/analytics';

interface Props {
  topUsedParts: PartUsageStat[];
}

const formatVnd = (val: number) =>
  new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND', maximumFractionDigits: 0 }).format(val || 0);

export const TopUsedPartsCard: React.FC<Props> = ({ topUsedParts }) => {
  const parts = topUsedParts || [];
  const maxPartQty = parts.length > 0 ? Math.max(...parts.map((p) => p.totalQuantityUsed), 1) : 1;

  return (
    <div className="bg-white p-6 rounded-2xl border border-gray-100 shadow-sm flex flex-col h-full">
      <div className="flex items-center justify-between gap-3 mb-5">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-orange-50 text-orange-600 flex items-center justify-center flex-shrink-0">
            <Package className="w-5 h-5" />
          </div>
          <div>
            <h3 className="font-extrabold text-gray-900 text-base">
              Top Phụ Tùng Cứu Hộ Sử Dụng Nhiều Nhất
            </h3>
            <p className="text-xs text-gray-500">
              Số lượng phụ tùng được sử dụng thực tế trong các đơn cứu hộ kỳ này
            </p>
          </div>
        </div>
      </div>

      {parts.length === 0 ? (
        <div className="py-12 text-center rounded-xl bg-gray-50/70 border border-dashed border-gray-200 my-auto">
          <Package className="w-8 h-8 text-gray-300 mx-auto mb-2" />
          <p className="text-xs font-bold text-gray-500">Chưa có phụ tùng nào được xuất dùng trong kỳ này.</p>
        </div>
      ) : (
        <div className="space-y-3.5">
          {parts.map((part, idx) => {
            const barW = Math.max(8, Math.round((part.totalQuantityUsed / maxPartQty) * 100));
            const rankClass =
              idx === 0
                ? 'bg-orange-500 text-white shadow-sm shadow-orange-200'
                : idx === 1
                ? 'bg-amber-500 text-white shadow-sm shadow-amber-200'
                : idx === 2
                ? 'bg-orange-100 text-orange-700'
                : 'bg-gray-100 text-gray-600';

            return (
              <div
                key={`${part.partName}-${idx}`}
                className="p-3.5 rounded-xl bg-slate-50/70 border border-slate-100 hover:border-orange-200 hover:bg-orange-50/20 transition-all space-y-2"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-2.5 min-w-0 flex-1">
                    <span
                      className={`w-6 h-6 rounded-lg text-[11px] font-black flex items-center justify-center flex-shrink-0 mt-0.5 ${rankClass}`}
                    >
                      {idx + 1}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="font-bold text-gray-900 text-sm truncate" title={part.partName}>
                        {part.partName}
                      </div>
                      <div className="text-[11px] text-gray-500 mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span>{part.usageOrdersCount} đơn cứu hộ</span>
                        <span className="text-gray-300">·</span>
                        <span className="font-semibold text-gray-700">{formatVnd(part.totalRevenue)}</span>
                      </div>
                    </div>
                  </div>

                  <div className="text-right flex-shrink-0">
                    <div className="text-sm font-black text-gray-900">
                      {part.totalQuantityUsed}{' '}
                      <span className="text-xs font-bold text-gray-500">{part.unitLabel}</span>
                    </div>
                    <div className="text-[11px] font-bold text-orange-600">{part.usageSharePct}% tổng xuất</div>
                  </div>
                </div>

                {/* Progress bar */}
                <div className="w-full h-2 bg-gray-200/80 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-gradient-to-r from-orange-500 to-amber-400 rounded-full transition-all duration-500"
                    style={{ width: `${barW}%` }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
