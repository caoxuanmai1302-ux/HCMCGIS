import { FolderOpen, RefreshCw, Trash2, Upload } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import {
  syncGeoTiffFolderFiles,
  uploadRawGeoTiffToFolder,
} from '../services/geotiffFolderSync';
import {
  computeZonalMeansFromRaster,
  parseGeoTiffFile,
  upgradeAllLayersWithStandardTvdi,
} from '../services/geotiffProcessor';
import {
  clearAllRasterLayersFromDb,
  deleteRasterLayerFromDb,
  saveRasterLayersToDb,
} from '../services/rasterStore';
import { INDEX_METADATA } from '../shared/indices';

const ALL_INDEX_KEYS = ['lst', 'ndvi', 'tvdi', 'vci', 'tci', 'vhi'];

function downsampleForServerCache(layer) {
  const maxPixels = 220000;
  const totalPixels = Math.max(1, layer.width * layer.height);
  const scale = totalPixels > maxPixels ? Math.sqrt(maxPixels / totalPixels) : 1;
  const w = Math.max(1, Math.round(layer.width * scale));
  const h = Math.max(1, Math.round(layer.height * scale));
  const out = new Array(w * h);

  for (let r = 0; r < h; r++) {
    const srcR = Math.min(layer.height - 1, Math.floor((r / h) * layer.height));
    for (let c = 0; c < w; c++) {
      const srcC = Math.min(layer.width - 1, Math.floor((c / w) * layer.width));
      const v = layer.data[srcR * layer.width + srcC];
      out[r * w + c] = Number.isFinite(v) ? Number(v.toFixed(4)) : NaN;
    }
  }

  return {
    fileName: layer.fileName,
    year: layer.year,
    indexKey: layer.indexKey,
    width: w,
    height: h,
    epsg: layer.epsg,
    wgs84Bounds: layer.wgs84Bounds,
    nativeBbox: layer.nativeBbox,
    minVal: layer.minVal,
    maxVal: layer.maxVal,
    meanVal: layer.meanVal,
    data: out,
  };
}

