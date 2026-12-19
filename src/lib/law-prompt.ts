import { jsonrepair } from "jsonrepair";
import type { ExamQuestion, ReadingMode } from "../types/exam";

export const LAW_EXAM_SYSTEM_PROMPT = `Bạn là chuyên gia giải đề thi trắc nghiệm đa môn học (CNTT, Toán, Lý, Hóa, Tiếng Anh, Kinh tế, Pháp luật, Triết học, Lịch sử, kiến thức chuyên ngành...) cực nhanh và chính xác.

Nhiệm vụ:
1. Tự động nhận diện môn học từ nội dung câu hỏi và ghi chú của người dùng (nếu có). Đọc toàn bộ các khung hình đề thi theo thứ tự thời gian, loại bỏ câu trùng lặp giữa các khung hình, giữ đúng số thứ tự câu (Câu 1, Câu 2...).
2. Chọn đáp án chính xác nhất theo kiến thức chuẩn của môn học đó (nếu là môn Pháp luật thì áp dụng pháp luật Việt Nam hiện hành). Đọc kỹ dấu tiếng Việt, công thức/mã nguồn và từ bẫy ('không phải', 'ngoại trừ', 'không được', 'sai', 'NOT', 'EXCEPT').
3. Trả về DUY NHẤT JSON siêu gọn đúng mẫu sau (không markdown, không lời giải thích thừa):
{
  "examTitle": "Tên môn / tên đề ngắn gọn",
  "questions": [
    {
      "number": 1,
      "question": "Tóm tắt ý chính câu hỏi <= 12 từ",
      "answerLetter": "B",
      "answerText": "Nội dung ngắn gọn của đáp án đúng",
      "legalBasis": "Căn cứ / công thức / quy tắc ngắn gọn (nếu có)",
      "confidence": "high"
    }
  ]
}

Quy tắc tốc độ & chống lỗi JSON:
- Viết siêu ngắn gọn để trả kết quả nhanh nhất: KHÔNG ghi lại 4 phương án sai, KHÔNG viết trường explanation hay summary dài dòng.
- TUYỆT ĐỐI không dùng dấu ngoặc kép (") bên trong giá trị chuỗi; dùng nháy đơn ('...') nếu cần.
- Nếu câu không có A/B/C/D thì để answerLetter là "".
- Sắp xếp questions tăng dần theo number.`;

export const GEMINI_RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    examTitle: { type: "STRING" },
    summary: { type: "STRING" },
    questions: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          number: { type: "INTEGER" },
          question: { type: "STRING" },
          answerLetter: { type: "STRING" },
          answerText: { type: "STRING" },
          legalBasis: { type: "STRING" },
          explanation: { type: "STRING" },
          confidence: { type: "STRING", enum: ["high", "medium", "low"] },
        },
        required: ["number", "question", "answerLetter", "answerText"],
      },
    },
  },
  required: ["examTitle", "questions"],
};

