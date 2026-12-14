import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { ALLOWED_TAGS, renderMarkdown } from "../api/markdown";

/** Every tag and attribute in the output, to check against what may come out. */
function tagsOf(html: string): { name: string; attrs: string }[] {
  return [...html.matchAll(/<\/?([A-Za-z][A-Za-z0-9]*)([^>]*)>/g)].map((m) => ({ name: (m[1] ?? "").toLowerCase(), attrs: (m[2] ?? "").trim() }));
}

function expectSafe(html: string) {
  for (const tag of tagsOf(html)) {
    assert.ok((ALLOWED_TAGS as readonly string[]).includes(tag.name), `<${tag.name}> in ${html}`);
    // The only attribute that may appear is a class made by the renderer itself.
    assert.equal(tag.attrs.replace(/^class="md-(link|image|left|center|right)"$/, "").replace(/\/$/, "").trim(), "", `attrs of <${tag.name}> in ${html}`);
  }
}

describe("renderMarkdown", () => {
  test("formats the plain syntax", () => {
    const html = renderMarkdown("# Title\n\n- one\n- two\n\n**bold** and `code`\n\n```\nblock\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |");
    for (const part of ["<h1>Title</h1>", "<li>one</li>", "<strong>bold</strong>", "<code>code</code>", "<pre>", "<table>"]) assert.ok(html.includes(part), part);
    expectSafe(html);
  });

  test("turns a column alignment into a class, never a style attribute", () => {
    const html = renderMarkdown("| a | b | c | d |\n|:--|:-:|--:|---|\n| 1 | 2 | 3 | 4 |");
    assert.doesNotMatch(html, /style=/i);
    for (const part of ['<th class="md-left">a</th>', '<td class="md-center">2</td>', '<td class="md-right">3</td>', "<td>4</td>"]) assert.ok(html.includes(part), part);
    expectSafe(html);
  });

  test("does not pass a script tag: it is shown as text", () => {
    const html = renderMarkdown("<script>alert(1)</script>\n\nafter");
    assert.doesNotMatch(html, /<script/i);
    assert.ok(html.includes("&lt;script&gt;"));
    expectSafe(html);
  });

  test("does not pass raw HTML with an event handler", () => {
    for (const source of [
      '<img src=x onerror="alert(1)">',
      '<a href="javascript:alert(1)" onclick="x()">x</a>',
      '<svg onload="alert(1)"></svg>',
      "<iframe src='http://example.invalid/'></iframe>",
      "<div style=\"background:url(http://example.invalid/x)\">x</div>",
      "<style>@import url(http://example.invalid/x.css)</style>",
      "<details open ontoggle=alert(1)>x</details>",
    ]) {
      const html = renderMarkdown(source);
      assert.doesNotMatch(html, /<(img|a|svg|iframe|div|style|details)\b/i, source);
      expectSafe(html);
    }
  });

  test("does not load an image, from outside or from a data address", () => {
    for (const source of ["![logo](https://example.invalid/a.png)", "![x](data:image/svg+xml;base64,AAAA)", "![](//example.invalid/a.png)", '![x](http://example.invalid/a.png "t")', "![x][ref]\n\n[ref]: http://example.invalid/a.png"]) {
      const html = renderMarkdown(source);
      assert.doesNotMatch(html, /<img|src=|example\.invalid/i, source);
      expectSafe(html);
    }
    assert.ok(renderMarkdown("![logo](https://example.invalid/a.png)").includes("logo"));
  });

  test("does not make a link: no anchor, no destination", () => {
    for (const source of [
      "[click](javascript:alert(1))",
      "[click](https://example.invalid/)",
      "[click](  JaVaScRiPt:alert(1) )",
      "[click](data:text/html;base64,AAAA)",
      "<https://example.invalid/>",
      "https://example.invalid/ and www.example.invalid",
      "[ref]\n\n[ref]: https://example.invalid/",
    ]) {
      const html = renderMarkdown(source);
      assert.doesNotMatch(html, /<a\b|href=/i, source);
      expectSafe(html);
    }
    // The text of a link stays.
    assert.ok(renderMarkdown("[click](https://example.invalid/)").includes("click"));
    assert.ok(!renderMarkdown("[click](https://example.invalid/)").includes("example.invalid"));
  });

  test("keeps quotes and angle brackets in text from becoming markup", () => {
    const html = renderMarkdown('a "quoted" <b>x</b> & `<i>` y');
    assert.doesNotMatch(html, /<b>|<i>/);
    expectSafe(html);
  });

  test("is safe on empty and odd input", () => {
    assert.equal(renderMarkdown(""), "");
    expectSafe(renderMarkdown("\u0000<scr\u0000ipt>x</scr\u0000ipt>\n\n[a](<javascript:alert(1)>)\n\n![](javascript:alert(1))"));
  });
});
