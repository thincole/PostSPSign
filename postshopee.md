# Hướng Dẫn Tính Năng & Các Bản Cập Nhật Tối Ưu Hóa (Tool Post Shopee)

Tài liệu này ghi nhận toàn bộ các tính năng mới, cấu hình lệnh Telegram và các bản sửa lỗi tối ưu hóa hiệu năng đã được tích hợp vào công cụ Shopee Video Upload Manager.

---

## 1. Bảng Nhập Excel & Tạo Luồng Nhanh Theo Quốc Gia
Bảng nhập nhanh được tích hợp trực tiếp trên giao diện chính của tab **Quản Lý Luồng**, giúp cấu hình đồng thời hoặc riêng biệt 3 quốc gia mà không cần mở modal phụ.

### Các thành phần chính:
- **Cấu hình theo quốc gia**:
  - **VN (Việt Nam)**: Mặc định giới hạn **80** video/tài khoản.
  - **PH (Philippines)**: Mặc định giới hạn **50** video/tài khoản.
  - **ID (Indonesia)**: Mặc định giới hạn **50** video/tài khoản.
- **Nút "Kiểm tra" (Scan Folder)**:
  - Tích hợp bên phải ô nhập Folder. Bấm vào để quét nhanh số lượng file video hiện có trong thư mục (Ví dụ hiển thị dưới ô nhập: `50 video / 65 files`).
- **Tên Sheet (Mặc định tự động điền)**:
  - Cho phép điền tên tab cần đọc dữ liệu trong tệp Google Sheet/Excel.
  - **Giá trị mặc định**: Được điền sẵn tương ứng theo từng nước là **`VN`**, **`PH`**, và **`ID`** để bạn không cần gõ thủ công. Nếu bạn đổi tên tab khác trên Google Sheet, bạn có thể điền đè lên ô này.
- **Nút chạy riêng biệt cho từng quốc gia**:
  - Tích hợp nút **"Thêm VN"**, **"Thêm PH"**, **"Thêm ID"** ở cuối mỗi hàng tương ứng. Bạn có thể bấm nút này để chỉ chạy quét dữ liệu và tạo luồng riêng cho duy nhất nước đó mà không làm ảnh hưởng đến các quốc gia khác.
- **Cài đặt chung (Phía dưới Card)**:
  - **Thời gian chờ (giây)**: Khoảng thời gian delay ngẫu nhiên giữa các lần upload (mặc định từ 186 đến 245 giây).
  - **Tự động bắt đầu chạy sau khi import**: Luồng sẽ tự động chạy ngay sau khi quá trình quét dữ liệu hoàn thành.
  - **Xóa video gốc sau khi post thành công**: Tự động xóa file video trên máy tính đối với các video đăng thành công (giữ lại video lỗi để xử lý).

### Tự động lưu cấu hình & Giữ lại thông tin sau khi chạy:
- Mọi giá trị bạn nhập vào bảng cấu hình (Folder, Link Google Sheet, Tên Sheet, Số video/acc, Delay, Trạng thái các switch) sẽ **tự động lưu vào cơ sở dữ liệu ngay khi bạn nhập/thay đổi**.
- **Không tự động xóa thông tin**: Sau khi bấm "Thêm luồng chạy" hoặc các nút "Thêm VN/PH/ID" thành công, hệ thống **không tự động làm sạch (clear) các ô nhập nữa**. Thông tin sẽ được giữ nguyên trạng để bạn có thể tái sử dụng hoặc chạy lại mà không cần copy-paste nhiều lần.
- Khi bạn tải lại trang web hoặc khởi động lại phần mềm, các giá trị này sẽ tự động hiển thị đầy đủ như phiên làm việc trước đó.

---

## 2. Điều Khiển Từ Xa Qua Telegram Bot
Bạn có thể ra lệnh cho phần mềm thực hiện quá trình quét Google Sheet và tạo luồng upload trực tiếp từ điện thoại thông qua Telegram.

