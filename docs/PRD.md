PRD: Aplikasi "dicarikan" (Revisi 2)
Dokumen ini merevisi PRD sebelumnya dengan menutup celah yang teridentifikasi. Dua keputusan dari pemilik produk menjadi dasar revisi: (1) scraping harus mengambil seluruh data tanpa terkecuali, dengan error handling yang menyimpan hasil yang sudah terambil; (2) kepadatan kompetitor dihitung hanya dari data pada batch yang bersangkutan. Keputusan lain yang sebelumnya masih berupa pilihan telah ditetapkan di sini dan ditandai [Keputusan].
1. Ringkasan Eksekutif
dicarikan adalah platform web untuk lead generation B2B dan analisis pasar lokal berbasis data Google Maps. Pengguna mencari bisnis berdasarkan niche dan lokasi, sistem mengambil seluruh hasilnya, menganalisis peluang pasar per kecamatan (whitespace), lalu pengguna menghubungi lead melalui alur outreach WhatsApp terstruktur (CRM ringan).
Cakupan wilayah: Indonesia (kode negara +62, hierarki Kecamatan dan Kota/Kabupaten). Bahasa antarmuka: Indonesia.
Persona utama: freelancer, agensi digital, atau tim sales kecil yang menjual jasa (website, branding, iklan) ke UMKM lokal, dan menghubungi calon klien lewat WhatsApp, sering kali dari ponsel.
2. Stack Teknologi
[Keputusan] Satu pilihan untuk tiap komponen:
• Frontend: React + Vite, Tailwind CSS, react-map-gl + Deck.gl (basemap CARTO_ROAD), Recharts, TanStack Query.
• Backend: Node.js + Express.js (REST API), validasi input dengan Zod.
• Scraper: Playwright (Node.js), dijalankan sebagai worker terpisah dalam satu codebase dengan backend. Tidak memakai microservice Python.
• Job queue: pg-boss (berbasis PostgreSQL, tanpa dependensi Redis).
• Database: PostgreSQL untuk lokal dan produksi (tanpa SQLite agar perilaku sama). ORM: Prisma. PostGIS tidak dipakai di MVP; jarak dihitung dengan rumus Haversine.
• Autentikasi: JWT disimpan di cookie httpOnly, Secure, SameSite=Lax, masa berlaku 7 hari. Password di-hash dengan bcrypt.
• Deployment: Docker (Dockerfile + docker-compose.yml berisi layanan api, worker, db, web).
3. Kebutuhan Fungsional
3.1. Autentikasi dan Pengguna
• Registrasi dan login dengan email + password; logout menghapus cookie sesi.
• MVP adalah single-user per akun. Tidak ada organisasi, role, atau berbagi antar anggota tim (fase berikutnya).
• Verifikasi email dan reset password di luar MVP (fase 2). Rate limiting login: maksimal 5 percobaan gagal per 15 menit per IP + email.
• Semua data pencarian dan CRM terikat user_id dan tidak terlihat oleh pengguna lain.
3.2. Pencarian dan Scraping
Alur pencarian
1.  Pengguna mengisi Niche/Keyword (satu atau beberapa, dipisah koma) dan Lokasi (teks bebas: kota, kabupaten, atau kecamatan, misalnya "Depok, Sleman").
2.  Untuk setiap keyword, sistem membuat satu SearchBatch (satu keyword + satu lokasi). Input multi-keyword menghasilkan beberapa batch yang dikelompokkan dalam satu SearchSession agar bisa dilihat bersama di tabel gabungan.
3.  Setiap batch masuk antrean sebagai job asinkron. Endpoint pembuatan pencarian langsung mengembalikan session_id dan batch_id tanpa menunggu scraping selesai.
Prinsip: ambil semua data tanpa terkecuali
[Keputusan] Tidak ada batas jumlah hasil per pencarian. Scraper wajib mengambil seluruh bisnis yang tersedia untuk keyword dan lokasi tersebut, dengan mekanisme berikut:
• Pemecahan wilayah (tiling): Google Maps hanya menampilkan sekitar 120 hasil per query, sehingga satu query kota tidak cukup. Jika lokasi berupa kota/kabupaten, sistem memecahnya menjadi sub-tugas per kecamatan ("<keyword> di <kecamatan>, <kota>"). Jika sebuah sub-tugas mencapai batas tampilan Google (hasil mendekati 120), sub-tugas dipecah lagi menjadi sel grid koordinat (viewport peta) hingga tidak ada lagi sel yang mencapai batas.
• Scroll tuntas: Panel hasil di-scroll sampai penanda akhir daftar muncul atau tidak ada hasil baru setelah 3 kali scroll berturut-turut.
• Detail per bisnis: Setiap bisnis dibuka untuk mengambil atribut lengkap (nama, kategori, rating, ulasan, telepon, website, URL Maps, alamat, koordinat, place_id).
• Deduplikasi antar sub-tugas: Bisnis yang muncul di lebih dari satu sub-tugas (batas kecamatan tumpang tindih) hanya disimpan sekali berdasarkan place_id.
• Penentuan kecamatan: Kecamatan dan kota diekstrak dari alamat lengkap; bila gagal, memakai nama sub-tugas asal sebagai fallback.
Aturan anti-duplikasi (database master global)
[Keputusan] Data bisnis (Businesses) bersifat global dan dibagikan antar pengguna karena merupakan informasi publik. Data CRM, catatan, dan status kontak selalu privat per pengguna.
• Kunci utama: gmaps_place_id. Jika sudah ada di database, detail tidak di-scrape ulang; bisnis langsung ditautkan ke batch.
• Fallback (hanya bila place_id tidak tersedia): cocok jika kemiripan normalized_name (Jaro-Winkler) ≥ 0,90 dan jarak koordinat ≤ 50 meter.
• Kedaluwarsa: data dianggap basi setelah 30 hari (STALE_AFTER_DAYS, dapat dikonfigurasi). Bisnis basi di-scrape ulang saat muncul pada pencarian baru; bisnis yang masih segar hanya ditautkan.
• Karena data global, pengguna B dapat langsung mendapat data hasil scraping pengguna A (yang masih segar). Ini diterima dan menjadi keunggulan kecepatan; pencarian tetap menelusuri daftar hasil Maps untuk menemukan bisnis baru.
Error handling dan penyimpanan hasil parsial
[Keputusan] Prinsip utama: tidak ada data yang sudah terambil boleh hilang karena kegagalan di tengah jalan.
• Simpan sedikit demi sedikit: Setiap bisnis di-upsert ke database segera setelah detailnya berhasil diambil (bukan menunggu seluruh job selesai), lalu ditautkan ke BatchLeads.
• Checkpoint: Setiap sub-tugas (kecamatan/sel grid) dicatat di tabel ScrapeTasks dengan status sendiri. Progres batch dihitung dari sub-tugas yang selesai.
• Retry: Kegagalan sementara (timeout, CAPTCHA, halaman gagal dimuat) dicoba ulang maksimal 3 kali dengan exponential backoff (misalnya 5 dtk, 30 dtk, 2 menit), dengan rotasi browser context. Bisnis yang gagal diambil detailnya dicatat di ScrapeErrors dan tidak menghentikan bisnis lainnya.
• Status batch:
    ◦ queued: menunggu worker.
    ◦ running: sedang diproses; menampilkan progres (sub-tugas selesai/total, jumlah bisnis tersimpan).
    ◦ completed: semua sub-tugas sukses.
    ◦ partial: sebagian sub-tugas gagal setelah semua retry habis. Data yang sudah tersimpan tetap tersedia dan dapat dipakai; UI menampilkan banner "Sebagian wilayah gagal diambil" beserta daftar sub-tugas gagal.
    ◦ failed: gagal total (tidak ada data tersimpan).
    ◦ cancelled: dibatalkan pengguna; data yang sudah terambil tetap disimpan.
