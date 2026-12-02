// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Bitpify Email content: a campaign or automation is a list of blocks, stored
 * as JSON and rendered to email-safe HTML (tables, inline styles) and plain
 * text. Pure: no database. The admin editor (routes/admin/newsletter.tsx)
 * edits the list; lib/email.ts renders it for sending, with every link sent
 * through the shop's own click counter.
 */

export type Block =
  | { t: "heading"; text: string }
  | { t: "text"; text: string }
  | { t: "image"; src: string; alt: string; href: string }
  | { t: "button"; label: string; href: string }
  | { t: "product"; slug: string }
  | { t: "discount"; code: string; note: string }
  | { t: "divider" };

export type BlockType = Block["t"];

export const BLOCK_TYPES: { t: BlockType; label: string }[] = [
  { t: "heading", label: "Heading" },
  { t: "text", label: "Text" },
  { t: "image", label: "Image" },
  { t: "button", label: "Button" },
  { t: "product", label: "Product" },
  { t: "discount", label: "Discount code" },
  { t: "divider", label: "Divider" },
];

export const MAX_BLOCKS = 30;
const LIMITS = { heading: 150, text: 5000, alt: 200, label: 60, url: 1000, note: 200 };

const s = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\r\n?/g, "\n").trim().slice(0, max) : "");

export function blankBlock(t: BlockType): Block {
  switch (t) {
    case "heading": return { t, text: "" };
    case "text": return { t, text: "" };
    case "image": return { t, src: "", alt: "", href: "" };
    case "button": return { t, label: "Shop now", href: "/shop" };
    case "product": return { t, slug: "" };
    case "discount": return { t, code: "", note: "" };
    case "divider": return { t };
  }
}

/** One block from untrusted input (stored JSON or a form); null when the type is unknown. */
export function cleanBlock(raw: Record<string, unknown>): Block | null {
  switch (raw.t) {
    case "heading": return { t: "heading", text: s(raw.text, LIMITS.heading) };
    case "text": return { t: "text", text: s(raw.text, LIMITS.text) };
    case "image": return { t: "image", src: s(raw.src, LIMITS.url), alt: s(raw.alt, LIMITS.alt), href: s(raw.href, LIMITS.url) };
    case "button": return { t: "button", label: s(raw.label, LIMITS.label), href: s(raw.href, LIMITS.url) };
    case "product": return { t: "product", slug: s(raw.slug, 120) };
    case "discount": return { t: "discount", code: s(raw.code, 40).toUpperCase(), note: s(raw.note, LIMITS.note) };
    case "divider": return { t: "divider" };
    default: return null;
  }
}

export function parseBlocks(json: string | null | undefined): Block[] {
  if (!json) return [];
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v.slice(0, MAX_BLOCKS).flatMap((b) => (b && typeof b === "object" ? [cleanBlock(b)].filter((x): x is Block => !!x) : [])) : [];
  } catch {
    return [];
  }
}

/** The editor posts `b<i>.<field>` for each block, in order. */
export function blocksFromForm(f: Record<string, unknown>): Block[] {
  const out: Block[] = [];
  for (let i = 0; i < MAX_BLOCKS; i++) {
    if (typeof f[`b${i}.t`] !== "string") break;
    const raw: Record<string, unknown> = {};
    for (const k of ["t", "text", "src", "alt", "href", "label", "slug", "code", "note"]) raw[k] = f[`b${i}.${k}`];
    const b = cleanBlock(raw);
    if (b) out.push(b);
  }
  return out;
}

/**
 * Editor buttons: add:<type>, up:<i>, down:<i>, remove:<i>. Anything else
 * leaves the list as it is (a plain save). Returns the new list and the index
 * to scroll back to.
 */
export function applyOp(blocks: Block[], op: string): { blocks: Block[]; focus: number | null } {
  const [verb, arg] = op.split(":");
  const list = [...blocks];
  const i = Number(arg);
  if (verb === "add" && BLOCK_TYPES.some((x) => x.t === arg) && list.length < MAX_BLOCKS) {
    list.push(blankBlock(arg as BlockType));
    return { blocks: list, focus: list.length - 1 };
  }
  if (!Number.isInteger(i) || i < 0 || i >= list.length) return { blocks: list, focus: null };
  if (verb === "remove") { list.splice(i, 1); return { blocks: list, focus: Math.min(i, list.length - 1) }; }
  if (verb === "up" && i > 0) { [list[i - 1], list[i]] = [list[i], list[i - 1]]; return { blocks: list, focus: i - 1 }; }
  if (verb === "down" && i < list.length - 1) { [list[i + 1], list[i]] = [list[i], list[i + 1]]; return { blocks: list, focus: i + 1 }; }
  return { blocks: list, focus: i };
}