### Lệnh chạy mới:
- **Chạy toàn bộ các quốc gia**:
  - **Tên lệnh**: `/themluong` (hoặc gửi nội dung tin nhắn: `themluong`, `thêm luồng`, `them luong`).
  - **Nút bấm nhanh**: Bot tự động tích hợp thêm nút bấm **`➕ Thêm tất cả luồng`** trên bàn phím phản hồi inline.
- **Chạy riêng biệt từng quốc gia**:
  - **Lệnh chạy**:
    - **Việt Nam**: `/themvn` (hoặc tin nhắn: `themvn`, `thêm vn`)
    - **Philippines**: `/themph` (hoặc tin nhắn: `themph`, `thêm ph`)
    - **Indonesia**: `/themid` (hoặc tin nhắn: `themid`, `thêm id`)
  - **Nút bấm nhanh**: Bot tự động hiển thị thêm 3 nút bấm tương ứng trên menu điều khiển: **`🇻🇳 Thêm VN`**, **`🇵🇭 Thêm PH`**, **`🇮🇩 Thêm ID`**.
- **Hoạt động**:
  1. Khi nhận lệnh, Bot sẽ đọc cấu hình đã được lưu từ phiên làm việc trên trình duyệt của bạn (đối với nước tương ứng được yêu cầu).
  2. Tiến hành quét khớp nối video, giới hạn số lượng video/tài khoản và tạo/mở luồng upload tự động cho riêng quốc gia đó.
  3. Trả lời báo cáo tiến độ và kết quả về lại chat Telegram (Ví dụ: `[VN]: Nhập thành công 80 tasks...`).

---

## 3. Các Bản Sửa Lỗi & Tối Ưu Hóa Hệ Thống
Hệ thống đã được tối ưu hóa toàn diện để xử lý các tệp Excel lớn (lên tới 100k dòng) và danh sách video nặng (hơn 7k video) mà không gây đơ hay treo máy:

- **Tối ưu tốc độ Quét dữ liệu (Tăng 700 lần)**:
  - Thay đổi thuật toán so khớp video từ duyệt lặp lồng nhau $O(N \times M)$ (700 triệu phép toán) thành lưu trữ Map chỉ số $O(N + M)$ (quét trong 1 vòng lặp duy nhất).
  - Quá trình validate 100k dòng Excel với 7k video trên máy tính hoàn tất chỉ trong **193 mili-giây** (thay vì đơ máy vài phút như trước).
- **Tối ưu ghi Database (Tăng 100 lần)**:
  - Gom các lệnh thêm task vào cơ sở dữ liệu SQLite trong một Transaction duy nhất (`BEGIN TRANSACTION` và `COMMIT`).
  - Rút ngắn thời gian ghi 7.000 video tasks từ hơn **10 giây** xuống dưới **100 mili-giây**.
- **Vá lỗi luồng chạy Video Upload**:
  - Khắc phục lỗi định vị thư mục khi quét video do thay đổi độ rộng cột giao diện.
  - Khắc phục lỗi `task.products is not a function` bằng cách điều chỉnh trường chứa danh sách sản phẩm liên kết về đúng tên biến `row.products` dạng Array theo thiết kế của worker upload.
  - Khắc phục lỗi `Thread.clearError is not a function` khi người dùng thực hiện cập nhật Cookie tài khoản trên trang quản lý luồng.

---

## 4. Tab "Quản Lý Luồng Auto" — Worker Upload & Tích Hợp PostgreSQL

