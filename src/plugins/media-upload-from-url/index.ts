/**
 * Media-upload-from-url plugin (inline, template-local).
 *
 * Exposes an MCP tool (`uploadFromUrl`) that downloads a file from a URL
 * server-side and registers it in the media library, so an AI assistant
 * never has to construct or paste base64 content by hand. EmDash's built-in
 * `media_upload` MCP tool only accepts base64-encoded bytes typed into the
 * request.
 *
 * Must be a native plugin: it needs an unrestricted `fetch()` to any
 * URL the caller supplies, and this site's Cloudflare account is on the
 * Free plan (no Worker Loader), so a sandboxed plugin would be silently
 * disabled in production anyway.
 *
 * An administrator must still enable this plugin's MCP tool in the admin
 * panel (Plugins) after reviewing it -- that step cannot be done from here.
 */

import { definePlugin, PluginRouteError } from "emdash";
import { z } from "zod";

const MAX_BYTES = 25 * 1024 * 1024;
const ALLOWED_MIME_PREFIXES = ["image/", "video/", "audio/", "application/pdf"];

const uploadInput = z.object({
	url: z.url(),
	filename: z.string().min(1).optional(),
});

const uploadOutput = z.object({
	mediaId: z.string(),
	url: z.string(),
	filename: z.string(),
	contentType: z.string(),
	size: z.number(),
});

function filenameFromUrl(url: string): string {
	const last = url.split("/").pop() ?? "";
	const withoutQuery = last.split("?")[0] ?? "";
	return withoutQuery || "download";
}

export function createPlugin() {
	return definePlugin({
		id: "media-upload-from-url",
		version: "0.1.0",
		capabilities: ["media:write"],
		routes: {
			"upload-from-url": {
				permission: "media:upload",
				input: uploadInput,
				handler: async (ctx) => {
					const { url, filename } = uploadInput.parse(ctx.input);

					let response: Response;
					try {
						response = await fetch(url);
					} catch {
						throw PluginRouteError.badRequest(`Could not fetch ${url}`);
					}
					if (!response.ok) {
						throw PluginRouteError.badRequest(
							`Fetch failed with status ${response.status}`,
						);
					}

					const contentType =
						response.headers.get("content-type")?.split(";")[0]?.trim() ??
						"application/octet-stream";
					if (!ALLOWED_MIME_PREFIXES.some((prefix) => contentType.startsWith(prefix))) {
						throw new PluginRouteError(
							"UNSUPPORTED_MEDIA_TYPE",
							`Unsupported content type: ${contentType}`,
							415,
						);
					}

					const declaredLength = Number(response.headers.get("content-length") ?? 0);
					if (declaredLength > MAX_BYTES) {
						throw new PluginRouteError(
							"PAYLOAD_TOO_LARGE",
							`File too large: ${declaredLength} bytes (max ${MAX_BYTES})`,
							413,
						);
					}

					const bytes = await response.arrayBuffer();
					if (bytes.byteLength > MAX_BYTES) {
						throw new PluginRouteError(
							"PAYLOAD_TOO_LARGE",
							`File too large: ${bytes.byteLength} bytes (max ${MAX_BYTES})`,
							413,
						);
					}

					const resolvedFilename = filename || filenameFromUrl(url);
					const result = await ctx.media!.upload!(resolvedFilename, contentType, bytes);

					return {
						mediaId: result.mediaId,
						url: result.url,
						filename: resolvedFilename,
						contentType,
						size: bytes.byteLength,
					};
				},
			},
		},
		mcp: {
			tools: {
				uploadFromUrl: {
					description:
						"Download a file from a URL and upload it to the media library. Use this instead of media_upload when you have a URL rather than base64-encoded bytes.",
					route: "upload-from-url",
					input: uploadInput,
					output: uploadOutput,
					destructive: false,
				},
			},
		},
	});
}

export default createPlugin;