/**
 * A link as it may appear in an email: absolute https, or a path on the shop
 * (made absolute with `base`). Anything else (javascript:, data:, http:,
 * protocol-relative) is dropped.
 */
export function safeHref(v: string, base: string): string | null {
  const x = v.trim();
  if (!x) return null;
  if (x.startsWith("/") && !x.startsWith("//") && !x.includes("\\")) return base.replace(/\/$/, "") + x;
  try {
    const u = new URL(x);
    return u.protocol === "https:" && !u.username && !u.password ? u.toString() : null;
  } catch {
    return null;
  }
}

/** UTM tags, only on links to the shop itself: other sites get the link as written. */
export function withUtm(url: string, base: string, campaign: string): string {
  try {
    const u = new URL(url);
    if (u.origin !== new URL(base).origin) return url;
    if (!u.searchParams.has("utm_source")) {
      u.searchParams.set("utm_source", "bitpify");
      u.searchParams.set("utm_medium", "email");
      u.searchParams.set("utm_campaign", campaign);
    }
    return u.toString();
  } catch {
    return url;
  }
}

/** "Silver restock!" → "silver-restock". */
export function utmName(subject: string): string {
  return subject.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "email";
}

export type RenderProduct = { name: string; priceText: string; image: string | null; href: string };

export type RenderCtx = {
  /** Absolute shop address, e.g. https://shop.example.com */
  base: string;
  /** Active products by slug; a missing one is left out of the email. */
  product: (slug: string) => RenderProduct | null;
  /** Rewrites every link (click counting, UTM). Identity when not set. */
  link?: (url: string, label: string) => string;
};

const esc = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const ACCENT = "#f7931a";
const P = 'style="margin:0 0 14px;line-height:1.6;font-size:15px"';

/** Lite Markdown for text blocks: blank line = paragraph, **bold**, [text](link). Links go through `link`. */
function textHtml(text: string, ctx: RenderCtx): string {
  return esc(text)
    .split(/\n{2,}/)
    .map((p) => `<p ${P}>${p
      .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
      .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label: string, href: string) => {
        const url = safeHref(href.replace(/&amp;/g, "&"), ctx.base);
        return url ? `<a href="${esc(go(ctx, url, label))}" style="color:#c2410c">${label}</a>` : label;
      })
      .replace(/\n/g, "<br>")}</p>`)
    .join("");
}

function textPlain(text: string, base: string): string {
  return text.replace(/\*\*(.+?)\*\*/g, "$1").replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label: string, href: string) => {
    const url = safeHref(href, base);
    return url ? `${label} (${url})` : label;
  });
}

const go = (ctx: RenderCtx, url: string, label: string) => (ctx.link ? ctx.link(url, label) : url);

function button(href: string, label: string) {
  return `<table cellpadding="0" cellspacing="0" style="margin:8px 0 18px"><tr><td style="background:${ACCENT};border-radius:8px"><a href="${esc(href)}" style="display:inline-block;padding:12px 20px;color:#0b0b0c;font-weight:700;text-decoration:none;font-size:15px">${esc(label)}</a></td></tr></table>`;
}

/** Email-safe HTML and plain text for a block list. Incomplete blocks are skipped. */
export function renderBlocks(blocks: Block[], ctx: RenderCtx): { html: string; text: string } {
  const html: string[] = [];
  const text: string[] = [];
  for (const b of blocks) {
    switch (b.t) {
      case "heading":
        if (!b.text) break;
        html.push(`<h2 style="font-size:22px;line-height:1.3;margin:4px 0 12px">${esc(b.text)}</h2>`);
        text.push(b.text.toUpperCase());
        break;
      case "text":
        if (!b.text) break;
        html.push(textHtml(b.text, ctx));
        text.push(textPlain(b.text, ctx.base));
        break;
      case "image": {
        const src = safeHref(b.src, ctx.base);
        if (!src) break;
        const img = `<img src="${esc(src)}" alt="${esc(b.alt)}" width="512" style="display:block;width:100%;max-width:512px;height:auto;border:0;border-radius:8px;margin:0 0 16px">`;
        const href = safeHref(b.href, ctx.base);
        html.push(href ? `<a href="${esc(go(ctx, href, b.alt || "Image"))}">${img}</a>` : img);
        if (b.alt) text.push(`[${b.alt}]`);
        break;
      }
      case "button": {
        const href = safeHref(b.href, ctx.base);
        if (!href || !b.label) break;
        html.push(button(go(ctx, href, b.label), b.label));
        text.push(`${b.label}: ${href}`);
        break;
      }
      case "product": {
        const p = b.slug ? ctx.product(b.slug) : null;
        if (!p) break;
        const href = go(ctx, p.href, p.name);
        html.push(`<table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e4e4e7;border-radius:10px;margin:0 0 18px"><tr>
${p.image ? `<td width="140" style="padding:12px"><a href="${esc(href)}"><img src="${esc(p.image)}" alt="${esc(p.name)}" width="116" style="display:block;width:116px;height:auto;border:0;border-radius:6px"></a></td>` : ""}
<td style="padding:12px;vertical-align:middle"><div style="font-weight:700;font-size:16px;margin-bottom:4px;color:#18181b">${esc(p.name)}</div><div style="color:#52525b;margin-bottom:10px">${esc(p.priceText)}</div><a href="${esc(href)}" style="color:#c2410c;font-weight:700;text-decoration:none">Shop now →</a></td></tr></table>`);
        text.push(`${p.name}, ${p.priceText}: ${p.href}`);
        break;
      }
      case "discount":
        if (!b.code) break;
        html.push(`<table width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 18px"><tr><td align="center" style="border:2px dashed ${ACCENT};border-radius:10px;padding:16px">
<div style="font-size:13px;color:#52525b;margin-bottom:6px">${esc(b.note || "Use this code at checkout")}</div><div style="font-size:24px;font-weight:800;letter-spacing:.08em;font-family:Menlo,Consolas,monospace">${esc(b.code)}</div></td></tr></table>`);
        text.push(`${b.note || "Use this code at checkout"}: ${b.code}`);
        break;
      case "divider":
        html.push('<hr style="border:0;border-top:1px solid #e4e4e7;margin:18px 0">');
        text.push("—");
        break;
    }
  }
  return { html: html.join("\n"), text: text.join("\n\n") };
}

