const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta";
const VERTEX_EXPRESS_BASE =
  "https://aiplatform.googleapis.com/v1beta1/publishers/google/models";
const GROQ_API_BASE = "https://api.groq.com/openai/v1";
const OPENROUTER_API_BASE = "https://openrouter.ai/api/v1";

// Ưu tiên model 3.5-flash-lite phản hồi cực nhanh (~1s) và tương thích tốt nhất với khóa AQ./AIza mới
const FALLBACK_GEMINI_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-3.5-flash",
  "gemini-3.8-flash",
  "gemini-3-flash-preview",
  "gemini-flash-latest",
  "gemini-2.5-flash-lite",
  "gemini-2.5-flash",
  "gemini-2.0-flash",
  "gemini-1.5-flash",
];

const FALLBACK_VERTEX_MODELS = [
  "gemini-2.5-flash",
  "gemini-2.5-flash-lite",
  "gemini-2.0-flash",
  "gemini-3-flash-preview",
];

const FALLBACK_GROQ_MODELS = [
  "llama-3.3-70b-versatile",
  "llama-3.1-8b-instant",
  "qwen/qwen3-32b",
];

const FALLBACK_OPENROUTER_MODELS = [
  "google/gemini-2.0-flash-exp:free",
  "meta-llama/llama-3.3-70b-instruct:free",
  "openai/gpt-4o-mini",
];

const EXCLUDED_MODEL_PATTERNS = [
  /-tts/i,
  /-image/i,
  /imagen/i,
  /veo/i,
  /embedding/i,
  /aqa/i,
  /robotics/i,
  /computer-use/i,
  /native-audio/i,
  /-live/i,
  /audio-dialog/i,
  /learnlm/i,
  /bisheng/i,
  /whisper/i,
  /guard/i,
  /tts/i,
  /thinking-exp/i,
  /deep-research/i,
];

const MODEL_CACHE_TTL_MS = 60 * 60 * 1000;
const MIN_AI_REQUEST_GAP_MS = 1300;

let aiGenerationQueue = Promise.resolve();
let lastAiRequestDoneAt = 0;

/**
 * Xếp hàng tuần tự các yêu cầu giải bài khi mở nhiều tab cùng lúc để chống lỗi 429 Too Many Requests!
 */
function enqueueSerialAiGeneration(taskFn) {
  const runNext = async () => {
    const elapsed = Date.now() - lastAiRequestDoneAt;
    if (lastAiRequestDoneAt > 0 && elapsed < MIN_AI_REQUEST_GAP_MS) {
      await new Promise((r) =>
        setTimeout(r, MIN_AI_REQUEST_GAP_MS - elapsed),
      );
    }
    try {
      return await taskFn();
    } catch (err) {
      if (!err?.fatal && /429|Quota|Rate Limit/i.test(err?.message || "")) {
        await new Promise((r) => setTimeout(r, 3500));
        return await taskFn();
      }
      throw err;
    } finally {
      lastAiRequestDoneAt = Date.now();
    }
  };

  const resultPromise = aiGenerationQueue.then(runNext, runNext);
  aiGenerationQueue = resultPromise.catch(() => {});
  return resultPromise;
}

chrome.runtime.onInstalled.addListener(() => {
  console.log("Coursera Solver Service Worker v1.9 Ready");
});

/**
 * Mọi lệnh gọi mạng đều có AbortController timeout cứng để KHÔNG BAO GIỜ bị treo vô hạn!
 */