• Lanjutkan (resume): Tombol "Lanjutkan/Coba Ulang" hanya menjalankan sub-tugas yang belum selesai atau gagal, tanpa mengulang yang sudah sukses. Setelah worker crash atau restart, job yang tertunda otomatis dilanjutkan dari checkpoint terakhir.
• Pencarian tanpa hasil: batch berstatus completed dengan total_found = 0 dan pesan "Tidak ada bisnis ditemukan".
• Pemantauan progres: frontend memakai polling GET /api/batches/:batchId/status setiap 3 detik. Hasil parsial sudah dapat dilihat di peta dan tabel selagi job berjalan.
Risiko yang diterima
Scraping Google Maps bertentangan dengan Ketentuan Layanan Google dan rawan diblokir atau berubah struktur DOM. Pemilik produk memutuskan tetap memakai scraping. Mitigasinya: seluruh selector dipusatkan di satu modul agar mudah diperbarui, jeda acak antar permintaan, konkurensi worker yang dapat dikonfigurasi (SCRAPER_CONCURRENCY, default 2), dan dukungan proxy opsional melalui variabel lingkungan.
3.3. Analitik Spasial dan Visualisasi
Semua analitik dihitung hanya dari data dalam satu batch (atau per batch pada tampilan session).
A. Peta interaktif (Deck.gl, basemap CARTO_ROAD)
• Mode 1, Titik Bisnis (ScatterplotLayer): ukuran titik proporsional terhadap reviews_count. Warna: hijau = UMKM tanpa website, biru = UMKM memiliki website, oranye = jaringan/multi-cabang. Tooltip menampilkan Nama Usaha, Skala Usaha, Kecamatan, Rating, dan Jumlah Ulasan.
• Mode 2, Kepadatan Area (HexagonLayer): heksagon 3D radius 450 meter untuk memetakan konsentrasi kompetitor.
• Auto-fit kamera ke batas koordinat data aktif.
• Filter peta: Wilayah (kota/kabupaten), Kecamatan, Niche, dan Skala Usaha. [Keputusan] "Wilayah" = kota/kabupaten, "Kecamatan" = tingkat di bawahnya; keduanya adalah filter bertingkat, bukan duplikat.
• Untuk batch besar (di atas 5.000 titik), tampilan memakai data yang sudah difilter di server dan layer di-render dengan batching agar tetap lancar.
B. Indeks Whitespace dan Demand-to-Supply per kecamatan
[Keputusan] Rumus lengkap, dihitung per kecamatan di dalam satu batch (dan per niche pada tampilan session):
Untuk setiap kecamatan k dalam batch, hitung tiga metrik mentah:
• Demand (D): rata-rata reviews_count bisnis di kecamatan tersebut, ditransformasi log(1 + rata-rata).
• Supply / kepadatan kompetitor (S): jumlah bisnis dalam kecamatan tersebut di batch yang sama. Karena data luas wilayah tidak tersedia, kepadatan didefinisikan sebagai jumlah bisnis per kecamatan dalam batch, bukan per km².
• Digital gap (G): persentase bisnis di kecamatan tersebut yang tidak memiliki website (website kosong, atau hanya tautan media sosial/generik).
Normalisasi min-max antar seluruh kecamatan dalam batch yang sama (hasil 0 sampai 1). Jika nilai maksimum sama dengan minimum, nilai normalisasi diset 0,5:
• D_norm = (D - D_min) / (D_max - D_min)
• S_norm = 1 - (S - S_min) / (S_max - S_min) (semakin sedikit kompetitor, semakin tinggi skor)
• G_norm = (G - G_min) / (G_max - G_min)
Skor akhir:
whitespace_score = 100 × (0,35 × D_norm + 0,30 × S_norm + 0,35 × G_norm)
Bobot (0,35 / 0,30 / 0,35) dan ambang kategori disimpan sebagai konstanta konfigurasi agar mudah disetel. Ambang tetap:
• Peluang Tinggi (Whitespace): skor ≥ 60
• Potensial: 42 ≤ skor < 60
• Kompetitif / Padat: skor < 42
Kasus tepi:
• Kecamatan dengan kurang dari 3 bisnis tetap dihitung tetapi diberi label "Data Terbatas" dan ditandai dengan ikon peringatan; tidak dikecualikan dari tabel.
• Bisnis dengan ulasan 0 dihitung sebagai 0 pada rata-rata demand.
• Batch dengan hanya satu kecamatan menghasilkan skor 50 (semua normalisasi 0,5) dan ditampilkan dengan catatan "Perbandingan tidak tersedia, hanya satu kecamatan".
• Skor dihitung ulang setiap kali data batch berubah (misalnya setelah scraping dilanjutkan).
Tabel menampilkan: Kecamatan, (Niche), Jumlah Bisnis, Rata-rata Ulasan, % Tanpa Website, Skor, Kategori; dapat diurutkan dan difilter.
C. Analisis Skala Usaha
[Keputusan] Klasifikasi dihitung per batch dan disimpan di BatchLeads.business_scale (bukan di tabel master), sehingga klasifikasi satu bisnis tidak bocor atau bertabrakan antar batch.
Sebuah bisnis diklasifikasikan Jaringan / Multi-Cabang bila memenuhi salah satu:
1.  Domain sama: dua entitas atau lebih dalam batch memiliki custom_domain yang sama. Domain generik dikecualikan (lihat daftar di bawah).
2.  Nama brand sama: tiga entitas atau lebih dalam batch memiliki normalized_name dengan kemiripan Jaro-Winkler ≥ 0,92 dan kategori yang sama.
Selain itu, bisnis diklasifikasikan UMKM Tunggal. Ambang "tiga entitas" pada aturan nama dipilih untuk menekan false positive (misalnya dua "Toko Berkah" yang tidak berhubungan).
Normalisasi nama: huruf kecil, hapus tanda baca, hapus kata generik cabang dan lokasi (cabang, branch, outlet, pusat, nama kecamatan/kota, dan angka di akhir nama), lalu rapikan spasi.
Daftar domain generik (disimpan di berkas konfigurasi generic_domains.json, dapat diperluas tanpa mengubah kode): instagram.com, facebook.com, fb.com, linktr.ee, wa.me, whatsapp.com, tiktok.com, youtube.com, twitter.com, x.com, t.me, bio.link, beacons.ai, linkin.bio, carrd.co, wixsite.com, blogspot.com, wordpress.com, business.site, google.com, goo.gl, bit.ly, shopee.co.id, tokopedia.com, lazada.co.id, gofood.co.id, grab.com.
Visualisasi: grafik batang UMKM Tunggal vs Jaringan; tabel pendamping "Entitas Terdeteksi Multi-Cabang / Jaringan", atau otomatis berganti menjadi "Top UMKM Tunggal Tanpa Website" (diurutkan jumlah ulasan) bila tidak ada jaringan terdeteksi.
3.4. Eksplorasi Data Gabungan dan Ekspor CSV
• Filter multi-kriteria: Niche (aktif bila tampilan berupa session multi-keyword), pencarian bebas (Nama Usaha, Alamat, Kategori), Wilayah, Kecamatan, Min. Review, dan checkbox "Hanya yang ada No. HP".
• Metrik real-time: jumlah baris terfilter, persentase Kelengkapan Telepon, dan persentase Kelengkapan Website.
• Tabel data lengkap: Niche/Kata Kunci, Nama Usaha, Skala Usaha, Kategori, Rating, Ulasan, Telepon (+62), Website (tautan), Link GMaps ("Buka Maps"), Kecamatan, Wilayah, Alamat Lengkap, Status Kontak. Klik baris membuka Halaman Detail.
• Pemrosesan di server: filter, pengurutan, dan paginasi (default 50 baris/halaman, maksimal 200) dilakukan di server agar tetap cepat untuk batch ribuan baris. Peta dan metrik memakai endpoint agregat yang sama dengan filter aktif.
• Ekspor CSV (server-side): mengekspor seluruh hasil sesuai filter aktif (bukan hanya halaman yang tampil). Nama file: dicarikan_<keyword>_<lokasi>_<timestamp>.csv. Encoding UTF-8 dengan BOM agar terbuka benar di Excel; nomor telepon ditulis sebagai teks.
3.5. Halaman Detail Bisnis dan Outreach WhatsApp (CRM)
Route halaman: /batches/:batchId/leads/:leadId. leadId adalah Leads.id (catatan CRM milik pengguna untuk satu bisnis), bukan Businesses.id.
Perubahan model CRM
[Keputusan] Status CRM disimpan per pengguna per bisnis (tabel Leads, unik pada user_id + business_id), bukan per batch. Jika bisnis yang sama muncul di beberapa batch, statusnya sama di semuanya, sehingga pengguna tidak tanpa sengaja menghubungi bisnis yang sama dua kali. Di tabel dan detail, bisnis yang sudah pernah dihubungi dari batch lain diberi lencana "Sudah dihubungi (batch: ...)".
Isi halaman
1.  Informasi lengkap: semua atribut hasil scraping, termasuk koordinat dan tautan Maps.
2.  Tiga tombol WhatsApp membuka https://wa.me/<nomor62>?text=<pesan_ter-encode>:
    ◦ Pesan Perkenalan
    ◦ Reminder 1
    ◦ Reminder 2 Variabel template: {nama_usaha}, {kecamatan}, {kategori}, {wilayah}, {nama_pengguna}. Variabel yang tidak terisi diganti string kosong dan dirapikan.
