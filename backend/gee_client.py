import base64
import json
import os
import subprocess
import tempfile
import time
import urllib.parse
import urllib.request
from typing import Optional


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def get_gee_config_status() -> dict:
    project_id = os.environ.get("GEE_PROJECT_ID", "").strip()
    raw_json = os.environ.get("GEE_SERVICE_ACCOUNT_JSON", "").strip()

    if not project_id or not raw_json:
        return {
            "configured": False,
            "projectId": None,
            "reason": "Chưa cấu hình GEE_PROJECT_ID và GEE_SERVICE_ACCOUNT_JSON trong biến môi trường server.",
        }

    try:
        parsed = json.loads(raw_json)
        if not parsed.get("client_email") or not parsed.get("private_key"):
            return {
                "configured": False,
                "projectId": project_id,
                "reason": "GEE_SERVICE_ACCOUNT_JSON thiếu client_email hoặc private_key.",
            }
        return {"configured": True, "projectId": project_id}
    except Exception:
        return {
            "configured": False,
            "projectId": project_id,
            "reason": "GEE_SERVICE_ACCOUNT_JSON không đúng định dạng JSON.",
        }


def _sign_rs256_with_openssl(unsigned_bytes: bytes, private_key_pem: str) -> bytes:
    with tempfile.NamedTemporaryFile("w", delete=False, encoding="utf-8") as kf:
        kf.write(private_key_pem)
        key_path = kf.name
    try:
        proc = subprocess.run(
            ["openssl", "dgst", "-sha256", "-sign", key_path],
            input=unsigned_bytes,
            capture_output=True,
            check=True,
        )
        return proc.stdout
    finally:
        try:
            os.unlink(key_path)
        except OSError:
            pass


def _get_gee_access_token(sa: dict) -> str:
    now = int(time.time())
    header = {"alg": "RS256", "typ": "JWT"}
    claim = {
        "iss": sa["client_email"],
        "scope": "https://www.googleapis.com/auth/earthengine.readonly",
        "aud": sa.get("token_uri") or "https://oauth2.googleapis.com/token",
        "exp": now + 3600,
        "iat": now,
    }
    unsigned = f"{_b64url(json.dumps(header).encode())}.{_b64url(json.dumps(claim).encode())}"
    sig = _sign_rs256_with_openssl(unsigned.encode("ascii"), sa["private_key"])
    jwt_token = f"{unsigned}.{_b64url(sig)}"

    body = urllib.parse.urlencode(
        {
            "grant_type": "urn:ietf:params:oauth:grant-type:jwt-bearer",
            "assertion": jwt_token,
        }
    ).encode("utf-8")
    req = urllib.request.Request(
        sa.get("token_uri") or "https://oauth2.googleapis.com/token",
        data=body,
        headers={"Content-Type": "application/x-www-form-urlencoded"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=15) as resp:
        data = json.loads(resp.read().decode("utf-8"))
        return data["access_token"]


def query_gee_landsat_metadata(year: int, _index: str) -> Optional[dict]:
    status = get_gee_config_status()
    if not status["configured"] or not status["projectId"]:
        return None

    sa = json.loads(os.environ["GEE_SERVICE_ACCOUNT_JSON"])
    token = _get_gee_access_token(sa)
    project_enc = urllib.parse.quote(status["projectId"], safe="")
    endpoint = (
        f"https://earthengine.googleapis.com/v1/projects/{project_enc}"
        f"/assets/LANDSAT/LC08/C02/T1_L2:listImages"
        f"?startTime={year}-01-01T00:00:00Z&endTime={year}-12-31T23:59:59Z&pageSize=10"
    )
    req = urllib.request.Request(endpoint, headers={"Authorization": f"Bearer {token}"})
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            images = data.get("images")
            return {
                "ok": True,
                "sceneCount": len(images) if isinstance(images, list) else 0,
                "message": f"Đã kết nối GEE Project {status['projectId']} cho năm {year}",
            }
    except Exception as exc:
        return {
            "ok": False,
            "sceneCount": 0,
            "message": str(exc),
        }
