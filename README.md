# Санал хүсэлтийн форм (файл хавсралттай)

Хэрэглэгч файл хавсаргаж санал хүсэлт илгээдэг форм: frontend + backend.
Бот, давхар илгээлт, спам болон хуурамч файлаас хамгаалагдсан, гэхдээ CAPTCHA-гүй.

- **Backend:** Node.js + Express, SQLite (`better-sqlite3`), multer
- **Frontend:** build алхамгүй цэвэр HTML/CSS/JavaScript (ES modules)
- Шийдлийн тайлбар, хамгаалалтын дэлгэрэнгүй: **[NOTES.md](NOTES.md)**

## 1. Шаардлагатай орчин

| | |
|---|---|
| Node.js | **22 буюу түүнээс дээш** (Node 24.13 дээр шалгасан) |
| npm | Node-той хамт ирдэг |
| Үйлдлийн систем | Windows, macOS, Linux |
| Өгөгдлийн сан | Нэмэлт суулгах шаардлагагүй (SQLite нэг файл) |

`better-sqlite3` нь Node 22/24 дээр бэлэн binary-тэй ирдэг тул C++ compiler хэрэггүй.

## 2. Суулгах, локалд ажиллуулах

```bash
npm install
cp .env.example .env          # Windows PowerShell: copy .env.example .env
```

`.env` файлд `NODE_ENV=development` болгож өөрчилнө (production горимд хүчтэй `TOKEN_SECRET` шаардлагатай, доор харна уу).

```bash
npm run dev       # өөрчлөлт хийхэд автоматаар дахин ачаална
# эсвэл
npm start
```

Хөтөч дээр **http://localhost:3000** нээнэ.

| Хаяг | Тайлбар |
|---|---|
| `/` | Форм |
| `/privacy.html` | Нууцлалын бодлого (жишээ) |
| `/admin.html` | **Админ хуудас:** хайлт, шүүлтүүр, төлөв солих, файл татах (`ADMIN_TOKEN`-оор нэвтэрнэ) |
| `GET /api/health` | Серверийн төлөв |
| `GET /api/admin/feedback` | Админ хайлт (`ADMIN_TOKEN` шаардлагатай, доор) |

### Админ хуудас, хайлт

`.env` дотор `ADMIN_TOKEN=<дурын урт нууц үг>` тохируулна (өөрөө зохиох нууц үг). Хоосон бол админ API бүрэн унтарна.

**Хөтчөөр:** http://localhost:3000/admin.html → токеноо оруулна → үг эсвэл `FB-…` дугаараар хайх, сэдэв/төлөв/имэйл/огноогоор шүүх, төлөвийг (Шинэ → Шийдэж байна → Хаагдсан) солих, хавсралт татах. Токен зөвхөн тухайн табд (sessionStorage) хадгалагдана.

**API-аар:**

```bash
curl -H "Authorization: Bearer <ADMIN_TOKEN>" "http://localhost:3000/api/admin/feedback?q=төлбөр&topic=complaint&status=new&from=2026-11-01&limit=50"
curl -H "Authorization: Bearer <ADMIN_TOKEN>" -OJ "http://localhost:3000/api/admin/files/1"
```

```bash
curl -X PATCH -H "Authorization: Bearer <ADMIN_TOKEN>" -H "Content-Type: application/json" \
     -d '{"status":"closed"}' "http://localhost:3000/api/admin/feedback/FB-20261129-7K3QXM"
```

Шүүлтүүрүүд: `q` (нэр, зурвас дотор бүтэн текст хайлт, кирилл үгийн эхлэлээр; `FB-…` дугаар бол яг тэр бичлэг), `topic` (`question` / `suggestion` / `complaint`), `status`, `email`, `from`, `to` (ISO огноо), `limit` (≤200), `offset`.

## 3. Тест ажиллуулах

```bash
npm test
```

Node-ийн өөрийн test runner (`node:test`) + `supertest` ашиглана. Тест бүр түр хавтас, санах ойн SQLite ашигладаг тул таны `data/`, `uploads/`-д юу ч бичихгүй, сервер асаах шаардлагагүй.

| Файл | Юуг шалгадаг |
|---|---|
| `tests/validation.test.js` | Талбар бүрийн дүрэм, утасны дугаар, файлын magic bytes |
| `tests/api.test.js` | Даалгаврын 1, 2, 3, 5-р тохиолдол, серверийн validation, админ хайлт, security header |
| `tests/ratelimit.test.js` | 4-р тохиолдол: 20 хүсэлт → 5 нь орж, 15 нь `429` |
| `tests/email-limit.test.js` | Нэг имэйлээс цагт хэт олон илгээлт → `429` |

### Хөтөч дээрх end-to-end тест (заавал биш)

```bash
npm run test:e2e
```

Компьютер дээр суусан **Google Chrome**-ыг `playwright-core`-оор (том browser татахгүй) headless горимд ажиллуулж, хэрэглэгч шиг формыг бөглөнө: хоосон илгээх → алдаа, латин → кирилл хөрвүүлэх, `.exe`→`.jpg` файл хөтөч дээр татгалзагдах, **давхар товших → DB-д яг 1 мөр**, админ хуудсаар нэвтэрч хайх. Chrome олдохгүй бол тест өөрөө **skip** болно (алдаа биш).

## 4. Deploy (production)

### 4.1 Build

Frontend нь цэвэр JavaScript тул **build/bundle алхам байхгүй.** Production-д зөвхөн runtime хамаарлыг суулгана:

```bash
npm ci --omit=dev
```

### 4.2 `.env` тохиргоо

```bash
cp .env.example .env
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"   # → TOKEN_SECRET
```

| Хувьсагч | Анхдагч | Тайлбар |
|---|---|---|
| `PORT` | `3000` | Серверийн порт |
| `NODE_ENV` | `production` | `production` үед `TOKEN_SECRET` ≥ 32 тэмдэгт байхгүй бол сервер асахаас татгалзана; cookie `Secure` болно |
| `TRUST_PROXY` | `false` | nginx / load balancer-ын ард бол `true` (зөв IP-гээр rate limit хийхэд хэрэгтэй) |
| `TOKEN_SECRET` | — | **Заавал.** Формын токен гарын үсэг, IP hash-д ашиглана |
| `ADMIN_TOKEN` | хоосон | Админ хайлтын нууц үг. Хоосон = унтраалттай |
| `UPLOAD_DIR` | `./uploads` | Хавсаргасан файл хадгалах хавтас |
| `DB_PATH` | `./data/feedback.db` | SQLite файл |
| `MIN_FILL_MS` | `3000` | Хуудас ачаалснаас хойш илгээх хамгийн бага хугацаа |
| `POW_BITS` | `14` | Proof-of-work хүндрэл (~16 000 hash, хөтөч дээр < 1 сек) |
| `TOKEN_TTL_MS` | `3600000` | Формын токен хүчинтэй хугацаа (1 цаг) |
| `RATE_LIMIT_WINDOW_MS` / `RATE_LIMIT_MAX` | `60000` / `5` | Нэг IP-ээс минутад 5 илгээлт |
| `EMAIL_LIMIT_PER_HOUR` | `5` | Нэг имэйлээс цагт 5 илгээлт |
| `DUPLICATE_WINDOW_MS` | `600000` | Ижил агуулгыг 10 минутын дотор давхардал гэж үзнэ |

### 4.3 Файл хадгалах хавтас

- Файлууд `UPLOAD_DIR/YYYY-MM/<random-uuid>.<ext>` хэлбэрээр хадгалагдана. Хэрэглэгчийн файлын нэр диск дээр хэзээ ч ашиглагдахгүй (жинхэнэ нэр нь DB-д).
- `uploads/` болон `data/` хавтсыг **web root-оос гадна** байлгах, вэбээр шууд serve хийхгүй байх (апп өөрөө serve хийдэггүй; татах нь зөвхөн админ API-аар).
- Production-д `ADMIN_TOKEN`-ыг урт санамсаргүй утгаар тохируулах (`TOKEN_SECRET`-тэй ижил аргаар үүсгэнэ). Хүсвэл nginx-ээр `/admin.html`, `/api/admin/`-ыг зөвхөн дотоод IP-д нээж болно.
- Сервер ажиллуулж буй хэрэглэгчид бичих эрх өгнө:

```bash
sudo mkdir -p /var/lib/feedback-form/{uploads,data}
sudo chown -R feedback:feedback /var/lib/feedback-form
# .env: UPLOAD_DIR=/var/lib/feedback-form/uploads  DB_PATH=/var/lib/feedback-form/data/feedback.db
```

- Backup: `data/feedback.db` (+ `-wal`) болон `uploads/` хавтсыг хамт хуулна.

### 4.4 Сервер дээр ажиллуулах

**pm2:**
```bash
npm install -g pm2
NODE_ENV=production pm2 start src/server.js --name feedback-form
pm2 save && pm2 startup
```

**эсвэл systemd** (`/etc/systemd/system/feedback-form.service`):
```ini
[Unit]
Description=Feedback form
After=network.target

[Service]
User=feedback
WorkingDirectory=/opt/feedback-form
ExecStart=/usr/bin/node src/server.js
Restart=always
EnvironmentFile=/opt/feedback-form/.env

[Install]
WantedBy=multi-user.target
```
```bash
sudo systemctl enable --now feedback-form
```

### 4.5 nginx reverse proxy (HTTPS)

`.env` дотор `TRUST_PROXY=true` болгоно.

```nginx
server {
    listen 443 ssl http2;
    server_name feedback.example.mn;
    # ssl_certificate ... (жишээ нь certbot)

    client_max_body_size 20m;   # 3 × 5 MB + талбарууд

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

Шалгах: `curl https://feedback.example.mn/api/health` → `{"ok":true,...}`

## 5. Хавтасны бүтэц

```
├── public/              # Frontend (build алхамгүй)
│   ├── index.html
│   ├── admin.html       # Админ хайлтын хуудас
│   ├── privacy.html
│   ├── css/styles.css
│   └── js/
│       ├── rules.js     # Validation дүрэм — хөтөч БОЛОН сервер хоёулаа ашиглана
│       ├── form.js      # Формын логик
│       ├── admin.js     # Админ хуудасны логик
│       └── pow-worker.js
├── src/
│   ├── server.js        # Эхлэх цэг
│   ├── app.js           # Express, helmet, routes
│   ├── config.js        # .env-ийг уншдаг цорын ганц газар
│   ├── db.js            # SQLite schema, index, FTS хайлт
│   ├── routes/          # feedback.js (форм API), admin.js (хайлт)
│   └── security/        # formToken, botCheck, rateLimit, ipHash
├── tests/               # npm test (+ tests/e2e: npm run test:e2e)
├── uploads/             # Хавсралтууд (git-д орохгүй)
├── data/                # SQLite (git-д орохгүй)
├── .env.example
├── README.md
└── NOTES.md
```
