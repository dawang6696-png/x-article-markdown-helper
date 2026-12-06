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

  // Split Markdown sequentially into alternating { type: "html", html, plain } and { type: "code", language, code }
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
        segments.push({ type: "html", html: mdChunkToHtml(textBefore), plain: textBefore });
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
      segments.push({ type: "html", html: mdChunkToHtml(tail), plain: tail });
    }

    return { title, segments };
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
    const totalCodes = parsed.segments.filter((s) => s.type === "code").length;

    for (let i = 0; i < parsed.segments.length; i++) {
      const seg = parsed.segments[i];
      if (seg.type === "html") {
        setStatus(`正在按顺序写入第 ${i + 1}/${parsed.segments.length} 段正文...`);
        await pasteHtmlSegment(seg);
      } else {
        codeCount += 1;
        setStatus(`正在原位插入第 ${codeCount}/${totalCodes} 个代码灰框...`);
        await insertNativeCodeBlock(seg);
      }
    }

    setStatus(`✅ 完成！全文与 ${codeCount} 个代码灰框已全部按原位排好`);
  }

  function openModal() {
    if (document.getElementById("xaf-modal-bg")) return;
    const bg = document.createElement("div");
    bg.id = "xaf-modal-bg";
    bg.innerHTML = `
      <div id="xaf-modal">
        <h3>⚡ X 长文 Markdown 一键自动排版 (v1.1 顺序原位版)</h3>
        <p class="xaf-sub">直接粘贴 Markdown（用 <code>## 小标题</code> 和 <code>\`\`\`代码块\`\`\`</code>），脚本会按顺序分段写入，并把每个代码灰框精准插在对应段落下方。</p>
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
        setTimeout(close, 1600);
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