3.  Template pesan: tersedia template bawaan (teks default disediakan tim produk di berkas default_templates.json). Pengguna dapat mengubah ketiga template di halaman Pengaturan > Template WhatsApp, dengan pratinjau variabel dan tombol "Kembalikan ke bawaan".
4.  Status kontak (manual, diubah pengguna setelah mengirim): Belum Dihubungi, Pesan Perkenalan Terkirim, Reminder 1 Terkirim, Reminder 2 Terkirim. Menekan tombol WhatsApp tidak mengubah status otomatis; sebagai bantuan, setelah tombol ditekan UI menampilkan prompt "Tandai sebagai terkirim?" satu klik.
5.  Label reaksi: Belum Dijawab (default saat status pertama kali berubah dari Belum Dihubungi), Positif, Netral, Negatif.
6.  Catatan (notes): kolom teks bebas (maks. 1.000 karakter).
7.  Riwayat aktivitas: setiap perubahan status atau label tercatat di LeadEvents (waktu, jenis, nilai lama/baru) dan ditampilkan sebagai linimasa.
8.  Penanda follow-up (opsional, ringan): pengguna dapat mengisi tanggal "Ingatkan saya"; lead dengan tanggal lewat ditampilkan di filter "Perlu Follow-up". Tidak ada notifikasi push di MVP. Jeda yang disarankan: Reminder 1 setelah 2 hari, Reminder 2 setelah 5 hari sejak pesan sebelumnya (hanya saran, bukan aturan).
9.  Do Not Contact: pengguna dapat menandai lead sebagai "Jangan Hubungi" (misalnya bila bisnis meminta berhenti). Tombol WhatsApp dinonaktifkan untuk lead tersebut.
Normalisasi dan validasi nomor telepon
• Konversi ke format internasional: 08xx menjadi 628xx, +62/62 dipertahankan, spasi, tanda hubung, dan tanda kurung dibuang.
• Hanya nomor seluler (diawali 628) yang dianggap dapat dihubungi lewat WhatsApp. Nomor telepon rumah/kantor (kode area) ditampilkan, tetapi tombol WhatsApp dinonaktifkan dengan keterangan "Nomor bukan seluler".
• Bisnis tanpa nomor: tombol dinonaktifkan dengan keterangan "Tidak ada nomor telepon".
Kepatuhan dan etika
Pengiriman pesan dilakukan manual oleh pengguna dari akun WhatsApp mereka sendiri (tidak ada pengiriman massal otomatis oleh sistem). Halaman Syarat Penggunaan mengingatkan pengguna untuk mematuhi UU Pelindungan Data Pribadi (UU PDP) dan kebijakan WhatsApp tentang spam, hanya menghubungi nomor bisnis, dan menghentikan kontak bila diminta (fitur Do Not Contact).
4. Skema Database
Users
 ├── id (PK)
 ├── name
 ├── email (Unique)
 ├── password_hash
 └── created_at

