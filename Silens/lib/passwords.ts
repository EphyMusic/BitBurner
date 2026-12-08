export function passwordFile(server:string): string {
	const name = encodeURIComponent(server).replace(/[!'*]/g, (char) =>
		`%${char.charCodeAt(0).toString(16).toUpperCase()}`);
	return `/Silens/passwords/${name}.txt`;
}

export function parseSavedPassword(text:string, server:string): string | undefined {
	let saved:unknown;
	try {
		saved = JSON.parse(text);
	} catch (error) {
		if (!(error instanceof SyntaxError)) throw error;
		return undefined;
	}
	if (typeof saved !== "object" || saved === null ||
		!("host" in saved) || saved.host !== server ||
		!("password" in saved) || typeof saved.password !== "string") return undefined;
	return saved.password;
}
