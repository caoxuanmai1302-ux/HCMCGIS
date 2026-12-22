import { ArrowRight, MapPin } from 'lucide-react';
import { Line } from 'react-chartjs-2';
import { HcmcLeafletMap } from '../components/HcmcLeafletMap';
import { useLanguage } from '../i18n/LanguageContext';
import { classifyIndexValueLang, getIndexName } from '../i18n/indexLabels';
import { INDEX_METADATA } from '../shared/indices';

export function OverviewPage({
  overview,
  overviewGeoJson,
  activeOverviewLayer,
  onChangeOverviewLayer,
  onNavigate,
  customBoundary = null,
  activeRaster = null,
}) {
  const { isEn } = useLanguage();

  if (!overview) {
    return (
      <div className="space-y-6 animate-pulse">
        <div className="h-24 bg-white border border-slate-200 rounded-lg" />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="h-28 bg-white border border-slate-200 rounded-lg" />
          ))}
        </div>
        <div className="h-96 bg-white border border-slate-200 rounded-lg" />
      </div>
    );
  }

  const chartData = {
    labels: overview.timeSeries.map((t) => t.period),
    datasets: [
      {
        label: 'LST (°C)',
        data: overview.timeSeries.map((t) => t.lst),
        borderColor: '#dc2626',
        backgroundColor: 'rgba(220, 38, 38, 0.08)',
        borderWidth: 2,
        pointRadius: 2,
        tension: 0.25,
        yAxisID: 'yLst',
      },
      {
        label: 'NDVI',
        data: overview.timeSeries.map((t) => t.ndvi),
        borderColor: '#059669',
        backgroundColor: 'rgba(5, 150, 105, 0.08)',
        borderWidth: 2,
        pointRadius: 2,
        tension: 0.25,
        yAxisID: 'yIndex',
      },
      {
        label: 'TVDI',
        data: overview.timeSeries.map((t) => t.tvdi),
        borderColor: '#0284c7',
        backgroundColor: 'rgba(2, 132, 199, 0.08)',
        borderWidth: 2,
        pointRadius: 2,
        tension: 0.25,
        yAxisID: 'yIndex',
      },
    ],
  };

  const chartOptions = {
    responsive: true,
    maintainAspectRatio: false,
    interaction: { mode: 'index', intersect: false },
    plugins: {
      legend: {
        position: 'top',
        align: 'end',
        labels: { boxWidth: 12, usePointStyle: true, font: { size: 12 } },
      },
      tooltip: {
        backgroundColor: '#0f172a',
        padding: 10,
      },
    },
    scales: {
      x: {
        grid: { display: false },
        ticks: { maxTicksLimit: 10, font: { size: 11 } },
      },
      yLst: {
        type: 'linear',
        position: 'left',
        title: { display: true, text: 'LST (°C)', font: { size: 11 } },
        grid: { color: 'rgba(148, 163, 184, 0.16)' },
      },
      yIndex: {
        type: 'linear',
        position: 'right',
        min: 0,
        max: 1,
        title: { display: true, text: 'NDVI / TVDI', font: { size: 11 } },
        grid: { drawOnChartArea: false },
      },
    },
  };

  const updatedText = new Date(overview.updatedAt).toLocaleString(isEn ? 'en-US' : 'vi-VN');
  const hasData = overview.recordCount > 0 && overview.timeSeries.length > 0;
  const fmtVal = (v, d) => (hasData && Number.isFinite(v) ? v.toFixed(d) : '—');
  const fmtDelta = (v, d, suffix = '') =>
    hasData && Number.isFinite(v)
      ? `${v > 0 ? '+' : ''}${v.toFixed(d)}${suffix}`
      : isEn
      ? 'No data'
      : 'Chưa có dữ liệu';
  const unitCount = customBoundary?.featureCount ?? overviewGeoJson?.features?.length ?? 168;
  const vegStatus = hasData
    ? classifyIndexValueLang('ndvi', overview.averages.ndvi, isEn)
    : isEn
    ? 'No data'
    : 'Chưa có dữ liệu';
  const droughtStatus = hasData
    ? classifyIndexValueLang('tvdi', overview.averages.tvdi, isEn)
    : isEn
    ? 'No data'
    : 'Chưa có dữ liệu';

  return (
    <div className="space-y-6">
      <section className="bg-white border border-slate-200 rounded-lg p-6">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="space-y-1.5 max-w-3xl">
            <div className="text-xs font-medium text-sky-700">
              {isEn
                ? `Ho Chi Minh City (${unitCount} administrative units) · Period ${overview.timeframe}`
                : `${overview.studyArea} · Giai đoạn ${overview.timeframe}`}
            </div>
            <h1 className="text-xl lg:text-2xl font-semibold text-slate-900 tracking-tight text-balance">
              {isEn
                ? 'HCMC Land Surface Temperature, Vegetation & Drought Monitoring and Forecasting System'
                : overview.systemName}
            </h1>
            <div className="text-xs text-slate-500 flex flex-wrap items-center gap-x-2 gap-y-1">
              <span>
                {isEn ? 'Latest period:' : 'Kỳ dữ liệu hiện hành:'}{' '}
                <strong className="font-mono text-slate-700">{overview.latestPeriod}</strong>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                {isEn ? 'Updated:' : 'Cập nhật:'} <span className="font-mono">{updatedText}</span>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                {isEn ? 'Total records:' : 'Tổng số bản ghi:'}{' '}
                <span className="font-mono tabular-nums">{overview.recordCount}</span>
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => onNavigate('map')}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-sky-700 hover:bg-sky-800 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {isEn ? 'Open WebGIS Map' : 'Mở bản đồ WebGIS'}
              <ArrowRight className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => onNavigate('forecast')}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {isEn ? 'LSTM / GRU Forecast' : 'Dự báo LSTM / GRU'}
            </button>
          </div>
        </div>

        <div className="mt-4 pt-3 border-t border-slate-100 text-xs flex flex-wrap items-center justify-between gap-2 text-slate-600">
          <span className="flex flex-wrap items-center gap-2">
            <span>
              <strong className="text-slate-800">
                {isEn ? 'Data source:' : 'Nguồn dữ liệu:'}
              </strong>{' '}
              {overview.sourceLabel}
            </span>
            <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-slate-100 text-slate-700">
              {overview.sourceMode === 'historical'
                ? isEn
                  ? 'Historical'
                  : 'Lịch sử (historical)'
                : overview.sourceMode === 'uploaded'
                ? isEn
                  ? 'Uploaded'
                  : 'Tải lên (uploaded)'
                : isEn
                ? 'Empty'
                : 'Chưa nạp (empty)'}
            </span>
          </span>
          {overview.sourceMode === 'empty' && (
            <button
              type="button"
              onClick={() => onNavigate('data')}
              className="text-sky-700 font-medium hover:underline cursor-pointer"
            >
              {isEn
                ? 'Load .TIF / CSV in Data Management'
                : 'Nạp ảnh .TIF / Tính CSV trong Quản lý dữ liệu'}
            </button>
          )}
        </div>
      </section>

      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">
            {isEn ? 'Mean Land Surface Temp' : 'Nhiệt độ bề mặt trung bình'}
          </div>
          <div className="mt-2 flex items-baseline gap-1.5">
            <span className="text-2xl font-semibold font-mono tabular-nums text-slate-900">
              {fmtVal(overview.averages.lst, 2)}
            </span>
            <span className="text-xs font-mono text-slate-500">°C</span>
          </div>
          <div className="mt-2 text-xs text-slate-600 font-mono tabular-nums">
            {isEn ? 'YoY change:' : 'So với cùng kỳ năm trước:'}{' '}
            <span
              className={
                Number.isFinite(overview.deltasVsPreviousYear.lst)
                  ? overview.deltasVsPreviousYear.lst > 0
                    ? 'text-rose-700'
                    : 'text-emerald-700'
                  : 'text-slate-500'
              }
            >
              {fmtDelta(overview.deltasVsPreviousYear.lst, 2, ' °C')}
            </span>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">
            {isEn ? 'Mean NDVI' : 'Giá trị NDVI trung bình'}
          </div>
          <div className="mt-2 flex items-baseline gap-1.5">
            <span className="text-2xl font-semibold font-mono tabular-nums text-emerald-700">
              {fmtVal(overview.averages.ndvi, 3)}
            </span>
            <span className="text-xs font-mono text-slate-500">[-1..1]</span>
          </div>
          <div className="mt-2 text-xs text-slate-600 font-mono tabular-nums">
            {isEn ? 'YoY change:' : 'Biến động năm:'}{' '}
            <span
              className={
                Number.isFinite(overview.deltasVsPreviousYear.ndvi)
                  ? overview.deltasVsPreviousYear.ndvi >= 0
                    ? 'text-emerald-700'
                    : 'text-rose-700'
                  : 'text-slate-500'
              }
            >
              {fmtDelta(overview.deltasVsPreviousYear.ndvi, 3)}
            </span>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">
            {isEn ? 'Mean TVDI' : 'Giá trị TVDI trung bình'}
          </div>
          <div className="mt-2 flex items-baseline gap-1.5">
            <span className="text-2xl font-semibold font-mono tabular-nums text-sky-700">
              {fmtVal(overview.averages.tvdi, 3)}
            </span>
            <span className="text-xs font-mono text-slate-500">[0..1]</span>
          </div>
          <div className="mt-2 text-xs text-slate-600 font-mono tabular-nums">
            {isEn ? 'YoY change:' : 'Biến động năm:'}{' '}
            <span
              className={
                Number.isFinite(overview.deltasVsPreviousYear.tvdi)
                  ? overview.deltasVsPreviousYear.tvdi > 0
                    ? 'text-amber-700'
                    : 'text-emerald-700'
                  : 'text-slate-500'
              }
            >
              {fmtDelta(overview.deltasVsPreviousYear.tvdi, 3)}
            </span>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">
            {isEn ? 'Vegetation Status' : 'Tình trạng thực vật'}
          </div>
          <div className="mt-2 text-base font-semibold text-slate-900">{vegStatus}</div>
          <div className="mt-2 text-xs text-slate-600 font-mono tabular-nums">
            VCI: {fmtVal(overview.averages.vci, 1)}
            {Number.isFinite(overview.averages.vci) ? '%' : ''} · VHI:{' '}
            {fmtVal(overview.averages.vhi, 1)}
            {Number.isFinite(overview.averages.vhi) ? '%' : ''}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">
            {isEn ? 'Drought Status' : 'Tình trạng khô hạn'}
          </div>
          <div className="mt-2 text-base font-semibold text-slate-900">{droughtStatus}</div>
          <div className="mt-2 text-xs text-slate-600 font-mono tabular-nums">
            {isEn ? 'Mean TCI:' : 'TCI trung bình:'} {fmtVal(overview.averages.tci, 1)}
            {Number.isFinite(overview.averages.tci) ? '%' : ''}
          </div>
        </div>
      </section>

      <section className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-stretch">
        <div className="xl:col-span-7 bg-white border border-slate-200 rounded-lg p-5 flex flex-col">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pb-4 border-b border-slate-100">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                {isEn
                  ? `LST, NDVI & TVDI Trends (${overview.timeframe})`
                  : `Biến động LST, NDVI và TVDI giai đoạn ${overview.timeframe}`}
              </h2>
              <p className="text-xs text-slate-500">
                {isEn
                  ? `Mean across ${unitCount} Ho Chi Minh City administrative units per period`
                  : `Trung bình toàn ${unitCount} đơn vị hành chính TP. Hồ Chí Minh theo từng kỳ`}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('analytics')}
              className="text-xs font-medium text-sky-700 hover:text-sky-800 whitespace-nowrap cursor-pointer"
            >
              {isEn ? 'View detailed analytics →' : 'Xem phân tích chuyên sâu →'}
            </button>
          </div>
          <div className="mt-4 h-[360px]">
            {hasData ? (
              <Line data={chartData} options={chartOptions} />
            ) : (
              <div className="h-full flex flex-col items-center justify-center text-center px-6 bg-slate-50 rounded-md border border-dashed border-slate-200">
                <p className="text-sm font-medium text-slate-800">
                  {isEn ? 'No statistical time series yet' : 'Chưa có chuỗi dữ liệu thống kê'}
                </p>
                <p className="text-xs text-slate-500 mt-1 max-w-md">
                  {isEn
                    ? 'Open Data Management to compute zonal CSV statistics from GeoTIFF (.tif) layers or upload a CSV file.'
                    : 'Hãy vào trang Quản lý dữ liệu để tính bảng Zonal CSV từ các ảnh GeoTIFF (.tif) theo ranh giới đã nạp hoặc tải file CSV lên.'}
                </p>
                <button
                  type="button"
                  onClick={() => onNavigate('data')}
                  className="mt-3 px-3.5 py-1.5 text-xs font-medium text-white bg-sky-700 hover:bg-sky-800 rounded-md cursor-pointer"
                >
                  {isEn ? 'Go to Data Management' : 'Đi tới Quản lý dữ liệu'}
                </button>
              </div>
            )}
          </div>
        </div>

        <div className="xl:col-span-5 bg-white border border-slate-200 rounded-lg p-5 flex flex-col">
          <div className="flex items-center justify-between gap-3 pb-4 border-b border-slate-100">
            <div className="flex items-center gap-2">
              <MapPin className="w-4 h-4 text-sky-700 shrink-0" />
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  {isEn ? 'Ho Chi Minh City Overview Map' : 'Bản đồ tổng quan TP. Hồ Chí Minh'}
                </h2>
                <p className="text-xs text-slate-500">
                  {isEn
                    ? `Period ${overview.latestPeriod} · Layer ${INDEX_METADATA[activeOverviewLayer].code}`
                    : `Kỳ ${overview.latestPeriod} · Lớp ${INDEX_METADATA[activeOverviewLayer].code}`}
                </p>
              </div>
            </div>

            <select
              aria-label={
                isEn ? 'Select overview map index' : 'Chọn chỉ số hiển thị bản đồ tổng quan'
              }
              value={activeOverviewLayer}
              onChange={(e) => onChangeOverviewLayer(e.target.value)}
              className="text-xs border border-slate-300 rounded-md px-2.5 py-1.5 bg-white text-slate-800"
            >
              {Object.values(INDEX_METADATA).map((m) => (
                <option key={m.key} value={m.key}>
                  {m.code} — {getIndexName(m, isEn)}
                </option>
              ))}
            </select>
          </div>

          <div className="mt-4 flex-1">
            <HcmcLeafletMap
              geojson={overviewGeoJson}
              activeIndex={activeOverviewLayer}
              basemap="light"
              showBoundary={Boolean(customBoundary)}
              showChoropleth={true}
              showLabels={false}
              activeRaster={activeRaster}
              customBoundary={customBoundary}
              heightClass="h-[360px]"
            />
          </div>
        </div>
      </section>
    </div>
  );
}
