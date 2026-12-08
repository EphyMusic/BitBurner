import { HEARTBEAT_PORT, isCrawlerStatus, isLogBatch, isShutdownRequest, LOG_PORT } from "./lib/buffer.ts";
import type { CrawlerStatus, ShutdownRequest } from "./lib/buffer.ts";
import { HEARTBEAT_INTERVAL, HEARTBEAT_TIMEOUT, isHeartbeat, isShutdownAck } from "./heartbeat.ts";

type HeartbeatState = { id:number, time:number, timedOut:boolean };
type DashboardEntry = {
	status?:CrawlerStatus;
	event?:{ time:number, message:string };
	dropped?:number;
	offlineSince?:number;
	nextHealthCheck?:number;
};
type DashboardNotice = { warning?:string };
type CacheRewardEntry = { host:string, time:number, message:string };
const OFFLINE_RETENTION = 60_000;
const MAX_CACHE_REWARDS = 5;

function isElement(value:unknown): value is React.ReactElement {
	return typeof value === "object" && value !== null && "type" in value && typeof value.type === "string" &&
		"props" in value && "key" in value &&
		(value.key === null || typeof value.key === "string" || typeof value.key === "number");
}

function element(type:string, props:object | null, ...children:React.ReactNode[]): React.ReactElement {
	const result:unknown = React.createElement(type, props, ...children);
	if (!isElement(result)) throw new Error(`React failed to create ${type} element`);
	return result;
}

function colorLog(message:string): React.ReactNode {
	if (/went offline|confirmed offline|assumed offline|failed|is full/i.test(message)) return colored(message, "rgb(255, 100, 100)");
	if (/connection (?:added|lost)|moved|timed out|dropped/i.test(message)) return colored(message, "rgb(255, 220, 0)");
	if (/^Opened cache |authentication succeeded|heartbeat started/i.test(message)) return colored(message, "rgb(100, 255, 140)");
	if (/^Crawler started from |: executed Silens\/silens\.ts \(PID /i.test(message)) return colored(message, "rgb(0, 200, 200)");
	if (/initial connections/i.test(message)) return colored(message, "rgb(100, 220, 255)");
	return message;
}

function colored(text:string, color:string): React.ReactElement {
	return element("span", { style: { color } }, text);
}

function formatEvent(message:string): string {
	const text = displayText(message.replace(/[\x00-\x1f\x7f]/g, " "));
	return text.length > 80 ? `${text.slice(0, 77)}...` : text;
}

function readHeartbeats(ns:NS, states:Map<string, HeartbeatState>, dashboard:Map<string, DashboardEntry>, notice:DashboardNotice): ShutdownRequest | undefined {
	for (let count = 0; count < 200 && !ns.port.isEmpty(HEARTBEAT_PORT); count++) {
		const next:unknown = ns.port.peek(HEARTBEAT_PORT);
		if (isShutdownRequest(next)) return next;
		const heartbeat:unknown = ns.port.read(HEARTBEAT_PORT);
		if (!isHeartbeat(heartbeat) || heartbeat.time > Date.now()) {
			notice.warning = `Ignored invalid heartbeat on port ${HEARTBEAT_PORT}`;
			continue;
		}
		const previous = states.get(heartbeat.host);
		if (previous && heartbeat.time <= previous.time) continue;
		states.set(heartbeat.host, { id: heartbeat.id, time: heartbeat.time, timedOut: false });
		const entry = dashboard.get(heartbeat.host) ?? {};
		entry.offlineSince = undefined;
		entry.nextHealthCheck = undefined;
		dashboard.set(heartbeat.host, entry);
	}
}

function readLogs(ns:NS, acknowledgements:Map<number, Map<string, number>>, dashboard:Map<string, DashboardEntry>,
	notice:DashboardNotice, cacheRewards:CacheRewardEntry[]): void {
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
		if (isCrawlerStatus(batch)) {
			const entry = dashboard.get(batch.host) ?? {};
			if (!entry.status || batch.time > entry.status.time) entry.status = batch;
			dashboard.set(batch.host, entry);
			continue;
		}
		if (!isLogBatch(batch)) {
			notice.warning = `Ignored unrecognized message on port ${LOG_PORT}`;
			continue;
		}
		const server = dashboard.get(batch.host) ?? {};
		if (batch.dropped > 0) server.dropped = (server.dropped ?? 0) + batch.dropped;
		for (const event of batch.entries) {
			if (!server.event || event.time >= server.event.time) server.event = event;
			if (event.message.startsWith("Opened cache ")) {
				const message = /^Opened cache .+\.cache$/.test(event.message)
					? `${event.message} (reward unavailable; restart crawler)` : event.message;
				cacheRewards.push({ host: batch.host, time: event.time, message });
				cacheRewards.sort((a, b) => a.time - b.time);
				if (cacheRewards.length > MAX_CACHE_REWARDS) cacheRewards.shift();
			}
		}
		dashboard.set(batch.host, server);
	}
}

