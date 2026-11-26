// Bộ chọn bao phủ TOÀN BỘ các dạng câu hỏi trên cả giao diện Coursera cũ (.rc-*) lẫn giao diện CDS mới (bao gồm cả Self-Assessment / Reflect Checkbox & Radio)
var ALL_QUESTION_BLOCKS_SELECTOR = [
  '[data-testid^="part-Submission_"]',
  '[data-testid*="MultipleChoice"]',
  '[data-testid*="Checkbox"]',
  '[data-testid*="ReflectQuestion"]',
  '[data-testid*="RichTextQuestion"]',
  '[data-testid*="ShortAnswer"]',
  '[data-testid*="RegexQuestion"]',
  '[data-testid*="NumericQuestion"]',
  '[data-testid*="CodeExpression"]',
  '[data-testid*="CodeQuestion"]',
  ".rc-FormPartsQuestion",
].join(", ");

var CODE_BLOCK_SELECTOR = [
  ".CodeMirror",
  ".cm-editor",
  ".monaco-editor",
  ".ace_editor",
  ".rc-CodeBlock",
  '[class*="CodeBlock"]',
  '[class*="codeBlock"]',
  '[class*="code-block"]',
  '[data-testid*="code-block"]',
  '[data-testid*="CodeBlock"]',
].join(", ");

// Khóa đồng bộ chống xung đột (ngăn Auto-Runner và nút Giải Bài bấm tay chạy đè lên nhau gây nộp trùng 2 lần!)
var activeSolvePromise = globalThis.activeSolvePromise || null;
var autoRunCancelled = Boolean(globalThis.autoRunCancelled);
var lastSubmittedUrl = globalThis.lastSubmittedUrl || "";

if (!globalThis.__courseraGhostFlashListenerRegistered) {
  globalThis.__courseraGhostFlashListenerRegistered = true;

  chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    (async () => {
      try {
        if (request.action === "FORCE_SOLVE") {
          autoRunCancelled = true; // Hủy lịch chờ Auto-Runner nếu người dùng chủ động bấm Giải bài
          const resText = await runCourseraBatchSolveExclusive();
          sendResponse({ status: resText });
          return;
        }

        if (request.action === "SCAN_AND_OPEN_MODULE_ASSIGNMENTS") {
          const msg = await scanAndOpenAllModuleChallenges();
          sendResponse({ status: msg });
          return;
        }
      } catch (err) {
        const hasPrefix = /^(❌|🚫|⏳|🌐)/.test(err.message || "");
        sendResponse({
          status: hasPrefix ? err.message : `❌ Lỗi: ${err.message}`,
        });
      }
    })();

    return true;
  });
}

function runCourseraBatchSolveExclusive() {
  if (activeSolvePromise) {
    console.log("-> Đang có tiến trình giải bài chạy sẵn, dùng chung kết quả để tránh xung đột...");
    return activeSolvePromise;
  }
  activeSolvePromise = runCourseraBatchSolve().finally(() => {
    activeSolvePromise = null;
  });
  return activeSolvePromise;
}

async function expandAllModules() {
  const closedAccordions = document.querySelectorAll(
    'button.cds-AccordionHeader-button[aria-expanded="false"]',
  );

  closedAccordions.forEach((btn) => {
    btn.click();
  });

  if (closedAccordions.length > 0) {
    await new Promise((r) => setTimeout(r, 400));
  }
}

async function scanAndOpenAllModuleChallenges() {
  await expandAllModules();

  const assignmentLinks = Array.from(
    document.querySelectorAll('a[href*="/assignment-submission/"]'),
  );

  if (assignmentLinks.length === 0) {
    return "⚠️ Không tìm thấy bài tập nào trên trang!";
  }

  const urlsToOpen = [];

  assignmentLinks.forEach((link) => {
    const rawHref = link.getAttribute("href") || "";
    const href = rawHref.toLowerCase();
    const ariaLabel = (link.getAttribute("aria-label") || "").toLowerCase();
    const itemNameElem =
      link.querySelector('[data-test="rc-ItemName"]') ||
      link.querySelector(".css-u7fh1q");
    const itemName = itemNameElem ? itemNameElem.innerText.toLowerCase() : "";

    const isModuleChallenge =
      href.includes("challenge") ||
      ariaLabel.includes("challenge") ||
      itemName.includes("challenge");

    if (isModuleChallenge) {
      const parentContainer = link.closest("li") || link;

      const hasSuccessIcon =
        link.querySelector('[data-testid="learn-item-success-icon"]') !==
        null ||
        parentContainer.querySelector(
          '[data-testid="learn-item-success-icon"]',
        ) !== null;
      const isCompletedText =
        ariaLabel.includes("đã hoàn thành") ||
        ariaLabel.includes("completed") ||
        (link.innerText || "").includes("100%");

      const isCompleted = hasSuccessIcon || isCompletedText;

      if (!isCompleted) {
        const fullUrl = rawHref.startsWith("http")
          ? rawHref
          : `https://www.coursera.org${rawHref}`;

        if (!urlsToOpen.includes(fullUrl)) {
          urlsToOpen.push(fullUrl);
        }
      }
    }
  });

  if (urlsToOpen.length === 0) {
    return "🎉 Tất cả bài Module Challenge trong khóa học này đã hoàn thành!";
  }

  await chrome.runtime.sendMessage({
    action: "OPEN_ASSIGNMENT_TABS",
    urls: urlsToOpen,
  });

  return `🚀 Đã tìm thấy và mở ${urlsToOpen.length} bài Module Challenge!`;
}

/**
 * Tìm danh sách các khối câu hỏi cấp cao nhất (loại bỏ các thẻ con bị trùng lồng nhau và loại bỏ khối Honor Code)
 */
function findQuestionBlocks() {
  const rawNodes = Array.from(
    document.querySelectorAll(ALL_QUESTION_BLOCKS_SELECTOR),
  );

  // Khử các phần tử con nằm lồng bên trong một phần tử câu hỏi cha đã được chọn
  const topLevelBlocks = rawNodes.filter(
    (node) =>
      !rawNodes.some(
        (other) =>
          other !== node &&
          typeof other.contains === "function" &&
          other.contains(node),
      ),
  );

  // Chỉ giữ lại các khối thực sự chứa input trả lời (tránh nhầm khối tiêu đề hoặc Honor Code)
  return topLevelBlocks.filter((block) => {
    const testId = block.getAttribute("data-testid") || "";
    if (/agreement|honor/i.test(testId)) return false;

    const hasInteractive =
      findRichTextEditor(block) !== null ||
      findStandardTextInput(block) !== null ||
      findEditableCodeEditor(block) !== null ||
      block.querySelector(
        'input[type="radio"], input[type="checkbox"], [role="radio"], [role="checkbox"]',
      ) !== null;

    return hasInteractive;
  });
}

function normalizeCodeLineText(str) {
  return String(str || "")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/\u00A0/g, " ")
    .replace(/[ \t]+$/g, "");
}

function extractSingleCodeWidgetText(widget) {
  if (!widget || typeof widget.querySelectorAll !== "function") return "";

  const directStamped = widget.getAttribute?.("data-coursera-code-text");
  if (directStamped && directStamped.trim()) {
    return directStamped.trim();
  }

  const childStamped = widget.querySelector?.("[data-coursera-code-text]");
  if (childStamped) {
    const val = childStamped.getAttribute("data-coursera-code-text");
    if (val && val.trim()) return val.trim();
  }

  const monacoLines = Array.from(widget.querySelectorAll(".view-line"));
  if (monacoLines.length > 0) {
    const sorted = monacoLines.toSorted(
      (a, b) =>
        (parseFloat(a.style?.top) || 0) - (parseFloat(b.style?.top) || 0),
    );
    return sorted
      .map((l) => normalizeCodeLineText(l.textContent))
      .join("\n")
      .trim();
  }

  const cm5Lines = Array.from(widget.querySelectorAll(".CodeMirror-line"));
  if (cm5Lines.length > 0) {
    return cm5Lines
      .map((l) => normalizeCodeLineText(l.textContent))
      .join("\n")
      .trim();
  }

  const cm6Lines = Array.from(widget.querySelectorAll(".cm-line"));
  if (cm6Lines.length > 0) {
    return cm6Lines
      .map((l) => normalizeCodeLineText(l.textContent))
      .join("\n")
      .trim();
  }

  const aceLines = Array.from(widget.querySelectorAll(".ace_line"));
  if (aceLines.length > 0) {
    return aceLines
      .map((l) => normalizeCodeLineText(l.textContent))
      .join("\n")
      .trim();
  }

  if (typeof widget.cloneNode === "function") {
    const clone = widget.cloneNode(true);
    clone
      .querySelectorAll?.(
        ".CodeMirror-gutters, .CodeMirror-linenumber, .cm-gutters, .ace_gutter, .line-numbers, .margin-view-overlays, textarea, style, script",
      )
      .forEach((n) => n.remove?.());
    return String(clone.innerText ?? clone.textContent ?? "")
      .replace(/[\u200B-\u200D\uFEFF]/g, "")
      .replace(/\u00A0/g, " ")
      .trim();
  }

  return normalizeCodeLineText(widget.innerText ?? widget.textContent ?? "").trim();
}

