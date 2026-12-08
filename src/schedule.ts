// The cron a scheduled check ran on, in words for the page's footer. Covers the shapes a status check
// uses (every N minutes, every N hours); anything else is shown as the expression itself.
export function describeCron(cron: string): string {
	const fields = cron.trim().split(/\s+/);
	if (fields.length === 5 && fields.slice(2).every(field => field === "*")) {
		const [minute, hour] = fields;
		if (hour === "*") {
			if (minute === "*") return "every minute";
			const step = everyStep(minute);
			if (step !== null) return step === 1 ? "every minute" : `every ${step} minutes`;
			if (/^\d+$/.test(minute)) return "every hour";
		} else if (/^\d+$/.test(minute)) {
			const step = everyStep(hour);
			if (step !== null) return step === 1 ? "every hour" : `every ${step} hours`;
		}
	}
	return `on the schedule ${cron.trim()}`;
}

// N for "*/N" (or "0/N"), else null.
function everyStep(field: string): number | null {
	const match = /^(?:\*|0)\/(\d+)$/.exec(field);
	if (!match) return null;
	const step = Number(match[1]);
	return step > 0 ? step : null;
}
