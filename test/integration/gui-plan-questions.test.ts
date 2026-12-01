/// <reference lib="dom" />
/**
 * The PM's questions as cards in the GUI's Plan panel, answered by picking options as in Claude Code's question
 * picker (spec: roadmap-planning FR-PLAN-062 to FR-PLAN-068).
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chromium, type Browser, type Page } from "@playwright/test";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { openPlanStore } from "../../src/adapters/storage/plan-store.js";
import { openTaskStore } from "../../src/adapters/storage/task-store.js";
import { newPlanSession, type RoadmapProposal } from "../../src/core/planning.js";
import { agentHarness, makeTempFolder, writeProject, type FakeClaudeRule } from "../support/helpers.js";
import { sendTo, startTestGui, type TestGui } from "../support/gui.js";

vi.mock("@clack/prompts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@clack/prompts")>()),
  confirm: vi.fn(),
  select: vi.fn(),
  multiselect: vi.fn(),
  text: vi.fn(),
}));

const WAIT = { timeout: 30_000, interval: 100 };
const SLOW = 90_000;

let browser: Browser;
const running: TestGui[] = [];
const isTty = process.stdin.isTTY;

beforeAll(async () => {
  browser = await chromium.launch();
}, 120_000);

afterAll(async () => {
  await browser.close();
});

beforeEach(() => {
  process.stdin.isTTY = true;
});

afterEach(async () => {
  process.stdin.isTTY = isTty;
  vi.resetAllMocks();
  await Promise.all(browser.contexts().map((context) => context.close()));
  await Promise.all(running.splice(0).map((gui) => gui.stop()));
});

const option = (label: string, extra: Record<string, unknown> = {}) => ({ label, description: "", ...extra });
const QUESTIONS = [
  {
    header: "Platform",
    question: "Where do venues press Next?",
    multiSelect: false,
    options: [option("Web", { recommended: true, description: "No app release" }), option("Mobile")],
  },
  {
    header: "Channels",
    question: "How do we alert?",
    multiSelect: true,
    options: [option("Email"), option("SMS"), option("Push")],
  },
];

const asking = (message: string, extra: Partial<FakeClaudeRule> = {}): FakeClaudeRule => ({
  message,
  times: 1,
  tools: [
    { name: "plan_suggest", input: { suggestions: ["Later"] } },
    { name: "plan_ask", input: { questions: QUESTIONS } },
  ],
  ...extra,
});

const proposal: RoadmapProposal = {
  roadmap: { title: "Radio", goal: "Know which radios play" },
  milestones: [
    {
      title: "Signals",
      goal: "Record",
      tasks: [{ key: "a", title: "Record", description: "", spec: null, dependsOn: [] }],
    },
  ],
  openQuestions: ["Platform?"],
};

/** A project with documents, and roadmap 1 with a task, so the canvas has something to show. */
function project(): string {
  const root = makeTempFolder();
  writeProject(root, { ".luseen/sdd/overview.md": "# Overview\n", ".luseen/sdd/README.md": "# Specs\n" });
  const store = openTaskStore(path.join(root, ".luseen"), "create");
  store?.savePlan({
    roadmap: { title: "Launch", goal: "Ship" },
    milestones: [
      { title: "One", goal: "", tasks: [{ key: "x", title: "X", description: "", spec: null, dependsOn: [] }] },
    ],
  });
  store?.close();
  return root;
}

async function startGui(root: string, rules: FakeClaudeRule[]) {
  const harness = agentHarness({ rules });
  const gui = await startTestGui(root, {}, { every: () => () => undefined }, harness.environment);
  running.push(gui);
  return { gui, harness };
}