/**
 * Trích xuất văn bản sạch kết hợp đầy đủ nội dung các ô Code (SQL, Python, Bash... trên Monaco / CodeMirror / Ace)
 * mà không bị dính số dòng (gutter line numbers) hay ký tự ẩn \u200B / &nbsp;
 */
function extractCleanTextWithCode(rootNode, preserveCodeLineBreaks = true) {
  if (!rootNode) return "";

  const hasCodeStructure =
    Boolean(rootNode.hasAttribute?.("data-coursera-code-text")) ||
    Boolean(rootNode.querySelector?.("[data-coursera-code-text]")) ||
    Boolean(rootNode.matches?.(`${CODE_BLOCK_SELECTOR}, pre, code`)) ||
    Boolean(rootNode.querySelector?.(`${CODE_BLOCK_SELECTOR}, pre, code`));

  const tryReadSameOriginIframes = (node) => {
    if (typeof node?.querySelectorAll !== "function") return "";
    const frames = Array.from(node.querySelectorAll("iframe"));
    const chunks = [];
    for (const frame of frames) {
      try {
        const txt = frame?.contentDocument?.body?.innerText || "";
        if (txt.trim()) chunks.push(txt.trim());
      } catch (_) {}
    }
    return chunks.join("\n").trim();
  };

  if (!hasCodeStructure) {
    const plain = String(rootNode.innerText ?? rootNode.textContent ?? "")
      .replace(/[\u200B-\u200D\uFEFF]/g, "")
      .replace(/\u00A0/g, " ");
    let cleaned = preserveCodeLineBreaks
      ? plain
          .split(/\r?\n/)
          .map((l) => l.replace(/\s+/g, " ").trim())
          .filter(Boolean)
          .join("\n")
      : plain.replace(/\s+/g, " ").trim();

    if (!cleaned) {
      cleaned = tryReadSameOriginIframes(rootNode);
    }
    return cleaned;
  }

  if (rootNode.hasAttribute?.("data-coursera-code-text")) {
    const direct = rootNode.getAttribute("data-coursera-code-text") || "";
    if (direct.trim()) {
      return preserveCodeLineBreaks
        ? direct.trim()
        : direct.replace(/\s+/g, " ").trim();
    }
  }

  if (typeof rootNode.cloneNode !== "function") {
    return extractSingleCodeWidgetText(rootNode);
  }

  const clone = rootNode.cloneNode(true);
  const rawWidgets = Array.from(
    clone.querySelectorAll?.(
      "[data-coursera-code-text], .monaco-editor, .CodeMirror, .cm-editor, .ace_editor",
    ) || [],
  );
  const topWidgets = rawWidgets.filter(
    (w) => !rawWidgets.some((other) => other !== w && other.contains?.(w)),
  );

  topWidgets.forEach((w) => {
    const codeStr = extractSingleCodeWidgetText(w);
    const replacement = (clone.ownerDocument || document).createElement("pre");
    replacement.textContent = `\n${codeStr}\n`;
    w.replaceWith?.(replacement);
  });

  clone
    .querySelectorAll?.(
      ".CodeMirror-gutters, .CodeMirror-linenumber, .cm-gutters, .ace_gutter, .line-numbers, .margin-view-overlays, textarea, style, script",
    )
    .forEach((n) => n.remove?.());

  const rawCombined = String(clone.textContent || clone.innerText || "")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/\u00A0/g, " ");

  const lines = rawCombined
    .split(/\r?\n/)
    .map((l) => l.replace(/[ \t]+$/g, ""))
    .filter((l, idx, arr) => {
      if (l.trim().length > 0) return true;
      return idx > 0 && idx < arr.length - 1 && arr[idx - 1].trim().length > 0;
    });

  let joined = lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  if (!joined) {
    joined = tryReadSameOriginIframes(rootNode);
  }
  return preserveCodeLineBreaks ? joined : joined.replace(/\s+/g, " ").trim();
}

/**
 * Tìm ô nhập văn bản đơn giản (<textarea>, <input type="text|number">),
 * LOẠI BỎ hoàn toàn các <textarea> ẩn/readonly nội bộ của Monaco, CodeMirror, Ace và khối đề bài!
 */
function findStandardTextInput(block) {
  if (!block || typeof block.querySelectorAll !== "function") return null;

  const candidates = Array.from(
    block.querySelectorAll(
      "textarea:not([aria-hidden='true']), input[type='text']:not([aria-hidden='true']), input[type='number']:not([aria-hidden='true'])",
    ),
  );

  for (const inp of candidates) {
    if (
      inp.disabled ||
      inp.readOnly ||
      inp.hasAttribute?.("readonly") ||
      inp.getAttribute?.("aria-readonly") === "true"
    ) {
      continue;
    }
    if (
      inp.classList?.contains("inputarea") ||
      inp.classList?.contains("ace_text-input")
    ) {
      continue;
    }
    if (
      inp.closest?.(
        `${CODE_BLOCK_SELECTOR}, [data-coursera-code-ro="1"], [data-testid="cml-viewer"], .rc-Option, [role="radio"], [role="checkbox"], [role="radiogroup"]`,
      )
    ) {
      continue;
    }
    if (typeof inp.getBoundingClientRect === "function") {
      const rect = inp.getBoundingClientRect();
      if (
        (rect.width > 0 || rect.height > 0) &&
        (rect.width <= 6 || rect.height <= 6)
      ) {
        continue;
      }
    }
    return inp;
  }

  return null;
}

/**
 * Nhận diện ô soạn thảo Code thực sự cho phép nhập đáp án (SQL / CodeExpression trên Monaco, CodeMirror, Ace),
 * phân biệt chặt chẽ với các khung hiển thị code chỉ-đọc (readOnly) nằm trong đề bài hoặc phương án A/B/C/D!
 */
function findEditableCodeEditor(block) {
  if (!block || typeof block.querySelectorAll !== "function") return null;

  const rawEditors = Array.from(
    block.querySelectorAll(
      ".monaco-editor, .CodeMirror, .cm-editor, .ace_editor",
    ),
  );
  const topEditors = rawEditors.filter(
    (ed) => !rawEditors.some((other) => other !== ed && other.contains?.(ed)),
  );

  for (const ed of topEditors) {
    if (
      ed.getAttribute?.("data-coursera-code-ro") === "1" ||
      ed.closest?.('[data-coursera-code-ro="1"]')
    ) {
      continue;
    }
    if (
      ed.closest?.(
        '[data-testid="cml-viewer"], .rc-Option, label, [role="radio"], [role="checkbox"], [role="radiogroup"]',
      )
    ) {
      continue;
    }
    if (
      ed.classList?.contains("CodeMirror-readonly") ||
      ed.classList?.contains("readOnly") ||
      ed.getAttribute?.("aria-readonly") === "true"
    ) {
      continue;
    }

    const innerTextbox = ed.querySelector?.(
      '.cm-content, [role="textbox"], textarea',
    );
    if (
      innerTextbox &&
      (innerTextbox.readOnly === true ||
        innerTextbox.disabled === true ||
        innerTextbox.hasAttribute?.("readonly") ||
        innerTextbox.getAttribute?.("aria-readonly") === "true" ||
        innerTextbox.getAttribute?.("contenteditable") === "false")
    ) {
      continue;
    }

    return ed;
  }

  return null;
}

/**
 * Nhận diện MỌI loại khung soạn thảo Rich Text của Coursera (có thanh công cụ B, I, Σ, danh sách...):
 * Bao gồm TipTap / ProseMirror, Slate.js (CML), CKEditor, Quill, Lexical và mọi thẻ [contenteditable] / [role="textbox"]
 * (Loại trừ tuyệt đối các code viewer Monaco / CodeMirror / Ace và vùng chỉ-đọc cml-viewer)
 */
