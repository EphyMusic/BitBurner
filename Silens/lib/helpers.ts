export function colorize(text:string, r:number, g:number, b:number): string {
	const clampByte = (n:number) => Math.max(0, Math.min(255, Math.round(n)));
	return `\x1b[38;2;${clampByte(r)};${clampByte(g)};${clampByte(b)}m${text}\x1b[0m`;
}

export type PasswordClue = { target:string, chars:[string, string], source:string, file:string };

export function parsePasswordClue(text:string, source:string, file:string): PasswordClue | undefined {
	const match = /^The password for (.+?) contains ([\s\S]) and ([\s\S])$/.exec(text);
	if (!match) return undefined;
	return { target: match[1], chars: [match[2], match[3]], source, file };
}

export function isPasswordClue(value:unknown): value is PasswordClue {
	return typeof value === "object" && value !== null &&
		"target" in value && typeof value.target === "string" && value.target.length > 0 &&
		"source" in value && typeof value.source === "string" && value.source.length > 0 &&
		"file" in value && typeof value.file === "string" && value.file.length > 0 &&
		"chars" in value && Array.isArray(value.chars) && value.chars.length === 2 &&
		value.chars.every((char:unknown) => typeof char === "string" && char.length === 1);
}

export function prioritizeClueCandidates(candidates:string[], clues:PasswordClue[]): string[] {
	const matches = (candidate:string, { chars: [first, second] }:PasswordClue) =>
		candidate.includes(first) && (first !== second
			? candidate.includes(second)
			: candidate.length === 1 || candidate.indexOf(first) !== candidate.lastIndexOf(first));
	return candidates
		.map((candidate, index) => ({ candidate, index, score: clues.filter((clue) => matches(candidate, clue)).length }))
		.sort((a, b) => b.score - a.score || a.index - b.index)
		.map(({ candidate }) => candidate);
}

export function getCandidates(message:string, length:number): Iterable<string> {
	const usefulMessage = message
		.replace(/\bdivisible\s+by\s+1\b/gi, "")
		.replace(/\bnumber\s+between\s+\d+\s+and\s+\d+\b/gi, "");
	const numbers = usefulMessage.match(/\d+/g) ?? [];

	if (numbers.length === 1) {return numbers[0].length === length ? numbers: [];}

	return combinations(numbers.join("").split(""),length);
}