async function fetchWithTimeout(url, options = {}, timeoutMs = 12000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal,
    });
  } catch (err) {
    if (err && err.name === "AbortError") {
      throw new Error(`Quá thời gian phản hồi (${Math.round(timeoutMs / 1000)}s)`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  (async () => {
    try {
      if (
        request.action === "OPEN_ASSIGNMENT_TABS" &&
        Array.isArray(request.urls)
      ) {
        openTabsSequentially(request.urls);
        sendResponse({ status: `Đã mở ${request.urls.length} bài tập.` });
        return;
      }

      if (request.action === "GEMINI_DISCOVER_MODELS") {
        const sanitizedKey = sanitizeApiKey(
          request.apiKey,
          request.previousKey,
        );
        if (!sanitizedKey) {
          sendResponse({
            ok: false,
            error: "❌ Vui lòng nhập API Key!",
            fatal: true,
          });
          return;
        }

        const startMs = Date.now();
        const verification = await verifyKeyAndPingModel(sanitizedKey);
        const latencyMs = Date.now() - startMs;

        sendResponse({
          ok: true,
          sanitizedKey,
          maskedKey: maskApiKey(sanitizedKey),
          provider: verification.provider,
          models: verification.models,
          fromDiscovery: verification.fromDiscovery,
          recommendedModel: verification.verifiedModel,
          latencyMs,
        });
        return;
      }

      if (request.action === "GEMINI_GENERATE") {
        const sanitizedKey = sanitizeApiKey(request.apiKey);
        const result = await enqueueSerialAiGeneration(() =>
          generateWithAI(
            request.prompt,
            sanitizedKey,
            request.preferredModel,
          ),
        );
        sendResponse({
          ok: true,
          text: result.text,
          modelUsed: result.modelUsed,
          provider: result.provider,
        });
        return;
      }

      if (
        request.action === "GET_COURSERA_USER_MAIN_WORLD" &&
        sender?.tab?.id
      ) {
        const execResults = await chrome.scripting.executeScript({
          target: { tabId: sender.tab.id },
          world: "MAIN",
          func: () => {
            try {
              const directId =
                window.coursera?.user?.id ??
                window.coursera?.userId ??
                window.__COURSERA_USER__?.id ??
                null;
              return { ok: Boolean(directId), userId: directId };
            } catch (_) {
              return { ok: false, userId: null };
            }
          },
        });
        sendResponse(execResults?.[0]?.result || { ok: false, userId: null });
        return;
      }

      if (
        request.action === "FILL_RICH_TEXT_MAIN_WORLD" &&
        sender?.tab?.id &&
        request.markerId
      ) {
        const execResults = await chrome.scripting.executeScript({
          target: { tabId: sender.tab.id },
          world: "MAIN",
          args: [String(request.markerId), String(request.text || "")],
          func: async (markerId, rawTextToInsert) => {
            const el = document.querySelector(
              `[data-coursera-rt-id="${markerId}"]`,
            );
            if (!el) return { ok: false };

            const safeSingleBlockText = String(rawTextToInsert || "")
              .replace(/\s*\r?\n+\s*/g, " ")
              .replace(/\s{2,}/g, " ")
              .trim();

            if (!safeSingleBlockText) return { ok: false };

            const readVisible = (node) => {
              const clone = node.cloneNode(true);
              clone
                .querySelectorAll(
                  '[data-slate-placeholder="true"], [contenteditable="false"], [aria-hidden="true"]',
                )
                .forEach((n) => n.remove());
              return (clone.innerText || clone.textContent || "")
                .replace(/[\u200B-\u200D\uFEFF]/g, "")
                .trim();
            };

            const hasSlatePlaceholder = (node) =>
              node.querySelector('[data-slate-placeholder="true"]') !== null ||
              Boolean(
                node
                  .closest?.('.rc-CMLEditor, [class*="CMLEditor"]')
                  ?.querySelector?.(
                    '[class*="placeholder"], [class*="Placeholder"]',
                  ),
              );

            // =================================================================
            // CÁCH 1 (CHUẨN GỐC 100% CHO MỌI PHIÊN BẢN COURSERA CML SLATE.JS):
            // Hỗ trợ cả Slate v0.50+ (apply/children), Slate v0.47 (moveToRangeOfDocument)
            // và Slate v0.33-0.44 (change) trực tiếp từ cây React Fiber!
            // =================================================================
            const findSlateControllerFromFiber = (domNode) => {
              const classifySlate = (obj) => {
                if (!obj || typeof obj !== "object") return null;
                if (
                  typeof obj.insertText === "function" &&
                  typeof obj.apply === "function" &&
                  Array.isArray(obj.children)
                ) {
                  return { kind: "modern", instance: obj };
                }
                if (
                  typeof obj.insertText === "function" &&
                  typeof obj.moveToRangeOfDocument === "function"
                ) {
                  return { kind: "v47", instance: obj };
                }
                if (
                  typeof obj.change === "function" &&
                  (obj.value?.document || obj.state?.value?.document)
                ) {
                  return { kind: "v33", instance: obj };
                }
                return null;
              };

              const fiberKey = Object.keys(domNode).find(
                (k) =>
                  k.startsWith("__reactFiber$") ||
                  k.startsWith("__reactInternalInstance$"),
              );
              if (!fiberKey) return null;

              let fiber = domNode[fiberKey];
              for (let depth = 0; fiber && depth < 50; depth++) {
                const sn = fiber.stateNode;
                const fromStateNode =
                  classifySlate(sn) ||
                  classifySlate(sn?.editor) ||
                  classifySlate(sn?.controller);
                if (fromStateNode) return fromStateNode;

                const props = fiber.memoizedProps || fiber.pendingProps;
                if (props) {
                  const fromProps =
                    classifySlate(props.editor) ||
                    classifySlate(props.value) ||
                    classifySlate(props.value?.editor) ||
                    (Array.isArray(props.value)
                      ? classifySlate(props.value[0])
                      : null);
                  if (fromProps) return fromProps;
                }

                let hook = fiber.memoizedState;
                for (let h = 0; hook && h < 25; h++) {
                  const ms = hook.memoizedState;
                  const fromHook =
                    classifySlate(ms) ||
                    classifySlate(ms?.current) ||
                    (Array.isArray(ms) ? classifySlate(ms[0]) : null);
                  if (fromHook) return fromHook;
                  hook = hook.next;
                }

                fiber = fiber.return;
              }
              return null;
            };

            const slateFound = findSlateControllerFromFiber(el);
            if (slateFound) {
              try {
                el.focus();
                const { kind, instance } = slateFound;

                if (kind === "modern") {
                  const getFirstLeaf = (nodes, prefix = []) => {
                    if (!Array.isArray(nodes) || nodes.length === 0) {
                      return { path: [0, 0], text: "" };
                    }
                    const first = nodes[0];
                    if (Array.isArray(first.children)) {
                      return getFirstLeaf(first.children, [...prefix, 0]);
                    }
                    return {
                      path: [...prefix, 0],
                      text: String(first.text || ""),
                    };
                  };

                  const getLastLeaf = (nodes, prefix = []) => {
                    if (!Array.isArray(nodes) || nodes.length === 0) {
                      return { path: [0, 0], text: "" };
                    }
                    const lastIdx = nodes.length - 1;
                    const last = nodes[lastIdx];
                    if (Array.isArray(last.children)) {
                      return getLastLeaf(last.children, [...prefix, lastIdx]);
                    }
                    return {
                      path: [...prefix, lastIdx],
                      text: String(last.text || ""),
                    };
                  };

                  const startLeaf = getFirstLeaf(instance.children);
                  const endLeaf = getLastLeaf(instance.children);
                  const fullRange = {
                    anchor: { path: startLeaf.path, offset: 0 },
                    focus: {
                      path: endLeaf.path,
                      offset: endLeaf.text.length,
                    },
                  };

                  instance.apply({
                    type: "set_selection",
                    properties: instance.selection,
                    newProperties: fullRange,
                  });
                  instance.insertText(safeSingleBlockText);
                } else if (kind === "v47") {
                  if (typeof instance.focus === "function") instance.focus();
                  instance.moveToRangeOfDocument();
                  instance.insertText(safeSingleBlockText);
                } else if (kind === "v33") {
                  instance.change((c) => {
                    if (typeof c.focus === "function") c.focus();
                    if (typeof c.moveToRangeOfDocument === "function") {
                      c.moveToRangeOfDocument();
                    }
                    c.insertText(safeSingleBlockText);
                  });
                }

                // Đợi React render lại giao diện Slate (gỡ placeholder & cập nhật form state)
                await new Promise((r) => setTimeout(r, 140));
                el.dispatchEvent(new Event("blur", { bubbles: true }));
                await new Promise((r) => setTimeout(r, 60));

                if (!hasSlatePlaceholder(el) && readVisible(el).length > 0) {
                  return { ok: true, via: "slateFiber" };
                }
              } catch (_) {}
            }

            // =================================================================
            // CÁCH 2: Nếu là TipTap / ProseMirror (chèn ở vị trí 1..size-1 bên trong <paragraph>, KHÔNG chạm pos 0!)
            // =================================================================
            const pmView =
              el.pmViewDesc?.view ||
              el.querySelector?.(".ProseMirror")?.pmViewDesc?.view;
            if (pmView && pmView.state && pmView.dispatch) {
              try {
                const { state } = pmView;
                const from = Math.min(1, state.doc.content.size);
                const to = Math.max(from, state.doc.content.size - 1);
                const tr = state.tr.insertText(safeSingleBlockText, from, to);
                pmView.dispatch(tr);
                await new Promise((r) => setTimeout(r, 80));
                el.dispatchEvent(new Event("blur", { bubbles: true }));
                if (readVisible(el).length > 0) {
                  return { ok: true, via: "prosemirrorSafe" };
                }
              } catch (_) {}
            }

            // =================================================================
            // CÁCH 3: Nếu là CKEditor 5
            // =================================================================
            if (
              el.ckeditorInstance &&
              typeof el.ckeditorInstance.setData === "function"
            ) {
              const escaped = safeSingleBlockText
                .replace(/&/g, "&amp;")
                .replace(/</g, "&lt;")
                .replace(/>/g, "&gt;");
              el.ckeditorInstance.setData(`<p>${escaped}</p>`);
              return { ok: true, via: "ckeditor5" };
            }

            // =================================================================
            // CÁCH 4: Đặt con trỏ vào đúng #text node & chờ 160ms (vượt ngưỡng throttle 100ms của Slate)
            // rồi ưu tiên bắn ClipboardEvent("paste") TRƯỚC để không làm chồng chữ lên placeholder!
            // =================================================================
            const leafElem =
              Array.from(
                el.querySelectorAll(
                  '[data-slate-zero-width], [data-slate-string="true"], p, span',
                ),
              ).find(
                (n) =>
                  n.getAttribute("contenteditable") !== "false" &&
                  n.getAttribute("data-slate-placeholder") !== "true" &&
                  !n.closest(
                    '[contenteditable="false"], [data-slate-placeholder="true"]',
                  ),
              ) || el;

            const textNode =
              Array.from(leafElem.childNodes || []).find(
                (n) => n.nodeType === Node.TEXT_NODE,
              ) || leafElem;

            leafElem.dispatchEvent(
              new MouseEvent("mousedown", { bubbles: true }),
            );
            el.focus();

            const sel = window.getSelection();
            if (sel) {
              const range = document.createRange();
              if (textNode.nodeType === Node.TEXT_NODE) {
                range.setStart(textNode, 0);
                range.setEnd(textNode, 0);
              } else {
                range.selectNodeContents(leafElem);
                range.collapse(true);
              }
              sel.removeAllRanges();
              sel.addRange(range);
            }

            document.dispatchEvent(new Event("selectionchange"));
            leafElem.dispatchEvent(
              new MouseEvent("mouseup", { bubbles: true }),
            );
            leafElem.dispatchEvent(new MouseEvent("click", { bubbles: true }));

            // Bắt buộc chờ >= 150ms vì slate-react throttle onDOMSelectionChange ở mức 100ms!
            await new Promise((r) => setTimeout(r, 160));

            const dt = new DataTransfer();
            dt.setData("text/plain", safeSingleBlockText);
            const pasteEv = new ClipboardEvent("paste", {
              bubbles: true,
              cancelable: true,
              clipboardData: dt,
            });
            el.dispatchEvent(pasteEv);
            await new Promise((r) => setTimeout(r, 100));

            if (!hasSlatePlaceholder(el) && readVisible(el).length > 0) {
              el.dispatchEvent(new Event("blur", { bubbles: true }));
              return { ok: true, via: "mainPastePlain" };
            }

            // Chỉ dùng execCommand cho các khung KHÔNG phải Slate (để không bao giờ đè chữ lên placeholder của Slate!)
            if (el.getAttribute("data-slate-editor") !== "true") {
              el.focus();
              document.execCommand("insertText", false, safeSingleBlockText);
              await new Promise((r) => setTimeout(r, 60));
              el.dispatchEvent(new Event("blur", { bubbles: true }));
              return { ok: readVisible(el).length > 0, via: "mainExecCommand" };
            }

            return { ok: false };
          },
        });

        sendResponse(execResults?.[0]?.result || { ok: false });
        return;
      }

      if (
        request.action === "EXTRACT_CODE_BLOCKS_MAIN_WORLD" &&
        sender?.tab?.id
      ) {
        const execResults = await chrome.scripting.executeScript({
          target: { tabId: sender.tab.id },
          world: "MAIN",
          func: () => {
            let extractedCount = 0;

            const stampCode = (domNode, rawVal, isReadOnly) => {
              if (!domNode || typeof domNode.setAttribute !== "function") return;
              const clean = String(rawVal ?? "")
                .replace(/[\u200B-\u200D\uFEFF]/g, "")
                .replace(/\r\n/g, "\n")
                .trim();
              if (clean) {
                domNode.setAttribute("data-coursera-code-text", clean);
                extractedCount++;
              }
              if (isReadOnly === true) {
                domNode.setAttribute("data-coursera-code-ro", "1");
              }
            };

            // 1. Monaco Editor instances (lấy 100% nội dung gốc kể cả các dòng bị cuộn khuất)
            try {
              const editors = window.monaco?.editor?.getEditors?.() || [];
              const roOptionId = window.monaco?.editor?.EditorOption?.readOnly;
              for (const ed of editors) {
                const dom = ed?.getDomNode?.();
                const val = ed?.getValue?.();
                const isRo =
                  (roOptionId !== undefined &&
                    Boolean(ed?.getOption?.(roOptionId))) ||
                  Boolean(ed?.getRawOptions?.()?.readOnly);
                if (dom) stampCode(dom, val, isRo);
              }
            } catch (_) {}

            // 2. CodeMirror 5
            document.querySelectorAll(".CodeMirror").forEach((cmNode) => {
              try {
                const cm = cmNode.CodeMirror;
                if (cm && typeof cm.getValue === "function") {
                  stampCode(
                    cmNode,
                    cm.getValue(),
                    Boolean(cm.getOption?.("readOnly")),
                  );
                }
              } catch (_) {}
            });

            // 3. CodeMirror 6
            document.querySelectorAll(".cm-editor").forEach((cm6Node) => {
              try {
                const contentEl = cm6Node.querySelector(".cm-content");
                const view =
                  cm6Node.cmView?.view ||
                  contentEl?.cmView?.view ||
                  contentEl?.parentElement?.cmView?.view;
                if (view?.state?.doc) {
                  const isRo =
                    contentEl?.getAttribute("aria-readonly") === "true" ||
                    Boolean(view.state.readOnly);
                  stampCode(cm6Node, view.state.doc.toString(), isRo);
                }
              } catch (_) {}
            });

            // 4. Ace Editor
            document.querySelectorAll(".ace_editor").forEach((aceNode) => {
              try {
                const aceInst =
                  aceNode.env?.editor ||
                  (typeof window.ace?.edit === "function"
                    ? window.ace.edit(aceNode)
                    : null);
                if (aceInst && typeof aceInst.getValue === "function") {
                  stampCode(
                    aceNode,
                    aceInst.getValue(),
                    Boolean(aceInst.getReadOnly?.()),
                  );
                }
              } catch (_) {}
            });

            // 5. React Fiber fallback (đọc thẳng prop value / code / expression của Coursera rc-CodeBlock & CDS CodeBlock)
            const codeContainers = document.querySelectorAll(
              '.rc-CodeBlock, [class*="CodeBlock"], [class*="codeBlock"], [data-testid*="code-block"], [data-testid*="CodeBlock"], .monaco-editor, .CodeMirror, .cm-editor, .ace_editor',
            );
            codeContainers.forEach((node) => {
              if (node.getAttribute("data-coursera-code-text")) return;
              try {
                const keys = Object.keys(node);
                const fiberKey = keys.find(
                  (k) =>
                    k.startsWith("__reactFiber$") ||
                    k.startsWith("__reactInternalInstance$"),
                );
                let fiber = fiberKey ? node[fiberKey] : null;
                for (let depth = 0; fiber && depth < 30; depth++) {
                  const p = fiber.memoizedProps || fiber.pendingProps;
                  if (p && typeof p === "object") {
                    const candidate =
                      (typeof p.value === "string" && p.value) ||
                      (typeof p.defaultValue === "string" && p.defaultValue) ||
                      (typeof p.code === "string" && p.code) ||
                      (typeof p.expression === "string" && p.expression) ||
                      (typeof p.rawCode === "string" && p.rawCode) ||
                      (typeof p.initialValue === "string" && p.initialValue) ||
                      (typeof p.children === "string" && p.children) ||
                      "";
                    const isRo =
                      p.readOnly === true ||
                      p.isReadOnly === true ||
                      p.editable === false;
                    if (candidate.trim()) {
                      stampCode(node, candidate, isRo);
                      break;
                    }
                  }
                  fiber = fiber.return;
                }
              } catch (_) {}
            });

            return { ok: true, extractedCount };
          },
        });

        sendResponse(execResults?.[0]?.result || { ok: false, extractedCount: 0 });
        return;
      }

      if (
        request.action === "SELECT_CHOICE_OPTIONS_MAIN_WORLD" &&
        sender?.tab?.id &&
        Array.isArray(request.operations)
      ) {
        const execResults = await chrome.scripting.executeScript({
          target: { tabId: sender.tab.id },
          world: "MAIN",
          args: [request.operations],
          func: async (operations) => {
            const fireClickSequence = (el) => {
              if (!el) return;
              const rect =
                typeof el.getBoundingClientRect === "function"
                  ? el.getBoundingClientRect()
                  : { left: 0, top: 0, width: 10, height: 10 };
              const clientX = rect.left + Math.max(2, rect.width / 2);
              const clientY = rect.top + Math.max(2, rect.height / 2);
              const evInit = {
                bubbles: true,
                cancelable: true,
                composed: true,
                view: window,
                clientX,
                clientY,
                button: 0,
                buttons: 1,
              };
              try {
                el.dispatchEvent(new PointerEvent("pointerdown", evInit));
              } catch (_) {}
              el.dispatchEvent(new MouseEvent("mousedown", evInit));
              try {
                el.dispatchEvent(
                  new PointerEvent("pointerup", { ...evInit, buttons: 0 }),
                );
              } catch (_) {}
              el.dispatchEvent(
                new MouseEvent("mouseup", { ...evInit, buttons: 0 }),
              );
              if (typeof el.click === "function") {
                el.click();
              } else {
                el.dispatchEvent(
                  new MouseEvent("click", { ...evInit, buttons: 0 }),
                );
              }
            };

            const isSelectedNow = (inp, roleEl) => {
              if (inp) return Boolean(inp.checked);
              if (roleEl) return roleEl.getAttribute("aria-checked") === "true";
              return false;
            };

            const triggerReactChangeHandler = (nodes, inp, desired) => {
              for (const n of nodes) {
                if (!n) continue;
                const propKey = Object.keys(n).find((k) =>
                  k.startsWith("__reactProps$"),
                );
                const props = propKey ? n[propKey] : null;
                if (props) {
                  const fakeTarget = inp || n;
                  const synEv = {
                    type: "change",
                    target: fakeTarget,
                    currentTarget: n,
                    nativeEvent: new Event("change", { bubbles: true }),
                    bubbles: true,
                    cancelable: true,
                    defaultPrevented: false,
                    preventDefault() {
                      this.defaultPrevented = true;
                    },
                    stopPropagation() {},
                    isDefaultPrevented: () => false,
                    isPropagationStopped: () => false,
                    persist() {},
                  };
                  if (typeof props.onChange === "function") {
                    try {
                      props.onChange(synEv);
                      return true;
                    } catch (_) {}
                  }
                  if (desired && typeof props.onClick === "function") {
                    try {
                      props.onClick({ ...synEv, type: "click" });
                      return true;
                    } catch (_) {}
                  }
                }
              }
              return false;
            };

            let applied = 0;
            const nativeCheckedSetter = Object.getOwnPropertyDescriptor(
              window.HTMLInputElement?.prototype || {},
              "checked",
            )?.set;

            for (const op of operations) {
              const inp = document.querySelector(
                `[data-coursera-choice-inp="${op.markerId}"]`,
              );
              const box = document.querySelector(
                `[data-coursera-choice-box="${op.markerId}"]`,
              );
              const roleEl =
                (box?.matches?.('[role="radio"], [role="checkbox"]') && box) ||
                box?.querySelector?.('[role="radio"], [role="checkbox"]') ||
                inp?.closest?.('[role="radio"], [role="checkbox"]') ||
                null;

              const desired = Boolean(op.shouldBeChecked);
              if (isSelectedNow(inp, roleEl) === desired) {
                applied++;
                continue;
              }

              const scrollTarget = inp || roleEl || box;
              scrollTarget?.scrollIntoView?.({
                block: "nearest",
                inline: "nearest",
              });

              const labelEl =
                inp?.closest?.("label") ||
                (inp?.id && window.CSS?.escape
                  ? document.querySelector(
                      `label[for="${window.CSS.escape(inp.id)}"]`,
                    )
                  : null) ||
                box?.querySelector?.("label") ||
                null;

              const radioVisualWrapper =
                inp?.closest?.(
                  '[class*="Radio"], [class*="radio"], [class*="Checkbox"], [class*="checkbox"], [class*="SwitchBase"]',
                ) || null;

              // Bước 1: Click trực tiếp trên thẻ <input> trong MAIN World
              if (inp && typeof inp.click === "function") {
                inp.click();
                await new Promise((r) => setTimeout(r, 35));
              }

              // Bước 2: Nếu React controlled state chưa cập nhật -> click vào vòng tròn visual / thẻ <label>
              if (isSelectedNow(inp, roleEl) !== desired) {
                const clickTarget = radioVisualWrapper || labelEl;
                if (clickTarget && clickTarget !== inp) {
                  fireClickSequence(clickTarget);
                  await new Promise((r) => setTimeout(r, 35));
                }
              }

              // Bước 3: Nếu là custom ARIA [role="radio" | "checkbox"]
              if (isSelectedNow(inp, roleEl) !== desired && roleEl) {
                fireClickSequence(roleEl);
                await new Promise((r) => setTimeout(r, 35));
              }

              // Bước 4: Đồng bộ trực tiếp React 18 _valueTracker + native checked setter + React Props handler
              if (isSelectedNow(inp, roleEl) !== desired && inp) {
                const prev = Boolean(inp.checked);
                if (nativeCheckedSetter) {
                  nativeCheckedSetter.call(inp, desired);
                } else {
                  inp.checked = desired;
                }
                if (
                  inp._valueTracker &&
                  typeof inp._valueTracker.setValue === "function"
                ) {
                  inp._valueTracker.setValue(String(prev));
                }
                inp.dispatchEvent(
                  new MouseEvent("click", {
                    bubbles: true,
                    cancelable: true,
                    view: window,
                  }),
                );
                inp.dispatchEvent(new Event("input", { bubbles: true }));
                inp.dispatchEvent(new Event("change", { bubbles: true }));
                await new Promise((r) => setTimeout(r, 35));

                if (isSelectedNow(inp, roleEl) !== desired) {
                  triggerReactChangeHandler(
                    [inp, radioVisualWrapper, labelEl, roleEl, box],
                    inp,
                    desired,
                  );
                  await new Promise((r) => setTimeout(r, 35));
                }
              }

              if (isSelectedNow(inp, roleEl) === desired) {
                applied++;
              }
            }

            return { ok: true, applied };
          },
        });

        sendResponse(execResults?.[0]?.result || { ok: false, applied: 0 });
        return;
      }

      if (
        request.action === "FILL_CODE_EDITOR_MAIN_WORLD" &&
        sender?.tab?.id &&
        request.markerId
      ) {
        const execResults = await chrome.scripting.executeScript({
          target: { tabId: sender.tab.id },
          world: "MAIN",
          args: [String(request.markerId), String(request.text || "")],
          func: async (markerId, rawCode) => {
            const el = document.querySelector(
              `[data-coursera-code-id="${markerId}"]`,
            );
            if (!el) return { ok: false };

            const codeText = String(rawCode || "").trim();
            if (!codeText) return { ok: false };

            // 1. CodeMirror 5 (.CodeMirror.setValue)
            const cm5Node = el.CodeMirror
              ? el
              : el.querySelector?.(".CodeMirror");
            if (cm5Node?.CodeMirror?.setValue) {
              cm5Node.CodeMirror.focus?.();
              cm5Node.CodeMirror.setValue(codeText);
              cm5Node.CodeMirror.save?.();
              await new Promise((r) => setTimeout(r, 60));
              return { ok: true, via: "codemirror5" };
            }

            // 2. CodeMirror 6 (EditorView dispatch)
            const cm6Content =
              (el.cmView?.view && el) ||
              el.querySelector?.(".cm-content") ||
              el.querySelector?.(".cm-editor");
            const cm6View =
              cm6Content?.cmView?.view ||
              cm6Content?.parentElement?.cmView?.view;
            if (cm6View?.state && typeof cm6View.dispatch === "function") {
              cm6View.focus?.();
              cm6View.dispatch({
                changes: {
                  from: 0,
                  to: cm6View.state.doc.length,
                  insert: codeText,
                },
              });
              await new Promise((r) => setTimeout(r, 60));
              return { ok: true, via: "codemirror6" };
            }

            // 3. Ace Editor
            const aceNode = el.classList?.contains("ace_editor")
              ? el
              : el.querySelector?.(".ace_editor");
            const aceInstance =
              aceNode?.env?.editor ||
              (aceNode && typeof window.ace?.edit === "function"
                ? window.ace.edit(aceNode)
                : null);
            if (aceInstance && typeof aceInstance.setValue === "function") {
              aceInstance.setValue(codeText, 1);
              aceInstance.clearSelection?.();
              await new Promise((r) => setTimeout(r, 60));
              return { ok: true, via: "ace" };
            }

            // 4. Monaco Editor (qua global registry hoặc React Fiber)
            const monacoNode = el.classList?.contains("monaco-editor")
              ? el
              : el.querySelector?.(".monaco-editor") || el;

            const findMonacoController = (domNode) => {
              if (typeof window.monaco?.editor?.getEditors === "function") {
                const matched = window.monaco.editor
                  .getEditors()
                  .find((ed) => {
                    const dom = ed?.getDomNode?.();
                    return (
                      dom &&
                      (dom === domNode ||
                        domNode.contains(dom) ||
                        dom.contains(domNode))
                    );
                  });
                if (matched && typeof matched.setValue === "function") {
                  return matched;
                }
              }

              const fiberKey = Object.keys(domNode).find(
                (k) =>
                  k.startsWith("__reactFiber$") ||
                  k.startsWith("__reactInternalInstance$"),
              );
              let fiber = fiberKey ? domNode[fiberKey] : null;
              for (let depth = 0; fiber && depth < 40; depth++) {
                const sn = fiber.stateNode;
                if (sn && typeof sn.editor?.setValue === "function") {
                  return sn.editor;
                }
                let hook = fiber.memoizedState;
                for (let h = 0; hook && h < 20; h++) {
                  const ms = hook.memoizedState;
                  const cand = ms?.current || ms;
                  if (
                    cand &&
                    typeof cand.setValue === "function" &&
                    typeof cand.getModel === "function"
                  ) {
                    return cand;
                  }
                  hook = hook.next;
                }
                fiber = fiber.return;
              }
              return null;
            };

            const monacoCtrl =
              findMonacoController(monacoNode) || findMonacoController(el);
            if (monacoCtrl) {
              monacoCtrl.focus?.();
              monacoCtrl.setValue(codeText);
              await new Promise((r) => setTimeout(r, 80));
              return { ok: true, via: "monaco" };
            }

            // 5. Fallback qua inputarea / cm-content paste
            const focusTarget =
              el.querySelector?.(
                "textarea.inputarea, textarea.ace_text-input, .cm-content, textarea",
              ) || el;
            focusTarget.focus?.();
            document.execCommand?.("selectAll", false, null);
            const dt = new DataTransfer();
            dt.setData("text/plain", codeText);
            focusTarget.dispatchEvent(
              new ClipboardEvent("paste", {
                bubbles: true,
                cancelable: true,
                clipboardData: dt,
              }),
            );
            await new Promise((r) => setTimeout(r, 80));
            return { ok: true, via: "codePasteFallback" };
          },
        });

        sendResponse(execResults?.[0]?.result || { ok: false });
        return;
      }

      sendResponse({ ok: false, error: "Hành động không được hỗ trợ." });
    } catch (err) {
      sendResponse({
        ok: false,
        error: err.message || "Lỗi không xác định khi gọi AI API.",
        fatal: Boolean(err.fatal),
        code: err.code || "API_ERROR",
      });
    }
  })();

  return true;
});

async function openTabsSequentially(urls) {
  for (let idx = 0; idx < urls.length; idx++) {
    if (idx > 0) {
      await new Promise((resolve) => setTimeout(resolve, 2200));
    }
    await chrome.tabs.create({ url: urls[idx], active: false });
  }
}

function sanitizeApiKey(rawInput, previousKey = "") {
  const cleaned = String(rawInput || "")
    .replace(/[\u200B-\u200D\uFEFF\s"']/g, "")
    .replace(/^Bearer/i, "")
    .replace(/^key=/i, "")
    .trim();

  if (!cleaned) return "";

  const prevClean = String(previousKey || "").trim();

  const aqMatches = cleaned.match(/AQ\.[0-9A-Za-z_-]{35,80}/g);
  if (aqMatches && aqMatches.length >= 1) {
    if (aqMatches.length > 1 && prevClean) {
      const newer = aqMatches.find((k) => k !== prevClean);
      if (newer) return newer;
    }
    return aqMatches[aqMatches.length - 1];
  }

  const geminiMatches = cleaned.match(/AIza[0-9A-Za-z_-]{35}/g);
  if (geminiMatches && geminiMatches.length >= 1) {
    if (geminiMatches.length > 1 && prevClean) {
      const newer = geminiMatches.find((k) => k !== prevClean);
      if (newer) return newer;
    }
    return geminiMatches[geminiMatches.length - 1];
  }

  const groqMatches = cleaned.match(/gsk_[0-9A-Za-z]{40,}/g);
  if (groqMatches && groqMatches.length >= 1) {
    if (groqMatches.length > 1 && prevClean) {
      const newer = groqMatches.find((k) => k !== prevClean);
      if (newer) return newer;
    }
    return groqMatches[groqMatches.length - 1];
  }

  return cleaned;
}

function maskApiKey(apiKey) {
  const k = String(apiKey || "");
  if (k.length <= 10) return `${k.slice(0, 3)}*** (${k.length} ký tự)`;
  return `${k.slice(0, 6)}...${k.slice(-4)} (${k.length} ký tự)`;
}

function detectProvider(apiKey) {
  if (apiKey.startsWith("AQ.")) return "GEMINI_AQ";
  if (apiKey.startsWith("AIza")) return "GEMINI";
  if (apiKey.startsWith("gsk_")) return "GROQ";
  if (apiKey.startsWith("sk-or-")) return "OPENROUTER";
  return "UNKNOWN";
}

function validateKeyFormatOrThrow(apiKey) {
  const provider = detectProvider(apiKey);
  const masked = maskApiKey(apiKey);

  if (provider === "UNKNOWN") {
    const err = new Error(
      `❌ Mã [${masked}] không đúng định dạng! Hỗ trợ: Gemini Key ("AQ...." hoặc "AIza..."), Groq Key ("gsk_..."), OpenRouter ("sk-or-...").`,
    );
    err.fatal = true;
    err.code = "MALFORMED_API_KEY";
    throw err;
  }

  if (provider === "GEMINI" && (apiKey.length < 35 || apiKey.length > 45)) {
    const err = new Error(
      `❌ Gemini Key AIza [${masked}] sai độ dài (chuẩn 39 ký tự). Hãy bấm "Xóa" rồi dán lại!`,
    );
    err.fatal = true;
    err.code = "MALFORMED_API_KEY";
    throw err;
  }

  if (provider === "GEMINI_AQ" && apiKey.length < 30) {
    const err = new Error(
      `❌ Gemini Auth Key AQ. [${masked}] bị cắt thiếu ký tự. Hãy bấm "Copy key" rồi dán lại!`,
    );
    err.fatal = true;
    err.code = "MALFORMED_API_KEY";
    throw err;
  }

  return provider;
}

function getKeyFingerprint(apiKey) {
  let hash = 2166136261;
  for (let i = 0; i < apiKey.length; i++) {
    hash ^= apiKey.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `fp_${apiKey.length}_${(hash >>> 0).toString(16)}`;
}

function normalizeModelId(rawName) {
  return String(rawName || "")
    .trim()
    .replace(/^models\//i, "")
    .replace(/^publishers\/google\/models\//i, "");
}

function isTextGenerationModel(modelObj) {
  if (!modelObj || typeof modelObj.name !== "string") return false;
  const id = normalizeModelId(modelObj.name);
  if (!id.toLowerCase().startsWith("gemini-")) return false;

  const methods = Array.isArray(modelObj.supportedGenerationMethods)
    ? modelObj.supportedGenerationMethods
    : [];
  if (!methods.includes("generateContent")) return false;

  for (const pattern of EXCLUDED_MODEL_PATTERNS) {
    if (pattern.test(id)) return false;
  }
  return true;
}

/**
 * Ưu tiên các dòng Flash Lite / Flash tốc độ cao (tránh các model Pro/Preview suy nghĩ quá lâu gây timeout)
 */
function scoreGeminiModel(modelId) {
  const id = modelId.toLowerCase();
  let score = 30;

  // Đẩy gemini-3.5-flash-lite lên số 1 vì tốc độ phản hồi nhanh nhất và không bị chặn như 2.5 trên key mới
  if (id === "gemini-3.5-flash-lite") score = 100;
  else if (id === "gemini-3.5-flash") score = 98;
  else if (id === "gemini-3.8-flash") score = 96;
  else if (id === "gemini-3-flash" || id === "gemini-3-flash-preview")
    score = 94;
  else if (id === "gemini-flash-latest") score = 92;
  else if (id === "gemini-2.5-flash-lite") score = 88;
  else if (id === "gemini-2.5-flash") score = 85;
  else if (id === "gemini-2.0-flash-lite") score = 82;
  else if (id === "gemini-2.0-flash") score = 80;
  else if (/^gemini-[234](\.\d+)?-flash/.test(id)) score = 78;
  else if (id.startsWith("gemini-1.5-flash")) score = 70;
  else if (/^gemini-[234](\.\d+)?-pro/.test(id)) score = 55;
  else if (id.startsWith("gemini-1.5-pro") || id === "gemini-pro") score = 45;

  if (id.includes("exp")) score -= 3;
  return score;
}

function classifyFatalAuthError(status, errorMsg, errorDetails, apiKey = "") {
  const msg = String(errorMsg || "");
  const masked = apiKey ? ` [Key: ${maskApiKey(apiKey)}]` : "";
  const reasons = Array.isArray(errorDetails)
    ? errorDetails.map((d) => d?.reason || "").filter(Boolean)
    : [];

  if (
    /has been suspended|CONSUMER_SUSPENDED/i.test(msg) ||
    reasons.includes("CONSUMER_SUSPENDED")
  ) {
    const projectMatch = msg.match(/projects\/([0-9a-zA-Z_-]+)/);
    const projectNum = projectMatch ? projectMatch[1] : "cũ";
    const err = new Error(
      `🚫${masked} Key này vẫn thuộc Project số "${projectNum}" đã bị Google khóa (Suspended)! Hãy đăng nhập 1 Gmail KHÁC vào aistudio.google.com/apikey lấy Key mới, HOẶC vào console.groq.com/keys lấy mã "gsk_..." miễn phí dán vào đây!`,
    );
    err.fatal = true;
    err.code = "PROJECT_SUSPENDED";
    return err;
  }

  if (
    /reported as leaked|API_KEY_SERVICE_BLOCKED|API_KEY_HTTP_REFERRER_BLOCKED|API_KEY_IP_ADDRESS_BLOCKED|SERVICE_DISABLED|has not been used in project/i.test(
      msg,
    ) ||
    reasons.some((r) =>
      [
        "API_KEY_SERVICE_BLOCKED",
        "API_KEY_HTTP_REFERRER_BLOCKED",
        "API_KEY_IP_ADDRESS_BLOCKED",
        "SERVICE_DISABLED",
      ].includes(r),
    )
  ) {
    const err = new Error(
      `🚫${masked} Project của Key này chưa bật API hoặc bị chặn (${msg}). Cách nhanh nhất: dùng Gmail khác hoặc lấy mã "gsk_..." miễn phí tại console.groq.com/keys!`,
    );
    err.fatal = true;
    err.code = "KEY_BLOCKED";
    return err;
  }

  if (
    status === 401 ||
    /API_KEY_INVALID|API key not valid|API_KEY_EXPIRED|Pass a valid API key|Invalid API Key|ACCESS_TOKEN_TYPE_UNSUPPORTED/i.test(
      msg,
    ) ||
    reasons.some((r) => r === "API_KEY_INVALID" || r === "API_KEY_EXPIRED")
  ) {
    const err = new Error(
      `❌${masked} API Key bị từ chối xác thực (${msg})!`,
    );
    err.fatal = true;
    err.code = "INVALID_API_KEY";
    return err;
  }

  return null;
}

function isUnsupportedJsonMimeError(status, errorMsg) {
  if (status !== 400) return false;
  return /responseMimeType|response_mime_type|JSON mode is not enabled|application\/json|response_format/i.test(
    errorMsg || "",
  );
}

/**
 * Thử gọi Vertex AI Express Mode cho khóa AQ.* (KHÔNG giới hạn maxOutputTokens thấp tránh nghẽn Thinking!)
 */
async function tryVertexExpressFallback(apiKey, prompt) {
  let lastVertexError = "";

  for (const modelId of FALLBACK_VERTEX_MODELS) {
    try {
      const res = await fetchWithTimeout(
        `${VERTEX_EXPRESS_BASE}/${encodeURIComponent(modelId)}:generateContent`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": apiKey,
          },
          body: JSON.stringify({
            contents: [{ role: "user", parts: [{ text: prompt }] }],
            generationConfig: { temperature: 0.1 },
          }),
        },
        8000,
      );

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        lastVertexError = errJson?.error?.message || `HTTP ${res.status}`;
        // Nếu Project chưa bật Vertex / bị khóa thì dừng ngay ở lần đầu, không lặp 4 lần gây chậm!
        if (
          res.status === 401 ||
          res.status === 403 ||
          /has been suspended|has not been used in project|PERMISSION_DENIED/i.test(
            lastVertexError,
          )
        ) {
          break;
        }
        continue;
      }

      const data = await res.json();
      const text = extractGeminiResponseText(data);
      if (text) {
        return {
          ok: true,
          text,
          modelUsed: modelId,
          provider: "VERTEX_EXPRESS",
          models: [...FALLBACK_VERTEX_MODELS],
        };
      }
    } catch (e) {
      lastVertexError = e.message;
      break;
    }
  }

  return { ok: false, error: lastVertexError };
}

async function discoverModelsForKey(apiKey, forceRefresh = false) {
  const provider = validateKeyFormatOrThrow(apiKey);
  const fingerprint = getKeyFingerprint(apiKey);

  if (!forceRefresh) {
    const cached = await chrome.storage.local.get(["geminiModelCache"]);
    const cacheEntry = cached?.geminiModelCache;
    if (
      cacheEntry &&
      cacheEntry.fingerprint === fingerprint &&
      Array.isArray(cacheEntry.models) &&
      cacheEntry.models.length > 0 &&
      Date.now() - (cacheEntry.cachedAt || 0) < MODEL_CACHE_TTL_MS
    ) {
      return {
        provider: cacheEntry.provider || provider,
        models: cacheEntry.models,
        fromDiscovery: Boolean(cacheEntry.fromDiscovery),
      };
    }
  }

  if (provider === "GROQ" || provider === "OPENROUTER") {
    const baseUrl = provider === "GROQ" ? GROQ_API_BASE : OPENROUTER_API_BASE;
    const fallbackList =
      provider === "GROQ" ? FALLBACK_GROQ_MODELS : FALLBACK_OPENROUTER_MODELS;

    try {
      const res = await fetchWithTimeout(
        `${baseUrl}/models`,
        {
          method: "GET",
          headers: { Authorization: `Bearer ${apiKey}` },
        },
        8000,
      );

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        const errMsg = errData?.error?.message || `HTTP ${res.status}`;
        const fatalErr = classifyFatalAuthError(
          res.status,
          errMsg,
          null,
          apiKey,
        );
        if (fatalErr) throw fatalErr;
        return { provider, models: [...fallbackList], fromDiscovery: false };
      }

      const data = await res.json().catch(() => ({}));
      const rawIds = Array.isArray(data?.data)
        ? data.data
            .map((m) => String(m?.id || "").trim())
            .filter(
              (id) =>
                id &&
                !EXCLUDED_MODEL_PATTERNS.some((pattern) => pattern.test(id)),
            )
        : [];

      const prioritized = [
        ...fallbackList.filter((m) => rawIds.includes(m)),
        ...rawIds.filter((m) => !fallbackList.includes(m)),
      ];
      const finalModels =
        prioritized.length > 0 ? prioritized.slice(0, 20) : [...fallbackList];

      await chrome.storage.local.set({
        geminiModelCache: {
          fingerprint,
          provider,
          models: finalModels,
          fromDiscovery: prioritized.length > 0,
          cachedAt: Date.now(),
        },
      });

      return {
        provider,
        models: finalModels,
        fromDiscovery: prioritized.length > 0,
      };
    } catch (err) {
      if (err.fatal) throw err;
      return { provider, models: [...fallbackList], fromDiscovery: false };
    }
  }

  // NHÁNH GOOGLE GEMINI (AIza... và AQ....)
  let res;
  try {
    res = await fetchWithTimeout(
      `${GEMINI_API_BASE}/models?pageSize=100`,
      {
        method: "GET",
        headers: {
          "x-goog-api-key": apiKey,
        },
      },
      8000,
    );
  } catch (netErr) {
    if (provider === "GEMINI_AQ") {
      const vertexProbe = await tryVertexExpressFallback(
        apiKey,
        'Reply only: [{"cau":1,"dap_an":"A"}]',
      );
      if (vertexProbe.ok) {
        return {
          provider: "VERTEX_EXPRESS",
          models: vertexProbe.models,
          fromDiscovery: true,
          verifiedModel: vertexProbe.modelUsed,
        };
      }
    }
    return {
      provider,
      models: [...FALLBACK_GEMINI_MODELS],
      fromDiscovery: false,
    };
  }

  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    const errMsg = errData?.error?.message || `HTTP ${res.status}`;
    const errDetails = errData?.error?.details;

    // Nếu là khóa AQ.* thuộc Vertex AI Express Mode -> Thử ngay aiplatform (chỉ mất < 2 giây)
    if (provider === "GEMINI_AQ") {
      const vertexProbe = await tryVertexExpressFallback(
        apiKey,
        'Reply only: [{"cau":1,"dap_an":"A"}]',
      );
      if (vertexProbe.ok) {
        await chrome.storage.local.set({
          geminiModelCache: {
            fingerprint,
            provider: "VERTEX_EXPRESS",
            models: vertexProbe.models,
            fromDiscovery: true,
            cachedAt: Date.now(),
          },
          geminiWorkingModelCache: {
            fingerprint,
            provider: "VERTEX_EXPRESS",
            model: vertexProbe.modelUsed,
            updatedAt: Date.now(),
          },
        });
        return {
          provider: "VERTEX_EXPRESS",
          models: vertexProbe.models,
          fromDiscovery: true,
          verifiedModel: vertexProbe.modelUsed,
        };
      }
    }

    const fatalAuthErr = classifyFatalAuthError(
      res.status,
      errMsg,
      errDetails,
      apiKey,
    );
    if (fatalAuthErr) {
      throw fatalAuthErr;
    }

    return {
      provider,
      models: [...FALLBACK_GEMINI_MODELS],
      fromDiscovery: false,
    };
  }

  const data = await res.json().catch(() => ({}));
  const rawModels = Array.isArray(data?.models) ? data.models : [];

  const supportedIds = Array.from(
    new Set(
      rawModels
        .filter(isTextGenerationModel)
        .map((m) => normalizeModelId(m.name)),
    ),
  ).sort((a, b) => scoreGeminiModel(b) - scoreGeminiModel(a));

  const finalModels =
    supportedIds.length > 0 ? supportedIds : [...FALLBACK_GEMINI_MODELS];

  await chrome.storage.local.set({
    geminiModelCache: {
      fingerprint,
      provider,
      models: finalModels,
      fromDiscovery: supportedIds.length > 0,
      cachedAt: Date.now(),
    },
  });

  return {
    provider,
    models: finalModels,
    fromDiscovery: supportedIds.length > 0,
  };
}

/**
 * Kiểm tra nhanh Key bằng Ping thật (KHÔNG đặt maxOutputTokens thấp tránh kẹt Thinking model,
 * và chỉ thử tối đa 4 model nhanh nhất để kết quả trả về trong 1-3 giây!)
 */
async function verifyKeyAndPingModel(apiKey) {
  const discovery = await discoverModelsForKey(apiKey, true);

  if (discovery.verifiedModel) {
    return {
      provider: discovery.provider,
      models: discovery.models,
      fromDiscovery: discovery.fromDiscovery,
      verifiedModel: discovery.verifiedModel,
    };
  }

  const pingPrompt = 'Reply only JSON: [{"cau":1,"dap_an":"A"}]';
  const fastPingDiscovery = {
    ...discovery,
    models: discovery.models.slice(0, 4),
  };

  const pingResult = await generateWithAI(pingPrompt, apiKey, "auto", {
    preDiscovered: fastPingDiscovery,
    requestTimeoutMs: 8000,
    isPing: true,
  });

  return {
    provider: pingResult.provider || discovery.provider,
    models: discovery.models,
    fromDiscovery: discovery.fromDiscovery,
    verifiedModel: pingResult.modelUsed,
  };
}

function extractGeminiResponseText(data) {
  const parts = data?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts) || parts.length === 0) {
    return "";
  }

  const answerParts = parts.filter(
    (part) => !part?.thought && typeof part?.text === "string",
  );

  if (answerParts.length > 0) {
    return answerParts
      .map((part) => part.text)
      .join("\n")
      .trim();
  }

  return parts
    .filter((part) => typeof part?.text === "string")
    .map((part) => part.text)
    .join("\n")
    .trim();
}

