# custom_excalidraw — self-hosted Excalidraw boards

แอปกระดานที่รันใน Docker แล้ว **เก็บเนื้อกระดานเป็นไฟล์บนเซิร์ฟเวอร์ของเราเอง** ไม่ใช่ localStorage ของเบราว์เซอร์
เปิดหน้า catalog เพื่อดู/สร้าง/จัดกลุ่มกระดาน แล้วเข้าแก้ทีละใบ — กระดานมีสองชนิด: **Excalidraw** (`/b/<id>`) สำหรับวาดแผนภาพ
และ **drawDB** (`/d/<id>`) สำหรับออกแบบฐานข้อมูล/ตาราง/SQL; ทั้งคู่บันทึกอัตโนมัติทันทีที่มีการแก้
ข้อมูลกำกับกระดาน (ห้อง/กลุ่ม/แท็ก/ชนิด) เก็บใน SQLite ผ่าน Prisma

```
http://localhost:5001          # catalog + ตัวแก้ไข อยู่ origin เดียวกัน
```

---

## ฟีเจอร์

**กระดานและ catalog**

- กระดาน 1 ใบ = 1 โฟลเดอร์บนดิสก์ (`gallery/scenes/<id>/`) — เนื้อกระดานเป็นไฟล์ ส่วนข้อมูลกำกับอยู่ใน `boards.db`; ย้ายเครื่อง = คัดลอกทั้งโฟลเดอร์ data
- หน้าแรกเป็น catalog การ์ดกระดาน พร้อมรูปพรีวิว, ช่องค้นหา (ชื่อ/คำอธิบาย/แท็ก) และปุ่ม `+ กระดานใหม่`
- **กระดาน 2 ชนิด**: การ์ดติดป้าย `Excalidraw`/`drawDB`, กรองด้วย chip ชนิดกระดานได้ และ `+ กระดานใหม่` เปิด dialog ให้เลือกชนิดก่อนสร้าง (ชนิดเก็บในฐานข้อมูลเป็น `type`; กระดานเก่านับเป็น Excalidraw)
- จัดกลุ่มกระดานได้ (ชื่อ + สี) — **หนึ่งกระดานอยู่ได้กลุ่มเดียว** จึงปรากฏใต้กลุ่มเดียวเสมอ (ไม่มีกลุ่ม = อยู่ใต้หัวข้อ “ไม่มีกลุ่ม”); เลือกกลุ่มใหม่จากเมนูบนการ์ด (ยิง PATCH ครั้งเดียวต่อการเปลี่ยนแล้วเมนูปิด)
- แต่ละกลุ่มหุบ/กางได้ จำสถานะไว้ในเบราว์เซอร์; ค้นหาสลับกับ chip กลุ่มได้ (ผลคือส่วนตัดกัน)
- **ค้นหากระดานทุกห้องจากช่องบนแถบห้อง** (`/` หรือ `⌘/Ctrl+K`): ช่องค้นหาอยู่บนสุดของแถบห้อง เปิดแป้นลัดได้จากหน้าไหนก็ได้ การค้นไม่จำกัดห้องที่กำลังดู — ยิง `GET /api/search` ตัวเดียวกับที่ใช้ตัดสินสิทธิ์ของรายการห้อง จึงไม่เห็นกระดานของห้องที่ตัวเองเข้าไม่ได้เลย (ไม่ใช่เห็นแล้วกดไม่ติด); ตรงกับ **ชื่อกระดาน**, **ชื่อกลุ่ม (กลุ่ม)** และ **ชื่อ tag** (ของกระดาน + ที่สืบจากกลุ่ม) แบบไม่สนตัวพิมพ์, `%`/`_` เป็นตัวอักษรจริง, พิมพ์ได้สูงสุด 64 ตัวอักษร, ข้อความว่าง = ไม่ค้น
  - ผลลัพธ์โผล่ในแผงลอยที่จัดกลุ่มตามห้อง (ชื่อกระดาน + ไอคอนชนิด + กลุ่ม + tag, ทำตัวหนาเฉพาะคำที่ตรง) เรียงตามคุณภาพของคำที่ตรง — ชื่อตรงทั้งคำ → ชื่อขึ้นต้นด้วย → ชื่อมีอยู่กลาง → กลุ่ม → tag และเมื่อคุณภาพเท่ากันเอาที่แก้ล่าสุดก่อน สูงสุด 50 ใบ
  - คีย์บอร์ด: `↓`/`↑` เลื่อน, `Enter` เปิด, `Esc` ปิด (กดครั้งแรกตอนมีข้อความ = ล้างข้อความ); ช่องค้นหาส่งคำขอแบบ debounce 160ms และทิ้งคำตอบที่มาช้าเกินไป
  - มือถือ (≤900px): แถบห้องเป็นลิ้นชัก ช่องค้นหาจึงย่อเป็นปุ่ม “ค้นทุกห้อง” ข้างหัวเรื่องเมื่อลิ้นชักปิด กดแล้วเปิดแผงค้นหาเป็นแผงลอยเหนือเนื้อหา (ไม่ต้องเปิดลิ้นชักทั้งอัน) — ใช้ได้ตั้งแต่ 375px, ธีมสว่าง/มืด
  - `AUTH_MODE=none` (เห็นทุกห้องอยู่แล้ว) ไม่มีช่องค้นหานี้ เพราะไม่ต่างจากช่องค้นหาของหน้า catalog
- **ห้อง (rooms)**: กระดานและกลุ่มถูกจัดเป็นห้อง — เห็นเฉพาะของห้องที่ตัวเองอยู่; พอเปิด `AUTH_MODE=header` ทุกทางเข้าถูกกรองด้วยห้องเดียวกัน (API, ดาวน์โหลด `/scenes/…`, รูปพรีวิว, หน้า `/b/<id>`, WebSocket) — กระดานของห้องอื่นตอบ `404` เหมือนไม่มีอยู่ ไม่ใช่ `403`; คำขอที่ไม่มีตัวตนเห็นเฉพาะห้อง `everyone`
  - ห้อง `ทั่วไป` ตอน start ครั้งแรกเป็นห้องแบบ `everyone` — ทุกคนที่ล็อกอินเห็นหมด จึงไม่มีใครเสียกระดานเดิมตอนเปิดใช้ตัวตน; เปลี่ยนเป็นห้องธรรมดาได้ด้วย `PATCH {"everyone":false}`
  - สร้างห้องไหนก็เป็นเจ้าของห้องนั้นทันที; เพิ่ม/ถอดสมาชิก, เปลี่ยนชื่อ, ลบห้อง ทำได้เฉพาะเจ้าของห้อง และห้องต้องเหลือเจ้าของอย่างน้อย 1 คน (ลบตัวเองคนสุดท้าย = 409)
  - ย้ายกระดานข้ามห้องได้ (`PATCH /api/boards/<id>/meta {"roomId":"…"}`) — ต้องเห็นทั้งห้องเก่าและห้องใหม่ และการย้ายจะถอดกลุ่มของกระดานออก เพราะกลุ่มเป็นของห้อง
  - **หน้า catalog เป็นของทีละห้อง**: chip ข้างหัวเรื่องบอกห้องที่กำลังดูอยู่ เปิดเมนูแล้วเห็นทุกห้องที่ตัวเองเข้าถึงพร้อมจำนวนกระดาน สลับห้องได้ทันที (ไม่โหลดหน้าใหม่) และจำห้องไว้ใน `localStorage["boards-room"]` กับ `?room=<id>` — เปิดลิงก์ `?room=` ตรง ๆ ได้ ส่วน `+ กระดานใหม่` พาเข้าห้องที่กำลังดูอยู่
  - **บทบาทในห้องมี 3 ระดับ**: `เจ้าของ` (owner) จัดการห้องและสมาชิกได้, `แก้ไขได้` (editor) สร้าง/แก้กระดานในห้องได้, `ดูอย่างเดียว` (viewer) อ่านได้ทุกอย่างแต่เขียนไม่ได้ — เซิร์ฟเวอร์ตอบ `403` ทุกเส้นทางที่เขียน (สร้าง/บันทึก/เปลี่ยนชื่อ/ย้าย/ลบกระดาน, กลุ่ม, tag, thumbnail, history restore, drawDB save) และ WebSocket ของ viewer รับ `update` ได้แต่เฟรมที่ส่งมาจะถูกตอบ `read-only` + `save-failed` โดยไม่ถูกเขียนลงดิสก์; แถวสมาชิกเก่าที่บันทึกเป็น `member` ยังอ่านได้และถือเป็น editor (API รับ `"member"` เป็น editor ด้วย)
    - **catalog ของ viewer ไม่มีทางเขียน**: การ์ดลากไม่ได้ (`draggable="false"`), ไม่มีปุ่ม group/tag/เปลี่ยนชื่อ/ย้าย หรือเมนูย้ายไปคอลัมน์, ไม่มี `+ กระดานใหม่` และไม่มี tag picker บนหัวกลุ่ม; การลากใน Kanban จึงไม่ใช่ทางลัดเขียนที่หลุดจากการตรวจของเซิร์ฟเวอร์ — ตัวที่พิมพ์ลงในหน้าคือ `owner`/`editor`/`member` เท่านั้น ค่าเดียวกันกับที่เซิร์ฟเวอร์ใช้ตัดสิน
  - **role ถูกอ่านใหม่ทุกคำขอ**: ลดสิทธิ์ระหว่างที่เปิดกระดานอยู่มีผลตั้งแต่คำขอถัดไป (ไม่ cache บน connection) — HTTP ตอบ `403` ทันที และ WS ได้เฟรม `{"type":"role","role":…,"canWrite":…}` แล้วเฟรม `update` ถัดไปตอบ `read-only` + `save-failed` โดยไม่เขียนลงดิสก์; การเลื่อนขึ้น/คนที่ถูกถอดออกก็ได้เฟรมเดียวกัน
  - **สิทธิ์ก่อนรูปแบบของ body**: คนที่ไม่มีสิทธิ์เขียนห้องได้ `403` แม้ body จะผิดรูปแบบ ไม่ใช่ `400` (ไม่บอกใบ้ว่า body ควรหน้าตาอย่างไร)
  - **ไดเรกทอรีคน**: ทุกคนที่ล็อกอินจะถูกบันทึก `id`, ชื่อ และอีเมลลงตาราง `User` (โหมด `header` และ `oidc`) — dialog ค้นจากชื่อหรืออีเมล (ไม่สนตัวพิมพ์, พิมพ์อย่างน้อย 2 ตัวอักษร, สูงสุด 10 คน) แล้วเลือกบทบาทก่อนเพิ่ม; รายชื่อสมาชิกแสดงชื่อและอีเมลพร้อม dropdown บทบาท
  - เมนู “จัดการห้องนี้” เปิด dialog เปลี่ยนชื่อ/สี, ดูรายชื่อสมาชิก, ค้นหาและเพิ่มคน, เปลี่ยนเจ้าของ/แก้ไขได้/ดูอย่างเดียว, เอาออก, ออกจากห้อง และลบห้อง (ห้องต้องว่างก่อน; ปุ่มลบกดสองครั้ง) — เฉพาะเจ้าของห้อง
  - การ์ดมีปุ่ม “ย้ายห้อง” เปิดรายการห้องอื่นที่เห็น แล้วยืนยันอีกครั้ง (บอกด้วยว่ากลุ่มของกระดานจะถูกล้าง)
  - หน้า catalog ที่เสิร์ฟออกไปมีแค่กระดานของห้องนั้น — ชื่อ/พรีวิว/จำนวนของห้องอื่นไม่ถูกส่งไปเลย ไม่ใช่แค่ซ่อนด้วย CSS
  - `AUTH_MODE=none` = ไม่มีตัวตน ไม่มีการกันห้อง: เห็นทุกห้องและสลับได้ทุกห้อง โดย dialog บอกไว้ตรง ๆ ว่า “ยังไม่ได้เชื่อมระบบผู้ใช้ — ทุกคนเห็นทุกห้อง” และไม่แสดงช่องค้นหาคน
  - สมาชิกทุกคนสร้าง/แก้/ย้ายกระดานในห้องได้ตามปกติ แต่ **ลบกระดานหรือลบกลุ่มเป็นสิทธิ์ของเจ้าของห้อง** (API ตอบ `403`) การ์ดของสมาชิกจึงไม่มีปุ่มลบ และ dialog ลบจะบอกว่าเฉพาะเจ้าของเท่านั้นถ้าสิทธิ์เพิ่งเปลี่ยน
- **สลับมุมมองได้ 3 แบบ** จากปุ่มที่แถวหัวเรื่อง — `การ์ด` (กริดการ์ดแนวตั้ง), `แถว` (แถวเต็มความกว้าง อ่านชื่อ/ขนาดง่าย) และ `bento` (กริดผสม: ใบที่เนื้อหาเยอะ/ผืนใหญ่กว่าได้ช่อง 2×2, ผืนกว้างได้ 2 คอลัมน์, ผืนสูงได้ 2 แถว ใบเล็กได้ 1 ช่อง) — ขนาดช่องคิดจากจำนวน element และสัดส่วนภาพของแต่ละกระดาน (คำนวณตอน build) และจำโหมดที่เลือกไว้ใน `localStorage["boards-view"]` โดยใช้ก่อนเฟรมแรก
- **พับแถบกลุ่ม** ด้วยปุ่มที่มุมขวาของหัวเรื่อง: พับแล้วเหลือหัวเรื่องแถวเดียว ความสูง 56px (จากเดิมที่บวมได้ทั้งจอเมื่อกลุ่มเยอะ) จำสถานะใน `localStorage["boards-bar"]`; ถ้ากำลังกรองด้วย chip อยู่จะมีจุดบอกว่าซ่อนฟิลเตอร์ไว้ และกดแล้วกางกลับมาเห็นชิปพร้อมสถานะเดิม
- เปลี่ยนชื่อ/คำอธิบาย/กลุ่มจากหน้ารวมที่เดียว — คนที่เปิดกระดานอยู่เห็นชื่อใหม่ทันที
- ลบกระดานเป็นแบบ **กดค้าง 1.1 วินาที** ใน dialog ยืนยัน (กันเผลอกด)
- ธีม light/dark ทั้งหน้า catalog และหน้าแก้ไข (จำค่าต่อกระดาน / ต่อเบราว์เซอร์, ไม่กระพริบตอนโหลด)

**หน้าแก้ไข**

- **โหมดดูอย่างเดียว**: ถ้าผู้ใช้เป็น viewer ของห้อง ตัวแก้ไข Excalidraw เปิดด้วย `viewModeEnabled` และแสดงป้าย “ดูอย่างเดียว” แทนสถานะบันทึก; drawDB เปิดแบบ read-only (ปุ่มบันทึกถูกปิด) พร้อมแถบ “ดูอย่างเดียว” ด้านบน — เป็นเพียงการซ่อนเครื่องมือ การปฏิเสธจริงอยู่ที่เซิร์ฟเวอร์

- **โลโก้**: ไฟล์ต้นฉบับอยู่ที่ `assets/logo/` (`logo-512`, `logo-180`, `logo-64`, `logo-32` + `source.jpeg`) เป็น PNG พื้นหลังโปร่งใส — ตัดเฉพาะขอบขาวรอบนอกออกด้วยการ flood fill จากขอบภาพ พื้นขาวด้านในกรอบยังทึบตามงานศิลป์; หน้า catalog ใช้ `logo-64` เป็นตราริมชื่อเรื่อง (ไม่มีไทล์พื้นขาวแล้ว มีแค่ `drop-shadow` เบา ๆ) และ `logo-32`/`logo-180` เป็น favicon/apple-touch, หน้า board ใช้ชุดเดียวกันจาก `app/public/`; `gallery/build.mjs` คัดลอกไอคอนเข้า `gallery/site/` ทุกครั้งที่ build และคอนเทนเนอร์ตั้ง `LOGO_DIR=/srv/assets/logo`
- Canvas เต็มหน้าจอ ใช้แถบเครื่องมือวาดของ Excalidraw อันเดียว ไม่มีแถบของแอปทับด้านบน — มีแค่ปุ่ม `←` กลับหน้ารวมที่มุมซ้ายบน
- **เกาะเครื่องมือลอย**: แถบเครื่องมือวาดของ Excalidraw ถูกยกออกมาเป็นแถวลอย `position: fixed` กลางด้านบนของกระดาน **ลากย้ายไม่ได้** (ไม่มี grip, ไม่มีปุ่มย่อ/กาง) — ตำแหน่งมาจากการคำนวณเท่านั้น: กลางช่องว่างที่เหลือระหว่างปุ่มมุมซ้ายกับกลุ่มปุ่มมุมขวา และจัดใหม่เองเมื่อแถวกว้างขึ้นหรือหน้าต่างเปลี่ยนขนาด; ไม่จำตำแหน่งลง `localStorage`
- **เมนู `เครื่องมือเพิ่มเติม` (⋮) ท้ายแถบเครื่องมือวาด**: เก็บของเสริมนอกเหนือจากเครื่องมือวาดไว้ในที่เดียว — `เลเซอร์พอยต์`, `สร้างตาราง`, `เลือกแบบบ่วง` (แนวเดียวกับ More tools ของ excalidraw.com ที่ซ่อน Frame/Web Embed/Laser ไว้แบบเดียวกัน) แถวเครื่องมือจึงเหลือแค่เครื่องมือวาดจริง ๆ; เปิดด้วยคลิก, ปิดด้วย `Esc` หรือคลิกนอกเมนู, แต่ละแถวมีเครื่องหมายถูกบอกว่าตัวไหนเปิดอยู่
  - ปุ่มมี `aria-haspopup`/`aria-expanded`, เมนูเป็น `role="menu"` แถวละ `menuitemcheckbox` พร้อมเครื่องหมายถูกเมื่อเปิดอยู่, `Esc` หรือคลิกนอกเมนูปิดได้, เมนูจัดตำแหน่งขวาชิดปุ่มและพลิกขึ้นด้านบนถ้าที่ไม่พอ
  - บนมือถือ (≤560px) ปุ่มนี้ซ่อนพร้อมกับปุ่มเสริมอื่น ๆ เพราะแถวใช้ของ Excalidraw เอง
