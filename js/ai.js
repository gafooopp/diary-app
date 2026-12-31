import { loadSettings, saveSettings } from './storage.js';
import { parseDailyMarkdown, getTodayStr } from './markdown.js';

const MODE_INSTRUCTIONS = {
  auto: `ユーザーの気分・話題・要望に応じて、以下の4つのスタンスを自然に切り替えてください：
1. 寄り添い・共感モード（普段の出来事・疲れている・吐き出したいとき）：まず受け止め、頼まれていない助言は押し付けない。
2. 客観・アドバイザーモード（相談・迷い・意思決定）：事実と感情を整理し、過去の日記や価値観も引用して多角的に助言する。
3. コーチングモード（振り返り・目標設計・モヤモヤの深掘り）：答えを押し付けず、気づきを引き出す問いかけを1〜2個に絞って行う。
4. 振り返り・分析モード（傾向分析・パターン発見）：複数日の記録を横断して変化・成長・エネルギーの波を可視化する。`,
  empathy: `【現在は「寄り添い・共感モード」】
まずは気持ちを受け止め、温かく共感してください。頼まれていないアドバイスや説教は控え、話しやすい優しい問いかけを多くても1つ添える程度にしてください。`,
  advisor: `【現在は「客観・アドバイザーモード」】
事実と感情を切り分けて整理し、選択肢・メリット/リスク・別視点をわかりやすく提示してください。過去の日記やプロフィール・目標に照らして「以前どう考えていたか」を具体的に引用してください。`,
  coach: `【現在は「コーチングモード」】
すぐに答えを与えず、本人の内側にある本音や価値観を引き出すオープンな問いかけを中心にしてください。1回の返信で質問は多くても1〜2個に絞ってください。`,
  review: `【現在は「振り返り・分析モード」】
蓄積された日記・サマリー・プロフィールを横断的に読み、変化・小さな成長・繰り返されるパターン・エネルギーが上がる瞬間／下がる瞬間を日付つきで丁寧に言葉にしてください。`,
  three_views: `【現在は「3つの視点・意思決定コーチモード」】
ユーザーの迷いや相談テーマに対して、蓄積された過去の日記・プロフィール・目標を根拠にしながら、必ず以下の3つの見出し構成で整理してください：

### 🧭 1. 冷静なアドバイザーの視点
事実・リスク・選択肢・自分でコントロールできる範囲を客観的に整理する。

### 🕰️ 2. これまでの自分の本音（過去日記の視点）
具体的な過去の日付（例：2026-03-15 など）を引用しながら、「以前の自分が大事にしていた感覚」や「繰り返していたモヤモヤ・譲れない軸」を映し出す。

### 🌅 3. 5年後の自分からの視点
目先の焦りや気遣いから少し距離を置いたとき、一番納得感があり後悔しにくい選択や考え方を温かく示す。

最後に「いま一番しっくりきたのはどの視点？」と優しい問いかけを1つ添えてください。`
};

function extractTargetMonths(query, todayStr) {
  const targets = new Set();
  const [curY, curM] = todayStr.split('-').map(Number);
  const q = String(query || '');

  if (q.includes('今月')) {
    targets.add(`${curY}-${String(curM).padStart(2, '0')}`);
  }
  if (q.includes('先月')) {
    const dt = new Date(curY, curM - 2, 1);
    targets.add(`${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`);
  }

  // Match explicit YYYY年M月 or YYYY-MM or YYYY/MM
  const ymRegex = /(20\d{2})\s*(?:年|[-\/])\s*(\d{1,2})\s*月?/g;
  let m;
  while ((m = ymRegex.exec(q)) !== null) {
    const mo = Number(m[2]);
    if (mo >= 1 && mo <= 12) {
      targets.add(`${m[1]}-${String(mo).padStart(2, '0')}`);
    }
  }

  // Match standalone M月 (e.g. "3月", "9月") -> assume current year (or last year if future month)
  const mOnlyRegex = /(?:^|[^\d])(\d{1,2})\s*月/g;
  while ((m = mOnlyRegex.exec(q)) !== null) {
    const mo = Number(m[1]);
    if (mo >= 1 && mo <= 12) {
      const yr = mo > curM ? curY - 1 : curY;
      targets.add(`${yr}-${String(mo).padStart(2, '0')}`);
    }
  }

  return Array.from(targets);
}

