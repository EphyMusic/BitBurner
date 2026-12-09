import { combinations, getAuthFeedback, getBaseConversionCandidate, getCandidates, getLockAlphabet, getMastermindCandidate, getNumericRange, getRomanNumeralCandidates, getRomanRange, isPasswordClue, primesWithLength, parsePasswordClue, permutations, prioritizeClueCandidates, percentBar } from "./helpers.ts";
import type { MastermindFeedback, PasswordClue } from "./helpers.ts";
import { Buffer, HEARTBEAT_PORT, LOG_PORT, STATUS_FILE, writeHeartbeatPort } from "./buffer.ts";
import type { CrawlerStatus } from "./buffer.ts";
import { parseSavedPassword, passwordFile } from "./passwords.ts";

type AttmptResult = "success" | "wrong" | "retry";
type CandidateResult = "success" | "retry" | "exhausted" | "limit";
type MastermindState = { next:number, found:number, counts:Map<string, number>, feedback:MastermindFeedback[] };
type SpiceLevelState = { guess:string[], score?:number, position:number, next:number };
type LabDirection = "north" | "east" | "south" | "west";
type LabyrinthReport = {
	success: true;
	coords: [number, number];
	north: boolean;
	east: boolean;
	south: boolean;
	west: boolean;
};
type LabyrinthState = { visited:Set<string>, path:string[], pathDirections:LabDirection[] };
type ServerState = {
	signature: string;
	model: string;
	failed: Set<string>;
	digits: Set<string>;
	authFeedback?: { candidate:string, value:string };
	password?: string;
	range?: [number, number];
	factor?: { product:number, divisor:number };
	lock?: { chars:(string | undefined)[], next:number };
	mastermind?: MastermindState;
	spiceLevel?: SpiceLevelState;
	labyrinth?: LabyrinthState;
};

const MAX_ATTMPTS = 64;
const PRIME_FIRST_MAX_LENGTH = 4;
const CHARISMA_RETRY_DELAY = 5 * 60 * 1000;
const CLUE_FILE = "/Silens/password-hints.txt";
const LAB_DIRECTIONS:LabDirection[] = ["north", "east", "south", "west"];
const LAB_MOVES:Record<LabDirection, { dx:number, dy:number, opposite:LabDirection }> = {
	north: { dx: 0, dy: -2, opposite: "south" },
	east: { dx: 2, dy: 0, opposite: "west" },
	south: { dx: 0, dy: 2, opposite: "north" },
	west: { dx: -2, dy: 0, opposite: "east" },
};

function isLabyrinthReport(value:unknown): value is LabyrinthReport {
	return typeof value === "object" && value !== null &&
		"success" in value && value.success === true &&
		"coords" in value && Array.isArray(value.coords) && value.coords.length === 2 &&
		value.coords.every((coord:unknown) => typeof coord === "number" && Number.isSafeInteger(coord)) &&
		LAB_DIRECTIONS.every((direction) => direction in value && typeof value[direction] === "boolean");
}

function getSpiceScore(feedback:string, length:number): number | undefined {
	const [peppers, reportedLength, ...extra] = feedback.split("/");
	if (extra.length || reportedLength !== String(length) || !peppers) return undefined;
	if (peppers === "0") return 0;
	if (peppers.split("🌶️").join("") !== "") return undefined;
	const score = peppers.split("🌶️").length - 1;
	return score <= length ? score : undefined;
}

function formatCacheReward(result:CacheResult): string {
	const rewards:string[] = [];
	if (result.money !== undefined) rewards.push(`$${result.money.toLocaleString("en-US")}`);
	if (result.programName) rewards.push(`Program: ${result.programName}`);
	if (result.stockSymbol && result.stockShares !== undefined) rewards.push(`${result.stockShares.toLocaleString("en-US")} shares of ${result.stockSymbol}`);
	if (result.wseAccount) rewards.push("WSE account");
	if (result.tixApiAccess) rewards.push("TIX API access");
	if (result.fourSigmaData) rewards.push("4S Market Data");
	if (result.augmentationName) rewards.push(`Augmentation: ${result.augmentationName}`);
	if (result.dataFilePaths?.length) rewards.push(`Data: ${result.dataFilePaths.join(", ")}`);
	if (result.contractFilePaths?.length) rewards.push(`Contracts: ${result.contractFilePaths.join(", ")}`);
	if (result.karmaLoss) rewards.push(`Karma lost: ${result.karmaLoss}`);
	return rewards.join("; ") || result.message || "No reward details reported";
}

export class DarkServer {
    public password: string | number = ""
	private states = new Map<string, ServerState>()
	private charismaRetryAt = new Map<string, number>()
	private connectionDepths = new Map<string, number>()
	private clueFiles = new Map<string, string>()
	private reportedConnections = false
	private dashboardActive = false
	private statusTime = 0
	private statusWriteFailed = false
	private activity: CrawlerStatus["activity"] = null
	public errors: string[] = []
	private buffer: Buffer = new Buffer()
    private constructor(
    public server: Server & { isOnline: boolean },
    public nearby: string[],
    public details: DarknetServerDetails,
	public from: string = "home",
	public script: string[] = [],
  ) {}