### 4.1 Worker Auto Upload Video
- Tích hợp **worker mới** trong `cron.js`, poll mỗi **10 giây**.
- Tự động quét bảng `threads_auto` tìm luồng có `status = 'inprogress'`.
- Lấy `video_tasks` pending cho từng user → gọi `processLocalVideoUpload()` upload video lên Shopee.
- **Proxy**: ưu tiên proxy gán cho thread → proxy user → random từ pool.
- **Delay**: random giữa `delay_min` ~ `delay_max` giây sau mỗi lần upload.
- **Ghi nhật ký**: tự động ghi vào tab "Quản Lý Nhật Ký" (success/error).
- Khi hết tasks hoặc đạt giới hạn video → tự đánh dấu `status = 'done'`.

### 4.2 Tích Hợp PostgreSQL (Thay Google Sheet)
- Tab Auto lấy dữ liệu sản phẩm từ **PostgreSQL** thay vì Google Sheet.
- Khi ấn "Thêm VN/PH/ID": quét folder video → parse `item_id` từ tên file → query PostgreSQL lấy `product_url` → tạo video tasks.
- Hiển thị kết quả: `"VN: 1658 videos, 1658 matched products from PostgreSQL"`.

### 4.3 Hỗ Trợ PH SlideShow (PHSS)
- Thêm country code `phss` — kế thừa cấu hình `ph` (đăng lên `shopee.ph`).
- Video lấy từ folder riêng: `G:\My Drive\Video AI\PH\SlideShowPH`.
- Thêm option `🇵🇭 PH SlideShow` vào tất cả dropdown chọn quốc gia.

### 4.4 Tách Riêng Thống Kê Normal vs Auto
- Thêm cột `source` vào bảng `video_tasks` (`'normal'` hoặc `'auto'`).
- Tab **Quản Lý Luồng** chỉ hiện tasks `source = 'normal'`.
- Tab **Quản Lý Luồng Auto** chỉ hiện tasks `source = 'auto'`.
- **Hai tab hiển thị số liệu tách biệt hoàn toàn** (Tổng, Chờ, Đang upload, Thành công, Lỗi).

### 4.5 Fix Toàn Bộ API URL
- Sửa **13 hàm** trong `threads-auto.js` gọi sai `/api/threads/` → đúng `/api/threads-auto/`:
  - Xóa luồng, toggle trạng thái, check 24h, edit uploaded count, đổi proxy, đổi country, xóa luồng hoàn thành, đồng bộ proxy, retry lỗi.

### 4.6 Thêm Endpoint Check 24h cho Auto Threads
- `GET /api/threads-auto/:id/check-24h` — kiểm tra số video tài khoản đã đăng trong 24h.
- Gọi Shopee API (user detail + timeline), hỗ trợ proxy.
- Hiển thị badge: số lượng video, BAN, hoặc lỗi cookie.

### 4.7 Fix Hiển Thị PENDING Mỗi Luồng
- Sửa `loadTaskStatsAuto()` gọi đúng endpoint `/api/videos/task-stats?source=auto`.
- Map số pending theo `user_id` từ API → hiện đúng badge PENDING cho mỗi dòng luồng.
- Thêm `data-user-id` vào checkbox để mapping chính xác.

### 4.8 Tự Động Gán Proxy Từ CSDL Khi Tạo Luồng Auto
- Khi thêm luồng Auto mới (nút "Thêm VN/PH/ID/Khác"), hệ thống tự động tìm và gán Proxy theo thứ tự ưu tiên:
  1. Proxy riêng của tài khoản trong CSDL `users`.
  2. Proxy đang sử dụng của nick đó bên tab **Quản Lý Luồng**.
  3. Proxy ngẫu nhiên từ kho Proxy chung (`proxies`).
- Kể cả khi luồng chưa có Proxy, Auto Worker khi chạy sẽ **tự động phát hiện và gán Proxy từ CSDL vào luồng** để đảm bảo luôn chạy qua Proxy, tránh lỗi bị Shopee chặn IP.

