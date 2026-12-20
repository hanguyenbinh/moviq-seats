# Seats — Đề bài và toàn bộ logic của ứng dụng (bản tiếng Việt, cập nhật 2026-12-20)

Tài liệu này dành cho bạn đọc và nắm logic. Bản chuẩn để code là tiếng Anh: `specs/001-seats-app/spec.md`,
`research.md` (viết tắt R§n), `data-model.md`, `contracts/api.md`, `plan.md`, `tasks.md`. Hai bên lệch nhau thì bản
tiếng Anh đúng. Tên bảng, cột, route, mã lỗi, biến môi trường giữ nguyên như trong code.

Bản này được viết lại ngày 2026-12-20 cho khớp với `research.md` đã hợp nhất (các phần "cập nhật sau review" cũ đã
được gộp vào đúng chỗ, không còn phần nào ghi đè phần nào).

---

## Phần A — Đề bài (Moviq Connect, Fullstack Engineer Assessment)

Email: "MOVIQ CONNECT | BÀI ĐÁNH GIÁ NĂNG LỰC – FULLSTACK ENGINEER", gửi ngày 2026-12-19 từ
tuyendung@moviq.media, kèm file `[Moviq] Fullstack-Engineer-Assessment.pdf`.

### Lưu ý chung trong email
- Được tự do dùng AI và các công cụ hỗ trợ lập trình.
- Họ đánh giá **tư duy, cách chọn giải pháp và chất lượng sản phẩm** cao hơn số lượng tính năng.
- Phải gửi đủ bài làm, mã nguồn và README theo hướng dẫn.
- Họ tìm người có tư duy hệ thống, tinh thần ownership, biết dùng AI hiệu quả.

### Part 1 — Câu hỏi viết
Trả lời bằng lời của mình, dựa trên dự án hoặc tình huống thật. Ngắn và cụ thể (khoảng 3–6 câu mỗi câu):
1. Kể một lần yêu cầu không rõ ràng. Bạn đã làm gì?
2. Kể một lần code do AI sinh ra bị sai hoặc rủi ro. Bạn phát hiện thế nào và xử lý ra sao?
3. Lần nhanh nhất bạn ship một thứ thật là khi nào? Bạn đã chọn bỏ qua hoặc hoãn những gì?
4. Làm sao giữ chất lượng cao khi AI giúp sinh rất nhiều code rất nhanh?

Kèm link GitHub, portfolio hoặc sản phẩm đã ship. Nếu dự án là private thì mô tả ngắn đã làm gì và vai trò.
→ Bản nháp: `docs/PART1_ANSWERS.md`.

### Part 2 — Bài làm về nhà: "Seats", app đăng ký sự kiện nhỏ
**Mô tả:** Người tổ chức tạo sự kiện có số chỗ giới hạn, người tham dự đăng ký. Khi sự kiện đầy, người
đăng ký mới vào danh sách chờ (waitlist). Khi có người hủy, người đầu tiên trong danh sách chờ được
**tự động** đôn lên.

App phải có:
- **Tạo sự kiện:** tiêu đề, ngày giờ, sức chứa (capacity).
- **Trang sự kiện:** thông tin sự kiện, số chỗ còn lại, danh sách người tham dự và danh sách chờ.
- **Đăng ký:** người tham dự nhập tên và email. Còn chỗ thì được xác nhận (confirmed), hết chỗ thì vào
  danh sách chờ và thấy vị trí của mình.
- **Hủy:** người tham dự hủy chỗ của mình, người đầu danh sách chờ được đôn lên tự động.

Lưu ý quan trọng:
- Một số chi tiết cố ý để mở. Tự đưa ra giả định hợp lý và ghi lại.
- Có thể email hỏi họ; hỏi câu hay là điểm cộng. Nếu họ chưa trả lời kịp thì tự giả định và ghi chú.
- Tự chọn tech stack mạnh nhất của mình và hợp với bài toán.
- **Thời gian: không quá 3 giờ.** Họ muốn một kết quả nhỏ, chạy được, cân nhắc kỹ, hơn là nhiều tính năng.
- Viết một vài test ở chỗ quan trọng nhất và giải thích vì sao chọn chúng.
- Dùng AI thoải mái, nhưng bạn chịu trách nhiệm về kết quả cuối, kể cả tính đúng và bảo mật.
- Xong sớm thì có thể thêm **một** tính năng tùy chọn và giải thích lý do. Không thêm cũng được.

### Phải nộp
1. **App chạy được:** chạy bằng một lệnh (vd `docker compose up` hoặc `npm run dev`) hoặc deploy có link. Kèm seed data.
2. **Mã nguồn** trong Git repo (link GitHub hoặc file zip), lịch sử commit dễ đọc.
3. **README** gồm: cách cài và chạy; các giả định; các quyết định chính và đánh đổi (vì sao); cái gì
   chưa làm và sẽ làm gì nếu có thêm thời gian; khoảng thời gian thực tế đã dùng.
4. **Ghi chú dùng AI** (trong README): 2–3 lần bạn bác bỏ, sửa hoặc thay đổi lớn cái AI đưa ra — AI gợi ý
   gì, vì sao sai/chưa đủ tốt, bạn làm gì thay thế. Kể cả những chỗ bạn không tin và tự kiểm tra lại.
5. **Câu trả lời Part 1**, trong README hoặc file riêng.

---

## Phần B — Các quyết định của bạn (2026-12-19, bổ sung 2026-12-20)

| Chủ đề | Quyết định |
|---|---|
| Stack | NestJS 11 + PostgreSQL 16 + Redis 7 (API), React 18 + Vite (web), chạy bằng `docker compose up --build` |
| Kiến trúc | Modular monolith: một tiến trình `api` (HTTP) và một tiến trình `worker` (relay outbox, consumer, job định kỳ) cùng codebase, **không** microservice |
| Code | Clean code, clean architecture (domain / application / infrastructure / web); dependency-cruiser bắt vi phạm |
| Auth | JWT HS256 đơn giản (12 giờ): email + mật khẩu (bcrypt), bearer token, thu hồi được bằng `token_version` |
| Vai trò | `USER` (tổ chức + tham dự) và `ADMIN` (trang admin) |
| Idempotency | Bắt buộc `Idempotency-Key` cho tạo sự kiện, đăng ký, hủy và mọi thao tác ghi của admin |
| Sự kiện | Transactional outbox + worker relay + consumer idempotent |
| Cache | Redis cache-aside, DB là nguồn sự thật duy nhất, dữ liệu mới trong ≤ 5 giây |
| Truy cập dữ liệu | **Không SQL thô** ở bất kỳ đâu ngoài file migration; mọi thứ qua MikroORM (R§20) |
| Test | Unit + integration + e2e (en và vi) + stress test k6; coverage ≥ 95%, dưới ngưỡng là build fail |
| Rule cơ bản | Chọn theo chuẩn phổ biến, ghi lại, không hỏi |
| Hỏi Moviq | Không email hỏi; ghi giả định vào README |
| Nộp | GitHub public + docker compose |
| Tính năng thêm (một) | Màn hình cho người tổ chức: danh sách có email + lịch sử đôn chỗ |
| Kiểm tra dữ liệu nhập | name 1–100, email ≤ 254 đúng định dạng, mật khẩu 8–72 byte, title 1–200, capacity số nguyên 1–100.000 |
| Ngôn ngữ | English (mặc định) + Tiếng Việt |

### Vì sao không cần microservice
Luật quan trọng nhất: **số người confirmed không bao giờ vượt capacity**, và **mỗi chỗ trống đôn đúng một
người**. Việc hủy và việc đôn chỗ phải nằm trong **cùng một transaction** của database. Nếu tách Event và
Registration ra hai service thì phải dùng saga hoặc distributed lock, phức tạp hơn nhiều mà không được lợi
gì. Thay vào đó: một monolith chia module rõ ràng (identity, events, notifications, admin). Các module chỉ nói
chuyện qua port hoặc qua event của outbox, nên sau này muốn tách notifications ra service riêng thì chỉ
cần đổi adapter gửi event.

### Khác với đề bài: tài khoản thay vì gõ tên và email
Đề bài nói người tham dự "nhập tên và email". Ở đây mỗi người tham dự có tài khoản; form đăng ký hiện tên và email
lấy từ tài khoản, không sửa được. Lý do: cần biết ai đang hủy, chặn một người có hai chỗ, và hiện thông báo đúng người.
README ghi rõ điểm khác này.

---

## Phần C — Tài khoản và quyền

- **Đăng ký** `POST /auth/register`: tên (1–100, bỏ khoảng trắng đầu cuối), email (≤ 254, đúng định dạng, duy nhất,
  không phân biệt hoa thường), mật khẩu 8–72 **byte** UTF-8 (mật khẩu tiếng Việt có dấu có thể ít hơn 72 chữ), lưu hash
  bcrypt cost 10. Email đã có → 409 `EMAIL_TAKEN`. Thành công → 201 `{token, user}` và đã đăng nhập.