export function getRomanNumeralCandidates(message:string, length:number): string[] {
	const numerals:string[] = [];
	const trimmed = message.trim();
	if (/^(?:[MDCLXVI]+|nulla)$/i.test(trimmed)) numerals.push(trimmed);
	for (const match of message.matchAll(/['"`]([MDCLXVI]+|nulla)['"`]|\b(?:password\s+is|roman\s+numeral(?:\s+is)?)[\s:]+([MDCLXVI]+|nulla)\b/gi)) {
		numerals.push(match[1] ?? match[2]);
	}
	const candidates = new Set<string>();

	for (const numeral of numerals) {
		if (!isRomanNumeral(numeral)) continue;
		const candidate = decodeNumerals(numeral);
		if (candidate.length === length) candidates.add(candidate);
	}

	return [...candidates];
}

export function getRomanRange(message:string): [number, number] | undefined {
	const match = message.match(/\bbetween\s+['"]([MDCLXVI]+|nulla)['"]\s+and\s+['"]([MDCLXVI]+|nulla)['"]/i);
	if (!match || !isRomanNumeral(match[1]) || !isRomanNumeral(match[2])) return undefined;
	return [Number(decodeNumerals(match[1])), Number(decodeNumerals(match[2]))];
}

export function getNumericRange(message:string, length:number): [number, number] | undefined {
	const match = message.match(/\bbetween\s+(\d+)\s+and\s+(\d+)\b/i);
	if (!match || length < 1 || length > 15) return undefined;
	const low = Math.max(Number(match[1]), length === 1 ? 0 : 10 ** (length - 1));
	const high = Math.min(Number(match[2]), 10 ** length - 1);
	return Number.isSafeInteger(low) && Number.isSafeInteger(high) && low <= high ? [low, high] : undefined;
}

export function* primesWithLength(length:number): Generator<string> {
	const low = length === 1 ? 2 : 10 ** (length - 1);
	for (let candidate = low; candidate < 10 ** length; candidate++) {
		let prime = true;
		for (let divisor = 2; divisor * divisor <= candidate; divisor++) {
			if (candidate % divisor === 0) { prime = false; break; }
		}
		if (prime) yield String(candidate);
	}
}

const BASE_DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

// Mirrors the game's parseBaseNNumberString; fractional bases are possible, so the result is rounded.
export function getBaseConversionCandidate(data:string, hint:string, length:number): string | undefined {
	const match = data.match(/^\s*(\d+(?:\.\d+)?)\s*,\s*([0-9A-Z]+(?:\.[0-9A-Z]+)?)\s*$/i)
		?? hint.match(/\bbase\s+(\d+(?:\.\d+)?)\s+number\s+([0-9A-Z]+(?:\.[0-9A-Z]+)?)\s+in\s+base\s+10/i);
	if (!match) return undefined;
	const base = Number(match[1]);
	const encoded = match[2].toUpperCase();
	if (!(base > 1)) return undefined;

	let place = encoded.split(".")[0].length - 1;
	let value = 0;
	for (const char of encoded) {
		if (char === ".") continue;
		value += BASE_DIGITS.indexOf(char) * base ** place;
		place--;
	}
	const candidate = String(Math.round(value));
	return candidate.length === length ? candidate : undefined;
}

const DIGITS = "0123456789";
const LETTERS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";

export function getLockAlphabet(format:string): string | undefined {
	switch (format) {
		case "numeric": return DIGITS;
		case "alphabetic": return LETTERS;
		case "alphanumeric": return DIGITS + LETTERS;
		case "ASCII": return DIGITS + LETTERS + "!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~";
		default: return undefined;
	}
}

export type MastermindFeedback = { guess:string, exact:number };

export function getMastermindCandidate(counts:ReadonlyMap<string, number>, feedback:readonly MastermindFeedback[],
	failed:ReadonlySet<string>): string | undefined {
	const chars = [...counts.keys()];
	const remaining = chars.map((char) => counts.get(char)!);
	const length = remaining.reduce((sum, count) => sum + count, 0);
	const matches = feedback.map(() => 0);
	const suffixCounts = feedback.map(({ guess }) => {
		const suffix = Array.from({ length: length + 1 }, () => chars.map(() => 0));
		for (let position = length - 1; position >= 0; position--) {
			suffix[position] = [...suffix[position + 1]];
			const index = chars.indexOf(guess[position]);
			if (index !== -1) suffix[position][index]++;
		}
		return suffix;
	});

	function search(prefix:string): string | undefined {
		const position = prefix.length;
		if (position === length) return failed.has(prefix) ? undefined : prefix;
		for (let index = 0; index < chars.length; index++) {
			if (remaining[index] === 0) continue;
			const char = chars[index];
			remaining[index]--;
			let possible = true;
			for (let i = 0; i < feedback.length; i++) {
				if (feedback[i].guess[position] === char) matches[i]++;
				const maxExtra = remaining.reduce((sum, count, j) =>
					sum + Math.min(count, suffixCounts[i][position + 1][j]), 0);
				if (matches[i] > feedback[i].exact || matches[i] + maxExtra < feedback[i].exact) possible = false;
			}
			const candidate = possible ? search(prefix + char) : undefined;
			for (let i = 0; i < feedback.length; i++) {
				if (feedback[i].guess[position] === char) matches[i]--;
			}
			remaining[index]++;
			if (candidate !== undefined) return candidate;
		}
	}

	return search("");
}

export function* permutations(value:string): Generator<string> {
	const counts = new Map<string, number>();
	for (const char of value) counts.set(char, (counts.get(char) ?? 0) + 1);

	function* build(prefix:string): Generator<string> {
		if (prefix.length === value.length) {
			yield prefix;
			return;
		}
		for (const [char, count] of counts) {
			if (count === 0) continue;
			counts.set(char, count - 1);
			yield* build(prefix + char);
			counts.set(char, count);
		}
	}

	yield* build("");
}

export function getAuthFeedback(logs:string[], password:string): string | undefined {
	for (const line of logs) {
		if (!line.trimStart().startsWith("{")) continue;
		try {
			const parsed:unknown = JSON.parse(line);
			if (typeof parsed !== "object" || parsed === null) continue;
			const entry = "message" in parsed && typeof parsed.message === "object" && parsed.message !== null
				? parsed.message : parsed;
			if (!("code" in entry) || entry.code !== 401 ||
				!("passwordAttempted" in entry) || entry.passwordAttempted !== password) continue;
			if ("data" in entry && typeof entry.data === "string") return entry.data;
			if ("message" in entry && typeof entry.message === "string") return entry.message;
		} catch (error) {
			if (!(error instanceof SyntaxError)) throw error;
		}
	}
	return undefined;
}

function isRomanNumeral(numeral:string): boolean {
	if (numeral.toLowerCase() === "nulla") return true;
	return numeral.length > 0 &&
		/^M*(?:CM|CD|D?C{0,3})(?:XC|XL|L?X{0,3})(?:IX|IV|V?I{0,3})$/i.test(numeral);
}

export function* combinations(digits:string[],len:number):Generator<string> {
	const uniqueDigits = [...new Set(digits)]
	function* build(prefix:string): Generator<string> {
		if (prefix.length == len) {
			yield prefix;
			return;
		}

		for (const digit of uniqueDigits) {
			yield* build(prefix + digit);
		}
	}

	yield* build("")
}

export function decodeNumerals(numerals:string): string {
	if (numerals.toLowerCase() === "nulla") return "0";
	const romanToDigit: Record<string, number> = {
		I: 1,
		V: 5,
		X: 10,
		L: 50,
		C: 100,
		D: 500,
		M: 1000
	};

	let result = 0;
	let prev = 0;
	for (let i = numerals.length - 1; i >= 0; i--) {
		const current = romanToDigit[numerals[i].toUpperCase()] ?? 0;
		if (current < prev) {
			result -= current;
		} else {
			result += current;
		}
		prev = current;
	}
	return result.toString();
}

export function percentBar(percentage: number, length: number = 20): string {
	const filledLength = Math.round(length * percentage);
	const emptyLength = length - filledLength;
	return `[${"█".repeat(filledLength)}${" ".repeat(emptyLength)}] ${Math.round(percentage * 100)}%`;
}