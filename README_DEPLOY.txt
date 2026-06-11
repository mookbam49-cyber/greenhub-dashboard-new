# KPI CSR Dashboard - Render Ready

วิธีทำเป็นลิงก์ถาวรให้คนอื่นเข้าได้:

1. อัปโหลดโฟลเดอร์นี้ขึ้น GitHub
2. เข้า https://render.com
3. New + > Web Service
4. Connect GitHub repository
5. ตั้งค่า:
   - Build Command: npm install
   - Start Command: npm start
6. กด Deploy
7. Render จะให้ลิงก์ประมาณ https://greenhub-dashboard.onrender.com

บัญชีเข้าสู่ระบบ:
- Admin: Ptt Admin / 11111
- ผู้เข้าชม: ใช้รหัสพนักงานจากไฟล์ Excel

หมายเหตุ:
- ลิงก์ดูเว็บจะถาวรตราบใดที่บริการ Render ยังเปิดอยู่
- ถ้าต้องการให้การแก้ไขไฟล์ JSON ถาวรข้ามการ restart/redeploy แบบจริงจัง ควรใช้ฐานข้อมูลหรือ Persistent Disk