- **Đăng nhập** `POST /auth/login`: đúng → 200 `{token, user, mustChangePassword}`. Sai email hoặc mật khẩu → 401
  `INVALID_CREDENTIALS` (cùng nội dung và cùng thời gian bcrypt cho email không tồn tại, để không lộ email nào có tài
  khoản). `ACCOUNT_DISABLED` (403) chỉ báo sau khi mật khẩu đúng. Người đã xóa (DELETED) không đăng nhập được.
- **Chống dò mật khẩu**: đếm lần sai theo `(ip, sha256(email))`: 5 lần / 15 phút → 429 `TOO_MANY_ATTEMPTS` (kể cả khi
  nhập đúng lúc đang bị khóa); tổng theo email 50 lần / 15 phút → chỉ làm chậm 1 giây mỗi lần, không từ chối;
  đăng nhập thành công thì xóa bộ đếm `(ip, email)`. `POST /me/password` sai 5 lần / 15 phút → 429 `TOO_MANY_ATTEMPTS`.
- **Vai trò**: `USER` và `ADMIN`. Mọi người dùng vừa tổ chức vừa tham dự. `/admin/*` chỉ cho `ADMIN` (chưa đăng nhập →
  401, `USER` → 403), kiểm tra ở server.
- **Token**: JWT HS256, 12 giờ, claim `sub, role, tv, exp`. `JWT_SECRET` ≥ 32 ký tự, kiểm tra khi khởi động (thiếu
  thì tiến trình thoát). `token_version` (`tv`) tăng 1 khi: disable, delete, đổi mật khẩu, admin đặt lại mật khẩu, đổi
  vai trò, `POST /me/logout-all`. (Quyết định D2: `enable` cũng tăng `token_version`.) Token có `tv` khác bản trong DB
  hoặc user không còn ACTIVE → 401 `UNAUTHENTICATED` ở request kế tiếp.
- **Route công khai** có gửi token thì token vẫn được kiểm tra (sai/hết hạn → 401), trừ `/auth/*` bỏ qua header
  `Authorization` (token hết hạn không chặn được việc đăng nhập lại).
- **Đổi mật khẩu bắt buộc**: admin tạo user hoặc đặt lại mật khẩu thì `must_change_password = true`; khi đó mọi route
  cần đăng nhập, trừ `GET /me`, `PATCH /me/preferences`, `POST /me/password`, trả 403 `PASSWORD_CHANGE_REQUIRED`.
  `POST /me/password` thành công xóa cờ trong cùng transaction và trả token mới (các token cũ bị thu hồi).
- **Đăng xuất**: đăng xuất thường chỉ bỏ token ở trình duyệt, token vẫn sống đến hết 12 giờ. "Đăng xuất mọi nơi"
  (`POST /me/logout-all`, 204) mới thu hồi trên server.
- Web lưu token trong `localStorage` (đánh đổi ghi trong README: đơn giản nhưng XSS đọc được; có CSP chặn).

---

## Phần D — Sự kiện và chỗ ngồi (luật cốt lõi)

### D1. Tạo sự kiện `POST /events` (đăng nhập, cần Idempotency-Key)
- title 1–200, `startsAt` ISO-8601 có offset, phải ở tương lai và không quá 2 năm; capacity số nguyên 1–100.000.
- Quá khứ → 400 `START_IN_PAST`; sai định dạng → 400 `VALIDATION_FAILED` (kèm `fields[]`).
- Người tạo là organizer. **Organizer không sửa, không xóa** sự kiện của mình; chỉ admin sửa / hủy.
- Giao dịch tạo sự kiện cũng kiểm tra lại người gọi (xem D5, "kiểm tra lại người thao tác"); user đang bị vô hiệu hóa
  đúng lúc đó không tạo được (D13).

### D2. Trang sự kiện (ai cũng xem được)
- `GET /events` (sự kiện SCHEDULED chưa bắt đầu, phân trang `cursor`/`limit`), `GET /events/:id` (chi tiết, `seatsLeft`,
  `confirmedCount`, `waitlistCount`, `status`, `started`, `organizerName`, `version`; `ETag`, trả 304 khi không đổi),
  `GET /events/:id/attendees` (chỉ tên, theo thời điểm confirmed), `GET /events/:id/waitlist` (tên + vị trí, theo `seq`),
  `GET /events/:id/me` (trạng thái của tôi: `{status, position?}` hoặc `{status: null}`).
- **Số chỗ còn lại = capacity − confirmed_count.** Trang công khai **không bao giờ hiện email**.
- Sự kiện đã hủy hiện "This event was cancelled" và không có nút đăng ký. Không tìm thấy → 404 `NOT_FOUND`.
- Người tổ chức bị disable hoặc xóa thì sự kiện và người tham dự giữ nguyên; tên người tổ chức đã xóa hiện nhãn
  "Người dùng đã xóa" (API trả `name: null, deleted: true`, web dịch nhãn).

### D3. Đăng ký `POST /events/:id/registrations` (đăng nhập, cần Idempotency-Key)
Form hiện tên và email lấy từ tài khoản (không sửa được). Trong transaction, đã khóa dòng `event`, theo thứ tự:
1. Sự kiện không tồn tại → 404 `NOT_FOUND`.
2. Sự kiện đã hủy → 409 `EVENT_CANCELLED`.
3. Đã bắt đầu (`now() >= starts_at`) → 409 `EVENT_STARTED`.
4. Người này đã có chỗ đang hoạt động (CONFIRMED hoặc WAITLISTED) → **không tạo chỗ thứ hai**, trả 200
   `{..., alreadySignedUp: true}` với trạng thái hiện tại.
5. Lấy `seq = next_seq++`. **CONFIRMED khi và chỉ khi `confirmed_count < capacity` VÀ `waitlist_count = 0`**; ngược lại
   WAITLISTED. Nghĩa là còn người đang chờ thì người mới luôn vào hàng chờ, kể cả khi vừa có chỗ trống (không chen hàng).
6. `version + 1`; ghi outbox `RegistrationConfirmed` hoặc `RegistrationWaitlisted`; trả 201 `{status, position?, version}`.

**Vị trí hàng chờ** không lưu, tính: `1 + số dòng WAITLISTED của cùng sự kiện có seq nhỏ hơn seq của mình`. Người phía
trước rời đi thì vị trí tự lùi lên. Hàng chờ phân trang theo `seq`.

### D4. Hủy chỗ và đôn chỗ
**Hủy của mình** `DELETE /events/:id/registrations/me` (đăng nhập, cần Idempotency-Key); **admin gỡ người** `DELETE
/admin/events/:id/registrations/:registrationId`; **consumer xóa user** cũng dùng cùng một thao tác "giải phóng chỗ". Trong
transaction, đã khóa dòng event:
1. Tải registration bằng `WHERE id = ? AND event_id = ?` (không có → 404 `NOT_FOUND`).
2. Sự kiện đã hủy → `EVENT_CANCELLED`; đã bắt đầu → `EVENT_STARTED`.
3. Registration đã CANCELLED (hoặc người này không có chỗ) → 404 `NOT_SIGNED_UP` (không đôn hai lần).
4. Đặt CANCELLED, ghi `cancelled_by` = `SELF` | `ADMIN` | `USER_DELETED` | `EVENT_CANCELLED`.
5. Nếu đang **CONFIRMED**: `confirmed_count − 1` rồi **promote(1)**. Nếu đang **WAITLISTED**: `waitlist_count − 1`,
   không ai được đôn, người sau tự lên một bậc.
6. Trả 200 `{cancelled: true, promotedName, version}`. Hủy xong có thể đăng ký lại: là dòng mới, `seq` mới, đứng cuối.

**promote(n)** (đã khóa event; mỗi transaction tối đa **50** người):
- Chọn ứng viên là các dòng WAITLISTED tiếp theo theo `seq` (tối đa n + 50) **trước** khi khóa user, rồi khóa cùng lô user.
- Duyệt theo `seq`: user **DELETED** → hủy dòng đó (`USER_DELETED`, `waitlist_count − 1`) và lấy người kế; user ACTIVE
  **hoặc DISABLED** (quy tắc C20) → CONFIRMED, ghi `confirmed_at`, ghi một dòng `promotion` (lý do `CANCEL` |
  `ADMIN_REMOVE` | `USER_DELETED` | `CAPACITY_INCREASE` | `SWEEPER`; `freed_by_registration_id` chỉ null với
  `CAPACITY_INCREASE` và `SWEEPER`), cập nhật bộ đếm, ghi outbox `RegistrationPromoted`.