Businesses (master data global, deduplikasi)
 ├── id (PK)
 ├── gmaps_place_id (Unique, nullable untuk fallback)
 ├── name
 ├── normalized_name
 ├── category
 ├── rating (Float)
 ├── reviews_count (Int)
 ├── phone_raw (String, nullable)
 ├── phone_e164 (String, nullable, format 62...)
 ├── phone_is_mobile (Boolean)
 ├── website (String, nullable)
 ├── custom_domain (String, nullable; null bila domain generik)
 ├── gmaps_url
 ├── district (Kecamatan)
 ├── city (Wilayah / Kota / Kabupaten)
 ├── full_address (Text)
 ├── latitude (Float)
 ├── longitude (Float)
 └── scraped_at (Timestamp)

SearchSessions
 ├── id (PK)
 ├── user_id (FK -> Users.id)
 ├── location
 └── created_at

SearchBatches (satu keyword + satu lokasi)
 ├── id (PK)
 ├── session_id (FK -> SearchSessions.id)
 ├── user_id (FK -> Users.id)
 ├── keyword
 ├── location
 ├── status (ENUM: queued, running, completed, partial, failed, cancelled)
 ├── tasks_total (Int)
 ├── tasks_done (Int)
 ├── total_found (Int)
 ├── error_summary (Text, nullable)
 ├── created_at
 └── finished_at (nullable)

