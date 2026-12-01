# STT P2B · Digital Twin EIT

Viewer 3D web để theo dõi tiến độ thi công E/I/T trên giàn STT P2B (file con `STP-CGF-TEN_20261123.nwd`).

## Cấu trúc

| Thư mục | Nội dung |
|---|---|
| `STP-STT2B-CPY_20261130.nwd` | Model Navisworks gốc |
| `tools/exporter/` | Plugin Navisworks Manage 2023 (`STTExport.PHNG.dll`) xuất cây đối tượng + tam giác |
| `tools/run-export.ps1` | Chạy Navisworks ngầm và xuất ra `export/` (~25 phút) |
| `tools/build_model.py` | Phân nhóm, giản lược, đóng gói cho web → `web/data/` (~5 phút) |
| `tools/sites.py`, `tools/zones.py` | Liệt kê Site / Zone để kiểm tra phân nhóm |
| `export/` | Dữ liệu thô (tree.jsonl, geom.bin ~7 GB) — không cần đưa lên web |
| `web/` | App tĩnh: `index.html`, `app.js`, `style.css`, `vendor/` (Three.js r170, MIT), `data/` |

## Chạy viewer trên máy

```powershell
python -m http.server 8765 --directory "D:\WORK\STTP2B APP\3D Model\web"
```
Mở http://localhost:8765. Phải chạy qua HTTP, không mở trực tiếp file `index.html`.

Đưa lên mạng: GitHub Pages → Settings → Pages → Branch `main`, thư mục `/ (root)`. File `index.html` ở gốc tự chuyển sang `web/`. Có thể chép riêng thư mục `web/` lên bất kỳ web server tĩnh nào.

## Cập nhật khi có model mới

1. Chép file `.nwd` mới vào thư mục này.
2. `powershell -File tools\run-export.ps1 -Model "<đường dẫn .nwd>"`
3. `python -I tools\build_model.py export "STP-CGF-TEN_<ngày>.nwd" web\data`

ID đối tượng = hash của đường dẫn Site/Zone/Tên, nên tiến độ đã lưu được giữ lại nếu tên không đổi.

## Quy tắc phân nhóm (sửa trong `build_model.py`)

- Chỉ Site bắt đầu bằng **E** (điện), **J** (instrument), **T** (telecom) là đối tượng theo dõi. Mỗi đối tượng = con trực tiếp của Zone.
- Support thang máng: zone `TRAY_LAD_*`, `SUPP*`, `RUNSUPP`. Support EIT: `*ESUPP`, `EQUI_SUPP`, tên kết thúc `_SP`.
- Thang/máng cáp: `TRAY`, `LADDER*`, `RUNTRAY`. MCT: `MCT*`. Còn lại là Thiết bị.
- Bỏ: zone/tên có `MISC`, `STUDY`, `VOL`, `EXISTING`, `BOLT`.
- Sàn lấy từ tên Site: `ECG`**`MD`**`D2B` → MD; `EH*` → E-House.
- Site khác (S, P, M, D, H, R, X) là nền mờ, gộp đỉnh 40–60 mm, bỏ chi tiết < 30 cm.

## Tiến độ

- Support: Đã chế tạo / Đã lắp đặt / Đã hàn full / Bị vướng. Thiết bị, máng cáp, MCT: Đã lắp đặt / Bị vướng.
- Màu: đỏ = vướng, xanh lá = hoàn thành, xanh dương = đã lắp đặt, vàng = đã chế tạo, trắng xám = chưa làm.
- Lưu trong trình duyệt (localStorage). Dùng **Xuất tiến độ → Sao lưu JSON** để giữ bản sao; **Nhập tiến độ** nhận CSV (cột `id` hoặc `tag`, `fabricated`, `installed`, `full_welded`, `blocked`, `note`).
