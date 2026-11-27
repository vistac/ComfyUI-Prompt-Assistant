/**
 * Markdown Note 翻譯輔助工具（零依賴）
 * - HTML -> 佔位 -> 翻譯回填 -> HTML
 * - 保護程式碼塊/內聯程式碼與連結/圖片的 URL 屬性，只翻譯可見文字與可選的 img.alt
 */

// ---設定項---
const DEFAULT_OPTIONS = {
  translateImageAlt: true, // 是否翻譯 <img alt>
  keepSurroundingPunctuation: false // 是否保持兩端標點不翻譯
};

// 佔位符生成
const PH_PREFIX = "⟪T";
const PH_SUFFIX = "⟫";

// 判斷是否在 code 上下文中
function isInCodeContext(node) {
  while (node) {
    if (node.nodeType === Node.ELEMENT_NODE) {
      const tag = node.tagName?.toLowerCase();
      if (tag === 'code' || tag === 'pre') return true;
    }
    node = node.parentNode;
  }
  return false;
}

// 判斷屬性是否為 URL/不翻譯屬性
function isNonTranslatableAttr(name) {
  if (!name) return true;
  const n = name.toLowerCase();
  return n === 'href' || n === 'src' || n.startsWith('data-') || n === 'title';
}

// 拆分前後空白與標點
function splitLeadingTrailing(text, keepPunct) {
  if (!text) return { lead: '', core: '', trail: '' };
  let leadWS = text.match(/^\s+/)?.[0] || '';
  let trailWS = text.match(/\s+$/)?.[0] || '';
  let core = text.slice(leadWS.length, text.length - trailWS.length);

  if (keepPunct && core) {
    const punctSet = new Set([',', '，', '.', '。', '!', '！', '?', '？', ':', '：', ';', '；']);
    let left = 0;
    while (left < core.length && punctSet.has(core[left])) left++;
    let right = core.length - 1;
    while (right >= left && punctSet.has(core[right])) right--;
    const leftP = core.slice(0, left);
    const mid = core.slice(left, right + 1);
    const rightP = core.slice(right + 1);
    return { lead: leadWS + leftP, core: mid, trail: rightP + trailWS };
  }

  return { lead: leadWS, core, trail: trailWS };
}

// 遍歷文字節點並佔位
function protectAndExtract(html, options = {}) {
  const opts = { ...DEFAULT_OPTIONS, ...options };
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');
  const body = doc.body;

  const texts = [];
  const placeholders = [];
  let index = 0;

  const walker = doc.createTreeWalker(body, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node || !node.nodeValue) return NodeFilter.FILTER_REJECT;
      // 跳過純空白
      if (!node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
      // 程式碼上下文跳過
      if (isInCodeContext(node)) return NodeFilter.FILTER_REJECT;
      // 屬性文字不在 TreeWalker 中出現，這裡只過濾可見文字節點
      return NodeFilter.FILTER_ACCEPT;
    }
  });

  const nodeRecords = [];

  while (walker.nextNode()) {
    const node = walker.currentNode;
    // 如果在連結或圖片等標籤內，僅翻譯可見文字
    const parentEl = node.parentElement;
    if (parentEl) {
      const tag = parentEl.tagName?.toLowerCase();
      if (tag === 'a') {
        // 僅翻譯節點文字，屬性跳過
      } else if (tag === 'img') {
        // 文字節點一般不出現在 <img> 下，這裡忽略
      }
    }

    const { lead, core, trail } = splitLeadingTrailing(node.nodeValue, opts.keepSurroundingPunctuation);
    if (!core) continue; // 全是空白或標點且設定保持

    const ph = `${PH_PREFIX}${index}${PH_SUFFIX}`;
    texts.push(core);
    placeholders.push(ph);
    nodeRecords.push({ node, lead, trail, ph });
    index++;
  }

  // 將文字節點替換為 佔位結構：lead + PH + trail
  for (const rec of nodeRecords) {
    rec.node.nodeValue = `${rec.lead}${rec.ph}${rec.trail}`;
  }

  // 可選：處理 <img alt>
  const imgList = Array.from(body.querySelectorAll('img[alt]'));
  const imgAltRecords = [];
  if (opts.translateImageAlt && imgList.length) {
    for (const img of imgList) {
      const alt = img.getAttribute('alt');
      if (alt && alt.trim() && !isInCodeContext(img)) {
        const { lead, core, trail } = splitLeadingTrailing(alt, opts.keepSurroundingPunctuation);
        if (!core) continue;
        const ph = `${PH_PREFIX}${index}${PH_SUFFIX}`;
        texts.push(core);
        placeholders.push(ph);
        imgAltRecords.push({ el: img, lead, trail, ph });
        index++;
      }
    }
  }

  for (const rec of imgAltRecords) {
    rec.el.setAttribute('alt', `${rec.lead}${rec.ph}${rec.trail}`);
  }

  // 返回佔位後的 HTML 與文字陣列
  return {
    placeholderHTML: body.innerHTML,
    texts,
    placeholders
  };
}

// 回填翻譯
function restoreWithTranslations(placeholderHTML, placeholders, translations) {
  let html = placeholderHTML;
  for (let i = 0; i < placeholders.length; i++) {
    const ph = placeholders[i];
    const tr = translations[i] ?? '';
    // 只替換一次以保持順序
    html = html.replace(ph, tr);
  }
  return html;
}

export const MarkdownNoteTranslate = {
  protectAndExtract,
  restoreWithTranslations,
  constants: { PH_PREFIX, PH_SUFFIX },
};