- Dừng sau n lần đôn hoặc hết ngân sách dòng. Chỗ trống còn thừa mà vẫn có người chờ (ví dụ có hơn 50 người DELETED ở
  đầu hàng, hoặc tăng capacity quá 50) do **job promotion sweeper** xử lý: mỗi 10 giây quét các sự kiện
  `waitlist_count > 0 AND confirmed_count < capacity AND status = 'SCHEDULED' AND starts_at > now()`, promote(50) mỗi sự
  kiện, mỗi sự kiện một transaction riêng.
- Bất biến: `waitlist_count > 0 ⇒ confirmed_count = capacity`, ngoại trừ tối đa một chu kỳ sweeper (10 giây) sau một lần
  đôn bị giới hạn. Trong khoảng đó đăng ký mới vẫn vào hàng chờ (luật D3.5), nên không ai chen được vào các chỗ đó.

**Ví dụ** — sự kiện capacity 2:
| Bước | Hành động | Kết quả |
|---|---|---|
| 1 | An đăng ký | An: Confirmed (còn 1 chỗ) |
| 2 | Bình đăng ký | Bình: Confirmed (còn 0 chỗ) |
| 3 | Chi đăng ký | Chi: Waitlist #1 |
| 4 | Dũng đăng ký | Dũng: Waitlist #2 |
| 5 | An hủy | An: Cancelled; **Chi → Confirmed** (tự động); Dũng → Waitlist #1; lịch sử đôn: "Chi được đôn vì An hủy" |
| 6 | Dũng hủy | Dũng: Cancelled; không ai được đôn |
| 7 | An đăng ký lại | An: Waitlist #1 (vì vẫn hết chỗ) |

### D5. Nhiều người bấm cùng lúc: khóa, thứ tự khóa, kiểm tra lại người thao tác (R§4)
- Mức cô lập READ COMMITTED + khóa tường minh qua ORM (không SQL thô). Pool ghi mở kết nối với `lock_timeout = 5s`,
  `statement_timeout = 15s`, `idle_in_transaction_session_timeout = 20s` (đổi được bằng env `LOCK_TIMEOUT_MS`,
  `STATEMENT_TIMEOUT_MS`, test rút ngắn).
- Dòng `event` giữ sẵn `confirmed_count`, `waitlist_count`, `next_seq` nên khi giữ khóa chỉ đọc 1 dòng và ghi vài dòng,
  khóa giữ rất ngắn. Các sự kiện khác nhau không chặn nhau.
- **Thứ tự khóa toàn cục (R§4)**: dòng `event` (id tăng dần) → dòng `registration` (id tăng dần) → dòng `app_user` (id
  tăng dần, `FOR SHARE` hoặc `FOR UPDATE`) → insert. Không bao giờ khóa `app_user` trước `event` trong cùng một
  transaction. Transaction chỉ động đến user (disable, delete, reset) không khóa event.
- **Một lô khóa user cho mỗi transaction**: transaction tính trước tập user cần khóa (người thao tác, user đích, ứng viên
  đôn, và mọi admin khi áp dụng luật "admin cuối cùng"), rồi khóa cả tập bằng một câu `ORDER BY id`. Không khóa hai lần,
  không nâng cấp khóa, nên khóa user không bao giờ deadlock.
- **Kiểm tra lại người thao tác (actor re-check)**: mọi transaction ghi đưa người gọi vào lô khóa user và yêu cầu
  `status = ACTIVE`, `token_version = tv` trong token, và với thao tác admin thì `role = ADMIN`; không thì 401
  `UNAUTHENTICATED`. Quy tắc dùng chung ở `api/src/shared/application/actor-check.ts` (D12). **Kiểm tra lại user đích**
  (admin thêm người, organizer khi admin tạo sự kiện): phải ACTIVE, nằm trong cùng lô khóa, không thì 409
  `USER_NOT_ACTIVE`.
- Lỗi `40P01` (deadlock) → thử lại cả transaction một lần, vẫn lỗi → 503 `BUSY_RETRY`. `55P03` (hết hạn chờ khóa),
  `57014` (quá `statement_timeout`), hết connection trong pool → 503 `BUSY_RETRY` + `Retry-After: 1`, và claim
  idempotency được nhả.
- Database là lớp bảo vệ cuối: `CHECK (confirmed_count BETWEEN 0 AND capacity)`, `CHECK (waitlist_count >= 0)`, unique
  index một phần `(event_id, user_id) WHERE status <> 'CANCELLED'`, unique `(event_id, seq)`.
- Pool mỗi `api`: ghi 20, đọc 10, chờ lấy connection 10 giây; mỗi `api` chỉ cho tối đa 8 request/sự kiện cùng chờ (xem F).
  Postgres `max_connections = 150`.
- Vì sao không optimistic locking cho chỗ ngồi: 2.000 người cùng sửa một dòng thì gần như ai cũng bị "version đã đổi"
  → retry storm, tải tăng, thứ tự không công bằng. Với bộ đếm nóng, chuẩn là khóa dòng (pessimistic) + transaction ngắn.
  Optimistic (`If-Match`) chỉ dùng cho admin sửa chi tiết, ít tranh chấp (Phần G).

### D6. Màn hình organizer (tính năng thêm duy nhất)
`GET /events/:id/manage?list=attendees|waitlist|promotions`: chỉ organizer hoặc admin; người khác → 403
`NOT_EVENT_OWNER`. Hiện người tham dự và hàng chờ **kèm email** và lịch sử đôn chỗ (ai được đôn, nhờ ai hủy, lúc nào).
Người dùng đã xóa hiện `name: null, deleted: true` và email là giá trị ẩn danh đã lưu (D9). `Cache-Control: no-store`.

---

## Phần E — Idempotency (Idempotency-Key kiểu Stripe, R§5)

**Vấn đề:** mạng chập chờn, bấm hai lần, trình duyệt tự gửi lại → không được tạo hai sự kiện hay hủy hai lần.

- **Bắt buộc** header `Idempotency-Key` (1–255 ký tự ASCII nhìn thấy được) cho: `POST /events`, đăng ký, hủy, và mọi
  thao tác ghi của admin (trừ export, vốn là GET). Thiếu → 400 `IDEMPOTENCY_KEY_REQUIRED`. Khóa bắt đầu bằng `bulk:` →
  400 `VALIDATION_FAILED`. **Không** áp dụng cho register, login, `/me/*` (hành vi tự nhiên: đăng ký lại → `EMAIL_TAKEN`;
  đổi mật khẩu gửi lại với mật khẩu cũ → `INVALID_CURRENT_PASSWORD`, rủi ro đã ghi nhận).
- Phạm vi `(user_id, key)`. Dấu vân tay = HMAC-SHA256 (bí mật `IDEMPOTENCY_HMAC_SECRET`) của method, route template,
  path param, query chuẩn hóa, body chuẩn hóa, `If-Match`.
- Web tạo khóa mới (`crypto.randomUUID()`) cho mỗi hành động; gửi lại cùng hành động thì dùng **lại** khóa cũ; nút bị
  khóa lúc chờ.

**Luồng trong `CommandRunner`** (không phải interceptor, để "kiểm tra dữ liệu trước khi claim" luôn đúng):
1. Validate DTO trước. Body sai → 400, **không** claim (sửa body rồi gửi lại với khóa cũ được).
2. **Tra replay** (chỉ đọc): khóa đã COMPLETED và chưa hết hạn → cùng dấu vân tay: trả **nguyên** kết quả đã lưu kèm
   `Idempotent-Replayed: true`; dấu vân tay khác → 422 `IDEMPOTENCY_KEY_MISMATCH`. Replay không cần xếp hàng.
3. **Admission** (đăng ký, hủy, thao tác ghế của admin): hàng đợi FIFO theo sự kiện, 8 người giữ chỗ mỗi `api`, chờ ≤ 10
   giây, quá thì 503 `BUSY_RETRY` (chưa claim gì). Trong lúc chờ, bộ nhớ giữ yêu cầu chứ không giữ connection DB.
4. **Claim**: `INSERT … ON CONFLICT DO NOTHING` dòng `IN_PROGRESS` với `lease_token` mới, `locked_until = now + 60s`
   (`IDEMPOTENCY_LEASE_MS`). Nếu đã tồn tại: COMPLETED → replay/422; IN_PROGRESS còn hạn → 409
   `IDEMPOTENCY_IN_PROGRESS` + `Retry-After: 1`; hết hạn → request mới tiếp quản bằng `UPDATE … WHERE lease_token = cũ`;
   dòng biến mất giữa chừng → lặp lại tối đa 3 lần.
5. **Transaction nghiệp vụ** kết thúc bằng `UPDATE idempotency_key SET status='COMPLETED', response_status,
   response_body WHERE lease_token = của mình AND status = 'IN_PROGRESS'`. **0 dòng → rollback cả transaction nghiệp vụ**,
   rồi trả kết quả đã lưu hoặc 409. Vì vậy request mất lease không bao giờ commit được hiệu ứng.
