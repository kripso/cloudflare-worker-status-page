import { EmailMessage } from "cloudflare:email";
import { Branding, HISTORY_DAYS, renderManifest, renderStatusPage } from "./renderHtml";
import { ChangelogEntry, ServiceStatus, toD1DateTime, windowStart } from "./timeline";

const CHECK_TIMEOUT_MS = 10_000;
const RETRY_DELAY_MS = 2_000;
const PROBES_PER_CHECK = 3;

async function sendToTelegram(msg: string, env: Env): Promise<boolean> {
	const form = new FormData();
	form.append("text", msg);
	form.append("chat_id", `${env.TELEGRAM_CHAT_ID}`);

	const init = {
		method: 'POST',
		headers: {
			"Authorization": `Bearer ${env.TELEGRAM_TOKEN}`
		},
		body: form
	};
	const response = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_TOKEN}/sendMessage`, init);
	// Cancel the response body to prevent deadlock as we don't need to read it
	response.body?.cancel();
	return response.ok;
}

function encodeBase64(text: string): string {
	let binary = "";
	for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
	return btoa(binary);
}

// RFC 2047 encoded word, so names and subjects may hold any characters.
function encodeHeaderText(text: string): string {
	return `=?UTF-8?B?${encodeBase64(text)}?=`;
}

// ALERT_EMAIL_TO holds one address or several, separated by commas. Each is sent its own message:
// a send_email binding takes one envelope recipient, and each must be a verified Email Routing destination.
function alertRecipients(env: Env): string[] {
	return (env.ALERT_EMAIL_TO ?? "").split(",").map(address => address.trim()).filter(Boolean);
}

async function sendEmail(subject: string, msg: string, to: string, env: Env): Promise<boolean> {
	const from = env.ALERT_EMAIL_FROM!;
	const raw = [
		`From: ${encodeHeaderText(branding(env).title)} <${from}>`,
		`To: <${to}>`,
		`Subject: ${encodeHeaderText(subject)}`,
		`Date: ${new Date().toUTCString()}`,
		`Message-ID: <${crypto.randomUUID()}@${from.split("@")[1]}>`,
		"MIME-Version: 1.0",
		"Content-Type: text/plain; charset=utf-8",
		"Content-Transfer-Encoding: base64",
		"",
		encodeBase64(msg).replace(/.{76}/g, "$&\r\n"),
	].join("\r\n");
	try {
		await env.EMAIL!.send(new EmailMessage(from, to, raw));
		return true;
	} catch (err) {
		console.log(`Email alert to ${to} failed`, err);
		return false;
	}
}

// Sends to every channel this deployment configures: Telegram when its token is set,
// email to each ALERT_EMAIL_TO address when the EMAIL binding and the sender are. True if all of them took it.
async function notify(subject: string, msg: string, env: Env): Promise<boolean> {
	const sends: Promise<boolean>[] = [];
	if (env.TELEGRAM_TOKEN) sends.push(sendToTelegram(msg, env));
	if (env.EMAIL && env.ALERT_EMAIL_FROM) {
		for (const to of alertRecipients(env)) sends.push(sendEmail(subject, msg, to, env));
	}
	if (sends.length === 0) console.log("No alert channel configured; dropped:", subject);
	return (await Promise.all(sends)).every(Boolean);
}

function sleep(ms: number) {
	return new Promise(resolve => setTimeout(resolve, ms));
}

async function probe(url: string): Promise<boolean> {
	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS);

	try {
		const response = await fetch(url, {
			method: "GET",
			signal: controller.signal,
			headers: { "User-Agent": "StatusPage-HealthCheck/1.0" },
		});

		response.body?.cancel();
		return response.status >= 200 && response.status < 400;
	} catch (err) {
		console.log(`Health check failed for ${url}`, err);
		return false;
	} finally {
		clearTimeout(timeout);
	}
}

async function checkService(url: string): Promise<boolean> {
	let successfulProbes = 0;

	for (let probeNumber = 1; probeNumber <= PROBES_PER_CHECK; probeNumber++) {
		if (await probe(url)) {
			successfulProbes++;
		}

		if (probeNumber < PROBES_PER_CHECK) {
			await sleep(RETRY_DELAY_MS);
		}
	}

	return successfulProbes > PROBES_PER_CHECK / 2;
}

// Kept so the page says how often it is checked from the trigger that really runs, whatever triggers.crons holds.
async function recordSchedule(cron: string, env: Env): Promise<void> {
	await env.DB.prepare(`
		INSERT INTO schedule (id, cron, seen_at) VALUES (1, ?, datetime('now'))
		ON CONFLICT (id) DO UPDATE SET cron = excluded.cron, seen_at = excluded.seen_at
	`).bind(cron).run();
}

async function performHealthChecks(env: Env): Promise<void> {
	const services = await env.DB.prepare("SELECT * FROM services").all<ServiceStatus>();
	
	for (const service of services.results) {
		const isHealthy = await checkService(service.url);
		const wasUp = service.is_up === 1;
		const isFirstCheck = service.status_changed_at === null;
		const nextIsUp = isHealthy;
		const statusChanged = wasUp !== nextIsUp;

		await env.DB.prepare(`
			UPDATE services
			SET
				is_up = ?,
				last_checked_at = datetime('now'),
				status_changed_at = CASE WHEN ? THEN datetime('now') ELSE status_changed_at END
			WHERE id = ?
		`).bind(
			nextIsUp ? 1 : 0,
			statusChanged || isFirstCheck ? 1 : 0,
			service.id,
		).run();

		if (statusChanged && !isFirstCheck) {
			await env.DB.prepare(`
				INSERT INTO changelog (service_id, previous_status, new_status)
				VALUES (?, ?, ?)
			`).bind(service.id, wasUp ? 1 : 0, nextIsUp ? 1 : 0).run();

			const statusText = nextIsUp ? "UP" : "DOWN";
			const message = `Service "${service.name}" is now ${statusText}.\nURL: ${service.url}`;
			await notify(`${service.name} is ${statusText}`, message, env);
		}
	}
}

const ALERT_MAX_CHARS = 3500;

function sameSecret(given: string, expected: string): boolean {
	const encoder = new TextEncoder();
	const a = encoder.encode(given);
	const b = encoder.encode(expected);
	return a.byteLength === b.byteLength && crypto.subtle.timingSafeEqual(a, b);
}

// A host's own monitor reports what no URL shows (disk, workers, queues, a pending reboot): POST /alert?token=…
// with a Slack-style {"text": "..."} body, relayed to the same channels as the status changes.
async function relayAlert(request: Request, env: Env): Promise<Response> {
	const token = new URL(request.url).searchParams.get("token") ?? "";
	if (!env.ALERT_TOKEN || !sameSecret(token, env.ALERT_TOKEN)) {
		return new Response("forbidden\n", { status: 403 });
	}
	let text: unknown;
	try {
		text = ((await request.json()) as { text?: unknown }).text;
	} catch {
		return new Response("expected JSON {\"text\": \"...\"}\n", { status: 400 });
	}
	if (typeof text !== "string" || !text.trim()) {
		return new Response("expected JSON {\"text\": \"...\"}\n", { status: 400 });
	}
	const message = text.length > ALERT_MAX_CHARS ? `${text.slice(0, ALERT_MAX_CHARS)}…` : text;
	const sent = await notify(`${branding(env).shortTitle} alert`, message, env);
	return sent ? new Response("sent\n") : new Response("An alert channel refused the alert\n", { status: 502 });
}

function branding(env: Env): Branding {
	return {
		title: env.STATUS_TITLE ?? "Service Status",
		shortTitle: env.STATUS_SHORT_TITLE ?? "Status",
	};
}

export default {
	async fetch(request, env) {
		const { pathname } = new URL(request.url);
		if (pathname === "/manifest.webmanifest") {
			return new Response(renderManifest(branding(env)), {
				headers: { "content-type": "application/manifest+json" },
			});
		}
		if (pathname === "/alert") {
			if (request.method !== "POST") {
				return new Response("method not allowed\n", { status: 405, headers: { allow: "POST" } });
			}
			return relayAlert(request, env);
		}
		const now = new Date();
		const { results: services } = await env.DB.prepare("SELECT * FROM services ORDER BY name").all<ServiceStatus>();
		const { results: changelog } = await env.DB.prepare(`
			SELECT service_id, previous_status, new_status, changed_at
			FROM changelog
			WHERE changed_at >= ?
			ORDER BY service_id, changed_at ASC, id ASC
		`).bind(toD1DateTime(windowStart(now, HISTORY_DAYS))).all<ChangelogEntry>();

		const checkCron = await env.DB.prepare("SELECT cron FROM schedule WHERE id = 1").first<string>("cron");

		return new Response(renderStatusPage(services, changelog, now, branding(env), checkCron), {
			headers: {
				"content-type": "text/html; charset=utf-8",
			},
		});
	},

	async scheduled(controller, env, ctx) {
		ctx.waitUntil(Promise.all([recordSchedule(controller.cron, env), performHealthChecks(env)]));
	},

	// Mail an Email Routing rule sends to this worker (Vendy's kontakt@) reaches the same people as the alerts:
	// a rule forwards to one address only. Bounced back to the sender only when nobody could be reached.
	async email(message, env) {
		const recipients = alertRecipients(env);
		const results = await Promise.allSettled(recipients.map(to => message.forward(to)));
		results.forEach((result, i) => {
			if (result.status === "rejected") console.log(`Forwarding mail for ${message.to} to ${recipients[i]} failed`, result.reason);
		});
		if (!results.some(result => result.status === "fulfilled")) message.setReject("This address cannot take mail right now");
	},
} satisfies ExportedHandler<Env>;
