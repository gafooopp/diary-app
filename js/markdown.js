const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];

export function getWeekdayJa(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return WEEKDAYS[dt.getDay()];
}

export function formatDateJa(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return `${y}年${m}月${d}日`;
}

export function getTodayStr() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function shiftDateStr(dateStr, deltaDays) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d + deltaDays);
  const ny = dt.getFullYear();
  const nm = String(dt.getMonth() + 1).padStart(2, '0');
  const nd = String(dt.getDate()).padStart(2, '0');
  return `${ny}-${nm}-${nd}`;
}

export function journalPathForDate(dateStr) {
  const [y, m] = dateStr.split('-');
  return `journal/${y}/${m}/${dateStr}.md`;
}

export function parseDailyMarkdown(raw, fallbackDate = '') {
  const result = {
    date: fallbackDate,
    weekday: fallbackDate ? getWeekdayJa(fallbackDate) : '',
    mood: '',
    energy: null,
    tags: [],
    summary: '',
    photos: [],
    body: ''
  };

  if (!raw || typeof raw !== 'string') return result;

  let content = raw.replace(/\r\n/g, '\n');
  const fmMatch = content.match(/^---\n([\s\S]*?)\n---\n?/);
  if (fmMatch) {
    const fm = fmMatch[1];
    content = content.slice(fmMatch[0].length);
    for (const line of fm.split('\n')) {
      const idx = line.indexOf(':');
      if (idx === -1) continue;
      const key = line.slice(0, idx).trim();
      let val = line.slice(idx + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (key === 'date' && val) result.date = val;
      else if (key === 'weekday' && val) result.weekday = val;
      else if (key === 'mood') result.mood = val;
      else if (key === 'energy' && val) {
        const n = Number(val);
        if (!Number.isNaN(n) && n >= 1 && n <= 5) result.energy = n;
      } else if (key === 'summary') result.summary = val;
      else if (key === 'tags') {
        const inner = val.replace(/^\[/, '').replace(/\]$/, '').trim();
        result.tags = inner
          ? inner.split(',').map((s) => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean)
          : [];
      }
    }
  }

  // Strip top date H1 heading if present so the textarea stays clean
  content = content.replace(/^#\s+\d{4}-\d{2}-\d{2}.*\n+/, '');

  // Extract photo markdown section (## 写真) or inline assets links
  const photoRegex = /!\[[^\]]*\]\(([^)]+)\)/g;
  const photos = [];
  let cleaned = content.replace(/\n*## 写真\n([\s\S]*?)(?=\n## |\s*$)/, (section) => {
    let m;
    while ((m = photoRegex.exec(section)) !== null) {
      photos.push(m[1].trim());
    }
    return '';
  });

  // Also detect any standalone photo lines pointing to assets/ or idb:
  cleaned = cleaned.replace(/^!\[[^\]]*\]\(((?:assets\/|idb:)[^)]+)\)\s*$/gm, (_, src) => {
    if (!photos.includes(src.trim())) photos.push(src.trim());
    return '';
  });

  result.photos = photos;
  result.body = cleaned.trim();
  if (result.date && !result.weekday) {
    result.weekday = getWeekdayJa(result.date);
  }
  return result;
}

function yamlEscape(str) {
  return String(str || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, ' ');
}

export function serializeDailyMarkdown(entry) {
  const date = entry.date || getTodayStr();
  const weekday = entry.weekday || getWeekdayJa(date);
  const tagsList = (entry.tags || []).map((t) => t.trim()).filter(Boolean);
  const energyLine = entry.energy ? `energy: ${entry.energy}` : 'energy:';

  const lines = [
    '---',
    `date: ${date}`,
    `weekday: "${weekday}"`,
    `mood: "${yamlEscape(entry.mood)}"`,
    energyLine,
    `tags: [${tagsList.map((t) => `"${yamlEscape(t)}"`).join(', ')}]`,
    `summary: "${yamlEscape(entry.summary)}"`,
    '---',
    '',
    `# ${date}（${weekday}）`,
    '',
    (entry.body || '').trim()
  ];

  if (entry.photos && entry.photos.length > 0) {
    lines.push('', '## 写真');
    for (const p of entry.photos) {
      lines.push(`![写真](${p})`);
    }
  }

  return lines.join('\n').trimEnd() + '\n';
}

export function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function splitLongParagraph(line) {
  if (line.length <= 130 || !line.includes('。')) return [line];
  const sentences = line.match(/[^。！？!?]+[。！？!?]?/g) || [line];
  if (sentences.length <= 2) return [line];
  const groups = [];
  for (let i = 0; i < sentences.length; i += 2) {
    groups.push(sentences.slice(i, i + 2).join('').trim());
  }
  return groups.filter(Boolean);
}

export function renderSimpleMarkdown(md) {
  const escaped = escapeHtml(md || '');
  const lines = escaped.split('\n');
  const html = [];
  let listType = null; // 'ul' | 'ol' | null

  const closeList = () => {
    if (listType) {
      html.push(`</${listType}>`);
      listType = null;
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      closeList();
      continue;
    }
    if (/^[-*_]{3,}$/.test(line)) {
      closeList();
      html.push('<hr>');
    } else if (line.startsWith('### ')) {
      closeList();
      html.push(`<h3>${inlineFormat(line.slice(4))}</h3>`);
    } else if (line.startsWith('## ')) {
      closeList();
      html.push(`<h2>${inlineFormat(line.slice(3))}</h2>`);
    } else if (line.startsWith('# ')) {
      closeList();
      html.push(`<h1>${inlineFormat(line.slice(2))}</h1>`);
    } else if (/^[-*・]\s+/.test(line)) {
      if (listType !== 'ul') {
        closeList();
        html.push('<ul>');
        listType = 'ul';
      }
      html.push(`<li>${inlineFormat(line.replace(/^[-*・]\s+/, ''))}</li>`);
    } else if (/^\d+[.)．]\s+/.test(line)) {
      if (listType !== 'ol') {
        closeList();
        html.push('<ol>');
        listType = 'ol';
      }
      html.push(`<li>${inlineFormat(line.replace(/^\d+[.)．]\s+/, ''))}</li>`);
    } else {
      closeList();
      for (const chunk of splitLongParagraph(line)) {
        html.push(`<p>${inlineFormat(chunk)}</p>`);
      }
    }
  }
  closeList();
  return html.join('');
}

function inlineFormat(s) {
  return s
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');
}