/** Every link a block list would send, in order, with a label for the click report. */
export function collectLinks(blocks: Block[], ctx: RenderCtx): { url: string; label: string }[] {
  const seen = new Map<string, string>();
  renderBlocks(blocks, { ...ctx, link: (url, label) => { if (!seen.has(url)) seen.set(url, label); return url; } });
  return [...seen].map(([url, label]) => ({ url, label }));
}

/** Starting points for a new campaign, like Shopify Email's templates. */
export const TEMPLATES: { id: string; name: string; about: string; subject: string; preheader: string; blocks: Block[] }[] = [
  {
    id: "blank", name: "Blank", about: "Start from an empty email.", subject: "", preheader: "",
    blocks: [{ t: "heading", text: "" }, { t: "text", text: "" }],
  },
  {
    id: "drop", name: "New drop", about: "Announce something new, with a product and a button.",
    subject: "Just dropped", preheader: "Limited pieces, first come first served.",
    blocks: [
      { t: "heading", text: "Something new just dropped" },
      { t: "text", text: "We've been working on this one for a while. Quantities are limited, and stock is reserved the moment you check out." },
      { t: "product", slug: "" },
      { t: "button", label: "See the drop", href: "/shop" },
    ],
  },
  {
    id: "restock", name: "Back in stock", about: "Tell subscribers a favourite is available again.",
    subject: "It's back", preheader: "Back in stock, while it lasts.",
    blocks: [
      { t: "heading", text: "Back in stock" },
      { t: "text", text: "You asked, we restocked. It sold out fast last time." },
      { t: "product", slug: "" },
    ],
  },
  {
    id: "offer", name: "Discount offer", about: "Share a discount code with a clear call to action.",
    subject: "A little something for you", preheader: "A code for your next order.",
    blocks: [
      { t: "heading", text: "Thanks for being here" },
      { t: "text", text: "Here's a code for your next order. Enter it in your cart." },
      { t: "discount", code: "", note: "Your code" },
      { t: "button", label: "Shop now", href: "/shop" },
    ],
  },
];

/** Default content of the automations (lib/email.ts creates them on first use). The abandoned-checkout email adds the cart and its link itself. */
export const AUTOMATION_DEFAULTS: Record<"welcome" | "winback" | "abandoned", { subject: string; preheader: string; blocks: Block[] }> = {
  welcome: {
    subject: "Welcome!",
    preheader: "Thanks for subscribing.",
    blocks: [
      { t: "heading", text: "Welcome aboard" },
      { t: "text", text: "Thanks for subscribing. You'll be the first to hear about new drops and restocks. Every order is paid with Bitcoin, on-chain." },
      { t: "button", label: "Visit the shop", href: "/shop" },
    ],
  },
  abandoned: {
    subject: "You left something in your cart",
    preheader: "Your cart is saved. Pick up where you left off.",
    blocks: [
      { t: "heading", text: "Still thinking it over?" },
      { t: "text", text: "Your cart is saved. The link below brings your items back to checkout, and every order is paid with Bitcoin, on-chain." },
    ],
  },
  winback: {
    subject: "We miss you",
    preheader: "Here's what's new since your last order.",
    blocks: [
      { t: "heading", text: "It's been a while" },
      { t: "text", text: "A lot has arrived since your last order. Come and have a look." },
      { t: "button", label: "See what's new", href: "/shop" },
    ],
  },
};