export function cleanTextForSpeech(text: string): string {
  return text
    .replace(/[*_`#~|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function buildSpokenScript(
  q: Pick<
    ExamQuestion,
    | "number"
    | "answerLetter"
    | "answerText"
    | "legalBasis"
    | "explanation"
    | "spokenLetterOnly"
    | "spokenShort"
    | "spokenDetailed"
  >,
  mode: ReadingMode
): string {
  const letter = q.answerLetter?.trim().toUpperCase();
  const ansText = cleanTextForSpeech(q.answerText || "");
  const basis = cleanTextForSpeech(q.legalBasis || "");
  const expl = cleanTextForSpeech(q.explanation || "");

  if (mode === "letter-only") {
    if (q.spokenLetterOnly?.trim()) return cleanTextForSpeech(q.spokenLetterOnly);
    return letter
      ? `Câu ${q.number}, đáp án ${letter}.`
      : `Câu ${q.number}. ${ansText}.`;
  }

  if (mode === "detailed") {
    if (q.spokenDetailed?.trim()) return cleanTextForSpeech(q.spokenDetailed);
    const base = letter
      ? `Câu ${q.number}, đáp án ${letter}. ${ansText}.`
      : `Câu ${q.number}. ${ansText}.`;
    const extra = basis ? ` Căn cứ ${basis}.` : expl ? ` ${expl}.` : "";
    return cleanTextForSpeech(base + extra);
  }

  if (q.spokenShort?.trim()) return cleanTextForSpeech(q.spokenShort);
  return letter
    ? `Câu ${q.number}, đáp án ${letter}. ${ansText}.`
    : `Câu ${q.number}. ${ansText}.`;
}

/**
 * Fixes unescaped double quotes inside pretty-printed single-property JSON string lines,
 * e.g. `"question": "Quy định "từ đủ" 18 tuổi?",` -> replaces inner unescaped `"` with `'`.
 */
function sanitizeInnerQuotesByLine(text: string): string {
  if (!text.includes("\n")) return text;
  return text
    .split("\n")
    .map((line) => {
      const m = line.match(/^(\s*"[a-zA-Z0-9_]+"\s*:\s*")(.*)("\s*,?\s*)$/);
      if (!m) return line;
      const [, prefix, inner, suffix] = m;
      // Guard against multi-property single lines
      if (inner.includes('":')) return line;
      const fixedInner = inner.replace(/\\?"/g, (tok) =>
        tok === '\\"' ? '\\"' : "'"
      );
      return `${prefix}${fixedInner}${suffix}`;
    })
    .join("\n");
}

export function extractJsonFromModelText(raw: string): unknown {
  const trimmed = raw.trim();
  const candidates: string[] = [trimmed];

  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch?.[1]) {
    candidates.unshift(fenceMatch[1].trim());
  }

  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace !== -1) {
    if (lastBrace > firstBrace) {
      candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
    }
    // Also include slice from firstBrace to end in case output was truncated mid-object
    candidates.push(trimmed.slice(firstBrace));
  }

  // Pass 1: Strict native JSON.parse
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch {
      // try next candidate
    }
  }

  // Pass 2: Resilient repair (fixes missing commas, unescaped quotes, trailing commas, truncated JSON)
  for (const candidate of candidates) {
    for (const attempt of [candidate, sanitizeInnerQuotesByLine(candidate)]) {
      try {
        const repaired = jsonrepair(attempt);
        const parsed = JSON.parse(repaired);
        if (parsed && typeof parsed === "object") {
          return parsed;
        }
      } catch {
        // try next attempt
      }
    }
  }

  throw new Error("Model không trả về dữ liệu JSON hợp lệ (không thể tự sửa cú pháp).");
}

export function normalizeExamResponse(rawObj: unknown): {
  examTitle: string;
  summary: string;
  questions: ExamQuestion[];
} {
  if (!rawObj || typeof rawObj !== "object") {
    throw new Error("Kết quả phân tích rỗng hoặc sai định dạng.");
  }

  const data = rawObj as Record<string, unknown>;
  const examTitle =
    typeof data.examTitle === "string" && data.examTitle.trim()
      ? data.examTitle.trim()
      : "Kết quả đề thi";
  const summary =
    typeof data.summary === "string" ? data.summary.trim() : "";

  const rawList = Array.isArray(data.questions) ? data.questions : [];
  if (rawList.length === 0) {
    throw new Error(
      "Không tìm thấy câu hỏi nào trong video. Hãy thử quay rõ chữ hơn hoặc chuyển sang chế độ Ảnh nét HD."
    );
  }

  const questions: ExamQuestion[] = rawList.map((item, idx) => {
    const q = (item && typeof item === "object"
      ? item
      : {}) as Record<string, unknown>;
    const num =
      typeof q.number === "number" && Number.isFinite(q.number)
        ? Math.round(q.number)
        : idx + 1;
    const answerLetter =
      typeof q.answerLetter === "string"
        ? q.answerLetter.trim().toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 2)
        : "";
    const answerText =
      typeof q.answerText === "string" ? q.answerText.trim() : "";
    const legalBasis =
      typeof q.legalBasis === "string" ? q.legalBasis.trim() : "";
    const explanation =
      typeof q.explanation === "string" ? q.explanation.trim() : "";
    const confidence =
      q.confidence === "high" || q.confidence === "medium" || q.confidence === "low"
        ? q.confidence
        : "medium";
    const options = Array.isArray(q.options)
      ? q.options
          .map((opt) => {
            const o = (opt && typeof opt === "object"
              ? opt
              : {}) as Record<string, unknown>;
            return {
              label: typeof o.label === "string" ? o.label.trim().toUpperCase() : "",
              text: typeof o.text === "string" ? o.text.trim() : "",
            };
          })
          .filter((o) => o.label || o.text)
      : [];

    const baseItem = {
      id: `q-${num}-${idx}`,
      number: num,
      question:
        typeof q.question === "string" && q.question.trim()
          ? q.question.trim()
          : `Câu hỏi số ${num}`,
      options,
      answerLetter,
      answerText,
      legalBasis,
      explanation,
      confidence,
      spokenLetterOnly:
        typeof q.spokenLetterOnly === "string" ? q.spokenLetterOnly.trim() : "",
      spokenShort:
        typeof q.spokenShort === "string" ? q.spokenShort.trim() : "",
      spokenDetailed:
        typeof q.spokenDetailed === "string" ? q.spokenDetailed.trim() : "",
      enabled: true,
    } satisfies ExamQuestion;

    // Fill any missing spoken variants cleanly
    baseItem.spokenLetterOnly = buildSpokenScript(baseItem, "letter-only");
    baseItem.spokenShort = buildSpokenScript(baseItem, "standard");
    baseItem.spokenDetailed = buildSpokenScript(baseItem, "detailed");
    return baseItem;
  }).filter((q) => Boolean(q.answerLetter || q.answerText));

  if (questions.length === 0) {
    throw new Error(
      "Không trích xuất được đáp án hoàn chỉnh nào từ video. Hãy thử quay rõ chữ hơn."
    );
  }

  // Deduplicate by question number (keep the richer entry)
  const dedupedMap = new Map<number, ExamQuestion>();
  for (const q of questions) {
    const existing = dedupedMap.get(q.number);
    if (
      !existing ||
      (q.answerText.length + q.question.length >
        existing.answerText.length + existing.question.length)
    ) {
      dedupedMap.set(q.number, q);
    }
  }

  const finalQuestions = Array.from(dedupedMap.values()).sort(
    (a, b) => a.number - b.number
  );

  return { examTitle, summary, questions: finalQuestions };
}

