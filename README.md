# Hệ thống WebGIS Giám sát & Dự báo Môi trường TP. Hồ Chí Minh (2017–2026)

## 1. Giới thiệu
- **Mục tiêu:** Giám sát biến động nhiệt độ bề mặt đất (`LST`), thảm thực vật (`NDVI`, `VCI`) và khô hạn (`TVDI`, `TCI`, `VHI`) tại TP. Hồ Chí Minh giai đoạn 2017–2026 từ dữ liệu vệ tinh Landsat 8/9 trên Google Earth Engine, kết hợp dự báo xu hướng bằng mạng nơ-ron hồi quy `LSTM` và `GRU`.
- **Kiến trúc (Python + JavaScript):**
  - **Backend:** Python 3 (`server.py`, `backend/`), sử dụng thư viện chuẩn Python phục vụ REST API và tệp tĩnh WebGIS.
  - **Frontend:** React (JavaScript `.js`/`.jsx`), Tailwind CSS, Leaflet, Chart.js, GeoTIFF (`geotiff` + `proj4`), Shapefile (`shpjs`), TensorFlow.js (`@tensorflow/tfjs`).
  - **Google Earth Engine:** Bộ script `.js` trong `gee/` để xuất ảnh GeoTIFF và thống kê chỉ số.

---

## 2. Cấu trúc thư mục
```text
├── backend/            # Xử lý dữ liệu không gian, lưu trữ & cache lớp bản đồ (Python)
├── server.py           # Python HTTP API server & phục vụ giao diện WebGIS
├── src/                # Giao diện WebGIS bằng JavaScript/JSX (pages, components, services, shared)
├── gee/                # Script Google Earth Engine (.js)
└── data/               # Dữ liệu ranh giới, dataset đang hoạt động và kết quả dự báo
```

---

## 3. Cài đặt và chạy cục bộ
1. Cài đặt Python >= 3.10 và Node.js >= 20.
2. Cài đặt thư viện giao diện và khởi chạy hệ thống:
   ```bash
   npm install
   npm run dev
   ```
3. Mở trình duyệt tại `http://localhost:3000`.
