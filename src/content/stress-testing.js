const CpeasyStress = (() => {
    const MAX_SOURCE = 65536;
    const MAX_INPUT = 32768;

    // Match cpeasy's existing sample comparison:
    // normalize line endings and trim outer whitespace.
    const normalize = text =>
        String(text ?? "").replace(/\r\n/g, "\n").trim();

    function attach({
        editor,
        runButton,
        getCompiler,
        execute
    }) {
        let running = false;
        let cancelled = false;
        let disposed = false;
        let report = null;

        const openButton = document.createElement("button");
        openButton.type = "button";
        openButton.className = "cpeasy-primary-btn";
        openButton.textContent = "Stress Test";
        runButton.insertAdjacentElement("afterend", openButton);

const dialog = document.createElement("dialog");
dialog.className = "cpeasy-stress-dialog";
dialog.setAttribute("aria-labelledby", "cpeasy-stress-title");

dialog.innerHTML = `
    <header class="cpeasy-stress-header">
        <div>
            <div class="cpeasy-stress-eyebrow">
                <span>cp</span> cpeasy / tools
            </div>
            <h2 id="cpeasy-stress-title">Stress testing</h2>
            <p>Find the input that breaks your solution.</p>
        </div>
        <span class="cpeasy-stress-badge">C++</span>
    </header>

    <div class="cpeasy-stress-body">
        <div class="cpeasy-stress-note">
            Your current editor solution is the candidate.
            Add a generator and a trusted reference to compare outputs.
        </div>

        <div class="cpeasy-stress-editors">
            <section class="cpeasy-stress-card">
                <div class="cpeasy-stress-card-header">
                    <label for="cpeasy-stress-generator">
                        <span class="cpeasy-stress-step">01</span>
                        Input generator
                    </label>
                    <span>generator.cpp</span>
                </div>

                <textarea
                    id="cpeasy-stress-generator"
                    data-generator
                    spellcheck="false"
                    autocapitalize="off"
                    autocomplete="off"
                    aria-describedby="cpeasy-stress-generator-help"
                    placeholder="// Paste your C++ input generator here"
                ></textarea>

                <p id="cpeasy-stress-generator-help"
                   class="cpeasy-stress-help">
                    Read a seed from stdin. Print one complete valid input.
                </p>
            </section>

            <section class="cpeasy-stress-card">
                <div class="cpeasy-stress-card-header">
                    <label for="cpeasy-stress-reference">
                        <span class="cpeasy-stress-step">02</span>
                        Reference solution
                    </label>
                    <span>reference.cpp</span>
                </div>

                <textarea
                    id="cpeasy-stress-reference"
                    data-reference
                    spellcheck="false"
                    autocapitalize="off"
                    autocomplete="off"
                    aria-describedby="cpeasy-stress-reference-help"
                    placeholder="// Paste a trusted C++ solution here"
                ></textarea>

                <p id="cpeasy-stress-reference-help"
                   class="cpeasy-stress-help">
                    Its output is treated as the expected answer.
                </p>
            </section>
        </div>

        <div class="cpeasy-stress-settings">
            <label for="cpeasy-stress-seed">
                Starting seed
                <input
                    id="cpeasy-stress-seed"
                    data-seed
                    type="number"
                    min="0"
                    max="4294967295"
                    step="1"
                    value="1"
                >
            </label>

            <label for="cpeasy-stress-count">
                Iterations
                <input
                    id="cpeasy-stress-count"
                    data-count
                    type="number"
                    min="1"
                    max="20"
                    step="1"
                    value="5"
                >
            </label>

            <p>
                Up to 20 cases per session.<br>
                Reuse the seed to reproduce an input.
            </p>
        </div>

        <section class="cpeasy-stress-results"
                 aria-label="Stress test results">
            <div class="cpeasy-stress-results-heading">
                <span class="cpeasy-stress-indicator"
                      aria-hidden="true"></span>
                Execution
            </div>

            <p data-status role="status" aria-live="polite">
                Ready. Your editor code is captured when you start.
            </p>

            <pre data-output></pre>
        </section>
    </div>

    <footer class="cpeasy-stress-footer">
        <p>Code and generated inputs are sent to Judge0.</p>

        <div class="cpeasy-stress-actions">
            <button data-download type="button" disabled>
                Download report
            </button>
            <button data-stop type="button" disabled>
                Stop
            </button>
            <button data-close type="button">
                Close
            </button>
            <button data-start type="button">
                <span aria-hidden="true">▶</span> Start testing
            </button>
        </div>
    </footer>
`;

// Inherit cpeasy's existing dark/light theme variables.
const themeRoot = document.getElementById("cpeasy-ide-container");
(themeRoot || document.body).appendChild(dialog);

        const find = selector => dialog.querySelector(selector);
        const generator = find("[data-generator]");
        const reference = find("[data-reference]");
        const seedField = find("[data-seed]");
        const countField = find("[data-count]");
        const startButton = find("[data-start]");
        const stopButton = find("[data-stop]");
        const downloadButton = find("[data-download]");
        const closeButton = find("[data-close]");
        const status = find("[data-status]");
        const output = find("[data-output]");

        function updateControls() {
            startButton.disabled = running;
            stopButton.disabled = !running || cancelled;
            generator.disabled = running;
            reference.disabled = running;
            seedField.disabled = running;
            countField.disabled = running;
            downloadButton.disabled = running || !report;
        }

        function stop() {
            if (!running) return;
            cancelled = true;
            status.textContent =
                "Stopping after the current execution request finishes…";
            updateControls();
        }

        function assertActive() {
            if (cancelled || disposed) {
                throw new Error("STRESS_CANCELLED");
            }
        }

        function checkSource(name, source) {
            if (!source.trim()) {
                throw new Error(`${name} is empty.`);
            }

            if (new TextEncoder().encode(source).length > MAX_SOURCE) {
                throw new Error(`${name} exceeds 64 KiB.`);
            }
        }

        async function runProgram(name, source, stdin, compilerName) {
            assertActive();

            status.textContent = `${name}…`;

            const result = await execute({
                compilerName,
                code: source,
                stdin
            });

            assertActive();

            if (!result || String(result.status) !== "0") {
                const details = [
                    result?.compiler_error,
                    result?.program_error,
                    result?.judge_status_description
                ].filter(Boolean).join("\n");

                throw new Error(
                    `${name} failed.\n${details || "Execution failed."}`
                );
            }

            return String(result.program_output ?? "");
        }

        async function start() {
            if (running || disposed) return;

            if (runButton.disabled) {
                status.textContent = "Wait for the normal run to finish.";
                return;
            }

            const candidateCode = editor.getValue();
            const generatorCode = generator.value;
            const referenceCode = reference.value;
            const firstSeed = Number(seedField.value);
            const iterations = Number(countField.value);
            const compilerName = getCompiler();

            try {
                checkSource("Candidate solution", candidateCode);
                checkSource("Generator", generatorCode);
                checkSource("Reference solution", referenceCode);

                if (
                    !seedField.value.trim() ||
                    !Number.isInteger(firstSeed) ||
                    firstSeed < 0 ||
                    firstSeed > 4294967295
                ) {
                    throw new Error("Seed must be an integer from 0 to 4294967295.");
                }

                if (
                    !Number.isInteger(iterations) ||
                    iterations < 1 ||
                    iterations > 20
                ) {
                    throw new Error("Choose between 1 and 20 iterations.");
                }
            } catch (error) {
                status.textContent = error.message;
                return;
            }

            running = true;
            cancelled = false;
            output.textContent = "";

            report = {
                createdAt: new Date().toISOString(),
                problemUrl: location.href,
                compilerName,
                comparison: "Normalize CRLF and trim outer whitespace",
                firstSeed,
                requestedIterations: iterations,
                completedComparisons: 0,
                outcome: "running",
                candidateCode,
                generatorCode,
                referenceCode,
                lastCase: null
            };

            updateControls();

            try {
                for (let index = 0; index < iterations; index++) {
                    assertActive();

                    const seed = (firstSeed + index) >>> 0;
                    const prefix = `Case ${index + 1}/${iterations}, seed ${seed}`;

                    const testCase = {
                        seed,
                        input: null,
                        expected: null,
                        actual: null
                    };

                    report.lastCase = testCase;

                    testCase.input = await runProgram(
                        `${prefix}: generating input`,
                        generatorCode,
                        `${seed}\n`,
                        compilerName
                    );

                    if (
                        new TextEncoder().encode(testCase.input).length >
                        MAX_INPUT
                    ) {
                        throw new Error("Generated input exceeds 32 KiB.");
                    }

                    testCase.expected = await runProgram(
                        `${prefix}: running reference`,
                        referenceCode,
                        testCase.input,
                        compilerName
                    );

                    testCase.actual = await runProgram(
                        `${prefix}: running candidate`,
                        candidateCode,
                        testCase.input,
                        compilerName
                    );

                    report.completedComparisons++;

                    if (
                        normalize(testCase.actual) !==
                        normalize(testCase.expected)
                    ) {
                        report.outcome = "mismatch";
                        status.textContent = `Mismatch found at seed ${seed}.`;

                        output.textContent =
                            `SEED\n${seed}\n\n` +
                            `INPUT\n${testCase.input}\n\n` +
                            `REFERENCE OUTPUT\n${testCase.expected}\n\n` +
                            `CANDIDATE OUTPUT\n${testCase.actual}`;

                        return;
                    }

                    status.textContent = `${prefix}: outputs matched.`;
                }

                report.outcome = "matched";
                status.textContent =
                    `All ${iterations} generated cases matched. ` +
                    "This does not prove the solution is correct.";
            } catch (error) {
                if (cancelled || disposed) {
                    report.outcome = "cancelled";
                    status.textContent =
                        `Stopped after ${report.completedComparisons} comparisons.`;
                } else {
                    report.outcome = "execution-error";
                    report.error = error.message;
                    status.textContent =
                        "Stress testing stopped because an execution failed.";

                    output.textContent =
                        `${error.message}\n\n` +
                        `LAST CASE\n${JSON.stringify(report.lastCase, null, 2)}`;
                }
            } finally {
                running = false;
                updateControls();
            }
        }

        openButton.addEventListener("click", () => {
            if (!dialog.open) dialog.showModal();
        });

        startButton.addEventListener("click", () => void start());
        stopButton.addEventListener("click", stop);

        closeButton.addEventListener("click", () => {
            stop();
            dialog.close();
        });

        // Escape closes the dialog and requests cancellation.
        dialog.addEventListener("cancel", stop);

        downloadButton.addEventListener("click", () => {
            if (!report || running) return;

            const blob = new Blob(
                [JSON.stringify(report, null, 2)],
                { type: "application/json" }
            );

            const url = URL.createObjectURL(blob);
            const link = document.createElement("a");
            link.href = url;
            link.download = `cpeasy-stress-${report.firstSeed}.json`;
            document.body.appendChild(link);
            link.click();
            link.remove();

            setTimeout(() => URL.revokeObjectURL(url), 1000);
        });

        return {
            isRunning: () => running,
            dispose() {
                disposed = true;
                cancelled = true;
                dialog.remove();
                openButton.remove();
            }
        };
    }

    return { attach };
})();