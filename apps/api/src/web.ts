import { readFile, stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import type { Plugin } from 'graphql-yoga';

/** Content types of the files Vite emits. Other files are sent as `application/octet-stream`. */
const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.wasm': 'application/wasm',
};

/** Vite puts hashed file names in `/assets/`, so a file there never changes. */
const IMMUTABLE = 'public, max-age=31536000, immutable';

/** A file to send: its status, its headers, and its bytes. */
export interface WebFile {
  status: number;
  headers: Record<string, string>;
  body: Uint8Array<ArrayBuffer> | string;
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/**
 * Finds the file for a URL path in the web folder. A path without a file extension that names no
 * file gets `index.html`, so the app's own routes load the app. A path that leaves the folder,
 * for example with `..` or an encoded `/`, gets 403.
 */
export async function readWebFile(webDir: string, pathname: string): Promise<WebFile> {
  const root = resolve(webDir);
  const text = (status: number, message: string): WebFile => ({ status, headers: { 'content-type': 'text/plain; charset=utf-8' }, body: message });
  let path: string;
  try {
    path = decodeURIComponent(pathname);
  } catch {
    return text(400, 'Bad path');
  }
  if (path.includes('\0')) return text(400, 'Bad path');
  const file = resolve(root, `.${path}`);
  if (file !== root && !file.startsWith(root + sep)) return text(403, 'Forbidden');

  if (await isFile(file)) {
    const headers: Record<string, string> = { 'content-type': CONTENT_TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream' };
    if (file.startsWith(resolve(root, 'assets') + sep)) headers['cache-control'] = IMMUTABLE;
    else if (file === resolve(root, 'index.html')) headers['cache-control'] = 'no-cache';
    return { status: 200, headers, body: await readFile(file) };
  }
  if (extname(file) !== '') return text(404, 'Not found');
  const index = resolve(root, 'index.html');
  if (!(await isFile(index))) return text(404, 'Not found');
  return { status: 200, headers: { 'content-type': CONTENT_TYPES['.html'], 'cache-control': 'no-cache' }, body: await readFile(index) };
}

/** Serves the built web app from `webDir` for GET and HEAD requests outside the GraphQL endpoint. */
export function useWebApp(webDir: string, graphqlEndpoint: string): Plugin {
  return {
    async onRequest({ request, url, fetchAPI, endResponse }) {
      if (request.method !== 'GET' && request.method !== 'HEAD') return;
      if (url.pathname === graphqlEndpoint || url.pathname.startsWith(`${graphqlEndpoint}/`)) return;
      const file = await readWebFile(webDir, url.pathname);
      const length = typeof file.body === 'string' ? Buffer.byteLength(file.body) : file.body.byteLength;
      const headers = { ...file.headers, 'content-length': String(length) };
      endResponse(new fetchAPI.Response(request.method === 'HEAD' ? null : file.body, { status: file.status, headers }));
    },
  };
}