function findRichTextEditor(block) {
  if (!block || typeof block.querySelectorAll !== "function") return null;

  const candidates = Array.from(
    block.querySelectorAll(
      '[data-slate-editor="true"], .ProseMirror, .tiptap, .ql-editor, .ck-editor__editable, [role="textbox"], [contenteditable]',
    ),
  );

  for (const el of candidates) {
    const tag = (el.tagName || "").toUpperCase();
    if (tag === "TEXTAREA" || tag === "INPUT") continue;

    const ce = el.getAttribute?.("contenteditable");
    if (ce === "false") continue;
    if (el.getAttribute?.("aria-hidden") === "true") continue;
    if (
      el.getAttribute?.("aria-readonly") === "true" ||
      el.hasAttribute?.("readonly")
    ) {
      continue;
    }
    if (
      el.closest?.(
        `${CODE_BLOCK_SELECTOR}, [data-testid="cml-viewer"], .rc-Option, label, [role="radio"], [role="checkbox"], [role="radiogroup"]`,
      )
    ) {
      continue;
    }

    // Bỏ qua thẻ con nếu đã có thẻ soạn thảo cha bao ngoài
    const hasEditableAncestor = candidates.some(
      (other) =>
        other !== el &&
        other.getAttribute?.("contenteditable") !== "false" &&
        typeof other.contains === "function" &&
        other.contains(el),
    );
    if (hasEditableAncestor) continue;

    if (
      ce === "true" ||
      ce === "" ||
      ce === "plaintext-only" ||
      Boolean(el.isContentEditable) ||
      el.getAttribute?.("role") === "textbox" ||
      el.getAttribute?.("data-slate-editor") === "true"
    ) {
      return el;
    }
  }

  // Dự phòng trường hợp editor nằm trong iframe cùng miền (ngoài vùng đề bài/phương án)
  const iframes = Array.from(block.querySelectorAll?.("iframe") || []);
  for (const iframe of iframes) {
    if (
      iframe.closest?.(
        `${CODE_BLOCK_SELECTOR}, [data-testid="cml-viewer"], .rc-Option, label, [role="radio"], [role="checkbox"]`,
      )
    ) {
      continue;
    }
    try {
      const iframeBody = iframe?.contentDocument?.body;
      if (
        iframeBody &&
        (iframeBody.isContentEditable ||
          iframeBody.getAttribute?.("contenteditable") === "true")
      ) {
        return iframeBody;
      }
    } catch (_) { }
  }

  return null;
}

/**
 * Tìm thẻ bao trọn 1 phương án lựa chọn (bao gồm cả trường hợp nút Radio nằm bên trái
 * còn khung Code SQL / Monaco / CodeMirror nằm ở cột anh em bên phải ngoài thẻ <label>!)
 */
function resolveOptionContainer(inputOrOpt, allItems, block) {
  let best =
    (typeof inputOrOpt.closest === "function" &&
      (inputOrOpt.closest(".rc-Option") || inputOrOpt.closest("label"))) ||
    inputOrOpt.parentElement ||
    inputOrOpt;

  let curr = inputOrOpt.parentElement;
  while (curr && curr !== block && (!block.contains || block.contains(curr))) {
    const containedCount = allItems.filter(
      (other) => curr === other || curr.contains?.(other),
    ).length;
    if (containedCount > 1) break;

    const role = (curr.getAttribute?.("role") || "").toLowerCase();
    const tag = (curr.tagName || "").toUpperCase();
    if (role === "radiogroup") {
      break;
    }

    // Chỉ áp dụng giới hạn sớm khi toàn bộ câu hỏi chỉ có đúng 1 checkbox duy nhất (Self-Assessment)
    if (allItems.length === 1) {
      if (role === "group" || tag === "FIELDSET") break;
      const hasMainPrompt =
        curr.querySelector?.(
          '[id*="prompt-"], [data-testid*="prompt"], legend',
        ) !== null;
      if (hasMainPrompt) break;
      if (extractCleanTextWithCode(best, false).length > 0) break;
    }

    best = curr;
    curr = curr.parentElement;
  }

  return best;
}

/**
 * Trích xuất danh sách phương án lựa chọn (hỗ trợ CẢ giao diện cũ .rc-Option, giao diện Coursera CDS mới,
 * custom ARIA [role="radio"], LẪN các phương án chứa khối lệnh SQL / Code Editor Monaco / CodeMirror / Ace!)
 */
function extractChoiceOptions(block) {
  const letters = ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J"];
  const optionsData = [];

  // Ưu tiên 1: Quét trực tiếp toàn bộ input[type="radio"] và input[type="checkbox"] bên trong khối câu hỏi
  const rawInputs = Array.from(
    block.querySelectorAll('input[type="radio"], input[type="checkbox"]'),
  ).filter((inp) => {
    const id = inp.id || "";
    const name = inp.getAttribute("name") || "";
    return !/agreement|honor/i.test(`${id} ${name}`);
  });

  if (rawInputs.length > 0) {
    rawInputs.forEach((input, idx) => {
      const container = resolveOptionContainer(input, rawInputs, block);

      const hasCodeBlockInContainer = Boolean(
        container.querySelector?.(
          `${CODE_BLOCK_SELECTOR}, [data-coursera-code-text], pre, code`,
        ),
      );
      const textElem = !hasCodeBlockInContainer
        ? container.querySelector?.('[data-testid="cml-viewer"]') ||
          container.querySelector?.(".cds-checkboxAndRadio-labelText") ||
          container.querySelector?.('[class*="labelText"]')
        : null;

      let text = textElem
        ? extractCleanTextWithCode(textElem, true)
        : extractCleanTextWithCode(container, true);

      if (!text) {
        text =
          extractCleanTextWithCode(container, true) ||
          String(input.getAttribute("aria-label") || "").trim();
      }

      if (!text && rawInputs.length >= 2) {
        text = `Phương án ${letters[idx] || idx + 1}`;
      }

      if (text) {
        optionsData.push({
          letter: letters[idx] || `${idx + 1}`,
          input,
          text,
          container,
        });
      }
    });

    if (optionsData.length > 0) {
      return optionsData;
    }
  }

  // Ưu tiên 2: Hỗ trợ các phần tử .rc-Option hoặc custom ARIA [role="radio" / "checkbox"] không dùng thẻ <input>
  const rawFallback = Array.from(
    block.querySelectorAll('.rc-Option, [role="radio"], [role="checkbox"]'),
  ).filter((opt) => {
    if (opt.closest?.('[role="toolbar"]')) return false;
    const idAndName = `${opt.id || ""} ${opt.getAttribute?.("aria-label") || ""}`;
    return !/agreement|honor/i.test(idAndName);
  });

  // Khử lồng nhau nếu .rc-Option bao ngoài [role="radio"]
  const fallbackItems = rawFallback.filter(
    (node) =>
      !rawFallback.some((other) => other !== node && other.contains?.(node)),
  );

  fallbackItems.forEach((opt, idx) => {
    const container = resolveOptionContainer(opt, fallbackItems, block);
    const input = container.querySelector?.(
      'input[type="radio"], input[type="checkbox"]',
    );
    const hasCodeBlock = Boolean(
      container.querySelector?.(
        `${CODE_BLOCK_SELECTOR}, [data-coursera-code-text], pre, code`,
      ),
    );
    const textElem = !hasCodeBlock
      ? container.querySelector?.('[data-testid="cml-viewer"]') ||
        container.querySelector?.(".cds-checkboxAndRadio-labelText")
      : null;

    let text =
      (textElem ? extractCleanTextWithCode(textElem, true) : "") ||
      extractCleanTextWithCode(container, true) ||
      String(opt.getAttribute?.("aria-label") || "").trim();

    if (!text && fallbackItems.length >= 2) {
      text = `Phương án ${letters[idx] || idx + 1}`;
    }

    if (text) {
      optionsData.push({
        letter: letters[idx] || `${idx + 1}`,
        input: input || null,
        roleElem: opt.matches?.('[role="radio"], [role="checkbox"]')
          ? opt
          : container.querySelector?.('[role="radio"], [role="checkbox"]') ||
            null,
        text,
        container,
      });
    }
  });

  return optionsData;
}

/**
 * Trích xuất ĐẦY ĐỦ tất cả các đoạn văn & khối code của đề bài (đặc biệt quan trọng với câu SQL/Code và AI-Graded)
 * đồng thời loại bỏ vùng phương án A/B/C/D và loại bỏ vùng khung soạn thảo trả lời
 */