- **แผนที่ย่อ**: ใช้ของ Excalidraw เอง (การ์ดมุมล่างซ้าย + ปุ่มสลับในแถบล่างข้าง `100%`) — เปิดไว้ให้ทุกกระดานแต่แรก และจำสถานะปิด/เปิดลง scene ของกระดานนั้น; แอปไม่มี minimap ของตัวเองแล้ว
- **Lasso**: ลากเส้นรอบสิ่งที่ต้องการเลือก (Excalidraw 0.18 ยังไม่มี lasso ในตัว) — เปิดจากเมนู `เครื่องมือเพิ่มเติม`, `Esc` ยกเลิก
- **แคปซูลสถานะ** มุมขวาบน: ปุ่มเดียวรวมการบันทึกและการเชื่อมต่อ — `บันทึกแล้ว HH:MM` (จุดเขียว) / `กำลังบันทึก…` (จุดเหลืองอำพัน) / `กำลังเชื่อมต่อ…` (จุดเหลืองอำพัน) / `ออฟไลน์ HH:MM` (จุดแดง) / `บันทึกไม่สำเร็จ` (จุดแดง กดเพื่อลองใหม่) เรียงตามความสำคัญ error > offline > connecting > saving > saved; ชี้ค้างที่ปุ่มได้ tooltip สองบรรทัด (การบันทึก + การเชื่อมต่อ) และแถวขวาบนเรียงเป็น [คนในกระดาน][แคปซูลสถานะ][ปุ่มธีม][คลัง]
- **ประวัติกระดาน**: เข้าถึงได้สองทาง — `เครื่องมือเพิ่มเติม` (⋮) → `ประวัติ` บนเดสก์ท็อป และเมนู ☰ ของ Excalidraw เอง (ทุกความกว้าง รวมมือถือที่มีแต่เมนูนี้ เพราะ ⋮ ถูกซ่อน ≤560px) ซึ่งคงรายการเริ่มต้นของ Excalidraw ไว้ครบและเพิ่ม `ประวัติ` ต่อท้าย `รีเซ็ทผืนผ้าใบ`; ทั้งคู่เปิดแผงกระจกด้านขวา (เต็มจอบนมือถือ ≤560px, อยู่เหนือ chrome ของเอดิเตอร์ทุกชิ้น — ปุ่มย้อนกลับ, ถ้วยบันทึก, ปุ่มธีม, presence, toolbar — หัวแผงและปุ่มปิด 40px ยังกดได้ และเว้น safe-area ด้านบน/ล่าง) แสดง snapshot ทั้งสองชั้นใหม่สุดก่อน — `รายวัน` (วันที่แบบไทย เช่น `27 พ.ย.`) และ `ทุก 30 การบันทึก` (`วันนี้ 14:32`) พร้อมขนาดไฟล์; คลิกแถวเพื่อเปิด **ตัวอย่างแบบอ่านอย่างเดียว** (เรนเดอร์ด้วย `exportToSvg` ของ Excalidraw) แล้วกด `กู้คืนฉบับนี้` → ยืนยัน → กระดานถูกแทนที่และขึ้น toast `กู้คืนแล้ว`; ก่อนเขียนทับเซิร์ฟเวอร์เก็บ scene ปัจจุบันเป็น snapshot ใหม่ในชั้น `changes` เสมอ (ไม่รอครบ 30 เซฟ) จึงย้อนกลับได้ทันที และ scene ที่กู้คืนถูก broadcast ให้ทุกแท็บของกระดานนั้นแบบ authoritative (แท็บอื่น *แทนที่* ไม่ใช่ merge); `Esc` ปิดตัวอย่างก่อนแล้วจึงปิดแผง, focus วนอยู่ในแผงขณะเปิด
- **คนในกระดาน**: avatar stack อยู่ในแถวเมนูขวาบนของ Excalidraw เป็นชิ้นแรกของแถว ([คนในกระดาน][แคปซูลสถานะ][ปุ่มธีม][คลัง]) และซ่อนไปเมื่อขาดการเชื่อมต่อ — แคปซูลสถานะขึ้น `ออฟไลน์` แทน
- **ปากกาเลเซอร์**: เปิดจากเมนู `เครื่องมือเพิ่มเติม` (⋮) แถวแรก — กดค้างแล้วลาก จะเห็นเส้นสีแดงจางหายเหมือน excalidraw.com และคนอื่นในกระดานเห็นเส้นเดียวกัน (สีเดียวกับสีชื่อของคนนั้น) กดปุ่มเดิมซ้ำหรือคีย์ `K` ขณะโฟกัสบนกระดานเพื่อกลับไปโหมดเลือก; หัวลูกศรของคนอื่นยังปิดไว้ เห็นกันแค่เส้นเลเซอร์

**ตัวสร้างตาราง**

- เปิดเมนู `เครื่องมือเพิ่มเติม` (⋮) ท้ายแถวเครื่องมือวาด แล้วเลือก `สร้างตาราง` → กำหนดคอลัมน์/แถว/ความกว้าง-สูงรวม/สีหัวตาราง แล้วแทรกลงกระดาน
- ดับเบิลคลิกในช่องแล้วพิมพ์ได้เลย ข้อความผูกกับช่องนั้นและล้นออกนอกช่องไม่ได้
- **รวมช่อง / แยกช่อง** (ปุ่มอยู่ในแผง `ตาราง`): คลิกช่องแรกแล้ว **Shift+คลิก** ช่องข้าง ๆ ให้เป็นบล็อกสี่เหลี่ยม → `รวมช่อง` รวมเป็นช่องเดียว (ช่องบนซ้ายเก็บข้อความไว้ ช่องอื่นในบล็อกถูกล้าง) → คลิกช่องที่รวมแล้วเลือก `แยกช่อง` คืนกลับเป็นช่องเดี่ยว; รวมไม่ได้ถ้าบล็อกไม่เป็นสี่เหลี่ยมหรือจะทำให้แถว/คอลัมน์ไหนไม่เหลือช่องเดี่ยวให้วัดขนาด
  - ช่องที่รวมแล้วยังยืดหดตามขอบตารางปกติ และถ้าแทรกแถว/คอลัมน์เข้าไปในบล็อก ช่องนั้นจะขยายตาม (แถวที่แทรกกลางช่องรวม = ช่องสูงขึ้น ไม่ใช่แยกออก)
- **คลิกช่อง = เลือกช่องเดียว**: คลิกในช่องจะเลือกเฉพาะช่องนั้น (กรอบ+จุดจับของช่อง) — เป็นฐานให้ *รวม/แยกช่อง*; อยากได้ทั้งตารางให้คลิกที่**เส้น**ของตาราง (เลือกทุกช่องเป็น group เดียว) แล้วแก้หัวเรื่อง/สี/แถวหัวในแผงได้; ลากจากช่องยังย้าย/คัดลอก/ลบได้ทั้งก้อนเหมือนเดิม
- ขยายทีหลังได้โดยไม่ต้องเปิดแผง: กดปุ่ม `+`/`-` ที่ขอบตาราง (ข้อความในช่องเดิมยังอยู่ เพราะจับคู่ตามตำแหน่ง r/c) — แผง `ตาราง` เหลือแค่หัวเรื่อง/สีหัวตาราง/`อัปเดตหัวตาราง สี และแถวหัว` เพราะขนาดย้ายไปอยู่บนตัวตารางแล้ว
- **แทรกที่เส้น ลบที่ขอบ**: เอาเมาส์ชี้ที่**เส้น**ของตาราง (ทั้งขอบนอกและเส้นแบ่งใน) จะมีปุ่ม `+` ลอยอยู่ปลายเส้นด้านซ้าย (เส้นนอน) หรือด้านบน (เส้นตั้ง) — กดแล้วแทรกแถว/คอลัมน์ที่ตำแหน่งนั้นทันที ข้อความในช่องที่เหลือเลื่อนตาม; เอาเมาส์ชี้ที่**ขอบนอก**ของตาราง จะมีปุ่ม `-` ขึ้นนอกตาราง ระดับเดียวกับสิ่งที่ชี้ — ชี้**ขอบซ้าย/ขวา จะลบแถว**ที่ระดับเมาส์, ชี้**ขอบบน/ล่าง จะลบคอลัมน์**ที่ตำแหน่งเมาส์ (ปุ่ม `-` ติด disabled เมื่อเหลือแถว/คอลัมน์สุดท้าย) ไม่มีปุ่มลอยบนช่องอีก จึงคลิกช่องไหนก็ไม่โดนปุ่มบัง
  - ปุ่ม `-` รับเมาส์เฉพาะตอนชี้อยู่ **นอก** ตาราง (แถบกว้างพอให้เดินจากขอบออกไปกดปุ่มได้) — ชี้ในช่องหรือในเนื้อตารางจะไม่มีปุ่มลบขึ้นเลย มีแต่ `+` เมื่อชี้ถูกเส้น
  - ปุ่มขึ้นเฉพาะตอนชี้อยู่จริง — เมาส์ออกจากเส้น/ขอบหรือออกจากกระดาน ปุ่มก็หายไป; ทั้งหมดทำกับตารางเดิมเสมอ ไม่มีสำเนา/ปุ่มลูกศรต่อตารางอีก — ของ ER class มีแถวเดียว: ชี้เส้นเพื่อแทรกฟิลด์/เมธอด ชี้ขอบซ้าย/ขวาระดับบรรทัดเพื่อลบฟิลด์/เมธอดนั้น
- **ลากขอบช่องเพื่อยืดแถว/คอลัมน์**: เอาเมาส์วางบนเส้นแบ่งระหว่างแถวหรือคอลัมน์ จะขึ้นเส้นไฮไลต์ตามขอบพร้อมกริปตรงกลางและเคอร์เซอร์ `row-resize`/`col-resize` — กดแล้วลากได้เลย แถว/คอลัมน์ที่อยู่ก่อนเส้นจะยืด-หดตาม ส่วนที่เหลือเลื่อนตามเพื่อให้ตารางยังต่อกันเป็นผืน (ลากสั้นกว่า 24px ไม่ได้) ปล่อยเมาส์แล้วเป็นการเซฟครั้งเดียว

**กระดาน drawDB**

- `+ กระดานใหม่` → `drawDB` สร้างกระดานชนิดฐานข้อมูล; เปิดผ่าน `/d/<id>` — ตัวแก้ไข drawDB (vendored fork, AGPL-3.0) รันใน iframe ใต้ shell ภาษาไทยที่คุมชื่อกระดาน, สถานะบันทึก, ประวัติเวอร์ชัน และปุ่มดาวน์โหลด `.drawdb.json`
- ตัวแก้ไขเป็น SPA แยกใต้ `/drawdb/`; shell กับ API อยู่ origin เดียวกัน ตัว editor จึงเรียก `/api/boards/<id>/diagram` ตรง ๆ และไม่ต้องมี backend ของ drawDB
- **บันทึกแบบมีเวอร์ชัน**: PUT ส่ง `version` ที่อ่านมา; ตรงกับเซิร์ฟเวอร์จึงเพิ่มเป็นเวอร์ชันใหม่ ไม่ตรงได้ `409` พร้อมเลขเวอร์ชันล่าสุด — สองแท็บจึงไม่เขียนทับกันเงียบ ๆ; หน้า shell มี conflict bar ให้โหลดเวอร์ชันล่าสุด
- **พรีวิว**: ตัวแก้ไข export PNG แล้ว PUT ขึ้น `/api/boards/<id>/diagram/preview` เอง; การ์ด catalog ใช้ไฟล์นั้น (ถ้ายังไม่มีจะเห็น placeholder) — ไม่ต้องเปิด Chrome ฝั่งโฮสต์เหมือน Excalidraw
- **ประวัติ**: เก็บ snapshot gzip ใต้ `history/drawdb-changes/` (ห่างกันอย่างน้อย 30 วินาที, เก็บ 50 ชุด) และ `history/drawdb-daily/` (ชั่วโมงละไฟล์, เก็บ 30 วัน); shell เปิดแผงประวัติและกู้คืนได้ โดยการกู้คืนเป็นการเซฟเวอร์ชันใหม่
- ธีม light/dark ของ shell ถูกส่งเข้า editor ผ่าน `postMessage` และจำใน `localStorage["drawdb-shell-theme"]`; บนมือถือ (≤640px) ซ่อน side panel กับ header ของ drawDB เพื่อให้ canvas มีที่
- ชนิดกระดานถูกบังคับที่ route: เปิด `/b/<drawDB id>` หรือ `/d/<Excalidraw id>` จะ `302` ไปหน้าของชนิดที่ถูก; เรียก API ผิดชนิดได้ `400`
- **pin upstream**: `vendor/drawdb` ล็อกที่ commit `499532beb0c0ff13aa03172ac3c16f0b157fc9ab` (2026-12-09); patch ของเราอยู่ใน `vendor/drawdb/UPSTREAM.md` พร้อมขั้นตอนอัปเดต — แผงประวัติในหน้า `/d/<id>` มีลิงก์ **Source** ไปที่ repo สาธารณะนี้

**หลายคนแก้พร้อมกัน**

- WebSocket **ต่อกระดาน** (`/ws/board/<id>`) — เปิดกระดานเดียวกันสองแท็บ/สองเครื่องก็แก้พร้อมกันได้เลย
- รวมแบบ element ต่อ element (เทียบ `version`/`versionNonce`), merge `files` ก่อน `elements` เพื่อให้รูปที่อีกคนวางขึ้นครบ
- ขณะลาก/พิมพ์ข้อความจะยังไม่รับ scene จากคนอื่นจนกว่าจะปล่อย (กันงานหลุดมือ)
- รีเฟรชแท็บเดิมได้ที่เดิม (sid ใน `sessionStorage`), heartbeat 30 วินาทีตัด socket ที่ตายทิ้ง

---

## เริ่มใช้งาน

```bash
git clone https://github.com/KrongPan/custom_excalidraw.git custom_excalidraw
cd custom_excalidraw
# Linux: ตั้ง uid/gid ให้ตรงกับคุณ เพื่อให้ container เขียน gallery/scenes กับ gallery/site ได้ (หรือใส่สองค่านี้ใน .env)
export DOCKER_UID=$(id -u) DOCKER_GID=$(id -g)
docker compose up -d --build     # ครั้งแรก (หรือหลังแก้โค้ด) เท่านั้น
open http://localhost:5001
```

หลังจากนั้น `docker compose up -d` เปล่า ๆ พอ — **ไม่ต้อง migrate กระดาน ไม่ต้อง generate catalog เอง**
เพราะ entrypoint (`docker/entrypoint.sh`) ทำให้ทุกครั้งที่ container start:

1. ย้ายกระดานรุ่นเก่าที่เป็นไฟล์แบน (`<id>.excalidraw` + `<id>.meta.json` + `.history/<id>/`) เข้าโฟลเดอร์ `<id>/`
   (รันซ้ำได้ ไม่ทำซ้ำ; ข้ามด้วย `SKIP_MIGRATE=1`)
