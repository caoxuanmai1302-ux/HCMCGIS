import { useEffect, useState } from 'react';
import { Bar, Line, Scatter } from 'react-chartjs-2';
import { useLanguage } from '../i18n/LanguageContext';
import { getIndexName } from '../i18n/indexLabels';
import { INDEX_METADATA } from '../shared/indices';

const ALL_INDICES = ['lst', 'ndvi', 'tvdi', 'vci', 'tci', 'vhi'];

export function AnalyticsPage({
  districts,
  theme = 'light',
}) {
  const { isEn } = useLanguage();
  const [selectedIndex, setSelectedIndex] = useState('lst');
  const [compareIndex, setCompareIndex] = useState('ndvi');
  const [startYear, setStartYear] = useState(2017);
  const [endYear, setEndYear] = useState(2026);
  const [districtId, setDistrictId] = useState('all');

  const [records, setRecords] = useState([]);
  const [correlation, setCorrelation] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    setLoading(true);
    const params = new URLSearchParams({
      startYear: String(startYear),
      endYear: String(endYear),
      districtId,
    });

    Promise.all([
      fetch(`/api/observations?${params}`).then((r) => r.json()),
      fetch(`/api/analytics/correlation?${params}`).then((r) => r.json()),
    ])
      .then(([obsData, corrData]) => {
        if (!active) return;
        setRecords(obsData.records ?? []);
        setCorrelation(corrData);
        setLoading(false);
      })
      .catch(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [startYear, endYear, districtId]);

  const meta = INDEX_METADATA[selectedIndex];
  const compareMeta = INDEX_METADATA[compareIndex];

  const periodAgg = (() => {
    const map = new Map();
    for (const r of records) {
      const list = map.get(r.period) ?? [];
      list.push(r);
      map.set(r.period, list);
    }
    const keys = Array.from(map.keys()).sort();
    return keys.map((p) => {
      const list = map.get(p);
      const selVals = list.map((r) => r[selectedIndex]).filter((v) => Number.isFinite(v));
      const compVals = list.map((r) => r[compareIndex]).filter((v) => Number.isFinite(v));
      const meanSel = selVals.length ? selVals.reduce((a, b) => a + b, 0) / selVals.length : null;
      const meanComp = compVals.length ? compVals.reduce((a, b) => a + b, 0) / compVals.length : null;
      return { period: p, valSel: meanSel, valComp: meanComp };
    });
  })();

  const allValues = records.map((r) => r[selectedIndex]).filter((v) => Number.isFinite(v));
  const statMin = allValues.length ? Math.min(...allValues) : 0;
  const statMax = allValues.length ? Math.max(...allValues) : 0;
  const statMean = allValues.length
    ? allValues.reduce((a, b) => a + b, 0) / allValues.length
    : 0;

  const lineData = {
    labels: periodAgg.map((p) => p.period),
    datasets: [
      {
        label: `${meta.code} (${meta.unit || (isEn ? 'index' : 'chỉ số')})`,
        data: periodAgg.map((p) =>
          Number.isFinite(p.valSel) ? Number(p.valSel.toFixed(meta.decimals)) : null
        ),
        borderColor: '#0284c7',
        backgroundColor: 'rgba(2, 132, 199, 0.1)',
        borderWidth: 2,
        tension: 0.25,
        yAxisID: 'yLeft',
      },
      {
        label: `${compareMeta.code} (${compareMeta.unit || (isEn ? 'index' : 'chỉ số')})`,
        data: periodAgg.map((p) =>
          Number.isFinite(p.valComp) ? Number(p.valComp.toFixed(compareMeta.decimals)) : null
        ),
        borderColor: '#059669',
        backgroundColor: 'rgba(5, 150, 105, 0.08)',
        borderWidth: 2,
        borderDash: [4, 3],
        tension: 0.25,
        yAxisID: 'yRight',
      },
    ],
  };

  const yearlyBarData = {
    labels: (correlation?.yearlyStats ?? []).map((y) => String(y.year)),
    datasets: [
      {
        label: isEn ? `${meta.code} annual mean` : `${meta.code} trung bình năm`,
        data: (correlation?.yearlyStats ?? []).map((y) => {
          if (selectedIndex === 'lst') return y.lstMean;
          if (selectedIndex === 'ndvi') return y.ndviMean;
          if (selectedIndex === 'tvdi') return y.tvdiMean;
          if (selectedIndex === 'vci') return y.vciMean;
          if (selectedIndex === 'tci') return y.tciMean;
          return y.vhiMean;
        }),
        backgroundColor: '#0284c7',
        borderRadius: 4,
      },
    ],
  };

  const hasCorrelation =
    Boolean(correlation) &&
    Number.isFinite(correlation.slope) &&
    Number.isFinite(correlation.intercept) &&
    (correlation.scatterPoints?.length ?? 0) > 0;

  const hasEdges =
    Boolean(correlation?.dryEdge && correlation?.wetEdge) &&
    Number.isFinite(correlation.dryEdge.slope) &&
    Number.isFinite(correlation.dryEdge.intercept) &&
    Number.isFinite(correlation.wetEdge.slope) &&
    Number.isFinite(correlation.wetEdge.intercept);

  const scatterData = {
    datasets: [
      {
        label: isEn
          ? 'Administrative unit samples (NDVI, LST)'
          : 'Mẫu đơn vị hành chính (NDVI, LST)',
        data: (correlation?.scatterPoints ?? []).map((pt) => ({
          x: pt.ndvi,
          y: pt.lst,
        })),
        backgroundColor: 'rgba(2, 132, 199, 0.55)',
        pointRadius: 3.5,
      },
      ...(hasCorrelation
        ? [
            {
              label: isEn ? 'Linear regression line' : 'Đường hồi quy tuyến tính',
              data: [
                { x: 0.05, y: correlation.intercept + correlation.slope * 0.05 },
                { x: 0.75, y: correlation.intercept + correlation.slope * 0.75 },
              ],
              type: 'line',
              borderColor: theme === 'dark' ? '#f8fafc' : '#0f172a',
              borderWidth: 2,
              pointRadius: 0,
              showLine: true,
            },
          ]
        : []),
      ...(hasEdges
        ? [
            {
              label: isEn
                ? 'Empirical Dry Edge (unit-level)'
                : 'Biên khô thực nghiệm cấp đơn vị (Dry Edge)',
              data: [
                { x: 0.05, y: correlation.dryEdge.intercept + correlation.dryEdge.slope * 0.05 },
                { x: 0.75, y: correlation.dryEdge.intercept + correlation.dryEdge.slope * 0.75 },
              ],
              type: 'line',
              borderColor: '#dc2626',
              borderDash: [5, 4],
              borderWidth: 1.5,
              pointRadius: 0,
              showLine: true,
            },
            {
              label: isEn
                ? 'Empirical Wet Edge (unit-level)'
                : 'Biên ẩm thực nghiệm cấp đơn vị (Wet Edge)',
              data: [
                { x: 0.05, y: correlation.wetEdge.intercept + correlation.wetEdge.slope * 0.05 },
                { x: 0.75, y: correlation.wetEdge.intercept + correlation.wetEdge.slope * 0.75 },
              ],
              type: 'line',
              borderColor: '#059669',
              borderDash: [5, 4],
              borderWidth: 1.5,
              pointRadius: 0,
              showLine: true,
            },
          ]
        : []),
    ],
  };

  return (
    <div className="space-y-6">
      <section className="bg-white border border-slate-200 rounded-lg p-5">
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              {isEn ? 'Primary Index' : 'Chỉ số chính'}
            </label>
            <select
              value={selectedIndex}
              onChange={(e) => setSelectedIndex(e.target.value)}
              className="w-full text-sm border border-slate-300 rounded-md px-3 py-2 bg-white"
            >
              {ALL_INDICES.map((k) => (
                <option key={k} value={k}>
                  {INDEX_METADATA[k].code} — {getIndexName(INDEX_METADATA[k], isEn)}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              {isEn ? 'Comparison Index' : 'Chỉ số đối chiếu'}
            </label>
            <select
              value={compareIndex}
              onChange={(e) => setCompareIndex(e.target.value)}
              className="w-full text-sm border border-slate-300 rounded-md px-3 py-2 bg-white"
            >
              {ALL_INDICES.map((k) => (
                <option key={k} value={k}>
                  {INDEX_METADATA[k].code} — {getIndexName(INDEX_METADATA[k], isEn)}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              {isEn ? 'Administrative Area' : 'Khu vực hành chính'}
            </label>
            <select
              value={districtId}
              onChange={(e) => setDistrictId(e.target.value)}
              className="w-full text-sm border border-slate-300 rounded-md px-3 py-2 bg-white"
            >
              <option value="all">
                {isEn
                  ? `All Ho Chi Minh City (${districts.length} units)`
                  : `Toàn TP. Hồ Chí Minh (${districts.length} đơn vị)`}
              </option>
              {districts.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              {isEn ? 'From Year' : 'Từ năm'}
            </label>
            <select
              value={startYear}
              onChange={(e) => setStartYear(Math.min(Number(e.target.value), endYear))}
              className="w-full text-sm border border-slate-300 rounded-md px-3 py-2 bg-white font-mono"
            >
              {Array.from({ length: 10 }, (_, i) => 2017 + i).map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              {isEn ? 'To Year' : 'Đến năm'}
            </label>
            <select
              value={endYear}
              onChange={(e) => setEndYear(Math.max(Number(e.target.value), startYear))}
              className="w-full text-sm border border-slate-300 rounded-md px-3 py-2 bg-white font-mono"
            >
              {Array.from({ length: 10 }, (_, i) => 2017 + i).map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>
          </div>
        </div>
      </section>

      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">
            {isEn ? `Mean (${meta.code})` : `Trung bình (${meta.code})`}
          </div>
          <div className="mt-1 text-2xl font-semibold font-mono tabular-nums text-slate-900">
            {allValues.length > 0 ? `${statMean.toFixed(meta.decimals)} ${meta.unit}` : '—'}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">
            {isEn ? 'Minimum (Min)' : 'Giá trị nhỏ nhất (Min)'}
          </div>
          <div className="mt-1 text-2xl font-semibold font-mono tabular-nums text-sky-700">
            {allValues.length > 0 ? `${statMin.toFixed(meta.decimals)} ${meta.unit}` : '—'}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">
            {isEn ? 'Maximum (Max)' : 'Giá trị lớn nhất (Max)'}
          </div>
          <div className="mt-1 text-2xl font-semibold font-mono tabular-nums text-rose-700">
            {allValues.length > 0 ? `${statMax.toFixed(meta.decimals)} ${meta.unit}` : '—'}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">
            {isEn ? 'LST–NDVI Correlation (Pearson r)' : 'Tương quan LST–NDVI (Pearson r)'}
          </div>
          <div className="mt-1 text-2xl font-semibold font-mono tabular-nums text-emerald-700">
            {hasCorrelation ? correlation.pearsonR.toFixed(3) : '—'}
          </div>
          <div className="text-xs text-slate-500 font-mono">
            R² = {hasCorrelation ? correlation.rSquared.toFixed(3) : '—'}
          </div>
        </div>
      </section>

      {loading ? (
        <div className="h-72 bg-white border border-slate-200 rounded-lg animate-pulse" />
      ) : records.length === 0 ? (
        <section className="bg-white border border-dashed border-slate-300 rounded-lg p-10 text-center space-y-2">
          <div className="text-sm font-semibold text-slate-900">
            {isEn
              ? 'No observation records available for analysis'
              : 'Chưa có dữ liệu quan trắc để phân tích'}
          </div>
          <p className="text-xs text-slate-600 max-w-xl mx-auto">
            {isEn ? (
              <>
                Please go to <strong>Data Management</strong> to load GeoTIFF (.tif) imagery and compute the CSV dataset.
              </>
            ) : (
              <>
                Vui lòng vào mục <strong>Quản lý dữ liệu</strong> để nạp ảnh GeoTIFF (.tif) và bấm tính toán lưu bảng CSV.
              </>
            )}
          </p>
        </section>
      ) : (
        <>
          <section className="grid grid-cols-1 xl:grid-cols-2 gap-6">
            <div className="bg-white border border-slate-200 rounded-lg p-5">
              <h2 className="text-base font-semibold text-slate-900">
                {isEn
                  ? `Time Series Comparison: ${meta.code} vs. ${compareMeta.code}`
                  : `Biểu đồ đường so sánh biến động ${meta.code} và ${compareMeta.code}`}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {isEn
                  ? `Series from ${startYear}–${endYear}`
                  : `Chuỗi thời gian ${startYear}–${endYear}`}
              </p>
              <div className="mt-4 h-[320px]">
                <Line
                  data={lineData}
                  options={{
                    responsive: true,
                    maintainAspectRatio: false,
                    interaction: { mode: 'index', intersect: false },
                    scales: {
                      yLeft: {
                        type: 'linear',
                        position: 'left',
                        title: { display: true, text: meta.code },
                      },
                      yRight: {
                        type: 'linear',
                        position: 'right',
                        title: { display: true, text: compareMeta.code },
                        grid: { drawOnChartArea: false },
                      },
                    },
                  }}
                />
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-lg p-5">
              <h2 className="text-base font-semibold text-slate-900">
                {isEn
                  ? `Annual Comparison of ${meta.code}`
                  : `Biểu đồ cột so sánh ${meta.code} giữa các năm`}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {isEn
                  ? `Annual mean values (${startYear}–${endYear})`
                  : `Giá trị trung bình năm giai đoạn ${startYear}–${endYear}`}
              </p>
              <div className="mt-4 h-[320px]">
                <Bar
                  data={yearlyBarData}
                  options={{
                    responsive: true,
                    maintainAspectRatio: false,
                    plugins: { legend: { display: false } },
                  }}
                />
              </div>
            </div>
          </section>

          <section className="grid grid-cols-1 xl:grid-cols-12 gap-6">
            <div className="xl:col-span-7 bg-white border border-slate-200 rounded-lg p-5">
              <h2 className="text-base font-semibold text-slate-900">
                {isEn
                  ? 'LST–NDVI Correlation & TVDI Triangle Space'
                  : 'Phân tích tương quan LST – NDVI & Không gian tam giác TVDI'}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5 font-mono">
                {hasCorrelation
                  ? `LST = ${correlation.slope.toFixed(2)} × NDVI + ${correlation.intercept.toFixed(2)} (r = ${correlation.pearsonR.toFixed(3)}, R² = ${correlation.rSquared.toFixed(3)})`
                  : isEn
                  ? 'Not enough valid LST–NDVI pairs to compute regression'
                  : 'Chưa đủ cặp giá trị LST–NDVI hợp lệ để tính hồi quy'}
              </p>
              <div className="mt-4 h-[340px]">
                <Scatter
                  data={scatterData}
                  options={{
                    responsive: true,
                    maintainAspectRatio: false,
                    scales: {
                      x: { title: { display: true, text: 'NDVI' }, min: 0, max: 0.85 },
                      y: { title: { display: true, text: 'LST (°C)' } },
                    },
                  }}
                />
              </div>
            </div>

            <div className="xl:col-span-5 bg-white border border-slate-200 rounded-lg p-5 space-y-4">
              <h2 className="text-base font-semibold text-slate-900">
                {isEn
                  ? 'Temperature – Vegetation – Drought Insights'
                  : 'Nhận xét mối quan hệ Nhiệt độ – Thực vật – Khô hạn'}
              </h2>
              <div className="space-y-3 text-sm text-slate-700 leading-relaxed">
                {isEn ? (
                  <>
                    <p>
                      <strong>1. Inverse LST–NDVI correlation:</strong> Pearson coefficient{' '}
                      <span className="font-mono font-semibold text-slate-900">
                        r = {hasCorrelation ? correlation.pearsonR.toFixed(3) : '—'}
                      </span>{' '}
                      reflects how denser vegetation moderates surface thermal radiation through evapotranspiration.
                    </p>
                    <p>
                      <strong>2. TVDI drought triangle (unit-level):</strong>{' '}
                      {hasEdges ? (
                        <>
                          The dry edge{' '}
                          <span className="font-mono text-xs text-rose-700">
                            {`LST_max = ${correlation.dryEdge.intercept.toFixed(2)} + (${correlation.dryEdge.slope.toFixed(2)}) × NDVI`}
                          </span>{' '}
                          represents low evapotranspiration, while the wet edge{' '}
                          <span className="font-mono text-xs text-emerald-700">
                            {`LST_min = ${correlation.wetEdge.intercept.toFixed(2)} + (${correlation.wetEdge.slope.toFixed(2)}) × NDVI`}
                          </span>{' '}
                          indicates well-watered surfaces estimated from unit means inside the selected filter.
                        </>
                      ) : (
                        <span>
                          {correlation?.edgeReason ||
                            'Not enough samples or NDVI/LST spread to estimate dry and wet edges.'}
                        </span>
                      )}
                    </p>
                    <p>
                      <strong>3. Spatial contrast &amp; scope:</strong> Differences between dense urban zones (low NDVI, high LST) and vegetated areas come from administrative-unit zonal statistics; VCI, TCI, and VHI are normalized across years for the same seasonal period.
                    </p>
                  </>
                ) : (
                  <>
                    <p>
                      <strong>1. Nghịch tương quan LST – NDVI:</strong> Hệ số tương quan Pearson{' '}
                      <span className="font-mono font-semibold text-slate-900">
                        r = {hasCorrelation ? correlation.pearsonR.toFixed(3) : '—'}
                      </span>{' '}
                      phản ánh mật độ thảm thực vật cao giúp điều hòa và giảm bức xạ nhiệt bề mặt thông qua quá trình thoát hơi nước.
                    </p>
                    <p>
                      <strong>2. Không gian khô hạn TVDI (từ giá trị đơn vị hành chính):</strong>{' '}
                      {hasEdges ? (
                        <>
                          Đường biên khô{' '}
                          <span className="font-mono text-xs text-rose-700">
                            {`LST_max = ${correlation.dryEdge.intercept.toFixed(2)} + (${correlation.dryEdge.slope.toFixed(2)}) × NDVI`}
                          </span>{' '}
                          biểu thị trạng thái bốc thoát hơi nước thấp, trong khi đường biên ẩm{' '}
                          <span className="font-mono text-xs text-emerald-700">
                            {`LST_min = ${correlation.wetEdge.intercept.toFixed(2)} + (${correlation.wetEdge.slope.toFixed(2)}) × NDVI`}
                          </span>{' '}
                          phản ánh bề mặt đủ ẩm (ước lượng từ các trung bình cấp phường/xã trong vùng lọc).
                        </>
                      ) : (
                        <span>
                          {correlation?.edgeReason ||
                            'Chưa đủ mẫu hoặc dải biến thiên NDVI/LST để ước lượng biên khô – biên ẩm.'}
                        </span>
                      )}
                    </p>
                    <p>
                      <strong>3. Phân hóa &amp; phạm vi chỉ số:</strong> Sự khác biệt giữa vùng đô thị hóa cao (NDVI thấp, LST cao) và vùng mảng xanh được trích xuất từ bảng thống kê Zonal cấp đơn vị hành chính; VCI, TCI và VHI dẫn xuất từ bảng CSV được chuẩn hóa theo cùng kỳ mùa vụ giữa các năm.
                    </p>
                  </>
                )}
              </div>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
