# Shorts Pipeline — خادم MCP لخط إنتاج فيديو الشورتس

> خط إنتاج فيديو شورتس كامل يعمل **داخل التطبيق** بالأدوات المفتوحة: موضوع/سكريبت ← تعليق صوتي مصري رجالي (edge-tts) ← كابشن متزامن كلمة-كلمة (faster-whisper) ← رندر عمودي 1080×1920 بـ Remotion ← MP4 على رابط مباشر — والرندر الثقيل يعمل على **GitHub Actions** (مجاني على الريبو العام). مع لوحة إدارة عربية RTL ومصادقة OAuth 2.1.

## الوصف

تطبيق **Next.js 16** واحد يوفّر:

1. **خادم MCP** على المسار `/mcp` (Streamable HTTP) بأدوات خط الإنتاج:
   - `make_video` — الخط الكامل: موضوع/سكريبت ← صوت ← كابشن ← MP4 عمودي.
   - `get_task` — متابعة حالة مهمة (المرحلة الحالية + التقدم + الروابط).
   - `list_media` — الملفات الجاهزة بأحدثها أولًا.
   - `list_styles` — الستايلات البصرية المتاحة.
   - (المرحلة الثانية قريبًا: `generate_script` / `generate_voice` / `generate_captions` / `render_video` — أدوات المراحل المنفصلة).
2. **خط إنتاج الرندر على GitHub Actions** (`.github/workflows/render.yml` + `worker/` + `remotion/`):
   - يُطلق من Vercel عبر `repository_dispatch` (مفتاح `GH_DISPATCH_TOKEN`).
   - الصوت: **edge-tts** بصوت `ar-EG-ShakirNeural` (رجالي مصري) — مجاني بلا مفاتيح.
   - تشذيب الصمت: **auto-editor** لكل مقطع قبل التفريغ حتى تبقى التوقيتات مطابقة.
   - التفريغ والتوقيتات: **faster-whisper** (`small` int8 على CPU) مع `word_timestamps` → كابشن كاريوكي + ملف SRT.
   - الرندر: **Remotion** — كارت Hook بالخط العريض، كابشن متزامن RTL بخط Cairo، كارت CTA، 1080×1920 @ 30fps.
   - الناتج: MP4 + SRT يُرفعان إلى **GitHub Releases** (`render-<task_id>`) ورابطهما يُكتب في Turso.
3. **Turso (libSQL)** عبر HTTP لتخزين المهام (`render_jobs`) وبيانات الدمج وOAuth.
4. **مصادقة OAuth 2.1** + Bearer token ثابت (اختياري) — انظر قسم OAuth بالأسفل.
5. **واجهة ويب عربية RTL**: نموذج إرسال موضوع/سكريبت + متابعة حية لمراحل الرندر + معاينة الفيديو الناتج.

## لماذا GitHub Actions؟

الرندر الثقيل (رندر 1080×1920 بـ Chromium + تفريغ whisper) لا يصلح لـ Vercel Serverless (حد وقت) — والحل المعتمد هنا: **GitHub-hosted runner** مجاني بلا حدود على الريبو العام، بلا سيرفرات تديرها، وffmpeg متوفر مسبقًا. مهمة كاملة (فيديو ~60 ثانية) تستغرق ≈ 8-15 دقيقة: المهام تُتابع غير متزامنة عبر `get_task` أو لوحة المهام.

## الميزات

- كل الأدوات مفتوحة ومجانية: edge-tts + faster-whisper + auto-editor + Remotion (ترخيص مجاني للأفراد وشركات ≤3 أشخاص) — بلا أي مفاتيح إلزامية.
- صفر endpoint خارجي لخط الإنتاج — كل شيء داخل هذا الريبو.
- التوقيتات دقيقة: التشذيب بالصمت يحدث **قبل** الـwhisper، فتوقيتات الكلمات تطابق الصوت النهائي.
- لا يُنزَّل أي ملف وسائط على Vercel — النواتج على GitHub Releases وروابط فقط.
- ملفات الدمج القديمة تُحذف تلقائيًا بعد 24 ساعة (`expires_at` + `/api/cron`)، وريليزات الرندر تُنظَّف بعد 30 يومًا (`worker/cleanup_releases.py`).
- مصادقة OAuth 2.1 (Dynamic Client Registration + PKCE S256 + refresh tokens) أو Bearer ثابت.
- واجهة كاملة RTL عربية بخط Cairo.

## التقنيات

- **Next.js 16** (App Router) + **TypeScript 5** + **Tailwind CSS 3** + **shadcn/ui** (New York).
- **`@modelcontextprotocol/sdk`** — `Server` + `WebStandardStreamableHTTPServerTransport`.
- **`@libsql/client`** للاتصال بـ Turso عبر HTTP (إلزامي لـ Vercel serverless).
- **Remotion 4** (حزمة معزولة في `remotion/` — تبعياتها لا تلمس تبعيات Vercel) + `@remotion/google-fonts` (خط Cairo).
- **Python 3.11** في الـworker: `edge-tts`, `faster-whisper`, `auto-editor` (انظر `worker/requirements.txt`).
- **`ffmpeg-static`** + **`ffprobe-static`** لمعالجة الدمج القديم داخل التطبيق.