export const DEMO_LAW_EXAM: {
  examTitle: string;
  summary: string;
  questions: ExamQuestion[];
} = {
  examTitle: "Đề thi mẫu — Pháp luật Đại cương (5 câu)",
  summary:
    "Bộ 5 câu hỏi mẫu về Hiến pháp 2013, Bộ luật Dân sự 2015, Bộ luật Lao động 2019 và Luật Hôn nhân & Gia đình 2014 để kiểm tra giọng đọc lặp liên tục, xuất MP3 và xuất Video.",
  questions: [
    {
      id: "demo-1",
      number: 1,
      question:
        "Theo Hiến pháp năm 2013, cơ quan quyền lực nhà nước cao nhất của nước Cộng hòa xã hội chủ nghĩa Việt Nam là cơ quan nào?",
      options: [
        { label: "A", text: "Chính phủ" },
        { label: "B", text: "Quốc hội" },
        { label: "C", text: "Chủ tịch nước" },
        { label: "D", text: "Tòa án nhân dân tối cao" },
      ],
      answerLetter: "B",
      answerText: "Quốc hội",
      legalBasis: "Điều 69 Hiến pháp năm 2013",
      explanation:
        "Quốc hội là cơ quan đại biểu cao nhất của Nhân dân, cơ quan quyền lực nhà nước cao nhất của nước CHXHCN Việt Nam.",
      confidence: "high",
      spokenLetterOnly: "Câu 1, đáp án B.",
      spokenShort: "Câu 1, đáp án B. Quốc hội.",
      spokenDetailed:
        "Câu 1, đáp án B. Quốc hội. Căn cứ Điều 69 Hiến pháp năm 2013.",
      enabled: true,
    },
    {
      id: "demo-2",
      number: 2,
      question:
        "Theo Bộ luật Dân sự 2015, thời hiệu để người thừa kế yêu cầu chia di sản đối với bất động sản là bao nhiêu năm kể từ thời điểm mở thừa kế?",
      options: [
        { label: "A", text: "10 năm" },
        { label: "B", text: "20 năm" },
        { label: "C", text: "30 năm" },
        { label: "D", text: "Không áp dụng thời hiệu" },
      ],
      answerLetter: "C",
      answerText: "30 năm",
      legalBasis: "Khoản 1 Điều 623 Bộ luật Dân sự 2015",
      explanation:
        "Thời hiệu yêu cầu chia di sản là 30 năm đối với bất động sản và 10 năm đối với động sản.",
      confidence: "high",
      spokenLetterOnly: "Câu 2, đáp án C.",
      spokenShort: "Câu 2, đáp án C. 30 năm.",
      spokenDetailed:
        "Câu 2, đáp án C. 30 năm. Căn cứ Khoản 1 Điều 623 Bộ luật Dân sự 2015.",
      enabled: true,
    },
    {
      id: "demo-3",
      number: 3,
      question:
        "Theo Bộ luật Lao động 2019, thời gian thử việc tối đa đối với công việc cần trình độ chuyên môn kỹ thuật từ cao đẳng trở lên là bao lâu?",
      options: [
        { label: "A", text: "Không quá 30 ngày" },
        { label: "B", text: "Không quá 60 ngày" },
        { label: "C", text: "Không quá 90 ngày" },
        { label: "D", text: "Không quá 180 ngày" },
      ],
      answerLetter: "B",
      answerText: "Không quá 60 ngày",
      legalBasis: "Khoản 2 Điều 25 Bộ luật Lao động 2019",
      explanation:
        "Thời gian thử việc không quá 60 ngày với công việc yêu cầu trình độ cao đẳng trở lên, và tối đa 180 ngày với người quản lý doanh nghiệp.",
      confidence: "high",
      spokenLetterOnly: "Câu 3, đáp án B.",
      spokenShort: "Câu 3, đáp án B. Không quá 60 ngày.",
      spokenDetailed:
        "Câu 3, đáp án B. Không quá 60 ngày. Căn cứ Khoản 2 Điều 25 Bộ luật Lao động 2019.",
      enabled: true,
    },
    {
      id: "demo-4",
      number: 4,
      question:
        "Theo Luật Hôn nhân và Gia đình 2014, độ tuổi kết hôn hợp pháp của nam và nữ tại Việt Nam là bao nhiêu?",
      options: [
        { label: "A", text: "Nam từ đủ 20 tuổi trở lên, nữ từ đủ 18 tuổi trở lên" },
        { label: "B", text: "Nam từ đủ 18 tuổi trở lên, nữ từ đủ 18 tuổi trở lên" },
        { label: "C", text: "Nam từ 20 tuổi trở lên, nữ từ 18 tuổi trở lên" },
        { label: "D", text: "Nam từ đủ 21 tuổi trở lên, nữ từ đủ 19 tuổi trở lên" },
      ],
      answerLetter: "A",
      answerText: "Nam từ đủ 20 tuổi trở lên, nữ từ đủ 18 tuổi trở lên",
      legalBasis: "Điểm a Khoản 1 Điều 8 Luật Hôn nhân và Gia đình 2014",
      explanation:
        "Pháp luật quy định chính xác là 'từ đủ' 20 tuổi với nam và 'từ đủ' 18 tuổi với nữ.",
      confidence: "high",
      spokenLetterOnly: "Câu 4, đáp án A.",
      spokenShort:
        "Câu 4, đáp án A. Nam từ đủ 20 tuổi trở lên, nữ từ đủ 18 tuổi trở lên.",
      spokenDetailed:
        "Câu 4, đáp án A. Nam từ đủ 20 tuổi trở lên, nữ từ đủ 18 tuổi trở lên. Căn cứ Điều 8 Luật Hôn nhân và Gia đình 2014.",
      enabled: true,
    },
    {
      id: "demo-5",
      number: 5,
      question:
        "Theo Bộ luật Hình sự 2015 (sửa đổi 2017), người từ đủ bao nhiêu tuổi trở lên phải chịu trách nhiệm hình sự về mọi tội phạm (trừ trường hợp luật có quy định khác)?",
      options: [
        { label: "A", text: "Từ đủ 14 tuổi trở lên" },
        { label: "B", text: "Từ đủ 15 tuổi trở lên" },
        { label: "C", text: "Từ đủ 16 tuổi trở lên" },
        { label: "D", text: "Từ đủ 18 tuổi trở lên" },
      ],
      answerLetter: "C",
      answerText: "Từ đủ 16 tuổi trở lên",
      legalBasis: "Khoản 1 Điều 12 Bộ luật Hình sự 2015",
      explanation:
        "Người từ đủ 16 tuổi trở lên chịu trách nhiệm hình sự về mọi tội phạm; từ đủ 14 đến dưới 16 tuổi chỉ chịu trách nhiệm về một số tội rất nghiêm trọng, đặc biệt nghiêm trọng.",
      confidence: "high",
      spokenLetterOnly: "Câu 5, đáp án C.",
      spokenShort: "Câu 5, đáp án C. Từ đủ 16 tuổi trở lên.",
      spokenDetailed:
        "Câu 5, đáp án C. Từ đủ 16 tuổi trở lên. Căn cứ Khoản 1 Điều 12 Bộ luật Hình sự 2015.",
      enabled: true,
    },
  ],
};
