import test from "node:test";
import assert from "node:assert/strict";
import {
  buildOpenAICompatibleRequestBody,
  getDefaultDeepSeekModel,
  resolveApiKey,
} from "../src/lib/gemini.ts";
import {
  buildSpokenScript,
  extractJsonFromModelText,
  normalizeExamResponse,
} from "../src/lib/law-prompt.ts";
import {
  chunkTextForGoogleTts,
  createResilientTts,
  escapeXml,
  isValidMp3,
} from "../src/lib/tts-service.ts";

const FAKE_VALID_MP3 = Buffer.from([
  0xff, 0xf3, 0x48, 0xc4, 0x00, 0x00, 0x00, 0x03, 0x48, 0x00, 0x00, 0x00, 0x00,
  0x4c, 0x41, 0x4d, 0x45, 0x33, 0x2e, 0x31,
]);

const FAKE_HTML_ERROR = Buffer.from("<html><body>503 Error</body></html>");

test("isValidMp3 detects valid MPEG sync / ID3 and rejects HTML error pages", () => {
  assert.equal(isValidMp3(FAKE_VALID_MP3), true);
  const id3 = Buffer.concat([Buffer.from("ID3"), Buffer.alloc(20)]);
  assert.equal(isValidMp3(id3), true);
  assert.equal(isValidMp3(FAKE_HTML_ERROR), false);
  assert.equal(isValidMp3(Buffer.alloc(5)), false);
  assert.equal(isValidMp3(null), false);
});

test("escapeXml properly escapes SSML reserved characters", () => {
  const escaped = escapeXml(`Luật Hôn nhân & Gia đình: tuổi >= 18 & < 60 "VN" '2014'`);
  assert.equal(
    escaped,
    "Luật Hôn nhân &amp; Gia đình: tuổi &gt;= 18 &amp; &lt; 60 &quot;VN&quot; &apos;2014&apos;"
  );
});

test("chunkTextForGoogleTts preserves word boundaries and rejoins to original Vietnamese text", () => {
  const sentence =
    "Câu 12, đáp án B. Theo khoản 1 Điều 623 Bộ luật Dân sự năm 2015, thời hiệu để người thừa kế yêu cầu chia di sản là 30 năm đối với bất động sản và 10 năm đối với động sản kể từ thời điểm mở thừa kế theo đúng quy định pháp luật hiện hành.";
  const chunks = chunkTextForGoogleTts(sentence, 100);
  assert.ok(chunks.length >= 3);
  for (const c of chunks) {
    assert.ok(c.length <= 100, `Chunk too long: ${c.length}`);
  }
  assert.equal(chunks.join(" "), sentence);
});

test("createResilientTts retries flaky Edge TTS and falls back to Google TTS cleanly", async () => {
  let edgeCalls = 0;
  let googleCalls = 0;

  const tts = createResilientTts(
    {
      edge: async () => {
        edgeCalls++;
        if (edgeCalls === 1) throw new Error("closed before turn.end");
        return FAKE_HTML_ERROR; // invalid MP3 bytes count as failed attempt
      },
      google: async () => {
        googleCalls++;
        return FAKE_VALID_MP3;
      },
    },
    { maxEdgeAttempts: 2 }
  );

  const res = await tts("Câu 1, đáp án B. Quốc hội.", "vi-VN-HoaiMyNeural");
  assert.equal(edgeCalls, 2);
  assert.equal(googleCalls, 1);
  assert.equal(res.provider, "google");
  assert.equal(res.tries, 3);
  assert.ok(res.buffer && isValidMp3(res.buffer));
});

test("createResilientTts returns null buffer and preserves error when both providers fail", async () => {
  const tts = createResilientTts(
    {
      edge: async () => {
        throw new Error("edge down");
      },
      google: async () => {
        throw new Error("google 429");
      },
    },
    { maxEdgeAttempts: 2 }
  );

  const res = await tts("Câu 2, đáp án C.", "vi-VN-HoaiMyNeural");
  assert.equal(res.buffer, null);
  assert.equal(res.provider, null);
  assert.equal(res.tries, 3);
  assert.match(res.error || "", /edge down/);
  assert.match(res.error || "", /google 429/);
});

test("createResilientTts skips Edge immediately when voice is google-vi", async () => {
  let edgeCalls = 0;
  let googleCalls = 0;

  const tts = createResilientTts({
    edge: async () => {
      edgeCalls++;
      return FAKE_VALID_MP3;
    },
    google: async () => {
      googleCalls++;
      return FAKE_VALID_MP3;
    },
  });

  const res = await tts("Câu 1, đáp án A.", "google-vi");
  assert.equal(edgeCalls, 0);
  assert.equal(googleCalls, 1);
  assert.equal(res.provider, "google");
  assert.equal(res.tries, 1);
});

