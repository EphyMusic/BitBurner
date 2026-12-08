import { colorize } from "./common"

enum State {
	"I",
	"H",
	"W",
	"G",
	"R"
}

const Payloads = {
	"h": "./payload/hack.ts",
	"w": "./payload/weaken.ts",
	"g": "./payload/grow.ts"
}

type TargetType = {
	server: Server;
	state: State;
	lastState: State;
	pid: number;
}

class Target implements TargetType {
	server: Server;
	state: State;
	lastState: State;
	pid: number;

	constructor(server: Server) {
		this.server = server;
		this.state = State.I;
		this.lastState = State.I;
		this.pid = -1;
	}
}

export type CloudServerType = {
	hostname: string;
	server: Server;
	ip: string;
	port: NetscriptPort;
	targets: Target[];
}

export class CloudServer implements CloudServerType {
	hostname: string;
	server: Server;
	ip: string;
	port: NetscriptPort;
	targets: Target[] = [];

	constructor(ns: NS, hostname: string, port: number) {
		this.hostname = hostname;
		this.server = ns.getServer(hostname);
		this.ip = this.server.ip;
		this.port = ns.port.getHandle(port);
	}

	private refresh(ns: NS) {
		this.server = ns.getServer(this.hostname);
		for (let i = 0; i < this.targets.length; i++) {
			this.targets[i].server = ns.getServer(this.targets[i].server.hostname);
		}
	}

	public newTarget(ns: NS, hostname: string) {
		const server = ns.getServer(hostname);
		this.targets.push(new Target(server));
	}

	public removeTarget(hostname: string) {
		this.targets = this.targets.filter((target) => target.server.hostname !== hostname);
	}

	private calculateThreads(ns: NS, script: string, target: Target) {
		const targetCount = this.calculatePool();
		const data = {perThread: 0, toMax: 0};
		if (script.includes("hack")) {
			const maxMoney = Math.min(target.server.moneyMax ?? 0, target.server.moneyAvailable ?? 0);
			const moneyPerThread = ns.hackAnalyze(target.server.hostname);
			data.perThread = moneyPerThread;
			data.toMax = Math.floor(ns.hackAnalyzeThreads(target.server.hostname, maxMoney));
		} else if (script.includes("weak")) {
			const securityDiff = (target.server.hackDifficulty ?? 0) - (target.server.minDifficulty ?? 0);
			const threads = Math.ceil(securityDiff / ns.weakenAnalyze(1, this.server.cpuCores));
			data.perThread = ns.weakenAnalyze(1, this.server.cpuCores);
			data.toMax = threads;
		} else if (script.includes("grow")) {
			const maxMoney = target.server.moneyMax ?? 0;
			const currentMoney = target.server.moneyAvailable ?? 0;
			const multiplier = Math.max(1, maxMoney / Math.max(1, currentMoney));
			data.toMax = Math.max(1, Math.ceil(ns.growthAnalyze(target.server.hostname, multiplier, this.server.cpuCores)));
		}
		const ramUsage = ns.getScriptRam(script, this.hostname);
		if (!Number.isFinite(ramUsage) || ramUsage <= 0 || !Number.isInteger(targetCount) || targetCount <= 0) {
			return 0;
		}
		if (Number.isNaN(data.toMax) || data.toMax < 0) {
			return 0;
		}
		const maxRam = ns.getServerMaxRam(this.hostname);
		const allotment = maxRam / targetCount;
		const running = target.pid > 0 ? ns.getRunningScript(target.pid) : null;
		const targetUsed = running ? running.ramUsage * running.threads : 0;
		const targetRemaining = allotment - targetUsed;
		const serverFree = maxRam - ns.getServerUsedRam(this.hostname);
		const usableRam = Math.max(0, Math.min(targetRemaining, serverFree));
		return Math.min(Math.floor(usableRam / ramUsage), data.toMax);
	}