function extractQuestionPrompt(block, optionsData = [], editorElem = null) {
  const optionContainers = optionsData.map((o) => o.container).filter(Boolean);

  const isInsideExcluded = (node) => {
    if (
      editorElem &&
      (editorElem === node ||
        (typeof editorElem.contains === "function" &&
          editorElem.contains(node)))
    ) {
      return true;
    }
    return optionContainers.some(
      (optC) =>
        optC === node ||
        (typeof optC.contains === "function" && optC.contains(node)),
    );
  };

  // Lấy toàn bộ các khối cml-viewer thuộc phần đề bài (không trùng lặp cha-con)
  const allViewers = Array.from(
    block.querySelectorAll('[data-testid="cml-viewer"]'),
  ).filter((v) => !isInsideExcluded(v));

  const topViewers = allViewers.filter(
    (v) =>
      !allViewers.some(
        (other) =>
          other !== v &&
          typeof other.contains === "function" &&
          other.contains(v),
      ),
  );

  if (topViewers.length > 0) {
    const combined = topViewers
      .map((v) => extractCleanTextWithCode(v, true))
      .filter(Boolean)
      .join("\n");
    if (combined) return combined;
  }

  const directPrompt = block.querySelector(
    '[id*="prompt-"], [data-testid*="prompt"], legend',
  );
  if (directPrompt && !isInsideExcluded(directPrompt)) {
    const cleanedDirect = extractCleanTextWithCode(directPrompt, true);
    if (cleanedDirect) return cleanedDirect;
  }

  const fullLines = extractCleanTextWithCode(block, true)
    .split("\n")
    .map((l) => l.trim())
    .filter(
      (l) =>
        l &&
        !/^\d+\s*(điểm|point|points)$/i.test(l) &&
        !/nhập văn bản tại đây|enter text here|được chấm điểm bởi ai|graded by ai|bạn chưa trả lời câu hỏi này/i.test(
          l,
        ),
    );

  return fullLines.slice(0, 6).join("\n") || "Câu hỏi thực hành";
}

async function handleAssignmentAutoRun(options = {}) {
  if (!window.location.href.includes("/assignment-submission/")) {
    return null;
  }

  const initialDelay =
    typeof options.initialDelayMs === "number"
      ? options.initialDelayMs
      : Math.floor(Math.random() * 2000) + 1500;
  const retryDelay =
    typeof options.retryDelayMs === "number" ? options.retryDelayMs : 3000;
  const startTimeout =
    typeof options.startTimeoutMs === "number" ? options.startTimeoutMs : 10000;
  const quizTimeout =
    typeof options.quizTimeoutMs === "number" ? options.quizTimeoutMs : 12000;

  if (initialDelay > 0) {
    await new Promise((r) => setTimeout(r, initialDelay));
  }

  if (autoRunCancelled || lastSubmittedUrl === window.location.href) {
    return null;
  }

  if (findQuestionBlocks().length === 0) {
    const startBtn = await waitForElement(
      [
        'button[data-testid="CoverPageActionButton"]',
        'button[data-e2e="CoverPageActionButton"]',
      ],
      startTimeout,
    );

    if (autoRunCancelled) return null;

    if (startBtn) {
      forceMouseClick(startBtn);
      const afterStartDelay =
        typeof options.afterStartDelayMs === "number"
          ? options.afterStartDelayMs
          : 1500;
      if (afterStartDelay > 0) {
        await new Promise((r) => setTimeout(r, afterStartDelay));
      }
    }
  }

  if (autoRunCancelled) return null;

  const quizLoaded = await waitForElement(
    ALL_QUESTION_BLOCKS_SELECTOR,
    quizTimeout,
  );

  if (!quizLoaded || autoRunCancelled) {
    return null;
  }

  let attempts = 0;
  const maxAttempts = 3;

  while (attempts < maxAttempts && !autoRunCancelled) {
    try {
      return await runCourseraBatchSolveExclusive();
    } catch (err) {
      attempts++;
      if (err.fatal) {
        throw err;
      }
      if (attempts < maxAttempts) {
        if (retryDelay > 0) {
          await new Promise((r) => setTimeout(r, retryDelay));
        }
      } else {
        throw err;
      }
    }
  }

  return null;
}

