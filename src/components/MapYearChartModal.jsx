import { BarChart3, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Bar, Doughnut, Line, Scatter } from 'react-chartjs-2';
import { useLanguage } from '../i18n/LanguageContext';
import { classifyIndexValueLang, getIndexName } from '../i18n/indexLabels';
import { sampleRasterAtLatLng } from '../services/geotiffProcessor';
import { getColorForIndex, INDEX_METADATA } from '../shared/indices';

const ALL_INDICES = ['lst', 'ndvi', 'tvdi', 'vci', 'tci', 'vhi'];

export function MapYearChartModal({
  isOpen,
  onClose,
  viewMode,
  selectedYear,
  compareYearA,
  compareYearB,
  compareRows = [],
  activeIndex,
  onChangeIndex,
  geojson,
  activeRaster = null,
  records = [],
  forecastModel = 'LSTM',
}) {
  const { isEn } = useLanguage();
  const [rankMode, setRankMode] = useState('highest');
  const [trendChartMode, setTrendChartMode] = useState('active');

  const meta = INDEX_METADATA[activeIndex] ?? INDEX_METADATA.lst;
  const isCompare = viewMode === 'compare';
  const isForecast = viewMode === 'forecast';

  const unitRows = useMemo(() => {
    const features = geojson?.features ?? [];
    return features
      .map((f) => {
        const p = f?.properties ?? {};
        const rawVal = p[activeIndex];
        let val = rawVal !== null && rawVal !== undefined && rawVal !== '' ? Number(rawVal) : NaN;
        if (
          !Number.isFinite(val) &&
          activeRaster &&
          Number.isFinite(p.centroidLat) &&
          Number.isFinite(p.centroidLng)
        ) {
          const sampled = sampleRasterAtLatLng(activeRaster, p.centroidLat, p.centroidLng);
          if (sampled !== null && Number.isFinite(sampled)) {
            val = sampled;
          }
        }
        return {
          districtId: p.districtId ?? p.districtName ?? '',
          districtName: p.districtName || 'Đơn vị hành chính',
          districtType: p.districtType || '',
          value: Number.isFinite(val) ? val : null,
          lst: p.lst !== null && p.lst !== undefined && Number.isFinite(Number(p.lst)) ? Number(p.lst) : null,
          ndvi: p.ndvi !== null && p.ndvi !== undefined && Number.isFinite(Number(p.ndvi)) ? Number(p.ndvi) : null,
        };
      })
      .filter((r) => r.value !== null);
  }, [geojson, activeIndex, activeRaster]);

  const summary = useMemo(() => {
    if (unitRows.length === 0) return null;
    const sorted = [...unitRows].sort((a, b) => a.value - b.value);
    const sum = sorted.reduce((acc, r) => acc + r.value, 0);
    return {
      count: sorted.length,
      mean: sum / sorted.length,
      minRow: sorted[0],
      maxRow: sorted[sorted.length - 1],
    };
  }, [unitRows]);

  const rankedRows = useMemo(() => {
    const sorted = [...unitRows].sort((a, b) =>
      rankMode === 'lowest' ? a.value - b.value : b.value - a.value
    );
    if (rankMode === 'all' && sorted.length <= 40) return sorted;
    return sorted.slice(0, 15);
  }, [unitRows, rankMode]);

  const classDistribution = useMemo(() => {
    const counts = new Map();
    for (const r of unitRows) {
      const label = classifyIndexValueLang(activeIndex, r.value, isEn);
      const existing = counts.get(label);
      if (existing) {
        existing.count += 1;
      } else {
        counts.set(label, {
          label,
          count: 1,
          color: getColorForIndex(activeIndex, r.value),
        });
      }
    }
    return Array.from(counts.values()).sort((a, b) => b.count - a.count);
  }, [unitRows, activeIndex, isEn]);

  const subAnnualSeries = useMemo(() => {
    if (isCompare || isForecast || !records.length) return [];
    const byPeriod = new Map();
    for (const r of records) {
      if (r.year !== selectedYear) continue;
      const val = Number(r[activeIndex]);
      if (!Number.isFinite(val)) continue;
      const period = String(r.period || r.year);
      const bucket = byPeriod.get(period) ?? [];
      bucket.push(val);
      byPeriod.set(period, bucket);
    }
    return Array.from(byPeriod.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([period, vals]) => ({
        period,
        mean: vals.reduce((s, v) => s + v, 0) / vals.length,
      }));
  }, [records, selectedYear, activeIndex, isCompare, isForecast]);

  const multiYearStats = useMemo(() => {
    if (!records || records.length === 0) return [];
    const byYear = new Map();
    for (const r of records) {
      const y = Number(r.year);
      if (!Number.isFinite(y) || y < 2013 || y > 2035) continue;
      let bucket = byYear.get(y);
      if (!bucket) {
        bucket = {
          year: y,
          lst: [],
          ndvi: [],
          tvdi: [],
          vci: [],
          tci: [],
          vhi: [],
        };
        byYear.set(y, bucket);
      }
      for (const k of ALL_INDICES) {
        const v = Number(r[k]);
        if (Number.isFinite(v)) {
          if (k === 'lst' && v <= 1) continue;
          bucket[k].push(v);
        }
      }
    }
    const summarize = (arr) => {
      if (!arr.length) return null;
      let min = Infinity;
      let max = -Infinity;
      let sum = 0;
      for (const v of arr) {
        if (v < min) min = v;
        if (v > max) max = v;
        sum += v;
      }
      return { min, mean: sum / arr.length, max };
    };
    return Array.from(byYear.values())
      .sort((a, b) => a.year - b.year)
      .map((b) => ({
        year: b.year,
        lst: summarize(b.lst),
        ndvi: summarize(b.ndvi),
        tvdi: summarize(b.tvdi),
        vci: summarize(b.vci),
        tci: summarize(b.tci),
        vhi: summarize(b.vhi),
      }));
  }, [records]);

  const scatterPoints = useMemo(() => {
    if (isCompare || isForecast) return [];
    return unitRows
      .filter((r) => r.lst !== null && r.ndvi !== null)
      .map((r) => ({ x: r.ndvi, y: r.lst, name: r.districtName }));
  }, [unitRows, isCompare, isForecast]);

  const compareRanked = useMemo(() => {
    if (!isCompare) return [];
    const valid = compareRows.filter((r) => r.valA !== null && r.valB !== null);
    if (rankMode === 'lowest') {
      return [...valid].sort((a, b) => a.valB - b.valB).slice(0, 15);
    }
    return [...valid]
      .sort((a, b) => Math.abs(b.delta ?? 0) - Math.abs(a.delta ?? 0))
      .slice(0, 15);
  }, [isCompare, compareRows, rankMode]);

  const compareSummary = useMemo(() => {
    if (!isCompare) return null;
    const valid = compareRows.filter((r) => r.valA !== null && r.valB !== null);
    if (valid.length === 0) return null;
    const meanA = valid.reduce((s, r) => s + r.valA, 0) / valid.length;
    const meanB = valid.reduce((s, r) => s + r.valB, 0) / valid.length;
    const eps = meta.decimals >= 3 ? 0.002 : 0.01;
    let inc = 0;
    let dec = 0;
    let stable = 0;
    for (const r of valid) {
      if (Math.abs(r.delta ?? 0) < eps) stable += 1;
      else if (r.delta > 0) inc += 1;
      else dec += 1;
    }
    return { count: valid.length, meanA, meanB, delta: meanB - meanA, inc, dec, stable };
  }, [isCompare, compareRows, meta.decimals]);

  if (!isOpen) return null;

  const modalTitle = isCompare
    ? isEn
      ? `${meta.code} Comparison Charts (${compareYearA} ↔ ${compareYearB})`
      : `Biểu đồ so sánh ${meta.code} (${compareYearA} ↔ ${compareYearB})`
    : isForecast
    ? isEn
      ? `${meta.code} Forecast Charts (${forecastModel})`
      : `Biểu đồ dự báo ${meta.code} (Mô hình ${forecastModel})`
    : isEn
    ? `${meta.code} Statistics — ${selectedYear}`
    : `Biểu đồ thống kê ${meta.code} — Năm ${selectedYear}`;

  const barData = isCompare
    ? {
        labels: compareRanked.map((r) => r.districtName),
        datasets: [
          {
            label: isEn ? `${compareYearA}` : `Năm ${compareYearA}`,
            data: compareRanked.map((r) => Number(r.valA.toFixed(meta.decimals))),
            backgroundColor: '#94a3b8',
            borderRadius: 3,
          },
          {
            label: isEn ? `${compareYearB}` : `Năm ${compareYearB}`,
            data: compareRanked.map((r) => Number(r.valB.toFixed(meta.decimals))),
            backgroundColor: '#0284c7',
            borderRadius: 3,
          },
        ],
      }
    : {
        labels: rankedRows.map((r) => r.districtName),
        datasets: [
          {
            label: `${meta.code}${meta.unit ? ` (${meta.unit})` : ''}`,
            data: rankedRows.map((r) => Number(r.value.toFixed(meta.decimals))),
            backgroundColor: rankedRows.map((r) => getColorForIndex(activeIndex, r.value)),
            borderRadius: 4,
          },
        ],
      };

  const doughnutData = isCompare && compareSummary
    ? {
        labels: isEn ? ['Increase', 'Stable', 'Decrease'] : ['Tăng', 'Ổn định', 'Giảm'],
        datasets: [
          {
            data: [compareSummary.inc, compareSummary.stable, compareSummary.dec],
            backgroundColor: ['#f59e0b', '#64748b', '#0284c7'],
            borderWidth: 1,
          },
        ],
      }
    : {
        labels: classDistribution.map((c) => c.label),
        datasets: [
          {
            data: classDistribution.map((c) => c.count),
            backgroundColor: classDistribution.map((c) => c.color),
            borderWidth: 1,
          },
        ],
      };

  return (
    <div
      className="fixed inset-0 z-[1000] bg-slate-900/50 backdrop-blur-[1px] flex items-center justify-center p-3 sm:p-6"
      onClick={onClose}
    >
      <div
        className="bg-white border border-slate-200 rounded-xl shadow-2xl w-full max-w-5xl max-h-[90vh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 bg-slate-50">
          <div className="flex items-center gap-2.5 min-w-0">
            <BarChart3 className="w-4 h-4 text-sky-700 shrink-0" />
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-semibold text-slate-900 truncate">
                {modalTitle}
              </h2>
              <p className="text-xs text-slate-500 truncate">{getIndexName(meta, isEn)}</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {ALL_INDICES.map((key) => {
              const m = INDEX_METADATA[key];
              const active = key === activeIndex;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => onChangeIndex(key)}
                  className={`px-2.5 py-1 text-xs font-medium rounded border transition-colors cursor-pointer ${
                    active
                      ? 'bg-sky-700 text-white border-sky-700'
                      : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  {m.code}
                </button>
              );
            })}
            <button
              type="button"
              onClick={onClose}
              aria-label={isEn ? 'Close charts' : 'Đóng biểu đồ'}
              className="ml-1 p-1.5 rounded-md text-slate-500 hover:text-slate-900 hover:bg-slate-200/70 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="p-5 overflow-y-auto space-y-5">
          {!isCompare && !summary ? (
            <div className="py-12 text-center text-sm text-slate-500">
              {isEn
                ? `No statistical data available for ${meta.code} in ${selectedYear}.`
                : `Chưa có dữ liệu thống kê cho ${meta.code} trong năm ${selectedYear}.`}
            </div>
          ) : isCompare && !compareSummary ? (
            <div className="py-12 text-center text-sm text-slate-500">
              {isEn
                ? `Not enough data to compare ${meta.code} between ${compareYearA} and ${compareYearB}.`
                : `Chưa đủ dữ liệu so sánh ${meta.code} giữa năm ${compareYearA} và ${compareYearB}.`}
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                {isCompare ? (
                  <>
                    <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
                      <div className="text-xs text-slate-500">
                        {isEn ? `Mean ${compareYearA}` : `Trung bình ${compareYearA}`}
                      </div>
                      <div className="mt-1 text-lg font-semibold font-mono tabular-nums text-slate-900">
                        {compareSummary.meanA.toFixed(meta.decimals)} {meta.unit}
                      </div>
                    </div>
                    <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
                      <div className="text-xs text-slate-500">
                        {isEn ? `Mean ${compareYearB}` : `Trung bình ${compareYearB}`}
                      </div>
                      <div className="mt-1 text-lg font-semibold font-mono tabular-nums text-sky-700">
                        {compareSummary.meanB.toFixed(meta.decimals)} {meta.unit}
                      </div>
                    </div>
                    <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
                      <div className="text-xs text-slate-500">
                        {isEn ? 'Mean Difference' : 'Chênh lệch trung bình'}
                      </div>
                      <div className="mt-1 text-lg font-semibold font-mono tabular-nums text-slate-900">
                        {compareSummary.delta >= 0 ? '+' : ''}
                        {compareSummary.delta.toFixed(meta.decimals)} {meta.unit}
                      </div>
                    </div>
                    <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
                      <div className="text-xs text-slate-500">
                        {isEn ? 'Administrative Units' : 'Đơn vị hành chính'}
                      </div>
                      <div className="mt-1 text-lg font-semibold font-mono tabular-nums text-slate-900">
                        {compareSummary.count}
                      </div>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
                      <div className="text-xs text-slate-500">
                        {isEn ? `Mean (${meta.code})` : `Trung bình (${meta.code})`}
                      </div>
                      <div className="mt-1 text-lg font-semibold font-mono tabular-nums text-sky-700">
                        {summary.mean.toFixed(meta.decimals)} {meta.unit}
                      </div>
                    </div>
                    <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
                      <div className="text-xs text-slate-500">
                        {isEn ? 'Lowest' : 'Thấp nhất'}
                      </div>
                      <div className="mt-1 text-lg font-semibold font-mono tabular-nums text-slate-900">
                        {summary.minRow.value.toFixed(meta.decimals)} {meta.unit}
                      </div>
                      <div className="text-[11px] text-slate-500 truncate">
                        {summary.minRow.districtName}
                      </div>
                    </div>
                    <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
                      <div className="text-xs text-slate-500">
                        {isEn ? 'Highest' : 'Cao nhất'}
                      </div>
                      <div className="mt-1 text-lg font-semibold font-mono tabular-nums text-rose-700">
                        {summary.maxRow.value.toFixed(meta.decimals)} {meta.unit}
                      </div>
                      <div className="text-[11px] text-slate-500 truncate">
                        {summary.maxRow.districtName}
                      </div>
                    </div>
                    <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
                      <div className="text-xs text-slate-500">
                        {isEn ? 'Administrative Units' : 'Đơn vị hành chính'}
                      </div>
                      <div className="mt-1 text-lg font-semibold font-mono tabular-nums text-slate-900">
                        {summary.count}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {isForecast
                          ? isEn
                            ? `Forecast ${forecastModel}`
                            : `Dự báo ${forecastModel}`
                          : isEn
                          ? `Year ${selectedYear}`
                          : `Năm ${selectedYear}`}
                      </div>
                    </div>
                  </>
                )}
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                    <h3 className="text-sm font-semibold text-slate-900">
                      {isCompare
                        ? isEn
                          ? `${meta.code} Comparison by Unit`
                          : `So sánh ${meta.code} theo đơn vị hành chính`
                        : isEn
                        ? `${meta.code} Ranking by Unit`
                        : `Xếp hạng ${meta.code} theo đơn vị hành chính`}
                    </h3>
                    <div className="inline-flex bg-slate-100 p-0.5 rounded text-xs">
                      <button
                        type="button"
                        onClick={() => setRankMode('highest')}
                        className={`px-2 py-1 rounded font-medium cursor-pointer ${
                          rankMode === 'highest'
                            ? 'bg-white text-sky-700 shadow-sm'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {isCompare
                          ? isEn
                            ? 'Largest change'
                            : 'Biến động lớn nhất'
                          : isEn
                          ? 'Top 15 Highest'
                          : 'Top 15 cao nhất'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setRankMode('lowest')}
                        className={`px-2 py-1 rounded font-medium cursor-pointer ${
                          rankMode === 'lowest'
                            ? 'bg-white text-sky-700 shadow-sm'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {isEn ? 'Top 15 Lowest' : 'Top 15 thấp nhất'}
                      </button>
                      {!isCompare && unitRows.length <= 40 && (
                        <button
                          type="button"
                          onClick={() => setRankMode('all')}
                          className={`px-2 py-1 rounded font-medium cursor-pointer ${
                            rankMode === 'all'
                              ? 'bg-white text-sky-700 shadow-sm'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          {isEn ? `All (${unitRows.length})` : `Tất cả (${unitRows.length})`}
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="h-80">
                    <Bar
                      data={barData}
                      options={{
                        indexAxis: 'y',
                        responsive: true,
                        maintainAspectRatio: false,
                        plugins: {
                          legend: {
                            display: isCompare,
                            position: 'top',
                          },
                        },
                        scales: {
                          x: {
                            grid: { color: 'rgba(148,163,184,0.16)' },
                          },
                          y: {
                            ticks: { font: { size: 11 } },
                            grid: { display: false },
                          },
                        },
                      }}
                    />
                  </div>
                </div>

                <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-4 flex flex-col">
                  <h3 className="text-sm font-semibold text-slate-900 mb-3">
                    {isCompare
                      ? isEn
                        ? 'Share of Trend Direction by Unit'
                        : 'Tỷ lệ xu hướng biến động các đơn vị'
                      : isEn
                      ? `${meta.code} Class Distribution`
                      : `Phân bố mức phân loại ${meta.code}`}
                  </h3>
                  <div className="h-64 flex-1">
                    <Doughnut
                      data={doughnutData}
                      options={{
                        responsive: true,
                        maintainAspectRatio: false,
                        plugins: {
                          legend: {
                            position: 'bottom',
                            labels: { boxWidth: 12, font: { size: 11 } },
                          },
                        },
                      }}
                    />
                  </div>
                </div>
              </div>

              {subAnnualSeries.length > 1 && (
                <div className="bg-white border border-slate-200 rounded-lg p-4">
                  <h3 className="text-sm font-semibold text-slate-900 mb-3">
                    {isEn
                      ? `Sub-annual ${meta.code} trend in ${selectedYear}`
                      : `Diễn biến ${meta.code} theo các kỳ trong năm ${selectedYear}`}
                  </h3>
                  <div className="h-64">
                    <Line
                      data={{
                        labels: subAnnualSeries.map((s) => s.period),
                        datasets: [
                          {
                            label: isEn ? `${meta.code} mean` : `${meta.code} trung bình`,
                            data: subAnnualSeries.map((s) =>
                              Number(s.mean.toFixed(meta.decimals))
                            ),
                            borderColor: '#0284c7',
                            backgroundColor: 'rgba(2, 132, 199, 0.12)',
                            borderWidth: 2,
                            fill: true,
                            tension: 0.25,
                          },
                        ],
                      }}
                      options={{
                        responsive: true,
                        maintainAspectRatio: false,
                        plugins: { legend: { display: false } },
                      }}
                    />
                  </div>
                </div>
              )}

              {subAnnualSeries.length <= 1 && scatterPoints.length >= 5 && (
                <div className="bg-white border border-slate-200 rounded-lg p-4">
                  <h3 className="text-sm font-semibold text-slate-900 mb-1">
                    {isEn
                      ? `LST–NDVI Correlation across Administrative Units (${selectedYear})`
                      : `Tương quan LST – NDVI giữa các đơn vị hành chính (${selectedYear})`}
                  </h3>
                  <p className="text-xs text-slate-500 mb-3">
                    {isEn
                      ? `Each point represents an administrative unit in ${selectedYear}`
                      : `Mỗi điểm đại diện cho một đơn vị hành chính trong năm ${selectedYear}`}
                  </p>
                  <div className="h-64">
                    <Scatter
                      data={{
                        datasets: [
                          {
                            label: isEn
                              ? 'Administrative unit (NDVI, LST)'
                              : 'Đơn vị hành chính (NDVI, LST)',
                            data: scatterPoints,
                            backgroundColor: 'rgba(2, 132, 199, 0.65)',
                            pointRadius: 4,
                          },
                        ],
                      }}
                      options={{
                        responsive: true,
                        maintainAspectRatio: false,
                        plugins: {
                          tooltip: {
                            callbacks: {
                              label: (ctx) => {
                                const pt = ctx.raw;
                                return `${pt.name}: NDVI ${pt.x.toFixed(3)}, LST ${pt.y.toFixed(2)}°C`;
                              },
                            },
                          },
                        },
                        scales: {
                          x: { title: { display: true, text: 'NDVI' } },
                          y: { title: { display: true, text: 'LST (°C)' } },
                        },
                      }}
                    />
                  </div>
                </div>
              )}
            </>
          )}

          {multiYearStats.length > 1 && (
            <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">
                    {isEn
                      ? `Multi-year Index Trends (${multiYearStats[0].year}–${multiYearStats[multiYearStats.length - 1].year})`
                      : `Biểu đồ diễn biến các chỉ số giai đoạn ${multiYearStats[0].year}–${multiYearStats[multiYearStats.length - 1].year}`}
                  </h3>
                  <p className="text-xs text-slate-500">
                    {trendChartMode === 'active'
                      ? isEn
                        ? `Annual Mean, Min, and Max series for ${meta.code}`
                        : `Chuỗi Trung bình, Thấp nhất và Cao nhất theo năm của ${meta.code}`
                      : trendChartMode === 'surface'
                      ? isEn
                        ? 'Annual mean comparison of LST (°C), NDVI, and TVDI'
                        : 'Đối sánh trung bình năm giữa LST (°C), NDVI và TVDI'
                      : isEn
                      ? 'Annual mean comparison of Kogan indices: VCI, TCI, and VHI (%)'
                      : 'Đối sánh trung bình năm giữa nhóm chỉ số Kogan: VCI, TCI và VHI (%)'}
                  </p>
                </div>

                <div className="inline-flex flex-wrap bg-slate-100 p-0.5 rounded text-xs">
                  <button
                    type="button"
                    onClick={() => setTrendChartMode('active')}
                    className={`px-2.5 py-1 rounded font-medium cursor-pointer ${
                      trendChartMode === 'active'
                        ? 'bg-white text-sky-700 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {meta.code} {isEn ? '(Min/Mean/Max)' : '(Min/TB/Max)'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setTrendChartMode('surface')}
                    className={`px-2.5 py-1 rounded font-medium cursor-pointer ${
                      trendChartMode === 'surface'
                        ? 'bg-white text-sky-700 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    LST · NDVI · TVDI
                  </button>
                  <button
                    type="button"
                    onClick={() => setTrendChartMode('kogan')}
                    className={`px-2.5 py-1 rounded font-medium cursor-pointer ${
                      trendChartMode === 'kogan'
                        ? 'bg-white text-sky-700 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    VCI · TCI · VHI
                  </button>
                </div>
              </div>

              <div className="h-72">
                {trendChartMode === 'active' ? (
                  <Line
                    data={{
                      labels: multiYearStats.map((y) => String(y.year)),
                      datasets: [
                        {
                          label: isEn ? `${meta.code} Max` : `${meta.code} Cao nhất`,
                          data: multiYearStats.map((y) =>
                            y[activeIndex]
                              ? Number(y[activeIndex].max.toFixed(meta.decimals))
                              : null
                          ),
                          borderColor: '#ef4444',
                          backgroundColor: 'rgba(239, 68, 68, 0.08)',
                          borderWidth: 1.5,
                          borderDash: [4, 4],
                          pointRadius: 3,
                          tension: 0.25,
                        },
                        {
                          label: isEn ? `${meta.code} Mean` : `${meta.code} Trung bình`,
                          data: multiYearStats.map((y) =>
                            y[activeIndex]
                              ? Number(y[activeIndex].mean.toFixed(meta.decimals))
                              : null
                          ),
                          borderColor: '#0284c7',
                          backgroundColor: 'rgba(2, 132, 199, 0.14)',
                          borderWidth: 2.5,
                          fill: true,
                          pointRadius: 4,
                          tension: 0.25,
                        },
                        {
                          label: isEn ? `${meta.code} Min` : `${meta.code} Thấp nhất`,
                          data: multiYearStats.map((y) =>
                            y[activeIndex]
                              ? Number(y[activeIndex].min.toFixed(meta.decimals))
                              : null
                          ),
                          borderColor: '#10b981',
                          backgroundColor: 'rgba(16, 185, 129, 0.08)',
                          borderWidth: 1.5,
                          borderDash: [4, 4],
                          pointRadius: 3,
                          tension: 0.25,
                        },
                      ],
                    }}
                    options={{
                      responsive: true,
                      maintainAspectRatio: false,
                      interaction: { mode: 'index', intersect: false },
                      plugins: {
                        legend: { position: 'top', labels: { boxWidth: 14, font: { size: 11 } } },
                      },
                      scales: {
                        y: {
                          title: {
                            display: Boolean(meta.unit),
                            text: meta.unit || meta.code,
                          },
                          grid: { color: 'rgba(148,163,184,0.16)' },
                        },
                      },
                    }}
                  />
                ) : trendChartMode === 'surface' ? (
                  <Line
                    data={{
                      labels: multiYearStats.map((y) => String(y.year)),
                      datasets: [
                        {
                          label: isEn ? 'LST mean (°C)' : 'LST trung bình (°C)',
                          data: multiYearStats.map((y) =>
                            y.lst ? Number(y.lst.mean.toFixed(2)) : null
                          ),
                          borderColor: '#ea580c',
                          backgroundColor: 'rgba(234, 88, 12, 0.12)',
                          borderWidth: 2.5,
                          yAxisID: 'yLst',
                          pointRadius: 4,
                          tension: 0.25,
                        },
                        {
                          label: isEn ? 'NDVI mean' : 'NDVI trung bình',
                          data: multiYearStats.map((y) =>
                            y.ndvi ? Number(y.ndvi.mean.toFixed(3)) : null
                          ),
                          borderColor: '#16a34a',
                          backgroundColor: 'rgba(22, 163, 74, 0.12)',
                          borderWidth: 2,
                          yAxisID: 'yUnit',
                          pointRadius: 4,
                          tension: 0.25,
                        },
                        {
                          label: isEn ? 'TVDI mean' : 'TVDI trung bình',
                          data: multiYearStats.map((y) =>
                            y.tvdi ? Number(y.tvdi.mean.toFixed(3)) : null
                          ),
                          borderColor: '#dc2626',
                          backgroundColor: 'rgba(220, 38, 38, 0.12)',
                          borderWidth: 2,
                          yAxisID: 'yUnit',
                          pointRadius: 4,
                          tension: 0.25,
                        },
                      ],
                    }}
                    options={{
                      responsive: true,
                      maintainAspectRatio: false,
                      interaction: { mode: 'index', intersect: false },
                      plugins: {
                        legend: { position: 'top', labels: { boxWidth: 14, font: { size: 11 } } },
                      },
                      scales: {
                        yLst: {
                          type: 'linear',
                          position: 'left',
                          title: { display: true, text: 'LST (°C)' },
                          grid: { color: 'rgba(148,163,184,0.16)' },
                        },
                        yUnit: {
                          type: 'linear',
                          position: 'right',
                          min: 0,
                          max: 1,
                          title: { display: true, text: 'NDVI / TVDI (0–1)' },
                          grid: { drawOnChartArea: false },
                        },
                      },
                    }}
                  />
                ) : (
                  <Line
                    data={{
                      labels: multiYearStats.map((y) => String(y.year)),
                      datasets: [
                        {
                          label: 'VCI (%)',
                          data: multiYearStats.map((y) =>
                            y.vci ? Number(y.vci.mean.toFixed(1)) : null
                          ),
                          borderColor: '#16a34a',
                          backgroundColor: 'rgba(22, 163, 74, 0.1)',
                          borderWidth: 2,
                          pointRadius: 4,
                          tension: 0.25,
                        },
                        {
                          label: 'TCI (%)',
                          data: multiYearStats.map((y) =>
                            y.tci ? Number(y.tci.mean.toFixed(1)) : null
                          ),
                          borderColor: '#f59e0b',
                          backgroundColor: 'rgba(245, 158, 11, 0.1)',
                          borderWidth: 2,
                          pointRadius: 4,
                          tension: 0.25,
                        },
                        {
                          label: 'VHI (%)',
                          data: multiYearStats.map((y) =>
                            y.vhi ? Number(y.vhi.mean.toFixed(1)) : null
                          ),
                          borderColor: '#0284c7',
                          backgroundColor: 'rgba(2, 132, 199, 0.12)',
                          borderWidth: 2.5,
                          pointRadius: 4,
                          tension: 0.25,
                        },
                      ],
                    }}
                    options={{
                      responsive: true,
                      maintainAspectRatio: false,
                      interaction: { mode: 'index', intersect: false },
                      plugins: {
                        legend: { position: 'top', labels: { boxWidth: 14, font: { size: 11 } } },
                      },
                      scales: {
                        y: {
                          min: 0,
                          max: 100,
                          title: { display: true, text: isEn ? 'Index (%)' : 'Chỉ số (%)' },
                          grid: { color: 'rgba(148,163,184,0.16)' },
                        },
                      },
                    }}
                  />
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