2. เขียน `gallery/site/index.html` + `manifest.json` จากข้อมูลจริง — เปิด `/` ได้เสมอแม้ยังไม่มีกระดานสักใบ (ข้ามด้วย `SKIP_GALLERY=1`)

ระหว่างใช้งาน ทุกครั้งที่ **สร้าง / บันทึก / เปลี่ยนชื่อ / ลบ** กระดาน เซิร์ฟเวอร์จะสั่งสร้าง catalog ใหม่ให้เองใน ~1.2 วินาที

เหลือรันบนโฮสต์อย่างเดียว: **render รูปพรีวิว** (ในคอนเทนเนอร์ไม่มี Chrome/CLI ของ excalidraw)
คอนเทนเนอร์เขียน `index.html` ใหม่ทุกครั้งที่บันทึก แต่ไม่แตะ PNG — ถ้าไม่มีอะไร render ให้ ภาพตัวอย่างจะค้างที่ครั้งสุดท้ายที่ build

เปิด watcher ไว้ตอนทำงาน (แนะนำ — เปิดครั้งเดียวแล้วปล่อยไว้):

```bash
node scripts/watch-previews.mjs     # render ครั้งแรก แล้วคอย render ใหม่เมื่อกระดานถูกบันทึก
```

มันเฝ้า `gallery/scenes/` ปล่อยให้การบันทึกนิ่ง ~2 วินาที แล้วรัน `gallery/build.mjs` ซึ่ง render เฉพาะใบที่ยังไม่มีภาพ
หรือภาพเก่ากว่า scene — `meta.json`, `history/` และ `.groups.json` ไม่ทำให้ render ซ้ำ; หยุดด้วย Ctrl-C
(มี `--once` สำหรับ render รอบเดียวแล้วจบ, `--no-initial` สำหรับเฝ้าอย่างเดียว)

ติดตั้งให้เริ่มเองตอน login (macOS/launchd — ติดตั้งครั้งเดียว หลังจากนั้นไม่ต้องเปิด terminal):

```bash
node scripts/install-watch-previews.mjs              # ติดตั้ง + เริ่มทันที
node scripts/install-watch-previews.mjs --uninstall   # ถอนออก
```

label `com.aixt.excalidraw.previews`, log ที่ `.cache/preview-watcher.log`

ถ้าไม่อยากเปิด process ค้างไว้ เรียกเองเป็นครั้งคราวก็ได้:

```bash
node gallery/build.mjs        # PNG พรีวิวของกระดานที่ยังไม่มี/เก่า; ใบที่ไม่มีพรีวิวขึ้นช่อง “ยังไม่มีภาพตัวอย่าง”
```

หยุด / ดูสถานะ:

```bash
docker compose stop
docker compose logs -f
docker compose ps
```

> โฟลเดอร์ข้อมูลถูก mount ด้วย user ของคุณ (`DOCKER_UID`/`DOCKER_GID`, ค่าเริ่มต้น `501:20` ของ macOS)
> ถ้าเครื่องอื่นใช้ uid/gid ต่าง ให้ `export DOCKER_UID=$(id -u) DOCKER_GID=$(id -g)` ก่อน `docker compose up`

---

## รันระหว่างพัฒนา

คำสั่งเดียว (รันใน `app/`):

```bash
cd app
npm install --include=dev   # ครั้งแรกครั้งเดียว
npm run dev:all
```

เปิด editor ที่ http://localhost:5173 (hot reload) หรือ http://localhost:5002 (เสิร์ฟ `app/dist` แบบ production)
ทั้งสองพอร์ตทำงานครบเหมือนกัน: live sync (`/ws/board/<id>`), พรีวิวกับโลโก้ (`/gallery/*`) และ `/scenes/*` ถูก proxy ไป API ให้หมด

`dev:all` เตรียมให้ในรอบเดียว:

- คัดลอก `gallery/scenes` มาทำสำเนาที่ `~/.cache/excalidraw-boards-dev/data` — ครั้งแรกครั้งเดียว ครั้งต่อไปใช้ของเดิม
  (เก็บ mtime ไว้ ประวัติจึงยังแบ่งวันถูก) และ **ไม่แตะข้อมูลจริง**
- render พรีวิวลง `~/.cache/excalidraw-boards-dev/site` ให้ catalog มีรูปตั้งแต่รอบแรก
  (รูปของกระดานที่แก้ *ระหว่าง* รอบนี้จะยังเป็นรูปเดิม — เริ่ม `dev:all` ใหม่เพื่อ render เฉพาะใบที่เก่า)
- build `app/dist` ให้ถ้ายังไม่มี แล้วเปิด API กับ vite พร้อมกัน
- แก้ `app/server.mjs`, `app/identity.mjs` หรือ `gallery/page.mjs` → API restart เอง; Ctrl-C หยุดทั้งคู่

ส่ง flag ต่อได้:

```bash
npm run dev:all -- --port 5003 --vite-port 5174
```

| flag | ความหมาย |
| --- | --- |
| `--port <n>` | พอร์ตของ API (ค่าเริ่มต้น 5002) |
| `--vite-port <n>` | พอร์ตของ vite (ค่าเริ่มต้น 5173) |
| `--fresh` | คัดลอกสำเนาข้อมูลใหม่ทับของเดิม |
| `--real` | ใช้ `gallery/scenes` จริงโดยตรง — มีคำเตือนชัด ๆ และปฏิเสธถ้าคอนเทนเนอร์ `excalidraw-boards` รันอยู่ |

> `--real` เขียนลงข้อมูลจริงตามที่แก้ใน editor — ปกติใช้ค่าเริ่มต้น (สำเนา) พอ
> ที่เก็บสำเนา/พรีวิวเปลี่ยนได้ด้วย `DEV_DATA_HOME` (ค่าเริ่มต้น `~/.cache/excalidraw-boards-dev`)

ถ้าไม่อยากใช้ `dev:all` ยังสั่งแยกเองได้ (แต่ต้องตั้ง env เอง เช่น `DATA_DIR`, `GALLERY_DIR`, `APP_DIR=dist`):

```bash
npm run dev      # vite :5173 — proxy /api /scenes /gallery /ws ไป :5002
npm run build    # -> app/dist (คัดลอกฟอนต์ Excalidraw มาด้วย)
node server.mjs  # เสิร์ฟ dist ที่ :5002
```

drawDB ถูก build แยกจาก SPA หลัก (ต้องมี `vendor/drawdb/dist`):

```bash
cd vendor/drawdb && npm ci && npm run build   # -> vendor/drawdb/dist
# จากนั้นตอนรันเซิร์ฟเวอร์: DRAWDB_DIR=$PWD/vendor/drawdb/dist node app/server.mjs
```

`DRAWDB_DIR` ไม่ตั้ง = `./vendor/drawdb/dist` (relative กับ cwd); ถ้าโฟลเดอร์ไม่มี หน้า `/d/<id>` จะขึ้นข้อความบอกว่ายังไม่ได้ build
ส่วน `npm run dev:all` ยัง build เฉพาะ SPA หลัก — ถ้าแก้ฝั่ง drawDB ให้ build ข้างบนใหม่แล้วรีเฟรช

---

## โครงสร้าง

```
app/                    # ตัวแอป (React + @excalidraw/excalidraw 0.18.1)
  src/App.jsx           # โหลด/บันทึกกระดาน, websocket ต่อกระดาน, เกาะเครื่องมือ, avatar
  src/TableBuilder.jsx  # แผงขวาของตัวสร้างตาราง
  src/ToolMenu.jsx      # เมนู "เครื่องมือเพิ่มเติม" ท้ายแถบเครื่องมือวาด
  src/table.js          # generate ตาราง -> elements (rect/line/text)
  src/GridAddControl.jsx  # ปุ่ม + ที่เส้นตาราง / - ที่ขอบนอก (แทรกและลบแถว-คอลัมน์)
  src/GridResizeControl.jsx # ลากเส้นแบ่งช่องเพื่อยืดแถว/คอลัมน์
  src/HistoryPanel.jsx  # แผงประวัติ + การกู้คืน
  src/tools/LassoTool.jsx
  server.mjs            # node:http API + WebSocket ต่อกระดาน + static
  db.mjs                # ชั้นเก็บ metadata เดียวของแอป (Prisma + SQLite/Postgres) — ที่เดียวที่ import @prisma/client
  prisma/schema.prisma  # โมเดล ผู้ใช้/ห้อง/สมาชิก/กลุ่ม/กระดาน/join/ประวัติ + migrations
  identity.mjs          # ชั้นระบุตัวผู้ใช้ (pluggable ตาม AUTH_MODE) — ใช้ทั้ง HTTP และ WebSocket
  oidc.mjs              # เส้นทาง /auth/login, /auth/callback, /auth/logout (openid-client + PKCE + session cookie)
  drawdbBoards.mjs      # เก็บ/อ่าน diagram ของ drawDB แบบมีเวอร์ชัน + พรีวิว + snapshot
  drawdbShell.mjs       # shell HTML ภาษาไทยรอบ editor drawDB (/d/<id>)
  Dockerfile            # multi-stage: vite build + drawDB build -> node:24-slim (build context = repo root)
vendor/drawdb/          # drawDB fork (AGPL-3.0) + hosted bridge ใน src/host/hosted.js
gallery/
  scenes/               # ← กระดานทั้งหมด (<id>/scene.excalidraw) ไดเรกทอรีเดียวกับที่ API อ่าน/เขียน
    boards.db           # ฐานข้อมูล metadata (ผู้ใช้/ห้อง/กลุ่ม/ชื่อกระดาน/ชนิด+version drawDB/ประวัติ) — สร้างเองตอน start
    .groups.json        # ของเก่า: อ่านครั้งเดียวตอน import แล้วไม่ถูกเขียนอีก
    .rooms.json         # ของเก่า: เหมือน .groups.json
    <id>.meta.json      # ของเก่า: เหมือน .groups.json (คงไว้ให้ rollback ได้)
  build.mjs             # สแกน scenes/<id>/ -> พรีวิว PNG + catalog (index.html)
  site/                 # ผลลัพธ์ของ build.mjs (ไม่ commit)
docker/entrypoint.sh    # ตอน start: migrate กระดานรุ่นแบน + เขียน catalog
docker-compose.yml
scripts/                # CLI สร้างตาราง, migrate, watch-previews, dev-all (เปิด dev ครบชุดด้วยคำสั่งเดียว), และชุดเทสต์
```

---

## ที่เก็บข้อมูล

กระดาน 1 ใบ = **โฟลเดอร์ 1 โฟลเดอร์** ใต้ `gallery/scenes/` — ชื่อโฟลเดอร์คือ id สาธารณะที่ API และ URL ใช้:

```
gallery/scenes/<id>/
  scene.excalidraw               ← กระดาน Excalidraw (JSON มาตรฐานของ Excalidraw)
  (metadata: ชื่อ/คำอธิบาย/กลุ่ม/แท็ก/ห้อง/ชนิด + ผู้สร้าง/ผู้แก้ อยู่ในฐานข้อมูล ไม่ใช่ไฟล์)
  history/changes/<เวลา ISO>.excalidraw.gz  ← สำเนาก่อนถูกเขียนทับ (ทุก 30 ครั้งที่เซฟ)
  history/daily/<วันที่>.excalidraw.gz      ← สำเนาสุดท้ายของแต่ละวัน (เก็บ 30 วัน)

  # เฉพาะกระดาน drawDB (แทน scene.excalidraw)
  drawdb.json                    ← `{updatedAt, updatedBy, diagram}` เอกสารเดียวที่ editor อ่าน/เขียน; เลข `version` สำหรับ optimistic lock อยู่ในฐานข้อมูล
  drawdb-preview.png             ← พรีวิวที่ editor อัปโหลด (ใช้บนการ์ด catalog)
  history/drawdb-changes/*.json.gz  ← snapshot ห่างกัน ≥30 วินาที (เก็บ 50 ชุด)
  history/drawdb-daily/*.json.gz    ← snapshot ชั่วโมงละไฟล์ (เก็บ 30 วัน)
```

- ทุกครั้งที่บันทึก เซิร์ฟเวอร์เขียนไฟล์ใหม่แบบ atomic (`.tmp-…` แล้ว rename); ของเดิมถูกเก็บเป็น snapshot บีบอัด gzip ไว้ใน `history/`
- `history/` มี 2 ชั้น: **changes** = snapshot ก่อนถูกเขียนทับ ทุกๆ `HISTORY_EVERY` ครั้งที่เซฟ (เริ่มต้น 30) เก็บ `HISTORY_KEEP` ชุดล่าสุด (50); **daily** = เซฟแรกของวันใหม่จะเก็บ scene ที่ถูกเขียนทับของ *วันก่อน* เป็น `daily/<วันที่นั้น>.excalidraw.gz` เก็บ `HISTORY_DAYS` วัน (30)
- ตัวนับการเซฟอยู่ที่ `history/.counter` — รีสตาร์ตแล้วไม่เริ่มนับใหม่; snapshot ที่เนื้อหาเหมือนชุดล่าสุดของชั้นเดียวกันจะถูกข้าม (ไม่เขียนไฟล์ซ้ำ)
- `HISTORY_KEEP=0` = ปิด history ทั้งหมด (ไม่เขียนอะไรใต้ `history/` เลย)
- เซิร์ฟเวอร์ **แปลงไฟล์ history รุ่นแบนตอน start ครั้งเดียว** (รันซ้ำได้): ไฟล์ใหม่สุดของแต่ละวัน → `daily/` (ไม่เกิน `HISTORY_DAYS` วัน), ที่เหลือใหม่สุด → `changes/` (ไม่เกิน `HISTORY_KEEP` ชุด) แล้วลบไฟล์เดิมที่เหลือทิ้ง; ปิดด้วย `HISTORY_MIGRATE=0`; สรุปหนึ่งบรรทัดต่อกระดานลง log
  (วันของแต่ละ snapshot ดูจาก **mtime ของไฟล์** — คัดลอกข้อมูลด้วย `ditto`/`cp -a` เสมอ ถ้าเครื่องมือทิ้ง mtime ทุกไฟล์จะกลายเป็นวันเดียวกันและ log จะเตือน)
- **scene และ snapshot ยังเป็นไฟล์** ใต้โฟลเดอร์กระดานเหมือนเดิม ส่วน **metadata ทั้งหมดอยู่ในฐานข้อมูล**: ผู้ใช้ที่ระบบเห็น, ห้อง+สมาชิก+role, กลุ่ม (แยกตามห้อง), ชื่อ/คำอธิบาย/แท็ก/ห้อง/ชนิดกระดาน (`type`) + เลข version ของ drawDB/ผู้สร้าง-ผู้แก้ของกระดาน, ตาราง join กระดาน↔กลุ่ม และ index ของประวัติ — เข้าถึงผ่าน `app/db.mjs` ที่เดียว (`server.mjs` ไม่ import Prisma เอง)
- กระดานรุ่นเก่าไม่มีคอลัมน์ `type` ตอน import จึงได้ค่าเริ่มต้น `excalidraw`; กระดาน drawDB รุ่นเก่าที่มี `drawdb.json` จะยก `version` ในไฟล์เข้า `drawdbVersion` ครั้งเดียว แล้วไฟล์จะไม่เก็บเลขนั้นอีก
- ค่าเริ่มต้นเป็น SQLite ที่ `file:<DATA_DIR>/boards.db` (`DATABASE_URL`) เปิด WAL + busy_timeout 5 วินาที; ทุกการเปลี่ยนหลายขั้น (ย้ายห้อง, ลบห้อง/กลุ่ม, import) อยู่ใน transaction เดียว
- กลุ่มและห้อง **ไม่ผูกด้วย foreign key** โดยตั้งใจ: `roomId` ที่ชี้ห้องที่ถูกลบยังอ่านได้เหมือนเดิม (แอปตีความเป็นห้องกลาง) ซึ่งเป็นพฤติกรรมเดิมของไฟล์ JSON
  - ไม่มี `roomId` (หรือชี้ไปห้องที่หายไปแล้ว) = ถือว่าอยู่ห้อง `everyone` ตั้งต้น; ถ้าไม่มีห้อง `everyone` เหลืออยู่ กระดานนั้นจะเห็นได้เฉพาะผู้ดูแล (กันไม่ให้กระดานหลุดมือคนที่ซ่อมได้)
