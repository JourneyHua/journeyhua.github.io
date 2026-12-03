export const GITHUB_PROFILE = 'https://github.com/JourneyHua';
export const GITHUB_CALENDAR = 'https://github.com/users/JourneyHua/contributions';
const dayMs = 86400000;
const attr = (tag, name) => tag.match(new RegExp('\\s' + name + '="([^"]*)"'))?.[1];

export function parseCalendar(html, fetchedAt = new Date().toISOString()) {
	const tooltips = new Map();
	for (const [,tag,label] of html.matchAll(/(<tool-tip\b[^>]*>)([^<]*)<\/tool-tip>/gi)) {
		const id = attr(tag, 'for');
		const count = label.trim().match(/^(No|[\d,]+) contributions?\b/i)?.[1];
		if (id && count) tooltips.set(id, count === 'No' ? 0 : Number(count.replaceAll(',', '')));
	}
	const rows = new Map();
	for (const [tag] of html.matchAll(/<td\b[^>]*\bContributionCalendar-day\b[^>]*>/gi)) {
		const date = attr(tag, 'data-date');
		const rawLevel = attr(tag, 'data-level');
		if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^[0-4]$/.test(rawLevel ?? '')) continue;
		const time = Date.parse(date);
		if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== date) continue;
		const level = Number(rawLevel);
		const count = tooltips.get(attr(tag, 'id'));
		rows.set(date, { date, level, count: Number.isSafeInteger(count) ? count : null });
	}
	const days = [...rows.values()].sort((a,b) => a.date.localeCompare(b.date));
	if (days.length < 350 || days.length > 375 ||
		days.some((d, i) => i > 0 && Date.parse(d.date) - Date.parse(days[i-1].date) !== dayMs)) {
		throw new Error('GitHub contribution calendar is missing or incomplete');
	}
	return { fetchedAt: fetchedAt.slice(0, 10), days };
}

export async function fetchCalendar() {
	const response = await fetch(GITHUB_CALENDAR, { signal: AbortSignal.timeout(4500), redirect: 'error', headers: { 'Accept-Language': 'en-US' } });
	if (!response.ok) throw new Error('GitHub returned HTTP ' + response.status);
	return parseCalendar(await response.text());
}