6. Sau commit không gì được đổi câu trả lời; phần sau commit (cache, generation) làm best-effort, chỉ ghi log. Khóa đã
   COMMIT không bao giờ bị xóa, kể cả khi dựng response lỗi hoặc mất ack của COMMIT (việc nhả khóa chỉ áp dụng khi còn
   `IN_PROGRESS`).
7. **Lỗi nghiệp vụ** (4xx từ use case, trừ 401): transaction nghiệp vụ rollback, rồi lưu câu trả lời lỗi vào khóa bằng
   một transaction ngắn → gửi lại nhận đúng lỗi đó. Nếu lưu thất bại thì xóa claim; xóa cũng thất bại thì hết hạn cùng
   lease (≤ 60 giây, rủi ro ghi nhận). Mọi lối thoát khác trước commit (401 từ actor re-check, 503, 500) xóa claim có
   điều kiện `lease_token = mine AND status = 'IN_PROGRESS'`.
8. Response lưu chỉ chứa **id**, không có tên/email; replay tra lại tên từ DB. Replay trả kết quả **của lúc đó** (ví dụ
   vị trí hàng chờ khi ấy); web luôn tải lại trang sau mỗi hành động với `?minVersion=N`.
9. **Bulk**: một claim ngoài (dấu vân tay theo action và danh sách id đã sắp xếp, loại trùng), mỗi mục chạy transaction
   riêng với khóa con `bulk:` + sha256(...); kết quả từng mục đúng bằng câu trả lời của route đơn. Lỗi tạm thời ở một mục
   (503/500/401) dừng cả lượt: các mục đã xong giữ nguyên, claim ngoài bị xóa, trả 503 `BUSY_RETRY`; gửi lại cùng khóa
   thì phát lại các mục đã xong và chạy tiếp phần còn lại. Request bulk gia hạn lease mỗi 10 giây.
10. Khóa hết hạn sau 24 giờ; job dọn dẹp mỗi giờ xóa các dòng `expires_at < now()` không còn lease.

---

## Phần F — Transactional outbox (R§7)

**Vấn đề:** sau khi đăng ký phải gửi thông báo; gửi trong request thì DB rollback mà thông báo đã đi, hoặc DB commit mà
gửi lỗi nên mất thông báo.

**Ghi (trong transaction nghiệp vụ):** một dòng `outbox_event` (loại, aggregate, `payload {v:1, data, meta{correlationId,
aggregateVersion}}`, `occurred_at`, `pending_deliveries`) cộng **một dòng `outbox_delivery` cho mỗi consumer đăng ký**.
Payload chỉ chứa id, version, mã; **không** có tên, email, mật khẩu; `last_error` được cắt ngắn và lọc tương tự.

**Đăng ký consumer** (tĩnh, `api/src/shared/application/subscriptions.ts`):
| Loại event | notifications | cache-invalidator | user-deletion |
|---|---|---|---|
| `EventCreated`, `EventUpdated`, `EventCancelled` | – | có | – |
| `RegistrationConfirmed`, `RegistrationWaitlisted`, `RegistrationPromoted` | có | có | – |
| `RegistrationCancelled` (lý do ADMIN hoặc EVENT_CANCELLED) | có | có | – |
| `RegistrationCancelled` (lý do SELF hoặc USER_DELETED) | – | có | – |
| `UserUpdated` (đổi name, email, role, status, token_version) | – | có | – |
| `UserDeleted` | – | có | có |

**Relay** (mỗi consumer một vòng lặp trong mỗi worker, 2 worker):
- Lấy tối đa 100 delivery (20 với `user-deletion`) chưa giao, chưa chết, `available_at <= now()`, bằng `FOR UPDATE SKIP
  LOCKED`, đặt `available_at = now + 60s` (lease) và `lease_token` mới, commit; rồi giao từng cái **ngoài transaction**.
  Ngay trước mỗi lần giao, lease được gia hạn; 0 dòng → bỏ qua. Ack/lỗi/chết đều thêm `AND lease_token = mine`, nên relay
  đã mất lease không ghi được gì. Một lần giao phải xong trong 30 giây; `user-deletion` xử lý tối đa 50 dòng mỗi lần giao rồi
  trả "continue" (delivery được cấp lease lại ngay, `attempts` giữ nguyên). Nhận đủ lô thì lặp ngay, không thì chờ 250 ms.
- Không có thứ tự theo aggregate: mọi consumer chịu được đảo thứ tự (thông báo sắp theo `occurred_at`, ghi cache có
  version, `user-deletion` đọc lại trạng thái).
- **Ack** (một transaction): `UPDATE outbox_delivery SET delivered_at … WHERE delivered_at IS NULL AND dead_at IS NULL`;
  chỉ khi có 1 dòng thì mới `pending_deliveries − 1` và đặt `done_at` khi về 0. Ack thứ hai đến muộn bị bỏ qua; khóa dòng
  làm cho `done_at` được đặt đúng một lần.
- **Lỗi**: `attempts + 1`, ghi `last_error`, `available_at = now + min(2^attempts giây, 5 phút)`. **Chết** (`dead_at`,
  vẫn tính là xong trong `pending_deliveries`): `notifications` sau 8 lần; `cache-invalidator` và `user-deletion` sau 24
  giờ lỗi liên tục. Dòng chết hiện ở `/admin/health` và `/admin/outbox`.
- **Admin retry** `POST /admin/outbox/:outboxId/:consumer/retry`: chỉ khi delivery đã chết; xóa `dead_at`, `attempts`,
  đặt `available_at = now`, `pending_deliveries + 1`, `done_at = NULL`, ghi audit; không phải dòng chết → 409
  `NOT_FAILED`.
- **Inbox** chỉ cho `notifications` (tác dụng chỉ ghi DB): trong một transaction ghi `inbox(consumer, outbox_id)` rồi tạo
  thông báo; trùng thì bỏ qua → một event giao hai lần vẫn chỉ ra **một** thông báo (at-least-once + idempotent consumer).
  `cache-invalidator` và `user-deletion` tự idempotent.
- **Consumer `user-deletion`**: lật từng trang 50 dòng CONFIRMED/WAITLISTED của user ở sự kiện chưa bắt đầu; mỗi dòng một
  transaction qua "giải phóng chỗ" (kiểm tra lại giờ bắt đầu khi giữ khóa, đã bắt đầu → bỏ qua; đã CANCELLED → bỏ qua).
- **Job định kỳ** (`api/src/worker/scheduler.ts`): mỗi lần chạy giành dòng `job_lease` bằng cập nhật có điều kiện (hết
  hạn → thành chủ, `lease_token` mới, hạn 30 giây; 0 dòng → bỏ lượt), gia hạn mỗi 10 giây, nhả khi xong; mỗi worker còn có
  cờ "đang chạy" cho từng job. Mất lease → job nhận tín hiệu dừng sau transaction hiện tại. Các job: promotion sweeper
  (10 giây), dọn outbox (hằng giờ: `done_at` > 7 ngày và không có delivery chết; xóa kèm delivery và inbox),
  dọn idempotency (hằng giờ), dọn thông báo (hằng ngày, > 90 ngày).

---

## Phần G — Sửa/hủy sự kiện, vô hiệu hóa/xóa người dùng (admin)

### G1. Sửa sự kiện `PATCH /admin/events/:id`
- Cần `If-Match` = `details_version` (`"n"` hoặc `W/"n"`). Thứ tự kiểm tra: 404 → 428 `PRECONDITION_REQUIRED` (thiếu
  `If-Match`) → 412 `VERSION_CONFLICT` (đã bị người khác sửa) → lỗi nghiệp vụ 409. Body có ≥ 1 trường trong
  `{title, startsAt, capacity}`.
- `details_version` chỉ tăng khi đổi title / start / capacity / status, còn `version` tăng với mọi thay đổi (cả ghế).
  Vì vậy có người đăng ký trong lúc admin mở form **không** gây 412 giả (CT-10).
- Thứ tự kiểm tra sự kiện: không tồn tại → `EVENT_CANCELLED` → `EVENT_STARTED`. `startsAt` quá khứ → 400 `START_IN_PAST`.
- **Giảm capacity** xuống dưới `confirmed_count` → 409 `CAPACITY_BELOW_CONFIRMED` (`params.confirmed`); không bao giờ âm
  thầm bỏ chỗ đã confirmed. **Tăng capacity** → promote(min(chênh lệch, 50)) trong cùng transaction, phần còn lại do sweeper.
  Trả `{event, promotedUserIds, promotedNames}`. Ví dụ: capacity 10 → 12 với 3 người chờ → 2 người đầu được đôn ngay.

