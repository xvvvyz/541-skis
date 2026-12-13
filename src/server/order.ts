// Orders: an email to the shop with the customer's details and design. A
// custom pair also starts its print file (print.ts), which is emailed a few
// minutes later.

import { COLORS } from "../client/colors";
import { PRICE, SKIS, type SkiId } from "../client/ski";
import { MAX_UPLOADS } from "../client/uploads";
import { listEdits, notify } from "./email";
import type { Env } from "./env";
import {
  type Body,
  error,
  fromBase64,
  isId,
  isImage,
  markColors,
  MAX_PROMPT,
  newId,
  readJson,
  siteUrl,
} from "./http";
import { jpegInfo } from "./pdf";
import { artKey, type Job } from "./print";

// The largest art the image model paints, with room to spare. Anything
// bigger isn't ours, and would cost more to upscale.
const MAX_ART = { height: 8192, width: 1024 };

export async function order(request: Request, env: Env, ip: string) {
  const { success } = await env.ORDER_LIMIT.limit({ key: ip });
  if (!success) return error(429, "Too many requests. Try again in a minute.");

  const body = await readJson(request);
  const name =
    typeof body?.name === "string" ? body.name.trim().slice(0, 100) : "";
  const email = typeof body?.email === "string" ? body.email.trim() : "";
  const ski = typeof body?.ski === "string" ? body.ski.slice(0, 40) : "";
  const note = typeof body?.note === "string" ? body.note.slice(0, 2000) : "";
  const prompt =
    typeof body?.prompt === "string" ? body.prompt.slice(0, MAX_PROMPT) : "";
  const design = isId(body?.design)
    ? siteUrl(request, `/d/${body.design}`).href
    : "";
  const edits: string[] = Array.isArray(body?.edits)
    ? body.edits
        .filter((edit: unknown) => typeof edit === "string" && edit.trim())
        .slice(0, 20)
        .map((edit: string) => edit.trim().slice(0, MAX_PROMPT))
    : [];

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    return error(400, "That email doesn't look right.");
  }
  if (!ski) return error(400, "Pick a ski first.");

  // Full size, for the shop: the print has them at the art's resolution.
  const uploads: string[] = Array.isArray(body?.uploads)
    ? [
        ...new Set(body.uploads.filter(isId).slice(0, MAX_UPLOADS) as string[]),
      ].map((id) => siteUrl(request, `/upload/${id}`).href)
    : [];

  const reference = isId(body?.reference)
    ? siteUrl(request, `/upload/${body.reference}`).href
    : "";

  const job = await printJob(request, env, body, email, ski);

  const attachments = [
    isImage(body?.preview) && { data: body.preview, name: "preview" },
    isImage(body?.art) && { data: body.art, name: "artwork" },
  ].filter(Boolean) as { data: string; name: string }[];

  const text = [
    `${name ? `${name} <${email}>` : email} wants to buy: ${ski} (${PRICE})`,
    note && `Note: ${note}`,
    prompt && `Design prompt: ${prompt}`,
    listEdits(edits),
    design && `See it in 3D: ${design}`,
    uploads.length && `Their own images, full size:\n${uploads.join("\n")}`,
    reference && `The picture they asked it to look like: ${reference}`,
    "Reply to this email to reach them.",
  ]
    .filter(Boolean)
    .join("\n\n");

  try {
    await notify(env, {
      attachments,
      replyTo: email,
      subject: `Order request: ${ski}`,
      text,
    });
  } catch (cause) {
    console.error("order email failed", cause, text);
    return error(
      502,
      env.CONTACT_EMAIL
        ? `We couldn't send that. Email ${env.CONTACT_EMAIL} instead.`
        : "We couldn't send that. Try again in a bit.",
    );
  }

  if (job) {
    try {
      // An order's id can start with a hyphen; a workflow's can't.
      const instance = await env.PRINT.create({
        id: `print-${job.order}`,
        params: job,
      });
      // It's an RPC handle; let it go now rather than at garbage collection.
      (instance as Partial<Disposable>)[Symbol.dispose]?.();
    } catch (cause) {
      console.error("print file didn't start", job.order, cause);
    }
  }

  return Response.json({ ok: true });
}

// Saves a custom pair's art, as the customer saw it, for the print file.
async function printJob(
  request: Request,
  env: Env,
  body: Body | null,
  customer: string,
  title: string,
): Promise<Job | null> {
  const model = body?.model;
  const match =
    typeof body?.art === "string" &&
    body.art.match(/^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/);
  if (!match || typeof model !== "string" || !Object.hasOwn(SKIS, model))
    return null;

  const art = fromBase64(match[1]);
  const jpeg = jpegInfo(art);
  if (!jpeg || jpeg.width > MAX_ART.width || jpeg.height > MAX_ART.height) {
    return null;
  }
  const marks = markColors(body?.marks).map((color) => color || COLORS.ink);
  const outlines = markColors(body?.outlines);

  const order = newId();
  await env.ART.put(artKey(order), art, {
    httpMetadata: { contentType: "image/jpeg" },
  });
  return {
    customer,
    marks,
    order,
    outlines,
    origin: siteUrl(request).origin,
    painter: isId(body?.design) ? await painterOf(env, body.design) : null,
    ski: model as SkiId,
    title,
    token: newId(),
  };
}

// The image model that painted a saved design's art, if it's known: its
// own, or for a change that kept the art, the design it was changed from.
async function painterOf(env: Env, design: string) {
  let id: string | null = design;
  for (let i = 0; id && i < 20; i++) {
    const row: { model: string | null; parent: string | null } | null =
      await env.DB.prepare("SELECT model, parent FROM designs WHERE id = ?")
        .bind(id)
        .first();
    if (!row || row.model) return row?.model ?? null;
    id = row.parent;
  }
  return null;
}