test("createResilientTts circuit breaker skips primary after consecutive episodes", async () => {
  let edgeCalls = 0;
  let googleCalls = 0;

  const tts = createResilientTts(
    {
      edge: async () => {
        edgeCalls++;
        throw new Error("edge down");
      },
      google: async () => {
        googleCalls++;
        return FAKE_VALID_MP3;
      },
    },
    { maxEdgeAttempts: 1, breakerThreshold: 2, breakerCooldownMs: 60_000 }
  );

  await tts("Câu 1, đáp án A.", "vi-VN-HoaiMyNeural");
  await tts("Câu 2, đáp án B.", "vi-VN-HoaiMyNeural");
  assert.equal(edgeCalls, 2);

  // 3rd call must skip Edge immediately because breaker is open
  const r3 = await tts("Câu 3, đáp án C.", "vi-VN-HoaiMyNeural");
  assert.equal(edgeCalls, 2);
  assert.equal(googleCalls, 3);
  assert.equal(r3.provider, "google");
  assert.equal(r3.tries, 1);
});

test("extractJsonFromModelText & normalizeExamResponse parse fenced JSON and sort questions", () => {
  const raw = `Đây là kết quả:\n\`\`\`json\n{
    "examTitle": "Đề thi Pháp luật Đại cương",
    "questions": [
      {
        "number": 2,
        "question": "Thời hiệu chia di sản bất động sản?",
        "answerLetter": "c",
        "answerText": "30 năm",
        "legalBasis": "Điều 623 BLDS 2015"
      },
      {
        "number": 1,
        "question": "Cơ quan quyền lực nhà nước cao nhất?",
        "answerLetter": "B",
        "answerText": "Quốc hội",
        "spokenShort": "Câu 1, đáp án B. Quốc hội."
      }
    ]
  }\n\`\`\``;

  const extracted = extractJsonFromModelText(raw);
  const normalized = normalizeExamResponse(extracted);

  assert.equal(normalized.examTitle, "Đề thi Pháp luật Đại cương");
  assert.equal(normalized.questions.length, 2);
  assert.equal(normalized.questions[0].number, 1);
  assert.equal(normalized.questions[1].number, 2);
  assert.equal(normalized.questions[1].answerLetter, "C");
  assert.equal(
    buildSpokenScript(normalized.questions[1], "letter-only"),
    "Câu 2, đáp án C."
  );
  assert.match(
    buildSpokenScript(normalized.questions[1], "detailed"),
    /Điều 623 BLDS 2015/
  );
});

test("DeepSeek provider resolves API key and defaults to vision-capable deepseek-flash", () => {
  const prevKey = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = "sk-server-deepseek-test";
  try {
    assert.equal(getDefaultDeepSeekModel(), "deepseek-flash");
    assert.equal(resolveApiKey("deepseek", ""), "sk-server-deepseek-test");
    assert.equal(
      resolveApiKey("deepseek", "sk-client-override"),
      "sk-client-override"
    );

    const dsBody = buildOpenAICompatibleRequestBody({
      provider: "deepseek",
      model: "deepseek-flash",
      content: [{ type: "text", text: "test" }],
      disableThinking: true,
    });
    assert.deepEqual(dsBody.thinking, { type: "disabled" });
    assert.equal("response_format" in dsBody, false);
    assert.equal(dsBody.max_tokens, 16384);

    const dsThinkingBody = buildOpenAICompatibleRequestBody({
      provider: "deepseek",
      model: "deepseek-flash",
      content: [{ type: "text", text: "test" }],
      disableThinking: false,
    });
    assert.equal(dsThinkingBody.max_tokens, 32768);
  } finally {
    if (prevKey === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = prevKey;
  }
});

test("extractJsonFromModelText repairs missing array commas, unescaped quotes, and truncated output", () => {
  // Reproduces exact error from user screenshot: missing comma after array element + truncated final stub
  const broken = `{
    "examTitle": "Đề thi Pháp luật",
    "questions": [
      {
        "number": 1,
        "question": "Quy định "từ đủ" 18 tuổi là của luật nào?",
        "answerLetter": "A",
        "answerText": "Luật Hôn nhân và Gia đình 2014"
      }
      {
        "number": 2,
        "question": "Thời hiệu chia di sản bất động sản?",
        "answerLetter": "C",
        "answerText": "30 năm"
      },
      {
        "number": 3,
        "question": "Câu bị cắt dở do h`;

  const parsed = extractJsonFromModelText(broken);
  const normalized = normalizeExamResponse(parsed);

  assert.equal(normalized.questions.length, 2);
  assert.equal(normalized.questions[0].number, 1);
  assert.equal(normalized.questions[0].answerLetter, "A");
  assert.equal(normalized.questions[1].number, 2);
  assert.equal(normalized.questions[1].answerLetter, "C");
});
