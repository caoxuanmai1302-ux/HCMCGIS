import gzip
import json
import math
import mimetypes
import os
import re
import urllib.parse
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from backend.boundary_helper import (
    BOUNDARY_PATH,
    build_spatial_features_from_boundary,
    extract_boundary_units,
    get_boundary_signature,
    read_custom_boundary,
)
from backend.gee_cache import VALID_INDICES, gee_cache
from backend.indices import (
    classify_index_value,
    fit_linear_regression,
    fit_tvdi_edges,
)
from backend.store import CSV_DIR, PREDICTIONS_DIR, _safe_csv_filename, store

PORT = int(os.environ.get("PORT", "3000"))
DIST_DIR = Path(os.getcwd()) / "dist"
GEOTIFF_DIR = Path(os.getcwd()) / "data" / "geotiff"
GEOTIFF_DIR.mkdir(parents=True, exist_ok=True)


def _safe_geotiff_name(raw_name: str) -> str:
    base = Path(str(raw_name or "")).name.strip()
    clean = re.sub(r"[^a-zA-Z0-9._-]", "_", base)
    if not clean or not re.search(r"\.(tif|tiff)$", clean, re.IGNORECASE):
        return ""
    return clean[:160]


def _list_geotiff_files() -> list[dict]:
    GEOTIFF_DIR.mkdir(parents=True, exist_ok=True)
    items = []
    for p in sorted(GEOTIFF_DIR.iterdir(), key=lambda x: x.name.lower()):
        if p.is_file() and p.suffix.lower() in (".tif", ".tiff"):
            st = p.stat()
            items.append(
                {
                    "fileName": p.name,
                    "sizeBytes": st.st_size,
                    "updatedAt": datetime.fromtimestamp(st.st_mtime, tz=timezone.utc).isoformat(),
                }
            )
    return items


def _is_finite(v) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(float(v))


def _avg(nums: list) -> float | None:
    vals = [float(x) for x in nums if _is_finite(x)]
    return (sum(vals) / len(vals)) if vals else None


def _min_opt(nums: list) -> float | None:
    vals = [float(x) for x in nums if _is_finite(x)]
    return min(vals) if vals else None


def _max_opt(nums: list) -> float | None:
    vals = [float(x) for x in nums if _is_finite(x)]
    return max(vals) if vals else None


def _round_opt(val: float | None, ndigits: int) -> float | None:
    return round(float(val), ndigits) if _is_finite(val) else None


def _escape_csv_cell(value) -> str:
    s = "" if value is None else str(value)
    if any(ch in s for ch in (',', '"', '\n', '\r')):
        return '"' + s.replace('"', '""') + '"'
    return s


def _sanitize_json_value(obj):
    if isinstance(obj, float):
        return obj if math.isfinite(obj) else None
    if isinstance(obj, list):
        return [_sanitize_json_value(v) for v in obj]
    if isinstance(obj, dict):
        return {k: _sanitize_json_value(v) for k, v in obj.items()}
    return obj


def _build_forecast_geojson(
    meta: dict,
    records: list[dict],
    periods: list[str],
    active_index: str,
    target_key: str,
    model_name: str,
    district_forecasts: list[dict],
    forecast_id: str | None = None,
    forecast_label: str | None = None,
    include_geometry: bool = True,
) -> dict:
    latest_period = periods[-1] if periods else "2026"
    latest_records = [r for r in records if r["period"] == latest_period]
    forecast_map = {df["districtId"]: df for df in district_forecasts if df.get("districtId")}
    forecast_by_name = {
        str(df["districtName"]).strip().lower(): df
        for df in district_forecasts
        if df.get("districtName")
    }

    try:
        next_year = int(latest_period.split("-")[0]) + 1
    except ValueError:
        next_year = 2027
    is_annual = "-Q" not in latest_period
    forecast_period = (
        f"{next_year} (Dự báo {model_name})"
        if is_annual
        else f"{next_year}-Q1 (Dự báo {model_name})"
    )

    custom_boundary = read_custom_boundary()
    features = (
        build_spatial_features_from_boundary(
            boundary=custom_boundary,
            period_records=latest_records,
            active_index=active_index,
            period=forecast_period,
            is_forecast=True,
            forecast_model=model_name,
            forecast_target_key=target_key,
            forecast_by_id=forecast_map,
            forecast_by_name=forecast_by_name,
            include_geometry=include_geometry,
        )
        if custom_boundary
        else []
    )

    return {
        "type": "FeatureCollection",
        "metadata": {
            "sourceMode": "forecast",
            "inputSourceMode": meta["sourceMode"],
            "sourceLabel": f"DỮ LIỆU DỰ BÁO ({model_name}) · {meta['sourceLabel']}",
            "period": forecast_period,
            "mode": "forecast",
            "modelName": model_name,
            "forecastId": forecast_id,
            "forecastLabel": forecast_label,
        },
        "features": features,
    }


class WebGisRequestHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format, *args):
        # Keep stdout clean
        pass

    def _should_gzip(self, body_len: int, content_type: str) -> bool:
        if body_len <= 1024:
            return False
        accept_enc = (self.headers.get("Accept-Encoding") or "").lower()
        if "gzip" not in accept_enc:
            return False
        ctype = content_type.split(";")[0].strip().lower()
        return ctype in (
            "application/json",
            "application/geo+json",
            "application/javascript",
            "text/javascript",
            "text/css",
            "text/html",
            "text/plain",
            "text/csv",
        )

    def _send_json(
        self,
        payload,
        status: int = 200,
        extra_headers: dict[str, str] | None = None,
    ):
        try:
            body = json.dumps(payload, ensure_ascii=False, allow_nan=False).encode("utf-8")
        except ValueError:
            clean = _sanitize_json_value(payload)
            body = json.dumps(clean, ensure_ascii=False, allow_nan=False).encode("utf-8")
        self._send_bytes(
            body,
            "application/json; charset=utf-8",
            status=status,
            extra_headers=extra_headers if extra_headers is not None else {"Cache-Control": "no-store"},
        )

    def _send_bytes(
        self,
        body: bytes,
        content_type: str,
        status: int = 200,
        extra_headers: dict[str, str] | None = None,
    ):
        use_gzip = self._should_gzip(len(body), content_type)
        payload = gzip.compress(body, compresslevel=5) if use_gzip else body
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(payload)))
        if use_gzip:
            self.send_header("Content-Encoding", "gzip")
            self.send_header("Vary", "Accept-Encoding")
        if extra_headers:
            for k, v in extra_headers.items():
                self.send_header(k, v)
        self.end_headers()
        try:
            self.wfile.write(payload)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _read_json_body(self) -> dict:
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0:
            return {}
        if length > 150 * 1024 * 1024:
            raise ValueError("Payload exceeds 150MB limit")
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def _get_query_params(self) -> dict[str, str]:
        parsed = urllib.parse.urlparse(self.path)
        qs = urllib.parse.parse_qs(parsed.query)
        return {k: v[0] for k, v in qs.items() if v}

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        query = self._get_query_params()

        if path == "/api/health":
            return self._send_json(
                {
                    "ok": True,
                    "service": "hcmc-env-webgis-python",
                    "timestamp": datetime.now(timezone.utc).isoformat(),
                }
            )

        if path == "/api/overview":
            meta = store.get_metadata()
            records = store.get_records()
            periods = store.get_available_periods()
            custom_boundary = read_custom_boundary()
            study_unit_count = (
                custom_boundary["featureCount"] if custom_boundary else meta["districtCount"]
            )

            if not records:
                return self._send_json(
                    {
                        "systemName": "Hệ thống Giám sát & Dự báo Nhiệt độ bề mặt, Thảm thực vật và Khô hạn TP.HCM",
                        "studyArea": f"TP. Hồ Chí Minh ({study_unit_count} đơn vị hành chính)",
                        "timeframe": "—",
                        "sourceMode": meta["sourceMode"],
                        "sourceLabel": meta["sourceLabel"],
                        "updatedAt": meta["updatedAt"],
                        "latestPeriod": "—",
                        "recordCount": 0,
                        "averages": {
                            "lst": None,
                            "ndvi": None,
                            "tvdi": None,
                            "vci": None,
                            "tci": None,
                            "vhi": None,
                        },
                        "vegetationStatus": "Chưa có dữ liệu",
                        "droughtStatus": "Chưa có dữ liệu",
                        "deltasVsPreviousYear": {
                            "lst": 0,
                            "ndvi": 0,
                            "tvdi": 0,
                        },
                        "timeSeries": [],
                    }
                )

            latest_period = periods[-1]
            latest_records = [r for r in records if r["period"] == latest_period]

            latest_year = latest_records[0]["year"] if latest_records else 2026
            latest_quarter = latest_records[0]["quarter"] if latest_records else 0
            prev_period = (
                f"{latest_year - 1}"
                if latest_quarter == 0
                else f"{latest_year - 1}-Q{latest_quarter}"
            )
            prev_records = [r for r in records if r["period"] == prev_period]

            mean_lst = _round_opt(_avg([r.get("lst") for r in latest_records]), 2)
            mean_ndvi = _round_opt(_avg([r.get("ndvi") for r in latest_records]), 3)
            mean_tvdi = _round_opt(_avg([r.get("tvdi") for r in latest_records]), 3)
            mean_vci = _round_opt(_avg([r.get("vci") for r in latest_records]), 1)
            mean_tci = _round_opt(_avg([r.get("tci") for r in latest_records]), 1)
            mean_vhi = _round_opt(_avg([r.get("vhi") for r in latest_records]), 1)

            prev_lst = _avg([r.get("lst") for r in prev_records]) if prev_records else mean_lst
            prev_ndvi = _avg([r.get("ndvi") for r in prev_records]) if prev_records else mean_ndvi
            prev_tvdi = _avg([r.get("tvdi") for r in prev_records]) if prev_records else mean_tvdi

            time_series = []
            for p in periods:
                sl = [r for r in records if r["period"] == p]
                time_series.append(
                    {
                        "period": p,
                        "year": sl[0]["year"] if sl else 0,
                        "quarter": sl[0]["quarter"] if sl else 1,
                        "lst": _round_opt(_avg([r.get("lst") for r in sl]), 2),
                        "ndvi": _round_opt(_avg([r.get("ndvi") for r in sl]), 4),
                        "tvdi": _round_opt(_avg([r.get("tvdi") for r in sl]), 4),
                        "vci": _round_opt(_avg([r.get("vci") for r in sl]), 2),
                        "tci": _round_opt(_avg([r.get("tci") for r in sl]), 2),
                        "vhi": _round_opt(_avg([r.get("vhi") for r in sl]), 2),
                    }
                )

            return self._send_json(
                {
                    "systemName": "Hệ thống Giám sát & Dự báo Nhiệt độ bề mặt, Thảm thực vật và Khô hạn TP.HCM",
                    "studyArea": f"TP. Hồ Chí Minh ({study_unit_count} đơn vị hành chính)",
                    "timeframe": f"{meta['startPeriod']} – {meta['endPeriod']}",
                    "sourceMode": meta["sourceMode"],
                    "sourceLabel": meta["sourceLabel"],
                    "indexMethods": meta.get("indexMethods"),
                    "updatedAt": meta["updatedAt"],
                    "latestPeriod": latest_period,
                    "recordCount": len(records),
                    "averages": {
                        "lst": mean_lst,
                        "ndvi": mean_ndvi,
                        "tvdi": mean_tvdi,
                        "vci": mean_vci,
                        "tci": mean_tci,
                        "vhi": mean_vhi,
                    },
                    "vegetationStatus": (
                        classify_index_value("ndvi", mean_ndvi)
                        if mean_ndvi is not None
                        else "Chưa có dữ liệu"
                    ),
                    "droughtStatus": (
                        classify_index_value("tvdi", mean_tvdi)
                        if mean_tvdi is not None
                        else "Chưa có dữ liệu"
                    ),
                    "deltasVsPreviousYear": {
                        "lst": (
                            round(mean_lst - prev_lst, 2)
                            if (mean_lst is not None and prev_lst is not None)
                            else None
                        ),
                        "ndvi": (
                            round(mean_ndvi - prev_ndvi, 3)
                            if (mean_ndvi is not None and prev_ndvi is not None)
                            else None
                        ),
                        "tvdi": (
                            round(mean_tvdi - prev_tvdi, 3)
                            if (mean_tvdi is not None and prev_tvdi is not None)
                            else None
                        ),
                    },
                    "timeSeries": time_series,
                }
            )

        if path == "/api/observations":
            try:
                start_year = int(query.get("startYear", "2017"))
            except ValueError:
                start_year = 2017
            try:
                end_year = int(query.get("endYear", "2026"))
            except ValueError:
                end_year = 2026
            district_id = query.get("districtId", "all")

            all_records = store.get_records()
            unit_map: dict[str, dict] = {}
            for r in all_records:
                did = r["districtId"]
                if did not in unit_map:
                    unit_map[did] = {
                        "id": did,
                        "name": r["districtName"],
                        "type": r["districtType"],
                        "areaKm2": 0,
                    }

            if not unit_map:
                custom_boundary = read_custom_boundary()
                if custom_boundary:
                    for u in extract_boundary_units(custom_boundary):
                        unit_map[u["id"]] = {
                            "id": u["id"],
                            "name": u["name"],
                            "type": u["type"],
                            "areaKm2": 0,
                        }

            districts = sorted(unit_map.values(), key=lambda u: u["name"])
            filtered = [
                r
                for r in all_records
                if start_year <= r["year"] <= end_year
                and (district_id == "all" or r["districtId"] == district_id)
            ]
            return self._send_json(
                {
                    "metadata": store.get_metadata(),
                    "periods": store.get_available_periods(),
                    "districts": districts,
                    "records": filtered,
                }
            )

        if path == "/api/spatial":
            meta = store.get_metadata()
            records = store.get_records()
            periods = store.get_available_periods()
            idx_param = query.get("index", "lst").lower()
            active_index = idx_param if idx_param in VALID_INDICES else "lst"
            compact = query.get("compact", "").lower() in ("1", "true")

            mode_param = query.get("mode", "current")
            mode = mode_param if mode_param in ("historical", "current", "forecast") else "current"
            req_period = query.get("period", "")
            requested_period = (
                req_period if req_period in periods else (periods[-1] if periods else "2026-Q4")
            )
            model_name = "GRU" if query.get("model") == "GRU" else "LSTM"

            if mode == "forecast":
                forecasts = store.get_forecasts()
                target_key = active_index if active_index in ("lst", "ndvi", "tvdi") else "lst"
                req_forecast_id = query.get("forecastId", "")
                matching_run = None
                if req_forecast_id:
                    matching_run = next(
                        (
                            f
                            for f in forecasts
                            if f.get("id") == req_forecast_id and f.get("targetIndex") == target_key
                        ),
                        None,
                    )
                if matching_run is None:
                    matching_run = next(
                        (f for f in forecasts if f.get("targetIndex") == target_key), None
                    )
                if matching_run is None:
                    return self._send_json(
                        {
                            "error": "FORECAST_NOT_READY",
                            "message": (
                                f"Chưa có mô hình {model_name} được lưu cho chỉ số "
                                f"{target_key.upper()}. Vui lòng vào trang Dự báo để huấn luyện và lưu kết quả."
                            ),
                        },
                        status=404,
                    )

                return self._send_json(
                    _build_forecast_geojson(
                        meta=meta,
                        records=records,
                        periods=periods,
                        active_index=active_index,
                        target_key=target_key,
                        model_name=model_name,
                        district_forecasts=matching_run.get("districtForecasts", []),
                        forecast_id=matching_run.get("id"),
                        forecast_label=matching_run.get("label"),
                        include_geometry=not compact,
                    )
                )

            active_period = (
                (periods[-1] if periods else requested_period)
                if mode == "current"
                else requested_period
            )
            period_records = [r for r in records if r["period"] == active_period]
            custom_boundary = read_custom_boundary()
            features = (
                build_spatial_features_from_boundary(
                    boundary=custom_boundary,
                    period_records=period_records,
                    active_index=active_index,
                    period=active_period,
                    is_forecast=False,
                    include_geometry=not compact,
                )
                if custom_boundary
                else []
            )

            return self._send_json(
                {
                    "type": "FeatureCollection",
                    "metadata": {
                        "sourceMode": meta["sourceMode"],
                        "sourceLabel": meta["sourceLabel"],
                        "period": active_period,
                        "mode": mode,
                    },
                    "features": features,
                }
            )

        if path == "/api/analytics/correlation":
            try:
                start_year = int(query.get("startYear", "2017"))
            except ValueError:
                start_year = 2017
            try:
                end_year = int(query.get("endYear", "2026"))
            except ValueError:
                end_year = 2026
            district_id = query.get("districtId", "all")

            filtered = [
                r
                for r in store.get_records()
                if start_year <= r["year"] <= end_year
                and (district_id == "all" or r["districtId"] == district_id)
            ]
            valid_pairs = [
                r
                for r in filtered
                if _is_finite(r.get("ndvi")) and _is_finite(r.get("lst"))
            ]
            reg = (
                fit_linear_regression(
                    [float(r["ndvi"]) for r in valid_pairs],
                    [float(r["lst"]) for r in valid_pairs],
                )
                if len(valid_pairs) >= 2
                else None
            )
            edges = fit_tvdi_edges(
                [{"ndvi": float(r["ndvi"]), "lst": float(r["lst"])} for r in valid_pairs],
                basis="zonal_unit_means",
            )
            years = sorted({r["year"] for r in filtered})
            yearly_stats = []
            for y in years:
                sl = [r for r in filtered if r["year"] == y]
                lsts = [r.get("lst") for r in sl]
                ndvis = [r.get("ndvi") for r in sl]
                tvdis = [r.get("tvdi") for r in sl]
                yearly_stats.append(
                    {
                        "year": y,
                        "lstMin": _round_opt(_min_opt(lsts), 2),
                        "lstMean": _round_opt(_avg(lsts), 2),
                        "lstMax": _round_opt(_max_opt(lsts), 2),
                        "ndviMin": _round_opt(_min_opt(ndvis), 3),
                        "ndviMean": _round_opt(_avg(ndvis), 3),
                        "ndviMax": _round_opt(_max_opt(ndvis), 3),
                        "tvdiMin": _round_opt(_min_opt(tvdis), 3),
                        "tvdiMean": _round_opt(_avg(tvdis), 3),
                        "tvdiMax": _round_opt(_max_opt(tvdis), 3),
                        "vciMean": _round_opt(_avg([r.get("vci") for r in sl]), 1),
                        "tciMean": _round_opt(_avg([r.get("tci") for r in sl]), 1),
                        "vhiMean": _round_opt(_avg([r.get("vhi") for r in sl]), 1),
                    }
                )

            step = max(1, len(valid_pairs) // 260)
            scatter_points = [
                {
                    "districtName": r["districtName"],
                    "period": r["period"],
                    "ndvi": r["ndvi"],
                    "lst": r["lst"],
                    "tvdi": r.get("tvdi"),
                }
                for idx, r in enumerate(valid_pairs)
                if idx % step == 0
            ]

            return self._send_json(
                {
                    "indexCount": len(filtered),
                    "pearsonR": round(reg["pearsonR"], 4) if reg else None,
                    "rSquared": round(reg["rSquared"], 4) if reg else None,
                    "slope": round(reg["slope"], 4) if reg else None,
                    "intercept": round(reg["intercept"], 4) if reg else None,
                    "edgeAvailable": edges["available"],
                    "edgeBasis": edges["edgeBasis"],
                    "edgeReason": edges.get("reason"),
                    "dryEdge": edges["dryEdge"],
                    "wetEdge": edges["wetEdge"],
                    "indexMethods": store.get_metadata().get("indexMethods"),
                    "scatterPoints": scatter_points,
                    "yearlyStats": yearly_stats,
                }
            )

        if path == "/api/datasets":
            return self._send_json(
                {
                    "activeDataset": store.get_metadata(),
                    "samplePreview": store.get_records()[:15],
                    "periods": store.get_available_periods(),
                    "forecasts": store.get_forecasts(),
                }
            )

        if path == "/api/map-layer":
            try:
                year = int(query.get("year", "2026"))
            except ValueError:
                year = 2026
            idx_raw = query.get("index", "lst").lower()
            index = idx_raw if idx_raw in VALID_INDICES else "lst"
            compact = query.get("compact", "").lower() in ("1", "true")
            if year < 2013 or year > 2035:
                return self._send_json(
                    {"error": "INVALID_YEAR", "message": "Năm không hợp lệ."}, status=400
                )
            try:
                result = gee_cache.get_or_fetch_layer(year, index, include_geometry=not compact)
                return self._send_json(result)
            except Exception as exc:
                return self._send_json(
                    {"error": "CACHE_LAYER_ERROR", "message": str(exc)}, status=500
                )

        if path == "/api/cache/status":
            return self._send_json(gee_cache.get_status())

        if path == "/api/datasets/export":
            fmt = "geojson" if query.get("format") == "geojson" else "csv"
            meta = store.get_metadata()
            records = store.get_records()
            if fmt == "geojson":
                periods = store.get_available_periods()
                latest_period = periods[-1] if periods else "2026"
                period_records = [r for r in records if r["period"] == latest_period]
                custom_boundary = read_custom_boundary()
                features = (
                    build_spatial_features_from_boundary(
                        boundary=custom_boundary,
                        period_records=period_records,
                        active_index="lst",
                        period=latest_period,
                        is_forecast=False,
                    )
                    if custom_boundary
                    else []
                )
                geojson = {
                    "type": "FeatureCollection",
                    "metadata": {
                        "dataset": meta["name"],
                        "sourceMode": meta["sourceMode"],
                        "period": latest_period,
                    },
                    "features": features,
                }
                body = json.dumps(geojson, ensure_ascii=False, indent=2).encode("utf-8")
                return self._send_bytes(
                    body,
                    "application/geo+json; charset=utf-8",
                    extra_headers={
                        "Content-Disposition": f'attachment; filename="hcmc_environmental_{latest_period}.geojson"'
                    },
                )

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
                            _escape_csv_cell(meta["sourceMode"]),
                        ]
                    )
                )
            csv_bytes = ("\ufeff" + "\n".join(lines)).encode("utf-8")
            return self._send_bytes(
                csv_bytes,
                "text/csv; charset=utf-8",
                extra_headers={
                    "Content-Disposition": 'attachment; filename="hcmc_gee_indices_2017_2026.csv"'
                },
            )

        if path == "/api/forecasts":
            runs = store.get_forecasts()
            return self._send_json({"ready": len(runs) > 0, "runs": runs})

        if path == "/api/boundary":
            sig = get_boundary_signature()
            if sig:
                inm = (self.headers.get("If-None-Match") or "").strip()
                inm_clean = inm.removeprefix("W/").replace("-gzip", "")
                if inm == sig or inm_clean == sig:
                    self.send_response(304)
                    self.send_header("ETag", sig)
                    self.send_header("Cache-Control", "no-cache")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                return self._send_json(
                    {"boundary": read_custom_boundary()},
                    extra_headers={"Cache-Control": "no-cache", "ETag": sig},
                )
            return self._send_json({"boundary": read_custom_boundary()})

        if path == "/api/app-config":
            return self._send_json(store.get_app_config())

        if path == "/api/csv-files":
            return self._send_json(
                {
                    "directory": "data/csv",
                    "files": store.list_csv_files(),
                }
            )

        if path.startswith("/api/csv-files/"):
            raw_name = urllib.parse.unquote(path[len("/api/csv-files/"):])
            safe_name = _safe_csv_filename(raw_name)
            if not safe_name:
                return self._send_json({"error": "INVALID_FILENAME"}, status=400)
            target = (CSV_DIR / safe_name).resolve()
            if not str(target).startswith(str(CSV_DIR.resolve())) or not target.is_file():
                return self._send_json({"error": "NOT_FOUND"}, status=404)
            return self._send_bytes(
                target.read_bytes(),
                "text/csv; charset=utf-8",
                extra_headers={
                    "Content-Disposition": f'attachment; filename="{safe_name}"',
                    "Cache-Control": "no-store",
                },
            )

        if path == "/api/predictions-files":
            return self._send_json(
                {
                    "directory": "data/predictions",
                    "files": store.list_prediction_files(),
                }
            )

        if path.startswith("/api/predictions-files/"):
            raw_name = urllib.parse.unquote(path[len("/api/predictions-files/"):])
            safe_base = Path(str(raw_name or "")).name.strip()
            safe_name = re.sub(r"[^a-zA-Z0-9._-]", "_", safe_base)[:160]
            if not safe_name or not re.search(r"\.(csv|json)$", safe_name, re.IGNORECASE):
                return self._send_json({"error": "INVALID_FILENAME"}, status=400)
            target = (PREDICTIONS_DIR / safe_name).resolve()
            if not str(target).startswith(str(PREDICTIONS_DIR.resolve())) or not target.is_file():
                return self._send_json({"error": "NOT_FOUND"}, status=404)
            ctype = (
                "application/json; charset=utf-8"
                if safe_name.lower().endswith(".json")
                else "text/csv; charset=utf-8"
            )
            return self._send_bytes(
                target.read_bytes(),
                ctype,
                extra_headers={
                    "Content-Disposition": f'attachment; filename="{safe_name}"',
                    "Cache-Control": "no-store",
                },
            )

        if path == "/api/geotiff-files":
            return self._send_json(
                {
                    "directory": "data/geotiff",
                    "files": _list_geotiff_files(),
                }
            )

        if path.startswith("/api/geotiff-files/"):
            raw_name = urllib.parse.unquote(path[len("/api/geotiff-files/"):])
            safe_name = _safe_geotiff_name(raw_name)
            if not safe_name:
                return self._send_json({"error": "INVALID_FILENAME"}, status=400)
            target = (GEOTIFF_DIR / safe_name).resolve()
            if not str(target).startswith(str(GEOTIFF_DIR.resolve())) or not target.is_file():
                return self._send_json({"error": "NOT_FOUND"}, status=404)
            file_size = target.stat().st_size
            self.send_response(200)
            self.send_header("Content-Type", "image/tiff")
            self.send_header("Content-Length", str(file_size))
            self.send_header("Content-Disposition", f'inline; filename="{safe_name}"')
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            try:
                with target.open("rb") as fh:
                    while True:
                        chunk = fh.read(1024 * 1024)
                        if not chunk:
                            break
                        self.wfile.write(chunk)
            except (BrokenPipeError, ConnectionResetError):
                pass
            return

        # Serve static frontend from dist/
        if path.startswith("/api/"):
            return self._send_json({"error": "NOT_FOUND"}, status=404)

        rel_path = path.lstrip("/") or "index.html"
        target_file = (DIST_DIR / rel_path).resolve()
        if (
            target_file.exists()
            and target_file.is_file()
            and str(target_file).startswith(str(DIST_DIR.resolve()))
        ):
            ctype, _ = mimetypes.guess_type(str(target_file))
            if not ctype:
                ctype = "application/octet-stream"
            if rel_path.startswith("assets/"):
                extra_hdrs = {"Cache-Control": "public, max-age=31536000, immutable"}
            elif rel_path == "index.html":
                extra_hdrs = {
                    "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
                    "Pragma": "no-cache",
                    "Expires": "0",
                }
            else:
                extra_hdrs = {"Cache-Control": "public, max-age=3600"}
            return self._send_bytes(
                target_file.read_bytes(),
                ctype,
                extra_headers=extra_hdrs,
            )

        index_file = DIST_DIR / "index.html"
        if index_file.exists():
            return self._send_bytes(
                index_file.read_bytes(),
                "text/html; charset=utf-8",
                extra_headers={
                    "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
                    "Pragma": "no-cache",
                    "Expires": "0",
                },
            )

        return self._send_bytes(
            b"Frontend bundle not built. Run: npm run build",
            "text/plain; charset=utf-8",
            status=503,
        )

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        query = self._get_query_params()

        if path != "/api/spatial/forecast-preview" and store.get_app_config().get("hideDataManagement"):
            return self._send_json(
                {
                    "error": "READ_ONLY_MODE",
                    "message": "Hệ thống đang ở chế độ chỉ xem. Các thao tác ghi dữ liệu đã bị khóa trên máy chủ.",
                },
                status=403,
            )

        if path == "/api/geotiff-files":
            safe_name = _safe_geotiff_name(query.get("name", ""))
            if not safe_name:
                return self._send_json(
                    {
                        "error": "INVALID_FILENAME",
                        "message": "Tên file ảnh phải có đuôi .tif hoặc .tiff.",
                    },
                    status=400,
                )
            try:
                length = int(self.headers.get("Content-Length", "0"))
            except ValueError:
                length = 0
            if length <= 0 or length > 200 * 1024 * 1024:
                return self._send_json(
                    {
                        "error": "INVALID_FILE_SIZE",
                        "message": "Kích thước file .tif không hợp lệ (tối đa 200MB).",
                    },
                    status=400,
                )
            raw_bytes = self.rfile.read(length)
            GEOTIFF_DIR.mkdir(parents=True, exist_ok=True)
            target = (GEOTIFF_DIR / safe_name).resolve()
            if not str(target).startswith(str(GEOTIFF_DIR.resolve())):
                return self._send_json({"error": "INVALID_PATH"}, status=400)
            target.write_bytes(raw_bytes)
            files = _list_geotiff_files()
            saved = next((f for f in files if f["fileName"] == safe_name), None)
            return self._send_json({"saved": saved, "files": files})

        if path == "/api/csv-files":
            safe_name = _safe_csv_filename(query.get("name", ""))
            if not safe_name:
                return self._send_json(
                    {
                        "error": "INVALID_FILENAME",
                        "message": "Tên file dữ liệu phải có đuôi .csv.",
                    },
                    status=400,
                )
            try:
                length = int(self.headers.get("Content-Length", "0"))
            except ValueError:
                length = 0
            if length <= 0 or length > 50 * 1024 * 1024:
                return self._send_json(
                    {
                        "error": "INVALID_FILE_SIZE",
                        "message": "Kích thước file .csv không hợp lệ (tối đa 50MB).",
                    },
                    status=400,
                )
            raw_bytes = self.rfile.read(length)
            CSV_DIR.mkdir(parents=True, exist_ok=True)
            target = (CSV_DIR / safe_name).resolve()
            if not str(target).startswith(str(CSV_DIR.resolve())):
                return self._send_json({"error": "INVALID_PATH"}, status=400)
            target.write_bytes(raw_bytes)
            files = store.list_csv_files()
            saved = next((f for f in files if f["fileName"] == safe_name), None)
            return self._send_json({"saved": saved, "files": files})

        try:
            body = self._read_json_body()
        except Exception as exc:
            return self._send_json({"error": "INVALID_JSON", "message": str(exc)}, status=400)

        if path == "/api/datasets/upload":
            rows = body.get("rows")
            if not isinstance(rows, list) or len(rows) == 0:
                return self._send_json(
                    {
                        "error": "INVALID_PAYLOAD",
                        "message": "Danh sách bản ghi dữ liệu GEE không hợp lệ hoặc bị rỗng.",
                    },
                    status=400,
                )
            if len(rows) > 50000:
                return self._send_json(
                    {
                        "error": "PAYLOAD_TOO_LARGE",
                        "message": "Số lượng bản ghi vượt quá giới hạn 50.000 dòng cho một lần tải lên.",
                    },
                    status=400,
                )

            sanitized_rows: list[dict] = []
            for idx, item in enumerate(rows):
                if not isinstance(item, dict):
                    return self._send_json({"error": "VALIDATION_ERROR"}, status=400)
                district_name = str(item.get("districtName") or "").strip()
                try:
                    year = int(item.get("year"))
                    quarter = int(item.get("quarter", 0))
                    lst = float(item.get("lst"))
                    ndvi = float(item.get("ndvi"))
                except (TypeError, ValueError):
                    return self._send_json(
                        {
                            "error": "VALIDATION_ERROR",
                            "message": f"Dòng dữ liệu thứ {idx + 1} không hợp lệ.",
                        },
                        status=400,
                    )

                if (
                    not district_name
                    or year < 2013
                    or year > 2035
                    or quarter < 0
                    or quarter > 4
                    or not math.isfinite(lst)
                    or not math.isfinite(ndvi)
                    or ndvi < -1
                    or ndvi > 1
                    or lst < -10
                    or lst > 70
                ):
                    return self._send_json(
                        {
                            "error": "VALIDATION_ERROR",
                            "message": f"Dòng dữ liệu thứ {idx + 1} vượt ngưỡng hợp lệ.",
                        },
                        status=400,
                    )

                def opt_num(key: str):
                    v = item.get(key)
                    if v is None or v == "":
                        return None
                    try:
                        f = float(v)
                        return f if math.isfinite(f) else None
                    except (TypeError, ValueError):
                        return None

                month_raw = item.get("month")
                month_val = None
                if month_raw is not None and month_raw != "":
                    try:
                        m_int = int(month_raw)
                        if 1 <= m_int <= 12:
                            month_val = m_int
                    except (TypeError, ValueError):
                        month_val = None
                period_raw = str(item.get("period") or "").strip()[:24]

                sanitized_rows.append(
                    {
                        "districtName": district_name,
                        "year": year,
                        "quarter": quarter,
                        "month": month_val,
                        "period": period_raw or None,
                        "lst": lst,
                        "ndvi": ndvi,
                        "tvdi": opt_num("tvdi"),
                        "vci": opt_num("vci"),
                        "tci": opt_num("tci"),
                        "vhi": opt_num("vhi"),
                        "cloudCoverPct": opt_num("cloudCoverPct"),
                    }
                )

            recompute_tvdi = bool(body.get("recomputeStandardTvdi", False))
            tvdi_source = str(body.get("tvdiSource") or "").strip()[:40]
            source_csv_name = str(body.get("sourceFileName") or "").strip()[:120]
            updated = store.ingest_uploaded_records(
                str(body.get("datasetName") or "Dữ liệu tải lên TP.HCM")[:120],
                str(body.get("satellite") or "Landsat 8/9 Collection 2 Level 2")[:120],
                sanitized_rows,
                recompute_tvdi=recompute_tvdi,
                tvdi_source=tvdi_source,
                source_csv_name=source_csv_name,
                source_mode="uploaded",
            )
            return self._send_json(
                {
                    "message": f"Đã nhập thành công {len(updated['records'])} bản ghi và lưu cố định vào data/csv/.",
                    "metadata": updated["metadata"],
                }
            )

        if path == "/api/cache/ingest-tif":
            try:
                parsed_year = int(body.get("year"))
            except (TypeError, ValueError):
                parsed_year = -1
            idx_key = str(body.get("index") or "").lower()
            raster_grid = body.get("rasterGrid")
            district_values = body.get("districtValues") or {}

            if (
                parsed_year < 2013
                or parsed_year > 2035
                or idx_key not in VALID_INDICES
                or not isinstance(raster_grid, dict)
                or not isinstance(raster_grid.get("data"), list)
                or int(raster_grid.get("width", 0)) <= 0
                or int(raster_grid.get("height", 0)) <= 0
                or int(raster_grid.get("width", 0)) * int(raster_grid.get("height", 0)) > 250000
            ):
                return self._send_json(
                    {
                        "error": "INVALID_TIF_CACHE_PAYLOAD",
                        "message": "Dữ liệu raster .tif lưu vào Cache không hợp lệ.",
                    },
                    status=400,
                )

            clean_grid = {
                "fileName": str(raster_grid.get("fileName") or f"{idx_key}_{parsed_year}.tif")[:120],
                "year": parsed_year,
                "indexKey": idx_key,
                "width": int(raster_grid["width"]),
                "height": int(raster_grid["height"]),
                "epsg": int(raster_grid.get("epsg") or 4326),
                "wgs84Bounds": raster_grid.get("wgs84Bounds"),
                "nativeBbox": raster_grid.get("nativeBbox"),
                "minVal": float(raster_grid.get("minVal") or 0),
                "maxVal": float(raster_grid.get("maxVal") or 0),
                "meanVal": float(raster_grid.get("meanVal") or 0),
                "data": [
                    None if v is None else float(v)
                    for v in raster_grid["data"]
                ],
            }
            clean_districts: dict[str, float] = {}
            if isinstance(district_values, dict):
                for k, v in district_values.items():
                    try:
                        f = float(v)
                        if math.isfinite(f):
                            clean_districts[k] = f
                    except (TypeError, ValueError):
                        pass

            entry = gee_cache.ingest_uploaded_tif_to_cache(
                parsed_year, idx_key, clean_grid, clean_districts
            )
            return self._send_json({"cached": entry})

        if path == "/api/spatial/forecast-preview":
            target_key = str(body.get("targetIndex") or "lst").lower()
            if target_key not in ("lst", "ndvi", "tvdi"):
                return self._send_json({"error": "INVALID_INDEX"}, status=400)
            model_name = "GRU" if body.get("model") == "GRU" else "LSTM"
            district_forecasts = body.get("districtForecasts")
            if not isinstance(district_forecasts, list):
                return self._send_json({"error": "INVALID_FORECAST_LIST"}, status=400)
            compact = query.get("compact", "").lower() in ("1", "true") or bool(body.get("compact"))
            return self._send_json(
                _build_forecast_geojson(
                    meta=store.get_metadata(),
                    records=store.get_records(),
                    periods=store.get_available_periods(),
                    active_index=target_key,
                    target_key=target_key,
                    model_name=model_name,
                    district_forecasts=district_forecasts,
                    forecast_id=body.get("id"),
                    forecast_label=body.get("label"),
                    include_geometry=not compact,
                )
            )

        if path == "/api/forecasts":
            if (
                not body
                or body.get("targetIndex") not in ("lst", "ndvi", "tvdi")
                or not body.get("lstmMetrics")
                or not body.get("gruMetrics")
                or not isinstance(body.get("series"), list)
            ):
                return self._send_json(
                    {
                        "error": "INVALID_FORECAST_PAYLOAD",
                        "message": "Kết quả mô hình LSTM/GRU không đầy đủ hoặc không hợp lệ.",
                    },
                    status=400,
                )
            saved = store.save_forecast(body)
            return self._send_json({"saved": saved, "runs": store.get_forecasts()})

        if path == "/api/boundary":
            gj = body.get("geojson") if isinstance(body, dict) else None
            if (
                not body
                or not body.get("fileName")
                or not isinstance(gj, dict)
                or gj.get("type") != "FeatureCollection"
                or not isinstance(gj.get("features"), list)
                or len(gj["features"]) == 0
            ):
                return self._send_json(
                    {
                        "error": "INVALID_BOUNDARY_PAYLOAD",
                        "message": "Dữ liệu ranh giới Shapefile/GeoJSON không hợp lệ.",
                    },
                    status=400,
                )
            BOUNDARY_PATH.parent.mkdir(parents=True, exist_ok=True)
            BOUNDARY_PATH.write_text(
                json.dumps(body, ensure_ascii=False), encoding="utf-8"
            )
            return self._send_json({"saved": body})

        if path == "/api/csv-files/activate":
            file_name = str(body.get("fileName") or "").strip()
            recompute_tvdi = bool(body.get("recomputeStandardTvdi", False))
            try:
                updated = store.activate_csv_file(file_name, recompute_tvdi=recompute_tvdi)
                return self._send_json(
                    {
                        "message": f"Đã kích hoạt {len(updated['records'])} bản ghi từ data/csv/{file_name}.",
                        "metadata": updated["metadata"],
                    }
                )
            except FileNotFoundError as exc:
                return self._send_json({"error": "NOT_FOUND", "message": str(exc)}, status=404)
            except ValueError as exc:
                return self._send_json({"error": "INVALID_CSV", "message": str(exc)}, status=400)

        if path == "/api/app-config":
            saved = store.save_app_config(body if isinstance(body, dict) else {})
            return self._send_json(saved)

        return self._send_json({"error": "NOT_FOUND"}, status=404)

    def do_DELETE(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        query = self._get_query_params()

        if store.get_app_config().get("hideDataManagement"):
            return self._send_json(
                {
                    "error": "READ_ONLY_MODE",
                    "message": "Hệ thống đang ở chế độ chỉ xem. Các thao tác xóa dữ liệu đã bị khóa trên máy chủ.",
                },
                status=403,
            )

        if path == "/api/cache":
            year_param = None
            if "year" in query:
                try:
                    year_param = int(query["year"])
                except ValueError:
                    return self._send_json({"error": "INVALID_YEAR"}, status=400)
                if year_param < 2013 or year_param > 2035:
                    return self._send_json({"error": "INVALID_YEAR"}, status=400)

            res = gee_cache.clear_cache(year_param)
            msg = (
                f"Đã xóa Cache năm {year_param} ({res['clearedCount']} lớp)."
                if year_param is not None
                else f"Đã xóa toàn bộ Cache ({res['clearedCount']} lớp)."
            )
            return self._send_json({"message": msg, **res})

        if path == "/api/forecasts":
            run_id = query.get("id", "").strip()
            if not run_id:
                return self._send_json(
                    {"error": "MISSING_ID", "message": "Thiếu mã dự báo cần xóa."},
                    status=400,
                )
            deleted = store.delete_forecast(run_id)
            if not deleted:
                return self._send_json(
                    {"error": "NOT_FOUND", "message": "Không tìm thấy kết quả dự báo đã lưu."},
                    status=404,
                )
            return self._send_json({"deleted": True, "runs": store.get_forecasts()})

        if path == "/api/geotiff-files":
            safe_name = _safe_geotiff_name(query.get("name", ""))
            if not safe_name:
                return self._send_json({"error": "INVALID_FILENAME"}, status=400)
            target = (GEOTIFF_DIR / safe_name).resolve()
            if not str(target).startswith(str(GEOTIFF_DIR.resolve())) or not target.is_file():
                return self._send_json({"error": "NOT_FOUND"}, status=404)
            target.unlink()
            return self._send_json({"deleted": True, "files": _list_geotiff_files()})

        if path == "/api/csv-files":
            deleted = store.delete_csv_file(query.get("name", ""))
            if not deleted:
                return self._send_json({"error": "NOT_FOUND"}, status=404)
            return self._send_json({"deleted": True, "files": store.list_csv_files()})

        if path == "/api/boundary":
            if BOUNDARY_PATH.exists():
                BOUNDARY_PATH.unlink()
            return self._send_json({"cleared": True})

        return self._send_json({"error": "NOT_FOUND"}, status=404)


class ReusableThreadingHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def run_server():
    server = ReusableThreadingHTTPServer(("0.0.0.0", PORT), WebGisRequestHandler)
    print(f"HCMC WebGIS Python Server listening on http://localhost:{PORT}", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    run_server()
