# dicarikan-be

Backend REST API dan worker scraping Playwright untuk **dicarikan**, platform lead generation B2B dan analisis pasar lokal berbasis data Google Maps (cakupan Indonesia `+62`).

## Arsitektur & Teknologi

- **API Server**: Node.js + TypeScript + Express.js
- **Validasi**: Zod pada seluruh endpoint (`body`, `query`, `params`)
- **Database & ORM**: PostgreSQL + Prisma
- **Job Queue**: `pg-boss` (berbasis PostgreSQL, tanpa Redis)
- **Scraper**: Playwright (worker terpisah dalam codebase yang sama)
- **Autentikasi**: JWT di cookie `httpOnly`, `SameSite=Lax`, `Secure` di produksi (7 hari) + `bcrypt`
- **Dokumentasi API**: Scalar (`@scalar/express-api-reference`) + OpenAPI 3.1 di `/api/docs`

## Struktur Direktori

```
dicarikan-be/
├── .agents/
│   ├── rules/engineering-standards.md
│   └── skills/
│       ├── dicarikan-loop-engineering/SKILL.md
│       └── dicarikan-bug-hunter/SKILL.md
├── config/
│   ├── analytics.json
│   ├── default_templates.json
│   └── generic_domains.json
├── docs/
│   └── PRD.md
├── prisma/
│   └── schema.prisma
├── src/
│   ├── data/indonesiaDistricts.ts
│   ├── docs/openapi.ts
│   ├── lib/
│   ├── middleware/
│   ├── routes/
│   ├── services/
│   ├── utils/
│   └── worker/
├── tests/
├── Dockerfile
├── Dockerfile.worker
└── docker-compose.yml
```

## Menjalankan Secara Lokal

1. Salin berkas environment:
   ```bash
   cp .env.example .env
   ```
2. Pastikan PostgreSQL berjalan dan sesuaikan `DATABASE_URL` di `.env`.
3. Instal dependensi dan jalankan migrasi Prisma:
   ```bash
   npm install
   npx prisma generate
   npx prisma migrate dev --name init
   npx playwright install chromium
   ```
4. Jalankan API server dan worker di terminal terpisah:
   ```bash
   npm run dev
   npm run dev:worker
   ```

## Dokumentasi API (Scalar)

Setelah server berjalan di `http://localhost:5000`:
- UI Interaktif Scalar: `http://localhost:5000/api/docs`
- Spesifikasi OpenAPI 3.1 JSON: `http://localhost:5000/api/openapi.json`

## Pengujian & Verifikasi

```bash
npm run typecheck
npm run build
npm test
```

## Deployment Docker Compose

Jalankan seluruh layanan (`db`, `api`, `worker`, `web`):

```bash
docker compose up -d --build
```