  static create(ns: NS,from:string,script:string[]): DarkServer | undefined {
    const server = ns.getServer(ns.getHostname()) as Server & { isOnline: boolean };
    if (server.isOnline !== true) return undefined;

    return new DarkServer(
      server,
      ns.dnet.probe(),
      ns.dnet.getServerDetails(server.hostname),
	  from,
	  script,
    );
  }

    private refresh(ns:NS) {
        this.server = ns.getServer(ns.getHostname()) as Server & { isOnline: boolean }
		const nearby = ns.dnet.probe()
		const details = ns.dnet.getServerDetails(this.server.hostname)
		this.reportConnections(ns, nearby, details)
		this.nearby = nearby
		for (const server of this.states.keys()) {
			if (!this.nearby.includes(server)) this.states.delete(server)
		}
		for (const [server, retryAt] of this.charismaRetryAt) {
			if (Date.now() >= retryAt) this.charismaRetryAt.delete(server)
		}
		this.details = details
		this.publishStatus(ns)
    }

	private publishStatus(ns:NS): void {
		if (!this.dashboardActive) return;
		this.statusTime = Math.max(Date.now(), this.statusTime + 1);
		const status:CrawlerStatus = {
			type: "silens-status", host: this.server.hostname, pid: ns.pid, time: this.statusTime,
			depth: this.details.depth, nearby: this.nearby.length, activity: this.activity,
		};
		ns.write(STATUS_FILE, JSON.stringify(status), "w");
		if (!ns.port.tryWrite(LOG_PORT, status)) {
			if (!this.statusWriteFailed) ns.print(`Dashboard status port ${LOG_PORT} is full; heartbeat will retry.`);
			this.statusWriteFailed = true;
		} else {
			this.statusWriteFailed = false;
		}
	}

	private reportConnections(ns:NS, nearby:string[], details:DarknetServerDetails): void {
		const current = new Set(nearby)
		const previous = new Set(this.nearby)

		if (!this.reportedConnections) {
			this.buffer.push(`Initial connections: ${nearby.length ? nearby.join(", ") : "(none)"}`)
		} else {
			if (details.depth !== this.details.depth) {
				this.buffer.push(`This server moved: depth ${this.details.depth} -> ${details.depth}`)
			}
			for (const server of current) {
				if (!previous.has(server)) this.buffer.push(`Connection added: ${server}`)
			}
			for (const server of previous) {
				if (!current.has(server)) {
					this.buffer.push(`Connection lost: ${server}`)
					this.connectionDepths.delete(server)
				}
			}
		}
		for (const server of current) {
			const target = ns.dnet.getServerDetails(server)
			const oldDepth = this.connectionDepths.get(server)
			if (target.isOnline) {
				if (oldDepth !== undefined && target.depth !== oldDepth) {
					this.buffer.push(`${server} moved: depth ${oldDepth} -> ${target.depth}`)
				}
				this.connectionDepths.set(server, target.depth)
			} else {
				this.connectionDepths.delete(server)
			}
		}
		this.reportedConnections = true
	}

    private async discoverPass(ns:NS,server:string):Promise<boolean> {
		const details = ns.dnet.getServerDetails(server);
		if (!details.isOnline || !details.isConnectedToCurrentServer) {
			this.states.delete(server);
			this.buffer.push(details.isOnline
				? `Connection lost: ${server} is still online; a server moved or the link changed`
				: `${server} went offline`);
			return false;
		}
		let state = this.getState(server, details);
		if (details.hasSession) {
			if (state.password !== undefined) this.password = state.password;
			return true;
		}
		const retryAt = this.charismaRetryAt.get(server);
		const coolingDown = retryAt !== undefined && Date.now() < retryAt;
		if (retryAt !== undefined && !coolingDown) this.charismaRetryAt.delete(server);
		if (state.password === undefined) {
			const cached = this.readPassword(ns, server);
			if (cached === false) return false;
			if (cached !== undefined && !state.failed.has(cached)) state.password = cached;
		}
		if (state.password !== undefined) {
			const result = await this.restoreSession(ns, server, state.password, state, !coolingDown);
			if (result !== "wrong") return result === "success";
			const rejected = state.password;
			this.states.delete(server);
			state = this.getState(server, details);
			state.failed.add(rejected);
		}
		if (coolingDown) return false;
		this.buffer.push(`${server}: solving ${details.modelId}`);
		return this.solvePassword(ns, server, details, state);
    }

	private async restoreSession(ns:NS, server:string, password:string, state:ServerState, allowAuthentication = true): Promise<AttmptResult> {
		if (password.length <= 100) {
			const session = ns.dnet.connectToSession(server, password);
			if (session.success) {
				state.password = password;
				this.password = password;
				this.buffer.push(`${server}: restored session`);
				return "success";
			}
			if (session.code !== 401) {
				this.reportRequestFailure(ns, server, `Failed to restore session: ${session.code} ${session.message}`, session.code);
				return "retry";
			}
		}
		return allowAuthentication ? this.authenticateCandidate(ns, server, password, state) : "retry";
	}

