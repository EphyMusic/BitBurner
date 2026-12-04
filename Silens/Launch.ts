import { isLogBatch, LOG_PORT } from "./lib/buffer.ts";
import { HEARTBEAT_INTERVAL, HEARTBEAT_PORT, HEARTBEAT_TIMEOUT, isHeartbeat, isShutdownAck, isShutdownRequest } from "./heartbeat.ts";
import type { ShutdownRequest } from "./heartbeat.ts";
import { colorize } from "./lib/helpers.ts";

type HeartbeatState = { id:number, time:number, timedOut:boolean };

function colorLog(message:string): string {
	if (/went offline|assumed offline|failed|is full/i.test(message)) return colorize(message, 255, 100, 100);
	if (/connection (?:added|lost)|moved|timed out|dropped/i.test(message)) return colorize(message, 255, 220, 0);
	if (/^Opened cache |authentication succeeded|heartbeat started/i.test(message)) return colorize(message, 100, 255, 140);
	if (/^Crawler started from |: executed Silens\/silens\.ts \(PID /i.test(message)) return colorize(message, 0, 200, 200);
	if (/initial connections/i.test(message)) return colorize(message, 100, 220, 255);
	return message;
}

function readHeartbeats(ns:NS, states:Map<string, HeartbeatState>): ShutdownRequest | undefined {
	for (let count = 0; count < 200 && !ns.port.isEmpty(HEARTBEAT_PORT); count++) {
		const next:unknown = ns.port.peek(HEARTBEAT_PORT);
		if (isShutdownRequest(next)) return next;
		const heartbeat:unknown = ns.port.read(HEARTBEAT_PORT);
		if (!isHeartbeat(heartbeat) || heartbeat.time > Date.now()) {
			ns.print(colorize(`Ignored invalid heartbeat on port ${HEARTBEAT_PORT}`, 255, 200, 80));
			continue;
		}
		const previous = states.get(heartbeat.host);
		if (previous && heartbeat.time <= previous.time) continue;
		if (!previous) {
			ns.print(colorize(`[${heartbeat.host}#${heartbeat.id}] Heartbeat registered`, 0, 200, 200));
		} else if (previous.timedOut) {
			ns.print(colorize(`[${heartbeat.host}#${heartbeat.id}] Heartbeat resumed`, 100, 255, 140));
		} else if (previous.id !== heartbeat.id) {
			ns.print(colorize(`[${heartbeat.host}#${heartbeat.id}] Heartbeat restarted`, 100, 220, 255));
		}
		states.set(heartbeat.host, { id: heartbeat.id, time: heartbeat.time, timedOut: false });
	}
}

function readLogs(ns:NS, acknowledgements:Map<number, Map<string, number>>): void {
	for (let count = 0; count < 200 && !ns.port.isEmpty(LOG_PORT); count++) {
		const batch:unknown = ns.port.read(LOG_PORT);
		if (isShutdownAck(batch)) {
			let hosts = acknowledgements.get(batch.time);
			if (!hosts) {
				hosts = new Map<string, number>();
				acknowledgements.set(batch.time, hosts);
			}
			hosts.set(batch.host, batch.id);
			continue;
		}
		if (!isLogBatch(batch)) {
			ns.print(`Ignored unrecognized message on port ${LOG_PORT}`);
			continue;
		}
		const source = `${batch.host}#${batch.pid}`;
		if (batch.dropped > 0) ns.print(colorLog(`[${source}] ${batch.dropped} log entries dropped while port was full`));
		for (const entry of batch.entries) {
			ns.print(`[${new Date(entry.time).toLocaleTimeString()}] ${colorize(source, 100, 220, 255)} | ${colorLog(entry.message)}`);
		}
	}
}

async function shutdown(ns:NS, request:ShutdownRequest, states:Map<string, HeartbeatState>,
	acknowledgements:Map<number, Map<string, number>>): Promise<void> {
	if (ns.dnet.isDarknetServer("darkweb")) ns.kill("Silens/silens.ts", "darkweb");
	for (const host of states.keys()) {
		if (host !== "darkweb" && ns.dnet.isDarknetServer(host)) ns.kill("Silens/silens.ts", host);
	}
	ns.print("Darknet reset requested; waiting for heartbeats to stop their servers.");
	for (let elapsed = 0; elapsed < HEARTBEAT_INTERVAL * 2; elapsed += 250) {
		readLogs(ns, acknowledgements);
		await ns.sleep(250);
	}
	readLogs(ns, acknowledgements);
	const acknowledged = acknowledgements.get(request.time) ?? new Map<string, number>();
	const lateHosts = new Set<string>();
	const next:unknown = ns.port.peek(HEARTBEAT_PORT);
	if (isShutdownRequest(next) && next.time === request.time) {
		ns.port.read(HEARTBEAT_PORT);
		while (!ns.port.isEmpty(HEARTBEAT_PORT)) {
			const queued:unknown = ns.port.peek(HEARTBEAT_PORT);
			if (isHeartbeat(queued)) lateHosts.add(queued.host);
			else if (!isShutdownRequest(queued)) break;
			ns.port.read(HEARTBEAT_PORT);
		}
	} else {
		ns.tprint(`Darknet reset: shutdown request on port ${HEARTBEAT_PORT} changed before cleanup.`);
	}
	const fallback = new Set<string>();
	for (const [host, state] of states) {
		if (acknowledged.get(host) !== state.id) fallback.add(host);
	}
	for (const host of lateHosts) {
		if (!acknowledged.has(host)) fallback.add(host);
	}
	if (!acknowledged.has("darkweb")) fallback.add("darkweb");
	const attempted:string[] = [];
	for (const host of fallback) {
		if (!ns.dnet.isDarknetServer(host)) continue;
		ns.killall(host);
		attempted.push(host);
	}
	if (attempted.length) ns.tprint(`Darknet reset: direct cleanup attempted on ${attempted.join(", ")} (no heartbeat acknowledgement).`);
	ns.tprint(`Darknet reset finished: ${acknowledged.size} heartbeat server(s) acknowledged. Servers without heartbeats may still be running scripts.`);
}

function reportHeartbeatTimeouts(ns:NS, states:Map<string, HeartbeatState>): void {
	const now = Date.now();
	for (const [host, state] of states) {
		if (!state.timedOut && now - state.time >= HEARTBEAT_TIMEOUT) {
			state.timedOut = true;
			ns.print(colorize(`[${host}#${state.id}] Heartbeat missed; server assumed offline (process or port may also have failed)`, 255, 100, 100));
		}
	}
}

export async function main(ns:NS) {
	const files = [
		"Silens/silens.ts",
		"Silens/lib/dServer.ts",
		"Silens/lib/helpers.ts",
		"Silens/lib/buffer.ts",
		"Silens/heartbeat.ts"
	]
	if (!ns.fileExists("DarkscapeNavigator.exe")) {
		ns.tprint("Purchase TOR Router and Darkscape Navigator ($50.2M total).");
		return;
	}
	if (!ns.hasRootAccess("darkweb")) {
		ns.tprint("No root access to darkweb. Cannot proceed.");
		return;
	}
	if (!ns.isRunning("Silens/silens.ts", "darkweb")) {
		if (!ns.scp(files, "darkweb")) {
			ns.tprint("Failed to copy Silens to darkweb.");
			return;
		}
		if (ns.exec("Silens/silens.ts", "darkweb") === 0) {
			ns.tprint("Failed to start Silens on darkweb.");
			return;
		}
	}
	ns.disableLog("ALL")
	ns.ui.openTail()
	ns.print(colorize(`Silens logs: port ${LOG_PORT}; heartbeats: port ${HEARTBEAT_PORT}`, 100, 220, 255))
	const heartbeats = new Map<string, HeartbeatState>()
	const acknowledgements = new Map<number, Map<string, number>>()
	while (true) {
		readLogs(ns, acknowledgements)
		const request = readHeartbeats(ns, heartbeats)
		if (request) {
			await shutdown(ns, request, heartbeats, acknowledgements)
			return
		}
		reportHeartbeatTimeouts(ns, heartbeats)
		ns.ui.renderTail()
		await ns.sleep(250)
	
	}
}