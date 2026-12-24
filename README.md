# MCP Media Generator — خادم MCP لخط إنتاج الفيديو

> خادم MCP (Model Context Protocol) يوفّر خط إنتاج فيديو كامل (موضوع ← سكريبت ← صوت ← سبتايتل ← MP4) عبر وسيط إلى endpoint الأدوات + لوحة إدارة عربية RTL + مصادقة OAuth 2.1.

## الوصف

تطبيق **Next.js 16** واحد يوفّر:

1. **خادم MCP** على المسار `/mcp` (Streamable HTTP) يعرض **أدوات خط الإنتاج الثمانية**:
   - `make_video` — الخط الكامل: موضوع ← سكريبت ← صوت ← سبتايتل ← MP4.
   - `generate_script` — توليد السكريبت.
   - `generate_voice` — توليد الصوت.
   - `generate_captions` — السبتايتل.
   - `render_video` — الرندر.
   - `get_task` — متابعة حالة مهمة.
   - `list_media` — عرض الملفات الناتجة.
   - `list_styles` — الستايلات المتاحة.
2. **تصميم passthrough صارم**: أسماء الأدوات ومخططاتها (البارامترات/الأوصاف) تُسحب **حيًا** من endpoint خط الإنتاج عبر `tools/list` وتُخدم للعميل كما هي حرفيًا — لا مخططات مكتوبة يدويًا ولا افتراضات.
3. **Turso (libSQL)** عبر HTTP لتخزين المهام (سجل الظل) وبيانات الدمج وOAuth.
4. **مصادقة OAuth 2.1** + Bearer token ثابت (اختياري) — انظر قسم OAuth بالأسفل.
5. **واجهة ويب عربية RTL** لمتابعة المهام وعرض إعدادات الربط لأي عميل MCP.

## الميزات

- تمرير كامل (passthrough): استدعاءات الأدوات تُوجَّه إلى endpoint خط الإنتاج وتُعاد النتائج كما هي.
- سجل ظل في Turso: عند رصد `task_id` في نتائج الأدوات تُسجَّل المهمة محليًا لتظهر في لوحة المهام.
- لا يُنزَّل أي ملف وسائط على السيرفر — روابط فقط.
- ملفات الدمج تُحذف تلقائيًا بعد 24 ساعة (`expires_at` + `/api/cron`).
- بث الفيديو الناتج بدعم Range (استجابة 206).
- مصادقة OAuth 2.1 (Dynamic Client Registration + PKCE S256 + refresh tokens) أو Bearer ثابت.
- واجهة كاملة RTL عربية بخط Cairo.

## التقنيات

- **Next.js 16** (App Router) + **TypeScript 5** + **Tailwind CSS 3** + **shadcn/ui** (New York).
- **`@modelcontextprotocol/sdk`** — `Server` + `WebStandardStreamableHTTPServerTransport` (سيرفر) و `Client` + `StreamableHTTPClientTransport` (وسيط).
- **`@libsql/client`** للاتصال بـ Turso عبر HTTP (إلزامي لـ Vercel serverless).
- **`ffmpeg-static`** + **`ffprobe-static`** لمعالجة الدمج.
- **`lucide-react`** للأيقونات.

## التشغيل المحلي

```bash
# 1) ثبّت الاعتماديات
npm install

# 2) أنشئ .env.local (انظر القيم في الأسفل)
cp .env.example .env.local
# ثم عدّل القيم

# 3) شغّل خادم التطوير
npm run dev
# → http://localhost:3000
```

## متغيرات البيئة

