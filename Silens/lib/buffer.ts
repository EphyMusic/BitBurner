export const LOG_PORT = 666;
export const HEARTBEAT_PORT = 667;
export const STATUS_FILE = "/Silens/status.txt";

export type ShutdownRequest = { type:"silens-shutdown", time:number };

export function isShutdownRequest(value:unknown): value is ShutdownRequest {
	return typeof value === "object" && value !== null &&
		"type" in value && value.type === "silens-shutdown" &&
		"time" in value && typeof value.time === "number" && Number.isSafeInteger(value.time) && value.time >= 0;
}

export function writeHeartbeatPort(ns:NS, message:unknown): "written" | "cleared" | "shutdown" | "full" {
	if (ns.port.tryWrite(HEARTBEAT_PORT, message)) return "written";
	while (!ns.port.isEmpty(HEARTBEAT_PORT)) {
		if (isShutdownRequest(ns.port.peek(HEARTBEAT_PORT))) return "shutdown";
		ns.port.read(HEARTBEAT_PORT);
	}
	return ns.port.tryWrite(HEARTBEAT_PORT, message) ? "cleared" : "full";
}

export type CrawlerStatus = {
	type: "silens-status";
	host: string;
	pid: number;
	time: number;
	depth: number;
	nearby: number;
	activity: { target:string, model:string, attmpt:string } | null;
};

export function isCrawlerStatus(value:unknown): value is CrawlerStatus {
	if (typeof value !== "object" || value === null ||
		!("type" in value) || value.type !== "silens-status" ||
		!("host" in value) || typeof value.host !== "string" || !value.host ||
		!("pid" in value) || typeof value.pid !== "number" || !Number.isSafeInteger(value.pid) || value.pid <= 0 ||
		!("time" in value) || typeof value.time !== "number" || !Number.isSafeInteger(value.time) || value.time < 0 ||
		!("depth" in value) || typeof value.depth !== "number" || !Number.isFinite(value.depth) ||
		!("nearby" in value) || typeof value.nearby !== "number" || !Number.isSafeInteger(value.nearby) || value.nearby < 0 ||
		!("activity" in value)) return false;
	const activity = value.activity;
	return activity === null || (typeof activity === "object" && activity !== null &&
		"target" in activity && typeof activity.target === "string" &&
		"model" in activity && typeof activity.model === "string" &&
		"attmpt" in activity && typeof activity.attmpt === "string");
}

export type LogEntry = { time:number, message:string };
export type LogBatch = {
	type: "silens-log";
	host: string;
	pid: number;
	entries: LogEntry[];
	dropped: number;
};

export function isLogBatch(value:unknown): value is LogBatch {
	if (typeof value !== "object" || value === null) return false;
	if (!("type" in value) || value.type !== "silens-log" ||
		!("host" in value) || typeof value.host !== "string" ||
		!("pid" in value) || !Number.isInteger(value.pid) ||
		!("dropped" in value) || typeof value.dropped !== "number" ||
		!Number.isSafeInteger(value.dropped) || value.dropped < 0 ||
		!("entries" in value) || !Array.isArray(value.entries)) return false;
	return value.entries.every((entry:unknown) =>
		typeof entry === "object" && entry !== null &&
		"time" in entry && typeof entry.time === "number" && Number.isFinite(entry.time) &&
		"message" in entry && typeof entry.message === "string");
}

export class Buffer {
	private buffer: string[] = []
	private pending: LogEntry[] = []
	private dropped = 0
	private sender?: (entries:LogEntry[], dropped:number) => boolean
	private limit: number = 20
	
	constructor(limit?: number) {
		if (limit !== undefined) {
			if (!Number.isInteger(limit) || limit < 1) throw new RangeError("Buffer limit must be a positive integer")
			this.limit = limit
		}
	}

	public push(message: string) {
		this.buffer.push(message)
		if (this.buffer.length > this.limit) {
			this.buffer.shift()
		}
		this.pending.push({ time: Date.now(), message })
		if (this.pending.length > this.limit) {
			this.pending.shift()
			this.dropped++
		}
		this.flush()
	}

	public setSender(sender:(entries:LogEntry[], dropped:number) => boolean) {
		this.sender = sender
		this.flush()
	}

	public flush(): boolean {
		if (!this.pending.length) return true
		if (!this.sender || !this.sender([...this.pending], this.dropped)) return false
		this.pending = []
		this.dropped = 0
		return true
	}

	public getBuffer(): string[] {
		return this.buffer
	}


}