const JUDGE0_URL = "https://ce.judge0.com";
const RUN_TIMEOUT_MS = 60000;
const REQUEST_TIMEOUT_MS = 15000;
const POLL_INTERVAL_MS = 1000;

// Keep the language IDs currently used by the extension.
const LANGUAGE_IDS = {
    "gcc-13.2.0": 105,
    "text/x-c++src": 105
};

const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms));

async function requestJson(path, options, deadline) {
    const remaining = deadline - Date.now();

    if (remaining <= 0) {
        throw new Error("Execution service timed out. Please try again.");
    }

    const controller = new AbortController();
    const timeout = setTimeout(
        () => controller.abort(),
        Math.min(REQUEST_TIMEOUT_MS, remaining)
    );

    try {
        const response = await fetch(`${JUDGE0_URL}${path}`, {
            ...options,
            signal: controller.signal
        });

        if (!response.ok) {
            if (response.status === 429) {
                throw new Error("Too many requests. Wait a moment and retry.");
            }

            if (response.status === 401 || response.status === 403) {
                throw new Error(
                    "The execution service denied access. Check its configuration."
                );
            }

            if (response.status === 422) {
                throw new Error(
                    "The execution service rejected the code or language settings."
                );
            }

            throw new Error(
                `Execution service error (HTTP ${response.status}). Try again later.`
            );
        }

        try {
            return await response.json();
        } catch (error) {
            if (controller.signal.aborted) throw error;
            throw new Error("The execution service returned an invalid response.");
        }
    } catch (error) {
        if (controller.signal.aborted) {
            throw new Error("Execution service timed out. Please try again.");
        }

        if (error instanceof TypeError) {
            throw new Error(
                "Cannot reach the execution service. Check your connection."
            );
        }

        throw error;
    } finally {
        clearTimeout(timeout);
    }
}

async function executeCode(payload) {
    const { compiler, code, stdin = "" } = payload || {};
    const languageId = LANGUAGE_IDS[compiler];

    if (!languageId) {
        throw new Error("Unsupported language. This extension supports C++ only.");
    }

    if (typeof code !== "string" || !code.trim()) {
        throw new Error("Enter some code before running.");
    }

    if (typeof stdin !== "string") {
        throw new Error("Test input must be text.");
    }

    const deadline = Date.now() + RUN_TIMEOUT_MS;

    // Submit once, then check the result using its token.
    const submission = await requestJson(
        "/submissions?wait=false",
        {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                language_id: languageId,
                source_code: code,
                stdin
            })
        },
        deadline
    );

    if (typeof submission.token !== "string" || !submission.token) {
        throw new Error("The execution service did not return a submission token.");
    }

    while (Date.now() < deadline) {
        const result = await requestJson(
            `/submissions/${encodeURIComponent(submission.token)}`,
            { method: "GET" },
            deadline
        );

        const statusId = result.status?.id;

        if (!Number.isInteger(statusId) || statusId < 1 || statusId > 14) {
            throw new Error("The execution service returned an unknown status.");
        }

        // 1 = queued, 2 = processing.
        if (statusId === 1 || statusId === 2) {
            await delay(Math.min(POLL_INTERVAL_MS, Math.max(0, deadline - Date.now())));
            continue;
        }

        return {
            program_output: result.stdout || "",
            program_error: result.stderr || result.message || "",
            compiler_error: result.compile_output || "",
            status: statusId === 3 ? "0" : "1",
            judge_status_id: statusId,
            judge_status_description: result.status.description || "",
            signal: result.exit_signal,
            time: result.time,
            memory: result.memory
        };
    }

    throw new Error("Execution service timed out. Please try again.");
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request?.action !== "executeCode") return;

    executeCode(request.payload).then(
        data => sendResponse({ success: true, data }),
        error => sendResponse({ success: false, error: error.message })
    );

    return true;
});

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request?.action !== "syncSubmissionEditor") return;

    let pageUrl;

    try {
        pageUrl = new URL(sender.url);
    } catch {
        sendResponse({ success: false, error: "Invalid page URL." });
        return;
    }

    const allowedHost =
        pageUrl.hostname === "codeforces.com" ||
        pageUrl.hostname.endsWith(".codeforces.com");

    if (
        sender.id !== chrome.runtime.id ||
        !sender.tab?.id ||
        !allowedHost ||
        !/\/submit\/?$/.test(pageUrl.pathname) ||
        typeof request.code !== "string"
    ) {
        sendResponse({
            success: false,
            error: "Editor synchronization is only allowed on Codeforces submit pages."
        });
        return;
    }

    chrome.scripting.executeScript({
        target: {
            tabId: sender.tab.id,
            frameIds: [sender.frameId ?? 0]
        },
        world: "MAIN",
        func: (code) => {
            const source = document.querySelector(
                '#sourceCodeTextarea, textarea[name="source"]'
            );

            if (!source) return false;

            const editorElement = document.getElementById("editor");
            const codeMirrorElement =
                source.closest("form")?.querySelector(".CodeMirror");

            let editor = null;

            // Only use an existing Ace instance; do not create a new editor.
            if (editorElement && editorElement.getClientRects().length > 0) {
                editor = editorElement.env?.editor;

                if (
                    !editor ||
                    typeof editor.setValue !== "function" ||
                    typeof editor.getValue !== "function"
                ) {
                    return false;
                }
            } else if (
                codeMirrorElement &&
                codeMirrorElement.getClientRects().length > 0
            ) {
                editor = codeMirrorElement.CodeMirror;

                if (!editor) return false;
            } else if (source.getClientRects().length === 0) {
                // The visible editor may still be loading.
                return false;
            }

            if (editor) {
                editor.setValue(code);
                editor.clearSelection?.();

                if (editor.getValue() !== code) return false;
            }

            source.value = code;
            source.dispatchEvent(new Event("input", { bubbles: true }));
            source.dispatchEvent(new Event("change", { bubbles: true }));

            return source.value === code &&
                (!editor || editor.getValue() === code);
        },
        args: [request.code]
    }).then(
        results => sendResponse({
            success: results[0]?.result === true
        }),
        error => sendResponse({
            success: false,
            error: error.message
        })
    );

    return true;
});

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request?.action !== "explainFailure") return;

    let allowed = false;

    try {
        const url = new URL(sender.url);

        allowed =
            sender.id === chrome.runtime.id &&
            Boolean(sender.tab) &&
            url.protocol === "https:" &&
            (
                url.hostname === "codeforces.com" ||
                url.hostname.endsWith(".codeforces.com")
            );
    } catch {
        // Invalid sender URL.
    }

    if (!allowed) {
        sendResponse({ success: false, error: "Invalid sender." });
        return;
    }

    (async () => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 190000);

        try {
            const response = await fetch("http://127.0.0.1:3001/explain", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(request.payload),
                signal: controller.signal
            });

            const data = await response.json();

            // The backend can return an error after sending its headers.
            if (!response.ok || data.error) {
                throw new Error(data.error || "Explanation request failed.");
            }

            if (
                typeof data.explanation !== "string" ||
                !data.explanation.trim()
            ) {
                throw new Error("Invalid explanation response.");
            }

            sendResponse({
                success: true,
                explanation: data.explanation
            });
        } catch (error) {
            sendResponse({
                success: false,
                error: controller.signal.aborted
                    ? "Local AI request timed out."
                    : error instanceof TypeError
                        ? "Cannot reach the AI backend. Start it and retry."
                        : error.message
            });
        } finally {
            clearTimeout(timer);
        }
    })();

    return true;
});