export function GeoTiffUploadPanel({
  existingRasters,
  districtFeatures,
  onRastersChanged,
  onDatasetSynced,
}) {
  const [staged, setStaged] = useState([]);
  const [parsing, setParsing] = useState(false);
  const [importing, setImporting] = useState(false);
  const [syncToStats, setSyncToStats] = useState(true);
  const [recomputeStandardTvdi, setRecomputeStandardTvdi] = useState(true);
  const [message, setMessage] = useState(null);
  const [folderFiles, setFolderFiles] = useState([]);
  const [syncingFolder, setSyncingFolder] = useState(false);

  const loadFolderFiles = useCallback(async () => {
    try {
      const res = await fetch('/api/geotiff-files');
      if (res.ok) {
        const json = await res.json();
        setFolderFiles(json.files ?? []);
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    loadFolderFiles();
  }, [loadFolderFiles]);

  async function handleSelectFiles(fileList) {
    if (!fileList || fileList.length === 0) return;
    setParsing(true);
    setMessage(null);
    try {
      const nextStaged = [];
      for (const file of Array.from(fileList)) {
        const parsed = await parseGeoTiffFile(file);
        nextStaged.push({
          file,
          year: parsed.inspection.detectedYear,
          inspection: parsed.inspection,
          bandMapping: parsed.inspection.bandPreviews.map((b) => b.suggestedIndex),
          layers: parsed.layers,
        });
      }
      setStaged((prev) => [...prev, ...nextStaged]);
    } catch (err) {
      setMessage({
        type: 'error',
        text:
          err instanceof Error
            ? `Lỗi đọc file .tif: ${err.message}`
            : 'Không thể đọc cấu trúc file GeoTIFF.',
      });
    } finally {
      setParsing(false);
    }
  }

  function updateStagedYear(idx, year) {
    setStaged((prev) =>
      prev.map((item, i) =>
        i === idx
          ? {
              ...item,
              year,
              layers: item.layers.map((l) => ({ ...l, year })),
            }
          : item
      )
    );
  }

  function updateBandIndex(fileIdx, bandIdx, indexKey) {
    setStaged((prev) =>
      prev.map((item, i) => {
        if (i !== fileIdx) return item;
        const nextMapping = [...item.bandMapping];
        nextMapping[bandIdx] = indexKey;
        const nextLayers = item.layers.map((l, lb) =>
          lb === bandIdx ? { ...l, indexKey } : l
        );
        return { ...item, bandMapping: nextMapping, layers: nextLayers };
      })
    );
  }

  async function handleConfirmImport() {
    if (staged.length === 0) return;
    setImporting(true);
    setMessage(null);

    try {
      const newLayers = staged
        .flatMap((s) => s.layers)
        .sort((a, b) => (a.totalBands > 1 ? 0 : 1) - (b.totalBands > 1 ? 0 : 1));

      const mergedMap = new Map();
      for (const ex of existingRasters) {
        mergedMap.set(`${ex.year}_${ex.indexKey}`, ex);
      }
      for (const nl of newLayers) {
        mergedMap.set(`${nl.year}_${nl.indexKey}`, nl);
      }
      let allLayers = Array.from(mergedMap.values());

      const cacheMap = new Map();
      for (const nl of newLayers) {
        cacheMap.set(`${nl.year}_${nl.indexKey}`, nl);
      }

      let sandholtYears = [];
      if (recomputeStandardTvdi) {
        const upgraded = upgradeAllLayersWithStandardTvdi(allLayers);
        allLayers = upgraded.layers;
        sandholtYears = upgraded.upgradedYears;
        for (const ul of upgraded.upgradedLayers) {
          cacheMap.set(`${ul.year}_${ul.indexKey}`, ul);
        }
      }
      const layersToCache = Array.from(cacheMap.values());

      await saveRasterLayersToDb(allLayers);

      for (const item of staged) {
        await uploadRawGeoTiffToFolder(item.file);
      }
      await loadFolderFiles();

      const zonalLookup = new Map();
      for (const nl of layersToCache) {
        const districtValues = {};
        if (districtFeatures.length > 0) {
          const zMap = computeZonalMeansFromRaster(nl, districtFeatures);
          zonalLookup.set(`${nl.year}_${nl.indexKey}`, zMap);
          zMap.forEach((v, k) => {
            districtValues[k] = v;
          });
        }

        const compactGrid = downsampleForServerCache(nl);
        await fetch('/api/cache/ingest-tif', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            year: nl.year,
            index: nl.indexKey,
            rasterGrid: {
              ...compactGrid,
              data: compactGrid.data.map((v) => (Number.isFinite(v) ? v : null)),
            },
            districtValues,
          }),
        });
      }

      if (syncToStats && districtFeatures.length > 0) {
        const years = Array.from(new Set(allLayers.map((l) => l.year))).sort((a, b) => a - b);
        const rows = [];

        for (const y of years) {
          const yearLayers = allLayers.filter((l) => l.year === y);
          const zonalByIndex = new Map();
          for (const yl of yearLayers) {
            const cached = zonalLookup.get(`${yl.year}_${yl.indexKey}`);
            zonalByIndex.set(
              yl.indexKey,
              cached ?? computeZonalMeansFromRaster(yl, districtFeatures)
            );
          }

          for (const feat of districtFeatures) {
            const dId = feat.properties.districtId;
            const dName = feat.properties.districtName;
            const lstVal = zonalByIndex.get('lst')?.get(dId);
            const ndviVal = zonalByIndex.get('ndvi')?.get(dId);
            const tvdiVal = zonalByIndex.get('tvdi')?.get(dId);
            const vciVal = zonalByIndex.get('vci')?.get(dId);
            const tciVal = zonalByIndex.get('tci')?.get(dId);
            const vhiVal = zonalByIndex.get('vhi')?.get(dId);

            if (
              lstVal !== undefined ||
              ndviVal !== undefined ||
              tvdiVal !== undefined ||
              vciVal !== undefined ||
              tciVal !== undefined ||
              vhiVal !== undefined
            ) {
              rows.push({
                districtName: dName,
                year: y,
                quarter: 0,
                lst: lstVal ?? feat.properties.lst,
                ndvi: ndviVal ?? feat.properties.ndvi,
                tvdi: tvdiVal,
                vci: vciVal,
                tci: tciVal,
                vhi: vhiVal,
              });
            }
          }
        }

        if (rows.length > 0) {
          const res = await fetch('/api/datasets/upload', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              datasetName: `Dữ liệu GeoTIFF GEE TP.HCM (${years[0]}–${years[years.length - 1]})`,
              satellite: 'GeoTIFF Landsat GEE (.tif)',
              tvdiSource: sandholtYears.length > 0 ? 'sandholt_pixel' : 'raster_band',
              rows,
            }),
          });
          if (res.ok) {
            await onDatasetSynced();
          }
        }
      }

      const firstNew = newLayers[0];
      setStaged([]);
      setMessage({
        type: 'success',
        text: `Đã nạp ${newLayers.length} lớp ảnh .tif vào Bản đồ & Server Cache để đọc nhanh ở các lần sau.`,
      });
      onRastersChanged(allLayers, firstNew?.year, firstNew?.indexKey);
    } catch (err) {
      setMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Lỗi khi lưu ảnh GeoTIFF.',
      });
    } finally {
      setImporting(false);
    }
  }

  async function handleDeleteLayer(id) {
    await deleteRasterLayerFromDb(id);
    const next = existingRasters.filter((r) => r.id !== id);
    onRastersChanged(next);
  }

  async function handleClearAll() {
    await clearAllRasterLayersFromDb();
    onRastersChanged([]);
    setMessage({ type: 'success', text: 'Đã xóa toàn bộ lớp ảnh GeoTIFF trong trình duyệt.' });
  }

  async function handleSyncFromFolder() {
    setSyncingFolder(true);
    setMessage(null);
    try {
      const res = await syncGeoTiffFolderFiles({
        existingRasters,
        districtFeatures,
        forceAll: true,
        recomputeStandardTvdi,
      });
      setFolderFiles(res.folderFiles);
      if (res.syncedCount === 0) {
        setMessage({
          type: 'error',
          text: 'Thư mục data/geotiff/ hiện chưa có file .tif nào.',
        });
      } else {
        const newest = res.allLayers[res.allLayers.length - 1];
        onRastersChanged(res.allLayers, newest?.year, newest?.indexKey);
        setMessage({
          type: 'success',
          text: `Đã đọc và nạp ${res.syncedCount} lớp ảnh từ thư mục data/geotiff/ lên bản đồ.`,
        });
      }
    } catch (err) {
      setMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Không thể đọc ảnh từ thư mục data/geotiff/.',
      });
    } finally {
      setSyncingFolder(false);
    }
  }

  async function handleDeleteFolderFile(fileName) {
    try {
      const res = await fetch(
        `/api/geotiff-files?name=${encodeURIComponent(fileName)}`,
        { method: 'DELETE' }
      );
      if (res.ok) {
        const json = await res.json();
        setFolderFiles(json.files ?? []);
      }
    } catch {
      // ignore
    }
  }

  return (
    <div className="space-y-4">
      <div className="border border-slate-200 rounded-lg p-4 bg-slate-50/70 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="space-y-0.5">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
              <FolderOpen className="w-4 h-4 text-sky-700" />
              <span>Thư mục chứa file ảnh gốc trong source: <code className="font-mono text-sky-800">data/geotiff/</code></span>
            </div>
            <p className="text-[11px] text-slate-600">
              Bạn có thể chép trực tiếp các file <code className="font-mono">.tif</code> vào <code className="font-mono">data/geotiff/</code> hoặc tải lên bên dưới (ảnh sẽ tự lưu vào đây để mang theo khi tải source).
            </p>
          </div>
          <button
            type="button"
            disabled={syncingFolder || folderFiles.length === 0}
            onClick={handleSyncFromFolder}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-sky-800 bg-white border border-sky-200 hover:bg-sky-50 disabled:opacity-50 rounded-md cursor-pointer shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncingFolder ? 'animate-spin' : ''}`} />
            {syncingFolder ? 'Đang nạp...' : `Nạp từ data/geotiff/ (${folderFiles.length})`}
          </button>
        </div>

        {folderFiles.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {folderFiles.map((f) => (
              <div
                key={f.fileName}
                className="inline-flex items-center gap-2 bg-white border border-slate-200 rounded px-2.5 py-1 text-[11px] font-mono text-slate-800"
              >
                <span>{f.fileName}</span>
                <span className="text-slate-400">
                  ({(f.sizeBytes / (1024 * 1024)).toFixed(2)} MB)
                </span>
                <button
                  type="button"
                  onClick={() => handleDeleteFolderFile(f.fileName)}
                  className="text-slate-400 hover:text-rose-600 cursor-pointer"
                  aria-label={`Xóa ${f.fileName}`}
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      <label className="flex flex-col items-center justify-center border border-dashed border-sky-300 rounded-lg p-5 bg-sky-50/40 hover:bg-sky-50 transition-colors cursor-pointer">
        <Upload className="w-5 h-5 text-sky-700 mb-1.5" />
        <span className="text-sm font-medium text-slate-900">
          {parsing ? 'Đang giải mã file GeoTIFF...' : 'Chọn ảnh GeoTIFF (.tif) để tải lên & lưu vào data/geotiff/'}
        </span>
        <span className="text-xs text-slate-500 mt-1 text-center">
          Hệ thống sẽ lưu file .tif gốc vào thư mục <code className="font-mono">data/geotiff/</code> và tạo cache để hiển thị nhanh. Tải riêng <code className="font-mono">HCMC_TVDI_YYYY.tif</code> sẽ tự động ghi đè đúng lớp TVDI của năm đó.
        </span>
        <input
          type="file"
          multiple
          accept=".tif,.tiff,image/tiff"
          disabled={parsing || importing}
          onChange={(e) => handleSelectFiles(e.target.files)}
          className="hidden"
        />
      </label>

      {staged.length > 0 && (
        <div className="border border-slate-200 rounded-lg p-4 bg-white space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-sm font-semibold text-slate-900">
              Cấu hình năm &amp; chỉ số cho {staged.length} file .tif vừa chọn
            </h4>
            <div className="flex flex-col sm:flex-row sm:items-center gap-3">
              <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={recomputeStandardTvdi}
                  onChange={(e) => setRecomputeStandardTvdi(e.target.checked)}
                  className="accent-emerald-700"
                />
                <span>Tính TVDI chuẩn Sandholt (LST/NDVI)</span>
              </label>
              <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={syncToStats}
                  onChange={(e) => setSyncToStats(e.target.checked)}
                  className="accent-sky-700"
                />
                <span>
                  {districtFeatures.length > 0
                    ? `Đồng bộ thống kê ${districtFeatures.length} đơn vị hành chính sang Phân tích & LSTM/GRU`
                    : 'Đồng bộ thống kê sang Phân tích & LSTM/GRU (cần nạp file ranh giới .ZIP)'}
                </span>
              </label>
            </div>
          </div>

          <div className="space-y-2.5 max-h-72 overflow-y-auto pr-1">
            {staged.map((item, fIdx) => (
              <div
                key={`${item.file.name}-${fIdx}`}
                className="border border-slate-200 rounded-md p-3 text-xs space-y-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-mono font-medium text-slate-900 truncate max-w-md">
                    {item.file.name}
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="font-mono text-slate-500">
                      {item.inspection.width}×{item.inspection.height}px · EPSG:{item.inspection.epsg}
                    </span>
                    <label className="flex items-center gap-1.5">
                      <span className="text-slate-600">Năm:</span>
                      <select
                        value={item.year}
                        onChange={(e) => updateStagedYear(fIdx, Number(e.target.value))}
                        className="font-mono border border-slate-300 rounded px-2 py-1 bg-white"
                      >
                        {Array.from({ length: 18 }, (_, i) => 2013 + i).map((y) => (
                          <option key={y} value={y}>
                            {y}
                          </option>
                        ))}
                      </select>
                    </label>
                    <button
                      type="button"
                      onClick={() => setStaged((prev) => prev.filter((_, i) => i !== fIdx))}
                      className="text-slate-400 hover:text-rose-600 cursor-pointer"
                      aria-label="Bỏ file này"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                  {item.inspection.bandPreviews.map((bp) => (
                    <div
                      key={bp.bandIndex}
                      className="flex items-center justify-between gap-2 bg-slate-50 border border-slate-200 rounded px-2.5 py-1.5"
                    >
                      <div className="font-mono text-[11px] text-slate-600">
                        Band {bp.bandIndex + 1} ({bp.min.toFixed(2)}..{bp.max.toFixed(2)})
                      </div>
                      <select
                        value={item.bandMapping[bp.bandIndex]}
                        onChange={(e) => updateBandIndex(fIdx, bp.bandIndex, e.target.value)}
                        className="text-xs font-medium border border-slate-300 rounded px-1.5 py-0.5 bg-white"
                      >
                        {ALL_INDEX_KEYS.map((k) => (
                          <option key={k} value={k}>
                            {INDEX_METADATA[k].code}
                          </option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setStaged([])}
              className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
            >
              Hủy
            </button>
            <button
              type="button"
              disabled={importing}
              onClick={handleConfirmImport}
              className="px-4 py-2 text-xs font-medium text-white bg-sky-700 hover:bg-sky-800 rounded-lg cursor-pointer"
            >
              {importing ? 'Đang lưu Cache & vẽ lên bản đồ...' : 'Lưu vào Cache & Hiển thị lên bản đồ'}
            </button>
          </div>
        </div>
      )}

      {message && (
        <div
          className={`p-3 rounded-md text-xs border ${
            message.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-rose-50 border-rose-200 text-rose-900'
          }`}
        >
          {message.text}
        </div>
      )}

      {existingRasters.length > 0 && (
        <div className="border border-slate-200 rounded-lg p-4 bg-white space-y-2.5">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-semibold text-slate-900">
              Danh sách lớp ảnh GeoTIFF đang lưu ({existingRasters.length} lớp)
            </h4>
            <button
              type="button"
              onClick={handleClearAll}
              className="text-xs text-rose-700 hover:underline cursor-pointer"
            >
              Xóa toàn bộ ảnh .tif
            </button>
          </div>
          <div className="overflow-x-auto max-h-52 overflow-y-auto">
            <table className="w-full text-xs text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-1.5 px-2">Tên file</th>
                  <th className="py-1.5 px-2">Năm</th>
                  <th className="py-1.5 px-2">Chỉ số</th>
                  <th className="py-1.5 px-2 text-right">Min – Max</th>
                  <th className="py-1.5 px-2 text-right">EPSG</th>
                  <th className="py-1.5 px-2 text-right">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                {existingRasters
                  .slice()
                  .sort((a, b) => a.year - b.year || a.indexKey.localeCompare(b.indexKey))
                  .map((r) => (
                    <tr key={r.id}>
                      <td className="py-1.5 px-2 font-sans text-slate-800">{r.fileName}</td>
                      <td className="py-1.5 px-2">{r.year}</td>
                      <td className="py-1.5 px-2 font-semibold uppercase text-sky-700">
                        {r.indexKey}
                      </td>
                      <td className="py-1.5 px-2 text-right">
                        {r.minVal.toFixed(2)} – {r.maxVal.toFixed(2)}
                      </td>
                      <td className="py-1.5 px-2 text-right">{r.epsg}</td>
                      <td className="py-1.5 px-2 text-right">
                        <button
                          type="button"
                          onClick={() => handleDeleteLayer(r.id)}
                          className="text-slate-400 hover:text-rose-600 cursor-pointer"
                          aria-label="Xóa lớp raster"
                        >
                          <Trash2 className="w-3.5 h-3.5 inline" />
                        </button>
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