if (!globalThis.__courseraGhostFlashLoadHooked) {
  globalThis.__courseraGhostFlashLoadHooked = true;
  window.addEventListener("load", () => {
    // Tự động thoát khỏi màn hình lỗi "/attempt" ("Rất tiếc! Có gì đó không ổn.") về trang tổng quan bài tập an toàn (tối đa 1 lần mỗi bài)
    if (/\/assignment-submission\/.+\/attempt\b/.test(window.location.pathname)) {
      setTimeout(() => {
        const bodyText = document.body?.innerText || "";
        const isErrorBoundary =
          bodyText.includes("Rất tiếc! Có gì đó không ổn") ||
          bodyText.includes("Oops! Something went wrong");
        if (isErrorBoundary) {
          const baseAssignUrl = window.location.href.replace(
            /\/attempt([/?#].*)?$/,
            "",
          );
          const recoveryKey = `coursera_recovered_${baseAssignUrl}`;
          if (
            typeof sessionStorage !== "undefined" &&
            !sessionStorage.getItem(recoveryKey)
          ) {
            sessionStorage.setItem(recoveryKey, "1");
            window.location.replace(baseAssignUrl);
            return;
          }
        }
      }, 1200);
    }

    handleAssignmentAutoRun().catch(() => {});
  });
}

/**
 * Kích hoạt lazy-rendered Code Blocks ở cuối trang (IntersectionObserver của Coursera)
 * và trích xuất 100% mã nguồn SQL/Code gốc từ Monaco / CodeMirror / Ace / React Fiber trong MAIN World!
 */
async function hydrateLazyCodeBlocksAndExtractMainWorld(quizBlocks) {
  let scrolledAny = false;
  for (const block of quizBlocks) {
    const mayHaveLazyCode =
      block.querySelector?.(`${CODE_BLOCK_SELECTOR}, pre, code`) !== null ||
      /sql|query|table|code|python|command|select/i.test(
        block.innerText || block.textContent || "",
      );
    if (mayHaveLazyCode && typeof block.scrollIntoView === "function") {
      block.scrollIntoView({ block: "center", behavior: "instant" });
      scrolledAny = true;
      await new Promise((r) => setTimeout(r, 45));
    }
  }

  if (scrolledAny) {
    await new Promise((r) => setTimeout(r, 120));
  }

  if (chrome?.runtime?.sendMessage) {
    try {
      await chrome.runtime.sendMessage({
        action: "EXTRACT_CODE_BLOCKS_MAIN_WORLD",
      });
    } catch (_) {}
  }
}

async function runCourseraBatchSolve() {
  const storageData = await chrome.storage.local.get([
    "geminiApiKey",
    "geminiModel",
  ]);
  const apiKey = (storageData.geminiApiKey || "").trim();

  if (!apiKey) {
    return "❌ Chưa thiết lập API Key! Vui lòng nhập key trong popup extension.";
  }

  let quizBlocks = findQuestionBlocks();

  if (quizBlocks.length === 0) {
    const startBtn = document.querySelector(
      'button[data-testid="CoverPageActionButton"], button[data-e2e="CoverPageActionButton"]',
    );
    if (startBtn) {
      forceMouseClick(startBtn);
      await waitForElement(ALL_QUESTION_BLOCKS_SELECTOR, 10000);
      await new Promise((r) => setTimeout(r, 600));
      quizBlocks = findQuestionBlocks();
    }
  }

  console.log(`Tìm thấy ${quizBlocks.length} khối câu hỏi Coursera.`);

  if (quizBlocks.length === 0) {
    return "❌ Không tìm thấy câu hỏi! (Hãy cuộn xuống bấm Bắt đầu / Start bài tập trước nếu có)";
  }

  await hydrateLazyCodeBlocksAndExtractMainWorld(quizBlocks);

  const pageTitle = document.title || "";
  const collectedQuestions = [];
  let compiledPromptText = "";

  quizBlocks.forEach((block, qIndex) => {
    const qNumber = qIndex + 1;
    const testId = block.getAttribute("data-testid") || "";

    // ƯU TIÊN SỐ 1: Kiểm tra phương án trắc nghiệm (Radio / Checkbox) TRƯỚC TIÊN
    // để các câu hỏi SQL / Code có nhúng Monaco / CodeMirror bên trong đáp án A/B/C/D không bao giờ bị nhận nhầm thành ô tự luận!
    const optionsData = extractChoiceOptions(block);
    const hasChoiceControlDom =
      optionsData.length > 0 ||
      block.querySelector(
        'input[type="radio"], input[type="checkbox"], [role="radio"], [role="checkbox"]',
      ) !== null;

    const richEditor = !hasChoiceControlDom ? findRichTextEditor(block) : null;
    const textarea =
      !hasChoiceControlDom && !richEditor ? findStandardTextInput(block) : null;
    const codeEditor =
      !hasChoiceControlDom && !richEditor && !textarea
        ? findEditableCodeEditor(block)
        : null;

    const activeAnswerEditor = richEditor || textarea || codeEditor || null;
    const questionText = extractQuestionPrompt(
      block,
      optionsData,
      activeAnswerEditor,
    );

    const isCheckboxQuestion =
      /Checkbox/i.test(testId) ||
      block.querySelector('input[type="checkbox"], [role="checkbox"]') !==
        null ||
      /select all that apply|chọn tất cả/i.test(questionText);

    if (optionsData.length > 0) {
      const questionType = isCheckboxQuestion ? "CHECKBOX" : "RADIO";
      const validLettersHint = optionsData.map((o) => o.letter).join("/");
      const typeHint = isCheckboxQuestion
        ? `(CHỌN NHIỀU ĐÁP ÁN - chỉ trả về chữ cái trong [${validLettersHint}], VD: "A,C")`
        : `(CHỈ CHỌN 1 ĐÁP ÁN ĐÚNG - bắt buộc trả về DUY NHẤT 1 chữ cái trong [${validLettersHint}], tuyệt đối KHÔNG chép lại câu lệnh SQL/nội dung đáp án)`;

      const optionsTextBlock = optionsData
        .map((opt) => {
          const indented = String(opt.text || "")
            .split("\n")
            .map((line, idx) => (idx === 0 ? line : `     ${line}`))
            .join("\n");
          return `  ${opt.letter}. ${indented}`;
        })
        .join("\n");

      collectedQuestions.push({
        qNumber,
        type: questionType,
        options: optionsData,
      });

      compiledPromptText += `Câu ${qNumber} ${typeHint}: ${questionText}\n${optionsTextBlock}\n\n`;
    } else if (richEditor) {
      collectedQuestions.push({
        qNumber,
        type: "RICH_TEXT",
        editorElem: richEditor,
        container: block,
      });
      compiledPromptText += `Câu ${qNumber} (ĐIỀN VĂN BẢN TỰ LUẬN): ${questionText}\n\n`;
    } else if (textarea) {
      collectedQuestions.push({
        qNumber,
        type: "TEXTAREA",
        textareaElem: textarea,
        container: block,
      });
      compiledPromptText += `Câu ${qNumber} (ĐIỀN CÂU TRẢ LỜI NGẮN / VĂN BẢN): ${questionText}\n\n`;
    } else if (codeEditor) {
      collectedQuestions.push({
        qNumber,
        type: "CODE_EDITOR",
        codeEditorElem: codeEditor,
        container: block,
      });
      compiledPromptText += `Câu ${qNumber} (ĐIỀN TRUY VẤN SQL / ĐOẠN CODE TRỰC TIẾP): ${questionText}\n\n`;
    }
  });

  if (collectedQuestions.length === 0) {
    return "❌ Không trích xuất được câu hỏi hợp lệ!";
  }

  // Prompt chuẩn xác cho cả trắc nghiệm (kể cả trắc nghiệm SQL/Code), tự đánh giá, tự luận AI-Graded và ô nhập Code trực tiếp
  const finalPrompt = `Giải bài tập Coursera (Chủ đề trang: ${pageTitle}).
QUY TẮC BẮT BUỘC:
1. Câu (CHỈ CHỌN 1 ĐÁP ÁN ĐÚNG): "dap_an" CHỈ ĐƯỢC LÀ 1 CHỮ CÁI IN HOA duy nhất như "A", "B", "C", hoặc "D" (KỂ CẢ KHI ĐÁP ÁN LÀ CÂU LỆNH SQL/CODE, tuyệt đối KHÔNG viết câu lệnh SQL vào "dap_an" của câu trắc nghiệm!).
2. Câu (CHỌN NHIỀU ĐÁP ÁN): "dap_an" chỉ gồm các chữ cái in hoa nối bằng dấu phẩy (VD: "A,B,C"). Với câu Self assessment hỏi các bước/phần hữu ích, chọn đầy đủ các ý hợp lý.
3. Câu (ĐIỀN CÂU TRẢ LỜI NGẮN / VĂN BẢN) hoặc (ĐIỀN VĂN BẢN TỰ LUẬN): "dap_an" là bài làm hoàn chỉnh đáp ứng ĐẦY ĐỦ TẤT CẢ các ý đề bài yêu cầu (phân tách đoạn bằng "\\n\\n"). Viết đúng ngôn ngữ câu hỏi, KHÔNG thêm lời dẫn thừa.
4. Câu (ĐIỀN TRUY VẤN SQL / ĐOẠN CODE TRỰC TIẾP): chỉ áp dụng cho câu KHÔNG có A/B/C/D; "dap_an" chứa câu lệnh SQL/code thuần túy (KHÔNG bọc markdown \`\`\`).
5. CHỈ trả về JSON Array thuần túy:
[{"cau":1,"dap_an":"A"},{"cau":2,"dap_an":"A,C"}]

ĐỀ BÀI:
${compiledPromptText}`;

  const aiResult = await fetchAI(
    finalPrompt,
    apiKey,
    storageData.geminiModel || "auto",
  );

  const rawAiResponse = aiResult.text;
  if (!rawAiResponse) {
    throw new Error(
      "Không nhận được phản hồi từ AI API! (Kiểm tra lại API Key hoặc Quota)",
    );
  }

  const parsedResults = parseAiJsonAnswers(rawAiResponse);
  let filledCount = 0;

  for (const resItem of parsedResults) {
    const targetQ = collectedQuestions.find(
      (q) => Number(q.qNumber) === Number(resItem.cau),
    );
    if (targetQ && resItem.dap_an !== undefined) {
      if (targetQ.type === "RICH_TEXT") {
        await fillRichTextEditor(targetQ.editorElem, String(resItem.dap_an));
        const highlightBox =
          targetQ.editorElem.closest?.(
            '[class*="CMLEditor"], [class*="RichText"], [class*="Editor"], [class*="editor"]',
          ) || targetQ.editorElem;
        if (highlightBox?.style) {
          highlightBox.style.border = "2px solid #28a745";
          highlightBox.style.borderRadius = "6px";
        }
        filledCount++;
      } else if (targetQ.type === "TEXTAREA") {
        fillTextInput(
          targetQ.textareaElem,
          stripMarkdownCodeFence(String(resItem.dap_an)),
        );
        targetQ.textareaElem.style.border = "2px solid #28a745";
        targetQ.textareaElem.style.backgroundColor = "#f0fff4";
        filledCount++;
      } else if (targetQ.type === "CODE_EDITOR") {
        await fillCodeEditor(
          targetQ.codeEditorElem,
          stripMarkdownCodeFence(String(resItem.dap_an)),
        );
        if (targetQ.codeEditorElem?.style) {
          targetQ.codeEditorElem.style.border = "2px solid #28a745";
          targetQ.codeEditorElem.style.borderRadius = "6px";
        }
        filledCount++;
      } else {
        const selectedOk = await applyBatchClick(targetQ, resItem.dap_an);
        if (selectedOk) {
          filledCount++;
        }
      }
    }
  }

  // Đợi Coursera tự động lưu bản nháp (saveDraft GraphQL) & cập nhật React validation trước khi bấm Gửi
  const hasAsyncEditor = collectedQuestions.some(
    (q) => q.type === "RICH_TEXT" || q.type === "CODE_EDITOR",
  );
  await new Promise((r) => setTimeout(r, hasAsyncEditor ? 650 : 200));

  const submitStatus = await autoAgreeAndSubmit(1200);
  lastSubmittedUrl = window.location.href;
  const modelTag = aiResult.modelUsed ? ` [${aiResult.modelUsed}]` : "";

  return `✅ Đã điền ${filledCount}/${collectedQuestions.length} câu${modelTag}. ${submitStatus}`;
}

function parseAiJsonAnswers(rawText) {
  const stripped = String(rawText || "")
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();

  try {
    const direct = JSON.parse(stripped);
    if (Array.isArray(direct)) return direct;
  } catch (_) { }

  const startIdx = stripped.indexOf("[");
  const endIdx = stripped.lastIndexOf("]");
  if (startIdx !== -1 && endIdx > startIdx) {
    const candidate = stripped.slice(startIdx, endIdx + 1);
    try {
      const extracted = JSON.parse(candidate);
      if (Array.isArray(extracted)) return extracted;
    } catch (_) { }
  }

  throw new Error("AI trả về định dạng không phải JSON hợp lệ.");
}

async function fetchAI(prompt, apiKey, preferredModel = "auto") {
  const response = await chrome.runtime.sendMessage({
    action: "GEMINI_GENERATE",
    prompt,
    apiKey,
    preferredModel,
  });

  if (!response) {
    throw new Error(
      "Không thể kết nối tới Service Worker! Hãy tải lại Extension.",
    );
  }

  if (!response.ok) {
    const err = new Error(
      response.error || "Không thể kết nối tới AI API!",
    );
    err.fatal = Boolean(response.fatal);
    err.code = response.code;
    throw err;
  }

  return {
    text: response.text,
    modelUsed: response.modelUsed,
  };
}

/**
 * Kích hoạt chọn đáp án chuẩn cho cả React 18 / Coursera CDS (MUI Checkbox & Radio) và HTML truyền thống
 */
function toggleChoiceOption(opt, shouldBeChecked) {
  const input = opt.input;
  const roleElem =
    opt.roleElem ||
    (opt.container?.matches?.('[role="radio"], [role="checkbox"]')
      ? opt.container
      : opt.container?.querySelector?.('[role="radio"], [role="checkbox"]')) ||
    null;
  const container = opt.container;

  if (input) {
    const currentlyChecked = Boolean(input.checked);
    if (currentlyChecked !== shouldBeChecked) {
      if (typeof input.scrollIntoView === "function") {
        input.scrollIntoView({ block: "nearest", inline: "nearest" });
      }

      // 1. Gọi native .click() trên thẻ <input>
      if (typeof input.click === "function") {
        input.click();
      }

      // 2. Nếu chưa đổi -> ưu tiên click <label> hoặc vòng tròn roleElem trước khi chạm container!
      if (Boolean(input.checked) !== shouldBeChecked) {
        const directLabel =
          input.closest?.("label") ||
          (input.id && typeof CSS !== "undefined" && CSS.escape
            ? document.querySelector(`label[for="${CSS.escape(input.id)}"]`)
            : null) ||
          container?.querySelector?.("label");

        if (
          directLabel &&
          directLabel !== input &&
          typeof directLabel.click === "function"
        ) {
          directLabel.click();
        }
      }

      if (
        Boolean(input.checked) !== shouldBeChecked &&
        roleElem &&
        typeof roleElem.click === "function"
      ) {
        roleElem.click();
      }

      if (
        Boolean(input.checked) !== shouldBeChecked &&
        container &&
        container !== input &&
        typeof container.click === "function"
      ) {
        container.click();
      }

      // 3. Fallback cuối cho môi trường giả lập không tự đảo .checked khi gọi .click()
      if (Boolean(input.checked) !== shouldBeChecked) {
        forceMouseClick(input, shouldBeChecked);
      }
    }
  } else if (roleElem) {
    const ariaChecked = roleElem.getAttribute?.("aria-checked") === "true";
    if (ariaChecked !== shouldBeChecked && typeof roleElem.click === "function") {
      roleElem.click();
      if ((roleElem.getAttribute?.("aria-checked") === "true") !== shouldBeChecked) {
        forceMouseClick(roleElem, shouldBeChecked);
      }
    }
  } else if (container && shouldBeChecked) {
    const ariaChecked = container.getAttribute?.("aria-checked");
    if (ariaChecked !== "true" && typeof container.click === "function") {
      container.click();
    }
  }

  if (container && container.style) {
    if (shouldBeChecked) {
      container.style.border = "2px solid #28a745";
      container.style.borderRadius = "6px";
      container.style.backgroundColor = "#e8f5e9";
    } else {
      container.style.border = "";
      container.style.backgroundColor = "";
    }
  }
}

function normalizeComparableSqlOrText(str) {
  return stripMarkdownCodeFence(String(str || ""))
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/\u00A0/g, " ")
    .replace(/\s+/g, " ")
    .replace(/\s*([,;()])\s*/g, "$1")
    .replace(/;+$/, "")
    .trim()
    .toLowerCase();
}

/**
 * Phân giải chính xác chữ cái phương án (A/B/C/D...) từ câu trả lời của AI:
 * Tránh tuyệt đối lỗi bắt nhầm chữ "E" trong "SELECT ...", chữ "A" trong "Answer: D", hay chữ "C" trong "Choice D"!
 * Đồng thời tự động đối khớp sang phương án đúng nếu AI lỡ trả về nguyên câu lệnh SQL thay vì chữ cái!
 */
function resolveSelectedLettersFromAiAnswer(questionObj, aiAns) {
  const optionsList = Array.isArray(questionObj.options)
    ? questionObj.options
    : [];
  const validLetters = optionsList.map((o) => o.letter.toUpperCase());
  const isMultiple = questionObj.type === "CHECKBOX";

  const raw = Array.isArray(aiAns)
    ? aiAns.join(",")
    : stripMarkdownCodeFence(String(aiAns ?? "")).trim();
  if (!raw || validLetters.length === 0) return [];

  // 1. Trường hợp chuẩn: chuỗi chỉ chứa chữ cái đáp án (VD: "A", "D.", "(B)", "A, C", "A & B")
  if (/^[(\[\s]*[A-J](?:\s*(?:,|;|\/|&|\band\b|\bvà\b|\s)\s*[A-J])*[)\]\s.]*$/i.test(raw)) {
    const tokens = (raw.toUpperCase().match(/\b[A-J]\b/g) || []).filter((l) =>
      validLetters.includes(l),
    );
    const unique = Array.from(new Set(tokens));
    if (unique.length > 0) {
      return isMultiple ? unique : [unique[0]];
    }
  }

  // 2. Trường hợp có tiền tố rõ ràng: "Answer: D", "Option B", "Choice C", "Đáp án: A", hoặc "A. SELECT ..."
  const explicitPrefixMatch = raw.match(
    /^(?:(?:option|answer|choice|đáp\s*án|câu\s*trả\s*lời)\s*[:=\-]?\s*[(\[]?\s*([A-J])(?=[)\].:\s,]|$)|[(\[]?([A-J])[)\].:]\s+)/i,
  );
  if (explicitPrefixMatch) {
    const letter = (
      explicitPrefixMatch[1] ||
      explicitPrefixMatch[2] ||
      ""
    ).toUpperCase();
    if (validLetters.includes(letter)) {
      if (!isMultiple) return [letter];
    }
  }

  // 3. Trường hợp AI trả về trực tiếp nội dung câu lệnh SQL / văn bản của phương án thay vì chữ cái A/B/C/D!
  const normAns = normalizeComparableSqlOrText(raw);
  if (normAns.length >= 2) {
    const exactMatches = optionsList
      .filter((opt) => normalizeComparableSqlOrText(opt.text) === normAns)
      .map((opt) => opt.letter);
    if (exactMatches.length > 0) {
      return isMultiple ? exactMatches : [exactMatches[0]];
    }

    // Khớp bao hàm theo độ dài lớn nhất (VD AI trả về thêm dấu ; hoặc lời giải thích ngắn kèm câu SQL)
    const containmentCandidates = optionsList
      .map((opt) => ({
        letter: opt.letter,
        normOpt: normalizeComparableSqlOrText(opt.text),
      }))
      .filter(
        ({ normOpt }) =>
          normOpt.length >= 6 &&
          (normAns.includes(normOpt) || normOpt.includes(normAns)),
      )
      .toSorted((a, b) => b.normOpt.length - a.normOpt.length);

    if (containmentCandidates.length > 0) {
      return isMultiple
        ? containmentCandidates.map((c) => c.letter)
        : [containmentCandidates[0].letter];
    }
  }

  // 4. Dự phòng: tìm các chữ cái IN HOA đứng độc lập theo ranh giới từ (\b[A-J]\b) nằm trong tập validLetters
  const standaloneUpper = (raw.match(/\b[A-J]\b/g) || []).filter((l) =>
    validLetters.includes(l),
  );
  if (standaloneUpper.length > 0) {
    const uniqueUpper = Array.from(new Set(standaloneUpper));
    return isMultiple ? uniqueUpper : [uniqueUpper[0]];
  }

  const standaloneAnyCase = (raw.toUpperCase().match(/\b[A-J]\b/g) || []).filter(
    (l) => validLetters.includes(l),
  );
  if (standaloneAnyCase.length > 0) {
    const uniqueAny = Array.from(new Set(standaloneAnyCase));
    return isMultiple ? uniqueAny : [uniqueAny[0]];
  }

  return [];
}

async function applyBatchClick(questionObj, aiAns) {
  const optionsList = questionObj.options || [];
  const finalSelectedLetters = resolveSelectedLettersFromAiAnswer(
    questionObj,
    aiAns,
  );

  if (finalSelectedLetters.length === 0) {
    console.warn(
      `[Coursera Solver] Không khớp được chữ cái đáp án cho câu ${questionObj.qNumber}:`,
      aiAns,
    );
    return false;
  }

  // Ưu tiên 1: Thực thi click & đồng bộ React 18 _valueTracker trực tiếp trong MAIN World!
  const markersToCleanup = [];
  if (chrome?.runtime?.sendMessage) {
    const operations = [];
    optionsList.forEach((opt, idx) => {
      const shouldBeChecked = finalSelectedLetters.includes(opt.letter);
      const markerId = `ch_${Date.now()}_${questionObj.qNumber}_${idx}_${Math.random().toString(36).slice(2, 6)}`;
      if (typeof opt.input?.setAttribute === "function") {
        opt.input.setAttribute("data-coursera-choice-inp", markerId);
        markersToCleanup.push([opt.input, "data-coursera-choice-inp"]);
      }
      if (typeof opt.container?.setAttribute === "function") {
        opt.container.setAttribute("data-coursera-choice-box", markerId);
        markersToCleanup.push([opt.container, "data-coursera-choice-box"]);
      }
      operations.push({ markerId, shouldBeChecked });
    });

    try {
      await chrome.runtime.sendMessage({
        action: "SELECT_CHOICE_OPTIONS_MAIN_WORLD",
        operations,
      });
    } catch (_) {
    } finally {
      for (const [node, attr] of markersToCleanup) {
        node.removeAttribute?.(attr);
      }
    }
  }

  // Ưu tiên 2: Bảo đảm trạng thái checked trong Isolated World & tô viền xanh nhận diện phương án đã chọn
  optionsList.forEach((opt) => {
    const shouldBeChecked = finalSelectedLetters.includes(opt.letter);
    toggleChoiceOption(opt, shouldBeChecked);
  });

  return true;
}

function forceMouseClick(element, desiredCheckedState = true) {
  if (!element) return;
  if (typeof element.scrollIntoView === "function") {
    element.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  if (
    (element.type === "checkbox" || element.type === "radio") &&
    typeof element.click === "function"
  ) {
    const before = Boolean(element.checked);
    if (before !== desiredCheckedState) {
      element.click();
    }
    if (Boolean(element.checked) === desiredCheckedState) {
      return;
    }
  }

  if (element.type === "checkbox" || element.type === "radio") {
    element.checked = desiredCheckedState;
  }

  const events = [
    "pointerdown",
    "mousedown",
    "pointerup",
    "mouseup",
    "click",
    "input",
    "change",
  ];
  events.forEach((type) => {
    const ev = new MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      view: window,
    });
    element.dispatchEvent(ev);
  });
}