### 4.9 Fix Quốc Gia PHSS & Giao Diện
- **Hiển thị PHSS**: Sửa cấu hình `phss` trong `src/utils/country.js` (`code: 'phss'`) và thêm `phss` vào mảng `COUNTRY_LIST_AUTO` frontend để khi chọn `PHSS` hoặc import `PHSS`, cột quốc gia trong bảng sẽ hiển thị đúng **`🇵🇭 PHSS`** thay vì bị fallback về `VN`.
- **PostgreSQL Config Bar**: Force nền trắng `#f8f9fa`, chữ trắng `#fff` + bold → đọc rõ trên mọi màu nền.
- **Fix lỗi cron**: Xóa schedule dùng `Config.getConfig()` (hàm không tồn tại) gây spam lỗi mỗi phút.



---

## 5. Chế Độ Nhập Tự Động Smart DB (`smart_db`) & Thị Trường Mới (v26.0.28+)

Thay vì phải tạo Google Sheet 4 cột thủ công mỗi ngày, chế độ **Tự động (DB)** trong tab **Quản Lý Luồng** tự đọc trực tiếp kho video cục bộ và tra cứu sản phẩm qua API `https://db.aptm.io.vn/api/products/lookup`:

### 5.1 Cơ chế hoạt động Smart DB (`import.service.js`)
- **Trích xuất ItemID & lọc link:** Tự lấy `item_id` từ tên file `.mp4`, gọi API DB theo từng lô `5,000` ID, lọc trùng `(shop_id:item_id)`, lấy tối đa **6 link** (dạng `link1|link2|...`) và chỉ nhận video đạt **`≥ minLinks`** (mặc định `2`, tùy chỉnh `1–6`; nếu đặt `1` và `six_links` trống thì fallback về `product_url`).
- **Quét thư mục con dạng lazy (`scanVideoFolderTree` & hàng đợi folder):**
  - Tự động quét cả thư mục con (tối đa 4 cấp), sắp xếp thư mục ngày (`DD-MM-YYYY` / `YYYY-MM-DD`) từ **cũ → mới** để ăn sạch và dọn ổ theo thứ tự thời gian.
  - Tự bỏ qua các thư mục rác/tạm: `temp`, `tmp`, `trash`, `recycle`, `$recycle.bin`, thư mục ẩn bắt đầu bằng `.`.
  - **Dừng sớm (Early Stop):** Quét và tra DB theo từng lô, dừng ngay lập tức khi đủ `targetTotal` (ví dụ nạp `4,860` video trong kho `454,000` file ở `D:\PH_V2` chỉ mất ~`5.9 giây`).
  - Nút **Kiểm tra** (`/api/videos/scan-folder`) cũng hỗ trợ đếm tổng video qua toàn bộ thư mục con.
- **Chống nạp trùng tuyệt đối (`withImportLock`):** Khóa tuần tự mọi lượt import và kiểm tra trùng theo `LOWER(video_filename)` + `LOWER(video_path)` trên toàn bảng `video_tasks` (`pending`, `uploading`, `completed`) nên nhiều nhóm (ví dụ `PH chính` và `PH mới`) có thể dùng chung 1 thư mục gốc mà không bao giờ post trùng video.
- **Chia video công bằng kiểu Water-Filling:** Luôn ưu tiên phân bổ cho các tài khoản đang có tổng `(đã đăng hôm nay + đang chờ)` thấp nhất trước, đảm bảo mọi tài khoản tăng đều nhau (±1 video) kể cả khi nạp bù thành nhiều đợt nhỏ.
- **Khai báo tài khoản trực tiếp trên Tool:** Mỗi dòng quốc gia chọn chế độ `Auto` (toàn bộ acc active của nước đó) hoặc `Danh sách cố định` (`accountMode: "list"`), có nút kiểm tra & lọc acc tắt/thiếu cookie ngay trong modal.

