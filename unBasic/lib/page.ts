export async function main(ns: NS) {
	ns.ramOverride(1.6)
	const man = "Page: pages unBasic script." +
	"\nSwitch display page: -r for Root Page | -u for Unroot Page | -p for Proxy Page | -h for Hacknet Page" +
	"\nCommands: --set <serverHostname> <property:state|target> <value; state: HACK | GROW | USEPROXY, target: targetHostname>" + 
	"\n--read <serverHostname> <property>" +
	"\n--exit" +
	"\n--restart" +
	"\n--hnet" +
	"\n--dNet kill (stop scripts on heartbeat-equipped darknet servers)";
	const page = "/unBasic/cfg/page.txt"
	const cmd = "/unBasic/cfg/cmd.txt"
	if (ns.args.length === 0) {
		ns.tprint(man)
		ns.exit()
	}
	
	switch (ns.args[0]) {
		case "-r":
			ns.write(page,"ROOT", "w");
			ns.exit();

		case "-u":
			ns.write(page,"UNROOT", "w");
			ns.exit();

		case "-p":
			ns.write(page,"PROXY", "w");
			ns.exit();

		case "-h":
			ns.write(page,"HNET", "w");
			ns.exit();

		case "--set":
			const hostname = ns.args[1];
			const property = ns.args[2];
			const value = ns.args[3];
			if (!hostname || !property || !value) {
				ns.tprint(man);
				ns.exit();
			}
			ns.write(cmd, `set|${hostname}|${property}|${value}`, "w");
			ns.exit();

		case "--read":
			const readHostname = ns.args[1];
			const readProperty = ns.args[2];
			if (!readHostname || !readProperty) {
				ns.tprint(man);
				ns.exit();
			}
			ns.write(cmd, `read|${readHostname}|${readProperty}`, "w");
			ns.exit();

		case "--exit":
			ns.write(cmd, `exit`, "w");
			ns.exit();
		
		case "--restart":
			ns.write(cmd, `exit`, "w");
			await ns.sleep(500)
			ns.ramOverride(3.6)
			ns.spawn('/unBasic/unbasic.ts', {spawnDelay: 0})

		case "--hnet":
			ns.write(cmd, `toggleHnet`, "w");
			ns.exit();

		case "--dNet":
			if (ns.args[1] !== "kill" || ns.args.length !== 2) {
				ns.tprint("Usage: page --dNet kill");
				return;
			}
			ns.ramOverride(1.7);
			if (!ns.isRunning("Silens/Launch.ts", "home")) {
				ns.tprint("Silens launcher is not running on home; darknet reset was not requested.");
				return;
			}
			if (!ns.port.tryWrite(667, { type: "silens-shutdown", time: Date.now() })) {
				ns.tprint("Darknet reset was not requested: heartbeat port 667 is full.");
				return;
			}
			ns.tprint("Darknet reset requested.");
			return;
		
		case "--bd":
			await ns.sleep(500)
			ns.ramOverride(3.6)
			ns.spawn("unBasic/lib/bd.ts", {spawnDelay: 100})

		default:
			ns.tprint(man);
			ns.exit();

	}
}