/**
 * Điền văn bản chuẩn React 18+ (cập nhật cả _valueTracker để React không xóa trắng ô nhập khi re-render!)
 */
function fillTextInput(inputElem, text) {
  if (typeof inputElem.focus === "function") {
    inputElem.focus();
  }

  const previousValue = inputElem.value || "";
  const proto =
    inputElem.tagName === "INPUT"
      ? window.HTMLInputElement?.prototype
      : window.HTMLTextAreaElement?.prototype;
  const nativeSetter = proto
    ? Object.getOwnPropertyDescriptor(proto, "value")?.set
    : null;

  if (nativeSetter) {
    nativeSetter.call(inputElem, text);
  } else {
    inputElem.value = text;
  }

  // Đồng bộ React _valueTracker để React nhận biết giá trị thực sự đã thay đổi
  const tracker = inputElem._valueTracker;
  if (tracker && typeof tracker.setValue === "function") {
    tracker.setValue(previousValue);
  }

  const inputEv = new InputEvent("input", {
    bubbles: true,
    cancelable: true,
    inputType: "insertText",
    data: text,
  });
  inputElem.dispatchEvent(inputEv);
  inputElem.dispatchEvent(new Event("change", { bubbles: true }));
  inputElem.dispatchEvent(new Event("blur", { bubbles: true }));
}

