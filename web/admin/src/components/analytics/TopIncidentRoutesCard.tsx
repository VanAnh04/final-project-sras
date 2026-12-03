import React from 'react';
import { Route } from 'lucide-react';
import type { RouteHotspotStat } from '../../types/analytics';

interface Props {
  topRoutes: RouteHotspotStat[];
  totalIncidents: number;
}

export const TopIncidentRoutesCard: React.FC<Props> = ({ topRoutes, totalIncidents }) => {
  const routes = topRoutes || [];
  const maxCount = routes.length > 0 ? Math.max(...routes.map((r) => r.incidentCount), 1) : 1;

  return (
    <div className="bg-white p-6 rounded-2xl border border-gray-100 shadow-sm flex flex-col h-full">
      <div className="flex items-start justify-between gap-3 mb-5">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-red-50 text-red-600 flex items-center justify-center flex-shrink-0">
            <Route className="w-5 h-5" />
          </div>
          <div>
            <h3 className="font-extrabold text-gray-900 text-base">
              Tuyến Đường Hay Xảy Ra Sự Cố Nhiều Nhất
            </h3>
            <p className="text-xs text-gray-500">
              Thống kê các tuyến đường phát sinh sự cố nhiều nhất trong kỳ
            </p>
          </div>
        </div>
        <span className="px-2.5 py-1 rounded-lg bg-slate-50 border border-slate-200/70 text-[11px] font-black text-orange-600 flex-shrink-0">
          {totalIncidents} ca
        </span>
      </div>

      {routes.length === 0 ? (
        <div className="py-12 text-center rounded-xl bg-gray-50/70 border border-dashed border-gray-200 my-auto">
          <Route className="w-8 h-8 text-gray-300 mx-auto mb-2" />
          <p className="text-xs font-bold text-gray-500">Chưa ghi nhận dữ liệu tuyến đường sự cố trong kỳ này.</p>
        </div>
      ) : (
        <div className="space-y-3.5">
          {routes.map((route, idx) => {
            const barWidth = Math.max(8, Math.round((route.incidentCount / maxCount) * 100));
            const rankClass =
              idx === 0
                ? 'bg-red-500 text-white shadow-sm shadow-red-200'
                : idx === 1
                ? 'bg-orange-500 text-white shadow-sm shadow-orange-200'
                : idx === 2
                ? 'bg-amber-500 text-white shadow-sm shadow-amber-200'
                : 'bg-gray-100 text-gray-600';

            return (
              <div
                key={`${route.routeName}-${idx}`}
                className="p-3.5 rounded-xl bg-slate-50/70 border border-slate-100 hover:bg-orange-50/20 hover:border-orange-200 transition-all space-y-2"
              >
                {/* Row 1: Rank + Route Name + Count */}
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-2.5 min-w-0 flex-1">
                    <span
                      className={`w-6 h-6 rounded-lg text-[11px] font-black flex items-center justify-center flex-shrink-0 mt-0.5 ${rankClass}`}
                    >
                      {idx + 1}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="font-bold text-gray-900 text-sm truncate" title={route.routeName}>
                        {route.routeName}
                      </div>
                      <div className="text-[11px] text-gray-500 font-medium truncate mt-0.5">
                        {route.areaName}
                      </div>
                    </div>
                  </div>

                  <div className="text-right flex-shrink-0">
                    <div className="text-sm font-black text-gray-900">{route.incidentCount} ca</div>
                    <div className="text-[11px] font-bold text-red-600">{route.percentage}%</div>
                  </div>
                </div>

                {/* Row 2: Progress bar */}
                <div className="w-full h-2 bg-gray-200/80 rounded-full overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all duration-500 ${
                      idx === 0
                        ? 'bg-gradient-to-r from-red-500 to-orange-500'
                        : 'bg-gradient-to-r from-orange-500 to-amber-400'
                    }`}
                    style={{ width: `${barWidth}%` }}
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
