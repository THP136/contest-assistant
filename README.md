# LawVoice — Trợ lý Đề thi Pháp luật (Contest Assistant)

Ứng dụng web tối ưu cho điện thoại & máy tính, deploy trực tiếp trên **Vercel**:

- **Gửi video đề thi môn Pháp luật** (MP4, MOV, WebM) — tải trực tiếp lên **Google Gemini Files API** (hỗ trợ tối đa **2GB**, vượt giới hạn 4.5MB của Vercel Serverless) hoặc tự động trích ảnh nét HD cho OpenRouter / OpenAI.
- **Đọc thành tiếng kết quả từng câu & lặp lại liên tục** (Edge Neural TTS tiếng Việt + tự động dự phòng Google TTS tiếng Việt + circuit breaker chống treo).
- **Xuất file audio `.mp3` về máy** (tùy chọn ghép sẵn 1 vòng / 3 vòng / 5 vòng lặp, kèm chia sẻ `Web Share` lưu thẳng vào điện thoại).
- **Dựng & tự phát Video kết quả 9:16 (`.mp4`/`.webm`)** ngay trên trình duyệt, hỗ trợ Picture-in-Picture & lưu về điện thoại.
- **Cấu hình API Key linh hoạt**: đặt qua biến môi trường trên Vercel (`GEMINI_API_KEY`) hoặc nhập trực tiếp trong mục **Cài đặt** của app.

## Biến môi trường trên Vercel

Thêm trong **Vercel Project → Settings → Environment Variables** (hoặc dùng CLI `npx vercel env add DEEPSEEK_API_KEY`):

```bash
DEEPSEEK_API_KEY=sk-...
DEFAULT_DEEPSEEK_MODEL=deepseek-flash

# Tuỳ chọn nhà cung cấp khác:
GEMINI_API_KEY=
DEFAULT_GEMINI_MODEL=gemini-2.5-flash
OPENROUTER_API_KEY=
OPENAI_API_KEY=
```

## Chạy local & Kiểm thử

```bash
npm install
npm test
npm run build
npm run dev
```

## Endpoint 1 bước cho iOS Shortcuts / Android Tasker

`POST /api/shortcut-audio` (`multipart/form-data`, trường `video` ≤ 4.2MB, tuỳ chọn header `x-api-key`) trả thẳng file `audio/mpeg` về điện thoại để phát tự động qua hành động **Quick Look** hoặc **Open in VLC**.
