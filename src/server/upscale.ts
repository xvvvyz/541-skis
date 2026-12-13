// Upscaling the art for print. Topaz's upscaler on Replicate, in its mode
// for digital art: 4x takes the image model's art to roughly 250 dpi at
// full size; about $0.20 a pair. When it can't be used, the image model
// upscales the art itself, about 5x, at about $0.35 a pair.

import type { Env } from "./env";
import { dataUrl } from "./http";
import { enlarge } from "./openrouter";
import { readJpeg } from "./pdf";

export const UPSCALER = "topazlabs/image-upscale";
export const FACTOR = 4;
const REPLICATE = "https://api.replicate.com/v1";

export type Check = { done: boolean; output?: string; error?: string };

function replicate(token: string, path: string, init: RequestInit = {}) {
  return fetch(`${REPLICATE}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, ...init.headers },
  });
}

// The parts of Replicate's replies used here.
type Upload = { id: string; urls: { get: string } };
type Prediction = {
  id: string;
  status: string;
  output?: unknown;
  error?: unknown;
};

async function ok<T>(response: Response) {
  if (!response.ok) {
    throw new Error(`Replicate ${response.status}: ${await response.text()}`);
  }
  return response.json() as Promise<T>;
}

export async function startUpscale(
  bucket: R2Bucket,
  token: string,
  key: string,
) {
  const object = await bucket.get(key);
  if (!object) throw new Error(`Missing ${key}`);
  const form = new FormData();
  form.append(
    "content",
    new Blob([await object.arrayBuffer()], { type: "image/jpeg" }),
    "art.jpg",
  );
  const file = await ok<Upload>(
    await replicate(token, "/files", { body: form, method: "POST" }),
  );
  const prediction = await ok<Prediction>(
    await replicate(token, `/models/${UPSCALER}/predictions`, {
      body: JSON.stringify({
        input: {
          enhance_model: "CGI",
          image: file.urls.get,
          output_format: "jpg",
          upscale_factor: `${FACTOR}x`,
        },
      }),
      headers: { "content-type": "application/json" },
      method: "POST",
    }),
  );
  return { file: file.id, id: prediction.id };
}

export async function checkUpscale(token: string, prediction: { id: string }) {
  const result = await ok<Prediction>(
    await replicate(token, `/predictions/${prediction.id}`),
  );
  if (result.status === "succeeded") {
    const output = Array.isArray(result.output)
      ? result.output[0]
      : result.output;
    return { done: true, output: String(output) };
  }
  if (result.status === "failed" || result.status === "canceled") {
    return { done: true, error: String(result.error ?? result.status) };
  }
  return { done: false };
}

export async function save(
  bucket: R2Bucket,
  token: string,
  url: string,
  key: string,
) {
  const response = await fetch(url, {
    headers: { authorization: `Bearer ${token}` },
  });
  const length = Number(response.headers.get("content-length"));
  if (!response.ok || !response.body) {
    throw new Error(`Couldn't fetch the upscaled art: ${response.status}`);
  }
  const body = length
    ? response.body.pipeThrough(new FixedLengthStream(length))
    : await response.arrayBuffer();
  await bucket.put(key, body, { httpMetadata: { contentType: "image/jpeg" } });
}

// Not worth failing the order over.
export async function forget(token: string, file: string) {
  await replicate(token, `/files/${file}`, { method: "DELETE" }).catch(
    (cause) => console.error("couldn't delete upscaler upload", cause),
  );
}

// R2 takes a multipart upload in parts of one size, but for the last.
const PART = 8 * 1024 * 1024;

// Saves a JPEG that arrives in pieces, without knowing its size.
async function saveParts(
  bucket: R2Bucket,
  key: string,
  chunks: AsyncIterable<Uint8Array>,
) {
  const upload = await bucket.createMultipartUpload(key, {
    httpMetadata: { contentType: "image/jpeg" },
  });
  try {
    const parts: R2UploadedPart[] = [];
    let part = new Uint8Array(PART);
    let filled = 0;
    for await (const chunk of chunks) {
      for (let at = 0; at < chunk.length;) {
        const take = Math.min(PART - filled, chunk.length - at);
        part.set(chunk.subarray(at, at + take), filled);
        filled += take;
        at += take;
        if (filled === PART) {
          parts.push(await upload.uploadPart(parts.length + 1, part));
          part = new Uint8Array(PART);
          filled = 0;
        }
      }
    }
    if (filled) {
      parts.push(
        await upload.uploadPart(parts.length + 1, part.subarray(0, filled)),
      );
    }
    await upload.complete(parts);
  } catch (cause) {
    await upload.abort().catch(() => {});
    throw cause;
  }
}

// The image model's upscale of the art, saved at another key. It paints the
// art again, so it's only kept if it comes back larger and the same shape.
export async function enlargeArt(env: Env, from: string, to: string) {
  const image = await dataUrl(env.ART, from, "image/jpeg");
  if (!image) throw new Error(`Missing ${from}`);
  await saveParts(env.ART, to, enlarge(env, image));
  const [before, after] = await Promise.all(
    [from, to].map(async (key) => (await readJpeg(env.ART, key)).jpeg),
  );
  const shape = (after.width / after.height) * (before.height / before.width);
  if (after.width <= before.width || Math.abs(shape - 1) > 0.01) {
    await env.ART.delete(to);
    throw new Error(`it came back ${after.width} by ${after.height}`);
  }
}
