import type { APIRoute } from "astro";
import { getAllPosts } from "@/data/post";

export const GET: APIRoute = async () => {
	const slugs = (await getAllPosts()).filter(({ data }) => !data.draft).map(({ id }) => id).sort();
	return new Response(JSON.stringify(slugs), { headers: { "Content-Type": "application/json" } });
};
