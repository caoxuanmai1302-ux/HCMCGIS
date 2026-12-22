import csv
import json
import math
import os
import re
import time
from datetime import datetime, timezone
from pathlib import Path

from .boundary_helper import read_custom_boundary
from .indices import compute_derived_environmental_indices_with_meta, make_unit_id

DATA_DIR = Path(os.getcwd()) / "data"
CSV_DIR = DATA_DIR / "csv"
PROCESSED_DIR = DATA_DIR / "processed"
PREDICTIONS_DIR = DATA_DIR / "predictions"
ACTIVE_DATASET_PATH = PROCESSED_DIR / "active_dataset.json"
FORECASTS_PATH = PREDICTIONS_DIR / "forecast_runs.json"
APP_CONFIG_PATH = DATA_DIR / "app_config.json"


def _ensure_dirs():
    CSV_DIR.mkdir(parents=True, exist_ok=True)
    PROCESSED_DIR.mkdir(parents=True, exist_ok=True)
    PREDICTIONS_DIR.mkdir(parents=True, exist_ok=True)


def _escape_csv_cell(value) -> str:
    s = "" if value is None else str(value)
    if any(ch in s for ch in (",", '"', "\n", "\r")):
        return '"' + s.replace('"', '""') + '"'
    return s


def _safe_csv_filename(raw_name: str) -> str:
    base = Path(str(raw_name or "")).name.strip()
    clean = re.sub(r"[^a-zA-Z0-9._-]", "_", base)
    if not clean:
        return ""
    if not clean.lower().endswith(".csv"):
        clean += ".csv"
    return clean[:160]


def _pick_col(row: dict, aliases: list[str]) -> str:
    lower_map = {str(k).strip().lower(): v for k, v in row.items() if k is not None}
    for alias in aliases:
        val = lower_map.get(alias.lower())
        if val is not None and str(val).strip() != "":
            return str(val).strip()
    return ""


def _parse_float(raw: str) -> float | None:
    if not raw:
        return None
    try:
        val = float(raw.replace(",", "."))
        return val if math.isfinite(val) else None
    except ValueError:
        return None


def parse_csv_file_rows(csv_path: Path) -> list[dict]:
    text = csv_path.read_text(encoding="utf-8-sig", errors="replace")
    reader = csv.DictReader(text.splitlines())
    rows: list[dict] = []
    for raw in reader:
        district_name = _pick_col(
            raw,
            [
                "districtName",
                "district_name",
                "wardName",
                "ward_name",
                "ten_xa",
                "ten_phuong",
                "ten_huyen",
                "ten_qh",
                "ten_don_vi",
                "ten",
                "name_2",
                "name_3",
                "adm2_en",
                "adm2_vi",
                "adm3_en",
                "adm3_vi",
                "district",
                "ward",
                "name",
            ],
        )
        if not district_name:
            continue

        year_str = _pick_col(raw, ["year", "nam"])
        quarter_str = _pick_col(raw, ["quarter", "quy"])
        month_str = _pick_col(raw, ["month", "thang"])
        period_str = _pick_col(raw, ["period", "date", "thoi_gian"])

        year = None
        quarter = 0
        month = None

        if year_str:
            try:
                year = int(float(year_str))
            except ValueError:
                year = None

        if quarter_str:
            m_q = re.search(r"([0-4])", quarter_str)
            if m_q:
                quarter = int(m_q.group(1))

        if month_str:
            try:
                m_val = int(float(month_str))
                if 1 <= m_val <= 12:
                    month = m_val
            except ValueError:
                month = None

        if period_str:
            mq = re.match(r"^(20\d{2})[-_\s]?Q([1-4])$", period_str, re.IGNORECASE)
            mm = re.match(r"^(20\d{2})[-_/](\d{1,2})(?:[-_/]\d{1,2})?$", period_str)
            my = re.match(r"^(20\d{2})$", period_str)
            if mq:
                year = year or int(mq.group(1))
                quarter = quarter or int(mq.group(2))
            elif mm:
                year = year or int(mm.group(1))
                m_val = int(mm.group(2))
                if 1 <= m_val <= 12 and month is None:
                    month = m_val
            elif my:
                year = year or int(my.group(1))

        if year is None or year < 2013 or year > 2035:
            continue

        lst = _parse_float(_pick_col(raw, ["lst", "lst_c", "lst_mean", "lst_celsius", "nhiet_do"]))
        ndvi = _parse_float(_pick_col(raw, ["ndvi", "ndvi_mean"]))
        if lst is None or ndvi is None:
            continue

        rows.append(
            {
                "districtName": district_name,
                "districtType": _pick_col(raw, ["districtType", "district_type"]) or "Đơn vị hành chính",
                "year": year,
                "quarter": 0 if month is not None else max(0, min(4, quarter)),
                "month": month,
                "period": period_str or None,
                "lst": lst,
                "ndvi": ndvi,
                "tvdi": _parse_float(_pick_col(raw, ["tvdi", "tvdi_mean"])),
                "vci": _parse_float(_pick_col(raw, ["vci", "vci_mean"])),
                "tci": _parse_float(_pick_col(raw, ["tci", "tci_mean"])),
                "vhi": _parse_float(_pick_col(raw, ["vhi", "vhi_mean"])),
                "cloudCoverPct": _parse_float(_pick_col(raw, ["cloudCoverPct", "cloud_cover", "cloud"])),
            }
        )
    return rows


