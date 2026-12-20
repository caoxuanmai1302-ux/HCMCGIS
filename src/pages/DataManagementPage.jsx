import { Calculator, Download, EyeOff, FileSpreadsheet, FolderOpen, Play, Trash2, Upload } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { GeoTiffUploadPanel } from '../components/GeoTiffUploadPanel';
import { parseGeeCsv } from '../services/csvParser';
import { ingestParsedLayersToServerCache } from '../services/geotiffFolderSync';
import {
  computeZonalStatsTableFromRasters,
  upgradeAllLayersWithStandardTvdi,
} from '../services/geotiffProcessor';
import { saveRasterLayersToDb } from '../services/rasterStore';

export function DataManagementPage({
  metadata,
  previewRecords,
  forecasts,
  rasters,
  cacheEntries,
  customBoundary,
  districtFeatures,
  onRastersChanged,
  onDatasetUpdated,
  appConfig = { hideDataManagement: false },
  onUpdateAppConfig = null,
}) {
  const [datasetName, setDatasetName] = useState('Dữ liệu Landsat GEE TP.HCM');
  const [satellite, setSatellite] = useState('Landsat 8/9 Collection 2 Level 2');
  const [uploading, setUploading] = useState(false);
  const [statusMessage, setStatusMessage] = useState(null);

  const [computingCsv, setComputingCsv] = useState(false);
  const [recomputeStandardTvdi, setRecomputeStandardTvdi] = useState(true);
  const [csvRecomputeTvdi, setCsvRecomputeTvdi] = useState(false);
  const [computeStatus, setComputeStatus] = useState(null);

  const [savedCsvFiles, setSavedCsvFiles] = useState([]);
  const [savedPredFiles, setSavedPredFiles] = useState([]);
  const [csvFolderBusy, setCsvFolderBusy] = useState(false);

  const loadFolderStorage = useCallback(async () => {
    try {
      const [csvRes, predRes] = await Promise.all([
        fetch('/api/csv-files'),
        fetch('/api/predictions-files'),
      ]);
      if (csvRes.ok) {
        const cJson = await csvRes.json();
        setSavedCsvFiles(cJson.files ?? []);
      }
      if (predRes.ok) {
        const pJson = await predRes.json();
        setSavedPredFiles(pJson.files ?? []);
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    loadFolderStorage();
  }, [loadFolderStorage, metadata?.id, forecasts?.length]);

  const serverTifEntries = cacheEntries.filter((e) => e.source === 'tif_uploaded');
  const totalAvailableTifKeys = new Set([
    ...rasters.map((r) => `${r.year}_${r.indexKey}`),
    ...serverTifEntries.map((e) => `${e.year}_${e.index}`),
  ]).size;

  async function handleComputeAndSaveCsvFromTif() {
    setComputingCsv(true);
    setComputeStatus(null);
    try {
      const mergedMap = new Map();
      for (const r of rasters) {
        mergedMap.set(`${r.year}_${r.indexKey}`, r);
      }

      for (const entry of serverTifEntries) {
        const key = `${entry.year}_${entry.index}`;
        if (mergedMap.has(key)) continue;
        const res = await fetch(`/api/map-layer?year=${entry.year}&index=${entry.index}&compact=1`);
        if (!res.ok) continue;
        const json = await res.json();
        const g = json.rasterGrid;
        if (g && Array.isArray(g.data)) {
          mergedMap.set(key, {
            id: `server-${g.year}-${g.indexKey}`,
            fileName: g.fileName,
            year: g.year,
            indexKey: g.indexKey,
            bandIndex: 0,
            totalBands: 1,
            width: g.width,
            height: g.height,
            epsg: g.epsg,
            wgs84Bounds: g.wgs84Bounds,
            nativeBbox: g.nativeBbox,
            noData: null,
            minVal: g.minVal,
            maxVal: g.maxVal,
            meanVal: g.meanVal,
            data: Float32Array.from(g.data.map((v) => (v === null ? NaN : Number(v)))),
            uploadedAt: json.cachedAt,
          });
        }
      }

      let workingLayers = Array.from(mergedMap.values());
      if (workingLayers.length === 0) {
        throw new Error(
          'Chưa tìm thấy lớp ảnh .TIF nào đã nạp. Vui lòng kiểm tra mục Nạp ảnh GeoTIFF bên dưới.'
        );
      }

      const targetFeatures =
        customBoundary && customBoundary.geojson.features.length > 0
          ? customBoundary.geojson.features
          : districtFeatures;

      if (!targetFeatures || targetFeatures.length === 0) {
        throw new Error('Không tìm thấy dữ liệu ranh giới hành chính để trích xuất CSV.');
      }

      let sandholtUpgradedYears = [];
      if (recomputeStandardTvdi) {
        const upgraded = upgradeAllLayersWithStandardTvdi(workingLayers);
        if (upgraded.upgradedLayers.length > 0) {
          workingLayers = upgraded.layers;
          sandholtUpgradedYears = upgraded.upgradedYears;
          await saveRasterLayersToDb(workingLayers);
          await ingestParsedLayersToServerCache(upgraded.upgradedLayers, targetFeatures);
          onRastersChanged(workingLayers);
        }
      }

      const computed = computeZonalStatsTableFromRasters(workingLayers, targetFeatures);
      if (computed.rows.length === 0) {
        throw new Error(
          'Không trích xuất được pixel hợp lệ nào nằm trong ranh giới hành chính. Hãy kiểm tra lại hệ tọa độ của ảnh .TIF.'
        );
      }

      const yearRangeLabel =
        computed.years.length > 1
          ? `${computed.years[0]}–${computed.years[computed.years.length - 1]}`
          : String(computed.years[0]);

      const allYearsSandholt =
        sandholtUpgradedYears.length > 0 &&
        computed.years.every((y) => sandholtUpgradedYears.includes(y));
      const tvdiSource = allYearsSandholt ? 'sandholt_pixel' : 'raster_band';

      const res = await fetch('/api/datasets/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          datasetName: `Thống kê Zonal .TIF TP.HCM (${yearRangeLabel})`,
          satellite: 'GeoTIFF Landsat (.tif) → Zonal Mean',
          recomputeStandardTvdi: recomputeStandardTvdi && sandholtUpgradedYears.length === 0,
          tvdiSource,
          rows: computed.rows,
        }),
      });

      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.message || 'Không thể lưu bảng CSV vừa tính lên máy chủ.');
      }

      await onDatasetUpdated();
      await loadFolderStorage();

      const tvdiNote =
        sandholtUpgradedYears.length > 0
          ? ` Đã tính lại TVDI chuẩn Sandholt (2002) từ biên khô – biên ẩm (LST & NDVI) cấp độ pixel cho ${sandholtUpgradedYears.length} năm (${sandholtUpgradedYears.join(', ')}) và cập nhật lên bản đồ.`
          : '';

      setComputeStatus({
        type: 'success',
        text: `Đã tính xong ${computed.rows.length} dòng dữ liệu cho ${computed.unitCount} đơn vị hành chính (${computed.years.join(', ')}) từ ${workingLayers.length} lớp .TIF và lưu chính thức vào hệ thống.${tvdiNote} Bạn có thể bấm "Tải xuống CSV" ngay.`,
      });
    } catch (err) {
      setComputeStatus({
        type: 'error',
        text: err instanceof Error ? err.message : 'Lỗi khi tính thống kê CSV từ ảnh .TIF.',
      });
    } finally {
      setComputingCsv(false);
    }
  }

  async function handleFileUpload(file) {
    if (!file) return;
    setUploading(true);
    setStatusMessage(null);
    try {
      const text = await file.text();
      const parsedRows = parseGeeCsv(text);
      const res = await fetch('/api/datasets/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          datasetName: datasetName || file.name,
          satellite,
          sourceFileName: file.name,
          recomputeStandardTvdi: csvRecomputeTvdi,
          rows: parsedRows,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.message || 'Lỗi nhập dữ liệu GEE.');
      }
      setStatusMessage({ type: 'success', text: json.message });
      await onDatasetUpdated();
      await loadFolderStorage();
    } catch (err) {
      setStatusMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Không thể đọc file CSV.',
      });
    } finally {
      setUploading(false);
    }
  }

  async function handleActivateSourceCsv(fileName) {
    setCsvFolderBusy(true);
    setStatusMessage(null);
    try {
      const res = await fetch('/api/csv-files/activate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileName, recomputeStandardTvdi: csvRecomputeTvdi }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || 'Không thể kích hoạt file CSV.');
      setStatusMessage({ type: 'success', text: json.message });
      await onDatasetUpdated();
      await loadFolderStorage();
    } catch (err) {
      setStatusMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Lỗi khi kích hoạt file CSV.',
      });
    } finally {
      setCsvFolderBusy(false);
    }
  }

  async function handleDeleteSourceCsv(fileName) {
    try {
      const res = await fetch(`/api/csv-files?name=${encodeURIComponent(fileName)}`, {
        method: 'DELETE',
      });
      if (res.ok) {
        const json = await res.json();
        setSavedCsvFiles(json.files ?? []);
      }
    } catch {
      // ignore
    }
  }

  return (
    <div className="space-y-6">
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div>
            <h1 className="text-lg font-semibold text-slate-900">
              Quản lý dữ liệu ảnh GeoTIFF (.tif) &amp; Bảng thống kê CSV
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <a
              href="/api/datasets/export?format=csv"
              className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-white bg-sky-700 hover:bg-sky-800 rounded-lg transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              Tải xuống CSV
            </a>
            <a
              href="/api/datasets/export?format=geojson"
              className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              Tải xuống GeoJSON
            </a>
          </div>
        </div>

        {metadata && (
          <div className="overflow-x-auto pt-2">
            <table className="w-full text-xs text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 px-3 font-medium">Tên tập dữ liệu</th>
                  <th className="py-2 px-3 font-medium">Trạng thái nguồn</th>
                  <th className="py-2 px-3 font-medium">Thời gian</th>
                  <th className="py-2 px-3 font-medium">Chỉ số hỗ trợ</th>
                  <th className="py-2 px-3 font-medium text-right">Số bản ghi</th>
                  <th className="py-2 px-3 font-medium text-right">Đơn vị hành chính</th>
                </tr>
              </thead>
              <tbody>
                <tr className="border-b border-slate-100">
                  <td className="py-2.5 px-3 font-medium text-slate-900">{metadata.name}</td>
                  <td
                    className={`py-2.5 px-3 font-medium ${
                      metadata.sourceMode === 'historical' || metadata.sourceMode === 'uploaded'
                        ? 'text-emerald-700'
                        : 'text-amber-700'
                    }`}
                  >
                    <div>{metadata.sourceLabel}</div>
                  </td>
                  <td className="py-2.5 px-3 font-mono">
                    {metadata.startPeriod} → {metadata.endPeriod}
                  </td>
                  <td className="py-2.5 px-3 font-mono uppercase">
                    {metadata.indicesAvailable.join(', ')}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                    {metadata.recordCount}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                    {metadata.districtCount}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Tính &amp; Lưu bảng CSV từ các lớp ảnh .TIF ({totalAvailableTifKeys} lớp)
            </h2>
          </div>

          <button
            type="button"
            disabled={computingCsv || totalAvailableTifKeys === 0}
            onClick={handleComputeAndSaveCsvFromTif}
            className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 disabled:bg-slate-300 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Calculator className="w-4 h-4" />
            {computingCsv ? 'Đang tính Zonal CSV & lưu...' : 'Tính toán & Lưu CSV vào hệ thống'}
          </button>
        </div>

        <label className="flex items-center gap-2.5 p-3 rounded-md bg-emerald-50/60 border border-emerald-200 text-xs text-slate-700 cursor-pointer">
          <input
            type="checkbox"
            checked={recomputeStandardTvdi}
            onChange={(e) => setRecomputeStandardTvdi(e.target.checked)}
            className="accent-emerald-700"
          />
          <span className="font-medium text-slate-900">
            Tự động tính lại TVDI chuẩn Sandholt (2002) từ biên khô – biên ẩm (LST &amp; NDVI)
          </span>
        </label>

        {computeStatus && (
          <div
            className={`p-3 rounded-md text-xs border flex flex-wrap items-center justify-between gap-2 ${
              computeStatus.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-rose-50 border-rose-200 text-rose-900'
            }`}
          >
            <span>{computeStatus.text}</span>
            {computeStatus.type === 'success' && (
              <a
                href="/api/datasets/export?format=csv"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                Tải file CSV vừa tính
              </a>
            )}
          </div>
        )}
      </section>

      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            Quản lý các lớp ảnh GeoTIFF (.tif) theo từng năm
          </h2>
        </div>

        <GeoTiffUploadPanel
          existingRasters={rasters}
          districtFeatures={districtFeatures}
          onRastersChanged={onRastersChanged}
          onDatasetSynced={onDatasetUpdated}
        />
      </section>

      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            Nhập bảng dữ liệu CSV từ Google Earth Engine (Tùy chọn)
          </h2>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              Tên bộ dữ liệu
            </label>
            <input
              type="text"
              value={datasetName}
              onChange={(e) => setDatasetName(e.target.value)}
              className="w-full text-sm border border-slate-300 rounded-md px-3 py-2"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              Nguồn vệ tinh / Collection
            </label>
            <input
              type="text"
              value={satellite}
              onChange={(e) => setSatellite(e.target.value)}
              className="w-full text-sm border border-slate-300 rounded-md px-3 py-2"
            />
          </div>
        </div>

        <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
          <input
            type="checkbox"
            checked={csvRecomputeTvdi}
            onChange={(e) => setCsvRecomputeTvdi(e.target.checked)}
            className="accent-emerald-700"
          />
          <span>
            Tính lại cột TVDI thực nghiệm theo biên khô – ẩm từ bảng trung bình đơn vị (LST &amp; NDVI) khi nhập CSV
          </span>
        </label>

        <label className="flex flex-col items-center justify-center border border-dashed border-slate-300 rounded-lg p-5 bg-slate-50 hover:bg-slate-100/70 transition-colors cursor-pointer">
          <Upload className="w-5 h-5 text-sky-700 mb-1.5" />
          <span className="text-sm font-medium text-slate-800">
            {uploading ? 'Đang xử lý file CSV...' : 'Chọn file CSV xuất từ Google Earth Engine'}
          </span>
          <input
            type="file"
            accept=".csv,text/csv"
            disabled={uploading}
            onChange={(e) => handleFileUpload(e.target.files?.[0])}
            className="hidden"
          />
        </label>

        {statusMessage && (
          <div
            className={`p-3 rounded-md text-xs border ${
              statusMessage.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-rose-50 border-rose-200 text-rose-900'
            }`}
          >
            {statusMessage.text}
          </div>
        )}
      </section>

      <section className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        <div className="xl:col-span-5 bg-white border border-slate-200 rounded-lg p-5">
          <h2 className="text-base font-semibold text-slate-900 mb-3">
            Kết quả huấn luyện LSTM &amp; GRU đã lưu
          </h2>
          {forecasts.length === 0 ? (
            <p className="text-xs text-slate-500">
              Chưa có kết quả mô hình LSTM/GRU nào được lưu cho tập dữ liệu hiện tại.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2 px-2">Bản dự báo</th>
                    <th className="py-2 px-2">Chỉ số</th>
                    <th className="py-2 px-2 text-right">LSTM R²</th>
                    <th className="py-2 px-2 text-right">GRU R²</th>
                    <th className="py-2 px-2 text-right">Thời điểm</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                  {forecasts.map((f) => (
                    <tr key={f.id}>
                      <td className="py-2 px-2 font-sans font-medium text-slate-900">
                        {f.label || `Dự báo ${String(f.targetIndex || '').toUpperCase()}`}
                      </td>
                      <td className="py-2 px-2 font-semibold uppercase">{f.targetIndex}</td>
                      <td className="py-2 px-2 text-right">{f.lstmMetrics.r2.toFixed(3)}</td>
                      <td className="py-2 px-2 text-right">{f.gruMetrics.r2.toFixed(3)}</td>
                      <td className="py-2 px-2 text-right text-slate-500">
                        {new Date(f.savedAt || f.createdAt).toLocaleString('vi-VN')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="xl:col-span-7 bg-white border border-slate-200 rounded-lg p-5">
          <h2 className="text-base font-semibold text-slate-900 mb-3">
            Xem trước bản ghi chỉ số môi trường (15 dòng đầu)
          </h2>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 px-2">Đơn vị hành chính</th>
                  <th className="py-2 px-2">Kỳ</th>
                  <th className="py-2 px-2 text-right">LST (°C)</th>
                  <th className="py-2 px-2 text-right">NDVI</th>
                  <th className="py-2 px-2 text-right">TVDI</th>
                  <th className="py-2 px-2 text-right">VCI</th>
                  <th className="py-2 px-2 text-right">TCI</th>
                  <th className="py-2 px-2 text-right">VHI</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                {previewRecords.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-6 px-3 text-center font-sans text-slate-500">
                      Chưa có bản ghi nào.
                    </td>
                  </tr>
                ) : (
                  previewRecords.map((r, idx) => (
                    <tr key={`${r.id}-${idx}`} className="hover:bg-slate-50">
                      <td className="py-1.5 px-2 font-sans text-slate-900">{r.districtName}</td>
                      <td className="py-1.5 px-2">{r.period}</td>
                      <td className="py-1.5 px-2 text-right">
                        {Number.isFinite(r.lst) ? r.lst.toFixed(2) : '—'}
                      </td>
                      <td className="py-1.5 px-2 text-right">
                        {Number.isFinite(r.ndvi) ? r.ndvi.toFixed(3) : '—'}
                      </td>
                      <td className="py-1.5 px-2 text-right">
                        {Number.isFinite(r.tvdi) ? r.tvdi.toFixed(3) : '—'}
                      </td>
                      <td className="py-1.5 px-2 text-right">
                        {Number.isFinite(r.vci) ? r.vci.toFixed(1) : '—'}
                      </td>
                      <td className="py-1.5 px-2 text-right">
                        {Number.isFinite(r.tci) ? r.tci.toFixed(1) : '—'}
                      </td>
                      <td className="py-1.5 px-2 text-right">
                        {Number.isFinite(r.vhi) ? r.vhi.toFixed(1) : '—'}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <section className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
              <FolderOpen className="w-4 h-4 text-sky-700" />
              Kho CSV cố định (<code className="font-mono text-sky-700">data/csv/</code>)
            </h2>
          </div>

          {savedCsvFiles.length === 0 ? (
            <div className="p-3 rounded bg-slate-50 border border-dashed border-slate-200 text-xs text-slate-500">
              Chưa có file .csv nào trong <code className="font-mono">data/csv/</code>.
            </div>
          ) : (
            <div className="space-y-2 max-h-56 overflow-y-auto">
              {savedCsvFiles.map((f) => (
                <div
                  key={f.fileName}
                  className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded border border-slate-200 bg-slate-50/70 text-xs"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <FileSpreadsheet className="w-4 h-4 text-emerald-700 shrink-0" />
                    <div className="truncate">
                      <span className="font-mono font-medium text-slate-900">{f.fileName}</span>
                      <span className="text-slate-400 ml-2">
                        ({(f.sizeBytes / 1024).toFixed(1)} KB)
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={csvFolderBusy}
                      onClick={() => handleActivateSourceCsv(f.fileName)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-700 hover:bg-emerald-800 text-white font-medium cursor-pointer"
                    >
                      <Play className="w-3 h-3" />
                      Nạp dùng ngay
                    </button>
                    <a
                      href={`/api/csv-files/${encodeURIComponent(f.fileName)}`}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white border border-slate-300 hover:bg-slate-100 text-slate-700"
                    >
                      <Download className="w-3 h-3" />
                      Tải
                    </a>
                    <button
                      type="button"
                      onClick={() => handleDeleteSourceCsv(f.fileName)}
                      className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer"
                      aria-label={`Xóa ${f.fileName}`}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
              <FolderOpen className="w-4 h-4 text-emerald-700" />
              Kho kết quả huấn luyện cố định (<code className="font-mono text-emerald-700">data/predictions/</code>)
            </h2>
          </div>

          {savedPredFiles.length === 0 ? (
            <div className="p-3 rounded bg-slate-50 border border-dashed border-slate-200 text-xs text-slate-500">
              Chưa có file kết quả nào trong <code className="font-mono">data/predictions/</code>.
            </div>
          ) : (
            <div className="space-y-2 max-h-56 overflow-y-auto">
              {savedPredFiles.map((f) => (
                <div
                  key={f.fileName}
                  className="flex items-center justify-between gap-2 p-2.5 rounded border border-slate-200 bg-slate-50/70 text-xs"
                >
                  <div className="truncate font-mono text-slate-800">
                    {f.fileName}{' '}
                    <span className="text-slate-400">({(f.sizeBytes / 1024).toFixed(1)} KB)</span>
                  </div>
                  <a
                    href={`/api/predictions-files/${encodeURIComponent(f.fileName)}`}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 shrink-0"
                  >
                    <Download className="w-3 h-3" />
                    Tải về
                  </a>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {onUpdateAppConfig && (
        <section className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="max-w-3xl">
            <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
              <EyeOff className="w-4 h-4 text-slate-700" />
              Chế độ người dùng cuối (Ẩn trang Quản lý dữ liệu)
            </h2>
          </div>
          <button
            type="button"
            onClick={() =>
              onUpdateAppConfig({ hideDataManagement: !appConfig?.hideDataManagement })
            }
            className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-medium text-white bg-slate-800 hover:bg-slate-900 rounded-lg cursor-pointer shrink-0 whitespace-nowrap"
          >
            <EyeOff className="w-4 h-4" />
            Chuyển sang chế độ Chỉ xem (Ẩn tab này)
          </button>
        </section>
      )}
    </div>
  );
}