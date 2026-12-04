const FactionServers = ["CSEC", "avmnite-02h", "I.I.I.I", "run4theh111z"]
const FACTION_COLOR = "rgb(100, 255, 255)"
const wd = "w0r1d_d43m0n"
const wdColor = "rgb(255,50,100)"
export async function main(ns: NS) {
	if (!ns.fileExists("backdoors.txt") || !ns.fileExists("AutoLink.exe")) {
		ns.tprint("Required files missing: backdoors.txt or AutoLink.exe");
		ns.exit();
	}
	const backdoors = ns.read("backdoors.txt");
	const paths:ReactElement[] = []
	for (let line of backdoors.split("\n")) {
		if (line == "") continue;
		const path = line.split(";connect ")
		path.forEach((p, i) => {
			if (p == "") path.splice(i, 1)
			else {
				p = p.replace("; backdoor", "")
				path[i] = p
			}
		})
		const target = path[path.length - 1]
		const link = ns.ui.createConnectLink(path, target)
		const color = FactionServers.includes(target) ? FACTION_COLOR : target === wd ? wdColor : null
		paths.push(color ? colorLink(link, color) : link)
	}
	for (const p of paths) {
		ns.tprintRaw(p)
	}
}

// The link sets its own color, so an inline style on it or a parent is ignored; a scoped stylesheet with !important wins.
function colorLink(link: ReactElement, color: string): ReactElement {
	const className = `bd-${color.replace(/\W/g, "")}`
	return React.createElement("span", { className },
		React.createElement("style", null, `.${className}, .${className} * { color: ${color} !important; }`),
		link as unknown as React.ReactElement<object>)
}