- **start ครั้งแรกหลังอัปเดต** (ยังไม่มี marker ในฐานข้อมูล) เซิร์ฟเวอร์ import `.rooms.json`, `.groups.json`, `meta.json`/`<id>.meta.json` และ `history/index.json` เข้าฐานข้อมูลใน transaction เดียว แล้วสร้างห้อง `ทั่วไป` ให้กระดาน/กลุ่มที่ยังไม่มีห้อง — ไฟล์ JSON **ไม่ถูกแก้หรือลบ** จึง rollback ได้ด้วยการถอย image กลับ (เวอร์ชันเก่าอ่านไฟล์เดิม) และ import รอบสองเป็น no-op เพราะมี marker
  - ถ้า import ล้มกลางทาง transaction ทั้งก้อนถูกยกเลิกและ start ใหม่จะลองอีกครั้ง
  - หลัง import แล้ว ไฟล์ `.rooms.json`/`.groups.json`/`meta.json` เป็นเพียงของเก่าที่ไม่มีใครอ่าน — แก้ไฟล์เหล่านั้นจะไม่มีผล
- ไฟล์ดิบของทุกกระดานอยู่ที่ `/scenes/<id>.excalidraw` — ดาวน์โหลดจากการ์ดในหน้ารวมได้
- สำรอง: หยุด container แล้ว `cp -a gallery/scenes ~/backups/scenes-$(date +%F)` (ได้ทั้ง scene, history และ `boards.db` ถ้าเก็บ DATA_DIR เดียวกัน) — หรือ `sqlite3 boards.db ".backup ..."` ถ้าต้องการสำรองขณะรัน
- กู้ snapshot: `gunzip -c gallery/scenes/<id>/history/changes/<ไฟล์>.excalidraw.gz > gallery/scenes/<id>/scene.excalidraw` (ของชั้น `daily/` ก็แบบเดียวกัน)
  (snapshot ถูกเก็บ**ก่อน**เขียนทับ จึงเป็นเนื้อหาของเซฟครั้งก่อนหน้า; ถ้าแอปเปิดอยู่ให้หยุดแก้ก่อนวางไฟล์)
- **undo ในตัว Excalidraw ไม่ใช่ history ที่เก็บถาวร** — undo stack อยู่ในหน่วยความจำแท็บนั้น สิ่งที่คงอยู่คือ snapshot ข้างต้น

`id` ต้องตรง `/^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/`; static ป้องกัน traversal ด้วยการเช็ก path ให้อยู่ใน root และ `/scenes/…` เสิร์ฟเฉพาะ id ที่ผ่าน regex (ยิง `history/` ผ่าน HTTP ไม่ได้ ต้องอ่านผ่าน `/api/boards/:id/history/…`)

### เปลี่ยนจาก SQLite ไป PostgreSQL

migration ชุดปัจจุบันเขียนเฉพาะ SQLite จึงใช้กับ Postgres ตรง ๆ ไม่ได้ — สร้าง baseline ใหม่ครั้งเดียวตอนย้าย:

1. แก้ `app/prisma/schema.prisma`: `provider = "postgresql"` (โมเดลไม่ต้องแก้; `Json` → `jsonb`, id/DateTime เป็นชนิดที่ Prisma แปลงให้)
2. ลบ `app/prisma/migrations/` ทั้งโฟลเดอร์ แล้วรัน `cd app && DATABASE_URL=postgresql://… npx prisma migrate dev --name init` เพื่อสร้าง baseline สำหรับ Postgres (ทำที่เครื่อง dev; อย่าให้ production สร้างเอง)
3. ตั้ง `DATABASE_URL` ของ container เป็น connection string ของ Postgres แล้ว `docker compose up -d --build` — entrypoint รัน `prisma migrate deploy` ให้เอง
4. ย้ายข้อมูล: เปิดเซิร์ฟเวอร์ชั่วคราวด้วย `DATA_DIR` เดิมแต่ `DATABASE_URL` ชี้ Postgres ปลายทาง — import จะทำงานครั้งแรก (marker ยังไม่มี) และคัดลอก metadata ทั้งหมดให้
5. อย่าลบโฟลเดอร์ `DATA_DIR` เดิมจนกว่าจะตรวจแล้ว; scene/history ยังต้องใช้โฟลเดอร์นั้นต่อ (ฐานข้อมูลเก็บแค่ metadata)

หมายเหตุ: SQL ใน `db.mjs` เป็น Prisma API ล้วน (ไม่มี raw query ยกเว้น `PRAGMA` ตอนเปิด SQLite ซึ่งข้ามเมื่อเป็น provider อื่น)

---

## ผู้ใช้และการยืนยันตัวตน

ค่าเริ่มต้นของแอปยังเป็น **ไม่มีการล็อกอิน** — `AUTH_MODE=none` ทุกคนที่เปิดลิงก์แก้กระดานได้เหมือนเดิมทุกไบต์
แต่ฝั่งเซิร์ฟเวอร์แยก "ใครเป็นคนเขียน" ออกมาเป็นชั้นเดียว (`app/identity.mjs`) ที่เลือกด้วย `AUTH_MODE`
จึงต่อระบบผู้ใช้ได้สองแบบโดยไม่ต้องแก้ตัวเรียกใช้ที่เหลือ: ผ่าน reverse proxy (`header`) หรือล็อกอิน OIDC เอง (`oidc`)

| `AUTH_MODE` | พฤติกรรม |
|---|---|
| `none` (ค่าเริ่มต้น) | ทุกคำขอเป็น anonymous `{id:null, name:null}` — ไฟล์และ API เหมือนเดิมทุกไบต์ |
| `header` | อ่านตัวตนจาก header ที่ reverse proxy ใส่ให้ (ต้องมาจาก peer ที่อยู่ใน `AUTH_TRUSTED_PROXIES`) |
| `oidc` | ล็อกอินผ่าน OpenID Connect (Keycloak หรือ provider มาตรฐาน) — session อยู่ใน cookie ที่เซ็นด้วย `SESSION_SECRET`; ดูหัวข้อ “เชื่อม SSO” ด้านล่าง |

ทุกคำขอ HTTP และทุกการ upgrade WebSocket ผ่าน `resolveUser(req)` ตัวเดียวกัน และมี `GET /api/me` ให้ฝั่งหน้าเว็บถามว่า "ฉันคือใคร":

```bash
curl -s localhost:5002/api/me
# ไม่ตั้งอะไรเลย        -> {"anonymous":true}
# มี header และ proxy ไว้ใจได้ -> {"id":"u-1","name":"ออม","email":"om@example.com","roles":["admin"],"source":"header"}
```

โหมด `header` ใช้ 4 header นี้ (เปลี่ยนชื่อได้ด้วย env):

| env | header เริ่มต้น | ความหมาย |
|---|---|---|
| `AUTH_HEADER_ID` | `x-user-id` | id ถาวรของผู้ใช้ (ไม่บังคับ แต่ควรมี) |
| `AUTH_HEADER_NAME` | `x-user-name` | ชื่อที่ใช้แสดง — รองรับภาษาไทย |
| `AUTH_HEADER_EMAIL` | `x-user-email` | อีเมล (ไม่บังคับ) |
| `AUTH_HEADER_ROLES` | `x-user-roles` | สิทธิ์ คั่นด้วย comma เช่น `admin,editor` |

- **เชื่อ header เฉพาะเมื่อ peer อยู่ใน `AUTH_TRUSTED_PROXIES`** (ค่าเริ่มต้น `127.0.0.1,::1`; ใส่ IP หรือ CIDR คั่นด้วย comma ได้) — ถ้าไม่ได้รันหลัง proxy ให้ตั้งเป็น IP ของ proxy ตัวนั้น ไม่งั้นใครก็ปลอม header ได้
- ค่า header ถูกอ่านเป็น UTF-8 (ชื่อไทยไม่เพี้ยน) และถูกลัดความยาว; ค่าที่ URL-encode มาก็ถอดให้
- `AUTH_REQUIRED=1` = บังคับมีตัวตน: `/api/*` ตอบ `401`, WebSocket upgrade ถูกปฏิเสธ `401` และ **เนื้อหากระดานก็ต้องล็อกอินก่อน** — หน้า catalog `/` และ `/index.html`, `/new` (หน้าเปล่า), หน้า `/b/<id>`, `/scenes/…` (scene/ดาวน์โหลด), `/gallery/…` (รูปพรีวิว, manifest, หน้า catalog ที่ build ไว้) ตอบ `401 authentication required` ทั้งหมด; ยกเว้น `GET /api/health` กับ `GET /api/me` (ต้องตอบได้เสมอ เพื่อให้ healthcheck และหน้าเว็บที่ยังไม่ล็อกอินรู้สถานะ) — ไฟล์ bundle ของแอป (`/assets/…`) ยังโหลดได้ แต่ไม่มีหน้าไหนเรียกถึงมันถ้ายังไม่ล็อกอิน. **ในโหมด `oidc` หน้าเว็บจะพาไปล็อกอินแทน**: `/`, `/index.html`, `/b/<id>`, `/new` ตอบ `302` ไป `/auth/login?returnTo=<path>` ส่วน `/api/*`, `/scenes/…`, `/gallery/…` และ WebSocket ยังตอบ `401` เหมือนเดิม (สคริปต์ต้องเห็นการปฏิเสธจริง ไม่ใช่หน้า HTML)
- **anonymous ไม่ใช่สมาชิกของอะไร**: พอเปิด `AUTH_MODE=header` คำขอที่ไม่มีตัวตนเห็นเฉพาะห้องที่ตั้ง `everyone: true` (ห้อง `ทั่วไป` ตั้งต้น) — ทั้ง `/api/boards`, `/api/groups`, หน้า catalog, รูปพรีวิว, `/scenes/…`, `/b/<id>` และ WebSocket; ห้องอื่นตอบ `404` เหมือนไม่มีอยู่ (ไม่ใช่ `403`) ส่วน `AUTH_MODE=none` ยังเห็นทุกห้องเหมือนก่อนมี rooms
- **ลบกระดาน/ลบกลุ่ม = สิทธิ์ของเจ้าของห้อง**: สมาชิกสร้างและแก้ได้ตามปกติ แต่ `DELETE /api/boards/:id` และ `DELETE /api/groups/:id` ของห้องที่ตัวเองเป็นแค่สมาชิกตอบ `403`; หน้า catalog ไม่วาดปุ่มลบให้คนที่ไม่ใช่เจ้าของ (สลับไปห้องที่ตัวเองเป็นเจ้าของแล้วปุ่มจะขึ้น) และถ้าสิทธิ์เปลี่ยนระหว่างเปิดหน้าอยู่ ปุ่มที่กดไปแล้วจะขึ้นข้อความว่าเฉพาะเจ้าของเท่านั้น ไม่ใช่ “ลองใหม่อีกครั้ง”
- **คำขอที่เปลี่ยนข้อมูลต้องมาจากเว็บเดียวกัน**: ถ้าเบราว์เซอร์แนบ `Origin` มา แล้วไม่ตรงกับ host ที่ร้องขอ (หรือไม่อยู่ใน `ALLOWED_ORIGINS`) จะตอบ `403 cross-origin request refused` — กัน CSRF ครอบทั้ง `/api/*` ที่เขียนข้อมูลและการ upgrade WebSocket; ตั้ง `ALLOWED_ORIGINS=https://boards.example.com,https://boards.example.net` (คั่นด้วย comma) เมื่อมีหน้าเว็บอื่นที่ต้องยิงเข้ามาจริง ๆ; ค่าที่ผิดรูปแบบทำให้เซิร์ฟเวอร์ไม่ start และบอกค่าที่ผิดใน log
- `AUTH_MODE` ที่ไม่รู้จัก หรือ `AUTH_TRUSTED_PROXIES` ที่ผิดรูปแบบ → เซิร์ฟเวอร์ **ไม่ยอม start** และบอกสาเหตุใน log
- ตัวอย่างหลัง nginx ที่ยืนยันตัวตนด้วย `auth_request` ไว้แล้ว:

```nginx
location / {
  auth_request /_auth;                 # ตัวตรวจสอบ session ของคุณ
  auth_request_set $uid  $upstream_http_x_user_id;
  auth_request_set $uname $upstream_http_x_user_name;
  proxy_set_header x-user-id   $uid;
  proxy_set_header x-user-name $uname;
  proxy_pass http://127.0.0.1:5002;
}
```

แล้วตั้ง `AUTH_MODE=header AUTH_TRUSTED_PROXIES=127.0.0.1` ให้เซิร์ฟเวอร์

> **⚠️ Docker: อย่าไว้ใจ IP ที่เกิดจาก "การ publish port"**
> ถ้า publish port ของ boards ออกมา (`0.0.0.0:5001->5002` หรือแบบที่ compose ทำให้) และมี userland proxy/NAT ของ Docker ขวางอยู่
> ทุก client — **รวมถึงเครื่องอื่นใน LAN ที่ไม่ได้ผ่าน auth proxy เลย** — จะเข้าถึงคอนเทนเนอร์ในชื่อ **bridge gateway** (`172.x.0.1`)
> ใครก็ตามที่เอา IP นี้ (หรือ `172.16.0.0/12`, `0.0.0.0/0`, `::/0`) ไปใส่ `AUTH_TRUSTED_PROXIES` จึงเท่ากับ **เชื่อทั้ง LAN**
> แล้วทุกคนปลอม `x-user-id` เป็นใครก็ได้; เซิร์ฟเวอร์จะพิมพ์เตือนหนึ่งบรรทัดตอน start ถ้าเจอ proxy list แบบนี้
> (`docker-compose.yml` ในรีโปนี้ publish `5001:5002` อยู่ — ใช้ได้ตราบที่ยังเป็น `AUTH_MODE=none`;
> พอเปิด header mode ต้องเอา `ports:` นี้ออกหรือผูกกับ `127.0.0.1` ให้ proxy เป็นทางเข้าทางเดียว)

วิธีที่ปลอดภัย (proxy กับ boards อยู่ network เดียวกัน, ไม่ publish port ของ boards):

```yaml
services:
  boards:
    # ไม่มี ports: เลย — proxy เข้าถึงผ่านชื่อ service ใน network นี้เท่านั้น
    expose: ["5002"]
    networks: [boards-net]
    environment:
      AUTH_MODE: header
      AUTH_TRUSTED_PROXIES: "172.19.0.2" # ที่อยู่คอนเทนเนอร์ proxy ใน network นี้
  proxy:
    ports: ["5001:80"]        # พอร์ตเดียวที่เปิดออกนอก
    networks: [boards-net]

networks:
  boards-net:
```

1. ถ้าจำเป็นต้อง publish จริง ๆ ให้ผูกกับ loopback: `ports: ["127.0.0.1:5001:5002"]` (แล้วให้ proxy บนเครื่อง host ต่อเข้ามา)
2. `AUTH_TRUSTED_PROXIES` ต้องเป็น **ที่อยู่/ซับเน็ตของคอนเทนเนอร์ proxy** เท่านั้น — ไม่ใช่ subnet ของ bridge ที่ client เดินเข้ามา
   (`docker network inspect <net>` ดู gateway; IP ที่ลงท้าย `.1` คือฝั่งที่ทุก client ดูเหมือนมาจาก — ห้ามใส่)
3. ตรวจจากเครื่องอื่นใน LAN (ไม่ใช่จาก host): ยิง header ปลอมตรงไปที่ port ของ boards
   `curl -H "x-user-id: fake" http://<host>:5001/api/me` ต้องได้ `{"anonymous":true}` หรือ **ต่อไม่ติดเลย** (ไม่มีทางเข้าตรง = ดีที่สุด)
   ถ้าได้ `{"id":"fake",…}` แปลว่ายังเปิดช่องอยู่ — และถ้า log ตอน start ขึ้นบรรทัด `warn AUTH_TRUSTED_PROXIES trusts …` ก็แปลว่า proxy list กว้างเกิน

### เชื่อม SSO (Keycloak/Microsoft Entra ID/OIDC)

โหมด `oidc` ให้แอปล็อกอินเองด้วย authorization code + PKCE (S256) แล้วเก็บ session ใน cookie ที่เซ็นด้วย `SESSION_SECRET`
ไม่ต้องมี reverse proxy คั่น — ใช้ได้กับ Keycloak, Microsoft Entra ID (Azure AD) และ provider มาตรฐานที่ทำ discovery (`/.well-known/openid-configuration`) และ JWKS
ตัวอย่าง Keycloak อยู่ในข้อ 1–3 ด้านล่าง; ถ้าใช้ Entra ให้ข้ามไปหัวข้อ **“3.1) Microsoft Entra ID”**

**1) ตั้ง client ฝั่ง provider** (ตัวอย่าง Keycloak 26):

