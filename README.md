# Lembar

Lembar adalah aplikasi catatan sementara yang minimalis, real-time, dan dapat digunakan tanpa membuat akun. Tulis catatan, bagikan tautannya, lalu lanjutkan pengeditan dari perangkat lain. Setiap catatan memiliki masa aktif 1–30 hari dan dapat dilindungi dengan password.

**Aplikasi:** [lembar-notes.usaka753345.chatgpt.site](https://lembar-notes.usaka753345.chatgpt.site)

## Fitur utama

- Editor layar penuh yang bersih dan responsif untuk desktop maupun perangkat seluler.
- Sinkronisasi otomatis antarperangkat setiap 1,5 detik.
- Penggunaan tanpa registrasi atau login.
- Tautan unik untuk membaca dan mengedit catatan bersama.
- Masa aktif yang dapat dipilih mulai 1 sampai 30 hari.
- Password opsional dengan verifikasi di server.
- Penggabungan perubahan yang tidak bertabrakan.
- Dialog resolusi konflik ketika dua perubahan menyentuh bagian yang sama.
- Unduhan catatan dalam format TXT atau Markdown.
- Tema gelap dan terang yang tersimpan di perangkat.
- Judul opsional, penghitung kata, serta status sinkronisasi.
- Pengaturan catatan hanya tersedia pada browser pembuat catatan.

## Teknologi

| Bagian | Teknologi |
| --- | --- |
| Antarmuka | React 19, TypeScript, Next.js API, Vinext |
| Styling | CSS responsif, Tailwind CSS tersedia dalam proyek |
| Ikon | Lucide React |
| Runtime | Cloudflare Worker |
| Database | Cloudflare D1 |
| Build | Vite |
| Hosting produksi | Vercel (frontend/API proxy) + ChatGPT Sites (API/D1) |

## Cara kerja

1. Browser membuat ID catatan acak sepanjang 128 bit dan owner key sepanjang 256 bit.
2. Catatan pertama kali dibuat ketika pengguna mulai menulis, membagikan tautan, atau menyimpan pengaturan.
3. Server menyimpan isi, versi, masa kedaluwarsa, dan konfigurasi proteksi pada D1.
4. Browser memeriksa versi terbaru setiap 1,5 detik. Respons HTTP 204 digunakan jika versinya belum berubah.
5. Pembaruan memakai nomor versi. Server menolak pembaruan versi lama dengan HTTP 409 agar data tidak tertimpa diam-diam.
6. Perubahan lokal dan jarak jauh pada bagian teks yang berbeda digabungkan otomatis. Konflik pada bagian yang sama ditampilkan kepada pengguna untuk dipilih.
7. Catatan kedaluwarsa dihapus saat diakses dan melalui pembersihan terbatas pada permintaan pembuatan berikutnya.

## Arsitektur

```text
Browser
  ├─ Editor React
  ├─ owner key di localStorage
  └─ polling /api/notes/:id
             │
             ▼
Cloudflare Worker
  ├─ validasi input
  ├─ kontrol versi
  ├─ autentikasi password
  ├─ rate limiting
  └─ API catatan
             │
             ▼
Cloudflare D1
  ├─ notes
  └─ rate_limits
```

## Persyaratan lokal

- Node.js 22.13 atau versi lebih baru
- npm

## Instalasi

```bash
git clone https://github.com/podsni/lembar.git
cd lembar
npm run install:ci
```

Proyek menggunakan lockfile npm agar versi dependensi lokal konsisten.

## Menjalankan pengembangan

```bash
npm run dev
```

Perintah tersebut menjalankan Vinext dan Worker melalui konfigurasi Vite. Binding D1 lokal bernama `DB` sudah didefinisikan di `vite.config.ts`.

Untuk menyiapkan database lokal dengan skema aplikasi, build proyek lalu jalankan migrasi:

```bash
npm run build
node --import ./scripts/sites-env.mjs ./node_modules/wrangler/bin/wrangler.js d1 execute DB \
  --local \
  --config dist/server/wrangler.json \
  --persist-to .wrangler/state \
  --file drizzle/0000_notes.sql
```

Sesudah migrasi selesai, jalankan hasil build:

```bash
npm start
```

## Perintah proyek

| Perintah | Fungsi |
| --- | --- |
| `npm run install:ci` | Memasang dependensi sesuai lockfile dan lingkungan proyek |
| `npm run dev` | Menjalankan server pengembangan |
| `npm run dev:vercel` | Menjalankan aplikasi melalui runtime Next.js |
| `npm run build` | Membuat Worker di `dist/server/index.js` dan aset klien |
| `npm run build:vercel` | Membuat build Next.js untuk Vercel |
| `npm start` | Menjalankan hasil build dengan Wrangler dan D1 lokal |
| `npm run start:vercel` | Menjalankan hasil build Next.js |
| `npx tsc --noEmit` | Memeriksa tipe TypeScript tanpa menghasilkan file |

## API

Semua respons API memakai `Cache-Control: no-store`.

| Metode | Endpoint | Kegunaan |
| --- | --- | --- |
| `POST` | `/api/notes` | Membuat catatan |
| `GET` | `/api/notes/:id` | Membaca catatan atau memeriksa versi |
| `PUT` | `/api/notes/:id` | Memperbarui judul dan isi |
| `POST` | `/api/notes/:id/unlock` | Membuka catatan berpassword |
| `PUT` | `/api/notes/:id/settings` | Mengubah masa aktif atau password |

### Membuat catatan

```json
{
  "id": "32-karakter-heksadesimal",
  "ownerKey": "64-karakter-heksadesimal",
  "title": "Judul opsional",
  "body": "Isi catatan",
  "days": 1,
  "password": ""
}
```

### Memperbarui catatan

```json
{
  "title": "Judul terbaru",
  "body": "Isi terbaru",
  "version": 1
}
```

Catatan berpassword memerlukan header `Authorization: Bearer <access-token>` setelah proses unlock berhasil.

## Batas data

| Data | Batas |
| --- | --- |
| Judul | 120 karakter |
| Isi catatan | 20.000 karakter |
| Password | 6–128 karakter |
| Masa aktif | 1–30 hari |
| Payload JSON | 150 KB |
| Pembuatan catatan | 45 percobaan per 10 menit per hash alamat IP |
| Percobaan password | 8 percobaan per 5 menit per catatan dan hash alamat IP |

## Keamanan dan privasi

- Password tidak disimpan sebagai teks biasa. Server menghasilkan salt acak dan menyimpan hasil PBKDF2-SHA-256 dengan 100.000 iterasi.
- Perbandingan hash menggunakan pemeriksaan waktu konstan untuk nilai dengan panjang yang sama.
- Owner key dibuat di browser, disimpan pada `localStorage`, dan hanya hash SHA-256 yang disimpan di database.
- Catatan berpassword memakai access token acak yang dikirim sesudah password terverifikasi.
- Endpoint tulis menolak permintaan browser lintas situs berdasarkan `Sec-Fetch-Site`.
- Payload, panjang teks, format ID, masa aktif, dan nomor versi divalidasi di server.
- Rate limiting diterapkan pada pembuatan catatan dan percobaan membuka password.
- ID catatan memiliki entropi tinggi, tetapi tautan tetap harus diperlakukan sebagai akses ke catatan.
- Tanpa password, siapa pun yang memiliki tautan dapat membaca dan mengedit catatan.
- Dengan password, isi catatan tetap diproses dan disimpan di server setelah akses dibuka. Fitur ini bukan enkripsi end-to-end.
- Catatan bersifat sementara. Jangan gunakan Lembar sebagai satu-satunya tempat menyimpan data penting.

## Struktur proyek

```text
app/
  globals.css        tampilan responsif dan tema
  layout.tsx         metadata serta layout dokumen
  page.tsx           editor, sinkronisasi, dialog, dan interaksi
drizzle/
  0000_notes.sql     skema notes dan rate_limits
lib/
  note-sync.ts       API client dan penggabungan perubahan
public/
  favicon.svg
worker/
  index.ts           router Worker
  notes.ts           API, validasi, autentikasi, dan D1
.openai/
  hosting.json       konfigurasi Sites dan binding D1
vite.config.ts       konfigurasi Vinext, Worker, dan D1 lokal
```

## Database

Tabel `notes` menyimpan ID, hash owner key, judul, isi, masa aktif, waktu kedaluwarsa, versi, hash password, salt, dan access token. Tabel `rate_limits` menyimpan penghitung percobaan dengan waktu kedaluwarsa.

Migrasi berada di direktori `drizzle/`. Tambahkan migrasi baru untuk perubahan skema berikutnya dan jangan mengubah migrasi yang sudah diterapkan di produksi.

## Deployment

Repository terhubung ke Vercel dan branch `main` digunakan untuk deployment produksi. Vercel menjalankan aplikasi sebagai Next.js dengan perintah:

```bash
npm run build:vercel
```

Route Handler `app/api/notes/[[...path]]/route.ts` meneruskan request API dari domain Vercel ke backend Lembar di ChatGPT Sites. Dengan pola ini, URL Vercel tetap memakai endpoint relatif `/api/notes`, sedangkan data dan migrasi tetap dikelola oleh Cloudflare D1 yang sudah aktif.

Origin backend dapat diganti tanpa mengubah kode dengan environment variable opsional:

```bash
LEMBAR_API_ORIGIN=https://alamat-backend.example.com
```

Deployment ChatGPT Sites tetap tersedia dengan konfigurasi:

```json
{
  "project_id": "appgprj_6b18c037a2208191b7d2d9704397952e",
  "d1": "DB"
}
```

Build Sites membuat Worker ES module di `dist/server/index.js`. Proses publikasi Sites menerapkan migrasi D1 yang belum dijalankan sebelum mengunggah Worker. Dengan demikian, kedua target hosting dapat dibangun dari repository yang sama tanpa mengubah perintah build masing-masing.

## Pengembangan lanjutan

Sebelum mengirim perubahan:

```bash
npx tsc --noEmit
npm run build
```

Pastikan alur berikut tetap berfungsi:

- pembuatan catatan tanpa login;
- sinkronisasi pada dua tab atau perangkat;
- masa aktif 1–30 hari;
- proteksi, penggantian, dan penghapusan password;
- penanganan konflik versi;
- unduhan TXT dan Markdown;
- tampilan seluler dan desktop.

## Lisensi

Belum ada lisensi open-source yang ditambahkan. Hak penggunaan kode mengikuti ketentuan pemilik repository.
