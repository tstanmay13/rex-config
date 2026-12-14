import { test } from "node:test";
import assert from "node:assert/strict";
import { mdToHtml, lastReply, draftOf } from "../tui/lib/mdhtml.js";

test("markdown links, bare URLs, bold and code become Slack-pastable HTML", () => {
  const html = mdToHtml("**Done.** See [#901](https://github.com/o/r/pull/901) and https://x.test/a?b=1&c=2\n- run `a <b>`\n2. next");
  assert.equal(html, '<b>Done.</b> See <a href="https://github.com/o/r/pull/901">#901</a> and <a href="https://x.test/a?b=1&amp;c=2">https://x.test/a?b=1&amp;c=2</a><br>• run <code>a &lt;b&gt;</code><br>2. next');
});

test("code fences keep their lines and are not read as markdown", () => {
  assert.equal(mdToHtml("Run:\n```\n**not bold** [x](https://y.test)\n```\nok"), 'Run:<pre>**not bold** [x](https://y.test)</pre>ok');
});

test("the last reply is every assistant text after the human's last message", () => {
  const l = (o) => JSON.stringify(o);
  const jsonl = [
    l({ type: "user", message: { content: "first" } }),
    l({ type: "assistant", message: { content: [{ type: "text", text: "old" }] } }),
    l({ type: "user", message: { content: [{ type: "text", text: "second" }] } }),
    l({ type: "assistant", message: { content: [{ type: "text", text: "Checking." }, { type: "tool_use" }] } }),
    l({ type: "user", message: { content: [{ type: "tool_result", content: "x" }] } }),
    l({ type: "assistant", message: { content: [{ type: "text", text: "Answer." }] } }),
  ].join("\n");
  assert.equal(lastReply(jsonl), "Checking.\n\nAnswer.");
});

test("a quoted draft is copied alone, without the reply around it", () => {
  const reply = "Here's the draft:\n\n> was thinking we extend [#901](https://x.test/901)\n> ok if we do that?\n\n**Pad**\n3. Do: ask Alex";
  assert.equal(draftOf(reply), "was thinking we extend [#901](https://x.test/901)\nok if we do that?");
  assert.equal(draftOf("no draft here"), "no draft here");
});