	private readPassword(ns:NS, server:string): string | undefined | false {
		const file = passwordFile(server);
		if (!ns.fileExists(file, "home")) return undefined;
		if (ns.getHostname() !== "home" && !ns.scp(file, ns.getHostname(), "home")) {
			this.reportFailure(ns, server, "Failed to copy saved password from home");
			return false;
		}
		const saved = parseSavedPassword(ns.read(file), server);
		if (saved === undefined) {
			this.reportFailure(ns, server, "Invalid saved password file");
			return undefined;
		}
		return saved;
	}

	private savePassword(ns:NS, server:string, password:string): void {
		const file = passwordFile(server);
		ns.write(file, JSON.stringify({ host: server, password }), "w");
		if (ns.getHostname() !== "home" && !ns.scp(file, "home")) {
			this.reportFailure(ns, server, "Failed to save password to home");
		}
	}

	private readClues(ns:NS): PasswordClue[] | undefined {
		if (!ns.fileExists(CLUE_FILE, "home")) return [];
		if (ns.getHostname() !== "home" && !ns.scp(CLUE_FILE, ns.getHostname(), "home")) {
			this.reportFailure(ns, "home", "Failed to copy password clues");
			return undefined;
		}
		let clues:unknown;
		try {
			clues = JSON.parse(ns.read(CLUE_FILE));
		} catch (error) {
			if (!(error instanceof SyntaxError)) throw error;
			this.reportFailure(ns, "home", "Invalid password clue file");
			return undefined;
		}
		if (!Array.isArray(clues) || !clues.every(isPasswordClue)) {
			this.reportFailure(ns, "home", "Invalid password clue file");
			return undefined;
		}
		return clues;
	}

	private collectClues(ns:NS): void {
		const source = ns.getHostname();
		const changed: { file:string, text:string, clue:PasswordClue }[] = [];
		for (const file of ns.ls()) {
			if (!file.endsWith(".data.txt")) continue;
			const text = ns.read(file);
			if (this.clueFiles.get(file) === text) continue;
			const clue = parsePasswordClue(text, source, file);
			if (clue) changed.push({ file, text, clue });
			else this.clueFiles.set(file, text);
		}
		if (!changed.length) return;
		const clues = this.readClues(ns);
		if (!clues) return;
		const added:PasswordClue[] = [];
		for (const { clue } of changed) {
			if (clues.some((existing) => existing.target === clue.target && existing.source === clue.source &&
				existing.file === clue.file && existing.chars[0] === clue.chars[0] && existing.chars[1] === clue.chars[1])) continue;
			clues.push(clue);
			added.push(clue);
		}
		if (added.length) {
			ns.write(CLUE_FILE, JSON.stringify(clues), "w");
			if (source !== "home" && !ns.scp(CLUE_FILE, "home")) {
				this.reportFailure(ns, "home", "Failed to save password clues");
				return;
			}
			for (const clue of added) {
				this.buffer.push(`Password clue for ${clue.target}: contains ${clue.chars[0]} and ${clue.chars[1]} (${source}/${clue.file})`);
			}
		}
		for (const { file, text } of changed) this.clueFiles.set(file, text);
	}

	private getState(server:string, details:DarknetServerDetails): ServerState {
		const signature = JSON.stringify([details.modelId, details.passwordFormat, details.passwordLength, details.passwordHint, details.data]);
		let state = this.states.get(server);
		if (!state || state.signature !== signature) {
			state = { signature, model: details.modelId, failed: new Set<string>(), digits: new Set<string>() };
			this.states.set(server, state);
		}
		return state;
	}