def _normalize_source_mode(mode: str | None) -> str:
    if mode in ("historical", "uploaded", "forecast", "empty"):
        return mode
    if mode in ("gee_uploaded", "gee_live"):
        return "historical"
    return "empty"


def _build_empty_dataset() -> dict:
    boundary = read_custom_boundary()
    unit_count = boundary["featureCount"] if boundary else 0
    return {
        "metadata": {
            "id": "empty-dataset",
            "name": "Chưa nạp dữ liệu thống kê (.TIF hoặc CSV)",
            "sourceMode": "empty",
            "sourceLabel": "Chưa có dữ liệu vệ tinh (Hãy nạp ảnh .TIF hoặc bảng CSV)",
            "satellite": "Landsat 8/9 Collection 2 Level 2",
            "spatialResolution": "30m",
            "startPeriod": "—",
            "endPeriod": "—",
            "recordCount": 0,
            "districtCount": unit_count,
            "indicesAvailable": ["lst", "ndvi", "tvdi", "vci", "tci", "vhi"],
            "status": "pending",
            "updatedAt": datetime.now(timezone.utc).isoformat(),
            "notes": "Nạp ảnh GeoTIFF (.tif) hoặc chép file .csv vào data/csv/ rồi lưu vào hệ thống.",
        },
        "records": [],
    }


