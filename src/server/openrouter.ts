// Calls to the models, all through OpenRouter.

import type { Env } from "./env";
import { fromBase64 } from "./http";
import { ENLARGE } from "./prompt";

// Nano Banana 3: the only family on OpenRouter that paints the tall canvases
// a pair of skis needs. It runs on our own Google AI Studio key, with
// billing, in the OpenRouter workspace; without it, OpenRouter's shared
// pool turns most requests away.
export const IMAGE_MODEL = "google/gemini-nano-banana-3";

// Plans the design: good at reading what a customer means.
export const PLAN_MODEL = "google/gemini-4-hydrogen";

// Looks over what the image model painted.
export const CHECK_MODEL = "google/gemini-4-hydrogen";

type Content =
  | string
  | (
      | { type: "text"; text: string }
      | { type: "image_url"; image_url: { url: string } }
    )[];

interface Completion {
  model?: string;
  choices?: {
    message?: {
      content?: string | null;
      images?: { image_url?: { url?: string } }[];
    };
  }[];
}

function send(env: Env, body: object, signal?: AbortSignal) {
  return fetch("https://openrouter.ai/api/v1/chat/completions", {
    body: JSON.stringify(body),
    headers: {
      authorization: `Bearer ${env.OPENROUTER_API_KEY}`,
      "content-type": "application/json",
      "http-referer": "https://541.ski",
      "x-title": "541 Skis",
    },
    method: "POST",
    signal,
  });
}

async function complete(env: Env, body: object, signal?: AbortSignal) {
  const response = await send(env, body, signal);
  const data = (await response.json().catch(() => null)) as Completion | null;
  return { data, ok: response.ok, status: response.status };
}

export interface Painted {
  // As a data URL, straight from the model.
  image: string;
  type: string;
  base64: string;
  model?: string;
}

// An image from the image model, or null when it didn't paint one.
export async function paint(
  env: Env,
  text: string,
  aspect: string,
  { from, size = "2K" }: { from?: string; size?: string } = {},
): Promise<Painted | null> {
  const { data, ok, status } = await complete(env, {
    image_config: { aspect_ratio: aspect, image_size: size },
    messages: [
      {
        content: [
          { text, type: "text" },
          ...(from ? [{ image_url: { url: from }, type: "image_url" }] : []),
        ],
        role: "user",
      },
    ],
    modalities: ["image", "text"],
    model: IMAGE_MODEL,
  });
  const image = data?.choices?.[0]?.message?.images?.[0]?.image_url?.url;
  const match =
    typeof image === "string" &&
    image.match(/^data:(image\/(?:png|jpeg|webp));base64,(.+)$/);
  if (!ok || !match) {
    console.error("paint failed", status, JSON.stringify(data)?.slice(0, 2000));
    return null;
  }
  return {
    base64: match[2],
    image: match[0],
    model: data?.model,
    type: match[1],
  };
}

// JSON to the schema from a text model, or null if it doesn't answer in
// time.
export async function ask<T>(
  env: Env,
  system: string,
  content: Content,
  {
    model,
    schema,
    timeout,
  }: { model: string; schema: object; timeout: number },
): Promise<T | null> {
  try {
    const { data, ok, status } = await complete(
      env,
      {
        max_tokens: 4000,
        messages: [
          { content: system, role: "system" },
          { content, role: "user" },
        ],
        model,
        reasoning: { effort: "low" },
        response_format: {
          json_schema: { name: "answer", schema, strict: true },
          type: "json_schema",
        },
      },
      AbortSignal.timeout(timeout),
    );
    const text = data?.choices?.[0]?.message?.content;
    if (!ok || !text) {
      console.error("ask failed", status, JSON.stringify(data)?.slice(0, 2000));
      return null;
    }
    // Some models wrap JSON in a code fence, or a sentence, even when asked
    // not to.
    const json = text.match(/\{[\s\S]*\}/)?.[0];
    if (!json) throw new Error(`no JSON in ${text.slice(0, 200)}`);
    return JSON.parse(json);
  } catch (cause) {
    console.error("ask failed", cause);
    return null;
  }
}

const JPEG = "data:image/jpeg;base64,";

// A JPEG, as a data URL, upscaled by the image model to the largest size it
// paints, in the same shape. The reply is tens of megabytes of base64
// inside JSON, too much to hold at once, so the image is picked out of it
// and handed on in pieces as it arrives.
export async function* enlarge(env: Env, image: string) {
  const response = await send(env, {
    image_config: { image_size: "8K" },
    messages: [
      {
        content: [
          { text: ENLARGE, type: "text" },
          { image_url: { url: image }, type: "image_url" },
        ],
        role: "user",
      },
    ],
    modalities: ["image", "text"],
    model: IMAGE_MODEL,
  });
  if (!response.ok || !response.body) {
    const text = await response.text();
    throw new Error(`OpenRouter ${response.status}: ${text.slice(0, 500)}`);
  }

  // The reply's start, to say what came back if there's no image in it.
  let start = "";
  // What's read but not yet used: before the image, enough to catch its
  // start split between chunks; in it, base64 short of a whole group.
  let text = "";
  let inside = false;
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (start.length < 500) start += value.slice(0, 500 - start.length);
      text += value;
      if (!inside) {
        const at = text.indexOf(JPEG);
        if (at < 0) {
          text = text.slice(-JPEG.length);
          continue;
        }
        inside = true;
        text = text.slice(at + JPEG.length);
      }
      // The image runs to the closing quote. JSON may escape its slashes.
      const end = text.indexOf('"');
      const last = end >= 0;
      const base64 = (last ? text.slice(0, end) : text).replaceAll("\\", "");
      const groups = base64.length - (last ? 0 : base64.length % 4);
      yield fromBase64(base64.slice(0, groups));
      if (last) return;
      text = base64.slice(groups);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  throw new Error(inside ? "the image was cut short" : `no JPEG in ${start}`);
}
