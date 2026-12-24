const { Worker } = require("node:worker_threads");

const WORKER_SOURCE = `
const { parentPort, workerData } = require("node:worker_threads");
const patterns = workerData.patterns.map(({ index, source }) => ({ index, regex: new RegExp(source, "i") }));
parentPort.postMessage({ type: "ready" });
parentPort.on("message", ({ id, text }) => {
    for (const { index, regex } of patterns) {
        parentPort.postMessage({ type: "checking", id, index });
        if (regex.test(text)) {
            parentPort.postMessage({ type: "result", id, index });
            return;
        }
    }
    parentPort.postMessage({ type: "result", id, index: null });
});
`;

class BoundedRegexMatcher {
    constructor(patterns, timeoutMs = 100) {
        this.patterns = patterns.map((source, index) => ({ index, source }));
        this.timeoutMs = timeoutMs;
        this.disabled = new Set();
        this.worker = null;
        this.ready = null;
        this.pending = null;
        this.activePatternIndex = null;
        this.nextId = 1;
        this.queue = Promise.resolve();
    }

    createWorker() {
        const patterns = this.patterns.filter(({ index }) => !this.disabled.has(index));
        if (!patterns.length) return null;

        const worker = new Worker(WORKER_SOURCE, { eval: true, workerData: { patterns } });
        worker.unref();
        this.worker = worker;
        this.ready = new Promise((resolve, reject) => {
            worker.on("message", message => {
                if (message.type === "ready") {
                    resolve(worker);
                    return;
                }
                if (message.type === "checking") {
                    if (this.pending?.id === message.id) this.activePatternIndex = message.index;
                    return;
                }
                if (message.type === "result" && this.pending?.id === message.id) {
                    this.settle({ matched: message.index !== null, index: message.index });
                }
            });
            worker.once("error", error => {
                if (this.pending) {
                    const index = this.activePatternIndex ?? this.firstEnabledIndex();
                    if (index !== null) this.disabled.add(index);
                    this.settle({ matched: true, index, timedOut: true });
                }
                if (this.worker === worker) this.worker = null;
                reject(error);
            });
            worker.once("exit", code => {
                if (code !== 0 && this.pending) {
                    const index = this.activePatternIndex ?? this.firstEnabledIndex();
                    if (index !== null) this.disabled.add(index);
                    this.settle({ matched: true, index, timedOut: true });
                }
                if (this.worker === worker) this.worker = null;
            });
        });
        return worker;
    }

    firstEnabledIndex() {
        return this.patterns.find(({ index }) => !this.disabled.has(index))?.index ?? null;
    }

    settle(result) {
        const pending = this.pending;
        if (!pending) return;
        clearTimeout(pending.timer);
        this.pending = null;
        this.activePatternIndex = null;
        this.worker?.unref();
        pending.resolve(result);
    }

    async run(text) {
        let worker = this.worker;
        if (!worker) {
            worker = this.createWorker();
            if (!worker) return { matched: false, index: null };
        }
        try {
            await this.ready;
        } catch {
            const index = this.firstEnabledIndex();
            if (index !== null) this.disabled.add(index);
            return { matched: true, index, timedOut: true };
        }

        if (!this.worker) return { matched: false, index: null };
        const id = this.nextId++;
        return new Promise(resolve => {
            this.activePatternIndex = this.firstEnabledIndex();
            this.pending = { id, resolve, timer: null };
            this.worker.ref();
            this.pending.timer = setTimeout(() => {
                const index = this.activePatternIndex ?? this.firstEnabledIndex();
                if (index !== null) this.disabled.add(index);
                const stuck = this.worker;
                this.worker = null;
                this.ready = null;
                if (stuck) void stuck.terminate();
                this.settle({ matched: true, index, timedOut: true });
            }, this.timeoutMs);
            this.worker.postMessage({ id, text: String(text) });
        });
    }

    test(text) {
        const result = this.queue.then(() => this.run(text), () => this.run(text));
        this.queue = result.then(() => undefined, () => undefined);
        return result;
    }

    async close() {
        const worker = this.worker;
        this.worker = null;
        this.ready = null;
        if (this.pending) this.settle({ matched: true, index: this.activePatternIndex, timedOut: true });
        if (worker) await worker.terminate();
    }
}

module.exports = { BoundedRegexMatcher };
