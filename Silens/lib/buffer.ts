export const LOG_PORT = 666;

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