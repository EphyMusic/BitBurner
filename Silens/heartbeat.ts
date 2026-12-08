import { HEARTBEAT_PORT, isCrawlerStatus, isShutdownRequest, LOG_PORT, STATUS_FILE, writeHeartbeatPort } from "./lib/buffer.ts";
import type { ShutdownRequest } from "./lib/buffer.ts";

export { HEARTBEAT_PORT, isShutdownRequest };
export type { ShutdownRequest };
export const HEARTBEAT_INTERVAL = 5000;
export const HEARTBEAT_TIMEOUT = 20000;

export type Heartbeat = {
	type: "silens-heartbeat" | "silens-heartbeat-start";
	host: string;
	id: number;
	time: number;
};

export type ShutdownAck = { type:"silens-shutdown-ack", time:number, host:string, id:number };

export function isShutdownAck(value:unknown): value is ShutdownAck {
	return typeof value === "object" && value !== null &&
		"type" in value && value.type === "silens-shutdown-ack" &&
		"time" in value && typeof value.time === "number" && Number.isSafeInteger(value.time) && value.time >= 0 &&
		"host" in value && typeof value.host === "string" && value.host.length > 0 &&
		"id" in value && typeof value.id === "number" && Number.isSafeInteger(value.id) && value.id > 0;
}

export function isHeartbeat(value:unknown): value is Heartbeat {
	return typeof value === "object" && value !== null &&
		"type" in value && (value.type === "silens-heartbeat" || value.type === "silens-heartbeat-start") &&
		"host" in value && typeof value.host === "string" && value.host.length > 0 &&
		"id" in value && typeof value.id === "number" && Number.isSafeInteger(value.id) && value.id > 0 &&
		"time" in value && typeof value.time === "number" && Number.isSafeInteger(value.time) && value.time >= 0;
}

function publishCrawlerStatus(ns:NS, host:string): void {
	const text = ns.read(STATUS_FILE);
	if (!text) return;
	let status:unknown;
	try {
		status = JSON.parse(text);
	} catch (error) {
		if (!(error instanceof SyntaxError)) throw error;
		ns.print("Invalid crawler dashboard status file.");
		return;
	}
	if (!isCrawlerStatus(status) || status.host !== host) {
		ns.print("Invalid crawler dashboard status file.");
		return;
	}
	if (!ns.isRunning(status.pid)) {
		status = { ...status, time: Math.max(Date.now(), status.time + 1), activity: null };
	}
	if (!ns.port.tryWrite(LOG_PORT, status)) ns.print("Failed to publish dashboard status: log port is full.");
}

export async function main(ns:NS) {
	const host = ns.args[0];
	if (typeof host !== "string" || !host) {
		ns.print("Heartbeat requires a server hostname.");
		return;
	}
	if (host !== ns.getHostname()) {
		ns.print("Heartbeat hostname does not match the current server.");
		return;
	}

	while (true) {
		const request:unknown = ns.port.peek(HEARTBEAT_PORT);
		if (isShutdownRequest(request)) {
			ns.killall(undefined, true);
			const ack:ShutdownAck = { type: "silens-shutdown-ack", time: request.time, host, id: ns.pid };
			if (!ns.port.tryWrite(LOG_PORT, ack)) ns.print("Failed to acknowledge shutdown: log port is full.");
			return;
		}
		const time = Date.now();
		const heartbeat:Heartbeat = { type: "silens-heartbeat", host, id: ns.pid, time };
		const result = writeHeartbeatPort(ns, heartbeat);
		if (result === "shutdown") continue;
		if (result === "cleared" || result === "full") {
			const warning = {
				type: "silens-log", host, pid: ns.pid, dropped: 0,
				entries: [{ time, message: result === "cleared"
					? `Heartbeat port ${HEARTBEAT_PORT} was full; cleared queued messages`
					: `Heartbeat port ${HEARTBEAT_PORT} is full` }],
			};
			if (!ns.port.tryWrite(LOG_PORT, warning)) ns.print("Heartbeat and log ports are full.");
		}
		publishCrawlerStatus(ns, host);
		await ns.sleep(HEARTBEAT_INTERVAL);
	}
}