1. สร้าง realm เช่น `boards` แล้วสร้าง client ชื่อ `boards`
2. เปิด **Client authentication** (confidential client) และ **Standard flow** — ปิด implicit/direct access
3. **Valid redirect URIs**: `http://localhost:5001/auth/callback` (ท้องถิ่น) และ `https://boards.example.com/auth/callback` (จริง)
4. **Valid post logout redirect URIs**: `http://localhost:5001/*` และ `https://boards.example.com/*`
5. เปิด **Proof Key for Code Exchange (PKCE)** เป็น `S256` (แอปส่ง `code_challenge` ให้ทุกครั้งอยู่แล้ว)
6. ให้ roles ไปอยู่ใน ID token: เพิ่ม client scope `roles` เป็น default ของ client แล้วเปิด mapper `realm roles` (Client scopes → roles → Mappers) ที่ **Add to ID token = ON** — ค่าเริ่มต้นของ Keycloak ใส่ roles ใน access token แต่ไม่ใส่ใน ID token
7. คัดลอก client secret ไปใส่ `OIDC_CLIENT_SECRET`

ถ้า role อยู่คนละที่ ให้ตั้ง `OIDC_ROLES_CLAIM` เป็น path เต็ม เช่น `resource_access.boards.roles` หรือ `groups`
role ที่ตรงกับ `ROOM_ADMIN_ROLE` (ค่าเริ่มต้น `boards-admin`) จะเห็นและจัดการได้ทุกห้อง

**2) รัน Keycloak ท้องถิ่น** (อยู่ใน compose profile `sso` จึงไม่ start ตอน `docker compose up` ปกติ):

```bash
docker compose --profile sso up -d keycloak
# ครั้งแรก import realm สำเร็จแล้ว เปิด http://localhost:8080 (admin / admin)
# ผู้ใช้ทดสอบ: alice / alice (มี role boards-admin), bob / bob
```

realm ตัวอย่างอยู่ที่ `docker/keycloak/realm-boards.json` — client `boards` เป็น confidential, secret `boards-development-secret`,
redirect URI `http://localhost:5001/auth/callback` และ post-logout `http://localhost:5001/*` พร้อม mapper ที่ใส่ `realm_access.roles` ใน ID token
(ใช้เฉพาะเครื่อง dev — secret นี้ห้ามใช้จริง)

**3) รัน boards ด้วยโหมด oidc** (จากรากรีโป; ต้องมี `app/dist` จาก `npm run build` แล้ว):

```bash
AUTH_MODE=oidc \
OIDC_ISSUER=http://localhost:8080/realms/boards \
OIDC_CLIENT_ID=boards \
OIDC_CLIENT_SECRET=boards-development-secret \
PUBLIC_URL=http://localhost:5001 \
SESSION_SECRET="$(openssl rand -hex 32)" \
AUTH_REQUIRED=1 \
PORT=5001 node app/server.mjs
```

เปิด `http://localhost:5001` → ถูกพาไปหน้า Keycloak → ล็อกอิน `alice` → กลับมาที่ catalog พร้อมชื่อและปุ่ม “ออกจากระบบ”
ถ้าไม่ตั้ง `AUTH_REQUIRED` ผู้ใช้ที่ยังไม่ล็อกอินยังเปิดดูได้ (เห็นเฉพาะห้อง `everyone`) และจะมีปุ่ม “เข้าสู่ระบบ” ให้กด

**3.1) Microsoft Entra ID (Azure AD)** — app registration แบบ single tenant + v2.0 endpoint

แอปตรวจ `iss` ของ ID token กับ issuer ที่ตั้งไว้ตรง ๆ จึงรองรับเฉพาะ **tenant เดียว** และต้องใช้ issuer ที่มี **Directory (tenant) ID** เป็น GUID เท่านั้น
ถ้าใส่ `/common`, `/organizations`, `/consumers`, โดเมน `contoso.onmicrosoft.com` หรือ endpoint v1 เซิร์ฟเวอร์จะไม่ยอม start และบอกค่าที่ถูกต้องใน log (ไม่รองรับ multi-tenant issuer validation)

**สิ่งที่ควรขอจาก Microsoft/IT admin:**

- **Directory (tenant) ID** เป็น GUID (Entra admin center → Overview → Directory ID) — ไม่ใช่ชื่อโดเมน
- สิทธิ์สร้าง **App registration** (หรือให้ IT สร้างแล้วส่ง `OIDC_CLIENT_ID`/`OIDC_CLIENT_SECRET` มาให้) และสิทธิ์สร้าง client secret
- ลงทะเบียน **redirect URI** `<PUBLIC_URL>/auth/callback` แบบ platform **Web** และเพิ่ม `<PUBLIC_URL>/` สำหรับ post-logout; ถ้า portal บังคับ ให้ใส่ **front-channel logout URL** เป็น `<PUBLIC_URL>/`
- สิทธิ์ **assign app role** ให้ผู้ใช้/กลุ่มใน **Enterprise applications** (ไม่ใช่แค่สร้าง role ใน App registration)
- ถ้าจะใช้กลุ่ม: **object ID ของกลุ่ม** (ไม่ใช่ชื่อกลุ่ม) และอนุญาตให้ส่ง **groups claim แบบ Group ID** ใน ID token
- ยืนยันว่า tenant ไม่บล็อก user consent จนแอปขอ scope `openid profile email` ไม่ได้ (บาง org ต้องให้ admin consent ก่อน)
- ไม่ต้องขอ `offline_access` หรือ refresh token — แอปใช้ session cookie อายุ `SESSION_TTL` แล้วล็อกอินใหม่เมื่อหมดอายุ
- ถ้าองค์กรใช้ Conditional Access/MFA ผู้ใช้จะเจอหน้าของ Microsoft เอง แอปไม่ต้องตั้งค่าเพิ่ม

**1) สร้าง App registration**

1. Entra admin center → **Applications → App registrations → New registration**
2. ตั้งชื่อ เช่น `Excalidraw Boards` และเลือก **Accounts in this organizational directory only (Single tenant)**
3. **Redirect URI**: เลือก platform **Web** แล้วใส่ `<PUBLIC_URL>/auth/callback` เป๊ะ ๆ เช่น `https://boards.example.com/auth/callback` (ตอน dev ใช้ `http://localhost:5001/auth/callback` ได้) — เพิ่ม `<PUBLIC_URL>/` (เช่น `https://boards.example.com/`) เป็น redirect URI อีกตัวด้วย เพราะ Entra ต้องให้ `post_logout_redirect_uri` ตรงกับ redirect URI ที่ลงทะเบียนไว้ ไม่งั้น logout แล้วจะเจอ error `AADSTS50011`
4. **Authentication → Front-channel logout URL**: ใส่ `<PUBLIC_URL>/` ถ้า portal ให้กรอก (แอปนี้ใช้ RP-initiated logout ผ่าน `end_session_endpoint` เป็นหลัก; ไม่ได้ประมวลผล front-channel logout — ค่า `/` แค่ให้ iframe ไม่ 404)
5. **Certificates & secrets → New client secret** แล้วคัดลอกเฉพาะช่อง **Value** (ไม่ใช่ Secret ID) ไปเป็น `OIDC_CLIENT_SECRET` — ตั้งวันหมดอายุและวางแผน rotate; secret ที่หายไปจะทำให้ล็อกอินไม่ได้จนกว่าจะออกใหม่
6. **Token configuration → Add groups claim** (เฉพาะเมื่อจะใช้ `OIDC_ROLE_GROUPS`): เลือก **Groups assigned to the application** (หรือ Security groups ตามนโยบาย) และรูปแบบ **Group ID** เพื่อให้ ID token มี object ID ของกลุ่ม; ถ้าไม่ใช้กลุ่มข้ามข้อนี้ได้
7. ไม่ต้องเพิ่ม Microsoft Graph API permission สำหรับล็อกอิน — scope `openid profile email` พอ

**2) สร้าง app role `boards-admin` และ assign ให้คน/กลุ่ม**

1. App registration → **App roles → Create app role**
   - Display name: `Boards Admin`
   - Allowed member types: **Users/Groups**
   - Value: `boards-admin` — ต้องตรงกับ `ROOM_ADMIN_ROLE` (ค่าเริ่มต้น `boards-admin`) เป๊ะ ๆ
   - Description: อะไรก็ได้ แล้วติ๊ก **Enable**
2. ไปที่ **Enterprise applications** → ค้นหาแอปชื่อเดียวกัน → **Users and groups → Add user/group** → เลือก role `Boards Admin`
   - ต้อง assign ที่ Enterprise applications ไม่ใช่แค่สร้าง role ใน App registration; ถ้าไม่ assign ผู้ใช้จะล็อกอินได้แต่ `roles` จะว่าง
3. ให้ผู้ใช้ **logout/login ใหม่** (หรือรอ propagation 5–10 นาที) เพื่อให้ `roles` claim ปรากฏใน ID token
4. ถ้าให้สิทธิ์ผ่านกลุ่มแทนการ assign รายคน: สร้าง/เลือกกลุ่มใน Entra แล้ว assign กลุ่มนั้นกับ role `Boards Admin`; จากนั้นตั้ง `OIDC_ROLE_GROUPS=boards-admin=<group-object-id>` (คั่นหลายกลุ่มด้วย comma) — แอปจะให้ role เมื่อ `groups` claim มี object ID นั้น
5. **Groups overage**: ถ้าผู้ใช้อยู่เกินเพดานกลุ่มของ Entra ID token จะมี `_claim_names.groups` แทนรายการกลุ่ม แอปจะ log warning และ **ล็อกอินต่อได้** แต่ role จาก `OIDC_ROLE_GROUPS` จะใช้ไม่ได้ในรอบนั้น — ทางแก้คือ assign app role โดยตรงให้ผู้ใช้ หรือลดจำนวนกลุ่ม

**3) ตั้ง env แล้วรัน**

```bash
AUTH_MODE=oidc \
AUTH_REQUIRED=1 \
OIDC_ISSUER=https://login.microsoftonline.com/<tenant-id>/v2.0 \
OIDC_CLIENT_ID=<application-client-id> \
OIDC_CLIENT_SECRET=<client-secret-value> \
OIDC_ROLES_CLAIM=roles \
PUBLIC_URL=https://boards.example.com \
SESSION_SECRET="$(openssl rand -hex 32)" \
node app/server.mjs
```

- `<tenant-id>` คือ **Directory (tenant) ID GUID**; อย่าใช้ `/common` หรือ `/organizations` — เซิร์ฟเวอร์จะปฏิเสธตอน start พร้อมบอกให้ใช้ tenant ID
- `OIDC_ROLES_CLAIM=roles` ไม่ต้องใส่ก็ได้ เพราะแอป auto-default เป็น `roles` เมื่อ issuer host เป็น `login.microsoftonline.com`; แต่ใส่ให้ชัดเจนอ่านง่ายกว่า (ถ้าตั้งเอง ค่าที่ตั้งจะชนะ)
- ถ้าใช้สิทธิ์จากกลุ่ม เพิ่ม `OIDC_ROLE_GROUPS=boards-admin=<group-object-id>`; claim ของกลุ่มค่าเริ่มต้นคือ `groups` (เปลี่ยนได้ด้วย `OIDC_GROUP_CLAIM`)
- scope ค่าเริ่มต้นคือ `openid profile email` — **ไม่ต้องใส่ `offline_access`**
- `PUBLIC_URL` ต้องเป็น origin ที่เบราว์เซอร์เห็นจริง และ redirect URI ใน App registration ต้องมีทั้ง `${PUBLIC_URL}/auth/callback` และ `${PUBLIC_URL}/` เป๊ะ ๆ

**4) ตรวจว่าได้ผล**

- เปิด `<PUBLIC_URL>` → ถูกพาไป `login.microsoftonline.com` → ล็อกอิน → กลับมาที่ `/auth/callback` → เห็นชื่อและปุ่ม “ออกจากระบบ”
- กด logout → เบราว์เซอร์ไปที่ `end_session_endpoint` ของ Entra พร้อม `client_id` และ `post_logout_redirect_uri` แล้วกลับมาที่ `<PUBLIC_URL>/` (ถ้ามีหลายบัญชีลงชื่อไว้ Entra อาจแสดงหน้าเลือกบัญชี — ยัง logout ได้ปกติ; เราไม่ส่ง `logout_hint` เพราะ Entra ต้องการค่า `login_hint` ไม่ใช่ UPN/อีเมล)
- ถ้าชื่อที่แสดงเป็นอีเมล: บาง guest account ไม่มี `name` claim แอปจะถอยไปใช้ `preferred_username` แล้ว `email` ตามลำดับ
- ถ้า `roles` ว่าง: ตรวจว่า assign role ที่ **Enterprise applications** แล้ว, ยังไม่หมดอายุ secret และได้ล็อกอินใหม่หลัง assign
- แอปใช้ `oid` เป็น id ของผู้ใช้ (stable กว่า `sub` ซึ่งเป็น pairwise กับ client นี้) และถอยไปใช้ `sub` เมื่อไม่มี `oid` — คนเดิมจึงได้ id เดิมทุกครั้งที่ล็อกอิน และห้อง/เจ้าของห้องยังผูกกับคนเดิม

**5) ค่าที่ต้องตรงกัน**

| ที่ | ค่า |
|---|---|
| redirect URI ใน client | `${PUBLIC_URL}/auth/callback` เป๊ะ ๆ (scheme/host/port ต้องตรงกับที่เบราว์เซอร์เห็น) |
| `PUBLIC_URL` | origin ที่เบราว์เซอร์ใช้จริง เช่น `https://boards.example.com` — ใช้สร้าง redirect URI และตัดสินว่า cookie ต้อง `Secure` ไหม (https = Secure) |
| `OIDC_ISSUER` | issuer ที่ตรงกับ `iss` ใน ID token เช่น `https://sso.example.com/realms/boards`; สำหรับ Entra ใช้ `https://login.microsoftonline.com/<tenant-id>/v2.0` (GUID ของ tenant เท่านั้น — `/common` และ `/organizations` ถูกปฏิเสธตอน start) อย่าใส่ slash เกิน |
| post-logout | `${PUBLIC_URL}/` ต้องอยู่ใน post logout redirect URI ของ client (Keycloak) หรือลงทะเบียนเป็น redirect URI ใน App registration ของ Entra และถูกส่งเป็น `post_logout_redirect_uri` ไปที่ `end_session_endpoint` ไม่งั้นผู้ใช้จะไม่ถูกพากลับ |