	private async solvePassword(ns:NS, server:string, details:DarknetServerDetails, state:ServerState): Promise<boolean> {
		const { modelId, passwordLength:length, passwordHint:hint, data } = details;
		if (!Number.isInteger(length) || length < 0) return this.reportFailure(ns, server, `Invalid password length ${length}`);
		if (length === 0) return (await this.tryCandidates(ns, server, [""], state)) === "success";

		switch (modelId) {
			case "ZeroLogon":
				return false;
			case "(The Labyrinth)":
				return this.solveLabyrinth(ns, server, state);
			case "DeskMemo_3.1":
				return (await this.tryCandidates(ns, server, getCandidates(hint, length), state)) === "success";
			case "CloudBlare(tm)": {
				const digits = (data.match(/\d/g) ?? []).join("");
				if (digits.length !== length) return this.reportFailure(ns, server, "CAPTCHA data does not match password length");
				return (await this.tryCandidates(ns, server, [digits], state)) === "success";
			}
			case "FreshInstall_1.0":
				return (await this.tryCandidates(ns, server, this.prioritizeClues(ns, server, ["admin", "password", "0000", "12345"].filter(value => value.length === length)), state)) === "success";
			case "Laika4":
				return (await this.tryCandidates(ns, server, this.prioritizeClues(ns, server, ["fido", "spot", "rover", "max"].filter(value => value.length === length)), state)) === "success";
			case "PHP 5.4": {
				const digits = data || (hint.match(/\d+/g) ?? []).at(-1) || "";
				if (!/^\d+$/.test(digits) || digits.length !== length) {
					return this.reportFailure(ns, server, "Invalid sorted password data");
				}
				return (await this.tryCandidates(ns, server, permutations(digits), state)) === "success";
			}
			case "BellaCuore": {
				const range = getRomanRange(hint);
				if (range) return this.solveRange(ns, server, state, range, true);
				const candidates = getRomanNumeralCandidates(data || hint, length);
				if (candidates.length === 0) return this.reportFailure(ns, server, "Invalid Roman numeral hint");
				return (await this.tryCandidates(ns, server, candidates, state)) === "success";
			}
			case "AccountsManager_4.2": {
				const range = getNumericRange(hint, length);
				if (!range) return this.reportFailure(ns, server, "Invalid numeric range hint");
				return this.solveRange(ns, server, state, range, false);
			}
			case "Factori-Os":
				return this.solveDivisibility(ns, server, state, length);
			case "OctantVoxel": {
				const candidate = getBaseConversionCandidate(data, hint, length);
				if (!candidate) return this.reportFailure(ns, server, "Invalid base conversion hint");
				return (await this.tryCandidates(ns, server, [candidate], state)) === "success";
			}
			case "Pr0verFl0":
				return (await this.tryCandidates(ns, server, ["a".repeat(length * 2)], state)) === "success";
			case "NIL":
				return this.sequentialLockBreak(ns, server, length, details.passwordFormat, state);
			case "DeepGreen":
				return this.solveMastermind(ns, server, length, details.passwordFormat, state);
			case "RateMyPix.Auth":
				return this.solveSpiceLevel(ns, server, length, details.passwordFormat, state);
			default:
				if (details.passwordFormat === "numeric") {
					const clues = this.readClues(ns)?.filter((clue) => clue.target === server) ?? [];
					for (const clue of clues) {
						for (const char of clue.chars) if (/^\d$/.test(char)) state.digits.add(char);
					}
					if (length <= 2) {
						const candidates = clues.flatMap(({ chars }) =>
							chars.every((char) => /^\d$/.test(char)) && (length === 2 || chars[0] === chars[1])
								? [...permutations(chars.join("").slice(0, length))] : []);
						const result = await this.tryCandidates(ns, server, candidates, state);
						if (result !== "exhausted") return result === "success";
					}
					return this.solveNumericFallback(ns, server, hint, length, state);
				}
				return this.reportFailure(ns, server, `Unsupported model ${modelId}`);
		}
	}

	private prioritizeClues(ns:NS, server:string, candidates:string[]): string[] {
		const clues = this.readClues(ns);
		return clues ? prioritizeClueCandidates(candidates, clues.filter((clue) => clue.target === server)) : candidates;
	}

	private async authenticate(ns:NS, server:string, candidate:string, state:ServerState): Promise<AttmptResult> {
		state.authFeedback = undefined;
		const details = ns.dnet.getServerDetails(server);
		if (details.hasSession) {
			if (state.password !== undefined) this.password = state.password;
			return "success";
		}
		const saved = this.readPassword(ns, server);
		if (saved === false) return "retry";
		if (saved !== undefined && !state.failed.has(saved)) {
			const result = await this.restoreSession(ns, server, saved, state);
			if (result !== "wrong") return result;
			state.failed.add(saved);
			if (saved === candidate) return "wrong";
		}
		return this.authenticateCandidate(ns, server, candidate, state);
	}

	private async authenticateCandidate(ns:NS, server:string, candidate:string, state:ServerState): Promise<AttmptResult> {
		for (let retry = 0; retry < 3; retry++) {
			this.buffer.push(`${server}: trying ${candidate}`);
			this.activity = { target: server, model: state.model, attmpt: candidate };
			this.publishStatus(ns);
			let result:Awaited<ReturnType<NS["dnet"]["authenticate"]>>;
			try {
				result = await ns.dnet.authenticate(server, candidate);
			} finally {
				this.activity = null;
				this.publishStatus(ns);
			}
			if (result.success) {
				const password = state.model === "(The Labyrinth)" && typeof result.data === "string"
					? result.data
					: candidate;
				state.authFeedback = undefined;
				state.password = password;
				this.password = password;
				this.savePassword(ns, server, password);
				this.buffer.push(`${server}: authentication succeeded`);
				return "success";
			}
			if (result.code === 401) {
				state.authFeedback = typeof result.data === "string"
					? { candidate, value: result.data }
					: undefined;
				this.buffer.push(`${server}: candidate rejected`);
				return "wrong";
			}
			if (result.code !== 408 || retry === 2) {
				this.reportRequestFailure(ns, server, `Authentication failed: ${result.code} ${result.message}`, result.code);
				return "retry";
			}
			this.buffer.push(`${server}: authentication timed out; retrying`);
		}
		return "retry";
	}

	private async tryCandidates(ns:NS, server:string, candidates:Iterable<string>, state:ServerState): Promise<CandidateResult> {
		let attmpts = 0;
		for (const candidate of candidates) {
			if (state.failed.has(candidate)) continue;
			if (attmpts++ >= MAX_ATTMPTS) return "limit";
			const result = await this.authenticate(ns, server, candidate, state);
			if (result === "success" || result === "retry") return result;
			state.failed.add(candidate);
		}
		return "exhausted";
	}