async function openPage(gui: TestGui, colorScheme: "light" | "dark" = "light"): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme });
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${gui.port}/?token=${gui.token}`);
  await page.locator('[data-key="task-1"]').waitFor();
  await page.locator("#plan-open").click();
  return page;
}

const panel = (page: Page) => page.locator("#plan-panel");
const card = (page: Page) => panel(page).locator(".plan-ask:not(.is-done)");

/** Starts a session in the browser and waits for the PM's question card. */
async function askedIn(page: Page): Promise<void> {
  await page.locator("#plan-text").fill("A radio monitor");
  await page.locator("#plan-text").press("Enter");
  await card(page).waitFor(WAIT);
}

const lastPrompt = (harness: ReturnType<typeof agentHarness>) => harness.calls().at(-1)?.prompt;

/** The WCAG contrast of each visible text in `selector` against the first opaque background behind it. */
const lowContrast = (page: Page, selector: string, minimum: number) =>
  page.evaluate(
    ([scope, least]) => {
      const rgba = (value: string) => {
        const [r = 0, g = 0, b = 0, a = 1] = value.match(/[\d.]+/g)?.map(Number) ?? [];
        return { r, g, b, a };
      };
      const lum = ({ r, g, b }: { r: number; g: number; b: number }) =>
        [r, g, b]
          .map((c) => c / 255)
          .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
          .reduce((sum, c, i) => sum + c * ([0.2126, 0.7152, 0.0722][i] ?? 0), 0);
      const backOf = (node: Element) => {
        for (let at: Element | null = node; at !== null; at = at.parentElement) {
          const colour = rgba(getComputedStyle(at).backgroundColor);
          if (colour.a >= 0.99) return colour;
        }
        return rgba(getComputedStyle(document.body).backgroundColor);
      };
      const low: string[] = [];
      for (const node of document.querySelectorAll(`${scope} *`)) {
        const own = [...node.childNodes].some((child) => child.nodeType === 3 && child.textContent?.trim() !== "");
        if (!own) continue;
        const [a, b] = [lum(rgba(getComputedStyle(node).color)), lum(backOf(node))];
        const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        if (ratio < least) low.push(`${node.className} "${node.textContent.trim().slice(0, 30)}": ${ratio.toFixed(2)}`);
      }
      return low;
    },
    [selector, minimum] as const,
  );

describe("question cards in the Plan panel", () => {
  it(
    "TC-PLAN-101: tabs, one question at a time, Recommended, nothing chosen, then a review and Send answers",
    async () => {
      const { gui, harness } = await startGui(project(), [asking("Two questions first."), { message: "Thanks." }]);
      const page = await openPage(gui);
      await askedIn(page);
      expect(await panel(page).locator(".plan-pm .plan-md").first().textContent()).toBe("Two questions first.");
      expect(await card(page).getByRole("tab").allTextContents()).toEqual(["Platform", "Channels"]);
      expect(await card(page).getByRole("radio").allTextContents()).toEqual([
        "WebRecommendedNo app release",
        "Mobile",
        "OtherType your own answer",
      ]);
      expect(await card(page).locator('[aria-checked="true"]').count()).toBe(0);
      expect(await panel(page).locator("#plan-suggestions").isHidden()).toBe(true);

      await card(page).getByRole("radio", { name: /^Web/ }).click();
      await expect.poll(() => card(page).getByRole("tab", { name: "Platform, answered" }).count()).toBe(1);
      expect(await card(page).locator(".plan-ask-question").textContent()).toBe("How do we alert?");
      await card(page)
        .getByRole("checkbox", { name: /^Email/ })
        .click();
      await card(page).getByRole("checkbox", { name: /^SMS/ }).click();
      await card(page).getByRole("button", { name: "Next" }).click();
      expect(await card(page).locator(".plan-ask-answers").textContent()).toBe("PlatformWebChannelsEmail, SMS");
      await card(page).getByRole("button", { name: "Send answers" }).click();

      await expect.poll(() => lastPrompt(harness), WAIT).toBe("Platform: Web\nChannels: Email, SMS");
      await expect
        .poll(() => panel(page).locator(".plan-user .plan-bubble").last().textContent(), WAIT)
        .toBe("Platform: Web\nChannels: Email, SMS");
      const done = panel(page).locator(".plan-ask.is-done");
      await expect.poll(() => done.locator(".plan-card-kind").textContent(), WAIT).toBe("Answered");
      expect(await done.locator(".plan-ask-answers").textContent()).toBe("PlatformWebChannelsEmail, SMS");
      expect(await card(page).count()).toBe(0);
    },
    SLOW,
  );

  it(
    "TC-PLAN-102: the card is answered by keyboard alone, with named tabs and options, and readable in both themes",
    async () => {
      const { gui, harness } = await startGui(project(), [asking("Questions."), { message: "Thanks." }]);
      for (const scheme of ["light", "dark"] as const) {
        const page = await openPage(gui, scheme);
        if (scheme === "light") await askedIn(page);
        else await card(page).waitFor(WAIT);
        expect(await lowContrast(page, ".plan-ask", 4.5)).toEqual([]);
        await page.close();
      }
      const page = await openPage(gui);
      await card(page).waitFor(WAIT);
      await card(page).getByRole("radio", { name: /^Web/ }).focus();
      await page.keyboard.press("ArrowDown");
      expect(await page.evaluate(() => document.activeElement?.textContent)).toBe("Mobile");
      await page.keyboard.press("ArrowUp");
      await page.keyboard.press("Space");
      await expect.poll(() => page.evaluate(() => document.activeElement?.textContent)).toBe("Email");
      await page.keyboard.press("Space");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      expect(await card(page).locator('[aria-checked="true"]').allTextContents()).toEqual(["Email", "SMS"]);
      await page.keyboard.press("Tab");
      expect(await page.evaluate(() => document.activeElement?.textContent)).toBe("Next");
      await page.keyboard.press("Enter");
      await expect.poll(() => page.evaluate(() => document.activeElement?.id)).toBe("plan-ask-send");
      expect(await card(page).getByRole("tab", { name: "Channels, answered" }).count()).toBe(1);
      await page.keyboard.press("Enter");
      await expect.poll(() => lastPrompt(harness), WAIT).toBe("Platform: Web\nChannels: Email, SMS");
    },
    SLOW,
  );

  it(
    "TC-PLAN-103: a message typed instead of answers is sent as it is, and the card shows Not answered",
    async () => {
      const { gui, harness } = await startGui(project(), [asking("Questions."), { message: "Sure." }]);
      const page = await openPage(gui);
      await askedIn(page);
      expect(await page.locator("#plan-text").getAttribute("placeholder")).toBe(
        "Or reply instead of answering the questions…",
      );
      await card(page).getByRole("radio", { name: /^Web/ }).click();
      await page.locator("#plan-text").fill("Let's talk about pricing first");
      await page.locator("#plan-text").press("Enter");
      await expect.poll(() => lastPrompt(harness), WAIT).toBe("Let's talk about pricing first");
      const done = panel(page).locator(".plan-ask.is-done");
      await expect.poll(() => done.locator(".plan-card-kind").textContent(), WAIT).toBe("Not answered");
      expect(await card(page).count()).toBe(0);
    },
    SLOW,
  );

  it(
    "TC-PLAN-106: questions asked with a proposal show under its card, and answering them refines it",
    async () => {
      const { gui, harness } = await startGui(project(), [
        {
          message: "Here it is.",
          times: 1,
          tools: [
            { name: "plan_propose", input: { proposal } },
            { name: "plan_ask", input: { questions: [QUESTIONS[0]] } },
          ],
        },
        { message: "Updated.", tools: [{ name: "plan_propose", input: { proposal } }] },
      ]);
      const page = await openPage(gui);
      await askedIn(page);
      const cards = await panel(page)
        .locator(".plan-card")
        .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("aria-label")));
      expect(cards).toEqual(["Proposal", "Questions from the PM"]);
      expect(await panel(page).locator('[data-plan-decide="approve"]').isVisible()).toBe(true);
      await card(page)
        .getByRole("radio", { name: /^Mobile/ })
        .click();
      await card(page).getByRole("button", { name: "Send answers" }).click();
      await expect.poll(() => lastPrompt(harness), WAIT).toBe("Platform: Mobile");
      await expect
        .poll(() => panel(page).locator(".plan-activity").allTextContents(), WAIT)
        .toEqual(expect.arrayContaining(["Proposed a plan (replaced)", "Proposed a plan"]));
    },
    SLOW,
  );

  it(
    "TC-PLAN-107: an answer picked in the GUI is kept on the server, and a reload shows it with the next question open",
    async () => {
      const root = project();
      const { gui } = await startGui(root, [asking("Questions.")]);
      const page = await openPage(gui);
      await askedIn(page);
      await card(page).getByRole("radio", { name: /^Web/ }).click();
      await expect
        .poll(async () => (await openPlanStore(root).list()).sessions[0]?.questions?.answers, WAIT)
        .toEqual([{ options: ["Web"] }, null]);
      await page.reload();
      await page.locator('[data-key="task-1"]').waitFor();
      await page.locator("#plan-open").click();
      await card(page).waitFor(WAIT);
      expect(await card(page).getByRole("tab", { name: "Platform, answered" }).count()).toBe(1);
      expect(await card(page).getByRole("tab", { selected: true }).textContent()).toBe("Channels");
      await card(page).getByRole("tab", { name: "Platform, answered" }).click();
      expect(await card(page).locator('[aria-checked="true"]').allTextContents()).toEqual([
        "WebRecommendedNo app release",
      ]);
    },
    SLOW,
  );

  it(
    "TC-PLAN-108: Claude Code's AskUserQuestion calls show read-only, with the answers given there or as waiting",
    async () => {
      const root = project();
      const { gui, harness } = await startGui(root, []);
      const home = harness.environment.HOME ?? "";
      const claudeSessionId = randomUUID();
      const folder = path.join(home, ".claude", "projects", realpathSync(root).replace(/[^a-zA-Z0-9]/g, "-"));
      mkdirSync(folder, { recursive: true });
      const file = path.join(folder, `${claudeSessionId}.jsonl`);
      const line = (type: "user" | "assistant", content: unknown) =>
        `${JSON.stringify({ type, timestamp: new Date().toISOString(), message: { content } })}\n`;
      const ask = (id: string, header: string, question: string) =>
        line("assistant", [
          {
            type: "tool_use",
            id,
            name: "AskUserQuestion",
            input: { questions: [{ header, question, multiSelect: false, options: [option("A"), option("B")] }] },
          },
        ]);
      writeFileSync(
        file,
        [
          line("user", "Plan a radio monitor"),
          ask("t1", "Platform", "Where?"),
          line("user", [
            { type: "tool_result", tool_use_id: "t1", content: 'User has answered your questions: "Where?"="A".' },
          ]),
          ask("t2", "Budget", "How much?"),
        ].join(""),
      );
      const session = await openPlanStore(root).create((id) =>
        newPlanSession({
          id,
          target: { kind: "new-roadmap" },
          summary: "Plan a radio monitor",
          holder: { place: "claude-code", pid: process.pid },
          claudeSessionId,
          transcriptPath: file,
          now: new Date().toISOString(),
        }),
      );
      expect((await sendTo(gui, "POST", "/api/plan/open", { planId: session.id })).status).toBe(200);
      const page = await openPage(gui);
      const done = panel(page).locator(".plan-ask.is-done");
      await expect.poll(() => done.count(), WAIT).toBe(2);
      expect(await done.locator(".plan-card-kind").allTextContents()).toEqual([
        "Answered",
        "Waiting for an answer in Claude Code",
      ]);
      expect(await done.first().locator(".plan-ask-answers").textContent()).toBe("PlatformA");
      expect(await card(page).count()).toBe(0);
    },
    SLOW,
  );

  it(
    "TC-PLAN-109: a turn whose luseen server doesn't offer plan_ask stops before the PM replies, with Retry",
    async () => {
      const { gui } = await startGui(project(), [{ message: "Run luseen plan.", hiddenTools: ["plan_ask"] }]);
      const page = await openPage(gui);
      await page.locator("#plan-text").fill("A radio monitor");
      await page.locator("#plan-text").press("Enter");
      const error = panel(page).locator(".plan-error");
      await expect
        .poll(() => error.first().textContent(), WAIT)
        .toContain("The PM can't reach luseen's planning tools: plan_ask is missing");
      expect(await error.getByRole("button", { name: "Retry" }).count()).toBe(1);
      expect(await panel(page).locator(".plan-pm").count()).toBe(0);
    },
    SLOW,
  );
});

describe("question cards: edge cases (QA)", () => {
  it(
    "QA: picks with the wrong count, an unknown label or two answers to a one-answer question are refused, and change nothing",
    async () => {
      const root = project();
      const { gui } = await startGui(root, [asking("Questions.")]);
      const page = await openPage(gui);
      await askedIn(page);
      for (const answers of [
        [{ options: ["Web"] }],
        [{ options: ["Web"] }, null, null],
        [{ options: ["Desktop"] }, null],
        [{ options: ["Web", "Mobile"] }, null],
        [{ other: "x".repeat(2001) }, null],
      ]) {
        const reply = await sendTo(gui, "POST", "/api/plan/picks", { answers });
        expect(reply.status, JSON.stringify(answers)).toBeGreaterThanOrEqual(400);
        expect((await openPlanStore(root).list()).sessions[0]?.questions?.answers).toEqual([null, null]);
      }
      const incomplete = await sendTo(gui, "POST", "/api/plan/answers", { answers: [{ options: ["Web"] }, null] });
      expect(incomplete.status).toBeGreaterThanOrEqual(400);
      expect((await openPlanStore(root).list()).sessions[0]?.questions).not.toBeNull();
    },
    SLOW,
  );

  it(
    "QA: picks and answers for a cancelled session are refused",
    async () => {
      const root = project();
      const { gui } = await startGui(root, [asking("Questions.")]);
      const page = await openPage(gui);
      await askedIn(page);
      const id = (await openPlanStore(root).list()).sessions[0]?.id ?? "";
      expect((await sendTo(gui, "POST", "/api/plan/cancel", { planId: id })).status).toBeLessThan(400);
      expect((await openPlanStore(root).read(id))?.questions).toBeNull();
      const picks = await sendTo(gui, "POST", "/api/plan/picks", { answers: [{ options: ["Web"] }, null] });
      expect(picks.status).toBeGreaterThanOrEqual(400);
      const sent = await sendTo(gui, "POST", "/api/plan/answers", {
        answers: [{ options: ["Web"] }, { options: ["SMS"] }],
      });
      expect(sent.status).toBeGreaterThanOrEqual(400);
    },
    SLOW,
  );

  it(
    "QA: a typed Other answer with a line break on the first question still shows as answered after it's sent",
    async () => {
      const { gui, harness } = await startGui(project(), [asking("Questions."), { message: "Thanks." }]);
      const page = await openPage(gui);
      await askedIn(page);
      await card(page)
        .getByRole("radio", { name: /^Other/ })
        .click();
      const field = card(page).getByRole("textbox", { name: "Your answer to Platform" });
      await field.fill("Web first\nthen mobile");
      await field.press("Enter");
      await card(page)
        .getByRole("checkbox", { name: /^Email/ })
        .click();
      await card(page).getByRole("button", { name: "Next" }).click();
      await card(page).getByRole("button", { name: "Send answers" }).click();
      await expect.poll(() => harness.calls().length, WAIT).toBe(2);
      const prompt = lastPrompt(harness) ?? "";
      expect(prompt.split("\n")).toHaveLength(2);
      const done = panel(page).locator(".plan-ask.is-done");
      await expect.poll(() => done.locator(".plan-card-kind").textContent(), WAIT).toBe("Answered");
    },
    SLOW,
  );

  it(
    "QA: questions waiting in a session the terminal drives don't show as answered in the GUI",
    async () => {
      const root = project();
      const { gui, harness } = await startGui(root, []);
      const home = harness.environment.HOME ?? "";
      const claudeSessionId = randomUUID();
      const folder = path.join(home, ".claude", "projects", realpathSync(root).replace(/[^a-zA-Z0-9]/g, "-"));
      mkdirSync(folder, { recursive: true });
      const file = path.join(folder, `${claudeSessionId}.jsonl`);
      writeFileSync(
        file,
        `${JSON.stringify({ type: "user", timestamp: new Date().toISOString(), message: { content: "Plan it" } })}\n`,
      );
      const store = openPlanStore(root);
      const session = await store.create((id) => ({
        ...newPlanSession({
          id,
          target: { kind: "new-roadmap" },
          summary: "Plan it",
          holder: { place: "terminal", pid: process.pid },
          claudeSessionId,
          transcriptPath: file,
          now: new Date().toISOString(),
        }),
        questions: { questions: QUESTIONS, answers: [null, null], askedAt: new Date().toISOString() },
      }));
      expect((await sendTo(gui, "POST", "/api/plan/open", { planId: session.id })).status).toBe(200);
      const page = await openPage(gui);
      const held = panel(page).locator(".plan-ask.is-done");
      await expect.poll(() => held.count(), WAIT).toBe(1);
      expect(await held.locator(".plan-card-kind").textContent()).toBe("Waiting for answers");
      expect(await held.locator("dd").allTextContents()).toEqual(["Not answered", "Not answered"]);
      const picks = await sendTo(gui, "POST", "/api/plan/picks", { answers: [{ options: ["Web"] }, null] });
      expect(picks.status).toBeGreaterThanOrEqual(400);
      expect((await store.read(session.id))?.questions?.answers).toEqual([null, null]);
    },
    SLOW,
  );

  it(
    "QA (FR-PLAN-063, FR-PLAN-068): picks made in one go, then Send answers at once, send the right answers with no error",
    async () => {
      const root = project();
      const { gui, harness } = await startGui(root, [asking("Questions."), { message: "Thanks." }]);
      const page = await openPage(gui);
      await askedIn(page);
      await card(page).getByRole("radio", { name: /^Web/ }).click();
      await card(page)
        .getByRole("checkbox", { name: /^Email/ })
        .waitFor();
      await page.evaluate(() => {
        const click = (id: string): void => {
          (document.getElementById(id) as HTMLElement).click();
        };
        for (const id of ["plan-ask-option-1-0", "plan-ask-option-1-1", "plan-ask-option-1-2", "plan-ask-option-1-1"])
          click(id);
        const next = [...document.querySelectorAll<HTMLButtonElement>(".plan-ask button")].find(
          (item) => item.textContent === "Next",
        );
        next?.click();
        click("plan-ask-send");
      });
      await expect.poll(() => lastPrompt(harness), WAIT).toBe("Platform: Web\nChannels: Email, Push");
      const done = panel(page).locator(".plan-ask.is-done");
      await expect.poll(() => done.locator(".plan-card-kind").textContent(), WAIT).toBe("Answered");
      const text = (await panel(page).textContent()) ?? "";
      expect(text).not.toContain("Pick again");
      expect(text).not.toContain("still working");
      expect(text).not.toContain("No questions are waiting");
      expect(harness.calls()).toHaveLength(2);
    },
    SLOW,
  );
});
