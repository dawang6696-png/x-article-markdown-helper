(() => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const normalizeText = (v) => (v || "").replace(/\s+/g, " ").trim().toLowerCase();

  function isVisible(node) {
    if (!(node instanceof HTMLElement)) return false;
    const s = getComputedStyle(node);
    if (s.display === "none" || s.visibility === "hidden" || s.pointerEvents === "none") return false;
    const r = node.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  function findEditor() {
    return (
      document.querySelector("[data-contents='true'] [contenteditable='true']") ||
      document.querySelector("div[role='textbox'][contenteditable='true']") ||
      document.querySelector("[contenteditable='true']")
    );
  }

  function findTitleField() {
    const editor = findEditor();
    const candidates = Array.from(
      document.querySelectorAll("input[type='text'], textarea, [contenteditable='true']")
    ).filter((n) => n !== editor && isVisible(n));

    const keys = ["title", "标题", "add title", "添加标题", "输入标题"];
    const scored = candidates
      .map((n) => {
        const txt = normalizeText(
          n.getAttribute("aria-label") ||
            n.getAttribute("placeholder") ||
            n.getAttribute("data-testid") ||
            n.textContent ||
            ""
        );
        const r = n.getBoundingClientRect();
        let score = 0;
        if (keys.some((k) => txt.includes(k))) score += 10;
        if (r.top < 420) score += 4;
        if (r.width > 200) score += 2;
        return { n, score };
      })
      .sort((a, b) => b.score - a.score);
    return scored[0]?.n || null;
  }

  function findClickableByText(labels) {
    const norm = labels.map(normalizeText);
    const nodes = Array.from(
      document.querySelectorAll("button, [role='button'], [role='menuitem'], [role='option']")
    )
      .filter(isVisible)
      .filter((n) => {
        const t = normalizeText(n.textContent || n.getAttribute("aria-label") || "");
        return norm.some((l) => t === l || t.includes(l));
      });
    return nodes[0] || null;
  }

  async function waitForSelector(selector, tries = 24, delay = 150) {
    for (let i = 0; i < tries; i++) {
      const el = document.querySelector(selector);
      if (el && isVisible(el)) return el;
      await sleep(delay);
    }
    return null;
  }

  function escapeHtml(s) {
    return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  function inlineMd(s) {
    let out = escapeHtml(s);
    out = out.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
    out = out.replace(/`([^`]+)`/g, "$1");
    return out;
  }

  function stripMdInline(s) {
    return (s || "").replace(/\*\*(.+?)\*\*/g, "$1").replace(/`([^`]+)`/g, "$1").trim();
  }

  function isTableRow(line) {
    const t = line.trim();
    return t.includes("|") && t.replace(/[^|]/g, "").length >= 2;
  }

  function isTableSeparator(line) {
    const t = line.trim().replace(/^\|/, "").replace(/\|$/, "");
    const cells = t.split("|").map((c) => c.trim());
    return cells.length >= 2 && cells.every((c) => /^:?-{2,}:?$/.test(c));
  }

  function splitTableRow(line) {
    const t = line.trim().replace(/^\|/, "").replace(/\|$/, "");
    return t.split("|").map((c) => stripMdInline(c));
  }

  function mdChunkToHtml(mdChunk) {
    const lines = mdChunk.split("\n");
    const htmlParts = [];
    let inUl = false;
    let inOl = false;

    const closeLists = () => {
      if (inUl) { htmlParts.push("</ul>"); inUl = false; }
      if (inOl) { htmlParts.push("</ol>"); inOl = false; }
    };

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) {
        closeLists();
        continue;
      }
      const h2 = line.match(/^#{2,3}\s+(.+)/);
      if (h2) {
        closeLists();
        htmlParts.push(`<h2>${inlineMd(h2[1])}</h2>`);
        continue;
      }
      const ul = line.match(/^[-*]\s+(.+)/);
      if (ul) {
        if (inOl) { htmlParts.push("</ol>"); inOl = false; }
        if (!inUl) { htmlParts.push("<ul>"); inUl = true; }
        htmlParts.push(`<li>${inlineMd(ul[1])}</li>`);
        continue;
      }
      const ol = line.match(/^\d+\.\s+(.+)/);
      if (ol) {
        if (inUl) { htmlParts.push("</ul>"); inUl = false; }
        if (!inOl) { htmlParts.push("<ol>"); inOl = true; }
        htmlParts.push(`<li>${inlineMd(ol[1])}</li>`);
        continue;
      }
      closeLists();
      htmlParts.push(`<p>${inlineMd(line)}</p>`);
    }
    closeLists();
    return htmlParts.join("");
  }

  // Split a non-code text block further into html and table segments
  function pushTextAndTables(segments, textBlock) {
    const lines = textBlock.split("\n");
    let buf = [];
    const flushBuf = () => {
      const txt = buf.join("\n").trim();
      if (txt) {
        segments.push({ type: "html", html: mdChunkToHtml(txt), plain: txt });
      }
      buf = [];
    };

    let i = 0;
    while (i < lines.length) {
      if (
        i + 1 < lines.length &&
        isTableRow(lines[i]) &&
        isTableSeparator(lines[i + 1])
      ) {
        flushBuf();
        const headers = splitTableRow(lines[i]);
        const rows = [];
        i += 2;
        while (i < lines.length && isTableRow(lines[i])) {
          const cells = splitTableRow(lines[i]);
          while (cells.length < headers.length) cells.push("");
          rows.push(cells.slice(0, headers.length));
          i += 1;
        }
        if (headers.length >= 2 && rows.length >= 1) {
          segments.push({ type: "table", headers, rows });
        }
      } else {
        buf.push(lines[i]);
        i += 1;
      }
    }
    flushBuf();
  }

  // Parse Markdown sequentially into html / code / table segments
  function parseMarkdownSequential(mdRaw, explicitTitle) {
    let md = mdRaw.replace(/\r\n/g, "\n").trim();
    let title = (explicitTitle || "").trim();

    if (!title) {
      const h1 = md.match(/^#\s+(.+)\n?/);
      if (h1) {
        title = h1[1].trim();
        md = md.slice(h1[0].length).trim();
      }
    }

    const segments = [];
    const codeRegex = /```([^\n`]*)\n([\s\S]*?)```/g;
    let lastIndex = 0;
    let match;

    while ((match = codeRegex.exec(md)) !== null) {
      const textBefore = md.slice(lastIndex, match.index).trim();
      if (textBefore) {
        pushTextAndTables(segments, textBefore);
      }
      segments.push({
        type: "code",
        language: (match[1] || "text").trim() || "text",
        code: match[2].replace(/\n$/, ""),
      });
      lastIndex = match.index + match[0].length;
    }

    const tail = md.slice(lastIndex).trim();
    if (tail) {
      pushTextAndTables(segments, tail);
    }

    return { title, segments };
  }

  // Render a Markdown table to a crisp 2x Retina minimalist PNG File
  function wrapText(ctx, text, maxWidth) {
    const lines = [];
    let current = "";
    for (const ch of String(text || "")) {
      const test = current + ch;
      if (ctx.measureText(test).width > maxWidth && current) {
        lines.push(current);
        current = ch;
      } else {
        current = test;
      }
    }
    if (current) lines.push(current);
    return lines.length ? lines : [""];
  }

  function roundRectPath(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  async function renderTableToPngFile(table, index) {
    const scale = 2;
    const outerPad = 28;
    const tableWidth = 960;
    const cellPadX = 20;
    const cellPadY = 16;
    const lineHeight = 26;
    const fontFamily = '"Microsoft YaHei", "PingFang SC", -apple-system, BlinkMacSystemFont, sans-serif';

    const colCount = table.headers.length;
    const measureCanvas = document.createElement("canvas");
    const mctx = measureCanvas.getContext("2d");

    // Weight column widths by content length (clamped for balanced layout)
    const weights = new Array(colCount).fill(0);
    for (let c = 0; c < colCount; c++) {
      let maxLen = String(table.headers[c] || "").length * 1.1;
      for (const r of table.rows) {
        maxLen = Math.max(maxLen, String(r[c] || "").length);
      }
      weights[c] = Math.max(6, Math.min(34, maxLen));
    }
    const weightSum = weights.reduce((a, b) => a + b, 0);
    const colWidths = weights.map((w) => Math.floor((w / weightSum) * tableWidth));
    colWidths[colCount - 1] += tableWidth - colWidths.reduce((a, b) => a + b, 0);

    // Measure wrapped lines & row heights
    mctx.font = `700 17px ${fontFamily}`;
    const headerWrapped = table.headers.map((h, c) => wrapText(mctx, h, colWidths[c] - cellPadX * 2));
    const headerHeight = Math.max(...headerWrapped.map((l) => l.length)) * lineHeight + cellPadY * 2 + 4;

    mctx.font = `500 16px ${fontFamily}`;
    const rowsWrapped = table.rows.map((row) =>
      row.map((cell, c) => wrapText(mctx, cell, colWidths[c] - cellPadX * 2))
    );
    const rowHeights = rowsWrapped.map(
      (r) => Math.max(...r.map((l) => l.length)) * lineHeight + cellPadY * 2
    );

    const totalTableH = headerHeight + rowHeights.reduce((a, b) => a + b, 0);
    const canvasW = tableWidth + outerPad * 2;
    const canvasH = totalTableH + outerPad * 2;

    const canvas = document.createElement("canvas");
    canvas.width = canvasW * scale;
    canvas.height = canvasH * scale;
    const ctx = canvas.getContext("2d");
    ctx.scale(scale, scale);

    // Soft outer backdrop
    ctx.fillStyle = "#f8fafc";
    ctx.fillRect(0, 0, canvasW, canvasH);

    // Card shadow + white rounded container
    ctx.save();
    ctx.shadowColor = "rgba(15, 23, 42, 0.08)";
    ctx.shadowBlur = 22;
    ctx.shadowOffsetY = 8;
    roundRectPath(ctx, outerPad, outerPad, tableWidth, totalTableH, 16);
    ctx.fillStyle = "#ffffff";
    ctx.fill();
    ctx.restore();

    // Clip to rounded card for crisp header/stripes
    ctx.save();
    roundRectPath(ctx, outerPad, outerPad, tableWidth, totalTableH, 16);
    ctx.clip();

    // Header fill
    ctx.fillStyle = "#0f172a";
    ctx.fillRect(outerPad, outerPad, tableWidth, headerHeight);

    // Header text
    ctx.fillStyle = "#f8fafc";
    ctx.font = `700 17px ${fontFamily}`;
    ctx.textBaseline = "top";
    let cx = outerPad;
    for (let c = 0; c < colCount; c++) {
      const lines = headerWrapped[c];
      const blockH = lines.length * lineHeight;
      let ty = outerPad + (headerHeight - blockH) / 2 + 2;
      for (const l of lines) {
        ctx.fillText(l, cx + cellPadX, ty);
        ty += lineHeight;
      }
      cx += colWidths[c];
    }

    // Body rows
    let cy = outerPad + headerHeight;
    for (let r = 0; r < table.rows.length; r++) {
      const rh = rowHeights[r];
      ctx.fillStyle = r % 2 === 1 ? "#f8fafc" : "#ffffff";
      ctx.fillRect(outerPad, cy, tableWidth, rh);

      // Horizontal hairline
      ctx.strokeStyle = "#e2e8f0";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(outerPad, cy);
      ctx.lineTo(outerPad + tableWidth, cy);
      ctx.stroke();

      let rx = outerPad;
      for (let c = 0; c < colCount; c++) {
        ctx.fillStyle = c === 0 ? "#0f172a" : "#334155";
        ctx.font = `${c === 0 ? 700 : 500} 16px ${fontFamily}`;
        const lines = rowsWrapped[r][c];
        const blockH = lines.length * lineHeight;
        let ty = cy + (rh - blockH) / 2 + 2;
        for (const l of lines) {
          ctx.fillText(l, rx + cellPadX, ty);
          ty += lineHeight;
        }
        rx += colWidths[c];
      }
      cy += rh;
    }

    // Subtle vertical hairlines
    ctx.strokeStyle = "rgba(226, 232, 240, 0.7)";
    ctx.lineWidth = 1;
    let vx = outerPad;
    for (let c = 0; c < colCount - 1; c++) {
      vx += colWidths[c];
      ctx.beginPath();
      ctx.moveTo(vx, outerPad + headerHeight);
      ctx.lineTo(vx, outerPad + totalTableH);
      ctx.stroke();
    }

    ctx.restore();

    // Crisp outer border
    roundRectPath(ctx, outerPad, outerPad, tableWidth, totalTableH, 16);
    ctx.strokeStyle = "#cbd5e1";
    ctx.lineWidth = 1.2;
    ctx.stroke();

    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    return new File([blob], `x-article-table-${index}.png`, { type: "image/png" });
  }

  function createPasteEvent(html, text) {
    const dt = new DataTransfer();
    dt.setData("text/html", html);
    dt.setData("text/plain", text);
    return new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData: dt,
    });
  }

  async function focusEditorEnd() {
    const editor = findEditor();
    if (!editor) return;
    editor.focus();
    const blocks = editor.querySelectorAll("[data-block='true']");
    const lastBlock = blocks[blocks.length - 1];
    if (lastBlock) {
      lastBlock.scrollIntoView({ behavior: "instant", block: "center" });
      await sleep(80);
      const r = lastBlock.getBoundingClientRect();
      const x = r.left + Math.min(r.width - 4, 24);
      const y = r.top + r.height / 2;
      lastBlock.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientX: x, clientY: y }));
      lastBlock.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, clientX: x, clientY: y }));
      lastBlock.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: x, clientY: y }));
      const sel = window.getSelection();
      if (sel) {
        const range = document.createRange();
        range.selectNodeContents(lastBlock);
        range.collapse(false);
        sel.removeAllRanges();
        sel.addRange(range);
      }
    }
    await sleep(100);
  }

  async function pasteHtmlSegment(seg) {
    const editor = findEditor();
    if (!editor) return;
    await focusEditorEnd();
    const beforeLen = (editor.textContent || "").trim().length;
    editor.dispatchEvent(createPasteEvent(seg.html, seg.plain));
    await sleep(450);
    if ((editor.textContent || "").trim().length <= beforeLen) {
      document.execCommand("insertHTML", false, seg.html);
      await sleep(250);
    }
  }

  async function insertNativeCodeBlock(item) {
    await focusEditorEnd();

    const insertBtn = findClickableByText(["插入", "Insert"]);
    if (!insertBtn) throw new Error("未找到工具栏的「插入 / Insert」按钮");
    insertBtn.click();
    await sleep(320);

    const codeOpt = findClickableByText(["代码", "Code"]);
    if (!codeOpt) throw new Error("未找到菜单里的「代码 / Code」选项");
    codeOpt.click();
    await sleep(400);

    const langInput = document.querySelector(
      "input[name='programming-language-input'], input[data-testid='programming-language-input']"
    );
    if (langInput && item.language) {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(langInput, item.language);
      langInput.dispatchEvent(new Event("input", { bubbles: true }));
      langInput.dispatchEvent(new Event("change", { bubbles: true }));
      await sleep(180);
      langInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }));
      await sleep(180);
    }

    const textarea = await waitForSelector(
      "textarea[name='code-input'], [role='dialog'] textarea, [role='dialog'] [contenteditable='true']"
    );
    if (!textarea) throw new Error("未找到代码弹窗输入框");

    if (textarea instanceof HTMLTextAreaElement) {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      setter?.call(textarea, item.code);
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
      textarea.dispatchEvent(new Event("change", { bubbles: true }));
    } else {
      textarea.focus();
      document.execCommand("selectAll", false);
      document.execCommand("insertText", false, item.code);
    }
    await sleep(220);

    const dialog = textarea.closest("[role='dialog']") || document;
    const submitBtn = Array.from(dialog.querySelectorAll("button, [role='button']")).find((b) => {
      const t = normalizeText(b.textContent || "");
      const dis = b.disabled || b.getAttribute("aria-disabled") === "true";
      return !dis && (t === "插入" || t.includes("插入") || t === "insert" || t.includes("insert"));
    });
    if (!submitBtn) throw new Error("未找到代码弹窗的「插入」确认按钮");
    submitBtn.click();
    await sleep(650);
  }

  async function waitForMediaFileInput() {
    for (let i = 0; i < 24; i++) {
      const dialogs = Array.from(document.querySelectorAll("div[data-testid='sheetDialog']")).filter(isVisible);
      const dialog = dialogs[dialogs.length - 1] || null;
      const input =
        dialog?.querySelector("input[type='file'], input[data-testid='fileInput']") ||
        document.querySelector("input[type='file'], input[data-testid='fileInput']");
      if (input instanceof HTMLInputElement) return input;
      await sleep(150);
    }
    throw new Error("未找到媒体上传控件（input[type='file']）");
  }

  async function waitForMediaUpload(timeoutMs = 15000) {
    const start = Date.now();
    await sleep(500);
    while (Date.now() - start < timeoutMs) {
      const prog = document.querySelector("[data-testid='uploadProgress'], [role='progressbar']");
      if (!prog) {
        await sleep(350);
        return;
      }
      await sleep(300);
    }
  }

  async function insertTableImage(table, index) {
    await focusEditorEnd();
    const file = await renderTableToPngFile(table, index);

    const insertBtn = findClickableByText(["插入", "Insert"]);
    if (!insertBtn) throw new Error("未找到工具栏的「插入 / Insert」按钮");
    insertBtn.click();
    await sleep(320);

    const mediaOpt = findClickableByText(["媒体", "Media", "照片", "图片", "Photo"]);
    if (!mediaOpt) throw new Error("未找到菜单里的「媒体 / Media」选项");
    mediaOpt.click();
    await sleep(400);

    const fileInput = await waitForMediaFileInput();
    const dt = new DataTransfer();
    dt.items.add(file);
    fileInput.files = dt.files;
    fileInput.dispatchEvent(new Event("input", { bubbles: true }));
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    await waitForMediaUpload(15000);
    await sleep(400);
  }

  async function runImport(mdText, titleText, setStatus) {
    const editor = findEditor();
    if (!editor) throw new Error("未检测到 X 文章正文编辑器，请先打开 X 文章撰写页！");

    const parsed = parseMarkdownSequential(mdText, titleText);

    if (parsed.title) {
      setStatus("正在填入文章标题...");
      const tf = findTitleField();
      if (tf) {
        if (tf instanceof HTMLInputElement || tf instanceof HTMLTextAreaElement) {
          const proto = tf instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(tf, parsed.title);
          tf.dispatchEvent(new Event("input", { bubbles: true }));
          tf.dispatchEvent(new Event("change", { bubbles: true }));
        } else {
          tf.focus();
          document.execCommand("selectAll", false);
          document.execCommand("insertText", false, parsed.title);
        }
        await sleep(250);
      }
    }

    let codeCount = 0;
    let tableCount = 0;
    const totalCodes = parsed.segments.filter((s) => s.type === "code").length;
    const totalTables = parsed.segments.filter((s) => s.type === "table").length;

    for (let i = 0; i < parsed.segments.length; i++) {
      const seg = parsed.segments[i];
      if (seg.type === "html") {
        setStatus(`正在按顺序写入第 ${i + 1}/${parsed.segments.length} 段正文...`);
        await pasteHtmlSegment(seg);
      } else if (seg.type === "code") {
        codeCount += 1;
        setStatus(`正在原位插入第 ${codeCount}/${totalCodes} 个代码灰框...`);
        await insertNativeCodeBlock(seg);
      } else if (seg.type === "table") {
        tableCount += 1;
        setStatus(`正在渲染并上传第 ${tableCount}/${totalTables} 张高清表格图...`);
        await insertTableImage(seg, tableCount);
      }
    }

    setStatus(`✅ 完成！已排版正文，插入 ${codeCount} 个代码灰框 + ${tableCount} 张高清表格图`);
  }

  function openModal() {
    if (document.getElementById("xaf-modal-bg")) return;
    const bg = document.createElement("div");
    bg.id = "xaf-modal-bg";
    bg.innerHTML = `
      <div id="xaf-modal">
        <h3>⚡ X 长文 Markdown 一键自动排版 (v1.2 支持表格转高清图)</h3>
        <p class="xaf-sub">直接粘贴 Markdown：<code>## 小标题</code>、<code>\`\`\`代码块\`\`\`</code> 自动原位插灰框，<code>| 表格 |</code> 自动渲染成 2x 高清极简表格图原位上传。</p>
        <input id="xaf-title-input" type="text" placeholder="文章标题（可选，正文第一行如果是 # 标题会自动识别）" />
        <textarea id="xaf-md-input" placeholder="把整篇 Markdown 长文粘贴到这里..."></textarea>
        <div class="xaf-actions">
          <div id="xaf-status"></div>
          <div class="xaf-btn-group">
            <button class="xaf-btn xaf-btn-cancel" id="xaf-close">关闭</button>
            <button class="xaf-btn xaf-btn-go" id="xaf-go">开始一键导入</button>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(bg);

    const close = () => bg.remove();
    bg.addEventListener("click", (e) => { if (e.target === bg) close(); });
    bg.querySelector("#xaf-close").addEventListener("click", close);

    const goBtn = bg.querySelector("#xaf-go");
    const statusEl = bg.querySelector("#xaf-status");
    goBtn.addEventListener("click", async () => {
      const md = bg.querySelector("#xaf-md-input").value;
      const title = bg.querySelector("#xaf-title-input").value;
      if (!md.trim()) {
        statusEl.textContent = "请先粘贴 Markdown 正文";
        return;
      }
      goBtn.disabled = true;
      try {
        await runImport(md, title, (msg) => { statusEl.textContent = msg; });
        setTimeout(close, 1800);
      } catch (err) {
        statusEl.textContent = "❌ " + (err?.message || String(err));
        goBtn.disabled = false;
      }
    });
  }

  function ensureFab() {
    const onArticles = location.pathname.includes("/compose/articles") || location.pathname.includes("/articles");
    const existing = document.getElementById("xaf-fab");
    if (onArticles && !existing) {
      const btn = document.createElement("button");
      btn.id = "xaf-fab";
      btn.textContent = "⚡ 一键导入 Markdown";
      btn.addEventListener("click", openModal);
      document.body.appendChild(btn);
    } else if (!onArticles && existing) {
      existing.remove();
    }
  }

  setInterval(ensureFab, 1000);
  ensureFab();
})();