	private async getFeedback(ns:NS, server:string, candidate:string, state:ServerState): Promise<string | undefined> {
		const authFeedback = state.authFeedback;
		state.authFeedback = undefined;
		if (authFeedback?.candidate === candidate) {
			this.buffer.push(`${server}: feedback ${authFeedback.value}`);
			return authFeedback.value;
		}
		this.buffer.push(`${server}: reading authentication feedback`);
		const result = await ns.dnet.heartbleed(server, { peek: true, logsToCapture: 10 });
		if (!result.success) {
			this.reportRequestFailure(ns, server, `Heartbleed failed: ${result.code} ${result.message}`, result.code);
			return undefined;
		}
		const feedback = getAuthFeedback(result.logs, candidate);
		if (feedback === undefined) this.reportFailure(ns, server, `No feedback for authentication on ${server}`);
		else this.buffer.push(`${server}: feedback ${feedback}`);
		return feedback;
	}

	private async solveRange(ns:NS, server:string, state:ServerState, initial:[number, number], roman:boolean): Promise<boolean> {
		state.range ??= initial;
		for (let count = 0; count < MAX_ATTMPTS && state.range[0] <= state.range[1]; count++) {
			const [low, high] = state.range;
			const candidate = String(low + Math.floor((high - low) / 2));
			const result = await this.authenticate(ns, server, candidate, state);
			if (result === "success") return true;
			if (result === "retry") return false;
			const feedback = await this.getFeedback(ns, server, candidate, state);
			if (feedback === undefined) return false;
			if (roman ? /PARUM BREVIS/i.test(feedback) : /\bhigher\b/i.test(feedback)) {
				state.range = [Number(candidate) + 1, high];
			} else if (roman ? /ALTUS NIMIS/i.test(feedback) : /\blower\b/i.test(feedback)) {
				state.range = [low, Number(candidate) - 1];
			} else {
				return this.reportFailure(ns, server, `Unrecognized range feedback: ${feedback}`);
			}
		}
		return false;
	}

	private async solveDivisibility(ns:NS, server:string, state:ServerState, length:number): Promise<boolean> {
		if (length < 1 || length > 15) return this.reportFailure(ns, server, `Unsupported numeric length ${length}`);
		if (length <= PRIME_FIRST_MAX_LENGTH) {
			const primes = await this.tryCandidates(ns, server, primesWithLength(length), state);
			if (primes !== "exhausted") return primes === "success";
		}
		const limit = 10 ** length - 1;
		const factor = state.factor ??= { product: 1, divisor: 1 };
		for (let count = 0; count < MAX_ATTMPTS && factor.divisor <= Math.floor(limit / factor.product); count++) {
			const candidate = String(factor.product * factor.divisor);
			const result = await this.authenticate(ns, server, candidate, state);
			if (result === "success") return true;
			if (result === "retry") return false;
			const feedback = await this.getFeedback(ns, server, candidate, state);
			if (feedback === undefined) return false;
			if (feedback === "true" && factor.divisor > 1) factor.product *= factor.divisor;
			else if (feedback !== "true" && feedback !== "false") {
				return this.reportFailure(ns, server, `Unrecognized divisibility feedback: ${feedback}`);
			}
			if (feedback === "false" || factor.divisor === 1) factor.divisor++;
		}
		return false;
	}

	private async solveNumericFallback(ns:NS, server:string, hint:string, length:number, state:ServerState): Promise<boolean> {
		const roman = await this.tryCandidates(ns, server, getRomanNumeralCandidates(hint, length), state);
		if (roman !== "exhausted") return roman === "success";
		const result = await this.tryCandidates(ns, server, getCandidates(hint, length), state);
		if (result !== "exhausted") return result === "success";
		this.buffer.push(`${server}: checking heartbleed logs`);
		const logs = await ns.dnet.heartbleed(server, { peek: true, logsToCapture: 10 });
		if (!logs.success) return this.reportRequestFailure(ns, server, `Heartbleed failed: ${logs.code} ${logs.message}`, logs.code);
		for (const message of logs.logs) {
			if (message.trimStart().startsWith("{")) continue;
			for (const digit of message.match(/\d/g) ?? []) state.digits.add(digit);
			const candidates = getRomanNumeralCandidates(message, length);
			const numbers = message.match(/\d+/g) ?? [];
			if (numbers.length === 1 && numbers[0].length === length) candidates.push(numbers[0]);
			const attmpt = await this.tryCandidates(ns, server, candidates, state);
			if (attmpt !== "exhausted") return attmpt === "success";
		}
		return (await this.tryCandidates(ns, server, combinations([...state.digits], length), state)) === "success";
	}

