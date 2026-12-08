import { CloudServer } from "./lib/cloud"

function display(ns: NS, output: string) {
	ns.clearLog();
	ns.print(output);
	ns.ui.renderTail();
}

function initTail(ns: NS) {
	ns.disableLog("ALL");
	ns.ui.openTail();
	ns.ui.setTailFontSize(12);
	ns.ui.setTailTitle("UnBasic v2 - WIP");
}

function scanProxies(ns: NS): CloudServer[] {
	const servers: CloudServer[] = [];
	const visited = new Set();
	for (const server of ns.scan()) {
		if (visited.has(server)) continue;
		if (!ns.getServer(server).purchasedByPlayer) continue;
		visited.add(server);
		servers.push(new CloudServer(ns, server, 1));
	}
	return servers;
}

function scanTargets(ns: NS):string[] {
	const targets: string[] = [];
	const visited = new Set();
	for (const server of ns.scan()) {
		if (visited.has(server)) continue;
		if (ns.getServer(server).purchasedByPlayer) continue;
		visited.add(server);
		targets.push(server);
	}
	return targets;
}

export async function main(ns: NS) {
	initTail(ns);
	const proxies = scanProxies(ns);
	const targets = scanTargets(ns);

	
}