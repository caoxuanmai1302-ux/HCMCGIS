import { INDEX_METADATA } from '../shared/indices';

export function MethodologyPage() {
  return (
    <div className="space-y-6">
      <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
        <div className="text-xs font-medium text-sky-700">
          Đồ án tốt nghiệp đại học · Công nghệ thông tin &amp; Hệ thống thông tin địa lý (GIS)
        </div>
        <h1 className="text-xl font-semibold text-slate-900">
          Xây dựng hệ thống giám sát và dự báo nhiệt độ bề mặt, thảm thực vật và khô hạn từ dữ liệu Google Earth Engine (GEE)
        </h1>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6 pt-2 text-sm text-slate-700 leading-relaxed">
          <div>
            <h2 className="font-semibold text-slate-900 mb-1.5">Mục tiêu nghiên cứu</h2>
            <p>
              Xây dựng hệ thống WebGIS giám sát biến động nhiệt độ bề mặt đất, mật độ thảm thực vật và tình trạng khô hạn theo không gian – thời gian, kết hợp học sâu LSTM &amp; GRU để dự báo xu hướng.
            </p>
          </div>
          <div>
            <h2 className="font-semibold text-slate-900 mb-1.5">Khu vực &amp; Thời gian</h2>
            <p>
              Khu vực Thành phố Hồ Chí Minh (hỗ trợ ranh giới cấp quận/huyện và Shapefile cấp phường/xã tùy biến). Chuỗi dữ liệu vệ tinh Landsat giai đoạn <strong>2017–2026</strong>.
            </p>
          </div>
          <div>
            <h2 className="font-semibold text-slate-900 mb-1.5">Nguồn dữ liệu vệ tinh</h2>
            <p>
              Ảnh vệ tinh <strong>Landsat 8 OLI/TIRS</strong> và <strong>Landsat 9 OLI-2/TIRS-2</strong> Collection 2 Level 2 (độ phân giải 30m), đã tiền xử lý lọc mây <span className="font-mono">QA_PIXEL</span> từ GEE sang định dạng <span className="font-mono">.TIF</span> / <span className="font-mono">.CSV</span> cục bộ (hệ thống không gửi request trực tiếp tới GEE API).
            </p>
          </div>
        </div>
      </section>

      <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
        <h2 className="text-base font-semibold text-slate-900">
          Công thức tính toán 6 chỉ số môi trường
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {Object.values(INDEX_METADATA).map((idx) => (
            <div key={idx.key} className="border border-slate-200 rounded-lg p-4 space-y-2">
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="text-sm font-semibold text-slate-900">
                  {idx.code} — {idx.nameVi}
                </h3>
                <span className="text-xs font-mono text-slate-500">
                  {idx.unit ? `Đơn vị: ${idx.unit}` : 'Không thứ nguyên'}
                </span>
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">{idx.description}</p>
              <div className="p-2.5 bg-slate-50 border border-slate-200 rounded font-mono text-xs text-sky-900 overflow-x-auto">
                {idx.formulaText}
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-3">
          <h2 className="text-base font-semibold text-slate-900">
            Phương pháp xây dựng mô hình LSTM &amp; GRU
          </h2>
          <ul className="space-y-2 text-xs text-slate-700 leading-relaxed list-disc pl-4">
            <li>
              <strong>Tiền xử lý:</strong> Tổng hợp chuỗi thời gian theo từng đơn vị hành chính, tách thành phần xu hướng vùng và dị thường cục bộ, chuẩn hóa <span className="font-mono">MinMaxScaler [0, 1]</span> chỉ fit trên tập Train.
            </li>
            <li>
              <strong>Chia tập dữ liệu:</strong> Chia tuần tự theo thời gian (Chronological Split) để không rò rỉ dữ liệu tương lai vào quá trình huấn luyện.
            </li>
            <li>
              <strong>Kiến trúc LSTM &amp; GRU:</strong> Huấn luyện trực tiếp bằng TensorFlow.js trong WebGIS với cơ chế Early Stopping lưu trọng số tốt nhất.
            </li>
            <li>
              <strong>Đánh giá định lượng:</strong> Sử dụng 3 chỉ số chuẩn MAE, RMSE và hệ số xác định R².
            </li>
          </ul>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-3">
          <h2 className="text-base font-semibold text-slate-900">
            Hướng dẫn khai thác &amp; Chức năng chính
          </h2>
          <ul className="space-y-2 text-xs text-slate-700 leading-relaxed list-disc pl-4">
            <li>
              <strong>Bản đồ giám sát:</strong> Chọn chỉ số (<span className="font-mono">LST</span>, <span className="font-mono">NDVI</span>, <span className="font-mono">TVDI</span>, <span className="font-mono">VCI</span>, <span className="font-mono">TCI</span>, <span className="font-mono">VHI</span>) và năm quan sát, bấm vào từng phường/xã để tra cứu giá trị tại điểm hoặc mở bảng số liệu và biểu đồ thống kê theo năm.
            </li>
            <li>
              <strong>So sánh đa thời gian:</strong> Bật chế độ <em>So sánh 2 năm</em> (kéo thanh trượt hoặc xem song song) để đối chiếu trực quan mức độ thay đổi nhiệt độ, thảm xanh và khô hạn giữa hai thời điểm.
            </li>
            <li>
              <strong>Phân tích tương quan:</strong> Theo dõi xu hướng biến động dài hạn toàn thành phố và từng khu vực, kết hợp biểu đồ phân tán <span className="font-mono">LST – NDVI</span> với biên khô – biên ẩm thực nghiệm ước lượng từ giá trị cấp đơn vị hành chính (phân biệt rõ với TVDI chuẩn Sandholt tính ở cấp pixel trên ảnh GeoTIFF, và VCI/TCI/VHI chuẩn hóa theo cùng kỳ mùa vụ cấp phường/xã).
            </li>
            <li>
              <strong>Dự báo xu hướng:</strong> Quan sát kết quả dự báo chuỗi thời gian và phân bố không gian từ hai mô hình học sâu <span className="font-mono">LSTM</span> &amp; <span className="font-mono">GRU</span> để hỗ trợ đánh giá nguy cơ đảo nhiệt đô thị và khô hạn.
            </li>
          </ul>
        </div>
      </section>
    </div>
  );
}