	private async solveSpiceLevel(ns:NS, server:string, length:number, format:string, state:ServerState): Promise<boolean> {
		const alphabet = getLockAlphabet(format);
		if (!alphabet) return this.reportFailure(ns, server, `Unsupported password format ${format}`);
		const puzzle:SpiceLevelState = state.spiceLevel ??= {
			guess: new Array<string>(length).fill(alphabet[0]),
			position: 0,
			next: 0,
		};

		for (let count = 0; count < MAX_ATTMPTS; count++) {
			const complete = puzzle.position >= length;
			let candidate:string;
			let testedChar:string | undefined;
			if (puzzle.score === undefined || complete) {
				candidate = puzzle.guess.join("");
			} else {
				while (puzzle.next < alphabet.length && alphabet[puzzle.next] === puzzle.guess[puzzle.position]) {
					puzzle.next++;
				}
				if (puzzle.next >= alphabet.length) {
					return this.reportFailure(ns, server, `No RateMyPix character matched position ${puzzle.position + 1}`);
				}
				testedChar = alphabet[puzzle.next];
				const attmpt = [...puzzle.guess];
				attmpt[puzzle.position] = testedChar;
				candidate = attmpt.join("");
			}

			const result = await this.authenticate(ns, server, candidate, state);
			if (result === "success") return true;
			if (result === "retry") return false;
			state.failed.add(candidate);
			if (complete) return this.reportFailure(ns, server, "RateMyPix rejected a fully matched password");

			const feedback = await this.getFeedback(ns, server, candidate, state);
			if (feedback === undefined) return false;
			const score = getSpiceScore(feedback, length);
			if (score === undefined) return this.reportFailure(ns, server, `Invalid RateMyPix feedback: ${feedback}`);
			if (score === length) return this.reportFailure(ns, server, "RateMyPix rejected a fully matched password");

			if (puzzle.score === undefined) {
				puzzle.score = score;
				continue;
			}
			const change = score - puzzle.score;
			if (Math.abs(change) > 1) {
				return this.reportFailure(ns, server, `Unexpected RateMyPix score change: ${puzzle.score} -> ${score}`);
			}
			if (change > 0) {
				if (testedChar === undefined) return this.reportFailure(ns, server, "Missing RateMyPix test character");
				puzzle.guess[puzzle.position] = testedChar;
				puzzle.score = score;
				puzzle.position++;
				puzzle.next = 0;
			} else if (change < 0) {
				puzzle.position++;
				puzzle.next = 0;
			} else {
				puzzle.next++;
			}
		}
		return false;
	}

	private async solveLabyrinth(ns:NS, server:string, state:ServerState): Promise<boolean> {
		if (!ns.dnet.getServerDetails(server).isConnectedToCurrentServer) {
			return this.reportFailure(ns, server, "Labyrinth navigation requires a direct connection");
		}
		const maze:LabyrinthState = state.labyrinth ??= { visited: new Set(), path: [], pathDirections: [] };
		let reportResult = await ns.dnet.labreport();

		while (true) {
			if (!reportResult.success) return this.reportFailure(ns, server, `Labyrinth report failed: ${reportResult.message}`);
			if (!isLabyrinthReport(reportResult)) return this.reportFailure(ns, server, "Invalid labyrinth report");
			const report = reportResult;
			const [x, y] = report.coords;
			const currentKey = `${x},${y}`;
			if (maze.path.length === 0) maze.path.push(currentKey);
			else if (maze.path[maze.path.length - 1] !== currentKey) {
				return this.reportFailure(ns, server, `Unexpected labyrinth position ${currentKey}`);
			}
			maze.visited.add(currentKey);

			let direction = LAB_DIRECTIONS.find((candidate) => {
				if (!report[candidate]) return false;
				const move = LAB_MOVES[candidate];
				return !maze.visited.has(`${x + move.dx},${y + move.dy}`);
			});
			const backtracking = direction === undefined;
			if (backtracking) {
				if (maze.path.length <= 1) return this.reportFailure(ns, server, "Labyrinth exploration found no remaining paths");
				const lastDirection = maze.pathDirections[maze.pathDirections.length - 1];
				if (lastDirection === undefined) return this.reportFailure(ns, server, "Invalid labyrinth exploration path");
				direction = LAB_MOVES[lastDirection].opposite;
			}
			if (direction === undefined) return this.reportFailure(ns, server, "No labyrinth direction selected");

			const move = LAB_MOVES[direction];
			const expectedKey = `${x + move.dx},${y + move.dy}`;
			const result = await this.authenticate(ns, server, direction, state);
			if (result === "success") {
				this.buffer.push(`${server}: labyrinth solved`);
				return true;
			}

			const nextReportResult = await ns.dnet.labreport();
			if (!nextReportResult.success) {
				return this.reportFailure(ns, server, `Labyrinth report failed: ${nextReportResult.message}`);
			}
			if (!isLabyrinthReport(nextReportResult)) return this.reportFailure(ns, server, "Invalid labyrinth report");
			const nextKey = `${nextReportResult.coords[0]},${nextReportResult.coords[1]}`;
			if (result === "retry" && nextKey === currentKey) return false;
			if (nextKey !== expectedKey) {
				return this.reportFailure(ns, server, `Labyrinth move ${direction} ended at ${nextKey}, expected ${expectedKey}`);
			}

			if (backtracking) {
				maze.path.pop();
				maze.pathDirections.pop();
			} else {
				maze.path.push(expectedKey);
				maze.pathDirections.push(direction);
			}
			reportResult = nextReportResult;
		}
	}