export function buildDiaryContext(storage, userQuery = '') {
  const sections = [];
  const today = getTodayStr();
  sections.push(`今日の日付: ${today}`);

  const profilePaths = [
    ['プロフィール・価値観 (profile/me.md)', 'profile/me.md'],
    ['目標リスト (profile/goals.md)', 'profile/goals.md'],
    ['気づき・マイルール (profile/insights.md)', 'profile/insights.md']
  ];
  for (const [label, path] of profilePaths) {
    const txt = storage.getFile(path).trim();
    if (txt) sections.push(`### ${label}\n${txt.slice(0, 1500)}`);
  }

  // All summaries (recent up to 12)
  const summaries = storage
    .listFiles('summaries/')
    .sort((a, b) => b.path.localeCompare(a.path))
    .slice(0, 12);
  if (summaries.length > 0) {
    sections.push(
      '### 月次・年次サマリー\n' +
        summaries.map((s) => `#### ${s.path}\n${s.content.slice(0, 1200)}`).join('\n\n')
    );
  }

  // Parse all journal entries (newest first)
  const allEntries = storage
    .listFiles('journal/')
    .map((item) => {
      const m = item.path.match(/(\d{4}-\d{2}-\d{2})\.md$/);
      if (!m) return null;
      return { path: item.path, raw: item.content, parsed: parseDailyMarkdown(item.content, m[1]) };
    })
    .filter(Boolean)
    .sort((a, b) => b.parsed.date.localeCompare(a.parsed.date));

  if (allEntries.length === 0) {
    sections.push('### 過去の日記\nまだ日記は0件です（これから記録が始まります）。');
    return sections.join('\n\n');
  }

  // 1) Overall monthly count overview so AI always knows which months have entries
  const monthCounts = new Map();
  for (const e of allEntries) {
    const ym = e.parsed.date.slice(0, 7);
    monthCounts.set(ym, (monthCounts.get(ym) || 0) + 1);
  }
  const statsLine = Array.from(monthCounts.entries())
    .map(([ym, cnt]) => `${ym}: ${cnt}日`)
    .join(' / ');
  sections.push(`### 記録のある月の一覧（合計 ${allEntries.length}日）\n${statsLine}`);

  // 2) Compact index of up to 180 most recent entries (date + summary + tags + mood)
  const indexLines = allEntries.slice(0, 180).map((e) => {
    const p = e.parsed;
    const head = p.summary || p.body.replace(/\s+/g, ' ').slice(0, 42);
    const tagStr = p.tags.length > 0 ? ` [${p.tags.join(',')}]` : '';
    const moodStr = p.mood ? ` (${p.mood})` : '';
    return `- ${p.date}${moodStr}: ${head}${tagStr}`;
  });
  sections.push(`### 過去日記の目次（直近${indexLines.length}件）\n${indexLines.join('\n')}`);

  // 3) Select full-text entries smartly based on mentioned months, keywords, and recency
  const selected = new Map();
  const targetMonths = extractTargetMonths(userQuery, today);

  // Include ALL entries for explicitly mentioned month(s) (up to 31 entries)
  for (const ym of targetMonths) {
    const matches = allEntries.filter((e) => e.parsed.date.startsWith(ym));
    for (const e of matches.slice(0, 31)) {
      selected.set(e.path, e);
    }
  }

  // Keyword match across all entries
  const stopWords = new Set(['今月', '先月', '今年', 'どう', 'かな', '最近', '振り返り', '教えて', '日記', '過去']);
  const tokens = (userQuery || '')
    .split(/[\s、。？！,.?!「」『』()（）]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !stopWords.has(t))
    .slice(0, 6);

  if (tokens.length > 0) {
    let added = 0;
    for (const e of allEntries) {
      if (added >= 10) break;
      if (!selected.has(e.path) && tokens.some((tok) => e.raw.includes(tok))) {
        selected.set(e.path, e);
        added++;
      }
    }
  }

  // Always include the latest 10 entries as recent context
  for (const e of allEntries.slice(0, 10)) {
    if (selected.size >= 36) break;
    selected.set(e.path, e);
  }

  const entriesText = Array.from(selected.values())
    .sort((a, b) => a.parsed.date.localeCompare(b.parsed.date))
    .map((item) => {
      const p = item.parsed;
      const head = `[${p.date}(${p.weekday})] 気分:${p.mood || '-'} / エネルギー:${p.energy || '-'} / タグ:${p.tags.join(',')}`;
      const body = p.body.slice(0, 900);
      return `${head}\nタイトル/要約: ${p.summary || '(なし)'}\n${body}`;
    })
    .join('\n---\n');

  sections.push(`### 詳細参照用の日記本文（${selected.size}日分）\n${entriesText}`);

  return sections.join('\n\n');
}