### G2. Hủy sự kiện `POST /admin/events/:id/cancel` (và `POST /admin/events/bulk-cancel`, 1–50 id)
- Đã hủy → `EVENT_CANCELLED`; đã bắt đầu → `EVENT_STARTED`. Đặt CANCELLED, mọi dòng đang hoạt động thành CANCELLED
  (`cancelled_by = EVENT_CANCELLED`) bằng một lệnh, bộ đếm về 0, outbox `EventCancelled` + một
  `RegistrationCancelled{reason: EVENT_CANCELLED}` cho **mỗi** registration (D5: vòng lặp qua ORM, không `INSERT … SELECT`).
- Mọi người tham dự được thông báo `EVENT_CANCELLED`. Đăng ký đang chờ khóa trên sự kiện đó nhận 503, thử lại rồi nhận
  `EVENT_CANCELLED`. Hủy là xóa mềm: sự kiện và lịch sử giữ lại (FR-016, FR-018).

### G3. Admin thêm / gỡ người tham dự
- **Thêm** `POST /admin/events/:id/registrations {userId}`: user phải tồn tại (404) và ACTIVE (409 `USER_NOT_ACTIVE`),
  kiểm tra lại trong lô khóa user nên một user vừa bị xóa không thể thành CONFIRMED (CT-27); chạy đúng luật đăng ký (D3);
  đã có chỗ → 409 `ALREADY_SIGNED_UP` (đường admin đổi `alreadySignedUp` thành 409).
- **Gỡ**: "giải phóng chỗ" với `cancelled_by = ADMIN` (D4), có đôn; `bulk-remove` 1–100 registration, mỗi mục đúng như route
  đơn (mục thuộc sự kiện khác → `NOT_FOUND`, mục đã CANCELLED → `NOT_SIGNED_UP`). Người bị gỡ nhận thông báo
  `REMOVED_BY_ADMIN`.

### G4. Người dùng (admin)
- **Tạo** (tên, email, `temporaryPassword`, vai trò; `must_change_password = true`), **sửa** (`If-Match` = `details_version` của
  user: name, email, role), **vô hiệu hóa / kích hoạt**, **đặt lại mật khẩu** (mật khẩu tạm, `token_version + 1`), **xóa**,
  xem đăng ký của user, bulk (disable / enable / delete, 1–100 id), CSV.
- **Disable**: `status = DISABLED`, `token_version + 1` → mọi token đang dùng bị 401 ở request kế. Chỗ của user **giữ
  nguyên** và user vẫn có thể được đôn (quy tắc C20). Disable user đã DISABLED (hay enable user ACTIVE) → 200, không đổi
  gì, không ghi audit. Hành động khác lên user đã DELETED → 409 `USER_DELETED`.
- **Xóa** `DELETE /admin/users/:id` → 202: xóa mềm ngay (`status = DELETED`, `deleted_at`, ẩn danh tên/email, mật khẩu
  thành giá trị không bao giờ khớp (D3), `token_version + 1`), ghi outbox `UserDeleted`; consumer `user-deletion` hủy mọi
  chỗ của họ ở sự kiện chưa bắt đầu (có đôn) trong ≤ 5 giây; chỗ ở sự kiện đã bắt đầu giữ làm lịch sử và hiện "Người dùng đã
  xóa". User đã DELETED → 202, không đổi gì, không audit. Người đã xóa không bao giờ được đôn: gặp trong hàng chờ thì dòng
  đó bị hủy (`USER_DELETED`) và lấy người kế.
- **Bảo vệ**: admin tự disable / xóa / hạ vai trò / đặt lại mật khẩu của mình → 409 `SELF_ACTION` (kiểm tra trước); hành
  động làm số admin ACTIVE còn lại bằng 0 → 409 `LAST_ADMIN` (đếm `role = ADMIN AND status = ACTIVE` trừ đích, mọi dòng
  ADMIN nằm trong lô khóa). Hai admin disable lẫn nhau cùng lúc: một lô khóa theo id, không deadlock (CT-14).
- Phản hồi ghi của admin không chứa email (UI tải lại `GET /admin/users/:id`).

### G5. Dashboard, danh sách, CSV, audit
- Dashboard `GET /admin/dashboard?tz`: user (total — không tính DELETED — active, disabled), sự kiện (upcoming, past,
  cancelled, full, withWaitlist), registration (confirmed, waitlisted), `signupsToday` (theo múi giờ `tz`, mặc định UTC;
  múi giờ sai → 400), 5 sự kiện gần đầy nhất, `outboxPending`, `outboxDead` (D6).
- Danh sách admin phân trang `page` (1–500) và `pageSize` (20|50|100) + `total`; outbox và audit dùng cursor. Mọi sắp
  xếp có `id` làm tiebreak. Lọc ngày: `from` gồm, `to` không gồm. Danh sách user ẩn DELETED trừ khi `status=DELETED`.
  `fillRate` và bộ lọc `full` tính trong code sau truy vấn ORM (D4).
- **CSV** `export.csv`: `text/csv; charset=utf-8` có BOM; ô bắt đầu bằng `= + - @ \t \r` được thêm `'` phía trước (chống công
  thức Excel); quá 50.000 dòng → 413 `EXPORT_TOO_LARGE`; mỗi lần chỉ 1 export mỗi instance (cái thứ hai → 429 `RATE_LIMITED`,
  `Retry-After: 30`); tối đa 120 giây, dừng khi client ngắt; dòng cuối `#END,<số dòng>` để biết file có bị cắt không;
  tiêu đề cột theo `?lang=en|vi` (mặc định `en`; giá trị khác → 400 `VALIDATION_FAILED`, D19).
- **Audit** `GET /admin/audit`: mỗi thao tác admin, mỗi mục của bulk, mỗi lần export (`EXPORT`) một dòng, ghi trong cùng
  transaction với thao tác (riêng `EXPORT` ghi trong transaction ngắn trước khi bắt đầu gửi file). `before`/`after` có
  name và email thay bằng `"<redacted>"`. Bảng chỉ thêm, có trigger chặn UPDATE/DELETE.
- **Health** `GET /admin/health`: db, redis, `redisMemoryPct` (+ cờ báo động từ 80%), outbox pending/dead, theo consumer.
  `GET /health` công khai trả `{status: "ok"}`, 503 `{status: "down"}` nếu DB chết.

---

## Phần H — Thông báo trong app (R§8)

- Loại: `CONFIRMED`, `WAITLISTED` (kèm vị trí), `PROMOTED`, `REMOVED_BY_ADMIN`, `EVENT_CANCELLED`. **Không** có thông báo
  cho tự hủy và cho hủy do xóa user. Không gửi email thật.
- Lưu dạng `message_key` + `params` (tên sự kiện, giờ bắt đầu, vị trí), nên đọc bằng ngôn ngữ hiện tại của người đọc.
  Vị trí được tính lúc ghi thông báo, không phải lúc đăng ký (D8).
- Consumer `notifications` tạo thông báo từ outbox (chống trùng bằng inbox, xem F). Một thông báo lỗi 8 lần thì chết.
- `GET /notifications?cursor&limit` → `{items, unread, nextCursor}`, sắp `(occurred_at desc, id desc)`, có `ETag`; web hỏi
  mỗi 15 giây với `If-None-Match` (304 khi không có gì mới), dừng khi `mustChangePassword`. `POST /notifications/read
  {ids?}`: không có `ids` = đọc hết; 1–100 id; `[]` → 400; id của người khác bị bỏ qua. Giữ thông báo 90 ngày.

---

## Phần I — Cache Redis (cache-aside, DB là nguồn sự thật duy nhất, R§9)

- **Phong bì** `{e: epoch, floor, v, raisedAt, data}`: `floor` là version thấp nhất được phép trả, `v` là version của
  `data`.
- **Đọc**: phong bì có `e = epoch hiện tại` và `v ≥ floor` → mới. `v < floor` (cũ): nếu request không có `minVersion` và
  `now − raisedAt < 2 s` thì trả dữ liệu cũ **kèm ETag đúng version của nó** trong lúc một request duy nhất (single-flight,
  `SET lock NX PX 2000`) làm mới; ngược lại chờ làm mới (≤ 200 ms) hoặc đọc DB. Chưa có → single-flight → đọc DB (snapshot) →
  script Lua `refill` chỉ ghi nếu epoch lúc bắt đầu đọc vẫn còn hiện hành **và** `v mới ≥ floor` và mới hơn dữ liệu đang có.
- **Ghi** (chỉ **sau commit**, không bao giờ trong transaction): script Lua `raise_floor` nâng `floor`, giữ `data` để dùng
  tạm; key chưa có thì ghi phong bì chỉ có floor (TTL 60 s) để reader chậm không refill dữ liệu cũ. Redis từ chối (đầy,
  timeout) → thử `DEL`; thất bại nữa → instance tự đánh dấu "bẩn" và `INCR` epoch ở lần gọi Redis thành công kế tiếp.
  Consumer `cache-invalidator` lặp lại `raise_floor` với `aggregateVersion` (sửa lỗi nếu bước trên bị mất).
