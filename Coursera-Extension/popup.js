document.addEventListener("DOMContentLoaded", async () => {
  const settingsForm = document.getElementById("settingsForm");
  const apiKeyInput = document.getElementById("apiKey");
  const toggleKeyBtn = document.getElementById("toggleKeyBtn");
  const clearKeyBtn = document.getElementById("clearKeyBtn");
  const keyPreview = document.getElementById("keyPreview");
  const modelSelect = document.getElementById("modelSelect");
  const saveKeyBtn = document.getElementById("saveKeyBtn");
  const solveBtn = document.getElementById("solveBtn");
  const batchModuleBtn = document.getElementById("batchModuleBtn");
  const batchPracticeBtn = document.getElementById("batchPracticeBtn");
  const completeLectureBtn = document.getElementById("completeLectureBtn");
  const completeReadingBtn = document.getElementById("completeReadingBtn");
  const status = document.getElementById("status");

  let lastSavedKey = "";

  function setStatus(message, tone = "neutral") {
    status.innerText = message;
    if (tone === "neutral") {
      status.removeAttribute("data-tone");
    } else {
      status.setAttribute("data-tone", tone);
    }
  }

  function cleanKeyInput(raw, prevKey = "") {
    const stripped = String(raw || "")
      .replace(/[\u200B-\u200D\uFEFF\s"']/g, "")
      .replace(/^Bearer/i, "")
      .replace(/^key=/i, "")
      .trim();

    const aqMatches = stripped.match(/AQ\.[0-9A-Za-z_-]{35,80}/g);
    if (aqMatches && aqMatches.length >= 1) {
      if (aqMatches.length > 1 && prevKey) {
        const newer = aqMatches.find((k) => k !== prevKey);
        if (newer) return newer;
      }
      return aqMatches[aqMatches.length - 1];
    }

    const geminiMatches = stripped.match(/AIza[0-9A-Za-z_-]{35}/g);
    if (geminiMatches && geminiMatches.length >= 1) {
      if (geminiMatches.length > 1 && prevKey) {
        const newer = geminiMatches.find((k) => k !== prevKey);
        if (newer) return newer;
      }
      return geminiMatches[geminiMatches.length - 1];
    }

    const groqMatches = stripped.match(/gsk_[0-9A-Za-z]{40,}/g);
    if (groqMatches && groqMatches.length >= 1) {
      if (groqMatches.length > 1 && prevKey) {
        const newer = groqMatches.find((k) => k !== prevKey);
        if (newer) return newer;
      }
      return groqMatches[groqMatches.length - 1];
    }

    return stripped;
  }

  function updateKeyPreview(val) {
    const k = String(val || "").trim();
    if (!k) {
      keyPreview.textContent = "Trạng thái: Đang trống — hãy dán API Key";
      keyPreview.removeAttribute("data-state");
      return;
    }

    const masked =
      k.length > 10
        ? `${k.slice(0, 6)}...${k.slice(-4)}`
        : `${k.slice(0, 3)}***`;

    if (k.startsWith("AQ.") && k.length >= 40) {
      keyPreview.textContent = `✓ ${masked} • ${k.length} ký tự (Gemini AQ.)`;
      keyPreview.setAttribute("data-state", "valid");
    } else if (k.startsWith("AIza") && k.length === 39) {
      keyPreview.textContent = `✓ ${masked} • ${k.length} ký tự (Gemini AIza)`;
      keyPreview.setAttribute("data-state", "valid");
    } else if (k.startsWith("gsk_") && k.length >= 44) {
      keyPreview.textContent = `✓ ${masked} • ${k.length} ký tự (Groq Cloud)`;
      keyPreview.setAttribute("data-state", "valid");
    } else if (k.startsWith("sk-or-")) {
      keyPreview.textContent = `✓ ${masked} • ${k.length} ký tự (OpenRouter)`;
      keyPreview.setAttribute("data-state", "valid");
    } else {
      keyPreview.textContent = `⚠ ${masked} (${k.length} ký tự — kiểm tra lại độ dài)`;
      keyPreview.setAttribute("data-state", "warn");
    }
  }

  function renderModelOptions(models, selectedValue = "auto") {
    modelSelect.innerHTML = "";

    const autoOpt = document.createElement("option");
    autoOpt.value = "auto";
    autoOpt.textContent = "⚡ Tự động chọn model nhanh & ổn định nhất";
    modelSelect.appendChild(autoOpt);

    if (Array.isArray(models)) {
      models.forEach((m) => {
        const opt = document.createElement("option");
        opt.value = m;
        opt.textContent = m;
        modelSelect.appendChild(opt);
      });
    }

    const validValues = ["auto", ...(Array.isArray(models) ? models : [])];
    modelSelect.value = validValues.includes(selectedValue)
      ? selectedValue
      : "auto";
  }

  const saved = await chrome.storage.local.get([
    "geminiApiKey",
    "geminiModel",
    "geminiModelCache",
  ]);

  if (saved.geminiApiKey) {
    lastSavedKey = saved.geminiApiKey;
    apiKeyInput.value = saved.geminiApiKey;
  }

  updateKeyPreview(apiKeyInput.value);
  const cachedModels = saved.geminiModelCache?.models || [];
  renderModelOptions(cachedModels, saved.geminiModel || "auto");

  apiKeyInput.addEventListener("focus", () => {
    apiKeyInput.select();
  });

  apiKeyInput.addEventListener("paste", (e) => {
    const pastedText = (e.clipboardData || window.clipboardData)?.getData(
      "text",
    );
    if (pastedText) {
      e.preventDefault();
      const cleaned = cleanKeyInput(pastedText, lastSavedKey);
      apiKeyInput.value = cleaned;
      apiKeyInput.removeAttribute("aria-invalid");
      updateKeyPreview(cleaned);
    }
  });

  apiKeyInput.addEventListener("input", () => {
    const cleaned = cleanKeyInput(apiKeyInput.value, lastSavedKey);
    if (cleaned !== apiKeyInput.value) {
      apiKeyInput.value = cleaned;
    }
    apiKeyInput.removeAttribute("aria-invalid");
    updateKeyPreview(apiKeyInput.value);
  });

  toggleKeyBtn.addEventListener("click", () => {
    const isVisible = apiKeyInput.type === "text";
    apiKeyInput.type = isVisible ? "password" : "text";
    toggleKeyBtn.setAttribute("aria-pressed", String(!isVisible));
    toggleKeyBtn.textContent = isVisible ? "Hiện" : "Ẩn";
  });

  clearKeyBtn.addEventListener("click", async () => {
    apiKeyInput.value = "";
    lastSavedKey = "";
    apiKeyInput.removeAttribute("aria-invalid");
    await chrome.storage.local.remove([
      "geminiApiKey",
      "geminiModelCache",
      "geminiWorkingModelCache",
    ]);
    renderModelOptions([], "auto");
    updateKeyPreview("");
    setStatus("🧹 Đã xóa sạch Key cũ! Hãy dán API Key mới vào ô trên.", "neutral");
    apiKeyInput.focus();
  });

  modelSelect.addEventListener("change", async () => {
    await chrome.storage.local.set({ geminiModel: modelSelect.value });
  });

  function sendRuntimeMessageWithTimeout(payload, timeoutMs = 20000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(
          new Error(
            "Quá 20 giây không nhận được phản hồi từ Service Worker! Hãy vào trang Extensions bấm Reload (🔄) lại tiện ích.",
          ),
        );
      }, timeoutMs);

      try {
        chrome.runtime.sendMessage(payload, (response) => {
          clearTimeout(timer);
          if (chrome.runtime.lastError) {
            reject(
              new Error(
                `Service Worker chưa cập nhật (${chrome.runtime.lastError.message}). Hãy vào trang Extensions bấm nút Reload (🔄) tiện ích!`,
              ),
            );
            return;
          }
          resolve(response);
        });
      } catch (err) {
        clearTimeout(timer);
        reject(err);
      }
    });
  }

  async function verifyAndSaveCurrentKey() {
    const cleanedKey = cleanKeyInput(apiKeyInput.value, lastSavedKey);
    apiKeyInput.value = cleanedKey;
    updateKeyPreview(cleanedKey);

    if (!cleanedKey) {
      apiKeyInput.setAttribute("aria-invalid", "true");
      apiKeyInput.focus();
      setStatus("⚠️ Hãy dán API Key vào ô trước khi lưu!", "error");
      return false;
    }

    saveKeyBtn.disabled = true;
    setStatus(
      `🔍 Đang kiểm tra nhanh với Key ${cleanedKey.slice(0, 6)}...${cleanedKey.slice(-4)}...`,
      "loading",
    );

    try {
      const checkRes = await sendRuntimeMessageWithTimeout(
        {
          action: "GEMINI_DISCOVER_MODELS",
          apiKey: cleanedKey,
          previousKey: lastSavedKey,
        },
        20000,
      );

      if (!checkRes || !checkRes.ok) {
        apiKeyInput.setAttribute("aria-invalid", "true");
        await chrome.storage.local.remove([
          "geminiApiKey",
          "geminiModelCache",
          "geminiWorkingModelCache",
        ]);
        lastSavedKey = "";
        renderModelOptions([], "auto");
        setStatus(
          checkRes?.error || "❌ Không kiểm tra được API Key!",
          "error",
        );
        return false;
      }

      const currentChoice = modelSelect.value || "auto";
      const validChoice =
        currentChoice !== "auto" && checkRes.models.includes(currentChoice)
          ? currentChoice
          : "auto";

      await chrome.storage.local.set({
        geminiApiKey: checkRes.sanitizedKey,
        geminiModel: validChoice,
      });

      lastSavedKey = checkRes.sanitizedKey;
      renderModelOptions(checkRes.models, validChoice);
      setStatus(
        `✅ Kết nối thành công! Model tối ưu: ${checkRes.recommendedModel} (${checkRes.latencyMs}ms)`,
        "success",
      );
      return true;
    } catch (err) {
      setStatus(`❌ Lỗi: ${err.message}`, "error");
      return false;
    } finally {
      saveKeyBtn.disabled = false;
    }
  }

  settingsForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    await verifyAndSaveCurrentKey();
  });

  solveBtn.addEventListener("click", async () => {
    const typedKey = cleanKeyInput(apiKeyInput.value, lastSavedKey);
    if (!typedKey) {
      apiKeyInput.focus();
      setStatus("❌ Vui lòng dán API Key trước khi giải bài!", "error");
      return;
    }

    if (typedKey !== lastSavedKey) {
      const ok = await verifyAndSaveCurrentKey();
      if (!ok) return;
    }

    const [tab] = await chrome.tabs.query({
      active: true,
      currentWindow: true,
    });

    if (!tab?.id) {
      setStatus("❌ Không tìm thấy tab hiện tại!", "error");
      return;
    }

    setStatus("🚀 Đang quét câu hỏi & gửi AI giải bài...", "loading");

    const handleSolveResponse = (res) => {
      const msg = res?.status || "✅ Hoàn tất!";
      setStatus(msg, msg.startsWith("✅") ? "success" : "error");
    };

    chrome.tabs.sendMessage(tab.id, { action: "FORCE_SOLVE" }, async (res) => {
      if (chrome.runtime.lastError) {
        try {
          await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            files: ["content.js"],
          });
          chrome.tabs.sendMessage(
            tab.id,
            { action: "FORCE_SOLVE" },
            (retryRes) => {
              if (chrome.runtime.lastError) {
                setStatus(
                  "❌ Hãy F5 (tải lại) trang Coursera rồi bấm lại!",
                  "error",
                );
              } else {
                handleSolveResponse(retryRes);
              }
            },
          );
        } catch (_) {
          setStatus(
            "❌ Hãy F5 (tải lại) trang Coursera rồi bấm lại!",
            "error",
          );
        }
      } else {
        handleSolveResponse(res);
      }
    });
  });

  async function runBatchScanAction(actionName, loadingText) {
    const typedKey = cleanKeyInput(apiKeyInput.value, lastSavedKey);
    if (typedKey && typedKey !== lastSavedKey) {
      const ok = await verifyAndSaveCurrentKey();
      if (!ok) return;
    }

    const [tab] = await chrome.tabs.query({
      active: true,
      currentWindow: true,
    });

    if (!tab?.id) {
      setStatus("❌ Không tìm thấy tab hiện tại!", "error");
      return;
    }

    setStatus(loadingText, "loading");

    const updateBatchMsg = (r) => {
      const msg = r?.status || "✅ Đã tìm thấy!";
      setStatus(
        msg,
        msg.startsWith("🚀") || msg.startsWith("🎉") || msg.startsWith("✅")
          ? "success"
          : "neutral",
      );
    };

    chrome.tabs.sendMessage(tab.id, { action: actionName }, async (res) => {
      if (chrome.runtime.lastError || !res) {
        try {
          await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            files: ["content.js"],
          });
          chrome.tabs.sendMessage(
            tab.id,
            { action: actionName },
            (retryRes) => {
              if (chrome.runtime.lastError) {
                setStatus(
                  "❌ Hãy F5 (tải lại) trang Coursera rồi bấm lại!",
                  "error",
                );
              } else {
                updateBatchMsg(retryRes);
              }
            },
          );
        } catch (_) {
          setStatus(
            "❌ Hãy F5 (tải lại) trang Coursera rồi bấm lại!",
            "error",
          );
        }
      } else {
        updateBatchMsg(res);
      }
    });
  }

  batchModuleBtn.addEventListener("click", async () => {
    await runBatchScanAction(
      "SCAN_AND_OPEN_MODULE_ASSIGNMENTS",
      "🔍 Đang quét các bài Module Challenge...",
    );
  });

  if (batchPracticeBtn) {
    batchPracticeBtn.addEventListener("click", async () => {
      await runBatchScanAction(
        "SCAN_AND_OPEN_PRACTICE_ASSIGNMENTS",
        "🔍 Đang tìm Bài tập Thực hành & Bài được chấm điểm...",
      );
    });
  }

  function setQuickButtonsDisabled(disabled) {
    if (completeLectureBtn) completeLectureBtn.disabled = disabled;
    if (completeReadingBtn) completeReadingBtn.disabled = disabled;
  }

  async function runQuickCompleteAction(actionName, loadingText) {
    const [tab] = await chrome.tabs.query({
      active: true,
      currentWindow: true,
    });

    if (!tab?.id) {
      setStatus("❌ Không tìm thấy tab hiện tại!", "error");
      return;
    }

    if (tab.url && !tab.url.includes("coursera.org")) {
      setStatus(
        "⚠️ Hãy mở trang khóa học Coursera trước khi dùng tính năng này!",
        "error",
      );
      return;
    }

    setQuickButtonsDisabled(true);
    setStatus(loadingText, "loading");

    const applyQuickStatus = (res) => {
      setQuickButtonsDisabled(false);
      const msg = res?.status || "✅ Đã xử lý hoàn tất!";
      if (msg.startsWith("✅") || msg.startsWith("🎉") || msg.startsWith("🚀")) {
        setStatus(msg, "success");
      } else if (msg.startsWith("❌") || msg.startsWith("⚠️")) {
        setStatus(msg, "error");
      } else {
        setStatus(msg, "neutral");
      }
    };

    chrome.tabs.sendMessage(tab.id, { action: actionName }, async (res) => {
      if (chrome.runtime.lastError || !res) {
        try {
          await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            files: ["content.js"],
          });
          chrome.tabs.sendMessage(
            tab.id,
            { action: actionName },
            (retryRes) => {
              if (chrome.runtime.lastError || !retryRes) {
                setQuickButtonsDisabled(false);
                setStatus(
                  "❌ Hãy F5 (tải lại) trang Coursera rồi bấm lại!",
                  "error",
                );
              } else {
                applyQuickStatus(retryRes);
              }
            },
          );
        } catch (_) {
          setQuickButtonsDisabled(false);
          setStatus(
            "❌ Hãy F5 (tải lại) trang Coursera rồi bấm lại!",
            "error",
          );
        }
      } else {
        applyQuickStatus(res);
      }
    });
  }

  if (completeLectureBtn) {
    completeLectureBtn.addEventListener("click", async () => {
      await runQuickCompleteAction(
        "COMPLETE_ALL_LECTURES",
        "🎬 Đang hoàn thành toàn bộ Lecture (Video) trong khóa học...",
      );
    });
  }

  if (completeReadingBtn) {
    completeReadingBtn.addEventListener("click", async () => {
      await runQuickCompleteAction(
        "COMPLETE_ALL_READINGS",
        "📖 Đang hoàn thành toàn bộ Reading Material trong khóa học...",
      );
    });
  }
});
