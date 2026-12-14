// mdhtml.js: a Claude reply's markdown as HTML that Slack pastes with its formatting and links.
// Covers what replies use: headings, bullets and numbered lists, **bold**, `code`, fenced code,
// [text](url) and bare URLs. Anything else (tables) passes through as escaped text, one line each.
const esc = (t) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function inline(t) {
  const code = [];
  // Code spans first, so nothing inside them is read as a link or bold.
  let s = esc(t).replace(/`([^`]+)`/g, (_, c) => `\u0000${code.push(c) - 1}\u0000`);
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_, txt, url) => `<a href="${url}">${txt}</a>`);
  s = s.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, (_, pre, url) => `${pre}<a href="${url}">${url}</a>`);
  s = s.replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>").replace(/(^|[\s(])\*([^*\s][^*]*)\*/g, "$1<i>$2</i>");
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${code[i]}</code>`);
}

export function mdToHtml(md) {
  const out = [];
  let fence = null;
  for (const line of md.replace(/\r/g, "").split("\n")) {
    if (/^\s*```/.test(line)) {
      if (fence) { out.push(`<pre>${fence.map(esc).join("\n")}</pre>`); fence = null; } else fence = [];
      continue;
    }
    if (fence) { fence.push(line); continue; }
    const h = /^#{1,6}\s+(.*)$/.exec(line);
    const li = /^(\s*)[-*]\s+(.*)$/.exec(line);
    const ol = /^(\s*)(\d+)[.)]\s+(.*)$/.exec(line);
    if (h) out.push(`<b>${inline(h[1])}</b>`);
    else if (li) out.push(`${"&nbsp;".repeat(li[1].length)}• ${inline(li[2])}`);
    else if (ol) out.push(`${"&nbsp;".repeat(ol[1].length)}${ol[2]}. ${inline(ol[3])}`);
    else out.push(inline(line));
  }
  if (fence) out.push(`<pre>${fence.map(esc).join("\n")}</pre>`);
  return out.join("<br>").replace(/<br>(<pre>)/g, "$1").replace(/(<\/pre>)<br>/g, "$1");
}

// The last reply in a Claude Code transcript (JSONL): every text block the assistant wrote after
// the human's last message. Tool results are user entries too, so they don't end the reply.
export function lastReply(jsonl) {
  const texts = [];
  for (const line of jsonl.split("\n")) {
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    const c = e.message?.content;
    if (e.type === "user" && !e.isMeta) {
      const human = typeof c === "string" || (Array.isArray(c) && c.some((b) => b.type === "text"));
      if (human) texts.length = 0;
    } else if (e.type === "assistant" && Array.isArray(c)) {
      for (const b of c) if (b.type === "text" && b.text.trim()) texts.push(b.text.trim());
    }
  }
  return texts.join("\n\n");
}

// The part of a reply worth pasting: a draft written as a "> " quote block, without the quote
// marks. Daily writes each message the human will send that way, so the copy holds the draft
// alone, not the reply around it. With no quote block, the whole reply.
export function draftOf(md) {
  const blocks = [];
  let cur = null;
  for (const line of md.split("\n")) {
    const q = /^\s*>\s?(.*)$/.exec(line);
    if (q) (cur ??= []).push(q[1]);
    else if (cur) { blocks.push(cur.join("\n")); cur = null; }
  }
  if (cur) blocks.push(cur.join("\n"));
  return blocks.length ? blocks.join("\n\n") : md;
}