- **อีเมลจาก token**: ใช้ `email` claim ถ้ามันหน้าตาเป็นอีเมลจริง (`a@b.c`); ถ้าไม่มีหรือมีค่าแต่ไม่ใช่อีเมล จะใช้ `preferred_username` ที่เป็นอีเมลแทน (Keycloak/Entra บาง realm ใส่ login name ไว้ที่นั่น), และถ้าไม่มีทั้งคู่ อีเมลเป็น `null` — ไดเรกทอรีใน dialog ห้องจึงไม่แสดงค่าขยะ
- **session cookie**: `boards_session` เป็น HttpOnly, SameSite=Lax, `Path=/`, อายุ `SESSION_TTL` (ค่าเริ่มต้น 8h), `Secure` เมื่อ `PUBLIC_URL` เป็น https — ข้างในมีแค่ id/name/email/ชื่อ role (ไม่เกิน 8)/exp **ไม่เก็บ id_token และไม่เก็บ group ids** เซ็นด้วย HMAC-SHA256 จาก `SESSION_SECRET`; cookie ที่แก้ไข/หมดอายุถือเป็น anonymous
- **logout ผ่าน provider**: เรียก `end_session_endpoint` ด้วย `client_id` และ `post_logout_redirect_uri` (ไม่มี id_token ใน cookie จึงไม่ใช้ `id_token_hint`; ไม่ส่ง `logout_hint` เพราะ Entra กำหนดให้ใช้ค่า `login_hint` ไม่ใช่ UPN/อีเมล — ถ้ามีหลายบัญชี Entra อาจให้เลือกบัญชี); discovery ล่มก็ยังล้าง cookie ฝั่งแอปแล้วกลับ `/`
- **state/nonce/PKCE** เก็บใน cookie `boards_oidc_state` อายุ 10 นาที (HttpOnly, SameSite=Lax) — callback ที่ state ไม่ตรงหรือไม่มี cookie ตอบ `400`
- **returnTo ต้องเป็น path เดียวกันเท่านั้น**: `/b/...`, `/new` ฯลฯ; ค่าที่เป็น `//evil.example`, `https://…` หรือมี `\` ถูกปฏิเสธแล้วกลับไป `/` (กัน open redirect)
- **`SESSION_SECRET` บังคับในโหมด oidc** และต้องยาวอย่างน้อย 32 ตัวอักษร — ไม่มี/สั้นเกิน เซิร์ฟเวอร์ไม่ยอม start (เหมือน config ผิดตัวอื่น) การเปลี่ยน secret = ทุก session หลุดพร้อมกัน
- **`AUTH_REQUIRED=1` + oidc**: หน้า `/`, `/index.html`, `/b/<id>`, `/new` ตอบ `302` ไป `/auth/login?returnTo=<path>`; `/api/*`, `/scenes/…`, `/gallery/…` และ WebSocket ยัง `401` (ไม่ redirect) เพื่อให้สคริปต์เห็นการปฏิเสธจริง — `/api/health`, `/api/me`, `/auth/*`, `/assets/*` เข้าถึงได้เสมอ
- **โหมด `header` ยังใช้ได้เหมือนเดิม** (ไม่ต้องมี OIDC) และ `AUTH_MODE=none` คือค่าเริ่มต้นที่พฤติกรรมไม่เปลี่ยน — เลือกได้ทีละโหมดเท่านั้น
- ข้อจำกัดที่รู้: session เก็บใน cookie จึงเรียก logout ฝั่ง provider แบบ back-channel/front-channel ไม่ได้ (ใช้ RP-initiated logout แทน); Entra รองรับเฉพาะ single tenant — `/common` และ `/organizations` ไม่รองรับ; ถ้า groups overage เกิดขึ้น role จาก `OIDC_ROLE_GROUPS` จะใช้ไม่ได้ในรอบนั้น (app role ที่ assign ตรงยังใช้ได้); ถ้า role เปลี่ยนที่ provider ผู้ใช้จะเห็นค่าใหม่เมื่อ session หมดอายุ (หรือ logout/login ใหม่); ยังไม่มี refresh token — session หมดอายุแล้วต้องล็อกอินใหม่

**ใครถูกบันทึกบ้าง** (ทุกฟิลด์เป็น optional — ข้อมูลเก่าที่ไม่มีฟิลด์นี้ยังอ่าน/เขียนได้ปกติ):

| ที่ | ฟิลด์ |
|---|---|
| ตาราง `Board` | `createdBy`, `updatedBy` = `{id,name}` + `updatedAt` (ตอนสร้างบันทึกแค่ `createdBy`) |
| `Board` — เปลี่ยนชื่อ/คำอธิบาย/กลุ่ม/ห้อง | `updatedBy` + `updatedAt` |
| ตาราง `Category` | `createdBy` ตอนสร้าง, `updatedBy` ตอนเปลี่ยนชื่อ/สี |
| ตาราง `HistoryNote` | `{ boardId, name, actorId, actorName, savedAt }` — actor คือคนที่กดเซฟครั้งที่ทำให้เกิด snapshot นั้น; GET history แนบ `by` มาให้ทุกแถว (ไฟล์ `.gz` ไม่ถูกแตะ) |
| ตาราง `User` | `id`, `name`, `firstSeenAt`, `lastSeenAt` — อัปเดตไม่ถี่กว่าวินาทีละครั้งต่อคน |
| การกู้คืนประวัติ | ทั้ง snapshot ที่เกิดจากการกู้คืน และ snapshot "ก่อนกู้คืน" ถูกบันทึกด้วยชื่อคนที่กดกู้คืน |

โหมด `none` ไม่มีตัวตนจริง แต่ editor ยังส่งชื่อที่ผู้ใช้ตั้งเอง (ค่าเริ่มต้น `แขก NN`, เก็บใน `localStorage`) มากับคำขอเขียน
เซิร์ฟเวอร์จึงเก็บเป็น **soft actor** `{id:null, name:"แขก 42", soft:true}` เพื่อให้ panel ประวัติขึ้น "โดย …" ได้
ชื่อนี้เป็นแค่ป้าย ไม่ใช่ตัวตน: พอมี `AUTH_MODE=header` หรือ `oidc` ชื่อจากระบบผู้ใช้ชนะเสมอ และ editor จะเลิกใช้ชื่อที่ตั้งเอง

---

## API

| method | path | หมายเหตุ |
|---|---|---|
| GET | `/api/health` | `{ ok: true, commit, date, dataDir }` — `commit`/`date` มาจากตอน build (ไม่ตั้ง = `"dev"`); ตอบเสมอแม้เปิด `AUTH_REQUIRED=1` |
| GET | `/api/me` | `{id,name,email,roles,source}` ของผู้เรียก หรือ `{anonymous:true}` — ตอบเสมอแม้เปิด `AUTH_REQUIRED=1`; โหมด `oidc` เพิ่ม `authMode:"oidc"` กับ `loginUrl:"/auth/login"` ให้หน้าเว็บรู้ว่าจะพาไปล็อกอิน/ออกตรงไหน (โหมด `none`/`header` ไม่มีสองฟิลด์นี้) |
| GET | `/api/boards` | `{boards:[{id,title,subtitle,groupId,groupIds,roomId,type,bytes,updated,elements}]}` (`groupId` = กลุ่มเดียวของกระดาน หรือ `null`, `groupIds` = `[]`/`[groupId]` ไว้ให้การ์ดรุ่นเก่าอ่าน, `roomId` = ห้อง, `type` = `excalidraw`/`drawdb`) — `?room=<id>` กรองเฉพาะห้องนั้น (ห้องที่มองไม่เห็น 404, id ผิดรูปแบบ 400); ไม่ส่ง `?room=` = ทุกห้องที่เห็น (คำขอที่ไม่มีตัวตน = เฉพาะห้อง `everyone`) |
| POST | `/api/boards` | สร้างใหม่ body `{"name":"...","roomId":"...","type":"excalidraw"\|"drawdb"}` คืน `{id, scene, roomId, type}` (drawDB ยังมี scene ว่างเป็นที่คั่นให้ catalog รู้จักโฟลเดอร์); ไม่ส่ง `type` = `excalidraw`; ไม่ส่ง `roomId` = ห้อง `everyone` ตั้งต้น (ถ้าอยู่); ห้องที่มองไม่เห็น 403 |
| GET | `/api/boards/:id/diagram` | (drawDB) `{version, updatedAt, updatedBy, diagram, canWrite}` — `version:0, diagram:null` ถ้ายังไม่เคยเซฟ; `canWrite:false` สำหรับ viewer ทำให้ editor เปิด read-only; กระดานชนิดอื่น 400 |
| PUT | `/api/boards/:id/diagram` | (drawDB) body `{version, diagram}` — version ต้องตรงกับปัจจุบัน ไม่งั้น `409 {version}`; สำเร็จ `{version, updatedAt}`; diagram ต้องมี `tables`/`references` เป็น array (สูงสุด 5,000 แถว, 20MB) |
| PUT | `/api/boards/:id/diagram/preview` | (drawDB) body PNG (≤6MB) เก็บเป็น `drawdb-preview.png`; ไม่ใช่ PNG 415 |
| GET | `/api/boards/:id/diagram/export` | (drawDB) ดาวน์โหลด `diagram` เป็น `<id>.drawdb.json` |
| GET | `/api/boards/:id/diagram/history` | (drawDB) `{changes:[{name,at,bytes}], daily:[…]}` ใหม่สุดก่อน |
| POST | `/api/boards/:id/diagram/history/restore` | (drawDB) body `{name}` → เขียน snapshot เป็นเวอร์ชันใหม่; ชื่อผิด/traversal 400 |
| GET | `/api/boards/:id` | scene เต็ม |
| PUT | `/api/boards/:id` | เขียนทับ (validate `type === "excalidraw"`, `elements` เป็น array) |
| GET | `/api/boards/:id/history` | `{id, every, keep, days, changes:[{name,bytes,savedAt,by}], daily:[{name,date,bytes,savedAt,by}]}` ใหม่สุดก่อน — ไฟล์เป็น gzip; `by` = `{id,name}` ของคนที่ทำให้เกิด snapshot หรือ `null` |
| GET | `/api/boards/:id/history/changes/:name` | เนื้อ scene ใน snapshot (แตก gzip ให้แล้ว); ชื่อผิดรูปแบบ 400, ไม่พบไฟล์ 404 |
| GET | `/api/boards/:id/history/daily/:name` | เหมือนข้างบน แต่ของชั้น `daily` |
| POST | `/api/boards/:id/history/restore` | body `{"tier":"changes"\|"daily","name":"…"}` → เขียน snapshot นั้นทับ scene ของกระดาน คืน **scene ที่กู้คืน**; ก่อนเขียนจะเก็บ scene ปัจจุบันเป็น snapshot ใหม่ในชั้น `changes` ก่อนเสมอ (แม้ตัวนับยังไม่ครบ `HISTORY_EVERY`) แล้ว broadcast `{type:"update", scene, restore:true}` ให้ทุกแท็บของกระดาน (แท็บที่ได้ `restore` แทนที่ element ทั้งชุด ไม่ merge); `tier`/`name` ผิดรูปแบบหรือ traversal 400, ไม่พบไฟล์ 404 |
| GET | `/api/boards/:id/meta` | `{id,title,subtitle,tags,tagDetails,groupId,groupIds,createdBy?,updatedBy?,updatedAt?}` — `tagDetails` = tag ที่มีผล (ของกระดาน + ที่สืบจากกลุ่ม) พร้อม `source`/`sourceId`; `tags` เดิมยังคงไว้ให้ไคลเอนต์เก่า — `title` ว่างแปลว่าใช้ `id`, `groupId` เป็น `null` เมื่อไม่มีกลุ่ม และ `groupIds` เป็น `[]`/`[groupId]` เสมอ; ฟิลด์ผู้ใช้มีเฉพาะเมื่อรู้ตัวตนจริง (หรือมีชื่อจาก editor) |
| PATCH | `/api/boards/:id/meta` | เปลี่ยนชื่อ/กลุ่ม/ห้อง — `{"title":"..."}`, `{"groupId":"grp_…"}` (ตั้งกลุ่มเดียว, `""`/`null` = ล้าง, id ไม่มีจริง 404) หรือแบบเดิม `{"groupIds":["grp_…"]}` ที่ใส่ได้ไม่เกิน 1 id (`[]` = ล้าง, เกิน 1 ตัว 400); `{"roomId":"room_…"}` = ย้ายห้อง (ต้องเห็นทั้งสองห้อง, id ไม่มีจริง/มองไม่เห็น 404) — ส่ง `roomId` พร้อม `groupIds`/`groupId` พร้อมกันไม่ได้ (400) เพราะย้ายห้องถอดกลุ่มให้อยู่แล้ว; กลุ่มที่ย้ายมาใส่ต้องเป็นของห้องนั้น |
| DELETE | `/api/boards/:id` | ลบทั้งโฟลเดอร์ + แจ้ง socket (`{type:"deleted"}`) — **เฉพาะเจ้าของห้องของกระดาน** (สมาชิกได้ `403`); กระดานที่ไม่ผูกห้องยังลบได้เหมือนเดิม |
| GET | `/api/groups` | `{groups:[{id,name,color,roomId,createdAt,updatedAt,createdBy?,updatedBy?,count,tagDetails}]}` — `count` = จำนวนกระดานในกลุ่มนี้ (หนึ่งกระดานนับได้กลุ่มเดียว); `tagDetails` = tag ที่กลุ่มถือเอง (`source:"group"`); `?room=<id>` กรองเฉพาะห้อง |
| POST | `/api/groups` | สร้างกลุ่ม `{"name":"...","color":"...","roomId":"..."}` (ไม่ใส่สี = `violet`, ไม่ใส่ห้อง = ห้อง `everyone`); ชื่อซ้ำ *ในห้องเดียวกัน* 409 |
| PATCH | `/api/groups/:id` | เปลี่ยนชื่อ/สี |
| DELETE | `/api/groups/:id` | ลบกลุ่ม — กระดานที่อยู่ในกลุ่มนี้กลายเป็น “ไม่มีกลุ่ม” (กระดานไม่ถูกลบ); คืน `{deleted, moved}` — **เฉพาะเจ้าของห้อง** (สมาชิกได้ `403`) |
| GET | `/api/rooms/:id/tags` | `{tags:[{id,name,color,order,boardCount,groupCount}]}` — tag ของห้องนั้น (เฉพาะคนที่เห็นห้อง; มองไม่เห็น = 404) |
| POST | `/api/rooms/:id/tags` | สร้าง tag `{"name":"...","color":"...","order":0}` — สมาชิกในห้องสร้างได้; ชื่อว่าง 400, ชื่อซ้ำในห้อง 409 |
| PATCH | `/api/rooms/:id/tags/:tagId` | เปลี่ยนชื่อ/สี/ลำดับ (`name`, `color`, `order`) — สมาชิกในห้องแก้ได้ |
| DELETE | `/api/rooms/:id/tags/:tagId` | ลบ tag ออกจากทุกกระดาน/กลุ่ม — **เฉพาะเจ้าของห้อง** (สมาชิก 403) |
| GET | `/api/boards/:id/tags` | `{tags:[...]}` — tag ที่มีผลกับกระดาน: ของตัวเองก่อน แล้วตามด้วย tag ที่สืบมาจากกลุ่ม (`source:"group"`, `sourceId`) |
| POST | `/api/boards/:id/tags` | เพิ่ม tag ของตัวเอง `{"tagId":"..."}` — tag ต้องเป็นของห้องเดียวกับกระดาน (คนละห้อง 409) |
| DELETE | `/api/boards/:id/tags/:tagId` | เอา tag ของตัวเองออก — tag ที่สืบมาจากกลุ่มลบไม่ได้ (409 ให้เปลี่ยนที่กลุ่ม) |
| POST | `/api/boards/:id/tags/swap` | สลับ tag `{"from":"...","to":"..."}` — ใช้ตอนลากข้าม frame ในโหมดดูตาม Tag; tag อื่นคงอยู่, `from` ที่สืบมาจากกลุ่ม 409 |
| GET | `/api/groups/:id/tags` | `{tags:[...]}` — tag ที่กลุ่มถือเอง (กระดานในกลุ่มเห็นเป็น tag สืบทอด) |
| POST | `/api/groups/:id/tags` | เพิ่ม tag ให้กลุ่ม `{"tagId":"..."}` |
| DELETE | `/api/groups/:id/tags/:tagId` | เอา tag ออกจากกลุ่ม (กระดานในกลุ่มหยุดสืบทอด tag นี้) |
| GET | `/api/search?q=…` | `{q, boards:[{id,title,type,roomId,roomName,groupId,groupName,tags:[{id,name,color,source}],updatedAt,match:{field,at,length,text}}], total, limit}` — ค้นทุกห้องที่ผู้เรียกอ่านได้ (ตัวตัดสินสิทธิ์เดียวกับ `/api/rooms` + `/api/boards`); `match.field` = `title`/`group`/`tag` ทีละใบ (ชื่อตรงก่อน > ขึ้นต้น > กลาง > กลุ่ม > tag, เท่ากัน = ใหม่สุดก่อน), `at`/`length` บอกช่วงที่ตรงไว้ทำไฮไลต์; `q` ว่างหรือมีแต่ช่องว่าง = `[]`, ยาวเกิน 64 ตัวอักษร (นับเป็นตัวอักษร) = `400`, `%`/`_` เป็นตัวอักษรจริง; สูงสุด 50 ใบ (`total` นับทั้งหมด); คำขอที่ไม่มีตัวตนเห็นเฉพาะห้อง `everyone` |
| GET | `/api/rooms` | `{rooms:[{id,name,color,everyone,role,memberCount,boardCount}]}` — เฉพาะห้องที่ผู้เรียกเห็น (`role` = บทบาทของเขาในห้องนั้น) |
| POST | `/api/rooms` | สร้างห้อง `{"name":"...","color":"...","everyone":true\|false}` (ไม่ใส่สี = `violet`); ผู้สร้างเป็นเจ้าของห้อง; ชื่อซ้ำ 409, ชื่อว่างหรือเกิน 40 ตัว 400 |
| PATCH | `/api/rooms/:id` | เปลี่ยนชื่อ/สี/`everyone` — เฉพาะเจ้าของห้อง (คนอื่น 403), ไม่ได้ส่งอะไรเลย 400, ชื่อไปชนห้องอื่น 409 |
| DELETE | `/api/rooms/:id` | ลบห้อง — ลบได้เฉพาะห้องว่าง (ยังมีกระดาน/กลุ่ม 409 บอกจำนวน) |
| GET | `/api/users?q=…` | `{users:[{id,name,email}], q}` — ค้นชื่อ/อีเมลแบบไม่สนตัวพิมพ์ (substring), `q` สั้นกว่า 2 ตัวอักษรคืน `[]`, สูงสุด 10 คน; ไม่ได้ล็อกอิน 401, `AUTH_MODE=none` 404; **เฉพาะเจ้าของห้อง (หรือ role `ROOM_ADMIN_ROLE`) เรียกได้ — คนอื่น 403** เพราะไดเรกทอรีเปิดช่องให้ค้นอีเมลของทุกคน; `q` ยาวเกิน 64 ตัวอักษร = `400`, `%`/`_` ถือเป็นตัวอักษรจริง ไม่ใช่ wildcard |
| GET | `/api/rooms/:id/members` | `{room, members:[{userId,role,name,email,addedBy?,addedAt}]}` — `name`/`email` มาจากไดเรกทอรีคน (คนที่ไม่เคยถูกเห็นจะเป็น `null`) |
| POST | `/api/rooms/:id/members` | เพิ่มสมาชิก `{"userId":"…","role":"owner"\|"editor"\|"viewer"}` — เฉพาะเจ้าของห้อง; ไม่ส่ง role = editor, ส่ง `"member"` ถือเป็น editor; คนเดิม 409, role แปลก 400 |
| PATCH | `/api/rooms/:id/members/:userId` | เปลี่ยนบทบาทสมาชิก (`owner`/`editor`/`viewer`; `member` = editor) — ลดเจ้าของคนสุดท้ายไม่ได้ (409) |
| DELETE | `/api/rooms/:id/members/:userId` | เอาออกจากห้อง — สมาชิกถอนตัวเองได้, เจ้าของเอาคนอื่นออกได้, เจ้าของคนสุดท้ายออกไม่ได้ (409) |

WebSocket: `/ws/board/<id>?name=<ชื่อผู้ใช้>&sid=<รหัสแท็บ>` — ตัวตนมาจาก `resolveUser()` ตัวเดียวกับ HTTP (`name` ใน query เป็นแค่ชื่อของแท็บในโหมด `none`; เปิด `AUTH_REQUIRED=1` แล้วไม่มีตัวตน = upgrade ถูกปฏิเสธ 401, `Origin` ที่ไม่ใช่เว็บเดียวกันหรือไม่อยู่ใน `ALLOWED_ORIGINS` = 403) — ฝั่งเซิร์ฟเวอร์ส่ง `welcome`, `presence`, `update` (และ `role` เมื่อบทบาทของตนเปลี่ยนกลางคัน: เปลี่ยนบทบาท, ถูกถอดออก, ห้องเปลี่ยน)
(มี `restore: true` เมื่อมาจากการกู้คืนประวัติ), `saved`/`save-failed`, `pointer`, `meta`, `deleted` — `welcome` มี `canWrite`/`role`; viewer ได้ `canWrite:false` และเฟรม `update` ที่ส่งมาจะถูกตอบ `read-only` โดยไม่ถูกบันทึก

---

## Environment

| var | ค่าเริ่มต้น | ความหมาย |
|---|---|---|
| `PORT` | `5002` | พอร์ตในคอนเทนเนอร์ (compose แมปออกเป็น 5001) |
| `DATA_DIR` | `/data` | โฟลเดอร์กระดาน (mount จาก `gallery/scenes`) |
| `DATABASE_URL` | `file:<DATA_DIR>/boards.db` | ฐานข้อมูล metadata ของ Prisma; เปลี่ยนเป็น `postgresql://…` ได้หลังสร้าง baseline ใหม่ (ดูหัวข้อที่เก็บข้อมูล) |
| `GALLERY_DIR` | `/gallery` | catalog ที่ generate แล้ว (mount จาก `gallery/site`) |
| `APP_DIR` | `/srv/dist` | ไฟล์ SPA ที่ build แล้ว |
| `DRAWDB_DIR` | `./vendor/drawdb/dist` (ใน image `/srv/dist/drawdb`) | ไฟล์ drawDB SPA ที่ build แล้ว; ไม่มี = `/d/<id>` ขึ้นข้อความให้ build |
| `HISTORY_EVERY` | `30` | เก็บ change snapshot ทุกกี่ครั้งที่เซฟ (`1` = ทุกครั้ง) |
| `HISTORY_KEEP` | `50` | จำนวน change snapshot ต่อกระดาน (`0` = ปิด history ทั้งหมด) |
| `HISTORY_DAYS` | `30` | จำนวนวันของ daily snapshot (`0` = ไม่เก็บ daily) |
| `HISTORY_MIGRATE` | `1` | `0` = ไม่แปลงไฟล์ history รุ่นแบนตอน start |
| `TZ` | `Asia/Bangkok` | เขตเวลาที่ใช้แบ่ง "วัน" ของ daily snapshot (ตาม environment ของ container) |
| `BUILD_COMMIT` | `dev` | commit ของ build ที่ตอบอยู่ — ส่งเข้ามาตอน `docker compose build` และอ่านได้ที่ `/api/health` |
| `BUILD_DATE` | `dev` | วันที่ build ในรูปแบบเดียวกัน, โผล่ที่ `/api/health` |
| `HEARTBEAT_MS` | `30000` | ช่วง ping ตรวจ socket ที่ตายแล้ว |
| `GALLERY_BUILD` | `/srv/tools/build.mjs` | สคริปต์ที่เซิร์ฟเวอร์เรียกหลังกระดานเปลี่ยน (`--no-render`); ไม่ตั้ง = ไม่ refresh เอง |
| `SKIP_MIGRATE` | `0` | `1` = ไม่ migrate กระดานรุ่นแบนตอน start |
| `SKIP_GALLERY` | `0` | `1` = ไม่เขียน catalog ตอน start (เช่น mount `/gallery` แบบอ่านอย่างเดียว) |
| `AUTH_MODE` | `none` | `none` = ไม่มีผู้ใช้ (พฤติกรรมเดิม), `header` = อ่านตัวตนจาก header ของ proxy, `oidc` = ล็อกอินผ่าน OIDC; ค่าอื่น = ไม่ยอม start |
| `AUTH_REQUIRED` | `0` | `1` = `/api/*`, WebSocket และเนื้อหากระดาน (`/`, `/b/<id>`, `/scenes/…`, `/gallery/…`) ต้องมีตัวตน (401) — `/api/health` กับ `/api/me` ยังตอบได้เสมอ; โหมด `oidc` เปลี่ยนเฉพาะหน้า `/`, `/index.html`, `/b/<id>`, `/new` เป็น `302` ไป `/auth/login` |
| `AUTH_TRUSTED_PROXIES` | `127.0.0.1,::1` | IP/CIDR ของ peer ที่เชื่อ header ได้ (คั่นด้วย comma) |
| `AUTH_HEADER_ID` | `x-user-id` | header ของ id ผู้ใช้ (โหมด `header`) |
| `AUTH_HEADER_NAME` | `x-user-name` | header ของชื่อที่แสดง (รองรับไทย) |
| `AUTH_HEADER_EMAIL` | `x-user-email` | header ของอีเมล |
| `AUTH_HEADER_ROLES` | `x-user-roles` | header ของสิทธิ์ คั่นด้วย comma |
| `OIDC_ISSUER` | — | issuer ของ provider เช่น `https://sso.example.com/realms/boards`; Entra ใช้ `https://login.microsoftonline.com/<tenant-id>/v2.0` (GUID เท่านั้น) — discovery อ่านจาก `<issuer>/.well-known/openid-configuration` (บังคับในโหมด `oidc`) |
| `OIDC_CLIENT_ID` | — | client id ที่ลงทะเบียนกับ provider (บังคับ) |
| `OIDC_CLIENT_SECRET` | (ว่าง) | client secret ของ confidential client; ไม่ใส่ = public client (ต้องเปิด PKCE ซึ่งแอปส่ง S256 ให้ทุกครั้ง) |
| `PUBLIC_URL` | — | origin ที่เบราว์เซอร์ใช้เปิดแอป เช่น `https://boards.example.com` — redirect URI คือ `${PUBLIC_URL}/auth/callback` และ post-logout คือ `${PUBLIC_URL}/` (บังคับ, ห้ามมี path) |
| `OIDC_SCOPES` | `openid profile email` | scope ที่ขอ; ต้องมี `openid`; ไม่ต้องใส่ `offline_access` (แอปไม่ใช้ refresh token) |
| `SESSION_SECRET` | — | กุญแจ HMAC สำหรับเซ็น state/session cookie — **อย่างน้อย 32 ตัวอักษร** และต้องไม่ซ้ำกับ secret อื่น (`openssl rand -hex 32`); โหมด `oidc` ไม่มี/สั้นเกิน = ไม่ยอม start |
| `SESSION_TTL` | `8h` | อายุ session; รับ `30m`, `8h`, `7d` หรือจำนวนวินาที (1 วินาที – 30 วัน) |
| `OIDC_ROLES_CLAIM` | `realm_access.roles` (Entra: `roles`) | path ใน ID token ที่เก็บ roles (คั่นด้วยจุด) — Keycloak ใช้ `realm_access.roles`; ถ้า issuer host เป็น `login.microsoftonline.com` และไม่ได้ตั้งค่านี้ แอปจะใช้ `roles` ให้อัตโนมัติ; ค่าที่ตั้งเองชนะเสมอ |
| `OIDC_GROUP_CLAIM` | `groups` | path ของ claim ที่เก็บ group object IDs ใช้กับ `OIDC_ROLE_GROUPS` (Entra ส่งเป็น array ของ GUID) |
| `OIDC_ROLE_GROUPS` | (ว่าง) | แมป role จากกลุ่ม: `role=group-object-id` คั่นหลายรายการด้วย comma เช่น `boards-admin=1111…,viewer=2222…` — group ID ตรงแบบไม่คำนึงถึงตัวพิมพ์เล็ก-ใหญ่; role ที่แมปจะถูกใส่ก่อน roles ปกติ จึงไม่ถูก roles อื่นตัดออกจากเพดาน 8 role; ถ้า token มี `_claim_names.groups` (overage) จะ log warning และข้ามการแมปกลุ่ม |
| `OIDC_NAME_CLAIM` | `name` | path ของชื่อที่แสดง; ถ้าไม่มีจะถอยไปใช้ `preferred_username` แล้ว `email` ตามลำดับ (id ผู้ใช้ใช้ `oid` ก่อน `sub`) |
| `ROOM_ADMIN_ROLE` | `boards-admin` | ชื่อ role ที่ถือว่าเป็นผู้ดูแลทุกห้อง (เห็น/จัดการได้หมด) — role มาจาก claim ข้างบน จึงใช้ร่วมกับ `oidc` ได้ |
| `ALLOWED_ORIGINS` | (ว่าง) | origin อื่นที่ยิงคำขอเขียนข้อมูลเข้ามาได้ นอกเหนือจาก host ของตัวเอง (คั่นด้วย comma เช่น `https://boards.example.com`); ค่าที่ผิดรูปแบบ = ไม่ยอม start |

> `MAX_BODY` ไม่ใช่ env — เพดาน payload ตอน PUT และข้อความ WebSocket ตรึงไว้ที่ 32MB
> ใน `app/server.mjs` (`const MAX_BODY = 32 * 1024 * 1024;`)

---

## เทสต์

ทุกตัวสตาร์ทเซิร์ฟเวอร์ชั่วคราวใน temp เอง ไม่แตะ `gallery/scenes` ของจริง:

```bash
node scripts/test-board-storage.mjs    # โฟลเดอร์ต่อกระดาน, history (changes/daily), meta, DELETE
node scripts/test-db.mjs               # import จาก JSON + idempotent, CRUD ห้อง/กลุ่ม, ย้ายห้อง, ลบห้องที่มีกระดาน, restart
node scripts/test-history.mjs          # history 2 ชั้น: ทุก 30 เซฟ, daily ต่อวัน, prune, counter, migrate ไฟล์เก่า, traversal
node scripts/test-history-restore.mjs  # กู้คืน: เขียนทับด้วย snapshot ที่เลือก, เก็บ scene เดิมก่อนเสมอ (undo ได้), 400/404, broadcast, save ที่ค้างใน debounce ถูกเขียนก่อน
node scripts/test-board-meta.mjs       # เปลี่ยนชื่อ/คำอธิบาย + broadcast
node scripts/test-identity.mjs         # ชั้นตัวตน: AUTH_MODE none/header, trusted proxy, AUTH_REQUIRED 401 + WS 401, /api/me, createdBy/updatedBy/by, กู้คืน, config ผิดต้องไม่ start
node scripts/test-oidc.mjs             # 33 เคสกับ mock IdP: state/nonce/PKCE, ID token ผิด (ลายเซ็น/iss/aud/exp/nonce), session cookie <4KB และไม่เก็บ id_token, WS, AUTH_REQUIRED redirect, open redirect, logout ผ่าน end_session, SESSION_SECRET, roles, Entra v2.0 (oid/roles/150 groups/overage และปฏิเสธ /common), อีเมลจาก claim (email/preferred_username/ค่าที่ไม่ใช่อีเมล), การรีเฟรชชื่อ-อีเมลในไดเรกทอรีตอนล็อกอินซ้ำ
node scripts/test-rooms.mjs            # ห้อง: migrate ครั้งแรก, ทุกคนในห้อง everyone, กระดาน/กลุ่ม/พรีวิว/WS ของห้องอื่น = 404, ย้ายห้องถอดกลุ่ม, เจ้าของคนสุดท้าย, ลบห้องไม่ว่าง 409, catalog ทีละห้องตามสิทธิ์
node scripts/test-room-categories.mjs  # กลุ่มต่อห้อง: migrate ครั้งแรกย้ายกลุ่มไปห้องเดียว, ก๊อปให้ห้องอื่น + journal ย้อนกลับได้, migrate ซ้ำไม่เปลี่ยนไฟล์, สร้าง/เปลี่ยนชื่อไม่รั่วข้ามห้อง, กระดานชี้กลุ่มห้องอื่นถูกปฏิเสธ, /?room= แสดงเฉพาะห้องนั้น, viewer ไม่เห็นห้อง/กระดานที่ไม่มีสิทธิ์
node scripts/test-access.mjs           # สิทธิ์เข้าถึง: AUTH_MODE=none เท่ากับเดิม, anonymous เห็นเฉพาะห้อง everyone, ลบกระดาน/ลบกลุ่มเฉพาะเจ้าของห้อง (403), AUTH_REQUIRED ปิดหน้า/ไฟล์/WS (401), CSRF จาก Origin + ALLOWED_ORIGINS
node scripts/test-tags-api.mjs          # API ของ tag: seed ToDo/InProgress/Done, สมาชิกสร้าง/แก้ได้, ลบเฉพาะเจ้าของ (403), tag ข้ามห้อง 409, tag กลุ่มสืบทอด, ลบ tag สืบทอด 409, swap, คนนอก 404
node scripts/test-search.mjs           # ค้นทุกห้อง: owner/editor/viewer/member เก่า/คนนอก/admin, ห้อง everyone, %/_ เป็นตัวอักษร, เพดาน 64 ตัว, tag ที่สืบจากกลุ่ม, จำกัด 50 ใบ, ไม่มีกระดานจากห้องที่เข้าไม่ได้หลุด (โดยชื่อ/กลุ่ม/tag)
node scripts/test-tags-ui.mjs           # UI ของ tag ในเบราว์เซอร์: chips/ตัวเลือกที่สืบทอด, picker กระดาน/กลุ่ม, ตัวกรอง, ดูตาม 3 โหมด, ลากข้าม frame (swap/add/remove/refuse), rollback, จัดการ tag, dark, mobile 375px
node scripts/test-board-presence.mjs   # presence, sid ซ้ำ, heartbeat, relay เฟรม pointer/เลเซอร์
node scripts/test-preview-watcher.mjs  # พรีวิว render ครั้งแรก, แก้ scene แล้ว render ใหม่, stamp ตาม scene
node scripts/test-grid-resize.mjs      # ตาราง: ย่อ/ขยายแถวและคอลัมน์
node scripts/test-server-http.mjs      # ส่งไฟล์: brotli/gzip, ETag→304, sweep ไฟล์ .tmp-, cache จำนวน element
node scripts/test-dockerfile.mjs       # image มีทุกโมดูลที่โค้ด import: อ่าน app/Dockerfile แล้วเทียบ import graph ของ server.mjs/build.mjs กับ COPY ของทุก stage, GALLERY_BUILD→page.mjs, CMD/ENTRYPOINT ต้องมีไฟล์จริง
node scripts/test-sharing-matrix.mjs    # ทุกเส้นทางเขียน × ทุกบทบาท: viewer 403 ทั้ง 24 เส้นทาง, editor ผ่าน, owner-only (editor 403 / owner 200), สิทธิ์ก่อนตรวจ body, member เดิม = editor, คนหนึ่งเป็น editor ห้องหนึ่ง viewer อีกห้อง, ลด/เพิ่มสิทธิ์กลางคัน (HTTP + WS: role/read-only/save-failed ไม่เขียนลงดิสก์), drawDB canWrite + shell read-only
node scripts/test-drawdb.mjs           # drawDB: สร้างกระดานชนิด drawdb (type/version ใน DB), round-trip + optimistic version, พรีวิว PNG, shell/redirect ข้ามชนิด, export/history/restore, ลบครบ, การ์ด catalog, SPA ใต้ /drawdb/
node scripts/e2e-drawdb.mjs            # drawDB ในเบราว์เซอร์: สร้าง/แก้/พรีวิว/version 409/ซ่อน Share/ไม่มี request ออกนอก origin
node scripts/test-catalog-groups.mjs   # catalog + กลุ่ม: rename/delete/ย้ายกลุ่ม, mobile 393px, ธีม, 133 checks
node scripts/test-merge.mjs        # รวม/แยกช่อง (pure, ไม่ต้องมีเบราว์เซอร์)
node scripts/soak-table.mjs --seed 1   # property test ของตาราง (สุ่มแก้แล้วตรวจ invariant ทุกก้าว)
```

`soak-table.mjs` เปิดกระดานใน headless Chrome แล้วสลับแก้จำนวนแถว/คอลัมน์ (กดปุ่ม +/− ที่ขอบตาราง), ยืดแถว/คอลัมน์ (ลากขอบช่อง), สี, หัวตาราง,
พิมพ์ข้อความ, ย้ายตาราง, undo/redo, reload ตาม seed และตรวจว่ารูปทรงยังถูกทุกก้าว (ช่องต่อกันพอดี,
พิกัด r/c ตรงกับ meta, ข้อความยังอยู่ในช่องตัวเอง, ไม่มีช่องซ้ำ, undo คืนรูปเดิมได้)

```bash
node scripts/soak-table.mjs --seed 1 --ops 30      # ค่าเริ่มต้น
node scripts/soak-table.mjs --seeds 1..8 --ops 40 --json
node scripts/soak-table.mjs --probe               # พิมพ์รูปทรงทุกก้าว
```

### E2E suite (Playwright)

ชุดทดสอบ browser endpoint เต็มชุดอยู่ที่ `e2e/` — ตั้งเซิร์ฟเวอร์, สองตัวตน (alice/bob ผ่าน identity proxy),
ข้อมูลตัวอย่าง, mock OIDC แบบ issuer มี tenant path และ build gallery ให้เองทั้งหมด
ไม่ต้องรันเซิร์ฟเวอร์หรือเตรียม `DATA_DIR` ก่อน ใช้ Chromium ที่ดาวน์โหลดไว้ใต้ `.playwright-browsers`:

```bash
npm install
npm run test:e2e                         # desktop + mobile + OIDC
npm run test:e2e -- --project=mobile     # 375×812: drawer, overflow, board list, editor
npm run test:e2e -- --project=oidc       # mock Entra-shaped IdP: login, roles, logout
```

ชุดนี้ครอบคลุมการค้นหา/สลับมุมมอง/ธีม/ห้อง/สิทธิ์, สร้าง-แก้-ลบหมวด, วาดรูป+พิมพ์ข้อความไทย+undo/redo+history,
ตาราง (แทรก/สีหัว/ขอบ +/−/merge), live sync สองหน้าต่าง, สิทธิ์ลบ/ห้องที่มองไม่เห็น, OIDC login/cookie/logout
และ layout มือถือ สกรีนช็อต/trace ของเทสต์ที่พังลง `test-report/` พร้อม `test-report/server.log`

ถ้าแก้ UI ให้ `cd app && npm run build` แล้วรัน e2e (ชุดทดสอบใช้ `app/dist` ที่ build ล่าสุด)

`e2e-ui.mjs` สร้างและลบกระดาน/กลุ่มจริง จึงยอมรันเฉพาะเซิร์ฟเวอร์ที่ `DATA_DIR` อยู่ใต้ temp
ถ้า `DATA_DIR` เป็นที่อื่นมันจะหยุดด้วย exit code 2 (override ด้วย `E2E_ALLOW_REAL_DATA=1`) และไม่ว่าจบแบบไหน
ก็ลบกลุ่มของตัวเองใน `finally` กับตอนกด Ctrl-C:

```bash
DATA_DIR=$(mktemp -d) PORT=5792 node app/server.mjs &        # เซิร์ฟเวอร์ทิ้งได้
node scripts/e2e-ui.mjs http://127.0.0.1:5792                # หน้า board: เครื่องมือวาด, ตาราง, ER
node scripts/e2e-catalog.mjs                                 # หน้า catalog: 3 โหมดแสดงผล + แถบกลุ่มพับได้
node scripts/probe-rooms.mjs                                 # ห้องทั้งวงจรด้วยสองตัวตน (ตั้งเซิร์ฟเวอร์เอง)
```

`e2e-catalog.mjs` ตั้งโลกของตัวเองทั้งหมด (DATA_DIR/GALLERY_DIR ชั่วคราว + fixture 8 กระดาน 3 กลุ่ม
+ เซิร์ฟเวอร์พอร์ตสุ่ม) จึงไม่ต้องมีเซิร์ฟเวอร์รันอยู่ก่อน และไม่แตะข้อมูลจริง

`probe-rooms.mjs` คือด่านของห้องทั้งวงจร: ตั้งเซิร์ฟเวอร์เองด้วย `AUTH_MODE=header` และใส่หัว `x-user-id` ให้
headless Chrome (Alice สองห้อง, Bob ห้องเดียว) แล้วพิสูจน์ว่า Alice เห็นห้องของเธอและสลับได้จริง, Bob ไม่เห็นชื่อ/พรีวิว/จำนวน/ไฟล์
ของห้องที่ไม่ได้อยู่แม้แต่ไบต์เดียว (`/`, `?room=` ของห้องนั้น, `manifest.json`, thumbs, scene copy), สร้างห้อง + เพิ่ม Bob
แล้ว Bob เห็นห้องนั้นจริง, ย้ายกระดานข้ามห้อง (กลุ่มเดิมไม่ตามไป), `+ กระดานใหม่` ลงห้องที่กำลังดู, `?room=` เปิดตรงห้อง,
ปุ่มลบห้องต้องกดสองครั้ง, `AUTH_MODE=none` เห็นทุกห้องพร้อมข้อความบอก, และ 393×852 ไม่มีสโครลข้าง; ภาพลง `/tmp/fix-rooms/`
(ใช้ `node scripts/probe-rooms.mjs --keep` ถ้าอยากเปิดดู DATA_DIR ชั่วคราวที่มันสร้าง)

`probe-history.mjs` ตรวจแผงประวัติ + การกู้คืนแบบเห็นภาพ: ตั้งเซิร์ฟเวอร์ทิ้งได้เอง (พอร์ตว่าง + `DATA_DIR` ชั่วคราว
ที่มีกระดานตัวอย่าง 3 change + 2 daily snapshot) เปิด headless Chrome สองแท็บ แล้วยืนยันเมนู `ประวัติ`, จำนวนแถว/ป้ายวันที่ภาษาไทย,
จำนวน element ในพรีวิว, focus trap, `Esc`, การกู้คืน (canvas + scene บนเซิร์ฟเวอร์ + แท็บที่สองได้รับภายใน 3 วินาที +
รายการเพิ่มขึ้นหนึ่งแถวที่เก็บ scene เดิม) และ layout 393×852; จากนั้นเปิดหน้าที่ **โหลดใหม่ที่ 393×852 โดยตรง** แล้วเข้าประวัติทางเมนู ☰
ด้วยเมาส์จริงเท่านั้น ตรวจว่า `elementFromPoint` ที่กลางหัวข้อและกลางปุ่มปิดคืน element ของแผงเอง (ไม่ใช่ chrome ของเอดิเตอร์),
ปุ่มปิด ≥ 40px, ปิดด้วย X, เปิดใหม่, พรีวิว และกู้คืนที่ 393 ได้; ภาพ light/dark/มือถือลง `/tmp/fix-history/`
ต้องมี `app/dist` ล่าสุด (`cd app && npm run build`) ไม่ต้องมีเซิร์ฟเวอร์รันอยู่ก่อน:

```bash
node scripts/probe-history.mjs       # CHROME=/path/to/chrome ถ้าไม่ได้อยู่ที่ default ของ macOS
```

---

## Deploy / rollback

production คือคอนเทนเนอร์ชุดเดียวจาก `docker-compose.yml` — ข้อมูลจริงไม่ได้อยู่ในคอนเทนเนอร์ แต่อยู่บนโฮสต์ที่ `gallery/scenes/`
ดังนั้น build ใหม่ / ลบ container / `docker compose down` **ไม่ทำให้กระดานหาย**

```bash
git status --short && git log --oneline -3       # ต้องสะอาด
node scripts/test-board-storage.mjs               # + เทสต์อื่นตามหัวข้อก่อนหน้า
docker compose build --build-arg BUILD_COMMIT=$(git rev-parse --short HEAD) --build-arg BUILD_DATE=$(date -u +%F)
docker compose up -d
docker compose ps                                 # ต้องได้ Up (healthy)
curl -s -o /dev/null -w '%{http_code}\n' http://localhost:5001/api/boards    # 200
curl -s http://localhost:5001/api/health          # commit ต้องตรงกับ git rev-parse --short HEAD
```

`/api/health` บอก commit ของ build ที่ตอบอยู่ — ถ้าไม่ตรงกับ HEAD แปลว่า container ยังเสิร์ฟ build เก่า
(cache หรือ `up` ค้าง) ไม่ใช่ “แก้แล้วไม่ขึ้น”

ไฟล์ text (html/js/css/json/svg) ส่งแบบบีบอัด: Dockerfile รัน `node server.mjs --precompress dist` ตอน build
เขียน `.br`/`.gz` ไว้ข้างไฟล์จริง เซิร์ฟเวอร์จึงหยิบไฟล์ที่บีบอัดแล้วมาส่งตรง ๆ ไม่ต้องใช้ CPU ตอนรัน
(ไม่มี sidecar ก็บีบอัด on the fly ด้วย brotli/gzip) — ไฟล์ที่มี `ETag` จะตอบ `304` เมื่อแท็บเดิมเปิดซ้ำ

ระหว่าง `build` แล้ว `up -d` มี downtime ~1–2 วินาที แท็บที่เปิดอยู่จะหลุด websocket แล้วต่อกลับเอง (ไฟล์ไม่หาย)

ย้อนกลับ: image ใช้ tag เดียว `excalidraw-boards:latest` จึงย้อนด้วยโค้ด

```bash
git checkout <commit-ที่รู้ว่าดี>     # หรือ git revert
docker compose up -d --build
```

ข้อมูลไม่ต้องย้อนตาม เว้นแต่เปลี่ยนโครงสร้างโฟลเดอร์ — เก็บสำเนา `gallery/scenes/` ไว้ก่อนก็พอ

---

## ปัญหาที่เจอบ่อย

| อาการ | สาเหตุ / ทางแก้ |
|---|---|
| `bind: address already in use` ตอนใช้พอร์ต 5000 | macOS AirPlay Receiver จอง 5000 — ใช้ 5001 ตามค่าเริ่มต้น หรือปิด AirPlay Receiver |
| `docker build` ฟ้อง `failed to update builder last activity time` | buildx เขียน `~/.docker` ไม่ได้ (สภาพ sandbox) → `DOCKER_BUILDKIT=0 docker compose up -d --build` |
| `COPY docker/entrypoint.sh: not found` | build context ต้องเป็น root ของ repo — ใช้ `docker compose build` หรือ `docker build -f app/Dockerfile .` |
| เปิด `/` แล้ว 404 / การ์ดไม่อัปเดต | ดู log ตอน start ว่ามี `catalogue build failed` ไหม และ `gallery/site` ต้องเขียนได้ (ไม่ใช่ `:ro`) |
| คอนเทนเนอร์ restart วน `EACCES /srv/server.mjs` | ไฟล์ถูก COPY มาด้วยโหมด `600` → Dockerfile มี `chmod -R a+rX /srv` แล้ว; ถ้าแก้เองให้ `chmod 644 app/server.mjs` |
| เปิดกระดานแล้วว่าง | id ใน URL ไม่ตรงชื่อโฟลเดอร์ — ดูรายการจริงที่ `curl /api/boards` |
| แก้ในเบราว์เซอร์แล้วหาย | ดูแคปซูลสถานะมุมขวาว่าแดงไหม แล้ว `ls -lt gallery/scenes/*/scene.excalidraw`; ถ้าไฟล์ไม่ถูกเขียนดู `docker compose logs` |
| สองแท็บไม่เห็นของกัน | ต้องเป็นกระดาน id เดียวกัน และ avatar stack ต้องมี 2 คน — ถ้าไม่ขึ้นแปลว่า websocket ต่อไม่ติด (proxy ที่ปิด upgrade) |

---

## ข้อจำกัด

- ไม่มีระบบสิทธิ์/login ในตัว — ตัวตนมาจาก reverse proxy (`AUTH_MODE=header`); ถ้าไม่ตั้ง ทุกคนที่เข้าถึงพอร์ตได้ก็แก้ได้ ควรวางไว้หลัง LAN, VPN หรือ proxy ที่มี auth
- ห้องเป็นการ **แบ่งการมองเห็น** ไม่ใช่สิทธิ์เชิงลึก: คนที่อยู่ในห้องแก้/ลบกระดานในห้องนั้นได้ทุกใบ (ยังไม่มีสิทธิ์ระดับกระดาน)
- หน้า catalog ถูกสร้างใหม่ต่อคำขอจาก `manifest.json` + ข้อมูลห้อง (แคชตาม mtime ของ manifest กับชุดห้อง/สิทธิ์) — ถ้า `manifest.json` หายหรืออ่านไม่ได้ หน้าแรกจะว่างแทนที่จะเดา ต้องรัน `gallery/build.mjs` ให้เสร็จก่อนเปิดเซิร์ฟเวอร์
- ตัวเลือกห้องในเบราว์เซอร์ผูกกับ cookie `boards-room` ฝั่งเซิร์ฟเวอร์เป็นหลัก (เขียนตอนสลับห้อง) — เปิดหลายแท็บแล้วสลับห้องในแท็บหนึ่งจะไม่ย้ายอีกแท็บตาม (ตั้งใจ: คนละหน้าคือคนละห้อง)
- ไม่มี remote cursor เป็นหัวลูกศรตามคนอื่น (ตั้งใจปิดด้วย `renderCursor: false`) — เห็นกันเฉพาะเส้นเลเซอร์; เฟรม `{type:"pointer"}` ส่งเฉพาะตอนใช้ปากกาเลเซอร์ (จำกัด ~30 เฟรม/วินาที) ไม่ได้ส่งตลอดเวลา
- ถ้าสองคนแก้ **element เดียวกัน** พร้อมกัน ตัวที่มาหลังสุดชนะ
- ลบกระดานที่ยังมีคนเปิดอยู่: หน้าของเขาจะกดบันทึกแล้วได้ 404 (`บันทึกไม่สำเร็จ`) และไม่สร้างกระดานกลับมา — สร้างกระดานใหม่ได้จาก `+ กระดานใหม่` เท่านั้น
- ลิงก์แชร์แบบ Excalidraw+ (`#json=<id>,<key>`) ใช้ไม่ได้ — ลิงก์ของเราคือ `/b/<id>` สำหรับ Excalidraw และ `/d/<id>` สำหรับ drawDB
- กระดาน drawDB ไม่มี realtime หลายคนแบบ element ต่อ element — ใช้ optimistic version (`409`) แล้วโหลดเวอร์ชันล่าสุด; ภาพ preview มาจากเบราว์เซอร์ของผู้แก้ ไม่ใช่ renderer ฝั่งเซิร์ฟเวอร์
- drawDB เป็น fork ของ AGPL-3.0 (`vendor/drawdb/LICENSE`); image build จาก source ใน repo นี้และคัดลอก LICENSE ไปกับไฟล์ที่ build แล้ว — ถ้าให้บริการผ่านเครือข่าย ต้องเปิด source ของ fork นี้ให้ผู้ใช้ด้วย (ลิงก์ **Source** อยู่ในแผงประวัติของหน้า drawDB และชี้มาที่ repo นี้)
- บนมือถือซ่อนปุ่มเมนู `เครื่องมือเพิ่มเติม` ทั้งปุ่ม (แถวเครื่องมือมีที่จำกัด) — ใช้เครื่องมือวาดของ Excalidraw ตามปกติ