- **Epoch** (`seats:v1:epoch`): khi circuit breaker của một instance mở → đóng, hoặc kết nối Redis nối lại, instance
  `INCR` epoch; phong bì của epoch cũ bị coi là chưa có. Redis chết thì breaker đưa mọi lần đọc về DB (timeout 50 ms, mở sau
  5 lần lỗi trong 10 giây, thử lại sau 5 giây): trang vẫn đúng, chỉ chậm hơn.
- **Key** (tiền tố `seats:v1:`, TTL ±10%): `event:{id}` 60 s; `event:{id}:none` 10 s; trang attendees/waitlist theo version
  và "thế hệ tên" 10 s; `events:g{gen}:{cursor}` danh sách 30 s (số ghế lấy từ tóm tắt từng sự kiện); `user:{id}:auth` 60 s —
  **không bao giờ trả dữ liệu cũ** (cũ = chưa có → đọc DB). Bộ đếm `events:gen`, `names:gen`, `epoch` không TTL.
  `events:gen` tăng khi tạo/sửa/hủy sự kiện; `names:gen` tăng khi đổi tên hoặc xóa user.
- **Read-your-writes**: response ghi trả `version` mới; web tải lại với `?minVersion=N`, không bao giờ nhận dữ liệu có
  `v < N`. **Snapshot**: trang sự kiện đọc `event.version` rồi các dòng trong một transaction `REPEATABLE READ READ ONLY`
  trên pool đọc.
- Số ghế **không bao giờ đếm trong Redis**. Redis `maxmemory 256mb`, `noeviction`; cảnh báo ở 80%.
- Lời hứa: sau mọi thay đổi đã commit, mọi người xem thấy dữ liệu mới trong ≤ 5 giây, kể cả trong và sau khi Redis sự cố.
  Rủi ro ghi nhận: một instance vừa thất bại cả `raise_floor` lẫn `DEL` có thể giữ trang cũ đến lần gọi Redis kế tiếp hoặc
  đến khi outbox sửa, tối đa 60 giây (R§17); sau khi Redis hồi phục, lần đọc đầu có thể thấy một bản cũ vì epoch tăng sau
  khi lời gọi đầu trả về (D17).

---

## Phần J — Giới hạn tần suất (rate limit, R§11)

| Luật | Tính theo | Giới hạn (profile `default`) |
|---|---|---|
| nginx `/api` | IP | 20 req/s, burst 40; 50 kết nối |
| App, mọi route | IP | 300 / phút |
| `POST /auth/register` | IP | 5 / 10 phút |
| `POST /auth/login` | IP | 10 / phút (+ luật đăng nhập sai ở Phần C) |
| `POST /events` | user | 10 / phút |
| Đăng ký / hủy | user | 30 / phút |
| Thao tác ghi của admin | user | 60 / phút |
| CSV export | instance | 1 lúc → 429 `RATE_LIMITED`, `Retry-After: 30` |

- Vượt giới hạn → 429 + `Retry-After` + header `RateLimit-*`; web hiện "Quá nhiều yêu cầu, thử lại sau N giây".
- Profile qua env `RATE_LIMIT_PROFILE`: `default`; `test` và `e2e` (mọi giới hạn × 100, luật đăng nhập sai giữ nguyên);
  `load` (× 50); `limits` (giá trị mặc định, dùng cho kịch bản L6). Không đặt = `default`.
- Redis chết → rate limiter **cho qua** (fail-open) và bộ đếm đăng nhập tắt; giới hạn ở nginx vẫn còn (rủi ro ghi nhận).
- nginx cũng ghi đè `X-Forwarded-For`, trả JSON `{code}` cho lỗi do nginx sinh ra (413 `PAYLOAD_TOO_LARGE`, 429
  `RATE_LIMITED`, 502/504 `UNKNOWN_OUTCOME`), giới hạn body 128 kB (ứng dụng chặn 100 kB trước → 413). Chỉ nginx mở cổng
  8080. Sau Docker Desktop mọi trình duyệt có thể chung một IP nên giới hạn theo IP áp cho cả demo.

---

## Phần K — Mã lỗi (một bảng duy nhất, `contracts/api.md`)

Lỗi luôn có dạng `{code, message (tiếng Anh, cho log), params, fields?, requestId}` và header `X-Request-Id` (server tự sinh,
bỏ qua giá trị client gửi). Web dịch `t('errors.' + code, params)` và `t('validation.' + rule, params)`.

| Mã | HTTP | Web làm gì |
|---|---|---|
| `VALIDATION_FAILED` | 400 | hiện `fields[]` dưới ô nhập; lỗi khi tải trang (id sai trong URL) → trang không tìm thấy |
| `INVALID_CURRENT_PASSWORD` | 400 | lỗi ở ô nhập |
| `IDEMPOTENCY_KEY_REQUIRED` | 400 | lỗi lập trình: ghi log, toast |
| `START_IN_PAST` | 400 | lỗi ở ô giờ bắt đầu |
| `UNAUTHENTICATED` | 401 | đăng xuất, sang `/login?returnTo=` (mã duy nhất làm đăng xuất) |
| `INVALID_CREDENTIALS` | 401 | lỗi form đăng nhập |
| `ACCOUNT_DISABLED` | 403 | lỗi form đăng nhập |
| `PASSWORD_CHANGE_REQUIRED` | 403 | sang form đổi mật khẩu ở `/account` |
| `FORBIDDEN`, `NOT_EVENT_OWNER` | 403 | trang Forbidden |
| `NOT_FOUND` | 404 | tải trang → trang không tìm thấy; thao tác → toast + tải lại |
| `NOT_SIGNED_UP` | 404 | toast + tải lại |
| `EMAIL_TAKEN` | 409 | lỗi ở ô email |
| `ALREADY_SIGNED_UP`, `LAST_ADMIN`, `SELF_ACTION`, `USER_NOT_ACTIVE`, `USER_DELETED`, `NOT_FAILED` | 409 | toast với lý do đã dịch |
| `CAPACITY_BELOW_CONFIRMED` | 409 | lỗi ở ô capacity kèm `params.confirmed` |
| `EVENT_STARTED`, `EVENT_CANCELLED` | 409 | toast + tải lại sự kiện |
| `IDEMPOTENCY_IN_PROGRESS` | 409 | gửi lại cùng khóa mỗi 1 giây, tổng 10 giây, rồi toast |
| `VERSION_CONFLICT` | 412 | banner "đã bị người khác sửa" + tải lại form |
| `PAYLOAD_TOO_LARGE` | 413 | toast |
| `EXPORT_TOO_LARGE` | 413 | toast "thu hẹp bộ lọc" |
| `IDEMPOTENCY_KEY_MISMATCH` | 422 | lỗi lập trình: ghi log, toast |
| `PRECONDITION_REQUIRED` | 428 | lỗi lập trình: ghi log, tải lại form |
| `RATE_LIMITED` | 429 | toast kèm số giây từ `Retry-After` |
| `TOO_MANY_ATTEMPTS` | 429 | lỗi form kèm số phút từ `Retry-After` |
| `INTERNAL` | 500 | toast "có lỗi xảy ra" + `requestId` |
| `BUSY_RETRY` | 503 | gửi lại cùng khóa sau `Retry-After` + jitter (tối đa 3), rồi toast |
| `UNKNOWN_OUTCOME` (mã phía client; nginx 502/504) | 502/504 | route có Idempotency-Key: gửi lại cùng khóa (tối đa 3), rồi toast "kiểm tra đăng ký của bạn"; register / login / đổi mật khẩu: toast "kiểm tra tài khoản / thử đăng nhập", không tự gửi lại |

Chính sách tự gửi lại ở web (D10): chỉ với request có Idempotency-Key; chỉ với `BUSY_RETRY` / `UNKNOWN_OUTCOME` (tối đa 3 lần,
theo `Retry-After` + jitter) và `IDEMPOTENCY_IN_PROGRESS` (mỗi 1 giây, tổng 10 giây); mọi giới hạn nằm trong một đối tượng cấu
hình `RETRY_POLICY` (`web/src/api/retry.ts`). Còn lại thì gửi lại bằng tay.

---

## Phần L — Kiến trúc code (clean architecture, R§2)

```
api/src/
  main.ts  worker.ts  migrate.ts  seed.ts
  app.setup.ts          configureApp(app): pipe, filter, guard, trust proxy — dùng chung cho main và test
  shared/    kernel + hạ tầng chung (domain, application, infrastructure, web)
  identity/  đăng ký, đăng nhập, người dùng hiện tại
  events/    sự kiện + đăng ký chỗ
  notifications/  consumer của outbox + API đọc thông báo
  admin/     use case admin, dùng lại domain của identity và events
  worker/    scheduler.ts và các job
Mỗi module: domain/ (thuần TypeScript), application/ (use case một class một execute() + port), infrastructure/
(MikroORM cài đặt port), web/ (controller, DTO).
```
- Chiều phụ thuộc: `web → application → domain`; `infrastructure → application/domain`. Domain chỉ import `domain` và
  `shared/domain`. dependency-cruiser trong `api/test/arch/layers.spec.ts` bắt vi phạm.