ScrapeTasks (checkpoint sub-tugas: kecamatan / sel grid)
 ├── id (PK)
 ├── batch_id (FK -> SearchBatches.id)
 ├── query_text
 ├── bbox (JSON, nullable)
 ├── status (ENUM: pending, running, done, failed)
 ├── attempts (Int)
 ├── results_found (Int)
 └── last_error (Text, nullable)

ScrapeErrors (kegagalan per bisnis)
 ├── id (PK)
 ├── task_id (FK -> ScrapeTasks.id)
 ├── gmaps_place_id (nullable)
 ├── message (Text)
 └── created_at

BatchLeads (relasi batch <-> bisnis, hasil analitik per batch)
 ├── id (PK)
 ├── batch_id (FK -> SearchBatches.id)
 ├── business_id (FK -> Businesses.id)
 ├── lead_id (FK -> Leads.id)
 ├── business_scale (ENUM: 'UMKM Tunggal', 'Jaringan / Multi-Cabang')
 └── Unique (batch_id, business_id)

Leads (CRM per pengguna per bisnis)
 ├── id (PK)
 ├── user_id (FK -> Users.id)
 ├── business_id (FK -> Businesses.id)
 ├── contact_status (ENUM: 'Belum Dihubungi', 'Pesan Perkenalan Terkirim', 'Reminder 1 Terkirim', 'Reminder 2 Terkirim')
 ├── reaction_label (ENUM: 'Belum Dijawab', 'Positif', 'Netral', 'Negatif')
 ├── notes (Text, nullable)
 ├── do_not_contact (Boolean, default false)
 ├── follow_up_at (Timestamp, nullable)
 ├── last_contacted_at (Timestamp, nullable)
 ├── updated_at
 └── Unique (user_id, business_id)