class EnvironmentalStore:
    def __init__(self):
        _ensure_dirs()
        self.state = self._load_or_init_dataset()
        self.forecasts = self._load_forecasts()

    def _load_or_init_dataset(self) -> dict:
        existing_parsed = None
        if ACTIVE_DATASET_PATH.exists():
            try:
                parsed = json.loads(ACTIVE_DATASET_PATH.read_text(encoding="utf-8"))
                existing_parsed = parsed
                meta = parsed.get("metadata") or {}
                if meta.get("sourceMode") not in (None, "demo", "empty") and parsed.get("records"):
                    norm_mode = _normalize_source_mode(meta.get("sourceMode"))
                    migrated = False
                    fixed_records = []
                    for r in parsed["records"]:
                        did = r.get("districtId", "")
                        if did.startswith("unit-"):
                            next_id = make_unit_id(r["districtName"])
                            if next_id != did:
                                migrated = True
                                item = dict(r)
                                item["districtId"] = next_id
                                item["id"] = f"{next_id}_{r['period']}"
                                fixed_records.append(item)
                                continue
                        fixed_records.append(r)
                    if migrated:
                        next_state = {
                            "metadata": {
                                **meta,
                                "sourceMode": norm_mode,
                                "districtCount": len({r["districtId"] for r in fixed_records}),
                            },
                            "records": fixed_records,
                        }
                        self._persist_dataset(next_state)
                        return next_state
                    if norm_mode != meta.get("sourceMode"):
                        return {
                            "metadata": {**meta, "sourceMode": norm_mode},
                            "records": parsed["records"],
                        }
                    return parsed
            except Exception:
                pass

        # Auto-load CSV stored in data/csv/ if active_dataset.json is empty
        csv_files = self.list_csv_files()
        if csv_files:
            preferred = next(
                (f for f in csv_files if f["fileName"] == "hcmc_active_dataset.csv"),
                csv_files[0],
            )
            csv_path = CSV_DIR / preferred["fileName"]
            try:
                rows = parse_csv_file_rows(csv_path)
                if rows:
                    self.state = _build_empty_dataset()
                    return self.ingest_uploaded_records(
                        f"Dữ liệu CSV lịch sử ({preferred['fileName']})",
                        "Landsat 8/9 Collection 2 Level 2 (CSV)",
                        rows,
                        source_csv_name=preferred["fileName"],
                        save_csv_copy=False,
                        source_mode="historical",
                    )
            except Exception:
                pass

        if isinstance(existing_parsed, dict) and isinstance(existing_parsed.get("metadata"), dict):
            return existing_parsed

        empty = _build_empty_dataset()
        self._persist_dataset(empty)
        return empty

    def _persist_dataset(self, state: dict):
        _ensure_dirs()
        ACTIVE_DATASET_PATH.write_text(
            json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8"
        )

    def _write_dataset_csv(self, records: list[dict], source_mode: str, file_name: str = "hcmc_active_dataset.csv"):
        _ensure_dirs()
        safe_name = _safe_csv_filename(file_name) or "hcmc_active_dataset.csv"
        headers = [
            "districtId",
            "districtName",
            "districtType",
            "year",
            "quarter",
            "period",
            "date",
            "lst_c",
            "ndvi",
            "tvdi",
            "vci",
            "tci",
            "vhi",
            "sourceMode",
        ]
        lines = [",".join(headers)]
        for r in records:
            lines.append(
                ",".join(
                    [
                        _escape_csv_cell(r["districtId"]),
                        _escape_csv_cell(r["districtName"]),
                        _escape_csv_cell(r["districtType"]),
                        str(r["year"]),
                        str(r["quarter"]),
                        _escape_csv_cell(r["period"]),
                        _escape_csv_cell(r["date"]),
                        "" if r.get("lst") is None else str(r["lst"]),
                        "" if r.get("ndvi") is None else str(r["ndvi"]),
                        "" if r.get("tvdi") is None else str(r["tvdi"]),
                        "" if r.get("vci") is None else str(r["vci"]),
                        "" if r.get("tci") is None else str(r["tci"]),
                        "" if r.get("vhi") is None else str(r["vhi"]),
                        _escape_csv_cell(source_mode),
                    ]
                )
            )
        csv_text = "\ufeff" + "\n".join(lines)
        (CSV_DIR / "hcmc_active_dataset.csv").write_text(csv_text, encoding="utf-8")
        if safe_name != "hcmc_active_dataset.csv":
            (CSV_DIR / safe_name).write_text(csv_text, encoding="utf-8")

    def _load_forecasts(self) -> list[dict]:
        if FORECASTS_PATH.exists():
            try:
                parsed = json.loads(FORECASTS_PATH.read_text(encoding="utf-8"))
                if isinstance(parsed, list):
                    return parsed
            except Exception:
                return []
        return []

    def _persist_forecasts(self):
        _ensure_dirs()
        FORECASTS_PATH.write_text(
            json.dumps(self.forecasts, ensure_ascii=False, indent=2), encoding="utf-8"
        )

    def _write_forecast_csv_files(self, run: dict):
        _ensure_dirs()
        safe_id = re.sub(r"[^a-zA-Z0-9_-]", "_", str(run.get("id") or "forecast"))[:80]
        idx_code = str(run.get("targetIndex") or "lst").upper()
        lstm_m = run.get("lstmMetrics") or {}
        gru_m = run.get("gruMetrics") or {}

        series_headers = [
            "TargetIndex",
            "SplitPeriod",
            "LookbackWindow",
            "Epochs",
            "Period",
            "Split",
            "Actual",
            "LSTM_Pred",
            "GRU_Pred",
            "LSTM_MAE",
            "LSTM_RMSE",
            "LSTM_R2",
            "GRU_MAE",
            "GRU_RMSE",
            "GRU_R2",
        ]
        s_lines = [",".join(series_headers)]
        for idx, s in enumerate(run.get("series") or []):
            s_lines.append(
                ",".join(
                    [
                        _escape_csv_cell(idx_code),
                        _escape_csv_cell(run.get("splitPeriod")),
                        _escape_csv_cell(run.get("lookbackWindow")),
                        _escape_csv_cell(run.get("epochs")),
                        _escape_csv_cell(s.get("period")),
                        _escape_csv_cell(s.get("split")),
                        _escape_csv_cell("" if s.get("actual") is None else s.get("actual")),
                        _escape_csv_cell("" if s.get("lstm") is None else s.get("lstm")),
                        _escape_csv_cell("" if s.get("gru") is None else s.get("gru")),
                        _escape_csv_cell(lstm_m.get("mae") if idx == 0 else ""),
                        _escape_csv_cell(lstm_m.get("rmse") if idx == 0 else ""),
                        _escape_csv_cell(lstm_m.get("r2") if idx == 0 else ""),
                        _escape_csv_cell(gru_m.get("mae") if idx == 0 else ""),
                        _escape_csv_cell(gru_m.get("rmse") if idx == 0 else ""),
                        _escape_csv_cell(gru_m.get("r2") if idx == 0 else ""),
                    ]
                )
            )
        (PREDICTIONS_DIR / f"{safe_id}_chuoi_du_bao.csv").write_text(
            "\ufeff" + "\n".join(s_lines), encoding="utf-8"
        )

        dist_headers = [
            "TargetIndex",
            "DistrictID",
            "DistrictName",
            "LatestActual",
            "LSTM_NextPeriod",
            "GRU_NextPeriod",
            "LSTM_R2_Test",
            "GRU_R2_Test",
        ]
        d_lines = [",".join(dist_headers)]
        for d in run.get("districtForecasts") or []:
            d_lines.append(
                ",".join(
                    [
                        _escape_csv_cell(idx_code),
                        _escape_csv_cell(d.get("districtId")),
                        _escape_csv_cell(d.get("districtName")),
                        _escape_csv_cell(d.get("latestActual")),
                        _escape_csv_cell(d.get("lstmNext")),
                        _escape_csv_cell(d.get("gruNext")),
                        _escape_csv_cell(lstm_m.get("r2")),
                        _escape_csv_cell(gru_m.get("r2")),
                    ]
                )
            )
        (PREDICTIONS_DIR / f"{safe_id}_don_vi.csv").write_text(
            "\ufeff" + "\n".join(d_lines), encoding="utf-8"
        )

    def get_metadata(self) -> dict:
        meta = self.state["metadata"]
        norm_mode = _normalize_source_mode(meta.get("sourceMode"))
        if norm_mode != meta.get("sourceMode"):
            return {**meta, "sourceMode": norm_mode}
        return meta

    def get_records(self) -> list[dict]:
        return self.state["records"]

    def get_available_periods(self) -> list[str]:
        return sorted({r["period"] for r in self.state["records"]})

    def list_csv_files(self) -> list[dict]:
        _ensure_dirs()
        items = []
        for p in sorted(CSV_DIR.iterdir(), key=lambda x: x.stat().st_mtime, reverse=True):
            if p.is_file() and p.suffix.lower() == ".csv":
                st = p.stat()
                items.append(
                    {
                        "fileName": p.name,
                        "sizeBytes": st.st_size,
                        "updatedAt": datetime.fromtimestamp(st.st_mtime, tz=timezone.utc).isoformat(),
                    }
                )
        return items

    def activate_csv_file(self, file_name: str, recompute_tvdi: bool = False) -> dict:
        safe_name = _safe_csv_filename(file_name)
        target = (CSV_DIR / safe_name).resolve()
        if not safe_name or not str(target).startswith(str(CSV_DIR.resolve())) or not target.is_file():
            raise FileNotFoundError("Không tìm thấy file CSV trong thư mục data/csv/.")
        rows = parse_csv_file_rows(target)
        if not rows:
            raise ValueError("File CSV không có dòng dữ liệu hợp lệ nào.")
        return self.ingest_uploaded_records(
            f"Dữ liệu CSV lịch sử ({safe_name})",
            "Landsat 8/9 Collection 2 Level 2 (CSV)",
            rows,
            recompute_tvdi=recompute_tvdi,
            source_csv_name=safe_name,
            save_csv_copy=(safe_name != "hcmc_active_dataset.csv"),
            source_mode="historical",
        )

    def delete_csv_file(self, file_name: str) -> bool:
        safe_name = _safe_csv_filename(file_name)
        target = (CSV_DIR / safe_name).resolve()
        if not safe_name or not str(target).startswith(str(CSV_DIR.resolve())) or not target.is_file():
            return False
        target.unlink()
        return True

    def list_prediction_files(self) -> list[dict]:
        _ensure_dirs()
        items = []
        for p in sorted(PREDICTIONS_DIR.iterdir(), key=lambda x: x.stat().st_mtime, reverse=True):
            if p.is_file() and p.suffix.lower() in (".csv", ".json"):
                st = p.stat()
                items.append(
                    {
                        "fileName": p.name,
                        "sizeBytes": st.st_size,
                        "updatedAt": datetime.fromtimestamp(st.st_mtime, tz=timezone.utc).isoformat(),
                    }
                )
        return items

    def get_app_config(self) -> dict:
        _ensure_dirs()
        if APP_CONFIG_PATH.exists():
            try:
                parsed = json.loads(APP_CONFIG_PATH.read_text(encoding="utf-8"))
                return {"hideDataManagement": bool(parsed.get("hideDataManagement", False))}
            except Exception:
                pass
        return {"hideDataManagement": False}

    def save_app_config(self, cfg: dict) -> dict:
        _ensure_dirs()
        clean = {"hideDataManagement": bool(cfg.get("hideDataManagement", False))}
        APP_CONFIG_PATH.write_text(
            json.dumps(clean, ensure_ascii=False, indent=2), encoding="utf-8"
        )
        return clean

    def ingest_uploaded_records(
        self,
        dataset_name: str,
        satellite: str,
        rows: list[dict],
        recompute_tvdi: bool = False,
        tvdi_source: str = "",
        source_csv_name: str = "",
        save_csv_copy: bool = True,
        source_mode: str = "uploaded",
    ) -> dict:
        raw: list[dict] = []

        for row in rows:
            clean_name = str(row["districtName"]).strip()
            district_id = make_unit_id(clean_name)
            year = int(row["year"])
            quarter = int(row.get("quarter") or 0)
            month = row.get("month")
            raw_period = str(row.get("period") or "").strip()

            if month is not None and str(month).isdigit() and 1 <= int(month) <= 12:
                m_int = int(month)
                period = f"{year}-{m_int:02d}"
                q_month = f"{m_int:02d}-15"
                quarter = 0
            elif raw_period and re.match(r"^\d{4}-\d{2}$", raw_period):
                period = raw_period
                q_month = f"{raw_period.split('-')[1]}-15"
                quarter = 0
            elif quarter == 0:
                period = f"{year}"
                q_month = "06-15"
            else:
                period = f"{year}-Q{quarter}"
                q_month = ["02-15", "05-15", "08-15", "11-15"][min(3, max(0, quarter - 1))]

            raw.append(
                {
                    "id": f"{district_id}_{period}",
                    "districtId": district_id,
                    "districtName": clean_name,
                    "districtType": str(row.get("districtType") or "Đơn vị hành chính"),
                    "year": year,
                    "quarter": quarter,
                    "period": period,
                    "date": f"{year}-{q_month}",
                    "lst": float(row["lst"]),
                    "ndvi": float(row["ndvi"]),
                    "tvdi": row.get("tvdi"),
                    "vci": row.get("vci"),
                    "tci": row.get("tci"),
                    "vhi": row.get("vhi"),
                    "cloudCoverPct": row.get("cloudCoverPct"),
                    "satellite": satellite or "Landsat 8/9 Collection 2 Level 2",
                }
            )

        computed, index_methods = compute_derived_environmental_indices_with_meta(
            raw, force_tvdi=recompute_tvdi, tvdi_source=tvdi_source
        )
        periods = sorted({r["period"] for r in computed})
        clean_source_mode = _normalize_source_mode(source_mode)
        if clean_source_mode == "empty":
            clean_source_mode = "uploaded"

        source_label = (
            f"DỮ LIỆU LỊCH SỬ ({source_csv_name or dataset_name or 'CSV cục bộ'})"
            if clean_source_mode == "historical"
            else f"DỮ LIỆU TẢI LÊN ({source_csv_name or dataset_name or 'CSV / GeoTIFF'})"
        )

        notes = "Dữ liệu được chuẩn hóa từ ảnh GeoTIFF (.tif) hoặc bảng CSV cục bộ theo đơn vị hành chính."
        if index_methods["tvdi"] == "sandholt_pixel_zonal":
            notes += " TVDI được tính ở cấp pixel từ ảnh GeoTIFF (Sandholt, 2002) trước khi tổng hợp trung bình đơn vị."
        elif index_methods["tvdi"] == "zonal_trapezoid":
            notes += " TVDI là giá trị thực nghiệm ước lượng từ biên khô – ẩm của bảng trung bình cấp đơn vị hành chính (không phải pixel-level)."
        elif index_methods["tvdi"] == "unavailable_insufficient_data":
            notes += " Chưa đủ mẫu hoặc dải NDVI/LST để ước lượng biên khô – ẩm TVDI."
        elif index_methods["tvdi"] == "partial_provided_unmixed":
            notes += " Giữ nguyên giá trị TVDI có sẵn và để trống các dòng thiếu để tránh trộn hai phương pháp tính."

        if index_methods["vci"] == "zonal_seasonal_minmax":
            notes += " VCI, TCI, VHI được dẫn xuất từ thống kê cấp phường/xã chuẩn hóa theo cùng kỳ mùa vụ giữa các năm (≥ 2 năm)."

        metadata = {
            "id": f"dataset-{clean_source_mode}-{int(time.time() * 1000)}",
            "name": dataset_name or "Dữ liệu Landsat TP.HCM",
            "sourceMode": clean_source_mode,
            "sourceLabel": source_label,
            "satellite": satellite or "Landsat 8/9 Collection 2 Level 2",
            "spatialResolution": "30m (Tổng hợp theo ranh giới hành chính TP.HCM)",
            "startPeriod": periods[0] if periods else "—",
            "endPeriod": periods[-1] if periods else "—",
            "recordCount": len(computed),
            "districtCount": len({r["districtId"] for r in computed}),
            "indicesAvailable": ["lst", "ndvi", "tvdi", "vci", "tci", "vhi"],
            "indexMethods": index_methods,
            "status": "active",
            "updatedAt": datetime.now(timezone.utc).isoformat(),
            "notes": notes,
        }

        self.state = {"metadata": metadata, "records": computed}
        self._persist_dataset(self.state)
        if save_csv_copy and computed:
            self._write_dataset_csv(
                computed,
                metadata["sourceMode"],
                source_csv_name or "hcmc_active_dataset.csv",
            )
        return self.state

    def get_forecasts(self) -> list[dict]:
        return self.forecasts

    def save_forecast(self, run: dict) -> dict:
        run_copy = dict(run)
        if not run_copy.get("id"):
            run_copy["id"] = f"run-{run_copy.get('targetIndex', 'lst')}-{int(time.time() * 1000)}"
        if not run_copy.get("savedAt"):
            run_copy["savedAt"] = datetime.now(timezone.utc).isoformat()
        if not str(run_copy.get("label") or "").strip():
            idx_code = str(run_copy.get("targetIndex", "lst")).upper()
            run_copy["label"] = f"Dự báo {idx_code} ({run_copy.get('splitPeriod', '')})".strip()
        else:
            run_copy["label"] = str(run_copy["label"]).strip()[:120]

        self.forecasts = (
            [run_copy]
            + [f for f in self.forecasts if f.get("id") != run_copy["id"]]
        )[:50]
        self._persist_forecasts()
        self._write_forecast_csv_files(run_copy)
        return run_copy

    def delete_forecast(self, run_id: str) -> bool:
        before = len(self.forecasts)
        self.forecasts = [f for f in self.forecasts if f.get("id") != run_id]
        if len(self.forecasts) != before:
            self._persist_forecasts()
            safe_id = re.sub(r"[^a-zA-Z0-9_-]", "_", str(run_id))[:80]
            for suffix in ("_chuoi_du_bao.csv", "_don_vi.csv"):
                p = PREDICTIONS_DIR / f"{safe_id}{suffix}"
                if p.exists():
                    p.unlink()
            return True
        return False


store = EnvironmentalStore()