- Port: `UnitOfWork`, repository, `Clock`, `IdGenerator`, `PasswordHasher`, `TokenIssuer`, `OutboxWriter`, `Cache`,
  `EventAdmission`. Unit test dùng bản giả trong `api/test/support/fakes/`; integration test dùng Postgres + Redis thật.

**Thứ tự xử lý một request (cố định, R§3)**: nginx (giới hạn IP) → `IpThrottleGuard` → `JwtAuthGuard` (đọc `user:{id}:auth`;
`tv` lớn hơn bản trong cache thì đọc lại DB) → `MustChangePasswordGuard` → `UserThrottleGuard` → `AdminGuard` (cho `/admin/*`) →
`ValidationPipe` (400 `VALIDATION_FAILED`) → controller → `CommandRunner` (tra replay → admission → claim → transaction
nghiệp vụ) → `HttpErrorFilter` (mọi lỗi thành `{code, ...}`). Idempotency và admission nằm trong `CommandRunner`, không phải
interceptor, để "validate trước khi claim" luôn đúng.

```
Web (bấm Sign up, Idempotency-Key = K)
 → nginx → guard: IP, JWT, đổi-mật-khẩu, user throttle → ValidationPipe
 → CommandRunner: replay? → admission (FIFO theo sự kiện) → claim K
 → transaction: khóa event → (registration) → lô khóa user (người gọi + ứng viên)
      actor re-check → luật đăng ký → ghi registration + outbox + delivery + COMPLETED cho K
   commit (COMPLETED 0 dòng → rollback)
 → sau commit: nâng floor cache, tăng generation (best-effort)
 → 201 {status, position, version}
Worker (sau commit): relay lấy delivery → notifications (inbox) / cache-invalidator / user-deletion
```

---

## Phần M — Dữ liệu và migration (R§16, R§20)

| Bảng | Nội dung chính |
|---|---|
| `app_user` | tên, email (duy nhất theo `lower(email)`), `password_hash`, `role`, `status`, `token_version`, `must_change_password`, `preferred_locale`, `details_version`, `version`, `deleted_at` |
| `event` | title, `starts_at`, capacity (1–100.000), `confirmed_count`, `waitlist_count`, `next_seq`, `status`, `cancelled_at`, `version`, `details_version`, `created_by` |
| `registration` | event, user, `status` (CONFIRMED / WAITLISTED / CANCELLED), `seq`, `confirmed_at`, `cancelled_at`, `cancelled_by`, `cancelled_by_user_id` |
| `promotion` | `registration_id` được đôn, `freed_by_registration_id` (null chỉ với CAPACITY_INCREASE / SWEEPER), `reason`, `created_at` |
| `notification` | user, event, `kind`, `message_key`, `params`, `occurred_at`, `read_at` |
| `admin_audit` | actor, `action`, `target_type`, `target_id`, `before`, `after` (name/email là `"<redacted>"`), `request_id`; chỉ thêm |
| `idempotency_key` | `(user_id, key)`, dấu vân tay HMAC, `status`, `lease_token`, `locked_until`, kết quả lưu (chỉ id), hạn 24 giờ |
| `outbox_event` | `type`, payload, `occurred_at`, `pending_deliveries`, `done_at` |
| `outbox_delivery` | `(outbox_id, consumer)`, `attempts`, `available_at`, `lease_token`, `last_error`, `delivered_at`, `dead_at` |
| `inbox` | `(consumer, outbox_id)` — chống xử lý trùng (chỉ `notifications`) |
| `job_lease` | một dòng cho mỗi job định kỳ |

- **Migration**: MikroORM, đặt tên theo thời gian (`Migration20261219000000_init.ts`), đã merge thì không sửa, có `down`,
  sinh từ entity; phần decorator không diễn đạt được (`pg_trgm`, index GIN, index một phần, CHECK, trigger
  `admin_audit_no_change`) thêm tay trong file migration, là **nơi duy nhất có SQL**. Chỉ service một lần `migrate` của
  compose chạy migration; `api` và `worker` không bao giờ chạy. Có test chạy up → down → up. Thay đổi theo kiểu expand →
  migrate → contract.
- **Không SQL thô** ở ngoài migration (R§20): khóa dòng qua `LockMode`, bộ đếm sửa trên entity đã khóa, thay đổi có điều kiện
  (COMPLETED theo `lease_token`, ack, failure) qua `nativeUpdate(where, data)` và đọc số dòng bị ảnh hưởng; khóa job bằng
  dòng `job_lease` thay cho advisory lock.
- **Xóa mềm**: dữ liệu nghiệp vụ không bao giờ xóa cứng (hủy chỗ = đổi trạng thái; hủy sự kiện = `CANCELLED`; xóa user =
  ẩn danh). Chỉ dữ liệu kỹ thuật bị xóa cứng bởi job dọn dẹp (idempotency 24 giờ, outbox đã xong 7 ngày, thông báo 90 ngày).

---

## Phần N — Đa ngôn ngữ (English + Tiếng Việt, R§15)

- Toàn bộ web, gồm admin; mặc định English, thiếu bản dịch thì dùng English. Bộ chuyển ngôn ngữ ở mọi trang.
- Chọn ngôn ngữ: `preferred_locale` của tài khoản nếu có → `localStorage` → trình duyệt (`vi` hoặc `vi-*`) → English.
  Tài khoản chưa chọn (null) thì lần đăng nhập đầu lưu lựa chọn hiện tại một lần. Đổi ngôn ngữ gọi `PATCH /me/preferences`
  (không đổi `details_version`) và không cần tải lại trang.
- Lỗi: server trả mã (`code`), trình duyệt dịch. Ngày giờ và số theo `Intl` của ngôn ngữ đã chọn, múi giờ của người xem
  (`19/12/2026 19:00` kiểu vi; `12/19/2026, 7:00 PM` kiểu en). Thông báo lưu dạng khóa + tham số. CSV: tiêu đề cột theo
  `?lang` (web gửi ngôn ngữ hiện tại).
- Test `web/src/i18n/catalog.spec.ts`: hai bộ bản dịch cùng tập khóa; cú pháp ICU hợp lệ; mọi mã lỗi của server và mọi
  luật validation đều có khóa; mã chỉ có ở client (`UNKNOWN_OUTCOME`) cũng có khóa. Thiếu là build fail.

---

## Phần O — Bảo mật và quan sát

- Mật khẩu hash bcrypt (cost 10, bất đồng bộ, `UV_THREADPOOL_SIZE=8`). Log (pino) che `authorization`, mật khẩu các loại,
  tham số `q` và email trong URL. `Cache-Control: no-store` cho auth, `/me*`, thông báo, `/events/:id/me`, `/manage`,
  `/admin/*`, CSV. Header: CSP `default-src 'self'`, `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options: DENY`.
- Mỗi request có `requestId` (UUIDv7 do server sinh) đi theo vào outbox (`correlationId`) và log; `/admin/health` báo db, cache
  và message nền; dashboard hiện số message chờ/chết.
- Kiểm tra dữ liệu vào: giới hạn ở R§12 (title 1–200, `q` ≤ 100 với ký tự LIKE được escape, `limit` 1–100, `cursor` base64
  không đoán được, `:id` phải là uuid; body > 100 kB → 413 `PAYLOAD_TOO_LARGE`; JSON hỏng → 400; route không có → 404).
- WCAG 2.1 AA cơ bản: ô nhập có nhãn, dùng được bàn phím, focus nhìn thấy, bẫy focus trong hộp thoại, tương phản ≥ 4.5:1.

---

## Phần P — Kiểm thử và chịu tải

**Kiểm thử** (ngưỡng coverage — `docs/COVERAGE.md`): web 95% (lines, branches, functions, statements); api 95% lines / functions
/ statements và **88,5% branches** (lý do: ts-jest `isolatedModules` sinh các nhánh metadata của decorator mà test không chạm
được; quyết định 2026-12-20, D11). Dưới ngưỡng là fail.
- **Unit** (không DB): domain, use case dùng bản giả của port, mapper lỗi, kiến trúc; component React (Vitest).
- **Integration** (Postgres + Redis thật, `docker-compose.test.yml`): repository, khóa dòng, idempotency, outbox relay,
  consumer, cache, migration, HTTP, và **ma trận nhất quán CT-1 … CT-30** (`api/test/int/consistency.int-spec.ts`): đăng ký
  cùng lúc, hủy với đăng ký, admin sửa với đăng ký, xóa user với đôn chỗ, relay trùng, mất lease, Redis sự cố…
- **E2E** (Playwright, toàn bộ stack compose với `docker-compose.e2e.yml`, chạy một lần `E2E_LANG=en` và một lần `vi`).
- Quy trình: thấy test fail trước khi tin nó; không skip test.