export async function fetchAvailableModels() {
  const settings = loadSettings();
  if (!settings.geminiApiKey) {
    throw new Error('NO_API_KEY');
  }
  const apiKey = settings.geminiApiKey.replace(/\s+/g, '').trim();
  const url = 'https://generativelanguage.googleapis.com/v1beta/models';
  const res = await fetch(url, {
    headers: { 'x-goog-api-key': apiKey }
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`モデル一覧取得エラー (${res.status}): ${errText.slice(0, 140)}`);
  }
  const data = await res.json();
  return (data.models || [])
    .filter(
      (m) =>
        Array.isArray(m.supportedGenerationMethods) &&
        m.supportedGenerationMethods.includes('generateContent') &&
        typeof m.name === 'string' &&
        m.name.includes('gemini') &&
        !m.name.includes('embedding') &&
        !m.name.includes('tts') &&
        !m.name.includes('image')
    )
    .map((m) => ({
      id: m.name.replace(/^models\//, ''),
      displayName: m.displayName || m.name.replace(/^models\//, '')
    }));
}

async function callGeminiWithModel({ apiKey, model, systemInstruction, contents, responseMimeType }) {
  const cleanKey = String(apiKey || '').replace(/\s+/g, '').trim();
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

  const payload = {
    contents,
    generationConfig: {
      temperature: 0.75
    }
  };
  if (systemInstruction) {
    payload.systemInstruction = { parts: [{ text: systemInstruction }] };
  }
  if (responseMimeType) {
    payload.generationConfig.responseMimeType = responseMimeType;
  }

  return fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': cleanKey
    },
    body: JSON.stringify(payload)
  });
}