	private async solveMastermind(ns:NS, server:string, length:number, format:string, state:ServerState): Promise<boolean> {
		const alphabet = getLockAlphabet(format);
		if (!alphabet) return this.reportFailure(ns, server, `Unsupported password format ${format}`);
		const puzzle:MastermindState = state.mastermind ??= { next: 0, found: 0, counts: new Map(), feedback: [] };
		for (let count = 0; count < MAX_ATTMPTS; count++) {
			const probing = puzzle.found < length;
			if (probing && puzzle.next >= alphabet.length) {
				return this.reportFailure(ns, server, "Mastermind feedback did not account for every character");
			}
			const candidate = probing ? alphabet[puzzle.next].repeat(length)
				: getMastermindCandidate(puzzle.counts, puzzle.feedback, state.failed);
			if (candidate === undefined) return this.reportFailure(ns, server, "No password matches the Mastermind feedback");
			const result = await this.authenticate(ns, server, candidate, state);
			if (result === "success") return true;
			if (result === "retry") return false;
			const feedback = await this.getFeedback(ns, server, candidate, state);
			if (feedback === undefined) return false;
			const parsed = /^(\d+),(\d+)$/.exec(feedback);
			if (!parsed) return this.reportFailure(ns, server, `Unrecognized Mastermind feedback: ${feedback}`);
			const exact = Number(parsed[1]);
			const misplaced = Number(parsed[2]);
			if (exact >= length || exact + misplaced > length ||
				(probing ? misplaced !== 0 || puzzle.found + exact > length : exact + misplaced !== length)) {
				return this.reportFailure(ns, server, `Invalid Mastermind feedback: ${feedback}`);
			}
			if (probing) {
				if (exact) puzzle.counts.set(alphabet[puzzle.next], exact);
				puzzle.found += exact;
				puzzle.next++;
			} else {
				puzzle.feedback.push({ guess: candidate, exact });
			}
			state.failed.add(candidate);
		}
		return false;
	}

	private async sequentialLockBreak(ns:NS, server:string, length:number, format:string, state:ServerState): Promise<boolean> {
		const alphabet = getLockAlphabet(format);
		if (!alphabet) return this.reportFailure(ns, server, `Unsupported password format ${format}`);
		const lock = state.lock ??= { chars: new Array<string | undefined>(length).fill(undefined), next: 0 };
		for (let count = 0; count < MAX_ATTMPTS; count++) {
			const position = lock.chars.indexOf(undefined);
			if (position < 0) return this.reportFailure(ns, server, "Every position matched but authentication failed");
			if (lock.next >= alphabet.length) return this.reportFailure(ns, server, `No character matched position ${position + 1}`);
			const char = alphabet[lock.next];
			const candidate = lock.chars.map((known, index) => known ?? (index === position ? char : alphabet[0])).join("");
			const result = await this.authenticate(ns, server, candidate, state);
			if (result === "success") return true;
			if (result === "retry") return false;
			const feedback = await this.getFeedback(ns, server, candidate, state);
			if (feedback === undefined) return false;
			const answers = feedback.split(",");
			if (answers.length !== length || answers.some((answer) => answer !== "yes" && answer !== "yesn't")) {
				return this.reportFailure(ns, server, `Unrecognized lock feedback: ${feedback}`);
			}
			// Positions padded with the first character are checked on every guess, so any "yes" locks that position too.
			for (let index = 0; index < length; index++) {
				if (lock.chars[index] !== undefined || answers[index] !== "yes") continue;
				lock.chars[index] = candidate[index];
				this.buffer.push(`${server}: position ${index + 1} is ${candidate[index]}`);
			}
			// A new first unknown position already failed as the padding character, so its search resumes after it.
			if (lock.chars[position] !== undefined) lock.next = 1;
			else lock.next++;
		}
		return false;
	}

	private reportRequestFailure(ns:NS, server:string, message:string, code:DarknetResponseCode): false {
		if (code === 451) {
			this.charismaRetryAt.set(server, Date.now() + CHARISMA_RETRY_DELAY);
			message += "; retrying in 5 minutes";
		}
		return this.reportFailure(ns, server, message);
	}

	private reportFailure(ns:NS, server:string, message:string): false {
		const error = `${server}: ${message}`;
		if (!this.errors.includes(error)) {
			this.errors.push(error);
		}
		this.buffer.push(error);
		return false;
	}

	private async spread(ns:NS) {
		this.refresh(ns)
		if (this.nearby.length > 0) {
			for (const server of this.nearby) {
				if (this.script.length && ns.isRunning(this.script[0], server)) continue;
				if (!await this.discoverPass(ns,server)) continue;
				if (!this.script.length) {
					this.reportFailure(ns, server, "No script configured for deployment");
					continue;
				}
				if (ns.isRunning(this.script[0], server)) continue;
				if (!this.send(ns,this.script,server)) continue;
				let pid = ns.exec(this.script[0], server, { preventDuplicates: true });
				if (pid === 0 && ns.getScriptRam(this.script[0], server) > ns.getServerMaxRam(server) - ns.dnet.getBlockedRam(server)) {
					this.buffer.push(`${server}: reallocating blocked RAM`);
					if (await this.freeBlockedRam(ns, server)) {
						if (ns.isRunning(this.script[0], server)) continue;
						pid = ns.exec(this.script[0], server, { preventDuplicates: true });
					}
				}
				if (pid === 0) this.reportFailure(ns, server, "Failed to execute script");
				else this.buffer.push(`${server}: executed ${this.script[0]} (PID ${pid})`);
			}
		}
	}

