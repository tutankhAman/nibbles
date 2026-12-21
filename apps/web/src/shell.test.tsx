import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Shell } from "./shell";

const props = {
  repository: "tutankhAman/date-fns",
  onRepository: () => {},
  onCli: () => {},
  onNavigate: (_id: string) => {},
};

function expectCurrent(html: string, label: string) {
  expect(html.match(/aria-current="page"/g)).toHaveLength(1);
  expect(html).toMatch(
    new RegExp(
      `<[^>]+(?=[^>]*aria-label="${label}")(?=[^>]*aria-current="page")[^>]*>`,
    ),
  );
}

test("renders the default workspace with accessible navigation and controls", () => {
  const html = renderToStaticMarkup(
    <Shell {...props} active="home">
      <h1>First visit</h1>
    </Shell>,
  );

  expect(html).toContain("Nibbles");
  for (const label of ["Home", "Shifts", "Findings", "Reports", "Settings"]) {
    expect(html).toContain(`aria-label="${label}"`);
  }
  expectCurrent(html, "Home");
  expect(html).toMatch(/<a\b[^>]*href="#workspace"/);
  expect(html).toMatch(/<main\b[^>]*id="workspace"/);
  expect(html).toContain("<h1>First visit</h1>");
  expect(html).toMatch(
    /<button\b[^>]*>(?:(?!<\/button>)[\s\S])*tutankhAman\/date-fns/,
  );
  expect(html).toMatch(/<button\b(?:(?!<\/button>)[\s\S])*CLI/);
  expect(html).not.toContain("Exit sample");
});

test("identifies the read-only sample and escapes the repository name", () => {
  const html = renderToStaticMarkup(
    <Shell
      {...props}
      active="home"
      repository="<script>alert(1)</script>"
      sample
      onExit={() => {}}
    >
      <h1>First visit</h1>
    </Shell>,
  );

  expect(html).toContain("Sample workspace");
  expect(html).toContain("Exit sample");
  expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  expect(html).not.toContain("<script>");
});

test("marks Reports as the only current destination", () => {
  const html = renderToStaticMarkup(
    <Shell {...props} active="reports">
      <h1>First visit</h1>
    </Shell>,
  );

  expectCurrent(html, "Reports");
});