LeadEvents (riwayat aktivitas)
 ├── id (PK)
 ├── lead_id (FK -> Leads.id)
 ├── type (ENUM: status_changed, reaction_changed, note_changed, dnc_changed)
 ├── old_value, new_value
 └── created_at

MessageTemplates (template WhatsApp per pengguna)
 ├── id (PK)
 ├── user_id (FK -> Users.id)
 ├── kind (ENUM: intro, reminder_1, reminder_2)
 ├── body (Text)
 └── Unique (user_id, kind)
5. Spesifikasi API (Express.js)
Semua endpoint kecuali registrasi dan login memerlukan sesi yang valid. Format respons sukses: { "data": ..., "meta": { ... } }. Format error: { "error": { "code": "STRING_CODE", "message": "..." } } dengan status HTTP yang sesuai (400 validasi, 401 belum login, 403 bukan pemilik, 404 tidak ditemukan, 429 rate limit).
Autentikasi
• POST /api/auth/register, POST /api/auth/login, POST /api/auth/logout, GET /api/auth/me
Pencarian dan batch
• POST /api/searches : { keywords: string[], location }; membuat session + batch dan memasukkan job ke antrean; mengembalikan session_id dan daftar batch_id.
• GET /api/searches : riwayat session/batch milik pengguna, beserta status.
• GET /api/sessions/:sessionId : ringkasan session dan daftar batch.
• GET /api/batches/:batchId/status : status, progres (tasks_done/tasks_total), jumlah bisnis tersimpan, daftar sub-tugas gagal.
• POST /api/batches/:batchId/resume : lanjutkan sub-tugas yang belum selesai atau gagal.
• POST /api/batches/:batchId/cancel : batalkan job; data yang sudah ada tetap disimpan.
• DELETE /api/batches/:batchId : hapus batch dan tautannya (master data bisnis dan Leads tidak ikut terhapus).
• GET /api/batches/:batchId/businesses : daftar bisnis dengan paginasi, pengurutan, dan filter (niche, q, city, district, scale, min_reviews, has_phone).
• GET /api/batches/:batchId/map : titik koordinat ringkas untuk peta sesuai filter aktif.
• GET /api/batches/:batchId/analytics : tabel whitespace per kecamatan, agregasi skala usaha, dan metrik kelengkapan sesuai filter.
• GET /api/batches/:batchId/export.csv : ekspor CSV sesuai filter aktif.
Lead dan CRM
• GET /api/leads/:leadId : detail bisnis + status CRM + riwayat + daftar batch tempat bisnis muncul.
• PATCH /api/leads/:leadId : ubah contact_status, reaction_label, notes, do_not_contact, follow_up_at; setiap perubahan menulis LeadEvents.
• GET /api/templates, PUT /api/templates/:kind : ambil dan ubah template WhatsApp pengguna.
6. Kebutuhan Non-Fungsional
• Performa: halaman daftar dan analitik batch hingga 5.000 bisnis dimuat di bawah 2 detik (di luar peta); peta 5.000 titik interaktif di 30 FPS pada laptop standar. Kecepatan scraping tidak dijanjikan karena bergantung Google; UI selalu menampilkan progres dan memungkinkan penggunaan hasil parsial.
• Keamanan: CORS dibatasi ke origin frontend, header keamanan (helmet), rate limiting API (default 100 permintaan/menit/pengguna) dan login, validasi input di semua endpoint, otorisasi kepemilikan data di setiap query (user_id).
• Ketahanan: worker bersifat stateless dan dapat dihidupkan ulang kapan saja berkat checkpoint di database.
• Observabilitas: log terstruktur (JSON) untuk API dan worker, termasuk ID batch dan ID tugas; metrik jumlah job gagal dan rasio retry.
• Backup: backup database harian otomatis pada lingkungan produksi.
• Responsif: seluruh halaman, terutama tabel lead dan Halaman Detail, harus dapat dipakai nyaman di ponsel (lebar 360 px ke atas). Tabel lebar berubah menjadi tampilan kartu di layar kecil.
• Aksesibilitas dan bahasa: teks antarmuka berbahasa Indonesia; kontras warna titik peta tetap dapat dibedakan (disertai legenda).
7. Lingkungan dan Deployment
• Lokal: API di http://localhost:5000, frontend di http://localhost:5173 dengan proxy ke API. Variabel .env: DATABASE_URL, JWT_SECRET, PORT, STALE_AFTER_DAYS (default 30), SCRAPER_CONCURRENCY (default 2), SCRAPER_PROXY_URL (opsional).
• Produksi: Docker Compose dengan layanan web, api, worker, db. Image worker menyertakan dependensi sistem Chromium (libglib2.0-0, libnss3, libnspr4, libatk1.0-0, libgbm1) atau memakai image resmi Playwright. Mode headless: true secara default. Dapat dideploy ke VPS, Railway, Render, atau AWS.
8. Ruang Lingkup
MVP (versi 1): autentikasi dasar, pencarian multi-keyword dengan scraping penuh dan tahan gagal, deduplikasi global, peta, whitespace, skala usaha, tabel + filter + ekspor CSV, detail lead, tiga template WhatsApp (dapat diedit), status, label, catatan, riwayat aktivitas, Do Not Contact.
Fase 2: verifikasi email dan reset password, organisasi dan berbagi tim, notifikasi follow-up, model bisnis (kuota/paket), impor data dari prototipe Streamlit, penjadwalan refresh otomatis.
Metrik keberhasilan (usulan):
• Persentase batch berstatus completed atau partial (target ≥ 95 persen terhadap total batch).
• Rasio kelengkapan data: bisnis dengan koordinat dan alamat terisi ≥ 99 persen.
• Rata-rata lead yang ditandai dihubungi per pengguna aktif per minggu.
• Proporsi lead dengan reaksi Positif dari total yang dihubungi.
9. Kriteria Penerimaan Utama
1.  Scraping penuh: untuk satu kota dengan banyak kecamatan, jumlah bisnis tersimpan melebihi batas tampilan 120 hasil Google dengan cakupan kecamatan lengkap (tiling berfungsi), dan tidak ada duplikasi place_id.
2.  Tahan gagal: bila worker dimatikan atau jaringan terputus di tengah job, bisnis yang sudah terambil tetap ada di database, batch berstatus partial atau dapat dilanjutkan, dan "Lanjutkan" tidak mengulang sub-tugas yang sudah selesai.
3.  Deduplikasi: mencari ulang niche + lokasi yang sama dalam 30 hari tidak men-scrape ulang bisnis yang sudah ada.
4.  Whitespace: skor dan kategori sama persis dengan hasil rumus pada bagian 3.3B untuk dataset uji; menambah batch lain tidak mengubah skor batch yang sudah ada.
5.  Skala usaha: dua entitas dengan domain kustom sama terklasifikasi Jaringan; dua bisnis bernama mirip tanpa domain sama (kurang dari 3 entitas) tetap UMKM Tunggal.
6.  CRM: mengubah status sebuah bisnis di satu batch tercermin di batch lain milik pengguna yang sama; nomor non-seluler atau kosong menonaktifkan tombol WhatsApp; setiap perubahan tercatat di riwayat.
7.  Ekspor: file CSV memuat seluruh baris sesuai filter aktif dan terbuka benar di Excel.