	private send(ns:NS,script:string[],server:string) {
		ns.write("from.txt", ns.getHostname(), "w");
		const files = [...new Set([...script, "from.txt"])];
		if (ns.scp(files,server)) {
			this.buffer.push(`${server}: copied scripts`);
			return true
		}
		return this.reportFailure(ns, server, "Failed to copy scripts")
	}

	private openCaches(ns:NS) {
		for (const file of ns.ls()) {
			if (file.includes(".cache")) {
				const result = ns.dnet.openCache(file)
				if (result.success) this.buffer.push(`Opened cache ${file}: ${formatCacheReward(result)}`)
				else this.reportFailure(ns, ns.getHostname(), `Failed to open cache ${file}: ${result.message}`)
			}
		}
	}

	public getErrors(): string[] {
		return this.errors;
	}

	public getBuffer(): string[] {
		return this.buffer.getBuffer();
	}

	private async freeBlockedRam(ns:NS, server:string): Promise<boolean> {
		if (!ns.dnet.getServerDetails(server).isOnline) {
			return this.reportFailure(ns, server, "Cannot free RAM: server is offline");
		}
		let blockedRam = ns.dnet.getBlockedRam(server);
		if (blockedRam <= 0) {
			this.buffer.push(`${server}: RAM already unblocked`);
			return true;
		}
		const maxRam = ns.getServerMaxRam(server);
		if (maxRam <= 0 || blockedRam > maxRam) {
			return this.reportFailure(ns, server, "Cannot show blocked RAM: invalid server capacity");
		}
		this.buffer.push(`Freeing blocked RAM: ${percentBar(blockedRam / maxRam)} blocked (${server})`);
		while (blockedRam > 0) {
			const res = await ns.dnet.memoryReallocation(server);
			if (!res.success) {
				if (res.code === 454 && ns.dnet.getServerDetails(server).isOnline && ns.dnet.getBlockedRam(server) <= 0) {
					this.buffer.push(`${server}: RAM freed`);
					return true;
				}
				return this.reportFailure(ns, server, `Memory reallocation failed: ${res.code} ${res.message}`);
			}
			if (!ns.dnet.getServerDetails(server).isOnline) {
				return this.reportFailure(ns, server, "Memory reallocation stopped: server went offline");
			}
			const remaining = ns.dnet.getBlockedRam(server);
			if (remaining >= blockedRam) {
				return this.reportFailure(ns, server, "Memory reallocation made no progress");
			}
			blockedRam = remaining;
			this.buffer.push(`Freeing blocked RAM: ${percentBar(blockedRam / maxRam)} blocked (${server})`);
		}
		this.buffer.push(`${server}: RAM freed`);
		return true;
	}

	private async ensureHeartbeat(ns:NS): Promise<void> {
		const script = "Silens/heartbeat.ts";
		const host = this.server.hostname;
		if (ns.isRunning(script, host, host)) return;
		const pid = ns.exec(script, host, { preventDuplicates: true }, host);
		if (pid === 0) {
			if (ns.dnet.getBlockedRam(host) > 0) {
				const res = await ns.dnet.memoryReallocation(host);
				if (res.success) {
					const pid = ns.exec(script, host, { preventDuplicates: true }, host);
					if (pid == 0) this.reportFailure(ns, host, "Failed to start heartbeat");
					return;
				}
			}
		}
		else {
			this.buffer.push(`Heartbeat started (ID ${pid})`);
			const result = writeHeartbeatPort(ns, {
				type: "silens-heartbeat-start", host, id: pid, time: Date.now(),
			});
			if (result === "cleared") this.buffer.push(`Heartbeat port ${HEARTBEAT_PORT} was full; cleared queued messages`);
			else if (result === "full") this.reportFailure(ns, host, `Failed to register heartbeat: port ${HEARTBEAT_PORT} is full`);
		}
	}

	public async run(ns:NS) {
		this.buffer.setSender((entries, dropped) => ns.port.tryWrite(LOG_PORT, {
			type: "silens-log", host: ns.getHostname(), pid: ns.pid, entries, dropped,
		}))
		this.buffer.push(`Crawler started from ${this.from}`)
		this.dashboardActive = true
		this.refresh(ns)
		this.openCaches(ns)
		let timeStart = Date.now()
		while (true) {
			if (Date.now() - timeStart > 5000) {
				timeStart = Date.now()
				await this.ensureHeartbeat(ns)
				this.collectClues(ns)
				await this.spread(ns)
			}
			const phishing = await ns.dnet.phishingAttack()
			if (phishing.success) this.buffer.push(phishing.message)
			else if (phishing.code !== 455) this.reportFailure(ns, ns.getHostname(), `Phishing failed: ${phishing.code} ${phishing.message}`)
			this.openCaches(ns)
			this.buffer.flush()
			await ns.sleep(100)
		}
	}

}