	private evaluateState(target: Target) {
		const maxMoney = target.server.moneyMax ?? 0;
		const availableMoney = target.server.moneyAvailable ?? 0;
		const minSecurity = target.server.minDifficulty ?? 0;
		const currentSecurity = target.server.hackDifficulty ?? 0;
		switch (target.state) {
			case State.I:
				if (target.server.hasAdminRights) {
					if (currentSecurity > minSecurity * 1.2) {
						target.lastState = target.state;
						target.state = State.W;
					} else if (availableMoney < maxMoney) {
						target.lastState = target.state;
						target.state = State.G;
					} else {
						target.lastState = target.state;
						target.state = State.H;
					}
				}
				else {
					target.lastState = target.state;
					target.state = State.R;
				}
				return;
			case State.H:
				if (availableMoney < maxMoney / 10) {
					target.lastState = target.state;
					target.state = State.G;
				} else if (currentSecurity > minSecurity * 1.2) {
					target.lastState = target.state;
					target.state = State.W;
				}
				return;
			case State.W:
				if (currentSecurity == minSecurity && (target.lastState === State.H || target.lastState === State.G)) {
					target.state = target.lastState;
				}
				return;
			case State.G:
				if (currentSecurity > minSecurity * 1.2) {
					target.lastState = target.state;
					target.state = State.W;
				} else if (availableMoney == maxMoney) {
					target.lastState = target.state;
					target.state = State.H;
				}
				return;
			case State.R:
				if (target.server.hasAdminRights) {
					target.lastState = target.state;
					target.state = State.I;
				}
				return;
		}
	}

	private killTarget(ns: NS, target: Target) {
		ns.kill(target.pid);
		target.pid = -1;
	}

	private attemptRoot(ns: NS, target: Target) {
		if (target.server.hasAdminRights || target.server.requiredHackingSkill && target.server.requiredHackingSkill > ns.getHackingLevel()) {
			return;
		}
		const rooters = [
			"BruteSSH.exe",
			"FTPCrack.exe",
			"relaySMTP.exe",
			"HTTPWorm.exe",
			"SQLInject.exe"
		];
		for (const rooter of rooters) {
			if (ns.fileExists(rooter, this.hostname)) {
				switch (rooter) {
					case "BruteSSH.exe":
						ns.brutessh(target.server.hostname);
						break;
					case "FTPCrack.exe":
						ns.ftpcrack(target.server.hostname);
						break;
					case "relaySMTP.exe":
						ns.relaysmtp(target.server.hostname);
						break;
					case "HTTPWorm.exe":
						ns.httpworm(target.server.hostname);
						break;
					case "SQLInject.exe":
						ns.sqlinject(target.server.hostname);
						break;
				}
			}
		}
		if ((target.server.numOpenPortsRequired && target.server.openPortCount) && 
			target.server.numOpenPortsRequired <= target.server.openPortCount) {
			ns.nuke(target.server.hostname);
		}
	}

	private calculatePool(): number{
		const validTargets = this.targets.filter(target => target.server.hasAdminRights);
		return validTargets.length;
	}

	private execute(ns: NS, target: Target) {
		let threads:number;
		let pid:number;
		switch (target.state) {
			case State.H:
				if (target.pid !== -1) {
					if (!ns.getRunningScript(target.pid)?.filename.includes("hack")) {
						this.killTarget(ns, target);
					} else {
						return;
					}
				}
				threads = this.calculateThreads(ns, Payloads.h, target);
				if (threads <= 0) return;
				pid = ns.run(Payloads.h, threads, target.server.hostname);
				if (pid > 0) {
					target.pid = pid;
				}
				return;
			case State.W:
				if (target.pid !== -1) {
					if (!ns.getRunningScript(target.pid)?.filename.includes("weaken")) {
						this.killTarget(ns, target);
					} else {
						return;
					}
				}
				threads = this.calculateThreads(ns, Payloads.w, target);
				if (threads <= 0) return;
				pid = ns.run(Payloads.w, threads, target.server.hostname);
				if (pid > 0) {
					target.pid = pid;
				}
				return;
			case State.G:
				if (target.pid !== -1) {
					if (!ns.getRunningScript(target.pid)?.filename.includes("grow")) {
						this.killTarget(ns, target);
					} else {
						return;
					}
				}
				threads = this.calculateThreads(ns, Payloads.g, target);
				if (threads <= 0) return;
				pid = ns.run(Payloads.g, threads, target.server.hostname);
				if (pid > 0) {
					target.pid = pid;
				}
				return;
			case State.R:
				this.attemptRoot(ns, target);
			default:
				return;
		}
	}

	public run(ns: NS) {
		this.refresh(ns);
		for (const target of this.targets) {
			this.evaluateState(target);
			this.execute(ns,target); 
		}
	}

	public output() {
		let output = "";
		let state:string;
		for (const target of this.targets) {
			switch (target.state) {
				case State.H:
					state = colorize("w", 0,100,255);
					break;
				case State.W:
					state = colorize("WEAK", 255,100,255);
					break;
				case State.G:
					state = colorize("GROW", 0,255,100);
					break;
				case State.R:
					state = colorize("ROOT", 255,100,0);
					break;
				case State.I:
					state = colorize("INIT", 255,50,50);
					break;
			}
			output += `${target.server.hostname}: ${state}\n`;
		}
		return output.trim();
	}

}