async function shutdown(ns:NS, request:ShutdownRequest, states:Map<string, HeartbeatState>,
	acknowledgements:Map<number, Map<string, number>>, dashboard:Map<string, DashboardEntry>,
	notice:DashboardNotice, cacheRewards:CacheRewardEntry[]): Promise<void> {
	if (ns.dnet.isDarknetServer("darkweb")) ns.kill("Silens/silens.ts", "darkweb");
	const knownHosts = new Set([...states.keys(), ...dashboard.keys()]);
	for (const host of knownHosts) {
		if (host !== "darkweb" && ns.dnet.isDarknetServer(host)) ns.kill("Silens/silens.ts", host);
	}
	ns.print("Darknet reset requested; waiting for heartbeats to stop their servers.");
	for (let elapsed = 0; elapsed < HEARTBEAT_INTERVAL * 2; elapsed += 250) {
		readLogs(ns, acknowledgements, dashboard, notice, cacheRewards);
		await ns.sleep(250);
	}
	readLogs(ns, acknowledgements, dashboard, notice, cacheRewards);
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
	for (const host of knownHosts) {
		const state = states.get(host);
		if (state ? acknowledged.get(host) !== state.id : !acknowledged.has(host)) fallback.add(host);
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

function updateHealth(ns:NS, states:Map<string, HeartbeatState>, dashboard:Map<string, DashboardEntry>): void {
	const now = Date.now();
	for (const [host, entry] of dashboard) {
		const state = states.get(host);
		if (state && now - state.time < HEARTBEAT_TIMEOUT) continue;
		if (state) state.timedOut = true;
		if (entry.nextHealthCheck === undefined || now >= entry.nextHealthCheck) {
			entry.nextHealthCheck = now + HEARTBEAT_INTERVAL;
			if (!ns.dnet.isDarknetServer(host)) {
				entry.offlineSince ??= now;
			} else {
				entry.offlineSince = undefined;
			}
		}
		if (entry.offlineSince !== undefined && now - entry.offlineSince >= OFFLINE_RETENTION) {
			dashboard.delete(host);
			states.delete(host);
		}
	}
}

function displayText(text:string): string {
	return text.replace(/[\x00-\x1f\x7f-\x9f\u200e\u200f\u2028-\u202e\u2066-\u2069]/g,
		(char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

function shortenServerName(host:string, segmenter:Intl.Segmenter): string {
	const chars = Array.from(segmenter.segment(displayText(host)), ({ segment }) => segment);
	return chars.length > 15 ? `${chars.slice(0, 12).join("")}...` : chars.join("");
}

function renderDashboard(ns:NS, states:Map<string, HeartbeatState>, dashboard:Map<string, DashboardEntry>,
	notice:DashboardNotice, cacheRewards:CacheRewardEntry[]): void {
	const hosts = [...dashboard.keys()].sort((a, b) =>
		(dashboard.get(a)?.status?.depth ?? Infinity) - (dashboard.get(b)?.status?.depth ?? Infinity) || a.localeCompare(b));
	const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
	const rows:React.ReactNode[][] = [];
	for (const host of hosts) {
		const entry = dashboard.get(host)!;
		const heartbeat = states.get(host);
		const health = entry.offlineSince !== undefined ? "Offline" : !heartbeat || heartbeat.timedOut ? "Timed out" : "Online";
		const healthColor = health === "Online" ? "rgb(0, 255, 50)"
			: health === "Timed out" ? "rgb(255, 255, 50)" : "rgb(255, 50, 50)";
		const activity = entry.status?.activity;
		const status = health !== "Online" ? "" : activity
			? `${displayText(activity.target)} (${displayText(activity.model)}): ${displayText(JSON.stringify(activity.attmpt))}`
			: entry.status ? colored("Idle", "rgb(255, 255, 50)") : "Unknown";
		const message = entry.event?.message;
		const event = message && (!activity || message !== `${activity.target}: attempting ${activity.attmpt}`)
			? colorLog(formatEvent(message)) : "";
		const dropped = entry.dropped ? colorLog(`${entry.dropped} log entries dropped`) : "";
		const details = [status, event, dropped].filter(Boolean);
		const detailNodes:React.ReactNode[] = [];
		for (const detail of details) {
			if (detailNodes.length) detailNodes.push(" · ");
			detailNodes.push(element("span", { key: detailNodes.length }, detail));
		}
		rows.push([shortenServerName(host, segmenter), String(entry.status?.depth ?? "-"),
			String(entry.status?.nearby ?? "-"), colored(health, healthColor), detailNodes]);
	}
	const footer:React.ReactNode[] = ["Recent cache rewards:"];
	if (!cacheRewards.length) footer.push("None yet");
	for (const reward of [...cacheRewards].reverse()) {
		footer.push(`${displayText(reward.host)}: ${displayText(reward.message)}`);
	}
	if (notice.warning) footer.push(colored(notice.warning, "rgb(255, 200, 80)"));
	const cellStyle = { padding: "0 6px", borderLeft: "1px solid", borderRight: "1px solid", whiteSpace: "nowrap" };
	const header = element("tr", { style: { borderBottom: "1px solid" } },
		...["Server", "Depth", "Nearby", "Health", "Status"].map((label) =>
			element("th", { key: label, style: { ...cellStyle, textAlign: "left", fontWeight: "normal" } }, label)));
	const body = rows.map((row, rowIndex) => element("tr", { key: hosts[rowIndex] },
		...row.map((cell, index) => element("td", {
			key: index, title: index === 0 ? displayText(hosts[rowIndex]) : undefined,
			style: { ...cellStyle, textAlign: index === 1 || index === 2 ? "right" : "left" },
		}, cell))));
	const foot = footer.map((line, index) => element("tr", { key: index,
		style: index === 0 ? { borderTop: "1px solid" } : undefined },
		element("td", { colSpan: 5, style: cellStyle }, line)));
	const table = element("table", {
		style: { borderCollapse: "collapse", border: "1px solid", font: "inherit", fontSize: "10px" },
	}, element("thead", null, header), element("tbody", null, ...body),
	element("tfoot", null, ...foot));
	ns.clearLog();
	ns.printRaw(table);
	ns.ui.renderTail();
}

export async function main(ns:NS) {
	ns.ui.setTailFontSize(10)
	const files = [
		"Silens/silens.ts",
		"Silens/lib/dServer.ts",
		"Silens/lib/helpers.ts",
		"Silens/lib/buffer.ts",
		"Silens/lib/passwords.ts",
		"Silens/lib/lab.ts",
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
	const heartbeats = new Map<string, HeartbeatState>()
	const dashboard = new Map<string, DashboardEntry>()
	const notice:DashboardNotice = {}
	const cacheRewards:CacheRewardEntry[] = []
	const acknowledgements = new Map<number, Map<string, number>>()
	while (true) {
		readLogs(ns, acknowledgements, dashboard, notice, cacheRewards)
		const request = readHeartbeats(ns, heartbeats, dashboard, notice)
		if (request) {
			await shutdown(ns, request, heartbeats, acknowledgements, dashboard, notice, cacheRewards)
			return
		}
		updateHealth(ns, heartbeats, dashboard)
		renderDashboard(ns, heartbeats, dashboard, notice, cacheRewards)
		await ns.sleep(75)
	
	}
}