Thư mục lưu trữ bảng dữ liệu CSV cố định của dự án HCMC EcoWatch WebGIS.

1. Mọi bảng dữ liệu được tính từ ảnh GeoTIFF (.tif) hoặc tải lên qua giao diện sẽ tự động được lưu thành file .csv tại đây (ví dụ: hcmc_active_dataset.csv).
2. Bạn cũng có thể chép trực tiếp file .csv chuẩn (từ Google Earth Engine hoặc đã xuất sẵn) vào thư mục data/csv/.
3. Khi máy chủ khởi động hoặc khi người dùng truy cập chế độ chỉ xem (không có trang Quản lý dữ liệu), hệ thống sẽ tự động nạp dữ liệu từ active_dataset.json hoặc file .csv trong thư mục này.
