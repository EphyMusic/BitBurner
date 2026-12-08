export async function labCheck(ns: NS, server: string) {

	const radar = await ns.dnet.labradar()
	const report = await ns.dnet.labreport()
	let dummy = false
	// ns.tprint(server + ": " + radar.message + " " + report.message)
	radar.success ? ns.tprint(server + ": " + radar.message) : dummy = true
	report.success ? ns.tprint(server + ": " + report.message) : dummy = true
}