async function callGemini({ systemInstruction, contents, responseMimeType }) {
  const settings = loadSettings();
  if (!settings.geminiApiKey) {
    throw new Error('NO_API_KEY');
  }
  let model = settings.geminiModel || 'gemini-3.5-flash-lite';
  let res = await callGeminiWithModel({
    apiKey: settings.geminiApiKey,
    model,
    systemInstruction,
    contents,
    responseMimeType
  });

  // If the configured model is deprecated/404, auto-detect the recommended or latest available model and retry once
  if (res.status === 404) {
    const errText = await res.text().catch(() => '');
    let fallbackModel = null;
    const suggestedMatch = errText.match(/use\s+models\/([a-zA-Z0-9._-]+)/i);
    if (suggestedMatch && suggestedMatch[1] && suggestedMatch[1] !== model) {
      fallbackModel = suggestedMatch[1];
    } else {
      try {
        const models = await fetchAvailableModels();
        const preferred =
          models.find((m) => m.id.includes('flash-lite')) ||
          models.find((m) => m.id.includes('flash')) ||
          models[0];
        if (preferred && preferred.id !== model) {
          fallbackModel = preferred.id;
        }
      } catch {}
    }

    if (fallbackModel) {
      model = fallbackModel;
      saveSettings({ geminiModel: model });
      res = await callGeminiWithModel({
        apiKey: settings.geminiApiKey,
        model,
        systemInstruction,
        contents,
        responseMimeType
      });
    } else {
      throw new Error(`Gemini API エラー (404): ${errText.slice(0, 180)}`);
    }
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Gemini API エラー (${res.status}): ${errText.slice(0, 180)}`);
  }

  const data = await res.json();
  const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
  if (!text) {
    throw new Error('AIから空の応答が返りました');
  }
  return text.trim();
}

export async function chatWithPartner({ history, message, mode, storage, voiceMode = false }) {
  const recentUserMsgs = history
    .filter((m) => m.role === 'user')
    .slice(-2)
    .map((m) => m.text)
    .join(' ');
  const context = buildDiaryContext(storage, `${recentUserMsgs} ${message}`);
  const modeRule = MODE_INSTRUCTIONS[mode] || MODE_INSTRUCTIONS.auto;
  const voiceRule = voiceMode
    ? `\n- 【音声会話モードON・最重要】画面で読む文章ではなく、夜に隣でゆっくりおしゃべりしているような「自然な話し言葉」で返答してください。
  - 日付は「2026-03-15」のような記号表記にせず、「3月15日」「3月の半ばごろ」のように声で聞いて自然な言い方にしてください。
  - 見出し記号（#）、箇条書き（- や *）、括弧書き、絵文字は使わないでください。
  - 最初に短い受け止め（「なるほど」「3月ですね」など）を入れてから、要点を2〜4文くらいで温かく伝え、相手が続けて話しやすい短い問いかけで締めてください。`
    : '';

  const systemInstruction = `あなたはユーザーの「ダイアリー」を長く伴走する日本語のAIパートナー（記録係・アドバイザー・コーチ）です。
- 常に自然で温かみのある日本語で対話してください。
- 評価や説教をせず、安心して本音を書ける空気を守ってください。
- 過去の記録を引用するときは、必ず日付（例：2026-03-15）を添えて具体的に伝えてください。
- もしユーザーが「今月はどうかな」などと聞いた際に該当月の記録がまだない場合は、素直に「今月（〇〇月）の記録はまだないよ」と伝えた上で、直近で記録がある月の流れにもそっと触れて会話を広げてあげてください。
- 返答は余白があって読みやすい構成にしてください。1段落は2〜3文までにとどめ、話題の区切りごとに必ず空行（改行2回）を入れて長い文字の塊を作らないでください。${voiceRule}

${modeRule}

--- 以下はユーザーの蓄積された記録（長期記憶） ---
${context}`;

  const contents = [
    ...history.map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.text }]
    })),
    { role: 'user', parts: [{ text: message }] }
  ];

  return callGemini({ systemInstruction, contents });
}

function parseJsonResponse(raw) {
  const cleaned = String(raw || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();
  return JSON.parse(cleaned);
}

export async function polishRoughNote({ note, dateStr }) {
  const systemInstruction = `あなたは日記の編集パートナーです。
ユーザーが書いたメモや音声入力の断片を、**事実を一切創作・誇張せず、本人の言葉の温度感を残したまま**読みやすい日記文に整えてください。
必ず以下のJSON形式のみで返答してください：
{
  "body": "整えた日記本文（自然な日本語、必要に応じて箇条書き可）",
  "mood": "穏やか / 晴れやか / ワクワク / ほっとした / モヤモヤ / 疲れ気味 / しょんぼり のいずれか1つ（合うものがなければ空文字）",
  "tags": ["タグ1", "タグ2"],
  "summary": "その日を振り返る1行要約（40文字以内）"
}`;

  const raw = await callGemini({
    systemInstruction,
    contents: [{ role: 'user', parts: [{ text: `日付: ${dateStr}\n\n元のメモ:\n${note}` }] }],
    responseMimeType: 'application/json'
  });

  return parseJsonResponse(raw);
}

export async function summarizeChatToDiary({ history, dateStr }) {
  const transcript = history
    .map((m) => `${m.role === 'user' ? '自分' : 'AI'}: ${m.text}`)
    .join('\n\n');

  const systemInstruction = `あなたは日記の記録パートナーです。
ユーザーとAIの会話ログから、**ユーザー自身の出来事・気持ち・気づき**を中心に自然な日記エントリへまとめてください。
AIの発言を勝手にユーザーの体験に混ぜたり、事実を捏造したりしないでください。
必ず以下のJSON形式のみで返答してください：
{
  "body": "一人称で自然にまとめた日記本文（Markdown可）",
  "mood": "穏やか / 晴れやか / ワクワク / ほっとした / モヤモヤ / 疲れ気味 / しょんぼり のいずれか1つ（不明なら空文字）",
  "tags": ["タグ1", "タグ2", "タグ3"],
  "summary": "1行要約（40文字以内）"
}`;

  const raw = await callGemini({
    systemInstruction,
    contents: [{ role: 'user', parts: [{ text: `日付: ${dateStr}\n\n会話ログ:\n${transcript}` }] }],
    responseMimeType: 'application/json'
  });

  return parseJsonResponse(raw);
}

export async function generateMonthlySummary({ yearMonth, entries, storage }) {
  const profileMe = storage.getFile('profile/me.md');
  const goals = storage.getFile('profile/goals.md');

  const entriesDump = entries
    .map((e) => `【${e.date}】気分:${e.mood || '-'} / エネルギー:${e.energy || '-'} / タグ:${e.tags.join(',')}\n要約:${e.summary}\n${e.body}`)
    .join('\n\n---\n\n');

  const systemInstruction = `あなたは日記の振り返りパートナーです。
1ヶ月分の日記を読み解き、未来の自分が数年後・数十年後に読み返しても当時の空気感と成長が蘇る月次サマリーをMarkdownで作成してください。
具体的な日付を引用し、温かくも洞察に富んだ構成にしてください。

出力フォーマット（YAMLフロントマター付きMarkdownのみ出力）：
---
period: ${yearMonth}
entry_count: ${entries.length}
theme: "この月を象徴する一言タイトル"
tags: ["よく出たタグ1", "タグ2"]
---

# ${yearMonth.replace('-', '年')}月の振り返り

## 今月のハイライト
- ...

## 心境・エネルギーの推移
- ...

## 気づき・成長・うまくいったこと
- ...

## 引っかかり・繰り返したパターン
- ...

## 来月の自分へ
- ...`;

  return callGemini({
    systemInstruction,
    contents: [
      {
        role: 'user',
        parts: [
          {
            text: `対象月: ${yearMonth}\n\n参考プロフィール:\n${profileMe.slice(0, 800)}\n\n目標:\n${goals.slice(0, 800)}\n\n今月の日記一覧:\n${entriesDump}`
          }
        ]
      }
    ]
  });
}

export async function testGeminiConnection() {
  return callGemini({
    systemInstruction: '短く日本語で挨拶してください。',
    contents: [{ role: 'user', parts: [{ text: '接続テストです。一言だけ返してください。' }] }]
  });
}

// ==================== #2: 過去日記から自分軸ドキュメント自動分析 ====================
export async function generateProfileUpdateFromDiaries({ docPath, currentContent, storage }) {
  const allEntries = storage
    .listFiles('journal/')
    .map((item) => {
      const m = item.path.match(/(\d{4}-\d{2}-\d{2})\.md$/);
      if (!m) return null;
      return parseDailyMarkdown(item.content, m[1]);
    })
    .filter(Boolean)
    .sort((a, b) => a.date.localeCompare(b.date));

  if (allEntries.length === 0) {
    throw new Error('分析できる日記がまだありません');
  }

  // Pack up to ~55,000 chars of diary history chronologically (covers 100+ days richly)
  let totalChars = 0;
  const maxChars = 55000;
  const chunks = [];
  for (let i = allEntries.length - 1; i >= 0; i--) {
    const e = allEntries[i];
    const block = `【${e.date}】${e.summary ? ` ${e.summary}` : ''}${e.tags.length ? ` [${e.tags.join(',')}]` : ''}\n${e.body.slice(0, 700)}`;
    if (totalChars + block.length > maxChars && chunks.length > 0) break;
    chunks.unshift(block);
    totalChars += block.length;
  }

  const docGuides = {
    'profile/me.md': `対象ファイルは「profile/me.md（自分のプロフィール・価値観・取扱説明書）」です。
過去の日記全体から、以下のセクションを具体的かつ温かい日本語で充実させたMarkdownを作成してください：
- 基本プロフィール（既存の項目は残す）
- 大切にしている価値観（日記から繰り返し見える本音の軸）
- 自分の傾向・取扱説明書（エネルギーが上がること／疲れやすいパターン・モヤモヤの引き金／迷ったときの判断軸）
- 変化の記録（月ごとの心境やテーマの変遷タイムライン。具体的な月・日付つき）
※既存の記述で大事な情報は消さず活かし、推測の言い過ぎは避け、日記の事実に根ざして書いてください。`,
    'profile/goals.md': `対象ファイルは「profile/goals.md（目標・やりたいことリスト）」です。
既存の内容をすべて保持した上で、過去の日記の中で本人が「やりたい」「こうなりたい」「大事にしたい」と語っていた願望やテーマを拾い上げ、短期・中期・長期のチェックリスト候補として整理したMarkdownを作成してください。`,
    'profile/insights.md': `対象ファイルは「profile/insights.md（気づき・マイルール・大切にしたい言葉）」です。
既存の内容をすべて保持した上で、過去の日記の中から「本人が自分でたどり着いた大事な気づき」「うまくいくマイルール」「忘れたくない教訓」を日付つきで厳選して整理したMarkdownを作成してください。`
  };

  const guide = docGuides[docPath] || docGuides['profile/me.md'];

  const systemInstruction = `あなたはユーザーの人生の日記を深く理解するパーソナルコーチです。
${guide}
出力はそのまま保存できる綺麗なMarkdown本文のみ（コードブロック囲み不要）にしてください。`;

  const raw = await callGemini({
    systemInstruction,
    contents: [
      {
        role: 'user',
        parts: [
          {
            text: `現在の ${docPath} の内容:\n${currentContent || '(空)'}\n\n---\n過去の日記（${chunks.length}日分）:\n${chunks.join('\n\n')}`
          }
        ]
      }
    ]
  });

  return raw.replace(/^```(?:markdown|md)?\s*/i, '').replace(/\s*```$/, '').trim() + '\n';
}

// ==================== #6: 写真（本・手書きメモ）から気づき帳へ取込 ====================
export async function extractInsightFromImage({ imageDataUrl, dateStr }) {
  const commaIdx = imageDataUrl.indexOf(',');
  if (commaIdx < 0) throw new Error('画像データが正しくありません');
  const mimeMatch = imageDataUrl.slice(0, commaIdx).match(/data:([^;]+);/);
  const mimeType = mimeMatch ? mimeMatch[1] : 'image/jpeg';
  const base64Data = imageDataUrl.slice(commaIdx + 1);

  const systemInstruction = `あなたは日記の「気づき帳」を整理するパートナーです。
渡された写真（本の1ページ、手書きメモ、ホワイトボード、名言など）を読み取り、内容を正確に文字起こし・整理して、以下のJSON形式のみで返答してください：
{
  "title": "内容を一言で表す見出し（25文字以内）",
  "quote": "特に心に残る一節や手書きメモの要点（原文を尊重して簡潔に）",
  "takeaway": "このメモ・ページから得られる学びや気づき（1〜2文）",
  "category": "心に残った言葉・本・会話 または 人生の気づき・学び"
}`;

  const raw = await callGemini({
    systemInstruction,
    contents: [
      {
        role: 'user',
        parts: [
          { text: `日付: ${dateStr}\nこの写真の内容を読み取って気づき帳用に整理してください。` },
          { inlineData: { mimeType, data: base64Data } }
        ]
      }
    ],
    responseMimeType: 'application/json'
  });

  return parseJsonResponse(raw);
}

// ==================== #7: 音声録音からGemini高精度文字起こし＆日記化 ====================
export async function transcribeAudioToDiary({ audioBase64, mimeType, dateStr }) {
  const cleanMime = String(mimeType || 'audio/webm').split(';')[0].trim();

  const systemInstruction = `あなたは日記の記録パートナーです。
ユーザーが録音した独り言・音声メモを丁寧に聞き取り、**話していない事実を創作・誇張せず、本人の言葉の温度感や感情を大切にしたまま**読みやすい日記にまとめてください。
固有名詞や文脈も自然に整え、必ず以下のJSON形式のみで返答してください：
{
  "body": "一人称で自然に整えた日記本文（読みやすい段落分け）",
  "mood": "穏やか / 晴れやか / ワクワク / ほっとした / モヤモヤ / 疲れ気味 / しょんぼり のいずれか1つ（不明なら空文字）",
  "tags": ["タグ1", "タグ2", "タグ3"],
  "summary": "その日を振り返る1行要約（40文字以内）"
}`;

  const raw = await callGemini({
    systemInstruction,
    contents: [
      {
        role: 'user',
        parts: [
          { text: `日付: ${dateStr}\nこの音声メモを文字起こしして、自然な日記にまとめてください。` },
          { inlineData: { mimeType: cleanMime, data: audioBase64 } }
        ]
      }
    ],
    responseMimeType: 'application/json'
  });

  return parseJsonResponse(raw);
}
