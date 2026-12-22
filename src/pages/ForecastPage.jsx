import { BookmarkCheck, Download, Eye, Map as MapIcon, Play, Save, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Line } from 'react-chartjs-2';
import { HcmcLeafletMap } from '../components/HcmcLeafletMap';
import { runLstmGruTrainingPipeline } from '../services/deepLearning';
import { useLanguage } from '../i18n/LanguageContext';
import { hydrateBoundaryGeoJson } from '../shared/hydrateGeoJson';
import { INDEX_METADATA } from '../shared/indices';

function formatSavedTime(isoStr, isEn = false) {
  if (!isoStr) return '';
  try {
    return new Date(isoStr).toLocaleString(isEn ? 'en-US' : 'vi-VN');
  } catch {
    return isoStr;
  }
}

function escapeCsvCell(val) {
  const s = val === null || val === undefined ? '' : String(val);
  if (s.includes(',') || s.includes('"') || s.includes('\n')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function triggerCsvDownload(fileName, headers, rows) {
  const lines = [
    headers.map(escapeCsvCell).join(','),
    ...rows.map((r) => r.map(escapeCsvCell).join(',')),
  ];
  const blob = new Blob([`\uFEFF${lines.join('\n')}`], {
    type: 'text/csv;charset=utf-8;',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function downloadForecastSeriesCsv(run) {
  if (!run) return;
  const idxCode = String(run.targetIndex || 'lst').toUpperCase();
  const headers = [
    'TargetIndex',
    'SplitPeriod',
    'LookbackWindow',
    'Epochs',
    'Period',
    'Split',
    'Actual',
    'LSTM_Pred',
    'GRU_Pred',
    'LSTM_MAE',
    'LSTM_RMSE',
    'LSTM_R2',
    'GRU_MAE',
    'GRU_RMSE',
    'GRU_R2',
  ];
  const rows = (run.series || []).map((s, idx) => [
    idxCode,
    run.splitPeriod,
    run.lookbackWindow,
    run.epochs,
    s.period,
    s.split,
    s.actual ?? '',
    s.lstm ?? '',
    s.gru ?? '',
    idx === 0 ? run.lstmMetrics?.mae ?? '' : '',
    idx === 0 ? run.lstmMetrics?.rmse ?? '' : '',
    idx === 0 ? run.lstmMetrics?.r2 ?? '' : '',
    idx === 0 ? run.gruMetrics?.mae ?? '' : '',
    idx === 0 ? run.gruMetrics?.rmse ?? '' : '',
    idx === 0 ? run.gruMetrics?.r2 ?? '' : '',
  ]);
  triggerCsvDownload(
    `ket_qua_du_bao_${String(run.targetIndex || 'lst').toLowerCase()}_${run.splitPeriod || 'series'}.csv`,
    headers,
    rows
  );
}

function downloadDistrictForecastCsv(run) {
  if (!run) return;
  const idxCode = String(run.targetIndex || 'lst').toUpperCase();
  const headers = [
    'TargetIndex',
    'DistrictID',
    'DistrictName',
    'LatestActual',
    'LSTM_NextPeriod',
    'GRU_NextPeriod',
    'LSTM_R2_Test',
    'GRU_R2_Test',
  ];
  const rows = (run.districtForecasts || []).map((d) => [
    idxCode,
    d.districtId,
    d.districtName,
    d.latestActual ?? '',
    d.lstmNext ?? '',
    d.gruNext ?? '',
    run.lstmMetrics?.r2 ?? '',
    run.gruMetrics?.r2 ?? '',
  ]);
  triggerCsvDownload(
    `du_bao_don_vi_${String(run.targetIndex || 'lst').toLowerCase()}_${run.splitPeriod || 'next'}.csv`,
    headers,
    rows
  );
}

export function ForecastPage({
  records,
  dataset = null,
  sourceMode,
  savedRuns,
  onSavedRun,
  onDeleteRun,
  onOpenOnMap,
  customBoundary = null,
  theme = 'light',
}) {
  const { isEn } = useLanguage();
  const isAnnualSeries =
    records.length === 0 ||
    records.every((r) => r.quarter === 0 && !String(r.period || '').includes('-'));
  const [targetIndex, setTargetIndex] = useState('lst');
  const [lookbackWindow, setLookbackWindow] = useState(() => (isAnnualSeries ? 3 : 4));
  const [epochs, setEpochs] = useState(() => (isAnnualSeries ? 22 : 30));
  const [trainRatio, setTrainRatio] = useState(() => (isAnnualSeries ? 0.9 : 0.75));
  const [hasCustomConfig, setHasCustomConfig] = useState(false);
  const [displayModel, setDisplayModel] = useState('both');
  const [mapModel, setMapModel] = useState('LSTM');

  useEffect(() => {
    if (records.length > 0 && !hasCustomConfig) {
      setLookbackWindow(isAnnualSeries ? 3 : 4);
      setEpochs(isAnnualSeries ? 22 : 30);
      setTrainRatio(isAnnualSeries ? 0.9 : 0.75);
    }
  }, [records.length, isAnnualSeries, hasCustomConfig]);

  const [training, setTraining] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState(null);
  const [progressText, setProgressText] = useState('');
  const [errorMsg, setErrorMsg] = useState(null);
  const [saveMessage, setSaveMessage] = useState(null);
  const [rawForecastGeoJson, setRawForecastGeoJson] = useState(null);

  const [draftRun, setDraftRun] = useState(null);
  const [selectedRunId, setSelectedRunId] = useState(null);
  const [labelInput, setLabelInput] = useState('');

  const activeRun = useMemo(() => {
    if (draftRun && (!selectedRunId || selectedRunId === draftRun.id)) {
      if (draftRun.targetIndex === targetIndex) {
        return draftRun;
      }
    }
    if (selectedRunId) {
      const byId = savedRuns.find((r) => r.id === selectedRunId);
      if (byId && byId.targetIndex === targetIndex) {
        return byId;
      }
    }
    return savedRuns.find((r) => r.targetIndex === targetIndex) ?? null;
  }, [draftRun, selectedRunId, savedRuns, targetIndex]);

  const isDraftActive = Boolean(draftRun && activeRun && activeRun.id === draftRun.id);
  const activeMeta = INDEX_METADATA[activeRun?.targetIndex ?? targetIndex];
  const controlMeta = INDEX_METADATA[targetIndex];
  const runPeriodUnit = useMemo(() => {
    const sample = activeRun?.series?.find((s) => s.period)?.period || '';
    if (sample.includes('-Q')) return isEn ? 'quarters' : 'quý';
    if (/^\d{4}-\d{2}$/.test(sample)) return isEn ? 'months' : 'tháng';
    return isEn ? 'years' : 'năm';
  }, [activeRun, isEn]);

  useEffect(() => {
    if (!activeRun) {
      setRawForecastGeoJson(null);
      return;
    }

    let cancelled = false;
    if (isDraftActive) {
      fetch('/api/spatial/forecast-preview?compact=1', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: activeRun.id,
          label: activeRun.label,
          targetIndex: activeRun.targetIndex,
          model: mapModel,
          districtForecasts: activeRun.districtForecasts,
          compact: true,
        }),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (!cancelled) setRawForecastGeoJson(data);
        })
        .catch(() => {
          if (!cancelled) setRawForecastGeoJson(null);
        });
    } else {
      const params = new URLSearchParams({
        index: activeRun.targetIndex,
        mode: 'forecast',
        model: mapModel,
        forecastId: activeRun.id,
        compact: '1',
      });
      fetch(`/api/spatial?${params}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (!cancelled) setRawForecastGeoJson(data);
        })
        .catch(() => {
          if (!cancelled) setRawForecastGeoJson(null);
        });
    }

    return () => {
      cancelled = true;
    };
  }, [activeRun, isDraftActive, mapModel, customBoundary?.uploadedAt]);

  const forecastGeoJson = useMemo(
    () => hydrateBoundaryGeoJson(rawForecastGeoJson, customBoundary),
    [rawForecastGeoJson, customBoundary]
  );

  async function handleTrain() {
    setErrorMsg(null);
    setSaveMessage(null);
    setTraining(true);
    setProgressText(
      isEn
        ? 'Preprocessing & normalizing time series...'
        : 'Đang tiền xử lý & chuẩn hóa chuỗi thời gian...'
    );
    try {
      const result = await runLstmGruTrainingPipeline(
        records,
        {
          targetIndex,
          lookbackWindow,
          epochs,
          trainRatio,
          sourceMode,
        },
        (prog) => {
          if (prog.stage === 'preprocessing') {
            setProgressText(
              isEn
                ? 'Splitting Train/Test chronologically & applying MinMax scaling...'
                : 'Đang chia tập Train/Test theo thứ tự thời gian & chuẩn hóa MinMax...'
            );
          } else if (prog.stage === 'lstm') {
            setProgressText(
              isEn
                ? `Training LSTM — Epoch ${prog.epoch}/${prog.totalEpochs} (Loss: ${prog.loss?.toFixed(5) ?? '...'})`
                : `Đang huấn luyện LSTM — Epoch ${prog.epoch}/${prog.totalEpochs} (Loss: ${prog.loss?.toFixed(5) ?? '...'})`
            );
          } else if (prog.stage === 'gru') {
            setProgressText(
              isEn
                ? `Training GRU — Epoch ${prog.epoch}/${prog.totalEpochs} (Loss: ${prog.loss?.toFixed(5) ?? '...'})`
                : `Đang huấn luyện GRU — Epoch ${prog.epoch}/${prog.totalEpochs} (Loss: ${prog.loss?.toFixed(5) ?? '...'})`
            );
          } else {
            setProgressText(
              isEn
                ? 'Evaluating MAE, RMSE, and R² on the test set...'
                : 'Đang đánh giá MAE, RMSE, R² trên tập kiểm tra...'
            );
          }
        }
      );

      const defaultLabel = isEn
        ? `${INDEX_METADATA[targetIndex].code} Forecast (LB ${lookbackWindow} · ${epochs} Ep)`
        : `Dự báo ${INDEX_METADATA[targetIndex].code} (LB ${lookbackWindow} · ${epochs} Epoch)`;
      const runWithLabel = { ...result, label: defaultLabel };
      setDraftRun(runWithLabel);
      setSelectedRunId(runWithLabel.id);
      setLabelInput(defaultLabel);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : isEn
          ? 'Model training failed.'
          : 'Lỗi huấn luyện mô hình.'
      );
    } finally {
      setTraining(false);
      setProgressText('');
    }
  }

  async function handleSaveForecast() {
    if (!draftRun) return;
    setErrorMsg(null);
    setSaveMessage(null);
    setSaving(true);
    try {
      const payload = {
        ...draftRun,
        label:
          labelInput.trim() ||
          draftRun.label ||
          (isEn ? `${activeMeta.code} Forecast` : `Dự báo ${activeMeta.code}`),
        savedAt: new Date().toISOString(),
      };
      const res = await fetch('/api/forecasts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          json.message ||
            (isEn
              ? 'Could not save forecast results to the server.'
              : 'Không thể lưu kết quả dự báo lên máy chủ.')
        );
      }
      const saved = json.saved ?? payload;
      onSavedRun(saved, json.runs);
      setDraftRun(null);
      setSelectedRunId(saved.id);
      setSaveMessage(
        isEn
          ? `Saved "${saved.label}". Next time you can select it directly from the saved list without retraining.`
          : `Đã lưu "${saved.label}". Lần sau mở lại bạn chỉ cần chọn từ danh sách đã lưu mà không cần tính lại.`
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : isEn
          ? 'Failed to save forecast.'
          : 'Lỗi khi lưu dự báo.'
      );
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteSavedRun(run) {
    setErrorMsg(null);
    setSaveMessage(null);
    setDeletingId(run.id);
    try {
      const res = await fetch(`/api/forecasts?id=${encodeURIComponent(run.id)}`, {
        method: 'DELETE',
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          json.message ||
            (isEn ? 'Could not delete forecast results.' : 'Không thể xóa kết quả dự báo.')
        );
      }
      if (selectedRunId === run.id) {
        setSelectedRunId(null);
      }
      if (onDeleteRun) {
        onDeleteRun(run.id, json.runs);
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : isEn
          ? 'Failed to delete forecast.'
          : 'Lỗi khi xóa dự báo.'
      );
    } finally {
      setDeletingId(null);
    }
  }

  function handleSelectSavedRun(run) {
    setSaveMessage(null);
    setErrorMsg(null);
    setTargetIndex(run.targetIndex);
    setSelectedRunId(run.id);
  }

  return (
    <div className="space-y-6">
      <section className="bg-white border border-slate-200 rounded-lg p-5">
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
          <div className="space-y-1">
            <h1 className="text-lg font-semibold text-slate-900">
              {isEn
                ? 'Deep Learning Environmental Forecasting (LSTM & GRU)'
                : 'Dự báo biến động môi trường bằng học sâu (LSTM & GRU)'}
            </h1>
            <p className="text-xs text-slate-600 max-w-2xl">
              {isEn ? (
                <>
                  Train recurrent LSTM and GRU models on spatiotemporal series per administrative unit. After training, click <strong>“Save Forecast”</strong> to store results in the system for instant reuse without retraining.
                </>
              ) : (
                <>
                  Huấn luyện mạng hồi quy LSTM và GRU trên chuỗi không gian–thời gian của từng đơn vị hành chính. Sau khi tính xong, bấm{' '}
                  <strong>“Lưu dự báo”</strong> để lưu vào hệ thống và xem lại bất kỳ lúc nào không cần tính lại.
                </>
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <a
              href="/api/datasets/export?format=csv"
              className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap ${
                records.length === 0
                  ? 'pointer-events-none bg-slate-100 text-slate-400 border-slate-200'
                  : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
              }`}
            >
              <Download className="w-4 h-4" />
              {isEn ? 'Export Forecast CSV' : 'Lưu CSV dữ liệu dự báo'}
            </a>
            <button
              type="button"
              disabled={training || records.length === 0}
              onClick={handleTrain}
              className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-emerald-700 hover:bg-emerald-800 disabled:bg-slate-300 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
            >
              <Play className="w-4 h-4" />
              {training
                ? isEn
                  ? 'Training...'
                  : 'Đang huấn luyện...'
                : isEn
                ? `Train LSTM & GRU (${controlMeta.code})`
                : `Huấn luyện LSTM & GRU (${controlMeta.code})`}
            </button>
          </div>
        </div>

        {records.length === 0 && (
          <div className="mt-4 p-3 rounded-md bg-amber-50 border border-amber-200 text-xs text-amber-900">
            {isEn ? (
              <>
                No time-series data found (.TIF / CSV). Please open <strong>Data Management</strong> to compute zonal CSV stats or upload a dataset before training.
              </>
            ) : (
              <>
                Chưa có dữ liệu chuỗi thời gian (.TIF / CSV) trong hệ thống. Vui lòng vào mục <strong>Quản lý dữ liệu</strong> để tính &amp; lưu Zonal CSV từ ảnh GeoTIFF hoặc tải file CSV lên trước khi huấn luyện.
              </>
            )}
          </div>
        )}

        <div className="mt-4 pt-4 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              {isEn ? 'Target Index' : 'Chỉ số mục tiêu dự báo'}
            </label>
            <select
              value={targetIndex}
              disabled={training}
              onChange={(e) => {
                setTargetIndex(e.target.value);
                setSelectedRunId(null);
              }}
              className="w-full text-sm border border-slate-300 rounded-md px-3 py-2 bg-white"
            >
              <option value="lst">
                {isEn ? 'LST — Land Surface Temperature (°C)' : 'LST — Nhiệt độ bề mặt (°C)'}
              </option>
              <option value="ndvi">
                {isEn ? 'NDVI — Vegetation Index' : 'NDVI — Thảm thực vật'}
              </option>
              <option value="tvdi">
                {isEn ? 'TVDI — Dryness Index' : 'TVDI — Chỉ số khô hạn'}
              </option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              {isEn ? 'Lookback Window' : 'Cửa sổ trễ (Lookback Window)'}
            </label>
            <select
              value={lookbackWindow}
              disabled={training}
              onChange={(e) => {
                setHasCustomConfig(true);
                setLookbackWindow(Number(e.target.value));
              }}
              className="w-full text-sm border border-slate-300 rounded-md px-3 py-2 bg-white font-mono"
            >
              <option value={2}>{isEn ? '2 steps (Short-term)' : '2 mốc (Ngắn hạn)'}</option>
              <option value={3}>
                {isEn
                  ? '3 steps (3-year cycle — Recommended)'
                  : '3 mốc (Chu kỳ 3 năm — Khuyên dùng)'}
              </option>
              <option value={4}>
                {isEn ? '4 steps (4 quarters / 4 years)' : '4 mốc (Chu kỳ 4 quý / 4 năm)'}
              </option>
              <option value={5}>
                {isEn ? '5 steps (Long annual series)' : '5 mốc (Chuỗi năm dài)'}
              </option>
              <option value={6}>{isEn ? '6 steps' : '6 mốc'}</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              {isEn ? 'Training Epochs' : 'Số vòng lặp (Epochs)'}
            </label>
            <select
              value={epochs}
              disabled={training}
              onChange={(e) => {
                setHasCustomConfig(true);
                setEpochs(Number(e.target.value));
              }}
              className="w-full text-sm border border-slate-300 rounded-md px-3 py-2 bg-white font-mono"
            >
              <option value={20}>20 Epochs</option>
              <option value={22}>
                {isEn ? '22 Epochs (Balanced)' : '22 Epochs (Cân bằng)'}
              </option>
              <option value={30}>30 Epochs</option>
              <option value={50}>50 Epochs</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              {isEn ? 'Train Split Ratio (Chronological)' : 'Tỷ lệ tập Train (Theo thời gian)'}
            </label>
            <select
              value={trainRatio}
              disabled={training}
              onChange={(e) => {
                setHasCustomConfig(true);
                setTrainRatio(Number(e.target.value));
              }}
              className="w-full text-sm border border-slate-300 rounded-md px-3 py-2 bg-white font-mono"
            >
              <option value={0.7}>70% Train / 30% Test</option>
              <option value={0.75}>75% Train / 25% Test</option>
              <option value={0.8}>80% Train / 20% Test</option>
              <option value={0.85}>85% Train / 15% Test</option>
              <option value={0.9}>
                {isEn
                  ? '90% Train / 10% Test (More history)'
                  : '90% Train / 10% Test (Lấy nhiều năm hơn)'}
              </option>
            </select>
          </div>
        </div>

        {training && (
          <div className="mt-4 p-3 rounded-md bg-sky-50 border border-sky-200 text-xs font-mono text-sky-900">
            {progressText}
          </div>
        )}

        {errorMsg && (
          <div className="mt-4 p-3 rounded-md bg-rose-50 border border-rose-200 text-xs text-rose-800">
            {errorMsg}
          </div>
        )}

        {saveMessage && (
          <div className="mt-4 p-3 rounded-md bg-emerald-50 border border-emerald-200 text-xs text-emerald-900">
            {saveMessage}
          </div>
        )}
      </section>

      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              {isEn
                ? `Saved Forecasts (${savedRuns.length})`
                : `Danh sách dự báo đã lưu (${savedRuns.length})`}
            </h2>
            <p className="text-xs text-slate-500">
              {isEn
                ? 'Select any saved run to review charts, error metrics, and spatial maps instantly without retraining.'
                : 'Chọn bất kỳ bản dự báo nào đã lưu để xem lại biểu đồ, sai số và bản đồ không gian ngay lập tức mà không phải huấn luyện lại.'}
            </p>
          </div>
        </div>

        {savedRuns.length === 0 ? (
          <div className="p-4 rounded-md bg-slate-50 border border-dashed border-slate-200 text-xs text-slate-600">
            {isEn ? (
              <>
                No forecasts saved yet. Click <strong>“Train LSTM &amp; GRU”</strong> above, inspect the results, and click <strong>“Save Forecast”</strong> to store them for future sessions.
              </>
            ) : (
              <>
                Chưa có bản dự báo nào được lưu. Hãy bấm <strong>“Huấn luyện LSTM &amp; GRU”</strong> ở trên, kiểm tra kết quả rồi bấm{' '}
                <strong>“Lưu dự báo”</strong> để lưu lại sử dụng cho các lần sau.
              </>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 px-3 font-medium">
                    {isEn ? 'Forecast Name' : 'Tên bản dự báo'}
                  </th>
                  <th className="py-2 px-3 font-medium">{isEn ? 'Index' : 'Chỉ số'}</th>
                  <th className="py-2 px-3 font-medium">
                    {isEn ? 'Configuration' : 'Cấu hình'}
                  </th>
                  <th className="py-2 px-3 font-medium text-right">LSTM R²</th>
                  <th className="py-2 px-3 font-medium text-right">GRU R²</th>
                  <th className="py-2 px-3 font-medium">
                    {isEn ? 'Saved At' : 'Thời gian lưu'}
                  </th>
                  <th className="py-2 px-3 font-medium text-right">
                    {isEn ? 'Actions' : 'Thao tác'}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {savedRuns.map((run) => {
                  const isViewing = !isDraftActive && activeRun?.id === run.id;
                  return (
                    <tr
                      key={run.id}
                      className={isViewing ? 'bg-sky-50/70' : 'hover:bg-slate-50'}
                    >
                      <td className="py-2.5 px-3 font-medium text-slate-900">
                        {run.label ||
                          (isEn
                            ? `${String(run.targetIndex || '').toUpperCase()} Forecast`
                            : `Dự báo ${String(run.targetIndex || '').toUpperCase()}`)}
                      </td>
                      <td className="py-2.5 px-3 font-mono font-semibold uppercase text-sky-800">
                        {run.targetIndex}
                      </td>
                      <td className="py-2.5 px-3 font-mono text-slate-600">
                        Split {run.splitPeriod} · LB {run.lookbackWindow} · {run.epochs} Ep
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                        {run.lstmMetrics?.r2?.toFixed(3)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                        {run.gruMetrics?.r2?.toFixed(3)}
                      </td>
                      <td className="py-2.5 px-3 font-mono text-slate-500">
                        {formatSavedTime(run.savedAt || run.createdAt, isEn)}
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleSelectSavedRun(run)}
                            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs font-medium cursor-pointer transition-colors ${
                              isViewing
                                ? 'bg-sky-700 text-white'
                                : 'bg-slate-100 hover:bg-slate-200 text-slate-800'
                            }`}
                          >
                            <Eye className="w-3.5 h-3.5" />
                            {isViewing ? (isEn ? 'Viewing' : 'Đang xem') : isEn ? 'View' : 'Xem'}
                          </button>
                          {onOpenOnMap && (
                            <button
                              type="button"
                              onClick={() => onOpenOnMap(run)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs font-medium bg-emerald-50 hover:bg-emerald-100 text-emerald-800 cursor-pointer transition-colors"
                            >
                              <MapIcon className="w-3.5 h-3.5" />
                              WebGIS
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => downloadForecastSeriesCsv(run)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded text-xs font-medium bg-sky-50 hover:bg-sky-100 text-sky-800 cursor-pointer transition-colors"
                            title={
                              isEn
                                ? 'Download training & forecast CSV'
                                : 'Tải CSV kết quả huấn luyện & dự báo'
                            }
                          >
                            <Download className="w-3.5 h-3.5" />
                            CSV
                          </button>
                          <button
                            type="button"
                            disabled={deletingId === run.id}
                            onClick={() => handleDeleteSavedRun(run)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded text-xs font-medium text-rose-700 hover:bg-rose-50 cursor-pointer disabled:opacity-50"
                            title={isEn ? 'Delete this forecast' : 'Xóa bản dự báo này'}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            {isEn ? 'Delete' : 'Xóa'}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {!activeRun ? (
        <section className="bg-white border border-dashed border-slate-300 rounded-lg p-10 text-center space-y-2">
          <div className="text-sm font-semibold text-slate-900">
            {isEn
              ? `No forecast is currently open for ${controlMeta.code}`
              : `Chưa có kết quả dự báo nào đang mở cho chỉ số ${controlMeta.code}`}
          </div>
          <p className="text-xs text-slate-600 max-w-xl mx-auto leading-relaxed">
            {isEn ? (
              <>
                Click <strong>“Train LSTM &amp; GRU ({controlMeta.code})”</strong> to run a new forecast or select a saved run from the list above.
              </>
            ) : (
              <>
                Nhấn nút <strong>“Huấn luyện LSTM &amp; GRU ({controlMeta.code})”</strong> để tính toán dự báo mới hoặc chọn một bản dự báo đã lưu trong danh sách phía trên.
              </>
            )}
          </p>
        </section>
      ) : (
        <>
          <section
            className={`rounded-lg border p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3 ${
              isDraftActive
                ? 'bg-amber-50 border-amber-300'
                : 'bg-emerald-50/70 border-emerald-200'
            }`}
          >
            <div className="space-y-0.5">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <BookmarkCheck
                  className={`w-4 h-4 ${isDraftActive ? 'text-amber-700' : 'text-emerald-700'}`}
                />
                <span>
                  {isDraftActive
                    ? isEn
                      ? 'New Training Result (Unsaved)'
                      : 'Kết quả vừa huấn luyện (Chưa lưu vào hệ thống)'
                    : isEn
                    ? `Viewing saved run: ${activeRun.label || activeMeta.code}`
                    : `Đang xem bản đã lưu: ${activeRun.label || activeMeta.code}`}
                </span>
              </div>
              <p className="text-xs text-slate-600">
                {isDraftActive
                  ? isEn
                    ? 'Give this run a name and click “Save Forecast” to save it to the system and inspect it on the WebGIS map anytime.'
                    : 'Đặt tên và bấm “Lưu dự báo” để lưu kết quả này vào hệ thống, giúp bạn mở lại và hiển thị trên bản đồ WebGIS bất cứ lúc nào.'
                  : isEn
                  ? `Saved at ${formatSavedTime(activeRun.savedAt || activeRun.createdAt, true)} · No need to retrain when switching pages or reloading.`
                  : `Đã lưu lúc ${formatSavedTime(activeRun.savedAt || activeRun.createdAt, false)} · Không cần huấn luyện lại khi chuyển trang hoặc tải lại trình duyệt.`}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => downloadForecastSeriesCsv(activeRun)}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg cursor-pointer transition-colors whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                {isEn ? 'Series CSV' : 'Tải CSV chuỗi kết quả'}
              </button>
              <button
                type="button"
                onClick={() => downloadDistrictForecastCsv(activeRun)}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg cursor-pointer transition-colors whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                {isEn ? 'By Unit CSV' : 'Tải CSV theo đơn vị'}
              </button>
              {isDraftActive ? (
                <>
                  <input
                    type="text"
                    value={labelInput}
                    onChange={(e) => setLabelInput(e.target.value)}
                    placeholder={
                      isEn ? `${activeMeta.code} forecast name...` : `Tên dự báo ${activeMeta.code}...`
                    }
                    className="text-xs border border-amber-300 bg-white rounded-md px-3 py-2 w-56"
                  />
                  <button
                    type="button"
                    disabled={saving}
                    onClick={handleSaveForecast}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-sky-700 hover:bg-sky-800 disabled:bg-slate-400 rounded-lg cursor-pointer transition-colors whitespace-nowrap"
                  >
                    <Save className="w-3.5 h-3.5" />
                    {saving
                      ? isEn
                        ? 'Saving...'
                        : 'Đang lưu...'
                      : isEn
                      ? 'Save Forecast'
                      : 'Lưu dự báo'}
                  </button>
                </>
              ) : (
                onOpenOnMap && (
                  <button
                    type="button"
                    onClick={() => onOpenOnMap(activeRun)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg cursor-pointer transition-colors whitespace-nowrap"
                  >
                    <MapIcon className="w-3.5 h-3.5" />
                    {isEn ? 'Open on WebGIS Map' : 'Xem trên bản đồ WebGIS'}
                  </button>
                )
              )}
            </div>
          </section>

          <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  {isEn
                    ? `Model Performance Comparison: LSTM vs. GRU (${activeMeta.code})`
                    : `Bảng so sánh hiệu quả mô hình LSTM và GRU (${activeMeta.code})`}
                </h2>
                <p className="text-xs text-slate-500 font-mono">
                  {isEn ? 'Test split:' : 'Điểm chia tập Test:'} {activeRun.splitPeriod} · Lookback ={' '}
                  {activeRun.lookbackWindow} · Epochs = {activeRun.epochs} ·{' '}
                  {isEn ? 'Source:' : 'Nguồn:'}{' '}
                  {activeRun.sourceMode === 'historical'
                    ? isEn
                      ? 'Historical data'
                      : 'Dữ liệu lịch sử'
                    : activeRun.sourceMode === 'uploaded'
                    ? isEn
                      ? 'Uploaded data'
                      : 'Dữ liệu tải lên'
                    : isEn
                    ? 'Static dataset (.TIF / CSV)'
                    : 'Dữ liệu cục bộ (.TIF / CSV)'}
                </p>
              </div>

              <div className="inline-flex p-1 bg-slate-100 rounded-lg shrink-0">
                {[
                  { id: 'both', label: isEn ? 'Both Models' : 'So sánh cả hai' },
                  { id: 'LSTM', label: isEn ? 'LSTM Only' : 'Chỉ LSTM' },
                  { id: 'GRU', label: isEn ? 'GRU Only' : 'Chỉ GRU' },
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setDisplayModel(opt.id)}
                    className={`px-3 py-1 text-xs font-medium rounded-md cursor-pointer ${
                      displayModel === opt.id
                        ? 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-600'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 text-xs text-slate-500">
                    <th className="py-2.5 px-3 font-medium">{isEn ? 'Model' : 'Mô hình'}</th>
                    <th className="py-2.5 px-3 font-medium text-right">MAE</th>
                    <th className="py-2.5 px-3 font-medium text-right">RMSE</th>
                    <th className="py-2.5 px-3 font-medium text-right">R² (Test)</th>
                    <th className="py-2.5 px-3 font-medium text-right">
                      {isEn ? 'Final Train Loss' : 'Train Loss cuối'}
                    </th>
                    <th className="py-2.5 px-3 font-medium text-right">
                      {isEn ? 'Runtime' : 'Thời gian chạy'}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-mono tabular-nums text-xs">
                  {[activeRun.lstmMetrics, activeRun.gruMetrics].map((m) => (
                    <tr key={m.model} className="hover:bg-slate-50">
                      <td className="py-2.5 px-3 font-sans font-semibold text-slate-900">
                        {m.model}
                      </td>
                      <td className="py-2.5 px-3 text-right">{m.mae.toFixed(4)}</td>
                      <td className="py-2.5 px-3 text-right">{m.rmse.toFixed(4)}</td>
                      <td className="py-2.5 px-3 text-right font-semibold text-sky-700">
                        {m.r2.toFixed(4)}
                      </td>
                      <td className="py-2.5 px-3 text-right">{m.trainLossFinal.toFixed(6)}</td>
                      <td className="py-2.5 px-3 text-right">{m.trainingDurationMs} ms</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="grid grid-cols-1 xl:grid-cols-12 gap-6">
            <div className="xl:col-span-8 bg-white border border-slate-200 rounded-lg p-5">
              <h2 className="text-base font-semibold text-slate-900">
                {isEn
                  ? `Observed vs. Forecast ${activeMeta.code} (Train / Test / Future)`
                  : `Giá trị thực tế và kết quả dự báo ${activeMeta.code} (Train / Test / Tương lai)`}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {isEn
                  ? `Forecast line from ${activeRun.splitPeriod} onward evaluates the held-out test set and next 4 ${runPeriodUnit}`
                  : `Đường dự báo từ ${activeRun.splitPeriod} trở đi đánh giá trên tập kiểm tra độc lập và 4 ${runPeriodUnit} kế tiếp`}
              </p>
              <div className="mt-4 h-[340px]">
                <Line
                  data={{
                    labels: activeRun.series.map((s) => s.period),
                    datasets: [
                      {
                        label: isEn ? `Observed (${activeMeta.code})` : `Thực tế (${activeMeta.code})`,
                        data: activeRun.series.map((s) => s.actual),
                        borderColor: theme === 'dark' ? '#f8fafc' : '#0f172a',
                        backgroundColor: theme === 'dark' ? '#f8fafc' : '#0f172a',
                        borderWidth: 2,
                        pointRadius: 2.5,
                        tension: 0.2,
                      },
                      ...(displayModel === 'both' || displayModel === 'LSTM'
                        ? [
                            {
                              label: isEn ? 'LSTM Forecast' : 'Dự báo LSTM',
                              data: activeRun.series.map((s) => s.lstm),
                              borderColor: '#0284c7',
                              borderDash: [4, 3],
                              borderWidth: 2,
                              pointRadius: 2.5,
                              tension: 0.2,
                            },
                          ]
                        : []),
                      ...(displayModel === 'both' || displayModel === 'GRU'
                        ? [
                            {
                              label: isEn ? 'GRU Forecast' : 'Dự báo GRU',
                              data: activeRun.series.map((s) => s.gru),
                              borderColor: '#059669',
                              borderDash: [2, 2],
                              borderWidth: 2,
                              pointRadius: 2.5,
                              tension: 0.2,
                            },
                          ]
                        : []),
                    ],
                  }}
                  options={{
                    responsive: true,
                    maintainAspectRatio: false,
                    interaction: { mode: 'index', intersect: false },
                  }}
                />
              </div>
            </div>

            <div className="xl:col-span-4 bg-white border border-slate-200 rounded-lg p-5">
              <h2 className="text-base font-semibold text-slate-900">
                {isEn ? 'Training Loss Curve' : 'Đường cong suy giảm sai số (Training Loss)'}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {isEn ? 'Huber Loss over Epochs' : 'Huber Loss qua các Epoch'}
              </p>
              <div className="mt-4 h-[340px]">
                <Line
                  data={{
                    labels: activeRun.lstmMetrics.lossHistory.map((_, idx) => `E${idx + 1}`),
                    datasets: [
                      {
                        label: 'LSTM Loss',
                        data: activeRun.lstmMetrics.lossHistory,
                        borderColor: '#0284c7',
                        borderWidth: 2,
                        pointRadius: 0,
                      },
                      {
                        label: 'GRU Loss',
                        data: activeRun.gruMetrics.lossHistory,
                        borderColor: '#059669',
                        borderWidth: 2,
                        pointRadius: 0,
                      },
                    ],
                  }}
                  options={{
                    responsive: true,
                    maintainAspectRatio: false,
                  }}
                />
              </div>
            </div>
          </section>

          <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  {isEn
                    ? `Spatial Forecast Map for Next Period (${activeMeta.code})`
                    : `Bản đồ không gian kết quả dự báo ${activeMeta.code} kỳ kế tiếp`}
                </h2>
                <p className="text-xs text-slate-500">
                  {isEn ? 'Forecast distribution across ' : 'Phân bố dự báo theo '}
                  {customBoundary?.featureCount ??
                    forecastGeoJson?.features.length ??
                    activeRun.districtForecasts.length}{' '}
                  {isEn ? 'administrative units' : 'đơn vị hành chính'}
                  {customBoundary ? ` (${customBoundary.fileName})` : ''}{' '}
                  {isEn ? `using ${mapModel}` : `sử dụng mô hình ${mapModel}`}
                </p>
              </div>
              <div className="inline-flex p-1 bg-slate-100 rounded-lg shrink-0">
                {['LSTM', 'GRU'].map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setMapModel(m)}
                    className={`px-3 py-1 text-xs font-mono font-medium rounded-md cursor-pointer ${
                      mapModel === m ? 'bg-white text-sky-700 shadow-sm' : 'text-slate-600'
                    }`}
                  >
                    {isEn ? `${m} Map` : `Bản đồ ${m}`}
                  </button>
                ))}
              </div>
            </div>

            <HcmcLeafletMap
              geojson={forecastGeoJson}
              activeIndex={activeRun.targetIndex}
              basemap="light"
              showBoundary={Boolean(customBoundary)}
              showChoropleth={true}
              showLabels={false}
              customBoundary={customBoundary}
              heightClass="h-[440px]"
            />
          </section>
        </>
      )}
    </div>
  );
}
