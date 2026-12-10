# Güvenli Ebeveyn-Çocuk Görüntülü İletişim ve Uyarlanabilir Kişisel Gelişim Platformu

**Ders:** İnternet Tabanlı Programlama  
**Proje Referansı:** TÜBİTAK 2209-A — *Telefon Hattı Gerektirmeyen Tek Tıkla Güvenli Ebeveyn-Çocuk Görüntülü İletişim ve Uyarlanabilir Kişisel Gelişim Platformunun Geliştirilmesi*

## Ekip ve Görev Dağılımı

| Üye | Rol | Sorumlu Olduğu Alan |
| :--- | :--- | :--- |
| **Tamer Çelik** | Backend Geliştirici | `backend/` — REST API, PostgreSQL/Prisma, KVKK Güvenlik, Socket.IO WebRTC Sinyalizasyon, Adaptif Motor |
| **Cuma (Muayad Jumaah)** | Frontend Geliştirici | `frontend/` — Çocuk Tek Tık Kiosk/PWA UI, WebRTC Görüşme & DataChannel Ortak Alan, Ebeveyn Analitik Paneli |
| **Faruk Tazeoğlu** | Test, QA & CI Sorumlusu | `tests/`, `.github/`, `docs/` — GitHub Actions CI, API/Algoritma/E2E/Güvenlik Testleri, SUS & Test Raporları |

Detaylı yol haritası, sprint planı ve GitHub iş akışı için [IMPLEMENTATION_PLAN.md](./IMPLEMENTATION_PLAN.md) dosyasını inceleyin.

## Hızlı Başlangıç (Backend)

### 1. Veritabanı (PostgreSQL)
Yerel PostgreSQL sunucunuzu kullanabilir veya Docker ile başlatabilirsiniz:
```bash
docker compose up -d
```

### 2. Backend Kurulumu ve Çalıştırma
```bash
cd backend
cp .env.example .env
npm install
npx prisma generate
npx prisma migrate dev --name init
npm run dev
```

Sunucu varsayılan olarak `http://localhost:4000` adresinde çalışır. Sağlık kontrolü: `GET http://localhost:4000/api/health`.

## API & WebSocket Sözleşmesi
Frontend (`Cuma`) ve Test (`Faruk`) geliştirme süreçleri için tüm endpoint ve Socket.IO event detayları [docs/API_CONTRACT.md](./docs/API_CONTRACT.md) dosyasında yer almaktadır.