async function requestGeminiGenerate(
  modelId,
  prompt,
  apiKey,
  useJsonMime,
  useVertexExpress = false,
  timeoutMs = 25000,
) {
  const generationConfig = {
    temperature: 0.1,
  };
  if (useJsonMime) {
    generationConfig.responseMimeType = "application/json";
  }
  // Tắt hoặc giảm tối đa suy nghĩ ngầm (thinkingBudget: 0) trên dòng Flash 2.5+ để tốc độ phản hồi nhanh gấp 3-4 lần!
  if (/gemini-2\.5-flash/i.test(modelId)) {
    generationConfig.thinkingConfig = { thinkingBudget: 0 };
  }

  const endpoint = useVertexExpress
    ? `${VERTEX_EXPRESS_BASE}/${encodeURIComponent(modelId)}:generateContent`
    : `${GEMINI_API_BASE}/models/${encodeURIComponent(modelId)}:generateContent`;

  const contents = useVertexExpress
    ? [{ role: "user", parts: [{ text: prompt }] }]
    : [{ parts: [{ text: prompt }] }];

  return fetchWithTimeout(
    endpoint,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        contents,
        generationConfig,
      }),
    },
    timeoutMs,
  );
}

async function requestOpenAICompatGenerate(
  provider,
  modelId,
  prompt,
  apiKey,
  timeoutMs = 25000,
) {
  const baseUrl = provider === "GROQ" ? GROQ_API_BASE : OPENROUTER_API_BASE;
  const payload = {
    model: modelId,
    messages: [{ role: "user", content: prompt }],
    temperature: 0.1,
  };

  return fetchWithTimeout(
    `${baseUrl}/chat/completions`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(payload),
    },
    timeoutMs,
  );
}