/**
 * Đọc nội dung văn bản thực tế bên trong Rich Text Editor (loại bỏ chữ placeholder "Nhập văn bản tại đây" ẩn)
 */
function readCleanEditorText(editorElem) {
  if (!editorElem) return "";
  if (typeof editorElem.cloneNode === "function") {
    const clone = editorElem.cloneNode(true);
    const placeholders = clone.querySelectorAll?.(
      '[data-slate-placeholder="true"], [contenteditable="false"], [aria-hidden="true"]',
    );
    if (placeholders) {
      placeholders.forEach((p) => p.remove?.());
    }
    return String(clone.innerText ?? clone.textContent ?? "")
      .replace(/[\u200B-\u200D\uFEFF]/g, "")
      .trim();
  }
  return String(editorElem.innerText ?? editorElem.textContent ?? "")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .trim();
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * Điền văn bản tự động vào khung Rich Text Editor (có thanh công cụ B, I, Σ...) của Coursera:
 * Hỗ trợ đồng thời Slate.js (CML), TipTap / ProseMirror, Lexical, CKEditor và Quill!
 */
async function fillRichTextEditor(editorElem, rawText) {
  // Chuẩn hóa thành 1 khối văn bản liền mạch, tuyệt đối KHÔNG gọi insertParagraph hay gán đè innerText
  // để tránh phá vỡ cây React Fiber (lỗi NotFoundError: removeChild khi trang chuyển màn hình sau lúc Gửi!)
  const text = String(rawText || "")
    .replace(/\s*\r?\n+\s*/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
  if (!editorElem || !text) return;

  const ownerDoc = editorElem.ownerDocument || document;
  const ownerWin = ownerDoc.defaultView || window;

  if (typeof editorElem.scrollIntoView === "function") {
    editorElem.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  // 1. Ưu tiên gọi cầu nối MAIN World (chèn text an toàn trong cùng ngữ cảnh React/Slate/ProseMirror của Coursera)
  if (
    typeof editorElem.setAttribute === "function" &&
    chrome?.runtime?.sendMessage
  ) {
    const markerId = `rt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    editorElem.setAttribute("data-coursera-rt-id", markerId);
    try {
      const mainRes = await chrome.runtime.sendMessage({
        action: "FILL_RICH_TEXT_MAIN_WORLD",
        markerId,
        text,
      });
      editorElem.removeAttribute?.("data-coursera-rt-id");
      if (mainRes?.ok && readCleanEditorText(editorElem).length > 0) {
        await new Promise((r) => setTimeout(r, 50));
        editorElem.dispatchEvent?.(new Event("blur", { bubbles: true }));
        return;
      }
    } catch (_) {
      editorElem.removeAttribute?.("data-coursera-rt-id");
    }
  }

  // 2. Tìm node lá an toàn bên trong editor (tránh chạm vào node placeholder contenteditable="false")
  const allLeaves = Array.from(
    editorElem.querySelectorAll?.(
      '[data-slate-string="true"], [data-slate-zero-width], p, span',
    ) || [],
  ).filter(
    (el) =>
      el.getAttribute?.("contenteditable") !== "false" &&
      el.getAttribute?.("data-slate-placeholder") !== "true" &&
      !el.closest?.(
        '[contenteditable="false"], [data-slate-placeholder="true"]',
      ),
  );
  const caretTarget = allLeaves[0] || editorElem;

  ["pointerdown", "mousedown"].forEach((type) => {
    caretTarget.dispatchEvent?.(
      new MouseEvent(type, { bubbles: true, cancelable: true, view: ownerWin }),
    );
  });

  if (typeof editorElem.focus === "function") {
    editorElem.focus();
  }

  const selection = ownerWin.getSelection?.();
  if (selection && typeof ownerDoc.createRange === "function") {
    try {
      const range = ownerDoc.createRange();
      range.selectNodeContents(caretTarget);
      if (readCleanEditorText(editorElem).length === 0) {
        range.collapse(true);
      }
      selection.removeAllRanges();
      selection.addRange(range);
    } catch (_) { }
  }

  ownerDoc.dispatchEvent?.(new Event("selectionchange"));
  ["pointerup", "mouseup", "click"].forEach((type) => {
    caretTarget.dispatchEvent?.(
      new MouseEvent(type, { bubbles: true, cancelable: true, view: ownerWin }),
    );
  });

  await new Promise((r) => setTimeout(r, 80));

  // 3. Dự phòng trong Isolated World: Nếu KHÔNG phải Slate thì mới gọi execCommand("insertText")
  // (Tránh gọi execCommand thô lên Slate làm chữ đè lên placeholder "Nhập văn bản tại đây"!)
  const isSlateDom = editorElem.getAttribute?.("data-slate-editor") === "true";

  if (!isSlateDom) {
    try {
      if (typeof editorElem.focus === "function") editorElem.focus();
      ownerDoc.execCommand?.("insertText", false, text);
      await new Promise((r) => setTimeout(r, 60));
    } catch (_) { }
  }

  // 4. Dự phòng Paste text/plain thuần túy
  if (
    readCleanEditorText(editorElem).length === 0 ||
    editorElem.querySelector?.('[data-slate-placeholder="true"]')
  ) {
    try {
      if (
        typeof DataTransfer === "function" &&
        typeof ClipboardEvent === "function"
      ) {
        const dt = new DataTransfer();
        dt.setData("text/plain", text);
        const pasteEvent = new ClipboardEvent("paste", {
          bubbles: true,
          cancelable: true,
          clipboardData: dt,
        });
        editorElem.dispatchEvent(pasteEvent);
        await new Promise((r) => setTimeout(r, 60));
      }
    } catch (_) { }
  }

  editorElem.dispatchEvent?.(
    new InputEvent("input", {
      bubbles: true,
      cancelable: true,
      inputType: "insertText",
      data: text,
    }),
  );
  editorElem.dispatchEvent?.(new Event("change", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 40));
  editorElem.dispatchEvent?.(new Event("blur", { bubbles: true }));
}

function stripMarkdownCodeFence(rawText) {
  const s = String(rawText || "").trim();
  const fencedMatch = s.match(/^```[a-zA-Z0-9_-]*\r?\n([\s\S]*?)\r?\n?```$/);
  if (fencedMatch) {
    return fencedMatch[1].trim();
  }
  return s.replace(/^```[a-zA-Z0-9_-]*\s*/i, "").replace(/\s*```$/, "").trim();
}

/**
 * Điền truy vấn SQL / mã nguồn trực tiếp vào các khung Code Editor cho phép nhập (Monaco, CodeMirror 5/6, Ace)
 */
async function fillCodeEditor(codeEditorElem, rawCode) {
  const codeText = stripMarkdownCodeFence(rawCode);
  if (!codeEditorElem || !codeText) return;

  if (typeof codeEditorElem.scrollIntoView === "function") {
    codeEditorElem.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  if (
    typeof codeEditorElem.setAttribute === "function" &&
    chrome?.runtime?.sendMessage
  ) {
    const markerId = `ce_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    codeEditorElem.setAttribute("data-coursera-code-id", markerId);
    try {
      const mainRes = await chrome.runtime.sendMessage({
        action: "FILL_CODE_EDITOR_MAIN_WORLD",
        markerId,
        text: codeText,
      });
      codeEditorElem.removeAttribute?.("data-coursera-code-id");
      if (mainRes?.ok) {
        return;
      }
    } catch (_) {
      codeEditorElem.removeAttribute?.("data-coursera-code-id");
    }
  }

  const innerInput =
    codeEditorElem.querySelector?.(
      "textarea.inputarea, textarea.ace_text-input, textarea",
    ) || null;
  if (innerInput && !innerInput.readOnly) {
    fillTextInput(innerInput, codeText);
  }
}

function waitForElement(selectors, timeout = 6000) {
  return new Promise((resolve) => {
    const selectorList = Array.isArray(selectors) ? selectors : [selectors];

    for (const sel of selectorList) {
      const el = document.querySelector(sel);
      if (el) return resolve(el);
    }

    const intervalTime = 80;
    let elapsed = 0;
    const interval = setInterval(() => {
      elapsed += intervalTime;
      for (const sel of selectorList) {
        const el = document.querySelector(sel);
        if (el) {
          clearInterval(interval);
          return resolve(el);
        }
      }
      if (elapsed >= timeout) {
        clearInterval(interval);
        resolve(null);
      }
    }, intervalTime);
  });
}

async function autoAgreeAndSubmit(dialogWaitMs = 1500) {
  const handleDialogAutoConfirm = () => {
    return new Promise((resolve) => {
      let dialogHandled = false;

      const inspectAndHandleDialog = () => {
        if (dialogHandled) return false;

        const dialogEl = document.querySelector('[role="dialog"]');
        if (dialogEl) {
          const dialogText = (dialogEl.innerText || "").toLowerCase();
          // CHỐT CHẶN AN TOÀN: Nếu Coursera bật cảnh báo "Câu trả lời thiếu hoặc không hợp lệ" -> Bấm HỦY để bảo vệ lượt thi và KHÔNG nộp bài rỗng!
          const isIncompleteWarning =
            dialogText.includes("thiếu hoặc không hợp lệ") ||
            dialogText.includes("chưa được hoàn thành") ||
            dialogText.includes("missing or invalid") ||
            dialogText.includes("incomplete");

          if (isIncompleteWarning) {
            dialogHandled = true;
            const cancelBtn = Array.from(
              dialogEl.querySelectorAll("button"),
            ).find((b) =>
              /^(hủy|cancel|quay lại|back)$/i.test((b.innerText || "").trim()),
            );
            if (cancelBtn && typeof cancelBtn.click === "function") {
              cancelBtn.click();
            }
            resolve("INCOMPLETE_ABORTED");
            return true;
          }
        }

        const confirmBtn =
          document.querySelector(
            'button[data-testid="dialog-submit-button"], button[data-e2e="dialog-submit-button"], [role="dialog"] button[type="submit"]',
          ) ||
          (dialogEl &&
            Array.from(dialogEl.querySelectorAll("button")).find((b) =>
              /^(gửi|submit|nộp bài|confirm)$/i.test(
                (b.innerText || "").trim(),
              ),
            ));

        if (confirmBtn) {
          dialogHandled = true;
          confirmBtn.removeAttribute("disabled");
          confirmBtn.setAttribute("aria-disabled", "false");
          if (typeof confirmBtn.click === "function") {
            confirmBtn.click();
          } else {
            forceMouseClick(confirmBtn);
          }
          resolve("SUBMITTED_CONFIRMED");
          return true;
        }

        return false;
      };

      const observer = new MutationObserver(() => {
        if (inspectAndHandleDialog()) {
          observer.disconnect();
        }
      });

      observer.observe(document.body, { childList: true, subtree: true });

      if (inspectAndHandleDialog()) {
        observer.disconnect();
        return;
      }

      setTimeout(() => {
        observer.disconnect();
        if (!dialogHandled) {
          resolve("NO_DIALOG");
        }
      }, dialogWaitMs);
    });
  };

  const agreementCheckbox = await waitForElement(
    [
      "#agreement-checkbox-base",
      '[data-testid="agreement-standalone-checkbox"] input[type="checkbox"]',
      'input[name*="agreement"]',
    ],
    800,
  );

  if (agreementCheckbox && !agreementCheckbox.checked) {
    if (typeof agreementCheckbox.click === "function") {
      agreementCheckbox.click();
    }
    if (!agreementCheckbox.checked) {
      forceMouseClick(agreementCheckbox, true);
    }
  }

  await new Promise((r) => setTimeout(r, 100));

  const mainSubmitBtn = await waitForElement(
    [
      'button[data-testid="submit-button"]',
      'button[aria-label="Gửi"]',
      'button[aria-label="Submit"]',
    ],
    800,
  );

  if (!mainSubmitBtn) {
    return "⚠️ Đã điền đáp án (không thấy nút Gửi).";
  }

  // Chờ Coursera tự mở khóa nút Gửi (tối đa 2 giây) thay vì ép xóa disabled ngay lập tức khi form chưa kịp validate!
  let waitReadyElapsed = 0;
  while (
    waitReadyElapsed < 2000 &&
    (mainSubmitBtn.hasAttribute?.("disabled") ||
      mainSubmitBtn.getAttribute?.("aria-disabled") === "true")
  ) {
    await new Promise((r) => setTimeout(r, 150));
    waitReadyElapsed += 150;
  }

  const dialogPromise = handleDialogAutoConfirm();

  // Chỉ gỡ disabled như phương án dự phòng cuối nếu sau 2 giây nút vẫn khóa
  if (
    mainSubmitBtn.hasAttribute?.("disabled") ||
    mainSubmitBtn.getAttribute?.("aria-disabled") === "true"
  ) {
    mainSubmitBtn.removeAttribute?.("disabled");
    mainSubmitBtn.setAttribute?.("aria-disabled", "false");
  }

  if (typeof mainSubmitBtn.click === "function") {
    mainSubmitBtn.click();
  } else {
    forceMouseClick(mainSubmitBtn);
  }

  const dialogOutcome = await dialogPromise;

  if (dialogOutcome === "INCOMPLETE_ABORTED") {
    return "⚠️ Đã điền đáp án nhưng Coursera báo còn câu chưa hợp lệ (đã tự bấm Hủy để giữ an toàn lượt nộp)!";
  }

  if (dialogOutcome === "SUBMITTED_CONFIRMED") {
    return "🚀 Nộp bài hoàn tất (đã tự động xác nhận nộp)!";
  }

  return "🚀 Đã bấm nút Gửi bài thành công!";
}