| المتغير | الإلزامية | الوصف |
|---|---|---|
| `TURSO_DATABASE_URL` | نعم | رابط قاعدة Turso بصيغة `libsql://...` |
| `TURSO_AUTH_TOKEN` | نعم | توكن Turso بصلاحيات كتابة |
| `MERGER_API_BASE` | نعم | عنوان خدمة الدمج (نفس التطبيق على Vercel) |
| `PIPELINE_MCP_URL` | نعم | endpoint أدوات خط الإنتاج (MCP) |
| `PIPELINE_MCP_TOKEN` | لا | توكن endpoint خط الإنتاج إن كان محميًا (من البيئة فقط) |
| `OWNER_PASSWORD` | نعم لـ OAuth | كلمة مرور المالك لصفحة `/oauth/authorize` |
| `OAUTH_ISSUER` | لا | عنوان المُصدِر — يُستنتج من رؤوس الطلب إن لم يُضبط |
| `MCP_ACCESS_TOKEN` | لا | Bearer token ثابت بديل — يعمل بجانب OAuth |
| `MAX_SOURCES` | لا | حد عدد مقاطع الدمج (افتراضي 10) |
| `SOURCE_MAX_MB` | لا | حد حجم كل مصدر (افتراضي 200) |
| `OUTPUT_MAX_MB` | لا | حد حجم الناتج (افتراضي 150) |
| `MAX_TOTAL_DURATION_SEC` | لا | حد مجموع المدد (افتراضي 600) |
| `FFMPEG_PRESET` | لا | preset لـ ffmpeg (افتراضي medium) |

> **مهم:** `.env*` مُستثناة في `.gitignore` منذ أول commit. لا ترفع أي سر إلى Git.

## إعداد Turso

```bash
# 1) ثبّت Turso CLI
curl -sSfL https://get.tur.so/install.sh | bash

# 2) سجّل الدخول
turso auth login

# 3) أنشئ قاعدة بيانات
turso db create omahmoud

# 4) احصل على رابط القاعدة
turso db show omahmoud --url
# → libsql://omahmoud-<org>.turso.io

# 5) أنشئ توكن بصلاحيات كتابة
turso db tokens create omahmoud
# → <JWT token طويل>
```

ضع `TURSO_DATABASE_URL` و `TURSO_AUTH_TOKEN` في `.env.local` وفي Vercel.

## النشر على Vercel

