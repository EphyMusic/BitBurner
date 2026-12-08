import { DarkServer } from "Silens/lib/dServer";
const thisScript = [
	"Silens/silens.ts",
	"Silens/lib/dServer.ts",
	"Silens/lib/helpers.ts",
	"Silens/lib/buffer.ts",
	"Silens/lib/passwords.ts",
	"Silens/heartbeat.ts",
	"Silens/lib/lab.ts"
]
export async function main(ns:NS) {
	const from = ns.read("from.txt") || "darkweb"
	const self = DarkServer.create(ns,from,thisScript);
	if (self) {
		await self.run(ns)
	}
}