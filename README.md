# Community Care — OSP Dashboard (สสจ.นราธิวาส) Web App

แดชบอร์ดติดตามผลงาน อสพ. จังหวัดนราธิวาส แบบ Standalone Web Application ครบ 7 มุมมอง (**ภาพรวม · รายงานสรุป · พื้นที่ · แนวโน้มรายรอบ · การเยี่ยมบ้าน · รายบุคคล · ติดตามงาน**) พร้อม **ไม่ใช้ External Dependency** (ไม่ต้อง `npm install`)

## รองรับ 2 โหมดการใช้งานอัตโนมัติ
1. **Node.js Web Server (`server.js`)** — เหมาะสำหรับเครื่องเซิร์ฟเวอร์ สสจ. / VPS / Docker / Render / Railway
   - อัปโหลดไฟล์ `.xlsx` / `.csv` ผ่านปุ่ม **นำเข้าไฟล์ XLSX / CSV** บนหน้าเว็บแล้วบันทึกลง `data/dashboard-data.json` ทันที (ตัดคอลัมน์ธนาคาร/เลขบัญชี และตัดชื่อผู้รับบริการออกอัตโนมัติ)
2. **Static Hosting (GitHub Pages / Netlify / Vercel / Nginx)** — ไม่ต้องมี Backend
   - อ่านข้อมูลจาก `data/dashboard-data.json` อัตโนมัติ และยังสามารถนำเข้าไฟล์ `.xlsx` / `.csv` บนเบราว์เซอร์แล้วกด **ดาวน์โหลด `dashboard-data.json`** เพื่อนำไป commit ขึ้น Git ได้ทันที

---

## 1. รันบนเครื่องหรือ Server (Node.js)
```bash
npm start
# เปิด http://localhost:3000
```
ตั้งพอร์ตหรือรหัสผ่านสำหรับอัปโหลดไฟล์ (ตัวเลือก):
```bash
PORT=8080 ADMIN_TOKEN=your-secret-key node server.js
```

## 2. รันด้วย Docker
```bash
docker build -t osp-dashboard .
docker run -d -p 3000:3000 -v $(pwd)/data:/app/data --name osp-dashboard osp-dashboard
```

## 3. นำขึ้น Git / GitHub Pages
```bash
git remote add origin https://github.com/<username>/<repo>.git
git branch -M main
git push -u origin main
```
จากนั้นใน GitHub ไปที่ **Settings → Pages → Source: GitHub Actions** ระบบจะ Deploy เว็บอัตโนมัติผ่าน `.github/workflows/pages.yml` ทุกครั้งที่ push

## ความปลอดภัยและข้อมูลส่วนบุคคล
- ไม่เก็บและไม่แสดงคอลัมน์ **ธนาคาร / เลขบัญชี**
- ข้อมูลการเยี่ยมบ้านถูกตัดชื่อผู้รับบริการออกทั้งหมด เก็บเฉพาะค่าสรุปเชิงสถิติ