1. ارفع المستودع إلى GitHub.
2. على [vercel.com](https://vercel.com): **Add New** ← **Project** ← اختر المستودع.
3. **Framework Preset**: Next.js (يُكتشف تلقائيًا).
4. **Environment Variables** (Settings ← Environment Variables):
   - `TURSO_DATABASE_URL` = `libsql://omahmoud-mverdy.aws-us-east-1.turso.io`
   - `TURSO_AUTH_TOKEN` = (توكن Turso الذي أنشأته)
   - `MERGER_API_BASE` = `https://<your-project>.vercel.app` (نفس عنوان التطبيق بعد النشر — حدّثه بعد أول deploy)
   - `PIPELINE_MCP_URL` = `https://mahmoud-team-room.alwaysdata.net/omahmoud/mcp`
   - `PIPELINE_MCP_TOKEN` = توكن endpoint خط الإنتاج إن كان محميًا
   - `OWNER_PASSWORD` = كلمة مرور المالك لصفحة `/oauth/authorize` (إلزامي لتفعيل OAuth 2.1 — تختارها أنت)
   - `OAUTH_ISSUER` = `https://<your-project>.vercel.app` (عنوان التطبيق المنشور — يُستنتج تلقائيًا إن لم يُضبط)
   - (اختياري) `MCP_ACCESS_TOKEN` — Bearer token ثابت بديل، يعمل بجانب OAuth
5. **Deploy**.
6. بعد النشر، تحقق من `https://<your-project>.vercel.app/api/health` — يجب أن يرجع `ok: true` و `oauth.enabled: true`.

> ملاحظة عن Vercel: مدة الدالة القصوى على الخطة المجانية 60 ثانية، وعلى Pro تصل 300 ثانية (مفعّلة في `vercel.json`). حجم طلب HTTP ≈ 4.5MB لذا رفع الملفات يتم بأجزاء 4MB. حجم قاعدة Turso المجانية 9GB.

## مصادقة OAuth 2.1 (لربط ChatGPT/Claude Connectors)

يدعم `/mcp` مصادقتين بالتوازي:
1. **OAuth 2.1** (موصى به) — تدفق Authorization Code + PKCE (S256) مع Dynamic Client Registration وrefresh tokens.
2. **Bearer token ثابت** (`MCP_ACCESS_TOKEN`) — الطريقة القديمة، تعمل إن وُجد.

### كيف يعمل OAuth

```
ChatGPT/Claude  →  /mcp (بدون توكن)  →  401 + WWW-Authenticate
                →  /.well-known/oauth-protected-resource  (ميتاداتا المورد)
                →  /.well-known/oauth-authorization-server (ميتاداتا خادم التفويض)
                →  /oauth/register  (يسجّل نفسه كعميل)
                →  /oauth/authorize?...  (يعيد توجيه المستخدم لصفحة الدخول)
                →  المستخدم يدخل OWNER_PASSWORD
                →  redirect مع code
                →  /oauth/token (تبادل code مقابل access_token + refresh_token)
                →  /mcp (مع access_token)  →  200 ✅
```

### نقاط النهاية

| المسار | الوظيفة |
|---|---|
| `/.well-known/oauth-protected-resource` | ميتاداتا المورد المحمي (RFC 9729) |
| `/.well-known/oauth-authorization-server` | ميتاداتا خادم التفويض (RFC 8414) |
| `/oauth/register` | Dynamic Client Registration (RFC 7591) |
| `/oauth/authorize` | صفحة الدخول + إصدار كود PKCE |
| `/oauth/token` | تبادل الكود / تجديد التوكن |

### الأمان

- التوكنات تُخزَّن **مُجزّأة** (SHA-256) في القاعدة — لا توكنات خام مخزّنة.
- كلمة مرور المالك تُقارن **بمقارنة زمنية ثابتة** (timing-safe).
- **Rate limiting**: 5 محاولات فاشلة لكل IP خلال 15 دقيقة → حظر 15 دقيقة.
- redirect_uri يجب أن يكون **exact match** لأحد المسجّلين في `/oauth/register`.
- PKCE (S256) إلزامي لكل تدفقات التفويض.

## توثيق API

### `/api/health` (GET)
```bash
curl https://<your-project>.vercel.app/api/health
# {"ok":true,"database":"turso-connected","mcpEndpoint":"/mcp","models":[...],"merger":{...},"authRequired":false}
```

### `/api/tasks` (GET)
```bash
# أحدث المهام (سجل الظل المحلي)
curl https://<your-project>.vercel.app/api/tasks?limit=20
```

### `/api/tasks` (GET)
```bash
curl 'https://<your-project>.vercel.app/api/tasks?limit=20&type=image&status=completed'
```

### `/api/jobs` (POST — إنشاء مهمة دمج)
```bash
curl -X POST https://<your-project>.vercel.app/api/jobs \
  -H 'Content-Type: application/json' \
  -d '{"videos":["https://example.com/clip1.mp4","https://example.com/clip2.mp4"]}'
# {"jobId":"...","status":"queued","statusUrl":"...","processUrl":"...","expiresAt":"..."}
```

### `/api/jobs/{id}/process` (POST — تنفيذ الدمج)
```bash
curl -X POST https://<your-project>.vercel.app/api/jobs/<id>/process
# {"status":"done","videoUrl":"...","downloadUrl":"...","size":...,"duration":...,"resolution":"640x360","expiresAt":"..."}
```

### `/api/jobs/{id}` (GET / DELETE)
```bash
curl https://<your-project>.vercel.app/api/jobs/<id>
curl -X DELETE https://<your-project>.vercel.app/api/jobs/<id>
```

### `/api/jobs/{id}/video` (GET — بث مع Range)
```bash
# بث
curl https://<your-project>.vercel.app/api/jobs/<id>/video

# تنزيل
curl -L 'https://<your-project>.vercel.app/api/jobs/<id>/video?download=1' -o merged.mp4

# Range
curl -H 'Range: bytes=0-1023' https://<your-project>.vercel.app/api/jobs/<id>/video
```

### `/api/upload` (POST — رفع أجزاء)
```bash
curl -X POST 'https://<your-project>.vercel.app/api/upload?job=<id>&seq=0&chunk=0' \
  --data-binary @chunk0.bin \
  -H 'Content-Type: application/octet-stream'
```

### `/api/config` (GET)
```bash
curl https://<your-project>.vercel.app/api/config
```

### `/api/cron` (GET / POST — حذف المهام المنتهية)
```bash
curl https://<your-project>.vercel.app/api/cron
```

## إعداد عميل MCP

### ChatGPT / GPT Agents SDK

في ChatGPT: Settings → Connectors → Create → Custom MCP server، وضع رابط `https://<your-project>.vercel.app/mcp` في «Server URL».

أو في إعداد JSON:

```json
{
  "mcpServers": {
    "media-generator": {
      "url": "https://<your-project>.vercel.app/mcp"
    }
  }
}
```

إن ضُبط `MCP_ACCESS_TOKEN`:

```json
{
  "mcpServers": {
    "media-generator": {
      "url": "https://<your-project>.vercel.app/mcp",
      "headers": {
        "Authorization": "Bearer <TOKEN>"
      }
    }
  }
}
```

### Claude Desktop

في ملف `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "media-generator": {
      "type": "http",
      "url": "https://<your-project>.vercel.app/mcp"
    }
  }
}
```

### Cursor / Windsurf / Cline

في ملف `.cursor/mcp.json` (أو ما يعادله):

```json
{
  "mcpServers": {
    "media-generator": {
      "url": "https://<your-project>.vercel.app/mcp"
    }
  }
}
```

## اختبار MCP بـ curl

```bash
# 1) تهيئة جلسة
curl -s -X POST https://<your-project>.vercel.app/mcp \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"curl-test","version":"1.0"}}}'
# → استخرج mcp-session-id من الهيدر

# 2) قائمة الأدوات
curl -s -X POST https://<your-project>.vercel.app/mcp \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -H 'mcp-session-id: <SESSION_ID>' \
  -d '{"jsonrpc":"2.0","id":2,"method":"notifications/initialized"}'

curl -s -X POST https://<your-project>.vercel.app/mcp \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -H 'mcp-session-id: <SESSION_ID>' \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/list"}'

# 3) استدعاء أداة
curl -s -X POST https://<your-project>.vercel.app/mcp \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -H 'mcp-session-id: <SESSION_ID>' \
  -d '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"list_styles","arguments":{}}}'
```

## حدود خدمة الدمج

| الحد | القيمة الافتراضية |
|---|---|
| أقصى عدد مقاطع | 10 |
| أقصى حجم لكل مصدر | 200 MB |
| أقصى حجم للناتج | 150 MB |
| أقصى مجموع مدد | 600 ثانية |
| حجم جزء الرفع | 4 MB |
| مدة الاحتفاظ بالملفات | 24 ساعة |

## القيود والملاحظات

- **ffmpeg على Vercel**: ثنائي `ffmpeg-static` مُضمّن كملف native (≈80MB). يُنسخ إلى `/tmp` مع صلاحية 755 عند أول استخدام (`ensureExecutable`). على Vercel Serverless Functions يعمل لأن `serverExternalPackages` مفعّل في `next.config.ts`. قد تستهلك دالة الدمج وقتًا طويلًا — تأكد أن خطتك تدعم `maxDuration: 300`.
- **مدة الدالة**: على الخطة المجانية 60 ثانية (قد لا تكفي لدمج فيديوهات طويلة). على Pro تصل 300 ثانية.
- **الذاكرة**: جلسات MCP تُخزّن في الذاكرة (Map) — على Vercel Serverless قد لا تتشارك العمليات الذاكرة. للاستخدام الإنتاجي عالي التحميل يُفضّل استخدام Redis أو قاعدة بيانات لتخزين الجلسات.
- **endpoint خط الإنتاج**: الأدوات تُسحب حيًا من `PIPELINE_MCP_URL` عبر `tools/list` — إن تغيّرت مخططات الأدوات هناك تُنكسر التغييرات تلقائيًا إلى العملاء دون تعديل كود.
- **لا تُخزّن الأسرار في الكود أو Git** — `.env*` مُستثناة منذ أول commit، و`PIPELINE_MCP_TOKEN` يُقرأ من البيئة فقط.

## الترخيص

MIT