## التشغيل المحلي

```bash
# 1) ثبّت اعتماديات التطبيق
npm install

# 2) أنشئ .env.local (انظر القيم في الأسفل)
cp .env.example .env.local
# ثم عدّل القيم

# 3) شغّل خادم التطوير
npm run dev
# → http://localhost:3000
```

الـworker والرندر لا يعملان محليًا افتراضيًا — يُطلقان على GitHub Actions تلقائيًا عند إنشاء مهمة.

## متغيرات البيئة

### على Vercel (التطبيق)

| المتغير | الإلزامية | الوصف |
|---|---|---|
| `TURSO_DATABASE_URL` | نعم | رابط قاعدة Turso بصيغة `libsql://...` |
| `TURSO_AUTH_TOKEN` | نعم | توكن Turso بصلاحيات كتابة |
| `MERGER_API_BASE` | نعم | عنوان خدمة الدمج (نفس التطبيق على Vercel) |
| `GH_DISPATCH_TOKEN` | نعم للرندر | GitHub PAT بصلاحية `contents: write` على هذا الريبو — يشغّل وركفلو الرندر |
| `GITHUB_REPO` | لا | `owner/repo` (افتراضي `Mverdy12345/omahmoud`) |
| `LLM_API_KEY` | لا | توليد السكريبت من الموضوع (متوافق OpenAI) — بدونه الوكيل يكتب السكريبت والداشبورد تتطلب سكريبتًا |
| `LLM_BASE_URL` | لا | افتراضي `https://api.openai.com/v1` |
| `LLM_MODEL` | لا | افتراضي `gpt-4o-mini` |
| `RENDER_DASHBOARD_PASSWORD` | لا | حماية `/api/render` برأس `x-dashboard-password` |
| `OWNER_PASSWORD` | نعم لـ OAuth | كلمة مرور المالك لصفحة `/oauth/authorize` |
| `OAUTH_ISSUER` | لا | عنوان المُصدِر — يُستنتج من رؤوس الطلب إن لم يُضبط |
| `MCP_ACCESS_TOKEN` | لا | Bearer token ثابت بديل — يعمل بجانب OAuth |

### على GitHub Actions Secrets (الـworker)

| السر | الوصف |
|---|---|
| `TURSO_DATABASE_URL` | نفس قيمة Vercel |
| `TURSO_AUTH_TOKEN` | نفس قيمة Vercel |
| `LLM_API_KEY` | اختياري — غير مستخدم حاليًا في الـworker |

> **مهم:** `.env*` مُستثناة في `.gitignore` منذ أول commit. لا ترفع أي سر إلى Git — كل الأسرار في Vercel Environment Variables أو Actions Secrets.

## صيغة السكريبت (العقد بين الوكيل والرندر)

```text
HOOK: جملة الافتتاح القوية (أول 3-5 ثوانٍ)
BODY:
- النقطة الأولى
- النقطة الثانية
- النقطة الثالثة
CTA: الختام / دعوة الإجراء
```

- الوكيل (ChatGPT/Claude) الأفضل أن يكتب السكريبت بنفسه بهذه الصيغة ويمرره في `make_video.script`.
- إن مُرّر `topic` فقط: يجرّب الخادم `LLM_API_KEY` إن وُجد، وإلا يعيد القالب للوكيل ليكتبه ويعيد النداء.
- المحلل متسامح: أي نص حر بلا وسوم يُقبل كمتن سرد (أول جملة تصبح هوكًا).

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

ضع `TURSO_DATABASE_URL` و `TURSO_AUTH_TOKEN` في `.env.local` وفي Vercel وفي Actions Secrets.

## النشر على Vercel