async function generateWithAI(
  prompt,
  rawApiKey,
  explicitPreferredModel = "auto",
  options = {},
) {
  const apiKey = sanitizeApiKey(rawApiKey);
  if (!apiKey) {
    const noKeyErr = new Error(
      "❌ Chưa thiết lập API Key! Vui lòng nhập key trong popup extension.",
    );
    noKeyErr.fatal = true;
    noKeyErr.code = "MISSING_API_KEY";
    throw noKeyErr;
  }

  validateKeyFormatOrThrow(apiKey);
  const fingerprint = getKeyFingerprint(apiKey);
  const storageData = await chrome.storage.local.get([
    "geminiModel",
    "geminiWorkingModelCache",
  ]);

  let discovery =
    options.preDiscovered || (await discoverModelsForKey(apiKey, false));
  let activeProvider = discovery.provider;
  const candidateModels = [...discovery.models];

  const storedModel = normalizeModelId(
    explicitPreferredModel || storageData.geminiModel || "auto",
  );
  const workingCache = storageData.geminiWorkingModelCache;

  const modelQueue = [];

  if (storedModel && storedModel.toLowerCase() !== "auto") {
    if (discovery.fromDiscovery && !candidateModels.includes(storedModel)) {
      await chrome.storage.local.set({ geminiModel: "auto" });
    } else {
      modelQueue.push(storedModel);
    }
  }

  if (
    workingCache &&
    workingCache.fingerprint === fingerprint &&
    workingCache.model &&
    (!discovery.fromDiscovery ||
      candidateModels.includes(workingCache.model)) &&
    !modelQueue.includes(workingCache.model)
  ) {
    modelQueue.push(workingCache.model);
  }

  for (const m of candidateModels) {
    if (!modelQueue.includes(m)) {
      modelQueue.push(m);
    }
  }

  // Giới hạn tối đa 6 model mỗi lượt để không bao giờ chờ lâu quá mức
  const boundedQueue = modelQueue.slice(0, options.isPing ? 4 : 6);

  const attemptErrors = [];
  const timeoutMs = options.requestTimeoutMs || 25000;
  let isGeminiFamily =
    activeProvider === "GEMINI" ||
    activeProvider === "GEMINI_AQ" ||
    activeProvider === "VERTEX_EXPRESS";
  let isVertexMode = activeProvider === "VERTEX_EXPRESS";

  for (let i = 0; i < boundedQueue.length; i++) {
    const currentModel = boundedQueue[i];

    try {
      let res;
      if (isGeminiFamily) {
        res = await requestGeminiGenerate(
          currentModel,
          prompt,
          apiKey,
          !isVertexMode,
          isVertexMode,
          timeoutMs,
        );
      } else {
        res = await requestOpenAICompatGenerate(
          activeProvider,
          currentModel,
          prompt,
          apiKey,
          timeoutMs,
        );
      }

      if (!res.ok) {
        let errData = await res.json().catch(() => ({}));
        let errMsg = errData?.error?.message || `Lỗi HTTP ${res.status}`;
        const errDetails = errData?.error?.details;

        // Chỉ fallback sang Vertex Express khi gặp lỗi xác thực 401/403 (KHÔNG gọi khi 404 model cũ để tránh tốn 2-3s oan!)
        if (
          activeProvider === "GEMINI_AQ" &&
          !isVertexMode &&
          (res.status === 401 || res.status === 403)
        ) {
          const vertexTry = await tryVertexExpressFallback(apiKey, prompt);
          if (vertexTry.ok) {
            await chrome.storage.local.set({
              geminiWorkingModelCache: {
                fingerprint,
                provider: "VERTEX_EXPRESS",
                model: vertexTry.modelUsed,
                updatedAt: Date.now(),
              },
            });
            return {
              text: vertexTry.text,
              modelUsed: vertexTry.modelUsed,
              provider: "VERTEX_EXPRESS",
            };
          }
        }

        const fatalAuthErr = classifyFatalAuthError(
          res.status,
          errMsg,
          errDetails,
          apiKey,
        );
        if (fatalAuthErr) {
          throw fatalAuthErr;
        }

        if (isGeminiFamily && isUnsupportedJsonMimeError(res.status, errMsg)) {
          res = await requestGeminiGenerate(
            currentModel,
            prompt,
            apiKey,
            false,
            isVertexMode,
            timeoutMs,
          );
          if (!res.ok) {
            errData = await res.json().catch(() => ({}));
            errMsg = errData?.error?.message || `Lỗi HTTP ${res.status}`;
          }
        }

        if (!res.ok) {
          attemptErrors.push({
            model: currentModel,
            status: res.status,
            message: errMsg,
          });
          continue;
        }
      }

      const data = await res.json();
      const textResponse = isGeminiFamily
        ? extractGeminiResponseText(data)
        : String(data?.choices?.[0]?.message?.content || "")
            .replace(/<think>[\s\S]*?<\/think>/gi, "")
            .trim();

      if (textResponse) {
        await chrome.storage.local.set({
          geminiWorkingModelCache: {
            fingerprint,
            provider: activeProvider,
            model: currentModel,
            updatedAt: Date.now(),
          },
        });
        return {
          text: textResponse,
          modelUsed: currentModel,
          provider: activeProvider,
        };
      }

      const blockReason =
        data?.promptFeedback?.blockReason ||
        data?.candidates?.[0]?.finishReason ||
        "Phản hồi rỗng";
      attemptErrors.push({
        model: currentModel,
        status: 200,
        message: `Không có nội dung văn bản (${blockReason})`,
      });
    } catch (err) {
      if (err.fatal) {
        throw err;
      }
      attemptErrors.push({
        model: currentModel,
        status: 0,
        message: err.message,
      });
    }
  }

  const allRateLimited =
    attemptErrors.length > 0 && attemptErrors.every((e) => e.status === 429);

  if (allRateLimited) {
    throw new Error(
      `⏳ [Key: ${maskApiKey(apiKey)}] Tất cả model đều đang chạm giới hạn Quota/Rate Limit (429). Hãy đợi 1 phút hoặc dán Groq Key miễn phí (gsk_...) từ console.groq.com/keys!`,
    );
  }

  const allNetworkFailed =
    attemptErrors.length > 0 && attemptErrors.every((e) => e.status === 0);

  if (allNetworkFailed) {
    throw new Error(
      `🌐 Lỗi kết nối / quá thời gian chờ tới API (${attemptErrors[0].message}). Kiểm tra mạng hoặc thử lại!`,
    );
  }

  const triedSummary = attemptErrors
    .slice(0, 3)
    .map((e) => `${e.model}: ${e.message}`)
    .join(" | ");

  throw new Error(
    `[Key: ${maskApiKey(apiKey)}] Không tìm thấy model phản hồi thành công (${triedSummary})`,
  );
}