### 5.2 Dòng thị trường 🇹🇭 Thái Lan (`TH`)
- Bổ sung dòng nhập nhanh riêng **🇹🇭 TH** (`data-country="th"`) ngay sau `ID` trong [threads-section.ejs](file:///e:/Tool-Upload-Local-VideoShopee-MLS-V13.3%20-%20SPsign/exe/app/src/views/partials/threads-section.ejs) (giữ nguyên 2 dòng `custom` cho MY và `custom2` cho PH mới).
- Đầy đủ cấu hình backend `shopee.co.th`, múi giờ `Asia/Bangkok` (UTC+7), hashtag mặc định TH trong [import.service.js](file:///e:/Tool-Upload-Local-VideoShopee-MLS-V13.3%20-%20SPsign/exe/app/src/services/import.service.js), bộ lọc quốc gia và loại trừ khớp nhầm domain proxy khi tìm `th` trong [threads.js](file:///e:/Tool-Upload-Local-VideoShopee-MLS-V13.3%20-%20SPsign/exe/app/src/views/scripts/threads.js).

---

## 6. Khóa Giới Hạn Ngày (`dailyLimit`), Hẹn Giờ `00:05` & Tự Quét Bù 15 Phút

### 6.1 Phân tách ngày thị trường & Khóa `dailyLimit`
- **Thị trường UTC+8 (`PH`, `MY`, `SG`, `TW`, `HK`):** Sang ngày mới lúc **`23:00`** giờ VN → khi đạt khóa sẽ tự nghỉ đến `23:05` (giữ nguyên các task `pending` chờ hôm sau, không xóa).
- **Thị trường UTC+7 (`VN`, `TH`, `ID`):** Sang ngày mới lúc **`00:00`** giờ VN → khi đạt khóa sẽ nghỉ đến `00:05` ngày mai.
- **Hẹn giờ chính hàng ngày (`running_time_again = 00:05`):** Trong [cron.js](file:///e:/Tool-Upload-Local-VideoShopee-MLS-V13.3%20-%20SPsign/exe/app/src/jobs/cron.js), mỗi ngày lúc `00:05` tự động:
  1. Mở lại các luồng đang nghỉ giới hạn ngày (giữ nguyên các luồng `paused` do Cookie chết / Cấm đăng / Khóa giỏ).
  2. Chạy `executeSmartImport` lần lượt cho mọi dòng cấu hình đang có `videoFolder`.

### 6.2 Tự động quét bù Smart DB mỗi 15 phút (`Auto-Topup 15p`)
- Chạy định kỳ `*/15 * * * *` trong khung **`00:15 → 22:45`** (chủ động nghỉ khung `23:00–00:09` để không chạy sớm trước giờ hẹn chính `00:05`).
- Với từng dòng có `effectiveTarget = min(maxVideosPerAccount, dailyLimit) > 0`:
  - Nhóm đã đủ chỉ tiêu ngày (`VN`, `PH`, `PH mới`) bỏ qua trong vài ms.
  - Nhóm còn thiếu (ví dụ `MY` chờ video mới render vào `D:\MY\...`) tự động quét video mới đạt **`≥ minLinks`** (giữ nguyên `minLinks = 2`), chia đều cho các acc đang thấp nhất và tự bật chạy tới khi đủ định mức ngày.

---

## 7. Quản Lý Tài Khoản — MCN, Affiliate ID, Hoa Hồng 30 Ngày & Xuất Dữ Liệu

### 7.1 Affiliate ID & Lọc "Đã ra hoa hồng (30 ngày)"
- Bổ sung các cột `affiliate_id`, `has_commission_30d`, `commission_orders_30d`, `commission_checked_at` trong [user.model.js](file:///e:/Tool-Upload-Local-VideoShopee-MLS-V13.3%20-%20SPsign/exe/app/src/models/user.model.js).
- Khi kiểm tra MCN hoặc lấy User/Aff ID ([mcn.service.js](file:///e:/Tool-Upload-Local-VideoShopee-MLS-V13.3%20-%20SPsign/exe/app/src/services/mcn.service.js), [user.routes.js](file:///e:/Tool-Upload-Local-VideoShopee-MLS-V13.3%20-%20SPsign/exe/app/src/routes/user.routes.js)), gọi song song `affiliate.shopee.<tld>/api/v3/user/profile` và `/api/v3/report/list` (30 ngày gần nhất, tự loại đơn `conversion_status === 3` / `Cancelled` / `Invalid`).
- Giao diện [users-section.ejs](file:///e:/Tool-Upload-Local-VideoShopee-MLS-V13.3%20-%20SPsign/exe/app/src/views/partials/users-section.ejs), [export-shopee-users-modal.ejs](file:///e:/Tool-Upload-Local-VideoShopee-MLS-V13.3%20-%20SPsign/exe/app/src/views/partials/modals/export-shopee-users-modal.ejs) và [users.js](file:///e:/Tool-Upload-Local-VideoShopee-MLS-V13.3%20-%20SPsign/exe/app/src/views/scripts/users.js):
  - Hiển thị cột **Affiliate ID** (copy 1 click) + badge **`💰 Có HH 30n`**.
  - Bộ lọc `#userCommFilter` (`Đã ra hoa hồng (30n)` / `Chưa ra hoa hồng`) + nút batch **KT Hoa hồng 30 ngày** + 6 định dạng xuất (User Shopee, Affiliate ID, `User|Aff ID`, v.v.).
  - Xuất Username bổ sung lựa chọn phạm vi MCN: **`Tất cả`** hoặc **`Chỉ tài khoản chưa vào MCN`**.
  - Nút **Chèn Proxy** chỉ gán proxy ngẫu nhiên cho các tài khoản **chưa có proxy**, bỏ qua các tài khoản đã có.

### 7.2 Nâng cấp Kiểm tra MCN & Tham Gia MCN — Nhận diện Captcha (`90309999`) & Fallback Proxy
- **Phân loại rõ trạng thái `Cần giải Captcha (90309999)`:**
  - Trong [mcn.service.js](file:///e:/Tool-Upload-Local-VideoShopee-MLS-V13.3%20-%20SPsign/exe/app/src/services/mcn.service.js) và [mcn-join.service.js](file:///e:/Tool-Upload-Local-VideoShopee-MLS-V13.3%20-%20SPsign/exe/app/src/services/mcn-join.service.js): nhận diện chính xác phản hồi `error === 90309999` / `HTTP 403 action_type=2` (Shopee yêu cầu xác minh Captcha).
  - **Tab Quản Lý Tài Khoản:** Lưu `mcn_status = 'captcha'` (vẫn bảo toàn `mcn_end_at` / `mcn_name` cũ nếu có), hiển thị badge **`🛡️ Cần Captcha`** / **`🛡️ Captcha`** và bổ sung bộ lọc **`🛡️ Cần giải Captcha (90309999)`** trong `#userMcnFilter`.
  - **Tab Tham Gia MCN:** Tách riêng trạng thái `captcha`, thêm thẻ thống kê/lọc **`🛡️ Cần giải Captcha`** (`#mcnStatCaptcha`) và hướng dẫn hiện Captcha ẩn (`F12 → bấm vào 1 sản phẩm bất kỳ → giải Captcha rồi lấy lại cookie mới`).
- **Tự động fallback proxy sống trong `mcn.service.js`:** Khi proxy gắn trên tài khoản bị lỗi kết nối / chết DNS (`ENOTFOUND`) / timeout / `407` / `502` / `503`, tự động thử tiếp tối đa **2 proxy sống ngẫu nhiên** từ kho `proxies` thay vì dừng ngay với lỗi `ENOTFOUND`.

---

## 8. Đổi Nickname, Username Shopee & Avatar Bằng Cookie + Khớp Profile APTMBrowser

- **Đổi Nickname, Username Shopee & Avatar hàng loạt theo quốc gia (`PH`, `MY`, `VN`, `ID`, `TH`):**
  - Upload ảnh qua `POST https://shopee.<tld>/api/v4/image_upload` (nguồn ảnh `picsum.photos/v2/list` trộn ngẫu nhiên, chống trùng SHA-256 trong cùng lượt, tối đa 14 lần thử tránh `IMG_DUPLICATE`), cập nhật profile qua `/api/v4/account/update_profile`, đổi username qua `/api/v4/account/management/check_username` + `change_username` (`{ username, policy: 2 }`).
  - Bộ tên bản địa tự nhiên cho 5 thị trường đã loại bỏ các từ cấm kỵ văn hóa/tôn giáo/chính trị/thương hiệu (có danh sách `FORBIDDEN_NAME_PHRASES` và tự đổi tên gốc khi Shopee trả mã `5200230`).
  - Tự sinh `csrftoken` 32 ký tự khớp cặp Cookie/Header cho các cookie mobile bị thiếu `csrftoken` (khắc phục lỗi `error_forbidden`).
  - Tích hợp nút **Chạy lại acc lỗi** trong modal đổi tên/avatar.
- **Khớp Profile APTMBrowser (v26.0.29 — commit `1aa0780`):** Tự động khớp tên profile APTMBrowser theo hậu tố số sau tiền tố `PH`/`MY`/`ID`/`TH` (ví dụ `MYPH4060` ↔ `PH4060`).
- **Đồng bộ Google Sheet `AE PH Giỏ` (`Regnik`):** Đã đối khớp và đồng bộ Username + Affiliate ID cho `155/155` tài khoản MY (cột I & J) và `498/498` tài khoản PH (cột F & G).

---

## 9. Vận Hành PhoneSign Master, Post Master 24/7 & Xử Lý Lỗi Thực Chiến

### 9.1 Hạ tầng ký & đồng bộ
- **Máy trạm CT2A (`Xeon-CT2A`):** Chạy `exe\ShopeeVideoUploader.exe` → `exe\runtime\node.exe src\start.js` tại `http://127.0.0.1:6868` ở chế độ máy trạm kết nối **`https://sign.aptm.io.vn`** (13 điện thoại ký, `maxSignConcurrent = 120`, tốc độ thực tế ~`70 video/phút`).
- **Đồng bộ realtime lên Phone Master (`post-master-sync.service.js`):** Đẩy dữ liệu liên tục lên Samsung Master `http://192.168.1.81:18620` (WAN: `https://post.aptm.io.vn`).

### 9.2 Cơ chế tự phục hồi lỗi trong `cron.js`
- **Tự đổi proxy khi chết thật:** Xoay proxy từ bảng `proxies` khi gặp `407`, `ENOTFOUND` (tự xóa proxy chết DNS khỏi kho), `ECONNREFUSED`, `ECONNRESET`, `ETIMEDOUT`, `SocketTimeoutException`, hoặc lỗi liên tiếp 3 lần (không đổi oan nếu là lỗi Cookie, Captcha 418 hoặc lỗi phía PhoneSign Gateway).
- **Né Captcha 418 & Chẩn đoán khóa giỏ:** Thử đổi proxy + nghỉ nguội 2 lần (`90–185s`); nếu tiếp tục dính 418 hoặc gặp `8300050` / `98000074` (`ErrorIllegalUserState`), tự gọi `videoCartCheckService.diagnoseThreadError()` để chẩn đoán và tự tạm dừng / tắt kích hoạt acc bị khóa giỏ.
- **Xử lý sự cố `ENOSPC (No space left on device)` trên PhoneSign In-App:**
  - *Nguyên nhân:* 5 máy Note 8 (`SM-N950F`) có phân vùng `/data` chỉ `10 GB`; khi ký liên tục 24/7, app Shopee tự ghi log vào `/data/data/com.shopee.vn/files/shopeeVN/com.shopee.app.application.ShopeeApplication/sp_xlogs` (phình tới `3.49 GB`) cùng `/data/adb/lspd/log*` (`~221 MB`) làm đầy `100%` ổ (máy `192.168.1.3` gây ra toàn bộ lỗi `ENOSPC`).
  - *Khắc phục:* Đã dọn `sp_xlogs/*`, `image_manager_disk_cache/*`, `lspd/log*`, `tombstones/*` trên cả 5 máy Note 8 (`192.168.1.3`, `.130`, `.160`, `.245`, `.239`), giải phóng `1.7–3.3 GB`/máy. Đồng thời vá `cron.js` (cả `exe/app/src` và `src`) nhận diện `ENOSPC` / `No space left on device` và lỗi nội bộ `Phone Sign In-App` (loại trừ lỗi proxy như `407`, `Failed to connect`, `SocketTimeoutException`) là lỗi tạm phía máy ký → tự trả task về `pending` để máy ký khác xử lý, không đánh `failed` bỏ video và không đổi proxy oan.
  - *Lưu ý quan trọng khi dùng ADB LAN trên CT2A:* Nếu kết nối ADB từ CT2A sang điện thoại ký để bảo trì, **bắt buộc chạy `adb disconnect` và `adb kill-server`** sau khi xong để `adb.service.js` giữ đúng chế độ máy trạm (`https://sign.aptm.io.vn`).
  - *Lưu ý khởi động lại trên Windows:* Khi restart `ShopeeVideoUploader.exe` từ script/shell tự động, cần khởi chạy tách khỏi Job Object (ví dụ qua WMI `Win32_Process::Create`) để tiến trình không bị đóng khi shell kết thúc.

---

## 10. Cấu Hình Vận Hành Hiện Tại & Quy Chuẩn Mã Nguồn (28/12/2026)

### 10.1 Cấu hình nhập Smart DB (`exe/app/src/database/country_import_config.json`)
- **Cài đặt chung:** `importMode = "smart_db"`, `delayMin = 140s`, `delayMax = 195s`, `autoStart = true`, `deleteOnSuccess = true`.

| Dòng | Quốc gia | Folder video | `minLinks` | Video/Acc | Khóa ngày | Số acc khai báo |
|---|---|---|---:|---:|---:|---:|
| `vn` | VN | `D:\VN` | `2` | `45` | `50` | `6` (`list`) |
| `ph` | PH chính | `D:\PH\08-12-2026` | `2` | `58` | `58` | `243` (`list`) |
| `custom2` | PH mới | `D:\PH_V2` *(quét thư mục con)* | `2` | `20` | `30` | `243` (`list`) |
| `custom` | MY | `D:\MY` *(đã tách 5,175 video PH sang `D:\PH\PH_tach_tu_MY`)* | `2` | `28` | `28` | `147` (`list`) |
| `th` | TH | *(để trống sẵn)* | `2` | `50` | `0` | `Auto` |
| `id` | ID | *(để trống)* | `2` | `0` | `0` | `Auto` |

- **Tổng tài khoản trong `database.sqlite`:** `659` tài khoản (`498` PH · `155` MY · `6` VN).

### 10.2 Quy chuẩn đồng bộ & GitHub
- **Repo:** `https://github.com/thincole/PostSPSign` (branch `main`, phiên bản hiện tại **`26.0.29`**).
- **Đồng bộ 2 bản mã nguồn:** Ứng dụng chạy live từ `exe/app/src/...`; mọi chỉnh sửa cần đồng bộ sang `src/...` và kiểm tra `node --check` + khớp SHA-256 *(riêng `exe/app/src/jobs/cron.js` và `src/jobs/cron.js` có khác biệt cấu trúc có chủ đích — luôn đối chiếu trước khi sửa)*.
- **`.gitignore`:** Đã loại trừ `exe/webview_data/` và `Cookie/` để tránh kẹt file lock/cookie khi push GitHub.