Các test quan trọng nhất và lý do:
| Test | Lý do |
|---|---|
| Nhiều người đăng ký cùng lúc cho chỗ cuối → không vượt capacity, vị trí liên tục | lỗi đắt nhất: overbooking |
| Hủy và đăng ký chạy song song → confirmed ≤ capacity, số lần đôn = số chỗ giải phóng | đôn chỗ khi tranh chấp |
| Hủy người confirmed → người đầu hàng chờ được xác nhận; hủy người đang chờ → không ai được đôn | luật cốt lõi |
| Cùng khóa gửi 2 lần / song song / khác body / thiếu khóa | idempotency |
| Rollback thì không có dòng outbox; commit thì có đúng một bộ dòng | outbox nguyên tử |
| Handler lỗi rồi thành công; lỗi nhiều lần thì "chết"; hai relay không giao trùng; một event giao 2 lần → 1 thông báo | relay và consumer idempotent |
| Trang công khai không có email; người lạ xem trang manage → 403; user bị disable → 401 ở request kế (CT-13) | quyền riêng tư và thu hồi |
| Redis sự cố rồi hồi phục → không trả dữ liệu cũ (CT-21, CT-22) | cache nhất quán |
| Kiến trúc: domain không import framework | giữ clean architecture |

**Chịu tải (k6, `scripts/load-run.mjs <kịch bản>`)** — các kịch bản dưới đây đã chạy ngày 2026-12-20, đủ thời lượng, tất cả đạt; số đo thật ghi trong
`docs/LOAD_TEST.md`. Mỗi kịch bản bắt đầu từ DB mới; sau mỗi lượt (khi outbox đã giao hết) `check-invariants` phải báo 0 vi
phạm và `check-cache` 0 sai khác. Các kiểm tra viết bằng TypeScript qua ORM (`api/src/load/`).
| Kịch bản | Tải | Đạt khi |
|---|---|---|
| L1 | 2.000 người đăng ký một sự kiện (capacity 500) trong 1 giây | đúng 500 confirmed, 1.500 chờ với vị trí 1..1.500; mọi request kết thúc 200/201 trong 3 lần thử lại |
| L2 | sau L1: 300 người confirmed hủy, cùng lúc 500 người mới đăng ký | confirmed = 500, số lần đôn = 300, người mới đứng sau hàng chờ cũ |
| L3 | tăng đến 2.000 người trong 10 phút, 50 sự kiện (70% xem, 15% đăng ký, 10% hủy, 5% tạo) | bất biến đúng; không có 5xx ngoài 503 |
| L4 | 1.000 người gửi cùng một lệnh đăng ký 3 lần với một khóa | mỗi người 1 dòng; lần gửi lại có `Idempotent-Replayed` |
| L5 | 2.000 người polling trang sự kiện + thông báo | trang sự kiện p95 < 300 ms; báo tỷ lệ 304 |
| L6 | profile `limits`: 500 lượt đăng nhập trong 10 giây từ 5 IP | vượt giới hạn nhận 429 + `Retry-After` |
| L7 | nằm trong L3 (`check-lag`) | p95 độ trễ outbox < 5 s, 0 delivery chết |
| L8 | 500 người, 30 phút | bộ nhớ API/worker tăng < 10% từ phút 5 đến 30; số connection DB trong ngân sách |
| L9 | L3 + 5 admin: đổi capacity, gỡ người, hủy sự kiện, disable / xóa user, bulk | bất biến đúng; 0 lỗi 412 giả; không 5xx ngoài 503 |

Bất biến kiểm tra sau mỗi lượt: bộ đếm = số dòng; confirmed ≤ capacity; ≤ 1 dòng đang hoạt động cho mỗi `(event, user)`;
`waitlist_count > 0 ⇒ confirmed_count = capacity` (sự kiện chưa bắt đầu); vị trí liên tục; mỗi lần đôn có `freed_by` trỏ tới dòng
CANCELLED (trừ CAPACITY_INCREASE và SWEEPER); không user DELETED nào CONFIRMED ở sự kiện chưa bắt đầu; không delivery nào
chưa giao và chưa chết quá 60 giây; `done_at IS NOT NULL ⇔ pending_deliveries = 0`.

Bottleneck chính đã tính: dòng event "nóng" (giữ khóa ngắn, admission 8/instance/sự kiện), cạn pool (hai pool, timeout),
polling (ETag/304, cache), bcrypt (token tạo sẵn cho tải, JWT 12 giờ), outbox dồn (lô 100, nhiều worker, SKIP LOCKED),
bảng phình (job dọn dẹp, index một phần).

---

## Phần Q — Chạy app

`cp .env.example .env` (không bắt buộc: compose luôn đọc `.env.example`, rồi đọc `.env` đè lên nếu có) và `docker compose up
--build`: `db` và `redis` khỏe → service một lần `migrate` (`node dist/migrate.js`: migration rồi seed) thoát 0 → `api` ×2 và
`worker` ×2 → `web` (nginx) sau khi `api` khỏe (`GET /api/health`). Web ở `http://localhost:8080`, chỉ nginx mở cổng. Reset:
`docker compose down -v`. Kiểm tra lời hứa "một lệnh, dưới 5 phút" bằng `node scripts/smoke.mjs`.

**Seed** (`api/src/seed.ts`, chỉ chạy khi bảng user trống, bị từ chối khi `NODE_ENV=production`): tài khoản `admin@seats.test`
(ADMIN), `organizer@`, `alice@`, `bob@`, `carol@`, `dave@`, `erin@` (đều `@seats.test`), mật khẩu chung là biến `SEED_PASSWORD`
trong `.env.example` (README ghi giá trị mẫu). Sự kiện (ngày tương đối với lúc seed): "Intro to TypeScript" (7 ngày nữa,
capacity 3: alice, bob, dave CONFIRMED; erin WAITLISTED #1), "Product Demo Night" (14 ngày nữa, capacity 20, trống), "Morning
Standup" (đã bắt đầu 1 giờ trước, capacity 10, alice CONFIRMED — để thử `EVENT_STARTED`). Seed ghi qua repository chứ không
qua use case để tạo được sự kiện đã bắt đầu.

---

## Phần R — Không làm, rủi ro đã ghi nhận và thời gian

**Không làm:** email/SMS thật, quên mật khẩu tự phục vụ, organizer sửa/xóa sự kiện của mình, vai trò ngoài USER/ADMIN, refresh
token / cookie httpOnly, thanh toán, deploy public, microservice.

**Sẽ làm nếu có thêm thời gian:** gửi email thật qua outbox, đôn chỗ có thời hạn xác nhận, cookie httpOnly + refresh token.

**Đánh đổi:** token lưu `localStorage` (đơn giản, nhưng yếu hơn cookie httpOnly trước XSS; có CSP, React escape output);
bắt người tham dự có tài khoản (khác đề bài, lý do ở Phần B).

**Rủi ro đã ghi nhận (R§17):**
| Rủi ro | Điều kiện | Hậu quả | Xử lý |
|---|---|---|---|
| Redis chết hoặc đầy | sự cố hạ tầng | rate limit và bộ đếm đăng nhập tắt; trang đọc từ DB (chậm hơn) | giới hạn nginx còn; báo động ở `/admin/health` |
| Đôn bị giới hạn (> 50 người DELETED ở đầu hàng, hoặc tăng capacity > 50) | thao tác hàng loạt của admin | ≤ 10 giây có chỗ trống và có người chờ; đăng ký mới vẫn vào hàng chờ | sweeper |
| Mất response đổi mật khẩu | mạng sau commit | user phải đăng nhập bằng mật khẩu mới | ghi trong tài liệu |
| `user-deletion` lỗi liên tục 24 giờ | sự cố hạ tầng | chỗ của user đã xóa bị giữ | dòng chết trên dashboard, admin retry |
| `raise_floor` và `DEL` cùng lỗi trên một instance | sự cố hạ tầng | trang có thể cũ đến lần gọi Redis kế (≤ 60 giây) | ghi nhận |
| Đăng xuất thường không thu hồi token | máy dùng chung | token dùng lại được ≤ 12 giờ | "đăng xuất mọi nơi"; README |
| Mọi trình duyệt cùng một IP sau Docker Desktop | demo cục bộ | giới hạn theo IP dùng chung | README; profile `e2e` / `load` |
| Phạm vi lớn hơn nhiều so với 3 giờ của đề | luôn | thời gian | README ghi rõ thời gian thật (tác giả điền) và phần nào là lõi |

Các quyết định tôi tự chọn khi bạn vắng mặt (D1–D23) nằm ở `docs/review/2026-12-20-decisions-for-review.md` để bạn duyệt lại.
**Thời gian thật** so với 3 giờ: do tác giả điền ở README (chưa đo).