1. ارفع المستودع إلى GitHub (الوركفلو `.github/workflows/render.yml` لازم يكون على الفرع الافتراضي).
2. على [vercel.com](https://vercel.com): **Add New** ← **Project** ← اختر المستودع.
3. **Environment Variables**:
   - `TURSO_DATABASE_URL` / `TURSO_AUTH_TOKEN`
   - `MERGER_API_BASE` = `https://<your-project>.vercel.app` (حدّثه بعد أول deploy)
   - `GH_DISPATCH_TOKEN` = GitHub PAT بصلاحية `contents: write` على هذا الريبو
   - `OWNER_PASSWORD` (إلزامي لتفعيل OAuth)
   - (اختياري) `LLM_API_KEY` / `MCP_ACCESS_TOKEN` / `RENDER_DASHBOARD_PASSWORD`
4. **Deploy**.
5. أضف أسرار Actions (Settings ← Secrets and variables ← Actions): `TURSO_DATABASE_URL` + `TURSO_AUTH_TOKEN`.
6. تحقق من `https://<your-project>.vercel.app/api/health` — يجب أن يرجع `ok: true` و `render.dispatchConfigured: true`.

> ملاحظة عن Vercel: مدة الدالة القصوى على الخطة المجانية 60 ثانية، وعلى Pro تصل 300 ثانية (مفعّلة في `vercel.json`). حجم قاعدة Turso المجانية 9GB.

## دورة حياة مهمة الرندر

```
make_video / الداشبورد
  → سجل المهمة في Turso (status=queued)
  → repository_dispatch بـ job_id فقط
GitHub Actions:
  voice   (12%)  edge-tts: مقطع لكل قسم (hook/bodyN/cta) بصوت ar-EG-ShakirNeural
  cut     (28%)  auto-editor: تشذيب صمت كل مقطع (قبل الـwhisper)
  captions(45%)  faster-whisper small int8: words.json + narration.srt
  timeline(60%)  الإزاحات + مجموعات الكابشن → props.json
  render  (95%)  Remotion 1080×1920@30fps مع الصوت مدمجًا
  upload  (100%) gh release create render-<task_id> → video.mp4 + captions.srt
  → Turso: status=done + video_url + srt_url + size + duration
التنظيف: ريليزات render-* الأقدم من 30 يومًا تُحذف تلقائيًا.
```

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
| `/oauth/revoke` | إبطال التوكنات (RFC 7009) |

### الأمان

- التوكنات تُخزَّن **مُجزّأة** (SHA-256) في القاعدة — لا توكنات خام مخزّنة.
- كلمة مرور المالك تُقارن **بمقارنة زمنية ثابتة** (timing-safe).
- **Rate limiting**: 5 محاولات فاشلة لكل IP خلال 15 دقيقة → حظر 15 دقيقة.
- redirect_uri يجب أن يكون **exact match** أو ضمن بادئات المسموحة (chatgpt.com / claude.ai).
- PKCE (S256) إلزامي لكل تدفقات التفويض.

## توثيق API

### `/api/health` (GET)
```bash
curl https://<your-project>.vercel.app/api/health
# {"ok":true,"database":"turso-connected","mcpEndpoint":"/mcp",
#  "render":{"engine":"github-actions + edge-tts + faster-whisper + remotion",
#            "dispatchConfigured":true,"styles":[...],"llmScriptGeneration":false},
#  "oauth":{...},"authRequired":true}
```

### `/api/render` (GET — قائمة مهام الرندر)
```bash
curl https://<your-project>.vercel.app/api/render?limit=20
# {"jobs":[...],"stats":{"total":..,"done":..,"failed":..,"active":..}}

# مهمة واحدة
curl https://<your-project>.vercel.app/api/render?id=<task_id>
```

### `/api/render` (POST — إنشاء مهمة رندر)
```bash
curl -X POST https://<your-project>.vercel.app/api/render \
  -H 'Content-Type: application/json' \
  -d '{"topic":"أسباب الزحمة اليومية","style":"clean-dark"}'
# بلا LLM key → 422 مع قالب السكريبت
curl -X POST https://<your-project>.vercel.app/api/render \
  -H 'Content-Type: application/json' \
  -d '{"script":"HOOK: ...\nBODY:\n- ...\nCTA: ...","style":"clean-dark"}'
# 201 {"job_id":"...","dispatched":true}
```

### `/api/jobs` — خدمة الدمج القديمة (تعمل كما هي)
```bash
curl -X POST https://<your-project>.vercel.app/api/jobs \
  -H 'Content-Type: application/json' \
  -d '{"videos":["https://example.com/clip1.mp4","https://example.com/clip2.mp4"]}'
```

بقية مسارات الدمج: `/api/jobs/{id}/process`, `/api/jobs/{id}`, `/api/jobs/{id}/video` (Range), `/api/upload`, `/api/config`, `/api/cron`.

## إعداد عميل MCP

### ChatGPT / GPT Agents SDK

في ChatGPT: Settings → Connectors → Create → Custom MCP server، وضع رابط `https://<your-project>.vercel.app/mcp` في «Server URL».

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

# 2) notifications/initialized ثم tools/list بنفس الجلسة

# 3) استدعاء أداة
curl -s -X POST https://<your-project>.vercel.app/mcp \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -H 'mcp-session-id: <SESSION_ID>' \
  -d '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"list_styles","arguments":{}}}'
```

## القيود والملاحظات

- **زمن الرندر**: 8-15 دقيقة للمهمة الكاملة على ubuntu-latest (مع كاش الموديل والمتصفح توفّر ~2 دقيقة). `timeout-minutes: 45` للوركفلو.
- **دقة الـwhisper**: `small` int8 افتراضيًا — بدّل بمتغير `WHISPER_MODEL` في الوركفلو (`medium` أدق وأبطأ ~3×).
- **Remotion**: مجاني للأفراد وشركات حتى 3 أشخاص — للشركات الأكبر يلزم Company License.
- **الجلسات**: جلسات MCP تُخزّن في الذاكرة (Map) — طبيعي على Vercel أن تنقسم بين العمليات؛ العملاء يعيدون initialize تلقائيًا.
- **ffmpeg على Vercel**: ثنائي `ffmpeg-static` لخدمة الدمج القديمة فقط — الرندر الثقيل يعمل على Actions.
- **لا تُخزّن الأسرار في الكود أو Git** — كل الأسرار في Vercel env أو Actions Secrets.

## الترخيص

MIT
